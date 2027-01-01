import { describe, expect, it, vi } from 'vitest'
import {
  feedAddress,
  feedCurl,
  feedRows,
  feedsBackoffTicks,
  feedsBadge,
  feedsPath,
  feedSections,
  feedsUnread,
  folderNames,
  matchingFeeds,
  maskedToken,
  mergedReports,
  polledReads,
  sameFeedStores,
  orderedFeeds,
  parseFeeds,
  parseReport,
  parseReports,
  plainPreview,
  pulseReportTarget,
  feedStoreKey,
  reportLinkOpens,
  shownBody,
  reportPrompt,
  rereadReports,
  markedReports,
  reportsReadKey,
  reportsReadOutcome,
  shownReports,
  storesToPage,
  type FeedListener,
  type FeedStore,
  type FeedSummary
} from '../src/renderer/src/state/feeds'
import { newChatAfterSwitch, takeNewChatAfterSwitch } from '../src/renderer/src/state/keptHosts'

vi.mock('electron', () => ({}))
const { keptWritable } = await import('../src/main/keptHosts')

const feed = (id: string, name: string, more: Partial<FeedSummary> = {}): FeedSummary => ({
  id,
  name,
  group: '',
  token: 'tok_abcdef1234',
  oldTokenUntil: null,
  pinned: false,
  muted: false,
  push: 'badge',
  keepDays: 30,
  reports: 0,
  unread: 0,
  criticalUnread: 0,
  inboxDot: 'all',
  dotUnread: more.unread ?? 0,
  hermesReports: false,
  latest: null,
  path: '/p/default/feeds/' + id,
  ...more
})

const listener = (more: Partial<FeedListener> = {}): FeedListener => ({ enabled: true, port: 8650, bind: 'auto', host: '0.0.0.0', state: 'listening', ...more })

describe('Inbox feeds as the plugin lists them', () => {
  it('reads feeds and the listener, passing over rows without a well-formed id', () => {
    const read = parseFeeds({
      ok: true,
      feeds: [
        { id: 'f_0123456789ab', name: 'Backups', unread: 2, critical_unread: 1, push: 'notify', latest: { title: 'Nightly', severity: 'critical', at: 1765000000 }, path: '/p/default/feeds/f_0123456789ab' },
        { id: 'nope', name: 'Bad' },
        { id: 'f_ba9876543210', name: 'Lights', push: 'loud' }
      ],
      listener: { enabled: true, port: 8650, bind: 'network', host: '0.0.0.0', state: 'listening' }
    })
    expect(read?.feeds.map(f => f.name)).toEqual(['Backups', 'Lights'])
    expect(read?.feeds[0]).toMatchObject({ unread: 2, criticalUnread: 1, push: 'notify', latest: { title: 'Nightly', severity: 'critical', at: 1765000000 } })
    // An unknown push level reads as the default.
    expect(read?.feeds[1]).toMatchObject({ push: 'badge', path: null, keepDays: 30 })
    expect(read?.listener).toEqual({ enabled: true, port: 8650, bind: 'network', host: '0.0.0.0', state: 'listening' })
    expect(parseFeeds({ ok: false })).toBeNull()
    expect(parseFeeds({ detail: 'Not Found' })).toBeNull()
  })

  it('keeps a report as its sender wrote it, with web links only', () => {
    const report = parseReport({
      id: 'r_0123456789abcdef',
      feed: 'f_0123456789ab',
      feed_name: 'Backups',
      at: 1765000000.5,
      title: 'Nightly failed',
      body: '**disk** full',
      severity: 'warning',
      links: [{ title: 'Logs', url: 'https://example.com/logs' }, { url: 'javascript:alert(1)' }, { url: 'shortcuts://run' }, { url: 'http://nas.local/' }],
      read: false
    })
    expect(report).toMatchObject({ title: 'Nightly failed', body: '**disk** full', severity: 'warning', read: false, feedName: 'Backups' })
    expect(report?.links).toEqual([
      { title: 'Logs', url: 'https://example.com/logs' },
      { title: 'http://nas.local/', url: 'http://nas.local/' }
    ])
    expect(parseReport({ id: 'r_1', feed: 'f_0123456789ab', title: 'x' })).toBeNull()
    expect(parseReports({ reports: [{ id: 'r_0123456789abcdef', feed: 'f', title: 't', severity: 'loud' }], next: '1765.000000:r_0123456789abcdef' })).toMatchObject({
      reports: [{ severity: 'info' }],
      next: '1765.000000:r_0123456789abcdef'
    })
  })

  it('asks the profile that keeps the feed, with the list filters', () => {
    expect(feedsPath('default')).toBe('/api/plugins/conduit_push/feeds')
    expect(feedsPath('furina', ['f_0123456789ab', 'rotate'])).toBe('/api/plugins/conduit_push/feeds/f_0123456789ab/rotate?profile=furina')
    expect(feedsPath(null, ['reports'], { feed: 'f_0123456789ab', unread: true, severity: 'critical', before: '1.5:r_x' })).toBe(
      '/api/plugins/conduit_push/feeds/reports?limit=50&feed=f_0123456789ab&unread=true&severity=critical&before=1.5%3Ar_x'
    )
    // All unread leaves muted feeds out on the host.
    expect(feedsPath(null, ['reports'], { unread: true, unmuted: true })).toBe('/api/plugins/conduit_push/feeds/reports?limit=50&unread=true&unmuted=true')
  })
})

