import { describe, expect, it } from 'vitest'
import { FIRST_WAIT_MS, LONGEST_WAIT_MS, PROBE_MS, PluginOff, askAgainAfterMs } from '../src/main/pluginOff'

const HOST = 'https://hermes.example'
const PLUGIN = '/api/plugins/conduit_push'
const WAITING = `${PLUGIN}/waiting?profile=sleepy`
const RINGS = `${PLUGIN}/calls/rings?after=3&profile=sleepy`

function setup() {
  let now = 1_000_000
  const known = new PluginOff(() => now)
  return { known, later: (ms: number) => (now += ms) }
}

describe('bots whose CollaborativeIA plugin is off (issue 2429)', () => {
  it('answers every plugin read of the profile here once Hermes says the plugin is off', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    expect(known.ask(HOST, WAITING, true)).toBeNull()
    expect(known.ask(HOST, RINGS, true)).toBeNull()
    later(FIRST_WAIT_MS - 1)
    expect(known.ask(HOST, RINGS, true)).toBeNull()
  })

  it('lets one ask through when it is due, and waits longer after each miss', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    for (const wait of [20_000, 40_000, 80_000, 160_000, 300_000, 300_000]) {
      later(wait - 1)
      expect(known.ask(HOST, WAITING, true)).toBeNull()
      later(1)
      const probe = known.ask(HOST, WAITING, true)
      expect(probe).not.toBeNull()
      expect(known.ask(HOST, RINGS, true)).toBeNull()
      probe!.off()
    }
    expect(askAgainAfterMs(50)).toBe(LONGEST_WAIT_MS)
  })

  it('counts reads that were out together once', () => {
    const { known, later } = setup()
    const together = [known.ask(HOST, WAITING, true)!, known.ask(HOST, RINGS, true)!, known.ask(HOST, WAITING, true)!]
    for (const ask of together) ask.off()
    later(FIRST_WAIT_MS)
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('asks as usual again once the plugin answers', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    later(FIRST_WAIT_MS)
    known.ask(HOST, WAITING, true)!.on()
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
    expect(known.ask(HOST, RINGS, true)).not.toBeNull()
  })

  it('tries again after an ask that never came back', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    later(FIRST_WAIT_MS)
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
    later(PROBE_MS)
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('leaves changes, other bots, the dashboard’s own profile and other routes alone', () => {
    const { known } = setup()
    known.ask(HOST, WAITING, true)!.off()
    expect(known.ask(HOST, `${PLUGIN}/workstreams?profile=sleepy`, false)).not.toBeNull()
    expect(known.ask(HOST, `${PLUGIN}/waiting?profile=awake`, true)).not.toBeNull()
    expect(known.ask(HOST, '/api/config?profile=sleepy', true)).not.toBeNull()
    known.ask(HOST, `${PLUGIN}/waiting`, true)!.off()
    known.ask(HOST, `${PLUGIN}/waiting?profile=default`, true)!.off()
    expect(known.ask(HOST, `${PLUGIN}/waiting`, true)).not.toBeNull()
    expect(known.ask(HOST, `${PLUGIN}/waiting?profile=default`, true)).not.toBeNull()
  })

  it('asks at once after Turn On, or when Edit Bot finds it on', () => {
    const { known } = setup()
    known.ask(HOST, WAITING, true)!.off()
    known.heard(HOST, `${PLUGIN}/profiles/plugin?name=sleepy`, undefined, { on: false, can_turn_on: true })
    expect(known.ask(HOST, WAITING, true)).toBeNull()
    known.heard(HOST, `${PLUGIN}/profiles/plugin`, { name: 'sleepy' }, { on: true })
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
    known.ask(HOST, WAITING, true)!.off()
    known.heard(HOST, `${PLUGIN}/profiles/plugin?name=sleepy`, undefined, { on: true })
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('counts two asks out together once, though the first outlived its turn', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    later(FIRST_WAIT_MS)
    const slow = known.ask(HOST, WAITING, true)!
    later(PROBE_MS)
    known.ask(HOST, WAITING, true)!.off()
    slow.off()
    later(askAgainAfterMs(2))
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('takes no late answer from before Turn On, nor from before the dashboard was left and come back to', () => {
    const { known } = setup()
    const before = known.ask(HOST, WAITING, true)!
    known.heard(HOST, `${PLUGIN}/profiles/plugin`, { name: 'sleepy' }, { on: true })
    before.off()
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
    const left = known.ask(HOST, WAITING, true)!
    known.ask('https://other.example', WAITING, true)
    known.ask(HOST, RINGS, false)
    left.off()
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('takes one bot’s answer though another was turned on while it was out', () => {
    const { known, later } = setup()
    known.ask(HOST, WAITING, true)!.off()
    later(FIRST_WAIT_MS)
    const out = known.ask(HOST, WAITING, true)!
    known.heard(HOST, `${PLUGIN}/profiles/plugin`, { name: 'awake' }, { on: true })
    out.on()
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
  })

  it('knows the bot by either name its reads go under', () => {
    const { known } = setup()
    known.ask(HOST, `${PLUGIN}/workstreams?conduit_profile=sleepy`, true)!.off()
    expect(known.ask(HOST, WAITING, true)).toBeNull()
    expect(known.ask(HOST, `${PLUGIN}/workstreams?conduit_profile=sleepy`, true)).toBeNull()
    expect(known.ask(HOST, `${PLUGIN}/workstreams?conduit_profile=awake`, true)).not.toBeNull()
  })

  it('asks each bot once when the dashboard is reached again', () => {
    const { known } = setup()
    known.ask(HOST, WAITING, true)!.off()
    known.reconnected()
    expect(known.ask(HOST, WAITING, true)).not.toBeNull()
    expect(known.ask(HOST, RINGS, true)).toBeNull()
  })

  it('knows nothing about another dashboard, and a late answer from the last one says nothing here', () => {
    const { known } = setup()
    const late = known.ask(HOST, WAITING, true)!
    const other = 'https://other.example'
    expect(known.ask(other, WAITING, true)).not.toBeNull()
    late.off()
    expect(known.ask(other, WAITING, true)).not.toBeNull()
  })
})
