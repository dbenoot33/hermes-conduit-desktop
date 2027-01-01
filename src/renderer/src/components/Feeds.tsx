/**
 * Inbox feeds (hermes-conduit: Inbox feeds), after the phone's V2FeedsViews:
 * the feeds the person's own scripts and services post reports to, read
 * from every store in reach (this dashboard's profiles and bots, then every
 * other combined dashboard's), so a feed of the same name on two hosts stays
 * two feeds, each named with its host. A report opens on its own and only
 * then counts as read; Mark All as Read marks what the list showed, never a
 * report filed since.
 */
import { useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { formatDate, locale, t } from '@shared/i18n'
import { dashboardHttp } from '../gateway'
import { ask, tell, useFrontDialog } from '../state/dialogs'
import {
  INBOX_DOTS,
  PUSHES,
  SEVERITIES,
  feedAddress,
  feedCurl,
  feedRowKey,
  feedRows,
  feedStoreKey,
  feedsBackoffTicks,
  feedsBadge,
  feedsPath,
  feedsUnread,
  folderNames,
  maskedToken,
  mergedReports,
  rereadReports,
  markedReports,
  reportsReadKey,
  reportsReadOutcome,
  parseFeedAnswer,
  parseReportAnswer,
  parseFeeds,
  parseListener,
  parseReports,
  plainPreview,
  polledReads,
  reportLinkOpens,
  reportPrompt,
  sameFeedStores,
  shownBody,
  shownReports,
  storesToPage,
  type FeedBind,
  type FeedInboxDot,
  type FeedListener,
  type FeedPush,
  type FeedReport,
  type FeedRow,
  type FeedSeverity,
  type FeedStore,
  type FeedSummary,
  type FeedsHandle,
  type FeedsRead,
  type UseFeeds,
  type ReportRow,
  type ReportsAnswer
} from '../state/feeds'
import { hostName } from '../state/hostNames'
import { relativeTime } from '../state/pulseLook'
import { reportSpoken, stopReadingOf, useReadAloud } from '../state/readAloud'
import { farProfiles } from './LivePages'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { PageLoading } from './PageLoading'
import { ReadProblem, ReportReadButton, ReportVoice } from './ReportReadButton'
import { Select, inSelectMenu } from './Select'

const FEEDS_POLL_MS = 60_000

const code = (error: unknown): number | undefined => {
  const value = (error as { code?: unknown } | null)?.code
  return typeof value === 'number' ? value : undefined
}

/** The host's words for a refusal, else the error's. */
export function feedFailure(error: unknown): string {
  const detail = (error as { detail?: unknown; body?: unknown } | null)?.detail
  if (typeof detail === 'string' && detail) return detail
  return error instanceof Error && error.message ? error.message : String(error)
}

const http = (store: FeedStore) => dashboardHttp(store.host)

export const severityTitle = (severity: FeedSeverity) => (severity === 'critical' ? t('Critical') : severity === 'warning' ? t('Warning') : t('Info'))
const pushTitle = (push: FeedPush) => (push === 'off' ? t('Off') : push === 'badge' ? t('Badge only') : push === 'notify' ? t('Notify') : t('Time-sensitive'))
const inboxDotTitle = (dot: FeedInboxDot) => (dot === 'all' ? t('All reports') : dot === 'warning' ? t('Warning and critical') : dot === 'critical' ? t('Critical only') : t('Never'))
const days = (count: number) => new Intl.NumberFormat(locale(), { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(count)

// --- The feeds of every store -----------------------------------------------------------

export type { FeedsHandle } from '../state/feeds'

type Read = FeedsRead

/**
 * Reads every store's feeds, again each minute and after a change, for the
 * rail's badge and the Inbox. A store that can't be read keeps its rows.
 */
export const useFeeds: UseFeeds = (connected, own, ownServed, farHosts) => {
  const [reads, setReads] = useState<Record<string, Read>>({})
  const [farStores, setFarStores] = useState<FeedStore[]>([])
  const [loading, setLoading] = useState(false)
  const [reloads, setReloads] = useState(0)
  const run = useRef(0)
  // The next read is the minute's poll (not a Refresh or a change), and a poll came due while the window was hidden.
  const polled = useRef(false)
  const missed = useRef(false)
  // Stores that keep failing: how many in a row, and how many polls they sit out (issue 1813).
  const failing = useRef(new Map<string, { failures: number; skip: number }>())
  const ownStores = useMemo(() => (ownServed ? [...own] : []), [own, ownServed])
  const ownKey = ownStores.map(store => `${feedStoreKey(store)}\u0000${store.label ?? ''}`).join('\n')
  const farKey = farHosts.join('\n')
  const offered = ownServed === true || farHosts.length > 0

  useEffect(() => {
    if (!connected || !offered) return
    // A hidden window reads nothing; it catches up once when it's shown, if a poll came due meanwhile (issue 1813).
    const poll = () => {
      polled.current = true
      setReloads(count => count + 1)
    }
    const timer = window.setInterval(() => {
      if (document.hidden) missed.current = true
      else poll()
    }, FEEDS_POLL_MS)
    const onVisible = () => {
      if (document.hidden || !missed.current) return
      missed.current = false
      poll()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [connected, offered])

  useEffect(() => {
    if (!connected || !offered) {
      // A read still out belongs to the connection gone: its answers land nowhere.
      run.current++
      polled.current = false
      missed.current = false
      failing.current.clear()
      setReads({})
      setFarStores([])
      setLoading(false)
      return
    }
    const mine = ++run.current
    const poll = polled.current
    polled.current = false
    // A poll reads in the background: Refresh stays as it was, and an unchanged poll draws nothing.
    if (!poll) setLoading(true)
    void (async () => {
      const far: FeedStore[] = []
      for (const url of farKey ? farKey.split('\n') : []) {
        const name = hostName(url)
        for (const profile of await farProfiles(url)) far.push({ host: url, profile, label: profile === 'default' ? name : `${name} · ${profile}` })
      }
      if (mine !== run.current) return
      const keys = new Set([...ownStores, ...far].map(feedStoreKey))
      for (const key of [...failing.current.keys()]) if (!keys.has(key)) failing.current.delete(key)
      const answers = await Promise.all(
        [...ownStores, ...far].map(async (store): Promise<[string, Read | null]> => {
          const key = feedStoreKey(store)
          const sitting = failing.current.get(key)
          if (poll && sitting && sitting.skip > 0) return [key, null]
          try {
            return [key, parseFeeds(await http(store)('GET', feedsPath(store.profile))) ?? { error: t('Update the CollaborativeIA plugin') }]
          } catch (error) {
            return [key, code(error) === 404 ? { unserved: true } : { error: feedFailure(error) }]
          }
        })
      )
      // A read overtaken by a newer one (a Refresh during a poll) counts for nothing, its backoff included.
      if (mine !== run.current) return
      for (const [key, read] of answers) {
        const sitting = failing.current.get(key)
        if (read === null) {
          if (sitting) sitting.skip--
        } else if ('feeds' in read) failing.current.delete(key)
        else {
          const failures = (sitting?.failures ?? 0) + 1
          failing.current.set(key, { failures, skip: feedsBackoffTicks(failures) })
        }
      }
      setFarStores(current => (sameFeedStores(current, far) ? current : far))
      setReads(current => polledReads(current, answers))
      setLoading(false)
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, offered, ownKey, farKey, reloads])

  const stores = useMemo(() => [...ownStores, ...farStores], [ownStores, farStores])
  const rows = useMemo(
    () =>
      feedRows(
        stores.flatMap(store => {
          const read = reads[feedStoreKey(store)]
          return read && 'feeds' in read ? [{ store, feeds: read.feeds }] : []
        })
      ),
    [stores, reads]
  )
  const listeners = useMemo(() => {
    const found: Record<string, FeedListener> = {}
    for (const [key, read] of Object.entries(reads)) if ('feeds' in read) found[key] = read.listener
    return found
  }, [reads])
  const answered = stores.length > 0 && stores.every(store => reads[feedStoreKey(store)])
  const anyRead = Object.values(reads).some(read => 'feeds' in read)
  const failure = !anyRead ? (Object.values(reads).find((read): read is { error: string } => 'error' in read)?.error ?? null) : null

  const change = useCallback((store: FeedStore, edit: (feeds: FeedSummary[]) => FeedSummary[]) => {
    const key = feedStoreKey(store)
    setReads(current => {
      const read = current[key]
      return read && 'feeds' in read ? { ...current, [key]: { ...read, feeds: edit(read.feeds) } } : current
    })
  }, [])
  const replace = useCallback(
    (store: FeedStore, feed: FeedSummary) => change(store, feeds => (feeds.some(f => f.id === feed.id) ? feeds.map(f => (f.id === feed.id ? feed : f)) : [...feeds, feed])),
    [change]
  )
  const remove = useCallback((store: FeedStore, id: string) => change(store, feeds => feeds.filter(f => f.id !== id)), [change])
  const reload = useCallback(() => setReloads(count => count + 1), [])

  return {
    offered,
    rows,
    listeners,
    loaded: answered,
    loading,
    failure,
    unread: feedsUnread(rows),
    badge: feedsBadge(rows),
    reload,
    replace,
    remove,
    stores
  }
}

// --- A feed's reports -----------------------------------------------------------------

export type FeedScope = { kind: 'all' } | { kind: 'feed'; row: FeedRow }

interface ReportsProps {
  feeds: FeedsHandle
  scope: FeedScope
  /** The dashboard's address, for a feed's address on this one. */
  onAsk: (store: FeedStore, text: string) => void
  onSettings: (row: FeedRow) => void
}

/**
 * A feed's reports, or every feed's unread (All unread), newest first; a
 * feed's own list pages back with Load More. A report opens beside the list
 * and is marked read then.
 */
export function FeedReports({ feeds, scope, onAsk, onSettings }: ReportsProps) {
  // What's been read, newest first across the stores, and each store's next page (a store missing has no more).
  const [loaded, setReports] = useState<ReportRow[]>([])
  const [cursors, setCursors] = useState<ReadonlyMap<string, string>>(new Map())
  const [phase, setPhase] = useState<'loading' | 'loaded' | { failed: string }>('loading')
  // Why the rows shown didn't all update: a store whose last read failed keeps the reports it had (#1692). A line
  // over the list, not a dialog, since the list reads again on every new report while that store stays down.
  const [stale, setStale] = useState<string | null>(null)
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [severity, setSeverity] = useState<FeedSeverity | null>(null)
  // The report open beside the list: kept on its own, so a list read again without it (read now, so out of All unread) leaves it open.
  const [opened, setOpened] = useState<ReportRow | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)
  const run = useRef(0)
  // The rows and cursors as last rendered, for a read that answers later.
  const loadedNow = useRef(loaded)
  loadedNow.current = loaded
  const cursorsNow = useRef(cursors)
  cursorsNow.current = cursors
  const feedsNow = useRef(feeds.rows)
  feedsNow.current = feeds.rows
  const feedRow = scope.kind === 'feed' ? scope.row : null
  const all = !feedRow
  const unread = all || unreadOnly

  // The stores this list reads: the feed's own, or each store with an unread feed that isn't muted, and one whose
  // reports are still shown, so reading its last unread one neither reads the list again nor stops its next page.
  const sources = useMemo(() => {
    if (feedRow) return [feedRow.store]
    const found = new Map<string, FeedStore>()
    for (const row of feeds.rows) if (!row.feed.muted && row.feed.unread > 0) found.set(feedStoreKey(row.store), row.store)
    for (const row of loaded) if (!found.has(feedStoreKey(row.store))) found.set(feedStoreKey(row.store), row.store)
    return [...found.values()]
  }, [feedRow, feeds.rows, loaded])
  const sourcesKey = sources.map(feedStoreKey).join('\n')
  // A new report in any of the feeds it reads reads the list again; marking one read doesn't.
  // Like the phone, compare each feed's latest report, not their global maximum:
  // a faster dashboard's clock must not hide new reports from a slower one.
  const newest = useMemo(
    () => JSON.stringify(
      feeds.rows
        .filter(row => row.feed.latest && (feedRow ? row.key === feedRow.key : !row.feed.muted))
        .map(row => [row.key, row.feed.latest!.at] as const)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    ),
    [feeds.rows, feedRow]
  )
  const scopeKey = feedRow ? feedRow.key : 'all'

  const reports = useMemo(() => shownReports(loaded, cursors), [loaded, cursors])
  // One page from a store: the feed's, or (All unread) every feed's unread but a muted one's, which the host leaves out.
  const readPage = useCallback(
    async (store: FeedStore, before: string | null) => {
      const page = parseReports(await http(store)('GET', feedsPath(store.profile, ['reports'], { feed: feedRow?.feed.id, unread, severity, unmuted: !feedRow, before })))
      if (!page) throw new Error(t('Update the CollaborativeIA plugin'))
      return page
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeKey, unread, severity]
  )

  // Which read the rows on screen answer (the scope and its filters): a store whose read fails keeps its rows only
  // for the same read, never another filter's.
  const shownFor = useRef('')
  const load = useCallback(async () => {
    const mine = ++run.current
    const query = reportsReadKey(scopeKey, unread, severity)
    setPhase(current => (current === 'loaded' ? current : 'loading'))
    let failure: string | null = null
    const answers: ReportsAnswer[] = await Promise.all(
      sources.map(async (store): Promise<ReportsAnswer> => {
        try {
          const page = await readPage(store, null)
          return { store, reports: page.reports, next: page.next }
        } catch (error) {
          failure ??= feedFailure(error)
          return { store, failed: true }
        }
      })
    )
    if (mine !== run.current) return
    const same = shownFor.current === query
    shownFor.current = query
    // Read from the latest rows and cursors (a page Load More added meanwhile included), set together.
    // All unread drops a kept row whose feed is muted since.
    const mutedNow = (row: ReportRow) => all && feedsNow.current.some(f => feedStoreKey(f.store) === feedStoreKey(row.store) && f.feed.id === row.report.feed && f.feed.muted)
    const next = rereadReports(same ? loadedNow.current : [], same ? cursorsNow.current : new Map(), answers, mutedNow)
    setReports(next.rows)
    setCursors(next.cursors)
    const outcome = reportsReadOutcome(next.rows.length, failure)
    setPhase(outcome.phase)
    setStale(outcome.stale)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourcesKey, readPage])
  // The read for what's shown now, for a tap whose requests answer after a filter changed.
  const loadNow = useRef(load)
  loadNow.current = load

  useEffect(() => {
    shownFor.current = ''
    setStale(null)
    setOpened(null)
    setReports([])
    setCursors(new Map())
    setPhase('loading')
  }, [scopeKey])
  useEffect(() => {
    void load()
  }, [load, newest])

  // The next page of each store whose oldest report read is the list's floor; a failed page keeps its cursor for another try.
  const loadMore = async () => {
    if (cursors.size === 0 || loadingMore) return
    const mine = run.current
    setLoadingMore(true)
    try {
      for (const key of storesToPage(loaded, cursors)) {
        const store = sources.find(source => feedStoreKey(source) === key)
        const before = cursors.get(key)
        if (!store || !before) continue
        const page = await readPage(store, before)
        if (mine !== run.current) return
        // Written through to the refs too, so a read again answering before the next render keeps this page.
        setReports(current => {
          const merged = mergedReports([...current.map(row => ({ store: row.store, reports: [row.report] })), { store, reports: page.reports }])
          loadedNow.current = merged
          return merged
        })
        setCursors(current => {
          const changed = new Map(current)
          if (page.next) changed.set(key, page.next)
          else changed.delete(key)
          cursorsNow.current = changed
          return changed
        })
      }
    } catch (error) {
      if (mine === run.current) void tell(feedFailure(error))
    } finally {
      setLoadingMore(false)
    }
  }

  const setRead = useCallback(
    async (row: ReportRow, read: boolean) => {
      const flip = (to: boolean) => {
        setReports(current => current.map(r => (r.key === row.key ? { ...r, report: { ...r.report, read: to } } : r)))
        setOpened(current => (current?.key === row.key ? { ...current, report: { ...current.report, read: to } } : current))
      }
      flip(read)
      try {
        await http(row.store)('POST', feedsPath(row.store.profile, ['reports', 'mark']), { ids: [row.report.id], read })
      } catch {
        flip(!read)
        void tell(t("Couldn't update the read state."))
      }
      feeds.reload()
    },
    [feeds]
  )

  const open = (row: ReportRow) => {
    setOpened(row)
    if (!row.report.read) void setRead(row, true)
  }

  // Marks read what the list shows, up to its newest report in each store: one filed since stays unread, and All unread leaves muted feeds be.
  const markAllRead = async () => {
    // The read the marks were sent from: a read since (another filter, or back to this one) may show other rows.
    const sentOn = run.current
    let failed = false
    const stores = new Map<string, { store: FeedStore; upTo: number }>()
    for (const row of reports) {
      const key = feedStoreKey(row.store)
      const was = stores.get(key)
      if (!was || row.report.at > was.upTo) stores.set(key, { store: row.store, upTo: row.report.at })
    }
    const marked: { store: FeedStore; upTo: number }[] = []
    for (const { store, upTo } of stores.values()) {
      try {
        await http(store)('POST', feedsPath(store.profile, ['reports', 'read-all']), feedRow ? { feed: feedRow.feed.id, up_to: upTo } : { up_to: upTo, unmuted: true })
        marked.push({ store, upTo })
      } catch {
        failed = true
      }
    }
    // On the rows shown first, through the ref too: a store whose read fails next keeps them read.
    if (sentOn === run.current) {
      setReports(current => {
        const next = markedReports(current, marked, feedRow?.feed.id ?? null)
        loadedNow.current = next
        return next
      })
    }
    if (failed) void tell(t("Couldn't update the read state."))
    feeds.reload()
    // The read for the filters shown now: one changed while the marks went has its own read under way.
    void loadNow.current()
  }

  const now = new Date()
  const filtered = severity !== null || unreadOnly
  const title = feedRow ? (feeds.rows.find(row => row.key === feedRow.key)?.feed.name ?? feedRow.feed.name) : t('All unread')

  if (opened) {
    return <FeedReportView row={opened} now={now} onBack={() => setOpened(null)} onAsk={onAsk} onRead={read => void setRead(opened, read)} />
  }
  return (
    <section className="feed-reports">
      <div className="feed-reports-head">
        <h2>{title}</h2>
        {feedRow?.store.label ? <span className="meta">{feedRow.store.label}</span> : null}
        <span className="spacer" />
        {feedRow ? (
          <label className="toggle feed-unread-only">
            <input type="checkbox" role="switch" checked={unreadOnly} onChange={event => setUnreadOnly(event.target.checked)} />
            {t('Unread Only')}
          </label>
        ) : null}
        <Select value={severity ?? ''} onChange={value => setSeverity(value ? (value as FeedSeverity) : null)} aria-label={t('Severity')} title={t('Severity')}>
          <option value="">{t('Every Severity')}</option>
          {SEVERITIES.map(value => (
            <option key={value} value={value}>
              {severityTitle(value)}
            </option>
          ))}
        </Select>
        <button className="secondary" disabled={!reports.some(row => !row.report.read)} onClick={() => void markAllRead()}>
          {t('Mark All as Read')}
        </button>
        {feedRow ? (
          <button className="round" aria-label={t('Settings')} title={t('Settings')} onClick={() => onSettings(feedRow)}>
            <Icon name="settings" />
          </button>
        ) : null}
      </div>
      {phase === 'loading' && reports.length === 0 ? (
        <PageLoading />
      ) : typeof phase === 'object' && reports.length === 0 ? (
        <div className="empty">
          <p>{t("Reports couldn't load")}</p>
          <p className="meta">{phase.failed}</p>
          <button className="secondary" onClick={() => void load()}>
            {t('Try Again')}
          </button>
        </div>
      ) : reports.length === 0 ? (
        <div className="empty">
          <p>{all || filtered ? t('All caught up') : t('No reports yet')}</p>
          {!all && !filtered ? <p className="meta">{t('Reports your scripts and services post to this feed show here. Its address and token are in Settings.')}</p> : null}
        </div>
      ) : (
        <>
        {stale ? (
          <p className="meta feed-reports-stale" role="status">
            {stale}{' '}
            <button className="link" onClick={() => void load()}>
              {t('Try Again')}
            </button>
          </p>
        ) : null}
        <ul className="inbox-list" role="list">
          {reports.map(row => (
            <li key={row.key} className={row.report.read ? 'inbox-row feed-report-row' : 'inbox-row feed-report-row unread'}>
              <button className="inbox-row-main" onClick={() => open(row)}>
                <span className="inbox-dot" aria-hidden="true" />
                <span className="inbox-row-body">
                  <span className="inbox-row-top">
                    {row.report.severity !== 'info' ? <SeverityMark severity={row.report.severity} /> : null}
                    <span className="inbox-row-title">{row.report.title}</span>
                    <span className="inbox-row-time">{relativeTime(new Date(row.report.at * 1000), now)}</span>
                  </span>
                  {all ? <span className="inbox-row-preview feed-report-feed">{[row.report.feedName, row.store.label].filter(Boolean).join(' · ')}</span> : null}
                  {row.report.byHermes ? <span className="inbox-row-preview feed-report-feed">{filedBy(row.report)}</span> : null}
                  {preview(row.report)}
                </span>
              </button>
              <button
                className="staged-remove inbox-read-toggle"
                aria-label={row.report.read ? t('Mark as Unread') : t('Mark as Read')}
                title={row.report.read ? t('Mark as Unread') : t('Mark as Read')}
                onClick={() => void setRead(row, !row.report.read)}
              >
                {row.report.read ? <span className="inbox-unread-glyph" aria-hidden="true" /> : <Icon name="check" />}
              </button>
            </li>
          ))}
        </ul>
        </>
      )}
      {cursors.size > 0 && reports.length > 0 ? (
        <button className="secondary feed-more" disabled={loadingMore} onClick={() => void loadMore()}>
          {t('Load More')}
        </button>
      ) : null}
    </section>
  )
}

/** "Filed by Hermes" for a report Hermes filed itself; nothing for a script's. */
const filedBy = (report: FeedReport) => (report.byHermes ? t('Filed by Hermes') : '')

/** The start of a report's text in its row, as one plain line. */
function preview(report: FeedReport) {
  const body = shownBody(report)
  return body ? <span className="inbox-row-preview">{plainPreview(body)}</span> : null
}

function SeverityMark({ severity }: { severity: FeedSeverity }) {
  return <span className={`feed-severity ${severity}`}>{severityTitle(severity)}</span>
}

/** A click, or a middle click, on a body link that isn't on the web goes nowhere. */
function guardLink(event: ReactMouseEvent) {
  const link = (event.target as HTMLElement).closest('a')
  if (link && !reportLinkOpens(link.getAttribute('href'))) {
    event.preventDefault()
    event.stopPropagation()
  }
}

/** One report as its sender wrote it: Markdown body, its links, Ask Hermes about it. */
function FeedReportView({ row, now, onBack, onAsk, onRead }: { row: ReportRow; now: Date; onBack: () => void; onAsk: (store: FeedStore, text: string) => void; onRead: (read: boolean) => void }) {
  const { report } = row
  const [copied, setCopied] = useState(false)
  const intro = t('About this report from my {name} feed:', { name: report.feedName })
  const body = shownBody(report)
  // A script's words, not a bot's: in the voice of the profile in use, whichever store or dashboard keeps the report.
  const voice = useContext(ReportVoice)
  const key = `feed:${row.key}`
  const read = useReadAloud(key, () => reportSpoken(report.title, body), voice === null ? row.store.profile : voice)
  // The list it goes back to has no Stop.
  useEffect(() => () => stopReadingOf(key), [key])
  const plain = [report.title, filedBy(report), body.trim(), ...report.links.map(link => link.url)].filter(Boolean).join('\n\n')
  return (
    <section className="feed-report">
      <div className="feed-reports-head">
        <button className="round" aria-label={t('Back')} title={t('Back')} onClick={onBack}>
          <Icon name="back" />
        </button>
        <span className="meta">{[report.feedName, row.store.label, filedBy(report)].filter(Boolean).join(' · ')}</span>
        <span className="spacer" />
        <ReportReadButton read={read} className="round" />
        <button className="secondary" onClick={() => onRead(!report.read)}>
          {report.read ? t('Mark as Unread') : t('Mark as Read')}
        </button>
        <button className="secondary" onClick={() => void navigator.clipboard.writeText(plain).then(() => setCopied(true), () => undefined)}>
          {copied ? t('Copied') : t('Copy')}
        </button>
        <button className="primary" onClick={() => onAsk(row.store, reportPrompt(report, intro, severityTitle(report.severity), filedBy(report)))}>
          {t('Ask Hermes')}
        </button>
      </div>
      <ReadProblem problem={read.problem} />
      <h2 className="feed-report-title">
        {report.severity !== 'info' ? <SeverityMark severity={report.severity} /> : null}
        {report.title}
      </h2>
      <div className="meta" title={formatDate(report.at * 1000, { dateStyle: 'medium', timeStyle: 'short' })}>
        {relativeTime(new Date(report.at * 1000), now)}
      </div>
      {body.trim() ? (
        // Only the web, as the report's links: a sender's Markdown link never opens another app.
        <div className="feed-report-body" onClickCapture={guardLink} onAuxClickCapture={guardLink}>
          <Markdown text={body} sent />
        </div>
      ) : null}
      {report.links.length ? (
        <ul className="feed-report-links">
          {report.links.map(link => (
            <li key={link.url}>
              <a href={link.url} target="_blank" rel="noreferrer">
                <Icon name="link" />
                {link.title}
              </a>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/**
 * A report opened from somewhere other than the Inbox (a Pulse card about it, plugin 0.260.0), over the page, from
 * its own store: read on open, marked read then, as in the Inbox.
 */
export function FeedReportSheet({ store, reportId, onAsk, onClose }: { store: FeedStore; reportId: string; onAsk: (store: FeedStore, text: string) => void; onClose: () => void }) {
  const [row, setRow] = useState<ReportRow | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const frontDialog = useFrontDialog()
  useEscape(onClose, !!frontDialog)
  const storeKey = feedStoreKey(store)
  useEffect(() => {
    let live = true
    setRow(null)
    setFailure(null)
    void (async () => {
      try {
        const report = parseReportAnswer(await http(store)('GET', feedsPath(store.profile, ['reports', reportId])))
        if (!report) throw new Error(t('Update the CollaborativeIA plugin'))
        if (!live) return
        setRow({ key: feedRowKey(store, report.id), store, report })
        if (!report.read) {
          await http(store)('POST', feedsPath(store.profile, ['reports', 'mark']), { ids: [report.id], read: true })
          if (live) setRow(current => (current ? { ...current, report: { ...current.report, read: true } } : current))
        }
      } catch (error) {
        if (live) setFailure(feedFailure(error))
      }
    })()
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeKey, reportId])
  const setRead = async (read: boolean) => {
    if (!row) return
    const was = row.report.read
    setRow({ ...row, report: { ...row.report, read } })
    try {
      await http(store)('POST', feedsPath(store.profile, ['reports', 'mark']), { ids: [row.report.id], read })
    } catch {
      setRow(current => (current ? { ...current, report: { ...current.report, read: was } } : current))
      void tell(t("Couldn't update the read state."))
    }
  }
  return (
    <div className="shortcuts-backdrop" onClick={() => !frontDialog && onClose()}>
      <div className="shortcuts-sheet link-sheet feed-report-sheet" role="dialog" aria-modal="true" aria-label={row?.report.title ?? t('Open Report')} onClick={e => e.stopPropagation()}>
        {row ? (
          <FeedReportView row={row} now={new Date()} onBack={onClose} onAsk={(at, text) => { onClose(); onAsk(at, text) }} onRead={read => void setRead(read)} />
        ) : failure ? (
          <div className="empty">
            <p>{failure}</p>
            <button className="secondary" onClick={onClose}>
              {t('Close')}
            </button>
          </div>
        ) : (
          <PageLoading />
        )}
      </div>
    </div>
  )
}

// --- New feed and a feed's settings ----------------------------------------------------

/** Esc closes a sheet, unless a dialog or a menu is up over it. */
function useEscape(close: () => void, blocked: boolean) {
  const ref = useRef(close)
  ref.current = close
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !blocked && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        ref.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [blocked])
}

/** New Feed: its name, how it notifies and, with more than one store in reach, which profile keeps it; its settings open next. */
export function NewFeedSheet({ feeds, onCreated, onClose }: { feeds: FeedsHandle; onCreated: (row: FeedRow) => void; onClose: () => void }) {
  const [name, setName] = useState('')
  const [push, setPush] = useState<FeedPush>('badge')
  const [storeKey, setStoreKey] = useState(feeds.stores[0] ? feedStoreKey(feeds.stores[0]) : '')
  const [saving, setSaving] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const frontDialog = useFrontDialog()
  useEscape(onClose, saving || !!frontDialog)
  const store = feeds.stores.find(s => feedStoreKey(s) === storeKey) ?? feeds.stores[0] ?? null
  const create = async () => {
    const trimmed = name.trim()
    if (!trimmed || !store || saving) return
    setSaving(true)
    setFailure(null)
    try {
      const feed = parseFeedAnswer(await http(store)('POST', feedsPath(store.profile), { name: trimmed, push }))
      if (!feed) throw new Error(t('Update the CollaborativeIA plugin'))
      feeds.replace(store, feed)
      feeds.reload()
      onCreated({ key: feedRowKey(store, feed.id), store, feed })
    } catch (error) {
      setFailure(feedFailure(error))
      setSaving(false)
    }
  }
  return (
    <div className="shortcuts-backdrop" onClick={() => !saving && !frontDialog && onClose()}>
      <div className="shortcuts-sheet link-sheet feed-settings-sheet" role="dialog" aria-modal="true" aria-label={t('New Feed')} onClick={e => e.stopPropagation()}>
        <header>
          <button type="button" className="link" disabled={saving} onClick={onClose}>
            {t('Cancel')}
          </button>
          <h2>{t('New Feed')}</h2>
          <button type="button" className="link" disabled={saving || !name.trim() || !store} onClick={() => void create()}>
            {t('Create')}
          </button>
        </header>
        <form
          className="feed-settings"
          onSubmit={event => {
            event.preventDefault()
            void create()
          }}
        >
          <label className="field">
            {t('Name')}
            <input value={name} maxLength={80} autoFocus onChange={e => setName(e.target.value)} />
          </label>
          <p className="meta">{t('For example Backups, Home Assistant or Server checks.')}</p>
          <label className="field">
            {t('Notifications')}
            <Select value={push} onChange={value => setPush(value as FeedPush)}>
              {PUSHES.map(value => (
                <option key={value} value={value}>
                  {pushTitle(value)}
                </option>
              ))}
            </Select>
          </label>
          <p className="meta">{t('A critical report notifies on Badge only too.')}</p>
          {feeds.stores.length > 1 ? (
            <>
              <label className="field">
                {t('Keep in')}
                <Select value={storeKey} onChange={setStoreKey}>
                  {feeds.stores.map(option => (
                    <option key={feedStoreKey(option)} value={feedStoreKey(option)}>
                      {option.label ?? option.profile}
                    </option>
                  ))}
                </Select>
              </label>
              <p className="meta">{t("Hermes in that profile can read this feed's reports.")}</p>
            </>
          ) : null}
          {failure ? <p className="error">{failure}</p> : null}
        </form>
      </div>
    </div>
  )
}

/** Name, group, pinned, muted, push level, how long reports stay; the address, token and test command; the host's listener. */
export function FeedSettingsSheet({ feeds, row, dashboardUrl, onClose }: { feeds: FeedsHandle; row: FeedRow; dashboardUrl: string | null; onClose: () => void }) {
  const feed = feeds.rows.find(r => r.key === row.key)?.feed ?? row.feed
  const listener = feeds.listeners[feedStoreKey(row.store)] ?? null
  const [name, setName] = useState(feed.name)
  const [group, setGroup] = useState(feed.group)
  const [keepDays, setKeepDays] = useState(String(feed.keepDays))
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [rotating, setRotating] = useState(false)
  const frontDialog = useFrontDialog()
  const done = useRef<HTMLButtonElement>(null)
  const address = feed.path && listener ? feedAddress(feed.path, listener, row.store.host ?? dashboardUrl) : null

  useEffect(() => {
    done.current?.focus()
  }, [])
  // As the host has it now: Hermes may have been let file, or stopped, in a chat since the last read.
  useEffect(() => {
    feeds.reload()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // A change the host took (here, from the phone, or a read after a save) shows in the fields.
  useEffect(() => setName(feed.name), [feed.name])
  useEffect(() => setGroup(feed.group), [feed.group])
  useEffect(() => setKeepDays(String(feed.keepDays)), [feed.keepDays])
  /** Whether the host took it; a refusal shows here. */
  const save = async (changes: Record<string, unknown>) => {
    setFailure(null)
    try {
      const updated = parseFeedAnswer(await http(row.store)('PATCH', feedsPath(row.store.profile, [feed.id]), changes))
      if (updated) feeds.replace(row.store, updated)
      return true
    } catch (error) {
      setFailure(feedFailure(error))
      return false
    } finally {
      // Refused or unanswered, the host may still have taken it; taken, a read from before it must not undo it here.
      feeds.reload()
    }
  }
  const saveText = async () => {
    const changes: Record<string, unknown> = {}
    if (name.trim() && name.trim() !== feed.name) changes.name = name.trim()
    if (group.trim() !== feed.group) changes.group = group.trim()
    const keep = Number(keepDays)
    if (Number.isInteger(keep) && keep >= 1 && keep <= 365 && keep !== feed.keepDays) changes.keep_days = keep
    return Object.keys(changes).length ? save(changes) : true
  }
  // A refused change stays open with its reason, so the edit isn't lost unseen; closing again leaves it.
  const refusedOnClose = useRef(false)
  // An edit since the refusal is tried again on close.
  useEffect(() => {
    refusedOnClose.current = false
  }, [name, group, keepDays])
  const close = async () => {
    if (refusedOnClose.current || (await saveText())) return onClose()
    refusedOnClose.current = true
  }
  useEscape(() => void close(), !!frontDialog)

  const copy = (what: string, text: string) => void navigator.clipboard.writeText(text).then(() => setCopied(what), () => undefined)
  const rotate = async (keepOld: boolean) => {
    setRotating(false)
    setFailure(null)
    try {
      const updated = parseFeedAnswer(await http(row.store)('POST', feedsPath(row.store.profile, [feed.id, 'rotate']), { keep_old: keepOld }))
      if (updated) feeds.replace(row.store, updated)
    } catch (error) {
      setFailure(feedFailure(error))
    }
  }
  const remove = async () => {
    if (!(await ask(`${t('Delete this feed?')}\n\n${t('Its reports are deleted too. Senders are told the feed is gone.')}`, { confirm: t('Delete'), destructive: true }))) return
    setFailure(null)
    try {
      await http(row.store)('DELETE', feedsPath(row.store.profile, [feed.id]))
    } catch (error) {
      if (code(error) !== 404 && code(error) !== 410) return setFailure(feedFailure(error))
    }
    feeds.remove(row.store, feed.id)
    feeds.reload()
    onClose()
  }
  const saveListener = async (changes: { enabled?: boolean; bind?: FeedBind }) => {
    setSaving(true)
    setFailure(null)
    try {
      parseListener(await http(row.store)('PUT', feedsPath(row.store.profile, ['listener']), changes))
      feeds.reload()
    } catch (error) {
      setFailure(feedFailure(error))
    } finally {
      setSaving(false)
    }
  }
  const oldUntil = feed.oldTokenUntil && feed.oldTokenUntil * 1000 > Date.now() ? feed.oldTokenUntil : null

  return (
    <div className="shortcuts-backdrop" onClick={() => !frontDialog && void close()}>
      <div className="shortcuts-sheet link-sheet feed-settings-sheet" role="dialog" aria-modal="true" aria-label={feed.name} onClick={e => e.stopPropagation()}>
        <header>
          <h2>{feed.name}</h2>
          <span className="spacer" />
          <button ref={done} type="button" className="link" onClick={() => void close()}>
            {t('Done')}
          </button>
        </header>
        <div className="feed-settings">
          <label className="field">
            {t('Name')}
            <input value={name} maxLength={80} onChange={e => setName(e.target.value)} onBlur={() => void saveText()} />
          </label>
          <label className="field">
            {t('Folder')}
            <input
              value={group}
              maxLength={40}
              placeholder={t('None')}
              list="feed-folders"
              onChange={e => setGroup(e.target.value)}
              onBlur={() => void saveText()}
            />
            {/* The folders in use on any store the Inbox reads, offered as it's typed in. */}
            <datalist id="feed-folders">
              {folderNames(feeds.rows).map(folder => (
                <option key={folder} value={folder} />
              ))}
            </datalist>
          </label>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={feed.pinned} onChange={e => void save({ pinned: e.target.checked })} />
            {t('Pinned')}
          </label>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={feed.muted} onChange={e => void save({ muted: e.target.checked })} />
            {t('Muted')}
          </label>
          <p className="meta">{t('A muted feed sends no notifications and stays out of All unread.')}</p>
          {/* Only where the feed's plugin keeps the choice. */}
          {feed.inboxDot ? (
            <>
              <label className="field">
                {t('Inbox badge')}
                <Select value={feed.inboxDot} onChange={value => void save({ inbox_dot: value })}>
                  {INBOX_DOTS.map(dot => (
                    <option key={dot} value={dot}>
                      {inboxDotTitle(dot)}
                    </option>
                  ))}
                </Select>
              </label>
              <p className="meta">{t("Which unread reports the badge on Inbox counts. The feed's own count and its notifications don't change.")}</p>
            </>
          ) : null}
          <label className="field">
            {t('Notifications')}
            <Select value={feed.push} onChange={value => void save({ push: value })}>
              {PUSHES.map(push => (
                <option key={push} value={push}>
                  {pushTitle(push)}
                </option>
              ))}
            </Select>
          </label>
          <p className="meta">{t('A critical report notifies on Badge only too.')}</p>
          <label className="field">
            {t('Keep reports')}
            <span className="feed-keep">
              <input type="number" min={1} max={365} value={keepDays} onChange={e => setKeepDays(e.target.value)} onBlur={() => void saveText()} />
              <span className="meta">{days(Number(keepDays) || feed.keepDays)}</span>
            </span>
          </label>
          {/* Only where the feed's plugin can file Hermes' own reports. */}
          {feed.hermesReports !== null ? (
            <>
              <label className="toggle">
                <input type="checkbox" role="switch" checked={feed.hermesReports} onChange={e => void save({ hermes_reports: e.target.checked })} />
                {t('Let Hermes file reports')}
              </label>
              <p className="meta">{t('Hermes can add its own reports to this feed without asking each time, from chats and scheduled jobs. Turn this off to stop it.')}</p>
            </>
          ) : null}

          <h3>{t('Sending reports')}</h3>
          {address ? (
            <>
              <CopyRow title={t('Address')} shown={address} copied={copied === 'address'} onCopy={() => copy('address', address)} />
              <CopyRow title={t('Token')} shown={maskedToken(feed.token)} copied={copied === 'token'} onCopy={() => copy('token', feed.token)} />
              <button className="secondary" onClick={() => copy('curl', feedCurl(address, feed.token))}>
                <Icon name="terminal" />
                {copied === 'curl' ? t('Copied') : t('Copy a Test Command')}
              </button>
            </>
          ) : (
            <p className="meta">{t("The host isn't listening for reports. Turn it on below.")}</p>
          )}
          {oldUntil ? <p className="meta">{t('The old token works until {time}.', { time: formatDate(oldUntil * 1000, { timeStyle: 'short' }) })}</p> : null}
          <p className="meta">{t('Post JSON with a title, and optionally a body in Markdown, a severity (info, warning or critical) and links, with the token as a Bearer token.')}</p>

          {listener ? (
            <>
              <h3>{t('Listener')}</h3>
              <label className="toggle">
                <input type="checkbox" role="switch" checked={listener.enabled} disabled={saving} onChange={e => void saveListener({ enabled: e.target.checked })} />
                {t('Take reports')}
              </label>
              <div className="feed-status">
                <span>{t('Status')}</span>
                <span className={listener.state === 'taken' ? 'feed-taken' : 'meta'}>
                  {listener.state === 'listening'
                    ? t('Listening on port {port}', { port: String(listener.port) })
                    : listener.state === 'taken'
                      ? t('Port {port} is in use', { port: String(listener.port) })
                      : t('Off')}
                </span>
              </div>
              <label className="field">
                {t('Reachable from')}
                <Select value={listener.bind} disabled={saving} onChange={value => void saveListener({ bind: value as FeedBind })}>
                  <option value="auto">{t('Like the dashboard')}</option>
                  <option value="local">{t('This host only')}</option>
                  <option value="network">{t('The network')}</option>
                </Select>
              </label>
              <p className="meta">{t("One listener on the Hermes host takes every feed's reports. Only the host's owner can change it.")}</p>
            </>
          ) : null}

          {rotating ? (
            <div className="feed-rotate">
              <p>{t('Make a new token?')}</p>
              <p className="meta">{t('Senders using the old token are refused once it stops working.')}</p>
              <div className="feed-settings-actions">
                <button className="secondary" onClick={() => setRotating(false)}>
                  {t('Cancel')}
                </button>
                <button className="secondary" onClick={() => void rotate(true)}>
                  {t('Keep the Old One for a Day')}
                </button>
                <button className="secondary danger" onClick={() => void rotate(false)}>
                  {t('Replace Now')}
                </button>
              </div>
            </div>
          ) : null}
          <div className="feed-settings-actions">
            <button className="secondary" disabled={rotating} onClick={() => setRotating(true)}>
              {t('New Token…')}
            </button>
            <button className="secondary danger" onClick={() => void remove()}>
              {t('Delete Feed…')}
            </button>
          </div>
          {failure ? <p className="error">{failure}</p> : null}
        </div>
      </div>
    </div>
  )
}

function CopyRow({ title, shown, copied, onCopy }: { title: string; shown: string; copied: boolean; onCopy: () => void }) {
  return (
    <button className="feed-copy-row" title={t('Copies it')} aria-label={`${title}: ${t('Copies it')}`} onClick={onCopy}>
      <span className="meta">{title}</span>
      <code>{shown}</code>
      <span className="meta">{copied ? t('Copied') : t('Copy')}</span>
    </button>
  )
}
