// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cancelFrontDialog } from '../src/renderer/src/state/dialogs'
import { settle } from './hookHarness'
import { setPictureHost } from '../src/renderer/src/state/gatewayPictures'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => http(...args) },
  GatewayError: class extends Error {}
}))

const pdfFirstPage = vi.fn(async (_url: string, _edge: number, _signal?: AbortSignal): Promise<string | null> => null)
vi.mock('../src/renderer/src/state/pdfThumb', () => ({ pdfFirstPage: (...args: [string, number, AbortSignal?]) => pdfFirstPage(...args) }))

const FAR = 'https://far.example'
const row = (path: string, seconds: number, exists = true) => ({
  kind: 'image',
  source: 'written',
  session_id: 's1',
  session_title: 'Chat',
  message_id: seconds,
  timestamp: seconds,
  path,
  exists
})
let farPaths: string[] = []

beforeEach(() => {
  localStorage.clear()
  http.mockReset()
  farPaths = []
  ;(window as unknown as { conduit: unknown }).conduit = {
    keptHttp: async (_url: string, path: string) => {
      farPaths.push(path)
      if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
      return { ok: true, result: { ok: true, items: [row('/far/old.png', 1_000)], next_before: null } }
    }
  }
})

describe('the Artifacts page across combined dashboards', () => {
  it("pages this host past a page with none of the chip's before another host's older rows, and hides gone files", async () => {
    // This host's newest page of a long history holds no images; its next one does.
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities')
        ? { ok: true, version: '0.241.2', capabilities: ['artifacts'] }
        : path.includes('before=30')
          ? { ok: true, items: [row('/here/new.png', 5_000)], next_before: null }
          : { ok: true, items: [], next_before: 30 }
    )
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ArtifactsPanel as never, {
          page: true,
          sessionIds: [],
          kept: [{ url: FAR, state: 'live' }],
          dashboards: [
            { url: 'https://here.example', name: 'Here', badge: null },
            { url: FAR, name: 'Far', badge: null }
          ]
        } as never)
      )
    )
    await settle()
    // Gone files are left out by default, on both hosts.
    expect(http.mock.calls.some(c => String(c[1]).includes('/artifacts') && String(c[1]).includes('missing=hide'))).toBe(true)
    expect(farPaths.some(p => p.includes('missing=hide'))).toBe(true)
    // The far host's old row waits: this host may hold newer ones.
    expect(host.textContent).not.toContain('old.png')
    const more = [...host.querySelectorAll('button')].find(b => b.textContent === 'Show More')!
    act(() => more.click())
    await settle()
    const names = [...host.querySelectorAll('.artifact-name')].map(n => n.textContent)
    expect(names).toEqual(['new.png', 'old.png'])
    act(() => root.unmount())
  })

  it('lists a file once when the other dashboard is the same Hermes at another address', async () => {
    http.mockImplementation(async () => ({ ok: true, items: [row('/here/new.png', 5_000), row('/far/old.png', 1_000)], next_before: null }))
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ArtifactsPanel as never, {
          page: true,
          sessionIds: [],
          kept: [{ url: FAR, state: 'live' }],
          dashboards: [
            { url: 'https://here.example', name: 'Here', badge: null },
            { url: FAR, name: 'Far', badge: null }
          ]
        } as never)
      )
    )
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['new.png', 'old.png'])
    act(() => root.unmount())
  })

  it("keeps another dashboard's link that this host has too, and says so when a dashboard shown alone can't be read", async () => {
    const link = { kind: 'link', source: 'link', session_id: 's1', session_title: 'Chat', message_id: 9, timestamp: 9_000, url: 'https://example.com/a' }
    http.mockImplementation(async () => ({ ok: true, items: [link], next_before: null }))
    let farDown = false
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) =>
        path === '/api/profiles'
          ? { ok: true, result: { profiles: [{ name: 'default' }] } }
          : farDown
            ? { ok: false, error: 'Far is offline' }
            : { ok: true, result: { ok: true, items: [{ ...link, timestamp: 8_000 }], next_before: null } }
    }
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ArtifactsPanel as never, {
          page: true,
          sessionIds: [],
          kept: [{ url: FAR, state: 'live' }],
          dashboards: [
            { url: 'https://here.example', name: 'Here', badge: null },
            { url: FAR, name: 'Far', badge: null }
          ]
        } as never)
      )
    )
    await settle()
    expect(host.querySelectorAll('.artifact-name')).toHaveLength(2)
    farDown = true
    const chip = [...host.querySelectorAll('button')].find(b => b.textContent === 'Far')!
    act(() => chip.click())
    await settle()
    expect(host.textContent).toContain('Far is offline')
    act(() => root.unmount())
  })
})

describe('the Artifacts page: #304 review leftovers (desktop#308)', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  const render = async (props: Record<string, unknown>) => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    const draw = (next: Record<string, unknown>) => act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...next } as never)))
    draw(props)
    await settle()
    return { host, root, draw }
  }
  const names = (host: HTMLElement) => [...host.querySelectorAll('.artifact-name')].map(n => n.textContent)
  const asks = (paths: string[]) => paths.filter(p => p === '/api/profiles').length

  it('lists a file once when one other Hermes is saved at two addresses, and keeps a different Hermes\'s file at the same path', async () => {
    const [A, B] = ['https://a.example', 'https://a-too.example']
    http.mockImplementation(async () => ({ ok: true, items: [{ ...row('/shared/plan.png', 5_000), session_id: 'here-chat' }], next_before: null }))
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) =>
        path === '/api/profiles'
          ? { ok: true, result: { profiles: [{ name: 'default' }] } }
          : { ok: true, result: { ok: true, items: [{ ...row('/shared/plan.png', 1_000), session_id: 'far-chat' }], next_before: null } }
    }
    const kept = [A, B].map(url => ({ url, state: 'live' }))
    const dashboards = [{ url: 'https://here.example', name: 'Here', badge: null }, ...[A, B].map(url => ({ url, name: url, badge: null }))]
    const { host, root } = await render({ kept, dashboards })
    // This host's file and the other Hermes's, once though it's saved at two addresses.
    expect(names(host)).toEqual(['plan.png', 'plan.png'])
    act(() => root.unmount())
  })

  it('stops narrowing to a dashboard whose chip left with it', async () => {
    const C = 'https://c.example'
    http.mockImplementation(async () => ({ ok: true, items: [row('/here/new.png', 5_000)], next_before: null }))
    const kept = [{ url: C, state: 'live' }]
    const both = [{ url: 'https://here.example', name: 'Here', badge: null }, { url: C, name: 'Far C', badge: null }]
    const { host, root, draw } = await render({ kept, dashboards: both })
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Far C')!.click())
    await settle()
    expect(names(host)).toEqual(['old.png'])
    draw({ kept: [], dashboards: both.slice(0, 1) })
    await settle()
    expect(names(host)).toEqual(['new.png'])
    act(() => root.unmount())
  })

  it("reads another dashboard's profiles once, not on every reload", async () => {
    const D = 'https://d.example'
    http.mockImplementation(async () => ({ ok: true, items: [], next_before: null }))
    const props = { kept: [{ url: D, state: 'live' }], dashboards: [{ url: 'https://here.example', name: 'Here', badge: null }, { url: D, name: 'D', badge: null }] }
    const first = await render(props)
    act(() => first.root.unmount())
    const second = await render(props)
    expect(asks(farPaths)).toBe(1)
    act(() => second.root.unmount())
  })

  it('frees Show More when the filter changes while a page is out', async () => {
    http.mockImplementation((_method: string, path: string) =>
      path.includes('before=30') ? new Promise(() => {}) : Promise.resolve({ ok: true, items: [row('/here/new.png', 5_000)], next_before: 30 })
    )
    const { host, root } = await render({})
    const end = () => host.querySelector('.artifact-more')
    act(() => (end() as HTMLButtonElement).click())
    await settle()
    expect(end()?.textContent).toBe('Loading…')
    act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Images')!.click())
    await settle()
    expect(end()?.textContent).toBe('Show More')
    act(() => root.unmount())
  })
})

