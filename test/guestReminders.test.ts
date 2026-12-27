import { describe, expect, it } from 'vitest'
import { GuestAccessStore, memoryVault, type GuestAccess } from '../src/main/guestAccess'
import { GuestSession } from '../src/main/guestSession'
import { GuestService } from '../src/main/guestService'
import type { OpenedEnvelope } from '../src/main/roomEnvelope'
import {
  MAX_REMINDER_SEEN, decodeReminderCard, decodeReminderRow, decodeRemindersReply, instantTimeText,
  reminderRepeatText, reminderRowRepeatText, reminderTimeText, wallClockInstant, type GuestReminderCard, type GuestReminderRow,
} from '../src/shared/guestReminders'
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

const ROW_ID = '0123456789abcdef'
const row = (over: Partial<GuestReminderRow> = {}): GuestReminderRow => ({
  id: ROW_ID, bot: 'furina', text: 'Pick up the kids', how: 'notification', at: START + 3600,
  zone: 'America/New_York', start: '2026-12-26T17:00', repeat: null, paused: false, ...over,
})

function fixture(respond: (o: OpenedEnvelope) => [string, Record<string, unknown>][] = () => [], over: Partial<GuestAccess> = {},
  options: { zone?: () => string; onReminder?: (owner: string, reminder: GuestReminderCard) => void } = {}) {
  const clock = new TestClock()
  const a = access(over)
  const store = new GuestAccessStore(memoryVault())
  store.save(a)
  const mailbox = new FakeOwnerMailbox(clock, a.keys)
  mailbox.respond = respond
  const reminders: GuestReminderCard[] = []
  const session = new GuestSession(a, store, mailbox, {
    now: () => clock.now(), requestWait: 0.05, zone: options.zone,
    onReminder: options.onReminder ?? ((_owner, card) => reminders.push(card)),
  })
  return { clock, store, mailbox, session, reminders }
}

