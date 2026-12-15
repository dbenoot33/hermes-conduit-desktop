import { describe, expect, it } from 'vitest'
import { askBody, askUndoNote, inputMoment, localInput, refusalText, tomorrowMorning } from '../src/renderer/src/state/pulse'

describe('Add to Pulse (notifier issue 1274)', () => {
  it('starts at tomorrow 9:00, as "@pulse" with no time does', () => {
    expect(tomorrowMorning(new Date(2026, 11, 3, 16, 13))).toBe('2026-12-04T09:00')
    expect(tomorrowMorning(new Date(2026, 11, 31, 23, 59))).toBe('2027-01-01T09:00')
  })

  it('sends what, trimmed, and the moment in epoch seconds', () => {
    const when = localInput(new Date(2026, 11, 4, 17, 30))
    expect(askBody('  Call Sam  ', when)).toEqual({ what: 'Call Sam', at: new Date(2026, 11, 4, 17, 30).getTime() / 1000 })
    expect(askBody(' ', when)).toBeNull()
    expect(askBody('x'.repeat(301), when)).toBeNull()
    expect(askBody('Call Sam', '')).toBeNull()
    expect(inputMoment('Friday')).toBeNull()
  })

  it("words the plugin's refusals", () => {
    expect(refusalText(new Error('409 {"code":"reminders_off"}'))).toBe("Turn on Pulse's memory and follow-ups first.")
    expect(refusalText(new Error('409 {"code":"past"}'))).toBe('That time has already passed.')
    expect(refusalText(new Error('409 {"code":"too_far"}'))).toBe('Pick a time within a year.')
    expect(refusalText(new Error('409 {"code":"pulse_off"}'))).toBe('Turn on Pulse first.')
  })
})

describe('askUndoNote (issue 1825)', () => {
  it('says nothing was taken back when Pulse already brought it up', () => {
    expect(askUndoNote({ forgotten: false })).toBe("Pulse already brought that up, so there's nothing to undo.")
  })

  it('says nothing for an Undo that worked, or an answer that names neither', () => {
    expect(askUndoNote({ forgotten: true })).toBeNull()
    expect(askUndoNote({})).toBeNull()
    expect(askUndoNote(undefined)).toBeNull()
  })
})
