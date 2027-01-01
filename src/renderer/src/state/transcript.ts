/**
 * A chat's transcript as the window draws it: the stored history from
 * `session.resume`, then the live turn's events folded in as they arrive.
 * Pure functions, so the tests can play a turn's events through them.
 */
import { cleanUserText, sentUserText, isContextEngineSummary, joinClipParts, liftClipHints, removeVoiceText, withoutCompaction, type Attachment } from './text'

export { isContextEngineSummary, withoutCompaction }
import { isPlanTool, parsePlan, type Plan } from './plan'
import { t } from '../../../shared/i18n'
import { sideAgentNote } from './slash'
import { newNoteKey } from './chatNotes'
import { isQuestion } from './stepSummaries'
import { SHOW_TOOL, boardFrom, type Board } from './boards'
import { appliedOver, connectionFrom, type ConnectionCard } from './connections'
import { TIMELINE_KINDS, delegationReport, timelineNotice, type DelegationEntry } from './timeline'
import { silenceShown, streamShown, withoutLead } from './silence'
import { shownToolName } from './liveDoing'
import { movedToBackground, stepLimit, stepProgress, type StepLimit, type StepProgress } from './stepLimit'
import { lookedAt } from './lookedAt'
import { connectorEvent, type ConnectorEvent } from './connectorEvents'
import { handoffNote, type HandoffNote } from './handoffNotes'
import { askAnswer, askStatus, holdsNote, peerFact, quotedWords, steerWords, withoutNewerRule, withoutTracking, workResultNote, type WorkResultNote } from './workNotes'
import { isAutomated, type QueuedPrompt } from './chatQueue'
import { inboundDMRow } from './inboundDMAuthor'

export interface UserItem {
  kind: 'user'
  key: string
  text: string
  /** The row's exact words where the bubble shows fewer, kept only for one Conduit may have written: its proof counts them. */
  carrier?: string
  /** A clip marker survived without a playable file. It still isn't a typed-only turn. */
  clipRemnant?: true
  /** Files and links the message named on its first lines. */
  attachments?: Attachment[]
  at?: number
  /** Sent from here and not yet confirmed by the gateway. */
  pending?: boolean
  /** Hermes took it into a running turn (Steer): part of that turn, not the start of a new one. */
  steer?: true
  /**
   * A stored row the gateway brought in, not a client's submission (inboundDMAuthor.ts): in a
   * gateway direct message it takes the other writer's name, so their words don't read as the
   * operator's. Never a live row, and never one whose payload carried no evidence to check.
   */
  inbound?: true
  /** Its stored row, which the agent's reaction names. */
  rowId?: number
  /** The agent's tapbacks on it (Hermes' display_metadata.reactions), drawn as the phone does (issue 1020). */
  reactions?: Reaction[]
}

export interface AssistantItem {
  /** The source row key for a projected progress note. Not itself a reply or reaction target. */
  commentaryOf?: string
  /**
   * Words said on the way to more work: live, Hermes' `message.interim`; in history, a row whose tool calls
   * came next. Fold progress notes (runs.ts) folds it; everywhere else the row is a reply like any other.
   * `whole` came at once, not streamed, so the turn's own answer may still come whole too.
   */
  interim?: 'streamed' | 'whole'
  kind: 'assistant'
  key: string
  text: string
  at?: number
  streaming: boolean
  /** While streaming, everything received; `text` holds back a silence marker it could still become (silence.ts). */
  raw?: string
  /** Its stored row, which a reaction addresses; a live reply learns it from its first reaction. */
  rowId?: number
  /** Tapbacks on it, yours and the agent's, in the order they came (Hermes' display_metadata.reactions). */
  reactions?: Reaction[]
  /** Hermes' own turn duration in seconds (`_turnDuration`), for the worked row. */
  turnDuration?: number
}

/** One reaction on a reply: one per author, the same emoji again takes it back (Hermes' Tapback rules). */
export interface Reaction {
  emoji: string
  /** `user` or `agent`. */
  author: string
  at?: number
}

/** The six reactions the picker offers, in order, as the phone's. */
export const TAPBACKS = ['👍', '👎', '❤️', '😂', '😮', '😢']

/** A reaction list as Hermes sends it (`message.react`'s answer, `message.reaction`, a row's metadata). */
export function reactionsFrom(value: unknown): Reaction[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry): Reaction[] => {
    const row = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null
    const emoji = typeof row?.emoji === 'string' ? row.emoji.trim() : ''
    const author = typeof row?.author === 'string' ? row.author.trim() : ''
    if (!emoji || !author) return []
    return [{ emoji, author, ...(typeof row!.at === 'number' ? { at: row!.at } : {}) }]
  })
}

/** A row's display_metadata, an object or its JSON. */
function metadataOf(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** The list after `author` picks `emoji` (null takes theirs back), by Hermes' rules, keeping their place. */
export function applyingReaction(reactions: readonly Reaction[], emoji: string | null, author = 'user'): Reaction[] {
  const at = reactions.findIndex(r => r.author === author)
  const previous = at >= 0 ? reactions[at] : undefined
  const rest = reactions.filter(r => r.author !== author)
  if (!emoji || previous?.emoji === emoji) return rest
  const picked = { emoji, author, at: Date.now() / 1000 }
  return at >= 0 ? [...rest.slice(0, at), picked, ...rest.slice(at)] : [...rest, picked]
}

/** What a reaction on `key` addresses: its row, or the newest reply while no turn writes newer rows; null when it can't be named yet. */
export function reactionTarget(state: TranscriptState, key: string): { row_id: number } | { newest_role: 'assistant' } | null {
  const item = state.items.find(i => i.key === key)
  if (!item || item.kind !== 'assistant' || item.commentaryOf || !item.text.trim()) return null
  if (item.rowId) return { row_id: item.rowId }
  const newest = [...state.items].reverse().find(i => i.kind === 'assistant')
  return !state.running && !state.newestUndrawn && newest?.key === key ? { newest_role: 'assistant' } : null
}

/** A reply's or your message's reactions (and its row, once known) replaced. */
export function setReactions(state: TranscriptState, key: string, reactions: Reaction[], rowId?: number): TranscriptState {
  let changed = false
  const items = state.items.map(item => {
    if (item.key !== key || (item.kind !== 'assistant' && item.kind !== 'user')) return item
    changed = true
    return { ...item, reactions, ...(rowId ? { rowId } : {}) }
  })
  return changed ? { ...state, items } : state
}

export interface ThinkingItem {
  kind: 'thinking'
  key: string
  text: string
  streaming: boolean
  /** When its first token came, for a live thought: history's thoughts carry no time. */
  at?: number
  /** From its first token until it settled, in seconds, as the phone times a thought. */
  durationS?: number
}

export interface ToolItem {
  kind: 'tool'
  key: string
  toolId: string
  name: string
  /** Only a title: legacy metadata cannot enable special handling of tool details. */
  legacyTitleName?: string
  context?: string
  summary?: string
  status: 'running' | 'done'
  durationS?: number
  at?: number
  /** What a finished conduit_show call showed. */
  board?: Board
  /** Hermes ran it on this computer (Run on this computer: its `device` argument was "user"). */
  onUser?: boolean
  /** Asked to run on this computer and refused (Hermes' {"success": false} result): nothing ran here. */
  notRun?: true
  /** The call's arguments and result, cut to a readable length, for the card's details. */
  args?: string
  result?: string
  /** The picture the call looked at: a path on the Hermes host or a web address (lookedAt.ts). */
  picture?: string
  /** The call is known to have taken no arguments (an envelope that names its tool and gives none), unlike arguments not read yet. */
  noArgs?: true
  /** The longest it can last, when its arguments say (stepLimit.ts). */
  limit?: StepLimit
  /** How far it last said it is, while it runs (`tool.progress`). */
  progress?: StepProgress
  /** A command that went on in the background instead of finishing in its step. */
  moved?: true
}

/** A tool's arguments or result as the card's details show them: JSON indented, long text cut. */
/** Whether a call's arguments send it to the user's computer (Hermes' `device="user"`, main/thisComputer.ts). */
/**
 * Hermes' answer for a step it asked to run on this computer and never ran there: refused at the ask,
 * by this computer, turned off for the bot since the chat began, or with no computer connected
 * (hermes-agent tools/user_device/dispatch.py). Its tools put it in `{"success": false, "error"}`;
 * computer_use puts it in `{"error": "<action> failed: …"}`, so it's found anywhere in the error. A step
 * that ran and failed (a read of a missing file) has an error too, but not these words: it keeps its mark.
 */
const NOT_RUN = /The user declined to let you |The user's computer did not allow this action|The user's computer is not connected right now|The user turned off "Execution on this computer"/

export function refusedOnUser(result: unknown): boolean {
  if (result && typeof result === 'object') {
    const { success, error } = result as { success?: unknown; error?: unknown }
    return success !== true && typeof error === 'string' && NOT_RUN.test(error)
  }
  if (typeof result !== 'string' || !result.trimStart().startsWith('{')) return false
  try {
    return refusedOnUser(JSON.parse(result))
  } catch {
    return false
  }
}

export function onUserComputer(args: unknown): boolean {
  if (args && typeof args === 'object') return (args as { device?: unknown }).device === 'user'
  if (typeof args !== 'string') return false
  try {
    return onUserComputer(JSON.parse(args))
  } catch {
    return false
  }
}

const withPicture = (picture: string | undefined): { picture?: string } => (picture ? { picture } : {})

export function toolDetail(value: unknown, limit = 4000): string | undefined {
  if (value == null) return undefined
  let text: string
  if (typeof value === 'string') {
    text = value.trim()
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') text = JSON.stringify(parsed, null, 2)
    } catch {
      // Plain text stays as it is.
    }
  } else {
    try {
      text = JSON.stringify(value, null, 2) ?? ''
    } catch {
      text = String(value)
    }
  }
  if (!text || text === '{}' || text === '[]') return undefined
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}

export interface NoticeItem {
  kind: 'notice'
  key: string
  text: string
  tone: 'error' | 'info'
  /** A notice Hermes showed (`notification.show`, hermes-conduit issue 4222): a muted line where it came, by level. */
  hermes?: HermesNotice
}

/** What `notification.show` carries: credit and plan warnings, a plugin's in-chat messages, startup warnings. */
export interface HermesNotice {
  level: 'info' | 'warn' | 'error' | 'success'
  /** Hermes' key for a notice it updates in place or clears; none for a one-off. */
  key?: string
  /** The longer explanation some notices carry, opened under the line. */
  detail?: string
}

const NOTICE_LEVELS = ['info', 'warn', 'error', 'success'] as const

/**
 * A notice Hermes shows in the chat, after what's there: a notice with a key
 * Hermes already showed updates that line in place (credits at 50%, then
 * 90%; a plugin message edited). Display only, never sent to the agent.
 */
export function showHermesNotice(state: TranscriptState, payload: Record<string, unknown>): TranscriptState {
  const text = str(payload.text)?.trim()
  if (!text) return state
  const raw = str(payload.level)?.toLowerCase()
  const level = (NOTICE_LEVELS as readonly string[]).includes(raw ?? '') ? (raw as HermesNotice['level']) : 'info'
  const key = str(payload.key)?.trim() || undefined
  const detail = str(payload.detail)?.trim() || undefined
  const hermes: HermesNotice = { level, ...(key ? { key } : {}), ...(detail ? { detail } : {}) }
  const tone = level === 'error' ? 'error' : 'info'
  const at = key ? state.items.findIndex(item => item.kind === 'notice' && item.hermes?.key === key) : -1
  if (at >= 0) return { ...state, items: state.items.map((item, i) => (i === at ? { ...(item as NoticeItem), text, tone, hermes } : item)) }
  return { ...state, items: [...state.items, { kind: 'notice', key: nextKey('n'), text, tone, hermes }] }
}

/** `notification.clear`: the notice under the key is over (the agent started, credit access came back). */
export function clearHermesNotice(state: TranscriptState, key: string): TranscriptState {
  const items = state.items.filter(item => !(item.kind === 'notice' && item.hermes?.key === key))
  return items.length === state.items.length ? state : { ...state, items }
}

/** The card Hermes waits on while the model connects something: Hermes' latest snapshot of the operation. */
export interface ConnectionItem {
  kind: 'connection'
  key: string
  card: ConnectionCard
}

/** What a slash command printed, or a side agent's answer: beside the turn, not part of it. */
export interface OutputItem {
  kind: 'output'
  key: string
  /** The command that printed it, when one did. */
  command?: string
  text: string
  /** Hermes' terminal output keeps its columns; Conduit's own notes are Markdown. */
  format: 'plain' | 'markdown'
}

/** A self-improvement review Hermes ran after a turn: what it saved to memory or skills. */
export interface ReviewItem {
  kind: 'review'
  key: string
  summary: string
  details: string[]
  /** Hermes' words after the review's prefix, which find what it changed (ReviewChanges, desktop issue 1757). */
  body?: string
  at?: number
}

