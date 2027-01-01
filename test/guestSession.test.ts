import { describe, expect, it, vi } from 'vitest'
import { GuestAccessStore, memoryVault, type GuestAccess, type GuestOpenTurn } from '../src/main/guestAccess'
import { GuestSession, type GuestSessionOptions } from '../src/main/guestSession'
import { GuestMailboxError } from '../src/main/guestMailbox'
import { guestInbox } from '../src/main/roomEnvelope'
import type { OpenedEnvelope } from '../src/main/roomEnvelope'
import { FakeOwnerMailbox, OWNER, START, TestClock, vectorKeys } from './guestFakes'

const until = async (check: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 5))
  }
}

function access(over: Partial<GuestAccess> = {}): GuestAccess {
  return {
    ownerInbox: OWNER.inbox, ownerName: 'Eric', mailbox: 'https://rooms.milim.dev', ownerSign: OWNER.sign_public, ownerSeal: OWNER.seal_public,
    keys: vectorKeys('guest'), deviceId: 'dev_mei_mac', laneToken: 'lane-token-0123456789', pendingJoin: null,
    sendToken: 'send-token-abcdefghijklmnop', guestId: 'g_mei', guestName: 'Mei', bots: [{ id: 'furina', name: 'Furina' }], cursor: 0,
    openTurns: [], ...over,
  }
}

const ok = (o: OpenedEnvelope, data: Record<string, unknown>): [string, Record<string, unknown>][] => [['guest.reply', { req: o.body.req, ok: true, data }]]

function fixture(respond: (o: OpenedEnvelope) => [string, Record<string, unknown>][] = () => [], openTurns: GuestOpenTurn[] = [], over: Partial<GuestAccess> = {},
  onTurn?: GuestSessionOptions['onTurn'], requestWait = 0.05) {
  const clock = new TestClock()
  const a = access({ openTurns, ...over })
  const store = new GuestAccessStore(memoryVault())
  store.save(a)
  const mailbox = new FakeOwnerMailbox(clock, a.keys)
  mailbox.respond = respond
  const revoked: string[] = []
  const session = new GuestSession(a, store, mailbox, { now: () => clock.now(), requestWait, onTurn, onRevoked: (x) => revoked.push(x.ownerInbox) })
  return { clock, store, mailbox, session, revoked }
}

const open = (over: Partial<GuestOpenTurn> = {}): GuestOpenTurn =>
  ({ turn: 't_open', chat: 'c_1', bot: 'furina', text: 'Hi', lastContiguous: -1, sentAt: START - 10, retryOf: null, ...over })

