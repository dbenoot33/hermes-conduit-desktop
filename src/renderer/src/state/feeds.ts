/**
 * Inbox feeds, after the phone's Feeds.swift (hermes-conduit: Inbox feeds):
 * read-only streams the person's own scripts and services post reports to (a
 * backup job, Home Assistant, a server check) through the plugin's feed
 * listener (capability `feeds`, plugin 0.258+). A feed has its own unread
 * count; a report keeps the fields its sender wrote (title, Markdown body,
 * severity, links) and stays unread until it's opened or marked. Feeds live
 * in each profile's plugin store, so one with the same name on two hosts
 * stays two feeds.
 */

import { outsideCode } from './inboxPreview'

export const FEEDS_PATH = '/api/plugins/conduit_push/feeds'
export const FEEDS_CAPABILITY = 'feeds'

export type FeedSeverity = 'info' | 'warning' | 'critical'
export const SEVERITIES: readonly FeedSeverity[] = ['info', 'warning', 'critical']
/** How a feed's new reports reach the phone; a critical report notifies on Badge only too. */
export type FeedPush = 'off' | 'badge' | 'notify' | 'time-sensitive'
export const PUSHES: readonly FeedPush[] = ['off', 'badge', 'notify', 'time-sensitive']
/**
 * Which of a feed's unread reports the Inbox badge counts (the phone's Inbox dot), kept with the feed on its host
 * (plugin field `inbox_dot`), so every device follows it. Apart from FeedPush, and no other count follows it.
 */
export type FeedInboxDot = 'all' | 'warning' | 'critical' | 'never'
export const INBOX_DOTS: readonly FeedInboxDot[] = ['all', 'warning', 'critical', 'never']
/** Where the host's one listener answers: like the dashboard, this host only, or the network. */
export type FeedBind = 'auto' | 'local' | 'network'

const FEED_ID = /^f_[0-9a-f]{12}$/
const REPORT_ID = /^r_[0-9a-f]{16}$/
export const isFeedId = (id: unknown): id is string => typeof id === 'string' && FEED_ID.test(id)
export const isReportId = (id: unknown): id is string => typeof id === 'string' && REPORT_ID.test(id)

/**
 * The report a Pulse card is about (plugin 0.260.0, pulse_feeds): its subject, "feed:<profile>:<feed id>:<report id>";
 * null for any other. The store is the one whose Pulse the card is on.
 */
export function pulseReportTarget(subject: string | undefined): { profile: string; feedId: string; reportId: string } | null {
  const parts = (subject ?? '').split(':')
  if (parts.length < 4 || parts[0] !== 'feed') return null
  const reportId = parts[parts.length - 1]
  const feedId = parts[parts.length - 2]
  const profile = parts.slice(1, -2).join(':')
  return profile && isFeedId(feedId) && isReportId(reportId) ? { profile, feedId, reportId } : null
}

export interface FeedSummary {
  id: string
  name: string
  group: string
  token: string
  /** Seconds since 1970 until which the old token still works, after a rotate that kept it. */
  oldTokenUntil: number | null
  pinned: boolean
  muted: boolean
  push: FeedPush
  keepDays: number
  reports: number
  unread: number
  criticalUnread: number
  /** Null from a plugin without the setting (or with a choice this build doesn't know): its settings leave it out. */
  inboxDot: FeedInboxDot | null
  /** How many of its unread reports the Inbox badge counts, as the host counts them; every one without the setting. */
  dotUnread: number
  /** Whether the user lets Hermes file its own reports in it; null from a plugin without that. */
  hermesReports: boolean | null
  latest: { title: string; severity: FeedSeverity; at: number } | null
  /** The path its senders post to; null when the listener can't reach its profile. */
  path: string | null
}

export interface FeedLink {
  title: string
  url: string
}

export interface FeedReport {
  id: string
  feed: string
  feedName: string
  at: number
  title: string
  body: string
  severity: FeedSeverity
  links: FeedLink[]
  read: boolean
  /** One Hermes filed itself, by the host's own mark (`by`), never by what the text says. */
  byHermes: boolean
}

