// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useRoom, ROOM_PEOPLE_RETRY_LIMIT } from '../src/renderer/src/state/useGroups'
import { ROOM_POLL_MS, type Room } from '../src/renderer/src/state/groups'
import { refreshOpenRoomPeople } from '../src/renderer/src/state/roomPeopleRefresh'
import { setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { forgetRoomLogHosts } from '../src/renderer/src/state/keptRoomLogs'

/** The dashboard this window shows, as App's useDashboardProfiles sets it. */
const HOST = 'https://host-a'

const wire = (seq: number, kind: string, payload: Record<string, unknown> = {}, eventId = `e${seq}`) => ({
  room_id: 'r1',
  seq,
  event_id: eventId,
  kind,
  actor: { kind: 'system', id: 'gw' },
  payload,
  created_at: 1
})

const fake = vi.hoisted(() => ({
  log: [] as ReturnType<typeof wire>[],
  peopleReads: 0,
  peopleFail: false,
  peopleOwner: 'Mona',
  calls: [] as { method: string; params: Record<string, unknown> }[],
  holdPeople: false,
  releasePeople: [] as (() => void)[]
}))

vi.mock('../src/renderer/src/gateway', () => ({
  GatewayError: class extends Error {
    reason?: string
  },
  keptGateway: () => ({ rpc: () => Promise.resolve({}), http: () => Promise.resolve({}) }),
  gateway: {
    rpc: (method: string, params: Record<string, unknown>) => {
      fake.calls.push({ method, params })
      if (method === 'groups.log') {
        const since = Number(params.since_seq ?? 0)
        const events = fake.log.filter(e => e.seq > since)
        const latest = fake.log.reduce((max, e) => Math.max(max, e.seq), since)
        return Promise.resolve({ events, cursor: events.at(-1)?.seq ?? since, latest_seq: latest, has_more: false })
      }
      if (method === 'groups.state') return Promise.resolve({ room: {}, driver_status: { working: false } })
      if (method === 'groups.send') {
        const event = wire(99, 'message.user', { text: 'hi', thread_id: 'new-thread' }, `user:${'a'.repeat(64)}`)
        return Promise.resolve({ event })
      }
      return Promise.resolve({})
    },
    http: async (method: string, path: string) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/rooms/people')) {
        fake.peopleReads += 1
        if (fake.holdPeople) await new Promise<void>(resolve => fake.releasePeople.push(resolve))
        if (fake.peopleFail) throw new Error('unavailable')
        return { ok: true, members: [{ member_id: 'm-pe', owner: fake.peopleOwner, status: 'in' }] }
      }
      throw new Error(`unexpected ${method} ${path}`)
    }
  }
}))

const base: Room = {
  roomId: 'r1',
  name: 'Plans',
  members: [{ memberId: 'm-ada', profile: 'ada', handle: 'ada' }],
  disbanded: false,
  linked: false
}
const linked: Room = {
  ...base,
  linked: true,
  members: [...base.members, { memberId: 'm-pe', profile: 'sage', handle: 'sage', peer: true }]
}

let hooks: { unmount: () => void }[] = []
const draw = (room: Room | null, connected = true, readPeople = true) => {
  const hook = renderHook(
    ({ room, connected, readPeople }: { room: Room | null; connected: boolean; readPeople: boolean }) =>
      useRoom(room, connected, false, readPeople),
    { room, connected, readPeople }
  )
  hooks.push(hook)
  return hook
}
const poll = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ROOM_POLL_MS)
    await settle()
  })
}

beforeEach(() => {
  // The rooms kept in memory are the last test's.
  forgetRoomLogHosts([])
  setDashboardProfilesHost(HOST)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  fake.log = []
  fake.peopleReads = 0
  fake.peopleFail = false
  fake.peopleOwner = 'Mona'
  fake.calls = []
  fake.holdPeople = false
  fake.releasePeople = []
})

afterEach(() => {
  hooks.forEach(hook => hook.unmount())
  hooks = []
  vi.useRealTimers()
})

