// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// This dashboard's search finds nothing; the far host's finds its chat Notes by a message alone.
const farAsked: { host: string; path: string }[] = []
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (_method: string, path: string) => (path.startsWith('/api/sessions/search') ? { results: [] } : { ok: true })
  },
  keptGateway: (host: string) => ({
    http: async (_method: string, path: string) => {
      if (path.endsWith('/guests')) return { private_sessions: [] }
      if (!path.startsWith('/api/sessions/search')) return { ok: true }
      farAsked.push({ host, path })
      return { results: [{ session_id: 'far-1', snippet: 'the >>>gpu<<< setup', title: 'Notes' }] }
    },
    rpc: async () => ({})
  }),
  GatewayError: class extends Error {}
}))

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  farAsked.length = 0
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 900 })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'darwin' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
})
afterEach(() => vi.useRealTimers())

describe('In messages on far hosts (#3280)', () => {
  it('finds only the copied row, not mentions or message noise, and respects the selected dashboard', async () => {
    const path = '../src/renderer/src/components/ChatList.tsx'
    const { ChatList } = await import(/* @vite-ignore */ path)
    const host = document.createElement('div')
    const root = createRoot(host)
    const id = '20261203_101500_ab12cd'
    const far = 'https://vps.invalid'
    const props = {
      rows: [{ id, title: 'Here', pinned: false }, { id: 'mention', title: `Mention ${id}`, pinned: false }],
      otherRows: [{ id: 'tip', lineageRoot: 'old-root', title: 'There', pinned: false, profile: 'atlas', host: far }],
      searchScope: 'https://mac.invalid', error: null, selectedId: null, runningIds: new Set<string>(),
      onSelect: vi.fn(), onOpenOther: vi.fn(), onNewChat: vi.fn(), onPin: vi.fn(), onRename: vi.fn(), onArchive: vi.fn()
    }
    act(() => root.render(createElement(ChatList, props)))
    const search = async (text: string) => {
      const field = host.querySelector('.chatlist-search input')!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => { await vi.advanceTimersByTimeAsync(400) })
      return [...host.querySelectorAll('.row-title')].map(row => row.textContent)
    }
    expect(await search(`  ${id} `)).toEqual(['Here'])
    expect(farAsked).toEqual([])
    act(() => root.render(createElement(ChatList, { ...props, otherProfile: { host: far, name: 'atlas' } })))
    expect(await search(id)).toEqual([])
    expect(await search('old-root')).toEqual(['There'])
    expect(await search('tip')).toEqual(['There'])
    expect(farAsked).toEqual([])
    act(() => root.unmount())
  })

  it('searches a far profile the list browses even when no far title matches the words typed', async () => {
    const path = '../src/renderer/src/components/ChatList.tsx'
    const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ChatList as never, {
          rows: [{ id: 'a', title: 'Alpha', activeAt: Date.now(), pinned: false }],
          otherRows: [{ id: 'far-1', title: 'Notes', activeAt: Date.now(), pinned: false, profile: 'atlas', host: 'https://vps.invalid' }],
          searchScope: 'https://mac.invalid',
          error: null,
          selectedId: null,
          runningIds: new Set<string>(),
          onSelect: () => {},
          onOpenOther: () => {},
          onNewChat: () => {},
          onPin: async () => true,
          onRename: () => {},
          onArchive: async () => true
        } as never)
      )
    )
    const field = host.querySelector('input[type="search"], input') as HTMLInputElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(field, 'gpu')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400)
    })

    expect(farAsked.some(a => a.host === 'https://vps.invalid' && a.path.includes('profile=atlas'))).toBe(true)
    const group = host.querySelector('[role="group"][aria-label="In messages"]') as HTMLElement
    expect(group).not.toBeNull()
    expect([...group.querySelectorAll('.row-title')].map(t => t.textContent)).toEqual(['Notes'])
    act(() => root.unmount())
  })
})
