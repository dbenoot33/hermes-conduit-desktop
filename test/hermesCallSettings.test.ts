import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  cleanRules,
  gapChoices,
  gapText,
  heldTestRingLine,
  isTestRing,
  parseCallsStatus,
  parseTestCall,
  testCallSignInNeeded,
  testCallMessage,
  testCallPrompt,
  testCallRang,
  testCallSpokenLine,
  watchPrompt
} from '../src/renderer/src/state/callSettings'

describe('Calls from Hermes settings', () => {
  it('reads the host status, keeping settings older plugins lack absent', () => {
    const status = parseCallsStatus({
      ok: true,
      paired: true,
      settings: { enabled: true, when_asked: true, min_gap_s: 120, per_hour: 6, per_day: 20 },
      bounds: { per_hour: { min: 1, max: 30 } },
      rules_max: 400
    })
    expect(status?.paired).toBe(true)
    expect(status?.settings.decides).toBeUndefined()
    expect(status?.bounds.per_hour).toEqual({ min: 1, max: 30 })
    expect(status?.bounds.min_gap_s).toEqual({ min: 30, max: 3600 })
    expect(status?.rulesMax).toBe(400)
    expect(parseCallsStatus({ ok: false })).toBeNull()
  })

  it('offers spacing steps inside the bounds and keeps the current one', () => {
    expect(gapChoices({ min: 60, max: 600 }, 90)).toEqual([60, 90, 120, 300, 600])
    expect(gapText(120, 'en')).toBe('2 minutes')
    expect(gapText(3600, 'en')).toBe('1 hour')
    expect(gapText(30, 'en')).toBe('30 seconds')
  })

  it('keeps the note as the host does', () => {
    expect(cleanRules('  only prod \n\n never before 9 \n')).toBe('only prod\nnever before 9')
  })

  it("leaves the phone's test call and watch requests, the note trimmed as the host keeps it", () => {
    expect(testCallPrompt()).toBe('Call me now to test calls.')
    expect(watchPrompt('  only prod \n\n never before 9 \n')).toBe(
      'Make my scheduled checks that call me match this note. Update the ones I already have instead of adding new ones:\nonly prod\nnever before 9'
    )
  })

  it("tells a test ring's expired sign-in from a connection failure", () => {
    expect(testCallSignInNeeded({ code: 401 })).toBe(true)
    expect(testCallSignInNeeded({ code: 502 })).toBe(false)
    expect(testCallSignInNeeded(new Error('network down'))).toBe(false)
    expect(testCallSignInNeeded(null)).toBe(false)
  })

  it('reads where a test ring went, and says where it stopped', () => {
    const rang = parseTestCall({ ok: true, test: { outcome: 'rang', device: { installation: '2c98a778', name: "Ul'dah" }, watch: false } })
    expect(rang).toEqual({ outcome: 'rang', deviceName: "Ul'dah", ringRefused: undefined, reason: undefined })
    expect(testCallRang(rang!)).toBe(true)
    expect(testCallMessage(rang!)).toBe("Rang Ul'dah. Calls from this profile go to that device.")
    const dev = parseTestCall({ ok: true, test: { outcome: 'not_rung', device: { name: 'Gridania' }, ring_refused: 'BadDeviceToken' } })!
    expect(testCallRang(dev)).toBe(false)
    expect(testCallMessage(dev)).toContain('Gridania got a notification instead of a ring.')
    expect(testCallMessage(dev)).toContain('TestFlight')
    expect(testCallMessage({ outcome: 'not_rung', ringRefused: 'no_ring_token' })).toContain('Settings > Calls from Hermes')
    expect(testCallMessage({ outcome: 'apple_refused', reason: 'Unregistered' })).toBe('Nothing reached The paired device: Apple refused it (Unregistered).')
    expect(testCallMessage({ outcome: 'nowhere' })).toContain('no device is paired')
    expect(parseTestCall({ ok: true, test: { outcome: 'surprise' } })).toBeNull()
    expect(parseTestCall({ ok: true, test: { outcome: 'not_rung', ring_refused: 'two\nlines' } })?.ringRefused).toBeUndefined()
  })

  it('tells a test ring by the chat it names, and says calls ring here', () => {
    expect(isTestRing(['conduit-test-call'])).toBe(true)
    expect(isTestRing(['st-1'])).toBe(false)
    expect(testCallSpokenLine('Furina')).toBe('This is a test call from Furina. Calls from Hermes ring this computer. Goodbye.')
  })

  it('confirms a test ring held back by a call, and says nothing for other rings or no call (#2057)', () => {
    expect(heldTestRingLine({ sessionIds: ['conduit-test-call'], name: 'Furina' }, true)).toBe(
      'This is a test call from Furina. Calls from Hermes ring this computer. Goodbye.'
    )
    expect(heldTestRingLine({ sessionIds: ['conduit-test-call'], name: '' }, true)).toContain('This is a test call from Hermes.')
    expect(heldTestRingLine({ sessionIds: ['conduit-test-call'], name: 'Furina' }, false)).toBeNull()
    expect(heldTestRingLine({ sessionIds: ['st-1'], name: 'Atlas' }, true)).toBeNull()
    expect(heldTestRingLine(undefined, true)).toBeNull()
  })
})

/**
 * App.tsx cannot be mounted in these tests, so this pin keeps the held test ring's wiring honest: it is dismissed here
 * (the host never learns), and confirmed by notification only while notifications are on, since it is a ring the user
 * never took (desktop issue 2057 review).
 */
describe('a held test ring’s confirmation in App (desktop issue 2057)', () => {
  const heldCall = () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const start = app.indexOf('const line = heldTestRingLine(call, inCall)')
    const end = app.indexOf('} else declineRing(call, true)', start)
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    return app.slice(start, end).replace(/\s+/g, ' ')
  }

  it('dismisses the held test ring here and confirms it by notification only when notifications are on', () => {
    const source = heldCall()
    expect(source).toContain('if (line) { rings.dismiss(call)')
    expect(source).toContain('if (notificationsEnabled()) confirmTestRing(call, line, false)')
    // One confirmation, and it sits inside the gate above.
    expect(source.match(/confirmTestRing\(call, line, false\)/g)).toHaveLength(1)
  })
})