export interface FeedListener {
  enabled: boolean
  port: number
  bind: FeedBind
  /** The address it binds; 127.0.0.1 is the host only. */
  host: string
  state: 'listening' | 'taken' | 'off'
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const seconds = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null)
const severity = (value: unknown): FeedSeverity => (SEVERITIES.includes(value as FeedSeverity) ? (value as FeedSeverity) : 'info')

export function parseFeed(raw: unknown): FeedSummary | null {
  if (!isRow(raw) || !isFeedId(raw.id) || typeof raw.name !== 'string') return null
  const latest = isRow(raw.latest) && typeof raw.latest.title === 'string' ? raw.latest : null
  return {
    id: raw.id,
    name: raw.name,
    group: str(raw.group),
    token: str(raw.token),
    oldTokenUntil: seconds(raw.old_token_until),
    pinned: raw.pinned === true,
    muted: raw.muted === true,
    push: PUSHES.includes(raw.push as FeedPush) ? (raw.push as FeedPush) : 'badge',
    keepDays: num(raw.keep_days, 30),
    reports: num(raw.reports, 0),
    unread: num(raw.unread, 0),
    criticalUnread: num(raw.critical_unread, 0),
    inboxDot: INBOX_DOTS.includes(raw.inbox_dot as FeedInboxDot) ? (raw.inbox_dot as FeedInboxDot) : null,
    dotUnread: num(raw.dot_unread, num(raw.unread, 0)),
    hermesReports: typeof raw.hermes_reports === 'boolean' ? raw.hermes_reports : null,
    latest: latest ? { title: str(latest.title), severity: severity(latest.severity), at: seconds(latest.at) ?? 0 } : null,
    path: typeof raw.path === 'string' && raw.path ? raw.path : null
  }
}

/** Only the web: a sender's link never opens another app's scheme. */
function parseLink(raw: unknown): FeedLink | null {
  if (!isRow(raw) || typeof raw.url !== 'string') return null
  try {
    const url = new URL(raw.url)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  } catch {
    return null
  }
  return { url: raw.url, title: str(raw.title).trim() || raw.url }
}

export function parseReport(raw: unknown): FeedReport | null {
  if (!isRow(raw) || !isReportId(raw.id) || typeof raw.feed !== 'string' || typeof raw.title !== 'string') return null
  return {
    id: raw.id,
    feed: raw.feed,
    feedName: str(raw.feed_name),
    at: seconds(raw.at) ?? 0,
    title: raw.title,
    body: str(raw.body),
    severity: severity(raw.severity),
    links: (Array.isArray(raw.links) ? raw.links : []).map(parseLink).filter((link): link is FeedLink => link !== null),
    read: raw.read === true,
    byHermes: raw.by === 'hermes'
  }
}

/** The line the host ends a report of Hermes' own with, for an app that doesn't know `by`. */
const HERMES_SIGNED = '*Filed by Hermes*'
const HERMES_FOOTER = `\n\n${HERMES_SIGNED}`

/** A report's text as it's drawn: without that line, since the app says who filed it in its own words. */
export function shownBody(report: FeedReport): string {
  if (!report.byHermes) return report.body
  if (report.body === HERMES_SIGNED) return ''
  return report.body.endsWith(HERMES_FOOTER) ? report.body.slice(0, -HERMES_FOOTER.length) : report.body
}

export function parseListener(raw: unknown): FeedListener {
  const row = isRow(raw) ? raw : {}
  const bind = row.bind === 'local' || row.bind === 'network' ? row.bind : 'auto'
  const state = row.state === 'listening' || row.state === 'taken' ? row.state : 'off'
  return { enabled: row.enabled === true, port: num(row.port, 8650), bind, host: str(row.host) || '127.0.0.1', state }
}

/** `GET /feeds`: the profile's feeds and the host's listener. Null for an answer that isn't the plugin's. */
export function parseFeeds(response: unknown): { feeds: FeedSummary[]; listener: FeedListener } | null {
  if (!isRow(response) || response.ok === false || !Array.isArray(response.feeds)) return null
  return { feeds: response.feeds.map(parseFeed).filter((feed): feed is FeedSummary => feed !== null), listener: parseListener(response.listener) }
}