describe('the open room’s people (Linked Rooms, #4795)', () => {
  it('reads once when a linked room opens, even if its opening log already has a roster change', async () => {
    fake.log = [wire(1, 'room.members_changed', { members: [], previous_members: [] })]
    const hook = draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    expect(hook.result().whosWho?.roomId).toBe('r1')
    expect(hook.result().whosWho?.people.get('m-pe')?.owner).toBe('Mona')
  })

  it('reads the people again when a poll brings a roster change', async () => {
    const hook = draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    fake.peopleOwner = 'Bo'
    fake.log.push(wire(2, 'room.members_changed', { members: [], previous_members: [] }))
    await poll()
    expect(fake.peopleReads).toBe(2)
    expect(hook.result().whosWho?.people.get('m-pe')?.owner).toBe('Bo')
  })

  it('reads when the room becomes linked, coalescing with a roster change already seen', async () => {
    const hook = draw(base)
    await settle()
    expect(fake.peopleReads).toBe(0)
    fake.log.push(wire(2, 'room.members_changed', { members: [], previous_members: [] }))
    await poll()
    expect(fake.peopleReads).toBe(0)
    hook.rerender({ room: linked, connected: true, readPeople: true })
    await settle()
    expect(fake.peopleReads).toBe(1)
    expect(hook.result().whosWho?.people.get('m-pe')?.owner).toBe('Mona')
  })

  it('coalesces triggers that arrive while a read is out into one more read, and no more', async () => {
    fake.holdPeople = true
    const hook = draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    expect(fake.releasePeople).toHaveLength(1)
    fake.log.push(wire(2, 'room.members_changed', { members: [], previous_members: [] }))
    await poll()
    fake.peopleOwner = 'Bo'
    fake.holdPeople = false
    await act(async () => {
      refreshOpenRoomPeople(HOST)
      await settle()
    })
    expect(fake.peopleReads).toBe(1)
    await act(async () => {
      fake.releasePeople.shift()?.()
      await settle()
    })
    expect(fake.peopleReads).toBe(2)
    expect(hook.result().whosWho?.people.get('m-pe')?.owner).toBe('Bo')
    await poll()
    expect(fake.peopleReads).toBe(2)
  })

  it('retries a failed roster people read on later polls, even with no new events, then stops', async () => {
    draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    fake.peopleFail = true
    fake.log.push(wire(2, 'room.members_changed', { members: [], previous_members: [] }))
    await poll()
    expect(fake.peopleReads).toBe(2)
    for (let i = 0; i < ROOM_PEOPLE_RETRY_LIMIT; i++) await poll()
    expect(fake.peopleReads).toBe(2 + ROOM_PEOPLE_RETRY_LIMIT)
    await poll()
    expect(fake.peopleReads).toBe(2 + ROOM_PEOPLE_RETRY_LIMIT)
  })

  it('stops retrying a roster people read once a later poll succeeds', async () => {
    draw(linked)
    await settle()
    fake.peopleFail = true
    fake.log.push(wire(2, 'room.members_changed', { members: [], previous_members: [] }))
    await poll()
    expect(fake.peopleReads).toBe(2)
    fake.peopleFail = false
    await poll()
    expect(fake.peopleReads).toBe(3)
    await poll()
    expect(fake.peopleReads).toBe(3)
  })

  it('does not read the people for its own send, and reads when that read brings a roster change', async () => {
    const hook = draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    await act(async () => {
      await hook.result().send('hello')
    })
    await settle()
    expect(fake.peopleReads).toBe(1)
    fake.log.push(wire(3, 'room.members_changed', { members: [], previous_members: [] }))
    await act(async () => {
      await hook.result().send('again')
    })
    await settle()
    expect(fake.peopleReads).toBe(2)
  })

  it('sends a room reply in the thread it quotes and settles it from the gateway answer', async () => {
    const hook = draw(linked)
    await settle()
    await act(async () => {
      await hook.result().send('reply', [], undefined, 'thread-1')
    })
    const send = fake.calls.find(call => call.method === 'groups.send')
    expect((send!.params.payload as { thread_id: string }).thread_id).toBe('thread-1')
    expect(hook.result().pending).toEqual([])
  })

  it('re-reads the people when an own-peer mark is saved elsewhere', async () => {
    const hook = draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    fake.peopleOwner = 'Ana'
    await act(async () => {
      refreshOpenRoomPeople(HOST)
      await settle()
    })
    expect(fake.peopleReads).toBe(2)
    expect(hook.result().whosWho?.people.get('m-pe')?.owner).toBe('Ana')
  })

  it('keeps its people when a mark is saved on another dashboard', async () => {
    draw(linked)
    await settle()
    expect(fake.peopleReads).toBe(1)
    await act(async () => {
      refreshOpenRoomPeople('https://host-b')
      await settle()
    })
    expect(fake.peopleReads).toBe(1)
  })
})
