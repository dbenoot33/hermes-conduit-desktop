// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { BOARD_POLL_MS } from '../src/renderer/src/state/kanban'
import { COALESCE_MS, LIVE_BOARD_POLL_MS } from '../src/renderer/src/state/kanbanEvents'
import { setKanbanHost, useKanban } from '../src/renderer/src/state/useKanban'
import type { LiveSocketEvent } from '../src/shared/ipc'

/**
 * Another client can make another board current while this one shows no board of its own (desktop#1135): the poll then
 * reads the new board, so the view must follow it and not keep a filter the new board's tasks do not match.
 */

type Outcome = { ok: true; result: unknown } | { ok: false; error: string }
let current = 'seabag'
let boardsReads = 0
/** What the board shown has in Blocked. */
let blockedTasks: { id: string; title: string }[] = []
/** The next boards reads fail this many times, as a blip would. */
let boardsFails = 0
/** The board read carries `latest_event_id`, so the live stream opens. */
let liveBoard = false
/** Boards answers held back, so a test can deliver an older one after a newer switch. */
let heldBoards: (() => void)[] | null = null
/** A board answer held back, so a test can act while the poll's board read is out. */
let heldBoard: (() => void)[] | null = null
/** The window's live socket listener, as the main process would call it. */
let heard: ((event: LiveSocketEvent) => void) | null = null

const board = () => ({
  columns: [
    {
      name: 'todo',
      tasks:
        current === 'seabag'
          ? [{ id: 'a', title: 'Task a', assignee: 'work' }]
          : current === 'other'
            ? [{ id: 'b', title: 'Task b', assignee: 'atlas' }]
            : [{ id: 'c', title: 'Task c', assignee: 'work' }]
    },
    { name: 'blocked', tasks: blockedTasks },
    { name: 'done', tasks: [] }
  ],
  assignees: current === 'seabag' ? ['work'] : current === 'other' ? ['atlas'] : ['work'],
  ...(liveBoard ? { latest_event_id: 0 } : {})
})

const boards = () => ({
  current,
  boards: [
    { slug: 'seabag', name: 'SeaBag', total: 1, is_current: current === 'seabag' },
    { slug: 'other', name: 'Other', total: 1, is_current: current === 'other' },
    { slug: 'third', name: 'Third', total: 1, is_current: current === 'third' }
  ]
})

function answer(_host: string | null, path: string): Outcome | Promise<Outcome> {
  if (path.startsWith('/api/plugins/kanban/boards')) {
    boardsReads++
    if (boardsFails > 0) {
      boardsFails--
      return { ok: false, error: 'blip' }
    }
    if (heldBoards) {
      // The answer as it stood when the read went out, kept back until the test lets it land.
      const snapshot = boards()
      return new Promise<Outcome>(resolve => heldBoards!.push(() => resolve({ ok: true, result: snapshot })))
    }
    return { ok: true, result: boards() }
  }
  if (path.startsWith('/api/plugins/kanban/board')) {
    if (heldBoard) {
      const snapshot = board()
      return new Promise<Outcome>(resolve => heldBoard!.push(() => resolve({ ok: true, result: snapshot })))
    }
    return { ok: true, result: board() }
  }
  return { ok: true, result: {} }
}

/** A batch of task events on the live socket, as Hermes sends it. */
const deliver = (taskIds: string[], cursor: number) =>
  heard?.({ id: 'live-1', type: 'message', data: JSON.stringify({ events: taskIds.map(task_id => ({ task_id })), cursor }) })

beforeEach(() => {
  localStorage.clear()
  current = 'seabag'
  boardsReads = 0
  blockedTasks = []
  boardsFails = 0
  liveBoard = false
  heldBoards = null
  heldBoard = null
  heard = null
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: async (_method: string, path: string) => answer(null, path),
    liveOpen: async () => ({ ok: true, id: 'live-1' }),
    liveClose: () => {},
    onLive: (listener: (event: LiveSocketEvent) => void) => {
      heard = listener
      return () => {
        heard = null
      }
    }
  }
})

afterEach(() => vi.useRealTimers())

const currentSlug = (hook: { result: () => ReturnType<typeof useKanban> }) =>
  hook.result().lists[0]?.boards.find(row => row.current)?.slug ?? null

