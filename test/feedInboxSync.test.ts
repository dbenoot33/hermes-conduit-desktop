// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import type { FeedRow, FeedStore, FeedsHandle, UseFeeds } from '../src/renderer/src/state/feeds'

const FAR = 'https://fixture-host-b.invalid'
const OWN_FEED = 'f_0123456789ab'
const FAR_FEED = 'f_abcdef012345'
const own: readonly FeedStore[] = [{ host: null, profile: 'default' }]
const far = [FAR]
type FixtureReport = { id: string; feed: string; feed_name: string; title: string; at: number; severity: 'info'; read: boolean }
type FixtureFeed = { id: string; name: string; reports: number; unread: number; muted: boolean; latest: { title: string; severity: 'info'; at: number } }
const hosted = new Map<string | null, { feed: FixtureFeed; reports: FixtureReport[] }>()
const pageReads: (string | null)[] = []
const setReports = (host: string | null, reports: FixtureReport[], muted = false) => {
  const newest = reports[0]
  hosted.set(host, { feed: { id: newest.feed, name: newest.feed_name, reports: reports.length, unread: reports.filter(row => !row.read).length, muted, latest: { title: newest.title, severity: newest.severity, at: newest.at } }, reports })
}
const row = (host: string | null, id: string, title: string, at: number): FixtureReport => ({
  id: 'r_' + id.padStart(16, '0'), feed: host === null ? OWN_FEED : FAR_FEED, feed_name: host === null ? 'Local' : 'Combined',
  title, at, severity: 'info', read: false
})
vi.mock('../src/renderer/src/gateway', () => ({
  dashboardHttp: (host: string | null) => async (method: string, path: string) => {
    if (method !== 'GET') throw new Error('Unexpected fixture write')
    const fixture = hosted.get(host)!
    if (path.includes('/feeds/reports?')) {
      pageReads.push(host)
      return { ok: true, reports: fixture.feed.muted && new URL('https://fixture.invalid' + path).searchParams.get('unmuted') ? [] : fixture.reports, next: null }
    }
    return { ok: true, feeds: [fixture.feed], listener: {} }
  }
}))
vi.mock('../src/renderer/src/components/LivePages', () => ({ farProfiles: async () => ['default'] }))
vi.mock('../src/renderer/src/state/hostNames', () => ({ hostName: (url: string) => url }))

const module = '../src/renderer/src/components/Feeds'
const { useFeeds, FeedReports } = (await import(/* @vite-ignore */ module)) as {
  useFeeds: UseFeeds
  FeedReports: ComponentType<{ feeds: FeedsHandle; scope: { kind: 'all' } | { kind: 'feed'; row: FeedRow }; onAsk: () => void; onSettings: () => void }>
}

let unmount: () => void = () => {}
beforeEach(() => {
  hosted.clear()
  pageReads.length = 0
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => false })
  vi.useFakeTimers()
  setReports(null, [row(null, '1', 'Faster clock', 1765000200)])
  setReports(FAR, [row(FAR, '2', 'Slower clock old', 1765000100)])
})
afterEach(() => {
  unmount()
  document.body.innerHTML = ''
  vi.useRealTimers()
})
async function mount(kind: 'all' | 'feed' = 'all') {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const Component = () => {
    const feeds = useFeeds(true, own, true, far)
    const ownRow = feeds.rows.find(row => row.store.host === null)
    return kind === 'feed' && !ownRow ? null : createElement(FeedReports, { feeds, scope: kind === 'all' ? { kind } : { kind, row: ownRow! }, onAsk: () => {}, onSettings: () => {} })
  }
  act(() => root.render(createElement(Component)))
  await settle()
  unmount = () => act(() => root.unmount())
  return () => [...box.querySelectorAll('.inbox-row-title')].map(el => el.textContent)
}
const poll = async () => {
  await act(async () => { vi.advanceTimersByTime(60_000) })
  await settle()
}
describe('real Inbox report list refresh across combined dashboard feeds', () => {
  it('shows a newly filed report even if another dashboard has a later clock', async () => {
    const titles = await mount()
    expect(titles()).toEqual(['Faster clock', 'Slower clock old'])
    const before = pageReads.length
    setReports(FAR, [row(FAR, '3', 'New slower clock report', 1765000150), row(FAR, '2', 'Slower clock old', 1765000100)])
    await poll()
    expect(titles()).toEqual(['Faster clock', 'New slower clock report', 'Slower clock old'])
    expect(pageReads.length).toBe(before + 2)
  })
  it('does not reread unchanged reports on routine poll', async () => {
    const titles = await mount()
    const before = pageReads.length
    await poll()
    expect(titles()).toEqual(['Faster clock', 'Slower clock old'])
    expect(pageReads).toHaveLength(before)
  })
  it('a muted feed does not trigger All unread refresh when it receives another report', async () => {
    setReports(FAR, [row(FAR, '2', 'Slower clock old', 1765000100)], true)
    const titles = await mount()
    const before = pageReads.length
    setReports(FAR, [row(FAR, '3', 'Muted newer', 1765000230), row(FAR, '2', 'Slower clock old', 1765000100)], true)
    await poll()
    expect(titles()).toEqual(['Faster clock'])
    expect(pageReads).toHaveLength(before)
  })
  it('a single feed page ignores unrelated feed changes', async () => {
    const titles = await mount('feed')
    const before = pageReads.length
    setReports(FAR, [row(FAR, '3', 'Unrelated new', 1765000230), row(FAR, '2', 'Slower clock old', 1765000100)])
    await poll()
    expect(titles()).toEqual(['Faster clock'])
    expect(pageReads).toHaveLength(before)
  })
})
