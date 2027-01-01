import { describe, expect, it } from 'vitest'
import { withdrawnFromQueue, withdrawnMessage } from '../src/main/withdrawnMessages'

/** As Hermes sends it (gateway/session_authority.py `_settle_cancelled`), while another turn may be running. */
const withdrawn = (outcome = 'cancelled') => ({ text: '', content: '', admission_id: 'adm-2', outcome })
/** A turn's own end (gateway/session_settlement_recovery.py `completion_payload`). */
const ended = (over: object) => ({ text: 'Done.', content: 'Done.', admission_id: 'adm-1', outcome: 'completed', status: 'complete', ...over })

describe('a queued message Hermes says won’t run', () => {
  it('is told apart from every turn’s own end', () => {
    const is = (payload: unknown, type = 'message.complete') => withdrawnFromQueue({ type, payload })
    expect(is(withdrawn())).toBe(true)
    expect(is(withdrawn('steered'))).toBe(true)
    expect(is(ended({}))).toBe(false)
    // A stopped turn says `cancelled` too, with its status; a failed or a silent one ends its turn as well.
    expect(is(ended({ text: '', outcome: 'cancelled', status: 'interrupted' }))).toBe(false)
    expect(is(ended({ text: 'Out of credit.', outcome: 'failed', status: 'error' }))).toBe(false)
    expect(is(ended({ text: '' }))).toBe(false)
    // The dashboard's own, which name no outcome.
    expect(is({ text: '' })).toBe(false)
    expect(is({ text: 'Hi', status: 'complete' })).toBe(false)
    expect(is(undefined)).toBe(false)
    expect(is(withdrawn(), 'message.interrupted')).toBe(false)
  })

  it('is told by its own message, unless the running reply answers it', () => {
    expect(withdrawnMessage({ type: 'message.complete', payload: withdrawn() })).toEqual({ type: 'message.withdrawn', payload: { admission_id: 'adm-2' } })
    expect(withdrawnMessage({ type: 'message.complete', payload: withdrawn('steered') })).toBeNull()
  })
})
