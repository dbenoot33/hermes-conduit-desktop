import { describe, expect, it } from 'vitest'
import type { ChatMarks } from '../src/renderer/src/state/chatMarks'
import { isUnread } from '../src/renderer/src/state/chatMarks'
import type { ChatRow } from '../src/renderer/src/state/chats'
import { hiddenRowCandidates, holdRunningTurns, lastVisiblePath, parseLastVisible, parseRunning, readHiddenOnly, type RowRead } from '../src/renderer/src/state/hiddenRows'

const row = (id: string, activeAt: number, extra: Partial<ChatRow> = {}): ChatRow => ({ id, title: id, activeAt, pinned: false, ...extra })
const marks = (seen: Record<string, number>, unread: string[] = []): ChatMarks => ({ stars: [], seen, baseline: 0, unread })

describe('hidden rows (hermes-conduit#3594)', () => {
  it('reads a chat that only got rows it does not show since it was seen', () => {
    const bot = row('bot', 200_000)
    const before = marks({ 'default\tbot': 100_000 })
    expect(isUnread(before, bot)).toBe(true)
    expect(hiddenRowCandidates(before, [bot])).toEqual([bot])
    // The newest shown row landed at 90 s, before the chat was seen at 100 s.
    const after = readHiddenOnly(before, [bot], { bot: 90 })
    expect(after.seen['default\tbot']).toBe(200_000)
    expect(isUnread(after, bot)).toBe(false)
    // Hermes' own flag moved with the activity too: still read here.
    expect(isUnread(after, { ...bot, unread: true, readAt: 50_000 })).toBe(false)
  })

  it('keeps a chat unread when a shown row is newer, and leaves marks alone', () => {
    const bot = row('bot', 200_000)
    const before = marks({ 'default\tbot': 100_000 })
    expect(readHiddenOnly(before, [bot], { bot: 150 })).toBe(before)
    const marked = marks({ 'default\tbot': 100_000 }, ['default\tbot'])
    expect(hiddenRowCandidates(marked, [bot])).toEqual([])
    expect(readHiddenOnly(marked, [bot], { bot: null })).toBe(marked)
    // Marked unread on another device: Hermes' watermark 0.
    const elsewhere = { ...bot, unread: true, readAt: 0 }
    expect(hiddenRowCandidates(before, [elsewhere])).toEqual([])
    expect(readHiddenOnly(before, [elsewhere], { bot: null })).toBe(before)
  })

  it('reads a chat that shows no row at all, and skips chats it was not told about', () => {
    const before = marks({ 'work\tquiet': 10_000 })
    const quiet = row('quiet', 20_000, { profile: 'work' })
    const after = readHiddenOnly(before, [quiet, row('other', 30_000)], { quiet: null })
    expect(after.seen).toEqual({ 'work\tquiet': 20_000 })
  })

  it('parses the reply and names the profile', () => {
    expect(parseLastVisible({ ok: true, sessions: { a: 12.5, b: null, c: 'x' } })).toEqual({ a: 12.5, b: null })
    expect(parseLastVisible({ ok: false })).toBeNull()
    expect(lastVisiblePath('default')).toBe('/api/plugins/conduit_push/sessions/last-visible')
    expect(lastVisiblePath('work bot')).toBe('/api/plugins/conduit_push/sessions/last-visible?profile=work%20bot')
  })

  it("counts a read on another device as the last look", () => {
    const bot = row('bot', 200_000, { readAt: 150_000 })
    const before = marks({ 'default\tbot': 100_000 })
    // Shown at 120 s: after the look here, before the read on the phone.
    expect(readHiddenOnly(before, [bot], { bot: 120 }).seen['default\tbot']).toBe(200_000)
  })
})

describe('a running turn (hermes-conduit#5359)', () => {
  const none = new Set<string>()
  const reads = (shownAt: number | null, running: boolean) => new Map<string, RowRead>([['default\tbot', { shownAt, running }]])
  const before = marks({ 'default\tbot': 100_000 })
  const noted = row('bot', 300_000, { unread: true, readAt: 90_000 })

  it('keeps the dot off while the host or the registry says the chat is running', () => {
    expect(isUnread(before, noted)).toBe(true)
    expect(isUnread(holdRunningTurns(before, [noted], reads(90, true), none, none), noted)).toBe(false)
    expect(isUnread(holdRunningTurns(before, [noted], reads(90, false), new Set(['bot']), none), noted)).toBe(false)
  })

  it('lets the dot light once nothing says it is running', () => {
    expect(holdRunningTurns(before, [noted], reads(300, false), none, none)).toBe(before)
  })

  it('keeps an earlier unseen reply and a chat marked unread lit', () => {
    expect(isUnread(holdRunningTurns(before, [noted], reads(150, true), none, none), noted)).toBe(true)
    const marked = marks({ 'default\tbot': 100_000 }, ['default\tbot'])
    expect(isUnread(holdRunningTurns(marked, [noted], reads(90, true), none, none), noted)).toBe(true)
    const elsewhere = { ...noted, readAt: 0 }
    expect(isUnread(holdRunningTurns(before, [elsewhere], reads(null, true), none, none), elsewhere)).toBe(true)
  })

  it('keeps a reply Hermes flags lit when it came before this computer was set up', () => {
    // Read elsewhere at 100 s, replied at 150 s; this computer's baseline is 200 s.
    const fresh: ChatMarks = { ...marks({}), baseline: 200_000 }
    const replied = row('bot', 300_000, { unread: true, readAt: 100_000 })
    expect(isUnread(holdRunningTurns(fresh, [replied], reads(150, true), none, none), replied)).toBe(true)
    // Nothing since that read but this turn's notes: held. Never tracked by Hermes: the baseline stands in.
    expect(isUnread(holdRunningTurns(fresh, [replied], reads(90, true), none, none), replied)).toBe(false)
    const untracked = row('bot', 300_000)
    expect(isUnread(holdRunningTurns(fresh, [untracked], reads(150, true), none, none), untracked)).toBe(false)
  })

  it('keeps that reply unread once the turn ends without showing anything new', () => {
    const fresh: ChatMarks = { ...marks({}), baseline: 200_000 }
    const replied = row('bot', 300_000, { unread: true, readAt: 100_000 })
    expect(isUnread(readHiddenOnly(fresh, [replied], { bot: 150 }), replied)).toBe(true)
    // Read elsewhere after the reply, or never tracked by Hermes: only hidden rows are new, so it reads.
    const readSince = row('bot', 300_000, { unread: true, readAt: 160_000 })
    expect(isUnread(readHiddenOnly(fresh, [readSince], { bot: 150 }), readSince)).toBe(false)
    const untracked = row('bot', 300_000)
    expect(isUnread(readHiddenOnly(fresh, [untracked], { bot: 150 }), untracked)).toBe(false)
  })

  it('holds nothing for a chat waiting on the user, or one the host has not answered for', () => {
    expect(holdRunningTurns(before, [noted], reads(90, true), none, new Set(['bot']))).toBe(before)
    expect(holdRunningTurns(before, [noted], new Map(), new Set(['bot']), none)).toBe(before)
  })

  it('reads the running chats from the reply, or none from a plugin that does not say', () => {
    expect(parseRunning({ ok: true, sessions: {}, running: ['a', 3] })).toEqual(new Set(['a']))
    expect(parseRunning({ ok: true, sessions: {} })).toBeNull()
  })
})