describe('a task blocked on another board (hermes-conduit issue 5543)', () => {
  it('shows in the picker as soon as the rail’s read finds it, with Tasks open', async () => {
    const { noteBlockedTasks } = await import('../src/renderer/src/state/blockedTasks')
    setKanbanHost('blocked-1')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    const blocked = () => hook.result().lists[0]?.boards.map(row => row.blocked)
    expect(blocked()).toEqual([undefined, undefined, undefined])
    act(() => noteBlockedTasks('blocked-1', [{ slug: 'other', name: 'Other', total: 1, current: false, blocked: 1 }]))
    expect(blocked()).toEqual([undefined, 1, undefined])
    hook.unmount()
  })

  it('asks for the counts at once when a task goes into Blocked on the board shown, and only then', async () => {
    vi.useFakeTimers()
    localStorage.setItem('conduit.kanbanBoard', 'seabag')
    setKanbanHost('blocked-2')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    const before = boardsReads
    // A change that leaves Blocked alone asks for nothing.
    current = 'other'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(before)
    blockedTasks = [{ id: 'z', title: 'Task z' }]
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(before + 1)
    hook.unmount()
  })
})

describe('the board another client makes current (desktop#1135)', () => {
  it('re-reads the boards when an unpinned board read changed, so the list names the new one', async () => {
    vi.useFakeTimers()
    const host = 'follow-1'
    setKanbanHost(host)
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    expect(hook.result().board?.columns[0]?.tasks.map(t => t.id)).toEqual(['a'])
    expect(boardsReads).toBe(1)
    // Another client makes Other current: the poll's next read brings Other's lanes.
    current = 'other'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(hook.result().board?.columns[0]?.tasks.map(t => t.id)).toEqual(['b'])
    expect(currentSlug(hook)).toBe('other')
    expect(boardsReads).toBe(2)
    hook.unmount()
  })

  it('asks the boards again on the next tick when the follow-up read failed', async () => {
    vi.useFakeTimers()
    setKanbanHost('follow-3')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    current = 'other'
    boardsFails = 1
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    // The board moved but the boards read was a blip: the list still names SeaBag.
    expect(hook.result().board?.columns[0]?.tasks.map(t => t.id)).toEqual(['b'])
    expect(currentSlug(hook)).toBe('seabag')
    // The next tick asks again, so the view does not keep the old board's filter for the session.
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(currentSlug(hook)).toBe('other')
    hook.unmount()
  })

  it('does not ask the boards again for a board the person picked', async () => {
    vi.useFakeTimers()
    setKanbanHost('follow-2')
    localStorage.setItem('conduit.kanbanBoard', 'seabag')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(boardsReads).toBe(1)
    // The pinned board reads change (a task moved); its board is the one picked, so the boards list is not asked.
    current = 'other'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(1)
    hook.unmount()
  })

  it('follows a switch the read after a change of one’s own is the first to see', async () => {
    vi.useFakeTimers()
    setKanbanHost('follow-patch')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    // Past the throttle, so the follow this read owes asks at once.
    await vi.advanceTimersByTimeAsync(6_000)
    current = 'other'
    await act(async () => {
      await hook.result().patch({ id: 'a' } as never, { status: 'todo' })
    })
    await settle()
    expect(currentSlug(hook)).toBe('other')
    expect(boardsReads).toBe(2)
    hook.unmount()
  })

  it('follows a switch the live stream’s batch brings, not only the poll’s read', async () => {
    vi.useFakeTimers()
    liveBoard = true
    setKanbanHost('follow-live')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    expect(boardsReads).toBe(1)
    // Past the follow throttle, so the batch's follow asks at once.
    await vi.advanceTimersByTimeAsync(6_000)
    current = 'other'
    act(() => deliver(['b'], 1))
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    await settle()
    expect(hook.result().board?.columns[0]?.tasks.map(t => t.id)).toEqual(['b'])
    expect(currentSlug(hook)).toBe('other')
    expect(boardsReads).toBe(2)
    hook.unmount()
  })

  it('does not let an older boards answer replace the list a newer read brought', async () => {
    vi.useFakeTimers()
    setKanbanHost('follow-late')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    expect(boardsReads).toBe(1)
    // The first switch's boards read goes out, and is held.
    await vi.advanceTimersByTimeAsync(6_000)
    heldBoards = []
    current = 'other'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(2)
    // The second switch, past the throttle, sends a second read.
    current = 'third'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(3)
    const [older, newer] = heldBoards!
    // The newer answer lands first, then the older: the older must not put Other back.
    await act(async () => newer!())
    await settle()
    expect(currentSlug(hook)).toBe('third')
    await act(async () => older!())
    await settle()
    expect(currentSlug(hook)).toBe('third')
    hook.unmount()
  })

  it('keeps the boards owed when an in-flight answer is overtaken by a newer switch', async () => {
    vi.useFakeTimers()
    liveBoard = true
    setKanbanHost('follow-race')
    const hook = renderHook(() => useKanban(true, true), undefined)
    await settle()
    // The socket opens, as it does in the app: from here the board's poll is the backstop, every 60 s.
    act(() => heard?.({ id: 'live-1', type: 'open' }))
    expect(currentSlug(hook)).toBe('seabag')
    // Past the throttle: the first switch's boards read goes out, and is held.
    await vi.advanceTimersByTimeAsync(6_000)
    heldBoards = []
    current = 'other'
    act(() => deliver(['b'], 1))
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    await settle()
    expect(boardsReads).toBe(2)
    expect(currentSlug(hook)).toBe('seabag')
    // A second switch lands while that answer is still out: within the throttle, its follow is owed, not sent.
    current = 'third'
    act(() => deliver(['c'], 2))
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    await settle()
    expect(hook.result().board?.columns[0]?.tasks.map(t => t.id)).toEqual(['c'])
    expect(boardsReads).toBe(2)
    // The older answer names Other though the board is now Third. It must not call the question answered, or the
    // stale list would stay for the session.
    const releases = heldBoards!
    heldBoards = null
    await act(async () => releases.forEach(release => release()))
    await settle()
    // The read that went out before the second switch still throttles the tick at the poll's pace; with the stream up,
    // the tick after it comes at the 60 s backstop and asks again.
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(boardsReads).toBe(2)
    await vi.advanceTimersByTimeAsync(LIVE_BOARD_POLL_MS)
    await settle()
    expect(currentSlug(hook)).toBe('third')
    expect(boardsReads).toBe(3)
    hook.unmount()
  })

  it('keeps the boards owed when a direct read overtakes the follow and fails', async () => {
    vi.useFakeTimers()
    liveBoard = true
    setKanbanHost('follow-overtaken')
    const hook = renderHook((p: { connected: boolean }) => useKanban(p.connected, true), { connected: true })
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    // Past the throttle: a switch's boards read goes out, and is held.
    await vi.advanceTimersByTimeAsync(6_000)
    heldBoards = []
    current = 'other'
    act(() => deliver(['b'], 1))
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    await settle()
    expect(boardsReads).toBe(2)
    expect(currentSlug(hook)).toBe('seabag')
    // Reconnecting starts a boards read of its own, and that one is a blip.
    boardsFails = 1
    heldBoard = []
    hook.rerender({ connected: false })
    hook.rerender({ connected: true })
    expect(boardsReads).toBe(3)
    // The held answer lands after that read started: it applied no list, so the follow stays owed, and the newer
    // read's failure must not count as its answer either.
    const [releaseBoards] = heldBoards!
    heldBoards = null
    await act(async () => releaseBoards!())
    await settle()
    const releases = heldBoard!
    heldBoard = null
    await act(async () => releases.forEach(release => release()))
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    // The next tick asks the boards again, so the old board's filter does not stay for the session.
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(currentSlug(hook)).toBe('other')
    expect(boardsReads).toBe(4)
    hook.unmount()
  })

  it('counts an overtaken follow as answered when the newer read applied a fresh list', async () => {
    vi.useFakeTimers()
    liveBoard = true
    setKanbanHost('follow-overtaken-ok')
    const hook = renderHook((p: { connected: boolean }) => useKanban(p.connected, true), { connected: true })
    await settle()
    expect(currentSlug(hook)).toBe('seabag')
    // Past the throttle: a switch's boards read goes out, and is held.
    await vi.advanceTimersByTimeAsync(6_000)
    heldBoards = []
    current = 'other'
    act(() => deliver(['b'], 1))
    await vi.advanceTimersByTimeAsync(COALESCE_MS)
    await settle()
    expect(boardsReads).toBe(2)
    expect(currentSlug(hook)).toBe('seabag')
    // Reconnecting starts a boards read of its own, and this one brings the new list in place. Its board read is held
    // too, so the poll's tick cannot ask anything of its own until both answers are in.
    const [releaseFollow] = heldBoards!
    heldBoards = null
    heldBoard = []
    hook.rerender({ connected: false })
    hook.rerender({ connected: true })
    await settle()
    expect(boardsReads).toBe(3)
    expect(currentSlug(hook)).toBe('other')
    // The held answer lands after that read applied its list: the read that overtook it did answer the question, so
    // the follow is settled instead of owed.
    await act(async () => releaseFollow!())
    await settle()
    expect(currentSlug(hook)).toBe('other')
    const releases = heldBoard!
    heldBoard = null
    await act(async () => releases.forEach(release => release()))
    await settle()
    // Nothing is owed, so the next tick does not ask the boards again.
    await vi.advanceTimersByTimeAsync(LIVE_BOARD_POLL_MS)
    await settle()
    expect(currentSlug(hook)).toBe('other')
    expect(boardsReads).toBe(3)
    hook.unmount()
  })
})

