/**
 * Needs you: what Hermes is waiting on the user for.
 *
 * - Requests: the gateway's `approval` and `clarify` server requests for the
 *   chats this window has open, answered on their cards.
 * - The waiting list: the Conduit plugin's `GET /waiting` (one per profile),
 *   every chat of a profile with a wait, the phone's Needs you list
 *   (hermes-conduit issue 1705). It only reads; a row opens its chat, where
 *   the resume replays the request as a card.
 * - A relayed question (asked in another Hermes process, so Hermes drew no
 *   card in the chat): its row's `decision` drawn as a card in the chat that
 *   asked, answered through the plugin (`rowCards`, hermes-conduit issue 3626).
 * - Its workstreams: every one that waits on the user, the ones a bot's
 *   "needs you" counts (cut off by a restart or a stop, asking for the bot's
 *   screen, or an approval), each a row that opens the bot's Work panel, where
 *   its card answers it (notifier 0.230.0, Eric 2026-12-04: the count and the
 *   list read one list).
 * - Its questions: what a bot asked that waits past its turn (work_propose,
 *   and clarify questions kept after they ran out, notifier 0.189.0). Each is a
 *   row that opens the chat that asked, as the phone's (open-only, Eric
 *   2026-11-05); the Work panel's card answers it with a tap.
 */
import type { PendingRequest } from '../../../shared/ipc'
import { cleanTitle } from './text'
import { parseQuestion, type WorkQuestion } from './work'
import { inputPromptView } from './inputPrompts'
import { t } from '../../../shared/i18n'

export const WAITING_PATH = '/api/plugins/conduit_push/waiting'
export const WAITING_ANSWER_PATH = '/api/plugins/conduit_push/waiting/answer'

/** How often the waiting list is read while the window is on screen, as the phone does. */
export const WAITING_POLL_MS = 20_000
/**
 * While a row carries a relayed question's card, as often as this (issue 1011): an answer given on another device
 * reaches this computer only as the row leaving the list, which the plugin does within its poll of the relay.
 */
export const WAITING_CARD_POLL_MS = 4_000

/** The wait before the next read: short while a card shows (a row settled here shows none, even if the host still lists it), doubled after each failed read, and never past the usual poll. */
export function waitingPollDelay(rows: readonly WaitingRow[], failedReads: number): number {
  if (!rows.some(row => row.decision && !settledRows.has(row.decision.requestId))) return WAITING_POLL_MS
  return Math.min(WAITING_CARD_POLL_MS * 2 ** Math.min(failedReads, 8), WAITING_POLL_MS)
}

/**
 * While the window is hidden, a list with something on it is read this often and no other is: the app icon's number and
 * the tray still show it, so what's answered elsewhere has to leave them (desktop issue 2568).
 */
export const WAITING_HIDDEN_POLL_MS = 60_000

/** The longest a profile whose list is missing waits between reads. */
export const WAITING_MISSING_POLL_MS = 10 * 60_000

/**
 * The wait before a profile whose list answered 404 is asked again: the usual poll doubled after each miss in a row,
 * up to ten minutes. A host without the plugin is asked for every bot, so the usual poll would send it a 404 per bot
 * every 20 s for as long as the window shows; a plugin installed later is still found without a relaunch.
 */
export function missingPollDelay(misses: number): number {
  return Math.min(WAITING_POLL_MS * 2 ** Math.min(Math.max(misses, 1) - 1, 8), WAITING_MISSING_POLL_MS)
}

export interface WaitingRow {
  id: string
  kind: 'approval' | 'question' | 'workstream'
  /** The ids the chat goes by (stored and live). */
  sessionIds: string[]
  title: string
  summary: string
  /** A question batch's size. */
  questions: number
  /** When the wait began, in milliseconds. */
  at: number
  profile?: string
  /** A wait in a group room this Hermes hosts: the room, which its row opens (the phone's NeedsYouItem.roomID). */
  roomId?: string
  /** A question that waits past its turn: its card, drawn in the chat that asked. */
  question?: WorkQuestion
  /** The workstream it waits in (its ref, notifier 0.230.0): an approval's or a workstream's row opens the bot's Work panel. */
  work?: string
  /** Why a workstream waits with no approval or question in its chat: cut off, or asking for the bot's screen. */
  reason?: WorkWait
  /**
   * A relayed question's card (the row's `decision`, notifier 0.177.17), for the chat to draw when Hermes
   * drew none there; only from a plugin that takes its answer (`card_answers`, notifier 0.215.0).
   */
  decision?: { requestId: string; questions: ClarifyQuestion[] }
}

