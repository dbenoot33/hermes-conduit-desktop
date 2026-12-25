// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import { renderHook } from './hookHarness'
import { isUnread, type ChatMarks } from '../src/renderer/src/state/chatMarks'
import { openRowIn, readRowFor, useOpenChatRead } from '../src/renderer/src/state/openChatRead'
import type { ChatRow } from '../src/renderer/src/state/chats'

/** A chat Hermes tracks (it has a read watermark), unless `readAt` is null: never tracked. */
const row = (id: string, activeAt: number, unread = false, readAt: number | null = 1): ChatRow => ({
  id,
  title: id,
  activeAt,
  pinned: false,
  unread,
  readAt: readAt ?? undefined
})

interface Props {
  openId: string | null
  openRow: ChatRow | undefined
}

/** The hook as App drives it: marks kept here, Hermes' flag writes recorded. */
function mount(start: Props) {
  let marks: ChatMarks = { stars: [], seen: {}, baseline: 1000, unread: [] }
  const writes: [string, boolean][] = []
  const updateMarks = (change: (current: ChatMarks) => ChatMarks) => {
    marks = change(marks)
  }
  const writeUnread = (r: ChatRow, unread: boolean) => void writes.push([r.id, unread])
  const hook = renderHook((p: Props) => useOpenChatRead(p.openId, p.openRow, marks, updateMarks, writeUnread), start)
  // App renders again with the marks a change saved; so does this.
  let shown = start
  const show = (next: Props) => {
    shown = next
    hook.rerender(next)
  }
  show(start)
  const toggle = (r: ChatRow) => {
    act(() => hook.result()(r))
    show(shown)
  }
  return { show, toggle, unmount: hook.unmount, marks: () => marks, writes }
}

describe('the row App reads for the open chat (issue 527)', () => {
  it('finds a voice or auto-archived row the plain chat list leaves out', () => {
    const voiceRow = row('voice-1', 2000, true)
    // App reads from `listedRows` (withVoice), while `list.rows` has no such row.
    expect(openRowIn([row('a', 1000)], 'voice-1')).toBeUndefined()
    expect(openRowIn([row('a', 1000), voiceRow], 'voice-1')).toBe(voiceRow)
    expect(openRowIn([voiceRow], null)).toBeUndefined()
  })

  it('falls back to the plain list for chats the listed rows filter out', () => {
    const workRow = row('work-1', 3000)
    expect(readRowFor([], [workRow], 'work-1')).toBe(workRow)
    expect(readRowFor([workRow], [], 'work-1')).toBe(workRow)
    expect(readRowFor([], [workRow], null)).toBeUndefined()
  })
})

describe('the open chat’s read state', () => {
  it('reads the open chat as read, its new activity too', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    expect(isUnread(t.marks(), row('a', 2000))).toBe(false)
    t.show({ openId: 'a', openRow: row('a', 3000, true) })
    expect(isUnread(t.marks(), row('a', 3000, true))).toBe(false)
    expect(t.writes).toEqual([['a', false]])
    t.unmount()
  })

  it('keeps the open chat unread once marked, through Hermes’ flag and new activity, until another chat opens', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    t.toggle(row('a', 2000))
    expect(t.writes).toEqual([['a', true]])
    expect(isUnread(t.marks(), row('a', 2000))).toBe(true)

    // Hermes' flag comes back on the next list read, then a new reply lands: still unread, nothing cleared.
    t.show({ openId: 'a', openRow: row('a', 2000, true) })
    t.show({ openId: 'a', openRow: row('a', 3000, true) })
    expect(isUnread(t.marks(), row('a', 3000, true))).toBe(true)
    expect(t.writes).toEqual([['a', true]])

    // Leaving keeps it unread; opening it again reads it.
    t.show({ openId: 'b', openRow: row('b', 900) })
    expect(isUnread(t.marks(), row('a', 3000, true))).toBe(true)
    t.show({ openId: 'a', openRow: row('a', 3000, true) })
    expect(isUnread(t.marks(), row('a', 3000, true))).toBe(false)
    expect(t.writes).toEqual([['a', true], ['a', false]])
    t.unmount()
  })

  it('ends the hold when nothing is open, as with another host’s chat docked over it, and reads the chat on its return', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    t.toggle(row('a', 2000))
    t.show({ openId: null, openRow: undefined })
    t.show({ openId: null, openRow: undefined })
    expect(isUnread(t.marks(), row('a', 2000))).toBe(true)
    t.show({ openId: 'a', openRow: row('a', 2000, true) })
    expect(isUnread(t.marks(), row('a', 2000, true))).toBe(false)
    expect(t.writes).toEqual([['a', true], ['a', false]])
    t.unmount()
  })

  it('keeps the mark through a list read that briefly lacks the open chat’s row', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    t.toggle(row('a', 2000))
    t.show({ openId: 'a', openRow: undefined })
    t.show({ openId: 'a', openRow: row('a', 2000, true) })
    expect(isUnread(t.marks(), row('a', 2000, true))).toBe(true)
    expect(t.writes).toEqual([['a', true]])
    t.unmount()
  })

  it('reads the open chat again when it is marked read by hand', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    t.toggle(row('a', 2000))
    t.show({ openId: 'a', openRow: row('a', 2000, true) })
    t.toggle(row('a', 2000, true))
    expect(isUnread(t.marks(), row('a', 2000, true))).toBe(false)
    expect(t.writes).toEqual([['a', true], ['a', false]])
    // And reads as it goes again, as before the mark.
    t.show({ openId: 'a', openRow: row('a', 3000) })
    expect(isUnread(t.marks(), row('a', 3000))).toBe(false)
    t.unmount()
  })

  it('marks a chat on Hermes when it draws read though Hermes flags its activity (hermes-conduit#5359)', () => {
    let marks: ChatMarks = { stars: [], seen: {}, baseline: 1000, unread: [] }
    const writes: [string, boolean][] = []
    // A running turn's dot is held back: the row draws read, so the menu offers Mark as unread.
    const hook = renderHook(
      () => useOpenChatRead(null, undefined, marks, change => void (marks = change(marks)), (r, unread) => void writes.push([r.id, unread]), true, () => false),
      {}
    )
    act(() => hook.result()(row('b', 2000, true)))
    expect(marks.unread).toEqual(['default\tb'])
    // Hermes holds the mark already (watermark 0): not written again.
    act(() => hook.result()(row('c', 2000, true, 0)))
    expect(writes).toEqual([['b', true]])
    hook.unmount()
  })

  it('leaves the open chat’s own read state alone when another chat is marked', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000) })
    t.toggle(row('b', 900))
    expect(isUnread(t.marks(), row('b', 900))).toBe(true)
    t.show({ openId: 'a', openRow: row('a', 3000) })
    expect(isUnread(t.marks(), row('a', 3000))).toBe(false)
    t.unmount()
  })
})

