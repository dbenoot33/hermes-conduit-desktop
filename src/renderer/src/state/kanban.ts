/**
 * Tasks > Board, after the phone's Kanban: Hermes' shared task board from
 * the kanban plugin (`/api/plugins/kanban`). The board is cross-profile by
 * design, so nothing here names a profile; a board is picked by its slug.
 */
import { t } from '../../../shared/i18n'
import { initialCursor } from './kanbanEvents'

export const KANBAN = '/api/plugins/kanban'

export interface KanbanTask {
  id: string
  title: string
  body?: string
  assignee?: string
  status: string
  priority: number
  createdAt?: number
  startedAt?: number
  completedAt?: number
  result?: string
  latestSummary?: string
  lastFailureError?: string
  commentCount: number
  progress?: { done: number; total: number }
  warnings?: number
  /** Why a Blocked task waits (Hermes' `block_kind`): `needs_input`, `dependency`, `capability` or `transient`; none on older Hermes or a block by hand. */
  blockKind?: string
}

export interface KanbanColumn {
  name: string
  tasks: KanbanTask[]
}

export interface KanbanBoard {
  columns: KanbanColumn[]
  assignees: string[]
  /** The newest task event this read saw (`latest_event_id`): where the live stream starts. */
  latestEventId?: number
}

export interface KanbanBoardRow {
  slug: string
  name: string
  total: number
  current: boolean
  /** How many of its tasks sit in Blocked; absent from a Hermes that doesn't count its lanes. */
  blocked?: number
}

export interface KanbanComment {
  id: string
  author: string
  body: string
  createdAt?: number
}

export interface KanbanEvent {
  id: string
  kind: string
  createdAt?: number
  /** What Hermes recorded with it (a worker's summary, who claimed it), whole. */
  payload?: Record<string, unknown>
}

/** One worker run on a task: its outcome, summary, error and metadata, whole. */
export interface KanbanRun {
  id: string
  status: string
  outcome?: string
  profile?: string
  stepKey?: string
  summary?: string
  error?: string
  metadata?: unknown
  startedAt?: number
  endedAt?: number
}

export interface KanbanAttachment {
  id: string
  filename: string
  size?: number
  uploadedBy?: string
  createdAt?: number
}

export interface KanbanTaskDetail {
  task: KanbanTask
  comments: KanbanComment[]
  events: KanbanEvent[]
  runs: KanbanRun[]
  attachments: KanbanAttachment[]
  parents: { id: string; title: string; status: string }[]
  children: { id: string; title: string; status: string; summary?: string }[]
}

const str = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)
const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
/** Hermes' epoch seconds as milliseconds. */
const when = (value: unknown): number | undefined => {
  const seconds = num(value)
  return seconds && seconds > 0 ? seconds * 1000 : undefined
}

export function parseTask(raw: unknown): KanbanTask | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = str(row.id)
  if (!id) return null
  const progress = row.progress as { done?: unknown; total?: unknown } | null | undefined
  const done = num(progress?.done)
  const total = num(progress?.total)
  const warnings = num((row.warnings as { count?: unknown } | null | undefined)?.count)
  return {
    id,
    title: str(row.title) ?? id,
    body: str(row.body),
    assignee: str(row.assignee),
    status: str(row.status) ?? 'todo',
    priority: num(row.priority) ?? 0,
    createdAt: when(row.created_at),
    startedAt: when(row.current_run_started_at) ?? when(row.started_at),
    completedAt: when(row.completed_at),
    result: str(row.result),
    latestSummary: str(row.latest_summary),
    lastFailureError: str(row.last_failure_error),
    commentCount: num(row.comment_count) ?? 0,
    progress: done !== undefined && total ? { done, total } : undefined,
    warnings: warnings || undefined,
    blockKind: str(row.block_kind)
  }
}

/** The order the phone shows the lanes in; one Hermes adds goes after them. */
export const COLUMN_ORDER = ['triage', 'todo', 'scheduled', 'ready', 'running', 'blocked', 'review', 'done', 'archived']

/** Lanes a task can be moved to by hand; the rest only Hermes moves a task into. */
export const MOVABLE = ['triage', 'todo', 'ready', 'blocked', 'done']

/** A new task starts in one of these. */
export const CREATABLE = ['triage', 'todo', 'ready', 'blocked']

