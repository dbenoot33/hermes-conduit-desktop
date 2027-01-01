/**
 * A bot's workstreams, after the phone's Work panel: its Bot Chat hands work
 * that needs tools to workstreams, hidden sessions of its own on the bot's
 * profile, followed by ref (W1, W2). The plugin's /workstreams routes list
 * them and take the user's own actions, which skip the Bot Chat's model.
 */
import { parseCoordination, type CoordinationItem } from './coordination'
import { t } from '../../../shared/i18n'
import { dashboardProfilePath } from './dashboardProfile'
import { reasoningLabel, reasoningWord } from './models'
import type { BotWork } from './useWork'
import type { WorkChat } from './workSide'

export const WORK = '/api/plugins/conduit_push/workstreams'

/** The route for a bot: a secondary bot is named with ?conduit_profile=, since its work is driven in the dashboard's own process. */
export const workPath = (path: string, profile?: string): string => dashboardProfilePath(path, profile)

export type WorkKind = 'workstream' | 'ask_out' | 'ask_in'
export type StepState = 'done' | 'doing' | 'todo'
export type WorkAction = 'send' | 'stop' | 'continue' | 'check'
export type WorkManage = 'pin' | 'unpin' | 'resolve' | 'reopen' | 'leave_alone' | 'coordinate'

export interface WorkStep {
  text: string
  state: StepState
}

export interface WorkApproval {
  requestId: string
  command: string
  description: string
  /** The card shows all of the command, so Approve approves what it showed. */
  approvable: boolean
}

export interface WorkItem {
  ref: string
  kind: WorkKind
  status: string
  assignmentState?: string
  reportDeliveryUnconfirmed?: boolean
  /** The refused notice of its saved report, which the user can send again once (notifier issue 2081): the id its tap names. */
  retryNotice?: string
  coordinatorRows?: import('./transcript').CoordinatorReceipt[]
  title: string
  goal: string
  sessionId: string
  closed: boolean
  resolvedBy: string
  pinned: boolean
  leftAlone: boolean
  result: string
  error: string
  checklist: WorkStep[]
  step: string
  agents: number
  /** Background processes its chat started that still run, whatever its status (plugin 0.248.0+, app issue 4125). */
  processes: number
  branch: string
  /** The model the bot named for this workstream at its start, as the user's words asked (app issue 2788),
   *  with its reasoning ("claude-opus-5-5 · xhigh"); "" when it runs on the Workstream Model. */
  model: string
  /** The other bot of an ask; one on the user's other Hermes is named with it ("Nahida on Linux"). */
  bot: string
  /** The user's other Hermes an ask's other bot is on, over a Link they marked as their own (notifier issue
   *  1617); "" for a bot here. */
  far: string
  /** An ask to the other Hermes has reached that bot's Bot Chat; false until its receipt comes. Always true for
   *  a bot here, and for an ask from there. */
  delivered: boolean
  screenAsk: string
  approval: WorkApproval | null
  actions: WorkAction[]
  manage: WorkManage[]
  updatedAt: number
  /** Started from a call, whose own chat has it; left out while it wasn't. */
  fromCall?: boolean
}

/** A bot's places for workstreams, by the count its plugin starts one by. */
export interface WorkCapacity {
  limit: number
  held: number
  /** How many more it could start now. */
  free: number
  /** Those whose records the plugin can't read, counted as in use. */
  unclear: number
}

export interface WorkSnapshot {
  /** "off" when the bot's workstreams are off. */
  policy: string
  items: WorkItem[]
  /** Those in a turn now, a call's jobs too. A plugin before 0.350.0 counts healthy waits in. */
  working: number
  /** Those that go on by themselves (a background job, an answer, their agents), which keep their place meanwhile; null when the plugin counts them as working. */
  waiting: number | null
  /** How much more the bot can take on (plugin 0.350.0+); null when it doesn't say, and then no free number shows. */
  capacity: WorkCapacity | null
  needsYou: number
  ready: number
  /** Background processes the Bot Chat and its open workstreams started that still run (plugin 0.248.0+; 0 before). */
  background: number
  resolvedCount: number
  /** Every workstream's chat, listed or not, kept out of the chat lists. */
  sessionIds: string[]
  /** What the bot asked the user and waits on past its turn (work_propose, and clarify questions kept after
   *  they ran out): its Bot Chat's, and its other chats'. */
  questions: WorkQuestion[]
  /** What the bot did over the last day to keep the work in step. */
  coordination: CoordinationItem[]
}

