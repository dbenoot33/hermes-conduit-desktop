/**
 * Calls from Hermes on this computer (notifier `call-rings`): the plugin
 * keeps each call that goes out for two minutes, and Conduit asks for the
 * new ones every few seconds, per profile. A call rings here beside the
 * iPhone; answering here opens its chat and starts a call in the voice mode
 * picked in Settings. The relay's pushes reach phones only, so this is how a
 * computer hears of a call. A ring settled on another device (answered on
 * the iPhone, declined) stops here at the next ask; a decline here tells
 * Hermes, as the iPhone's does, and so does a miss when no iPhone is paired.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway, keptGateway, shownHostHttp } from '../gateway'
import { chatsOpened } from './chatOpens'
import { STATUS_PATH, askPluginStatus, serves, type PluginStatus } from './plugin'
import { isTestRing } from './callSettings'

const withProfile = (path: string, profile?: string, query = '') => {
  const params = new URLSearchParams(query)
  if (profile && profile !== 'default') params.set('profile', profile)
  const text = params.toString()
  return text ? `${path}?${text}` : path
}

export const RINGS_CAPABILITY = 'call-rings'
export const RINGS_PATH = '/api/plugins/conduit_push/calls/rings'
export const RING_POLL_MS = 4_000
/** How long a call rings here before it counts as missed. */
export const RING_FOR_MS = 45_000
/** A call this old (by the host's clock) when first heard of no longer rings: the computer was asleep or offline. */
const FRESH_S = 30
/** How many rings answered here are remembered across reconnects (desktop#1237). */
export const MAX_ANSWERED = 64
/** One retry after the first answer settle fails. */
export const ANSWER_RETRY_MS = 1_000

export interface Ring {
  id: string
  profile?: string
  /** The kept dashboard that rang, when it isn't the dashboard this window shows. */
  host?: string
  kind: string | null
  /** The bot's name. */
  name: string
  heading: string
  body: string
  reason: string
  title: string
  sessionIds: string[]
  /** When it went out, by the host's clock. */
  at: number
  /** Still ringing, or settled on some device: answered (a call started anywhere), declined or missed. */
  state: 'ringing' | 'answered' | 'declined' | 'missed'
  /** No iPhone is paired with its profile: a miss here is this computer's to tell Hermes. */
  reportsMiss: boolean
  /**
   * A scheduled job's run placed it with what it found (done, failed, stopped): the run's chat takes no messages,
   * so the call's requests run in a new chat (hermes-conduit issue 4376). An older plugin leaves it out.
   */
  scheduled: boolean
}

const STATES = ['ringing', 'answered', 'declined', 'missed'] as const

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** The host's answer: its rings and its clock, for the next ask. */
export function ringsFrom(body: unknown, profile?: string, host?: string): { rings: Ring[]; now: number | null } {
  const r = (body ?? {}) as Record<string, unknown>
  const now = typeof r.now === 'number' ? r.now : null
  // An older plugin leaves it out: its calls rang an iPhone, which reports the miss.
  const reportsMiss = r.paired === false
  const rings = (Array.isArray(r.rings) ? r.rings : []).flatMap((raw): Ring[] => {
    const e = (raw ?? {}) as Record<string, unknown>
    if (!str(e.id) || typeof e.at !== 'number') return []
    return [
      {
        id: str(e.id),
        profile,
        ...(host ? { host } : {}),
        kind: str(e.kind) || null,
        name: str(e.name),
        heading: str(e.heading),
        body: str(e.body),
        reason: str(e.reason),
        title: str(e.title),
        sessionIds: Array.isArray(e.session_ids) ? e.session_ids.filter((s): s is string => typeof s === 'string' && !!s) : [],
        at: e.at,
        state: (STATES as readonly string[]).includes(str(e.state)) ? (e.state as Ring['state']) : 'ringing',
        reportsMiss,
        scheduled: e.scheduled === true
      }
    ]
  })
  return { rings, now }
}

/** Which of a first answer's rings still ring: the ones that just went out. */
export const freshRings = (rings: Ring[], now: number | null) =>
  now === null ? [] : rings.filter(ring => ring.state === 'ringing' && now - ring.at <= FRESH_S)

