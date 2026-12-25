import { describe, expect, it } from 'vitest'
import { addPendingUser, applyEvent, emptyTranscript, holdSent, joinBatched, type TranscriptState } from '../src/renderer/src/state/transcript'
import { queueFrom, type QueuedPrompt } from '../src/renderer/src/state/chatQueue'

// Hermes 1.0.7 (gateway/session_queue_batch.py) runs one sender's waiting messages as one turn: the
// `message.start` names the first's admission, and the `session.info` after it lists every one of them
// `started` in that turn's generation.
const row = (admission: string, sequence: number, status: string, generation?: number, extra: Record<string, unknown> = {}) => ({
  admission_id: admission, input_id: `in-${admission}`, text: admission, status, sequence,
  ...(generation === undefined ? {} : { execution_generation: generation }), ...extra
})
const rows = (...raw: Record<string, unknown>[]) => queueFrom(raw, { running: true }) as QueuedPrompt[]

/** A reply running, two messages of ours sent into it and held in the dock. */
function twoHeld(): TranscriptState {
  let state = applyEvent(emptyTranscript, { type: 'message.start', admission_id: 'adm-0' })
  state = applyEvent(state, { type: 'message.delta', payload: { text: 'Working on it.' } })
  state = addPendingUser(state, 'First', [], 'k1')
  state = holdSent(state, 'k1', 'adm-1')
  state = addPendingUser(state, 'Second', [], 'k2')
  state = holdSent(state, 'k2', 'adm-2')
  state = applyEvent(state, { type: 'message.complete', payload: { text: 'Working on it.' } })
  return state
}

const users = (state: TranscriptState) => state.items.filter(i => i.kind === 'user').map(i => ('text' in i ? i.text : ''))

describe("a batched turn's messages (Hermes 1.0.7)", () => {
  it('brings the later message back into the first one’s bubble, as Hermes stores the turn', () => {
    let state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-1' })
    // Before the fix the second stayed held: out of the chat, and gone from the dock once listed started.
    expect(state.held?.map(h => h.admission)).toEqual(['adm-2'])
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    expect(state.held).toEqual([])
    expect(users(state)).toEqual(['First\n\nSecond'])
    expect(state.items.at(-1)?.kind).toBe('user')
  })

  it('joins nothing on Hermes 1.0.6, where each message is its own turn', () => {
    let state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-1' })
    const next = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'queued')))
    expect(next).toBe(state)
    state = applyEvent(state, { type: 'message.complete', payload: {} })
    state = applyEvent(state, { type: 'message.start', admission_id: 'adm-2' })
    expect(users(state)).toEqual(['First', 'Second'])
  })

  it('leaves a message held whose turn this chat didn’t see start', () => {
    const state = twoHeld()
    expect(joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))).toBe(state)
  })

  it('never takes a message on its way into the running turn (Send now) as batched', () => {
    const state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-1' })
    expect(joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', undefined, { steering: true })))).toBe(state)
  })

  it('draws ours on its own, above the replies, when the turn began with an automated message', () => {
    // A background result Hermes queued heads the turn; it draws no bubble of the user's.
    let state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-auto' })
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    expect(users(state)).toEqual(['First', 'Second'])
    expect(state.held).toEqual([])
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'Both done.' } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'Both done.' })
  })

  it('puts ours at the turn’s start when its reply began before the push, and the reply stays whole', () => {
    let state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-auto' })
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'On ' } })
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'it.' } })
    expect(state.items.slice(-3).map(i => [i.kind, 'text' in i ? i.text : ''])).toEqual([['user', 'First'], ['user', 'Second'], ['assistant', 'On it.']])
  })

  it('puts a later message below the first, above a reply that already began', () => {
    let state = applyEvent(twoHeld(), { type: 'message.start', admission_id: 'adm-auto' })
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-1', 2, 'started', 7)))
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'On it.' } })
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    expect(state.items.slice(-3).map(i => i.kind)).toEqual(['user', 'user', 'assistant'])
  })
})