export type WorkWait = 'interrupted' | 'screen' | 'needs_you'
const WORK_WAITS: readonly string[] = ['interrupted', 'screen', 'needs_you']

/** A row the bot's Work panel answers: a workstream's approval, or a workstream waiting on its own; a question is answered in its chat. */
export const opensWork = (row: WaitingRow): boolean => !!row.work && row.kind !== 'question'

/** A profile as the waiting list names it: the main profile has no name. */
const profileKey = (profile: string | undefined) => (profile && profile.toLowerCase() !== 'default' ? profile.toLowerCase() : '')

/**
 * What waits on the user in a bot's profile, as its "needs you" counts it: every Needs you row of that profile (its chats',
 * its workstreams' and its questions'), so the count and the list never disagree (Eric, 2026-12-04). A plugin before
 * 0.230.0 lists none of its workstreams, so the Work strip's own count stands when it's higher.
 */
export function profileWaits(rows: readonly WaitingRow[], profile: string, workCount = 0): number {
  const name = profileKey(profile)
  return Math.max(rows.filter(row => profileKey(row.profile) === name).length, workCount)
}

export function waitingPath(profile?: string): string {
  return profile ? `${WAITING_PATH}?profile=${encodeURIComponent(profile)}` : WAITING_PATH
}

export function waitingAnswerPath(profile?: string): string {
  return profile ? `${WAITING_ANSWER_PATH}?profile=${encodeURIComponent(profile)}` : WAITING_ANSWER_PATH
}

/** A row's `decision` as the card's questions: its batch, or the one question it asks. */
function rowDecision(raw: unknown): WaitingRow['decision'] {
  if (!raw || typeof raw !== 'object') return undefined
  const card = raw as Record<string, unknown>
  const requestId = typeof card.request_id === 'string' ? card.request_id : ''
  if (card.kind !== 'clarify' || !requestId) return undefined
  const batch = clarifyQuestions(card)
  const questions = batch.length
    ? batch
    : typeof card.question === 'string' && card.question.trim()
      ? clarifyQuestions({ questions: [{ qid: '0', question: card.question, choices: card.choices, multi_select: card.multi_select === true }] })
      : []
  return questions.length ? { requestId, questions } : undefined
}

export function waitingFromResponse(body: unknown, profile?: string): WaitingRow[] {
  const list = body && typeof body === 'object' ? (body as { waiting?: unknown }).waiting : undefined
  const cards = !!body && typeof body === 'object' && (body as { card_answers?: unknown }).card_answers === true
  const rows: WaitingRow[] = []
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const work = typeof item.work === 'string' ? item.work.trim() : ''
    const reason = typeof item.reason === 'string' && WORK_WAITS.includes(item.reason) ? (item.reason as WorkWait) : undefined
    if (typeof item.id !== 'string') continue
    // A reason this app doesn't know yet still lists the row, as "Needs you": the bot's count includes it.
    if (item.kind !== 'approval' && item.kind !== 'question' && !(item.kind === 'workstream' && work)) continue
    const at = typeof item.at === 'number' ? item.at : 0
    const room = typeof item.room === 'string' ? item.room.trim() : ''
    const sessionIds = Array.isArray(item.session_ids) ? item.session_ids.filter((s): s is string => typeof s === 'string') : []
    rows.push({
      // A workstream's own row is named by its ref, which every bot counts from W1: its profile, chat and when it last
      // changed keep two bots' (or two hosts') apart, while one Hermes saved at two addresses still lists it once.
      id: item.kind === 'workstream' ? `work-${profileKey(profile)}-${work}-${sessionIds[0] ?? ''}-${typeof item.at === 'number' ? item.at : ''}` : item.id,
      kind: item.kind,
      sessionIds,
      title: cleanTitle(typeof item.title === 'string' ? item.title : '') || 'A chat',
      summary: typeof item.summary === 'string' ? item.summary : '',
      questions: typeof item.questions === 'number' ? item.questions : 0,
      at: at > 0 && at < 1e11 ? at * 1000 : at,
      profile,
      ...(room ? { roomId: room } : {}),
      ...(work ? { work } : {}),
      ...(item.kind === 'workstream' && reason ? { reason } : {}),
      ...(cards && item.kind === 'question' && rowDecision(item.decision) ? { decision: rowDecision(item.decision) } : {})
    })
  }
  return [...rows, ...askedRows(body, profile)]
}