/** A scheduled job's report in a Bot Chat (the plugin's cron_bot_chat note, or the turn Hermes hands the bot), not a message of yours. */
export interface CronReportItem {
  kind: 'cron'
  key: string
  job: string
  report: string
  /** Hermes handed the report to the bot as a turn (Let the bot act on it): its reply follows, so the card folds to one line. */
  acted?: boolean
  at?: number
}

/** An email or chat message one of the bot's event rules brought to its Bot Chat (Edit Bot > Events), notice or turn. */
export interface ConnectorEventItem extends ConnectorEvent {
  kind: 'event'
  key: string
  at?: number
}

/** A one-way handoff another bot's chat passed to this Bot Chat, or its receipt in the source chat (W13). */
export interface HandoffItem extends HandoffNote {
  kind: 'handoff'
  key: string
  at?: number
}

/** A finished workstream's result, posted in its Bot Chat: not something the user or the bot wrote. */
export interface WorkResultItem extends WorkResultNote {
  kind: 'result'
  key: string
  at?: number
}

/** A workstream's first message, the brief its coordinating bot wrote (the plugin's WORKER_PROMPT): not something the user typed. */
export interface BriefItem {
  kind: 'brief'
  key: string
  /** The coordinating bot's name. */
  bot: string
  /** What the bot asked for. */
  task: string
  /** The user's message the bot was answering, when the brief quotes it. */
  words?: string
  /** What the bot passed on after the brief (the plugin's FOLLOW_UP), drawn as its note rather than the brief. */
  followUp?: true
  /** Another bot's answer to what this work asked it; `bot` is the one that answered. */
  answer?: true
  at?: number
}

/** Background agents finished: each one's goal, outcome and result, from the report Hermes wrote for the model. */
export interface DelegationItem {
  kind: 'delegation'
  key: string
  title: string
  entries: DelegationEntry[]
  at?: number
}

/** A voice call saved with the chat, where it started: never from the host's messages, added as the chat is drawn. */
export interface CallItem {
  kind: 'call'
  key: string
  callId: string
  startedAt: number
  endedAt: number
}

export type TranscriptItem =
  | UserItem
  | AssistantItem
  | ThinkingItem
  | ToolItem
  | NoticeItem
  | OutputItem
  | ReviewItem
  | CronReportItem
  | ConnectorEventItem
  | HandoffItem
  | WorkResultItem
  | BriefItem
  | DelegationItem
  | CallItem
  | ConnectionItem

const CRON_PREFIX = '[Cron job "'
const CRON_SUFFIX = '" report: shown in the chat, no reply asked for]'

/**
 * Hermes' wrapper on a report it hands the bot as a turn (Let the bot act on it): `[Cronjob "<job>" output — …]`, the
 * whole first line. The job ends at the first `" output` the rest of the line closes as the wrapper, so a quoted
 * "output" in the name or in Hermes' instruction, or a `]` in the instruction, leaves the job and the report whole.
 */
const CRON_TURN = /^\[Cronjob "(?<job>.*?)" output(?: [—-].*)?\]$/

/**
 * The note's job and report, as the phone reads it (CronBotChatReport.parse). A report the bot acts on
 * reads the same, so the turn's trigger draws as the folded card above the reply, not a raw notice
 * (notifier issue 1225).
 */
export function cronReport(raw: string): { job: string; report: string; acted?: boolean } | null {
  const text = raw.replace(/\r\n/g, '\n')
  const line = text.split('\n', 1)[0]!
  const turn = line.startsWith('[Cronjob "') ? CRON_TURN.exec(line) : null
  if (turn) {
    const job = turn.groups!.job!.trim()
    return job ? { job, report: text.slice(line.length).trim(), acted: true } : null
  }
  if (!raw.startsWith(CRON_PREFIX)) return null
  const first = text.split('\n', 1)[0]!
  if (!first.endsWith(CRON_SUFFIX) || first.length <= CRON_PREFIX.length + CRON_SUFFIX.length) return null
  return { job: first.slice(CRON_PREFIX.length, -CRON_SUFFIX.length), report: text.slice(first.length).trim() }
}

const BRIEF_OPENING = "You're working on a task for "
const BRIEF_TASK = '\n\nTask:\n'
const MANAGED_TASK = '\n\nOriginal assignment (later direction may amend it):\n'
/** In the first line of every brief in the new way of working, and how each closes. */
const MANAGED_OPENING = 'Use work_ask(bot,text) only for scoped dependencies'
const MANAGED_RULES = '\n\nAssignment runtime: '
/** Where the plugin's go-ahead rules begin, after the task. */
const BRIEF_RULES = ["\nBefore a step that can't be undone", "\nHermes' approvals decide which steps"]
const BRIEF_WORDS = "\n\nThe user's message that "

/** A workstream's brief, as the phone reads it (WorkstreamBrief.parse): the bot, the task, and the user's words it quotes. */
export function workstreamBrief(raw: string): { bot: string; task: string; words?: string } | null {
  const text = raw.replace(/\r\n/g, '\n')
  if (!text.startsWith(BRIEF_OPENING)) return null
  // The user's words are quoted last, right before the task: their own "Task:" lines stay inside the quote.
  // A quote is read only ahead of the first ordinary mark: one in the task is the task's own text.
  // A brief in the new way of working says so in its first line, so a "Task:" in the notes above its task isn't its mark.
  // Otherwise whichever mark comes first: the other one is then the task's own words.
  const marks = text.split('\n', 1)[0]!.includes(MANAGED_OPENING) ? [MANAGED_TASK] : [MANAGED_TASK, BRIEF_TASK]
  const earliest = (before: string, from = 0) =>
    marks
      .map(marker => ({ marker, at: text.indexOf(before + marker, from) }))
      .filter(m => m.at >= 0)
      .sort((a, b) => a.at - b.at)[0]
  const plain = earliest('')
  if (!plain) return null
  const first = plain.at
  const quoted = text.indexOf(BRIEF_WORDS)
  const afterQuote = quoted >= 0 && quoted < first ? earliest('»', quoted) : undefined
  const mark = afterQuote ? afterQuote.at + 1 : first
  const { marker } = afterQuote ?? plain
  const head = text.slice(BRIEF_OPENING.length, mark)
  const comma = head.indexOf(', who coordinates')
  if (comma < 0) return null
  const bot = head.slice(0, comma).trim()
  let task = text.slice(mark + marker.length)
  const rules = [...BRIEF_RULES, '\nDirection order: current user instructions supersede', MANAGED_RULES].map(r => task.indexOf(r)).filter(i => i >= 0)
  if (rules.length) task = task.slice(0, Math.min(...rules))
  task = task.trim()
  if (!bot || !task) return null
  let words: string | undefined
  const quotedInHead = head.indexOf(BRIEF_WORDS)
  if (quotedInHead >= 0) {
    const open = head.indexOf('«', quotedInHead + BRIEF_WORDS.length)
    const close = head.lastIndexOf('»')
    if (open >= 0 && close > open) words = head.slice(open + 1, close).trim() || undefined
  }
  return words ? { bot, task, words } : { bot, task }
}

const FOLLOW_UP_HEAD = ', who coordinates this work, passes on:'

/**
 * What the coordinating bot passes on to its workstream after the brief (the plugin's FOLLOW_UP), as the phone reads
 * it (WorkstreamBrief.parseFollowUp): the bot, its words, and the user's message it quotes last. A hand-off's brief
 * holds only the user's ask, so the bot follows it with the task in its own words; it is the bot's note, not
 * something the user typed.
 */
export function coordinatorFollowUp(raw: string): { bot: string; task: string; words?: string } | null {
  const text = raw.replace(/\r\n/g, '\n')
  const end = text.indexOf('\n')
  if (end < 0) return null
  const head = text.slice(0, end)
  if (!head.endsWith(FOLLOW_UP_HEAD)) return null
  const bot = head.slice(0, -FOLLOW_UP_HEAD.length).trim()
  let task = withoutNewerRule(text.slice(end + 1)).trimEnd()
  let words: string | undefined
  // The plugin quotes the user's message last, in «»: one earlier in the text is the bot's own.
  const quoted = task.lastIndexOf(BRIEF_WORDS)
  const open = quoted >= 0 ? task.indexOf('«', quoted) : -1
  if (open >= 0 && task.endsWith('»')) {
    words = quotedWords(task.slice(open + 1, -1)) || undefined
    task = task.slice(0, quoted)
  }
  task = withoutTracking(task).trim()
  if (!bot || !task) return null
  return words ? { bot, task, words } : { bot, task }
}

/** Whether the row says it is Hermes' summary (`_compressed_summary`, on the row or its metadata). */
export function flaggedSummary(row: HistoryRow): boolean {
  const flag = (value: unknown) => value === true || value === 1
  return flag(row._compressed_summary) || flag(metadataOf(row.metadata)?._compressed_summary)
}

/** What a user row draws, before its markers are read. Hermes names it in `display_content` where the stored text also holds
 *  what isn't the user's (a bot's note joined to their message); a page read by HTTP has both, `session.resume` only that.
 *  It's the words themselves, so nothing in them is taken for scaffolding. Null when nothing is left to draw. */
function drawnUserText(row: HistoryRow): string | null {
  if (typeof row.text !== 'string' && typeof row.display_content === 'string') return row.display_content.trim() ? row.display_content : null
  return withoutCompaction(rowText(row), flaggedSummary(row))
}

/** A user row's own words as the transcript draws them (Edit and resend, `/undo`'s prefill): the
 *  compaction scaffolding and a summary carrier dropped, Hermes' `typed_ask` preferred, stored
 *  attachment markers cleaned. Null when nothing of the person's is left. */
export function userWords(row: HistoryRow): string | null {
  const own = drawnUserText(row)
  if (own === null) return null
  const asked = metadataOf(row.display_metadata)?.typed_ask
  if (typeof asked === 'string' && asked.trim()) return cleanUserText(asked).text
  return cleanUserText(own, true).text
}

/** The same words as they were sent, when a live call added text for Hermes to them that the chat doesn't draw: a retry
 *  sends it again. */
export function sentWords(row: HistoryRow): string | undefined {
  const own = drawnUserText(row)
  if (own === null || metadataOf(row.display_metadata)?.typed_ask) return undefined
  const sent = sentUserText(own, true).text
  return removeVoiceText(sent) === sent ? undefined : sent
}

/** A user row: a cron report's note, a workstream's brief or what its bot passed on after it, or a message of yours. */
function userRow(key: string, raw: string, at?: number, typed?: string, stored = false): UserItem | CronReportItem | ConnectorEventItem | BriefItem | HandoffItem | null {
  if (isContextEngineSummary(raw)) return null
  const handoff = handoffNote(raw.trim())
  if (handoff) return { kind: 'handoff', key, ...handoff, at }
  const cron = cronReport(raw)
  if (cron) return { kind: 'cron', key, ...cron, at }
  const event = connectorEvent(raw.trim())
  if (event) return { kind: 'event', key, ...event, at }
  return userItem(key, raw, at, typed, stored)
}

export type NoteKind = 'start' | 'send' | 'answer' | 'peer'
/** `joined`: Hermes put several messages in one row, each of its `parts` a note of Conduit's or the user's own words. */
export type CoordinatorReceipt = { row_id: number; bytes: number; kind: NoteKind | 'joined'; parts?: { kind: NoteKind | 'user'; bytes: number }[] }

// Presentation only. Keep the user carrier intact for queue reconciliation, history and retry.
export function attributedItem(item: TranscriptItem, rows?: CoordinatorReceipt[]): TranscriptItem {
  const card = provenItem(item, rows ?? [])
  // A host that proves any of its coordinator's rows is believed about the rest; other bots' answers alone say nothing of
  // them. Nor is a row it did speak of read by its words: a joined one's would put the user's into a bot's card.
  const told = (r: CoordinatorReceipt) => r.kind === 'start' || r.kind === 'send' || (item.kind === 'user' && r.row_id === item.rowId)
  return card !== item || rows?.some(told) ? card : wordedItem(item)
}

/** The host's proof for a row and the exact words it counted; null without exactly one, of the same size. */
function proofOf(item: TranscriptItem, rows: CoordinatorReceipt[]): { item: UserItem; carrier: string; receipt: CoordinatorReceipt } | null {
  if (item.kind !== 'user' || !item.rowId || item.pending || (item.attachments?.length && item.carrier === undefined)) return null
  const carrier = item.carrier ?? item.text
  const matches = rows.filter(r => r.row_id === item.rowId)
  return matches.length === 1 && matches[0]!.bytes === new TextEncoder().encode(carrier).length ? { item, carrier, receipt: matches[0]! } : null
}

function noteCard(kind: NoteKind, words: string, key: string, at?: number): BriefItem | null {
  const answer = kind === 'answer' ? askAnswer(words) : null
  const brief = kind === 'start' ? workstreamBrief(words) : kind === 'send' ? coordinatorFollowUp(words) : kind === 'answer' ? (answer ?? askStatus(words)) : peerFact(words)
  const mark = kind === 'start' ? {} : answer ? { answer: true as const } : { followUp: true as const }
  return brief ? { kind: 'brief', key, ...brief, ...mark, at } : null
}