/** An open question the bot asked, as the plugin's question_card draws it (notifier 0.189.0). */
export interface WorkQuestion {
  /** Its id (P7): the answer goes to /workstreams/<id>/approve, decline, answer, words or dismiss. */
  id: string
  refs: string[]
  /** The titles of the workstreams it's about, joined. */
  title: string
  text: string
  at: number
  /** Approve and Decline, or one button per choice; words when its card takes the user's own answer (plugin 0.306.0+). */
  actions: ('approve' | 'decline' | 'answer' | 'words' | 'dismiss')[]
  choices: string[]
  recommended: string
  /** Auto coordination: the bot goes ahead on its recommendation unless the user picks another. */
  goingAhead: boolean
  /** The chat that asked; "" is the Bot Chat. */
  chat: string
}

/** How the user answers a question: the route's action and its body. */
/** Dismiss takes a question off the list with no answer (plugin 0.195.0+, hermes-conduit issue 3105). */
/** Words: the user's own answer past its choices or its yes or no (plugin 0.306.0+, hermes-conduit issue 4965). */
export type QuestionAnswer =
  | { kind: 'approve' }
  | { kind: 'decline' }
  | { kind: 'dismiss' }
  | { kind: 'choice'; choice: string }
  | { kind: 'words'; text: string }

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.filter((r): r is Row => !!r && typeof r === 'object') : [])
const KINDS: WorkKind[] = ['workstream', 'ask_out', 'ask_in']
const ACTIONS: WorkAction[] = ['send', 'stop', 'continue', 'check']
const MANAGE: WorkManage[] = ['pin', 'unpin', 'resolve', 'reopen', 'leave_alone', 'coordinate']

function modelLabel(value: unknown): string {
  if (!value || typeof value !== 'object') return ''
  const picked = value as Row
  const model = str(picked.model).trim()
  const raw = str(picked.reasoning_effort).trim()
  // Reasoning off reads "Off", as the Model panel and a job's model line say it; other levels stay as the bot named them.
  const effort = reasoningWord(raw) === 'none' ? reasoningLabel(raw) : raw
  return model ? (effort ? `${model} · ${effort}` : model) : ''
}

/** Which of the chat's rows Conduit wrote, as the host proved them: the coordinator's, and (a newer host's `note_rows`) other bots' answers and other workstreams' facts. */
function noteReceipts(...lists: unknown[]): { coordinatorRows?: import('./transcript').CoordinatorReceipt[] } {
  const kinds = [['start', 'send'], ['answer', 'peer']]
  const joined = joinedReceipts(lists[2])
  // One entry that can't be read proves nothing, and takes no other's proof with it.
  const rows = lists.slice(0, 2).flatMap((list, n) =>
    (Array.isArray(list) ? list : []).filter(
      (x): x is import('./transcript').CoordinatorReceipt =>
        !!x && Number.isSafeInteger(x.row_id) && x.row_id > 0 && Number.isSafeInteger(x.bytes) && x.bytes > 0 && kinds[n]!.includes(x.kind)
    )
  )
  return rows.length + joined.length ? { coordinatorRows: [...rows, ...joined] } : {}
}

/** The rows Hermes joined from several messages (`joined_rows`), whose parts and the line breaks between them add up to the row. */
function joinedReceipts(list: unknown): import('./transcript').CoordinatorReceipt[] {
  const size = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0
  return (Array.isArray(list) ? list : []).filter((x): x is import('./transcript').CoordinatorReceipt => {
    if (!x || x.kind !== 'joined' || !size(x.row_id) || !x.row_id || !size(x.bytes) || !Array.isArray(x.parts) || !x.parts.length) return false
    const parts = x.parts as { kind?: unknown; bytes?: unknown }[]
    if (!parts.every(p => p && size(p.bytes) && ['start', 'send', 'answer', 'peer', 'user'].includes(p.kind as string))) return false
    return parts.reduce((sum, p) => sum + (p.bytes as number), parts.length - 1) === x.bytes
  })
}