/**
 * The questions waiting past their turn in the chat on screen, oldest first:
 * its profile's rows that name one of the ids it goes by.
 */
export function askedInChat(rows: readonly WaitingRow[], profile: string | undefined, ids: readonly (string | null | undefined)[]): WaitingRow[] {
  const own = new Set(ids.filter((id): id is string => !!id))
  const name = profile && profile !== 'default' ? profile : ''
  return rows
    .filter(row => row.question && (row.profile && row.profile !== 'default' ? row.profile : '') === name && row.sessionIds.some(id => own.has(id)))
    .sort((a, b) => (a.at || Infinity) - (b.at || Infinity))
}

/** Relayed questions answered on this computer: their cards go before the next read drops the row. */
const settledRows = new Set<string>()
/** The questions remembered as answered here; their rows leave the list within a read. */
const MOST_SETTLED = 100

/** Counts settlements, so a list that read the same rows is still published once after one (its cards are drawn from `settledRows`). */
let settledRevision = 0
export const settlementRevision = (): number => settledRevision

/** Whether a relayed question was answered here: its row is a finished wait, whatever the host still lists. */
export const rowSettled = (row: WaitingRow): boolean => !!row.decision && settledRows.has(row.decision.requestId)

/**
 * Chats whose open found no such chat (Hermes' `session not found`: a Kanban worker or other chat whose runtime
 * ended), by id, with when. An approval row for such a chat can never be answered, so it leaves the list, though the
 * plugin keeps it until Hermes' approval timeout; a wait that began after it is a new one and lists.
 */
const goneChats = new Map<string, number>()

/** A chat id is only its host's: another combined host may hold the same id, so the mark is kept per host ('' is this one). */
const goneKey = (host: string, id: string): string => `${host}\n${id}`

export function noteChatGone(ids: readonly (string | null | undefined)[], at = Date.now(), host = ''): void {
  for (const id of ids) {
    if (!id) continue
    const key = goneKey(host, id)
    goneChats.delete(key)
    goneChats.set(key, at)
    if (goneChats.size > MOST_SETTLED) goneChats.delete(goneChats.keys().next().value!)
  }
}

/** An approval in a chat found gone, begun by then (the host's clock may run ahead by the answer slack). */
export const rowGone = (row: WaitingRow): boolean =>
  row.kind === 'approval' && row.sessionIds.some(id => {
    const at = goneChats.get(goneKey((row as { host?: string }).host ?? '', id))
    return at !== undefined && row.at <= at + ANSWER_CLOCK_SLACK_MS
  })

export function noteRowSettled(requestId: string): void {
  settledRevision++
  settledRows.add(requestId)
  if (settledRows.size > MOST_SETTLED) settledRows.delete(settledRows.values().next().value!)
}

/**
 * Questions answered on Hermes' own card here, by chat and words, with when (issue 1011): the plugin's row for one
 * keeps its card until its loop ends, and the rows read before the click would draw it again the moment Hermes'
 * card goes. Only a wait that began by then is that question, and once a row is taken for it, only that row: the
 * same words asked again draw their card. Each answer is kept apart, so answering that re-ask too leaves the first
 * row its own answer and the new one goes to the re-ask.
 */
