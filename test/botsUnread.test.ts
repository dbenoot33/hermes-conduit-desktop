// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import { botUnread, loadBotsSeen, markBotSeen, mergeBotsSeen, roomUnread, saveBotsSeen, seeBot, seedRooms, seeRoom, useSeesBotChat, useShownBot, type BotsSeen } from '../src/renderer/src/state/botsUnread'
import { rowsFromResponse } from '../src/renderer/src/state/chats'
import { farChatWindow } from '../src/renderer/src/state/farChatWindow'

const seen = (): BotsSeen => ({ baseline: 1000, bots: {}, rooms: {} })
const host = 'https://home.example'

describe("the bots list's unread dots (hermes-conduit issue 4349)", () => {
  beforeEach(() => localStorage.clear())

  it('reads a Bot Chat from before the first look as read, and a newer reply as unread until seen', () => {
    let s = seen()
    expect(botUnread(s, host, { name: 'Atlas', botChatId: 'c1', lastActive: 900 })).toBe(false)
    expect(botUnread(s, host, { name: 'Atlas', botChatId: 'c1', lastActive: 2000 })).toBe(true)
    expect(botUnread(s, host, { name: 'Atlas', botChatId: 'c1', lastActive: 2000 }, true)).toBe(false)
    s = seeBot(s, host, 'Atlas', 2000)
    expect(botUnread(s, host, { name: 'atlas', botChatId: 'c1', lastActive: 2000 })).toBe(false)
    expect(botUnread(s, host, { name: 'Atlas', botChatId: 'c1', lastActive: 3000 })).toBe(true)
    // Another dashboard's bot of the same name keeps its own.
    expect(botUnread(s, 'https://far.example', { name: 'Atlas', botChatId: 'c1', lastActive: 2000 })).toBe(true)
    expect(seeBot(s, host, 'Atlas', 1500)).toBe(s)
    expect(botUnread(s, host, { name: 'Quiet' })).toBe(false)
  })

  it('starts a room read at what it held when first listed, and dots it for later messages until seen', () => {
    let s = seedRooms(seen(), host, [{ roomId: 'r1', latestSeq: 10 }, { roomId: 'r2' }])
    expect(roomUnread(s, host, { roomId: 'r1', latestSeq: 10 })).toBe(false)
    expect(roomUnread(s, host, { roomId: 'r2', latestSeq: 4 })).toBe(false)
    expect(seedRooms(s, host, [{ roomId: 'r1', latestSeq: 12 }])).toBe(s)
    expect(roomUnread(s, host, { roomId: 'r1', latestSeq: 12 })).toBe(true)
    expect(roomUnread(s, host, { roomId: 'r1', latestSeq: 12 }, true)).toBe(false)
    s = seeRoom(s, host, 'r1', 12)
    expect(roomUnread(s, host, { roomId: 'r1', latestSeq: 12 })).toBe(false)
    expect(seeRoom(s, host, 'r1', 3)).toBe(s)
  })

  it('keeps its baseline and marks across a relaunch', () => {
    const first = loadBotsSeen(5000)
    expect(first.baseline).toBe(5000)
    saveBotsSeen(seeRoom(seeBot(first, host, 'Atlas', 6000), host, 'r1', 2))
    const again = loadBotsSeen(9000)
    expect(again.baseline).toBe(5000)
    expect(botUnread(again, host, { name: 'Atlas', botChatId: 'c1', lastActive: 6000 })).toBe(false)
    expect(roomUnread(again, host, { roomId: 'r1', latestSeq: 3 })).toBe(true)
  })

  it("keeps another window's marks when two write", () => {
    const mine = seeBot(seen(), host, 'Atlas', 2000)
    const theirs = seeRoom(seeBot(seen(), host, 'Atlas', 1500), host, 'r1', 7)
    const both = mergeBotsSeen(theirs, mine)
    expect(both.bots[`${host}\tatlas`]).toBe(2000)
    expect(both.rooms[`${host}\tr1`]).toBe(7)
  })

  it('leaves a bot with no Bot Chat without a dot, whatever its other chats did', () => {
    expect(botUnread(seen(), host, { name: 'Atlas', lastActive: 5000 })).toBe(false)
  })

  it("saves a chat window's mark at once and tells this window", () => {
    saveBotsSeen(seen())
    let told = 0
    const listen = () => told++
    window.addEventListener('conduit:bots-seen', listen)
    markBotSeen(host, 'Atlas', 3000)
    markBotSeen(host, 'Atlas', 2500)
    window.removeEventListener('conduit:bots-seen', listen)
    expect(told).toBe(1)
    expect(botUnread(loadBotsSeen(), host, { name: 'Atlas', botChatId: 'c1', lastActive: 3000 })).toBe(false)
  })
  it('knows the Bot Chat on screen once Hermes compacts it and the roster names its newest segment (issue 2568)', () => {
    const bots = (tip: string) => [{ name: 'default', botChatId: 'd1' }, { name: 'Atlas', botChatId: tip }]
    const shown = (selected: { id: string | null; profile?: string; botChat?: boolean }) => {
      const hook = renderHook((p: { tip: string; selected: typeof selected }) => useShownBot(bots(p.tip), p.selected)?.name, { tip: 'seg-1', selected })
      const before = hook.result()
      hook.rerender({ tip: 'seg-2', selected })
      const after = hook.result()
      // Another chat of the same bot isn't its Bot Chat, whose reply still counts.
      hook.rerender({ tip: 'seg-2', selected: { id: 'other', profile: 'Atlas' } })
      const elsewhere = hook.result()
      hook.unmount()
      return [before, after, elsewhere]
    }
    expect(shown({ id: 'seg-1', profile: 'atlas', botChat: true })).toEqual(['Atlas', 'Atlas', undefined])
    // Opened from a list that didn't say it's a Bot Chat.
    expect(shown({ id: 'seg-1', profile: 'Atlas' })).toEqual(['Atlas', 'Atlas', undefined])
    expect(shown({ id: null, profile: 'Atlas', botChat: true })).toEqual([undefined, undefined, undefined])
  })
  it('marks a Bot Chat read while it shows, as its activity moves and when it goes, and not while hidden', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(5000)
      const marked = () => loadBotsSeen().bots[`${host}\tatlas`]
      const hook = renderHook((p: { shown: boolean; items: number }) => useSeesBotChat(p.shown ? host : undefined, p.shown ? 'Atlas' : undefined, true, [p.items]), { shown: false, items: 1 })
      expect(marked()).toBeUndefined()
      hook.rerender({ shown: true, items: 1 })
      expect(marked()).toBe(5000)
      vi.setSystemTime(6000)
      hook.rerender({ shown: true, items: 2 })
      expect(marked()).toBe(6000)
      // Hidden: the mark is taken as it goes, and nothing after.
      vi.setSystemTime(7000)
      hook.rerender({ shown: false, items: 2 })
      expect(marked()).toBe(7000)
      vi.setSystemTime(8000)
      hook.rerender({ shown: false, items: 3 })
      expect(marked()).toBe(7000)
      hook.unmount()
      expect(marked()).toBe(7000)
    } finally {
      vi.useRealTimers()
    }
  })
  it('knows a Bot Chat picked from the Chats list by an older id from the title Hermes gave it, never from its first message (desktop#2586)', () => {
    const bots = [{ name: 'default', botChatId: 'd1' }, { name: 'Atlas', botChatId: 'seg-2' }]
    const picked = (session: Record<string, unknown>) => {
      const row = rowsFromResponse({ sessions: [{ profile: 'Atlas', ...session }] })[0]!
      const far = farChatWindow({ ...row, host })
      const hook = renderHook(() => useShownBot(bots, row, host)?.name, undefined)
      const bot = hook.result()
      hook.unmount()
      return { title: row.title, bot, far: far.botChat }
    }
    expect(picked({ id: 'seg-1', title: 'Agent Chat', preview: 'Morning' })).toEqual({ title: 'Agent Chat', bot: 'Atlas', far: true })
    // Untitled, its first message the same words: the row shows them, and it's a chat like any other.
    for (const title of [null, undefined, '', '  ']) {
      expect(picked({ id: 'other', title, preview: 'Bot Chat' })).toEqual({ title: 'Bot Chat', bot: undefined, far: undefined })
    }
    expect(picked({ id: 'other', title: 'Bot Chat #2', preview: 'Bot Chat' }).bot).toBeUndefined()
    expect(picked({ id: 'other', title: 'Notes from Atlas', preview: 'Bot Chat' }).bot).toBeUndefined()
  })
  it('forgets its remembered match when the window switches to another dashboard (desktop#2586)', () => {
    const bots = (tip: string) => [{ name: 'Atlas', botChatId: tip }]
    const hook = renderHook(
      (p: { host: string; tip: string; selected: { id: string; profile?: string } }) => useShownBot(bots(p.tip), p.selected, p.host)?.name,
      { host: 'https://one.example', tip: 'seg-1', selected: { id: 'seg-1', profile: 'Atlas' } }
    )
    expect(hook.result()).toBe('Atlas')
    hook.rerender({ host: 'https://two.example', tip: 'seg-2', selected: { id: 'seg-1', profile: 'Atlas' } })
    expect(hook.result()).toBeUndefined()
    hook.unmount()
  })
  it('wires the row’s Bot Chat mark into the list pick and the chat window, and the host into the app’s lookup', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toContain('const botChat = row.botChat === true')
    // A Bot Chat picked from the list is shown by its bot's name, as one opened from the Bots list is (desktop#2586 review).
    expect(app).toContain('title: bot?.title ?? row.title')
    // Also one opened with Open Beside, and one picked before the bots were read (hermes-conduit#5524).
    expect(app.match(/rowTarget\(row\)/g)).toHaveLength(2)
    expect(app).toContain('(roster.bots?.find(b => sameBotProfile(b.name, selected.profile))?.title ?? selected.title)')
    // Another dashboard's face opens that bot's newest chat, never its Bot Chat.
    expect(app).toContain('listedOtherChats.filter(r => r.host === tile.host && !r.botChat && same(r.profile))')
    expect(app).toContain('useShownBot(roster.bots, selected, seenHost)')
    const screen = readFileSync(join(__dirname, '../src/renderer/src/components/ChatScreen.tsx'), 'utf8')
    // By Hermes' title for the open chat: the request's can be the chat's first message.
    expect(screen).toContain('isBotChatTitle(chat.title)')
    expect(screen).not.toContain('isBotChatTitle(request.title)')
  })
})
