import {
  CALL_TAKEOVER_WAIT_MS,
  TAKEOVER_MAX_IDS,
  TAKEOVER_PATH,
  isSessionNotOwned,
  owner,
  refusalDetails,
  runTakeover,
  takesOverAutomatically,
  takingOverMessage
} from './chatTakeover'
import { noteChatSession } from './expiredQuestions'
import { connectionFrom, connectionOwner, type ConnectionCard } from './connections'
import { asksForResume, chatGoneLine, isRuntimeGone } from './runtimeGone'
import { noteChatGone } from './needsYou'
import { WAITING_CHANGED } from './lockAnswer'
import { gateway, GatewayError, pinnedHttp, pinnedRpc } from '../gateway'
import { isFallbackStatus, readFallbackRoute } from './fallbackRoute'
import { approvalsOff, noteApprovalModeSaved, onApprovalModeSaved, readApprovalMode, readAuthorityApprovalMode, type ApprovalMode } from './approvalMode'
import { updateConfig, withValue } from './profileConfig'
import { SAVE_AFTER_MS, forgetSavedTranscript, saveTranscript, savedTranscript } from './savedTranscripts'
import { forgetOlderPages, keepTranscript, keptOlderAt, keptTranscript, keyOf, settled, standIn, type OlderAt } from './transcriptCache'
import { addChatNote, chatNotes, forgetChatNote, placeChatNotes, rememberChatNotes, withChatNotes, withoutChatNote, withoutResetReceipts } from './chatNotes'
import { TranscriptStore } from './transcriptStore'
import { ChatCheck } from './chatCheck'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { contextBaselinePath, contextFromUsage, parseBreakdown, type ContextWindow } from './context'
import { applyPromptCache, promptCacheReading } from './promptCache'
import { parsePlan } from './plan'
import {
  addNotice,
  addOutput,
  addPendingUser,
  retextPendingUser,
  applyEvent,
  coalesceDeltas,
  STREAMING_DELTAS,
  dropHeld,
  holdSent,
  releaseHeld,
  joinBatched,
  startQueuedWords,
  reholdEdited,
  attachBoards,
  withKeptDetails,
  withKeptRows,
  emptyTranscript,
  failPendingUser,
  withdrawPendingUser,
  openConnection,
  showConnection,
  fromHistory,
  startsElsewhere,
  planFromRows,
  missingToolIds,
  toolArgs,
  toolAnswers,
  toolNames,
  applyingReaction,
  inflightRemainder,
  olderPagesOf,
  prependOlder,
  reactionTarget,
  reactionsFrom,
  setReactions,
  type Reaction,
  type HistoryRow,
  type TranscriptItem,
  type TranscriptState,
  type UserItem,
  sideAgentAnswer
} from './transcript'
import type { GatewayEventMessage } from '../../../shared/ipc'
import { promptText, releaseHeldImages, titlePreview, uploadAttachments, type StagedAttachment, type UploadOutcome } from './attachments'
import { voicePromptText, type SendExtras } from './voice'
import { VOICE_MESSAGES_CAPABILITY, sendOnArrival, tookWordsAlone, wordsOf } from './voiceArrival'
import { removeVoiceText, type Attachment } from './text'
import { mcpReloadFailure, reloadAsked, reloadMcp, reloadSkills } from './reload'
import { rewindChat, undoChat, undoCount, undoTarget } from './undo'
import { catalogChanged } from './useCommands'
import { applyQueuePlan } from './queueSlash'
import { composerSlash, helpText, parseSlashCommand, parseSlashResult, wantsDispatch, type SlashCommand, type SlashResult } from './slash'
import { t } from '../../../shared/i18n'
import { lostRows, queueFrom, refusalMeansSettled, resendWords, type QueuedPrompt } from './chatQueue'
import { forwardedRow, type LiveWork } from './liveWork'
import { discardTurnSurface, pluginServes, reportTurnSurface, stillShown, turnSurfaceNotSent, turnSurfaceSent, turnSurfaceToHandOver, type TurnSend } from './turnSurface'
import { readsRepliesAloud } from './readAloud'
import { dashboardProfilePath } from './dashboardProfile'
import { REPLACED_PATH, tellReplacedChat } from './newChatReset'
import { authorityModelPick, moveChat } from './chatActions'
import { beginCompressing, compactionEdge, compressChat, compressionAlreadyRunning, compressionNote, hermesCompressed, hermesCompressedSession, hermesCompressing, isCompressing, useCompressing } from './compress'
import { isMissingMethod } from './missingMethod'
import { nextBeat } from './motionBeat'
import { LONG_CHAT_PAGE, LONG_CHAT_PAGES, mergedOlderAt, newestPageItems, olderRows, rowsStandIn } from './longChat'
import { openTranscript, resumeSettled } from './openTranscript'
import { pageOnItsWay } from './readAhead'
import { knownChatLength } from './chatLength'
import { noteChatOpening } from './chatOpens'
import { profileBusyMode, sendIntoRunningTurn } from './busyMode'
import { interruptibleAdmission, turnControl } from './turnControl'
import { refusesUnknownParam } from './unknownParam'
import {
  CATCH_UP_FOCUS_MS,
  CATCH_UP_RELOAD_MS,
  CATCH_UP_SETTLE_MS,
  catchUpStep,
  drawFromElsewhere,
  ELSEWHERE_READS_MS,
  messageStartingTurn,
  newestRowId,
  readOver,
  readUntilAnswered,
  rowsForElsewhere,
  tipOf
} from './chatCatchUp'

type Action =
  | { type: 'reset'; state: TranscriptState }
  | { type: 'boards'; answers: Map<string, string>; args: Map<string, string>; names: Map<string, string> }
  | { type: 'event'; event: { type: string; payload?: unknown } }
  | { type: 'pending'; text: string; attachments?: Attachment[]; key?: string }
  /** A pending message's words, known now: a voice message's transcript. */
  | { type: 'retext'; key: string; text: string; attachments?: Attachment[] }
  /** The queue took a send behind the running turn, or a dock action settled one. */
  | { type: 'held'; key: string; admission: string }
  | { type: 'liveIdle' }
  | { type: 'queueRead'; rows: { admission: string; sequence: number }[] }
  | { type: 'queuedStarted'; admission: string; text: string }
  | { type: 'released' | 'dropped' | 'started'; admission: string }
  | { type: 'batched'; rows: QueuedPrompt[] }
  | { type: 'edited'; admission: string; edited: string; text: string }
  | { type: 'failed'; error: string; key?: string }
  | { type: 'withdrawn'; key?: string }
  /** A send the running turn took by the busy mode: a steer joins the reply, a redirect turns the reply to it. */
  | { type: 'corrected'; key: string; steer: boolean }
  /** A reply's reactions, painted at once and then as Hermes saved them. */
  | { type: 'reactions'; key: string; reactions: Reaction[]; rowId?: number }
  /** The stored page before the chat's rows, drawn above them. */
  | { type: 'older'; items: TranscriptItem[] }
  | { type: 'output'; command?: string; text: string; format: 'plain' | 'markdown' }
  | { type: 'notice'; text: string; tone?: 'error' | 'info' }
  /** Another app's message, read from the stored rows, where the turn it began starts (chatCatchUp.ts). */
  | { type: 'fromElsewhere'; item: UserItem; tip: number | null }

/** A Hermes predating `cwd_explicit` refuses the unknown key on `session.create`. */
export const refusesCwdExplicit = (error: unknown): boolean => refusesUnknownParam(error, 'cwd_explicit')

/**
 * `session.create`, resent once without `cwd_explicit` to a Hermes that
 * predates the key and refuses it at admission (it always honored a client's
 * `cwd`). A new chat and a branch both go through here (desktop#1350).
 */
export async function sessionCreate<T>(rpc: (method: string, params: Record<string, unknown>) => Promise<T>, params: Record<string, unknown>): Promise<T> {
  try {
    return await rpc('session.create', params)
  } catch (e) {
    if (!params.cwd_explicit || !refusesCwdExplicit(e)) throw e
    const { cwd_explicit: _, ...older } = params
    return rpc('session.create', older)
  }
}

/** The boards and tool details a chat's history showed: session.resume leaves the tool answers out, its REST transcript has them. */
const NO_IDS: ReadonlySet<string> = new Set()

async function loadBoards(
  state: TranscriptState,
  storedId: string,
  profile: string | undefined,
  current: () => boolean,
  dispatch: (action: Action) => void,
  skip: ReadonlySet<string>,
  remember: (ids: string[]) => void
) {
  const missing = missingToolIds(state, skip)
  if (!missing.length) return
  const path = `/api/sessions/${encodeURIComponent(storedId)}/messages?order=latest&limit=500&inline_images=false${profile && profile !== 'default' ? `&profile=${encodeURIComponent(profile)}` : ''}`
  try {
    const page = await gateway.http('GET', path)
    const answers = toolAnswers(page)
    if (!current()) return
    if (answers.size) dispatch({ type: 'boards', answers, args: toolArgs(page), names: toolNames(page) })
    // Only a row the page had no answer for is unrecoverable: it is not read again on every
    // reopen (issue 464). One the page did answer stays eligible for a later kept-copy read.
    // A failed request is not remembered, so the next open retries.
    remember(missing.filter(id => !answers.has(id)))
  } catch {
    // The rows stay as steps.
  }
}

/** The transcript a resume draws: its rows, or a chat opened on its newest stored rows with their tool details. */
function resumedTranscript(result: ResumeResult, rows: HistoryRow[] | null, tooLong = false): TranscriptState {
  const items = rows ? newestPageItems(rows, tooLong) : fromHistory(result.messages ?? [])
  const state: TranscriptState = {
    items,
    running: result.running === true,
    // A running chat joined partway still has a turn boundary: its resumed rows.
    turnFrom: result.running === true ? items.length : undefined,
    plan: planFromRows(rows ?? result.messages ?? []) ?? parsePlan(result.todo_state)
  }
  return rows ? attachBoards(state, toolAnswers({ messages: rows }), toolArgs({ messages: rows }), toolNames({ messages: rows })) : state
}

/** Whether an action draws one of the chat's own notes: a command's output, or a side agent's answer. */
function makesNote(action: Action): boolean {
  return action.type === 'output' || (action.type === 'event' && (action.event.type === 'btw.complete' || action.event.type === 'background.complete'))
}

function reducer(state: TranscriptState, action: Action): TranscriptState {
  switch (action.type) {
    case 'reset':
      return withKeptRows(action.state, state)
    case 'fromElsewhere': {
      const next = drawFromElsewhere(state, action.item, action.tip)
      // Drawn already (by its stored row, or as the message this window sent a moment before): the last
      // rows are the running turn's own (transcript.ts turnElsewhere).
      if (typeof next === 'string') return next === 'shown' && state.turnElsewhere ? { ...state, turnElsewhere: undefined } : state
      return next
    }
    case 'boards':
      return attachBoards(state, action.answers, action.args, action.names)
    case 'event':
      return applyEvent(state, action.event)
    case 'pending':
      return addPendingUser(state, action.text, action.attachments, action.key)
    case 'retext':
      return retextPendingUser(state, action.key, action.text, action.attachments)
    case 'held':
      return holdSent(state, action.key, action.admission)
    case 'released':
      // Only Send now releases a message this way: it steers the running turn.
      return releaseHeld(state, action.admission, true)
    case 'started':
      // A live-work read names its turn as running there (liveWork.ts); the unnamed start still to come is its own.
      return state.held?.some(h => h.admission === action.admission)
        ? { ...releaseHeld(state, action.admission), readStarted: [...(state.readStarted ?? []).slice(-7), action.admission] }
        : state
    case 'queuedStarted': {
      // A read names the turn of a queued message this transcript doesn't hold: its words come in.
      const next = startQueuedWords(state, action.admission, action.text)
      if (next === state) return state
      // Its unnamed start already came and no held send took it (hermes-conduit 3420).
      if (state.otherStarts?.includes(action.admission)) return { ...next, otherStarts: state.otherStarts.filter(a => a !== action.admission) }
      return { ...next, readStarted: [...(state.readStarted ?? []).slice(-7), action.admission] }
    }
    case 'queueRead':
      return { ...state, ahead: action.rows }
    case 'batched':
      return joinBatched(state, action.rows)
    case 'liveIdle':
      // No turn runs there: no unnamed start is still to come.
      return state.readStarted || state.otherStarts ? { ...state, readStarted: undefined, otherStarts: undefined } : state
    case 'dropped':
      return dropHeld(state, action.admission)
    case 'edited':
      return reholdEdited(state, action.admission, action.edited, action.text)
    case 'failed':
      return failPendingUser(state, action.error, action.key)
    case 'withdrawn':
      return withdrawPendingUser(state, action.key)
    case 'corrected':
      return {
        ...state,
        items: state.items.map(item =>
          item.kind === 'user' && item.key === action.key ? { ...item, pending: false, ...(action.steer ? { steer: true as const } : {}) } : item
        )
      }
    case 'output':
      return addOutput(state, action)
    case 'notice':
      return addNotice(state, action.text, action.tone)
    case 'reactions':
      return setReactions(state, action.key, action.reactions, action.rowId)
    case 'older':
      return prependOlder(state, action.items)
  }
}

/** A running turn's reply so far, drawn as streaming: only the part the stored rows don't already say. */
function withInflight(state: TranscriptState, result: { running?: boolean | null; inflight?: { assistant?: string } | null }): TranscriptState {
  if (!result.running || !result.inflight?.assistant) return state
  const text = inflightRemainder(state, result.inflight.assistant)
  return text ? applyEvent(state, { type: 'message.delta', payload: { text } }) : state
}

/** What `session.resume` answers. */
export interface ResumeResult {
  session_id: string
  stored_session_id?: string | null
  messages?: HistoryRow[]
  /** The rows stored for the chat, which a resume without its messages still counts. */
  message_count?: number
  running?: boolean | null
  inflight?: { assistant?: string; streaming?: boolean } | null
  info?: ChatInfo
  /** The agent's plan (Hermes 0.21+), for a chat whose last plan is older than the loaded page. */
  todo_state?: unknown
  /** A connection card still waiting on the user: reopening the chat brings it back. */
  pending_connection?: unknown
  /** The chat's queue, on the Webapp's listener. */
  pending?: unknown
  /** The queue a Stop held: its rows wait for the user, not for a turn (`queueFrom`). */
  queue_held?: unknown
}

/** An open connection card the resume brought back. */
function withPendingConnection(state: TranscriptState, result: ResumeResult): TranscriptState {
  const card = result.pending_connection ? connectionFrom(result.pending_connection, result.session_id) : null
  return card ? showConnection(state, card) : state
}

interface CreateResult {
  session_id: string
  stored_session_id?: string
  info?: ResumeResult['info']
}

/** The parts of Hermes' session info the window shows. */
interface ChatInfo {
  title?: string
  model?: string
  provider?: string
  cwd?: string
  profile_name?: string | null
  reasoning_effort?: string
  fast?: boolean
  service_tier?: string
  yolo?: boolean
  approval_mode?: string
}

export interface OpenChat {
  /** The stored id (the chat list's), once there is one. */
  storedId: string | null
  /** The live id the gateway's events carry. */
  liveId: string | null
  /**
   * The profile the live session was opened in. For one render after a pick
   * the pane still holds the last chat's ids under the new pick's profile, so
   * whatever is kept by live id goes by this, never by the pick.
   */
  profile?: string
  title?: string
  model?: string
  provider?: string
  cwd?: string
  /** Hermes' effort word: "none" is off, empty the model's own default. */
  reasoning?: string
  speed?: 'normal' | 'fast' | 'ultrafast'
  yolo?: boolean
  /**
   * The profile's approval mode (`approvals.mode`): off holds YOLO on for every chat in it,
   * whatever `yolo` says (yoloOn, approvalMode.ts). From the session's info, else the profile's config.
   */
  approvalMode?: string
  /** How full the context window is, once Hermes says; a new chat's baseline before its first message. */
  context?: ContextWindow
  /**
   * The session's usage reading as the backend streams it (`session.info`, `session.usage`,
   * `message.complete`): what the kit's `host.state.focusedUsage` hands a plugin.
   */
  usage?: unknown
  /** Until when the prompt cache is warm (epoch seconds, 0 cold); unset while unknown (promptCache.ts). */
  cacheWarmUntil?: number
}