interface Answered {
  at: number
  /** The row taken for this answer, once one was: the plugin's wait for it. */
  row?: string
}
const answeredHere = new Map<string, Answered[]>()
/** The answers kept for one question in one chat, newest last. */
const MOST_ANSWERS = 10
/**
 * A question as the plugin's row carries it: `sanitize_decision` collapses its whitespace to single spaces
 * (`" ".join(value.split())`) and keeps the first 500 characters (code points, as Python counts them). Both sides are
 * keyed this way. Python's `str.split()` whitespace isn't JavaScript's `\s` (it adds U+001C to U+001F and U+0085, and
 * leaves out U+FEFF), so the set is spelled out. A question with a MEDIA tag still differs: the plugin rewrites the
 * tag, and its row draws again.
 */
const PYTHON_WHITESPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/
const answeredKey = (sessionId: string, question: string) =>
  `${sessionId}\n${Array.from(question.split(PYTHON_WHITESPACE).filter(Boolean).join(' ')).slice(0, 500).join('')}`
/**
 * A row's `at` is the plugin host's clock and the answer's time this computer's: a host running up to this far
 * ahead still has its row taken for the question answered.
 */
export const ANSWER_CLOCK_SLACK_MS = 2 * 60_000

export function noteQuestionAnswered(sessionId: string, question: string, at = Date.now()): void {
  const key = answeredKey(sessionId, question)
  const answers = answeredHere.get(key) ?? []
  answeredHere.delete(key)
  answeredHere.set(key, [...answers, { at }].slice(-MOST_ANSWERS))
  if (answeredHere.size > MOST_SETTLED) answeredHere.delete(answeredHere.keys().next().value!)
}

/**
 * Whether row `rowId`, a wait that began at `began`, takes the answers given here to all of `questions`, claiming any
 * not yet taken. A row with no time (an older plugin) takes none: its card draws. Each answer is taken by one row only,
 * the first offered it, so the same words asked again (another wait, another row) within the clock slack still draw
 * their card. A row keeps an answer it took; otherwise it takes the earliest free answer given after its wait began.
 * Nothing is claimed unless every question can be.
 */
function takesAnswers(ids: readonly string[], questions: readonly { question: string }[], rowId: string, began: number): boolean {
  if (!(began > 0) || !questions.length) return false
  const taken: Answered[] = []
  for (const { question } of questions) {
    const answers = ids.flatMap(id => answeredHere.get(answeredKey(id, question)) ?? [])
    const answered =
      answers.find(a => a.row === rowId) ??
      answers.filter(a => a.row === undefined && began <= a.at + ANSWER_CLOCK_SLACK_MS).sort((a, b) => a.at - b.at)[0]
    if (!answered) return false
    taken.push(answered)
  }
  for (const answered of taken) answered.row = rowId
  return true
}

/**
 * Whether this row's wait is the question answered here, on Hermes' own card (issue 1259): the plugin keeps the row
 * until its loop sees the answer, and this computer's list would draw it again as a Needs you row the moment Hermes'
 * card goes. The answer is claimed as `rowCards` claims it, so a re-ask keeps its own wait.
 */
export function rowAnsweredHere(row: WaitingRow): boolean {
  // A question row from a plugin without `card_answers` carries no `decision`, and one whose question this app could not
  // parse carries no `question`: its summary is all it has to hold the words answered on Hermes' card. A summary stands
  // for its row only when the row says it asks one question (`questions: 1`): a batch's summary names none of its
  // questions, and a row with no count could be a batch, so neither is taken while another question may still wait. An
  // approval's row carries no question at all, so it is never taken for one.
  if (row.kind !== 'question') return false
  const questions = row.decision?.questions.length
    ? row.decision.questions
    : row.question
      ? [{ question: row.question.text }]
      : row.questions === 1 && row.summary
        ? [{ question: row.summary }]
        : []
  return !!questions.length && takesAnswers(row.sessionIds, questions, row.id, row.at)
}

