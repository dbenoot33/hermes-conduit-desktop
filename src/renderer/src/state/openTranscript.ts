/**
 * A chat's open (hermes-conduit's map entry "A chat while it opens"). Two
 * things are asked of Hermes at once: the chat's session, without its
 * messages (`session.resume` with `omit_messages`), and its newest stored
 * page from the REST transcript. Either can be the slow one, so neither
 * waits for the other: the page draws as soon as it lands, and the chat
 * takes messages once both are in. Hermes' own Desktop and the phone open a
 * chat the same way. A resume carrying the messages reads the chat's whole
 * history first and holds the socket's other requests meanwhile, and its
 * rows leave the tool answers out, so the page was read after it anyway.
 *
 * The whole resume still runs where the page can't stand for the chat: the
 * page couldn't be read or came back empty for a chat that has rows, the
 * gateway doesn't know `omit_messages`, or a short chat's turn is running,
 * whose rows and reply so far have to be from one moment.
 */
import { gateway, GatewayError } from '../gateway'
import { noteChatLength } from './chatLength'
import { isResumeTooLong, LONG_CHAT_PAGE, newestPages, rowsSince, settleRunning, type NewestPages } from './longChat'
import type { HistoryRow } from './transcript'
import type { OlderAt } from './transcriptCache'
import { refusesUnknownParam } from './unknownParam'
import type { ResumeResult } from './useChat'

/** Hermes' "session no longer live; retry resume" and "session disconnect interrupt settling". */
const RESUME_UNSETTLED = [4007, 4009]
const RESUME_RETRY_MS = [400, 1_200]
/** The session authority's word for a chat it hasn't got (a 4001). It can be wrong for a moment, so it is asked once more (hermes-conduit 5227). */
const RESUME_NOT_FOUND = 'not_found'

/**
 * `session.resume`, asked again when Hermes says the chat's live session is
 * between two states (a socket that dropped mid-turn and came straight
 * back can land there): the refusal asks for exactly that. A chat the session
 * authority says it hasn't got is asked for once more, then the refusal stands.
 */
export async function resumeSettled(params: Record<string, unknown>): Promise<ResumeResult> {
  let missing = false
  for (const wait of RESUME_RETRY_MS) {
    try {
      return await gateway.rpc<ResumeResult>('session.resume', params)
    } catch (e) {
      if (!(e instanceof GatewayError)) throw e
      const notFound = e.reason === RESUME_NOT_FOUND
      if (notFound ? missing : !RESUME_UNSETTLED.includes(e.code as number)) throw e
      missing ||= notFound
      await new Promise(resolve => setTimeout(resolve, wait))
    }
  }
  return gateway.rpc<ResumeResult>('session.resume', params)
}

/** A chat's open: its resume, the rows it draws instead of the resume's own messages, and how far back those reach. */
export interface OpenTranscript {
  result: ResumeResult
  /** The newest stored rows, oldest first; null when the resume carried the chat's messages. */
  rows: HistoryRow[] | null
  /** Rows the chat has before the ones drawn, unread until the reader scrolls up. */
  older?: OlderAt
  /** Hermes refused the whole resume (4130), so the rows stand under a note saying why. */
  tooLong?: boolean
}

/**
 * The chats whose turn began or ended since this was called. A resume's
 * answer subscribes this window to the chat, and an open still waiting for
 * its page draws none of its events, so a turn's edge in between means what
 * the resume said is out of date.
 */
function turnEdges(): { heard: (liveId: string) => boolean; stop: () => void } {
  const moved = new Set<string>()
  const stop = window.conduit.onEvent(event => {
    if (event.session_id && (event.type === 'message.start' || event.type === 'message.complete')) moved.add(event.session_id)
  })
  return { heard: liveId => moved.has(liveId), stop }
}

/**
 * Opens a chat: its session and its newest page, side by side. `onPage` draws
 * the page while the session is still on its way; `ahead` is that page when a
 * read ahead is already bringing it (readAhead.ts).
 */