describe('the board another client makes current, drawn (desktop#1135)', () => {
  const draw = async () => {
    const path = '../src/renderer/src/components/KanbanBoard.tsx'
    const { KanbanBoard } = (await import(/* @vite-ignore */ path)) as { KanbanBoard: unknown }
    const element = document.createElement('div')
    document.body.append(element)
    const root = createRoot(element)
    act(() =>
      root.render(
        createElement(KanbanBoard as never, {
          connected: true,
          bots: [
            { name: 'work', title: 'Work' },
            { name: 'atlas', title: 'Atlas' }
          ],
          tiles: [],
          segment: null,
          focus: null,
          onFocused: undefined
        } as never)
      )
    )
    await settle()
    return { element, root }
  }
  const laneNames = (element: HTMLElement) => [...element.querySelectorAll('section.lane')].map(lane => lane.getAttribute('aria-label'))
  const who = (element: HTMLElement) => element.querySelector('.board-who')?.textContent ?? ''

  it('leaves the old board’s Assigned to filter behind when the poll switches boards', async () => {
    vi.useFakeTimers()
    setKanbanHost('follow-drawn')
    const { element, root } = await draw()
    // Assigned to: work, whose only task is on SeaBag. Done is empty, so it folds out of the board.
    act(() => (element.querySelector('.board-who') as HTMLElement).click())
    await vi.advanceTimersByTimeAsync(100)
    await settle()
    const option = [...document.querySelectorAll('[role="option"]')].find(row => row.textContent === 'Work') as HTMLElement | undefined
    expect(option).toBeDefined()
    act(() => option!.click())
    await vi.advanceTimersByTimeAsync(100)
    await settle()
    expect(who(element)).toContain('Work')
    expect(laneNames(element)).toEqual(['To Do'])
    // Another client makes Other current: its task is atlas's, so the old filter would empty every lane.
    current = 'other'
    await vi.advanceTimersByTimeAsync(BOARD_POLL_MS)
    await settle()
    expect(who(element)).toContain('Anyone')
    expect(laneNames(element)).toEqual(['To Do'])
    expect(element.querySelector('section.lane[aria-label="To Do"] button.card')?.textContent).toContain('Task b')
    act(() => root.unmount())
    element.remove()
  })

  it('leads from the rail’s dot to a task blocked on another board: a dot on the picker, not for the board shown', async () => {
    const { noteBlockedTasks } = await import('../src/renderer/src/state/blockedTasks')
    setKanbanHost('blocked-drawn')
    const { element, root } = await draw()
    const row = (slug: string, blocked: number) => ({ slug, name: slug, total: 1, current: false, blocked })
    const picker = () => element.querySelector('.board-picker:not(.board-who)')
    const named = () => element.querySelector('[aria-label="Board, 2 blocked"]')
    act(() => noteBlockedTasks('blocked-drawn', [row('seabag', 1)]))
    expect(picker()?.querySelector('.wait-dot')).toBeNull()
    act(() => noteBlockedTasks('blocked-drawn', [row('seabag', 1), row('other', 2)]))
    expect(picker()?.querySelector('.wait-dot')).not.toBeNull()
    expect(named()).not.toBeNull()
    act(() => root.unmount())
    element.remove()
  })

  it('carries the rail’s dot on Tasks’ Board tab while Scheduled shows', async () => {
    const path = '../src/renderer/src/components/Tasks.tsx'
    const { Tasks } = (await import(/* @vite-ignore */ path)) as { Tasks: unknown }
    const element = document.createElement('div')
    document.body.append(element)
    const root = createRoot(element)
    const tab = (name: string) => [...element.querySelectorAll<HTMLElement>('[role="tab"]')].find(b => b.textContent === name)!
    act(() => root.render(createElement(Tasks as never, { blockedTasks: 2, connected: false, bots: [], profile: null, onProfile: () => {}, onOpenRun: () => {} } as never)))
    await settle()
    expect(tab('Board').querySelector('.wait-dot')).toBeNull()
    act(() => tab('Scheduled').click())
    await settle()
    expect(tab('Board').querySelector('.wait-dot')).not.toBeNull()
    expect(tab('Board').getAttribute('aria-label')).toBe('Board, 2 blocked')
    act(() => root.unmount())
    element.remove()
  })
})