describe('reminder decoding', () => {
  it('decodes a whole list soonest first and paused last, dropping only a malformed row or job', () => {
    const data = decodeRemindersReply({
      reminders: [
        row({ id: 'bbbbbbbbbbbbbbbb', paused: true, at: null }),
        row({ id: 'aaaaaaaaaaaaaaaa', at: START + 7200 }),
        {}, // malformed row: dropped
        row({ id: 'cccccccccccccccc', at: START + 60 }),
      ],
      others: [{ bot: 'furina', name: 'Morning news', at: START + 100, paused: false }, { bot: 'furina' }],
    })!
    expect(data.reminders.map((r) => r.id)).toEqual(['cccccccccccccccc', 'aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'])
    expect(data.others).toEqual([{ bot: 'furina', name: 'Morning news', at: START + 100, paused: false }])
  })

  it('keeps a row with an unknown how, repeat unit or newer fields', () => {
    const data = decodeRemindersReply({
      reminders: [{
        id: ROW_ID, bot: 'furina', text: 'Water the plants', how: 'future-delivery', at: START + 10,
        zone: 'Europe/London', start: '2026-12-26T17:00', paused: false, extra: { from: 'newer owner' },
        repeat: { unit: 'fortnight', interval: 3, days: [1, 4, 9, 1], future: true },
      }],
      others: [],
    })!
    expect(data.reminders).toHaveLength(1)
    expect(data.reminders[0]).toMatchObject({
      id: ROW_ID, how: 'future-delivery', repeat: { unit: 'fortnight', interval: 3, days: [1, 4] },
    })
  })

  it('refuses a malformed list instead of reading it as empty', () => {
    for (const bad of [null, [], {}, { reminders: null }, { reminders: {} }, { reminders: [], others: 'x' }]) {
      expect(decodeRemindersReply(bad), JSON.stringify(bad)).toBeNull()
    }
    expect(decodeReminderRow(null)).toBeNull()
    expect(decodeReminderRow({ ...row(), id: 'short' })).toBeNull()
    expect(decodeReminderRow({ ...row(), text: 3 })).toBeNull()
    expect(decodeReminderRow({ ...row(), repeat: { unit: 'day', interval: 0 } })).toBeNull()
  })

  it('decodes an arrival card with or without its chat, and drops a malformed one', () => {
    expect(decodeReminderCard({ id: `${ROW_ID}.1793600000`, bot: 'furina', text: 'Call Mum', due: 1793600000 }))
      .toEqual({ id: `${ROW_ID}.1793600000`, bot: 'furina', text: 'Call Mum', due: 1793600000 })
    expect(decodeReminderCard({ id: 'r.1', bot: 'furina', text: 'Call Mum', due: 1793600000, chat: 'c_1', extra: 1 }))
      .toEqual({ id: 'r.1', bot: 'furina', text: 'Call Mum', due: 1793600000, chat: 'c_1' })
    for (const bad of [null, {}, { id: 'r.1', bot: 'furina', text: '', due: 1 }, { id: 'r.1', bot: 'furina', text: 'x', due: '1' },
      { id: 'r.1', bot: 'furina', text: 'x', due: 1, chat: '' }]) {
      expect(decodeReminderCard(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('reminder words', () => {
  const utc = (y: number, m: number, d: number, h: number, mi = 0) => Math.floor(Date.UTC(y, m - 1, d, h, mi) / 1000)

  it('names repeats in plain words', () => {
    expect(reminderRepeatText({ unit: 'day', interval: 1 }, 'en-US')).toBe('Every day')
    expect(reminderRepeatText({ unit: 'day', interval: 2 }, 'en-US')).toBe('Every 2 days')
    expect(reminderRepeatText({ unit: 'hour', interval: 1 }, 'en-US')).toBe('Every hour')
    expect(reminderRepeatText({ unit: 'hour', interval: 3 }, 'en-US')).toBe('Every 3 hours')
    expect(reminderRepeatText({ unit: 'week', interval: 1, days: [0, 1, 2, 3, 4] }, 'en-US')).toBe('Every weekday')
    expect(reminderRepeatText({ unit: 'week', interval: 2, days: [1, 4] }, 'en-US')).toBe('Every 2 weeks on Tue, Fri')
    expect(reminderRepeatText({ unit: 'week', interval: 1, days: [1, 4] }, 'en-US')).toBe('Every week on Tue, Fri')
    expect(reminderRepeatText({ unit: 'week', interval: 1 }, 'en-US')).toBe('Every week')
    expect(reminderRepeatText({ unit: 'month', interval: 1 }, 'en-US')).toBe('Every month')
    expect(reminderRepeatText({ unit: 'month', interval: 2 }, 'en-US')).toBe('Every 2 months')
    expect(reminderRepeatText({ unit: 'year', interval: 1 }, 'en-US')).toBe('Every year')
    expect(reminderRepeatText({ unit: 'year', interval: 2 }, 'en-US')).toBe('Every 2 years')
    expect(reminderRepeatText({ unit: 'fortnight', interval: 1 } as never, 'en-US')).toBe('Repeats')
    expect(reminderRepeatText(null, 'en-US')).toBeNull()
  })

  it('says Today, Tomorrow and weekday+date in the reader\'s locale and device zone', () => {
    const now = utc(2026, 12, 25, 15)
    const options = { now, locale: 'en-US', timeZone: 'America/New_York' }
    // Same New York day (10:00 AM), 5:00 PM.
    expect(instantTimeText(utc(2026, 12, 25, 22), options)).toBe('Today, 5:00 PM')
    // Next New York day, 5:00 PM.
    expect(instantTimeText(utc(2026, 12, 26, 22), options)).toBe('Tomorrow, 5:00 PM')
    // Tuesday, Dec 29, 5:00 PM.
    expect(instantTimeText(utc(2026, 12, 29, 22), options)).toBe('Tue, Dec 29, 5:00 PM')
  })

  it('shows a reminder in the device zone as the instant it is, even when its zone differs', () => {
    const now = utc(2026, 12, 25, 15)
    // 17:00 in London on the 26th (= 12:00 PM New York on the 26th): a paused row has only its wall clock.
    const paused = row({ at: null, paused: true, zone: 'Europe/London', start: '2026-12-26T17:00' })
    expect(wallClockInstant(paused.start, paused.zone)).toBe(utc(2026, 12, 26, 17))
    expect(reminderTimeText(paused, { now, locale: 'en-US', timeZone: 'America/New_York' })).toBe('Tomorrow, 12:00 PM')
    // One that repeats says its time of day, not the date it first came months ago.
    const daily = row({ at: null, paused: true, zone: 'America/New_York', start: '2026-08-01T17:00', repeat: { unit: 'day', interval: 1 } })
    expect(reminderTimeText(daily, { now, locale: 'en-US', timeZone: 'America/New_York' })).toBe('5:00 PM')
    expect(reminderTimeText({ ...daily, repeat: { unit: 'hour', interval: 2 } }, { now, locale: 'en-US' })).toBe('')
    const active = row({ at: utc(2026, 12, 26, 17), zone: 'Europe/London' })
    expect(reminderTimeText(active, { now, locale: 'en-US', timeZone: 'America/New_York' })).toBe('Tomorrow, 12:00 PM')
  })

  it('names the zone its days are in where the reader\'s clock differs', () => {
    const now = utc(2026, 12, 25, 15)
    const read = (over: Partial<GuestReminderRow>, timeZone: string) => reminderRowRepeatText(row(over), { now, locale: 'en-US', timeZone })
    // Monday 00:30 in Tokyo is Sunday morning in Los Angeles.
    const monday = { zone: 'Asia/Tokyo', start: '2026-12-28T00:30', at: utc(2026, 12, 27, 15, 30), repeat: { unit: 'week', interval: 1, days: [0] } }
    expect(reminderTimeText(row(monday), { now, locale: 'en-US', timeZone: 'America/Los_Angeles' })).toBe('Sun, Dec 27, 7:30 AM')
    expect(read(monday, 'America/Los_Angeles')).toBe('Every week on Mon (Asia/Tokyo)')
    expect(read({ ...monday, repeat: { unit: 'week', interval: 1, days: [0, 1, 2, 3, 4] } }, 'America/Los_Angeles')).toBe('Every weekday (Asia/Tokyo)')
    // The same clock, by this name or another; nothing that names no day; a zone nobody knows.
    expect(read(monday, 'Asia/Tokyo')).toBe('Every week on Mon')
    expect(read(monday, 'Japan')).toBe('Every week on Mon')
    expect(read({ ...monday, repeat: { unit: 'day', interval: 1 } }, 'America/Los_Angeles')).toBe('Every day')
    expect(read({ ...monday, zone: 'Mars/Base' }, 'America/Los_Angeles')).toBe('Every week on Mon')
    // The same offset today, another one in summer.
    expect(read({ ...monday, zone: 'America/Phoenix' }, 'America/Denver')).toBe('Every week on Mon (America/Phoenix)')
  })
})

describe('guest reminders requests', () => {
  it('puts the device\'s current zone on guest.send, guest.classic and guest.reminders, read per request', async () => {
    let zone = 'Europe/London'
    const classic = 'a'.repeat(64)
    const { session, mailbox } = fixture((o) => {
      if (o.kind === 'guest.bots') return ok(o, { bots: access().bots, classic })
      if (o.kind === 'guest.send' || o.kind === 'guest.classic') return ok(o, { turn: o.body.turn, chat: 'c_1' })
      if (o.kind === 'guest.reminders') return ok(o, { reminders: [row()], others: [] })
      return []
    }, { features: ['reminders'] }, { zone: () => zone })
    session.start()
    try {
      await session.send('new', 'furina', 'Hi')
      zone = 'Asia/Tokyo'
      await session.send('new', 'furina', 'Again')
      const marker = await session.classicGrant('furina')
      await session.send('new', 'furina', 'Spoken', null, [], null, marker)
      zone = 'America/New_York'
      await session.reminders()
      const bodies = mailbox.sent.map((s) => ({ kind: s.opened!.kind, zone: (s.opened!.body as { zone?: string }).zone }))
      expect(bodies.filter((b) => b.kind !== 'guest.bots' && b.kind !== 'guest.chat')).toMatchObject([
        { kind: 'guest.send', zone: 'Europe/London' },
        { kind: 'guest.send', zone: 'Asia/Tokyo' },
        { kind: 'guest.classic', zone: 'Asia/Tokyo' },
        { kind: 'guest.reminders', zone: 'America/New_York' },
      ])
    } finally { session.stop() }
  })

  it('sends no reminder request without the reminders feature', async () => {
    const { session, mailbox } = fixture(undefined, { features: ['files'] })
    session.start()
    try {
      await expect(session.reminders()).rejects.toMatchObject({ code: 'unavailable' })
      await expect(session.reminders('pause', ROW_ID)).rejects.toMatchObject({ code: 'unavailable' })
      expect(mailbox.kinds).not.toContain('guest.reminders')
    } finally { session.stop() }
  })

  it('lists, pauses, resumes and deletes with do and id, and answers the whole list', async () => {
    const lists = {
      list: { reminders: [row()], others: [] },
      pause: { reminders: [row({ paused: true, at: null })], others: [] },
      resume: { reminders: [row()], others: [] },
      delete: { reminders: [], others: [] },
    }
    const { session, mailbox } = fixture((o) => {
      if (o.kind !== 'guest.reminders') return []
      const action = (o.body.do as keyof typeof lists) ?? 'list'
      return [['guest.reply', { req: o.body.req, ok: true, data: lists[action] }]]
    }, { features: ['reminders'] })
    session.start()
    try {
      expect((await session.reminders()).reminders.map((r) => r.id)).toEqual([ROW_ID])
      expect(await session.reminders('pause', ROW_ID)).toMatchObject({ reminders: [{ paused: true, at: null }] })
      expect(await session.reminders('resume', ROW_ID)).toMatchObject({ reminders: [{ paused: false }] })
      expect(await session.reminders('delete', ROW_ID)).toEqual({ reminders: [], others: [] })
      const bodies = mailbox.sent.filter((s) => s.opened?.kind === 'guest.reminders').map((s) => s.opened!.body)
      expect(bodies).toMatchObject([
        { do: 'list' },
        { do: 'pause', id: ROW_ID },
        { do: 'resume', id: ROW_ID },
        { do: 'delete', id: ROW_ID },
      ])
      // An action with no valid 16-hex id never leaves this computer.
      const before = mailbox.sent.length
      await expect(session.reminders('delete', 'not-an-id')).rejects.toMatchObject({ code: 'unavailable' })
      expect(mailbox.sent).toHaveLength(before)
    } finally { session.stop() }
  })

  it('surfaces every reminder refusal code', async () => {
    for (const code of ['gone', 'past', 'unavailable', 'too_large', 'not_yours']) {
      const { session } = fixture((o) => o.kind === 'guest.reminders' ? [['guest.reply', { req: o.body.req, ok: false, code }]] : [],
        { features: ['reminders'] })
      session.start()
      try {
        await expect(session.reminders('resume', ROW_ID), code).rejects.toMatchObject({ code })
      } finally { session.stop() }
    }
  })

  it('answers unavailable when a reminder list is malformed, never an empty list', async () => {
    for (const data of [{ reminders: { bad: true } }, {}, { reminders: [], others: 3 }]) {
      const { session } = fixture((o) => o.kind === 'guest.reminders' ? ok(o, data) : [], { features: ['reminders'] })
      session.start()
      try {
        await expect(session.reminders()).rejects.toMatchObject({ code: 'unavailable' })
      } finally { session.stop() }
    }
  })

  it('decodes a reminder answer with an unknown row and drops a malformed one', async () => {
    const unknown = row({ id: 'dddddddddddddddd', how: 'new-way', repeat: { unit: 'fortnight', interval: 2 } as never })
    const { session } = fixture((o) => o.kind === 'guest.reminders'
      ? ok(o, { reminders: [unknown, {}, row({ id: 'eeeeeeeeeeeeeeee', at: START + 10 })], others: [] }) : [],
      { features: ['reminders'] })
    session.start()
    try {
      const data = await session.reminders()
      expect(data.reminders.map((r) => r.id)).toEqual(['eeeeeeeeeeeeeeee', 'dddddddddddddddd'])
      expect(data.reminders[1]).toMatchObject({ how: 'new-way', repeat: { unit: 'fortnight', interval: 2 } })
    } finally { session.stop() }
  })
})

describe('a bot taken back', () => {
  it('takes its cards along for good, and one of its reminders coming late is not shown', async () => {
    const furina = { id: 'furina', name: 'Furina' }, klee = { id: 'klee', name: 'Klee' }
    let bots = [furina, klee]
    const late = { id: `${ROW_ID}.${START + 90}`, bot: 'furina', text: 'Late', due: START + 90 }
    const { session, mailbox } = fixture((o) => o.kind === 'guest.bots' ? ok(o, { bots, features: ['reminders'] }) : [], {
      features: ['reminders'], bots,
      reminders: [{ id: `${ROW_ID}.${START}`, bot: 'furina', text: 'Call Mum', due: START }, { id: `${ROW_ID}.${START + 1}`, bot: 'klee', text: 'Swim', due: START + 1 }],
    })
    session.start()
    try {
      bots = [klee]
      await session.refreshBots()
      expect(session.access.reminders?.map((r) => r.text)).toEqual(['Swim'])
      session.handle(mailbox.sealedForGuest('guest.reminder', late, 'dev_mei_mac', 900))
      expect(session.access.reminders?.map((r) => r.text)).toEqual(['Swim'])
      bots = [furina, klee]
      await session.refreshBots()
      expect(session.access.reminders?.map((r) => r.text)).toEqual(['Swim'])
    } finally { session.stop() }
  })
})

describe('a reminder that can\'t be saved', () => {
  it('stays in the inbox, and is shown once it can be', async () => {
    const body = { id: `${ROW_ID}.${START}`, bot: 'furina', text: 'Call Mum', due: START }
    const { session, mailbox, store, reminders } = fixture(undefined, { features: ['reminders'] })
    const real = store.save.bind(store)
    store.save = () => false
    expect(() => session.handle(mailbox.sealedForGuest('guest.reminder', body, 'dev_mei_mac', 900))).toThrow()
    expect(session.access.reminders ?? []).toEqual([])
    expect(reminders).toEqual([])
    store.save = real
    session.handle(mailbox.sealedForGuest('guest.reminder', body, 'dev_mei_mac', 900))
    expect(store.access(OWNER.inbox)?.reminders?.map((r) => r.text)).toEqual(['Call Mum'])
    expect(reminders).toHaveLength(1)
  })
})

describe('guest.reminder arrivals', () => {
  const card = (id = `${ROW_ID}.${START + 60}`, over: Partial<GuestReminderCard> = {}): GuestReminderCard =>
    ({ id, bot: 'furina', text: 'Call Mum', due: START + 60, ...over })
  const deliver = (session: GuestSession, mailbox: FakeOwnerMailbox, body: Record<string, unknown>, seq: number) =>
    session.handle(mailbox.sealedForGuest('guest.reminder', body, 'dev_mei_mac', seq))

  it('keeps the card on the saved record, drops a redelivery and keeps a dismissed id seen across a relaunch', async () => {
    const { session, mailbox, store, reminders } = fixture(undefined, { features: ['reminders'] })
    const first = card()
    deliver(session, mailbox, first as unknown as Record<string, unknown>, 1)
    expect(reminders).toEqual([first])
    expect(store.access(OWNER.inbox)?.reminders).toEqual([first])
    expect(store.access(OWNER.inbox)?.reminderSeen).toEqual([first.id])
    // Redelivered in the same session: never shows twice.
    deliver(session, mailbox, first as unknown as Record<string, unknown>, 2)
    expect(reminders).toEqual([first])
    expect(store.access(OWNER.inbox)?.reminders).toEqual([first])
    // Dismissed: gone from the card list, but its id stays seen.
    expect(session.dismissReminder(first.id)).toBe(true)
    expect(store.access(OWNER.inbox)?.reminders).toEqual([])
    expect(store.access(OWNER.inbox)?.reminderSeen).toEqual([first.id])
    // A relaunch reads the saved record: redelivery still shows nothing, including the dismissed one.
    const relaunched = new GuestSession(store.access(OWNER.inbox)!, store, mailbox, {
      now: () => START + 10, requestWait: 0.05,
      onReminder: (_owner, got) => reminders.push(got),
    })
    deliver(relaunched, mailbox, first as unknown as Record<string, unknown>, 3)
    expect(reminders).toEqual([first])
    expect(store.access(OWNER.inbox)?.reminders).toEqual([])
    // A new reminder does arrive after the relaunch.
    const second = card(`${ROW_ID}.${START + 120}`, { chat: 'c_1' })
    deliver(relaunched, mailbox, second as unknown as Record<string, unknown>, 4)
    expect(reminders).toEqual([first, second])
    expect(store.access(OWNER.inbox)?.reminders).toEqual([second])
    expect(store.access(OWNER.inbox)?.reminderSeen).toEqual([first.id, second.id])
  })

  it('keeps the newest 20 cards and the last 50 seen ids', () => {
    const { session, mailbox, store, reminders } = fixture(undefined, { features: ['reminders'] })
    for (let i = 0; i < 60; i += 1) {
      const id = `r${i}.${START + i}`
      deliver(session, mailbox, { id, bot: 'furina', text: `Reminder ${i}`, due: START + i }, i + 1)
    }
    expect(reminders).toHaveLength(60)
    expect(store.access(OWNER.inbox)?.reminders).toHaveLength(20)
    expect(store.access(OWNER.inbox)?.reminders?.[0]?.text).toBe('Reminder 40')
    const seen = store.access(OWNER.inbox)?.reminderSeen ?? []
    expect(seen).toHaveLength(MAX_REMINDER_SEEN)
    expect(seen[0]).toBe('r10.1797600010')
    expect(seen.at(-1)).toBe('r59.1797600059')
  })

  it('drops a malformed arrival without changing the record', () => {
    const { session, mailbox, store, reminders } = fixture(undefined, { features: ['reminders'] })
    deliver(session, mailbox, { id: 'x', bot: 'furina', text: '', due: START }, 1)
    deliver(session, mailbox, { id: 'x.2', bot: 'furina', text: 'Hi', due: 'soon' }, 2)
    expect(reminders).toEqual([])
    expect(store.access(OWNER.inbox)?.reminders).toBeUndefined()
    expect(store.access(OWNER.inbox)?.reminderSeen).toBeUndefined()
  })

  it('an older saved record with no reminder fields still loads, and a reminder then saves beside it', () => {
    const old = access()
    delete (old as Partial<GuestAccess>).features
    delete (old as Partial<GuestAccess>).notify
    delete (old as Partial<GuestAccess>).reminders
    delete (old as Partial<GuestAccess>).reminderSeen
    const vault = memoryVault()
    vault.text = JSON.stringify([old])
    const store = new GuestAccessStore(vault)
    expect(store.list()).toHaveLength(1)
    expect(store.access(OWNER.inbox)?.reminders).toBeUndefined()
    const clock = new TestClock()
    const mailbox = new FakeOwnerMailbox(clock, old.keys)
    const got: GuestReminderCard[] = []
    const session = new GuestSession(store.access(OWNER.inbox)!, store, mailbox, {
      now: () => clock.now(), requestWait: 0.05, onReminder: (_o, c) => got.push(c),
    })
    deliver(session, mailbox, card() as unknown as Record<string, unknown>, 1)
    expect(got).toHaveLength(1)
    expect(store.access(OWNER.inbox)).toMatchObject({
      ownerName: 'Eric', bots: old.bots, reminders: [card()], reminderSeen: [card().id],
    })
  })
})

describe('guest service reminders', () => {
  it('lists through the service with its zone and saves, dismisses and reports an arrival', async () => {
    const clock = new TestClock()
    const a = access({ features: ['reminders'] })
    const mailbox = new FakeOwnerMailbox(clock, a.keys)
    const store = new GuestAccessStore(memoryVault())
    store.save(a)
    mailbox.respond = (o) => o.kind === 'guest.reminders' ? ok(o, { reminders: [row()], others: [] }) : []
    const cards: GuestReminderCard[] = []
    let ownersChanged = 0
    const service = new GuestService({
      store, mailboxFor: () => mailbox, deviceName: () => 'Mac', clock, requestWait: 0.05,
      zone: () => 'Asia/Tokyo',
      onTurn: () => undefined, onRevoked: () => undefined, onOwners: () => { ownersChanged += 1 },
      onReminder: (_owner, reminder) => cards.push(reminder),
    })
    service.start()
    try {
      const listed = await service.reminders(OWNER.inbox, 'list')
      expect(listed.reminders).toHaveLength(1)
      const asked = mailbox.sent.find((s) => s.opened?.kind === 'guest.reminders')!.opened!.body
      expect(asked).toMatchObject({ do: 'list', zone: 'Asia/Tokyo' })
      const before = ownersChanged
      mailbox.deliver('guest.reminder', { id: `${ROW_ID}.${START + 60}`, bot: 'furina', text: 'Call Mum', due: START + 60 }, 'dev_mei_mac')
      await until(() => cards.length === 1)
      expect(service.owners()[0]!.reminders).toEqual([cards[0]])
      expect(ownersChanged).toBeGreaterThan(before)
      service.dismissReminder(OWNER.inbox, cards[0]!.id)
      expect(store.access(OWNER.inbox)?.reminders).toEqual([])
      expect(store.access(OWNER.inbox)?.reminderSeen).toContain(cards[0]!.id)
    } finally { service.stopAll() }
  })
})

describe('a reminder that calls, in the mailbox', () => {
  const ID = `${ROW_ID}.1797600000`
  it('says it can ring, rings once for each, and settles with the words', async () => {
    const rang: (number | null)[] = [], over: string[] = []
    const { mailbox, session, store } = fixture((o) => o.kind === 'guest.ring' ? ok(o, { text: 'Tea' }) : ok(o, { reminders: [], others: [] }), { features: ['reminders'] })
    const options = (session as unknown as { options: { onReminder: unknown; onRingOver: unknown } }).options
    options.onReminder = (_o: string, _c: GuestReminderCard, ring: number | null) => rang.push(ring)
    options.onRingOver = (_o: string, id: string, outcome: string) => over.push(`${id} ${outcome}`)
    session.start()
    try {
      await session.reminders()
      expect(mailbox.sent.at(-1)!.opened!.body.rings).toBe(true)
      const body = { id: ID, bot: 'furina', text: 'Tea', due: 1797600000, ring: { until: 1797600060 } }
      mailbox.deliver('guest.reminder', body, 'dev_mei_mac')
      mailbox.deliver('guest.reminder', body, 'dev_mei_mac')
      mailbox.deliver('guest.ring_over', { id: ID, outcome: 'withdrawn' }, 'dev_mei_mac')
      await until(() => over.length === 1)
      expect(rang).toEqual([1797600060])
      expect(over).toEqual([`${ID} withdrawn`])
      expect(store.access(OWNER.inbox)!.reminders).toEqual([])
      expect(await session.settleRing(ID, 'answer')).toBe('Tea')
      expect(mailbox.sent.at(-1)!.opened!.body).toMatchObject({ id: ID, did: 'answer' })
      await expect(session.settleRing('nope', 'answer')).rejects.toMatchObject({ code: 'gone' })
    } finally { session.stop() }
  })
})