function provenItem(item: TranscriptItem, rows: CoordinatorReceipt[]): TranscriptItem {
  const proof = proofOf(item, rows)
  return (proof && proof.receipt.kind !== 'joined' && noteCard(proof.receipt.kind, proof.carrier, item.key, proof.item.at)) || item
}

/** A row Hermes joined from several messages, as those: Conduit's notes as cards, the user's words as theirs. Null unless every part reads. */
function joinedItems(item: TranscriptItem, rows: CoordinatorReceipt[]): TranscriptItem[] | null {
  const proof = proofOf(item, rows)
  if (proof?.receipt.kind !== 'joined' || !proof.receipt.parts) return null
  const bytes = new TextEncoder().encode(proof.carrier)
  const drawn: TranscriptItem[] = []
  const files = new Set<string>()
  let notes = ''
  let from = 0
  for (const [n, part] of proof.receipt.parts.entries()) {
    // One line break between two parts, as Hermes joins them.
    if (n && bytes[from++] !== 10) return null
    const words = new TextDecoder().decode(bytes.subarray(from, (from += part.bytes)))
    // The first keeps the row's key: a jump to the row lands there.
    const key = drawn.length ? `${item.key}-part${from - part.bytes}` : item.key
    if (part.kind !== 'user') {
      const card = noteCard(part.kind, words, key, proof.item.at)
      if (!card) return null
      drawn.push(card)
      notes += `${words}\n`
    } else if (words.trim()) {
      const own = userItem(key, words, proof.item.at, undefined, true)
      for (const file of own?.attachments ?? []) files.add(file.value)
      // The agent's tapbacks sit once, on the first of the user's words.
      const reactions = drawn.some(i => i.kind === 'user') ? undefined : proof.item.reactions
      if (own) drawn.push({ ...own, ...(proof.item.steer ? { steer: true as const } : {}), ...(reactions ? { reactions } : {}) })
    }
  }
  // A file of the row's that no piece draws and no note names is the user's: whole, the row still shows it.
  if (proof.item.attachments?.some(a => !files.has(a.value) && !(a.value && notes.includes(a.value)))) return null
  return from === bytes.length && drawn.length ? drawn : null
}

const worded = new WeakMap<TranscriptItem, TranscriptItem>()

/** A host that proves none of its rows (a plugin before `coordinator_rows`): a brief or what its bot passed on is known by its words. The same item gives the same card, so its row isn't drawn again. */
function wordedItem(item: TranscriptItem): TranscriptItem {
  if (item.kind !== 'user') return item
  const known = worded.get(item)
  if (known) return known
  const carrier = item.carrier ?? item.text
  const brief = workstreamBrief(carrier)
  const followUp = brief ? null : coordinatorFollowUp(carrier)
  const card: TranscriptItem = brief
    ? { kind: 'brief', key: item.key, ...brief, at: item.at }
    : followUp
      ? { kind: 'brief', key: item.key, ...followUp, followUp: true, at: item.at }
      : item
  worded.set(item, card)
  return card
}

/** A chat's rows as drawn; the same list when none is a card. */
export function attributedItems(items: TranscriptItem[], rows?: CoordinatorReceipt[]): TranscriptItem[] {
  // With every proof, not only the joined ones: a row with two is refused, as anywhere.
  const joined = rows?.some(r => r.kind === 'joined') ? rows : undefined
  const drawn = items.flatMap(item => (joined && joinedItems(item, joined)) || [attributedItem(item, rows)])
  return drawn.length === items.length && drawn.every((item, n) => item === items[n]) ? items : drawn
}

/** The transcript as it's drawn. `turnFrom` is a place in its items, so it moves with the rows above it that draw as several. */
export function attributedState(state: TranscriptState, rows?: CoordinatorReceipt[]): TranscriptState {
  const items = attributedItems(state.items, rows)
  if (items === state.items) return state
  const { turnFrom } = state
  return { ...state, items, ...(turnFrom === undefined ? {} : { turnFrom: attributedItems(state.items.slice(0, turnFrom), rows).length }) }
}

/** The exact words of a row Conduit may have written, when the bubble would show fewer. */
function carrierOf(raw: string, shown: string): { carrier?: string } {
  const text = raw.trim()
  return text !== shown && (workstreamBrief(text) || coordinatorFollowUp(text) || askAnswer(text) || peerFact(text) || holdsNote(text)) ? { carrier: text } : {}
}

const REVIEW_PREFIX = '💾 self-improvement review:'

/**
 * A review from its text, as the phone reads it (MessageNormalizer.reviewActivity):
 * `💾 Self-improvement review: Memory ➕ … · Skill ✏️ …`, each change a detail.
 * `unprefixed` takes a bare summary, as the live `review.summary` event sends.
 */
export function reviewFromText(raw: string, unprefixed = false): { summary: string; details: string[]; body: string } | null {
  const text = raw.trim()
  let body: string
  if (text.toLowerCase().startsWith(REVIEW_PREFIX)) body = text.slice(REVIEW_PREFIX.length).trim()
  else if (unprefixed) body = text.replace(/^[^\p{L}\p{N}]+/u, '').trim()
  else return null
  if (!body) return null
  const details = body
    .split(' · ')
    .map(part => part.trim())
    .filter(part => ['➕', '✏️', '➖'].some(mark => part.includes(mark)))
  if (!details.length) return { summary: body, details: [], body }
  const labels = new Set(
    details.flatMap(detail => {
      const lower = detail.toLowerCase()
      return lower.startsWith('user profile') ? [t('User profile')] : lower.startsWith('memory') ? [t('Memory')] : lower.startsWith('skill') ? [t('Skill')] : []
    })
  )
  const summary =
    labels.size === 1
      ? t('{label} updated', { label: [...labels][0]! })
      : labels.size > 1
        ? t('Memory and skills updated')
        : t('Self-improvement updates saved')
  return { summary, details, body }
}

/** How a turn ended: `cut` when it was stopped or failed, so what it had written is no reply. */
export type TurnEnd = 'finished' | 'cut'

export interface TranscriptState {
  /** How the newest turn ended, from its own events; unset while one runs, or when only a read said it was over. */
  turnEnd?: TurnEnd
  items: TranscriptItem[]
  running: boolean
  /** The running turn's latest status line (`status.update`). */
  status?: string
  /** `status` is a provider wait line (`thinking.delta`), not a `status.update`: progress or an empty frame clears it. */
  waiting?: true
  /** The agent's plan: the newest `todo` result, or `todo_state` from the resume. */
  plan?: Plan | null
  /**
   * Your messages waiting in the chat's queue on the Webapp (A chat's queue
   * on the Webapp): out of the transcript while the dock shows them, back
   * at their turn's `message.start`, which names the admission.
   */
  held?: { admission: string; item: UserItem }[]
  /**
   * Forwarded sends a live-work read saw start before their unnamed `message.start` came (useChat's applyLiveWork):
   * that start is theirs, never the next held one's.
   */
  readStarted?: string[]
  /**
   * The messages the last live-work read listed as waiting in the gateway's queue, by admission and place
   * (useChat's applyLiveWork): an unnamed `message.start` behind another app's message there is that one's.
   */
  ahead?: { admission: string; sequence: number }[]
  /**
   * Other apps' queued messages whose unnamed `message.start` already came (hermes-conduit 3420, 3444): a read
   * bringing their words in later doesn't wait for that start again.
   */
  otherStarts?: string[]
  /** The held sends brought back lately, by admission: a later read that names one doesn't draw it twice. */
  released?: string[]
  /**
   * The admission the running turn's `message.start` named, which a batch's later messages run with (joinBatched).
   * It and `startedItems` stay past the turn's end: Hermes never names an admission twice, so a later push can't match.
   */
  turnAdmission?: string
  /** The bubble each of those came back as, by admission: a later message Hermes ran in the same turn joins it (joinBatched). */
  startedItems?: { admission: string; key: string }[]
  /**
   * A batched turn's later messages, by the admission heading it, with their place in Hermes' run (joinBatched). The
   * last few turns' stay past the turn's end, as `startedItems` do: the first's receipt may come after it.
   */
  batches?: Batch[]
  /**
   * Where the running turn's rows begin, from its `message.start`. A turn
   * with no row of the user's (a hidden one) has nothing else to say which
   * replies are its own.
   */
  turnFrom?: number
  /**
   * When the running turn's `message.start` came, which the status line's timer counts from. A turn already
   * running when the chat was opened has none, and counts from your message that started it (runs.ts turnStart).
   */
  turnAt?: number
  /**
   * A turn another app started whose message isn't drawn here yet (chatCatchUp.ts reads it after the
   * start): Hermes streams the reply to every window but announces the message to none, so until it is
   * drawn the last rows are still the finished turn's, and Fold progress notes must not take them for
   * the running turn's (runs.ts foldsRunningTurn).
   */
  turnElsewhere?: true
  /**
   * The last turn ended without drawing a reply (a hidden one): Hermes' newest
   * reply row may be that turn's, so the newest drawn reply without a row id
   * can't be named as "the newest reply" (desktop#701). Set when a turn ends
   * (`message.complete`) and when one is stopped (`message.interrupted` /
   * `session.interrupted`).
   */
  newestUndrawn?: boolean
}

export const emptyTranscript: TranscriptState = { items: [], running: false }

/** One stored row, as `session.resume` / `session.history` project it. */
export interface HistoryRow {
  role: string
  text?: string | null
  content?: unknown
  timestamp?: number | null
  row_id?: number | null
  display_kind?: string | null
  name?: string | null
  tool_name?: string | null
  context?: string | null
  reasoning?: string | null
  tool_call_id?: string | null
  [key: string]: unknown
}

let keyCounter = 0
const nextKey = (prefix: string) => `${prefix}-${++keyCounter}`

function rowText(row: HistoryRow): string {
  if (typeof row.text === 'string') return row.text
  if (typeof row.content === 'string') return row.content
  if (Array.isArray(row.content)) {
    const parts = row.content
      .map(part => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : ''))
    // Clip markers are whole lines even when Hermes stores each as a
    // separate part. Don't insert whitespace in ordinary split words.
    if (row.role === 'user' && parts.length > 1) {
      return joinClipParts(parts)
    }
    return parts.join('')
  }
  return ''
}

/**
 * The newest plan the rows show: the last `todo` result among them, as the phone's AgentPlanTranscript reads it.
 * It outranks the resume's `todo_state`, which only stands for a chat whose last plan is older than the rows read,
 * and it is how a turn another process runs (a workstream's) moves the Tasks line when the chat is read again.
 */
export function planFromRows(rows: HistoryRow[]): Plan | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!
    if (row.role !== 'tool' || row.display_kind === 'hidden') continue
    const name = row.tool_name?.trim() || (isWrapperName(row.name) ? unwrappedCall(row.args)?.name : row.name) || undefined
    if (!isPlanTool(name)) continue
    const plan = parsePlan(rowText(row))
    if (plan) return plan
  }
  return null
}

/** Seconds or milliseconds to milliseconds. */
function toMillis(timestamp: number | null | undefined): number | undefined {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return undefined
  return timestamp < 1e11 ? timestamp * 1000 : timestamp
}

/** A person's message without what Hermes stored around it; null when nothing is left to show. */
function userItem(key: string, raw: string, at?: number, typed?: string, stored = false): UserItem | null {
  const cleaned = cleanUserText(raw, stored)
  let { text, attachments } = cleaned
  // Hermes keeps what was typed apart from the turn's context; its `@image:` lines are the pictures.
  if (typed) {
    const own = cleanUserText(typed)
    text = own.text
    const seen = new Set(own.attachments.map(a => `${a.kind}:${a.value}`))
    attachments = [...own.attachments, ...cleaned.attachments.filter(a => !seen.has(`${a.kind}:${a.value}`))]
  }
  if (!text && !attachments.length) return null
  if (attachments.length) return { kind: 'user', key, text, at, attachments }
  const clip = liftClipHints(raw).text !== raw || (typed && liftClipHints(typed).text !== typed)
  return { kind: 'user', key, text, at, ...(clip ? { clipRemnant: true as const } : {}) }
}

/** A string that is itself JSON comes through, up to four levels of string-encoded JSON; anything else stands as it is. */
function jsonValue(value: unknown): unknown {
  let current = value
  for (let depth = 0; typeof current === 'string' && depth < 4; depth++) {
    const trimmed = current.trim()
    if (!trimmed) return null
    try {
      current = JSON.parse(trimmed)
    } catch {
      return null
    }
  }
  return current
}

/** The bridge's own names, which `tool_call` can never have run; connector batches keep the wrapper. */
const WRAPPER_TOOL = 'tool_call'
const BRIDGE_NAMES = new Set(['tool_call', 'tool_search', 'tool_describe'])
const CONNECTOR_PREFIX = 'connectors__'