export function parseItem(row: Row): WorkItem | null {
  const ref = str(row.ref).trim()
  if (!ref) return null
  const approval = row.approval && typeof row.approval === 'object' ? (row.approval as Row) : null
  return {
    ref,
    ...(row.kind === 'workstream' ? noteReceipts(row.coordinator_rows, row.note_rows, row.joined_rows) : {}),
    kind: KINDS.includes(row.kind as WorkKind) ? (row.kind as WorkKind) : 'workstream',
    status: str(row.status),
    ...(row.kind === 'workstream' && str(row.assignment_state) ? { assignmentState: str(row.assignment_state) } : {}),
    ...(row.kind === 'workstream' && row.report_delivery_unconfirmed === true ? { reportDeliveryUnconfirmed: true } : {}),
    ...retryNotice(row),
    title: str(row.title).trim(),
    goal: str(row.goal).trim(),
    sessionId: str(row.session_id),
    closed: row.closed === true,
    resolvedBy: str(row.resolved_by),
    pinned: row.pinned === true,
    leftAlone: row.left_alone === true,
    result: str(row.result),
    error: str(row.error),
    checklist: rows(row.checklist)
      .map(step => ({ text: str(step.step).trim() || str(step.text).trim(), state: (['done', 'doing'].includes(str(step.state)) ? str(step.state) : 'todo') as StepState }))
      .filter(step => step.text),
    step: str(row.step),
    agents: Math.max(0, Math.round(num(row.agents))),
    processes: KINDS.includes(row.kind as WorkKind) && row.kind !== 'workstream' ? 0 : Math.max(0, Math.round(num(row.processes))),
    branch: str(row.branch),
    model: modelLabel(row.model),
    bot: str(row.bot),
    far: row.kind === 'workstream' ? '' : str(row.far).trim(),
    delivered: row.kind !== 'ask_out' || row.delivered !== false,
    screenAsk: str(row.screen_ask),
    approval:
      approval && str(approval.request_id)
        ? {
            requestId: str(approval.request_id),
            command: str(approval.command),
            description: str(approval.description),
            approvable: approval.approvable === true
          }
        : null,
    actions: (Array.isArray(row.actions) ? row.actions : []).filter((a): a is WorkAction => ACTIONS.includes(a as WorkAction)),
    manage: (Array.isArray(row.manage) ? row.manage : []).filter((m): m is WorkManage => MANAGE.includes(m as WorkManage)),
    updatedAt: num(row.updated_at) * 1000,
    ...(['phone', 'watch'].includes(str(row.from_call)) ? { fromCall: true } : {})
  }
}

/** Apart from `actions`: it needs the id of the notice shown, so the card's menu can't offer it without one. */
function retryNotice(row: Record<string, unknown>): { retryNotice?: string } {
  const id = str((row.notification as { id?: unknown } | null | undefined)?.id)
  const offered = row.kind === 'workstream' && Array.isArray(row.actions) && row.actions.includes('retry_notification')
  return offered && id ? { retryNotice: id } : {}
}

const QUESTION_ACTIONS = ['approve', 'decline', 'answer', 'words', 'dismiss'] as const
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : [])

/** A question card's row, or null when it isn't an open question. */
export function parseQuestion(row: Row): WorkQuestion | null {
  const id = str(row.id).trim()
  if (!id || row.kind !== 'proposal' || str(row.status) !== 'open') return null
  return {
    id,
    refs: strings(row.refs),
    title: str(row.title).trim(),
    text: str(row.text).trim(),
    // Seconds, as the plugin sends; milliseconds kept as they are.
    at: num(row.at) > 0 && num(row.at) < 1e11 ? num(row.at) * 1000 : num(row.at),
    actions: (Array.isArray(row.actions) ? row.actions : []).filter((a): a is WorkQuestion['actions'][number] =>
      (QUESTION_ACTIONS as readonly unknown[]).includes(a)
    ),
    choices: strings(row.choices),
    recommended: str(row.recommended),
    goingAhead: row.going_ahead === true,
    chat: str(row.chat)
  }
}

/** The open questions in a /workstreams read's coordination list (or a /waiting read's questions). */
export function parseQuestions(list: unknown): WorkQuestion[] {
  const seen = new Set<string>()
  const out: WorkQuestion[] = []
  for (const row of rows(list)) {
    const question = parseQuestion(row)
    if (question && !seen.has(question.id)) {
      seen.add(question.id)
      out.push(question)
    }
  }
  return out
}