describe('the Artifacts page: pictures the phone shows (Eric, 2026-11-29)', () => {
  const render = async (props: Record<string, unknown>) => {
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props } as never)))
    await settle()
    return { host, root }
  }

  it('draws a picture on the web from its address and opens it, not as a file gone from the host', async () => {
    const web = { kind: 'image', source: 'link', session_id: 's1', session_title: 'Chat', message_id: 1, timestamp: 1_000, url: 'https://cdn.example/cat.png' }
    http.mockImplementation(async () => ({ ok: true, items: [web], next_before: null }))
    const { host, root } = await render({})
    expect(host.querySelector('.artifact-thumb img')?.getAttribute('src')).toBe('https://cdn.example/cat.png')
    act(() => (host.querySelector('.artifact-main') as HTMLButtonElement).click())
    await settle()
    expect(host.querySelector('.ws-image img')?.getAttribute('src')).toBe('https://cdn.example/cat.png')
    expect(host.textContent).not.toContain('no longer on your Hermes host')
    act(() => root.unmount())
  })

  it("reads every other bot's Bot Chat in the bot's profile, its rows by the bot's name and its pictures from there", async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' }
      if (path.includes('profile=furina')) return { ok: true, items: [{ ...row('/furina/sky.png', 2_000), session_id: 'bc1' }], next_before: null }
      return { ok: true, items: [row('/here/new.png', 5_000)], next_before: null }
    })
    const { host, root } = await render({ otherStores: [{ profile: 'furina', ids: ['bc1'], label: 'Furina' }] })
    const list = http.mock.calls.map(call => call[1] as string).find(p => p.includes('profile=furina') && p.includes('/artifacts'))!
    expect(list).toContain('session_id=bc1')
    const names = [...host.querySelectorAll('.artifact-name')].map(n => n.textContent)
    expect(names).toEqual(['new.png', 'sky.png'])
    expect(host.textContent).toContain('Furina')
    const pictures = http.mock.calls.map(call => call[1] as string).filter(p => p.startsWith('/api/fs/read-data-url'))
    expect(pictures.some(p => p.includes(encodeURIComponent('/furina/sky.png')) && p.includes('profile=furina'))).toBe(true)
    act(() => root.unmount())
  })

  it('reads another profile All shows whole, its rows named by it', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('profile=atlas')
        ? { ok: true, items: [row('/atlas/plan.png', 3_000)], next_before: null }
        : { ok: true, items: [row('/here/new.png', 5_000)], next_before: null }
    )
    const { host, root } = await render({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const list = http.mock.calls.map(call => call[1] as string).find(p => p.includes('profile=atlas') && p.includes('/artifacts'))!
    expect(list).not.toContain('session_id=')
    const metas = [...host.querySelectorAll('.artifact-meta')].map(n => n.textContent)
    expect(metas[1]).toContain('Atlas')
    expect(host.querySelectorAll('.artifact-row').length).toBe(2)
    act(() => root.unmount())
  })

  it("saves a Bot Chat's row in the bot's profile, lists it under Saved and removes it there", async () => {
    let furinaPins: unknown[] = []
    http.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' }
      if (path.includes('/artifacts/pins')) {
        if (!path.includes('profile=furina')) return { ok: true, pins: [] }
        if (method === 'POST') {
          furinaPins = [{ ...row('/furina/sky.png', 2_000), session_id: 'bc1', pinned_at: 3_000 }]
          return { ok: true }
        }
        if (method === 'DELETE') {
          furinaPins = []
          return { ok: true }
        }
        return { ok: true, pins: furinaPins }
      }
      if (path.includes('profile=furina')) return { ok: true, items: [{ ...row('/furina/sky.png', 2_000), session_id: 'bc1' }], next_before: null }
      return { ok: true, items: [row('/here/new.png', 5_000)], next_before: null }
    })
    const { host, root } = await render({ otherStores: [{ profile: 'furina', ids: ['bc1'], label: 'Furina' }] })
    const rows = [...host.querySelectorAll('.artifact-row')]
    const star = rows[1]!.querySelector<HTMLButtonElement>('button[aria-label="Save"]')!
    expect(star).toBeTruthy()
    act(() => star.click())
    await settle()
    const post = http.mock.calls.find(call => call[0] === 'POST')!
    expect(post[1]).toContain('/artifacts/pins')
    expect(post[1]).toContain('profile=furina')
    const savedChip = [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Saved'))!
    expect(savedChip.textContent).toBe('Saved 1')
    act(() => savedChip.click())
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['sky.png'])
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Remove from Saved"]')!.click())
    await settle()
    const remove = http.mock.calls.find(call => call[0] === 'DELETE')!
    expect(remove[1]).toContain('profile=furina')
    expect(host.querySelectorAll('.artifact-name').length).toBe(0)
    act(() => root.unmount())
  })

  it("lists another profile's saved ones whole, and a Bot Chat's only from its own chats", async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/artifacts/pins')) {
        if (path.includes('profile=atlas')) return { ok: true, pins: [{ ...row('/atlas/plan.png', 1_000), session_id: 'any', pinned_at: 4_000 }] }
        if (path.includes('profile=furina'))
          return {
            ok: true,
            pins: [
              { ...row('/furina/sky.png', 1_000), session_id: 'bc1', pinned_at: 3_000 },
              { ...row('/furina/other.png', 1_000), session_id: 'elsewhere', pinned_at: 5_000 }
            ]
          }
        return { ok: true, pins: [{ ...row('/here/mine.png', 1_000), pinned_at: 2_000 }] }
      }
      return { ok: true, items: [], next_before: null }
    })
    const { host, root } = await render({
      otherStores: [
        { profile: 'atlas', ids: [], label: 'Atlas' },
        { profile: 'furina', ids: ['bc1'], label: 'Furina' }
      ]
    })
    const savedChip = [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Saved'))!
    act(() => savedChip.click())
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['plan.png', 'sky.png', 'mine.png'])
    act(() => root.unmount())
  })

  it("saves a whole profile's row in that profile, and removes a pin from the store that holds it, whichever row showed it", async () => {
    let atlasPins: unknown[] = [{ ...row('/here/shared.png', 1_000), pinned_at: 9_000 }]
    http.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' }
      if (path.includes('/artifacts/pins')) {
        if (!path.includes('profile=atlas')) return method === 'GET' ? { ok: true, pins: [] } : { ok: true }
        if (method === 'POST') {
          atlasPins = [...atlasPins, { ...row('/atlas/plan.png', 3_000), pinned_at: 10_000 }]
          return { ok: true }
        }
        if (method === 'DELETE') {
          atlasPins = atlasPins.filter(p => !path.includes(encodeURIComponent((p as { path: string }).path)))
          return { ok: true }
        }
        return { ok: true, pins: atlasPins }
      }
      if (path.includes('profile=atlas')) return { ok: true, items: [row('/atlas/plan.png', 3_000)], next_before: null }
      return { ok: true, items: [row('/here/shared.png', 5_000)], next_before: null }
    })
    const { host, root } = await render({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const rowNamed = (name: string) => [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === name)!
    // This profile's row, saved in Atlas: removed there.
    act(() => rowNamed('shared.png').querySelector<HTMLButtonElement>('button[aria-label="Remove from Saved"]')!.click())
    await settle()
    expect(http.mock.calls.find(call => call[0] === 'DELETE')![1]).toContain('profile=atlas')
    // Atlas's row: saved in Atlas.
    act(() => rowNamed('plan.png').querySelector<HTMLButtonElement>('button[aria-label="Save"]')!.click())
    await settle()
    expect(http.mock.calls.find(call => call[0] === 'POST')![1]).toContain('profile=atlas')
    act(() => root.unmount())
  })

  it("still offers Save when another store's saved set can't be read", async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' }
      if (path.includes('/artifacts/pins')) {
        if (path.includes('profile=furina')) throw new Error('offline')
        return { ok: true, pins: [] }
      }
      if (path.includes('profile=furina')) return { ok: true, items: [{ ...row('/furina/sky.png', 2_000), session_id: 'bc1' }], next_before: null }
      return { ok: true, items: [row('/here/new.png', 5_000)], next_before: null }
    })
    const { host, root } = await render({ otherStores: [{ profile: 'furina', ids: ['bc1'], label: 'Furina' }] })
    const stars = [...host.querySelectorAll<HTMLButtonElement>('button[aria-label="Save"]')]
    expect(stars.length).toBe(2)
    expect(stars.every(star => !star.disabled)).toBe(true)
    act(() => root.unmount())
  })

  it("draws another dashboard's picture, read through its kept connection", async () => {
    http.mockImplementation(async () => ({ ok: true, items: [], next_before: null }))
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) => {
        farPaths.push(path)
        if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
        if (path.startsWith('/api/fs/read-data-url')) return { ok: true, result: { dataUrl: 'data:image/png;base64,BBBB' } }
        return { ok: true, result: { ok: true, items: [row('/far/fresh.png', 1_000)], next_before: null } }
      }
    }
    const { host, root } = await render({
      profile: 'furina',
      kept: [{ url: FAR, state: 'live' }],
      dashboards: [
        { url: 'https://here.example', name: 'Here', badge: null },
        { url: FAR, name: 'Far', badge: null }
      ]
    })
    expect(host.querySelector('.artifact-thumb img')?.getAttribute('src')).toBe('data:image/png;base64,BBBB')
    // Asked for in that host's default profile, not this window's.
    expect(farPaths.filter(p => p.startsWith('/api/fs/read-data-url')).every(p => !p.includes('profile='))).toBe(true)
    act(() => root.unmount())
  })
  it("says when only the start of another dashboard's long Markdown file is shown, read in that host's profile", async () => {
    http.mockImplementation(async () => ({ ok: true, items: [], next_before: null }))
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) => {
        farPaths.push(path)
        if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
        if (path.startsWith('/api/fs/read-text')) return { ok: true, result: { text: '# Far notes', truncated: true } }
        return { ok: true, result: { ok: true, items: [{ ...row('/far/notes.md', 1_000), kind: 'document' }], next_before: null } }
      }
    }
    const { host, root } = await render({
      profile: 'furina',
      kept: [{ url: FAR, state: 'live' }],
      dashboards: [
        { url: 'https://here.example', name: 'Here', badge: null },
        { url: FAR, name: 'Far', badge: null }
      ]
    })
    const notes = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'notes.md')!
    act(() => notes.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(host.querySelector('.ws-viewer .ws-markdown h1')?.textContent).toBe('Far notes')
    expect(host.querySelector('.ws-viewer')?.textContent).toContain('Only the start of this file is shown.')
    const reads = farPaths.filter(p => p.startsWith('/api/fs/read-text'))
    expect(reads.length).toBe(1)
    expect(reads[0]).not.toContain('profile=')
    act(() => root.unmount())
  })
})

describe('the Artifacts page: desktop#790 review leftovers', () => {
  it("lists a file once when another profile's row and another address of the same Hermes both carry it", async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('profile=atlas')
        ? { ok: true, items: [row('/atlas/plan.png', 3_000)], next_before: null }
        : { ok: true, items: [], next_before: null }
    )
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) => {
        if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'atlas' }] } }
        if (path.startsWith('/api/fs/read-data-url')) return { ok: false, error: '404' }
        return { ok: true, result: { ok: true, items: [row('/atlas/plan.png', 3_000)], next_before: null } }
      }
    }
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ArtifactsPanel as never, {
          page: true,
          sessionIds: [],
          otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }],
          kept: [{ url: 'https://twin.example', state: 'live' }],
          dashboards: [
            { url: 'https://here.example', name: 'Here', badge: null },
            { url: 'https://twin.example', name: 'Twin', badge: null }
          ]
        } as never)
      )
    )
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['plan.png'])
    act(() => root.unmount())
  })
})