/** The deferred wrapper's name, which a saved call row carries instead of the tool that ran. */
function isWrapperName(name: string | null | undefined): boolean {
  return (name ?? '').trim().toLowerCase() === WRAPPER_TOOL
}

/**
 * The one tool a deferred `tool_call` envelope runs, as Hermes resolves it:
 * `{"calls":[{name, arguments}]}` or the legacy `{name, arguments}`, either
 * level possibly a JSON string. Null for a batch, a connector call, or a
 * malformed envelope — those keep the wrapper (the phone's ToolSearchBridge
 * is the reference for the shape).
 */
function unwrappedCall(envelope: unknown): { name: string; arguments: unknown } | null {
  const object = jsonValue(envelope)
  if (!object || typeof object !== 'object' || Array.isArray(object)) return null
  const record = object as Record<string, unknown>
  let entry: unknown = record
  if (record.calls != null) {
    const calls = jsonValue(record.calls)
    if (!Array.isArray(calls) || calls.length !== 1) return null
    entry = calls[0]
  }
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null
  const call = entry as Record<string, unknown>
  const name = typeof call.name === 'string' ? call.name.trim() : ''
  if (!name || BRIDGE_NAMES.has(name.toLowerCase()) || name.toLowerCase().startsWith(CONNECTOR_PREFIX)) return null
  return { name, arguments: call.arguments }
}

export function fromHistory(rows: HistoryRow[]): TranscriptItem[] {
  const items: TranscriptItem[] = []
  // The words of the row just read: a tool row straight after them is the call they led into.
  let saidJustBefore: AssistantItem | null = null
  for (const row of rows) {
    if (row.display_kind === 'hidden') continue
    const said: AssistantItem | null = saidJustBefore
    saidJustBefore = null
    if (row.display_kind && TIMELINE_KINDS.has(row.display_kind)) {
      // A timeline event, its text written for the model: the notice, or the agents' report.
      const at = toMillis(row.timestamp)
      const key = row.row_id != null ? `row-${row.row_id}` : nextKey('h')
      const raw = rowText(row)
      const projected = typeof row.display_content === 'string' ? row.display_content : null
      // A scheduled job's report, the note the plugin just shows or the turn Hermes hands the bot, is typed
      // `internal_notification`: it draws as the report card, as on the phone (issue 785, notifier issue 1225).
      const cron = row.display_kind === 'internal_notification' ? cronReport((projected ?? raw).trim()) : null
      if (cron) {
        items.push({ kind: 'cron', key, ...cron, at })
        continue
      }
      const event = row.display_kind === 'internal_notification' ? connectorEvent((projected ?? raw).trim()) : null
      if (event) {
        items.push({ kind: 'event', key, ...event, at })
        continue
      }
      const handoff = row.display_kind === 'internal_notification' ? handoffNote((projected ?? raw).trim()) : null
      if (handoff) {
        items.push({ kind: 'handoff', key, ...handoff, at })
        continue
      }
      const result = row.display_kind === 'internal_notification' ? workResultNote(projected ?? raw, metadataOf(row.display_metadata)) : null
      if (result) {
        items.push({ kind: 'result', key, ...result, at })
        continue
      }
      const title = timelineNotice(row.display_kind, raw, row.display_metadata, projected)!
      const entries = row.display_kind === 'async_delegation_complete' && projected === null ? delegationReport(raw) : null
      items.push(entries ? { kind: 'delegation', key, title, entries, at } : { kind: 'notice', key, text: title, tone: 'info' })
      continue
    }
    const at = toMillis(row.timestamp)
    const key = row.row_id != null ? `row-${row.row_id}` : nextKey('h')
    switch (row.role) {
      case 'user': {
        const stored = drawnUserText(row)
        const own = stored !== null && row.display_kind === 'steer' ? steerWords(stored) : stored
        const meta = metadataOf(row.display_metadata)
        const asked = meta?.typed_ask
        const typed = typeof asked === 'string' && asked.trim() ? asked : undefined
        const item = own === null ? null : userRow(key, own, at, typed, true)
        if (item?.kind === 'user') {
          // The agent can react to your messages too (issue 1020).
          const reactions = reactionsFrom(meta?.reactions)
          items.push({
            ...item,
            ...carrierOf(own!, item.text),
            ...(row.display_kind === 'steer' ? { steer: true as const } : {}),
            // A client's own submission, or a row the gateway brought in: what lets a DM's
            // inbound rows take their writer's name and nothing else (inboundDMAuthor.ts).
            ...(inboundDMRow(row) ? { inbound: true as const } : {}),
            ...(row.row_id != null ? { rowId: row.row_id } : {}),
            ...(reactions.length ? { reactions } : {})
          })
        } else if (item) items.push(item)
        break
      }
      case 'assistant': {
        const turnDuration =
          typeof row._turnDuration === 'number' && Number.isFinite(row._turnDuration) && row._turnDuration >= 0 ? { turnDuration: row._turnDuration } : {}
        // Hermes separates progress notes from reasoning for display. Even an empty projection wins.
        const thought = 'display_reasoning' in row ? row.display_reasoning : row.reasoning
        if (typeof thought === 'string' && thought.trim()) {
          items.push({ kind: 'thinking', key: `${key}-r`, text: thought.trim(), streaming: false })
        }
        if (Array.isArray(row.display_commentary)) {
          row.display_commentary.forEach((note, index) => {
            const shown = typeof note === 'string' ? silenceShown(note).trim() : ''
            if (shown) items.push({ kind: 'assistant', key: `${key}-commentary-${index}`, commentaryOf: key, text: shown, at, streaming: false, ...turnDuration })
          })
        }
        // A reply that is only Hermes' silence marker shows nothing (issue 2700).
        const text = silenceShown(withoutCompaction(rowText(row), flaggedSummary(row)) ?? '').trim()
        const reactions = reactionsFrom(metadataOf(row.display_metadata)?.reactions)
        if (text) {
          saidJustBefore = {
            kind: 'assistant',
            key,
            text,
            at,
            streaming: false,
            ...(row.row_id != null ? { rowId: row.row_id } : {}),
            ...(reactions.length ? { reactions } : {}),
            ...turnDuration
          }
          items.push(saidJustBefore)
        }
        break
      }
      case 'system': {
        const review = row.display_kind ? null : reviewFromText(rowText(row))
        if (review) items.push({ kind: 'review', key, ...review, at })
        break
      }
      case 'tool': {
        // A deferred call keeps the wrapper's name and envelope in saved
        // history; the envelope names the tool that ran, so a resumed row is
        // drawn under it with the tool's own arguments, as the live events
        // and the phone draw it.
        const wrapper = isWrapperName(row.name) ? unwrappedCall(row.args) : null
        const shownName = wrapper?.name ?? row.name ?? 'tool'
        // A stored row (a resume's `messages`, an older gateway's) names its tool in `tool_name`
        // alone: read the board under that name too, or a conduit_show row is drawn as a plain step.
        // A blank `name` (an older gateway's row) reads it there too, as its title does.
        const boardName = !shownName.trim() || shownName === 'tool' ? row.tool_name?.trim() || shownName : shownName
        const given = wrapper ? wrapper.arguments : row.args
        const args = toolDetail(given)
        // An older gateway's row with no name keeps the one it gave as tool_name for its title, as live (desktop#844).
        const legacyTitleName = !wrapper && !row.name?.trim() ? row.tool_name?.trim() || undefined : undefined
        const board = boardFrom(boardName, rowText(row), given) ?? undefined
        // Words leading into a question or a board are part of what it says, not a note on the way.
        if (said && !board && shownName.toLowerCase() !== 'clarify') said.interim = 'streamed'
        items.push({
          kind: 'tool',
          key,
          toolId: row.tool_call_id ?? key,
          name: shownName,
          ...(legacyTitleName ? { legacyTitleName } : {}),
          context: row.context ?? undefined,
          status: 'done',
          at,
          ...(onUserComputer(given) ? { onUser: true as const, ...(refusedOnUser(rowText(row)) ? { notRun: true as const } : {}) } : {}),
          // A show that answered only {ok: true} drew the cards it was given.
          board,
          args,
          result: toolDetail(rowText(row)),
          ...(movedToBackground(boardName, rowText(row)) ? { moved: true as const } : {}),
          ...withPicture(lookedAt(shownName, given)),
          ...(wrapper && args === undefined ? { noArgs: true as const } : {})
        })
        break
      }
      default:
        break
    }
  }
  return items
}

/** How long a call ran by this clock, for one that ends with no duration of Hermes' own (a stop, an older host). */
function ranFor(item: ToolItem): number | undefined {
  if (item.at == null) return undefined
  const seconds = (Date.now() - item.at) / 1000
  // Under a second the card never counted, so there is no count to land.
  return seconds >= 1 ? seconds : undefined
}

/** Commentary already drawn as it streamed: its row, sealed here or by the step before it, is marked as said on the way. */
function sealInterim(state: TranscriptState, text: string): TranscriptItem[] {
  const items = seal(state.items)
  const from = Math.max(state.turnFrom ?? 0, items.findLastIndex(startsTurn) + 1)
  const at = items.findLastIndex(i => i.kind === 'assistant')
  const said = items[at]
  if (at < from || said?.kind !== 'assistant' || said.commentaryOf || said.interim) return items
  const wasStreaming = state.items.some(i => i.key === said.key && i.kind === 'assistant' && i.streaming)
  if (!wasStreaming && said.text.trim() !== text.trim()) return items
  return items.map((item, i) => (i === at ? { ...said, interim: 'streamed' as const } : item))
}

/** Stops whatever is still streaming: a tool line or the turn's end comes next. */
function seal(items: TranscriptItem[]): TranscriptItem[] {
  let changed = false
  const next = items.flatMap((item): TranscriptItem[] => {
    if (item.kind === 'assistant' && item.streaming) {
      changed = true
      // A finished reply: no closing marker, and nothing at all when it was only one.
      const { raw, ...rest } = item
      const text = silenceShown(raw ?? item.text)
      return text.trim() ? [{ ...rest, text, streaming: false }] : []
    }
    if (item.kind === 'thinking' && item.streaming) {
      changed = true
      // A thought that never said anything but whitespace leaves no block (desktop#2583).
      if (!item.text.trim()) return []
      return [{ ...item, streaming: false, ...(item.at != null ? { durationS: Math.max(0, (Date.now() - item.at) / 1000) } : {}) }]
    }
    return [item]
  })
  return changed ? next : items
}

/** Events whose text a reply or its reasoning grows by, which a frame's worth of can go as one. */
export const STREAMING_DELTAS: ReadonlySet<string> = new Set(['message.delta', 'reasoning.delta'])

/**
 * A frame's worth of a chat's events, with each run of the same delta in a
 * row joined into one, so the transcript changes once per run instead of per
 * chunk. Order holds, and anything else (a seal, a tool, the end) stays
 * where it was.
 */
export function coalesceDeltas<E extends { type: string; session_id?: string; payload?: unknown }>(events: readonly E[]): E[] {
  const out: E[] = []
  const textOf = (e: E) => {
    const text = (e.payload as { text?: unknown } | undefined)?.text
    return STREAMING_DELTAS.has(e.type) && typeof text === 'string' && text ? text : null
  }
  for (const event of events) {
    const last = out[out.length - 1]
    const text = textOf(event)
    const lastText = last ? textOf(last) : null
    if (last && text !== null && lastText !== null && last.type === event.type && last.session_id === event.session_id) {
      out[out.length - 1] = { ...last, payload: { ...(last.payload as object), text: lastText + text } }
      continue
    }
    out.push(event)
  }
  return out
}

function appendStreaming(items: TranscriptItem[], kind: 'assistant' | 'thinking', text: string): TranscriptItem[] {
  const last = items[items.length - 1]
  if (last && last.kind === 'assistant' && kind === 'assistant' && last.streaming) {
    const raw = (last.raw ?? last.text) + text
    return [...items.slice(0, -1), { ...last, raw, text: streamShown(raw) }]
  }
  if (last && last.kind === kind && last.streaming) {
    return [...items.slice(0, -1), { ...last, text: last.text + text }]
  }
  // A reasoning chunk of only whitespace (a provider's stray newline between blocks) says nothing: it starts no
  // Thinking block of its own between the tool cards (desktop#2583).
  if (kind === 'thinking' && !text.trim()) return items
  const base = kind === 'assistant' ? seal(items) : items
  const item: TranscriptItem =
    kind === 'assistant'
      ? { kind: 'assistant', key: nextKey('a'), raw: text, text: streamShown(text), at: Date.now(), streaming: true }
      : { kind: 'thinking', key: nextKey('t'), text, streaming: true, at: Date.now() }
  return [...base, item]
}

function payloadOf(event: { payload?: unknown }): Record<string, unknown> {
  return event.payload && typeof event.payload === 'object' ? (event.payload as Record<string, unknown>) : {}
}

const str = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)