describe('A Pulse card about a report', () => {
  it('names its profile, feed and report from its subject (plugin 0.260.0)', () => {
    expect(pulseReportTarget('feed:work:f_0123456789ab:r_0123456789abcdef')).toEqual({
      profile: 'work',
      feedId: 'f_0123456789ab',
      reportId: 'r_0123456789abcdef'
    })
    for (const other of [undefined, '', 'job:default:3', 'feed::f_0123456789ab:r_0123456789abcdef', 'feed:work:f_0123456789ab:r_x']) {
      expect(pulseReportTarget(other)).toBeNull()
    }
  })
})

describe("A feed's Inbox badge setting", () => {
  const read = (more: Record<string, unknown>) => parseFeeds({ ok: true, feeds: [{ id: 'f_0123456789ab', name: 'Backups', unread: 6, critical_unread: 3, ...more }] })!.feeds[0]

  it('reads each choice and the count the host keeps for it', () => {
    for (const choice of ['all', 'warning', 'critical', 'never']) expect(read({ inbox_dot: choice, dot_unread: 2 })).toMatchObject({ inboxDot: choice, dotUnread: 2, unread: 6 })
  })

  it('shows no choice for an older plugin, whose every unread report counts, nor for one this build has no name for', () => {
    expect(read({})).toMatchObject({ inboxDot: null, dotUnread: 6 })
    expect(read({ inbox_dot: 'weekdays', dot_unread: 1 })).toMatchObject({ inboxDot: null, dotUnread: 1 })
  })
})