/** What an answer changes: the rings to start, and the ids settled elsewhere (answered on the iPhone, declined) that stop. */
export function ringChanges(
  rings: Ring[],
  seen: ReadonlySet<string>,
  key: (ring: Ring) => string = ring => ring.id
): { added: Ring[]; settled: string[] } {
  return {
    added: rings.filter(ring => ring.state === 'ringing' && !seen.has(key(ring))),
    settled: rings.filter(ring => ring.state !== 'ringing').map(key)
  }
}

/**
 * What a dropped connection forgets: each host's clock, what its plugin serves,
 * and the rings already shown. A ring still ringing when the connection comes
 * back rings again, as it would on a fresh launch, so its miss is still
 * reported; one already declined or missed is settled on the host and stays
 * gone (desktop#205). A test ring handled here is the exception: the host never
 * settles it, so the hook keeps its id in `seen` across this reset (issue 2057).
 */
export function startOver(state: { after: Map<string, number>; served: Map<string, boolean>; seen: Set<string> }) {
  state.after.clear()
  state.served.clear()
  state.seen.clear()
}

const profileName = (raw?: string) => {
  const name = (raw ?? '').trim()
  return !name || name.toLowerCase() === 'default' ? '' : name
}

const profileToken = (raw?: string) => profileName(raw).toLowerCase()

/** A target's poll state is kept per host and profile. */
const targetKey = (host: string | undefined, profile?: string) => `${host ?? ''}\u0000${profileToken(profile)}`

/** What identifies a ring across hosts and profiles. */
export const ringKey = (ring: Ring) => `${ring.host ?? ''}\u0000${profileToken(ring.profile)}\u0000${ring.id}`

/** A ring answered here, so a reconnect doesn't ring it again (desktop#1237). */
export interface AnsweredRing {
  id: string
  host?: string
  profile?: string
}

/** Remember a ring answered here by its host/profile/id (most recent last, capped at 64). */
export function rememberAnswered(answered: Map<string, AnsweredRing>, ring: Ring): void {
  if (!ring.id) return
  const key = ringKey(ring)
  answered.delete(key)
  answered.set(key, { id: ring.id, host: ring.host, profile: profileName(ring.profile) })
  while (answered.size > MAX_ANSWERED) {
    const oldest = answered.keys().next().value
    if (oldest === undefined) break
    answered.delete(oldest)
  }
}

export const isAnsweredHere = (answered: ReadonlyMap<string, AnsweredRing>, ring: Ring): boolean => answered.has(ringKey(ring))

/** Forget answered rings the host settled, or dropped from a full read. */
export function pruneAnsweredForRead(
  answered: Map<string, AnsweredRing>,
  target: { host?: string; profile?: string },
  rings: readonly Ring[],
  fullRead: boolean
): void {
  const host = target.host ?? ''
  const profile = profileToken(target.profile)
  const listed = new Set(rings.map(ring => ring.id))
  const settled = new Set(rings.filter(ring => ring.state !== 'ringing').map(ring => ring.id))
  for (const [key, entry] of [...answered]) {
    if ((entry.host ?? '') !== host || profileToken(entry.profile) !== profile) continue
    if (settled.has(entry.id) || (fullRead && !listed.has(entry.id))) answered.delete(key)
  }
}

/**
 * The ring a call here misses at once: any ring while a call is on, whoever calls (another bot's or another
 * profile's, whose presence this call doesn't hold), as on the phone (desktop issue 2040).
 */
export const ringMissedWhileBusy = (ring: Ring | undefined, inCall: boolean): Ring | undefined => (inCall ? ring : undefined)

export const answerBody = (ring: Ring) => ({ call_id: ring.id, device: 'computer', hold_s: PRESENCE_S })

type RingHttp = <T = unknown>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  timeoutMs?: number
) => Promise<T>

const httpOn = (host?: string): RingHttp => (host ? keptGateway(host).http : gateway.http)

const sendAnswer = (ring: Ring) => httpOn(ring.host)('PUT', withProfile(PRESENCE_PATH, ring.profile), answerBody(ring), 10_000)

/**
 * The answer settle: one send to the ring's own host and profile, and one retry
 * after ~1s if it fails. Never sent twice after a success.
 */
export async function settleAnswer(
  ring: Ring,
  send: (ring: Ring) => Promise<unknown> = sendAnswer,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms))
): Promise<boolean> {
  try {
    await send(ring)
    return true
  } catch {
    await wait(ANSWER_RETRY_MS)
    try {
      await send(ring)
      return true
    } catch {
      return false
    }
  }
}