/** A message that began a turn: not a steer, nor one still waiting behind the turn that runs. */
export const startsTurn = (item: TranscriptItem) => item.kind === 'user' && !item.steer && !item.pending

/** Whether a turn starting now is another app's: nothing this window sent is on its way, held or named to start. */
export function startsElsewhere(state: TranscriptState): boolean {
  return !state.running && !state.held?.length && !state.readStarted?.length && !state.items.some(item => item.kind === 'user' && item.pending)
}

/**
 * Where the running turn's rows begin: its `message.start` (turnFrom, with turnAt beside it), so a
 * turn with no message of the user's counts too. A turn already running when the chat opened has
 * only the resume's turnFrom, past the rows it already stored, so it begins just after the user's
 * last prompt (a steer is part of the turn it steers, a queued prompt begins none yet).
 */
export function runningTurnStart(state: Pick<TranscriptState, 'items' | 'turnFrom' | 'turnAt'>): number {
  if (state.turnFrom !== undefined && state.turnAt !== undefined) return state.turnFrom
  return state.items.findLastIndex(startsTurn) + 1
}

/**
 * A reply's final text without the words these rows of its turn already show. Some gateways send the turn's words
 * whole, others only what followed the last tool. A note Hermes added on the way isn't in either.
 */
function withoutSaid(finalText: string, rows: TranscriptItem[]): string {
  let rest = finalText
  for (const row of rows) {
    if (row.kind !== 'assistant' || row.interim === 'whole' || row.commentaryOf) continue
    rest = rest.trimStart()
    if (!rest.startsWith(row.text.trim())) return finalText
    rest = rest.slice(row.text.trim().length)
  }
  return rest
}

/**
 * Whether the turn beginning at `turnFrom` drew a reply of its own — any reply at or after the turn's start.
 * With no start, the turn after the user's last message. A steer or a send queued during the turn joins it as a
 * user row placed after replies already drawn, so it never moves this turn's start (desktop#1097 review).
 */
function drewSinceTurn(items: TranscriptItem[], turnFrom: number | undefined): boolean {
  const from = turnFrom ?? items.map(i => i.kind).lastIndexOf('user') + 1
  return items.slice(from).some(i => i.kind === 'assistant' && !i.commentaryOf)
}

/**
 * True from a send until the first assistant payload of that turn: what the kit's
 * `host.state.awaitingResponse` means (Hermes Desktop's own readout). The user's row is
 * pending while the message is on its way; once the turn runs, a reply drawn since its
 * start ends the wait.
 */
export function awaitingResponse(state: TranscriptState): boolean {
  if (state.items.some(item => item.kind === 'user' && item.pending)) return true
  return state.running && !drewSinceTurn(state.items, state.turnFrom)
}

/** Hermes' own wait and reconnect lines (rate limited, retrying in Ns, no output); its spinner faces carry no such mark. */
const WAIT_LINE = /^(?:⏳|⏱|⚠|↻|⚙)/u

/** Events that show the provider answered or the turn moved on, so a wait line is over. */
const ENDS_WAIT: ReadonlySet<string> = new Set([
  'message.start', 'message.delta', 'message.interim', 'message.complete', 'message.interrupted', 'session.interrupted',
  'reasoning.delta', 'tool.start', 'error'
])

export function applyEvent(state: TranscriptState, event: { type: string; payload?: unknown; session_id?: string; admission_id?: string }): TranscriptState {
  if (state.waiting && ENDS_WAIT.has(event.type)) state = { ...state, status: undefined, waiting: undefined }
  const payload = payloadOf(event)
  switch (event.type) {
    case 'connection.request':
    case 'connection.update': {
      const card = connectionFrom(payload, event.session_id ?? '')
      return card ? showConnection(state, card) : state
    }
    case 'message.start': {
      // A prompt sent while the earlier turn was running joins the end of that turn's
      // rows before it is confirmed, so its own row never sits between a board and the
      // reply that named it (issue 550).
      const items = promotePending(state.items)
      const admission = event.admission_id ?? str(payload.admission_id)
      // Another app's start: its message is read in later (chatCatchUp.ts), so until it is drawn the last
      // rows are still the finished turn's (issue 2701). A turn this window starts clears the mark.
      const turnElsewhere: true | undefined = startsElsewhere(state) ? true : undefined
      const started = { ...state, running: true, turnEnd: undefined, status: undefined, items, turnFrom: items.length, turnAt: Date.now(), turnAdmission: admission, turnElsewhere }
      if (admission) return releaseHeld(started, admission)
      // `hermes dashboard` relays a forwarded message's own turn without naming it: the oldest held one
      // (liveWork.ts). The Webapp names every turn's admission, so this never guesses there.
      if (state.readStarted?.length) return { ...started, readStarted: state.readStarted.slice(1) }
      const oldest = state.held?.[0]?.admission
      // Another app's message listed ahead of the oldest held one (or with none held) starts first: this start is
      // its turn, and the held send waits for its own (hermes-conduit 3420, 3444).
      const other = otherStartAhead(state, oldest)
      if (other) return { ...started, otherStarts: [...(state.otherStarts ?? []).slice(-7), other] }
      return oldest ? releaseHeld(started, oldest) : started
    }
    case 'message.delta': {
      const text = payload.text
      if (text === null) return { ...state, items: seal(state.items) }
      if (typeof text !== 'string' || !text) return state
      // Turn events only confirm prompts that were queued before this turn began; a
      // prompt sent during it keeps its mark until its own message.start (issue 550).
      return { ...state, running: true, items: appendStreaming(confirmPending(state.items, state.turnFrom), 'assistant', text) }
    }
    // `thinking.delta` is not the model's reasoning: its spinner faces draw nothing, its wait lines are the status.
    case 'reasoning.delta': {
      const text = str(payload.text)
      if (!text) return state
      return { ...state, running: true, items: appendStreaming(state.items, 'thinking', text) }
    }
    case 'message.interim': {
      const text = silenceShown(str(payload.text) ?? '')
      if (!text.trim() || payload.already_streamed === true) return { ...state, items: sealInterim(state, text) }
      return {
        ...state,
        items: [...seal(state.items), { kind: 'assistant', key: nextKey('a'), text, at: Date.now(), streaming: false, interim: 'whole' }]
      }
    }
    case 'tool.start': {
      const toolId = str(payload.tool_id) ?? nextKey('tool')
      // Some providers number their calls per turn (`functions.web_search:0`), and Hermes sends `""` for a call with
      // no id, so a call can carry an earlier one's id: its row takes a key of its own, as two rows under one key
      // leave one on the page after it goes.
      const key = state.items.some(item => item.key === `tool-${toolId}`) ? nextKey('tool') : `tool-${toolId}`
      const name = str(payload.name)
      // Keep the current name verbatim for tool routing and classification.
      const legacyTitleName = !name?.trim() ? str(payload.tool_name)?.trim() : undefined
      // A start sent again for a call still running (a resync) is the same call: its card stays one card. Calls
      // with no id all share `""`, so those are never taken for each other.
      const running = toolId ? state.items.findLastIndex(item => item.kind === 'tool' && item.toolId === toolId) : -1
      if (running >= 0 && (state.items[running] as ToolItem).status === 'running') {
        const prior = state.items[running] as ToolItem
        // Sent again without its arguments, a wait's limit is still a wait's.
        const resent = stepLimit(name ?? prior.name, payload.args, payload.deadline_s)
        const items = [...state.items]
        items[running] = {
          ...prior,
          ...(name ? { name } : {}),
          // A start that names the tool drops an earlier blank start's alias (#1895's review).
          ...(legacyTitleName ? { legacyTitleName } : name?.trim() ? { legacyTitleName: undefined } : {}),
          context: str(payload.context) ?? str(payload.preview) ?? prior.context,
          limit: resent ? { ...resent, ...(prior.limit?.wait ? { wait: true as const } : {}) } : prior.limit
        }
        return { ...state, running: true, items }
      }
      const limit = stepLimit(name, payload.args, payload.deadline_s)
      const item: ToolItem = {
        kind: 'tool',
        key,
        toolId,
        name: name ?? 'tool',
        ...(legacyTitleName ? { legacyTitleName } : {}),
        context: str(payload.context) ?? str(payload.preview),
        status: 'running',
        at: Date.now(),
        ...(onUserComputer(payload.args) ? { onUser: true as const } : {}),
        ...(limit ? { limit } : {})
      }
      return { ...state, running: true, items: [...seal(state.items), item] }
    }
    case 'tool.progress': {
      const toolId = str(payload.tool_id)
      const at = toolId ? state.items.findLastIndex(item => item.kind === 'tool' && item.toolId === toolId) : -1
      const progress = stepProgress(payload)
      // Words alone keep the share it last gave. One that lands after its call ended has nothing left to say.
      if (at < 0 || !progress || (state.items[at] as ToolItem).status !== 'running') return state
      return { ...state, items: state.items.map((item, i) => (i === at ? { ...(item as ToolItem), progress: { ...(item as ToolItem).progress, ...progress } } : item)) }
    }
    case 'tool.complete': {
      const toolId = str(payload.tool_id)
      // The newest call under the id: an earlier turn's call numbered the same keeps its own result.
      const at = state.items.findLastIndex(item => item.kind === 'tool' && item.toolId === toolId)
      const started = at < 0 ? undefined : (state.items[at] as ToolItem)
      // A blank name the start named in `tool_name` (an older gateway) is still the plan's tool (#1894's review).
      const completedName = str(payload.name)?.trim() ? str(payload.name) : started ? shownToolName(started) : str(payload.name)
      const plan = isPlanTool(completedName) ? parsePlan(payload.result) : null
      const items = state.items.map((item, index) =>
        index === at && item.kind === 'tool'
          ? {
              ...item,
              status: 'done' as const,
              summary: str(payload.summary) ?? item.summary,
              board: boardFrom(shownToolName(item), payload.result, payload.args) ?? item.board,
              args: toolDetail(payload.args) ?? item.args,
              ...(onUserComputer(payload.args) || item.onUser ? { onUser: true as const, ...(refusedOnUser(payload.result) ? { notRun: true as const } : {}) } : {}),
              result: toolDetail(payload.result) ?? item.result,
              ...(movedToBackground(shownToolName(item), payload.result) ? { moved: true as const } : {}),
              ...withPicture(lookedAt(shownToolName(item), payload.args)),
              // No duration from Hermes: the time it ran here, so the card's count lands on a time instead of vanishing.
              durationS: typeof payload.duration_s === 'number' ? payload.duration_s : (item.durationS ?? ranFor(item))
            }
          : item
      )
      return plan ? { ...state, items, plan } : { ...state, items }
    }
    case 'status.update': {
      const text = str(payload.text)
      return text ? { ...state, status: text, waiting: undefined } : state
    }
    // Hermes names a provider wait here ("rate limited, retrying in 60s (attempt 2/3)"); an empty frame, sent when the
    // next call starts, clears it. Without this the chat sat on Thinking… for the whole retry (issue 1353).
    case 'thinking.delta': {
      const text = str(payload.text)?.trim() ?? ''
      if (!text) return state.waiting ? { ...state, status: undefined, waiting: undefined } : state
      return state.running && WAIT_LINE.test(text) ? { ...state, status: text, waiting: true } : state
    }
    case 'message.complete': {
      let items = seal(confirmPending(state.items, state.turnFrom))
      const finalText = silenceShown(str(payload.text) ?? str(payload.rendered) ?? '')
      const lastUser = items.map(i => i.kind).lastIndexOf('user')
      // A hidden turn has no row of the user's: its replies are the ones since its start, not since
      // the last message, or a reply sent whole (no deltas) after an earlier one is dropped (desktop#432).
      // Commentary isn't the reply, streamed or whole, unless the reply is those same words or the turn was stopped.
      const stopped = str(payload.status) === 'interrupted'
      const repliedThisTurn = drewSinceTurn(
        items.filter((i, at) => at < (state.turnFrom ?? 0) || stopped || i.kind !== 'assistant' || !i.interim || i.text.trim() === finalText?.trim()),
        state.turnFrom
      )
      const drew = drewSinceTurn(items, state.turnFrom) || !!finalText?.trim()
      if (finalText?.trim() && !repliedThisTurn) {
        items = [...items, { kind: 'assistant', key: nextKey('a'), text: finalText.trim(), at: Date.now(), streaming: false }]
      } else if (payload.response_transformed === true && finalText?.trim()) {
        // The plugin changed the reply as it ended (what a card was filled with, a line it adds): Hermes keeps that text.
        const from = runningTurnStart({ ...state, items })
        const at = items.findLastIndex(i => i.kind === 'assistant')
        const streamed = items[at]
        if (at >= from && streamed?.kind === 'assistant' && !streamed.interim && !streamed.commentaryOf) {
          const text = withoutSaid(finalText, items.slice(from, at)).trim()
          if (text) items = items.map((item, i) => (i === at ? { ...streamed, text } : item))
        }
      }
      // The reply is words already said on the way: tools may have run since, so the turn is counted to now.
      const said = items.findLastIndex(i => i.kind === 'assistant')
      const settled = items[said]
      // A turn already running when the chat opened has no turnAt: it's counted from its prompt.
      const began = state.turnAt ?? items.findLast((i): i is Extract<TranscriptItem, { kind: 'user' }> => startsTurn(i))?.at
      if (began != null && said >= (state.turnFrom ?? 0) && settled?.kind === 'assistant' && settled.interim && settled.text.trim() === finalText?.trim())
        items = items.map((item, i) => (i === said ? { ...settled, turnDuration: Math.max(0, Date.now() - began) / 1000 } : item))
      // The reply's stored row, when the gateway names it: reply speeds and reactions find it by that.
      // Only a reply this turn drew: a hidden turn that drew none leaves an earlier turn's reply alone.
      const persisted = payload.persisted_turn as { final_assistant_row_id?: unknown } | null | undefined
      const finalRow = persisted?.final_assistant_row_id
      if (typeof finalRow === 'number' && Number.isInteger(finalRow) && finalRow > 0 && !items.some(i => i.kind === 'assistant' && i.rowId === finalRow)) {
        const at = items.map(i => i.kind === 'assistant').lastIndexOf(true)
        const last = items[at]
        if (at > lastUser && at >= (state.turnFrom ?? 0) && last?.kind === 'assistant' && !last.commentaryOf && !last.rowId) items = items.map((item, i) => (i === at ? { ...last, rowId: finalRow } : item))
      }
      // Tools the turn ended without finishing (a stop) aren't running any more.
      items = items.map(item => (item.kind === 'tool' && item.status === 'running' ? { ...item, status: 'done' as const, durationS: item.durationS ?? ranFor(item) } : item))
      const status = str(payload.status)
      if (status === 'error') {
        const error = str(payload.error) ?? str(payload.failure_reason) ?? t('The turn failed.')
        items = [...items, { kind: 'notice', key: nextKey('n'), text: error, tone: 'error' }]
      } else if (status === 'interrupted') {
        items = [...items, { kind: 'notice', key: nextKey('n'), text: t('Stopped'), tone: 'info' }]
      }
      // An interrupt already said this turn was stopped: the complete that follows may not name it.
      const turnEnd: TurnEnd = state.turnEnd === 'cut' || status === 'error' || status === 'interrupted' ? 'cut' : 'finished'
      return { ...state, items, running: false, turnEnd, status: undefined, turnFrom: undefined, turnAt: undefined, newestUndrawn: drew ? undefined : true }
    }
    case 'message.reaction': {
      // The agent reacted (or a reaction changed elsewhere): the row's whole list. A live reply
      // with no row yet is the newest of that role, the agent tool's default, and learns its row.
      const rowId = typeof payload.row_id === 'number' && Number.isInteger(payload.row_id) && payload.row_id > 0 ? payload.row_id : null
      if (!rowId) return state
      // Your own message can carry the agent's reaction too (issue 1020), as on the phone.
      const reactions = reactionsFrom(payload.reactions)
      const known = state.items.find(i => (i.kind === 'assistant' || i.kind === 'user') && i.rowId === rowId)
      if (known) return setReactions(state, known.key, reactions)
      // A stored row drawn as a card (a brief, what its bot passed on, a job report) shows no reactions: one on it
      // is dropped here rather than falling to the newest row-less message, which isn't the row reacted to.
      const storedKey = `row-${rowId}`
      if (state.items.some(i => i.key === storedKey || (i.kind === 'assistant' && i.commentaryOf === storedKey))) return state
      const role = str(payload.role)
      if (role !== 'assistant' && role !== 'user') return state
      const live = [...state.items].reverse().find(i => i.kind === role && !i.rowId && !(i.kind === 'user' ? i.pending : i.commentaryOf))
      return live ? setReactions(state, live.key, reactions, rowId) : state
    }
    case 'user.message': {
      // Sent from another client of this chat (the phone).
      const kind = str(payload.display_kind)
      const said = kind === 'steer' ? steerWords(str(payload.text) ?? '') : (str(payload.text) ?? '')
      const result = kind === 'internal_notification' ? workResultNote(said, metadataOf(payload.display_metadata)) : null
      if (result) return { ...state, items: [...seal(state.items), { kind: 'result', key: nextKey('w'), ...result, at: Date.now() }] }
      const item = userRow(nextKey('u'), said, Date.now())
      if (!item) return state
      if (item.kind === 'user') Object.assign(item, carrierOf(said, item.text))
      if (item.kind === 'user' && typeof payload.row_id === 'number' && Number.isSafeInteger(payload.row_id)) item.rowId = payload.row_id
      const steer = item.kind === 'user' && kind === 'steer'
      return { ...state, items: [...seal(state.items), steer ? { ...item, steer: true } : item] }
    }
    case 'review.summary': {
      const review = reviewFromText(str(payload.text) ?? str(payload.content) ?? '', true)
      if (!review) return state
      const details = Array.isArray(payload.details) ? payload.details.filter((d): d is string => typeof d === 'string' && !!d.trim()) : []
      const all = [...new Set([...review.details, ...details])]
      return { ...state, items: [...seal(state.items), { kind: 'review', key: nextKey('rv'), summary: review.summary, details: all, body: review.body, at: Date.now() }] }
    }
    case 'btw.complete':
    case 'background.complete': {
      const note = sideAgentAnswer(event)
      return note ? addOutput(state, { text: note, format: 'markdown' }) : state
    }
    case 'message.interrupted':
    case 'session.interrupted': {
      // As at a turn's end: a stopped turn's tools aren't running any more, so the next turn's call under the same
      // id draws its own card.
      const stopped = state.running || state.turnFrom !== undefined
      // The stopped turn took its prompt, as at `message.complete`.
      const items = seal(stopped ? confirmPending(state.items, state.turnFrom) : state.items)
      // A turn stopped before it drew a reply leaves none of its own to name, as at `message.complete`: naming the
      // earlier turn's reply as "the newest" lands a reaction on the stopped turn's stored row (issue 1097).
      // Only a turn still open here has anything to recompute: a duplicate or late interrupt, after
      // `message.complete` cleared `turnFrom` and set the flag, must leave it as the turn's end set it.
      // `turnFrom` stays, since a `message.complete` for this same stop can still follow and needs where the turn began.
      const drew = stopped && drewSinceTurn(items, state.turnFrom)
      return {
        ...state,
        running: false,
        turnEnd: stopped ? 'cut' : state.turnEnd,
        status: undefined,
        turnAt: undefined,
        newestUndrawn: stopped ? (drew ? undefined : true) : state.newestUndrawn,
        items: items.map(item => (item.kind === 'tool' && item.status === 'running' ? { ...item, status: 'done' as const, durationS: item.durationS ?? ranFor(item) } : item))
      }
    }
    case 'error': {
      const text = str(payload.message)
      if (!text) return state
      return { ...state, items: [...state.items, { kind: 'notice', key: nextKey('n'), text, tone: 'error' }] }
    }
    case 'notification.show':
      return showHermesNotice(state, payload)
    case 'notification.clear': {
      const key = str(payload.key)?.trim()
      return key ? clearHermesNotice(state, key) : state
    }
    default:
      return state
  }
}

