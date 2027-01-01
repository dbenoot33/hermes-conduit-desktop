// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import type { FeedRow, FeedStore, FeedsHandle, UseFeeds } from '../src/renderer/src/state/feeds'

// The switch that lets Hermes file its own reports in a feed, through the real settings sheet and feeds hook, and
// how a report it filed is shown (the report sheet, as a Pulse card opens it).
const FEED = 'f_0123456789ab'
let kept: Record<string, unknown> = {}
let report: Record<string, unknown> = {}
let listed: Record<string, unknown>[] = []
let refuse = false
// The host takes a change, but its answer never comes.
let unanswered = false
// Holds the next list read until it's let go.
let hold: Promise<void> | null = null
const sent: { method: string; body: unknown }[] = []
const row = () => ({ id: FEED, name: 'Papers', unread: 2, push: 'notify', inbox_dot: 'critical', dot_unread: 0, ...kept })
vi.mock('../src/renderer/src/gateway', () => ({
  dashboardHttp: () => async (method: string, path: string, body?: Record<string, unknown>) => {
    if (path.includes('/reports/r_')) return { ok: true, report }
    if (path.includes('/feeds/reports?')) return { ok: true, reports: listed, next: null }
    if (method === 'GET') {
      const answer = { ok: true, feeds: [row()], listener: {} }
      const wait = hold
      hold = null
      if (wait) await wait
      return answer
    }
    if (method !== 'PATCH') return { ok: true, changed: 0 }
    sent.push({ method, body })
    if (refuse) throw Object.assign(new Error('refused'), { detail: 'The feed is gone' })
    kept = { ...kept, ...body }
    if (unanswered) throw new Error('timed out')
    return { ok: true, feed: row() }
  }
}))
vi.mock('../src/renderer/src/components/LivePages', () => ({ farProfiles: async () => [] }))

// A variable path keeps the node typecheck off the component's JSX.
const feedsModule = '../src/renderer/src/components/Feeds'
const { useFeeds, FeedReports, FeedSettingsSheet, FeedReportSheet } = (await import(/* @vite-ignore */ feedsModule)) as {
  useFeeds: UseFeeds
  FeedReports: ComponentType<{ feeds: FeedsHandle; scope: { kind: 'all' } | { kind: 'feed'; row: FeedRow }; onAsk: () => void; onSettings: () => void }>
  FeedSettingsSheet: ComponentType<{ feeds: FeedsHandle; row: FeedRow; dashboardUrl: string | null; onClose: () => void }>
  FeedReportSheet: ComponentType<{ store: FeedStore; reportId: string; onAsk: (store: FeedStore, text: string) => void; onClose: () => void }>
}
const store: FeedStore = { host: null, profile: 'default' }
const own: readonly FeedStore[] = [store]

let unmount: () => void = () => {}
beforeEach(() => {
  sent.length = 0
  refuse = unanswered = false
  hold = null
})
afterEach(() => {
  unmount()
  document.body.innerHTML = ''
})

async function openSettings(meanwhile: () => void = () => {}) {
  const hook = renderHook(() => useFeeds(true, own, true, []), undefined)
  await settle()
  meanwhile()
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const draw = () => act(() => root.render(createElement(FeedSettingsSheet, { feeds: hook.result(), row: hook.result().rows[0], dashboardUrl: null, onClose: () => {} })))
  draw()
  await settle()
  draw()
  unmount = () => {
    act(() => root.unmount())
    hook.unmount()
  }
  const toggle = (title: string) => [...box.querySelectorAll('label.toggle')].find(label => label.textContent === title)?.querySelector('input') ?? null
  const flip = async (title: string) => {
    act(() => toggle(title)!.click())
    await settle()
    draw()
  }
  return { hook, box, toggle, flip }
}

async function openReport(more: Record<string, unknown>) {
  report = { id: 'r_0123456789abcdef', feed: FEED, feed_name: 'Papers', at: 1765000000, title: 'Three new', read: true, ...more }
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const asked: string[] = []
  act(() => root.render(createElement(FeedReportSheet, { store, reportId: 'r_0123456789abcdef', onAsk: (_: FeedStore, text: string) => asked.push(text), onClose: () => {} })))
  await settle()
  unmount = () => act(() => root.unmount())
  const ask = () => act(() => [...box.querySelectorAll('button')].find(button => button.textContent === 'Ask Hermes')!.click())
  return { box, asked, ask }
}

