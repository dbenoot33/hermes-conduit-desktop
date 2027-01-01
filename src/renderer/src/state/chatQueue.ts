/**
 * A chat's queue on the gateway's own listener (the Webapp, Hermes 0.23's
 * session authority), after the phone's AuthorityQueue: every send joins
 * it, a send into a running turn waits there as `queued`, and a turn a
 * gateway restart cut off comes back `unknown` and holds every later
 * message until someone discards it. Hermes lists it as the chat's
 * `pending`, in `session.resume` and in the `session.info` it pushes on
 * every change; `hermes dashboard` keeps none.
 */
import { t } from '../../../shared/i18n'
import { GatewayError } from '../gateway'
import { withoutMentionNote } from './botMentions'
import { removeVoiceText, sentUserText } from './text'

export type QueueStatus = 'queued' | 'started' | 'unknown' | 'terminal'

export interface QueuedPrompt {
  /** Hermes' id for the admission, which the queue verbs name. */
  admissionId: string
  /** The `submission_id` the send went with. */
  inputId: string
  text: string
  status: QueueStatus
  /** The turn it ran as: a cut-off turn's discard names it. */
  generation?: number
  sequence: number
  /** `prompt.steer_queued` (Send now) is served for it. */
  canSendNow: boolean
  /** `prompt.replace_queued` (Edit) is served for it. */
  canEdit: boolean
  /** On its way into the running turn. */
  steering: boolean
  /**
   * The gateway's queue as the plugin reads it on `hermes dashboard` (liveWork.ts), which serves
   * none of the queue's verbs: the row shows, with nothing to do on it.
   */
  readOnly?: boolean
  /**
   * The gateway queued it, not a person: a standing goal's next turn, a background process's results, a plugin's or
   * bot's wake. Hermes says so (`automation`, or a `hidden` row, v0.23.6+); without it, `isAutomated` reads a goal's
   * continuation from its words.
   */
  automated?: boolean
  /**
   * Listed while no turn ran and nothing held the queue: Hermes lists every send as `queued` the instant it takes it,
   * then starts it, so a send into an idle chat is in one `session.info` as waiting. The dock gives such a row a moment
   * before drawing it (`STARTING_GRACE_MS`), so it doesn't flash above the composer on every send.
   */
  starting?: boolean
}

/** The words Hermes opens a standing goal's next turn with (hermes_cli/goals.py, CONTINUATION_PROMPT_TEMPLATE and its kin). */
export const GOAL_CONTINUATION_PREFIX = '[Continuing toward your standing goal'

export const isAutomated = (row: QueuedPrompt) => row.automated ?? row.text.startsWith(GOAL_CONTINUATION_PREFIX)

const STATUSES: QueueStatus[] = ['queued', 'started', 'unknown', 'terminal']
const int = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) ? value : undefined)

/**
 * The chat's queue from a snapshot's `pending`, oldest first; null when it has none (the dashboard's, or a `session.info`
 * about something else). `snapshot` is the rest of it (`running`, `queue_held`): a snapshot that says no turn runs and
 * the queue isn't held marks its waiting rows `starting`, unless a row ahead has started or was cut off (as the phone's
 * AuthorityQueue).
 */
export function queueFrom(value: unknown, snapshot?: { running?: unknown; queue_held?: unknown }): QueuedPrompt[] | null {
  if (!Array.isArray(value)) return null
  const rows: QueuedPrompt[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const admissionId = typeof row.admission_id === 'string' ? row.admission_id : ''
    const status = STATUSES.find(s => s === row.status)
    if (!admissionId || !status) continue
    const controls = Array.isArray(row.controls) ? row.controls : []
    rows.push({
      admissionId,
      inputId: typeof row.input_id === 'string' ? row.input_id : '',
      text: typeof row.text === 'string' ? row.text : '',
      status,
      generation: int(row.execution_generation),
      sequence: int(row.sequence) ?? 0,
      canSendNow: controls.includes('steer'),
      canEdit: controls.includes('replace'),
      steering: row.steering === true,
      // Hermes' own word wins, false included; the goal's prefix only speaks for a Hermes that says nothing.
      ...(row.display_kind === 'hidden' ? { automated: true } : typeof row.automation === 'boolean' ? { automated: row.automation } : {})
    })
  }
  // Only a Hermes that says no turn runs: one that says nothing keeps every row drawn at once, as before.
  const starts = snapshot?.running === false && !snapshot.queue_held && !rows.some(row => row.status === 'unknown' || row.status === 'started')
  if (starts) for (const row of rows) if (row.status === 'queued') row.starting = true
  return rows.sort((a, b) => a.sequence - b.sequence)
}

