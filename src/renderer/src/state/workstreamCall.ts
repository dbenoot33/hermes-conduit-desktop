/**
 * A call kept with one of a bot's workstreams' chats, after the phone's
 * AppState.sendCallRequestToWorkstream: an explicit request goes into the
 * workstream's own session through its bot's plugin rather than as a chat
 * message or a job of its own. The plugin takes it as the answer to a
 * question it waits on, queues it behind an approval, interrupts running
 * work, or starts its next turn.
 */
import { t } from '../../../shared/i18n'
import { GatewayError, gateway } from '../gateway'
import { CALL_CONTEXT_MARKER, HANDLED } from './requestWords'
import { WORK, workPath, type WorkItem, type WorkSnapshot } from './work'

export interface WorkstreamSendResult {
  /** What to tell the live model (not UI copy). */
  message: string
  /** Whether the request went into the workstream's session. */
  passedOn: boolean
  /** A picture waiting on the call couldn't go in (only known when it went). */
  leftPicture?: boolean
  /** The words went alone, as the answer to its question: what the call sent with them for context stayed behind. */
  leftContext?: boolean
  /** Lines of that context its send had no room for: they wait for the call's next request. */
  leftLines?: string[]
}

export const WORKSTREAM_CALL_SENT =
  "Sent to this workstream, in its own session: if it was waiting on the user's answer to its question, this answers it; if it was waiting on an approval, this waits until the user answers that in its chat or on its card; if it was working, Hermes takes this as an interrupt and keeps its work so far; otherwise it starts on it now. Its reply shows in the workstream's chat and its bot's Work panel, not on this call, so don't guess it."
export const WORKSTREAM_CALL_UNKNOWN =
  "Hermes didn't answer whether this workstream got that, and it may have. Tell the user, and don't send it again unless they ask: its chat in the Work panel shows whether it went in."
export const WORKSTREAM_CALL_LEFT_PICTURE =
  "The screenshot or photo waiting in the chat didn't go with it: a workstream takes only words. Tell the user Hermes didn't see it with this request, and don't guess what it shows."
export const WORKSTREAM_CALL_REFUSED =
  "Hermes couldn't pass that to this workstream just now. Say so, and offer to try again."
export const WORKSTREAM_CALL_NO_WORDS = 'There were no words to pass on.'

/**
 * The workstream whose chat `chatId` is (a loaded work item in the bot's
 * work snapshot), or null for another chat or one only its session list
 * remembers (a resolved row not loaded): that falls back to the chat.
 */
export function workstreamForChat(
  snapshot: WorkSnapshot | null | undefined,
  chatId: string | null | undefined
): WorkItem | null {
  if (!chatId || !snapshot) return null
  return snapshot.items.find(item => item.kind === 'workstream' && item.sessionId === chatId) ?? null
}

/**
 * Whether a failed workstream send may have landed (a timeout or dropped
 * connection, or the plugin's own uncertain answer): then the model is told
 * it may have passed on and not to resend. A refusal that answered didn't.
 */
export function workstreamSendMayHaveLanded(error: unknown): boolean {
  const text = String((error as { message?: unknown } | null)?.message ?? error).toLowerCase()
  if (/not connected to (that )?hermes/i.test(text) || text.includes('gateway not connected')) return false
  if (error instanceof GatewayError) {
    if (error.reason === 'not_connected') return false
    if (error.code !== undefined) {
      if (error.code === 0 || error.code === 408 || error.code === 502 || error.code === 504) return true
      // The plugin answers 409 when Hermes couldn't confirm its own submit: it may already be queued there.
      if (error.code === 409 && /may already|may have/i.test(error.message)) return true
      return false
    }
  }
  return true
}

/** The most a workstream's send takes, as JSON: its plugin reads 16 KB. */
const WORKSTREAM_SEND_BYTES = 15_000

/**
 * `text` with the newest context lines a workstream's send has room for, and the ones left out. What the user said that
 * Hermes may never have got goes in first (the phone's AppState.fittedToWorkstream).
 */
export function fitWorkstreamSend(text: string): { text: string; left: string[] } {
  const size = (value: string) => new TextEncoder().encode(JSON.stringify(value)).length
  const at = text.indexOf(CALL_CONTEXT_MARKER)
  if (at < 0) return { text, left: [] }
  const words = text.slice(0, at)
  let room = WORKSTREAM_SEND_BYTES - size(words + CALL_CONTEXT_MARKER)
  const lines = text.slice(at + CALL_CONTEXT_MARKER.length).trim().split('\n')
  const kept = new Set<number>()
  for (const handled of [true, false]) {
    for (let index = lines.length - 1; index >= 0; index--) {
      if (lines[index]!.startsWith(HANDLED) !== handled) continue
      const cost = size(lines[index]!)
      if (cost > room) continue
      room -= cost
      kept.add(index)
    }
  }
  const sent = lines.filter((_, index) => kept.has(index))
  return {
    text: sent.length ? `${words}${CALL_CONTEXT_MARKER}${sent.join('\n')}\n` : words,
    left: lines.filter((line, index) => line && !kept.has(index))
  }
}

/** Sends `text` into the workstream `ref`, after the phone's workstreamCallSent/Unknown/LeftPicture answers. */
export async function sendWorkstreamRequest(
  profile: string | undefined,
  ref: string,
  text: string,
  leftPicture = false
): Promise<WorkstreamSendResult> {
  const fitted = fitWorkstreamSend(text)
  const words = fitted.text.trim()
  const leftLines = fitted.left.length ? { leftLines: fitted.left } : {}
  if (!words) return { message: WORKSTREAM_CALL_NO_WORDS, passedOn: false }
  try {
    await gateway.http('POST', workPath(`${WORK}/${encodeURIComponent(ref)}/send`, profile), { text: words }, 15_000)
  } catch (error) {
    if (workstreamSendMayHaveLanded(error)) {
      return {
        message: WORKSTREAM_CALL_UNKNOWN + (leftPicture ? ` ${WORKSTREAM_CALL_LEFT_PICTURE}` : ''),
        passedOn: true,
        ...leftLines,
        ...(leftPicture ? { leftPicture: true } : {})
      }
    }
    return { message: WORKSTREAM_CALL_REFUSED, passedOn: false }
  }
  return {
    message: WORKSTREAM_CALL_SENT + (leftPicture ? ` ${WORKSTREAM_CALL_LEFT_PICTURE}` : ''),
    passedOn: true,
    ...leftLines
  }
}

/** What a Classic or Local Live call says about a routed request (not UI copy for a model). */
export function workstreamSpokenLine(result: WorkstreamSendResult): string {
  const lines = [
    !result.passedOn
      ? t("This message didn't reach the agent. Retry to send it again.")
      : result.message.startsWith(WORKSTREAM_CALL_UNKNOWN)
        ? t('Hermes didn’t say whether that reached the workstream, and it may have. Check its chat in the Work panel before sending it again.')
        : t('Sent to this workstream; its reply will show in its chat in the Work panel, not here.')
  ]
  if (result.passedOn && result.leftPicture) lines.push(t('The picture didn’t go: a workstream takes only words.'))
  return lines.join(' ')
}

/** The tool-call answer for a workstream send, as the phone's workstreamResponse. */
export function workstreamToolResponse(result: WorkstreamSendResult): Record<string, string> {
  return { status: result.passedOn ? 'workstream' : 'not_sent', message: result.message }
}
