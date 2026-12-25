import { describe, expect, it } from 'vitest'
import { keptQuiet, parseQuietTurn, quietTurnsPath, QUIET_RETRY_MS, turnDecision } from '../src/renderer/src/state/quietTurns'

const answers = (...bodies: unknown[]) => {
  const asked: string[] = []
  const http = async (_method: 'GET' | 'PUT', path: string) => {
    asked.push(path)
    const body = bodies.length > 1 ? bodies.shift() : bodies[0]
    if (body instanceof Error) throw body
    return body
  }
  return { http, asked }
}
const turn = (quiet: boolean, age_s: number) => ({ ok: true, turn: { session_id: 's', quiet, age_s } })
const noWait = async () => {}

describe('quiet turns', () => {
  it('asks under every id of the chat, and its profile unless the default', () => {
    expect(quietTurnsPath(['a', 'b c'])).toBe('/api/plugins/conduit_push/notifications/quiet-turns?session_id=a&session_id=b%20c')
    expect(quietTurnsPath(['a'], 'work')).toMatch(/session_id=a&profile=work$/)
    expect(quietTurnsPath(['a'], 'default')).not.toMatch(/profile/)
  })

  it('reads only a well-formed answer', () => {
    expect(parseQuietTurn(turn(true, 1))).toEqual({ quiet: true, ageS: 1, sessionId: 's' })
    expect(parseQuietTurn({ turn: { quiet: true, age_s: 1, session_id: 7 } })).toEqual({ quiet: true, ageS: 1 })
    expect(parseQuietTurn({ turn: null })).toBeNull()
    expect(parseQuietTurn({ turn: { quiet: 'yes', age_s: 1 } })).toBeNull()
  })

  it("keeps quiet a turn the plugin sent no push for, and notifies one it did", async () => {
    const now = () => 10_000
    expect(await keptQuiet(answers(turn(true, 2)).http, ['s'], [undefined], 5_000, now, noWait)).toBe(true)
    expect(await keptQuiet(answers(turn(false, 2)).http, ['s'], [undefined], 5_000, now, noWait)).toBe(false)
  })

  it("never takes an earlier turn's decision as this one's: it asks once more, then notifies", async () => {
    const now = () => 10_000
    const waits: number[] = []
    const wait = async (ms: number) => void waits.push(ms)
    // Started 5 s ago; the kept decision is 60 s old, from the turn before.
    const stale = answers(turn(true, 60))
    expect(await keptQuiet(stale.http, ['s'], [undefined], 5_000, now, wait)).toBe(false)
    expect(stale.asked).toHaveLength(2)
    expect(waits).toEqual([QUIET_RETRY_MS])
    // This turn's decision landed by the second ask.
    expect(await keptQuiet(answers({ turn: null }, turn(true, 1)).http, ['s'], [undefined], 5_000, now, noWait)).toBe(true)
  })

  it("sets the decision's age against the turn's length, with half a second for the start event's trip", async () => {
    const now = () => 10_000
    // Started 5 s ago: a decision 5.4 s old is this turn's, one 5.6 s old the turn before's (asked again, then notified).
    expect(await keptQuiet(answers(turn(true, 5.4)).http, ['s'], [undefined], 5_000, now, noWait)).toBe(true)
    const before = answers(turn(true, 5.6))
    expect(await keptQuiet(before.http, ['s'], [undefined], 5_000, now, noWait)).toBe(false)
    expect(before.asked).toHaveLength(2)
  })

  it('lets the notification through when the plugin is older or the chat unknown, with no wait', async () => {
    const old = answers(new Error('404'))
    expect(await keptQuiet(old.http, ['s'], [undefined], 5_000, Date.now, noWait)).toBe(false)
    expect(old.asked).toHaveLength(1)
    expect(await keptQuiet(answers(turn(true, 1)).http, [], [undefined], 5_000, Date.now, noWait)).toBe(false)
  })

  it('asks each profile a chat might be under, and any quiet one holds it', async () => {
    const http = async (_m: 'GET' | 'PUT', path: string) => (path.includes('profile=work') ? turn(true, 1) : { turn: null })
    expect(await keptQuiet(http, ['s'], ['default', 'work'], null, Date.now, noWait)).toBe(true)
  })

  it('reads where the chat lives with the decision, for the notification\'s title', async () => {
    const placed = { ok: true, turn: { session_id: 's', quiet: false, age_s: 1, place: '  Daily   digest ' } }
    expect(parseQuietTurn(placed)).toEqual({ quiet: false, ageS: 1, place: 'Daily digest', sessionId: 's' })
    expect(await turnDecision(answers(placed).http, ['s'], [undefined], Date.now() - 5_000, Date.now, noWait)).toEqual({
      quiet: false,
      place: 'Daily digest',
      chat: { sessionId: 's' }
    })
    expect(await turnDecision(answers(turn(false, 1)).http, ['s'], [undefined], Date.now() - 5_000, Date.now, noWait)).toEqual({
      quiet: false,
      place: '',
      chat: { sessionId: 's' }
    })
    expect(await turnDecision(answers(new Error('404')).http, ['s'], [undefined], null, Date.now, noWait)).toEqual({
      quiet: false,
      place: ''
    })
  })

  it('names the chat and the profile that answered, for a chat this window never opened', async () => {
    const http = async (_m: 'GET' | 'PUT', path: string) =>
      path.includes('profile=herta') ? { turn: { session_id: 'stored-1', quiet: false, age_s: 1 } } : { turn: null }
    expect(await turnDecision(http, ['live-1'], ['default', 'herta'], null, Date.now, noWait)).toEqual({ quiet: false, place: '', chat: { sessionId: 'stored-1', profile: 'herta' } })
  })
})