describe('the Artifacts page: desktop#798 review leftovers', () => {
  const draw = async (props: Record<string, unknown>) => {
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props } as never)))
    await settle()
    return { host, root }
  }

  it('keeps a row’s star disabled while another store’s pins are still pending', async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('profile=atlas')) return new Promise(() => {})
      if (path.includes('/artifacts/pins')) return { ok: true, pins: [] }
      return { ok: true, items: [row('/here/shared.png', 5_000)], next_before: null }
    })
    const { host, root } = await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Save"]')?.disabled).toBe(true)
    act(() => root.unmount())
  })

  it('flips a distant row’s star at once when the store reads back stale', async () => {
    http.mockImplementation(async (method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return { dataUrl: 'data:image/png;base64,AAAA' }
      if (path.includes('/artifacts/pins')) return method === 'POST' ? { ok: true } : { ok: true, pins: [] }
      if (path.includes('profile=atlas')) return { ok: true, items: [row('/atlas/plan.png', 3_000)], next_before: null }
      return { ok: true, items: [], next_before: null }
    })
    const { host, root } = await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const rowNamed = (name: string) => [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === name)!
    act(() => rowNamed('plan.png').querySelector<HTMLButtonElement>('button[aria-label="Save"]')!.click())
    await settle()
    expect(rowNamed('plan.png').querySelector('button[aria-label="Remove from Saved"]')).not.toBeNull()
    act(() => root.unmount())
  })

  it('shows an unreadable own Saved set above the other stores and keeps the Saved chip', async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('profile=atlas'))
        return { ok: true, pins: [{ ...row('/atlas/plan.png', 1_000), pinned_at: 4_000 }] }
      if (path.includes('/artifacts/pins')) throw new Error('pins unavailable')
      return { ok: true, items: [], next_before: null }
    })
    const { host, root } = await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const chip = [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Saved'))!
    act(() => chip.click())
    await settle()
    const note = host.querySelector('.error-text')!
    const plan = host.querySelector('.artifact-name')!
    expect(note).not.toBeNull()
    expect(plan.textContent).toBe('plan.png')
    expect(note.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(chip.textContent).toContain('Saved')
    act(() => root.unmount())
  })

  it('says nothing matches under the error when the own Saved read fails and no other-store item is of the kind', async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('profile=atlas'))
        return { ok: true, pins: [{ ...row('/atlas/plan.png', 1_000), pinned_at: 4_000 }] }
      if (path.includes('/artifacts/pins')) throw new Error('pins unavailable')
      return { ok: true, items: [], next_before: null }
    })
    const { host, root } = await draw({ otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith(label))!
    act(() => button('Links').click())
    act(() => button('Saved').click())
    await settle()
    const note = host.querySelector('.error-text')!
    expect(note).not.toBeNull()
    expect(host.querySelector('.artifact-name')).toBeNull()
    expect(host.textContent).toContain('Nothing here matches.')
    const none = [...host.querySelectorAll('.ws-note')].find(n => n.textContent === 'Nothing here matches.')!
    expect(note.compareDocumentPosition(none) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    act(() => root.unmount())
  })
})

