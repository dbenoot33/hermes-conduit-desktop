// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { renderHook, settle } from './hookHarness'
import { keptWritable } from '../src/main/keptHosts'
import { BOTS_READ_GAP_MS, BOTS_READ_PATH, BOTS_READ_POLL_MS, loadUnsentReads, noteBotRead, noteRoomRead, parseBotsRead, syncBotsRead, useBotsReadSync, withHostReads } from '../src/renderer/src/state/botsReadSync'
import { botUnread, loadBotsSeen, roomUnread, seedRooms, useSeesBotChat, type BotsSeen } from '../src/renderer/src/state/botsUnread'

const host = 'https://home.example'
const far = 'https://far.example'
const nothing = { ok: true, bots: {}, rooms: {} }

describe('Bot Chats and group chats read on every device (hermes-conduit issue 5584)', () => {
  let focused = true
  beforeEach(() => {
    localStorage.clear()
    focused = true
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("clears a bot's and a room's dot for what another device read, and no more", () => {
    let seen: BotsSeen = seedRooms({ baseline: 1000, bots: {}, rooms: {} }, host, [{ roomId: 'r1', latestSeq: 5 }])
    const atlas = { name: 'Atlas', botChatId: 'c1', lastActive: 50_000 }
    expect(botUnread(seen, host, atlas)).toBe(true)
    expect(roomUnread(seen, host, { roomId: 'r1', latestSeq: 9 })).toBe(true)
    const read = parseBotsRead({ ok: true, bots: { atlas: 60 }, rooms: { r1: 9, 'never-listed': 2 } })!
    seen = withHostReads(seen, host, read)
    expect(botUnread(seen, host, atlas)).toBe(false)
    expect(botUnread(seen, host, { ...atlas, lastActive: 61_000 })).toBe(true)
    expect(botUnread(seen, far, atlas)).toBe(true)
    expect(roomUnread(seen, host, { roomId: 'r1', latestSeq: 9 })).toBe(false)
    expect(roomUnread(seen, host, { roomId: 'r1', latestSeq: 10 })).toBe(true)
    // A room this computer hasn't listed still starts read when it is.
    expect(roomUnread(seedRooms(seen, host, [{ roomId: 'never-listed', latestSeq: 8 }]), host, { roomId: 'never-listed', latestSeq: 8 })).toBe(false)
    expect(withHostReads(seen, host, read)).toBe(seen)
    // An older read elsewhere brings no dot back.
    expect(withHostReads(seen, host, { bots: { atlas: 2000 }, rooms: { r1: 3 } })).toBe(seen)
  })

  it('reads an answer that is none as none', () => {
    for (const body of [null, 'x', { ok: false, bots: {}, rooms: {} }, { ok: true, bots: {} }]) expect(parseBotsRead(body)).toBeNull()
    expect(parseBotsRead({ ok: true, bots: { a: 'x', b: 2 }, rooms: { r: null } })).toEqual({ bots: { b: 2000 }, rooms: {} })
  })

  it('sends how long ago each was read to its own dashboard, and keeps what a failed send or a later read left', async () => {
    noteBotRead(host, 'Atlas', 990_000)
    noteRoomRead(host, 'r1', 7)
    noteBotRead(far, 'Nova', 999_000)
    expect(await syncBotsRead(host, async () => Promise.reject(new Error('offline')))).toBeNull()
    expect(loadUnsentReads().bots[`${host}\tatlas`]).toBe(990_000)
    const http = vi.fn(async (_method: string, _path: string, _body?: unknown) => {
      // Read again while the send is out.
      noteRoomRead(host, 'r1', 8)
      return nothing
    })
    await syncBotsRead(host, http)
    expect(http.mock.calls).toEqual([['POST', BOTS_READ_PATH, { bots: { atlas: 10 }, rooms: { r1: 7 } }]])
    expect(loadUnsentReads()).toEqual({ bots: { [`${far}\tnova`]: 999_000 }, rooms: { [`${host}\tr1`]: 8 } })
    http.mockResolvedValue(nothing)
    await syncBotsRead(host, http)
    await syncBotsRead(host, http)
    expect(http.mock.calls.slice(1)).toEqual([['POST', BOTS_READ_PATH, { bots: {}, rooms: { r1: 8 } }], ['GET', BOTS_READ_PATH]])
  })

  it('sends a Bot Chat read here only once the window is in front, and never one left before that', () => {
    const unsent = () => loadUnsentReads().bots[`${host}\tatlas`]
    focused = false
    const hook = renderHook((p: { shown: boolean; items: number }) => useSeesBotChat(p.shown ? host : undefined, p.shown ? 'Atlas' : undefined, true, [p.items]), { shown: true, items: 1 })
    expect(loadBotsSeen().bots[`${host}\tatlas`]).toBe(1_000_000)
    expect(unsent()).toBeUndefined()
    vi.setSystemTime(1_005_000)
    focused = true
    window.dispatchEvent(new Event('focus'))
    expect(unsent()).toBe(1_005_000)
    vi.setSystemTime(1_006_000)
    focused = false
    hook.rerender({ shown: true, items: 2 })
    hook.rerender({ shown: false, items: 2 })
    focused = true
    window.dispatchEvent(new Event('focus'))
    expect(unsent()).toBe(1_005_000)
    vi.setSystemTime(1_007_000)
    focused = false
    hook.rerender({ shown: false, items: 3 })
    hook.unmount()
    expect(unsent()).toBe(1_005_000)
  })

  it("keeps a saved copy's read on this computer until the chat itself is up", () => {
    const unsent = () => loadUnsentReads().bots[`${host}\tatlas`]
    const hook = renderHook((p: { live: boolean }) => useSeesBotChat(host, 'Atlas', p.live, [1]), { live: false })
    expect(loadBotsSeen().bots[`${host}\tatlas`]).toBe(1_000_000)
    window.dispatchEvent(new Event('focus'))
    expect(unsent()).toBeUndefined()
    hook.rerender({ live: true })
    expect(unsent()).toBe(1_000_000)
    // A drop: what's read from here on may not be all of it.
    hook.rerender({ live: false })
    vi.setSystemTime(1_009_000)
    window.dispatchEvent(new Event('focus'))
    hook.unmount()
    expect(unsent()).toBe(1_000_000)
  })

  it("asks whether the main window is in front for a docked page, which gets none of its focus events", async () => {
    let watched = false
    focused = false
    const ask = async () => watched
    const hook = renderHook(() => useSeesBotChat(far, 'Nova', true, [1], ask), undefined)
    await settle()
    expect(loadUnsentReads().bots).toEqual({})
    watched = true
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_000)))
    expect(loadUnsentReads().bots[`${far}\tnova`]).toBe(1_005_000)
    hook.unmount()
  })

  it('reads at once, on focus and on its round, and sends a read soon after it, a burst of them once', async () => {
    let seen: BotsSeen = { baseline: 1000, bots: {}, rooms: {} }
    const http = vi.fn(async (_method: string, _path: string, _body?: unknown): Promise<unknown> => ({ ok: true, bots: { atlas: 500 }, rooms: {} }))
    const update = (change: (current: BotsSeen) => BotsSeen) => void (seen = change(seen))
    const hook = renderHook(() => useBotsReadSync([host], () => http, update), undefined)
    await settle()
    expect(http.mock.calls.map(c => c[0])).toEqual(['GET'])
    expect(seen.bots[`${host}\tatlas`]).toBe(500_000)
    noteBotRead(host, 'atlas', Date.now())
    noteRoomRead(host, 'r1', 3)
    noteBotRead(far, 'nova', Date.now())
    await act(async () => void (await vi.advanceTimersByTimeAsync(BOTS_READ_GAP_MS)))
    expect(http.mock.calls.map(c => c[0])).toEqual(['GET', 'POST'])
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(http).toHaveBeenCalledTimes(3)
    await act(async () => void (await vi.advanceTimersByTimeAsync(BOTS_READ_POLL_MS)))
    expect(http).toHaveBeenCalledTimes(4)
    hook.unmount()
    await vi.advanceTimersByTimeAsync(BOTS_READ_POLL_MS)
    expect(http).toHaveBeenCalledTimes(4)
  })

  it("may write to another combined dashboard's reads, through its kept connection", () => {
    expect(keptWritable(BOTS_READ_PATH)).toBe(true)
  })
})