/** `GET /feeds/reports`: a page, newest first, and the cursor for the next. */
export function parseReports(response: unknown): { reports: FeedReport[]; next: string | null } | null {
  if (!isRow(response) || response.ok === false || !Array.isArray(response.reports)) return null
  return { reports: response.reports.map(parseReport).filter((report): report is FeedReport => report !== null), next: typeof response.next === 'string' && response.next ? response.next : null }
}

/** The one feed in a create, change or rotate answer. */
export const parseFeedAnswer = (response: unknown): FeedSummary | null => (isRow(response) ? parseFeed(response.feed) : null)
export const parseReportAnswer = (response: unknown): FeedReport | null => (isRow(response) ? parseReport(response.report) : null)

export interface ReportQuery {
  feed?: string | null
  unread?: boolean
  severity?: FeedSeverity | null
  /** Every feed's but a muted one's, as All unread reads them. */
  unmuted?: boolean
  before?: string | null
  limit?: number
}

/** `/feeds`, or a route under it, as `profile`; `query` for the reports list. */
export function feedsPath(profile: string | null | undefined, parts: readonly string[] = [], query?: ReportQuery): string {
  let path = FEEDS_PATH
  for (const part of parts) path += `/${encodeURIComponent(part)}`
  const asked = new URLSearchParams()
  if (query) {
    asked.set('limit', String(query.limit ?? 50))
    if (query.feed) asked.set('feed', query.feed)
    if (query.unread) asked.set('unread', 'true')
    if (query.severity) asked.set('severity', query.severity)
    if (query.unmuted) asked.set('unmuted', 'true')
    if (query.before) asked.set('before', query.before)
  }
  if (profile && profile !== 'default') asked.set('profile', profile)
  const text = asked.toString()
  return text ? `${path}?${text}` : path
}

// --- The stores ---------------------------------------------------------------------

/** One profile's feeds: on this dashboard (`host` null) or another combined one. */
export interface FeedStore {
  host: string | null
  profile: string
  /** The profile's, the bot's or the dashboard's name; none for the profile in use. */
  label?: string
}

export interface FeedRow {
  key: string
  store: FeedStore
  feed: FeedSummary
}

export interface ReportRow {
  key: string
  store: FeedStore
  report: FeedReport
}

/** One store's answer in the feeds poll: its feeds, feeds not served there, or why it failed. */
export type FeedsRead = { feeds: FeedSummary[]; listener: FeedListener } | { unserved: true } | { error: string }

/** What `useFeeds` answers (components/Feeds.tsx). Here, where the node typecheck can read the signature. */
export interface FeedsHandle {
  /** Whether any store in reach keeps feeds: this dashboard's plugin or another combined one's reports `feeds`. */
  offered: boolean
  rows: FeedRow[]
  listeners: Record<string, FeedListener>
  /** Every store has answered once. */
  loaded: boolean
  loading: boolean
  /** Set when no store could be read. */
  failure: string | null
  /** All unread: every feed's but a muted one's. */
  unread: number
  /** The rail's Inbox badge: the unread each feed's own setting lets it count, a muted one's left out. */
  badge: number
  reload: () => void
  replace: (store: FeedStore, feed: FeedSummary) => void
  remove: (store: FeedStore, id: string) => void
  /** Every store read, this dashboard's first: where New Feed can keep one. */
  stores: FeedStore[]
}

/** The signature of `useFeeds` in components/Feeds.tsx; a test types its call against the hook through it (issue 1832). */
export type UseFeeds = (connected: boolean, own: readonly FeedStore[], ownServed: boolean | null, farHosts: readonly string[]) => FeedsHandle

/**
 * How many minute ticks the feeds poll leaves a store alone after `failures` failed or unserved reads in a row: 1, 3,
 * 7, 15, then 31 (about half an hour), so a store that's down isn't read every minute for good.
 * A Refresh or a change reads it at once (issue 1813).
 */
export const feedsBackoffTicks = (failures: number): number => Math.min(2 ** Math.max(failures, 0) - 1, 31)

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/**
 * The reads after a poll. A store that answers the same keeps its read, one that fails keeps its last feeds, one not
 * read this time (null) keeps what it had; and when nothing changed, `current` itself comes back, so an unchanged poll
 * draws nothing (issue 1813).
 */