/**
 * A kept clarify question with no choices: it offers its card no buttons, so
 * its answer is words, on the card when the plugin lists "words" (0.306.0+),
 * otherwise in its chat.
 */
export const answersInWords = (question: WorkQuestion) =>
  question.actions.includes('answer') && question.choices.length === 0

/** The buttons a question's card offers: one per choice, or Approve and Decline. */
export function questionButtons(question: WorkQuestion): { answer: QuestionAnswer; label: string; recommended: boolean }[] {
  if (question.actions.includes('answer'))
    return question.choices.map(choice => ({ answer: { kind: 'choice', choice }, label: choice, recommended: choice === question.recommended }))
  if (question.actions.includes('approve') && question.actions.includes('decline'))
    return [
      { answer: { kind: 'approve' }, label: t('Approve'), recommended: false },
      { answer: { kind: 'decline' }, label: t('Decline'), recommended: false }
    ]
  return []
}

/**
 * Whether an open question takes the user's own words on its card, past its
 * choices or its yes or no, like the "Other" of Hermes' clarify: the plugin
 * lists "words" among its actions (0.306.0+, hermes-conduit issue 4965).
 */
export function canAnswerInOwnWords(question: WorkQuestion): boolean {
  return question.actions.includes('words')
}

/** Whether an open question offers Dismiss: the plugin lists it among the question's actions (0.195.0+). */
export function canDismiss(question: WorkQuestion): boolean {
  return question.actions.includes('dismiss')
}

/** The route's action and body for an answer. */
export function answerRequest(answer: QuestionAnswer): { action: string; body: Record<string, unknown> } {
  if (answer.kind === 'choice') return { action: 'answer', body: { choice: answer.choice } }
  if (answer.kind === 'words') return { action: 'words', body: { text: answer.text } }
  return { action: answer.kind, body: {} }
}

/** The card's headline: what it's about, as the phone's. */
export function questionHeadline(question: WorkQuestion): string {
  return question.refs.length ? t('Asked you about {refs}', { refs: question.refs.join(', ') }) : t('Asked you')
}

/** Under an open question that the bot goes ahead on: what it does unless the user answers. */
export function goingAheadText(question: WorkQuestion): string | null {
  if (!question.goingAhead) return null
  return question.recommended
    ? t('Going ahead with “{choice}” unless you pick another', { choice: question.recommended })
    : t('Going ahead unless you say no')
}

/**
 * The workstream chats each route last listed, with the revision the plugin
 * named the list with. The list names every workstream the bot ever started,
 * so a read echoes the revision and the plugin leaves the list out while it's
 * unchanged (notifier issue 1732). Most recently read last.
 */
const heldSessions = new Map<string, { rev: string; ids: unknown[] }>()
export const HELD_SESSIONS_MAX = 64

/**
 * Reads a bot's work list at `path` (`key`: whose it is, a host and the path),
 * asking for its workstream chats only if they changed since the list held,
 * and answers with that list put back. An answer that leaves out a list this
 * app doesn't hold is never read as none (its workstreams would show in the
 * Chats list): the list is asked for again plainly, and refused if that
 * answer leaves it out too.
 */
export async function readWork(key: string, path: string, get: (path: string) => Promise<unknown>): Promise<unknown> {
  const held = heldSessions.get(key)
  const asked = held ? `${path}${path.includes('?') ? '&' : '?'}sessions_rev=${encodeURIComponent(held.rev)}` : path
  const answer = await get(asked)
  if (!answer || typeof answer !== 'object') return answer
  const o = answer as Row
  const rev = str(o.workstream_sessions_rev)
  if (Array.isArray(o.workstream_sessions) || !rev) {
    heldSessions.delete(key)
    if (rev && Array.isArray(o.workstream_sessions)) {
      heldSessions.set(key, { rev, ids: o.workstream_sessions })
      for (const old of heldSessions.keys()) {
        if (heldSessions.size <= HELD_SESSIONS_MAX) break
        heldSessions.delete(old)
      }
    }
    return answer
  }
  if (held?.rev === rev) {
    heldSessions.delete(key)
    heldSessions.set(key, held)
    return { ...o, workstream_sessions: held.ids }
  }
  // Left out a list this app doesn't hold: asked again plainly, once, so the
  // panel shows no error for it.
  heldSessions.delete(key)
  if (asked !== path) return readWork(key, path, get)
  throw new Error('The work list left out workstream chats this app doesn’t hold')
}

