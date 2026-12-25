import { describe, expect, it } from 'vitest'
import { parseWork, statusText } from '../src/renderer/src/state/work'

// Notifier issue 1617: an ask to a bot on the user's other Hermes names it with that Hermes, and reads "Not
// delivered" until its receipt comes; an ask here, or one from there, is always delivered.
describe('asks to the other Hermes', () => {
  const snapshot = parseWork({
    policy: 'on',
    work: [
      { ref: 'A2', kind: 'ask_out', status: 'waiting', bot: 'Kazuha on Linux', far: 'Linux', delivered: false },
      { ref: 'A3', kind: 'ask_out', status: 'waiting', bot: 'Kazuha on Linux', far: 'Linux', delivered: true },
      { ref: 'A1', kind: 'ask_out', status: 'waiting', bot: 'Nahida' },
      { ref: 'A4', kind: 'ask_in', status: 'running', bot: 'Furina on Windows', far: 'Windows', delivered: false },
      { ref: 'W1', kind: 'workstream', status: 'running', far: 'Linux' }
    ]
  })
  const by = (ref: string) => snapshot!.items.find(item => item.ref === ref)!

  it('says an ask has not reached the other Hermes yet', () => {
    expect(by('A2').far).toBe('Linux')
    expect(by('A2').delivered).toBe(false)
    expect(statusText(by('A2'))).toBe('Not delivered to Kazuha on Linux yet')
    expect(statusText(by('A3'))).toBe('Waiting on Kazuha on Linux')
  })

  it('reads every other ask as delivered and a workstream as here', () => {
    expect(by('A1').delivered).toBe(true)
    expect(by('A1').far).toBe('')
    expect(by('A4').delivered).toBe(true)
    expect(by('A4').far).toBe('Windows')
    expect(by('W1').far).toBe('')
  })
})
