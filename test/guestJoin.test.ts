import { describe, expect, it } from 'vitest'
import { GuestAccessStore, memoryVault } from '../src/main/guestAccess'
import { finishJoin, GuestJoinError, joinAsGuest } from '../src/main/guestJoin'
import { GuestMailboxError } from '../src/main/guestMailbox'
import { FakeOwnerMailbox, OWNER, START, TestClock, testInvite, welcomeFor } from './guestFakes'

function fixture() {
  const clock = new TestClock()
  const mailbox = new FakeOwnerMailbox(clock)
  mailbox.advancesOnEmptyPoll = true
  const store = new GuestAccessStore(memoryVault())
  return { clock, mailbox, store }
}

const code = async (promise: Promise<unknown>) => {
  try {
    await promise
    return 'joined'
  } catch (error) {
    return (error as GuestJoinError).code
  }
}

describe('join as guest', () => {
  it('join registers puts lane sender and sends join', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = welcomeFor
    const access = await joinAsGuest(testInvite(), 'Mei’s MacBook', store, mailbox, clock)
    expect(mailbox.registered).toEqual([access.keys.signPublic])
    expect(mailbox.senders).toEqual([{ sender: 'lane', token: access.laneToken }])
    const join = mailbox.sent[0]
    expect(join.token).toBe('invite-token-0123456789')
    expect(join.idempotencyKey).toMatch(/^j\.j[A-Za-z0-9_-]{15}$/)
    expect(join.opened!.kind).toBe('guest.join')
    expect(join.opened!.body).toMatchObject({ invite: 'inv_abc123', secret: 's3cret-s3cret-s3cret', device: { name: 'Mei’s MacBook' }, mailbox: 'https://rooms.milim.dev' })
  })

  it('welcome saves the guest', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = welcomeFor
    await joinAsGuest(testInvite(), 'Mac', store, mailbox, clock)
    const saved = store.access(OWNER.inbox)!
    expect(saved.guestId).toBe('g_mei')
    expect(saved.sendToken).toBe('send-token-abcdefghijklmnop')
    expect(saved.pendingJoin).toBeNull()
    expect(saved.bots.map((b) => b.name)).toEqual(['Furina', 'Zhongli'])
    expect(mailbox.acks.length).toBeGreaterThan(0)
  })

  it('a welcome with bots it cannot use leaves them out and still joins (phone issue 5195)', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = (o) => welcomeFor(o).map(([kind, body]) => [kind, { ...body,
      bots: [{ id: 'furina', name: 'Furina' }, { id: 'furina', name: 'Again' }, { id: 'nahida ', name: 'Padded' }, { id: 'mona', name: '' }] }])
    await joinAsGuest(testInvite(), 'Mac', store, mailbox, clock)
    const saved = store.access(OWNER.inbox)!
    expect(saved.guestId).toBe('g_mei')
    expect(saved.bots).toEqual([{ id: 'furina', name: 'Furina' }])
  })

  it('a welcome with only bots it cannot use still joins, with none', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = (o) => welcomeFor(o).map(([kind, body]) => [kind, { ...body, bots: [{ id: '', name: 'Nobody' }] }])
    await joinAsGuest(testInvite(), 'Mac', store, mailbox, clock)
    const saved = store.access(OWNER.inbox)!
    expect(saved.guestId).toBe('g_mei')
    expect(saved.bots).toEqual([])
  })

  it('a join left before its welcome stays gone', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = (o) => {
      store.remove(OWNER.inbox)
      return welcomeFor(o)
    }
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).not.toBe('joined')
    expect(store.access(OWNER.inbox)).toBeNull()
  })

  it('refusal codes map and remove the record', async () => {
    for (const [owner, mine] of [['invite_used', 'used'], ['invite_expired', 'expired'], ['invite_unknown', 'unknown'], ['already_joined', 'already_joined'], ['unavailable', 'unavailable']]) {
      const { mailbox, store, clock } = fixture()
      mailbox.respond = (o) => [['guest.reply', { req: o.body.req, ok: false, code: owner }]]
      expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe(mine)
      expect(store.access(OWNER.inbox) === null, owner).toBe(owner !== 'unavailable')
    }
  })

  it('an unavailable refusal is read once, so a retry after the owner recovers joins', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = (o) => [['guest.reply', { req: o.body.req, ok: false, code: 'unavailable' }]]
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('unavailable')
    mailbox.respond = welcomeFor
    await finishJoin(store.access(OWNER.inbox)!, store, mailbox, clock)
    expect(store.access(OWNER.inbox)!.guestId).toBe('g_mei')
  })

  it('an expired invite is refused before any call', async () => {
    const { mailbox, store, clock } = fixture()
    expect(await code(joinAsGuest(testInvite({ exp: START }), 'Mac', store, mailbox, clock))).toBe('expired')
    expect(mailbox.registered).toEqual([])
  })

  it('a stale_bot refusal removes the saved join and retrying the same invite works after the owner fixes it', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.respond = (o) => [['guest.reply', { req: o.body.req, ok: false, code: 'stale_bot' }]]
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('stale_bot')
    expect(store.access(OWNER.inbox)).toBeNull()
    mailbox.guestSign = null
    mailbox.guestSeal = null
    mailbox.respond = welcomeFor
    const done = await joinAsGuest(testInvite(), 'Mac', store, mailbox, clock)
    expect(done.guestId).toBe('g_mei')
    expect(store.access(OWNER.inbox)!.bots.map((b) => b.name)).toEqual(['Furina', 'Zhongli'])
  })

  it('a gone invite sender reads as used', async () => {
    const { mailbox, store, clock } = fixture()
    mailbox.sendError = () => new GuestMailboxError('unauthorized', 401)
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('used')
    expect(store.list()).toEqual([])
  })

  it('no answer resends the same join once then times out', async () => {
    const { mailbox, store, clock } = fixture()
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('timed_out')
    expect(mailbox.kinds).toEqual(['guest.join', 'guest.join'])
    expect(mailbox.sent[0].idempotencyKey).toBe(mailbox.sent[1].idempotencyKey)
    expect(clock.now() - START).toBeGreaterThanOrEqual(60)
    // Kept, so a relaunch can finish it.
    expect(store.access(OWNER.inbox)?.pendingJoin).not.toBeNull()
  })

  it('a relaunch finishes a saved join', async () => {
    const { mailbox, store, clock } = fixture()
    await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))
    const saved = store.access(OWNER.inbox)!
    mailbox.respond = welcomeFor
    const done = await finishJoin(saved, store, mailbox, clock)
    expect(done.keys).toEqual(saved.keys)
    expect(mailbox.sent.at(-1)!.idempotencyKey).toBe(saved.pendingJoin!.envelopeId)
    expect(store.access(OWNER.inbox)!.guestId).toBe('g_mei')
    // The same invite again finishes the kept join instead of starting another.
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('already_joined')
  })

  it('no safe storage refuses join', async () => {
    const { mailbox, clock } = fixture()
    const store = new GuestAccessStore(memoryVault(false))
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('no_safe_storage')
    expect(mailbox.registered).toEqual([])
  })

  it('an unreadable saved file refuses join as store_unreadable, not as unreachable', async () => {
    const { mailbox, clock } = fixture()
    const vault = memoryVault()
    vault.read = () => { throw new Error('bad decrypt') }
    const store = new GuestAccessStore(vault)
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('store_unreadable')
    expect(mailbox.registered).toEqual([])
  })

  it('a join re-reads first and succeeds once the saved file is readable again, without a reset', async () => {
    const { mailbox, clock } = fixture()
    const vault = memoryVault()
    let fails = true
    const read = vault.read.bind(vault)
    vault.read = () => { if (fails) throw new Error('keychain locked'); return read() }
    const store = new GuestAccessStore(vault)
    mailbox.respond = welcomeFor
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('store_unreadable')
    fails = false
    await joinAsGuest(testInvite(), 'Mac', store, mailbox, clock)
    expect(store.access(OWNER.inbox)!.guestId).toBe('g_mei')
  })

  it('a read-past save that fails does not ack the refusal', async () => {
    const { mailbox, clock } = fixture()
    const vault = memoryVault()
    let failWrites = false
    const write = vault.write.bind(vault)
    vault.write = (text) => (failWrites ? false : write(text))
    const store = new GuestAccessStore(vault)
    mailbox.respond = (o) => {
      failWrites = true
      return [['guest.reply', { req: o.body.req, ok: false, code: 'unavailable' }]]
    }
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('storage_unavailable')
    expect(mailbox.acks).toEqual([])
    expect(store.access(OWNER.inbox)?.cursor).toBe(0)
  })

  it('a refusal whose record cannot be removed says storage is unavailable', async () => {
    const { mailbox, clock } = fixture()
    const vault = memoryVault()
    let failClear = false
    vault.clear = () => !failClear
    const store = new GuestAccessStore(vault)
    mailbox.respond = (o) => {
      failClear = true
      return [['guest.reply', { req: o.body.req, ok: false, code: 'invite_used' }]]
    }
    expect(await code(joinAsGuest(testInvite(), 'Mac', store, mailbox, clock))).toBe('storage_unavailable')
    expect(store.access(OWNER.inbox)?.pendingJoin).not.toBeNull()
  })
})