describe('the Artifacts page: Saved follows the dashboard and the profile (desktop#807, #808)', () => {
  const draw = async () => {
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    const render = (props: Record<string, unknown>) =>
      act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props } as never)))
    return { host, root, render }
  }
  const savedChip = (host: HTMLElement) => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith('Saved'))!

  it('reads the new dashboard’s Saved set on a switch, and never lists the last one’s there', async () => {
    let on = 'a'
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/artifacts/pins')) return { ok: true, pins: on === 'a' ? [{ ...row('/a/saved.png', 1_000), pinned_at: 2_000 }] : [] }
      return { ok: true, items: [], next_before: null }
    })
    const { host, root, render } = await draw()
    render({ dashboards: [{ url: 'https://a.example', name: 'A', badge: null }] })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    const pinReads = () => http.mock.calls.filter(call => call[0] === 'GET' && String(call[1]).includes('/artifacts/pins')).length
    const before = pinReads()
    on = 'b'
    render({ dashboards: [{ url: 'https://b.example', name: 'B', badge: null }] })
    await settle()
    expect(pinReads()).toBe(before + 1)
    act(() => savedChip(host).click())
    await settle()
    expect(host.textContent).not.toContain('saved.png')
    act(() => root.unmount())
  })

  it('drops a slower pins answer for the profile it left', async () => {
    let releaseAtlas: (value: unknown) => void = () => undefined
    http.mockImplementation((_method: string, path: string) => {
      if (path.includes('/artifacts/pins') && path.includes('profile=atlas'))
        return new Promise(resolve => (releaseAtlas = resolve))
      if (path.includes('/artifacts/pins')) return Promise.resolve({ ok: true, pins: [{ ...row('/furina/sky.png', 1_000), pinned_at: 2_000 }] })
      return Promise.resolve({ ok: true, items: [], next_before: null })
    })
    const { host, root, render } = await draw()
    render({ profile: 'atlas' })
    await settle()
    render({ profile: 'furina' })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    releaseAtlas({ ok: true, pins: [{ ...row('/atlas/only.png', 1_000), pinned_at: 2_000 }, { ...row('/atlas/two.png', 1_000), pinned_at: 2_000 }] })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    act(() => savedChip(host).click())
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['sky.png'])
    act(() => root.unmount())
  })

  it("drops another store's slower pins answer, and its pins, for the profile it left", async () => {
    let releaseZeta: (value: unknown) => void = () => undefined
    http.mockImplementation((_method: string, path: string) => {
      if (path.includes('/artifacts/pins') && path.includes('profile=zeta')) return new Promise(resolve => (releaseZeta = resolve))
      if (path.includes('/artifacts/pins') && path.includes('profile=furina'))
        return Promise.resolve({ ok: true, pins: [{ ...row('/furina/sky.png', 1_000), pinned_at: 2_000 }] })
      if (path.includes('/artifacts/pins')) return Promise.resolve({ ok: true, pins: [] })
      return Promise.resolve({ ok: true, items: [], next_before: null })
    })
    const { host, root, render } = await draw()
    render({ profile: 'atlas', otherStores: [{ profile: 'zeta', ids: [], label: 'Zeta' }] })
    await settle()
    render({ profile: 'furina', otherStores: [] })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    releaseZeta({ ok: true, pins: [{ ...row('/zeta/late.png', 1_000), pinned_at: 2_000 }] })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    act(() => savedChip(host).click())
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['sky.png'])
    act(() => root.unmount())
  })

  it('leaves the new profile’s Saved set alone when a save started before the switch answers after it', async () => {
    let releasePost: (value: unknown) => void = () => undefined
    http.mockImplementation((method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return Promise.resolve({ dataUrl: 'data:image/png;base64,AAAA' })
      if (path.includes('/artifacts/pins') && method === 'POST') return new Promise(resolve => (releasePost = resolve))
      if (path.includes('/artifacts/pins') && path.includes('profile=atlas'))
        return Promise.resolve({ ok: true, pins: [{ ...row('/atlas/old.png', 1_000), pinned_at: 2_000 }] })
      if (path.includes('/artifacts/pins')) return Promise.resolve({ ok: true, pins: [{ ...row('/furina/sky.png', 1_000), pinned_at: 2_000 }] })
      if (path.includes('profile=atlas')) return Promise.resolve({ ok: true, items: [row('/atlas/new.png', 5_000)], next_before: null })
      return Promise.resolve({ ok: true, items: [], next_before: null })
    })
    const { host, root, render } = await draw()
    render({ profile: 'atlas' })
    await settle()
    const star = [...host.querySelectorAll('.artifact-row')]
      .find(r => r.querySelector('.artifact-name')?.textContent === 'new.png')!
      .querySelector<HTMLButtonElement>('button[aria-label="Save"]')!
    act(() => star.click())
    await settle()
    render({ profile: 'furina' })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    releasePost({ ok: true })
    await settle()
    act(() => savedChip(host).click())
    await settle()
    expect([...host.querySelectorAll('.artifact-name')].map(n => n.textContent)).toEqual(['sky.png'])
    act(() => root.unmount())
  })

  it('leaves the new profile’s Saved set alone when a removal started before the switch answers after it', async () => {
    let releaseDelete: (value: unknown) => void = () => undefined
    const shared = { ...row('/shared/both.png', 1_000), pinned_at: 2_000 }
    http.mockImplementation((method: string, path: string) => {
      if (path.startsWith('/api/fs/read-data-url')) return Promise.resolve({ dataUrl: 'data:image/png;base64,AAAA' })
      if (path.includes('/artifacts/pins') && method === 'DELETE') return new Promise(resolve => (releaseDelete = resolve))
      if (path.includes('/artifacts/pins')) return Promise.resolve({ ok: true, pins: [shared] })
      if (path.includes('profile=atlas')) return Promise.resolve({ ok: true, items: [row('/shared/both.png', 1_000)], next_before: null })
      return Promise.resolve({ ok: true, items: [], next_before: null })
    })
    const { host, root, render } = await draw()
    render({ profile: 'atlas' })
    await settle()
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Remove from Saved"]')!.click())
    await settle()
    render({ profile: 'furina' })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    releaseDelete({ ok: true })
    await settle()
    expect(savedChip(host).textContent).toBe('Saved 1')
    act(() => root.unmount())
  })

  it('tries a page the viewer refused again on Refresh, and draws the repaired file', async () => {
    setPictureHost('https://refresh-artifacts')
    let fileReads = 0
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('report.html')) {
        fileReads++
        return fileReads === 1 ? { binary: true } : { text: '<p>repaired</p>' }
      }
      return { ok: true, items: [{ ...row('/r/report.html', 5_000), kind: 'page' }], next_before: null }
    })
    ;(window as unknown as { conduit: unknown }).conduit = {
      pageUrl: async () => 'conduit-page://repaired/',
      pageServed: async () => true
    }
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const report = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'report.html')!
    act(() => report.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(fileReads).toBe(1)
    expect(host.textContent).toContain("Couldn't open this file.")
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click())
    await settle()
    expect(fileReads).toBe(2)
    expect(host.querySelector('.ws-viewer iframe')).toBeTruthy()
    act(() => root.unmount())
  })

  it('shows a Markdown file formatted, with Show Source beside Download (issue 1043)', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('notes.md')
        ? { text: '# Notes\n\n- one\n- two' }
        : { ok: true, items: [{ ...row('/r/notes.md', 5_000), kind: 'document' }], next_before: null }
    )
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const notes = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'notes.md')!
    act(() => notes.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(host.querySelector('.ws-viewer .ws-markdown h1')?.textContent).toBe('Notes')
    expect(host.querySelectorAll('.ws-viewer .ws-markdown li')).toHaveLength(2)
    const toggle = () => [...host.querySelectorAll<HTMLButtonElement>('.ws-viewer-head button')].find(b => /^Show (Source|Formatted)$/.test(b.textContent ?? ''))!
    const head = [...host.querySelectorAll('.ws-viewer-head button')].map(b => b.textContent)
    expect(head.indexOf('Show Source')).toBe(head.indexOf('Download') - 1)
    act(() => toggle().click())
    expect(host.querySelector('.ws-viewer .ws-markdown')).toBeNull()
    expect(host.querySelector('.ws-viewer pre.artifact-text')?.textContent).toBe('# Notes\n\n- one\n- two')
    expect(toggle().textContent).toBe('Show Formatted')
    act(() => toggle().click())
    expect(host.querySelector('.ws-viewer .ws-markdown h1')).toBeTruthy()
    act(() => root.unmount())
  })

  it('says when only the start of a long Markdown file is shown', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('long.md')
        ? { text: '# Long', truncated: true }
        : { ok: true, items: [{ ...row('/r/long.md', 5_000), kind: 'document' }], next_before: null }
    )
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const long = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'long.md')!
    act(() => long.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(host.querySelector('.ws-viewer .ws-markdown h1')?.textContent).toBe('Long')
    expect(host.querySelector('.ws-viewer')?.textContent).toContain('Only the start of this file is shown.')
    act(() => root.unmount())
  })

  it('keeps a text file that isn\'t Markdown as its source, with no Show Source', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('log.txt') ? { text: '# not a heading' } : { ok: true, items: [{ ...row('/r/log.txt', 5_000), kind: 'file' }], next_before: null }
    )
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const log = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'log.txt')!
    act(() => log.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(host.querySelector('.ws-viewer pre.artifact-text')?.textContent).toBe('# not a heading')
    expect([...host.querySelectorAll('.ws-viewer-head button')].some(b => b.textContent === 'Show Source')).toBe(false)
    act(() => root.unmount())
  })

  it('does not let a page read started before Refresh overwrite the refreshed frame', async () => {
    setPictureHost('https://refresh-race')
    const reads: ((value: unknown) => void)[] = []
    http.mockImplementation((_method: string, path: string) => {
      if (path.includes('report.html')) return new Promise(resolve => reads.push(resolve))
      return Promise.resolve({ ok: true, items: [{ ...row('/r/report.html', 5_000), kind: 'page' }], next_before: null })
    })
    let made = 0
    ;(window as unknown as { conduit: unknown }).conduit = {
      pageUrl: async () => `conduit-page://page-${++made}/`,
      pageServed: async () => true
    }
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const report = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'report.html')!
    act(() => report.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    expect(reads).toHaveLength(1)
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click())
    await settle()
    expect(reads).toHaveLength(2)
    await act(async () => {
      reads[1]!({ text: '<p>new</p>' })
      await Promise.resolve()
    })
    await settle()
    await new Promise(resolve => setTimeout(resolve, 10))
    await settle()
    expect(host.querySelector('.ws-viewer iframe')?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://page-1/')
    // The first read lands later and mints a newer address; the refreshed frame must stay.
    reads[0]!({ text: '<p>old</p>' })
    await settle()
    expect(host.querySelector('.ws-viewer iframe')?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://page-1/')
    act(() => root.unmount())
  })

  it('keeps a page in one frame while it is full screen, and draws the viewer’s again after Done or Escape (#899)', async () => {
    setPictureHost('https://full-screen')
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('report.html') ? { text: '<p>report</p>' } : { ok: true, items: [{ ...row('/r/report.html', 5_000), kind: 'page' }], next_before: null }
    )
    ;(window as unknown as { conduit: unknown }).conduit = {
      pageUrl: async () => 'conduit-page://report/',
      pageServed: async () => true
    }
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    // In the page, as the full-screen view is drawn over it.
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    const report = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === 'report.html')!
    act(() => report.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
    const frames = () => [...document.querySelectorAll('iframe.page-frame')]
    const viewerFrame = () => host.querySelector('.ws-viewer iframe.page-frame')
    expect(frames()).toHaveLength(1)
    expect(viewerFrame()?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://report/')
    const fullScreen = () => act(() => [...host.querySelectorAll<HTMLButtonElement>('.ws-viewer-head button')].find(b => b.textContent === 'Full Screen')!.click())

    fullScreen()
    await settle()
    expect(document.querySelector('.page-full')).not.toBeNull()
    expect(frames()).toHaveLength(1)
    expect(viewerFrame()).toBeNull()
    expect(document.querySelector('.page-full iframe.page-frame')?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://report/')
    act(() => ([...document.querySelectorAll('.page-full button')].find(b => b.textContent === 'Done') as HTMLButtonElement).click())
    await settle()
    expect(document.querySelector('.page-full')).toBeNull()
    expect(frames()).toHaveLength(1)
    expect(viewerFrame()?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://report/')

    fullScreen()
    await settle()
    expect(frames()).toHaveLength(1)
    expect(viewerFrame()).toBeNull()
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    await settle()
    expect(document.querySelector('.page-full')).toBeNull()
    expect(frames()).toHaveLength(1)
    expect(viewerFrame()?.getAttribute('src')?.split('?')[0]).toBe('conduit-page://report/')
    act(() => root.unmount())
    host.remove()
  })
})

describe('the Artifacts page: Saved is a toggle that keeps the kind filter', () => {
  const chip = (host: HTMLElement, label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.startsWith(label))!
  const names = (host: HTMLElement) => [...host.querySelectorAll('.artifact-name')].map(n => n.textContent)
  const open = async () => {
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/artifacts/pins')
        ? {
            ok: true,
            pins: [
              { ...row('/here/sky.png', 1_000), pinned_at: 3_000 },
              { ...row('/here/notes.md', 1_000), kind: 'document', pinned_at: 2_000 }
            ]
          }
        : { ok: true, items: [row('/here/sky.png', 1_000), row('/here/other.png', 2_000), { ...row('/here/notes.md', 1_000), kind: 'document' }], next_before: null }
    )
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    return { host, root }
  }

  it('lists only the saved images under Images + Saved, and keeps Images when Saved goes off', async () => {
    const { host, root } = await open()
    act(() => chip(host, 'Images').click())
    act(() => chip(host, 'Saved').click())
    await settle()
    expect(chip(host, 'Saved').getAttribute('aria-pressed')).toBe('true')
    expect(chip(host, 'Images').getAttribute('aria-pressed')).toBe('true')
    expect(names(host)).toEqual(['sky.png'])
    act(() => chip(host, 'Saved').click())
    await settle()
    expect(chip(host, 'Saved').getAttribute('aria-pressed')).toBe('false')
    expect(chip(host, 'Images').getAttribute('aria-pressed')).toBe('true')
    expect(names(host).sort()).toEqual(['other.png', 'sky.png'])
    act(() => root.unmount())
  })

  it('changes the kind while Saved stays on, and lists every saved one under All', async () => {
    const { host, root } = await open()
    act(() => chip(host, 'Saved').click())
    await settle()
    expect(names(host).sort()).toEqual(['notes.md', 'sky.png'])
    act(() => chip(host, 'Files').click())
    await settle()
    expect(chip(host, 'Saved').getAttribute('aria-pressed')).toBe('true')
    expect(names(host)).toEqual(['notes.md'])
    act(() => root.unmount())
  })

  it('says nothing matches, not nothing saved, when the saved ones are another kind', async () => {
    const { host, root } = await open()
    act(() => chip(host, 'Links').click())
    act(() => chip(host, 'Saved').click())
    await settle()
    expect(names(host)).toEqual([])
    expect(host.textContent).toContain('Nothing here matches.')
    expect(host.textContent).not.toContain('Nothing Saved Yet')
    act(() => root.unmount())
  })

  it('keeps the Saved chip to turn Saved off when a refresh can’t read the saved set', async () => {
    const { host, root } = await open()
    act(() => chip(host, 'Images').click())
    act(() => chip(host, 'Saved').click())
    await settle()
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/artifacts/pins')) throw new Error('pins unavailable')
      return { ok: true, items: [row('/here/sky.png', 1_000), row('/here/other.png', 2_000)], next_before: null }
    })
    act(() => (host.querySelector('button[aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    const saved = chip(host, 'Saved')
    expect(saved?.getAttribute('aria-pressed')).toBe('true')
    act(() => saved.click())
    await settle()
    expect(chip(host, 'Images').getAttribute('aria-pressed')).toBe('true')
    expect(names(host).sort()).toEqual(['other.png', 'sky.png'])
    act(() => root.unmount())
  })
})

describe('the In This Chat panel filters on one row (desktop issue 1155)', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  const render = async (props: Record<string, unknown>) => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { sessionIds: ['s1'], onClose: () => {}, ...props } as never)))
    await settle()
    return { host, root }
  }
  const withWidth = async <T>(width: number, run: () => Promise<T>) => {
    const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => width })
    try {
      return await run()
    } finally {
      if (was) Object.defineProperty(HTMLElement.prototype, 'clientWidth', was)
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    }
  }

  beforeEach(() => http.mockImplementation(async () => ({ ok: true, items: [row('/here/a.png', 5_000)], next_before: null })))

  it('puts the kind menu and the Show missing toggle in the panel row, icons only when narrow, and Refresh and Close beside the tabs', async () => {
    const { host, root } = await withWidth(300, () => render({ tabs: createElement('div', { className: 'tabs-stub' }) }))
    const row = host.querySelector('.artifact-filter-row')
    expect(row?.querySelector('.artifact-kind')).not.toBeNull()
    expect(host.querySelector('.artifact-chips, .artifact-chip')).toBeNull()
    const missing = row?.querySelector<HTMLButtonElement>('.artifact-toggle[title="Show Missing Files"]')
    expect(missing?.getAttribute('aria-label')).toBe('Show Missing Files')
    expect(missing?.classList.contains('labelled')).toBe(false)
    // Under the tabs, no heading of its own: Close is on the tabs' row.
    expect(host.querySelector('.panel-tab-row .tabs-stub')).not.toBeNull()
    expect(host.querySelector('.panel-tab-row [aria-label="Close"]')).not.toBeNull()
    expect(host.querySelector('.ws-head')).toBeNull()
    act(() => root.unmount())
  })

  it('names its toggles beside their icons from 440 px, and keeps its heading without tabs', async () => {
    const { host, root } = await withWidth(480, () => render({}))
    const missing = host.querySelector<HTMLButtonElement>('.artifact-filter-row .artifact-toggle[title="Show Missing Files"]')
    expect(missing?.classList.contains('labelled')).toBe(true)
    expect(missing?.textContent).toBe('Show missing')
    expect(host.querySelector('.ws-head')).not.toBeNull()
    act(() => root.unmount())
  })
})