export function polledReads(current: Readonly<Record<string, FeedsRead>>, answers: readonly (readonly [string, FeedsRead | null])[]): Record<string, FeedsRead> {
  const next: Record<string, FeedsRead> = {}
  let changed = false
  for (const [key, read] of answers) {
    const last = current[key]
    const kept = read === null ? last : last && (sameJson(last, read) || ('error' in read && 'feeds' in last)) ? last : read
    if (kept === undefined) continue
    next[key] = kept
    if (kept !== last) changed = true
  }
  return changed || Object.keys(next).length !== Object.keys(current).length ? next : (current as Record<string, FeedsRead>)
}

/** `next`, or `current` when it names the same stores the same way, so a poll that found the same hosts draws nothing. */
export const sameFeedStores = (current: readonly FeedStore[], next: readonly FeedStore[]): boolean =>
  current.length === next.length && current.every((store, i) => sameJson(store, next[i]))

export const feedStoreKey = (store: FeedStore) => `${store.host ?? ''}\u0000${store.profile.toLowerCase()}`
export const feedRowKey = (store: FeedStore, id: string) => `${feedStoreKey(store)}\u0000${id}`

/** Every store's feeds as rows, a store listed twice read once. */
export function feedRows(stores: readonly { store: FeedStore; feeds: readonly FeedSummary[] }[]): FeedRow[] {
  const rows: FeedRow[] = []
  const seen = new Set<string>()
  for (const { store, feeds } of stores) {
    for (const feed of feeds) {
      const key = feedRowKey(store, feed.id)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ key, store, feed })
    }
  }
  return rows
}

/** What All unread counts: every feed's unread but a muted one's. */
export const feedsUnread = (rows: readonly FeedRow[]) => rows.reduce((sum, row) => sum + (row.feed.muted ? 0 : row.feed.unread), 0)

/** What the rail's Inbox badge counts: the unread each feed's own setting lets it, a muted one's left out. */
export const feedsBadge = (rows: readonly FeedRow[]) => rows.reduce((sum, row) => sum + (row.feed.muted ? 0 : row.feed.dotUnread), 0)

/** The list's order, as the phone's: pinned, then the rest, then muted; within each, unread first, then by name. */
export function orderedFeeds(rows: readonly FeedRow[]): FeedRow[] {
  const rank = (row: FeedRow) => (row.feed.muted ? 2 : row.feed.pinned ? 0 : 1)
  return [...rows].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b)
    if (a.feed.unread > 0 !== b.feed.unread > 0) return a.feed.unread > 0 ? -1 : 1
    return a.feed.name.localeCompare(b.feed.name, undefined, { numeric: true, sensitivity: 'base' }) || a.key.localeCompare(b.key)
  })
}

/** Feeds that share a folder (their group name), listed together. */
export interface FeedFolder {
  /** One folder for every casing of a name. */
  key: string
  /** As the first of its feeds the stores listed spells it (folderSpellings), so unread counts never change it. */
  name: string
  /** Its feeds, in the list's order: none pinned or muted. */
  rows: FeedRow[]
}

export const folderKey = (name: string) => name.trim().toLowerCase()

/** Each folder's name, by its key, as the first feed the stores listed spells it: steady while unread counts move. */
export function folderSpellings(rows: readonly FeedRow[]): Map<string, string> {
  const seen = new Map<string, string>()
  for (const row of rows) {
    const name = row.feed.group.trim()
    if (name && !seen.has(folderKey(name))) seen.set(folderKey(name), name)
  }
  return seen
}

/**
 * The feeds list's parts, as on the phone (FeedsListModel.sections): pinned feeds on top, wherever their folder,
 * each folder of the rest, then the feeds in none. A folder is the feeds sharing a group name, any casing, on any
 * store the Inbox reads. Muted feeds stay out: they have a section of their own.
 */
