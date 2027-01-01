/**
 * Running and Needs approval on the chat list's rows, after the phone's
 * SessionLiveStatusIndex: the gateway's live registry (`session.active_list`)
 * says which chats run a turn ("working") and which wait on the user
 * ("waiting"), by their runtime and stored ids. "starting" and "idle" rows
 * aren't busy. It's read every 4 s while a chat runs, then 8, 15, 30 and 60 s
 * while nothing does, and only while the list is on screen.
 */
import { useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { chatsOpened } from './chatOpens'
import { dashboardHost } from './dashboardProfile'

export type LiveState = 'working' | 'waiting'

export const POLL_STEPS_MS = [4_000, 8_000, 15_000, 30_000, 60_000]

type Raw = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** Every id a busy row goes by → its state; waiting outranks working when two rows share an id. */
export function liveStates(response: unknown, into = new Map<string, LiveState>()): Map<string, LiveState> {
  const rows = ((response ?? {}) as Raw).sessions
  if (!Array.isArray(rows)) return into
  for (const raw of rows) {
    const row = (raw ?? {}) as Raw
    const status = str(row.status)
    if (status !== 'working' && status !== 'waiting') continue
    for (const id of [str(row.id), str(row.session_key)]) {
      if (id && into.get(id) !== 'waiting') into.set(id, status)
    }
  }
  return into
}

/** The next wait: back to 4 s while a chat runs or the list moved, else one step longer. */
export const nextStep = (step: number, busy: boolean) => (busy ? 0 : Math.min(step + 1, POLL_STEPS_MS.length - 1))

const sameStates = (a: Map<string, LiveState>, b: Map<string, LiveState>) => a.size === b.size && [...a].every(([id, state]) => b.get(id) === state)

/** How long after it's asked a registry read still answers another that comes: past it, a turn may have ended since. */
const SAME_READ_MS = 100
const asking = new Map<string, { at: number; answer: Promise<unknown> }>()

/**
 * One profile's registry (`session.active_list`), null when it can't be read. The chat list and the bots' own
 * marks both poll it, on the same pace and the same nudges: asked together, one read answers both.
 */
function activeList(name: string): Promise<unknown> {
  const profile = name && name !== 'default' ? name : ''
  const key = `${dashboardHost()}\n${profile}`
  const now = performance.now()
  const asked = asking.get(key)
  if (asked && now - asked.at < SAME_READ_MS) return asked.answer
  const answer = gateway.rpc('session.active_list', profile ? { profile } : {}).then(
    r => r,
    () => null
  )
  asking.set(key, { at: now, answer })
  void answer.then(() => asking.get(key)?.answer === answer && asking.delete(key))
  return answer
}

/**
 * The registry for `profiles` (the profile shown, or every profile the list
 * holds), one read each, while `active`. `nudge` changing (a turn ended,
 * the list moved) reads again at once at the fastest pace.
 */
export function useLiveStatus(active: boolean, profiles: readonly string[], nudge: unknown): Map<string, LiveState> {
  const [states, setStates] = useState<Map<string, LiveState>>(() => new Map())
  const profileKey = profiles.join('\n')
  const step = useRef(0)
  useEffect(() => {
    step.current = 0
  }, [nudge])
  useEffect(() => {
    if (!active) {
      setStates(current => (current.size ? new Map() : current))
      return
    }
    let live = true
    let timer: number | undefined
    const read = async () => {
      if (!document.hidden) {
        const next = new Map<string, LiveState>()
        const names = profileKey ? profileKey.split('\n') : ['']
        await chatsOpened()
        if (!live) return
        const answers = await Promise.all(names.map(activeList))
        if (!live) return
        for (const answer of answers) liveStates(answer, next)
        setStates(current => (sameStates(current, next) ? current : next))
        step.current = nextStep(step.current, [...next.values()].includes('working'))
      }
      timer = window.setTimeout(() => void read(), POLL_STEPS_MS[step.current])
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [active, profileKey, nudge])
  return states
}

/**
 * The ids (runtime id and session key) of the chats an `session.active_list` answer has answering now
 * (working, or streaming its reply), as one bot's. Only an answer from Hermes' session authority counts:
 * it lists the profile it's asked for, and its rows carry `source`. The legacy sidecar lists every
 * profile's live chats whichever is named, so one bot's turn lit every bot on its dashboard (Eric,
 * 2026-11-26); its rows are left out, as the phone's Bots Home leaves them out
 * (SessionLiveStatusIndex.isProfileScoped).
 */
export function answeringIds(response: unknown): string[] {
  const rows = ((response ?? {}) as Raw).sessions
  if (!Array.isArray(rows) || !rows.every(raw => raw && typeof raw === 'object' && 'source' in raw)) return []
  return rows.flatMap(raw => {
    const row = (raw ?? {}) as Raw
    return ['working', 'streaming'].includes(str(row.status)) ? [str(row.id), str(row.session_key)].filter(Boolean) : []
  })
}

/**
 * A session.active_list answer from the legacy sidecar: rows with no `source`, every profile's
 * the same. An answer with no rows can't tell (#647).
 */
export function unscopedAnswer(response: unknown): boolean {
  const rows = ((response ?? {}) as Raw).sessions
  return Array.isArray(rows) && rows.some(raw => !raw || typeof raw !== 'object' || !('source' in raw))
}

/** A session.active_list answer a session authority gave: rows that each name their `source`. */
const scopedAnswer = (response: unknown) => {
  const rows = ((response ?? {}) as Raw).sessions
  return Array.isArray(rows) && rows.length > 0 && !unscopedAnswer(response)
}

/**
 * Which profiles' registries a poll reads: every one, or on a legacy dashboard only the first, at
 * the idle pace, to notice the dashboard becoming a session authority (#647). Its answers would
 * all be left out anyway.
 */
export function registriesToRead(profiles: readonly string[], legacy: boolean): readonly string[] {
  return legacy ? profiles.slice(0, 1) : profiles
}

/** Whether the dashboard reads as legacy after a poll's answers: unscoped rows make it so, scoped ones undo it, none keep it. */
export function stillLegacy(legacy: boolean, answers: readonly unknown[]): boolean {
  if (answers.some(unscopedAnswer)) return true
  if (answers.some(scopedAnswer)) return false
  return legacy
}

export const LIVE_STEPS_PATH = '/api/plugins/conduit_push/live-steps'
export const liveStepsPath = (profile: string) => (profile && profile !== 'default' ? `${LIVE_STEPS_PATH}?profile=${encodeURIComponent(profile)}` : LIVE_STEPS_PATH)

/** One running chat's step, as the plugin's GET /live-steps gives it (plugin 0.200+). */
export interface LiveStep {
  phase: string
  tool?: string | null
  since?: number | null
}

/** The newest step among `ids`' chats in a GET /live-steps answer, or null. */
export function stepOf(answer: unknown, ids: readonly string[]): LiveStep | null {
  const steps = ((answer ?? {}) as Raw).steps
  if (!steps || typeof steps !== 'object') return null
  let best: LiveStep | null = null
  for (const id of ids) {
    const raw = (steps as Raw)[id]
    if (!raw || typeof raw !== 'object') continue
    const entry = raw as Raw
    if (typeof entry.phase !== 'string') continue
    const step: LiveStep = { phase: entry.phase, tool: typeof entry.tool === 'string' ? entry.tool : null, since: typeof entry.since === 'number' ? entry.since : null }
    if (!best || (step.since ?? 0) > (best.since ?? 0)) best = step
  }
  return best
}

const sameSteps = (a: ReadonlyMap<string, string | null>, b: ReadonlyMap<string, string | null>) =>
  a.size === b.size && [...a].every(([name, step]) => b.has(name) && b.get(name) === step)

/**
 * The bots with a chat answering now, any chat, not only the one open (Eric, 2026-11-26; on a legacy
 * registry only the open chat's, from the caller), each with the
 * step it's on there as the plugin notes it ("Running a command"; null on a plugin without live steps):
 * the registry read for each of `profiles` at the list's pace, 4 s while one answers and slower as
 * nothing does, and the steps read for the bots answering.
 */
export function useAnsweringBots(
  active: boolean,
  profiles: readonly string[],
  nudge: unknown,
  title: (step: LiveStep) => string | null,
  /** `hiddenToo`: read on while the window is hidden (a pet out on the desktop shows its bot's work then). */
  also: { hiddenToo?: boolean } = {}
): ReadonlyMap<string, string | null> {
  const [bots, setBots] = useState<ReadonlyMap<string, string | null>>(() => new Map())
  const profileKey = profiles.join('\n')
  const step = useRef(0)
  const titleRef = useRef(title)
  titleRef.current = title
  const hiddenToo = !!also.hiddenToo
  // What's shown, so reads restarted by a turn's end (`nudge`) keep a bot whose registry didn't answer.
  const shown = useRef(bots)
  shown.current = bots
  useEffect(() => {
    step.current = 0
  }, [nudge])
  useEffect(() => {
    if (!active || !profileKey) {
      setBots(current => (current.size ? new Map() : current))
      return
    }
    let live = true
    let timer: number | undefined
    // A legacy dashboard answers every profile with the same unscoped rows: one read is enough (#647).
    let legacy = false
    // The last read's answer (what's shown, across a restart), so a registry that didn't answer this time keeps its bot as it was.
    let last: ReadonlyMap<string, string | null> = shown.current
    const read = async () => {
      if (!document.hidden || hiddenToo) {
        await chatsOpened()
        if (!live) return
        const all = registriesToRead(profileKey.split('\n'), legacy)
        const answers = await Promise.all(all.map(activeList))
        if (!live) return
        legacy = stillLegacy(legacy, answers)
        const busy = all.flatMap((name, i) => {
          const ids = answeringIds(answers[i])
          return ids.length ? [{ name, ids }] : []
        })
        const steps = await Promise.all(busy.map(({ name }) => gateway.http('GET', liveStepsPath(name)).then(r => r, () => null)))
        if (!live) return
        const next = new Map<string, string | null>()
        busy.forEach(({ name, ids }, i) => {
          const found = stepOf(steps[i], ids)
          next.set(name, found ? titleRef.current(found) : null)
        })
        // A registry that didn't answer this time says nothing about its bot: one answering before still is.
        all.forEach((name, i) => {
          if (answers[i] === null && last.has(name) && !next.has(name)) next.set(name, last.get(name) ?? null)
        })
        last = next
        setBots(current => (sameSteps(current, next) ? current : next))
        step.current = nextStep(step.current, next.size > 0)
      }
      timer = window.setTimeout(() => void read(), legacy ? POLL_STEPS_MS[POLL_STEPS_MS.length - 1] : POLL_STEPS_MS[step.current])
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [active, profileKey, nudge, hiddenToo])
  return bots
}

/** One combined dashboard kept beside this one, and the profiles its listed chats come from. */
export interface KeptLiveTarget {
  host: string
  profiles: readonly string[]
}

/** Profiles one kept dashboard's registry is read for at most, one request each. */
export const MAX_KEPT_LIVE_PROFILES = 8

/**
 * Running on another combined dashboard's rows, read through its kept
 * connection (`session.active_list`), as the phone's far rows show it
 * (#3280): the chats there running a turn, by `host\nid` (their runtime and
 * stored ids), at this list's pace, while `active`. A host that doesn't
 * answer shows none.
 */
export function useKeptLiveStatus(active: boolean, targets: readonly KeptLiveTarget[], nudge: unknown): ReadonlySet<string> {
  const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set())
  const targetKey = targets
    .map(target => `${target.host}\t${target.profiles.slice(0, MAX_KEPT_LIVE_PROFILES).join('\t')}`)
    .sort()
    .join('\n')
  const step = useRef(0)
  useEffect(() => {
    step.current = 0
  }, [nudge])
  useEffect(() => {
    if (!active || !targetKey) {
      setKeys(current => (current.size ? new Set() : current))
      return
    }
    let live = true
    let timer: number | undefined
    const asked = targetKey.split('\n').flatMap(line => {
      const [host, ...names] = line.split('\t')
      return names.map(name => ({ host, name }))
    })
    const read = async () => {
      if (!document.hidden) {
        const answers = await Promise.all(
          asked.map(({ host, name }) =>
            window.conduit.keptRpc(host, 'session.active_list', name && name !== 'default' ? { profile: name } : {}).then(
              outcome => ({ host, states: outcome.ok ? liveStates(outcome.result) : new Map<string, LiveState>() }),
              () => ({ host, states: new Map<string, LiveState>() })
            )
          )
        )
        if (!live) return
        const next = new Set<string>()
        for (const { host, states } of answers) for (const [id, state] of states) if (state === 'working') next.add(`${host}\n${id}`)
        setKeys(current => (current.size === next.size && [...next].every(k => current.has(k)) ? current : next))
        step.current = nextStep(step.current, next.size > 0)
      }
      timer = window.setTimeout(() => void read(), POLL_STEPS_MS[step.current])
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [active, targetKey, nudge])
  return keys
}
