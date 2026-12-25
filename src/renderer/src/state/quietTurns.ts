/**
 * Replies the plugin sends no push for, so their notification here stays
 * quiet too (hermes-conduit: Notifications). The plugin decides as each reply
 * ends, on rules only the turn's own process knows: a reply that is only
 * [SILENT], a bot workstream's turn, a Bot Chat's answer to an update that
 * only says a workstream waits on the user, a room lead's routing pick, a
 * member's reply in a room that notifies only of its lead's, a script's or
 * Kanban worker's turn. It keeps the decision
 * (`/notifications/quiet-turns`, plugin 0.198.1+, quiet_turns.py) before
 * Hermes ends the turn, and a finished turn asks it before notifying.
 */
export const QUIET_TURNS_PATH = '/api/plugins/conduit_push/notifications/quiet-turns'
/** A decision not on hand yet (a slow disk, a hook still running) is asked for once more after this. */
export const QUIET_RETRY_MS = 1_500
/**
 * The decision's age (the host's own clock) is set against the turn's length (ours): both are durations, so
 * the two clocks' offset doesn't matter, only the start event's trip here. A turn queued right behind another
 * starts within moments of the last one's decision, so this stays well under a second.
 */
const CLOCK_SLACK_S = 0.5
/** A turn whose start this window never saw: a decision this recent is taken as its own. */
const UNSEEN_TURN_S = 30

type Http = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

export const quietTurnsPath = (ids: readonly string[], profile?: string | null) => {
  const query = ids.slice(0, 16).map(id => `session_id=${encodeURIComponent(id)}`)
  if (profile && profile !== 'default') query.push(`profile=${encodeURIComponent(profile)}`)
  return `${QUIET_TURNS_PATH}?${query.join('&')}`
}

interface QuietTurn {
  quiet: boolean
  ageS: number
  place?: string
  sessionId?: string
}

/**
 * The route's answer: whether the newest decision was quiet, how old it is, and where the chat lives (`place`,
 * plugin 0.211+: its scheduled job, the work a Bot Chat's answer is about, or its project, as the phone's push
 * says it) and its stored session; null when none was kept.
 */
export function parseQuietTurn(body: unknown): QuietTurn | null {
  const turn = body && typeof body === 'object' ? (body as { turn?: unknown }).turn : null
  if (!turn || typeof turn !== 'object') return null
  const { quiet, age_s: ageS, place, session_id: sessionId } = turn as { quiet?: unknown; age_s?: unknown; place?: unknown; session_id?: unknown }
  if (typeof quiet !== 'boolean' || typeof ageS !== 'number' || !Number.isFinite(ageS)) return null
  const where = typeof place === 'string' ? place.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
  return { quiet, ageS, ...(where ? { place: where } : {}), ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}) }
}

/**
 * A finished turn's decision: whether it stays quiet, the chat's place for its title ('' for none), and the chat the
 * plugin knows it by, with the profile that answered, for a chat this window never opened.
 */
export interface TurnDecision {
  quiet: boolean
  place: string
  chat?: { sessionId: string; profile?: string }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/**
 * Whether the plugin kept this chat's finished turn quiet. Only a decision made
 * since the turn started counts (`startedAt`, this computer's clock), so an
 * earlier turn's never stands in. Not on hand yet, it's asked for once more; an
 * older plugin, or one that can't say, lets the notification through.
 */
export async function keptQuiet(
  http: Http,
  ids: readonly string[],
  profiles: readonly (string | undefined)[],
  startedAt: number | null,
  now: () => number = Date.now,
  wait: (ms: number) => Promise<void> = sleep
): Promise<boolean> {
  return (await turnDecision(http, ids, profiles, startedAt, now, wait)).quiet
}

/** `keptQuiet`, with the place the plugin kept with the decision, for the notification's title. */
export async function turnDecision(
  http: Http,
  ids: readonly string[],
  profiles: readonly (string | undefined)[],
  startedAt: number | null,
  now: () => number = Date.now,
  wait: (ms: number) => Promise<void> = sleep
): Promise<TurnDecision> {
  if (!ids.length) return { quiet: false, place: '' }
  const names = profiles.length ? [...new Set(profiles)] : [undefined]
  const ask = async (): Promise<TurnDecision | null> => {
    const answers = await Promise.all(
      names.map(profile =>
        http('GET', quietTurnsPath(ids, profile)).then(
          body => ({ turn: parseQuietTurn(body), profile, refused: false }),
          () => ({ turn: null, profile, refused: true })
        )
      )
    )
    // Every profile refused (an older plugin): nothing to wait for.
    if (answers.every(a => a.refused)) return { quiet: false, place: '' }
    const since = startedAt === null ? UNSEEN_TURN_S : (now() - startedAt) / 1000 + CLOCK_SLACK_S
    const own = answers.flatMap(a => (a.turn && a.turn.ageS <= since ? [{ ...a.turn, profile: a.profile }] : []))
    if (!own.length) return null
    const named = own.find(turn => turn.sessionId)
    return {
      quiet: own.some(turn => turn.quiet),
      place: own.find(turn => turn.place)?.place ?? '',
      ...(named?.sessionId ? { chat: { sessionId: named.sessionId, ...(named.profile ? { profile: named.profile } : {}) } } : {})
    }
  }
  const first = await ask()
  if (first !== null) return first
  await wait(QUIET_RETRY_MS)
  return (await ask()) ?? { quiet: false, place: '' }
}
