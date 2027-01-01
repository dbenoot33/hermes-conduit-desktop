// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import type { FeedRow, FeedStore, FeedsHandle, UseFeeds } from '../src/renderer/src/state/feeds'

// A feed's Inbox badge setting through the real settings sheet and the feeds hook: what it sends, what the rail's
// number and All unread read after the host's answer, and that a plugin without it shows no such setting.
const FEED = 'f_0123456789ab'
let kept: Record<string, unknown> = {}
let refuse = false
const sent: { method: string; path: string; body: unknown }[] = []
const lit = () => ({ all: 6, warning: 5, critical: 3, never: 0 })[kept.inbox_dot as string]
const row = () => ({ id: FEED, name: 'Backups', unread: 6, critical_unread: 3, push: 'notify', ...kept, ...('inbox_dot' in kept ? { dot_unread: lit() } : {}) })
vi.mock('../src/renderer/src/gateway', () => ({
  dashboardHttp: () => async (method: string, path: string, body?: Record<string, unknown>) => {
    if (method === 'GET') return { ok: true, feeds: [row()], listener: {} }
    sent.push({ method, path, body })
    if (refuse) throw Object.assign(new Error('refused'), { detail: 'inbox_dot is one of: all, critical' })
    kept = { ...kept, ...body }
    return { ok: true, feed: row() }
  }
}))
vi.mock('../src/renderer/src/components/LivePages', () => ({ farProfiles: async () => [] }))

// A variable path keeps the node typecheck off the component's JSX.
const feedsModule = '../src/renderer/src/components/Feeds'
const { useFeeds, FeedSettingsSheet } = (await import(/* @vite-ignore */ feedsModule)) as {
  useFeeds: UseFeeds
  FeedSettingsSheet: ComponentType<{ feeds: FeedsHandle; row: FeedRow; dashboardUrl: string | null; onClose: () => void }>
}
const own: readonly FeedStore[] = [{ host: null, profile: 'default' }]

let unmount: () => void = () => {}
beforeEach(() => {
  sent.length = 0
  refuse = false
})
afterEach(() => {
  unmount()
  document.body.innerHTML = ''
})

async function open() {
  const hook = renderHook(() => useFeeds(true, own, true, []), undefined)
  await settle()
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const draw = () => act(() => root.render(createElement(FeedSettingsSheet, { feeds: hook.result(), row: hook.result().rows[0], dashboardUrl: null, onClose: () => {} })))
  draw()
  unmount = () => {
    act(() => root.unmount())
    hook.unmount()
  }
  const field = (title: string) => [...box.querySelectorAll('label.field')].find(label => label.textContent?.startsWith(title)) ?? null
  const pick = async (title: string, choice: string) => {
    act(() => field(title)!.querySelector<HTMLElement>('button')!.click())
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent?.trim() === choice)
    if (!option) throw new Error(`no ${choice} under ${title}`)
    act(() => option.click())
    await settle()
    draw()
  }
  return { hook, box, field, pick }
}

describe("a feed's Inbox badge setting", () => {
  it('sends only itself, moves the badge at once and leaves All unread and the push setting', async () => {
    kept = { inbox_dot: 'all' }
    const { hook, field, pick } = await open()
    expect(hook.result()).toMatchObject({ badge: 6, unread: 6 })
    for (const [title, choice, badge] of [['Warning and critical', 'warning', 5], ['Critical only', 'critical', 3], ['Never', 'never', 0], ['All reports', 'all', 6]] as const) {
      await pick('Inbox badge', title)
      expect(sent.at(-1)).toMatchObject({ method: 'PATCH', body: { inbox_dot: choice } })
      expect(hook.result()).toMatchObject({ badge, unread: 6 })
      expect(hook.result().rows[0].feed).toMatchObject({ push: 'notify', muted: false, criticalUnread: 3, inboxDot: choice })
      expect(field('Inbox badge')!.textContent).toContain(title)
    }
    expect(sent).toHaveLength(4)
  })

  it('keeps the choice and says why when the host refuses it', async () => {
    kept = { inbox_dot: 'critical' }
    const { hook, box, pick } = await open()
    refuse = true
    await pick('Inbox badge', 'Never')
    expect(hook.result().rows[0].feed.inboxDot).toBe('critical')
    expect(hook.result().badge).toBe(3)
    expect(box.querySelector('.error')?.textContent).toContain('inbox_dot is one of')
  })

  it("isn't offered by a plugin without it, whose badge counts every unread report", async () => {
    kept = {}
    const { hook, field, pick } = await open()
    expect(field('Inbox badge')).toBeNull()
    expect(hook.result()).toMatchObject({ badge: 6, unread: 6 })
    // The rest of the settings still save.
    await pick('Notifications', 'Off')
    expect(sent.at(-1)).toMatchObject({ body: { push: 'off' } })
  })
})