export function parseBoard(raw: unknown): KanbanBoard {
  const object = (raw ?? {}) as { columns?: unknown; assignees?: unknown; latest_event_id?: unknown }
  const columns = (Array.isArray(object.columns) ? object.columns : []).flatMap(value => {
    const column = (value ?? {}) as { name?: unknown; tasks?: unknown }
    const name = str(column.name)
    if (!name) return []
    const tasks = (Array.isArray(column.tasks) ? column.tasks : []).map(parseTask).filter((task): task is KanbanTask => task !== null)
    return [{ name, tasks }]
  })
  const rank = (name: string) => {
    const index = COLUMN_ORDER.indexOf(name)
    return index < 0 ? COLUMN_ORDER.length : index
  }
  columns.sort((a, b) => rank(a.name) - rank(b.name))
  const assignees = (Array.isArray(object.assignees) ? object.assignees : []).filter((name): name is string => typeof name === 'string' && !!name)
  const latest = initialCursor(object.latest_event_id)
  return latest === null ? { columns, assignees } : { columns, assignees, latestEventId: latest }
}

export function parseBoards(raw: unknown): KanbanBoardRow[] {
  const object = (raw ?? {}) as { boards?: unknown; current?: unknown }
  const current = str(object.current)
  return (Array.isArray(object.boards) ? object.boards : []).flatMap(value => {
    const row = (value ?? {}) as Record<string, unknown>
    const slug = str(row.slug)
    if (!slug) return []
    const blocked = num((row.counts as Record<string, unknown> | null | undefined)?.blocked)
    return [{ slug, name: str(row.name) ?? slug, total: num(row.total) ?? 0, current: row.is_current === true || slug === current, ...(blocked ? { blocked } : {}) }]
  })
}

export function parseTaskDetail(raw: unknown): KanbanTaskDetail | null {
  const object = (raw ?? {}) as Record<string, unknown>
  const task = parseTask(object.task)
  if (!task) return null
  const list = (value: unknown) => (Array.isArray(value) ? (value as Record<string, unknown>[]) : [])
  const linked = new Map(list(object.link_tasks).map(row => [String(row.id), row]))
  const links = (object.links ?? {}) as { parents?: unknown; children?: unknown }
  const linkRows = (ids: unknown) =>
    (Array.isArray(ids) ? ids : []).map(id => {
      const row = linked.get(String(id))
      return { id: String(id), title: str(row?.title) ?? String(id), status: str(row?.status) ?? '' }
    })
  const summaries = new Map(list(object.child_results).map(row => [String(row.id), str(row.result) ?? str(row.latest_summary)]))
  return {
    task,
    comments: list(object.comments).map((row, index) => ({
      id: String(row.id ?? index),
      author: str(row.author) ?? '',
      body: typeof row.body === 'string' ? row.body : '',
      createdAt: when(row.created_at)
    })),
    events: list(object.events).map((row, index) => ({
      id: String(row.id ?? index),
      kind: str(row.kind) ?? '',
      createdAt: when(row.created_at),
      ...(row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload) ? { payload: row.payload as Record<string, unknown> } : {})
    })),
    runs: list(object.runs).map((row, index) => ({
      id: String(row.id ?? index),
      status: str(row.status) ?? '',
      outcome: str(row.outcome),
      profile: str(row.profile),
      stepKey: str(row.step_key),
      summary: str(row.summary),
      error: str(row.error),
      metadata: hasContent(row.metadata) ? row.metadata : undefined,
      startedAt: when(row.started_at),
      endedAt: when(row.ended_at)
    })),
    attachments: list(object.attachments)
      .filter(row => row.id !== undefined && row.id !== null)
      .map(row => ({
        id: String(row.id),
        filename: str(row.filename) ?? String(row.id),
        size: num(row.size),
        uploadedBy: str(row.uploaded_by),
        createdAt: when(row.created_at)
      })),
    parents: linkRows(links.parents),
    children: linkRows(links.children).map(child => ({ ...child, summary: summaries.get(child.id) }))
  }
}

/** A value worth showing: not null, not an empty object or list. */
function hasContent(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (Array.isArray(value)) return value.length > 0
  if (typeof value === 'object') return Object.keys(value).length > 0
  return true
}

/** A run's or event's Hermes word as words: "review_requested" reads "review requested". */
export const kanbanWord = (word: string): string => word.replace(/_/g, ' ')

/**
 * An event's payload, every entry whole, as the phone's sheet shows it:
 * short values first as `key: value`, then long text such as a worker's
 * summary, then nested values as indented JSON. Empty when there's none.
 */
