// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { disbandWarning } from '../src/renderer/src/state/groups'
import { renderHook, settle } from './hookHarness'

const gw = vi.hoisted(() => ({
  rpc: vi.fn(),
  http: vi.fn()
}))
vi.mock('../src/renderer/src/gateway', () => ({ gateway: gw, GatewayError: class extends Error {
  constructor(message: string, readonly code?: number, readonly reason?: string, readonly detail?: string) {
    super(message)
  }
} }))

import { GatewayError } from '../src/renderer/src/gateway'
import { disbandOn, disbandRoom, readRoomChatsKept, ROOM_CHATS_KEPT_BUDGET_MS, useRooms } from '../src/renderer/src/state/useGroups'

const methods = ['groups.list', 'groups.create', 'groups.state', 'groups.send', 'groups.log', 'groups.disband']

beforeEach(() => {
  gw.rpc.mockReset()
  gw.http.mockReset()
  localStorage.clear()
})

afterEach(() => vi.useRealTimers())

describe('disbanding a group chat from the list (desktop#1171)', () => {
  it('calls groups.disband with the room id', async () => {
    gw.rpc.mockResolvedValue({ tombstone: {} })
    await disbandRoom('r1')
    expect(gw.rpc).toHaveBeenCalledWith('groups.disband', { room_id: 'r1' })
  })

  it('says a member’s Hermes didn’t answer and where it stopped, here and on another dashboard (hermes-conduit#5675)', async () => {
    const words = 'A member’s Hermes didn’t confirm it. Try again once it’s online.'
    const detail = 'The saved address didn\'t answer a group chat request, after 5.0 s.'
    gw.rpc.mockRejectedValueOnce(new GatewayError('peer_unreachable', 4001, 'peer_unreachable', detail))
    await expect(disbandRoom('r1')).rejects.toThrow(new Error(`${words} ${detail}`))
    // A plugin that sends no detail.
    const far = { rpc: vi.fn().mockRejectedValue(new GatewayError('peer_unreachable', 4001, 'peer_unreachable')) }
    await expect(disbandOn(far, 'r2')).rejects.toThrow(new Error(words))
    expect(far.rpc).toHaveBeenCalledWith('groups.disband', { room_id: 'r2' })
    // Any other refusal goes on as it came.
    const other = new GatewayError('room not found', 4001, 'room_not_found', 'x')
    gw.rpc.mockRejectedValueOnce(other)
    await expect(disbandRoom('r1')).rejects.toBe(other)
  })

  it('reads the room list again after it, so the row goes', async () => {
    const calls: string[] = []
    gw.rpc.mockImplementation(async (method: string) => {
      calls.push(method)
      return method === 'groups.capabilities' ? { methods } : method === 'groups.list' ? { rooms: [] } : {}
    })
    const hook = renderHook(() => useRooms(true, ''), undefined as never)
    await settle()
    expect(hook.result().capabilities?.canDisband).toBe(true)
    calls.length = 0
    await hook.result().disband('r1')
    expect(calls).toEqual(['groups.disband', 'groups.capabilities', 'groups.list'])
    hook.unmount()
  })

  it('throws a refusal and does not read the list as if it worked', async () => {
    const calls: string[] = []
    gw.rpc.mockImplementation(async (method: string) => {
      calls.push(method)
      if (method === 'groups.disband') throw new Error('Not allowed')
      return method === 'groups.capabilities' ? { methods } : { rooms: [] }
    })
    const hook = renderHook(() => useRooms(true, ''), undefined as never)
    await settle()
    calls.length = 0
    await expect(hook.result().disband('r1')).rejects.toThrow('Not allowed')
    expect(calls).toEqual(['groups.disband'])
    hook.unmount()
  })

  it('does not read the list, or write rooms under the old host, when the window moved to another host mid-call', async () => {
    const calls: string[] = []
    let finish!: () => void
    gw.rpc.mockImplementation(async (method: string) => {
      calls.push(method)
      if (method === 'groups.disband') return new Promise<void>(resolve => (finish = resolve))
      return method === 'groups.capabilities' ? { methods } : { rooms: [] }
    })
    const hook = renderHook((host: string) => useRooms(true, host), 'https://a')
    await settle()
    const pending = hook.result().disband('r1')
    hook.rerender('https://b')
    await settle()
    calls.length = 0
    finish()
    await pending
    await settle()
    expect(calls).toEqual([])
    hook.unmount()
  })

  it('does not read the list when a host switch remounted the view mid-call, as the app does (Shell is keyed by the dashboard)', async () => {
    const calls: string[] = []
    let finish!: () => void
    gw.rpc.mockImplementation(async (method: string) => {
      calls.push(method)
      if (method === 'groups.disband') return new Promise<void>(resolve => (finish = resolve))
      return method === 'groups.capabilities' ? { methods } : { rooms: [] }
    })
    const hook = renderHook((host: string) => useRooms(true, host), 'https://a')
    await settle()
    const pending = hook.result().disband('r1')
    hook.unmount()
    calls.length = 0
    finish()
    await pending
    await settle()
    expect(calls).toEqual([])
  })

  it('still reads the list after a disband when the host did not change', async () => {
    const calls: string[] = []
    let finish!: () => void
    gw.rpc.mockImplementation(async (method: string) => {
      calls.push(method)
      if (method === 'groups.disband') return new Promise<void>(resolve => (finish = resolve))
      return method === 'groups.capabilities' ? { methods } : { rooms: [] }
    })
    const hook = renderHook((host: string) => useRooms(true, host), 'https://a')
    await settle()
    const pending = hook.result().disband('r1')
    calls.length = 0
    finish()
    await pending
    expect(calls).toEqual(['groups.capabilities', 'groups.list'])
    hook.unmount()
  })

  it('gives up on a slow status read after its budget, so the confirmation shows with the default warning', async () => {
    vi.useFakeTimers()
    gw.http.mockReturnValue(new Promise(() => {}))
    let answer: boolean | undefined
    const asked = readRoomChatsKept().then(kept => (answer = kept))
    await vi.advanceTimersByTimeAsync(ROOM_CHATS_KEPT_BUDGET_MS - 1)
    expect(answer).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await asked
    expect(answer).toBe(false)
    expect(ROOM_CHATS_KEPT_BUDGET_MS).toBeLessThanOrEqual(2_000)
    expect(gw.http).toHaveBeenCalledWith('GET', expect.any(String), undefined, ROOM_CHATS_KEPT_BUDGET_MS)
    const own = [{ memberId: 'a' }]
    expect(disbandWarning(own, answer!)).toBe("The room, its history, and every member's session end permanently. This cannot be undone.")
  })

  it('does not hold a fast answer back until the budget', async () => {
    vi.useFakeTimers()
    gw.http.mockResolvedValue({ room_chats_kept: true })
    expect(await readRoomChatsKept()).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reads whether the host keeps its members’ sessions from the plugin, and says no when it can’t tell', async () => {
    gw.http.mockResolvedValueOnce({ room_chats_kept: true })
    expect(await readRoomChatsKept()).toBe(true)
    gw.http.mockResolvedValueOnce({ room_chats_kept: 'yes' })
    expect(await readRoomChatsKept()).toBe(false)
    gw.http.mockRejectedValueOnce(new Error('offline'))
    expect(await readRoomChatsKept()).toBe(false)
  })

  it('warns as the phone does: by whether another Hermes has a member and whether sessions are kept', () => {
    const own = [{ memberId: 'a' }]
    const peers = [{ memberId: 'a' }, { memberId: 'b', peer: true }]
    expect(disbandWarning(own, false)).toBe("The room, its history, and every member's session end permanently. This cannot be undone.")
    expect(disbandWarning(own, true)).toBe("The room and its history end permanently. Your Hermes is set to keep its members' sessions. This cannot be undone.")
    expect(disbandWarning(peers, false)).toBe("The room ends for everyone, and your agents' sessions for it are deleted. Agents on other people's Hermes keep theirs. This cannot be undone.")
    expect(disbandWarning(peers, true)).toBe("The room ends for everyone. Your Hermes is set to keep your agents' sessions for it, and agents on other people's Hermes keep theirs. This cannot be undone.")
  })
})
