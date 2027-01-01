import { describe, expect, it } from 'vitest'
import { httpErrorText } from '../src/main/connection'
import {
  heading,
  isCleared,
  parseCard,
  parseProposal,
  proposalCanUndo,
  proposalInFlight,
  proposalIsOpen,
  proposalStateText,
  refusalText
} from '../src/renderer/src/state/pulse'

const proposal = (state: string, kind = 'add_event') => ({ id: 7, kind, line: 'Add to Personal: Dinner at Nopa', state, note: '' })

describe('Pulse suggestions', () => {
  it('reads a proposal and refuses an unknown state or a missing id', () => {
    expect(parseProposal(proposal('waiting'))).toEqual({ id: 7, kind: 'add_event', line: 'Add to Personal: Dinner at Nopa', state: 'waiting', note: '' })
    expect(parseProposal(proposal('maybe'))).toBeNull()
    expect(parseProposal({ state: 'waiting' })).toBeNull()
    expect(parseProposal('junk')).toBeNull()
  })

  it('stays open while waiting or adding, and clears once it settles', () => {
    const card = (state: string) => parseCard({ id: 1, kind: 'proposal', news: 'Dinner', proposal: proposal(state) })!
    expect(isCleared(card('waiting'))).toBe(false)
    expect(isCleared(card('adding'))).toBe(false)
    expect(isCleared(card('added'))).toBe(true)
    expect(isCleared(card('not_added'))).toBe(true)
    expect(heading(card('waiting'))).toBe('Suggestion')
  })

  it('says where it stands, and offers Undo only once added', () => {
    const p = (state: string, kind?: string) => parseProposal(proposal(state, kind))!
    expect(proposalStateText(p('waiting'))).toBe('')
    expect(proposalStateText(p('added'))).toBe('Added to your calendar')
    expect(proposalStateText(p('added', 'add_reminder'))).toBe('Added to your reminders')
    expect(proposalStateText(p('removed', 'add_reminder'))).toBe('Removed from your reminders')
    expect(proposalCanUndo(p('added'))).toBe(true)
    expect(proposalCanUndo(p('changed'))).toBe(true)
    expect(proposalCanUndo(p('failed'))).toBe(false)
    expect(proposalInFlight(p('removing'))).toBe(true)
    expect(proposalIsOpen(p('expired'))).toBe(false)
  })

  it("says in words why Add, Not now or Undo wasn't taken, as the phone does (notifier issue 2022)", () => {
    const refused = (detail: unknown, status = 409) => refusalText(new Error(httpErrorText(detail, status)))
    expect(refused({ code: 'changed', note: 'This suggestion changed since the card was shown.' })).toBe('Pulse changed in the meantime. Try again.')
    expect(refused({ code: 'already_added' })).toBe('This suggestion was already added.')
    expect(refused({ code: 'dismissed' })).toBe('This suggestion was set aside with Not now.')
    expect(refused({ code: 'expired' })).toBe('This suggestion has expired.')
    expect(refused({ code: 'not_added' })).toBe("There's nothing on your phone to remove.")
    expect(refused({ code: 'already_undone' })).toBe('Undo was already tapped for this suggestion.')
    expect(refused({ code: 'unknown_reminder', note: 'No shared reminder has that id' })).toBe(
      "Your phone hasn't told Hermes about it yet. Try again in a moment."
    )
    // The phone store's own reason, whatever words are in it.
    expect(refused({ code: 'not_shared', note: "iPhone hasn't shared reminders in the past week" })).toBe("iPhone hasn't shared reminders in the past week")
    // What was worded before, and what has no words of its own, as before.
    expect(refused({ code: 'not_found' })).toBe('Pulse no longer has that one.')
    expect(refused({ code: 'pulse_off' })).toBe('Turn on Pulse first.')
    expect(refused({ code: 'reading' })).toBe('reading')
    expect(refused(null, 500)).toBe('HTTP 500')
    expect(refusalText(new Error('Not connected'))).toBe('Not connected')
  })
})
