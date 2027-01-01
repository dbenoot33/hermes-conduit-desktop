/**
 * How many tasks sit in Blocked, which waits on the user, on every board of
 * the dashboard signed in to: Tasks wears a dot in the rail while any does,
 * as on the phone (hermes-conduit issue 5543). Opening Tasks doesn't clear
 * it; the task leaving Blocked does.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { atom } from 'nanostores'
import { dashboardHttp } from '../gateway'
import { boardPath, parseBoards, type KanbanBoardRow } from './kanban'

/** Between reads of the boards' counts while Conduit shows. */
export const BLOCKED_POLL_MS = 60_000
/** After a failed read: a Hermes without the board plugin refuses each one. */
export const BLOCKED_RETRY_MS = 180_000

/** Each board's count as last read, by its slug, and the dashboard they're about. */
const $blocked = atom<{ host: string; boards: ReadonlyMap<string, number> }>({ host: '', boards: new Map() })
const NONE: ReadonlyMap<string, number> = new Map()
/** The newest list wins: a slower, older read can't put back a count a newer one replaced. */
let newest = 0

/** A dashboard's boards as Hermes just listed them, from here or from Tasks. */
export function noteBlockedTasks(host: string, boards: readonly KanbanBoardRow[]): void {
  newest++
  const next = new Map(boards.flatMap(board => (board.blocked ? [[board.slug, board.blocked] as const] : [])))
  const now = $blocked.get()
  if (now.host !== host || now.boards.size !== next.size || [...next].some(([slug, count]) => now.boards.get(slug) !== count)) $blocked.set({ host, boards: next })
}

/** Reads the counts of `host`, the dashboard signed in to; false when they couldn't be read, which leaves the last one standing. */
export async function readBlockedTasks(host: string): Promise<boolean> {
  const mine = ++newest
  try {
    const boards = parseBoards(await dashboardHttp(null)('GET', boardPath('/boards', null)))
    if (mine === newest) noteBlockedTasks(host, boards)
    return true
  } catch {
    return false
  }
}

/** The count, read as Conduit connects or comes back on screen, and each minute it shows. */
export function useBlockedTasks(connected: boolean, host: string): number {
  useEffect(() => {
    if (!connected) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = async () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return
      const read = await readBlockedTasks(host)
      if (stopped) return
      clearTimeout(timer)
      timer = setTimeout(() => void tick(), read ? BLOCKED_POLL_MS : BLOCKED_RETRY_MS)
    }
    const onVisible = () => void tick()
    void tick()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      // An answer still on its way is another dashboard's by now.
      newest++
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connected, host])
  let count = 0
  for (const blocked of useBlockedByBoard(host).values()) count += blocked
  return count
}

/** Each of `host`'s boards with a task in Blocked, by its slug: Tasks' board picker says where the rail's dot leads. */
export function useBlockedByBoard(host: string): ReadonlyMap<string, number> {
  const last = useSyncExternalStore(
    change => $blocked.listen(change),
    () => $blocked.get()
  )
  return last.host === host ? last.boards : NONE
}
