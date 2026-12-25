/**
 * What a bot said through its pet (the plugin's `conduit_pet_say`, read with GET /pet-said, pets stage 2): the line
 * shows in its pet's bubble, the floating pet's and a popped-out one's, while the host still has it and for no longer
 * than the bot asked.
 */
import { useEffect, useRef, useState } from 'react'
import type { PetSaid } from '../../../shared/petWindows'
import { petOutKey } from '../../../shared/petWindows'
import { gateway, GatewayError, keptGateway } from '../gateway'

export const PET_SAID_PATH = '/api/plugins/conduit_push/pet-said'
/** How often each shown pet's bot is asked. */
export const PET_SAID_MS = 5_000

export const petSaidPath = (profile: string) =>
  profile && profile.toLowerCase() !== 'default' ? `${PET_SAID_PATH}?profile=${encodeURIComponent(profile)}` : PET_SAID_PATH

/** The route's answer as a line, or null; `seen` is when this line was first read here (ms), from which it times out. */
export function saidLine(answer: unknown, seen: number): PetSaid | null {
  const said = (answer as { said?: unknown } | null)?.said as Record<string, unknown> | null | undefined
  if (!said || typeof said !== 'object') return null
  const { id, text, tone, at, until } = said
  if (typeof id !== 'string' || !id || typeof text !== 'string' || !text.trim()) return null
  if (typeof at !== 'number' || typeof until !== 'number' || !Number.isFinite(at) || !Number.isFinite(until) || until <= at) return null
  // The host's clock may not be this computer's: the line lasts as long as asked, from when it was first read.
  const line: PetSaid = { id, text: firstCharacters(text.trim(), 140), until: seen + Math.min(120, until - at) * 1000 }
  if (tone === 'info' || tone === 'wait' || tone === 'error' || tone === 'success') line.tone = tone
  return line
}

/** The first `count` characters as a person sees them (an emoji of several code points stays whole). */
export function firstCharacters(text: string, count: number): string {
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    const parts: string[] = []
    for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)) {
      if (parts.length === count) break
      parts.push(segment)
    }
    return parts.join('')
  }
  return [...text].slice(0, count).join('')
}

/**
 * One ask per bot, by petOutKey (sorted), each asked by the name as the bot spells it: a profile's folder may be
 * case-sensitive on its host.
 */
export function petSaidAsks(profiles: readonly string[]): [key: string, name: string][] {
  const spelled = new Map<string, string>()
  for (const profile of profiles) if (!spelled.has(petOutKey(profile))) spelled.set(petOutKey(profile), profile || 'default')
  return [...spelled].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
}

/** Dashboards whose plugin has no /pet-said (an older one): asked nothing more until a reload. */
const unsupported = new Set<string>()

/**
 * The lines the bots of `profiles` (on the dashboard on screen, `host`, or with `far` another combined dashboard,
 * read through its kept connection) are saying through their pets now, by petOutKey: read every PET_SAID_MS while
 * `active` and the window shows.
 */
export function usePetSaid(
  host: string,
  profiles: readonly string[],
  active: boolean,
  far = false,
  /** Read on while the window is hidden: a pet out on the desktop still shows its bot's lines then. */
  hiddenToo = false
): ReadonlyMap<string, PetSaid> {
  // Each dashboard's lines are its own, even for a bot of the same name: lines read on another are never returned.
  const [said, setSaid] = useState<{ on: string; lines: ReadonlyMap<string, PetSaid> }>(() => ({ on: host, lines: new Map() }))
  const key = petSaidAsks(profiles)
    .map(([k, name]) => `${k}\t${name}`)
    .join('\n')
  // The dashboard the last read began on: a read that begins on another starts from no lines, so one kept from an
  // earlier visit (maybe run out since) isn't shown again before this visit's first answer.
  const readOn = useRef(host)
  useEffect(() => {
    if (readOn.current !== host) {
      readOn.current = host
      setSaid({ on: host, lines: NO_LINES })
    }
    const setLines = (next: ReadonlyMap<string, PetSaid>) =>
      setSaid(current => (current.on === host && sameLines(current.lines, next) ? current : { on: host, lines: next }))
    if (!active || !key || unsupported.has(host)) {
      setLines(new Map())
      return
    }
    let live = true
    let timer: number | undefined
    // When each bot's line was first read here, by bot and line id; only the lines still answered are kept.
    let seen = new Map<string, number>()
    let shown: ReadonlyMap<string, PetSaid> = new Map()
    let reading = false
    const read = async () => {
      if (reading) return
      reading = true
      if ((!document.hidden || hiddenToo) && !unsupported.has(host)) {
        const asked = key.split('\n').map(row => row.split('\t') as [string, string])
        const names = asked.map(([k]) => k)
        const answers = await Promise.all(
          asked.map(([, name]) =>
            (far ? keptGateway(host).http : gateway.http)('GET', petSaidPath(name)).then(
              r => r,
              (error: unknown) => {
                if (error instanceof GatewayError && (error.code === 404 || error.code === 405)) unsupported.add(host)
                return null
              }
            )
          )
        )
        if (!live) return
        const now = Date.now()
        const next = new Map<string, PetSaid>()
        const nextSeen = new Map<string, number>()
        names.forEach((name, i) => {
          const raw = (answers[i] as { said?: { id?: unknown } } | null)?.said?.id
          const id = typeof raw === 'string' ? raw : ''
          const seenKey = `${name}\n${id}`
          const first = seen.get(seenKey) ?? now
          if (id) nextSeen.set(seenKey, first)
          const line = saidLine(answers[i], first)
          if (line && line.until > now) next.set(name, line)
        })
        seen = nextSeen
        shown = next
        setLines(next)
      }
      // Read again on the pace, or as a line shown runs out, whichever is first, so it goes on time.
      const ends = [...shown.values()].map(line => line.until - Date.now())
      const wait = Math.max(250, Math.min(PET_SAID_MS, ...ends.filter(ms => ms > 0)))
      reading = false
      if (live && !unsupported.has(host)) timer = window.setTimeout(() => void read(), wait)
    }
    // Shown again: read at once, so a line doesn't linger past its end or wait out the pace.
    const onVisible = () => {
      if (document.hidden || !live) return
      window.clearTimeout(timer)
      void read()
    }
    document.addEventListener('visibilitychange', onVisible)
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [active, key, host, far, hiddenToo])
  return said.on === host ? said.lines : NO_LINES
}

const NO_LINES: ReadonlyMap<string, PetSaid> = new Map()

const sameLines = (a: ReadonlyMap<string, PetSaid>, b: ReadonlyMap<string, PetSaid>) =>
  a.size === b.size && [...a].every(([name, line]) => b.get(name)?.id === line.id)
