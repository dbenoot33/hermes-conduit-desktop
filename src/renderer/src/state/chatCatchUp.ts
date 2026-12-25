/**
 * Rows another process wrote into the open chat. A turn the gateway hosts
 * (a scheduled job's hidden turn, a platform's) runs outside the dashboard's
 * session host, so this socket hears none of its events, and a note is a
 * stored row with no event at all. The dashboard only says the store moved
 * (`sessions.changed`), so the open chat asks for its newest stored row
 * then, and when the window comes back to the front, and reads itself again
 * when that row is one it hasn't drawn (hermes-conduit's map entry "A chat
 * while it opens"; the phone's ChatSync does the same from the catalog's
 * stored counts).
 */
import { storedRow } from './longChat'
import { fromHistory } from './transcript'
import type { HistoryRow, TranscriptState, UserItem } from './transcript'

type Http = (method: 'GET', path: string) => Promise<unknown>

/** How long the open chat waits after the store moved, so a burst of writes asks once. */
export const CATCH_UP_SETTLE_MS = 1_500
/** The window coming forward asks at most this often. */
export const CATCH_UP_FOCUS_MS = 5_000
/** A chat another process keeps writing to is read again at most this often. */
export const CATCH_UP_RELOAD_MS = 10_000

/** The newest stored row id among these rows, or null when none carries one. */
export function tipOf(rows: readonly HistoryRow[] | null | undefined): number | null {
  let tip: number | null = null
  for (const row of rows ?? []) {
    const id = row.row_id
    if (typeof id === 'number' && Number.isFinite(id) && (tip === null || id > tip)) tip = id
  }
  return tip
}

/** The chat's newest stored row id, read from one row of its REST transcript. */
export async function newestRowId(http: Http, storedId: string, profile?: string): Promise<number | null> {
  const scope = profile && profile !== 'default' ? `&profile=${encodeURIComponent(profile)}` : ''
  const answer = (await http('GET', `/api/sessions/${encodeURIComponent(storedId)}/messages?order=latest&limit=1&include_compacted=true&inline_images=false${scope}`)) as {
    messages?: unknown
  } | null
  return tipOf(Array.isArray(answer?.messages) ? (answer.messages as HistoryRow[]).map(storedRow) : [])
}

/**
 * What the newest stored row means for the open chat.
 *
 * `drawn` is the newest row the transcript accounts for (null: none known,
 * so the first answer only sets it). A turn this window followed live drew
 * its rows from events, which carry no row ids, so the rows it stored are
 * `adopt`ed, not read again. Rows another process wrote meanwhile ride
 * along unread until the store next moves without a turn of ours.
 */
export function catchUpStep(tip: number | null, drawn: number | null, followedLive: boolean): 'none' | 'adopt' | 'reload' {
  if (tip === null) return 'none'
  if (drawn === null) return 'adopt'
  if (tip <= drawn) return 'none'
  return followedLive ? 'adopt' : 'reload'
}

/**
 * Whether reading the chat again would draw over something the stored rows don't have yet: a turn
 * running here is followed live, and a send on its way or waiting in the queue's dock draws its own row.
 */
export function readOver(state: TranscriptState): boolean {
  return state.running || !!state.held?.length || state.items.some(item => item.kind === 'user' && item.pending)
}

/*
 * A turn another app started in the open chat (hermes-conduit 3553). Hermes
 * streams its reply to every window of the chat but announces the message
 * that began it to none (its gateway sends no `user.message`), so the chat
 * showed Hermes working, and then the reply, under no message. Hermes
 * stores the message before the turn's first model call, so the chat reads
 * its newest stored rows (`ELSEWHERE_ROWS` of them) a moment after the start, and again while the
 * message isn't stored yet, and draws it where the turn began.
 */

/**
 * The waits before each read, the first from the start and each next from the read before (reads at
 * about 0.7, 2.2 and 5.2 s), while the message isn't stored yet. One not drawn by the last, or by the
 * turn's end, is read with the chat once the turn ends.
 */
export const ELSEWHERE_READS_MS = [700, 1_500, 3_000]

