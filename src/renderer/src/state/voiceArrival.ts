/**
 * A voice message Hermes writes out when it arrives (hermes-conduit issue 5291): the recording goes up once, as the
 * file its chat keeps, and the plugin takes it from there. Hermes writes the words and sends the message itself, so
 * nothing waits on this computer, as with a voice note sent to a Telegram bot. The plugin's routes are
 * dashboard/api/voice_messages.py; a dashboard without them gets the message as before (useChat.ts send).
 */
import { GatewayError, type DashboardHttp } from '../gateway'
import type { BusyMode } from './busyMode'
import { dashboardProfilePath } from './dashboardProfile'
import { t } from '../../../shared/i18n'
import { parseVoiceMessage } from './voice'

export const VOICE_MESSAGES_CAPABILITY = 'voice-messages'
export const VOICE_MESSAGES_PATH = '/api/plugins/conduit_push/voice-messages'
/** How long Hermes may go without an answer before the message is given up on here. */
export const SILENT_MS = 3 * 60_000
/** How long one that is still being written is waited for in all. */
export const WRITING_MS = 30 * 60_000
/** How many times a hand-over nothing answered is made again: the id keeps it one message. */
export const HAND_OVER_TRIES = 4

export interface VoiceArrival {
  id: string
  sessionId: string
  /** The recording on Hermes' machine, and its reference in the prompt. */
  path: string
  ref: string
  seconds: number
  busy: BusyMode
  /** Where it was sent from, for the turn's line (turnSurface.ts). */
  surface: Record<string, unknown> | null
}

/** What became of one: `text` is what went into the chat, the words alone when a running reply took them. */
export interface VoiceArrived {
  text: string
  status: string
  admission: string | null
}

export interface ArrivalPorts {
  http: DashboardHttp
  profile?: string
  /** False once another dashboard is shown: this one can't be asked any more, and the message is Hermes' by then. */
  reachable: () => boolean
  wait?: (ms: number) => Promise<void>
  now?: () => number
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

/** The dashboard, its proxy or the network gave no word on the call, so it may have been taken. */
function unanswered(error: unknown): boolean {
  if (!(error instanceof GatewayError) || typeof error.code !== 'number') return true
  return error.code === 0 || error.code === 408 || error.code === 502 || error.code === 504
}

const mayHaveGone = () => new Error(t('Hermes couldn’t say whether it got your voice message. Check the chat before you send it again.'))

function outcomeOf(answer: unknown): VoiceArrived | 'writing' | 'failed' | 'unsure' {
  const a = (answer ?? {}) as Record<string, unknown>
  if (a.state === 'sent') return { text: typeof a.text === 'string' ? a.text : '', status: String(a.status ?? ''), admission: typeof a.admission_id === 'string' && a.admission_id ? a.admission_id : null }
  return a.state === 'writing' || a.state === 'failed' ? a.state : 'unsure'
}

/**
 * Hands the message over and waits for its words. Null when Hermes didn't send it, for the caller to send it as
 * before: this dashboard can't, or won't for now, or its turn was refused. `'left'`: Hermes has it, and this window
 * can't hear more. Throws when nobody can say whether it went.
 */
export async function sendOnArrival(message: VoiceArrival, ports: ArrivalPorts): Promise<VoiceArrived | 'left' | null> {
  const { http, profile, reachable, wait = sleep, now = Date.now } = ports
  const body = {
    id: message.id,
    session_id: message.sessionId,
    path: message.path,
    ref: message.ref,
    seconds: message.seconds,
    busy: message.busy,
    ...(message.surface ? { turn_surface: message.surface } : {})
  }
  let taken: unknown
  for (let attempt = 1; ; attempt++) {
    try {
      taken = await http('POST', dashboardProfilePath(VOICE_MESSAGES_PATH, profile), body)
      break
    } catch (e) {
      // A refusal after a try nothing answered says nothing about that try, which may have been taken.
      if (attempt === 1 && !unanswered(e)) return null
      if (!reachable() || attempt >= HAND_OVER_TRIES) throw mayHaveGone()
      await wait(attempt * 1000)
    }
  }
  const started = now()
  let heardFrom = started
  for (;;) {
    const outcome = outcomeOf(taken)
    if (outcome === 'failed') return null
    if (outcome === 'unsure') throw mayHaveGone()
    if (outcome !== 'writing') return outcome
    if (now() - started > WRITING_MS) throw mayHaveGone()
    await wait(now() - started < 60_000 ? 700 : 3000)
    if (!reachable()) return 'left'
    try {
      taken = await http('GET', dashboardProfilePath(`${VOICE_MESSAGES_PATH}/${encodeURIComponent(message.id)}`, profile))
      heardFrom = now()
    } catch (e) {
      if (!reachable()) return 'left'
      // Hermes restarted meanwhile: it no longer knows the message, which may have gone just before.
      if (e instanceof GatewayError && e.code === 404) throw mayHaveGone()
      if (now() - heardFrom > SILENT_MS) throw mayHaveGone()
    }
  }
}

/** The words in what went: a turn's whole message, or the words alone a running reply took. */
export function wordsOf(arrived: VoiceArrived): string {
  if (!tookWordsAlone(arrived)) {
    const from = arrived.text.indexOf('[Voice message, ')
    const parsed = from >= 0 ? parseVoiceMessage(arrived.text.slice(from)) : null
    if (parsed) return parsed.transcript
  }
  return arrived.text.trim()
}

/** A running reply took the words, without the recording. */
export const tookWordsAlone = (arrived: VoiceArrived): boolean => arrived.status === 'steered' || arrived.status === 'redirected'
