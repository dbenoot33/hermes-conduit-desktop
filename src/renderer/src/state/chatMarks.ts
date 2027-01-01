/**
 * Stars and read state for the chat list, after the phone's (#757, #454):
 * both kept on this computer, per host. A chat is unread when it moved on
 * after it was last open here; chats from before the first look count as
 * read, so a new install doesn't light every row up. Hermes' shared flag
 * and read watermark (`unread`, `readAt`) answer beside them, so a read on
 * another device reads here too (issue 3492).
 */
import type { ChatRow } from './chats'
import type { ProjectChat } from './projects'

export type ChatFilter = 'all' | 'starred' | 'unread' | 'running' | 'waiting' | 'inprogress' | 'done'

export interface ChatMarks {
  /** "profile\tid" of each starred chat. */
  stars: string[]
  /** "profile\tid" → the activity time last seen, in ms. */
  seen: Record<string, number>
  /** Rows active at or before this count as read. */
  baseline: number
  /** "profile\tid" of chats marked unread by hand. */
  unread: string[]
  /** Star key → when its star was last changed here, in ms (0 for stars kept before sync). */
  starTimes?: Record<string, number>
  /** Chats with a turn running → whether they draw a dot meanwhile (state/hiddenRows). Never stored. */
  held?: Record<string, boolean>
}

export const markKey = (row: { id: string; profile?: string }) => `${row.profile ?? 'default'}\t${row.id}`
/** A star belongs to the chat's lineage root, so a compacted chat keeps its star. */
export const starKey = (row: { id: string; profile?: string; lineageRoot?: string }) => `${row.profile ?? 'default'}\t${row.lineageRoot || row.id}`

const storageKey = (host: string) => `conduit.chatMarks.${host}`

/** At most this many read times and hand marks are kept; the oldest go first. */
const MARK_LIMIT = 2000

export function loadMarks(host: string, now = Date.now()): ChatMarks {
  flushMarks(host)
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(host)) ?? 'null') as Partial<ChatMarks> | null
    if (raw && typeof raw.baseline === 'number') {
      const list = (value: unknown) => (Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [])
      const stars = list(raw.stars)
      const starTimes: Record<string, number> = {}
      if (raw.starTimes && typeof raw.starTimes === 'object' && !Array.isArray(raw.starTimes))
        for (const [key, at] of Object.entries(raw.starTimes))
          if (typeof at === 'number' && Number.isFinite(at) && at >= 0) starTimes[key] = at
      // Stars kept before sync changed at 0.
      for (const key of stars) if (!(key in starTimes)) starTimes[key] = 0
      return {
        stars,
        seen: raw.seen && typeof raw.seen === 'object' ? raw.seen : {},
        baseline: raw.baseline,
        unread: list(raw.unread),
        ...(Object.keys(starTimes).length ? { starTimes } : {})
      }
    }
  } catch {
    // A fresh start.
  }
  return { stars: [], seen: {}, baseline: now, unread: [] }
}

/** How long a change of marks waits before it's written: the open chat's read time moves with each streamed bump (desktop#543). */
export const MARKS_SAVE_WAIT_MS = 1_000
const pendingSaves = new Map<string, { marks: ChatMarks; timer: ReturnType<typeof setTimeout> }>()

/** Writes `host`'s marks a moment from now, the latest change only; a load or the window closing writes them at once. */
export function saveMarksSoon(host: string, marks: ChatMarks): void {
  const pending = pendingSaves.get(host)
  if (pending) {
    pending.marks = marks
    // Debounce, not throttle: a stream of read-time bumps writes once, a second
    // after the last one (issue 550).
    clearTimeout(pending.timer)
    pending.timer = setTimeout(() => flushMarks(host), MARKS_SAVE_WAIT_MS)
    return
  }
  const timer = setTimeout(() => flushMarks(host), MARKS_SAVE_WAIT_MS)
  pendingSaves.set(host, { marks, timer })
}

/** Writes `host`'s pending marks now (every host's when none is named). */
export function flushMarks(host?: string): void {
  for (const [key, pending] of [...pendingSaves]) {
    if (host !== undefined && key !== host) continue
    clearTimeout(pending.timer)
    pendingSaves.delete(key)
    saveMarks(key, pending.marks)
  }
}

if (typeof window !== 'undefined') for (const event of ['pagehide', 'beforeunload']) window.addEventListener(event, () => flushMarks())