describe('letting Hermes file reports in a feed', () => {
  it('is off until switched on, sends only itself each way, and leaves the badge setting and push', async () => {
    kept = { hermes_reports: false }
    const { hook, toggle, flip } = await openSettings()
    expect(toggle('Let Hermes file reports')!.checked).toBe(false)
    for (const on of [true, false]) {
      await flip('Let Hermes file reports')
      expect(sent.at(-1)).toEqual({ method: 'PATCH', body: { hermes_reports: on } })
      expect(toggle('Let Hermes file reports')!.checked).toBe(on)
      expect(hook.result().rows[0].feed).toMatchObject({ hermesReports: on, inboxDot: 'critical', push: 'notify', muted: false })
    }
    expect(sent).toHaveLength(2)
  })

  it('stays as it was, and says why, when the host refuses', async () => {
    kept = { hermes_reports: true }
    const { box, toggle, flip } = await openSettings()
    refuse = true
    await flip('Let Hermes file reports')
    expect(toggle('Let Hermes file reports')!.checked).toBe(true)
    expect(box.querySelector('.error')?.textContent).toContain('The feed is gone')
  })

  it('shows a permission given in a chat since the last read, so one tap takes it back', async () => {
    kept = { hermes_reports: false }
    const { toggle, flip } = await openSettings(() => {
      kept = { hermes_reports: true }
    })
    expect(toggle('Let Hermes file reports')!.checked).toBe(true)
    await flip('Let Hermes file reports')
    expect(sent).toEqual([{ method: 'PATCH', body: { hermes_reports: false } }])
    expect(toggle('Let Hermes file reports')!.checked).toBe(false)
  })

  it('shows what the host kept when its answer never came', async () => {
    kept = { hermes_reports: false }
    const { box, toggle, flip } = await openSettings()
    unanswered = true
    await flip('Let Hermes file reports')
    expect(toggle('Let Hermes file reports')!.checked).toBe(true)
    expect(box.querySelector('.error')).not.toBeNull()
  })

  it('keeps a change over a read that began before it', async () => {
    kept = { hermes_reports: false }
    let release = () => {}
    const { toggle, flip, hook } = await openSettings(() => {
      hold = new Promise(resolve => (release = resolve))
    })
    await flip('Let Hermes file reports')
    release()
    await settle()
    expect(hook.result().rows[0].feed.hermesReports).toBe(true)
    expect(toggle('Let Hermes file reports')!.checked).toBe(true)
  })

  it("isn't offered by a plugin without it, whose other settings still save", async () => {
    kept = {}
    const { toggle, flip } = await openSettings()
    expect(toggle('Let Hermes file reports')).toBeNull()
    await flip('Muted')
    expect(sent).toEqual([{ method: 'PATCH', body: { muted: true } }])
  })
})

describe('a report Hermes filed', () => {
  const signed = 'Two on **sleep**.\n\n*Filed by Hermes*'

  it('names Hermes beside its feed, once, and in Ask Hermes', async () => {
    const { box, asked, ask } = await openReport({ by: 'hermes', body: signed })
    expect(box.querySelector('.feed-reports-head .meta')?.textContent).toBe('Papers · Filed by Hermes')
    expect(box.querySelector('.feed-report-body')?.textContent).toContain('Two on sleep.')
    expect(box.textContent!.split('Filed by Hermes')).toHaveLength(2)
    ask()
    expect(asked[0].split('Filed by Hermes')).toHaveLength(2)
  })

  it('is copied with its author', async () => {
    const { box } = await openReport({ by: 'hermes', body: signed })
    const copied: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => void copied.push(text) } })
    act(() => [...box.querySelectorAll('button')].find(button => button.textContent === 'Copy')!.click())
    await settle()
    vi.unstubAllGlobals()
    expect(copied).toEqual(['Three new\n\nFiled by Hermes\n\nTwo on **sleep**.'])
  })

  it.each(['all', 'feed'] as const)("says so in its row and not in a script's (%s)", async kind => {
    kept = { hermes_reports: true }
    const one = { feed: FEED, feed_name: 'Papers', at: 1765000000, read: false, body: signed }
    listed = [{ ...one, id: 'r_0000000000000001', title: 'Hers', by: 'hermes' }, { ...one, id: 'r_0000000000000002', title: 'Script', body: 'Copied.', by: null }]
    const hook = renderHook(() => useFeeds(true, own, true, []), undefined)
    await settle()
    const box = document.body.appendChild(document.createElement('div'))
    const root = createRoot(box)
    const feeds = hook.result()
    act(() => root.render(createElement(FeedReports, { feeds, scope: kind === 'all' ? { kind } : { kind, row: feeds.rows[0] }, onAsk: () => {}, onSettings: () => {} })))
    await settle()
    unmount = () => {
      act(() => root.unmount())
      hook.unmount()
    }
    const lines = [...box.querySelectorAll('.feed-report-row')].map(item => [...item.querySelectorAll('.inbox-row-title, .inbox-row-preview')].map(line => line.textContent))
    const named = kind === 'all' ? ['Papers'] : []
    expect(lines).toEqual([['Hers', ...named, 'Filed by Hermes', 'Two on sleep.'], ['Script', ...named, 'Copied.']])
  })

  it("isn't claimed for a script's report, even one that writes the same words", async () => {
    const { box } = await openReport({ body: signed })
    expect(box.querySelector('.feed-reports-head .meta')?.textContent).toBe('Papers')
    expect(box.querySelector('.feed-report-body')?.textContent).toContain('Filed by Hermes')
  })
})
