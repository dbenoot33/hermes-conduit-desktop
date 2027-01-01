/**
 * The Inbox: Hermes' scheduled-job deliveries and, where a plugin keeps them,
 * Inbox feeds (hermes-conduit: Inbox feeds), after the phone's V2InboxPage and
 * V2FeedsMailbox. With feeds it's a mailbox: All unread, Scheduled jobs and
 * each feed down the side (pinned first, then each folder, muted last, searched past eight),
 * the one picked beside it.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { formatDate, t } from '@shared/i18n'
import { ask } from '../state/dialogs'
import { inboxDays, type InboxItem } from '../state/inbox'
import { inboxPreview } from '../state/inboxPreview'
import { useFittedMenu } from '../state/menuFit'
import { feedRowKey, feedSections, folderKey, matchingFeeds, orderedFeeds, type FeedFolder, type FeedRow, type FeedStore } from '../state/feeds'
import { FeedReports, FeedSettingsSheet, NewFeedSheet, type FeedScope, type FeedsHandle } from './Feeds'
import { Icon } from './icons'
import { PageLoading } from './PageLoading'

/** Past this many feeds the side gets a search, as on the phone. */
const FEED_SEARCH_FROM = 9

interface InboxProps {
  connected: boolean
  available: boolean
  unsupported: boolean
  loaded: boolean
  loadError: string | null
  items: InboxItem[]
  /** A run's profile, named on its row while the list reads several (All profiles, hermes-conduit issue 4615). */
  profileLabel?: (profile: string) => string
  refreshing: boolean
  onRefresh: () => void
  onOpenItem: (item: InboxItem) => void
  onToggleRead: (item: InboxItem) => void
  /**
   * Called as the question opens, for the list it's asked over; what it returns deletes the finished run's
   * conversation, true once Hermes has.
   */
  deleting: (item: InboxItem) => () => Promise<boolean>
  feeds: FeedsHandle
  /** This dashboard's address, for a feed's address. */
  dashboardUrl: string | null
  /** Ask Hermes about a report, in the profile (and on the dashboard) that keeps it. */
  onAskFeed: (store: FeedStore, text: string) => void
}

type Picked = { kind: 'all' } | { kind: 'jobs' } | { kind: 'feed'; key: string }