export function saveMarks(host: string, marks: ChatMarks): void {
  const entries = Object.entries(marks.seen)
  const seen = entries.length > MARK_LIMIT ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MARK_LIMIT)) : marks.seen
  // Hand marks are keyed by chat too: a chat marked unread and then deleted otherwise
  // keeps its key in localStorage forever (issue 527).
  const unread = marks.unread.length > MARK_LIMIT ? marks.unread.slice(-MARK_LIMIT) : marks.unread
  const times = marks.starTimes
  const starTimes = times && Object.keys(times).length > MARK_LIMIT ? Object.fromEntries(Object.entries(times).sort((a, b) => b[1] - a[1]).slice(0, MARK_LIMIT)) : times
  try {
    localStorage.setItem(storageKey(host), JSON.stringify({ ...marks, ...(starTimes ? { starTimes } : {}), seen, unread }))
  } catch {
    // Kept for this window only.
  }
}

const starKeysOf = (row: { id: string; profile?: string; lineageRoot?: string }) => {
  const root = starKey(row)
  const own = markKey(row)
  return root === own ? [root] : [root, own]
}

export const isStarred = (marks: ChatMarks, row: { id: string; profile?: string; lineageRoot?: string }) => starKeysOf(row).some(key => marks.stars.includes(key))

export function toggleStar(marks: ChatMarks, row: { id: string; profile?: string; lineageRoot?: string }, now = Date.now()): ChatMarks {
  const key = starKey(row)
  const keys = starKeysOf(row)
  const starred = keys.some(k => marks.stars.includes(k))
  const stars = marks.stars.filter(k => !keys.includes(k))
  if (!starred) stars.push(key)
  const starTimes = { ...(marks.starTimes ?? {}) }
  for (const k of keys) delete starTimes[k]
  starTimes[key] = now
  return { ...marks, stars, starTimes }
}

/** A host's star for a chat, as chat sync carries it. */
export interface StarSyncRecord {
  starred: boolean
  updatedAt: number
}

/** The merged stars with the host's, and the local stars to upload where this computer's is newer. */
export function mergeStars(
  marks: ChatMarks,
  profile: string,
  host: Readonly<Record<string, StarSyncRecord>>
): { marks: ChatMarks; uploads: Record<string, StarSyncRecord> } {
  const wanted = (profile || 'default').toLowerCase()
  let canonical = profile || 'default'
  for (const key of [...marks.stars, ...Object.keys(marks.starTimes ?? {})]) {
    const tab = key.indexOf('\t')
    if (tab > 0 && (key.slice(0, tab) || 'default').toLowerCase() === wanted) {
      canonical = key.slice(0, tab) || 'default'
      break
    }
  }
  const local = new Map<string, { key: string; starred: boolean; at: number }>()
  const consider = (key: string) => {
    const tab = key.indexOf('\t')
    if (tab <= 0) return
    if ((key.slice(0, tab) || 'default').toLowerCase() !== wanted) return
    const id = key.slice(tab + 1)
    if (!id) return
    const at = marks.starTimes?.[key] ?? 0
    const starred = marks.stars.includes(key)
    const prev = local.get(id)
    if (!prev || (starred && !prev.starred) || (starred === prev.starred && at > prev.at)) local.set(id, { key, starred, at })
  }
  for (const key of marks.stars) consider(key)
  for (const key of Object.keys(marks.starTimes ?? {})) consider(key)
  const uploads: Record<string, StarSyncRecord> = {}
  const nextStars = [...marks.stars]
  const nextTimes = { ...(marks.starTimes ?? {}) }
  let changed = false
  // A star kept before sync changed at 0.
  for (const mine of local.values()) {
    if (nextTimes[mine.key] === undefined) {
      nextTimes[mine.key] = 0
      changed = true
    }
  }
  const addStar = (key: string) => {
    if (nextStars.includes(key)) return
    nextStars.push(key)
    changed = true
  }
  const removeStar = (key: string) => {
    const at = nextStars.indexOf(key)
    if (at < 0) return
    nextStars.splice(at, 1)
    changed = true
  }
  const setTime = (key: string, at: number) => {
    if (nextTimes[key] === at) return
    nextTimes[key] = at
    changed = true
  }
  const ids = new Set([...local.keys(), ...Object.keys(host)])
  for (const id of ids) {
    const mine = local.get(id)
    const theirs = host[id]
    if (mine && (!theirs || mine.at > theirs.updatedAt)) {
      uploads[id] = { starred: mine.starred, updatedAt: mine.at }
      continue
    }
    if (!theirs) continue
    // The host's copy stands on an equal time; only this computer's newer
    // mark is uploaded.
    const key = mine?.key ?? `${canonical}\t${id}`
    if (theirs.starred) addStar(key)
    else removeStar(key)
    setTime(key, theirs.updatedAt)
  }
  if (!changed) return { marks, uploads }
  return { marks: { ...marks, stars: nextStars, starTimes: nextTimes }, uploads }
}