export function feedSections(rows: readonly FeedRow[]): { pinned: FeedRow[]; folders: FeedFolder[]; loose: FeedRow[] } {
  const active = orderedFeeds(rows).filter(row => !row.feed.muted)
  const pinned = active.filter(row => row.feed.pinned)
  const spelled = folderSpellings(rows)
  const folders = new Map<string, FeedFolder>()
  const loose: FeedRow[] = []
  for (const row of active) {
    if (row.feed.pinned) continue
    const name = row.feed.group.trim()
    if (!name) {
      loose.push(row)
      continue
    }
    const key = folderKey(name)
    const folder = folders.get(key)
    if (folder) folder.rows.push(row)
    else folders.set(key, { key, name: spelled.get(key) ?? name, rows: [row] })
  }
  const sorted = [...folders.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
  return { pinned, folders: sorted, loose }
}

/** Every folder name in use, for a feed's settings to offer. */
export function folderNames(rows: readonly FeedRow[]): string[] {
  return [...folderSpellings(rows).values()].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
}

/** The feeds search: a feed's name, its group and its host's name. */
export function matchingFeeds(rows: readonly FeedRow[], query: string): FeedRow[] {
  const words = query.trim().toLowerCase()
  if (!words) return [...rows]
  return rows.filter(row => [row.feed.name, row.feed.group, row.store.label ?? ''].some(value => value.toLowerCase().includes(words)))
}

/** Reports of several stores as one list, newest first. */
export function mergedReports(pages: readonly { store: FeedStore; reports: readonly FeedReport[] }[]): ReportRow[] {
  const rows: ReportRow[] = []
  const seen = new Set<string>()
  for (const { store, reports } of pages) {
    for (const report of reports) {
      const key = feedRowKey(store, report.id)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({ key, store, report })
    }
  }
  return rows.sort((a, b) => b.report.at - a.report.at || a.key.localeCompare(b.key))
}

/** One store's answer when the list is read again: its first page, or a read that failed. */
export type ReportsAnswer =
  | { store: FeedStore; reports: readonly FeedReport[]; next: string | null }
  | { store: FeedStore; failed: true }

/**
 * The list read again: each store that answered takes its first page and cursor, and one whose read failed
 * keeps the rows and cursor it had (desktop#1692), as the feeds list keeps a store it can't read. A store the
 * list no longer reads goes.
 */
export function rereadReports(
  current: readonly ReportRow[],
  cursors: ReadonlyMap<string, string>,
  answers: readonly ReportsAnswer[],
  // A kept row the list no longer shows, such as a feed muted since in All unread (hermes-conduit#4455).
  dropsKept: (row: ReportRow) => boolean = () => false
): { rows: ReportRow[]; cursors: Map<string, string> } {
  const pages: { store: FeedStore; reports: readonly FeedReport[] }[] = []
  const next = new Map<string, string>()
  for (const answer of answers) {
    const key = feedStoreKey(answer.store)
    if ('failed' in answer) {
      const had = current.filter(row => feedStoreKey(row.store) === key)
      const keptRows = had.filter(row => !dropsKept(row))
      pages.push({ store: answer.store, reports: keptRows.map(row => row.report) })
      // Its next page stays even when its kept rows all went: Load More reads only reports the list shows, so its
      // other feeds' older ones still come, and a page with none clears it (hermes-conduit#4650's review).
      const kept = cursors.get(key)
      if (kept) next.set(key, kept)
    } else {
      pages.push({ store: answer.store, reports: answer.reports })
      if (answer.next) next.set(key, answer.next)
    }
  }
  return { rows: mergedReports(pages), cursors: next }
}

/**
 * Mark All as Read's marks that went through, on the rows shown: each store's reports up to the newest it marked, a
 * feed's page that feed's only. A read right after that fails keeps them read (hermes-conduit#4455).
 */
export function markedReports(rows: readonly ReportRow[], marks: readonly { store: FeedStore; upTo: number }[], feed: string | null): ReportRow[] {
  return rows.map(row => {
    const key = feedStoreKey(row.store)
    const marked = marks.some(mark => feedStoreKey(mark.store) === key && row.report.at <= mark.upTo) && (feed === null || row.report.feed === feed)
    return marked && !row.report.read ? { ...row, report: { ...row.report, read: true } } : row
  })
}

/** Which read a report list's rows answer: its scope and filters. A failed store keeps its rows only for the same one. */
export const reportsReadKey = (scope: string, unread: boolean, severity: FeedSeverity | null) => `${scope}\u0000${unread ? 1 : 0}\u0000${severity ?? ''}`

/**
 * After a read: the failed page when nothing is left to show, else the list, with a line saying why some store's
 * rows didn't update (desktop#1692). A line, not a dialog: the list reads again on every new report.
 */
export function reportsReadOutcome(shown: number, failure: string | null): { phase: 'loaded' | { failed: string }; stale: string | null } {
  if (failure && shown === 0) return { phase: { failed: failure }, stale: null }
  return { phase: 'loaded', stale: failure }
}

/**
 * What a list read a page at a time per store shows, newest first: a store
 * with more pages (a cursor) hides nothing older than its oldest report
 * read, so another store's older ones wait for that store's next page.
 */
export function shownReports(rows: readonly ReportRow[], cursors: ReadonlyMap<string, string>): ReportRow[] {
  const floor = pagingFloor(rows, cursors)
  return floor === null ? [...rows] : rows.filter(row => row.report.at >= floor)
}

/** The oldest report read of each store with more pages: the newest of those, or null when none has more. */
export function pagingFloor(rows: readonly ReportRow[], cursors: ReadonlyMap<string, string>): number | null {
  let floor: number | null = null
  for (const key of cursors.keys()) {
    let oldest: number | null = null
    for (const row of rows) if (feedStoreKey(row.store) === key && (oldest === null || row.report.at < oldest)) oldest = row.report.at
    if (oldest !== null && (floor === null || oldest > floor)) floor = oldest
  }
  return floor
}

/** The stores whose next page comes next: those whose oldest report read is the floor. */
export function storesToPage(rows: readonly ReportRow[], cursors: ReadonlyMap<string, string>): string[] {
  const floor = pagingFloor(rows, cursors)
  if (floor === null) return [...cursors.keys()]
  return [...cursors.keys()].filter(key => {
    const ats = rows.filter(row => feedStoreKey(row.store) === key).map(row => row.report.at)
    return ats.length === 0 || Math.min(...ats) === floor
  })
}

/** A link a report's body may open: the web only, as its links. */
export function reportLinkOpens(href: string | null | undefined): boolean {
  return /^https?:\/\//i.test(href ?? '')
}

// --- Sending reports ------------------------------------------------------------------

const hostOf = (url: string | null | undefined) => {
  try {
    return url ? new URL(url).hostname.replace(/^\[|\]$/g, '') : null
  } catch {
    return null
  }
}

/** The address a sender posts to: the dashboard's host at the listener's port, or this host only when it listens on loopback. */
export function feedAddress(path: string, listener: FeedListener, dashboardUrl: string | null | undefined): string {
  const hostOnly = listener.host === '127.0.0.1' || listener.host === 'localhost'
  const host = hostOnly ? '127.0.0.1' : listener.host === '0.0.0.0' ? (hostOf(dashboardUrl) ?? '127.0.0.1') : listener.host
  const shown = host.includes(':') ? `[${host}]` : host
  return `http://${shown}:${listener.port}${path}`
}

/** A line to paste in a terminal or a script that posts one report. */
export const feedCurl = (address: string, token: string) =>
  `curl -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" -d '{"title": "Hello from my script", "severity": "info"}' ${address}`

/** A report's body as one plain line for its row: the Markdown's marks dropped, its lines run together, what's in code as written. */
export const plainPreview = (body: string) =>
  outsideCode(
    body
      .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
      .replace(/\s+/g, ' ')
      .trim(),
    prose => prose.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*+|~~|(?<!\w)_+|_+(?!\w)/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim()

/** A token shown in a list: its last four characters. */
export const maskedToken = (token: string) => '•'.repeat(12) + token.slice(-4)

/** Ask Hermes's draft about a report, as the phone's feedReportPrompt; `intro` is the translated first line, `severityTitle` the severity's name, `filedBy` who filed it when that's Hermes. */
export function reportPrompt(report: FeedReport, intro: string, severityTitle: string, filedBy = ''): string {
  const lines = [intro, '', `${report.title} (${severityTitle})`]
  if (filedBy) lines.push(filedBy)
  const body = shownBody(report).trim()
  if (body) lines.push('', body.slice(0, 4000))
  for (const link of report.links) lines.push(link.title === link.url ? link.url : `${link.title}: ${link.url}`)
  lines.push('')
  return lines.join('\n')
}