export function answerOnHost(ring: Ring): Promise<boolean> {
  return settleAnswer(ring)
}

export const OUTCOMES_PATH = '/api/plugins/conduit_push/calls/outcomes'
export const PRESENCE_PATH = '/api/plugins/conduit_push/calls/presence'
export const PRESENCE_CAPABILITY = 'hermes-call-presence'
export const PRESENCE_S = 90
export const PRESENCE_RENEW_MS = 30_000

/** The decline or miss Hermes hears in that chat's next turn, as the iPhone reports one; it also stops this ring wherever it still rings on a computer. */
export const declineBody = (ring: Ring, outcome: 'declined' | 'missed' = 'declined') => ({
  call_id: ring.id,
  session_ids: ring.sessionIds,
  outcome,
  kind: ring.kind,
  title: ring.title,
  reason: ring.reason,
  age_s: 0
})

export function declineOnHost(ring: Ring, outcome: 'declined' | 'missed' = 'declined'): void {
  if (!ring.sessionIds.length) return
  void httpOn(ring.host)('POST', withProfile(OUTCOMES_PATH, ring.profile), declineBody(ring, outcome), 10_000).catch(() => undefined)
}

/**
 * While a call runs here, the host holds the user's call presence, as the
 * iPhone does for its calls: nothing Hermes calls about rings over it, and a
 * call from Hermes answered here counts as answered on every device.
 * 90 seconds, renewed every 30, let go at hang-up. A capabilities ask that
 * can't tell (a timeout, a 5xx while the plugin host restarts) is asked
 * again at the next renewal, as the phone's renewal loop keeps trying; only
 * a plugin that answers without `hermes-call-presence` is left alone.
 */
export function holdCallPresence(
  ask: () => Promise<PluginStatus | null>,
  hold: (seconds: number) => Promise<unknown>,
  every: (ms: number, tick: () => void) => () => void = (ms, tick) => {
    const timer = setInterval(tick, ms)
    return () => clearInterval(timer)
  }
): () => void {
  let live = true
  /** null until the plugin answers whether it keeps presence. */
  let served: boolean | null = null
  let asking = false
  const renew = async () => {
    if (served === null) {
      if (asking) return
      asking = true
      const status = await ask()
      asking = false
      if (!live || !status) return
      served = serves(status, [PRESENCE_CAPABILITY])
    }
    if (served) await hold(PRESENCE_S).catch(() => undefined)
  }
  void renew()
  const stop = every(PRESENCE_RENEW_MS, () => void renew())
  return () => {
    live = false
    stop()
    if (served) void hold(0).catch(() => undefined)
  }
}

export function useCallPresence(calling: boolean, profile: string | undefined, host?: string) {
  useEffect(() => {
    if (!calling) return
    const http = host ? shownHostHttp(host) : gateway.http
    return holdCallPresence(
      () => askPluginStatus(() => http('GET', withProfile(STATUS_PATH, profile), undefined, 12_000)),
      seconds => http('PUT', withProfile(PRESENCE_PATH, profile), { hold_s: seconds }, 10_000)
    )
  }, [calling, profile, host])
}

/** One dashboard whose rings are polled: the window's own host, or another kept live dashboard. */
export interface RingHost {
  /** Omitted for the dashboard this window shows. */
  host?: string
  profiles: readonly string[]
  /** A kept host is polled while its own connection is live; omitted means live for a kept host, `connected` for the shown one. */
  live?: boolean
}

interface RingTarget {
  host?: string
  profiles: string[]
  live?: boolean
}

/** Whether this target's own connection is up: the shown host follows `connected`, a kept host its own state. */
const targetLive = (target: RingTarget, connected: boolean): boolean =>
  target.live === false ? false : target.live === true ? true : target.host ? true : connected

function normalizeTargets(hosts: readonly RingHost[]): RingTarget[] {
  const source: readonly RingHost[] = hosts.length ? hosts : [{ profiles: [''] }]
  const byHost = new Map<string, { host?: string; profiles: Map<string, string>; live?: boolean }>()
  for (const entry of source) {
    const key = entry.host ?? ''
    const target = byHost.get(key) ?? { host: entry.host || undefined, profiles: new Map<string, string>(), live: entry.live }
    if (entry.live !== undefined) target.live = target.live === true || entry.live === true ? true : entry.live
    const names = entry.profiles.length ? entry.profiles : ['']
    for (const raw of names) {
      const name = profileName(raw)
      const token = profileToken(name)
      if (!target.profiles.has(token)) target.profiles.set(token, name)
    }
    byHost.set(key, target)
  }
  return [...byHost.values()].map(target => ({
    ...(target.host ? { host: target.host } : {}),
    ...(target.live !== undefined ? { live: target.live } : {}),
    profiles: [...target.profiles.values()].sort((a, b) => profileToken(a).localeCompare(profileToken(b)))
  }))
}