describe('a chat’s own list gives each row the time it was created (desktop issue 1404)', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  // The phone's row time in a chat's sheet: the hour and minute, its day heading above it carrying the date.
  const clock = (ms: number) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(ms)
  const FIRST = Date.UTC(2026, 11, 6, 8, 5)
  const SECOND = Date.UTC(2026, 11, 6, 15, 40)
  const render = async (props: Record<string, unknown>) => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { sessionIds: [], onClose: () => {}, ...props } as never)))
    await settle()
    return { host, root }
  }
  const metas = (host: HTMLElement) => [...host.querySelectorAll('.artifact-meta')].map(n => n.textContent ?? '')
  const twoToday = async () => ({ ok: true, items: [row('/here/first.png', SECOND / 1000), row('/here/second.png', FIRST / 1000)], next_before: null })

  beforeEach(() => http.mockImplementation(twoToday))

  it('gives the hour and minute under the day heading, where every chat’s page gives the chat', async () => {
    const chat = await render({ sessionIds: ['s1'] })
    expect(metas(chat.host)).toHaveLength(2)
    // Each row its own time, in the order the list came, so two files of the same day are told apart.
    expect(metas(chat.host)[0]).toContain(clock(SECOND))
    expect(metas(chat.host)[1]).toContain(clock(FIRST))
    // The chat is the one on screen: its name would say nothing.
    expect(metas(chat.host).some(meta => meta.includes('Chat'))).toBe(false)
    act(() => chat.root.unmount())

    const page = await render({ page: true, sessionIds: [] })
    expect(metas(page.host)).toHaveLength(2)
    // Every chat's page names the chat, as the phone does, and gives no time.
    expect(metas(page.host)[0]).toContain('Chat')
    expect(metas(page.host).some(meta => meta.includes(clock(SECOND)) || meta.includes(clock(FIRST)))).toBe(false)
    act(() => page.root.unmount())
  })

  it('gives a saved row the time it was saved, the day its heading says', async () => {
    // Made on the 1st, saved today: Saved groups by the save, so the row's time is the save's too.
    const MADE = Date.UTC(2026, 11, 1, 8, 5)
    const SAVED = Date.UTC(2026, 11, 6, 15, 40)
    http.mockImplementation(async (method?: string, path?: string) => {
      if (path?.includes('/artifacts/pins')) return method === 'POST' ? { ok: true } : { ok: true, pins: [{ ...row('/here/made.png', MADE / 1000), pinned_at: SAVED / 1000 }] }
      if (path?.includes('/artifacts')) return { ok: true, items: [row('/here/made.png', MADE / 1000)], next_before: null }
      return { ok: true }
    })
    const { host, root } = await render({ sessionIds: ['s1'] })
    act(() => host.querySelector<HTMLButtonElement>('.artifact-toggle[title="Only what you saved"]')!.click())
    await settle()
    const shown = metas(host)
    expect(shown).toHaveLength(1)
    expect(shown[0]).toContain(clock(SAVED))
    expect(shown[0]).not.toContain(clock(MADE))
    act(() => root.unmount())
  })
})

describe('the Artifacts page: Videos and Audios wait for the host groups', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  const KIND_NAMES = ['All', 'Images', 'Videos', 'Audios', 'Pages', 'Files', 'Links']
  const chips = (host: HTMLElement) =>
    [...host.querySelectorAll('.artifact-chips button')]
      .map(button => button.textContent?.trim() ?? '')
      .filter(label => KIND_NAMES.includes(label))
  const draw = async (props: Record<string, unknown> = {}) => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props } as never)))
    await settle()
    return { host, root }
  }
  const caps = (capabilities: string[]) => ({ ok: true, version: '0.241.3', capabilities })

  it('offers Videos and Audios where this host reports them, and keeps the five where it does not', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts', 'artifact-video-audio']) : { ok: true, items: [], next_before: null }
    )
    const serving = await draw()
    expect(chips(serving.host)).toEqual(['All', 'Images', 'Videos', 'Audios', 'Pages', 'Files', 'Links'])
    act(() => serving.root.unmount())

    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts']) : { ok: true, items: [], next_before: null }
    )
    const older = await draw()
    expect(chips(older.host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])
    act(() => older.root.unmount())
  })

  it('keeps them hidden while a live host in the group has an older plugin', async () => {
    const far = 'https://far-without-kinds.example'
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts', 'artifact-video-audio']) : { ok: true, items: [], next_before: null }
    )
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) =>
        path === '/api/profiles'
          ? { ok: true, result: { profiles: [{ name: 'default' }] } }
          : path.includes('/capabilities')
            ? { ok: true, result: caps(['artifacts']) }
            : { ok: true, result: { ok: true, items: [], next_before: null } }
    }
    const { host, root } = await draw({
      kept: [{ url: far, state: 'live' }],
      dashboards: [
        { url: 'https://here.example', name: 'Here', badge: null },
        { url: far, name: 'Far', badge: null }
      ]
    })
    expect(chips(host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])
    act(() => root.unmount())
  })

  it("hides them after a profile switch until the new profile answers (desktop#1419)", async () => {
    let answerSecond: (value: unknown) => void = () => {}
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities')
        ? path.includes('profile=second')
          ? new Promise(resolve => (answerSecond = resolve))
          : caps(['artifacts', 'artifact-video-audio'])
        : { ok: true, items: [], next_before: null }
    )
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    const render = (profile: string) =>
      act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], profile } as never)))
    render('first')
    await settle()
    expect(chips(host)).toEqual(['All', 'Images', 'Videos', 'Audios', 'Pages', 'Files', 'Links'])
    const videos = [...host.querySelectorAll<HTMLButtonElement>('.artifact-chips button')].find(button => button.textContent === 'Videos')!
    act(() => videos.click())
    await settle()

    http.mockClear()
    render('second')
    await settle()
    // Not even the render the switch hides the chips in asks the new profile for videos.
    expect(http.mock.calls.map(c => String(c[1])).filter(path => path.includes('profile=second') && /kind=(videos|audios)/.test(path))).toEqual([])
    expect(chips(host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])
    await act(async () => answerSecond(caps(['artifacts'])))
    await settle()
    expect(chips(host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])
    act(() => root.unmount())
  })

  it("asks a far host again after a read that couldn't tell, instead of hiding them for minutes (desktop#1418)", async () => {
    const far = 'https://far-briefly-away.example'
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts', 'artifact-video-audio']) : { ok: true, items: [], next_before: null }
    )
    let away = true
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) =>
        path === '/api/profiles'
          ? { ok: true, result: { profiles: [{ name: 'default' }] } }
          : path.includes('/capabilities')
            ? away
              ? { ok: false, error: 'Not connected to that Hermes.' }
              : { ok: true, result: caps(['artifacts', 'artifact-video-audio']) }
            : { ok: true, result: { ok: true, items: [], next_before: null } }
    }
    const { host, root } = await draw({
      kept: [{ url: far, state: 'live' }],
      dashboards: [
        { url: 'https://here.example', name: 'Here', badge: null },
        { url: far, name: 'Far', badge: null }
      ]
    })
    expect(chips(host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])

    away = false
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click())
    await settle()
    expect(chips(host)).toEqual(['All', 'Images', 'Videos', 'Audios', 'Pages', 'Files', 'Links'])
    act(() => root.unmount())
  })

  it('goes back to All when Refresh finds the host no longer serves them', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts', 'artifact-video-audio']) : { ok: true, items: [], next_before: null }
    )
    const { host, root } = await draw()
    const videos = [...host.querySelectorAll<HTMLButtonElement>('.artifact-chips button')].find(button => button.textContent === 'Videos')!
    act(() => videos.click())
    expect(videos.getAttribute('aria-pressed')).toBe('true')

    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities') ? caps(['artifacts']) : { ok: true, items: [], next_before: null }
    )
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click())
    await settle()
    expect(chips(host)).toEqual(['All', 'Images', 'Pages', 'Files', 'Links'])
    const all = [...host.querySelectorAll('.artifact-chips button')].find(button => button.textContent === 'All')!
    expect(all.getAttribute('aria-pressed')).toBe('true')
    act(() => root.unmount())
  })
})