/**
 * The chat's relayed questions as cards, after the phone's (hermes-conduit
 * issue 2556): its profile's rows naming one of the ids it goes by that carry
 * a `decision`, unless Hermes' own card in the chat holds the wait (a live
 * request in that chat). One question per row, drawn and answered as Hermes'
 * questions are, through the plugin (`lockAnswer`).
 */
export function rowCards(
  rows: readonly WaitingRow[],
  requests: readonly PendingRequest[],
  profile: string | undefined,
  ids: readonly (string | null | undefined)[]
): PendingRequest[] {
  const own = new Set(ids.filter((id): id is string => !!id))
  if (!own.size) return []
  const ownIds = [...own]
  const name = profile && profile !== 'default' ? profile : ''
  const live = requests.filter(r => r.method === 'clarify' && own.has(r.sessionId))
  const sessionId = ids.find((id): id is string => !!id)!
  const relayed = rows.filter(row => {
    const decision = row.decision
    if (!decision || settledRows.has(decision.requestId) || (row.profile && row.profile !== 'default' ? row.profile : '') !== name) return false
    return row.sessionIds.some(id => own.has(id)) && !live.length
  })
  // The oldest row is offered an answer first, whatever order the rows come in (the lists sort newest first): the wait
  // that was open when the question was answered is that one, and a later one asking the same words isn't.
  const answered = new Set(
    [...relayed].sort((a, b) => a.at - b.at).filter(row => takesAnswers(ownIds, row.decision!.questions, row.id, row.at))
  )
  return relayed.flatMap(row => {
    const decision = row.decision!
    if (answered.has(row)) return []
    return [
      {
        id: `relay-${decision.requestId}`,
        method: 'clarify' as const,
        sessionId,
        params: { questions: decision.questions.map(q => ({ qid: q.qid, question: q.question, choices: q.choices, multi_select: q.multiSelect })) },
        receivedAt: row.at,
        relay: { requestId: decision.requestId, ...(row.profile ? { profile: row.profile } : {}) }
      }
    ]
  })
}

/** A row for a question that waits past its turn (from /waiting's questions). */
export const isAsked = (row: WaitingRow) => row.id.startsWith('asked-')

/** The questions a /waiting read lists past their turn, as rows that open the chat that asked. */
function askedRows(body: unknown, profile?: string): WaitingRow[] {
  const list = body && typeof body === 'object' ? (body as { questions?: unknown }).questions : undefined
  if (!Array.isArray(list)) return []
  const rows: WaitingRow[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const sessionIds = Array.isArray(item.session_ids) ? item.session_ids.filter((s): s is string => typeof s === 'string' && !!s) : []
    // A row opens its chat, so one with no chat to open isn't listed.
    if (typeof item.id !== 'string' || !item.id || item.status !== 'open' || !sessionIds.length) continue
    const at = typeof item.at === 'number' ? item.at : 0
    rows.push({
      // A question's id is its bot's (P7): the profile and its chat keep two bots', or two hosts', apart,
      // while one Hermes saved at two addresses still lists it once.
      id: `asked-${profile ?? ''}-${item.id}-${sessionIds[0]}`,
      kind: 'question',
      sessionIds,
      title: cleanTitle(typeof item.chat_title === 'string' ? item.chat_title : '') || 'A chat',
      summary: typeof item.text === 'string' ? item.text.trim() : '',
      questions: 1,
      at: at > 0 && at < 1e11 ? at * 1000 : at,
      profile,
      question: parseQuestion(item) ?? undefined
    })
  }
  return rows
}

export interface ApprovalChoice {
  choice: string
  label: string
  tone: 'primary' | 'plain' | 'danger'
}

const CHOICE_LABELS = (): Record<string, [string, ApprovalChoice['tone']]> => ({
  once: [t('Allow once'), 'primary'],
  session: [t('Allow for this chat'), 'plain'],
  always: [t('Always allow'), 'plain'],
  deny: [t('Deny'), 'danger']
})