describe('Feeds of several stores', () => {
  const here: FeedStore = { host: null, profile: 'default' }
  const far: FeedStore = { host: 'https://nas.example', profile: 'default', label: 'NAS' }

  it('keeps feeds of the same name on two hosts apart', () => {
    const rows = feedRows([
      { store: here, feeds: [feed('f_000000000001', 'Backups', { unread: 2 })] },
      { store: far, feeds: [feed('f_000000000001', 'Backups', { unread: 3 })] },
      { store: here, feeds: [feed('f_000000000001', 'Backups', { unread: 9 })] }
    ])
    expect(rows).toHaveLength(2)
    expect(new Set(rows.map(r => r.key)).size).toBe(2)
    expect(feedsUnread(rows)).toBe(5)
    expect(matchingFeeds(rows, 'nas').map(r => r.store.label)).toEqual(['NAS'])
  })

  it('orders pinned, then the rest, then muted; unread first within each; a muted feed stays out of All unread', () => {
    const rows = feedRows([
      {
        store: here,
        feeds: [
          feed('f_000000000001', 'zeta'),
          feed('f_000000000002', 'Alpha'),
          feed('f_000000000003', 'Beta', { unread: 1 }),
          feed('f_000000000004', 'Pinned', { pinned: true }),
          feed('f_000000000005', 'Quiet', { muted: true, unread: 7, pinned: true })
        ]
      }
    ])
    expect(orderedFeeds(rows).map(r => r.feed.name)).toEqual(['Pinned', 'Beta', 'Alpha', 'zeta', 'Quiet'])
    expect(feedsUnread(rows)).toBe(1)
  })

  it("counts on the badge what each feed's setting lets it, a muted feed's left out, while All unread keeps every report", () => {
    const rows = feedRows([
      {
        store: here,
        feeds: [
          feed('f_000000000001', 'Backups', { unread: 6, dotUnread: 0, inboxDot: 'never' }),
          feed('f_000000000002', 'Server', { unread: 4, dotUnread: 1, inboxDot: 'critical' }),
          feed('f_000000000003', 'Quiet', { unread: 7, dotUnread: 7, muted: true })
        ]
      },
      { store: far, feeds: [feed('f_000000000001', 'Old host', { unread: 2, inboxDot: null })] }
    ])
    expect(feedsBadge(rows)).toBe(3)
    expect(feedsUnread(rows)).toBe(12)
  })

  it('lists feeds sharing a group under one folder, across stores and casings; pinned on top and muted outside', () => {
    const rows = feedRows([
      {
        store: here,
        feeds: [
          feed('f_000000000001', 'Backups', { group: 'Servers', unread: 2 }),
          feed('f_000000000002', 'Weather'),
          feed('f_000000000003', 'Deploys', { group: 'Servers', pinned: true }),
          feed('f_000000000004', 'Noisy', { group: 'Servers', muted: true, unread: 5 })
        ]
      },
      { store: far, feeds: [feed('f_000000000005', 'Backups', { group: ' servers ' }), feed('f_000000000006', 'CI', { group: 'Builds' })] }
    ])
    const parts = feedSections(rows)
    expect(parts.pinned.map(r => r.feed.name)).toEqual(['Deploys'])
    expect(parts.folders.map(f => f.name)).toEqual(['Builds', 'Servers'])
    expect(parts.folders[1].rows.map(r => r.store.label ?? null)).toEqual([null, 'NAS'])
    expect(parts.loose.map(r => r.feed.name)).toEqual(['Weather'])
    expect(folderNames(rows)).toEqual(['Builds', 'Servers'])
  })

  it('keeps a folder’s name steady while unread counts reorder its feeds', () => {
    const spelled = (unreadFirst: number, unreadSecond: number) =>
      feedRows([
        {
          store: here,
          feeds: [
            feed('f_000000000001', 'Backups', { group: 'Servers', unread: unreadFirst }),
            feed('f_000000000002', 'Uptime', { group: 'servers', unread: unreadSecond })
          ]
        }
      ])
    for (const rows of [spelled(0, 3), spelled(3, 0)]) {
      expect(feedSections(rows).folders.map(f => f.name)).toEqual(['Servers'])
      expect(folderNames(rows)).toEqual(['Servers'])
    }
  })

  it('lists several stores’ reports newest first', () => {
    const report = (id: string, at: number) => parseReport({ id, feed: 'f_000000000001', title: id, at })!
    const rows = mergedReports([
      { store: here, reports: [report('r_0000000000000001', 10), report('r_0000000000000003', 30)] },
      { store: far, reports: [report('r_0000000000000002', 20), report('r_0000000000000001', 10)] }
    ])
    expect(rows.map(r => r.report.at)).toEqual([30, 20, 10, 10])
  })

  it('pages each store on its own, showing nothing older than a store with more to read', () => {
    const report = (id: string, at: number) => parseReport({ id, feed: 'f_000000000001', title: id, at })!
    const rows = mergedReports([
      { store: here, reports: [report('r_0000000000000009', 90), report('r_0000000000000005', 50)] },
      { store: far, reports: [report('r_0000000000000008', 80), report('r_0000000000000001', 10)] }
    ])
    // Here has more past 50: far's 10 waits, and here's page comes next.
    const cursors = new Map([[feedStoreKey(here), '50:r_5']])
    expect(shownReports(rows, cursors).map(r => r.report.at)).toEqual([90, 80, 50])
    expect(storesToPage(rows, cursors)).toEqual([feedStoreKey(here)])
    // Both have more: the newer floor (here's 50) bounds the list.
    const both = new Map([...cursors, [feedStoreKey(far), '10:r_1']])
    expect(shownReports(rows, both).map(r => r.report.at)).toEqual([90, 80, 50])
    // None has more: every report shows.
    expect(shownReports(rows, new Map()).map(r => r.report.at)).toEqual([90, 80, 50, 10])
  })

  it('keeps a store’s rows and cursor when its read fails as the list is read again (desktop#1692)', () => {
    const report = (id: string, at: number) => parseReport({ id, feed: 'f_000000000001', title: id, at })!
    const shown = mergedReports([
      { store: here, reports: [report('r_0000000000000009', 90), report('r_0000000000000007', 70)] },
      { store: far, reports: [report('r_0000000000000008', 80)] }
    ])
    const cursors = new Map([[feedStoreKey(here), '70:r_7'], [feedStoreKey(far), '80:r_8']])
    // A new report on here; far's read fails: far's 80 and its cursor stay.
    const again = rereadReports(shown, cursors, [
      { store: here, reports: [report('r_0000000000000011', 110), report('r_0000000000000009', 90), report('r_0000000000000007', 70)], next: '70:r_7' },
      { store: far, failed: true }
    ])
    expect(again.rows.map(r => r.report.at)).toEqual([110, 90, 80, 70])
    expect(again.cursors).toEqual(new Map([[feedStoreKey(here), '70:r_7'], [feedStoreKey(far), '80:r_8']]))
    // Far still pages from where it was: its oldest (80) is the floor, so its page comes next.
    expect(storesToPage(again.rows, again.cursors)).toEqual([feedStoreKey(far)])
    // Read fine: each store takes its answer, a store without a next page has no cursor.
    const fine = rereadReports(shown, cursors, [
      { store: here, reports: [report('r_0000000000000009', 90)], next: null },
      { store: far, reports: [report('r_0000000000000008', 80)], next: null }
    ])
    expect(fine.rows.map(r => r.report.at)).toEqual([90, 80])
    expect(fine.cursors.size).toBe(0)
    // A store the list no longer reads goes; a failed store with nothing shown keeps nothing.
    const gone = rereadReports(shown, cursors, [{ store: far, failed: true }])
    expect(gone.rows.map(r => r.report.at)).toEqual([80])
    expect(gone.cursors).toEqual(new Map([[feedStoreKey(far), '80:r_8']]))
    expect(rereadReports([], new Map(), [{ store: far, failed: true }])).toEqual({ rows: [], cursors: new Map() })
  })

  it('drops a kept row whose feed is muted since, and keeps Mark All as Read’s marks on kept rows (hermes-conduit#4455)', () => {
    const report = (id: string, at: number, feed = 'f_000000000001') => parseReport({ id, feed, title: id, at })!
    const shown = mergedReports([
      { store: far, reports: [report('r_0000000000000008', 80), report('r_0000000000000006', 60, 'f_000000000002')] },
      { store: here, reports: [report('r_0000000000000009', 90)] }
    ])
    const cursors = new Map([[feedStoreKey(far), '60:r_6']])
    const muted = rereadReports(shown, cursors, [{ store: far, failed: true }], row => row.report.feed === 'f_000000000002')
    expect(muted.rows.map(r => r.report.id)).toEqual(['r_0000000000000008'])
    expect(muted.cursors).toEqual(cursors)
    // Every kept row of the store went: its next page stays, as Load More reads only reports the list shows, so its
    // other feeds' older ones still come (hermes-conduit#4650's review). So does a failed store that showed none.
    const allGone = rereadReports(shown, cursors, [{ store: far, failed: true }], row => feedStoreKey(row.store) === feedStoreKey(far))
    expect(allGone.rows.some(r => feedStoreKey(r.store) === feedStoreKey(far))).toBe(false)
    expect(allGone.cursors).toEqual(cursors)
    const nothingShown = rereadReports([], cursors, [{ store: far, failed: true }], () => true)
    expect(nothingShown.cursors).toEqual(cursors)

    const marked = markedReports(shown, [{ store: far, upTo: 70 }], null)
    expect(marked.map(r => [r.report.id, r.report.read])).toEqual([
      ['r_0000000000000009', false],
      ['r_0000000000000008', false],
      ['r_0000000000000006', true]
    ])
    expect(markedReports(shown, [{ store: far, upTo: 100 }], 'f_000000000001').filter(r => r.report.read).map(r => r.report.id)).toEqual(['r_0000000000000008'])
    const after = rereadReports(marked, cursors, [{ store: far, failed: true }])
    expect(after.rows.find(r => r.report.id === 'r_0000000000000006')?.report.read).toBe(true)
  })

  it('keeps a failed store’s rows only for the same read, and says why in a line unless nothing is left (desktop#1692)', () => {
    const key = reportsReadKey('all', true, null)
    expect(reportsReadKey('all', true, null)).toBe(key)
    for (const other of [reportsReadKey('all', true, 'critical'), reportsReadKey('all', false, null), reportsReadKey('feed-1', true, null)]) expect(other).not.toBe(key)
    expect(reportsReadOutcome(3, null)).toEqual({ phase: 'loaded', stale: null })
    expect(reportsReadOutcome(3, 'NAS is offline')).toEqual({ phase: 'loaded', stale: 'NAS is offline' })
    expect(reportsReadOutcome(0, 'NAS is offline')).toEqual({ phase: { failed: 'NAS is offline' }, stale: null })
    expect(reportsReadOutcome(0, null)).toEqual({ phase: 'loaded', stale: null })
  })

  it('opens a report body’s web links only', () => {
    expect(reportLinkOpens('https://nas.local/logs')).toBe(true)
    expect(reportLinkOpens('HTTP://nas.local')).toBe(true)
    for (const href of ['mailto:a@b.c', 'tel:123', 'otherapp://x', 'javascript:alert(1)', '', null]) expect(reportLinkOpens(href)).toBe(false)
  })
})