/** Forget one dashboard's clock, plugin answer and shown rings, leaving other dashboards' alone. */
function startOverHost(
  state: { after: Map<string, number>; served: Map<string, boolean>; seen: Set<string> },
  host: string | undefined
): void {
  const prefix = `${host ?? ''}\u0000`
  for (const key of [...state.after.keys()]) if (key.startsWith(prefix)) state.after.delete(key)
  for (const key of [...state.served.keys()]) if (key.startsWith(prefix)) state.served.delete(key)
  for (const key of [...state.seen]) if (key.startsWith(prefix)) state.seen.delete(key)
}

/** The calls ringing on this computer, newest last, and a way to let one go or answer it. */
export function useRings(connected: boolean, hosts: readonly RingHost[], activeHost = '') {
  const [ringing, setRinging] = useState<Ring[]>([])
  const after = useRef(new Map<string, number>())
  const served = useRef(new Map<string, boolean>())
  const seen = useRef(new Set<string>())
  const ringingRef = useRef<Ring[]>([])
  ringingRef.current = ringing
  // A test ring settled here is never settled on the host (which goes on ringing it for its TTL), so a dropped
  // connection would deliver it again and confirm it a second time: its id is kept across startOver (desktop issue 2057).
  const handledTest = useRef(new Set<string>())
  // Rings answered here, remembered across connection drops and startOver; cleared on a host switch (desktop#1237).
  const answered = useRef(new Map<string, AnsweredRing>())
  // Moves on at each start over, so a poll asked before it can't write the old host's state back (desktop#216).
  const generation = useRef(0)
  /** A shown-host drop only drops the shown host's in-flight answers; a kept host's continue. */
  const hostGeneration = useRef(new Map<string, number>())
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  const targets = normalizeTargets(hosts)
  const targetsRef = useRef<RingTarget[]>(targets)
  targetsRef.current = targets
  const targetsKey = targets
    .map(t => `${t.host ?? ''}\u0000${t.profiles.map(profileToken).join('\u0001')}\u0000${t.live === undefined ? '' : t.live ? '1' : '0'}`)
    .join('\u0002')
  const polling = targets.some(target => targetLive(target, connected))

  const dismiss = useCallback((target: Ring | string) => {
    const match =
      typeof target === 'string'
        ? (ring: Ring) => ring.id === target
        : (ring: Ring) => ring.id === target.id && (ring.host ?? '') === (target.host ?? '') && profileToken(ring.profile) === profileToken(target.profile)
    for (const ring of ringingRef.current) if (match(ring) && isTestRing(ring.sessionIds)) handledTest.current.add(ringKey(ring))
    setRinging(current => current.filter(ring => !match(ring)))
  }, [])

  const answer = useCallback(
    (ring: Ring) => {
      dismiss(ring)
      // Settings' Try a test call: no presence to settle, and the host never settles it.
      if (isTestRing(ring.sessionIds)) return
      if (isAnsweredHere(answered.current, ring)) return
      rememberAnswered(answered.current, ring)
      // Remembered as seen too, so a poll already in flight doesn't put it back before the memory is checked.
      seen.current.add(ringKey(ring))
      void answerOnHost(ring)
    },
    [dismiss]
  )

  const read = useCallback(async () => {
    await chatsOpened()
    const asked = generation.current
    await Promise.all(
      targetsRef.current.map(async target => {
        const host = target.host
        const hostKey = host ?? ''
        const askedHost = hostGeneration.current.get(hostKey) ?? 0
        const current = () => asked === generation.current && (hostGeneration.current.get(hostKey) ?? 0) === askedHost
        if (!targetLive(target, connectedRef.current)) return
        const http = httpOn(host)
        await Promise.all(
          target.profiles.map(async name => {
            const profile = name || undefined
            const key = targetKey(host, profile)
            if (!served.current.has(key)) {
              const status = await askPluginStatus(() => http('GET', withProfile(STATUS_PATH, profile), undefined, 12_000))
              // Only an answer is kept: a route that isn't there yet (a plugin installed or reloading) is asked again next poll.
              if (!current() || status?.state !== 'reported') return
              served.current.set(key, serves(status, [RINGS_CAPABILITY]))
            }
            if (!served.current.get(key)) return
            const since = after.current.get(key)
            let answerBody: { rings: Ring[]; now: number | null }
            try {
              answerBody = ringsFrom(
                await http('GET', withProfile(RINGS_PATH, profile, since === undefined ? '' : `after=${since}`), undefined, 10_000),
                profile,
                host
              )
            } catch {
              return
            }
            if (!current()) return
            if (answerBody.now !== null) after.current.set(key, answerBody.now)
            const fullRead = since === undefined
            pruneAnsweredForRead(answered.current, { host, profile }, answerBody.rings, fullRead)
            const fresh = fullRead ? freshRings(answerBody.rings, answerBody.now) : answerBody.rings
            // A remembered ringing ring never rings again here after a reconnect.
            for (const ring of fresh) if (ring.state === 'ringing' && isAnsweredHere(answered.current, ring)) seen.current.add(ringKey(ring))
            const candidates = fresh.filter(ring => !isAnsweredHere(answered.current, ring))
            const { added, settled } = ringChanges(candidates, seen.current, ringKey)
            if (!added.length && !settled.length) return
            added.forEach(ring => seen.current.add(ringKey(ring)))
            settled.forEach(id => seen.current.add(id))
            const addedKeys = new Set(added.map(ringKey))
            const settledKeys = new Set(settled)
            setRinging(current => [...current.filter(ring => !addedKeys.has(ringKey(ring)) && !settledKeys.has(ringKey(ring))), ...added])
          })
        )
      })
    )
  }, [targetsKey])

  // A kept dashboard that leaves the ring hosts or goes not-live starts over: its in-flight read is dropped,
  // its clock/plugin answer/seen rings are forgotten, and its rings go, so reconnecting re-runs freshness.
  const keptLiveness = useRef(new Map<string, boolean>())
  useEffect(() => {
    const prev = keptLiveness.current
    const next = new Map<string, boolean>()
    for (const target of targets) if (target.host) next.set(target.host, targetLive(target, connected))
    for (const [host, wasLive] of prev) {
      const nowLive = next.get(host) ?? false
      if (!wasLive || nowLive) continue
      hostGeneration.current.set(host, (hostGeneration.current.get(host) ?? 0) + 1)
      startOverHost({ after: after.current, served: served.current, seen: seen.current }, host)
      handledTest.current.forEach(key => {
        if (key.startsWith(`${host}\u0000`)) seen.current.add(key)
      })
      setRinging(current => current.filter(ring => (ring.host ?? '') !== host))
    }
    keptLiveness.current = next
  }, [targetsKey, connected])

  useEffect(() => {
    if (!polling) return
    void read()
    const timer = setInterval(() => void read(), RING_POLL_MS)
    return () => clearInterval(timer)
  }, [connected, polling, read])

  // A shown-host drop starts only the shown host over; kept hosts keep polling and keep their pending rings.
  useEffect(() => {
    if (connected) return
    hostGeneration.current.set('', (hostGeneration.current.get('') ?? 0) + 1)
    startOverHost({ after: after.current, served: served.current, seen: seen.current }, '')
    // A test ring handled here stays handled: the host still says it rings, and the next answer must not deliver it again.
    handledTest.current.forEach(key => seen.current.add(key))
    setRinging(current => current.filter(ring => (ring.host ?? '') !== ''))
  }, [connected])

  // A switch to another dashboard clears the rings answered on the one left; its calls are not this host's.
  // A dropped connection losing `activeHost` for a moment is not a switch: keep the answered rings across it.
  const lastHost = useRef(activeHost)
  useEffect(() => {
    if (!activeHost) return
    if (lastHost.current === activeHost) return
    const switched = lastHost.current !== ''
    lastHost.current = activeHost
    if (!switched) return
    generation.current += 1
    answered.current.clear()
    startOver({ after: after.current, served: served.current, seen: seen.current })
    handledTest.current.forEach(key => seen.current.add(key))
    setRinging([])
  }, [activeHost])

  return { ringing, dismiss, answer, answered: answered.current }
}