/** Forgets every held list (tests). */
export function forgetHeldSessions(): void {
  heldSessions.clear()
}

/** The plugin's count, or null for one that's missing or doesn't add up: a place is never called free on a guess. */
export function parseCapacity(raw: unknown): WorkCapacity | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Row
  const [limit, held, free, waiting, unclear] = [o.limit, o.held, o.free, o.waiting, o.unclear]
  if (!whole(limit) || !whole(held) || !whole(free) || !whole(waiting) || !whole(unclear)) return null
  return free === Math.max(0, limit - held) && waiting + unclear <= held ? { limit, held, free, unclear } : null
}

/** "5 free", with any the plugin couldn't read. The limit itself stays in Edit Bot (Eric, 2026-11-01). */
export function capacityText(capacity: WorkCapacity): string {
  return [
    t('{count} free', { count: capacity.free }),
    ...(capacity.unclear ? [t('{count} unclear', { count: capacity.unclear })] : [])
  ].join(' · ')
}

/** Told when a setting that changes how many a bot could start was saved, or may have been. */
const limitWatchers = new Set<(host: string, bot: string) => void>()
export function noteWorkLimits(host: string, bot: string): void {
  for (const told of [...limitWatchers]) told(host, bot)
}
export function onWorkLimits(told: (host: string, bot: string) => void): () => void {
  limitWatchers.add(told)
  return () => void limitWatchers.delete(told)
}

export function parseWork(raw: unknown): WorkSnapshot {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Row
  const counts = (o.counts && typeof o.counts === 'object' ? o.counts : {}) as Row
  const room = (o.capacity && typeof o.capacity === 'object' ? o.capacity : {}) as Row
  const atWork = whole(counts.at_work) ? counts.at_work : null
  const seen = new Set<string>()
  const items: WorkItem[] = []
  for (const row of rows(o.work)) {
    const item = parseItem(row)
    if (item && !seen.has(item.ref)) {
      seen.add(item.ref)
      items.push(item)
    }
  }
  return {
    policy: str(o.policy),
    items,
    working: atWork ?? num(counts.working),
    // Apart from the free count, which may not add up: a wait is still one. The plugin's number unless it says more wait
    // than hold a place, as on the phone; then the rows that say so.
    waiting: atWork === null ? null : whole(room.waiting) && !(whole(room.held) && room.waiting > room.held) ? room.waiting : items.filter(item => !item.closed && isHeldUp(item)).length,
    // With its workstreams off it starts none, whatever is free.
    capacity: o.policy === 'off' ? null : parseCapacity(o.capacity),
    needsYou: num(counts.needs_you),
    ready: num(counts.ready),
    background: Math.max(0, num(counts.background)),
    resolvedCount: num(o.resolved_count),
    sessionIds: (Array.isArray(o.workstream_sessions) ? o.workstream_sessions : []).filter((id): id is string => typeof id === 'string' && !!id),
    questions: parseQuestions(o.coordination && typeof o.coordination === 'object' ? (o.coordination as Row).items : undefined),
    coordination: parseCoordination(o.coordination && typeof o.coordination === 'object' ? (o.coordination as Row).items : undefined)
  }
}

/** Its turn ended and it waits on something, such as a build or another bot's answer: the plugin keeps it running, and it reads Waiting. */
export const isHeldUp = (item: WorkItem) =>
  item.kind === 'workstream' && item.status === 'running' && (item.assignmentState === 'waiting' || item.assignmentState === 'recovering')

export const isWorking = (item: WorkItem) => (item.status === 'starting' || item.status === 'running') && !isHeldUp(item)

/** Its turn is over and nothing is awaited: its bot still has to read what it left, so it reads neither Waiting nor Needs you. */
export const isForItsBot = (item: WorkItem) =>
  item.kind === 'workstream' && !item.closed && item.status === 'waiting' && item.assignmentState === 'blocked'

