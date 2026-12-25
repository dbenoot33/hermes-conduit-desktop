// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useRoom } from '../src/renderer/src/state/useGroups'
import { useRoomCopy } from '../src/renderer/src/state/useRoomCopies'
import { forgetRoomLogHosts, KEPT_ROOMS, KEPT_ROOM_EVENTS, keepRoomLog, keptRoomLog } from '../src/renderer/src/state/keptRoomLogs'
import { setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import type { Room, RoomEvent } from '../src/renderer/src/state/groups'
import type { RoomCopy } from '../src/renderer/src/state/roomCopies'

const HOST = 'https://host-a'
const fake = vi.hoisted(() => ({ logs: {} as Record<string, number[]>, hang: false }))
const wire = (room: string, seq: number) => ({
  room_id: room, seq, event_id: `${room}-${seq}`, kind: 'message.user', actor: { kind: 'user', id: 'me' }, payload: { text: `${room} ${seq}` }, created_at: 1
})
const page = (room: string, since: number) => {
  const events = (fake.logs[room] ?? []).filter(seq => seq > since).map(seq => wire(room, seq))
  return { events, cursor: events.at(-1)?.seq ?? since, latest_seq: 0, has_more: false }
}

vi.mock('../src/renderer/src/gateway', () => ({
  GatewayError: class extends Error {},
  keptGateway: () => ({ rpc: async () => ({}), http: async () => ({}) }),
  gateway: {
    rpc: async (method: string, params: Record<string, unknown>) =>
      fake.hang ? new Promise(() => undefined) : method === 'groups.log' ? page(String(params.room_id), Number(params.since_seq ?? 0)) : { room: {}, driver_status: { working: false } },
    http: async (_method: string, path: string) => {
      if (fake.hang) return new Promise(() => undefined)
      const url = new URL(path, HOST)
      if (url.pathname.endsWith('/log')) return { ok: true, ...page('c1', Number(url.searchParams.get('since_seq') ?? 0)) }
      return { ok: true }
    }
  }
}))

const room = (roomId: string): Room => ({ roomId, name: roomId, members: [], disbanded: false, linked: false }) as Room
const event = (seq: number) => ({ seq, eventId: `e${seq}`, kind: 'message.user', payload: {} }) as unknown as RoomEvent
const seqs = (events: readonly RoomEvent[]) => events.map(e => e.seq)

beforeEach(() => {
  forgetRoomLogHosts([])
  setDashboardProfilesHost(HOST)
  fake.logs = { r1: [1, 2], r2: [5], c1: [3] }
  fake.hang = false
})

describe('group chats while Hermes can’t be reached', () => {
  it('keep a room on screen through a drop, draw another one read before, and catch up after', async () => {
    const hook = renderHook(({ id, connected }: { id: string; connected: boolean }) => useRoom(room(id), connected), { id: 'r1', connected: true })
    await settle()
    expect(seqs(hook.result().events)).toEqual([1, 2])
    hook.rerender({ id: 'r2', connected: true })
    await settle()
    expect(seqs(hook.result().events)).toEqual([5])
    hook.rerender({ id: 'r2', connected: false })
    expect(seqs(hook.result().events)).toEqual([5])
    hook.rerender({ id: 'r1', connected: false })
    expect(seqs(hook.result().events)).toEqual([1, 2])
    fake.logs.r1 = [1, 2, 3]
    hook.rerender({ id: 'r1', connected: true })
    expect(seqs(hook.result().events)).toEqual([1, 2])
    await settle()
    expect(seqs(hook.result().events)).toEqual([1, 2, 3])
    hook.rerender({ id: 'r9', connected: false })
    expect(seqs(hook.result().events)).toEqual([])
    hook.unmount()
  })

  it('keep a copy of someone else’s room on screen too', async () => {
    const copy = { id: 'c1', roomId: 'c1', name: 'Theirs', members: [], activity: [], approvals: [] } as unknown as RoomCopy
    const none = async () => undefined
    const hook = renderHook(({ connected }: { connected: boolean }) => useRoomCopy(copy, connected, none), { connected: true })
    await act(async () => settle())
    expect(seqs(hook.result().events)).toEqual([3])
    hook.rerender({ connected: false })
    expect(seqs(hook.result().events)).toEqual([3])
    // The hosted room of the same id is another room.
    expect(keptRoomLog(HOST, 'room', 'c1')).toEqual([])
    hook.unmount()
  })

  it('keep all of a long room that is open, past what is kept of one that was left', async () => {
    const long = Array.from({ length: KEPT_ROOM_EVENTS + 50 }, (_, n) => n + 1)
    fake.logs = { r1: long, r2: [5], c1: long }
    const hook = renderHook(({ id, connected }: { id: string; connected: boolean }) => useRoom(room(id), connected), { id: 'r1', connected: true })
    await settle()
    hook.rerender({ id: 'r1', connected: false })
    expect(seqs(hook.result().events)).toEqual(long)
    fake.logs.r1 = [...long, long.length + 1]
    hook.rerender({ id: 'r1', connected: true })
    expect(seqs(hook.result().events)).toEqual(long)
    await settle()
    expect(seqs(hook.result().events)).toEqual(fake.logs.r1)
    // Left and opened again offline: its newest, and never the other room's.
    hook.rerender({ id: 'r2', connected: false })
    expect(seqs(hook.result().events)).toEqual([])
    hook.rerender({ id: 'r1', connected: false })
    expect(seqs(hook.result().events)).toEqual(fake.logs.r1.slice(-KEPT_ROOM_EVENTS))
    hook.unmount()

    const copy = { id: 'c1', roomId: 'c1', name: 'Theirs', members: [], activity: [], approvals: [] } as unknown as RoomCopy
    const none = async () => undefined
    const theirs = renderHook(({ connected }: { connected: boolean }) => useRoomCopy(copy, connected, none), { connected: true })
    await act(async () => settle())
    theirs.rerender({ connected: false })
    expect(seqs(theirs.result().events)).toEqual(long)
    theirs.unmount()
  })

  it('show what they had from the first frame, and stop loading when the connection goes', async () => {
    const copy = { id: 'c1', roomId: 'c1', name: 'Theirs', members: [], activity: [], approvals: [] } as unknown as RoomCopy
    const none = async () => undefined
    for (const [kind, id, use] of [
      ['room', 'r1', (connected: boolean) => useRoom(room('r1'), connected)],
      ['copy', 'c1', (connected: boolean) => useRoomCopy(copy, connected, none)]
    ] as const) {
      keepRoomLog(HOST, kind, id, [event(1)])
      fake.hang = true
      const frames: number[][] = []
      const hook = renderHook(
        ({ connected }: { connected: boolean }) => {
          const drawn = use(connected)
          frames.push(seqs(drawn.events))
          return drawn
        },
        { connected: true }
      )
      await act(async () => settle())
      expect(frames[0]).toEqual([1])
      expect(hook.result().loading).toBe(true)
      hook.rerender({ connected: false })
      expect(hook.result().loading).toBe(false)
      expect(seqs(hook.result().events)).toEqual([1])
      hook.unmount()
    }
  })

  it('keep the newest events of the last rooms, per dashboard', () => {
    keepRoomLog('https://b', 'room', 'r', [event(1)])
    for (let i = 0; i <= KEPT_ROOMS; i++) keepRoomLog(HOST, 'room', `r${i}`, Array.from({ length: KEPT_ROOM_EVENTS + 1 }, (_, n) => event(n + 1)))
    expect(keptRoomLog(HOST, 'room', 'r0')).toEqual([])
    expect(keptRoomLog(HOST, 'room', 'r1')).toHaveLength(KEPT_ROOM_EVENTS)
    expect(keptRoomLog(HOST, 'room', 'r1')[0]!.seq).toBe(2)
    forgetRoomLogHosts([HOST])
    expect(keptRoomLog('https://b', 'room', 'r')).toEqual([])
    expect(keptRoomLog(HOST, 'room', 'r1')).toHaveLength(KEPT_ROOM_EVENTS)
  })
})