describe("a batched turn's messages that came late (hermes-conduit 4884)", () => {
  /** A reply running, three messages of ours sent into it; the first's receipt hasn't come yet. */
  function firstUnconfirmed(): TranscriptState {
    let state = applyEvent(emptyTranscript, { type: 'message.start', admission_id: 'adm-0' })
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'Working on it.' } })
    state = addPendingUser(state, 'First', [], 'k1')
    state = addPendingUser(state, 'Second', [], 'k2')
    state = holdSent(state, 'k2', 'adm-2')
    state = applyEvent(state, { type: 'message.complete', payload: { text: 'Working on it.' } })
    return state
  }

  it('keeps a message whose receipt came after its turn started in the chat, as that turn’s', () => {
    let state = applyEvent(firstUnconfirmed(), { type: 'message.start', admission_id: 'adm-1' })
    state = holdSent(state, 'k1', 'adm-1')
    // Before the fix the late receipt took the bubble out of the chat, held for a start that had already come.
    expect(state.held?.map(h => h.admission)).toEqual(['adm-2'])
    expect(users(state)).toEqual(['First'])
    expect(state.startedItems?.at(-1)).toEqual({ admission: 'adm-1', key: 'k1' })
  })

  it('joins a later message into the first when the first’s receipt came after the push', () => {
    let state = applyEvent(firstUnconfirmed(), { type: 'message.start', admission_id: 'adm-1' })
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    // No receipt maps the first's bubble yet: the second comes back on its own.
    expect(users(state)).toEqual(['First', 'Second'])
    state = holdSent(state, 'k1', 'adm-1')
    expect(users(state)).toEqual(['First\n\nSecond'])
    expect(state.held).toEqual([])
    state = applyEvent(state, { type: 'message.delta', payload: { text: 'Both done.' } })
    expect(state.items.slice(-2).map(i => i.kind)).toEqual(['user', 'assistant'])
  })

  it('joins a later message brought back after its turn ended into the first when the first’s receipt comes late', () => {
    let state = applyEvent(firstUnconfirmed(), { type: 'message.start', admission_id: 'adm-1' })
    state = applyEvent(state, { type: 'message.complete', payload: { text: 'Both done.' } })
    // The push comes after the turn's end (a reconnect): the second comes back on its own.
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    expect(users(state)).toEqual(['First', 'Second'])
    state = holdSent(state, 'k1', 'adm-1')
    expect(users(state)).toEqual(['First\n\nSecond'])
  })

  it('puts later messages brought back after their turn ended in Hermes’ run order, whichever push came first', () => {
    let state = applyEvent(emptyTranscript, { type: 'message.start', admission_id: 'adm-0' })
    state = addPendingUser(state, 'First', [], 'k1')
    state = addPendingUser(state, 'Second', [], 'k2')
    state = holdSent(state, 'k2', 'adm-2')
    state = addPendingUser(state, 'Third', [], 'k3')
    state = holdSent(state, 'k3', 'adm-3')
    state = applyEvent(state, { type: 'message.complete', payload: {} })
    state = applyEvent(state, { type: 'message.start', admission_id: 'adm-1' })
    state = applyEvent(state, { type: 'message.complete', payload: { text: 'All done.' } })
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-3', 4, 'started', 7)))
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7), row('adm-3', 4, 'started', 7)))
    expect(users(state)).toEqual(['First', 'Second', 'Third'])
    state = holdSent(state, 'k1', 'adm-1')
    expect(users(state)).toEqual(['First\n\nSecond\n\nThird'])
  })

  it('keeps the tapback the agent put on a later message’s own bubble when the first’s late receipt joins it', () => {
    let state = applyEvent(firstUnconfirmed(), { type: 'message.start', admission_id: 'adm-1' })
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    state = { ...state, items: state.items.map(i => (i.kind === 'user' && i.key !== 'k1' ? { ...i, rowId: 41, reactions: [{ emoji: '👍', author: 'agent' }] } : i)) } as TranscriptState
    state = holdSent(state, 'k1', 'adm-1')
    expect(state.items.find(i => i.kind === 'user')).toMatchObject({ text: 'First\n\nSecond', rowId: 41, reactions: [{ emoji: '👍' }] })
  })

  it('leaves an automated later message on its own when the first’s receipt comes late', () => {
    let state = applyEvent(firstUnconfirmed(), { type: 'message.start', admission_id: 'adm-1' })
    state = joinBatched(state, rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7, { automation: true })))
    state = holdSent(state, 'k1', 'adm-1')
    expect(users(state)).toEqual(['First', 'Second'])
  })

  it('joins a later message whose receipt came late in Hermes’ run order, not after one joined before it', () => {
    let state = applyEvent(emptyTranscript, { type: 'message.start', admission_id: 'adm-0' })
    state = addPendingUser(state, 'First', [], 'k1')
    state = holdSent(state, 'k1', 'adm-1')
    state = addPendingUser(state, 'Second', [], 'k2')
    state = addPendingUser(state, 'Third', [], 'k3')
    state = holdSent(state, 'k3', 'adm-3')
    state = applyEvent(state, { type: 'message.complete', payload: {} })
    state = applyEvent(state, { type: 'message.start', admission_id: 'adm-1' })
    const batch = rows(row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7), row('adm-3', 4, 'started', 7))
    state = joinBatched(state, batch)
    // The second, unconfirmed, still shows where it was sent.
    expect(users(state)).toEqual(['Second', 'First\n\nThird'])
    // Its receipt comes now, and a later push lists it.
    state = joinBatched(holdSent(state, 'k2', 'adm-2'), batch)
    expect(users(state)).toEqual(['First\n\nSecond\n\nThird'])
    expect(state.held).toEqual([])
  })

  it('puts a later message on its own above one Hermes ran after it, when an earlier push brought that one', () => {
    let state = applyEvent(emptyTranscript, { type: 'message.start', admission_id: 'adm-0' })
    state = addPendingUser(state, 'First', [], 'k1')
    state = holdSent(state, 'k1', 'adm-1')
    state = addPendingUser(state, 'Second', [], 'k2')
    state = holdSent(state, 'k2', 'adm-2')
    state = applyEvent(state, { type: 'message.complete', payload: {} })
    state = applyEvent(state, { type: 'message.start', admission_id: 'adm-auto' })
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-2', 3, 'started', 7)))
    expect(users(state)).toEqual(['Second'])
    state = joinBatched(state, rows(row('adm-auto', 1, 'started', 7, { automation: true }), row('adm-1', 2, 'started', 7), row('adm-2', 3, 'started', 7)))
    expect(users(state)).toEqual(['First', 'Second'])
  })
})