/** Still the bot's or the user's to finish; a screen ask keeps a done row here until it's answered. */
export const isActive = (item: WorkItem) =>
  !item.closed && (['starting', 'running', 'needs_you', 'waiting', 'ready', 'interrupted'].includes(item.status) || !!item.screenAsk)

/** Waiting on the user: an approval or a question in its chat, or a restart that left it for them. */
export const needsYou = (item: WorkItem) =>
  item.kind === 'workstream' && !item.closed && (item.status === 'needs_you' || item.status === 'interrupted' || !!item.screenAsk)

/** A card's status color (Eric, 2026-11-20): needs you orange, working blue, ready green, failed red, the rest grey. */
export type WorkTone = 'needs' | 'working' | 'ready' | 'failed' | 'done'
export function workTone(item: WorkItem): WorkTone {
  if (needsYou(item)) return 'needs'
  if (item.closed) return 'done'
  // As the phone's BotWorkLook.tint: a status that needs you is orange on an ask's row too.
  if (item.status === 'needs_you' || item.status === 'interrupted') return 'needs'
  if (item.status === 'running' || item.status === 'starting' || item.status === 'waiting') return 'working'
  if (item.status === 'ready') return 'ready'
  if (item.status === 'failed') return 'failed'
  return 'done'
}

export const doneCount = (item: WorkItem) => item.checklist.filter(step => step.state === 'done').length

export function shownTitle(item: WorkItem): string {
  return item.title || item.goal || item.ref
}

/** What it's doing now: waiting for agents it started, else its checklist's step in progress, else the tool step it's on. */
export function doing(item: WorkItem): string | null {
  // Put away while it said it needed the user: nothing is going on in it.
  if (item.closed || (!isWorking(item) && !isHeldUp(item) && item.status !== 'needs_you')) return null
  if ((isWorking(item) || isHeldUp(item)) && item.agents > 0) return t('Waiting for {count} background agents', { count: item.agents })
  // The step it stopped at isn't under way: it reads Waiting.
  if (isHeldUp(item)) return null
  return item.checklist.find(step => step.state === 'doing')?.text ?? (item.step || null)
}

/** What a bot is doing now, for its row in the Bots list: its newest running workstream's step (Eric, 2026-11-26). */
export function botDoing(snapshot: Pick<WorkSnapshot, 'items'>): string | null {
  const running = snapshot.items.filter(isWorking).sort((a, b) => b.updatedAt - a.updatedAt)
  for (const item of running) {
    const now = doing(item)
    if (now) return now
  }
  return null
}

export function statusWord(status: string): string {
  switch (status) {
    case 'starting':
      return t('Starting')
    case 'running':
      return t('Working')
    case 'needs_you':
      return t('Needs you')
    case 'ready':
      return t('Ready')
    case 'done':
      return t('Done')
    case 'failed':
      return t('Failed')
    case 'stopped':
      return t('Stopped')
    case 'interrupted':
      return t('Interrupted')
    case 'waiting':
      return t('Waiting')
    default:
      return status
  }
}

export function statusText(item: WorkItem): string {
  if (item.closed && ['needs_you', 'interrupted', 'starting', 'running', 'waiting'].includes(item.status)) return t('Resolved')
  if (item.kind === 'workstream' && !item.closed && item.screenAsk) return t('Needs you')
  if (isHeldUp(item)) return statusWord('waiting')
  if (isForItsBot(item)) return item.reportDeliveryUnconfirmed ? t('Delivery unconfirmed') : t('Agent will check')
  const other = item.bot || t('Another agent')
  if (item.kind === 'ask_out') {
    if (item.status === 'waiting') return item.delivered ? t('Waiting on {bot}', { bot: other }) : t('Not delivered to {bot} yet', { bot: other })
    if (item.status === 'done') return t('{bot} answered', { bot: other })
    return statusWord(item.status)
  }
  if (item.kind === 'ask_in') return item.status === 'done' ? t('Answered') : t('{agent} asks', { agent: other })
  return statusWord(item.status)
}

