// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { FunctionComponent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findPageFile, pageFilePath, type PageHttp, type PageStore } from '../src/renderer/src/state/livePages'
import { settle } from './hookHarness'

let serve: ((request: { url: string }) => Response) | null = null
vi.mock('electron', () => ({ protocol: { handle: (_scheme: string, handler: typeof serve) => (serve = handler) } }))
const { pageUrl, servePages } = await import('../src/main/pages')

afterEach(() => {
  document.body.innerHTML = ''
})

const LISTED = { ok: true, file: { path: '/root/plan.md', name: 'plan.md', exists: true } }
const answering =
  (answer: unknown): PageHttp =>
  async () => {
    if (answer instanceof Error) throw answer
    return answer
  }

describe('the file a page asks for', () => {
  it('is asked of the profile’s Artifacts, by its whole path', () => {
    expect(pageFilePath('/root/a b&c.pdf', 'furina')).toBe('/api/plugins/conduit_push/artifacts/file?path=%2Froot%2Fa+b%26c.pdf&profile=furina')
    expect(pageFilePath('/root/a.pdf', 'default')).toBe('/api/plugins/conduit_push/artifacts/file?path=%2Froot%2Fa.pdf')
  })

  it('is the listed row, or why there is none', async () => {
    const find = (answer: unknown, path: unknown = '/root/plan.md') => findPageFile(answering(answer), 'default', path)
    expect(await find(LISTED)).toEqual({ path: '/root/plan.md', name: 'plan.md' })
    // A machine of its own that didn't say whether the file is there: the list shows it as present.
    expect(await find({ ok: true, file: { path: '/root/plan.md', name: 'plan.md' } })).toEqual({ path: '/root/plan.md', name: 'plan.md' })
    expect(await find({ ok: true, file: null })).toBe('not_listed')
    expect(await find({ ok: true, file: { path: '/root/plan.md', exists: false } })).toBe('gone')
    // A plugin without the route.
    expect(await find(Object.assign(new Error('missing'), { code: 404 }))).toBe('unavailable')
    expect(await find(Object.assign(new Error('bad'), { code: 400 }))).toBe('bad_request')
    expect(await find({ ok: true })).toBe('unavailable')
    expect(await find(LISTED, 3)).toBe('bad_request')
  })
})

type Full = FunctionComponent<{ store: PageStore; id: string; title: string; onClose: () => void }>

/** A Live Page open full screen on this dashboard, or on `far`, whose host answers a file lookup with `file`. */
async function openPage(file: () => unknown, far: string | null = null) {
  const asked: string[] = []
  const closed = vi.fn()
  const saveBytes = vi.fn(async () => true)
  const answer = (path: string): unknown => {
    asked.push(path)
    if (path.includes('/artifacts/file')) return file()
    if (path.includes('read-data-url')) return { data_url: `data:text/markdown;base64,${btoa('# The plan')}` }
    if (path.includes('read-text')) return { text: '# The plan' }
    if (path.split('?')[0]!.endsWith('/html')) return '<p>page</p>'
    if (path.includes('/pages/')) return { ok: true, page: { id: 'docs', title: 'Docs', current: 1, versions: [{ n: 1 }] } }
    return { ok: true }
  }
  const outcome = async (path: string) => ({ ok: true, result: answer(path) })
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: (_method: string, path: string) => outcome(path),
    keptHttp: (_url: string, path: string) => outcome(path),
    pageUrl: async () => 'about:blank#docs',
    pageServed: async () => true,
    saveBytes
  }
  const path = '../src/renderer/src/components/LivePages.tsx'
  const { LivePageFull } = (await import(/* @vite-ignore */ path)) as { LivePageFull: Full }
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  await act(async () => root.render(createElement(LivePageFull, { store: { host: far, profile: 'default' }, id: 'docs', title: 'Docs', onClose: closed })))
  await settle()
  const replies: unknown[] = []
  const source = { postMessage: (message: { conduitPageStorageReply: unknown }) => replies.push(message.conduitPageStorageReply) }
  Object.defineProperty(document.querySelector('iframe')!, 'contentWindow', { configurable: true, value: source })
  let id = 0
  /** The page's call as its frame sends it, `clicked` as the browser says it. */
  const call = async (clicked: boolean | null, value: unknown = '/root/plan.md', extra: object = {}) => {
    const event = new MessageEvent('message', { source: source as never, data: { conduitPageStorage: { id: ++id, op: 'openFile', value, ...extra } } })
    if (clicked !== null) Object.defineProperty(event, 'userActivation', { value: { isActive: clicked } })
    await act(async () => void window.dispatchEvent(event))
    await settle()
    return replies.at(-1)
  }
  const viewer = () => document.querySelector('.file-viewer')
  const press = (name: string) => act(async () => [...viewer()!.querySelectorAll('button')].find(button => button.textContent === name)!.click())
  const lookups = () => asked.filter(path => path.includes('/artifacts/file')).length
  /** Escape pressed inside the page, as its frame reports it. */
  const escapeInPage = () => act(async () => void window.dispatchEvent(new MessageEvent('message', { source: source as never, data: { conduitPageEscape: true } })))
  return { call, escapeInPage, viewer, press, lookups, closed, saveBytes, root, asked }
}