describe('a read shared with the other devices (issue 3492)', () => {
  it('writes an untracked chat read once per activity, so the phone and Hermes see it read', () => {
    const t = mount({ openId: 'a', openRow: row('a', 2000, false, null) })
    expect(t.writes).toEqual([['a', false]])
    // A list read that doesn't report the watermark yet writes nothing again for the same activity.
    t.show({ openId: 'a', openRow: { ...row('a', 2000, false, null), title: 'renamed' } })
    expect(t.writes).toEqual([['a', false]])
    t.show({ openId: 'a', openRow: row('a', 3000, false, null) })
    expect(t.writes).toEqual([['a', false], ['a', false]])
    // Tracked now: only Hermes' flag asks for a write.
    t.show({ openId: 'a', openRow: row('a', 4000, false, 3500) })
    expect(t.writes).toEqual([['a', false], ['a', false]])
  })

  it('shares Mark as read on an untracked chat too', () => {
    const t = mount({ openId: null, openRow: undefined })
    t.toggle(row('b', 2000, false, null))
    expect(t.writes).toEqual([['b', false]])
  })

  it('writes a refused share again for the same activity', async () => {
    let marks: ChatMarks = { stars: [], seen: {}, baseline: 1000, unread: [] }
    const writes: [string, boolean][] = []
    let accept = false
    const updateMarks = (change: (current: ChatMarks) => ChatMarks) => {
      marks = change(marks)
    }
    const writeUnread = (r: ChatRow, unread: boolean) => {
      writes.push([r.id, unread])
      return Promise.resolve(accept)
    }
    const untracked = row('a', 2000, false, null)
    const hook = renderHook((p: Props) => useOpenChatRead(p.openId, p.openRow, marks, updateMarks, writeUnread), {
      openId: 'a',
      openRow: untracked
    })
    await act(async () => {})
    accept = true
    hook.rerender({ openId: null, openRow: undefined })
    hook.rerender({ openId: 'a', openRow: untracked })
    await act(async () => {})
    hook.rerender({ openId: null, openRow: undefined })
    hook.rerender({ openId: 'a', openRow: untracked })
    expect(writes).toEqual([['a', false], ['a', false]])
  })

  it('retries a refused share when the gateway comes back, without navigating', async () => {
    let marks: ChatMarks = { stars: [], seen: {}, baseline: 1000, unread: [] }
    const writes: string[] = []
    let accept = false
    const updateMarks = (change: (current: ChatMarks) => ChatMarks) => {
      marks = change(marks)
    }
    const writeUnread = (r: ChatRow) => {
      writes.push(r.id)
      return Promise.resolve(accept)
    }
    const untracked = row('a', 2000, false, null)
    const hook = renderHook((p: { openRow: ChatRow | undefined; revive: boolean }) =>
      useOpenChatRead(p.openRow ? 'a' : null, p.openRow, marks, updateMarks, writeUnread, p.revive), {
        openRow: untracked,
        revive: false
      })
    await act(async () => {})
    expect(writes).toEqual(['a'])
    accept = true
    hook.rerender({ openRow: untracked, revive: true })
    await act(async () => {})
    expect(writes).toEqual(['a', 'a'])
    hook.rerender({ openRow: untracked, revive: false })
    hook.rerender({ openRow: untracked, revive: true })
    await act(async () => {})
    expect(writes).toHaveLength(2)
  })
})