/** Old stars kept under a chat's own id move to its lineage root's key, their time kept (0 when legacy). */
export function migrateStarKeys(
  marks: ChatMarks,
  rows: readonly { id: string; profile?: string; lineageRoot?: string }[]
): ChatMarks {
  const moved = new Map<string, string>()
  for (const row of rows) {
    const from = markKey(row)
    const to = starKey(row)
    if (from !== to && !moved.has(from)) moved.set(from, to)
  }
  if (!moved.size) return marks
  let changed = false
  const stars: string[] = []
  for (const key of marks.stars) {
    const to = moved.get(key) ?? key
    if (to !== key) changed = true
    if (!stars.includes(to)) stars.push(to)
  }
  let starTimes: Record<string, number> | undefined
  if (marks.starTimes) {
    starTimes = {}
    for (const [key, at] of Object.entries(marks.starTimes)) {
      const to = moved.get(key) ?? key
      if (to !== key) changed = true
      if (starTimes[to] === undefined || at > starTimes[to]!) starTimes[to] = at
    }
  }
  if (!changed) return marks
  // A migrated legacy star changed at 0 when it had no time kept.
  const times = starTimes ?? {}
  for (const key of stars) if (times[key] === undefined) times[key] = 0
  return { ...marks, stars, starTimes: times }
}

export function isUnread(marks: ChatMarks, row: ChatRow): boolean {
  const key = markKey(row)
  if (marks.unread.includes(key)) return true
  const held = marks.held?.[key]
  if (held !== undefined) return held
  const at = row.activeAt ?? 0
  // Hermes' own flag, unless this computer has seen the chat since its last activity.
  if (row.unread && (marks.seen[key] ?? -1) < at) return true
  // Hermes' watermark covers the activity: read here or on another device (issue 3492).
  if (!row.unread && row.readAt && at <= row.readAt) return false
  return at > marks.baseline && at > (marks.seen[key] ?? 0)
}

/**
 * Whether the row draws its unread dot. The open chat reads as it goes, so
 * activity alone draws none there; marked unread by hand, it keeps its dot
 * while open (state/openChatRead).
 */
export const showsUnread = (marks: ChatMarks, row: ChatRow, open: boolean): boolean =>
  isUnread(marks, row) && (!open || marks.unread.includes(markKey(row)))

/**
 * A project chat's dot, as its row would draw it. The list's copy wins when present
 * (it carries newer activity and Hermes' flag); otherwise the project's own fields
 * stand in. `openId` is null while a chat is docked or absent, so its mark stays.
 */
export function projectChatUnread(
  marks: ChatMarks,
  chat: ProjectChat,
  listed: readonly ChatRow[] | null | undefined,
  openId: string | null | undefined
): boolean {
  const row: ChatRow = listed?.find(r => r.id === chat.id) ?? {
    id: chat.id,
    title: chat.title,
    pinned: false,
    profile: chat.profile,
    activeAt: chat.lastActive,
    unread: chat.unread,
    readAt: chat.readAt
  }
  return showsUnread(marks, row, chat.id === openId)
}

/** The row as read up to its latest activity; the same marks when nothing changes. */
export function markRead(marks: ChatMarks, row: ChatRow): ChatMarks {
  if (!isUnread(marks, row)) return marks
  const key = markKey(row)
  return { ...marks, seen: { ...marks.seen, [key]: row.activeAt ?? 0 }, unread: marks.unread.filter(k => k !== key) }
}

export function markUnread(marks: ChatMarks, row: ChatRow): ChatMarks {
  const key = markKey(row)
  return marks.unread.includes(key) ? marks : { ...marks, unread: [...marks.unread, key] }
}

