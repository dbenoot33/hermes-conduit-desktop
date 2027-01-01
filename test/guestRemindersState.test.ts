// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import type { GuestOwner } from '../src/shared/guestTypes'
import type { GuestReminderRow, GuestRemindersData } from '../src/shared/guestReminders'

const ROW_A = 'aaaaaaaaaaaaaaaa'
const ROW_B = 'bbbbbbbbbbbbbbbb'
const owner = (over: Partial<GuestOwner> = {}): GuestOwner => ({
  inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }],
  joined: true, features: ['reminders'], notify: true, ...over,
})
const row = (id: string, over: Partial<GuestReminderRow> = {}): GuestReminderRow => ({
  id, bot: 'furina', text: `Words ${id}`, how: 'notification', at: 1797600000, zone: 'Europe/London',
  start: '2026-12-26T17:00', repeat: null, paused: false, ...over,
})
const list = (rows: GuestReminderRow[], others: GuestRemindersData['others'] = []): GuestRemindersData => ({ reminders: rows, others })

let calls: unknown[][] = []
let answer: (owner: string, action?: string, id?: string) => Promise<unknown>
let dismissCalls: unknown[][] = []

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    reminders: (...args: unknown[]) => { calls.push(args); return answer(args[0] as string, args[1] as string | undefined, args[2] as string | undefined) },
    dismissReminder: (...args: unknown[]) => { dismissCalls.push(args); return Promise.resolve() },
    onReminder: () => () => undefined,
    onTurn: () => () => undefined,
    onOwners: () => () => undefined,
    owners: async () => [],
    turns: async () => [],
    bots: async () => ({ ok: true, value: [] }),
    chats: async () => ({ ok: true, value: [] }),
  },
}

const state = async () => (await import('../src/renderer/src/state/guestReminders')).guestReminders

beforeEach(() => {
  calls = []
  dismissCalls = []
  answer = async () => ({ ok: true, value: list([]) })
})