describe('Sending a report', () => {
  it('names the dashboard’s host when the listener takes the network, and this host only on loopback', () => {
    expect(feedAddress('/p/default/feeds/f_1', listener(), 'https://hermes.example:9119/')).toBe('http://hermes.example:8650/p/default/feeds/f_1')
    expect(feedAddress('/p/default/feeds/f_1', listener({ host: '127.0.0.1' }), 'https://hermes.example')).toBe('http://127.0.0.1:8650/p/default/feeds/f_1')
    expect(feedAddress('/p/default/feeds/f_1', listener({ host: '100.64.0.2', port: 9000 }), null)).toBe('http://100.64.0.2:9000/p/default/feeds/f_1')
    expect(feedAddress('/p/x/feeds/f_1', listener(), 'http://[fd00::1]:9119')).toBe('http://[fd00::1]:8650/p/x/feeds/f_1')
  })

  it('shows a body on its row as one plain line', () => {
    expect(plainPreview('The **disk is full** (98%).\n\n- /srv/my_photos: 412 GB\n- see [the log](https://x.example)\n# Done `ok`')).toBe(
      'The disk is full (98%). /srv/my_photos: 412 GB see the log Done ok'
    )
  })

  it('writes a test command and shows only a token’s end', () => {
    expect(feedCurl('http://h:8650/p/default/feeds/f_1', 'abc')).toBe(
      `curl -H "Authorization: Bearer abc" -H "Content-Type: application/json" -d '{"title": "Hello from my script", "severity": "info"}' http://h:8650/p/default/feeds/f_1`
    )
    expect(maskedToken('tok_abcdef1234')).toBe('••••••••••••1234')
  })

  it('drafts Ask Hermes with the report’s fields', () => {
    const report = parseReport({
      id: 'r_0123456789abcdef',
      feed: 'f_0123456789ab',
      feed_name: 'Backups',
      title: 'Nightly failed',
      body: '  disk full  ',
      severity: 'critical',
      links: [{ url: 'https://example.com/a' }, { title: 'Logs', url: 'https://example.com/logs' }]
    })!
    expect(reportPrompt(report, 'About this report from my Backups feed:', 'Critical')).toBe(
      'About this report from my Backups feed:\n\nNightly failed (Critical)\n\ndisk full\nhttps://example.com/a\nLogs: https://example.com/logs\n'
    )
  })
})