describe('the Artifacts page: video previews', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  // happy-dom's IntersectionObserver never fires; with none, useSeen reads at once.
  beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined))
  afterEach(() => vi.unstubAllGlobals())
  const video = (path: string, size: number) => ({ ...row(path, 5_000), kind: 'video', size })
  const renderPage = async () => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    return { host, root }
  }
  const served = { ok: true, version: '0.241.3', capabilities: ['artifacts'] }

  it('reads nothing and keeps the glyph for a file over the preview limit', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities')
        ? served
        : { ok: true, items: [video('/here/big.mp4', 17 * 1024 * 1024)], next_before: null }
    )
    const { host, root } = await renderPage()
    expect(host.querySelector('.artifact-thumb img')).toBeNull()
    expect(http.mock.calls.some(c => String(c[1]).includes('read-data-url'))).toBe(false)
    act(() => root.unmount())
  })

  it('keeps the glyph when the read fails', async () => {
    http.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/capabilities')) return served
      if (path.includes('read-data-url')) throw new Error('no')
      return { ok: true, items: [video('/here/clip.mp4', 1_024)], next_before: null }
    })
    const { host, root } = await renderPage()
    expect(http.mock.calls.some(c => String(c[1]).includes('read-data-url'))).toBe(true)
    expect(host.querySelector('.artifact-thumb img')).toBeNull()
    act(() => root.unmount())
  })
})

describe('the Artifacts page: a PDF’s first page (desktop#1420)', () => {
  const PANEL = '../src/renderer/src/components/ArtifactsPanel.tsx'
  beforeEach(() => {
    vi.stubGlobal('IntersectionObserver', undefined)
    pdfFirstPage.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())
  const doc = (path: string, size: number) => ({ ...row(path, 5_000), kind: 'document', size })
  const served = { ok: true, version: '0.241.3', capabilities: ['artifacts'] }
  const renderPage = async () => {
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ PANEL)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [] } as never)))
    await settle()
    return { host, root }
  }

  it('draws page 1 in the row from the file read, at twice the thumb’s size', async () => {
    pdfFirstPage.mockResolvedValue('data:image/png;base64,cGFnZQ==')
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities')
        ? served
        : path.includes('read-data-url')
          ? { data_url: 'data:application/pdf;base64,JVBERi0=' }
          : { ok: true, items: [doc('/here/report.pdf', 2_048)], next_before: null }
    )
    const { host, root } = await renderPage()
    await settle()
    expect(pdfFirstPage).toHaveBeenCalledWith('data:application/pdf;base64,JVBERi0=', 96, expect.anything())
    expect(host.querySelector('.artifact-pdf-page img')?.getAttribute('src')).toBe('data:image/png;base64,cGFnZQ==')
    act(() => root.unmount())
  })

  it('keeps the document glyph when the page can’t be drawn, for a file over the limit, and for a document that isn’t a PDF', async () => {
    http.mockImplementation(async (_method: string, path: string) =>
      path.includes('/capabilities')
        ? served
        : path.includes('read-data-url')
          ? { data_url: 'data:application/pdf;base64,JVBERi0=' }
          : { ok: true, items: [doc('/here/broken.pdf', 1_024), doc('/here/huge.pdf', 17 * 1024 * 1024), doc('/here/notes.docx', 1_024)], next_before: null }
    )
    const { host, root } = await renderPage()
    await settle()
    expect(host.querySelector('.artifact-thumb img')).toBeNull()
    const reads = http.mock.calls.filter(c => String(c[1]).includes('read-data-url')).map(c => String(c[1]))
    expect(reads.some(path => path.includes('broken.pdf'))).toBe(true)
    expect(reads.some(path => path.includes('huge.pdf') || path.includes('notes.docx'))).toBe(false)
    act(() => root.unmount())
  })
})