describe('guest reminders state', () => {
  it('a read asked for before a delete and answered after it doesn\'t bring the reminder back', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    const slow = deferred<unknown>()
    answer = async (_owner, action) => action === 'list' ? slow.promise : { ok: true, value: list([]) }
    const reading = store.load(eric, true)
    await store.act(eric, 'delete', ROW_A)
    slow.resolve({ ok: true, value: list([row(ROW_A)]) })
    await reading
    expect(store.snapshot('i_eric')).toMatchObject({ rows: [], loading: false, error: null })
  })

  it('why a change was refused goes once a list asked for after it is shown, and not before', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    // Asked for before the refusal: how things were then says nothing about it.
    const early = deferred<unknown>()
    answer = async (_owner, action) => action === 'list' ? early.promise : { ok: false, code: 'past' }
    const reading = store.load(eric, true)
    await store.act(eric, 'resume', ROW_A)
    early.resolve({ ok: true, value: list([row(ROW_A)]) })
    await reading
    expect(store.snapshot('i_eric').actionError).toMatchObject({ code: 'past' })
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    expect(store.snapshot('i_eric').actionError).toBeNull()
    // The read a refusal asks for itself leaves its words up.
    answer = async (_owner, action) => action === 'list' ? { ok: true, value: list([]) } : { ok: false, code: 'gone' }
    await store.act(eric, 'pause', ROW_A)
    await new Promise((done) => setTimeout(done))
    expect(store.snapshot('i_eric')).toMatchObject({ rows: [], actionError: { code: 'gone' } })
  })

  it('the same bots in another order are the same sharing, and an odd refusal isn\'t the connection\'s fault', async () => {
    const { reminderGrant, reminderErrorMessage } = await import('../src/renderer/src/state/guestReminders')
    const a = { id: 'furina', name: 'Furina', share: 's1' }, b = { id: 'klee', name: 'Klee' }
    expect(reminderGrant(owner({ bots: [a, b] }))).toBe(reminderGrant(owner({ bots: [b, a] })))
    expect(reminderErrorMessage('busy', 'Eric')).not.toContain('connection')
    expect(reminderErrorMessage('unreachable', 'Eric')).toContain('connection')
  })

  it('nothing carries into a new sharing: not the rows, an answer on its way, nor a tap on an old row', async () => {
    const store = await state()
    store.reset()
    const both = owner({ bots: [{ id: 'furina', name: 'Furina' }, { id: 'klee', name: 'Klee' }] })
    const without = owner({ bots: [{ id: 'klee', name: 'Klee' }] })
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(both)
    expect(store.snapshot('i_eric').rows).toHaveLength(1)
    // A new name is the same sharing.
    await store.load(owner({ bots: [{ id: 'furina', name: 'Furi' }, { id: 'klee', name: 'Klee' }] }))
    const slow = deferred<unknown>()
    answer = () => slow.promise
    const acting = store.act(both, 'pause', ROW_A)
    answer = async () => ({ ok: true, value: list([]) })
    await store.load(without)
    slow.resolve({ ok: true, value: list([row(ROW_A, { paused: true, at: null })]) })
    await acting
    expect(store.snapshot('i_eric').rows).toEqual([])
    expect(store.snapshot('i_eric').busy).toEqual({})
    // Shared again: a tap drawn before it sends nothing.
    calls = []
    await store.act(both, 'delete', ROW_A)
    expect(calls).toEqual([])
    // Joined again as another guest, and the same bot shared anew (its own id for the sharing), are new ones too.
    const { reminderGrant } = await import('../src/renderer/src/state/guestReminders')
    expect(reminderGrant(owner({ guestId: 'g_again' }))).not.toBe(reminderGrant(owner()))
    expect(reminderGrant(owner({ bots: [{ id: 'furina', name: 'Furina', share: 's2' } as never] }))).not.toBe(reminderGrant(owner()))
  })

  it('loads the list and keeps the last list when a refresh fails', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A), row(ROW_B)]) })
    await store.load(eric)
    expect(calls).toEqual([['i_eric', 'list']])
    expect(store.snapshot('i_eric')).toMatchObject({ loaded: true, loading: false, error: null })
    expect(store.snapshot('i_eric').rows.map((r) => r.id)).toEqual([ROW_A, ROW_B])
    answer = async () => ({ ok: false, code: 'unavailable' })
    await store.load(eric, true)
    const kept = store.snapshot('i_eric')
    expect(kept.rows.map((r) => r.id)).toEqual([ROW_A, ROW_B])
    expect(kept.loaded).toBe(true)
    expect(kept.error).toBeTruthy()
  })

  it('makes no request and shows nothing without the reminders feature', async () => {
    const store = await state()
    store.reset()
    const plain = owner({ features: [] })
    await store.load(plain)
    await store.act(plain, 'pause', ROW_A)
    expect(calls).toEqual([])
    expect(store.snapshot('i_eric')).toMatchObject({ rows: [], loaded: false, loading: false })
  })

  it('disables a row in flight, replaces the list on success, and refuses without losing the row', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A), row(ROW_B)]) })
    await store.load(eric)
    const wait = deferred<unknown>()
    answer = () => wait.promise
    const pausing = store.act(eric, 'pause', ROW_A)
    expect(store.snapshot('i_eric').busy).toEqual({ [ROW_A]: 'pause' })
    expect(calls.at(-1)).toEqual(['i_eric', 'pause', ROW_A])
    const paused = list([row(ROW_A, { paused: true, at: null }), row(ROW_B)])
    wait.resolve({ ok: true, value: paused })
    await pausing
    expect(store.snapshot('i_eric').busy).toEqual({})
    expect(store.snapshot('i_eric').rows.find((r) => r.id === ROW_A)).toMatchObject({ id: ROW_A, paused: true, at: null })

    answer = async () => ({ ok: true, value: list([row(ROW_A), row(ROW_B)]) })
    await store.act(eric, 'resume', ROW_A)
    expect(store.snapshot('i_eric').rows.find((r) => r.id === ROW_A)).toMatchObject({ id: ROW_A, paused: false })

    answer = async () => ({ ok: true, value: list([row(ROW_B)]) })
    await store.act(eric, 'delete', ROW_A)
    expect(store.snapshot('i_eric').rows.map((r) => r.id)).toEqual([ROW_B])
    expect(store.snapshot('i_eric').actionError).toBeNull()

    // A refusal keeps the row and says why.
    answer = async () => ({ ok: false, code: 'past' })
    await store.act(eric, 'resume', ROW_B)
    expect(store.snapshot('i_eric').rows.map((r) => r.id)).toEqual([ROW_B])
    expect(store.snapshot('i_eric').busy).toEqual({})
    expect(store.snapshot('i_eric').actionError).toMatchObject({ id: ROW_B, code: 'past' })
    expect(store.snapshot('i_eric').actionError?.message).toContain('time has already passed')

    answer = async () => ({ ok: false, code: 'not_yours' })
    await store.act(eric, 'delete', ROW_B)
    expect(store.snapshot('i_eric').rows.map((r) => r.id)).toEqual([ROW_B])
    expect(store.snapshot('i_eric').actionError?.message).toContain('no longer shared')

    // gone on delete: treated as done and the list is read back.
    answer = async (_owner, action) => action === 'delete'
      ? { ok: false, code: 'gone' }
      : { ok: true, value: list([]) }
    await store.act(eric, 'delete', ROW_B)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(store.snapshot('i_eric').rows).toEqual([])
    expect(calls.filter((c) => c[1] === 'list').length).toBe(2)
  })

  it('a reply for an owner switched away from changes nothing', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    const wait = deferred<unknown>()
    answer = () => wait.promise
    store.watch('i_eric')
    const acting = store.act(eric, 'pause', ROW_A)
    expect(store.snapshot('i_eric').busy).toEqual({ [ROW_A]: 'pause' })
    // Switching to another owner drops the pending reply and the in-flight mark.
    store.watch('i_other')
    expect(store.snapshot('i_eric').busy).toEqual({})
    wait.resolve({ ok: true, value: list([row(ROW_A, { paused: true, at: null })]) })
    await acting
    expect(store.snapshot('i_eric').rows).toEqual([row(ROW_A)])
    expect(store.snapshot('i_eric').actionError).toBeNull()
    // A list read in flight when switching away is discarded too.
    const loading = deferred<unknown>()
    answer = () => loading.promise
    const p = store.load(eric, true)
    store.watch('i_eric')
    store.watch('i_other')
    loading.resolve({ ok: true, value: list([row(ROW_A), row(ROW_B)]) })
    await p
    expect(store.snapshot('i_eric').rows).toHaveLength(1)
  })

  it('a reply for an owner who was left or revoked changes nothing', async () => {
    const store = await state()
    store.reset()
    const eric = owner()
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    const wait = deferred<unknown>()
    answer = () => wait.promise
    store.watch('i_eric')
    const acting = store.act(eric, 'delete', ROW_A)
    store.syncOwners([]) // leave or revoke: the owner is gone from the list
    wait.resolve({ ok: true, value: list([]) })
    await acting
    expect(store.snapshot('i_eric')).toMatchObject({ rows: [], loaded: false, loading: false, busy: {} })
    // Losing the reminders feature also drops its kept list.
    answer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    await store.load(eric)
    expect(store.snapshot('i_eric').rows).toHaveLength(1)
    store.syncOwners([owner({ features: [] })])
    expect(store.snapshot('i_eric').rows).toHaveLength(0)
  })
})