export function eventPayloadText(payload: Record<string, unknown> | undefined): string {
  if (!payload) return ''
  const isLong = (text: string) => text.length > 60 || text.includes('\n')
  const rank = (value: unknown) => (value !== null && typeof value === 'object' ? 2 : typeof value === 'string' && isLong(value) ? 1 : 0)
  const shown = (value: unknown) => (typeof value === 'string' ? value : value !== null && typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value))
  return Object.keys(payload)
    .sort((a, b) => rank(payload[a]) - rank(payload[b]) || (a < b ? -1 : a > b ? 1 : 0))
    .map(key => (rank(payload[key]) === 2 ? `${key}:\n${shown(payload[key])}` : `${key}: ${shown(payload[key])}`))
    .join('\n\n')
}

/** A file size as Finder and Explorer say it. */
export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`
}

/** A board path, naming the board when one is picked. */
export function boardPath(path: string, board: string | null, params: Record<string, string> = {}): string {
  const query = Object.entries({ ...(board ? { board } : {}), ...params })
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&')
  return `${KANBAN}${path}${query ? `${path.includes('?') ? '&' : '?'}${query}` : ''}`
}

export function columnTitle(name: string): string {
  switch (name) {
    case 'triage':
      return t('Triage')
    case 'todo':
      return t('To Do')
    case 'scheduled':
      return t('Scheduled')
    case 'ready':
      return t('Ready')
    case 'running':
      return t('Running')
    case 'blocked':
      return t('Blocked')
    case 'review':
      return t('Review')
    case 'done':
      return t('Done')
    case 'archived':
      return t('Archived')
    default: {
      const words = name.replace(/_/g, ' ')
      return words ? words.charAt(0).toUpperCase() + words.slice(1) : t('Other')
    }
  }
}

/** Hermes' priorities: higher runs first. The phone's names for them. */
export const PRIORITIES = [0, 1, 2, 3]

export function priorityTitle(priority: number): string {
  if (priority >= 3) return t('Critical')
  if (priority === 2) return t('Urgent')
  if (priority === 1) return t('High')
  return t('Normal')
}

/** Who a new task goes to when none is picked: Hermes' resolved default assignee. */
export function defaultAssignee(raw: unknown): string {
  const resolved = str((raw as { resolved_default_assignee?: unknown } | null)?.resolved_default_assignee)?.trim()
  return resolved || 'default'
}

/** A task's card, narrowed by every word typed (title, id, assignee, summary). */
export function matchesTask(task: KanbanTask, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const haystack = [task.title, task.id, task.assignee, task.latestSummary, task.body].filter(Boolean).join(' ').toLowerCase()
  return words.every(word => haystack.includes(word))
}

/** "3 min", "2 h", "4 d": how long a task has been at it. */
export function ageText(ms: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 3600) return t('{count} min', { count: Math.max(1, Math.round(seconds / 60)) })
  if (seconds < 86_400) return t('{count} h', { count: Math.round(seconds / 3600) })
  return t('{count} d', { count: Math.round(seconds / 86_400) })
}

/** The board's read while it shows, as the phone paces it without the live stream. */
export const BOARD_POLL_MS = 8000

/**
 * How long until the board is read again: a board whose reads keep finding
 * nothing new is read less often, 15 s after 15 such reads and 30 s after
 * 45, as the phone does; a read that finds a change or fails starts over.
 */
export function boardPollDelay(unchangedReads: number): number {
  if (unchangedReads >= 45) return 30_000
  if (unchangedReads >= 15) return 15_000
  return BOARD_POLL_MS
}

/** How long a first read lost in transit waits before asking once more. */
export const FIRST_READ_RETRY_MS = 1000

/**
 * A read that failed on the way rather than by Hermes' answer: no
 * connection or a timeout (no status), a 408, a 429 or a 5xx. Hermes' own
 * refusals (a 404, a 403, a 400) aren't asked again.
 */
export function failedInTransit(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  if (typeof code !== 'number') return true
  return code === 408 || code === 429 || code >= 500
}

/**
 * Blocked's groups, by Hermes' block kind, in the order the board shows
 * them: what waits on you first. A block with no kind (a block by hand, or
 * an older Hermes) goes last, as Other.
 */
export const BLOCK_GROUPS = ['needs_input', 'dependency', 'capability', 'transient', 'other'] as const
export type BlockGroup = (typeof BLOCK_GROUPS)[number]

export function blockGroupOf(task: KanbanTask): BlockGroup {
  const kind = task.blockKind as BlockGroup | undefined
  return kind && kind !== 'other' && BLOCK_GROUPS.includes(kind) ? kind : 'other'
}

export function blockGroupTitle(group: BlockGroup): string {
  switch (group) {
    case 'needs_input':
      return t('Needs your answer')
    case 'dependency':
      return t('Waiting on another task')
    case 'capability':
      return t('No access')
    case 'transient':
      return t('Flaky failure')
    default:
      return t('Other')
  }
}

/**
 * Blocked's cards in their groups, each group in the board's order, empty
 * groups left out. Null when no card has a kind (an older Hermes): one
 * Other heading over the whole lane would say nothing.
 */
export function blockGroups(tasks: readonly KanbanTask[]): { group: BlockGroup; tasks: KanbanTask[] }[] | null {
  if (!tasks.some(task => blockGroupOf(task) !== 'other')) return null
  return BLOCK_GROUPS.map(group => ({ group, tasks: tasks.filter(task => blockGroupOf(task) === group) })).filter(row => row.tasks.length)
}

/** How far back Done shows by itself; the rest is behind Show all. */
export const DONE_WINDOW_DAYS = 7

/** Done's cards finished in the last week, newest first as Hermes sends them. A card with no finish time is left to Show all. */
export function recentDone(tasks: readonly KanbanTask[], now = Date.now()): KanbanTask[] {
  const since = now - DONE_WINDOW_DAYS * 86_400_000
  return tasks.filter(task => task.completedAt !== undefined && task.completedAt >= since)
}

/**
 * The board's lanes, split: the ones shown full width, and the empty ones
 * folded into the strip at the leading edge. A lane comes back by itself
 * when a card lands in it, or when it's opened from the strip or the Lanes
 * menu (`opened`).
 */
export function foldLanes<C extends KanbanColumn>(columns: readonly C[], opened: ReadonlySet<string>): { shown: C[]; folded: C[] } {
  const shown: C[] = []
  const folded: C[] = []
  for (const column of columns) (column.tasks.length || opened.has(column.name) ? shown : folded).push(column)
  return { shown, folded }
}

/**
 * The phone's KanbanBlockedQuestion.blockersFinished: a Blocked task whose
 * blockers are all done or archived. Hermes promotes a dependency wait by
 * itself but keeps a block an agent or a person set (and a task created
 * Blocked) until someone unblocks it, so the panel says why it still waits.
 * A blocker whose status didn't come isn't known to be finished.
 */
export function blockersFinished(detail: KanbanTaskDetail): boolean {
  return detail.parents.length > 0 && detail.parents.every(parent => parent.status === 'done' || parent.status === 'archived')
}

/** What a Blocked task waits on, for its panel: the worker's question, a task created Blocked, or a block with no reason. */
export type BlockedWait = { question: string } | 'createdBlocked' | 'noReason'

const TRANSITIONS = new Set(['blocked', 'unblocked', 'status', 'claimed', 'completed', 'reclaimed', 'scheduled', 'promoted', 'archived'])

/**
 * The phone's KanbanBlockedQuestion: the newest `blocked` event's reason,
 * or the newest run that ended blocked (its summary). A transition strictly
 * newer than the block makes it stale (null), and `initial_status`, the one
 * reason Hermes writes itself, reads as created Blocked.
 */
export function blockedWait(detail: KanbanTaskDetail): BlockedWait | null {
  const rank = (at: number | undefined) => at ?? Number.MAX_SAFE_INTEGER
  const transitions = detail.events.map((event, index) => ({ event, index })).filter(row => TRANSITIONS.has(row.event.kind))
  let wait: BlockedWait
  let at: number
  const blocks = transitions.filter(row => row.event.kind === 'blocked')
  if (blocks.length) {
    // Events come newest first: among blocks at the same time, the earlier in the list is newer.
    const block = blocks.reduce((best, row) => {
      const a = rank(row.event.createdAt)
      const b = rank(best.event.createdAt)
      return a > b || (a === b && row.index < best.index) ? row : best
    })
    const reason = str(block.event.payload?.reason)?.trim()
    wait = reason === 'initial_status' ? 'createdBlocked' : reason ? { question: reason } : 'noReason'
    at = rank(block.event.createdAt)
  } else {
    const runs = detail.runs.filter(run => (run.outcome ?? run.status) === 'blocked')
    if (!runs.length) return null
    const run = runs.reduce((best, row) => ((row.endedAt ?? row.startedAt ?? 0) > (best.endedAt ?? best.startedAt ?? 0) ? row : best))
    const summary = run.summary?.trim()
    wait = summary ? { question: summary } : 'noReason'
    at = rank(run.endedAt ?? run.startedAt)
  }
  return transitions.some(row => row.event.kind !== 'blocked' && rank(row.event.createdAt) > at) ? null : wait
}