describe('Reports Hermes files itself', () => {
  const read = (more: Record<string, unknown>) => parseReport({ id: 'r_0123456789abcdef', feed: 'f_0123456789ab', feed_name: 'Papers', title: 'Three new', ...more })!

  it('reads the permission only from a plugin that keeps it', () => {
    const one = (more: Record<string, unknown>) => parseFeeds({ ok: true, feeds: [{ id: 'f_0123456789ab', name: 'Papers', ...more }] })!.feeds[0].hermesReports
    expect([one({ hermes_reports: true }), one({ hermes_reports: false }), one({}), one({ hermes_reports: 'yes' })]).toEqual([true, false, null, null])
  })

  it("goes by the host's mark, never by the text, and draws the signature once", () => {
    const signed = '- One\n- Two\n\n*Filed by Hermes*'
    const hers = read({ by: 'hermes', body: signed })
    expect([hers.byHermes, shownBody(hers)]).toEqual([true, '- One\n- Two'])
    expect(shownBody(read({ by: 'hermes', body: '*Filed by Hermes*' }))).toBe('')
    // Only the host's own last line goes, never words of the report's.
    for (const body of ['No signature', 'Status: *Filed by Hermes*', '    code\n\nmore']) expect(shownBody(read({ by: 'hermes', body }))).toBe(body)
    expect(shownBody(read({ by: 'hermes', body: 'Status: *Filed by Hermes*\n\n*Filed by Hermes*' }))).toBe('Status: *Filed by Hermes*')
    // A script that writes the words is still a script, and its text stays as sent.
    for (const by of [undefined, null, 'someone']) {
      const script = read({ by, body: signed })
      expect([script.byHermes, shownBody(script)]).toEqual([false, signed])
    }
  })

  it('says who filed it in Ask Hermes, however long the report is', () => {
    const long = read({ by: 'hermes', body: 'x'.repeat(5000) + '\n\n*Filed by Hermes*' })
    expect(reportPrompt(long, 'Intro', 'Info', 'Filed by Hermes')).toBe(`Intro\n\nThree new (Info)\nFiled by Hermes\n\n${'x'.repeat(4000)}\n`)
  })
})