describe('editing an artifact from In This Chat and the Artifacts page (desktop issue 1043)', () => {
  const draw = async (items: unknown[], answer: (method: string, path: string, body?: unknown) => unknown, props: Record<string, unknown> = {}) => {
    http.mockImplementation(async (method: string, path: string, body?: unknown) =>
      path.includes('/capabilities') ? { ok: true, version: '0.250.1', capabilities: ['artifacts', 'workspace-files'] } : answer(method, path, body) ?? { ok: true, items, next_before: null }
    )
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    const host = document.createElement('div')
    const root = createRoot(host)
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: [], ...props } as never)))
    await settle()
    return { host, root }
  }
  const openRow = async (host: HTMLElement, name: string) => {
    const found = [...host.querySelectorAll('.artifact-row')].find(r => r.querySelector('.artifact-name')?.textContent === name)!
    act(() => found.querySelector<HTMLButtonElement>('.artifact-main')!.click())
    await settle()
  }
  const button = (host: HTMLElement, label: string) => [...host.querySelectorAll<HTMLButtonElement>('.ws-viewer-head button')].find(b => b.textContent === label)

  it.each([false, true])('only offers a table for a complete artifact (truncated=%s)', async truncated => {
    const text = 'Name,Amount\n"<img src=x>",=1+2'
    const { host, root } = await draw([{ ...row('/r/data.csv', 5_000), kind: 'document' }], (_method, path) =>
      path.includes('read-text') ? { text, truncated } : undefined
    )
    await openRow(host, 'data.csv')
    if (truncated) {
      expect(host.querySelector('table')).toBeNull()
      expect(host.textContent).toContain('Only the start of this file is shown.')
    } else {
      expect(host.querySelector('tbody td')?.textContent).toBe('<img src=x>')
      expect(host.querySelector('tbody img')).toBeNull()
      expect(host.querySelector('tbody td:last-child')?.textContent).toBe('=1+2')
      act(() => host.querySelector<HTMLButtonElement>('.dt-tools button')!.click())
    }
    expect(host.querySelector('pre.artifact-text')?.textContent).toBe(text)
    act(() => root.unmount())
  })

  it('draws a table for an artifact on another dashboard too, read through that dashboard', async () => {
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) =>
        path === '/api/profiles'
          ? { ok: true, result: { profiles: [{ name: 'default' }] } }
          : { ok: true, result: path.includes('read-text') ? { text: 'Name,Amount\nFar,2' } : { ok: true, items: [{ ...row('/far/data.csv', 1_000), kind: 'document' }], next_before: null } }
    }
    const { host, root } = await draw([], () => undefined, {
      kept: [{ url: FAR, state: 'live' }],
      dashboards: [
        { url: 'https://here.example', name: 'Here', badge: null },
        { url: FAR, name: 'Far', badge: null }
      ]
    })
    await openRow(host, 'data.csv')
    expect([...host.querySelectorAll('tbody td')].map(cell => cell.textContent)).toEqual(['Far', '2'])
    act(() => root.unmount())
  })

  it('keeps a table’s filter and sort through an edit, and starts over when the file is opened again', async () => {
    let text = 'Name,Cost\nA,3\nB,2'
    const { host, root } = await draw([{ ...row('/r/data.csv', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'data.csv', path: '/r/data.csv', mtime: 100 }] }
      if (path.includes('/workspace/save')) {
        text = (body as { content: string }).content
        return { ok: true, entry: { mtime: 200 } }
      }
      return path.includes('read-text') ? { text } : undefined
    })
    await openRow(host, 'data.csv')
    const search = () => host.querySelector<HTMLInputElement>('.dt-tools input[type=search]')!
    const names = () => [...host.querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)
    act(() => host.querySelectorAll<HTMLButtonElement>('.dt-scroll thead button')[1].click())
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), 'b')
      search().dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button(host, 'Edit')!.click())
    await settle()
    expect(host.querySelector('.dt-tools')).toBeNull()
    act(() => {
      const field = host.querySelector<HTMLTextAreaElement>('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Name,Cost\nA,3\nB,2\nBee,1')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button(host, 'Save')!.click())
    await settle()
    expect(search().value).toBe('b')
    expect(names()).toEqual(['Bee', 'B'])
    act(() => host.querySelector<HTMLButtonElement>('.ws-viewer-head [aria-label="Back"]')!.click())
    await settle()
    await openRow(host, 'data.csv')
    expect(search().value).toBe('')
    expect(names()).toEqual(['A', 'B', 'Bee'])
    act(() => root.unmount())
  })

  it('closes a file left open when the panel moves to another chat, so its Edit can’t save it there', async () => {
    const { host, root } = await draw([{ ...row('/r/notes.md', 5_000), kind: 'document' }], (_method, path) =>
      path.includes('read-text') ? { text: '# Notes' } : undefined
    )
    await openRow(host, 'notes.md')
    expect(host.querySelector('.ws-viewer')).not.toBeNull()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['other-chat'] } as never)))
    await settle()
    expect(host.querySelector('.ws-viewer')).toBeNull()
    act(() => root.unmount())
  })

  it('drops a failed edit’s note, and the edit still on its way, when the panel moves to another chat', async () => {
    let failRead: ((e: Error) => void) | null = null
    const { host, root } = await draw([{ ...row('/r/notes.md', 5_000), kind: 'document' }], (_method, path) => {
      if (path.includes('/workspace/list')) return new Promise((_resolve, reject) => (failRead = reject))
      if (path.includes('read-text')) return { text: '# Notes' }
      return undefined
    })
    await openRow(host, 'notes.md')
    act(() => button(host, 'Edit')!.click())
    await settle()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['other-chat'] } as never)))
    await settle()
    // The first chat's edit fails after the move: its note doesn't land in this chat's panel, nor does its viewer open.
    act(() => failRead!(new Error('read failed')))
    await settle()
    expect(host.querySelector('.ws-viewer')).toBeNull()
    expect(host.querySelector('.model-note')?.textContent ?? '').not.toContain('read failed')
    act(() => root.unmount())
  })

  it('drops the last chat’s note when the panel moves to another chat', async () => {
    const { host, root } = await draw(
      [{ ...row('/r/notes.md', 5_000), kind: 'document' }],
      (_method, path) => (path.includes('read-data-url') ? { data_url: null } : undefined),
      { sessionIds: ['chat-a'] }
    )
    // A download with no data to save leaves its note in this chat's panel.
    act(() => host.querySelector<HTMLButtonElement>('.artifact-actions button[aria-label="Download"]')!.click())
    await settle()
    expect(host.querySelector('.model-note')).not.toBeNull()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['chat-b'] } as never)))
    await settle()
    expect(host.querySelector('.model-note')).toBeNull()
    act(() => root.unmount())
  })

  it('posts no download failure into the next chat’s panel when the panel moves first', async () => {
    let failDownload: ((e: Error) => void) | null = null
    const { host, root } = await draw(
      [{ ...row('/r/notes.md', 5_000), kind: 'document' }],
      (_method, path) =>
        path.includes('read-data-url') ? new Promise((_resolve, reject) => (failDownload = reject)) : undefined,
      { sessionIds: ['chat-a'] }
    )
    act(() => host.querySelector<HTMLButtonElement>('.artifact-actions button[aria-label="Download"]')!.click())
    await settle()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['chat-b'] } as never)))
    await settle()
    // The first chat's download fails after the move: this chat's panel shows no note.
    act(() => failDownload!(new Error('download failed')))
    await settle()
    expect(host.querySelector('.model-note')).toBeNull()
    act(() => root.unmount())
  })

  it('posts no save failure into the next chat’s panel when the panel moves first', async () => {
    let failPin: ((e: Error) => void) | null = null
    const { host, root } = await draw(
      [{ ...row('/r/notes.md', 5_000), kind: 'document' }],
      (method, path) => {
        if (!path.includes('/artifacts/pins')) return undefined
        return method === 'POST' ? new Promise((_resolve, reject) => (failPin = reject)) : { ok: true, pins: [] }
      },
      { sessionIds: ['chat-a'] }
    )
    act(() => host.querySelector<HTMLButtonElement>('.artifact-actions button[aria-label="Save"]')!.click())
    await settle()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['chat-b'] } as never)))
    await settle()
    // The pin POST fails after the chat-to-chat move: this chat's panel shows no note.
    act(() => failPin!(new Error('save failed')))
    await settle()
    expect(host.querySelector('.model-note')).toBeNull()
    act(() => root.unmount())
  })

  it('reads the saved set again, so the star shows the save, when a save lands after a chat-to-chat move', async () => {
    let finishPin: (() => void) | null = null
    let pins: unknown[] = []
    const { host, root } = await draw(
      [{ ...row('/r/notes.md', 5_000), kind: 'document' }],
      (method, path) => {
        if (!path.includes('/artifacts/pins')) return undefined
        if (method === 'POST') return new Promise<void>(resolve => (finishPin = resolve))
        return { ok: true, pins }
      },
      { sessionIds: ['chat-a'] }
    )
    expect(host.querySelector('.artifact-actions button[aria-label="Save"]')).not.toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.artifact-actions button[aria-label="Save"]')!.click())
    await settle()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    // The panel isn't keyed by chat: only the chats moved, this dashboard's and profile's saved set is the same.
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['chat-b'] } as never)))
    await settle()
    const reads = () => http.mock.calls.filter(c => c[0] === 'GET' && String(c[1]).includes('/artifacts/pins')).length
    const before = reads()
    // The pin POST lands after the move; the host holds it now, so this panel reads its saved set again.
    pins = [{ ...row('/r/notes.md', 5_000), pinned_at: 3_000 }]
    act(() => finishPin!())
    await settle()
    expect(reads()).toBeGreaterThan(before)
    expect(host.querySelector('.artifact-actions button[aria-label="Remove from Saved"]')).not.toBeNull()
    expect(host.querySelector('.artifact-actions button[aria-label="Save"]')).toBeNull()
    act(() => root.unmount())
  })

  it('reads the saved set again, so the star clears, when a removal lands after a chat-to-chat move', async () => {
    let finishRemove: (() => void) | null = null
    let pins = [{ ...row('/r/notes.md', 5_000), pinned_at: 3_000 }]
    const { host, root } = await draw(
      [{ ...row('/r/notes.md', 5_000), kind: 'document' }],
      (method, path) => {
        if (!path.includes('/artifacts/pins')) return undefined
        if (method === 'DELETE') return new Promise<void>(resolve => (finishRemove = resolve))
        return { ok: true, pins }
      },
      { sessionIds: ['chat-a'] }
    )
    expect(host.querySelector('.artifact-actions button[aria-label="Remove from Saved"]')).not.toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.artifact-actions button[aria-label="Remove from Saved"]')!.click())
    await settle()
    const path = '../src/renderer/src/components/ArtifactsPanel.tsx'
    const { ArtifactsPanel } = (await import(/* @vite-ignore */ path)) as { ArtifactsPanel: unknown }
    act(() => root.render(createElement(ArtifactsPanel as never, { page: true, sessionIds: ['chat-b'] } as never)))
    await settle()
    const reads = () => http.mock.calls.filter(c => c[0] === 'GET' && String(c[1]).includes('/artifacts/pins')).length
    const before = reads()
    // The pin DELETE lands after the move; the host holds the removal, so its saved set is read again.
    pins = []
    act(() => finishRemove!())
    await settle()
    expect(reads()).toBeGreaterThan(before)
    expect(host.querySelector('.artifact-actions button[aria-label="Save"]')).not.toBeNull()
    expect(host.querySelector('.artifact-actions button[aria-label="Remove from Saved"]')).toBeNull()
    act(() => root.unmount())
  })

  it('offers no Edit on another profile’s row, whose plugin this one’s status doesn’t speak for', async () => {
    const { host, root } = await draw([], (_method, path) => {
      if (path.includes('/artifacts/pins')) return { ok: true, pins: [] }
      if (path.includes('read-text')) return { text: '# Atlas' }
      if (path.includes('profile=atlas')) return { ok: true, items: [{ ...row('/atlas/notes.md', 5_000), kind: 'document' }], next_before: null }
      return undefined
    }, { otherStores: [{ profile: 'atlas', ids: [], label: 'Atlas' }] })
    await openRow(host, 'notes.md')
    expect(host.querySelector('.ws-viewer')).not.toBeNull()
    expect(button(host, 'Download')).toBeDefined()
    expect(button(host, 'Edit')).toBeUndefined()
    act(() => root.unmount())
  })

  it('edits the original through its folder, saving over the version it read', async () => {
    let text = '# Notes\n\n- one'
    let mtime = 100
    const saves: Record<string, unknown>[] = []
    const { host, root } = await draw([{ ...row('/r/notes.md', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'notes.md', path: '/r/notes.md', mtime }, { name: 'other.md', path: '/r/other.md', mtime: 7 }] }
      if (path.includes('/workspace/save')) {
        saves.push(body as Record<string, unknown>)
        text = (body as { content: string }).content
        mtime = 200
        return { ok: true, entry: { mtime } }
      }
      if (path.includes('read-text') && path.includes('notes.md')) return { text }
      return undefined
    })
    await openRow(host, 'notes.md')
    act(() => button(host, 'Edit')!.click())
    await settle()
    expect(http.mock.calls.some(c => String(c[1]).includes('/workspace/list?root=%2Fr&path=%2Fr'))).toBe(true)
    const editor = host.querySelector<HTMLTextAreaElement>('.ws-viewer textarea.ws-editor')!
    expect(editor.value).toBe('# Notes\n\n- one')
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setter.call(editor, '# Notes\n\n- one\n- two')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button(host, 'Save')!.click())
    await settle()
    expect(saves).toEqual([{ root: '/r', path: '/r/notes.md', content: '# Notes\n\n- one\n- two', expected_mtime: 100 }])
    expect(host.querySelector('.ws-viewer textarea')).toBeNull()
    expect(host.querySelectorAll('.ws-viewer .ws-markdown li')).toHaveLength(2)
    // The next save goes over the version this one wrote.
    act(() => button(host, 'Edit')!.click())
    await settle()
    act(() => button(host, 'Save')!.click())
    await settle()
    expect(saves[1]?.expected_mtime).toBe(200)
    act(() => root.unmount())
  })

  it('keeps an undo unsaved when the save timed out but landed (hermes-conduit#5372)', async () => {
    let text = 'before'
    let mtime = 100
    let answer: (() => void) | null = null
    const saves: { content: string; expected_mtime?: number }[] = []
    const { host, root } = await draw([{ ...row('/r/notes.txt', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'notes.txt', path: '/r/notes.txt', mtime }] }
      if (path.includes('/workspace/save')) {
        saves.push(body as { content: string; expected_mtime?: number })
        const land = () => {
          text = saves.at(-1)!.content
          mtime += 100
          return { ok: true, entry: { mtime } }
        }
        if (saves.length > 1) return land()
        return new Promise((_, reject) => {
          answer = () => {
            land()
            reject(Object.assign(new Error('The host took too long to answer.'), { code: 504 }))
          }
        })
      }
      if (path.includes('read-text')) return { text }
      return undefined
    })
    const type = (words: string) => {
      const editor = host.querySelector<HTMLTextAreaElement>('textarea.ws-editor')!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, words)
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    try {
      await openRow(host, 'notes.txt')
      act(() => button(host, 'Edit')!.click())
      await settle()
      type('after')
      act(() => button(host, 'Save')!.click())
      await settle()
      type('before')
      act(() => answer!())
      await settle()
      for (const leave of ['Cancel', '‹']) {
        act(() => button(host, leave)!.click())
        await settle()
        act(() => { expect(cancelFrontDialog()).toBe(true) })
        await settle()
        expect(host.querySelector<HTMLTextAreaElement>('textarea.ws-editor')?.value).toBe('before')
      }
      act(() => button(host, 'Save')!.click())
      await settle()
      expect(saves.map(s => [s.content, s.expected_mtime])).toEqual([['after', 100], ['before', 200]])
      expect(text).toBe('before')
      expect(host.querySelector('textarea.ws-editor')).toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })

  it('keeps the first Markdown edit when Edit is triggered twice during a slow read', async () => {
    const content = '# Notes'
    const reads: ((value: { text: string }) => void)[] = []
    let editing = false
    const { host, root } = await draw([{ ...row('/r/notes.md', 5_000), kind: 'document' }], (_method, path) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'notes.md', path: '/r/notes.md', mtime: 100 }] }
      if (path.includes('read-text')) return editing
        ? new Promise<{ text: string }>(resolve => reads.push(resolve))
        : { text: content }
      return undefined
    })
    try {
      await openRow(host, 'notes.md')
      editing = true
      const edit = button(host, 'Edit')!
      act(() => { edit.click(); edit.click() })
      await settle()
      expect(reads).toHaveLength(1)
      expect(button(host, 'Edit')!.disabled).toBe(true)
      // A read that fails hands Edit back, and the next one opens the editor.
      await act(async () => reads[0]!(Promise.reject(new Error('offline')) as never))
      await settle()
      expect(host.querySelector('.document-editor')).toBeNull()
      expect(button(host, 'Edit')!.disabled).toBe(false)
      act(() => button(host, 'Edit')!.click())
      await settle()
      expect(reads).toHaveLength(2)
      await act(async () => reads[1]!({ text: content }))
      const editor = host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setter.call(editor, '# My unsaved heading')
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(editor.value).toBe('# My unsaved heading')
      expect(host.querySelector('.document-editor-preview')?.textContent).toContain('My unsaved heading')
    } finally {
      act(() => root.unmount())
    }
  })

  it('formats and previews Markdown as a draft before explicitly saving and reopening', async () => {
    let text = '# Planning\n\nA budget.'
    let mtime = 100
    const saves: unknown[] = []
    const { host, root } = await draw([{ ...row('/r/plan.md', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'plan.md', path: '/r/plan.md', mtime }] }
      if (path.includes('/workspace/save')) {
        saves.push(body)
        text = (body as { content: string }).content
        mtime += 10
        return { ok: true, entry: { mtime } }
      }
      if (path.includes('read-text')) return { text }
      return undefined
    })
    try {
      await openRow(host, 'plan.md')
      act(() => button(host, 'Edit')!.click())
      await settle()
      const editor = host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!
      const begin = editor.value.indexOf('budget')
      editor.setSelectionRange(begin, begin + 6)
      const bold = [...host.querySelectorAll<HTMLButtonElement>('.document-editor-format button')].find(b => b.textContent === 'Bold')!
      act(() => bold.click())
      expect(host.querySelector('.document-editor-preview strong')?.textContent).toBe('budget')
      expect(saves).toHaveLength(0)
      act(() => button(host, 'Save')!.click())
      await settle()
      expect(saves).toEqual([{ root: '/r', path: '/r/plan.md', content: '# Planning\n\nA **budget**.', expected_mtime: 100 }])
      act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Back"]')!.click())
      await openRow(host, 'plan.md')
      expect(host.querySelector('.ws-markdown strong')?.textContent).toBe('budget')
    } finally {
      act(() => root.unmount())
    }
  })

  it.each(['changed back to the original', 'changed again'])('asks before Back drops words %s while a save still carries others', async words => {
    const saves: string[] = []
    let finish!: () => void
    const { host, root } = await draw([{ ...row('/r/notes.txt', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'notes.txt', path: '/r/notes.txt', mtime: 100 }] }
      if (path.includes('read-text')) return { text: 'original' }
      if (path.includes('/workspace/save')) {
        saves.push((body as { content: string }).content)
        return new Promise(resolve => (finish = () => resolve({ ok: true, entry: { mtime: 200 } })))
      }
      return undefined
    })
    const editor = () => host.querySelector<HTMLTextAreaElement>('.ws-viewer textarea.ws-editor')
    const type = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor(), text)
        editor()!.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const kept = words === 'changed again' ? 'changed again' : 'original'
    try {
      await openRow(host, 'notes.txt')
      act(() => button(host, 'Edit')!.click())
      await settle()
      type('changed')
      act(() => button(host, 'Save')!.click())
      await settle()
      type(kept)
      act(() => button(host, '‹')!.click())
      await settle()
      act(() => { expect(cancelFrontDialog()).toBe(true) })
      await settle()
      expect(editor()?.value).toBe(kept)
      await act(async () => finish())
      await settle()
      expect(editor()?.value).toBe(kept)
      act(() => button(host, 'Save')!.click())
      await settle()
      expect(saves).toEqual(['changed', kept])
    } finally {
      act(() => root.unmount())
    }
  })

  it('goes Back without a question when the running save carries the words shown', async () => {
    const { host, root } = await draw([{ ...row('/r/notes.txt', 5_000), kind: 'document' }], (_method, path) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'notes.txt', path: '/r/notes.txt', mtime: 100 }] }
      if (path.includes('read-text')) return { text: 'original' }
      return path.includes('/workspace/save') ? new Promise(() => {}) : undefined
    })
    try {
      await openRow(host, 'notes.txt')
      act(() => button(host, 'Edit')!.click())
      await settle()
      act(() => button(host, 'Save')!.click())
      await settle()
      act(() => button(host, '‹')!.click())
      await settle()
      expect(cancelFrontDialog()).toBe(false)
      expect(host.querySelector('.ws-viewer')).toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })

  it('keeps a stale Markdown edit without overwriting the file when Replace is declined', async () => {
    const saves: unknown[] = []
    const { host, root } = await draw([{ ...row('/r/plan.md', 5_000), kind: 'document' }], (_method, path, body) => {
      if (path.includes('/workspace/list')) return { entries: [{ name: 'plan.md', path: '/r/plan.md', mtime: 100 }] }
      if (path.includes('read-text')) return { text: 'budget' }
      if (path.includes('/workspace/save')) {
        saves.push(body)
        throw Object.assign(new Error('File changed'), { code: 409 })
      }
      return undefined
    })
    try {
      await openRow(host, 'plan.md')
      act(() => button(host, 'Edit')!.click())
      await settle()
      const editor = host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!
      editor.setSelectionRange(0, 6)
      const format = (key: string) => act(() => {
        editor.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true }))
      })
      format('b')
      format('i')
      expect(editor.value).toBe('***budget***')
      expect(saves).toEqual([])
      format('s')
      await settle()
      act(() => { expect(cancelFrontDialog()).toBe(true) })
      await settle()
      expect(saves).toEqual([{ root: '/r', path: '/r/plan.md', content: '***budget***', expected_mtime: 100 }])
      expect(host.querySelector<HTMLTextAreaElement>('.document-editor textarea')?.value).toBe('***budget***')
      expect(button(host, 'Save')!.disabled).toBe(false)
    } finally {
      act(() => root.unmount())
    }
  })

  it('does not send a Markdown save if its original version cannot be verified', async () => {
    const { host, root } = await draw([{ ...row('/r/notes.md', 5_000), kind: 'document' }], (_method, path) => {
      if (path.includes('/workspace/list')) return { entries: [] }
      return path.includes('read-text') ? { text: '# Notes' } : undefined
    })
    try {
      await openRow(host, 'notes.md')
      act(() => button(host, 'Edit')!.click())
      await settle()
      expect(button(host, 'Save')).toBeUndefined()
      expect(host.querySelector('.document-editor')).toBeNull()
      expect(http.mock.calls.some(c => String(c[1]).includes('/workspace/save'))).toBe(false)
      expect(host.textContent).toContain("This file couldn't be opened for editing.")
    } finally {
      act(() => root.unmount())
    }
  })

  it('offers no Edit on a file the user sent or one only partly read', async () => {
    const { host, root } = await draw(
      [
        { ...row('/r/sent.md', 5_000), kind: 'document', source: 'attached' },
        { ...row('/r/long.md', 3_000), kind: 'document' }
      ],
      (_method, path) => (path.includes('read-text') ? { text: '# Text', truncated: path.includes('long.md') } : undefined)
    )
    for (const name of ['sent.md', 'long.md']) {
      await openRow(host, name)
      expect(button(host, 'Download')).toBeTruthy()
      expect(button(host, 'Edit')).toBeUndefined()
      act(() => host.querySelector<HTMLButtonElement>('.ws-viewer button[aria-label="Back"]')!.click())
      await settle()
    }
    act(() => root.unmount())
  })

  it('keeps a configuration file’s text hidden until asked for', async () => {
    const { host, root } = await draw([{ ...row('/r/settings.yaml', 5_000), kind: 'file' }], (_method, path) =>
      path.includes('read-text') ? { text: 'api_key: secret' } : undefined
    )
    await openRow(host, 'settings.yaml')
    expect(host.querySelector('.ws-viewer')?.textContent).toContain('Contents Hidden')
    expect(host.querySelector('.ws-viewer')?.textContent).not.toContain('secret')
    act(() => button(host, 'Reveal Contents')!.click())
    expect(host.querySelector('.ws-viewer pre')?.textContent).toBe('api_key: secret')
    expect(button(host, 'Hide Contents')).toBeTruthy()
    act(() => root.unmount())
  })
})