/**
 * A connection frame: it updates the card it belongs to (an older frame
 * changes nothing), or opens one when it's still open. A settled operation
 * this chat never showed opens no card (#1988, #1993).
 */
export function showConnection(state: TranscriptState, card: ConnectionCard): TranscriptState {
  const index = state.items.findIndex(item => item.kind === 'connection' && item.card.opId === card.opId)
  if (index < 0) return card.settled ? state : { ...state, items: [...state.items, { kind: 'connection', key: nextKey('c'), card }] }
  const shown = state.items[index] as ConnectionItem
  const next = appliedOver(card, shown.card)
  if (!next) return state
  const items = [...state.items]
  items[index] = { ...shown, card: next }
  return { ...state, items }
}

/** The connection card still waiting on the user, if any. */
export function openConnection(state: TranscriptState): ConnectionCard | null {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i]!
    if (item.kind === 'connection' && !item.card.settled) return item.card
  }
  return null
}

/** A command's output or a note, after what's there (a live reply's words stay above it). */
export function addOutput(state: TranscriptState, output: { command?: string; text: string; format: OutputItem['format'] }): TranscriptState {
  // A key no other launch gives, as the chat keeps its notes across them (chatNotes.ts).
  return { ...state, items: [...seal(state.items), { kind: 'output', key: newNoteKey(), ...output }] }
}

export function addNotice(state: TranscriptState, text: string, tone: NoticeItem['tone'] = 'info'): TranscriptState {
  return { ...state, items: [...state.items, { kind: 'notice', key: nextKey('n'), text, tone }] }
}

/**
 * Rows read in from the stored transcript before the chat's, drawn above
 * them: a chat opened on its newest page reads the page before it when the
 * reader scrolls up (`olderRows`). A too-long chat's note stays on top, and
 * a row the chat already draws — paging by offset can serve it twice while
 * the chat writes — isn't drawn again.
 */
export function prependOlder(state: TranscriptState, items: TranscriptItem[]): TranscriptState {
  const known = new Set(state.items.map(item => item.key))
  const fresh = items.filter(item => !known.has(item.key))
  if (!fresh.length) return state
  let at = 0
  while (at < state.items.length && state.items[at]!.key === 'long-chat') at++
  // The turn boundary is an index: rows read above it move it down by just the new rows.
  const turnFrom = state.turnFrom === undefined ? undefined : state.turnFrom + fresh.length
  return { ...state, items: [...state.items.slice(0, at), ...fresh, ...state.items.slice(at)], turnFrom }
}

/**
 * The rows `kept` draws above the first one `state` draws too: the pages a
 * reader scrolled up through, when the chat is read again on its newest
 * page. Nothing when the two share no row, since rows between them would
 * be missing.
 */
export function olderPagesOf(kept: TranscriptState, state: TranscriptState): TranscriptItem[] {
  const drawn = new Set(state.items.map(item => item.key))
  const at = kept.items.findIndex(item => item.key !== 'long-chat' && drawn.has(item.key))
  return at <= 0 ? [] : kept.items.slice(0, at).filter(item => item.key !== 'long-chat')
}

/**
 * A running turn's reply so far, less what the chat's rows already draw. A
 * resume's `inflight.assistant` is everything the turn has streamed, and a
 * turn working through tools has stored its earlier parts as rows of their
 * own, so drawing it whole says them twice (seen on a reconnect mid-turn,
 * desktop#485's hand check). A row leaves off a silence marker its reply opened
 * with, which the streamed text still has. Rows that don't lead the text leave
 * it whole.
 */
export function inflightRemainder(state: TranscriptState, text: string): string {
  let last = -1
  state.items.forEach((item, i) => {
    if (item.kind === 'user') last = i
  })
  let rest = text
  for (const item of state.items.slice(last + 1)) {
    if (item.kind !== 'assistant' || item.commentaryOf) continue
    const said = item.text.trim()
    if (!said) continue
    let ahead = rest.trimStart()
    if (!ahead.startsWith(said)) ahead = withoutLead(ahead)
    if (!ahead.startsWith(said)) break
    rest = ahead.slice(said.length)
  }
  return rest.trimStart()
}

/**
 * A queued prompt's own turn starts: its rows go after the earlier turn's rows,
 * but only the oldest pending row is confirmed. The rest stay queued for theirs.
 */
function promotePending(items: TranscriptItem[]): TranscriptItem[] {
  const pending = items.filter((item): item is UserItem => item.kind === 'user' && !!item.pending)
  if (!pending.length) return items
  return [
    ...items.filter(item => !(item.kind === 'user' && item.pending)),
    ...pending.map((item, i) => (i === 0 ? { ...item, pending: false as const } : item))
  ]
}

/** Confirm pending prompts, unless `keepFrom` says they arrived after the turn these events belong to. */
function confirmPending(items: TranscriptItem[], keepFrom?: number): TranscriptItem[] {
  if (!items.some(item => item.kind === 'user' && item.pending)) return items
  return items.map((item, i) =>
    item.kind === 'user' && item.pending && (keepFrom === undefined || i < keepFrom) ? { ...item, pending: false } : item
  )
}

export function addPendingUser(state: TranscriptState, text: string, attachments: Attachment[] = [], key = nextKey('u')): TranscriptState {
  const item: UserItem = userItem(key, text, Date.now()) ?? { kind: 'user' as const, key, text, at: Date.now() }
  const all = [...attachments, ...(item.attachments ?? [])]
  return { ...state, items: [...state.items, { ...item, ...(all.length ? { attachments: all } : {}), pending: true }] }
}

/**
 * A pending message's words, once they are known: a voice message goes to its chat as Send is clicked, and what Hermes
 * heard joins its bubble when the transcription comes back. Only the message `key`, pending or not: another turn's start
 * may have confirmed it meanwhile; anything else stands.
 */
