// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import { botUnread, loadBotsSeen, markBotSeen, mergeBotsSeen, roomUnread, saveBotsSeen, seeBot, seedRooms, seeRoom, useSeesBotChat, type BotsSeen } from '../src/renderer/src/state/botsUnread'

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
  it('marks a Bot Chat read while it shows, as its activity moves and when it goes, and not while hidden', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(5000)
      const marked = () => loadBotsSeen().bots[`${host}\tatlas`]
      const hook = renderHook((p: { shown: boolean; items: number }) => useSeesBotChat(p.shown ? host : undefined, p.shown ? 'Atlas' : undefined, [p.items]), { shown: false, items: 1 })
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
})
