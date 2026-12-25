import { describe, expect, it } from 'vitest'
import { botsToAdd, membersChange, roomFromWire, roomItems, followRoom, rosterAfter, rosterName, type Room, type RoomEvent } from '../src/renderer/src/state/groups'

// hermes-conduit#4704: adding a bot to a room you host and taking one out, and the lines that say so.
const ada = { member_id: 'ada', profile: 'ada', handle: 'ada', display_name: 'Ada' }
const linus = { member_id: 'linus', profile: 'linus', handle: 'linus', display_name: 'Linus', target: { kind: 'local', profile: 'linus' } }
const theirs = { member_id: 'sage', profile: 'sage', handle: 'sage', display_name: 'Sage', target: { kind: 'peer', peer_id: 'p1', installation_id: 'i1', profile: 'sage', capability_digest: 'a'.repeat(64) } }
const room = roomFromWire({ room_id: 'r1', name: 'Plans', revision: 7, members: [ada, linus, theirs] }) as Room
const bot = (name: string, title: string) => ({ name, title })

const changed = (members: unknown[], previous: unknown[], seq = 5): RoomEvent => ({
  seq,
  eventId: `members:${seq}`,
  kind: 'room.members_changed',
  actor: { kind: 'system', id: 'gateway' },
  payload: { members, previous_members: previous }
})

describe("a group chat's members (hermes-conduit#4704)", () => {
  it('keeps the room’s revision and each member’s row as the host gave it', () => {
    expect(room.revision).toBe(7)
    expect(room.members[1]!.row).toEqual(linus)
    expect(room.members[2]!.peer).toBe(true)
  })

  it('sends the kept rows as they were, then the bot added', () => {
    expect(rosterAfter(room, { add: bot('sloane', 'Sloane') })).toEqual([ada, linus, theirs, { member_id: 'sloane', profile: 'sloane', handle: 'sloane', display_name: 'Sloane' }])
    expect(rosterAfter(room, { remove: 'linus' })).toEqual([ada, theirs])
  })

  it('refuses another person’s agent, a room of 2, a clashing handle and a full room', () => {
    expect(typeof rosterAfter(room, { remove: 'sage' })).toBe('string')
    expect(rosterAfter(room, { remove: 'nobody' })).not.toBe(rosterAfter(room, { remove: 'sage' }))
    const two = roomFromWire({ room_id: 'r2', members: [ada, linus] }) as Room
    expect(typeof rosterAfter(two, { remove: 'ada' })).toBe('string')
    expect(typeof rosterAfter(room, { add: bot('Ada', 'Another Ada') })).toBe('string')
    const full = roomFromWire({ room_id: 'r3', members: ['a', 'b', 'c', 'd', 'e', 'f'].map(n => ({ member_id: n, profile: n, handle: n })) }) as Room
    expect(typeof rosterAfter(full, { add: bot('g', 'G') })).toBe('string')
    expect(botsToAdd(full, [bot('g', 'G')], null)).toEqual([])
  })

  it('offers the bots not in the room that the host can seat', () => {
    const bots = [bot('ada', 'Ada'), bot('sloane', 'Sloane'), bot('ghost', 'Ghost')]
    expect(botsToAdd(room, bots, ['ada', 'linus', 'sloane']).map(b => b.name)).toEqual(['sloane'])
    expect(botsToAdd(room, bots, null).map(b => b.name)).toEqual(['sloane', 'ghost'])
  })

  it('doesn’t offer a bot renamed since it joined (hermes-conduit#4793)', () => {
    const renamed = { name: 'scout', title: 'Scout', previousNames: ['ada'] }
    expect(botsToAdd(room, [renamed, bot('sloane', 'Sloane')], null).map(b => b.name)).toEqual(['sloane'])
    // An old name another bot has now is that bot's seat.
    const writer = { name: 'writer', title: 'Writer', previousNames: ['ada'] }
    expect(botsToAdd(room, [bot('ada', 'Ada'), writer], null).map(b => b.name)).toEqual(['writer'])
    // A hidden bot holding that old name owns it too, while only the visible bots are offered (#4806).
    expect(botsToAdd(room, [writer], null, ['writer', 'ada', 'linus', 'sage']).map(b => b.name)).toEqual(['writer'])
    expect(botsToAdd(room, [writer], null, ['writer', 'linus', 'sage'])).toEqual([])
  })

  it('keeps a member message’s thread for quoting, so a reply goes in its discussion', () => {
    const events = [{
      seq: 1,
      eventId: 'e1',
      kind: 'message.member',
      actor: { kind: 'member', id: 'linus' },
      payload: { text: 'Join us', member_id: 'linus', thread_id: 'thread-1' }
    }]
    expect(roomItems(room, events)[0]).toMatchObject({ kind: 'member', name: 'Linus', threadId: 'thread-1' })
  })

  it('says who joined and who left, and a member who left keeps its name', () => {
    const change = membersChange(changed([ada, { ...ada, member_id: 'sloane', profile: 'sloane', handle: 'sloane', display_name: 'Sloane' }], [ada, linus]))
    expect(change?.joined.map(m => m.memberId)).toEqual(['sloane'])
    expect(change?.left.map(m => m.memberId)).toEqual(['linus'])
    expect(membersChange({ kind: 'room.members_changed', payload: {} })).toBeNull()

    const now = roomFromWire({ room_id: 'r1', members: [ada] }) as Room
    const said: RoomEvent = { seq: 1, eventId: 'e1', kind: 'message.member', actor: { kind: 'member', id: 'linus' }, payload: { text: 'Hi', member_id: 'linus' } }
    const items = roomItems(now, [said, changed([ada, { ...ada, member_id: 'sloane', handle: 'sloane', display_name: 'Sloane' }], [ada, linus])])
    expect(items[0]).toMatchObject({ kind: 'member', name: 'Linus' })
    expect(items[1]).toMatchObject({ kind: 'note', text: 'Sloane joined. Linus left.' })
    expect(roomItems(now, [{ ...changed([], []), payload: {} }])[0]).toMatchObject({ text: "The room's members changed." })
  })
})

describe("a refused member change and a member's name (hermes-conduit#4704 follow-up)", () => {
  it('says a change raced with another device plainly, and names a member the same in the list and the lines', async () => {
    const { membersRefusal } = await import('../src/renderer/src/state/useGroups')
    const { GatewayError } = await import('../src/renderer/src/gateway')
    const elsewhere = membersRefusal(new GatewayError('stale', 4129, 'revision_conflict'))
    expect(elsewhere).toContain('somewhere else')
    expect(membersRefusal(new GatewayError('stale', 4129, 'room_membership_conflict'))).toBe(elsewhere)
    expect(membersRefusal(new GatewayError('busy', 4129, 'room_membership_busy'))).not.toBe(elsewhere)
    const bare = roomFromWire({ room_id: 'r2', name: 'x', revision: 1, members: [{ member_id: 'm1', profile: 'p1', handle: 'h1' }, ada] }) as Room
    expect(rosterName(bare.members[0]!)).toBe('h1')
    expect(rosterName(bare.members[1]!)).toBe('Ada')
  })
})

describe('the open room follows the list (hermes-conduit#4704 follow-up)', () => {
  it('takes the list copy once its revision moved, and keeps the open one otherwise', () => {
    const newer = { ...room, revision: 8 }
    expect(followRoom(room, [newer])).toBe(newer)
    expect(followRoom(room, [{ ...room }])).toBe(room)
    expect(followRoom(room, [])).toBe(room)
    expect(followRoom(null, [newer])).toBeNull()
  })
})