export function filterRows(
  rows: ChatRow[],
  filter: ChatFilter,
  marks: ChatMarks,
  running: ReadonlySet<string>,
  waiting: ReadonlySet<string> = new Set(),
  /** Done chats (state/chatDone): whether the row is marked done. */
  done: (row: ChatRow) => boolean = () => false
): ChatRow[] {
  switch (filter) {
    case 'starred':
      return rows.filter(row => isStarred(marks, row))
    case 'unread':
      return rows.filter(row => isUnread(marks, row))
    case 'running':
      return rows.filter(row => running.has(row.id) && !waiting.has(row.id))
    case 'waiting':
      return rows.filter(row => waiting.has(row.id))
    case 'inprogress':
      return rows.filter(row => !done(row))
    case 'done':
      return rows.filter(row => done(row))
    default:
      return rows
  }
}

/**
 * The Filter menu's choices, after the phone's V2FilterSelection: filters
 * combine. Starred narrows everything; the statuses (Unread, Running, Needs
 * approval) list a chat with any of them, as In progress and Done do and as
 * the sources do; the groups narrow each other. Empty is All.
 */
export type ChatFilterKey = Exclude<ChatFilter, 'all'> | `source:${string}` | `host:${string}`

export const STATUS_KEYS: readonly ChatFilterKey[] = ['unread', 'running', 'waiting']
const PROGRESS_KEYS: readonly ChatFilterKey[] = ['inprogress', 'done']
export const isSourceKey = (key: ChatFilterKey): key is `source:${string}` => key.startsWith('source:')
/** Filter › Dashboards (issue 3899): a combined dashboard's chats, by its host. ChatList narrows by them, not `selectRows`. */
export const isHostKey = (key: ChatFilterKey): key is `host:${string}` => key.startsWith('host:')
const groupOf = (key: ChatFilterKey) =>
  key === 'starred' ? 'scope' : STATUS_KEYS.includes(key) ? 'status' : PROGRESS_KEYS.includes(key) ? 'progress' : isHostKey(key) ? 'host' : 'source'

/** Turns one filter on or off; the order stays the menu's. */
export function settingFilter(selection: readonly ChatFilterKey[], key: ChatFilterKey, on: boolean): ChatFilterKey[] {
  const rest = selection.filter(k => k !== key)
  return on ? [...rest, key] : rest
}

/**
 * What the menu counts beside `key`: the other groups' choices with `key`
 * alone in its own, so with Unread on, a source counts its unread chats.
 * Starred's count is the starred rows among what's chosen.
 */
export function facetOf(selection: readonly ChatFilterKey[], key: ChatFilterKey): ChatFilterKey[] {
  if (key === 'starred') return [...selection.filter(k => k !== key), key]
  const group = groupOf(key)
  return [...selection.filter(k => groupOf(k) !== group), key]
}

export interface FilterContext {
  marks: ChatMarks
  running: ReadonlySet<string>
  waiting: ReadonlySet<string>
  done: (row: ChatRow) => boolean
  /** Whether the row is under a source (state/voiceList underSource). */
  underSource: (row: ChatRow, source: string) => boolean
}

/** The rows the selection lists, in their order. */
export function selectRows<R extends ChatRow>(rows: R[], selection: readonly ChatFilterKey[], c: FilterContext): R[] {
  if (!selection.length) return rows
  const statuses = selection.filter(k => groupOf(k) === 'status')
  const progress = selection.filter(k => groupOf(k) === 'progress')
  const sources = selection.filter(isSourceKey).map(k => k.slice('source:'.length))
  const starred = selection.includes('starred')
  const one = (row: R, key: ChatFilterKey) => filterRows([row], key as ChatFilter, c.marks, c.running, c.waiting, c.done).length > 0
  return rows.filter(
    row =>
      (!starred || isStarred(c.marks, row)) &&
      (!statuses.length || statuses.some(k => one(row, k))) &&
      (!progress.length || progress.some(k => one(row, k))) &&
      (!sources.length || sources.some(s => c.underSource(row, s)))
  )
}

/** A selection read back, keeping only what a menu could hold. */
export function parseSelection(raw: unknown): ChatFilterKey[] {
  if (!Array.isArray(raw)) return []
  const known: readonly string[] = ['starred', ...STATUS_KEYS, ...PROGRESS_KEYS]
  return [...new Set(raw.filter((k): k is ChatFilterKey => typeof k === 'string' && (known.includes(k) || /^source:[a-z0-9_-]+$/i.test(k) || /^host:\S+$/.test(k))))]
}