describe('Feeds on another combined dashboard', () => {
  it('takes a feed change there, and nothing beside the feeds', () => {
    expect(keptWritable('/api/plugins/conduit_push/feeds')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/feeds/f_0123456789ab?profile=nas')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/feeds/reports/read-all')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/feedsx')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/feeds/../calls')).toBe(false)
  })

  it('starts Ask Hermes’s chat there once its switch lands, and only there', () => {
    newChatAfterSwitch('https://nas.example', { text: 'About this', profile: 'default', sends: false }, 1000)
    expect(takeNewChatAfterSwitch('https://other.example', 1500)).toBeNull()
    expect(takeNewChatAfterSwitch('https://nas.example', 1500)).toEqual({ text: 'About this', profile: 'default', sends: false })
    expect(takeNewChatAfterSwitch('https://nas.example', 1600)).toBeNull()
    newChatAfterSwitch('https://nas.example', { text: 'Late', sends: false }, 0)
    expect(takeNewChatAfterSwitch('https://nas.example', 10 * 60_000)).toBeNull()
  })
})

describe('the feeds poll (issue 1813)', () => {
  const listener = { enabled: false } as never
  const feed = (unread: number) => ({ feeds: [{ id: 'f1', unread }], listener }) as never

  it('hands back the same reads when every store answered the same', () => {
    const current = { a: feed(1), b: { unserved: true as const } }
    expect(polledReads(current, [['a', feed(1)], ['b', { unserved: true }]])).toBe(current)
    expect(polledReads(current, [['a', null], ['b', null]])).toBe(current)
  })

  it('keeps an unchanged store and takes the changed one', () => {
    const current = { a: feed(1), b: feed(2) }
    const next = polledReads(current, [['a', feed(1)], ['b', feed(3)]])
    expect(next).not.toBe(current)
    expect(next.a).toBe(current.a)
    expect(next.b).toEqual(feed(3))
  })

  it("keeps a failing store's last feeds, and the same failure once", () => {
    const current = { a: feed(1) }
    expect(polledReads(current, [['a', { error: 'down' }]])).toBe(current)
    const failed = { a: { error: 'down' } }
    expect(polledReads(failed, [['a', { error: 'down' }]])).toBe(failed)
  })

  it('drops a store no longer read', () => {
    expect(polledReads({ a: feed(1), b: feed(2) }, [['a', feed(1)]])).toEqual({ a: feed(1) })
  })

  it('backs off a failing store up to half an hour', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(feedsBackoffTicks)).toEqual([0, 1, 3, 7, 15, 31, 31])
  })

  it('names the same stores the same way', () => {
    const a = { host: 'h', profile: 'p', label: 'H' }
    expect(sameFeedStores([a], [{ ...a }])).toBe(true)
    expect(sameFeedStores([a], [{ ...a, label: 'H · p' }])).toBe(false)
    expect(sameFeedStores([], [a])).toBe(false)
  })
})