/** The buttons an approval offers, in the order Hermes lists them. */
export function approvalChoices(params: Record<string, unknown>): ApprovalChoice[] {
  const listed = Array.isArray(params.choices) ? params.choices.filter((c): c is string => typeof c === 'string') : []
  const choices = listed.length ? listed : ['once', 'deny']
  // A choice may come with words of its own (the shared browser's "Always allow on {site}").
  const own = params.choice_labels && typeof params.choice_labels === 'object' ? (params.choice_labels as Record<string, unknown>) : {}
  return choices.map(choice => {
    const known = CHOICE_LABELS()[choice]
    const said = typeof own[choice] === 'string' && (own[choice] as string).trim() ? (own[choice] as string).trim() : undefined
    return { choice, label: said ?? known?.[0] ?? choice.charAt(0).toUpperCase() + choice.slice(1), tone: known?.[1] ?? 'plain' }
  })
}

export interface ApprovalView {
  description: string
  command?: string
  choices: ApprovalChoice[]
}

export function approvalView(params: Record<string, unknown>): ApprovalView {
  const description = typeof params.description === 'string' && params.description.trim() ? params.description.trim() : t('Hermes wants to run a command.')
  const command = typeof params.command === 'string' && params.command.trim() ? params.command : undefined
  return { description, command, choices: approvalChoices(params) }
}

export interface ClarifyQuestion {
  qid: string
  question: string
  choices: string[]
  multiSelect: boolean
}

export function clarifyQuestions(params: Record<string, unknown>): ClarifyQuestion[] {
  const list = Array.isArray(params.questions) ? params.questions : []
  const out: ClarifyQuestion[] = []
  list.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return
    const q = raw as Record<string, unknown>
    const question = typeof q.question === 'string' ? q.question : ''
    if (!question) return
    out.push({
      qid: typeof q.qid === 'string' ? q.qid : String(index),
      question,
      choices: Array.isArray(q.choices) ? q.choices.filter((c): c is string => typeof c === 'string' && c.trim() !== '') : [],
      multiSelect: q.multi_select === true
    })
  })
  return out
}

/** The answers a batch already locked (a replay after a reconnect carries them); `null` is a skip. */
export function lockedAnswers(params: Record<string, unknown>): Record<string, string | null> {
  const answers = params.answers
  if (!answers || typeof answers !== 'object') return {}
  const out: Record<string, string | null> = {}
  for (const [qid, value] of Object.entries(answers as Record<string, unknown>)) {
    out[qid] = typeof value === 'string' ? value : value === null ? null : JSON.stringify(value)
  }
  return out
}

/** One line for a request in the Needs you list. */
export function requestSummary(request: PendingRequest): string {
  if (request.method === 'approval') return approvalView(request.params).description
  const input = inputPromptView(request)
  if (input) return input.title
  const questions = clarifyQuestions(request.params)
  const first = questions[0]?.question ?? t('Hermes has a question.')
  return questions.length > 1 ? t('{question} (+{count} more)', { question: first, count: questions.length - 1 }) : first
}

/** The waiting rows no live request already shows, so a wait is listed once. */
export function unmatchedWaiting(rows: WaitingRow[], requests: PendingRequest[]): WaitingRow[] {
  const live = new Set(requests.map(r => r.sessionId))
  // A question that waits past its turn is a wait of its own, not the request its chat holds now.
  return rows.filter(row => isAsked(row) || !row.sessionIds.some(id => live.has(id)))
}

/** At most this many waiting questions go into a live call's instructions. */
export const ASKED_SPOKEN = 5

/**
 * What a live call is told about the questions its bot asked that wait past
 * their turn, after the phone's askedQuestionsBlock (written for the model,
 * so not translated): oldest first, with their choices. The user's answer
 * goes to Hermes as a request naming its id; Hermes' spoken turn records it
 * for the chat that asked (notifier 0.191.0). Empty when none waits.
 */