/**
 * The turn-end read of a message another app sent: read now, and again after the wait `read` answers
 * (another read was running, or the chat is still busy), until it answers none or `wanted` says the
 * read no longer is (the chat changed or closed, or a read took it).
 */
export function readUntilAnswered(
  read: () => Promise<number | null>,
  wanted: () => boolean,
  schedule: (again: () => void, ms: number) => void = (again, ms) => void setTimeout(again, ms)
): void {
  const step = () => {
    if (!wanted()) return
    // A read that fails stops the loop, as one that answers nothing does.
    read().then(again => {
      if (again !== null) schedule(step, again)
    }).catch(() => undefined)
  }
  step()
}

/** Whether a turn starting now is another app's: nothing this window sent is on its way, held or named to start. */
export function startsElsewhere(state: TranscriptState): boolean {
  return !state.running && !state.held?.length && !state.readStarted?.length && !state.items.some(item => item.kind === 'user' && item.pending)
}

/** The stored row a transcript key names, or null for a row drawn live. */
function rowOf(key: string): number | null {
  const match = /^row-(\d+)$/.exec(key)
  return match ? Number(match[1]) : null
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ')

/**
 * The message that began the turn running now, from the newest stored rows: the newest row with
 * words, when it's a stored user message. A reply after it means this turn's message isn't stored yet
 * (the newest message is an earlier turn's) or the turn is past it, and its rows are read when it ends.
 */
export function messageStartingTurn(rows: readonly HistoryRow[]): UserItem | null {
  const items = fromHistory(rows.map(storedRow))
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'assistant' && (item.commentaryOf || !item.text.trim())) continue
    if (item.kind !== 'user' && item.kind !== 'assistant') continue
    return item.kind === 'user' && !item.steer && rowOf(item.key) !== null ? item : null
  }
  return null
}

/**
 * The transcript with another app's message drawn where the running turn began: 'shown' when it's drawn
 * already (by its stored row, or as the message this window sent a moment before without one), 'notYet'
 * when the chat has drawn it, or a newer row, before this turn. `tip` is the newest stored row the
 * transcript accounts for.
 */
export function drawFromElsewhere(state: TranscriptState, item: UserItem, tip: number | null): TranscriptState | 'shown' | 'notYet' {
  const row = rowOf(item.key)
  if (row === null) return 'notYet'
  if (state.items.some(shown => shown.key === item.key)) return 'shown'
  if ((tip !== null && row <= tip) || state.items.some(shown => (rowOf(shown.key) ?? -1) > row)) return 'notYet'
  let latest = -1
  for (let i = state.items.length - 1; i >= 0; i--) {
    if (state.items[i]!.kind === 'user') {
      latest = i
      break
    }
  }
  const last = latest >= 0 ? (state.items[latest] as UserItem) : null
  if (last && rowOf(last.key) === null && !state.items.slice(latest + 1).some(i => i.kind === 'assistant' && !i.commentaryOf) && words(last.text) === words(item.text))
    return 'shown'
  const at = Math.min(state.turnFrom ?? state.items.length, state.items.length)
  const turnFrom = state.turnFrom === undefined ? undefined : at + 1
  return { ...state, items: [...state.items.slice(0, at), item, ...state.items.slice(at)], turnFrom }
}


/** How many of the chat's newest stored rows are read for the message. */
export const ELSEWHERE_ROWS = 20

/** The chat's newest stored rows, oldest first, for the message of a turn another app started. */
export async function rowsForElsewhere(http: Http, storedId: string, profile?: string): Promise<HistoryRow[]> {
  const scope = profile && profile !== 'default' ? `&profile=${encodeURIComponent(profile)}` : ''
  const answer = (await http(
    'GET',
    `/api/sessions/${encodeURIComponent(storedId)}/messages?order=latest&limit=${ELSEWHERE_ROWS}&include_compacted=true&inline_images=false${scope}`
  )) as { messages?: unknown } | null
  return Array.isArray(answer?.messages) ? (answer.messages as HistoryRow[]).map(storedRow) : []
}
