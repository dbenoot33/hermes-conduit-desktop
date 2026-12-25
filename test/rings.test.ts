import { describe, expect, it } from 'vitest'
import {
  ANSWER_RETRY_MS,
  answerBody,
  isAnsweredHere,
  MAX_ANSWERED,
  PRESENCE_S,
  PRESENCE_CAPABILITY,
  declineBody,
  freshRings,
  holdCallPresence,
  pruneAnsweredForRead,
  rememberAnswered,
  ringChanges,
  ringKey,
  ringMissedWhileBusy,
  ringsFrom,
  settleAnswer,
  startOver,
  type AnsweredRing,
  type Ring
} from '../src/renderer/src/state/rings'
import { askPluginStatus, type PluginStatus } from '../src/renderer/src/state/plugin'

describe('calls from Hermes on this computer', () => {
  const body = {
    ok: true,
    now: 1000,
    rings: [
      { id: 'watch_old', kind: 'done', name: 'Atlas', heading: 'Atlas wants to talk', body: 'Old', session_ids: ['s0'], at: 900 },
      {
        id: 'watch_new',
        kind: 'done',
        name: 'Atlas',
        heading: 'Atlas wants to talk',
        body: 'It shipped.',
        reason: '',
        title: 'Deploy',
        session_ids: ['rt', 'st'],
        at: 990
      },
      { id: '', at: 999 },
      { id: 'watch_noat' }
    ]
  }

  it('reads the host’s rings and its clock', () => {
    const { rings, now } = ringsFrom(body, 'work')
    expect(now).toBe(1000)
    expect(rings.map(r => r.id)).toEqual(['watch_old', 'watch_new'])
    expect(rings[1]).toMatchObject({ profile: 'work', name: 'Atlas', body: 'It shipped.', sessionIds: ['rt', 'st'], title: 'Deploy' })
  })

  it('rings only for calls that just went out when it first asks', () => {
    const { rings, now } = ringsFrom(body)
    expect(freshRings(rings, now).map(r => r.id)).toEqual(['watch_new'])
    expect(freshRings(rings, null)).toEqual([])
  })

  it('stops a ring settled on another device and starts only new ringing ones', () => {
    const { rings } = ringsFrom({
      now: 1000,
      rings: [
        { id: 'watch_a', session_ids: ['s1'], at: 990, state: 'answered' },
        { id: 'watch_b', session_ids: ['s2'], at: 995, state: 'ringing' },
        { id: 'watch_c', session_ids: ['s3'], at: 996, state: 'declined' },
        { id: 'watch_d', session_ids: ['s4'], at: 997 }
      ]
    })
    expect(rings.map(r => r.state)).toEqual(['answered', 'ringing', 'declined', 'ringing'])
    expect(ringChanges(rings, new Set(['watch_d']))).toEqual({ added: [rings[1]], settled: ['watch_a', 'watch_c'] })
    expect(freshRings(rings, 1000).map(r => r.id)).toEqual(['watch_b', 'watch_d'])
  })

  it('rings again for a call still ringing after the connection drops and comes back (desktop#205)', () => {
    const answer = { now: 1000, paired: false, rings: [{ id: 'watch_a', kind: 'done', session_ids: ['s1'], at: 990 }] }
    const state = { after: new Map<string, number>(), served: new Map<string, boolean>(), seen: new Set<string>() }
    const first = ringsFrom(answer)
    const { added } = ringChanges(freshRings(first.rings, first.now), state.seen)
    added.forEach(ring => state.seen.add(ring.id))
    state.after.set('', 1000)
    state.served.set('', true)
    expect(added.map(r => r.id)).toEqual(['watch_a'])

    startOver(state)
    expect(state).toEqual({ after: new Map(), served: new Map(), seen: new Set() })

    // The host still has it ringing, inside the fresh window: it rings here again, so its miss is still reported.
    const back = ringsFrom({ ...answer, now: 1005 })
    expect(ringChanges(freshRings(back.rings, back.now), state.seen).added.map(r => r.id)).toEqual(['watch_a'])
    // One declined before the drop is settled on the host and doesn't come back.
    const settled = ringsFrom({ now: 1005, rings: [{ id: 'watch_a', at: 990, state: 'declined' }] })
    expect(ringChanges(freshRings(settled.rings, settled.now), state.seen).added).toEqual([])
  })

  it('declines as the iPhone reports a decline', () => {
    const [ring] = ringsFrom({ now: 1, rings: [{ id: 'watch_a', kind: 'done', title: 'Deploy', reason: 'Shipped', session_ids: ['s1'], at: 1 }] }).rings
    expect(answerBody(ring)).toEqual({ call_id: 'watch_a', device: 'computer', hold_s: PRESENCE_S })
    expect(declineBody(ring)).toEqual({
      call_id: 'watch_a',
      session_ids: ['s1'],
      outcome: 'declined',
      kind: 'done',
      title: 'Deploy',
      reason: 'Shipped',
      age_s: 0
    })
  })

  it('reports a miss itself only when no iPhone is paired', () => {
    const raw = [{ id: 'watch_a', session_ids: ['s1'], at: 1 }]
    const [alone] = ringsFrom({ now: 1, paired: false, rings: raw }).rings
    expect(alone.reportsMiss).toBe(true)
    expect(declineBody(alone, 'missed')).toMatchObject({ call_id: 'watch_a', outcome: 'missed' })
    expect(ringsFrom({ now: 1, paired: true, rings: raw }).rings[0].reportsMiss).toBe(false)
    // An older plugin says nothing: its calls rang an iPhone.
    expect(ringsFrom({ now: 1, rings: raw }).rings[0].reportsMiss).toBe(false)
  })
})