/** The chat's settings from a session info Hermes sent (resume, create, `session.info`, a `config.set`). */
export function chatSettings(info: ChatInfo | null | undefined): Partial<OpenChat> {
  if (!info) return {}
  const out: Partial<OpenChat> = {}
  if (typeof info.model === 'string' && info.model) out.model = info.model
  if (typeof info.provider === 'string' && info.provider) out.provider = info.provider
  if (typeof info.cwd === 'string' && info.cwd) out.cwd = info.cwd
  if (typeof info.reasoning_effort === 'string') out.reasoning = info.reasoning_effort
  if (typeof info.fast === 'boolean') out.speed = !info.fast ? 'normal' : (info.service_tier ?? '').toLowerCase() === 'ultrafast' ? 'ultrafast' : 'fast'
  if (typeof info.yolo === 'boolean') out.yolo = info.yolo
  if (typeof info.approval_mode === 'string' && info.approval_mode) out.approvalMode = info.approval_mode
  return out
}

/** What a model pick got from Hermes. */
export type ModelSwitch = { kind: 'switched'; deferred: boolean } | { kind: 'confirm'; message: string } | { kind: 'failed'; message: string }

const uuid = () => crypto.randomUUID()

/**
 * What a slash command leaves for the window: a new chat, words for the
 * composer, or the stored id of the chat it had to start.
 */
export type CommandOutcome =
  | { kind: 'new' }
  | { kind: 'prefill'; text: string; created: string | null }
  | { kind: 'done'; created: string | null }
  /** Never ran: the chat it was typed in didn't open, or was left while it opened. Its words go back to the composer. */
  | { kind: 'unsent' }
  /** `/model` alone: the Model panel. */
  | { kind: 'model'; created: string | null }
  /** `/restart`: Restart Gateway, asked first (hermes-conduit issue 4292). Hermes' slash.exec refuses it for app chats. */
  | { kind: 'restart' }

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** The usage reading a session's info, or an event's payload, carries, when it has one. */
const usageOf = (frame: unknown): { usage?: unknown } => {
  const usage = (frame as { usage?: unknown } | null | undefined)?.usage
  return usage && typeof usage === 'object' ? { usage } : {}
}

/**
 * One open chat: resumes it, folds its live events into the transcript,
 * sends and stops. `storedId` null is a new chat, created on the first send.
 */
/**
 * `botChat`: a new chat is the bot's one Bot Chat, made hidden and titled "Bot Chat" as the phone makes it.
 * `folder`: where a new chat works, a project's folder (the phone's New Chat in a project).
 */
/** A new chat's session came back after another chat opened (the phone's "A new chat that something waits on"). */
class ChatMovedOn extends Error {}

/** The longest a delta waits when no beat comes (a hidden window). */
const DELTA_FLUSH_MS = 100

/** How long a chat with nothing saved waits for the connection before it says there is none. */
const NOTHING_SAVED_MS = 1500

/** A departed chat, a private profile or a board worker must not return on the next offline open. */
function copyWithdrawn(e: unknown): boolean {
  if (isRuntimeGone(e)) return true
  if (!(e instanceof GatewayError)) return false
  return e.code === 401 || e.code === 403 || e.code === 4132 || e.code === 4064 ||
    e.reason === 'permission_denied' || e.reason === 'not_found' || e.reason === 'profile_mismatch'
}

/** Whether Hermes refused the open rather than failing to read the transcript. */
function refusedByHermes(e: unknown): boolean {
  if (copyWithdrawn(e)) return true
  if (!(e instanceof GatewayError)) return false
  // A reason can be a refusal even on a server error. Only a known failure of
  // the read itself lets a copy stand (classic resume 5000, session authority 5001).
  if (e.code === 5000 || e.code === 5001) return !!e.reason && e.reason !== 'storage_unavailable'
  return e.code !== undefined && !(e.code >= 500 && e.code < 600)
}
/** Whether a read that failed may work the next time. A refusal won't, and nothing the chat says would help. */
const mayWorkLater = (e: unknown) => !refusedByHermes(e) || (e instanceof GatewayError && (e.code === 408 || e.code === 429))

/** `host`: the dashboard this window shows, which keeps its own transcripts. */
/** `title`: a new chat's title from a `conduit://new` link, given to Hermes as the chat is made. */
/** How long a failed approval mode read waits before its one retry. */
const APPROVAL_MODE_RETRY_MS = 2000