export function askedQuestionsBlock(rows: readonly WaitingRow[]): string {
  const open = rows
    .flatMap(row => (row.question ? [row.question] : []))
    .sort((a, b) => (a.at || Infinity) - (b.at || Infinity))
    .slice(0, ASKED_SPOKEN)
  if (!open.length) return ''
  const lines = open.map(question => {
    let line = `- ${question.id}: «${question.text}»`
    // A yes or no only when its card offers the pair; otherwise it's answered in words, as the card says.
    const yesOrNo = question.actions.includes('approve') && question.actions.includes('decline')
    if (question.choices.length) line += ` Choices: «${question.choices.join('», «')}».`
    else if (yesOrNo) line += ' A yes or no.'
    if (question.recommended) line += ` Hermes recommends «${question.recommended}».`
    return line
  })
  return (
    '\n\nQuestions Hermes asked the user that still wait on their answer (on their Needs you list):\n' +
    lines.join('\n') +
    "\nSay them when the user asks what's waiting on them, reading the choices out. When they answer one, " +
    'send their answer to Hermes as a request that names its id, like "My answer to P7: <what they said>": ' +
    'Hermes records it, and the chat that asked acts on it.'
  )
}

/**
 * The ids a chat goes by, for finding its window (`chatWindowOf`): the
 * stored id the window knows it by, and the ids a waiting row lists with
 * this session's (stored and live), so a chat popped out from a row, never
 * opened here, is found before its window has opened its session.
 */
export function chatIdsOf(sessionId: string, storedId: string | null | undefined, rows: readonly WaitingRow[]): string[] {
  const ids = new Set<string>()
  if (storedId) ids.add(storedId)
  for (const row of rows) if (row.sessionIds.includes(sessionId)) for (const id of row.sessionIds) if (id && id !== sessionId) ids.add(id)
  return [...ids]
}

/**
 * The waiting list is missing on this profile (plugin not installed, or
 * the route is gone): only a 404 / Not Found. Other errors keep the last
 * list and are retried.
 */
export function isMissingList(message: string | undefined): boolean {
  const text = message ?? ''
  return /\b404\b/i.test(text) || /not found/i.test(text)
}

/**
 * Whether the waiting list is usable: true unless every profile we read is
 * missing the list. One profile's 404 must not blank the others (parity
 * with iOS Needs you).
 */
export function listAvailable(names: readonly string[], missing: ReadonlySet<string>): boolean {
  if (!names.length) return true
  return names.some(name => !missing.has(name))
}

/**
 * Profiles whose waiting lists to poll: every bot on the roster (including
 * hidden ones and the default profile as ''), plus any profile a listed
 * chat already names. A bot whose chats are all archived still has open
 * asks; iOS reads every strip profile the same way.
 */
export function waitingProfileNames(
  rows: readonly { profile?: string }[],
  bots: readonly { name: string }[],
  hidden: readonly { name: string }[] | readonly string[] = []
): string[] {
  const names = new Set<string>()
  const add = (raw: string | undefined): void => {
    const name = (raw ?? '').trim()
    names.add(!name || name.toLowerCase() === 'default' ? '' : name)
  }
  for (const bot of bots) add(bot.name)
  for (const entry of hidden) add(typeof entry === 'string' ? entry : entry.name)
  for (const row of rows) add(row.profile)
  return [...names].sort()
}

/**
 * Apply one profile's waiting read into the per-profile maps. A missing
 * list (404) drops that profile's rows and marks it missing; other
 * failures leave prior rows alone. Success clears missing and replaces
 * rows. Pure so mixed 404/success can be unit-tested without the hook.
 */
export function applyWaitingProfileRead(
  name: string,
  outcome: { ok: true; rows: WaitingRow[] } | { ok: false; message?: string },
  byProfile: Map<string, WaitingRow[]>,
  missing: Set<string>
): void {
  if (outcome.ok) {
    byProfile.set(name, outcome.rows)
    missing.delete(name)
    return
  }
  if (isMissingList(outcome.message)) {
    missing.add(name)
    byProfile.delete(name)
  }
}

/** For tests. */
export function resetNeedsYou(): void {
  answeredHere.clear()
  settledRows.clear()
  goneChats.clear()
}