export function retextPendingUser(state: TranscriptState, key: string, text: string, attachments?: Attachment[]): TranscriptState {
  const index = state.items.findIndex(i => i.kind === 'user' && i.key === key)
  if (index < 0) return state
  const items = [...state.items]
  items[index] = { ...(items[index] as UserItem), text: cleanUserText(text).text, ...(attachments ? { attachments } : {}) }
  return { ...state, items }
}

/**
 * The send's own bubble: by its `key` when given, pending or not (a voice message's bubble stays up through its
 * transcription, and another turn's start may confirm it meanwhile), else the last pending one. A key that names
 * no row finds none: its bubble left (a history read replaced it), and another send's bubble isn't it.
 */
function sentUserIndex(state: TranscriptState, key?: string): number {
  if (key !== undefined) return state.items.findIndex(i => i.kind === 'user' && i.key === key)
  return state.items.map(i => i.kind === 'user' && i.pending).lastIndexOf(true)
}

/**
 * A sent message taken back whole: its words went back to the composer, so its bubble (pending, or confirmed by an
 * earlier turn's start) leaves the transcript.
 */
export function withdrawPendingUser(state: TranscriptState, key?: string): TranscriptState {
  const index = sentUserIndex(state, key)
  if (index < 0) return state
  // A row taken back above the turn boundary moves the boundary up with it.
  const turnFrom = state.turnFrom === undefined || state.turnFrom <= index ? state.turnFrom : state.turnFrom - 1
  return { ...state, items: state.items.filter((_, i) => i !== index), turnFrom }
}

/**
 * A send that failed: the reason goes under its bubble. Its bubble not here (another chat is shown now: the
 * transcript is the one on screen), nothing changes, so neither another send's bubble nor another chat gets it.
 */
export function failPendingUser(state: TranscriptState, error: string, key?: string): TranscriptState {
  const index = sentUserIndex(state, key)
  if (index < 0) return state
  const items = [...state.items]
  items.splice(index + 1, 0, { kind: 'notice', key: nextKey('n'), text: `Not sent: ${error}`, tone: 'error' })
  items[index] = { ...(items[index] as UserItem), pending: false }
  // A notice put in above the turn boundary (a bubble an earlier turn's start confirmed) moves the boundary down.
  const turnFrom = state.turnFrom === undefined || state.turnFrom <= index ? state.turnFrom : state.turnFrom + 1
  return { ...state, items, turnFrom }
}

/**
 * History rows of conduit_show calls without their board: session.resume
 * leaves tool answers out. A finished row still under the wrapper's name
 * counts too, since only the REST page says which tool it ran.
 */
export function missingBoards(state: TranscriptState): string[] {
  return state.items.flatMap(item =>
    item.kind === 'tool' && !item.board && (shownToolName(item).toLowerCase() === SHOW_TOOL || (item.status === 'done' && isWrapperName(item.name))) ? [item.toolId] : []
  )
}

/** The tool ids a full history read still has to settle, minus those a read already failed to settle. */
export function missingToolIds(state: TranscriptState, skip: ReadonlySet<string> = new Set()): string[] {
  const ids = new Set<string>()
  for (const item of state.items) {
    if (item.kind !== 'tool' || skip.has(item.toolId)) continue
    const boardMissing = !item.board && (shownToolName(item).toLowerCase() === SHOW_TOOL || (item.status === 'done' && isWrapperName(item.name)))
    const detailsMissing = item.status === 'done' && !item.result && !item.board
    if (boardMissing || detailsMissing) ids.add(item.toolId)
  }
  return [...ids]
}

/** History rows without the call's details (session.resume leaves them out), or a board to draw. */
export function missingDetails(state: TranscriptState, skip: ReadonlySet<string> = new Set()): boolean {
  return missingToolIds(state, skip).length > 0
}

/**
 * The boards of conduit_show rows and every row's arguments and result, from
 * their answers by tool call id (the REST transcript has them). A call made
 * through the deferred `tool_call` wrapper resumes under that name, while its
 * answer's row names the tool that ran (`conduit_show`), so the board is read
 * and the row shown under the tool it ran, with the tool's own arguments —
 * as the live events and the phone do (desktop#389).
 */
export function attachBoards(
  state: TranscriptState,
  answers: Map<string, string>,
  args: Map<string, string> = new Map(),
  names: Map<string, string> = new Map()
): TranscriptState {
  let changed = false
  const items = state.items.map(item => {
    if (item.kind !== 'tool') return item
    const named = names.get(item.toolId)
    const answer = answers.get(item.toolId)
    // A wrapped call shows the tool's own arguments, not the wrapper's envelope:
    // the envelope counts when it names the tool the answer verified, which also
    // covers a row fromHistory already unwrapped to a tool that took no arguments.
    const rawArgs = args.get(item.toolId)
    const unwrapped = unwrappedCall(rawArgs)
    const verified = !!unwrapped && !!named && unwrapped.name.toLowerCase() === named.toLowerCase()
    const shownArgs = verified ? unwrapped.arguments : rawArgs
    // A show that answered only {ok: true} drew the cards it was given, so the restore reads them too.
    const board = item.board ?? (answer === undefined ? null : boardFrom(named ?? shownToolName(item), answer, shownArgs))
    const result = item.result ?? (answer === undefined ? undefined : toolDetail(answer))
    // A row drawn under another tool's name (an envelope that diverged from its answer) holds
    // that tool's arguments: the page's replace them, as they fill a row that had none.
    const renamed = !!named && named.toLowerCase() !== item.name.toLowerCase() && !isWrapperName(item.name) && rawArgs !== undefined
    const given = (renamed ? undefined : item.args) ?? (shownArgs !== undefined ? toolDetail(shownArgs) : undefined)
    const picture = (renamed ? undefined : item.picture) ?? lookedAt(named ?? shownToolName(item), shownArgs)
    const noArgs = (renamed ? undefined : item.noArgs) ?? (verified && given === undefined ? (true as const) : undefined)
    // A resume that left the call's details out still marks where it ran, and that it was refused there.
    const onUser = item.onUser || onUserComputer(shownArgs)
    const notRun = item.notRun || (onUser && answer !== undefined && refusedOnUser(answer))
    if ((!named || named === item.name) && board === (item.board ?? null) && result === item.result && given === item.args && noArgs === item.noArgs && onUser === !!item.onUser && notRun === !!item.notRun && picture === item.picture) return item
    changed = true
    const next: ToolItem = { ...item, ...(named && named !== item.name ? { name: named } : {}), ...(board ? { board } : {}), ...(onUser ? { onUser: true } : {}), ...(notRun ? { notRun: true as const } : {}), result, args: given }
    if (picture) next.picture = picture
    else delete next.picture
    if (noArgs) next.noArgs = noArgs
    else delete next.noArgs
    return next
  })
  return changed ? { ...state, items } : state
}

/**
 * The tool details a kept copy of the chat already had (boards, results,
 * arguments), filled into a fresh resume's rows by tool call id, so opening
 * the chat again doesn't read the REST page for answers that never change
 * (desktop#293). Only blanks are filled, as in attachBoards.
 */
export function withKeptDetails(state: TranscriptState, kept: TranscriptState | null | undefined): TranscriptState {
  if (!kept) return state
  const details = new Map<string, ToolItem>()
  // Only a kept row with its arguments stands in: one without them (a live board's answer carries none)
  // leaves the row to the REST page, the only place they come from. A call known to take none has them all.
  for (const item of kept.items)
    if (item.kind === 'tool' && (item.args !== undefined || item.noArgs) && (item.board || item.result !== undefined)) details.set(item.toolId, item)
  if (!details.size) return state
  let changed = false
  const items = state.items.map(item => {
    if (item.kind !== 'tool') return item
    const known = details.get(item.toolId)
    if (!known) return item
    // A title the live start named for an older gateway stays on the re-read row (desktop#844).
    const legacyTitleName = item.legacyTitleName ?? known.legacyTitleName
    // The kept row names the tool the page's answer verified. A fresh resume
    // can still say tool_call (an envelope that won't read), or name another
    // tool than the one that ran (an envelope that diverged from its answer):
    // either way the verified name wins, so every open draws the same row.
    // A kept row still under the wrapper's name says nothing.
    const name = isWrapperName(known.name) ? item.name : known.name
    const diverged = name !== item.name && !isWrapperName(item.name)
    const board = item.board ?? known.board
    const result = item.result ?? known.result
    // An envelope that named another tool gave that tool's arguments, not this one's.
    const args = diverged ? known.args : (item.args ?? known.args)
    const noArgs = diverged ? known.noArgs : (item.noArgs ?? known.noArgs)
    const picture = diverged ? known.picture : (item.picture ?? known.picture)
    const onUser = !!(item.onUser || known.onUser)
    const notRun = !!(item.notRun || known.notRun)
    if (name === item.name && board === item.board && result === item.result && args === item.args && noArgs === item.noArgs && legacyTitleName === item.legacyTitleName && onUser === !!item.onUser && notRun === !!item.notRun && picture === item.picture)
      return item
    changed = true
    const next: ToolItem = { ...item, ...(name !== item.name ? { name } : {}), ...(board ? { board } : {}), ...(legacyTitleName ? { legacyTitleName } : {}), ...(onUser ? { onUser: true } : {}), ...(notRun ? { notRun: true as const } : {}), result, args }
    if (picture) next.picture = picture
    else delete next.picture
    if (noArgs) next.noArgs = noArgs
    else delete next.noArgs
    return next
  })
  return changed ? { ...state, items } : state
}

/** Whether two rows' plain values say the same; a field set to undefined is one left out. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((value, i) => sameValue(value, (b as unknown[])[i]))
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  for (const key in left) if (!sameValue(left[key], right[key])) return false
  for (const key in right) if (right[key] !== undefined && left[key] === undefined) return false
  return true
}

/**
 * The transcript with every row the one on screen already draws the same
 * kept as that very row: a row is drawn again only when it's another
 * object, and a chat read again (its copy, its page, then its open) mostly
 * brings back the rows it had.
 */
export function withKeptRows(state: TranscriptState, drawn: TranscriptState): TranscriptState {
  if (state.items === drawn.items || !state.items.length || !drawn.items.length) return state
  const held = new Map(drawn.items.map(item => [item.key, item]))
  const items = state.items.map(item => {
    const same = held.get(item.key)
    return same && sameValue(same, item) ? same : item
  })
  const unchanged = items.length === drawn.items.length && items.every((item, i) => item === drawn.items[i])
  return { ...state, items: unchanged ? drawn.items : items }
}

/** Each call's arguments in a page of `/api/sessions/{id}/messages`, from the assistant rows' tool_calls, by call id. */
export function toolArgs(raw: unknown): Map<string, string> {
  const args = new Map<string, string>()
  const messages = (raw as { messages?: unknown } | null)?.messages
  for (const row of Array.isArray(messages) ? (messages as { role?: string; tool_calls?: unknown }[]) : []) {
    if (row.role !== 'assistant' || !Array.isArray(row.tool_calls)) continue
    for (const call of row.tool_calls as { id?: unknown; function?: { arguments?: unknown } }[]) {
      if (typeof call?.id === 'string' && typeof call.function?.arguments === 'string') args.set(call.id, call.function.arguments)
    }
  }
  return args
}

/** Each tool row's answer in a page of `/api/sessions/{id}/messages`, by tool call id. */
export function toolAnswers(raw: unknown): Map<string, string> {
  const answers = new Map<string, string>()
  const messages = (raw as { messages?: unknown } | null)?.messages
  for (const row of Array.isArray(messages) ? (messages as HistoryRow[]) : []) {
    if (row.role === 'tool' && typeof row.tool_call_id === 'string') answers.set(row.tool_call_id, rowText(row))
  }
  return answers
}

/**
 * Each tool row's tool name in that page, by tool call id: the tool that ran,
 * which a wrapped call's resume row doesn't name. The REST rows carry it as
 * `tool_name`; `name` is the field the desktop's resume events use.
 */
export function toolNames(raw: unknown): Map<string, string> {
  const names = new Map<string, string>()
  const messages = (raw as { messages?: unknown } | null)?.messages
  for (const row of Array.isArray(messages) ? (messages as HistoryRow[]) : []) {
    const name = row.tool_name ?? row.name
    if (row.role === 'tool' && typeof row.tool_call_id === 'string' && typeof name === 'string' && name) names.set(row.tool_call_id, name)
  }
  return names
}

/** A send the chat's queue took behind the running turn: its bubble waits in the dock, out of the transcript. */
/** The oldest message the last read listed ahead of `held` (any, with none held) that nothing here holds and whose start hasn't come. */
export function otherStartAhead(state: TranscriptState, held: string | undefined): string | undefined {
  const rows = state.ahead ?? []
  const mine = held === undefined ? Infinity : (rows.find(row => row.admission === held)?.sequence ?? Infinity)
  const holding = new Set((state.held ?? []).map(h => h.admission))
  return rows
    .filter(row => row.sequence < mine && !holding.has(row.admission) && !(state.otherStarts ?? []).includes(row.admission))
    .sort((a, b) => a.sequence - b.sequence)[0]?.admission
}