describe('guest session', () => {
  it('binds Classic to the current roster and sends final text only', async () => {
    const classic = 'a'.repeat(64)
    const { session, mailbox } = fixture(o => o.kind === 'guest.bots'
      ? ok(o, { bots: access().bots, classic }) : ok(o, { chat: 'c_1', turn: o.body.turn }))
    session.start()
    try {
      const marker = await session.classicGrant('furina')
      expect(marker).toBe(classic)
      expect(mailbox.sent[0].opened!.body.classic_bot).toBe('furina')
      await session.send('new', 'furina', 'Dinner?', null, [], null, marker)
      const spoken = mailbox.sent[1].opened!
      expect(spoken.kind).toBe('guest.classic')
      expect(spoken.body).toMatchObject({ classic, bot: 'furina', text: 'Dinner?' })
      expect(spoken.body).not.toHaveProperty('voice')
      expect(spoken.body).not.toHaveProperty('files')
    } finally { session.stop() }
  })

  it('makes a Live call through the owner, keeps no key, and binds each turn to the call', async () => {
    const marker = 'a'.repeat(64)
    const { session, mailbox, store } = fixture(o => o.kind === 'guest.live' ? ok(o, { call: 'call-0001', sdp: 'v=0 answer' })
      : ok(o, o.kind === 'guest.live.turn' ? { chat: 'c_1', turn: o.body.turn } : {}))
    session.start()
    try {
      expect(await session.liveStart('call-0001', 'furina', marker, 'v=0 offer')).toBe('v=0 answer')
      await session.liveOn('call-0001')
      const sent = await session.send('new', 'furina', 'Dinner?', null, [], null, marker, { call: 'call-0001', delegation: 'item_1' })
      await session.liveEnd('call-0001')
      expect(mailbox.kinds).toEqual(['guest.live', 'guest.live.on', 'guest.live.turn', 'guest.live.end'])
      expect(mailbox.sent[0].opened!.body).toMatchObject({ call: 'call-0001', bot: 'furina', classic: marker, sdp: 'v=0 offer' })
      const { req, zone, rings, ...turn } = mailbox.sent[2].opened!.body
      expect(req).toBeTruthy()
      expect(rings).toBe(true)
      expect(zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone) // "at five" is five where the guest is
      expect(turn).toEqual({ classic: marker, call: 'call-0001', delegation: 'item_1', turn: sent.turn, chat: 'new', text: 'Dinner?', bot: 'furina' })
      expect(store.access(session.access.ownerInbox)!.openTurns[0]).toMatchObject({ live: { call: 'call-0001', delegation: 'item_1' } })
      expect(JSON.stringify(session.turnRows())).not.toContain(marker)
    } finally { session.stop() }
  })

  it('refuses a Live answer that is no answer, and passes on why the owner ended a call', async () => {
    const over: unknown[] = []
    const clock = new TestClock()
    const a = access()
    const store = new GuestAccessStore(memoryVault())
    store.save(a)
    const mailbox = new FakeOwnerMailbox(clock, a.keys)
    mailbox.respond = o => ok(o, { sdp: 'nonsense' })
    const session = new GuestSession(a, store, mailbox, { now: () => clock.now(), requestWait: 0.05, onLiveOver: (...args) => over.push(args) })
    session.start()
    try {
      await expect(session.liveStart('call-0001', 'furina', 'a'.repeat(64), 'v=0 offer')).rejects.toMatchObject({ code: 'live_failed' })
      mailbox.deliver('guest.live.over', { call: 'call-0001', reason: 'access_changed' }, a.deviceId)
      await until(() => over.length > 0)
      expect(over).toEqual([[a.ownerInbox, 'call-0001', 'access_changed']])
    } finally { session.stop() }
  })

  it('a Live turn restored from before a relaunch resends as its call\'s, never as a typed message', async () => {
    const live = { call: 'call-0001', delegation: 'item_1' }
    const { session, mailbox } = fixture((o) => [['guest.reply', { req: o.body.req, ok: false, code: o.kind === 'guest.sync' ? 'unknown' : 'call_ended' }]],
      [open({ classic: 'a'.repeat(64), live })])
    session.start()
    try {
      await until(() => mailbox.kinds.includes('guest.live.turn'))
      expect(mailbox.sent.find((s) => s.opened?.kind === 'guest.live.turn')!.opened!.body).toMatchObject({ turn: 't_open', ...live })
      expect(mailbox.kinds).not.toContain('guest.send')
      expect(mailbox.kinds).not.toContain('guest.classic')
      // Its call is over, so it never runs: not "didn't reach the bot", with a Retry.
      await until(() => session.snapshot('t_open')?.state.kind === 'failed')
      expect(session.snapshot('t_open')!.state).toMatchObject({ code: 'call_ended' })
    } finally { session.stop() }
  })

  it('does not fall back to a dashboard, cached roster or typed send without Classic access', async () => {
    for (const data of [{ bots: access().bots }, { bots: [], classic: 'b'.repeat(64) }]) {
      const { session, mailbox } = fixture(o => ok(o, data))
      session.start()
      try {
        await expect(session.classicGrant('furina')).rejects.toMatchObject({ code: 'unavailable' })
        expect(mailbox.sent.map(row => row.opened!.kind)).toEqual(['guest.bots'])
      } finally { session.stop() }
    }
    const { session, mailbox } = fixture(undefined, [], { sendToken: null })
    session.start()
    try {
      await expect(session.classicGrant('furina')).rejects.toMatchObject({ code: 'revoked' })
      expect(mailbox.sent).toHaveLength(0)
    } finally { session.stop() }
  })

  it('requests match answers by req', async () => {
    const { session, mailbox } = fixture((o) => o.kind === 'guest.bots' ? ok(o, { bots: [{ id: 'furina', name: 'Furina' }] }) : [])
    session.start()
    try {
      expect(await session.bots()).toEqual([{ id: 'furina', name: 'Furina' }])
      expect(mailbox.sent[0].idempotencyKey).toBe(`q.${mailbox.sent[0].opened!.body.req}`)
      expect(mailbox.sent[0].opened!.link).toBe('dev_mei_mac')
    } finally { session.stop() }
  })

  it("refreshing bots keeps the owner's current bots for the next launch", async () => {
    const { session, store } = fixture((o) => o.kind === 'guest.bots' ? ok(o, { bots: [{ id: 'nahida', name: 'Nahida' }] }) : [])
    session.start()
    try {
      expect(await session.refreshBots()).toBe(true)
      expect(session.access.bots).toEqual([{ id: 'nahida', name: 'Nahida' }])
      expect(store.access(session.access.ownerInbox)?.bots).toEqual([{ id: 'nahida', name: 'Nahida' }])
      expect(await session.refreshBots()).toBe(false)
    } finally { session.stop() }
  })

  it('an empty guest.bots reply clears gone bots without keeping fallback names', async () => {
    const { session, store } = fixture((o) => o.kind === 'guest.bots' ? ok(o, { bots: [] }) : [])
    session.start()
    try {
      expect(await session.refreshBots()).toBe(true)
      expect(session.access.bots).toEqual([])
      expect(store.access(session.access.ownerInbox)?.bots).toEqual([])
      expect(await session.refreshBots()).toBe(false)
    } finally { session.stop() }
  })

  it('a transient or malformed guest.bots reply returns unavailable and keeps the saved bots', async () => {
    const transient = fixture((o) => o.kind === 'guest.bots' ? [['guest.reply', { req: o.body.req, ok: false, code: 'unavailable' }]] : [])
    transient.session.start()
    try {
      await expect(transient.session.refreshBots()).rejects.toMatchObject({ code: 'unavailable' })
      expect(transient.session.access.bots).toEqual([{ id: 'furina', name: 'Furina' }])
      expect(transient.store.access(OWNER.inbox)?.bots).toEqual([{ id: 'furina', name: 'Furina' }])
    } finally { transient.session.stop() }
    const malformed = fixture((o) => o.kind === 'guest.bots' ? ok(o, { features: ['files'] }) : [])
    malformed.session.start()
    try {
      await expect(malformed.session.refreshBots()).rejects.toMatchObject({ code: 'unavailable' })
      expect(malformed.session.access.bots).toEqual([{ id: 'furina', name: 'Furina' }])
    } finally { malformed.session.stop() }
  })

  it('rejects the entire roster if any row is invalid or repeated, without changing stored bots or features', async () => {
    const valid = { id: 'mei', name: 'Mei' }
    for (const bots of [
      [{}], [valid, {}], [valid, valid], [{ id: '', name: 'Mei' }], [{ id: 'mei', name: '  ' }],
      [{ id: 'mei ', name: 'Mei' }], [valid, { id: 'mei ', name: 'Mei' }], [{ id: ' mei', name: 'Mei' }],
    ]) {
      const { session, store } = fixture(o => o.kind === 'guest.bots' ? ok(o, { bots, features: ['files'] }) : [])
      session.start()
      try {
        const before = structuredClone(store.access(OWNER.inbox))
        await expect(session.refreshBots()).rejects.toMatchObject({ code: 'unavailable' })
        expect(session.access.bots).toEqual([{ id: 'furina', name: 'Furina' }])
        expect(store.access(OWNER.inbox)?.bots).toEqual(before?.bots)
        expect(store.access(OWNER.inbox)?.features).toEqual(before?.features)
      } finally { session.stop() }
    }
  })

  it('keeps a padded display name exactly as sent while a padded id is rejected', async () => {
    const bots = [{ id: 'mei', name: '  Mei  ' }]
    const { session, store } = fixture(o => o.kind === 'guest.bots' ? ok(o, { bots, features: ['files'] }) : [])
    session.start()
    try {
      expect(await session.refreshBots()).toBe(true)
      expect(session.access.bots).toEqual(bots)
      expect(store.access(OWNER.inbox)?.bots).toEqual(bots)
    } finally { session.stop() }
  })

  it('a resent request keeps its req and takes one answer', async () => {
    let asked = 0
    const { session, mailbox } = fixture((o) => (asked++ === 0 ? [] : ok(o, { bots: [] })))
    session.start()
    try {
      expect(await session.bots()).toEqual([])
      expect(mailbox.sent).toHaveLength(2)
      expect(mailbox.sent[0].opened!.body.req).toBe(mailbox.sent[1].opened!.body.req)
    } finally { session.stop() }
  })

  it('a late accept names the new chat its send stopped waiting for', async () => {
    const { session, mailbox } = fixture()
    session.start()
    try {
      const sent = await session.send('new', 'furina', 'Hi')
      expect(sent.chat).toBe('new')
      const send = mailbox.sent.findLast((s) => s.opened!.kind === 'guest.send')!.opened!
      mailbox.deliver('guest.reply', { req: send.body.req, ok: true, data: { turn: sent.turn, chat: 'c_9' } }, send.link)
      await vi.waitFor(() => expect(session.turnRows().find((r) => r.snapshot.turn === sent.turn)?.chat).toBe('c_9'))
    } finally { session.stop() }
  })

  it('a late refusal fails its turn with the refusal', async () => {
    const { session, mailbox } = fixture()
    session.start()
    try {
      const sent = await session.send('new', 'furina', 'Hi')
      const send = mailbox.sent.findLast((s) => s.opened!.kind === 'guest.send')!.opened!
      mailbox.deliver('guest.reply', { req: send.body.req, ok: false, code: 'cap_reached' }, send.link)
      await vi.waitFor(() => expect(session.turnRows().find((r) => r.snapshot.turn === sent.turn)?.snapshot.state)
        .toMatchObject({ kind: 'failed', code: 'cap_reached' }))
    } finally { session.stop() }
  })

  it.each(['early', 'late'])('routes an %s accept when a new chat POST loses its receipt', async (timing) => {
    const { session, mailbox, store } = fixture()
    const accept = () => {
      const sent = mailbox.sent[0].opened!
      session.handle(mailbox.sealedForGuest('guest.reply', { req: sent.body.req, ok: true, data: { chat: 'c_9' } }, sent.link, 1))
    }
    const deliver = mailbox.send.bind(mailbox)
    mailbox.send = async (...args) => {
      await deliver(...args)
      if (timing === 'early') accept()
      throw timing === 'early' ? new GuestMailboxError('unreachable') : new GuestMailboxError('bad_answer', 201)
    }
    const sent = await session.send('new', 'furina', 'Hello')
    expect(sent.chat).toBe(timing === 'early' ? 'c_9' : 'new')
    if (timing === 'late') accept()
    expect(session.turnRows()[0]?.chat).toBe('c_9')
    expect(store.access(OWNER.inbox)?.openTurns[0]?.chat).toBe('c_9')
    expect(mailbox.sent).toHaveLength(1)
  })

  it('honors a refusal that beats an interrupted POST receipt', async () => {
    const { session, mailbox, store } = fixture()
    const deliver = mailbox.send.bind(mailbox)
    mailbox.send = async (...args) => {
      await deliver(...args)
      const sent = mailbox.sent[0].opened!
      session.handle(mailbox.sealedForGuest('guest.reply', { req: sent.body.req, ok: false, code: 'cap_reached' }, sent.link, 1))
      throw new GuestMailboxError('unreachable')
    }
    await session.send('new', 'furina', 'Hello')
    expect(session.turnRows()[0]?.snapshot.state).toMatchObject({ kind: 'failed', code: 'cap_reached' })
    expect(store.access(OWNER.inbox)?.openTurns).toEqual([])
  })

  it('keeps a sent turn for sync when the mailbox returns an oversized success receipt', async () => {
    const { session, mailbox, store } = fixture()
    mailbox.sendError = () => new GuestMailboxError('bad_answer', 201)
    const { turn } = await session.send('c_1', 'furina', 'Hello')
    expect(store.access(OWNER.inbox)?.openTurns.map((open) => open.turn)).toEqual([turn])
    expect(mailbox.sent).toHaveLength(1)
  })

  it('no answer twice is unreachable', async () => {
    const { session } = fixture()
    session.start()
    try {
      await expect(session.bots()).rejects.toMatchObject({ code: 'unreachable' })
    } finally { session.stop() }
  })

  it('refusal codes surface', async () => {
    const { session } = fixture((o) => [['guest.reply', { req: o.body.req, ok: false, code: 'cap_reached' }]])
    session.start()
    try {
      await expect(session.chats('furina')).rejects.toMatchObject({ code: 'cap_reached' })
    } finally { session.stop() }
  })

  it('reader acks after handling and saves cursor', async () => {
    const { session, mailbox, store } = fixture()
    mailbox.deliver('guest.stream', { turn: 't_x', n: 0, items: [{ t: 'delta', text: 'Hi' }] }, 'dev_mei_mac')
    session.start()
    try {
      await until(() => store.access(OWNER.inbox)!.cursor === 1)
      expect(mailbox.acks).toContain(1)
      expect(session.snapshot('t_x')!.text).toBe('Hi')
    } finally { session.stop() }
  })

  it('an envelope that does not open is acked and dropped', async () => {
    const { session, mailbox, store } = fixture()
    mailbox.deliver('guest.stream', { turn: 't_x', n: 0, items: [{ t: 'delta', text: 'Hi' }] }, 'dev_mei_mac', 'not-the-lane')
    session.start()
    try {
      await until(() => mailbox.acks.includes(1))
      expect(session.snapshot('t_x')).toBeNull()
      expect(store.access(OWNER.inbox)!.cursor).toBe(1)
    } finally { session.stop() }
  })

  it('revoked wipes only that owner', async () => {
    const { session, mailbox, store, revoked } = fixture()
    const other = access({ ownerInbox: 'B'.repeat(43), ownerName: 'Ana' })
    store.save(other)
    session.handle(mailbox.sealedForGuest('guest.revoked', {}, 'dev_mei_mac', 1))
    expect(session.revoked).toBe(true)
    expect(store.access(OWNER.inbox)).toBeNull()
    expect(store.access(other.ownerInbox)).not.toBeNull()
    expect(revoked).toEqual([OWNER.inbox])
  })

  it('resumes an open turn with a sync after relaunch', async () => {
    const { session, mailbox } = fixture(() => [], [open({ lastContiguous: 3 })])
    session.start()
    try {
      await until(() => mailbox.kinds.length > 0)
      expect(mailbox.kinds).toEqual(['guest.sync'])
      expect(mailbox.sent[0].opened!.body).toMatchObject({ turn: 't_open', after: -1 })
    } finally { session.stop() }
  })

  it('a Classic turn restored from before a relaunch keeps its marker and resends as guest.classic', async () => {
    const marker = 'a'.repeat(64)
    const { session, mailbox } = fixture((o) => o.kind === 'guest.sync' ? [['guest.reply', { req: o.body.req, ok: false, code: 'unknown' }]] : [], [open({ classic: marker })])
    session.start()
    try {
      expect(session.turnRows()).toHaveLength(1)
      expect(session.turnRows()[0]).toMatchObject({ classic: true, snapshot: { turn: 't_open' } })
      await until(() => mailbox.kinds.includes('guest.classic'))
      const resent = mailbox.sent.find((s) => s.opened?.kind === 'guest.classic')!.opened!.body
      expect(resent).toMatchObject({ turn: 't_open', text: 'Hi', chat: 'c_1', bot: 'furina', classic: marker })
      expect(mailbox.kinds).not.toContain('guest.send')
    } finally { session.stop() }
  })

  it('a sync refused as unknown sends the same turn once', async () => {
    const { session, mailbox } = fixture((o) => o.kind === 'guest.sync' ? [['guest.reply', { req: o.body.req, ok: false, code: 'unknown' }]] : [], [open()])
    session.start()
    try {
      await until(() => mailbox.kinds.includes('guest.send'))
      const resent = mailbox.sent.find((s) => s.opened?.kind === 'guest.send')!.opened!.body
      expect(resent).toMatchObject({ turn: 't_open', text: 'Hi', chat: 'c_1', bot: 'furina' })
      session.sync('t_open', -1)
      await until(() => session.snapshot('t_open')?.state.kind === 'failed')
      expect(session.snapshot('t_open')!.state).toEqual({ kind: 'failed', code: 'not_sent', tools: null })
      expect(mailbox.kinds.filter((k) => k === 'guest.send')).toHaveLength(1)
    } finally { session.stop() }
  })

  it('a send is accepted with its chat and closes on done', async () => {
    const turns: string[] = []
    const { session, store } = fixture((o) => o.kind === 'guest.send'
      ? [...ok(o, { turn: o.body.turn, chat: 'c_new_1' }), ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }]]
      : [])
    session.start()
    try {
      const sent = await session.send('new', 'furina', 'Hi Furina')
      expect(sent.chat).toBe('c_new_1')
      turns.push(sent.turn)
      await until(() => session.snapshot(sent.turn)?.state.kind === 'done')
      expect(session.snapshot(sent.turn)!.text).toBe('Hello')
      await until(() => store.access(OWNER.inbox)!.openTurns.length === 0)
    } finally { session.stop() }
  })

  it('a sent turn is told to every window at once, with its words, chat and bot', async () => {
    const events: { chat: string; text: string; bot: string; gone: boolean }[] = []
    const { session } = fixture((o) => o.kind === 'guest.send' ? ok(o, { turn: o.body.turn, chat: 'c_1' }) : [], [], {},
      (_o, _s, meta) => events.push({ chat: meta.chat, text: meta.text, bot: meta.bot, gone: meta.gone }))
    session.start()
    try {
      const sending = session.send('c_1', 'furina', 'Hi Furina')
      // Before the owner's accept: the message already shows.
      expect(events[0]).toEqual({ chat: 'c_1', text: 'Hi Furina', bot: 'furina', gone: false })
      await sending
    } finally { session.stop() }
  })

  it('a retry of a files-only message sends the same files again', async () => {
    const files = [{ upload: '20261219-' + 'd'.repeat(32), name: 'menu.png' }]
    const voice = { upload: '20261219-' + 'e'.repeat(32), name: 'voice.webm' }
    const { session, mailbox } = fixture((o) => o.kind === 'guest.send' ? ok(o, { turn: o.body.turn, chat: 'c_1' }) : [])
    session.start()
    try {
      const first = await session.send('c_1', 'furina', '', null, files, voice)
      await session.send('c_1', 'furina', '', first.turn)
      const retried = mailbox.sent.filter((s) => s.opened?.kind === 'guest.send').at(-1)!.opened!.body
      expect(retried.retry_of).toBe(first.turn)
      expect(retried.files).toEqual(files)
      expect(retried.voice).toEqual(voice)
    } finally { session.stop() }
  })

  it('a refused send tells windows the turn is gone', async () => {
    const events: { turn: string; gone: boolean }[] = []
    const { session } = fixture((o) => o.kind === 'guest.send' ? [['guest.reply', { req: o.body.req, ok: false, code: 'busy' }]] : [], [], {},
      (_o, snap, meta) => events.push({ turn: snap.turn, gone: meta.gone }))
    session.start()
    try {
      await expect(session.send('c_1', 'furina', 'Hi')).rejects.toMatchObject({ code: 'busy' })
      expect(events.at(-1)).toMatchObject({ gone: true })
      expect(session.turnRows()).toEqual([])
    } finally { session.stop() }
  })

  it('a turn open from before a relaunch keeps its words for the windows', () => {
    const { session } = fixture(() => [], [open({ text: 'Still there?' })])
    expect(session.turnRows()).toEqual([expect.objectContaining({ chat: 'c_1', text: 'Still there?', bot: 'furina', sentAt: START - 10, retryOf: null })])
  })

  it('leave removes the record even with no answer', async () => {
    const { session, mailbox, store } = fixture()
    mailbox.advancesOnEmptyPoll = true
    session.start()
    await session.leave()
    expect(mailbox.kinds).toEqual(['guest.leave'])
    expect(store.access(OWNER.inbox)).toBeNull()
  })

  it('leave says storage_unavailable when the record cannot be removed', async () => {
    const { session, mailbox, store } = fixture()
    mailbox.advancesOnEmptyPoll = true
    session.start()
    store.remove = () => false
    await expect(session.leave()).rejects.toMatchObject({ code: 'storage_unavailable' })
    expect(store.access(OWNER.inbox)).not.toBeNull()
  })

  it('a request stopped while it waits does not post again', async () => {
    const { session, mailbox } = fixture(() => [])
    session.start()
    try {
      const asking = session.bots()
      await until(() => mailbox.sent.length === 1)
      session.stop()
      await expect(asking).rejects.toMatchObject({ code: 'unavailable' })
      expect(mailbox.sent).toHaveLength(1)
    } finally { session.stop() }
  })

  it('a finished turn survives a user-only page until its reply lands; a failed one stays', async () => {
    const page = (text: string) => ({ messages: [{ id: 1, role: 'user', text, at: START + 1, author: null, truncated: false, files: [], cards: null, missingPictures: 0 }], more: false })
    const finished = fixture((o) => o.kind === 'guest.send'
      ? [...ok(o, { turn: o.body.turn, chat: 'c_1' }), ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }]]
      : [])
    finished.session.start()
    try {
      const sent = await finished.session.send('c_1', 'furina', 'Hi')
      await until(() => finished.session.snapshot(sent.turn)?.state.kind === 'done')
      finished.session.pruneClosed('c_1', page('Hi'), finished.clock.now())
      expect(finished.session.turnRows().map(row => row.snapshot.text)).toEqual(['Hello'])
      const history = page('Hi')
      history.messages.push({ ...history.messages[0], id: 2, role: 'assistant', text: 'Hello' })
      finished.session.pruneClosed('c_1', history, finished.clock.now())
      expect(finished.session.turnRows()).toEqual([])
    } finally { finished.session.stop() }
    const failed = fixture((o) => o.kind === 'guest.send'
      ? [...ok(o, { turn: o.body.turn, chat: 'c_1' }), ['guest.failed', { turn: o.body.turn, n: 0, code: 'turn_failed' }]]
      : [])
    failed.session.start()
    try {
      const sent = await failed.session.send('c_1', 'furina', 'Hi')
      await until(() => failed.session.snapshot(sent.turn)?.state.kind === 'failed')
      failed.session.pruneClosed('c_1', page('Hi'), failed.clock.now())
      expect(failed.session.turnRows().map((r) => r.snapshot.turn)).toEqual([sent.turn])
    } finally { failed.session.stop() }
  })

  it('a fresh window cannot claim a pre-send exchange again or spend the same answer twice', async () => {
    const messages = [
      { id: 1, role: 'user', text: 'Hi', at: START + 2 },
      { id: 2, role: 'assistant', text: 'Hello', at: START + 2 },
    ]
    const { session, clock } = fixture(o => o.kind === 'guest.page' ? ok(o, { messages, more: false })
      : o.kind === 'guest.send' ? [...ok(o, { turn: o.body.turn, chat: 'c_1' }),
        ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }]] : [])
    session.start()
    try {
      await session.page('c_1')
      clock.advance(3)
      const sentTurns: string[] = []
      for (let i = 0; i < 2; i++) {
        const sent = await session.send('c_1', 'furina', 'Hi')
        sentTurns.push(sent.turn)
        await until(() => session.snapshot(sent.turn)?.state.kind === 'done')
      }
      expect((await session.page('c_1')).messages[0].firstSeenAt).toBe(START)
      expect(session.turnRows()).toHaveLength(2)
      messages.push({ ...messages[0], id: 3 }, { ...messages[1], id: 4 })
      const stamped = await session.page('c_1')
      expect(stamped.messages.filter(row => row.id === 3 || row.id === 4).map(row => row.retiredBy)).toEqual([sentTurns[0], sentTurns[0]])
      await session.page('c_1')
      expect(session.turnRows()).toHaveLength(1)
      messages.push({ ...messages[0], id: 5 }, { ...messages[1], id: 6 })
      await session.page('c_1')
      expect(session.turnRows()).toHaveLength(0)
    } finally { session.stop() }
  })

  it('keeps a complete local answer when the page holds only a shortened prefix', async () => {
    const page = () => ({ messages: [
      { id: 1, role: 'user', text: 'Hi', at: START + 1, author: null, truncated: false, files: [], cards: null, missingPictures: 0 },
      { id: 2, role: 'assistant', text: 'A long saved', at: START + 2, author: null, truncated: true, files: [], cards: null, missingPictures: 0 },
    ], more: false })
    const { session, clock } = fixture(o => o.kind === 'guest.send'
      ? [...ok(o, { turn: o.body.turn, chat: 'c_1' }), ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'A long saved reply', usage: {} }]]
      : [])
    session.start()
    try {
      const sent = await session.send('c_1', 'furina', 'Hi')
      await until(() => session.snapshot(sent.turn)?.state.kind === 'done')
      const shortened = page()
      session.pruneClosed('c_1', shortened, clock.now())
      expect(session.turnRows().map(row => row.snapshot.text)).toEqual(['A long saved reply'])
      expect((shortened.messages[1] as { retiredBy?: string }).retiredBy).toBeUndefined()
    } finally { session.stop() }
  })

  it('inherits the earlier cursor interval and bounds observation history without reusing a retired answer', async () => {
    let messages = [{ id: 10, role: 'user', text: 'Hi', at: START }, { id: 11, role: 'assistant', text: 'Hello', at: START }]
    const exchange = messages
    const { session, clock } = fixture(o => o.kind === 'guest.page' ? ok(o, { messages, more: true })
      : o.kind === 'guest.send' ? [...ok(o, { turn: o.body.turn, chat: 'c_1' }),
        ['guest.done', { turn: o.body.turn, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }]] : [])
    session.start()
    try {
      for (let i = 0; i < 2; i++) {
        const sent = await session.send('c_1', 'furina', 'Hi')
        await until(() => session.snapshot(sent.turn)?.state.kind === 'done')
      }
      await session.page('c_1')
      expect(session.turnRows()).toHaveLength(1)
      clock.advance(1)
      messages = [{ ...exchange[0], id: 9 }]
      expect((await session.page('c_1', 10)).messages[0]).toMatchObject({ firstSeenAt: START, returnedAt: START })
      for (let offset = 0; offset < 1000; offset += 50) {
        messages = Array.from({ length: 50 }, (_, i) => ({ ...exchange[0], id: offset + i }))
        await session.page('c_busy')
      }
      clock.advance(1)
      messages = [{ ...exchange[0], id: 999 }]
      expect((await session.page('c_busy')).messages[0].firstSeenAt).toBe(START + 1)
      messages = [{ ...exchange[0], id: 9 }]
      expect((await session.page('c_1')).messages[0].firstSeenAt).toBe(START + 2)
      messages = exchange
      await session.page('c_1')
      expect(session.turnRows()).toHaveLength(1)
    } finally { session.stop() }
  })

  it('keeps the newest 100 completed turns without evicting open or failed turns', () => {
    const opens = Array.from({ length: 103 }, (_, i) => open({ turn: `t_${i}` }))
    const { session, mailbox } = fixture(() => [], opens)
    try {
      session.handle(mailbox.sealedForGuest('guest.failed', { turn: 't_0', n: 0, code: 'turn_failed' }, 'dev_owner', 1))
      for (let i = 1; i <= 101; i++) {
        session.handle(mailbox.sealedForGuest('guest.done', { turn: `t_${i}`, n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }, 'dev_owner', i + 1))
        if (i === 100) expect(session.snapshot('t_1')?.state.kind).toBe('done')
      }
      expect(session.turnRows().filter(row => row.snapshot.state.kind === 'done')).toHaveLength(100)
      expect(session.snapshot('t_1')).toBeNull()
      expect(session.snapshot('t_101')?.state.kind).toBe('done')
      expect(session.snapshot('t_0')?.state.kind).toBe('failed')
      expect(session.snapshot('t_102')?.state.kind).toBe('arriving')
    } finally { session.stop() }
  })

  it('slash text is refused locally', async () => {
    const { session, mailbox } = fixture()
    await expect(session.send('c_1', 'furina', '/model gpt')).rejects.toMatchObject({ code: 'slash_refused' })
    await expect(session.send('c_1', 'furina', 'x'.repeat(32_001))).rejects.toMatchObject({ code: 'too_large' })
    expect(mailbox.sent).toEqual([])
  })

  it('suspend aborts the in-flight long poll and resume starts a fresh one from the saved cursor', async () => {
    const { session, mailbox, store } = fixture()
    let firstSignal: AbortSignal | undefined
    let aborted = false
    const seen: number[] = []
    const original = mailbox.fetch.bind(mailbox)
    mailbox.fetch = ((keys, after, limit, wait, signal) => {
      seen.push(after)
      if (seen.length === 1) {
        firstSignal = signal
        return new Promise((_, reject) => {
          signal?.addEventListener('abort', () => { aborted = true; reject(new Error('aborted')) })
        })
      }
      return original(keys, after, limit, wait, signal)
    }) as typeof mailbox.fetch
    session.start()
    try {
      await until(() => seen.length === 1)
      expect(firstSignal?.aborted).toBe(false)
      session.pause()
      await until(() => aborted)
      expect(firstSignal?.aborted).toBe(true)
      session.resume()
      await until(() => seen.length >= 2)
      expect(seen[1]).toBe(0)
      expect(store.access(OWNER.inbox)!.cursor).toBe(0)
    } finally { session.stop() }
  })

  it('suspend pauses the poll and resume reads on', async () => {
    const { session, mailbox, store } = fixture()
    session.start()
    session.pause()
    mailbox.deliver('guest.stream', { turn: 't_x', n: 0, items: [{ t: 'delta', text: 'Hi' }] }, 'dev_mei_mac')
    await new Promise((r) => setTimeout(r, 30))
    expect(session.snapshot('t_x')).toBeNull()
    session.resume()
    try {
      await until(() => session.snapshot('t_x')?.text === 'Hi')
      expect(store.access(OWNER.inbox)!.cursor).toBe(1)
    } finally { session.stop() }
  })

  it('aborts outstanding writes and does not restart or sync after stop', async () => {
    const { session, mailbox, clock } = fixture(() => [], [open()])
    const send = vi.spyOn(mailbox, 'send')
    session.start()
    session.stop()
    clock.advance(60)
    session.checkOpenTurns()
    session.sync('t_open', 0)
    session.start()
    await expect(session.bots()).rejects.toMatchObject({ code: 'unavailable' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0].at(-1)).toMatchObject({ aborted: true })
  })

  it('does not write an ack after a revoke in a fetched page', async () => {
    const { session, mailbox } = fixture()
    mailbox.deliver('guest.revoked', {}, 'dev_mei_mac')
    session.start()
    try {
      await until(() => session.revoked)
      expect(mailbox.acks).toEqual([])
    } finally { session.stop() }
  })

  it('a stopped session never saves its record back', () => {
    const { session, mailbox, store } = fixture(() => [], [open()])
    session.start()
    session.stop()
    store.remove(OWNER.inbox)
    session.handle(mailbox.sealedForGuest('guest.done', { turn: 't_open', n: 0, part: 0, parts: 1, text: 'Hello', usage: {} }, 'dev_mei_mac', 5))
    expect(store.access(OWNER.inbox)).toBeNull()
  })

  it('stop lets a file window waiting for its chunks go and clears its timer', async () => {
    const offer = 'f.' + 'a'.repeat(32)
    const { session } = fixture((o) => o.kind === 'guest.file'
      ? ok(o, { name: 'x', size: 10, sha256: '0'.repeat(64), of: 1, from: 0 }) : [], [], {}, undefined, 5)
    const scheduled = vi.spyOn(globalThis, 'setTimeout')
    const cleared = vi.spyOn(globalThis, 'clearTimeout')
    session.start()
    try {
      const window = session.fileWindow(offer, 0)
      const waits = () => scheduled.mock.calls.filter((call) => call[1] === 5000)
      // The reply wait is the first 5 s timer; the chunk wait is scheduled after the head arrives.
      await vi.waitFor(() => expect(waits()).toHaveLength(2))
      const timer = scheduled.mock.results[scheduled.mock.calls.indexOf(waits()[1])].value
      session.stop()
      await vi.waitFor(() => expect(cleared).toHaveBeenCalledWith(timer))
      const got = await window
      expect(got.head).toEqual(expect.objectContaining({ file: offer, of: 1 }))
      expect(got.chunks.size).toBe(0)
    } finally {
      session.stop()
      scheduled.mockRestore()
      cleared.mockRestore()
    }
  })

  it('a file reply that lands after stop arms no chunk timer', async () => {
    const offer = 'f.' + 'a'.repeat(32)
    // The owner never answers on its own: the reply reaches the session as early only after stop().
    const { session, mailbox } = fixture(() => [], [], {}, undefined, 5)
    const scheduled = vi.spyOn(globalThis, 'setTimeout')
    const waits = () => scheduled.mock.calls.filter((call) => call[1] === 5000)
    session.start()
    try {
      const window = session.fileWindow(offer, 0)
      await until(() => mailbox.sent.length === 1)
      const asked = mailbox.sent[0]!.opened!
      session.stop()
      const before = waits().length
      session.handle(mailbox.sealedForGuest('guest.reply', {
        req: asked.body.req, ok: true, data: { name: 'x', size: 10, sha256: '0'.repeat(64), of: 1, from: 0 },
      }, asked.link, 1))
      const got = await window
      expect(got.head.file).toBe(offer)
      expect(got.chunks.size).toBe(0)
      // No chunk wait was armed for the chunks a stopped session can no longer receive.
      expect(waits()).toHaveLength(before)
    } finally {
      session.stop()
      scheduled.mockRestore()
    }
  })

  it('the guest inbox is the guest key’s', () => {
    expect(guestInbox(vectorKeys('guest'))).toBe('j7NnzfllScIIBFyLeTVZP1f809IgHm2E4lAJHLHiZVA')
  })
})