export function useChat(storedId: string | null, profile: string | undefined, sessionAuthority: boolean, connected: boolean, botChat = false, folder?: string, host = '', draft?: number, title?: string, draftOpen?: (draft: number) => boolean, draftProfile?: string) {
  const newChatTitle = useRef(title)
  newChatTitle.current = title
  // A chat this window opens on, kept from before (a dashboard switch remounts it), draws on the first frame.
  // Held outside React state, so only what reads it runs as a reply streams (transcriptStore.ts).
  const [transcriptStore] = useState(() => new TranscriptStore((storedId ? keptTranscript(storedId, profile, host) : null) ?? emptyTranscript))
  /** The open chat's notes are kept under this (chatNotes.ts): its dashboard, profile and stored id. */
  const notesKey = useRef<string | null>(null)
  const dispatchNow = useCallback(
    (action: Action) => {
      const next = reducer(transcriptStore.get(), action)
      transcriptStore.set(next)
      // Hermes never stores a note: it's kept for the chat, so a re-read or an open draws it again (issue 3394).
      if (notesKey.current && makesNote(action)) rememberChatNotes(notesKey.current, next)
    },
    [transcriptStore]
  )
  /** The transcript as it is now, for a callback or a cleanup. */
  const [transcriptRef] = useState(() => ({ get current() { return transcriptStore.get() } }))
  /**
   * A reply's deltas wait for the next beat (motionBeat.ts) and go as one
   * (coalesceDeltas), so a fast stream changes the transcript in the frames the
   * orbs beside it draw in rather than per chunk (desktop#197). Anything else this hook does goes after them.
   */
  const deltas = useRef<GatewayEventMessage[]>([])
  const frame = useRef<{ off: () => void; timer: ReturnType<typeof setTimeout> } | null>(null)
  const cancelFrame = () => {
    if (!frame.current) return
    frame.current.off()
    clearTimeout(frame.current.timer)
    frame.current = null
  }
  const flushDeltas = useCallback(() => {
    cancelFrame()
    const events = deltas.current
    if (!events.length) return
    deltas.current = []
    // A chat switched since: its deltas aren't this transcript's.
    for (const event of coalesceDeltas(events)) if (event.session_id === liveId.current) dispatchNow({ type: 'event', event })
  }, [dispatchNow])
  const dispatch = useCallback(
    (action: Action) => {
      flushDeltas()
      dispatchNow(action)
    },
    [flushDeltas, dispatchNow]
  )
  useEffect(() => () => cancelFrame(), [])
  const [chat, setChat] = useState<OpenChat>({ storedId, liveId: null })
  // Wherever a resume or a new chat lands the live session (an open, a re-read, a reaped runtime's resume, a first
  // send), a question dismissed beside another chat finds its card by it (expiredQuestions).
  useEffect(() => noteChatSession(chat.storedId, chat.liveId), [chat.storedId, chat.liveId])
  const [loading, setLoading] = useState(false)
  /** What the reads of the chat say while they run or once one failed (chatCheck.ts). */
  const [check] = useState(() => new ChatCheck())
  useEffect(() => () => check.reset(), [check])
  /** The chat, profile and connection the open effect last ran for (chatOpening). */
  const openedFor = useRef<string | null>(null)
  /** The chat whose rows the transcript holds: the open effect swaps them, a render after another one is picked. */
  const rowsKey = `${storedId ?? ''}\n${profile ?? ''}\n${host}`
  const rowsFor = useRef(rowsKey)
  /** Failed opens being read again (reloadHistory with no live id): a jump waits for them (desktop#520). */
  const [reopening, setReopening] = useState(0)
  const [error, setError] = useState<string | null>(null)
  /** The open ended in Hermes' answer that the chat isn't there (its runtime and row are gone). */
  const [chatGone, setChatGone] = useState(false)
  const liveId = useRef<string | null>(null)
  // A pending bubble can either be waiting for its submit receipt or, after
  // acceptance, for a message.start the disconnected socket may never see.
  const submitting = useRef(new Set<string>())
  /** Tool ids a completed history read could not settle, kept per chat for this window. */
  const readFailed = useRef(new Map<string, Set<string>>())
  const skippedIds = (key: string) => readFailed.current.get(key) ?? NO_IDS
  const rememberRead = (key: string, ids: string[]) => {
    const set = readFailed.current.get(key) ?? new Set<string>()
    for (const id of ids) set.add(id)
    readFailed.current.set(key, set)
  }
  const request = useRef(0)
  /** Model and run settings chosen for a new draft chat before `session.create` runs. */
  const draftOverrides = useRef<Pick<OpenChat, 'model' | 'provider' | 'reasoning' | 'speed' | 'yolo'>>({})
  /**
   * The new chat's `session.create` while it's out. A model or run setting
   * picked meanwhile waits for it, then goes to the session it made: the
   * create already took the picks as they stood when it left (desktop#431).
   */
  const creating = useRef<Promise<unknown> | null>(null)
  /** False when the chat left the screen while its create was out: the pick was for a chat that's gone. */
  const createSettled = useCallback(async (): Promise<boolean> => {
    const run = creating.current
    if (!run) return true
    return run.then(
      () => true,
      e => !(e instanceof ChatMovedOn)
    )
  }, [])
  /** A chat this hook just created: selecting it in the list mustn't resume it over its first turn. */
  const created = useRef<string | null>(null)
  /** The open chat's resume while it runs (settles, never rejects): a send or command waits for it (desktop#298). */
  const openingChat = useRef<Promise<void> | null>(null)
  /** The chat whose transcript the store holds, so a switch while offline doesn't show the last chat's rows (desktop#283). */
  const drawn = useRef<string | null>(rowsKey)
  /** The chat a dropped connection left on screen: its rows stay drawn while the resume after the drop runs. */
  const dropped = useRef<string | null>(null)
  /** The newest stored row the transcript accounts for, and whether a turn followed live wrote since (chatCatchUp.ts). */
  const drawnTip = useRef<number | null>(null)
  const followedLive = useRef(false)
  const reloadedAt = useRef(0)
  const catchingUp = useRef(false)
  /** A replay gap that landed while the chat was busy: it is read again once it isn't. */
  const gapPending = useRef(false)
  /** A read of the whole chat that failed: its newest row alone can't say it's current, so the next check reads it whole. */
  const readOwed = useRef(false)
  /** The read for the message of a turn another app started (chatCatchUp.ts); a newer one replaces it. */
  const elsewhereRead = useRef(0)
  const readFromElsewhere = useRef(() => {})
  const chatRef = useRef(chat)
  chatRef.current = chat
  notesKey.current = chat.storedId ? keyOf(chat.storedId, profile, host) : null
  /** Counts the chats this pane has shown: a command's note that comes after the chat was left is kept for it, not drawn here. */
  const shownChat = useRef(0)
  /** The chats (transcriptCache keys) whose live sessions ran a /btw or /background here, so an answer that comes after leaving is kept. */
  const sideAgents = useRef(new Map<string, string>())
  /** The new chat last opened (profile, host, connection), so a folder change alone keeps its picks. */
  const openedDraft = useRef<string | null>(null)
  /** A New Chat's picks while another shows (its tab, desktop#656's review): back in it, they're there again. */
  const keptDrafts = useRef(new Map<string, Pick<OpenChat, 'model' | 'provider' | 'reasoning' | 'speed' | 'yolo'>>())
  /** True only for a connected, unsaved new chat (never while an existing chat is still resuming). */
  const isDraft = useCallback(() => connected && !liveId.current && !chatRef.current.storedId, [connected])
  const pickDraft = useCallback((patch: Pick<OpenChat, 'model' | 'provider' | 'reasoning' | 'speed' | 'yolo'>) => {
    draftOverrides.current = { ...draftOverrides.current, ...patch }
    // Another model's window isn't this one's: the ring waits for its own baseline.
    setChat(c => ({ ...c, ...patch, ...(('model' in patch && patch.model !== c.model) || ('provider' in patch && patch.provider !== c.provider) ? { context: undefined } : {}) }))
  }, [])
  /** Another app holds the chat and Take over automatically is off: the offer, naming who holds it. */
  const [takeover, setTakeover] = useState<{ surface?: string; busy: boolean } | null>(null)
  /** The open chat's queue on the Webapp; empty on `hermes dashboard`, which keeps none. */
  const [queued, setQueue] = useState<QueuedPrompt[]>([])
  // The messages (by submission id) that stopped the reply and go next. Hermes lists them as waiting until that
  // reply has ended: they are about to start, so the dock gives it the same moment before drawing it. With no turn
  // listed as started there (a Stop holding the queue, say), they really wait.
  const [nextUp, setNextUp] = useState<readonly string[]>([])
  const queue = useMemo(
    () => (nextUp.length && queued.some(row => row.status === 'started' && !row.steering) ? queued.map(row => (row.status === 'queued' && nextUp.includes(row.inputId) ? { ...row, starting: true } : row)) : queued),
    [queued, nextUp]
  )
  /** When each forwarded send was held (ms): a live-work read asked before that can't know it yet. */
  const heldAt = useRef(new Map<string, number>())
  /** Queued messages whose words a live-work read drew in: kept past a resume's reset, so they come in once. */
  const wordsDrawn = useRef<string[]>([])
  const queueRef = useRef(queue)
  queueRef.current = queue
  /** The stored rows before the open chat's drawn ones, and whether it has more (longChat.ts). */
  const [older, setOlder] = useState<{ offset: number; more: boolean } | null>(null)
  const olderNow = useRef<{ offset: number; more: boolean } | null>(null)
  olderNow.current = older
  /** Whether the page before the chat's drawn rows is on its way. */
  const [loadingOlder, setLoadingOlder] = useState(false)
  /** The open (`request`) whose page read is on its way, so one a chat switch left behind can't end the next chat's. */
  const olderLoading = useRef<number | null>(null)

  /** Leaving a chat keeps its transcript for coming back, and its notes for every read after (chatNotes.ts). */
  const leaveChat = (id: string) => {
    rememberChatNotes(keyOf(id, profile, host), transcriptRef.current)
    const state = withoutResetReceipts(transcriptRef.current)
    keepTranscript(id, profile, state, host, olderNow.current)
    void saveTranscript(id, profile, state, host)
  }

  // The open chat is saved as it comes to rest too: an app that quits never leaves it.
  useEffect(() => {
    if (!storedId || !connected) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const later = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const state = transcriptStore.get()
        // Only once Hermes has given this chat: what's drawn before that is the copy itself.
        if (drawn.current === rowsKey && liveId.current && settled(state)) void saveTranscript(storedId, profile, withoutResetReceipts(state), host)
      }, SAVE_AFTER_MS)
    }
    const off = transcriptStore.subscribe(later)
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [storedId, profile, host, connected, transcriptStore])

  // An explicit refusal also supersedes an earlier failed open's Retry.
  // Don't let the saved rows come back offline after access was withdrawn.
  const openFailed = useCallback((id: string, e: unknown) => {
    if (refusedByHermes(e)) {
      check.reset()
      readFailed.current.delete(id)
      dispatch({ type: 'reset', state: emptyTranscript })
      if (copyWithdrawn(e)) void forgetSavedTranscript(id, profile, host)
    } else if (transcriptRef.current.items.length) check.fail()
    // A Kanban worker reached anyway (a link, a kept row): only the board may run it.
    if (e instanceof GatewayError && e.code === 4132)
      setError(t("This chat is a Kanban task's worker, so only the board can run it. Open the task on the Kanban board and check its Worker Log."))
    else if (isRuntimeGone(e)) {
      // No chat to open: an approval listed for it can't be answered, so it leaves Needs you.
      setError(chatGoneLine())
      setChatGone(true)
      // The main window passes its own address as `host`, while its own Needs you rows carry none: mark both.
      const goneAt = Date.now()
      noteChatGone([id], goneAt)
      if (host) noteChatGone([id], goneAt, host)
      window.dispatchEvent(new Event(WAITING_CHANGED))
    } else {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [check, dispatch, host, profile, transcriptRef])

  // Resume when the chat (or the connection) changes.
  useEffect(() => {
    // From here on `loading` says whether this chat is opening (a chat made here opens nothing).
    openedFor.current = `${storedId ?? ''}\n${profile ?? ''}\n${connected}`
    rowsFor.current = rowsKey
    // What was kept stays through a dropped connection, so any chat still opens on it, but not the older
    // pages it holds (desktop#201), those of the chat this re-run's cleanup just kept included.
    if (!connected) forgetOlderPages(host)
    // A chat just created here: its first turn is already drawn, so no resume, but leaving it keeps it.
    // Only while the socket that made it lasts: after a drop the new socket hears nothing of the chat
    // until it resumes it, so a turn running through the drop would never show its reply (desktop#471).
    if (!connected) created.current = null
    if (storedId && storedId === created.current) {
      drawn.current = rowsKey
      return () => leaveChat(storedId)
    }
    created.current = null
    shownChat.current++
    // A new chat whose folder alone changed (its Project chip, desktop#605) is the same draft: its model,
    // reasoning, speed and approval picks stay with it. Another New Chat names another `draft` and starts clean.
    const draftKey = storedId ? null : `${draft ?? ''}\n${botChat}\n${draftProfile ?? profile ?? ''}\n${host}\n${connected}\n${sessionAuthority}`
    const sameDraft = draftKey !== null && openedDraft.current === draftKey
    if (!sameDraft) keepDraft(keptDrafts.current, openedDraft.current, draftOverrides.current, draftOpen)
    openedDraft.current = draftKey
    const ticket = ++request.current
    liveId.current = null
    openingChat.current = null
    if (!sameDraft) draftOverrides.current = takeDraft(keptDrafts.current, draft === undefined ? null : draftKey)
    drawnTip.current = null
    followedLive.current = false
    reloadedAt.current = 0
    gapPending.current = false
    readOwed.current = false
    check.reset()
    wordsDrawn.current = []
    // A create still out belongs to the chat that just left: a pick in this one mustn't wait on it and be dropped.
    creating.current = null
    // A resume this re-run abandons can't clear it any more: its finally is fenced by the ticket.
    setLoading(false)
    setTakeover(null)
    setQueue([])
    olderNow.current = null
    setOlder(null)
    // A page read the last chat left on its way is no longer this pane's, nor the row it was read for.
    wanted.current = null
    olderLoading.current = null
    setLoadingOlder(false)
    setChat({ storedId, liveId: null, ...(!storedId && folder ? { cwd: folder } : {}), ...(draftKey !== null ? draftOverrides.current : {}) })
    setError(null)
    setChatGone(false)
    if (!storedId) {
      drawn.current = null
      dispatch({ type: 'reset', state: emptyTranscript })
      return
    }
    if (!connected) {
      // The chat that was open stays drawn through a drop; another one picked meanwhile draws what was
      // kept of it here, or else saved on this computer. The resume once connected replaces it.
      if (drawn.current !== rowsKey || !transcriptRef.current.items.length) {
        const kept = keptTranscript(storedId, profile, host)
        dispatch({ type: 'reset', state: kept ? withChatNotes(kept, chatNotes(keyOf(storedId, profile, host))) : emptyTranscript })
      }
      drawn.current = rowsKey
      dropped.current = rowsKey
      if (transcriptRef.current.items.length) return
      let nothingSaved: ReturnType<typeof setTimeout> | undefined
      void savedTranscript(storedId, profile, host).then(saved => {
        if (ticket !== request.current || transcriptRef.current.items.length) return
        if (saved) dispatch({ type: 'reset', state: withChatNotes(saved, chatNotes(keyOf(storedId, profile, host))) })
        // Said after a moment, so the first connection of a launch doesn't flash it.
        else
          nothingSaved = setTimeout(() => {
            if (ticket === request.current) setError(t('Not connected to Hermes.'))
          }, NOTHING_SAVED_MS)
      })
      return () => clearTimeout(nothingSaved)
    }
    setLoading(true)
    // A chat left a moment ago draws as it was while its resume runs, which replaces it (desktop#201).
    // So does the chat a drop left on screen: it isn't blanked while it's read again.
    const onScreen = dropped.current === rowsKey && drawn.current === rowsKey && transcriptRef.current.items.length ? transcriptRef.current : null
    const keptCopy = keptTranscript(storedId, profile, host)
    // The pages a reader scrolled up through before leaving: kept over the resume, not read again (desktop#540).
    const keptOlder = keptCopy ? keptOlderAt(storedId, profile, host) : null
    const cached = onScreen ?? keptCopy
    dropped.current = null
    drawn.current = rowsKey
    dispatch({ type: 'reset', state: cached ?? emptyTranscript })
    const params: Record<string, unknown> = { session_id: storedId, cols: 96, source: 'desktop' }
    if (profile) params.profile = profile
    // The transcript without every stored picture's bytes; the session authority refuses the flag.
    if (!sessionAuthority) params.inline_images = false
    // What stands for the chat until it's open: the copy it had, then its newest page once that's read, whichever of
    // the page and the session comes first (openTranscript.ts).
    let standing = cached
    let opening = true
    let keepLateCopy = false
    const draw = (state: TranscriptState) => dispatch({ type: 'reset', state })
    // The open counts as a check from when the chat has rows to be behind: until then it says Loading….
    let checked = cached ? check.begin() : null
    const drawStanding = (state: TranscriptState) => {
      draw(state)
      checked ??= check.begin()
    }
    /** Rows read for this open, with what the chat had that they don't say: tool details, the pages before them, its notes. */
    const joined = (read: TranscriptState, at: OlderAt | null, ids: Iterable<string>) => {
      // The tool answers a copy had come along, so only new ones are read (desktop#293).
      let state = withKeptDetails(read, standing)
      // The rows the pages before this one still hold are read as the reader scrolls up. Pages read
      // before the chat was left stay, as a catch-up keeps them; rows were only added since, so the
      // next page asked for can serve rows already drawn, never skip one.
      const pages = keptCopy && keptOlder && at?.more ? olderPagesOf(keptCopy, state) : []
      if (pages.length) state = prependOlder(state, pages)
      // The chat's own notes, which Hermes' rows never hold (issue 3394).
      for (const id of ids) state = withChatNotes(state, chatNotes(keyOf(id, profile, host)))
      return { state, older: pages.length && keptOlder ? mergedOlderAt(at, keptOlder) : at }
    }
    // Nothing in this window's memory: the copy saved on this computer, unless Hermes' rows are here before it.
    if (!cached)
      void savedTranscript(storedId, profile, host).then(saved => {
        if (!saved || ticket !== request.current || standing || (!opening && !keepLateCopy)) return
        standing = withChatNotes(saved, chatNotes(keyOf(storedId, profile, host)))
        if (opening) drawStanding(standing)
        else {
          // The server failed before the local store answered. No read is still running.
          draw(standing)
          check.fail()
        }
      })
    const opened = noteChatOpening()
    openingChat.current = openTranscript(params, storedId, profile, (rows, at) => {
      // A drop left the chat on screen, with its running reply and the message on its way, which no stored page holds.
      if (ticket !== request.current || !opening || onScreen) return
      standing = joined(rowsStandIn(rows), at, [storedId]).state
      drawStanding(standing)
    }, pageOnItsWay(storedId, profile, host))
      .then(open => {
        if (ticket !== request.current) return
        opening = false
        const { result, rows } = open
        liveId.current = result.session_id
        noteChatSession(result.stored_session_id ?? storedId, result.session_id)
        // A turn already running was joined partway: a step that began before this resume has no start
        // here, so its row never draws from the events (the Asuka check, 2026-11-24: a step row missing
        // after a mid-reply reconnect until the chat was opened again). The chat is read once the turn ends.
        if (result.running === true) gapPending.current = true
        setChat({
          storedId: result.stored_session_id ?? storedId,
          liveId: result.session_id,
          profile,
          title: result.info?.title,
          ...chatSettings(result.info),
          ...usageOf(result.info),
          cacheWarmUntil: applyPromptCache(undefined, promptCacheReading({ usage: (result.info as { usage?: unknown } | undefined)?.usage }))
        })
        const chat = joined(resumedTranscript(result, rows, open.tooLong), open.older ?? null, new Set([storedId, result.stored_session_id ?? storedId]))
        let state = chat.state
        for (const id of new Set([storedId, result.stored_session_id ?? storedId])) placeChatNotes(keyOf(id, profile, host), state)
        olderNow.current = chat.older
        setOlder(chat.older)
        state = withInflight(state, result)
        state = withPendingConnection(state, result)
        dispatch({ type: 'reset', state })
        drawnTip.current = tipOf(rows ?? result.messages)
        // A turn still running is followed from here, and stores its rows as it goes.
        followedLive.current = result.running === true
        // `hermes dashboard` sends no `pending`: the gateway's queue the live-work read gave stays (liveWork.ts).
        setQueue(kept => queueFrom(result.pending, result) ?? kept.filter(row => row.readOnly))
        if (!rows) {
          const key = result.stored_session_id ?? storedId
          void loadBoards(state, key, profile, () => ticket === request.current, dispatch, skippedIds(key), ids => rememberRead(key, ids))
        }
        // How full the window is, before the first reply ticks it. Both reads name the profile
        // that opened the session, as message.react does, so Hermes finds a non-default chat.
        const scoped = { session_id: result.session_id, ...(profile ? { profile } : {}) }
        gateway
          .rpc('session.usage', scoped)
          .then(usage => contextFromUsage(usage))
          .catch(() => null)
          // Before the first call Hermes may not know the window yet; its breakdown does.
          .then(async context => context ?? parseBreakdown(await gateway.rpc('session.context_breakdown', scoped)).window)
          .then(context => {
            if (context && ticket === request.current) setChat(c => ({ ...c, context }))
          })
          .catch(() => undefined)
      })
      .catch(e => {
        if (ticket !== request.current) return
        opening = false
        // Only Hermes' own refusal takes the chat off screen: a read the connection lost leaves the copy up.
        keepLateCopy = !refusedByHermes(e)
        if (keepLateCopy && onScreen) {
          // Use today's rows, not the snapshot at reconnect: a submit may
          // have failed meanwhile. Keep its bubble for the keyed failure
          // notice, but don't carry a stale stream or queue into Retry.
          const current = transcriptRef.current
          const items = current.items.map(item => {
            if (item.kind === 'user' && item.pending && !submitting.current.has(item.key)) return { ...item, pending: false }
            if ((item.kind === 'assistant' || item.kind === 'thinking') && item.streaming) return { ...item, streaming: false }
            return item
          })
          draw({ running: false, items, plan: current.plan })
        } else if (keepLateCopy) draw((standing && standIn(standing)) ?? emptyTranscript)
        openFailed(storedId, e)
      })
      .finally(() => {
        opened()
        checked?.()
        if (ticket !== request.current) return
        setLoading(false)
        openingChat.current = null
      })
    // Leaving the chat keeps its transcript for coming back.
    return () => {
      opened()
      checked?.()
      leaveChat(storedId)
    }
    // `profile` is a dependency so a switch re-runs the open; the draft key
    // meanwhile uses the stored `draftProfile`, so a roster resolving a renamed
    // profile to its current name keeps this New Chat's picks instead of
    // taking them from the new key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storedId, profile, sessionAuthority, connected, folder, host, draft])

  // Live events for this chat.
  useEffect(
    () =>
      window.conduit.onEvent(event => {
        if (!event.session_id) return
        if (event.session_id !== liveId.current) {
          // A compression Hermes ran for a chat off screen ends here too, so it doesn't read as running when it's back.
          if ((event.type === 'status.update' && compactionEdge(event.payload) === 'compacted') || event.type === 'message.start') hermesCompressedSession(event.session_id)
          // A /btw or /background answer under the live session its command ran on (issue 3394): drawn when
          // that chat is on screen again under another live session (dispatching keeps it for the chat too),
          // kept for it while another chat shows.
          const owner = sideAgents.current.get(event.session_id)
          const answer = owner ? sideAgentAnswer(event) : null
          // The entry stays: another command on that session may still answer.
          if (!owner || !answer) return
          if (owner === notesKey.current) dispatch({ type: 'output', text: answer, format: 'markdown' })
          else addChatNote(owner, { text: answer, format: 'markdown' })
          return
        }
        if (event.type === 'session.info') {
          const settings = chatSettings(event.payload as ChatInfo | undefined)
          const usage = (event.payload as { usage?: unknown } | undefined)?.usage
          const cache = promptCacheReading({ usage })
          // The window Hermes sends with the chat's info (after a compression, a model switch) moves the ring, as on the phone.
          const context = contextFromUsage(usage)
          setChat(c => ({ ...c, ...settings, ...usageOf(event.payload), ...(context ? { context } : {}), cacheWarmUntil: applyPromptCache(c.cacheWarmUntil, cache) }))
          const info = event.payload as { pending?: unknown; running?: unknown; queue_held?: unknown } | undefined
          const rows = queueFrom(info?.pending, info)
          if (rows) {
            setQueue(rows)
            // Messages Hermes runs in the turn that just started, with the one it named (Hermes 1.0.7).
            dispatch({ type: 'batched', rows })
          }
          return
        }
        if (event.type === 'session.usage' || event.type === 'message.complete') {
          const usage = (event.payload as { usage?: unknown } | undefined)?.usage
          const context = contextFromUsage(usage)
          if (context || (usage && typeof usage === 'object')) setChat(c => ({ ...c, ...usageOf(event.payload), ...(context ? { context } : {}) }))
          // A keep-alive's frame moves the deadline on; a model switch, compaction or /new sends 0.
          const cache = promptCacheReading(event.payload)
          if (cache.kind !== 'unchanged') setChat(c => (c.cacheWarmUntil === applyPromptCache(c.cacheWarmUntil, cache) ? c : { ...c, cacheWarmUntil: applyPromptCache(c.cacheWarmUntil, cache) }))
          if (event.type === 'session.usage') return
        }
        // Hermes compressing the chat itself (a /compress that went on past its call, from another app, an automatic one).
        if (event.type === 'status.update') {
          const edge = compactionEdge(event.payload)
          if (edge === 'compacting') hermesCompressing(notesKey.current, event.session_id)
          else if (edge === 'compacted') {
            hermesCompressed(notesKey.current)
            // The history it rewrote, and the window it left, once the chat is at rest: a send on its way or a
            // running reply waits, as a catch-up does, and is read again after.
            if (readOver(transcriptRef.current)) gapPending.current = true
            else void reloadHistoryRef.current().then(() => readContext(liveId.current ?? event.session_id ?? ""))
          }
        }
        // Hermes moved the turn to its fallback model: the chip shows the model now answering (hermes-conduit 4432).
        if (event.type === 'status.update' && isFallbackStatus(event.payload)) {
          const sid = event.session_id
          // A pick (or Hermes' own info) that lands while this read is out is newer: it stands.
          const asked = { model: chatRef.current.model, provider: chatRef.current.provider }
          void readFallbackRoute(gateway.rpc, sid, chatRef.current.profile).then(route => {
            if (!route || liveId.current !== sid) return
            const now = chatRef.current
            if (now.model !== asked.model || now.provider !== asked.provider) return
            setChat(c => ({ ...c, ...route }))
          })
        }
        // The agent writing again means its compression, if any, is over (a `compacting` with no `compacted` after it).
        if (event.type === 'message.start' || event.type === 'message.delta' || event.type === 'tool.start') hermesCompressed(notesKey.current)
        if (event.type === 'session.title') {
          const title = (event.payload as { title?: unknown } | undefined)?.title
          if (typeof title === 'string') setChat(c => ({ ...c, title }))
          return
        }
        // A turn another app started: Hermes doesn't say what was typed, so it's read in (hermes-conduit 3553).
        if (event.type === 'message.start' && startsElsewhere(transcriptRef.current)) readFromElsewhere.current()
        // What a turn followed here stores isn't news to this chat (chatCatchUp.ts).
        followedLive.current = true
        if (STREAMING_DELTAS.has(event.type)) {
          deltas.current.push(event)
          // A hidden or minimized window gets no frames: a timer flushes there instead, so deltas never pile up.
          if (!frame.current) frame.current = { off: nextBeat(flushDeltas), timer: setTimeout(flushDeltas, DELTA_FLUSH_MS) }
          return
        }
        dispatch({ type: 'event', event })
      }),
    [dispatch, flushDeltas]
  )

  // A new chat's context ring shows its baseline before the first message, read again when its model is
  // picked: the plugin measures it, since Hermes counts nothing for a session it hasn't built (context.ts).
  // Another New Chat (`draft`) or a draft's folder resets the chat, its reading too, so they read it again.
  useEffect(() => {
    if (!connected || storedId || liveId.current) return
    let live = true
    gateway
      .http('GET', contextBaselinePath(profile, chat.model, chat.provider))
      .then(raw => {
        const context = parseBreakdown(raw).window
        if (live && context && !liveId.current) setChat(c => ({ ...c, context }))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [connected, storedId, profile, draft, folder, chat.model, chat.provider, chat.liveId])

  // The profile's approval mode (issue 1061). The dashboard says it in a chat's info. The Webapp's session
  // authority never does, so a chat there reads it from Hermes (`config.get approvals.mode`) as it opens;
  // a new chat before its first send reads the profile's config. Every chat in the profile reads it again
  // when Settings or the model panel saves it. A read is newer than the session's word, so it wins over a
  // resume or `session.info` that lands after it; only the newest read applies. Off shows YOLO held on.
  const [profileApprovalMode, setProfileApprovalMode] = useState<string | undefined>()
  useEffect(() => {
    setProfileApprovalMode(undefined)
    if (!connected) return
    let live = true
    let ticket = 0
    let retry: ReturnType<typeof setTimeout> | undefined
    const read = (again = true) => {
      const mine = ++ticket
      clearTimeout(retry)
      const reading = storedId && sessionAuthority
        ? readAuthorityApprovalMode(gateway.rpc, profile)
        : readApprovalMode((method, path) => gateway.http(method, path), profile)
      void reading
        .then(mode => {
          if (live && mine === ticket && mode) setProfileApprovalMode(mode)
        })
        .catch(() => {
          // A failed read is tried once more, so one dropped request doesn't leave the chat on the YOLO switch.
          if (live && mine === ticket && again) retry = setTimeout(() => read(false), APPROVAL_MODE_RETRY_MS)
        })
    }
    if (!storedId || sessionAuthority) read()
    const stop = onApprovalModeSaved(saved => {
      if (saved === (profile || 'default')) read()
    })
    return () => {
      live = false
      clearTimeout(retry)
      stop()
    }
  }, [connected, profile, host, storedId, draft, sessionAuthority])
  const compressing = useCompressing(chat.storedId ? keyOf(chat.storedId, profile, host) : null)
  const chatWithMode = useMemo(
    () => (!profileApprovalMode || chat.approvalMode === profileApprovalMode ? chat : { ...chat, approvalMode: profileApprovalMode }),
    [chat, profileApprovalMode]
  )
  const chatWithModeRef = useRef(chatWithMode)
  chatWithModeRef.current = chatWithMode

  /**
   * A send's own calls, pinned to the dashboard it was made on: a switch while it waits (a voice message's words, an
   * upload) has main refuse what's left of it, rather than send this chat's words to the Hermes shown now, which
   * doesn't know its session (desktop issue 1589, the fence of issue 1312). '' (a page drawn on its own) sends them
   * unpinned, as before.
   */
  const sendRpc = useMemo(() => pinnedRpc(host || undefined), [host])
  const sendHttp = useMemo(() => pinnedHttp(host || undefined), [host])
  /** The new chat's draft (`draft` in makeSession is its picks). */
  const draftId = draft
  /** A new chat's session, made on its first send or command. */
  const makeSession = useCallback(async (): Promise<{ sid: string; storedId: string | null }> => {
    const params: Record<string, unknown> = sessionAuthority ? { source: 'gui' } : { cols: 96, source: 'desktop' }
    if (profile) params.profile = profile
    if (botChat) Object.assign(params, { title: 'Bot Chat', hidden: true, follow_profile_config: true })
    else if (folder) {
      params.cwd = folder
      // Provenance for Hermes (#52589): a deliberate project/workspace pick
      // must beat a named profile's terminal.cwd and persist on remote/container
      // backends (hermes-conduit#3910).
      params.cwd_explicit = true
    }
    if (!botChat && newChatTitle.current) params.title = newChatTitle.current
    const draft = { ...draftOverrides.current }
    // The profile's mode holds YOLO on: a pick made before that was read isn't sent.
    if (approvalsOff(chatWithModeRef.current.approvalMode)) delete draft.yolo
    if (draft.model) params.model = draft.model
    if (draft.provider) params.provider = draft.provider
    if (draft.reasoning !== undefined) params[sessionAuthority ? 'reasoning' : 'reasoning_effort'] = draft.reasoning
    if (draft.speed !== undefined) params.service_tier = draft.speed === 'normal' ? '' : draft.speed === 'fast' ? 'priority' : 'ultrafast'
    if (draft.yolo !== undefined && sessionAuthority) params.yolo = draft.yolo
    const opening = request.current
    // Pinned as the rest of the send is: a switch while it's out is refused, not made on the other Hermes.
    const made = await sessionCreate<CreateResult>((method, sent) => sendRpc<CreateResult>(method, sent), params)
    // Another chat opened meanwhile: this chat isn't on screen any more, so nothing goes in it.
    if (request.current !== opening) throw new ChatMovedOn()
    draftOverrides.current = {}
    if (openedDraft.current) keptDrafts.current.delete(openedDraft.current)
    const sid = made.session_id
    const storedId = made.stored_session_id ?? null
    liveId.current = sid
    created.current = storedId
    request.current++ // a resume still in flight is stale now
    openingChat.current = null
    setLoading(false)
    const info = chatSettings(made.info)
    setChat(c => ({ ...c, liveId: sid, profile, storedId: storedId ?? c.storedId, ...info }))
    if (!sessionAuthority && draft.yolo !== undefined && info.yolo !== draft.yolo) {
      try {
        const res = await sendRpc<{ info?: ChatInfo | null }>('config.set', {
          key: 'yolo',
          value: draft.yolo ? '1' : '0',
          session_id: sid,
          ...(profile ? { profile } : {})
        })
        if (liveId.current === sid && res?.info) setChat(c => ({ ...c, ...chatSettings(res.info) }))
      } catch (e) {
        if (liveId.current === sid) {
          setChat(c => ({ ...c, yolo: info.yolo }))
          dispatch({ type: 'notice', text: message(e), tone: 'error' })
        }
      }
      if (liveId.current !== sid) throw new ChatMovedOn()
    }
    // Before the first message, so what a plugin puts in the chat /new opened comes ahead of it.
    await tellReplacedChat(sendHttp, dashboardProfilePath(REPLACED_PATH, profile), draftId, sid)
    if (liveId.current !== sid) throw new ChatMovedOn()
    return { sid, storedId }
  }, [profile, sessionAuthority, botChat, folder, dispatch, sendRpc, sendHttp, draftId])
  /**
   * A new chat's session, made on its first send or command. A create still out is the chat's own
   * first message being made: a second send waits for the same session rather than making one of
   * its own, which the first would then be moved off (a leftover a call sent while the chat was
   * being made used to be dropped this way).
   */
  const createSession = useCallback((): Promise<{ sid: string; storedId: string | null }> => {
    const out = creating.current as Promise<{ sid: string; storedId: string | null }> | null
    if (out) return out
    const run = makeSession()
    creating.current = run
    const clear = () => {
      if (creating.current === run) creating.current = null
    }
    run.then(clear, clear)
    return run
  }, [makeSession])

  /**
   * How full the window is, read again: after a compression, whose new size no reply has
   * ticked yet. The breakdown counts the history as it now stands; the usage call stands in
   * on a gateway without it.
   */
  const readContext = useCallback((sid: string) => {
    const scoped = { session_id: sid, ...(chatRef.current.profile ? { profile: chatRef.current.profile } : {}) }
    gateway
      .rpc('session.context_breakdown', scoped)
      .then(raw => parseBreakdown(raw).window)
      .catch(() => null)
      .then(async context => context ?? contextFromUsage(await gateway.rpc('session.usage', scoped)))
      .then(context => {
        if (context && liveId.current === sid) setChat(c => ({ ...c, context }))
      })
      .catch(() => undefined)
  }, [])

  /** The chat's history read again, after a command changed it (/undo, /retry, /compress). */
  const reloadHistory = useCallback(async (keepOlder = false) => {
    const stored = chatRef.current.storedId
    if (!stored) return
    const ticket = ++request.current
    // A failed open read again (a send's openSettled) sets no loading state: a jump asked for meanwhile
    // waits for it rather than being answered missed, and is looked for again once it ends (desktop#520).
    const reopens = liveId.current === null
    if (reopens) setReopening(n => n + 1)
    const checked = check.begin()
    const olderWas = olderNow.current
    const params: Record<string, unknown> = { session_id: stored, cols: 96, source: 'desktop' }
    if (profile) params.profile = profile
    if (!sessionAuthority) params.inline_images = false
    try {
      const open = await openTranscript(params, stored, profile)
      if (ticket !== request.current) return
      // A send that started while a catch-up's read ran drew its own row: the read isn't drawn over it,
      // and is made again once the chat is at rest (its turn is followed live, so its tip alone wouldn't ask).
      if (keepOlder && readOver(transcriptRef.current)) {
        gapPending.current = true
        return
      }
      const { result, rows } = open
      liveId.current = result.session_id
      const cache = promptCacheReading({ usage: (result.info as { usage?: unknown } | undefined)?.usage })
      setChat(c => ({ ...c, liveId: result.session_id, profile, title: result.info?.title ?? c.title, ...usageOf(result.info), cacheWarmUntil: applyPromptCache(c.cacheWarmUntil, cache) }))
      setError(null)
      // The details the rows on screen already had come along, so only new ones are read.
      let state = withKeptDetails(resumedTranscript(result, rows, open.tooLong), transcriptRef.current)
      // A reader pages back in a long chat keeps the pages they read, and where they are in them. Rows
      // were only added, so the next page asked for can serve rows already drawn, never skip one.
      let olderAt = open.older ?? null
      const pages = keepOlder && olderWas && olderAt?.more ? olderPagesOf(transcriptRef.current, state) : []
      if (pages.length && olderWas && olderAt) {
        state = prependOlder(state, pages)
        olderAt = mergedOlderAt(olderAt, olderWas)
      }
      olderNow.current = olderAt
      setOlder(olderAt)
      // The notes drawn now, and any kept for the chat, stay: Hermes' rows never hold them (issue 3394).
      rememberChatNotes(keyOf(stored, profile, host), transcriptRef.current)
      const noteKeys = [...new Set([stored, result.stored_session_id ?? stored])].map(id => keyOf(id, profile, host))
      for (const key of noteKeys) state = withChatNotes(state, chatNotes(key))
      for (const key of noteKeys) placeChatNotes(key, state)
      state = withInflight(state, result)
      state = withPendingConnection(state, result)
      dispatch({ type: 'reset', state })
      // Joined partway through a running turn, as an open is: read again once it ends.
      if (result.running === true) gapPending.current = true
      drawnTip.current = tipOf(rows ?? result.messages)
      followedLive.current = result.running === true
      // `hermes dashboard` sends no `pending`: the gateway's queue the live-work read gave stays (liveWork.ts).
      setQueue(kept => queueFrom(result.pending, result) ?? kept.filter(row => row.readOnly))
      if (!rows) {
        const key = result.stored_session_id ?? stored
        void loadBoards(state, key, profile, () => ticket === request.current, dispatch, skippedIds(key), ids => rememberRead(key, ids))
      }
      readOwed.current = false
      check.pass()
    } catch (e) {
      // The chat as drawn stays, and says it may be behind; the next change, or a Retry, reads it.
      if (ticket !== request.current) return
      if (reopens && check.failed()) openFailed(stored, e)
      else if (mayWorkLater(e)) {
        readOwed.current = true
        check.fail()
      }
    } finally {
      checked()
      if (reopens) setReopening(n => n - 1)
    }
  }, [profile, sessionAuthority, check, openFailed])
  /** For the live events, which outlive a render: the newest reloadHistory. */
  const reloadHistoryRef = useRef(reloadHistory)
  reloadHistoryRef.current = reloadHistory

  /**
   * Reads the chat again when its newest stored row is one it hasn't drawn: a turn another process
   * ran in it, or a note (chatCatchUp.ts). Answers how long to wait before asking again, when it
   * read the chat too recently to read it now.
   */
  const catchUp = useCallback(async (): Promise<number | null> => {
    const stored = chatRef.current.storedId
    if (!stored) return null
    // Rows can be written after the open read them and before it's done, so a change that lands then asks once it is.
    if (openingChat.current) return CATCH_UP_SETTLE_MS
    if (!liveId.current) return null
    // A change that lands while one read runs asks again after it, since that read may predate its row.
    if (catchingUp.current) return CATCH_UP_SETTLE_MS
    const busy = () => readOver(transcriptRef.current)
    // Events were lost between two sockets while the chat was busy: it asks again until it can be read,
    // and is then read whatever its newest row, since a turn followed live may have lost its start.
    if (busy()) return gapPending.current ? CATCH_UP_SETTLE_MS : null
    if (gapPending.current || readOwed.current) {
      gapPending.current = false
      catchingUp.current = true
      try {
        reloadedAt.current = Date.now()
        await reloadHistory(true)
        reloadedAt.current = Date.now()
      } finally {
        catchingUp.current = false
      }
      return gapPending.current ? CATCH_UP_SETTLE_MS : null
    }
    const ticket = request.current
    catchingUp.current = true
    const checked = check.begin()
    try {
      const tip = await newestRowId((method, path) => gateway.http(method, path), stored, profile)
      if (ticket !== request.current || busy()) return null
      const step = catchUpStep(tip, drawnTip.current, followedLive.current)
      if (step !== 'reload') check.pass()
      if (step === 'none') return null
      if (step === 'adopt') {
        drawnTip.current = tip
        followedLive.current = false
        return null
      }
      // A turn elsewhere stores rows as it goes: the chat is read again at most this often while it does.
      const wait = reloadedAt.current + CATCH_UP_RELOAD_MS - Date.now()
      if (wait > 0) return wait
      reloadedAt.current = Date.now()
      await reloadHistory(true)
      // Counted from the read's end too, so a slow read of a long chat isn't followed by another at once.
      reloadedAt.current = Date.now()
      return gapPending.current ? CATCH_UP_SETTLE_MS : null
    } catch (e) {
      // The next change asks again, or a Retry.
      if (ticket === request.current && mayWorkLater(e)) check.fail()
      return null
    } finally {
      checked()
      catchingUp.current = false
    }
  }, [profile, reloadHistory, check])

  /** Retry on "Couldn't check for new messages": the chat read again, and nothing sent. */
  const checkAgain = useCallback(() => {
    if (!chatRef.current.storedId || openingChat.current || catchingUp.current || readOver(transcriptRef.current)) return
    catchingUp.current = true
    void reloadHistory(true).finally(() => {
      reloadedAt.current = Date.now()
      catchingUp.current = false
    })
  }, [reloadHistory, transcriptRef])

  /**
   * Reads the message of a turn another app started from the newest stored rows, a moment after the
   * start and again while it isn't stored yet, and draws it where the turn began (chatCatchUp.ts).
   */
  readFromElsewhere.current = () => {
    const stored = chatRef.current.storedId
    const live = liveId.current
    if (!stored || !live) return
    const ticket = ++elsewhereRead.current
    const sameChat = () =>
      ticket === elsewhereRead.current && !gone.current && liveId.current === live && chatRef.current.storedId === stored
    // Not drawn while the turn ran (it ended first, or its message never showed in time): the turn's
    // end must read the chat again rather than adopt its rows unread, so the message still comes in.
    const readAtEnd = () => {
      gapPending.current = true
      // The turn's own end may have passed already: read now (catchUp waits out a chat still busy), and
      // again while it answers a wait (another read was running), so the read isn't dropped.
      if (!transcriptRef.current.running) readUntilAnswered(catchUp, () => sameChat() && gapPending.current)
    }
    void (async () => {
      for (const wait of ELSEWHERE_READS_MS) {
        await new Promise(resolve => setTimeout(resolve, wait))
        if (!sameChat()) return
        if (!transcriptRef.current.running) return readAtEnd()
        const rows = await rowsForElsewhere((method, path) => gateway.http(method, path), stored, profile).catch(() => null)
        if (!sameChat()) return
        if (!transcriptRef.current.running) return readAtEnd()
        const item = rows && messageStartingTurn(rows)
        if (!item) continue
        const next = drawFromElsewhere(transcriptRef.current, item, drawnTip.current)
        if (next === 'notYet') continue
        // Always dispatched, 'shown' included: the reducer runs drawFromElsewhere on its own state and clears
        // the elsewhere mark (transcript.ts turnElsewhere) when the message is already drawn.
        dispatch({ type: 'fromElsewhere', item, tip: drawnTip.current })
        return
      }
      if (sameChat()) readAtEnd()
    })()
  }

  // The store moved, or the window came forward: rows written elsewhere are read in.
  useEffect(() => {
    if (!connected || !storedId) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let asked = 0
    const soon = (ms: number) => {
      if (timer) return
      timer = setTimeout(() => {
        timer = null
        void catchUp().then(again => {
          if (again !== null) soon(again)
        })
      }, ms)
    }
    const off = window.conduit.onEvent(event => {
      if (event.type === 'sessions.changed') soon(CATCH_UP_SETTLE_MS)
      // A turn joined partway, or one that lost events, ended: the read it waited for.
      else if (event.type === 'message.complete' && gapPending.current && event.session_id === liveId.current) soon(CATCH_UP_SETTLE_MS)
      // The events between two sockets couldn't be replayed: the chat as Hermes has it now.
      // A message on its way or waiting in the queue's dock isn't in what Hermes stored yet, and a reload
      // would drop it: the store's next move reads the chat in once it is.
      else if (event.type === 'session.replay_gap' && event.session_id && event.session_id === liveId.current) {
        if (!readOver(transcriptRef.current)) void reloadHistory(true).then(() => gapPending.current && soon(CATCH_UP_SETTLE_MS))
        else {
          gapPending.current = true
          soon(CATCH_UP_SETTLE_MS)
        }
      }
    })
    const forward = () => {
      if (document.visibilityState !== 'visible' || Date.now() - asked < CATCH_UP_FOCUS_MS) return
      asked = Date.now()
      soon(0)
    }
    window.addEventListener('focus', forward)
    document.addEventListener('visibilitychange', forward)
    return () => {
      off()
      window.removeEventListener('focus', forward)
      document.removeEventListener('visibilitychange', forward)
      if (timer) clearTimeout(timer)
    }
  }, [connected, storedId, catchUp, reloadHistory])


  /**
   * Waits out the open chat's resume, if one runs. A stored chat whose open failed is opened once more, so
   * the words still reach it and never a new chat; throws when the chat was left meanwhile or still didn't open.
   */
  const openSettled = useCallback(async () => {
    if (liveId.current || !chatRef.current.storedId) return
    const open = openingChat.current
    if (open) {
      const ticket = request.current
      await open
      if (request.current !== ticket) throw new ChatMovedOn()
    }
    if (!liveId.current) {
      const ticket = request.current + 1
      await reloadHistory()
      if (request.current !== ticket) throw new ChatMovedOn()
    }
    if (!liveId.current) throw new Error(t('The chat didn’t open. Try again.'))
  }, [reloadHistory])

  /**
   * The session a send or command goes to. A stored chat still opening is waited for, so the words reach it,
   * not a new chat made over its resume (desktop#298); only a draft gets a new session.
   */
  const sessionFor = useCallback(async (): Promise<{ sid: string; storedId: string | null }> => {
    await openSettled()
    if (liveId.current) return { sid: liveId.current, storedId: null }
    return createSession()
  }, [openSettled, createSession])

  /** The connection card's answers: rows approved or skipped, or Continue without what isn't connected. */
  const respondConnection = useCallback(
    async (card: ConnectionCard, targets: Record<string, unknown>[], continues = false) => {
      const result: Record<string, unknown> = { targets }
      if (continues) result.settled_by = 'continue'
      const params: Record<string, unknown> = { owner: connectionOwner(card.sessionId), op_id: card.opId, result }
      if (profile) params.profile = profile
      await sendRpc('connection.respond', params)
    },
    [profile, sendRpc]
  )
  /** Try Again on an app whose sign-in page went dead: Hermes makes a new one on the open operation. */
  const reissueConnection = useCallback(
    async (card: ConnectionCard, name: string) => {
      const params: Record<string, unknown> = { owner: connectionOwner(card.sessionId), connectors: [name], reconnect: true }
      if (profile) params.profile = profile
      await gateway.rpc('connectors.connect', params)
    },
    [profile]
  )
  /** Signed in on the page: Hermes looks at the account now rather than at its next check. */
  const wakeConnection = useCallback(
    async (card: ConnectionCard) => {
      const params: Record<string, unknown> = { owner: connectionOwner(card.sessionId), op_id: card.opId }
      if (profile) params.profile = profile
      await gateway.rpc('connectors.operation.wake', params)
    },
    [profile]
  )

  /** Asks the plugin to drop another app's claim on this chat, under every id it goes by. */
  const takeOverChat = useCallback(
    (live: string | null) => {
      const ids = [...new Set([chatRef.current.storedId, live].filter((id): id is string => !!id))].slice(0, TAKEOVER_MAX_IDS)
      const path = dashboardProfilePath(TAKEOVER_PATH, profile)
      return sendHttp('POST', path, { session_ids: ids })
    },
    [profile, sendHttp]
  )

  /** The offer's Take Over: true once the chat is Conduit's (the composer then sends its words). */
  const takeOver = useCallback(async (): Promise<boolean> => {
    const offer = takeover
    if (!offer || offer.busy) return false
    const forChat = liveId.current
    setTakeover({ ...offer, busy: true })
    dispatch({ type: 'notice', text: takingOverMessage(owner(offer.surface)), tone: 'info' })
    const end = await runTakeover(() => takeOverChat(forChat), {
      surface: offer.surface,
      keepWaiting: () => liveId.current === forChat,
      onOwner: surface => setTakeover(current => (current ? { ...current, surface } : current))
    })
    if (end?.kind === 'ready') {
      setTakeover(null)
      return true
    }
    setTakeover(current => (current ? { ...current, busy: false } : current))
    if (end) dispatch({ type: 'notice', text: end.message, tone: 'error' })
    return false
  }, [takeover, takeOverChat])

  const send = useCallback(
    async (
      text: string,
      attachments: StagedAttachment[] = [],
      wire?: string,
      options: {
        takeOver?: boolean
        spoken?: boolean
      } & SendExtras = {}
    ): Promise<string | null | false> => {
      const trimmed = text.trim()
      if (!trimmed && !attachments.length) return null
      const shown: Attachment[] = attachments.map(a =>
        a.kind === 'image' ? { kind: 'image', value: a.name, preview: `data:${a.mime};base64,${a.base64}` } : { kind: 'file', value: a.name, staged: { name: a.name, mime: a.mime, base64: a.base64 } }
      )
      const key = `u-${uuid()}`
      // A chat still opening is waited for before its row is drawn, so the resume's answer doesn't wipe it.
      try {
        await openSettled()
      } catch (e) {
        if (!(e instanceof ChatMovedOn)) dispatch({ type: 'notice', text: e instanceof Error ? e.message : String(e), tone: 'error' })
        return false
      }
      // A prior send still waiting for its `message.start` (or already running/starting in the queue) may
      // already be running on Hermes when a second message arrives before `message.start` reaches this window.
      const hadInFlightTurn =
        transcriptRef.current.running ||
        transcriptRef.current.items.some(item => item.kind === 'user' && item.pending) ||
        queueRef.current.some(row => row.status === 'started' || row.starting)
      // Hermes' receipt says `queued` for every send; only one into a running turn, or behind a turn a restart cut off, waits.
      let joinsRunningTurn = hadInFlightTurn || lostRows(queueRef.current).length > 0
      submitting.current.add(key)
      dispatch({ type: 'pending', text: trimmed, attachments: shown, key })
      let sid = liveId.current
      let held: string[] = []
      // What the turn-surface report took, for the chat it was made in (a reap-resume may change `sid` after).
      let reported: { sid: string; text: string; send: TurnSend | null } | null = null
      /** This message in `nextUp`, taken out when its words go back to the composer: it stops nothing then. */
      let stopping: string | null = null
      const notNext = () => stopping && setNextUp(sends => sends.filter(id => id !== stopping))
      try {
        let createdStoredId: string | null = null
        if (!sid) {
          const made = await sessionFor()
          sid = made.sid
          createdStoredId = made.storedId
        }
        // A message sent while a connection card waits continues it first, as in Hermes Desktop, so the message doesn't wait behind it.
        const continueConnection = async (into: string) => {
          const waiting = openConnection(transcriptRef.current)
          if (waiting && waiting.sessionId === into) await respondConnection(waiting, [], true).catch(() => undefined)
        }
        const upload = () =>
          uploadAttachments(sendRpc, sid!, profile, sessionAuthority, attachments, !options.voiceWords).catch(e => {
            throw new Error(t('Attachment failed: {reason}', { reason: e instanceof Error ? e.message : String(e) }))
          })
        let uploaded: UploadOutcome | null = null
        /** The turn a message with files stops, once it was looked for; null for one that waits its turn. */
        let stops: string | null | undefined
        const turnAhead = () =>
          transcriptRef.current.running ||
          transcriptRef.current.items.some(item => item.kind === 'user' && item.pending && item.key !== key) ||
          queueRef.current.some(row => row.status === 'started' || row.starting) ||
          lostRows(queueRef.current).length > 0
        // A voice message goes up once, and Hermes writes its words and sends it (voiceArrival.ts): this computer may
        // sleep, or show another chat, by then. Words Hermes heard live are here already and go as they are. A
        // dashboard that can't, and a message Hermes didn't send, get it as before, the recording already there. So does
        // one with other files along (hermes-conduit 5631): Hermes sends the recording alone.
        const arrival = options.voiceWords?.arrival
        if (options.voiceWords && arrival) {
          const onArrival = attachments.length === 1 && !options.takeOver && !lostRows(queueRef.current).length && (await pluginServes(VOICE_MESSAGES_CAPABILITY, host))
          if (onArrival && !(await arrival.live)) {
            const mode = options.busyMode ?? profileBusyMode(path => sendHttp('GET', path), profile)
            uploaded = await upload()
            const [ref, path] = [uploaded.references[0], uploaded.paths[0]]
            if (ref && path) {
              await continueConnection(sid)
              const id = `voice-${uuid()}`
              const { surface, send: marks } = await turnSurfaceToHandOver(sid, id, 'typed', readsRepliesAloud(), host)
              const arrived = await sendOnArrival(
                { id, sessionId: sid, path, ref, seconds: options.voiceWords.seconds, busy: await mode, surface },
                { http: sendHttp, profile, reachable: () => stillShown(host) }
              ).catch(e => {
                turnSurfaceNotSent(sid!, id, marks)
                throw e
              })
              if (arrived) {
                turnSurfaceSent(sid, id, marks)
                setTakeover(null)
                if (arrived === 'left') return createdStoredId
                arrival.wrote(wordsOf(arrived))
                if (tookWordsAlone(arrived)) {
                  dispatch({ type: 'retext', key, text: arrived.text, attachments: [] })
                  dispatch({ type: 'corrected', key, steer: arrived.status === 'steered' })
                  return createdStoredId
                }
                const ahead = sessionAuthority && turnAhead()
                dispatch({ type: 'retext', key, text: arrived.text })
                if (ahead && arrived.admission) dispatch({ type: 'held', key, admission: arrived.admission })
                return createdStoredId
              }
              turnSurfaceNotSent(sid, id, marks)
            }
          }
          arrival.hear()
        }
        // A voice message into a running reply goes by During a response, as typed words do (hermes-conduit 5246):
        // Steer and Interrupt take text alone, so the words go without the audio. With Queue, with nothing heard, with
        // other files along, or where the reply can't take it, the recording goes as a turn of its own below.
        let replyEnded = false
        if (options.voiceWords && attachments.length === 1 && hadInFlightTurn && !createdStoredId && !lostRows(queueRef.current).length) {
          const read = (path: string) => sendHttp('GET', path)
          const mode = options.busyMode ?? (await profileBusyMode(read, profile))
          const heard = mode === 'queue' ? '' : (await options.voiceWords.words.catch(() => '')).trim()
          if (heard) {
            await continueConnection(sid)
            const taken = await sendIntoRunningTurn(sendRpc, read, sid, heard, profile, mode, sessionAuthority)
            if (taken === 'steer' || taken === 'redirect' || taken === 'stopped') {
              dispatch({ type: 'retext', key, text: heard, attachments: [] })
              dispatch({ type: 'corrected', key, steer: taken === 'steer' })
              setTakeover(null)
              return null
            }
            replyEnded = taken === 'interrupted' || taken === 'idle'
          }
        }
        // A message with files can't go into the running reply, which takes text alone. With Interrupt it stops that reply
        // and goes next instead (`interrupt_admission_id`, hermes-agent 71ee94d9a1): Hermes keeps the message first, then
        // stops only the turn named here, before the upload. With Steer or Queue, while Hermes compresses the chat or
        // waits on the user, and on `hermes dashboard`, it waits its turn.
        // Named once: the same message sent again on a reopened chat never stops a later turn.
        const turnNamed = transcriptRef.current.turnAdmission
        if (sessionAuthority && attachments.length && !options.voiceWords && !options.spoken && hadInFlightTurn && !createdStoredId && !lostRows(queueRef.current).length && stops === undefined) {
          stops = null
          const stored = chatRef.current.storedId
          const mode = options.busyMode ?? (await profileBusyMode(path => sendHttp('GET', path), profile))
          // One that can't be read stops nothing: the message waits, which loses nothing.
          if (mode === 'interrupt' && !isCompressing(stored ? keyOf(stored, profile, host) : null)) stops = await interruptibleAdmission(sendRpc, sid, profile).catch(() => null)
        }
        if (attachments.length) uploaded ??= await upload()
        held = uploaded?.heldImagePaths ?? []
        // A voice message is bound to this chat's session from here, so the words still being transcribed follow it here
        // whichever chat is shown when they come (a voice message once landed in the chat switched to meanwhile).
        let words = wire ?? trimmed
        if (options.voiceWords) {
          const heard = await options.voiceWords.words.catch(() => '')
          words = voicePromptText(options.voiceWords.seconds, heard)
          dispatch({ type: 'retext', key, text: words })
          // A turn may have started there while Hermes transcribed it: Hermes queues it behind that turn.
          joinsRunningTurn = !replyEnded && turnAhead()
        }
        const params: Record<string, unknown> = { session_id: sid, text: promptText(words, uploaded?.references ?? []) }
        if (profile) params.profile = profile
        if (sessionAuthority) params.submission_id = uuid()
        if (uploaded?.images.length) params.attachments = uploaded.images
        if (stops) {
          params.interrupt_admission_id = stops
          const mine = params.submission_id as string
          stopping = mine
          setNextUp(sends => [...sends.slice(-7), mine])
        }
        await continueConnection(sid)
        // Into a running turn on the Webapp, the chat's busy mode decides (busyMode.ts): the Webapp queues every
        // send, and `hermes dashboard` applies the mode to the send itself (except explicit /steer or /queue overrides).
        // Files never go into the turn: they stop it (`stops`, above) or wait their turn.
        // A call's ordinary request is the NEXT turn. A turn that started while the mic was open
        // must not inherit a typed composer's steer/interrupt setting. Explicit job controls are separate.
        const sendMode = options.busyMode ?? (options.spoken ? 'queue' : undefined)
        const busyCandidate = transcriptRef.current.running || hadInFlightTurn
        // The TUI gateway itself applies busy mode, including when its start event is still in flight.
        if (!sessionAuthority && options.spoken && sendMode === 'queue') params.queued = true
        if (sessionAuthority && !createdStoredId && !attachments.length && busyCandidate && !lostRows(queueRef.current).length) {
          const taken = await sendIntoRunningTurn(sendRpc, path => sendHttp('GET', path), sid, params.text as string, profile, sendMode)
          if (taken === 'steer' || taken === 'redirect' || taken === 'stopped') {
            dispatch({ type: 'corrected', key, steer: taken === 'steer' })
            setTakeover(null)
            return null
          }
          if (taken === 'interrupted' || taken === 'idle') joinsRunningTurn = false
        } else if (!sessionAuthority && !createdStoredId && !attachments.length && busyCandidate) {
          if (sendMode === 'queue') {
            params.queued = true
          } else if (sendMode === 'steer' || sendMode === 'interrupt') {
            const taken = await sendIntoRunningTurn(sendRpc, path => sendHttp('GET', path), sid, params.text as string, profile, sendMode, false)
            if (taken === 'steer' || taken === 'redirect' || taken === 'stopped') {
              dispatch({ type: 'corrected', key, steer: taken === 'steer' })
              setTakeover(null)
              return null
            }
          }
        }
        const preview = titlePreview(attachments)
        if (preview) params.title_preview = preview
        // Where it was sent from, for its turn's line (the phone's TurnSurface).
        const reportedText = params.text as string
        const reportedFor = sid
        reported = { sid: reportedFor, text: reportedText, send: null }
        const surfaceSend = await reportTurnSurface(reportedFor, reportedText, options.spoken ? 'spoken' : 'typed', readsRepliesAloud(), host)
        reported.send = surfaceSend
        const submit = async () => {
          let receipt: { status?: unknown; admission_id?: unknown; forwarded?: unknown; voice_stopped?: unknown } | null
          try {
            receipt = await sendRpc('prompt.submit', params)
          } catch (e) {
            // An older Hermes that doesn't know `title_preview` or `queued` gets the message without the refused key.
            if (preview && 'title_preview' in params && String(e instanceof Error ? e.message : e).includes('title_preview')) {
              delete params.title_preview
              receipt = await sendRpc('prompt.submit', params)
            } else if ('queued' in params && refusesUnknownParam(e, 'queued')) {
              // A legacy host may otherwise turn an ordinary call request into an interrupt.
              if (options.spoken && (busyCandidate || transcriptRef.current.running)) throw e
              delete params.queued
              receipt = await sendRpc('prompt.submit', params)
            } else if ('interrupt_admission_id' in params && ((e instanceof GatewayError && e.reason === 'invalid_params') || refusesUnknownParam(e, 'interrupt_admission_id'))) {
              // A Hermes from before it (1.0.7) admitted nothing: under the same submission id, the message waits its turn.
              delete params.interrupt_admission_id
              receipt = await sendRpc('prompt.submit', params)
            } else {
              throw e
            }
          }
          // It stopped the reply, so it's next and stays in the chat, not in the dock. A turn that began during the upload
          // wasn't the one named: Hermes left it running, and the message waits behind it.
          if ('interrupt_admission_id' in params) {
            const now = transcriptRef.current.turnAdmission
            joinsRunningTurn = now !== turnNamed && now !== stops && now !== receipt?.admission_id
          }
          if (stops && joinsRunningTurn) setNextUp(sends => sends.filter(id => id !== params.submission_id))
          // A bare stop phrase ended the chat's Local Live voice chat: nothing was admitted, so no turn settles the row.
          if (receipt?.voice_stopped === true) {
            turnSurfaceNotSent(reportedFor, reportedText, surfaceSend)
            // Pictures held for it would ride on the next message.
            if (sid && held.length) await releaseHeldImages(sendRpc, sid, profile, held)
            dispatch({ type: 'corrected', key, steer: false })
            return
          }
          // Hermes has the message: the marks that went with it come down (turnSurface.ts).
          turnSurfaceSent(reportedFor, reportedText, surfaceSend)
          // On `hermes dashboard`, a mid-turn send Hermes steered or redirected in place settles its bubble now.
          if (!sessionAuthority && (receipt?.status === 'steered' || receipt?.status === 'redirected')) {
            dispatch({ type: 'corrected', key, steer: receipt.status === 'steered' })
            return
          }
          // The Webapp's queue took it behind the running turn: it waits in the dock until its turn starts.
          // `hermes dashboard` forwards a send into a turn the gateway runs to the gateway's queue: it waits
          // there too, where the plugin's reads keep it (liveWork.ts).
          // The receipt came after a failed reconnect. With no live
          // subscription there's no start to settle a pending or held row.
          // The next successful read supplies the authoritative queue.
          if (!liveId.current && check.failed() && transcriptRef.current.items.some(item => item.key === key)) {
            dispatch({ type: 'corrected', key, steer: false })
            return
          }
          const forwarded = !sessionAuthority && receipt?.forwarded === true
          if ((forwarded || (sessionAuthority && joinsRunningTurn)) && receipt?.status === 'queued' && typeof receipt.admission_id === 'string' && receipt.admission_id) {
            const admission = receipt.admission_id
            dispatch({ type: 'held', key, admission })
            if (forwarded) heldAt.current.set(admission, Date.now())
            if (forwarded) setQueue(rows => (rows.some(row => row.admissionId === admission) ? rows : [...rows, forwardedRow(admission, options.voiceWords ? words : trimmed, rows)]))
          }
        }
        /** Hermes cleared the chat's runtime: resumed by its stored id, which still finds it, the message goes once more. */
        const resumedAfterReap = async (e: unknown): Promise<boolean> => {
          const stored = chatRef.current.storedId
          if (!isRuntimeGone(e) || createdStoredId || uploaded || !stored || liveId.current !== sid) return false
          const resume: Record<string, unknown> = { session_id: stored, cols: 96, source: 'desktop', omit_messages: true }
          if (profile) resume.profile = profile
          const result = await sendRpc<ResumeResult>('session.resume', resume).catch(() => null)
          if (!result?.session_id || liveId.current !== sid) return false
          liveId.current = result.session_id
          sid = result.session_id
          params.session_id = result.session_id
          // The reaped runtime's cache went with it: the new one's resume says what's warm now.
          const cache = promptCacheReading({ usage: (result.info as { usage?: unknown } | undefined)?.usage })
          setChat(c => ({ ...c, liveId: result.session_id, profile, storedId: result.stored_session_id ?? c.storedId, ...usageOf(result.info), cacheWarmUntil: applyPromptCache(c.cacheWarmUntil, cache) }))
          return true
        }
        /** This connection never opened the chat (a reconnect since): resumed on it, the same message goes once more (notifier#1433). */
        const resumedOnThisConnection = async (e: unknown): Promise<boolean> => {
          if (!sessionAuthority || !asksForResume(e) || liveId.current !== sid) return false
          const resume: Record<string, unknown> = { session_id: sid, cols: 96, source: 'desktop', omit_messages: true }
          if (profile) resume.profile = profile
          const result = await sendRpc<ResumeResult>('session.resume', resume).catch(() => null)
          if (!result?.session_id || liveId.current !== sid) return false
          if (result.session_id !== sid) {
            // Answered under another live id: the message goes to that one.
            liveId.current = result.session_id
            sid = result.session_id
            params.session_id = result.session_id
            setChat(c => ({ ...c, liveId: result.session_id }))
          }
          return true
        }
        try {
          await submit()
        } catch (e) {
          if (await resumedOnThisConnection(e)) {
            await submit()
            setTakeover(null)
            return createdStoredId
          }
          if (await resumedAfterReap(e)) {
            await submit()
            setTakeover(null)
            return createdStoredId
          }
          if (!isSessionNotOwned(e)) throw e
          // Another app holds the chat. Taking it over waits out a reply it's running, then the message goes (#304, #1061).
          const surface = refusalDetails(e instanceof Error ? e.message : String(e)).surface
          if (!options.takeOver && !takesOverAutomatically()) {
            // The words go back to the composer and the offer says why; Take over sends them.
            setTakeover({ surface, busy: false })
            notNext()
            discardTurnSurface(reportedFor, reportedText, e, surfaceSend)
            if (held.length) await releaseHeldImages(sendRpc, sid, profile, held)
            dispatch({ type: 'withdrawn', key })
            return false
          }
          const forChat = sid
          dispatch({ type: 'notice', text: takingOverMessage(owner(surface)), tone: 'info' })
          const end = await runTakeover(() => takeOverChat(forChat), {
            surface,
            waitMs: options.takeOver ? CALL_TAKEOVER_WAIT_MS : undefined,
            keepWaiting: () => liveId.current === forChat
          })
          if (!end) {
            // The takeover was left: the message didn't go, and its marks stay on the page. The plugin forgets
            // its report too, as for the offer: Hermes never had these words (#899).
            notNext()
            discardTurnSurface(reportedFor, reportedText, e, surfaceSend)
            return false
          }
          if (end.kind === 'failed') {
            // Forgotten with Hermes' own refusal, as above: the takeover's words name no refused send (#899).
            discardTurnSurface(reportedFor, reportedText, e, surfaceSend)
            reported = null
            throw new Error(end.message)
          }
          await submit()
        }
        setTakeover(null)
        return createdStoredId
      } catch (e) {
        notNext()
        // The words go back to the composer; the chat now open gets nothing.
        if (e instanceof ChatMovedOn) return false
        // Under the chat the report was made in, which a reap-resume may have replaced since (#899).
        if (reported) discardTurnSurface(reported.sid, reported.text, e, reported.send)
        // Pictures held for this message would ride on the next one.
        if (sid && held.length) await releaseHeldImages(sendRpc, sid, profile, held)
        dispatch({ type: 'failed', error: e instanceof Error ? e.message : String(e), key })
        return false
      } finally {
        submitting.current.delete(key)
      }
    },
    [profile, sessionAuthority, openSettled, sessionFor, takeOverChat, respondConnection, sendRpc, sendHttp, host]
  )

  const stop = useCallback(async () => {
    const sid = liveId.current
    if (!sid) return
    try {
      // The Webapp names the turn it stops (turnControl.ts).
      await turnControl(gateway.rpc, 'session.interrupt', sid, { profile, authority: sessionAuthority })
    } catch (e) {
      dispatch({ type: 'event', event: { type: 'error', payload: { message: e instanceof Error ? e.message : String(e) } } })
    }
  }, [profile, sessionAuthority])

  /**
   * Runs a typed `/command`: Conduit's own, else Hermes' `slash.exec` (`command.dispatch` when that turns it down).
   * `botChat`: the chat is a bot's one Bot Chat, which never resets, so `/new` compacts it instead.
   */
  const command = useCallback(
    async (text: string, commands: SlashCommand[] = [], options: { botChat?: boolean; mentionNote?: (text: string) => string } = {}): Promise<CommandOutcome> => {
      const asTyped = text.trim()
      let typed = asTyped
      let { name, arg } = parseSlashCommand(typed)
      /** A Bot Chat's /new says why it compacts, under what was typed; shown after the compaction reads the history again, which would drop it. */
      let compactNote: string | null = null
      /** The chat the command runs in, and whether it's still the one shown when a note comes. */
      let owner = chatRef.current.storedId
      const shownAtStart = shownChat.current
      const note = (command: string, text: string, format: 'plain' | 'markdown') => {
        const ownKey = owner ? keyOf(owner, profile, host) : null
        // Drawn while its chat is on screen, also after leaving it and coming back (dispatching keeps it for the chat too).
        if (shownChat.current === shownAtStart || (ownKey && notesKey.current === ownKey)) dispatch({ type: 'output', command, text, format })
        // Another chat is on screen: kept for its own, drawn when that opens (issue 3394).
        else if (ownKey) addChatNote(ownKey, { command, text, format })
      }
      const showCompactNote = () => compactNote && note(asTyped, compactNote, 'plain')
      const output = (body: string, format: 'plain' | 'markdown' = 'plain') => note(typed, body, format)
      const failed = (e: unknown) => dispatch({ type: 'notice', text: t('Command failed: {reason}', { reason: message(e) }), tone: 'error' })
      switch (name) {
        case 'new':
        case 'reset':
        case 'clear':
          if (!options.botChat) return { kind: 'new' }
          // A Bot Chat is one continuous conversation: it compacts, whatever follows the command.
          compactNote = t(
            'Bot chats never reset, so this one is compacted instead: Hermes carries on from a summary with fresh context, and keeps its memory and skills. For a separate chat, start one in Chats.'
          )
          typed = '/compress'
          ;({ name, arg } = parseSlashCommand(typed))
          break
        case 'help':
        case 'commands':
          output(helpText(commands), 'markdown')
          return { kind: 'done', created: null }
        case 'restart':
          return { kind: 'restart' }
        case 'stop': {
          // The reply, then this chat's background processes: what Hermes' own /stop means.
          const sid = liveId.current
          if (!sid) {
            output(t('Nothing was running.'), 'markdown')
            return { kind: 'done', created: null }
          }
          const lines: string[] = []
          if (transcriptRef.current.running) {
            await stop()
            lines.push(t('Stopped the reply.'))
          }
          try {
            const result = await gateway.rpc<{ killed?: number }>('process.stop', profile ? { session_id: sid, profile } : { session_id: sid })
            if ((result.killed ?? 0) > 0) lines.push(t('Background processes stopped: {count}', { count: result.killed ?? 0 }))
          } catch (e) {
            if (!isMissingMethod(e)) lines.push(t('Command failed: {reason}', { reason: message(e) }))
          }
          output(lines.length ? lines.join('\n\n') : t('Nothing was running.'), 'markdown')
          return { kind: 'done', created: null }
        }
      }
      if (name === 'model' && !arg && isDraft()) return { kind: 'model', created: null }
      // `/steer <message>` and `/queue <message>`: Hermes' slash.exec refuses both for an app's chat, so the
      // composer sends the words itself, with that one send's mode (slash.ts composerSlash, busyMode.ts).
      // Its note needs no session: a bare `/queue` in a draft chat creates nothing.
      const composer = composerSlash(name, arg)
      if (composer?.type === 'note') {
        output(composer.text)
        return { kind: 'done', created: null }
      }
      // `/queue`, `/queue list`, `rm N`, `edit N …`, `clear`, `move`: on the chat's queue, as the dock's own verbs (queueSlash.ts).
      if (composer?.type === 'queue') {
        const verbs = queueVerbsRef.current
        const pinned = liveId.current
        const sends = (text: string) => options.mentionNote?.(text) ?? text
        output(await applyQueuePlan(composer.plan, { rows: queueRef.current, cancel: row => verbs.cancel(row, pinned), edit: (row, text) => verbs.edit(row, sends(text)), sends }))
        return { kind: 'done', created: null }
      }
      let sid = liveId.current
      let created: string | null = null
      const done: CommandOutcome = { kind: 'done', created: null }
      try {
        if (!sid) {
          const made = await sessionFor()
          sid = made.sid
          created = made.storedId
          owner = made.storedId ?? owner
          done.created = created
        }
      } catch (e) {
        if (!(e instanceof ChatMovedOn)) failed(e)
        return { kind: 'unsent' }
      }
      const scoped = (params: Record<string, unknown>) => (profile ? { ...params, profile } : params)

      if (name === 'model' && !arg) return { kind: 'model', created }

      // `/steer <message>` and `/queue <message>`, the message itself: sent with that one send's mode.
      if (composer) {
        const went = await send(composer.text, [], composer.text, { busyMode: composer.mode })
        return went === false ? { kind: 'unsent' } : done
      }

      // Side agents answer on the chat as an event; through slash.exec the answer would be lost.
      if ((name === 'btw' || name === 'background' || name === 'bg') && arg) {
        try {
          await gateway.rpc(name === 'btw' ? 'prompt.btw' : 'prompt.background', scoped({ session_id: sid, text: arg }))
          if (owner) sideAgents.current.set(sid, keyOf(owner, profile, host))
          output(
            name === 'btw'
              ? t('Answering from a snapshot of this chat. The answer will appear here.')
              : t('Started in the background. The answer will appear here.'),
            'markdown'
          )
          return done
        } catch (e) {
          if (!isMissingMethod(e)) {
            failed(e)
            return done
          }
        }
      }

      // Never through slash.exec, which the Webapp refuses for /compress: Hermes' own route, as the phone sends it.
      if (name === 'compress' || name === 'compact') {
        // One compression at a time for a chat, as the phone keeps it: another is answered, not sent into Hermes' refusal.
        const compressKey = owner ? keyOf(owner, profile, host) : null
        if (isCompressing(compressKey)) {
          showCompactNote()
          output(t('Compression is already in progress for this conversation.'))
          return done
        }
        const ended = beginCompressing(compressKey)
        try {
          const outcome = await compressChat(gateway.rpc, gateway.http, sid, profile, sessionAuthority, arg)
          // Hermes goes on compressing after the call (its wait for the host ran out): the line stays until it says it's done.
          if ((outcome as { status?: unknown } | null)?.status === 'pending') hermesCompressing(compressKey, sid)
          else {
            hermesCompressed(compressKey)
            await reloadHistory()
            // The ring shows the window the compression left, not the one before it (on the session the read landed).
            readContext(liveId.current ?? sid)
          }
          showCompactNote()
          output(compressionNote(outcome))
          return done
        } catch (e) {
          // Only a gateway with neither route takes it through slash.exec.
          if (!isMissingMethod(e)) {
            showCompactNote()
            // One running elsewhere (another window, the phone, an automatic one) is said as the phone says it.
            if (compressionAlreadyRunning(e)) output(t('Compression is already in progress for this conversation.'))
            else failed(e)
            return done
          }
        } finally {
          ended()
        }
      }

      // Never through slash.exec, which Hermes refuses both for an app's chat (issue 987): its own reload calls, as the phone sends them.
      const reload = reloadAsked(name, arg)
      if (reload) {
        try {
          if (reload.verb === 'mcp') output(await reloadMcp(gateway.rpc, sid, reload.arg))
          else {
            output(await reloadSkills(gateway.rpc, sid, profile))
            // New skill commands show in the suggestions.
            catalogChanged()
          }
          return done
        } catch (e) {
          // Only a gateway without the call takes it through slash.exec.
          if (!isMissingMethod(e)) {
            const unavailable = reload.verb === 'mcp' ? mcpReloadFailure(e) : null
            if (unavailable) output(unavailable)
            else failed(e)
            return done
          }
        }
      }

      // `/undo [N]` (Edit and resend, and a typed one) and `/retry`: never through slash.exec, which the
      // session authority refuses for an app's chat (`unsupported_command`, issue 1619). The authority
      // takes them back with its `session.mutate` rewind (issue 1947: `session.undo` is `-32601` there);
      // an older gateway keeps `session.undo` — one user turn per call, as Hermes' clients run both.
      if (name === 'undo' || name === 'retry') {
        const retry = name === 'retry'
        const turns = retry ? (arg.trim() ? null : 1) : undoCount(arg)
        const back = turns === null ? null : undoTarget(transcriptRef.current.items, turns)
        if (turns !== null && (back || sessionAuthority)) {
          try {
            const answer = sessionAuthority
              ? await rewindChat(
                  gateway.rpc,
                  gateway.http,
                  owner ?? sid,
                  profile,
                  turns,
                  back?.text ?? '',
                  back ? (back.rowId ?? null) : undefined,
                  resumeSettled,
                  retry
                )
              : await undoChat(gateway.rpc, sid, profile, turns, back!.text, retry ? 'retry' : 'undo')
            await reloadHistory()
            if (!answer.removed) {
              output(retry ? t('Nothing to retry.') : t('Nothing to undo.'))
              return done
            }
            // Retry sends the same words again, as Hermes' own /retry does; Edit hands them to the composer.
            if (retry) {
              await send(answer.message, [], answer.message)
              return done
            }
            return { kind: 'prefill', text: answer.message, created }
          } catch (e) {
            // Only a gateway without the call takes it through slash.exec.
            if (!isMissingMethod(e)) {
              // An earlier call of the same `/undo N` may have landed: the chat is read again, so it draws what Hermes kept.
              await reloadHistory().catch(() => undefined)
              failed(e)
              return done
            }
          }
        }
      }

      let result: SlashResult | null
      let current = typed
      for (let hops = 0; ; hops++) {
        try {
          const parsed = parseSlashCommand(current)
          let raw: unknown
          try {
            raw = await gateway.rpc('slash.exec', scoped({ session_id: sid, command: current }))
          } catch (e) {
            if (!wantsDispatch(e)) throw e
            raw = await gateway.rpc('command.dispatch', scoped({ session_id: sid, name: parsed.name, arg: parsed.arg }))
          }
          result = parseSlashResult(raw)
        } catch (e) {
          showCompactNote()
          failed(e)
          return done
        }
        if (result?.type !== 'alias' || hops >= 2) break
        current = `/${result.target.replace(/^\/+/, '')}${parseSlashCommand(current).arg ? ` ${parseSlashCommand(current).arg}` : ''}`
      }
      if (!result) {
        showCompactNote()
        return done
      }
      // What ran, past any alias Hermes resolved it through (hermes-conduit 3850).
      const ran = parseSlashCommand(current)
      // /undo, /retry and /compress change the history Hermes keeps: read it again.
      const rewrites = ['undo', 'retry', 'compress', 'compact'].includes(ran.name)
      switch (result.type) {
        case 'alias':
          showCompactNote()
          return done
        case 'output':
          if (rewrites) await reloadHistory()
          // A gateway without skills.reload rescanned through slash.exec: new skill commands show too.
          if (reload?.verb === 'skills') catalogChanged()
          // A typed `/approvals <mode>` wrote the profile's mode: every chat in the profile reads it again,
          // as a Settings save makes them (the gateway listener sends no session info for it).
          if (ran.name === 'approvals' && ran.arg) noteApprovalModeSaved(profile ?? '')
          showCompactNote()
          if (result.output) output(result.output)
          return done
        case 'prefill':
          await reloadHistory()
          showCompactNote()
          if (result.notice) dispatch({ type: 'notice', text: result.notice })
          return { kind: 'prefill', text: result.message, created }
        case 'send':
          if (rewrites) await reloadHistory()
          showCompactNote()
          if (result.notice) dispatch({ type: 'notice', text: result.notice })
          await send(result.display ?? result.message, [], result.message)
          return done
      }
    },
    [profile, host, sessionAuthority, sessionFor, reloadHistory, readContext, send, stop, isDraft]
  )

  /** A line in the chat from Conduit itself (a refusal, say), as a command's notice shows. */
  const notice = useCallback((text: string, tone: 'error' | 'info' = 'info') => dispatch({ type: 'notice', text, tone }), [])

  /** A `config.set` on this chat's session, its answer's info folded in. */
  /** Words a call put into the running reply (a correction): shown in the chat as the user's, where Hermes keeps them. */
  // A redirected correction joins the running reply as a steer; a queued one is a new
  // turn when the chat is free (issue 526).
  const noteCorrection = useCallback(
    (text: string, redirected = false) =>
      dispatch({ type: 'event', event: { type: 'user.message', payload: redirected ? { text, display_kind: 'steer' } : { text } } }),
    []
  )

  const configure = useCallback(
    async (key: string, value: unknown, extra: Record<string, unknown> = {}) => {
      const sid = liveId.current
      if (!sid) throw new Error(t('Not connected.'))
      const params: Record<string, unknown> = { key, value, session_id: sid, ...extra }
      if (profile) params.profile = profile
      const result = await gateway.rpc<{
        info?: ChatInfo | null
        confirm_required?: boolean | null
        confirm_message?: string | null
        deferred?: boolean | null
        value?: unknown
      }>('config.set', params)
      if (result.info) setChat(c => ({ ...c, ...chatSettings(result.info) }))
      return result
    },
    [profile]
  )

  /** Switches the chat's model; a pick Hermes guards (an expensive model) asks first. */
  const setModel = useCallback(
    async (model: string, provider: string, confirmed = false): Promise<ModelSwitch> => {
      if (!(await createSettled())) return { kind: 'failed', message: t('Not connected.') }
      if (isDraft()) {
        pickDraft({ model, provider })
        return { kind: 'switched', deferred: false }
      }
      // The session authority takes a model pick as a `model` mutation, and refuses `config.set model` by name.
      const pickOnAuthority = async (): Promise<ModelSwitch> => {
        const sid = liveId.current
        if (!sid) throw new Error(t('Not connected.'))
        const pick = await authorityModelPick(gateway.rpc, gateway.http, sid, profile, model, provider, confirmed)
        if (pick.confirmRequired) {
          const words = pick.confirmMessage || t('Hermes did not accept the model switch.')
          return confirmed ? { kind: 'failed', message: words } : { kind: 'confirm', message: words }
        }
        setChat(c => ({ ...c, model: pick.model, provider }))
        return { kind: 'switched', deferred: pick.deferred }
      }
      if (sessionAuthority) {
        try {
          return await pickOnAuthority()
        } catch (e) {
          return { kind: 'failed', message: message(e) }
        }
      }
      try {
        const result = await configure('model', `${model} --provider ${provider} --session`, confirmed ? { confirm_expensive_model: true } : {})
        if (result.confirm_required) {
          const words = result.confirm_message || t('Hermes did not accept the model switch.')
          return confirmed ? { kind: 'failed', message: words } : { kind: 'confirm', message: words }
        }
        if (!result.info) setChat(c => ({ ...c, model, provider }))
        return { kind: 'switched', deferred: result.deferred === true }
      } catch (e) {
        // Sent before the socket said it's the authority's: once more as its mutation.
        if (/use_session_mutation_model/.test(message(e))) {
          try {
            return await pickOnAuthority()
          } catch (again) {
            return { kind: 'failed', message: message(again) }
          }
        }
        return { kind: 'failed', message: message(e) }
      }
    },
    [configure, profile, sessionAuthority, isDraft, pickDraft, createSettled]
  )

  const setReasoning = useCallback(
    async (effort: string) => {
      if (!(await createSettled())) return
      if (isDraft()) {
        pickDraft({ reasoning: effort })
        return
      }
      await configure('reasoning', effort)
      setChat(c => ({ ...c, reasoning: effort }))
    },
    [configure, isDraft, pickDraft, createSettled]
  )

  const setSpeed = useCallback(
    async (speed: 'normal' | 'fast' | 'ultrafast') => {
      if (!(await createSettled())) return
      if (isDraft()) {
        pickDraft({ speed })
        return
      }
      await configure('fast', speed)
      setChat(c => ({ ...c, speed }))
    },
    [configure, isDraft, pickDraft, createSettled]
  )

  const setYolo = useCallback(
    async (on: boolean) => {
      // Hermes runs every chat without asking while the profile's mode is off; the chat's switch can't change that.
      if (approvalsOff(chatWithModeRef.current.approvalMode)) return
      if (!(await createSettled())) return
      if (isDraft()) {
        pickDraft({ yolo: on })
        return
      }
      await configure('yolo', on ? '1' : '0')
      setChat(c => ({ ...c, yolo: on }))
    },
    [configure, isDraft, pickDraft, createSettled]
  )

  /**
   * Sets the chat's profile's approval mode (`approvals.mode`) from the model panel, as Settings saves it:
   * through the profile's config, which every Hermes takes, so a Bot Chat writes its bot's profile and a
   * new chat its own before its first send. Every chat in the profile reads it again (onApprovalModeSaved).
   */
  const setApprovalMode = useCallback(
    async (mode: ApprovalMode) => {
      await updateConfig((method, path, body) => gateway.http(method, path, body), profile ?? '', config => withValue(config, 'approvals.mode', mode))
      setProfileApprovalMode(mode)
      noteApprovalModeSaved(profile ?? '')
    },
    [profile]
  )

  /**
   * Moves the open chat to another folder on the Hermes host (the composer's
   * folder chip): Hermes keeps the folder with the chat and takes it mid-turn
   * too, as Move to Project and the phone's Change Folder do. Hermes' refusal
   * is thrown for the window to say.
   */
  const setFolder = useCallback(
    async (cwd: string) => {
      const stored = chatRef.current.storedId
      if (!stored) throw new Error(t('Not connected.'))
      await moveChat(gateway.rpc, gateway.http, stored, profile, cwd, sessionAuthority)
      if (chatRef.current.storedId === stored) setChat(c => ({ ...c, cwd }))
    },
    [profile, sessionAuthority]
  )

  /** Runs one of the queue dock's verbs on the open chat; Hermes' refusal is thrown for the dock to say. */
  const queueVerb = useCallback(async <T = Record<string, unknown>>(method: string, row: QueuedPrompt, extra: Record<string, unknown> = {}, pinned?: string | null): Promise<T> => {
    // A typed `/queue clear` pins the chat it began in, so a switch mid-batch can't send the rest elsewhere.
    const sid = pinned ?? liveId.current
    if (!sid) throw new Error(t('Not connected to Hermes.'))
    const params: Record<string, unknown> = { session_id: sid, admission_id: row.admissionId, ...extra }
    // Another profile's chat (a Bot Chat) is found only under its profile: without it Hermes answers not_found.
    // A Webapp that takes no profile on these verbs refuses it before anything runs, and gets them without it:
    // the contract's refusals all come before the verb acts, so the resend can't act twice.
    let result: T
    try {
      result = await gateway.rpc<T>(method, profile ? { ...params, profile } : params)
    } catch (e) {
      if (!profile || !(e instanceof GatewayError) || (e.reason ?? e.message) !== 'invalid_params') throw e
      result = await gateway.rpc<T>(method, params)
    }
    if (liveId.current === sid) setQueue(rows => rows.filter(r => r.admissionId !== row.admissionId))
    return result
  }, [profile])

  /** Remove from queue: it never runs. */
  const cancelQueued = useCallback(
    async (row: QueuedPrompt, pinned?: string | null) => {
      await queueVerb('prompt.cancel', row, {}, pinned)
      dispatch({ type: 'dropped', admission: row.admissionId })
    },
    [queueVerb]
  )

  /** Edit: Hermes queues the new words at the back of the line in place of the old ones. */
  const editQueued = useCallback(
    async (row: QueuedPrompt, text: string) => {
      const words = text.trim()
      // Emptied is no edit: Remove from queue withdraws it.
      if (!words || words === removeVoiceText(row.text).trim()) return
      const receipt = await queueVerb<{ admission_id?: unknown }>('prompt.replace_queued', row, { submission_id: uuid(), text: words })
      if (typeof receipt?.admission_id === 'string' && receipt.admission_id) {
        dispatch({ type: 'edited', admission: row.admissionId, edited: receipt.admission_id, text: words })
      } else dispatch({ type: 'dropped', admission: row.admissionId })
    },
    [queueVerb]
  )

  /** The dock's Remove from queue and Edit, for a typed `/queue rm` and `/queue edit` (the command runs above them). */
  const queueVerbsRef = useRef({ cancel: cancelQueued, edit: editQueued })
  queueVerbsRef.current = { cancel: cancelQueued, edit: editQueued }

  /** Send now: into the running turn, as a steer; it never also runs as its own. */
  const sendQueuedNow = useCallback(
    async (row: QueuedPrompt) => {
      await queueVerb('prompt.steer_queued', row)
      dispatch({ type: 'released', admission: row.admissionId })
    },
    [queueVerb]
  )

  /**
   * A queued message's words sent now with `busyMode`, in place of its queue slot: the row leaves the
   * queue in the chat it waits in, then its words go (without the files it named, which Hermes discarded
   * with the row, as Resend does). Returns the words when they didn't go, for the composer: the send
   * failed, or the open chat changed while the row was leaving, so they never land in another chat.
   */
  const sendQueuedAs = useCallback(
    async (row: QueuedPrompt, busyMode: 'steer' | 'interrupt'): Promise<string | null> => {
      const words = resendWords(row.text)
      // The dock offers this only for a row with words; one without stays queued rather than vanish.
      if (!words) return null
      const sid = liveId.current
      await cancelQueued(row, sid)
      if (liveId.current !== sid) return removeVoiceText(words)
      const sent = await send(words, [], undefined, { busyMode })
      return sent === false ? removeVoiceText(words) : null
    },
    [cancelQueued, send]
  )

  /**
   * Steer a queued message into the running reply now, the alternate of the Queue setting. Hermes' own
   * `prompt.steer_queued` where it offers it; a row it refuses `steer` for (a chat it doesn't call
   * interactive, or one that named files) leaves the queue instead, and its words go as a steer send.
   * Returns the words when they didn't go, for the composer.
   */
  const steerQueued = useCallback(
    async (row: QueuedPrompt): Promise<string | null> => {
      if (row.canSendNow) {
        await sendQueuedNow(row)
        return null
      }
      return sendQueuedAs(row, 'steer')
    },
    [sendQueuedNow, sendQueuedAs]
  )

  /**
   * Interrupt the running reply with a queued message now: it leaves the queue and its words go as an
   * interrupt send. Returns the words when they didn't go, for the composer.
   */
  const interruptQueued = useCallback((row: QueuedPrompt) => sendQueuedAs(row, 'interrupt'), [sendQueuedAs])

  /** Discard a turn a restart cut off: Hermes settles it as interrupted and the messages behind it go on. */
  const discardLost = useCallback(
    async (row: QueuedPrompt) => {
      if (row.generation === undefined) throw new Error(t('Hermes didn’t say which turn this was. Reopen the chat and try again.'))
      await queueVerb('prompt.resolve_unknown', row, { execution_generation: row.generation })
      dispatch({ type: 'dropped', admission: row.admissionId })
    },
    [queueVerb]
  )

  /**
   * Resend: discards the cut-off turn and sends its words again as a new
   * message, at the back of the line; its files aren't sent again. Returns
   * the words when they didn't go (a discard with no answer, or one no longer
   * waiting), for the composer, rather than losing them.
   */
  const resendLost = useCallback(
    async (row: QueuedPrompt): Promise<string | null> => {
      const words = resendWords(row.text)
      if (!words) {
        await discardLost(row)
        return null
      }
      try {
        await discardLost(row)
      } catch (e) {
        if (!(e instanceof GatewayError) || refusalMeansSettled(e)) {
          setQueue(rows => rows.filter(r => r.admissionId !== row.admissionId))
          return removeVoiceText(words)
        }
        throw e
      }
      const sent = await send(words)
      return sent === false ? removeVoiceText(words) : null
    },
    [discardLost, send]
  )

  /**
   * A tapback on a reply (null, or the one you have, takes it back): painted
   * at once, saved with `message.react`, then the saved list. A failed save
   * puts your old reaction back and says why. Hermes hands it to the agent
   * with the next message, so nothing is sent now.
   */
  const reactingTo = useRef(new Map<string, number>())
  const react = useCallback(async (key: string, emoji: string | null) => {
    let sid = liveId.current
    const ticket = request.current
    const { storedId: stored, profile } = chatRef.current
    const state = transcriptRef.current
    const target = reactionTarget(state, key)
    const item = state.items.find(i => i.key === key)
    if (!sid || !target || item?.kind !== 'assistant') return
    const previous = item.reactions ?? []
    const mine = previous.find(r => r.author === 'user')
    const pick = emoji && mine?.emoji === emoji ? null : emoji
    const attempt = (reactingTo.current.get(key) ?? 0) + 1
    reactingTo.current.set(key, attempt)
    dispatch({ type: 'reactions', key, reactions: applyingReaction(previous, pick) })
    const current = () => !gone.current && ticket === request.current && reactingTo.current.get(key) === attempt
    const scope = profile ? { profile } : {}
    const save = () => sendRpc<{ row_id?: unknown; reactions?: unknown }>('message.react', {
      session_id: sid, ...scope, author: 'user', emoji: pick, ...target
    })
    // Only an explicit refusal proves the toggle didn't land. A lost answer is not safe to replay.
    const missing = (e: unknown) => e instanceof GatewayError && e.code === 4001 && (
      (e.reason ?? e.message) === 'not_found' || (e.reason == null && e.message.toLowerCase() === 'session not found')
    )
    let retried = false
    try {
      const result = await save().catch(async error => {
        if (!missing(error) || !current() || liveId.current !== sid || !stored || transcriptRef.current.running) throw error
        const resumed = await sendRpc<ResumeResult>('session.resume', {
          session_id: stored, ...scope, cols: 96, source: 'desktop', omit_messages: true
        }).catch(() => null)
        if (!current() || liveId.current !== sid || transcriptRef.current.running || !resumed?.session_id?.trim() ||
            (resumed.stored_session_id != null && resumed.stored_session_id !== stored)) throw error
        sid = resumed.session_id
        liveId.current = sid
        noteChatSession(stored, sid)
        // Another device may have started a turn on the refreshed runtime.
        // Include its prefix now and read back the whole exchange on completion.
        followedLive.current = resumed.running === true
        if (resumed.running === true) {
          gapPending.current = true
          // Even a turn with no delta yet owns its final row, never an earlier reply.
          const drawn = transcriptRef.current
          const joined = { ...drawn, running: true, turnFrom: drawn.items.length }
          dispatch({ type: 'reset', state: withInflight(joined, resumed) })
        }
        setChat(c => ({ ...c, liveId: resumed.session_id }))
        // A reset can hide the old row. Never substitute matching text or a moving newest reply.
        const now = reactionTarget(transcriptRef.current, key)
        if (!('row_id' in target) || !now || !('row_id' in now) || now.row_id !== target.row_id) throw error
        retried = true
        return save()
      })
      if (!current()) return
      const rowId = typeof result?.row_id === 'number' ? result.row_id : undefined
      // "The newest reply" is named when Hermes takes the call: keep the answer only for the reply it still is.
      if ('newest_role' in target && rowId) {
        const now = transcriptRef.current
        const newest = [...now.items].reverse().find(i => i.kind === 'assistant')
        if (now.running || newest?.key !== key) {
          dispatch({ type: 'reactions', key, reactions: previous })
          return
        }
      }
      dispatch({ type: 'reactions', key, reactions: reactionsFrom(result?.reactions), rowId })
    } catch (e) {
      if (!current()) return
      const now = transcriptRef.current.items.find(i => i.key === key)
      const others = (now?.kind === 'assistant' ? (now.reactions ?? []) : []).filter(r => r.author !== 'user')
      dispatch({ type: 'reactions', key, reactions: mine ? [...others, mine] : others })
      const reason = missing(e)
        ? retried ? t('Hermes can’t find this reply. Try a newer reply.') : t('Reopen this chat and try again.')
        : e instanceof Error ? e.message : String(e)
      dispatch({ type: 'notice', text: t("Your reaction wasn't saved. {error}", { error: reason }), tone: 'error' })
    }
  }, [sendRpc])

  /**
   * The stored page before the chat's drawn rows, drawn above them: the reader
   * scrolling to the top of a chat opened bounded asks for it (longChat.ts). A
   * chat opened whole, or one whose pages are all drawn, does nothing.
   */
  const gone = useRef(false)
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
    }
  }, [])
  const loadOlder = useCallback(async () => {
    const at = olderNow.current
    const stored = chatRef.current.storedId
    if (!at?.more || !stored || olderLoading.current !== null) return
    const ticket = request.current
    olderLoading.current = ticket
    setLoadingOlder(true)
    // A seek that is dropped while a page is in flight must not read the rest of the
    // back-log: `seekMore` clears `wanted` as soon as it finds the row or is dropped.
    const seek = wanted.current
    try {
      // A page that draws nothing (hidden rows, or ones the chat already has) reads the one
      // before it, since the reader at the top has no further scroll to ask with.
      let next = at
      for (let page = 0; page < LONG_CHAT_PAGES && next.more; page++) {
        if (seek?.dropped) break
        const got = await olderRows((method, path) => gateway.http(method, path), stored, profile, next.offset)
        // Another chat, a reload, or the pane closed: the rest of the pages are nobody's to draw.
        if (ticket !== request.current || gone.current) return
        // The chat may have written since: a row the page serves twice is drawn once (transcript.ts).
        next = { offset: next.offset + got.rows.length, more: got.more }
        olderNow.current = next
        setOlder(next)
        const held = transcriptRef.current.items.length
        if (got.rows.length) dispatch({ type: 'older', items: fromHistory(got.rows) })
        if (transcriptRef.current.items.length > held) break
      }
    } catch {
      // The rows stay as they are; the next scroll to the top asks again.
    } finally {
      // Still this read's line to end: a chat switch took it over, a reload of this chat (/undo, /retry, /compress, /compact) didn't.
      if (olderLoading.current === ticket) {
        olderLoading.current = null
        setLoadingOlder(false)
      }
    }
  }, [profile, dispatch, transcriptRef])

  /**
   * A row a jump is after — a pin, an artifact's Show in Chat — that the pages
   * read so far may not hold: `found` says whether the transcript has it. The
   * pages before are read until it does or the chat has no more, starting once
   * the chat is open, so a jump asked for as its chat opens waits for it. The
   * caller jumps when its row turns up in the transcript; one wanted row at a
   * time, the newest ask. `missed` runs when the chat has no page left and no
   * such row. The answer drops the seek, so a jump no longer wanted stops
   * the pages being read for it.
   */
  const wanted = useRef<{ found: (items: readonly TranscriptItem[]) => boolean; missed?: () => void; dropped?: boolean } | null>(null)
  const seekMore = useCallback(() => {
    const seek = wanted.current
    if (!seek) return
    if (seek.found(transcriptRef.current.items)) wanted.current = null
    // No pages to read: the chat's first row is in, or it opened whole (or too long to page back).
    // While the open is still in flight, wait: its first page or a live id can still settle.
    // Once it has settled without either (a failed open), there are no pages to read and
    // the jump must be answered, not left pending until another jump or a chat switch.
    else if (olderNow.current ? !olderNow.current.more : liveId.current !== null || (error !== null && !loading && !reopening)) {
      wanted.current = null
      seek.missed?.()
    } else void loadOlder()
  }, [loadOlder, transcriptRef, error, loading, reopening])
  const seekRow = useCallback(
    (found: (items: readonly TranscriptItem[]) => boolean, missed?: () => void) => {
      const seek: NonNullable<typeof wanted.current> = { found, missed }
      wanted.current = seek
      seekMore()
      return () => {
        if (wanted.current === seek) {
          // The page loop checks this flag: a dropped jump stops after the page in flight.
          seek.dropped = true
          wanted.current = null
        }
      }
    },
    [seekMore]
  )
  // Each page read, and the open itself, moves `older`: the wanted row is looked for again.
  useEffect(() => seekMore(), [older, seekMore])

  /**
   * A read of the chat's turn in the gateway on `hermes dashboard` (useLiveWork): its queue into the dock,
   * without buttons; a message of the user's the queue no longer lists back into the chat, since its turn
   * started there; the history read again once the turn it followed there has ended.
   */
  const applyLiveWork = useCallback(
    (work: LiveWork, was: LiveWork, askedAt: number) => {
      if (sessionAuthority) return
      // A send held after the read was asked isn't in it yet: its row stays, and a later read releases it.
      const newer = (admission: string) => (heldAt.current.get(admission) ?? 0) > askedAt
      const waiting = new Set(work.queued.map(row => row.admissionId))
      setQueue(rows => [...work.queued, ...rows.filter(row => row.readOnly && !waiting.has(row.admissionId) && newer(row.admissionId))])
      dispatch({ type: 'queueRead', rows: work.queued.map(row => ({ admission: row.admissionId, sequence: row.sequence })) })
      let settled = false
      for (const held of transcriptRef.current.held ?? []) {
        if (waiting.has(held.admission) || newer(held.admission)) continue
        if (work.started.includes(held.admission)) {
          // Its turn runs there now.
          dispatch({ type: 'started', admission: held.admission })
        } else {
          // It ran and ended between reads, or was withdrawn in the Webapp or Hermes Desktop: the history tells which.
          dispatch({ type: 'dropped', admission: held.admission })
          settled = true
        }
      }
      // A message the last read listed whose turn runs now, that nothing here holds (the chat was reopened
      // while it waited, or another app sent it): its words come in once, from the queue.
      const heldNow = new Set((transcriptRef.current.held ?? []).map(h => h.admission))
      for (const row of was.queued) {
        if (heldNow.has(row.admissionId) || wordsDrawn.current.includes(row.admissionId) || waiting.has(row.admissionId)) continue
        if (work.started.includes(row.admissionId)) {
          dispatch({ type: 'queuedStarted', admission: row.admissionId, text: row.text })
          wordsDrawn.current = [...wordsDrawn.current.slice(-15), row.admissionId]
        } else if (!work.running) {
          // It ran and ended between reads, or was withdrawn: the history tells which. Not while a turn
          // runs there: words drawn above may not be stored yet, and the turn's end reads the history anyway.
          settled = true
        }
      }
      // Holds the read could know of are settled now (released, dropped, or started by an unnamed message.start).
      for (const admission of [...heldAt.current.keys()]) if (!newer(admission) && !waiting.has(admission)) heldAt.current.delete(admission)
      if (!work.running) dispatch({ type: 'liveIdle' })
      if (((was.running && !work.running) || settled) && !transcriptRef.current.running) void reloadHistory(true)
    },
    [sessionAuthority, transcriptRef, reloadHistory]
  )

  /** The chat's live session as it stands: a new chat's is set as its first send makes it, before `chat.liveId` draws. */
  const liveSession = useCallback(() => liveId.current, [])

  /** Removes one of the chat's own notes from the chat and this computer, so no re-read draws it again (issue 3696). */
  const removeNote = useCallback(
    (key: string) => {
      forgetChatNote(key)
      const state = transcriptStore.get()
      const next = withoutChatNote(state, key)
      if (next !== state) transcriptStore.set(next)
    },
    [transcriptStore]
  )

  return {
    /**
     * A stored chat is being opened on this connection. True from the render that starts the open, which
     * `loading` (set inside the open's effect) is not yet: a request sent in that render's effects would
     * reach Hermes ahead of the chat's resume (useCommands). A chat made here opens nothing.
     */
    chatOpening: connected && !!storedId && storedId !== created.current && (loading || openedFor.current !== `${storedId}\n${profile ?? ''}\n${connected}`),
    /**
     * True on the one render that moves to another chat, while the transcript still holds the last one's rows. Drawn
     * there they would all be made again as the new chat's, for nothing: up to 200 ms of it before the open was even
     * sent, and every picture among them read again from the new chat's bot (LiveTranscript draws none).
     */
    switching: rowsFor.current !== rowsKey && !(storedId && storedId === created.current),
    liveSession,
    /**
     * The live session of the chat asked for. In the render that moves to another chat `chat` is still the last one's,
     * whose session would be taken for the next bot's (its browser, desktop issue 2007): none until the open has begun.
     */
    shownSession: (storedId && storedId === created.current) || openedFor.current === `${storedId ?? ''}\n${profile ?? ''}\n${connected}` ? chat.liveId : null,
    removeNote,
    /** The chat compresses now (compress.ts): the composer says so, and Compress Now waits. */
    compressing,
    /**
     * Whether the chat has stored rows before the ones it holds. While it opens, that isn't
     * read yet: a chat long enough to open on its newest page, or one whose length isn't
     * known (it opens that way too, resumeChat), is taken to have them, so the copy kept
     * from its last open draws as it will once the open settles.
     */
    olderRows: older ? older.more : loading && !!chat.storedId && (knownChatLength(chat.storedId) ?? LONG_CHAT_PAGE) >= LONG_CHAT_PAGE,
    seekRow,
    transcriptStore,
    chat: chatWithMode,
    react,
    check,
    checkAgain,
    loading,
    error,
    chatGone,
    send,
    stop,
    command,
    notice,
    setModel,
    setReasoning,
    setSpeed,
    setYolo,
    setApprovalMode,
    setFolder,
    noteCorrection,
    takeover,
    takeOver,
    respondConnection,
    reissueConnection,
    wakeConnection,
    queue,
    applyLiveWork,
    cancelQueued,
    editQueued,
    sendQueuedNow,
    steerQueued,
    interruptQueued,
    discardLost,
    resendLost,
    loadOlder,
    loadingOlder
  }
}

export type DraftPicks = Pick<OpenChat, 'model' | 'provider' | 'reasoning' | 'speed' | 'yolo'>
/** Past this many kept New Chats, the oldest goes: as many as the tab strip holds. */
const KEPT_DRAFTS = 12

/**
 * Keeps a numbered New Chat's picks as it leaves the screen; one without picks, or unnumbered, keeps none. Past
 * KEPT_DRAFTS, the drafts whose tabs have closed go first (`draftOpen`), then the one shown longest ago, so a
 * draft still in the strip keeps its picks (desktop#661).
 */
export function keepDraft(kept: Map<string, DraftPicks>, key: string | null, picks: DraftPicks, draftOpen?: (draft: number) => boolean) {
  if (!key || key.startsWith('\n') || !Object.keys(picks).length) return
  kept.delete(key)
  kept.set(key, picks)
  if (kept.size <= KEPT_DRAFTS) return
  for (const old of [...kept.keys()]) {
    if (kept.size <= KEPT_DRAFTS) return
    if (old !== key && !draftOpen?.(Number(old.split('\n')[0]))) kept.delete(old)
  }
  while (kept.size > KEPT_DRAFTS) kept.delete(kept.keys().next().value!)
}

/** The picks a numbered New Chat left with, taken back as it shows again; none for one never seen. */
function takeDraft(kept: Map<string, DraftPicks>, key: string | null): DraftPicks {
  if (!key) return {}
  const picks = kept.get(key)
  kept.delete(key)
  return picks ? { ...picks } : {}
}