/** The panel's lists: Pinned, Active (what needs you first), Recent. */
export function sections(items: WorkItem[]): { pinned: WorkItem[]; active: WorkItem[]; recent: WorkItem[] } {
  const pinned = items.filter(item => item.pinned)
  const shown = items.filter(item => isActive(item) && !item.pinned)
  return {
    pinned,
    active: [...shown.filter(needsYou), ...shown.filter(item => !needsYou(item))],
    recent: items.filter(item => !isActive(item) && !item.pinned)
  }
}

export function actionTitle(action: WorkAction): string {
  switch (action) {
    case 'check':
      return t('Check first')
    case 'continue':
      return t('Continue')
    case 'stop':
      return t('Stop')
    default:
      return t('Send')
  }
}

/** What Keep {bot} out of this means, under its button (the phone's handOverCaption). */
export function handOverCaption(manage: 'leave_alone' | 'coordinate', botName: string): string {
  return manage === 'leave_alone' ? t('{agent} won’t message or stop it. You still can.', { agent: botName }) : t('{agent} can message or stop it again.', { agent: botName })
}

export function manageTitle(manage: WorkManage, botName: string): string {
  switch (manage) {
    case 'pin':
      return t('Pin')
    case 'unpin':
      return t('Unpin')
    case 'resolve':
      return t('Mark as resolved')
    case 'leave_alone':
      return t('Keep {agent} out of this', { agent: botName })
    case 'coordinate':
      return t('Let {agent} coordinate this', { agent: botName })
    default:
      return t('Reopen')
  }
}

export type WorkMenuItem =
  | { kind: 'manage'; action: WorkManage; label: string }
  | { kind: 'action'; action: Exclude<WorkAction, 'send'>; label: string }
  | { kind: 'open'; label: string }
  | { kind: 'copy-branch'; branch: string; label: string }

/** The right-click menu for a Work panel card, after the phone's card contextMenu plus its run actions. */
export function workMenuItems(item: WorkItem, botName: string): WorkMenuItem[] {
  const out: WorkMenuItem[] = item.manage.map(action => ({
    kind: 'manage',
    action,
    label: manageTitle(action, botName)
  }))
  for (const action of item.actions) {
    if (action !== 'send') out.push({ kind: 'action', action, label: actionTitle(action) })
  }
  if (item.kind === 'workstream' && item.sessionId) {
    out.push({ kind: 'open', label: t('Open {ref}’s chat', { ref: item.ref }) })
  }
  if (item.branch) {
    out.push({ kind: 'copy-branch', branch: item.branch, label: t('Copy Branch') })
  }
  return out
}

/** A refused action's words: the plugin's note, else its code. */
export function workRefusal(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Whether two reads would draw the same workstream rows. */
export function sameWorkChats(a: readonly WorkChat[] = [], b: readonly WorkChat[] = []): boolean {
  if (a === b) return true
  return a.length === b.length && a.every((one, i) => (Object.keys(one) as (keyof WorkChat)[]).every(key => one[key] === b[i]![key]))
}

/** Whether two maps of bots' work say the same. The step under a name counts too, or a bot's line keeps its first step for the whole run. */
export function sameBotWork(a: ReadonlyMap<string, BotWork>, b: ReadonlyMap<string, BotWork>): boolean {
  if (a.size !== b.size) return false
  for (const [bot, work] of a) {
    const other = b.get(bot)
    const [places, otherPlaces] = [work.capacity, other?.capacity]
    if ((work.waiting ?? 0) !== (other?.waiting ?? 0) || (places ? capacityText(places) : '') !== (otherPlaces ? capacityText(otherPlaces) : '')) return false
    if (!other || other.working !== work.working || other.needsYou !== work.needsYou || (other.doing ?? null) !== (work.doing ?? null)) return false
    if (!sameWorkChats(work.chats, other.chats)) return false
    const [ids, otherIds] = [work.sessions ?? [], other.sessions ?? []]
    if (ids.length !== otherIds.length || ids.some((id, i) => id !== otherIds[i])) return false
  }
  return true
}

/** Whether a read says what the state already does. */
export function sameWork(
  current: { sessions: ReadonlySet<string>; byBot: ReadonlyMap<string, BotWork> },
  sessions: ReadonlySet<string>,
  byBot: ReadonlyMap<string, BotWork>
): boolean {
  if (current.sessions.size !== sessions.size) return false
  for (const id of sessions) if (!current.sessions.has(id)) return false
  return sameBotWork(current.byBot, byBot)
}
