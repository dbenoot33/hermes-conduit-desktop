// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GuestOwner } from '../src/shared/guestTypes'
import type { GuestReminderEvent } from '../src/shared/guestReminders'
import { decodeRing, reminderHowText } from '../src/shared/guestReminders'
import { GuestRings, readAloud } from '../src/renderer/src/state/guestRing'

const ID = '0123456789abcdef.1798322400'
const owner = (over: Partial<GuestOwner> = {}): GuestOwner => ({
  inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }],
  joined: true, features: ['reminders'], notify: true, ...over,
})
const event = (over: Partial<GuestReminderEvent> = {}): GuestReminderEvent => ({
  owner: 'i_eric', reminder: { id: ID, bot: 'furina', text: 'Pick up the kids', due: 1000 }, ring: 1060, ...over,
})

function rig(settle: () => unknown = () => ({ ok: true, value: { text: 'Pick up the kids', busy: false } })) {
  const state = { now: 1000, call: false }
  const api = { settleRing: vi.fn(async () => settle() as never), callOn: vi.fn(async () => state.call), dismissReminder: vi.fn(async () => undefined) }
  let finish: (whole: boolean) => void = () => undefined
  const read = vi.fn((_text: string, _stopped: () => boolean) => new Promise<boolean>((yes) => { finish = yes }))
  const hush = vi.fn()
  const rings = new GuestRings(() => api, read, hush, () => state.now)
  return { state, api, read, hush, rings, finish: (whole = true) => finish(whole) }
}
const tick = (ms = 500) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a reminder that calls', () => {
  it('rings, and speaks the words the owner answered with only after its ok', async () => {
    const r = rig()
    expect(r.rings.offer(event(), owner(), true)).toBe(true)
    expect(r.rings.snapshot()).toMatchObject({ phase: 'ringing', ring: { botName: 'Furina', ownerName: 'Eric' } })
    expect(r.read).not.toHaveBeenCalled()
    void r.rings.answer()
    void r.rings.answer()
    await tick(0)
    expect(r.api.settleRing.mock.calls).toEqual([['i_eric', ID, 'answer']])
    expect(r.rings.snapshot()?.phase).toBe('speaking')
    expect(r.read.mock.calls[0]?.[0]).toBe('Pick up the kids')
    r.finish()
    await tick(0)
    expect(r.rings.snapshot()).toMatchObject({ phase: 'said', why: null })
    expect(r.api.dismissReminder).toHaveBeenCalledWith('i_eric', ID)
  })

  it.each([['taken', 'Answered on another device', true], ['over', 'Missed reminder', true], ['gone', 'This reminder was taken back.', false],
    ['unreachable', "Couldn't reach Eric's Hermes, so it wasn't read aloud.", true]])('refused with %s, it says why and reads nothing', async (code, why, shown) => {
    const r = rig(() => ({ ok: false, code }))
    r.rings.offer(event(), owner(), true)
    await r.rings.answer()
    expect(r.rings.snapshot()).toMatchObject({ phase: 'over', why })
    expect(!!r.rings.snapshot()?.ring.text).toBe(shown)
    expect(r.read).not.toHaveBeenCalled()
    // Its card goes with its words.
    expect(r.api.dismissReminder).toHaveBeenCalledTimes(shown ? 0 : 1)
  })

  it('drops the words of one taken back after a failed answer, or while it is on the way', async () => {
    const over = { owner: 'i_eric', id: ID, outcome: 'withdrawn' } as never
    const failed = rig(() => ({ ok: false, code: 'unreachable' }))
    failed.rings.offer(event(), owner(), true)
    await failed.rings.answer()
    expect(failed.rings.snapshot()?.ring.text).toBe('Pick up the kids')
    failed.rings.over(over)
    expect(failed.rings.snapshot()).toMatchObject({ phase: 'over', why: 'This reminder was taken back.', ring: { text: '' } })
    expect(failed.api.dismissReminder).toHaveBeenCalledTimes(1)
    // Whatever that answer says, it isn't read.
    for (const outcome of [{ ok: false, code: 'unreachable' }, { ok: true, value: { text: 'Pick up the kids', busy: false } }]) {
      const asked = rig(() => outcome)
      asked.rings.offer(event(), owner(), true)
      const answered = asked.rings.answer()
      asked.rings.over(over)
      await answered
      expect(asked.rings.snapshot()).toMatchObject({ phase: 'over', why: 'This reminder was taken back.', ring: { text: '' } })
      expect(asked.api.dismissReminder).toHaveBeenCalledTimes(1)
    }
  })

  it('says a decline again until the owner hears it, its minute is over or the bot is taken back', async () => {
    let tries = 0
    const r = rig(() => (++tries < 4 ? { ok: false, code: 'unreachable' } : { ok: true, value: { text: '', busy: false } }))
    r.rings.offer(event(), owner(), true)
    r.rings.decline()
    await tick(60_000)
    expect(tries).toBe(4)

    for (const stop of [(gone: typeof r) => { gone.state.now = 1061 }, (gone: typeof r) => gone.rings.syncOwners([owner({ bots: [] })])]) {
      const gone = rig(() => ({ ok: false, code: 'unreachable' }))
      gone.rings.offer(event(), owner(), true)
      gone.rings.decline()
      await tick(3100)
      expect(gone.api.settleRing).toHaveBeenCalledTimes(2)
      stop(gone)
      await tick(60_000)
      expect(gone.api.settleRing).toHaveBeenCalledTimes(2)
    }
    const settled = rig(() => ({ ok: false, code: 'taken' }))
    settled.rings.offer(event(), owner(), true)
    settled.rings.decline()
    await tick(60_000)
    expect(settled.api.settleRing).toHaveBeenCalledTimes(1)
  })

  it('says it is over for an end it does not know', () => {
    const r = rig()
    r.rings.offer(event(), owner(), true)
    r.rings.over({ owner: 'i_eric', id: ID, outcome: 'new_one' as never })
    expect(r.rings.snapshot()).toMatchObject({ phase: 'over', why: 'This reminder is over.' })
  })

  it('is missed once it rang out, and declined closes it and tells the owner', async () => {
    const r = rig()
    r.rings.offer(event(), owner(), true)
    r.state.now = 1061
    await tick()
    expect(r.rings.snapshot()).toMatchObject({ phase: 'over', why: 'Missed reminder', missed: true })
    r.state.now = 1000
    r.rings.offer(event({ reminder: { ...event().reminder, id: '1111111111111111.5' } }), owner(), true)
    r.rings.decline()
    expect(r.rings.snapshot()).toBeNull()
    expect(r.api.settleRing).toHaveBeenLastCalledWith('i_eric', '1111111111111111.5', 'decline')
  })

  it('stops for the other device, but not for another reminder or owner', () => {
    const r = rig()
    r.rings.offer(event(), owner(), true)
    r.rings.over({ owner: 'i_eric', id: 'ffffffffffffffff.1', outcome: 'answered' })
    r.rings.over({ owner: 'i_mona', id: ID, outcome: 'answered' })
    expect(r.rings.snapshot()?.phase).toBe('ringing')
    r.rings.over({ owner: 'i_eric', id: ID, outcome: 'answered' })
    expect(r.rings.snapshot()).toMatchObject({ phase: 'over', why: 'Answered on another device' })
  })

  it('never rings late, switched off, over another ring, or for a bot that is not shared', () => {
    const r = rig()
    expect(r.rings.offer(event({ ring: 999 }), owner(), true)).toBe(false)
    expect(r.rings.offer(event({ ring: undefined }), owner(), true)).toBe(false)
    expect(r.rings.offer(event(), owner(), false)).toBe(false)
    expect(r.rings.offer(event(), owner({ notify: false }), true)).toBe(false)
    expect(r.rings.offer(event(), owner({ bots: [{ id: 'nahida', name: 'Furina' }] }), true)).toBe(false)
    expect(r.rings.offer(event(), undefined, true)).toBe(false)
    expect(r.rings.offer(event(), owner(), true)).toBe(true)
    expect(r.rings.offer(event({ reminder: { ...event().reminder, id: '1111111111111111.5' } }), owner(), true)).toBe(false)
    r.rings.close()
  })

  it('gives way to a call that starts while it rings or reads, and does not start reading over one', async () => {
    const r = rig()
    r.rings.offer(event(), owner(), true)
    void r.rings.answer()
    await tick(0)
    r.state.call = true
    await tick()
    expect(r.rings.snapshot()).toMatchObject({ phase: 'over', why: "Another call is on, so it wasn't read aloud." })
    expect(r.hush).toHaveBeenCalledTimes(1)
    const busy = rig(() => ({ ok: true, value: { text: 'Pick up the kids', busy: true } }))
    busy.rings.offer(event(), owner(), true)
    await busy.rings.answer()
    expect(busy.read).not.toHaveBeenCalled()
    expect(busy.hush).not.toHaveBeenCalled()
  })

  it.each([['taken back', owner({ bots: [] })], ['shared anew', owner({ bots: [{ id: 'furina', name: 'Furina', share: 's2' } as never] })],
    ['joined again', owner({ guestId: 'g_other' })]])('%s, it closes while ringing, asking or reading, and a late ok says nothing', async (_name, now) => {
    for (const phase of ['ringing', 'answering', 'speaking'] as const) {
      let ok!: (value: unknown) => void
      const r = rig(() => (phase === 'answering' ? new Promise((yes) => { ok = yes }) : { ok: true, value: { text: 'x', busy: false } }))
      r.rings.offer(event(), owner(), true)
      if (phase !== 'ringing') void r.rings.answer()
      await tick(0)
      expect(r.rings.snapshot()?.phase).toBe(phase)
      r.rings.syncOwners([owner()])
      expect(r.rings.snapshot()?.phase).toBe(phase)
      r.rings.syncOwners([now])
      expect(r.rings.snapshot()).toBeNull()
      ok?.({ ok: true, value: { text: 'x', busy: false } })
      r.finish()
      await tick(0)
      expect(r.rings.snapshot()).toBeNull()
      expect(r.read).toHaveBeenCalledTimes(phase === 'speaking' ? 1 : 0)
    }
  })

  it('reads only with a voice of this computer', async () => {
    vi.useRealTimers()
    const speak = vi.fn((speech: { onend: () => void }) => speech.onend())
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} })
    vi.stubGlobal('speechSynthesis', { getVoices: () => [{ localService: false, lang: 'en-US' }], speak })
    expect(await readAloud('Tea', () => false)).toBe(false)
    expect(speak).not.toHaveBeenCalled()
    vi.stubGlobal('speechSynthesis', { getVoices: () => [{ localService: true, lang: 'en-US' }], speak })
    expect(await readAloud('Tea', () => false)).toBe(true)
  })

  it('reads ring only from a well-formed reminder that still rings', () => {
    expect(decodeRing({ id: ID, ring: { until: 5 } })).toBe(5)
    for (const bad of [{ id: ID }, { id: 'r.1', ring: { until: 5 } }, { id: ID, ring: { until: '5' } }, { id: ID, ring: { until: 5, over: 'missed' } }]) {
      expect(decodeRing(bad)).toBeNull()
    }
    expect(reminderHowText('call')).toBe('Rings and reads aloud')
  })
})