export function Inbox({
  connected,
  available,
  unsupported,
  loaded,
  loadError,
  items,
  profileLabel,
  refreshing,
  onRefresh,
  onOpenItem,
  onToggleRead,
  deleting,
  feeds,
  dashboardUrl,
  onAskFeed
}: InboxProps) {
  const [now, setNow] = useState(() => Date.now())
  const [picked, setPicked] = useState<Picked | null>(null)
  const [query, setQuery] = useState('')
  const [settings, setSettings] = useState<FeedRow | null>(null)
  const [creating, setCreating] = useState(false)
  // The folders opened in the side list, closed to begin with.
  const [openFolders, setOpenFolders] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  // A run's menu (its ⋯ or a right-click). Leaving the page takes the delete question with it (state/dialogs.ts).
  const [menu, setMenu] = useState<{ item: InboxItem; x: number; y: number } | null>(null)
  const menuFit = useFittedMenu(menu)
  const runs = useRef<HTMLDivElement>(null)
  const left = useRef(new AbortController())
  useEffect(() => {
    const page = new AbortController()
    left.current = page
    return () => page.abort()
  }, [])
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', close)
    }
  }, [menu])
  // The list as it is now: a newer report can come in while the question is open.
  const latest = useRef(items)
  useEffect(() => void (latest.current = items), [items])
  const remove = async (item: InboxItem) => {
    const erase = deleting(item)
    const sure = await ask(
      `${t('Delete this report?')}\n\n${item.jobName}\n\n${t('This permanently deletes the conversation from this run, with any replies in it. The scheduled job and its other reports stay.')}`,
      { confirm: t('Delete Report'), destructive: true, signal: left.current.signal }
    )
    if (!sure) return
    const at = latest.current.findIndex(other => other.sessionId === item.sessionId)
    if (!(await erase())) return
    // Its row goes with the keyboard in it: the next run's has it, or Refresh's place in the page's head.
    requestAnimationFrame(() => {
      if (left.current.signal.aborted || (document.activeElement && document.activeElement !== document.body)) return
      const rows = runs.current?.querySelectorAll<HTMLElement>('.inbox-row-main')
      const next = rows?.[Math.min(at, rows.length - 1)] ?? document.querySelector<HTMLElement>('.inbox-section .pulse-head button:last-of-type')
      next?.focus()
    })
  }

  const ordered = useMemo(() => orderedFeeds(matchingFeeds(feeds.rows, query)), [feeds.rows, query])
  const mailbox = feeds.offered
  // Nothing picked yet: All unread once there are feeds, else the scheduled jobs.
  const shown: Picked =
    picked && (picked.kind !== 'feed' || feeds.rows.some(row => row.key === picked.key)) && (picked.kind !== 'jobs' || available)
      ? picked
      : feeds.rows.length > 0 || !available
        ? { kind: 'all' }
        : { kind: 'jobs' }
  const scope: FeedScope | null =
    shown.kind === 'all' ? { kind: 'all' } : shown.kind === 'feed' ? { kind: 'feed', row: feeds.rows.find(row => row.key === shown.key)! } : null
  const jobsUnread = items.filter(item => item.unread).length
  // Pinned feeds, each folder, then the feeds in none; a search lists feeds flat, so needs none of it.
  const parts = useMemo(() => (query ? null : feedSections(feeds.rows)), [feeds.rows, query])
  // The feed shown opens its folder (picked, made in one, or moved into one), so the side list always marks it.
  const shownRow = shown.kind === 'feed' ? feeds.rows.find(row => row.key === shown.key) : undefined
  const shownFolder = shownRow && !shownRow.feed.pinned && !shownRow.feed.muted ? folderKey(shownRow.feed.group) : ''
  useEffect(() => {
    if (shownFolder) setOpenFolders(was => (was.has(shownFolder) ? was : new Set([...was, shownFolder])))
  }, [shownFolder, shownRow?.key])
  const refresh = () => {
    if (available) onRefresh()
    feeds.reload()
  }

  const run = (item: InboxItem) => (
    <li
      key={item.sessionId}
      className={item.unread ? 'inbox-row unread' : 'inbox-row'}
      onContextMenu={event => {
        event.preventDefault()
        setMenu({ item, x: event.clientX, y: event.clientY })
      }}
    >
      <button className="inbox-row-main" onClick={() => onOpenItem(item)}>
        <span className="inbox-dot" aria-hidden="true" />
        <span className="inbox-row-body">
          <span className="inbox-row-top">
            <span className="inbox-row-title">{item.jobName}</span>
            {profileLabel && item.profile ? <span className="inbox-row-profile">{profileLabel(item.profile)}</span> : null}
            {item.running ? <span className="inbox-running-badge">{t('Running')}</span> : null}
            {item.deliveredAt > 0 ? <span className="inbox-row-time">{formatDate(item.deliveredAt * 1000, { timeStyle: 'short' })}</span> : null}
          </span>
          <span className="inbox-row-preview">{inboxPreview(item.preview) || t('No preview')}</span>
        </span>
      </button>
      <button
        className="staged-remove inbox-read-toggle"
        aria-label={item.unread ? t('Mark as Read') : t('Mark as Unread')}
        title={item.unread ? t('Mark as Read') : t('Mark as Unread')}
        onClick={() => onToggleRead(item)}
      >
        {item.unread ? <Icon name="check" /> : <span className="inbox-unread-glyph" aria-hidden="true" />}
      </button>
      <button
        className="row-more"
        aria-label={`${t('More')}, ${item.jobName}`}
        title={t('More')}
        aria-haspopup="menu"
        onClick={event => {
          event.stopPropagation()
          const box = event.currentTarget.getBoundingClientRect()
          setMenu(was => (was?.item.sessionId === item.sessionId ? null : { item, x: box.right, y: box.bottom }))
        }}
      >
        <Icon name="more" />
      </button>
    </li>
  )

  const jobs = (
    <>
        {!connected && !loaded ? (
          <div className="empty">{t('Connect to Hermes to view your Inbox.')}</div>
        ) : unsupported ? (
          <div className="empty">{t('This Hermes doesn’t have an Inbox.')}</div>
        ) : !available && !loaded && !loadError ? (
          <PageLoading />
        ) : !loaded && loadError ? (
          <div className="empty">
            <p>{loadError}</p>
            <button className="secondary" disabled={refreshing} onClick={onRefresh}>
              {t('Retry')}
            </button>
          </div>
        ) : !loaded ? (
          <PageLoading />
        ) : items.length === 0 ? (
          <div className="empty">
            <p>{t('Inbox is empty.')}</p>
            <p className="meta">{t('Scheduled jobs that deliver to Inbox appear here so you can catch up without cluttering Agent Chat.')}</p>
          </div>
        ) : (
          <div ref={runs}>
            {inboxDays(items, now).map(({ key, day, items: runsOfDay }) => (
              <section key={key} aria-label={day ?? undefined}>
                {day ? <h3 className="inbox-day">{day}</h3> : null}
                <ul className="inbox-list" role="list">
                  {runsOfDay.map(run)}
                </ul>
              </section>
            ))}
            {menu ? (
              <div ref={menuFit.ref} className="host-menu row-menu" role="menu" aria-label={menu.item.jobName} style={menuFit.style}>
                <button role="menuitem" onClick={() => onOpenItem(menu.item)}>
                  {t('Open')}
                </button>
                <button role="menuitem" onClick={() => onToggleRead(menu.item)}>
                  {menu.item.unread ? t('Mark as Read') : t('Mark as Unread')}
                </button>
                {/* Hermes is still writing one that runs. */}
                {menu.item.running ? null : (
                  <button role="menuitem" className="danger" disabled={!connected} onClick={() => void remove(menu.item)}>
                    {t('Delete Report')}
                  </button>
                )}
              </div>
            ) : null}
          </div>
        )}
    </>
  )

  const head = (
    <div className="pulse-head">
      <h1>{t('Inbox')}</h1>
      <span className="spacer" />
      {mailbox ? (
        <button className="round" aria-label={t('New Feed')} title={t('New Feed')} disabled={!connected || feeds.stores.length === 0} onClick={() => setCreating(true)}>
          <Icon name="plus" />
        </button>
      ) : null}
      <button className="round" aria-label={t('Refresh')} title={t('Refresh')} disabled={!connected || refreshing || feeds.loading} onClick={refresh}>
        <Icon name="refresh" />
      </button>
    </div>
  )

  if (!mailbox) {
    return (
      <main aria-label={t('Inbox')} className="needs inbox-section">
        <div className="needs-inner">
          {head}
          {jobs}
        </div>
      </main>
    )
  }

  const active = ordered.filter(row => !row.feed.muted)
  const muted = ordered.filter(row => row.feed.muted)
  const toggleFolder = (key: string) =>
    setOpenFolders(was => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  const folderItem = (folder: FeedFolder) => {
    const open = openFolders.has(folder.key)
    const unread = folder.rows.reduce((sum, row) => sum + row.feed.unread, 0)
    return (
      <li key={`folder:${folder.key}`}>
        <button className={open ? 'inbox-box inbox-folder open' : 'inbox-box inbox-folder'} aria-expanded={open} onClick={() => toggleFolder(folder.key)}>
          <Icon name="chevron" className="inbox-folder-chevron" />
          <Icon name="folder" className="inbox-box-icon" />
          <span className="inbox-box-name">
            <span>{folder.name}</span>
          </span>
          <FeedCount count={unread} critical={folder.rows.some(row => row.feed.criticalUnread > 0)} />
        </button>
        {open ? (
          <ul role="list" className="inbox-folder-feeds">
            {folder.rows.map(feedButton)}
          </ul>
        ) : null}
      </li>
    )
  }
  const feedButton = (row: FeedRow) => (
    <li key={row.key}>
      <button className={shown.kind === 'feed' && shown.key === row.key ? 'inbox-box on' : 'inbox-box'} onClick={() => setPicked({ kind: 'feed', key: row.key })}>
        {row.feed.pinned ? <Icon name="pin" className="inbox-box-icon" /> : <Icon name="envelope" className="inbox-box-icon" />}
        <span className="inbox-box-name">
          <span>{row.feed.name}</span>
          {row.store.label || row.feed.group ? <span className="meta">{[row.feed.group, row.store.label].filter(Boolean).join(' · ')}</span> : null}
        </span>
        <FeedCount count={row.feed.unread} critical={row.feed.criticalUnread > 0 && !row.feed.muted} />
      </button>
    </li>
  )
  return (
    <main aria-label={t('Inbox')} className="needs inbox-section inbox-mailbox-section">
      <div className="needs-inner">
        {head}
        <div className="inbox-panes">
          <nav className="inbox-mailbox" aria-label={t('Inbox')}>
            <ul role="list">
              <li>
                <button className={shown.kind === 'all' ? 'inbox-box on' : 'inbox-box'} onClick={() => setPicked({ kind: 'all' })}>
                  <Icon name="bell" className="inbox-box-icon" />
                  <span className="inbox-box-name">{t('All unread')}</span>
                  <FeedCount count={feeds.unread} critical={feeds.rows.some(row => !row.feed.muted && row.feed.criticalUnread > 0)} />
                </button>
              </li>
              {available ? (
                <li>
                  <button className={shown.kind === 'jobs' ? 'inbox-box on' : 'inbox-box'} onClick={() => setPicked({ kind: 'jobs' })}>
                    <Icon name="clock" className="inbox-box-icon" />
                    <span className="inbox-box-name">{t('Scheduled jobs')}</span>
                    <FeedCount count={jobsUnread} critical={false} />
                  </button>
                </li>
              ) : null}
            </ul>
            <h3>{t('Feeds')}</h3>
            {feeds.rows.length >= FEED_SEARCH_FROM ? (
              <label className="chatlist-search ws-search inbox-feed-search">
                <Icon name="search" />
                <input type="search" value={query} placeholder={t('Search feeds')} aria-label={t('Search feeds')} onChange={event => setQuery(event.target.value)} />
              </label>
            ) : null}
            {feeds.rows.length === 0 ? (
              !feeds.loaded && !feeds.failure ? (
                <PageLoading />
              ) : feeds.failure ? (
                <p className="meta">{feeds.failure}</p>
              ) : (
                <div className="inbox-no-feeds">
                  <p>{t('No feeds yet')}</p>
                  <p className="meta">{t('Give a script or a service a feed and its reports land here, each read on its own.')}</p>
                  <button className="secondary" disabled={!connected || feeds.stores.length === 0} onClick={() => setCreating(true)}>
                    {t('New Feed')}
                  </button>
                </div>
              )
            ) : (
              <ul role="list">{!parts ? active.map(feedButton) : [...parts.pinned.map(feedButton), ...parts.folders.map(folderItem), ...parts.loose.map(feedButton)]}</ul>
            )}
            {muted.length ? (
              <>
                <h3>{t('Muted')}</h3>
                <ul role="list">{muted.map(feedButton)}</ul>
              </>
            ) : null}
            {query && ordered.length === 0 ? <p className="meta">{t('Nothing here matches.')}</p> : null}
          </nav>
          <div className="inbox-pane">
            {scope ? (
              <FeedReports key={scope.kind === 'feed' ? scope.row.key : 'all'} feeds={feeds} scope={scope} onAsk={onAskFeed} onSettings={setSettings} />
            ) : (
              <section className="feed-reports">
                <div className="feed-reports-head">
                  <h2>{t('Scheduled jobs')}</h2>
                </div>
                {jobs}
              </section>
            )}
          </div>
        </div>
      </div>
      {creating ? (
        <NewFeedSheet
          feeds={feeds}
          onClose={() => setCreating(false)}
          onCreated={row => {
            setCreating(false)
            setPicked({ kind: 'feed', key: feedRowKey(row.store, row.feed.id) })
            setSettings(row)
          }}
        />
      ) : null}
      {settings ? <FeedSettingsSheet feeds={feeds} row={settings} dashboardUrl={dashboardUrl} onClose={() => setSettings(null)} /> : null}
    </main>
  )
}

/** A feed's unread count, red when one of them is critical. */
function FeedCount({ count, critical }: { count: number; critical: boolean }) {
  if (count <= 0) return null
  return (
    <span className={critical ? 'inbox-count critical' : 'inbox-count'} aria-label={t('{count} unread', { count })}>
      {count}
    </span>
  )
}