describe('call presence', () => {
  const reported = (capabilities: string[]): PluginStatus => ({
    state: 'reported',
    version: '0.187.0',
    loadedVersion: '0.187.0',
    restartNeeded: false,
    capabilities,
    managedBy: null,
    degraded: []
  })
  const clock = () => {
    let tick = () => {}
    return { every: (_ms: number, t: () => void) => ((tick = t), () => (tick = () => {})), tick: () => tick() }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve, 0))

  it('asks again at the next renewal after an ask that couldn’t tell, then holds', async () => {
    const answers: (PluginStatus | null)[] = [null, reported([PRESENCE_CAPABILITY])]
    const holds: number[] = []
    const c = clock()
    const stop = holdCallPresence(async () => answers.shift() ?? null, async s => void holds.push(s), c.every)
    await settle()
    expect(holds).toEqual([])
    c.tick()
    await settle()
    expect(holds).toEqual([PRESENCE_S])
    c.tick()
    await settle()
    expect(holds).toEqual([PRESENCE_S, PRESENCE_S])
    stop()
    expect(holds).toEqual([PRESENCE_S, PRESENCE_S, 0])
  })

  it('holds nothing on a plugin that answers without presence, and stops asking', async () => {
    let asks = 0
    const holds: number[] = []
    const c = clock()
    const stop = holdCallPresence(async () => (asks++, reported(['call-rings'])), async s => void holds.push(s), c.every)
    await settle()
    c.tick()
    c.tick()
    await settle()
    stop()
    expect(asks).toBe(1)
    expect(holds).toEqual([])
  })

  it('a 404 counts as an answer, anything else is asked again', async () => {
    expect(await askPluginStatus(() => Promise.reject(Object.assign(new Error('nope'), { code: 404 })))).toEqual({ state: 'missing' })
    expect(await askPluginStatus(() => Promise.reject(Object.assign(new Error('busy'), { code: 503 })))).toBeNull()
    expect(await askPluginStatus(() => Promise.reject(new Error('timed out')))).toBeNull()
    expect(await askPluginStatus(() => Promise.resolve('<html>'))).toBeNull()
    expect(await askPluginStatus(() => Promise.resolve({ capabilities: ['x'] }))).toMatchObject({ state: 'reported', capabilities: ['x'] })
  })
})

describe('a ring during a call here (desktop issue 2040)', () => {
  const ring = ringsFrom({ ok: true, now: 1, rings: [{ id: 'r1', kind: 'done', name: 'Atlas', body: 'Done', session_ids: ['s1'], at: 1 }] }, 'work').rings[0]
  it('is missed while a call is on, whichever profile calls', () => {
    expect(ring?.id).toBe('r1')
    expect(ringMissedWhileBusy(ring, true)).toBe(ring)
  })
  it('rings when no call is on', () => {
    expect(ringMissedWhileBusy(ring, false)).toBeUndefined()
    expect(ringMissedWhileBusy(undefined, true)).toBeUndefined()
  })
})