export function holdSent(state: TranscriptState, key: string, admission: string): TranscriptState {
  const item = state.items.find((i): i is UserItem => i.kind === 'user' && i.key === key)
  if (!item) return state
  // Its receipt came after its turn's `message.start` (hermes-conduit 4884): it already runs, so it stays where it
  // is, and a later message of its batch drawn on its own meanwhile joins its bubble.
  if (admission === state.turnAdmission) return startedLate(state, item, admission)
  const { items, turnFrom } = joinAround(state.items, state.items.indexOf(item), state.turnFrom)
  return {
    ...state,
    items,
    turnFrom,
    held: [...(state.held ?? []).filter(h => h.admission !== admission), { admission, item: { ...item, pending: false } }]
  }
}

/**
 * Its turn started (or it went into the running one): the message comes back, after what's there. `steer`: it
 * went into the running turn (Send now), so it is part of that turn.
 */
export function releaseHeld(state: TranscriptState, admission: string, steer = false): TranscriptState {
  const held = state.held?.find(h => h.admission === admission)
  if (!held) return state
  return {
    ...state,
    items: [...seal(state.items), { ...held.item, at: Date.now(), ...(steer ? { steer: true as const } : {}) }],
    held: state.held!.filter(h => h !== held),
    released: [...(state.released ?? []).slice(-15), admission],
    ...(steer ? {} : { startedItems: [...(state.startedItems ?? []).slice(-15), { admission, key: held.item.key }] })
  }
}

/**
 * Hermes 1.0.7 runs one sender's waiting messages as one turn (gateway/session_queue_batch.py): their words joined by
 * a blank line, the turn's `message.start` naming only the first, and the queue then lists the rest `started` in that
 * turn's generation. A held one of those comes back with the first: into its bubble, as Hermes stores the turn's one
 * message, or below it on its own when the first isn't a message of ours drawn here or either is automated. Only the
 * turn whose start this chat saw (`turnAdmission`): another brings back none, as it brings back no first message.
 * Hermes 1.0.6 runs one message a turn, so nothing here changes for it.
 */
export function joinBatched(state: TranscriptState, rows: QueuedPrompt[]): TranscriptState {
  if (!state.held?.length) return state
  const inTurn = (row: QueuedPrompt) => row.status === 'started' && !row.steering && row.generation !== undefined
  const head = rows.find(row => row.admissionId === state.turnAdmission && inTurn(row))
  if (!head) return state
  let next = state
  for (const row of [...rows].sort((a, b) => a.sequence - b.sequence)) {
    if (row === head || !inTurn(row) || row.generation !== head.generation || row.sequence < head.sequence) continue
    const held = next.held?.find(h => h.admission === row.admissionId)
    if (!held) continue
    const key = isAutomated(head) || isAutomated(row) ? undefined : next.startedItems?.find(s => s.admission === head.admissionId)?.key
    const at = key ? next.items.findIndex(item => item.kind === 'user' && item.key === key) : -1
    const rest = { held: next.held!.filter(h => h !== held), released: [...(next.released ?? []).slice(-15), row.admissionId] }
    const batch = next.batches?.find(b => b.head === head.admissionId)
    if (at >= 0) {
      // In Hermes' run order, even when this push lists it after one an earlier push joined.
      const into = next.items[at] as UserItem
      const joining: Batch = {
        head: head.admissionId,
        base: batch?.base ?? { text: into.text, attachments: into.attachments },
        followers: [...(batch?.followers ?? []), { admission: row.admissionId, sequence: row.sequence, item: held.item }]
      }
      next = { ...next, ...rest, batches: withBatch(next.batches, joining), items: next.items.map((item, i) => (i === at ? joinedBubble(into, joining) : item)) }
      continue
    }
    // On its own, below the turn's last message of the user's, above its replies: at the turn's first row when it
    // has none of the user's yet, even if its reply began before this push came. Above a later one of its batch
    // drawn on its own already, as Hermes ran them.
    // The first's receipt may still come (holdSent): unless either is automated, it then takes this one in.
    const own = (item: UserItem): Batch => ({
      head: head.admissionId,
      base: batch?.base,
      followers: [...(batch?.followers ?? []), { admission: row.admissionId, sequence: row.sequence, item, own: true, ...(isAutomated(head) || isAutomated(row) ? { apart: true as const } : {}) }]
    })
    // After the turn's end, at the chat's end unless one of its batch Hermes ran later is drawn already.
    const turnFrom = next.turnFrom
    const from = turnFrom ?? 0
    const later = (batch?.followers ?? [])
      .filter(f => f.own && f.sequence > row.sequence)
      .map(f => next.items.findIndex(i => i.kind === 'user' && i.key === f.item.key))
      .filter(i => i >= from)
    if (turnFrom === undefined && !later.length) {
      next = { ...releaseHeld(next, row.admissionId), batches: withBatch(next.batches, own(held.item)) }
      continue
    }
    const below = later.length
      ? Math.min(...later)
      : Math.max(next.items.findLastIndex((item, i) => item.kind === 'user' && i >= from) + 1, from)
    const item: UserItem = { ...held.item, at: Date.now() }
    next = {
      ...next,
      ...rest,
      items: [...next.items.slice(0, below), item, ...next.items.slice(below)],
      startedItems: [...(next.startedItems ?? []).slice(-15), { admission: row.admissionId, key: item.key }],
      batches: withBatch(next.batches, own(item))
    }
  }
  return next
}

/** One of a batched turn's later messages: `own` when it was drawn in a bubble of its own, `apart` when it stays there. */
interface BatchFollower {
  admission: string
  sequence: number
  item: UserItem
  own?: true
  apart?: true
}

/** A batched turn's later messages, and the first's own words they join (`base`, once one has). */
export interface Batch {
  head: string
  base?: { text: string; attachments?: Attachment[] }
  followers: BatchFollower[]
}

function withBatch(batches: Batch[] | undefined, batch: Batch): Batch[] {
  return [...(batches ?? []).filter(b => b.head !== batch.head).slice(-7), batch]
}

/**
 * The first message's bubble with the joined ones' words and files after its own, in Hermes' run order. The stored
 * row and the agent's tapbacks one of them drew on its own bubble stay, as they name the turn's one message.
 */
function joinedBubble(into: UserItem, batch: Batch): UserItem {
  const joined = batch.followers.filter(f => !f.own).sort((a, b) => a.sequence - b.sequence)
  const base = batch.base ?? { text: into.text, attachments: into.attachments }
  const attachments = [...(base.attachments ?? []), ...joined.flatMap(f => f.item.attachments ?? [])]
  const rowId = into.rowId ?? joined.find(f => f.item.rowId !== undefined)?.item.rowId
  const reactions = into.reactions ?? joined.find(f => f.item.reactions?.length)?.item.reactions
  return {
    ...into,
    text: [base.text, ...joined.map(f => f.item.text)].join('\n\n'),
    attachments: attachments.length ? attachments : undefined,
    ...(rowId !== undefined ? { rowId } : {}),
    ...(reactions ? { reactions } : {})
  }
}

/**
 * A queued send whose receipt came after its turn's `message.start`: its bubble stays where it is, as the turn's,
 * and the later messages of its batch that came back on their own meanwhile join it (hermes-conduit 4884).
 */
function startedLate(state: TranscriptState, item: UserItem, admission: string): TranscriptState {
  const head: UserItem = { ...item, pending: false }
  const started = {
    ...state,
    items: state.items.map(i => (i === item ? head : i)),
    released: [...(state.released ?? []).slice(-15), admission],
    startedItems: [...(state.startedItems ?? []).slice(-15), { admission, key: item.key }]
  }
  const batch = state.batches?.find(b => b.head === admission)
  const joining = new Set(batch?.followers.filter(f => f.own && !f.apart).map(f => f.item.key))
  if (!batch || !joining.size) return started
  const kept = started.items.filter(i => !(i.kind === 'user' && joining.has(i.key)))
  // Each as its bubble is now, with what the agent's reply has put on it since.
  const drawn = (key: string) => started.items.find((i): i is UserItem => i.kind === 'user' && i.key === key)
  const followers = batch.followers.map(f => (joining.has(f.item.key) ? { admission: f.admission, sequence: f.sequence, item: drawn(f.item.key) ?? f.item } : f))
  const joined: Batch = { head: admission, base: { text: head.text, attachments: head.attachments }, followers }
  return {
    ...started,
    items: kept.map(i => (i === head ? joinedBubble(head, joined) : i)),
    batches: withBatch(state.batches, joined),
    turnFrom: started.turnFrom === undefined ? undefined : started.turnFrom - countBefore(started.items, joining, started.turnFrom)
  }
}

/** How many of the bubbles named sit above `index`. */
function countBefore(items: TranscriptItem[], keys: Set<string>, index: number): number {
  return items.slice(0, index).filter(i => i.kind === 'user' && keys.has(i.key)).length
}

/**
 * A message of the gateway's queue whose turn a live-work read names as running, that this transcript doesn't
 * hold (the chat was reopened while it waited, or another app sent it): it comes in from its queued words,
 * once, as a held one would.
 */
export function startQueuedWords(state: TranscriptState, admission: string, text: string): TranscriptState {
  // The words are drawn here: the running turn has its message, so the finished turn's last rows are only
  // its own until this point (transcript.ts turnElsewhere, the `otherStartAhead` path's start).
  const here = { ...state, turnElsewhere: undefined }
  if (state.held?.some(h => h.admission === admission)) return releaseHeld(here, admission)
  if (state.released?.includes(admission) || !text.trim()) return state
  return releaseHeld({ ...here, held: [...(state.held ?? []), { admission, item: { kind: 'user', key: nextKey('u'), text } }] }, admission)
}

/** Withdrawn or discarded: it never runs, so it never comes back. */
export function dropHeld(state: TranscriptState, admission: string): TranscriptState {
  if (!state.held?.some(h => h.admission === admission)) return state
  return { ...state, held: state.held.filter(h => h.admission !== admission) }
}

/** Edited: the new words wait as a new admission at the back of the line. */
export function reholdEdited(state: TranscriptState, admission: string, edited: string, text: string): TranscriptState {
  const held = state.held?.find(h => h.admission === admission)
  const rest = (state.held ?? []).filter(h => h.admission !== admission && h.admission !== edited)
  const item: UserItem = held ? { ...held.item, text } : { kind: 'user', key: nextKey('u'), text }
  return { ...state, held: [...rest, { admission: edited, item }] }
}

/**
 * The items without the one at `index`; a reply its bubble had split in two is one again. `turnFrom`, the running
 * turn's first item, moves up with a row taken from above it, and an earlier turn's reply is never joined to this
 * turn's (a delta that came before the queued send's receipt drew the live reply below the bubble, desktop#701).
 */
function joinAround(items: TranscriptItem[], index: number, turnFrom?: number): { items: TranscriptItem[]; turnFrom?: number } {
  const before = items[index - 1]
  const after = items[index + 1]
  const rest = items.filter((_, i) => i !== index)
  const from = turnFrom === undefined || turnFrom <= index ? turnFrom : turnFrom - 1
  const across = turnFrom !== undefined && index - 1 < turnFrom && index + 1 >= turnFrom
  if (before?.kind !== 'assistant' || after?.kind !== 'assistant' || across) return { items: rest, turnFrom: from }
  const joined: AssistantItem = { ...before, text: before.text + after.text, streaming: after.streaming }
  return { items: [...rest.slice(0, index - 1), joined, ...rest.slice(index + 1)], turnFrom: from }
}

/**
 * A `/btw` or `/background` answer's note, or null when the event isn't one
 * (a step summary's question, from here or the phone, labels a run instead).
 */
export function sideAgentAnswer(event: { type: string; payload?: unknown }): string | null {
  if (event.type !== 'btw.complete' && event.type !== 'background.complete') return null
  const payload = payloadOf(event)
  const text = str(payload.text)
  if (!text || (event.type === 'btw.complete' && isQuestion(str(payload.question)))) return null
  return sideAgentNote(event.type === 'btw.complete' ? 'btw' : 'background', str(payload.task_id) ?? '', text, str(payload.question))
}

/**
 * Which of your messages offer Edit and resend, with the `/undo N` that gives each back:
 * the Nth message of yours from the end, counting as Hermes counts a turn (a message still
 * on its way isn't sent yet, a steer is part of its turn). A steer offers none: `/undo`
 * takes back the whole turn it steers, not the correction alone (desktop#1633). Nor does a
 * message with files, pictures or a recording, which can't come back as they were.
 * Give it the chat's stored rows, not the drawn ones: a note drawn as a card is a turn to
 * Hermes too, and a row drawn as several pieces is one.
 */
export function editTurns(items: readonly TranscriptItem[]): Map<string, number> {
  const turns = new Map<string, number>()
  let seen = 0
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'user' || item.pending) continue
    seen++
    if (!item.steer && !item.clipRemnant && !item.attachments?.length) turns.set(item.key, seen)
  }
  return turns
}