/** How long a `starting` row waits before the dock draws it: past this, it's waiting for real (a restart's queue). */
export const STARTING_GRACE_MS = 1000

/** The rows the dock draws: a `starting` row only once it has stood its moment (`settled`, by admission id). */
export const shownQueue = (rows: QueuedPrompt[], settled: ReadonlySet<string>) => rows.filter(row => !row.starting || settled.has(row.admissionId))

/** Messages waiting their turn. */
export const waitingRows = (rows: QueuedPrompt[]) => rows.filter(row => row.status === 'queued' && !row.steering)
/** Turns a restart cut off. */
export const lostRows = (rows: QueuedPrompt[]) => rows.filter(row => row.status === 'unknown')

/**
 * The queue as the dock draws it, after the phone's QueuedPromptGroup: in line order, a run of automated rows with the
 * same words folds into one entry with its count, every row kept in it and in its place. The user's own rows never
 * fold, even when they repeat.
 */
export function groupQueue(rows: QueuedPrompt[]): QueuedPrompt[][] {
  const groups: QueuedPrompt[][] = []
  for (const row of rows) {
    const last = groups[groups.length - 1]?.at(-1)
    if (last && isAutomated(row) && isAutomated(last) && last.text === row.text) groups[groups.length - 1].push(row)
    else groups.push([row])
  }
  return groups
}

/** How the dock's one line counts the waiting messages: all of them, or the user's and the gateway's apart. */
export function queueCounts(rows: QueuedPrompt[]): string {
  const automated = rows.filter(isAutomated).length
  const yours = rows.length - automated
  if (!automated) return String(rows.length)
  if (!yours) return t('Automated: {count}', { count: String(automated) })
  return t('Yours: {yours} · Automated: {automated}', { yours: String(yours), automated: String(automated) })
}

/** A waiting message's words as the dock shows them and Edit opens them: without the bot-mention note, or what a live call added for Hermes. */
export const queuedWords = (row: Pick<QueuedPrompt, 'text'>) => removeVoiceText(withoutMentionNote(row.text))

/** The words a cut-off turn's Resend sends again: the typed text, without its `@file:` lines and pictures. A call's request keeps what it carries for Hermes. */
export const resendWords = (text: string) => sentUserText(text).text.trim()

/** A refusal that says the row isn't waiting any more. */
export function refusalMeansSettled(error: unknown): boolean {
  if (!(error instanceof GatewayError)) return false
  return ['not_found', 'stale_generation', 'admission_terminal'].includes(error.reason ?? error.message)
}

/** What became of the message when Hermes refused a queue action, never a bare refusal token. */
export function queueRefusal(error: unknown): string {
  if (!(error instanceof GatewayError)) return t('Hermes couldn’t be reached. Check the queue before you try again.')
  switch (error.reason ?? error.message) {
    case 'steer_unavailable':
      return t('Hermes can’t take it into this reply yet. It stays queued.')
    case 'admission_started':
      return t('Hermes already started on it.')
    case 'session_idle':
      return t('No reply is running to send it into. It runs next.')
    case 'not_found':
    case 'stale_generation':
    case 'admission_terminal':
      return t('That message isn’t waiting any more.')
    default:
      return error.message
  }
}