describe('rings answered here (desktop#1237)', () => {
  const ringAt = (id: string, host?: string, profile?: string, state: Ring['state'] = 'ringing'): Ring =>
    ringsFrom(
      { now: 100, rings: [{ id, at: 98, state, session_ids: ['s1'] }] },
      profile,
      host
    ).rings[0]!
  it('carries an optional host and keys per host/profile', () => {
    const far = ringAt('r1', 'https://far.example', 'atlas')
    const own = ringAt('r1', undefined, undefined)
    expect(far.host).toBe('https://far.example')
    expect(ringKey(far)).not.toBe(ringKey(own))
  })

  it('remembers answered rings by host/profile/id, capped at 64', () => {
    const answered = new Map<string, AnsweredRing>()
    for (let i = 0; i < MAX_ANSWERED + 2; i++) rememberAnswered(answered, ringAt(`r${i}`, 'https://far.example', 'atlas'))
    expect(answered.size).toBe(MAX_ANSWERED)
    expect(isAnsweredHere(answered, ringAt('r0', 'https://far.example', 'atlas'))).toBe(false)
    expect(isAnsweredHere(answered, ringAt(`r${MAX_ANSWERED + 1}`, 'https://far.example', 'atlas'))).toBe(true)
    // The same id on another host or profile is a separate answered ring.
    rememberAnswered(answered, ringAt('same', 'https://far.example', 'atlas'))
    rememberAnswered(answered, ringAt('same', 'https://other.example', 'atlas'))
    rememberAnswered(answered, ringAt('same', 'https://far.example', 'bob'))
    expect(isAnsweredHere(answered, ringAt('same', 'https://far.example', 'atlas'))).toBe(true)
    expect(isAnsweredHere(answered, ringAt('same', 'https://other.example', 'atlas'))).toBe(true)
    expect(isAnsweredHere(answered, ringAt('same', 'https://far.example', 'bob'))).toBe(true)
    expect(isAnsweredHere(answered, ringAt('same', 'https://far.example', 'carol'))).toBe(false)
  })

  it('prunes settled rings on any read and missing ones on a full read', () => {
    const answered = new Map<string, AnsweredRing>()
    const settled = ringAt('settled', 'https://far.example', 'atlas')
    const stillRinging = ringAt('ringing', 'https://far.example', 'atlas')
    const missing = ringAt('missing', 'https://far.example', 'atlas')
    const otherHost = ringAt('other', 'https://other.example', 'atlas')
    for (const ring of [settled, stillRinging, missing, otherHost]) rememberAnswered(answered, ring)

    pruneAnsweredForRead(answered, { host: 'https://far.example', profile: 'atlas' }, [ringAt('settled', 'https://far.example', 'atlas', 'answered')], false)
    expect(isAnsweredHere(answered, settled)).toBe(false)
    expect(isAnsweredHere(answered, stillRinging)).toBe(true)
    expect(isAnsweredHere(answered, missing)).toBe(true)

    pruneAnsweredForRead(answered, { host: 'https://far.example', profile: 'atlas' }, [stillRinging], true)
    expect(isAnsweredHere(answered, stillRinging)).toBe(true)
    expect(isAnsweredHere(answered, missing)).toBe(false)
    expect(isAnsweredHere(answered, otherHost)).toBe(true)
  })

  it('sends the answer once and retries once after ~1s only when the first send fails', async () => {
    const ring = ringAt('r1', 'https://far.example', 'atlas')
    const waits: number[] = []
    let calls = 0
    const sent = await settleAnswer(
      ring,
      async () => {
        calls += 1
        if (calls === 1) throw new Error('offline')
      },
      async ms => void waits.push(ms)
    )
    expect(sent).toBe(true)
    expect(calls).toBe(2)
    expect(waits).toEqual([ANSWER_RETRY_MS])

    let okCalls = 0
    const okWait: number[] = []
    expect(await settleAnswer(ring, async () => void (okCalls += 1), async ms => void okWait.push(ms))).toBe(true)
    expect(okCalls).toBe(1)
    expect(okWait).toEqual([])
  })
})