describe('window.hermes.openFile', () => {
  it('opens a listed file over the page after a click, one at a time', async () => {
    const page = await openPage(() => LISTED)
    expect(await page.call(true)).toEqual({ id: 1, ok: true, value: null })
    expect(page.viewer()!.textContent).toContain('The plan')
    expect(await page.call(true)).toEqual({ id: 2, ok: false, error: 'busy' })
    expect(page.lookups()).toBe(1)
    // The page under the file can't close itself.
    await page.escapeInPage()
    expect(page.closed).not.toHaveBeenCalled()
    // Escape closes the file, not the page under it.
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })))
    await settle()
    expect(page.viewer()).toBeNull()
    expect(page.closed).not.toHaveBeenCalled()
    await page.escapeInPage()
    expect(page.closed).toHaveBeenCalledTimes(1)
    expect(await page.call(true)).toEqual({ id: 3, ok: true, value: null })
    act(() => page.root.unmount())
  })

  it('asks nothing of the host without a click the browser vouches for', async () => {
    const page = await openPage(() => LISTED)
    expect(await page.call(false)).toEqual({ id: 1, ok: false, error: 'not_allowed' })
    // The page's own claim counts for nothing.
    expect(await page.call(null, '/root/plan.md', { userActivation: { isActive: true } })).toEqual({ id: 2, ok: false, error: 'not_allowed' })
    expect(page.lookups()).toBe(0)
    expect(page.viewer()).toBeNull()
    act(() => page.root.unmount())
  })

  it('opens nothing for a file that isn’t listed', async () => {
    const page = await openPage(() => ({ ok: true, file: null }))
    expect(await page.call(true, '/etc/passwd')).toEqual({ id: 1, ok: false, error: 'not_listed' })
    expect(page.viewer()).toBeNull()
    expect(page.asked.some(path => path.includes('read-text'))).toBe(false)
    act(() => page.root.unmount())
  })

  it('reads another combined dashboard’s file from that host, and Download saves it', async () => {
    const page = await openPage(() => LISTED, 'https://far.example')
    expect(await page.call(true)).toEqual({ id: 1, ok: true, value: null })
    expect(page.viewer()!.textContent).toContain('The plan')
    await page.press('Download')
    await settle()
    expect(page.saveBytes).toHaveBeenCalledWith('plan.md', expect.any(ArrayBuffer))
    act(() => page.root.unmount())
  })

  it('sends the call with the browser’s word on the click, and only this call', async () => {
    const sent: [{ conduitPageStorage: { op: string; value?: string } }, unknown][] = []
    Object.defineProperty(window, 'parent', { value: { postMessage: (...args: (typeof sent)[number]) => sent.push(args) }, configurable: true })
    servePages()
    const html = await serve!({ url: pageUrl('<p>page</p>', true)! }).text()
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) if (code!.includes('conduitPageStorage')) (0, eval)(code!)
    const hermes = (window as unknown as { hermes: { openFile(path: string): Promise<void>; storage: { keys(): Promise<string[]> } } }).hermes
    const opened = hermes.openFile('/root/plan.md')
    void hermes.storage.keys()
    expect(sent[0]).toEqual([{ conduitPageStorage: { id: 1, op: 'openFile', value: '/root/plan.md' } }, { targetOrigin: '*', includeUserActivation: true }])
    expect(sent[1]![1]).toBe('*')
    window.dispatchEvent(new MessageEvent('message', { source: window.parent as never, data: { conduitPageStorageReply: { id: 1, ok: false, error: 'gone' } } }))
    await expect(opened).rejects.toThrow('gone')
  })
})