export async function openTranscript(
  params: Record<string, unknown>,
  storedId: string,
  profile: string | undefined,
  onPage?: (rows: HistoryRow[], older: OlderAt) => void,
  ahead?: Promise<NewestPages>
): Promise<OpenTranscript> {
  const http = (method: 'GET', path: string) => gateway.http(method, path)
  const compact = { ...params, omit_messages: true }
  const edges = turnEdges()
  try {
    // Asked first, so it goes ahead of what else opening the chat sends on the same socket.
    const resuming = resumeSettled(compact)
    const reading = (ahead ?? newestPages(http, storedId, profile)).then(
      ({ rows, more }) => {
        const page = { rows, older: { offset: rows.length, more } }
        // Hidden chats (a bot's workstream) are in no list that says how long they are.
        if (rows.length && !more) noteChatLength(storedId, rows.length, true)
        if (rows.length) onPage?.(rows, page.older)
        return page
      },
      () => null
    )
    let result: ResumeResult
    try {
      result = await resuming
    } catch (e) {
      if (!refusesUnknownParam(e, 'omit_messages')) throw e
      return await wholeOpen(params, storedId, null, () => reading)
    }
    // A gateway that doesn't know the flag sent the whole chat.
    if (result.messages?.length) return whole(result, storedId)
    const page = await reading
    const stored = result.stored_session_id ?? storedId
    if (!page?.rows.length) {
      // Nothing stored yet, and Hermes says so too.
      if (page && result.message_count === 0) return { result, rows: [] }
      const again = () => newestPages(http, stored, profile).then(({ rows, more }) => ({ rows, older: { offset: rows.length, more } }), () => null)
      return await wholeOpen(params, storedId, result, again)
    }
    if (!result.running && !edges.heard(result.session_id)) return { result, ...page }
    // Its turn and its rows have to be from one moment. A short chat's whole resume is; a long chat's pages are read
    // again with its turn, as they are now (longChat.ts).
    if (page.rows.length < LONG_CHAT_PAGE) {
      const now = await resumeSettled(params).catch(() => null)
      if (now) return whole(now, storedId)
    }
    return await settled(result, page, compact, stored, profile)
  } finally {
    edges.stop()
  }
}

type Page = { rows: HistoryRow[]; older: OlderAt }

/** A resume that carried the chat's messages. What it carried is the chat's length, for the next open. */
function whole(result: ResumeResult, storedId: string): OpenTranscript {
  noteChatLength(storedId, result.messages?.length, true)
  return { result, rows: null }
}

/**
 * The resume with the chat's messages. One too long for Hermes to send whole
 * (4130) keeps the compact one, which still takes messages, over the chat's
 * newest stored rows and under a note; without those rows the refusal
 * stands, since it says what to do.
 */
async function wholeOpen(
  params: Record<string, unknown>,
  storedId: string,
  compact: ResumeResult | null,
  read: () => Promise<Page | null>
): Promise<OpenTranscript> {
  try {
    return whole(await resumeSettled(params), storedId)
  } catch (e) {
    if (!compact || !isResumeTooLong(e)) throw e
    const page = await read()
    if (!page?.rows.length) throw e
    const profile = typeof params.profile === 'string' ? params.profile : undefined
    const open = compact.running
      ? await settled(compact, page, { ...params, omit_messages: true }, compact.stored_session_id ?? storedId, profile)
      : { result: compact, ...page }
    return { ...open, tooLong: true }
  }
}

/** A running chat's open, its turn and its rows read again after its pages (longChat.ts). */
async function settled(first: ResumeResult, page: Page, compact: Record<string, unknown>, stored: string, profile: string | undefined): Promise<OpenTranscript> {
  const now = await settleRunning(
    () => gateway.rpc<ResumeResult>('session.resume', compact),
    held => rowsSince((method, path) => gateway.http(method, path), held, stored, profile),
    first,
    page.rows
  )
  return { ...now, older: { ...page.older, offset: now.rows.length } }
}
