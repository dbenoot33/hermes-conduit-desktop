import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

// Desktop issue 2651: a page that closed itself (a sign-in's popup) kept its tab, with a view that had no page any
// more, and the next time that tab was laid out Conduit's main process threw.
const electron = vi.hoisted(() => ({ windows: [] as unknown[], made: [] as unknown[] }))
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => electron.windows },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {
    page: unknown
    constructor(options: { webContents?: unknown }) {
      this.page = options.webContents
      electron.made.push(this)
    }
    // As Electron 44's: undefined once the page has closed, by the time `destroyed` is heard.
    get webContents() {
      return (this.page as { dead?: boolean } | undefined)?.dead ? undefined : this.page
    }
    setBackgroundColor = () => undefined
    setBounds = () => undefined
    setVisible = () => undefined
    setBorderRadius = () => undefined
  },
  app: { getPath: () => '/tmp/conduit-2651', getName: () => 'Conduit' },
  clipboard: {},
  session: { fromPartition: () => ({}) },
  shell: {}
}))

import { WebContentsView } from 'electron'
import { SharedBrowser } from '../src/main/sharedBrowser'

const key = 'https://hermes.example.com\u001ffurina'
const place = { x: 300, y: 40, width: 640, height: 480, covered: false }

type Opens = (details: { url: string; disposition: string }) => { createWindow(options: unknown): unknown }

class Page extends EventEmitter {
  constructor(readonly id: number) {
    super()
  }
  ipc = new EventEmitter()
  dead = false
  opens!: Opens
  isDestroyed = () => this.dead
  isFocused = () => false
  focus = vi.fn()
  setZoomFactor = vi.fn()
  getZoomFactor = () => 1
  getURL = () => 'https://a.example/'
  setWindowOpenHandler = (opens: Opens) => void (this.opens = opens)
  setBackgroundThrottling = vi.fn()
  beginFrameSubscription = vi.fn()
  endFrameSubscription = vi.fn()
  navigationHistory = { canGoBack: () => false, canGoForward: () => false }
  /** The page closes itself, or `contents.close()` does it. */
  close = vi.fn(() => {
    this.dead = true
    this.emit('destroyed')
  })
}

function setup() {
  const app = new Page(1)
  const children: unknown[] = []
  const window = Object.assign(new EventEmitter(), {
    webContents: app,
    isDestroyed: () => false,
    contentView: { addChildView: (view: unknown) => void children.push(view), removeChildView: (view: unknown) => void children.splice(children.indexOf(view), 1) }
  })
  electron.windows = [window]
  electron.made = []
  const browser = new SharedBrowser({ onState: vi.fn(), onHere: vi.fn(), onStill: vi.fn() })
  const inside = browser as unknown as { spaces: Map<string, unknown>; wire(space: unknown, tab: unknown, contents: unknown): void }
  const tab = (id: string, contents: Page) => ({ id, view: new WebContentsView({ webContents: contents } as never), url: `https://${id}.example/`, title: '', loading: false, byBot: id === 'opener', ready: true })
  const opener = new Page(7)
  const users = new Page(8)
  const tabs = [tab('opener', opener), tab('users', users)]
  const space = { key, tabs: [...tabs], activeId: 'opener', botTabId: 'opener' as string | null, presenters: new Map(), windowContents: null, attached: null, working: true, paused: false, still: null, holder: null }
  inside.spaces.set(key, space)
  inside.wire(space, tabs[0], opener)
  inside.wire(space, tabs[1], users)
  browser.present(app as never, key, place)
  /** The bot's page opens a window, as a sign-in button does. */
  const popup = () => {
    const page = new Page(9)
    opener.opens({ url: 'https://signin.example/', disposition: 'new-window' }).createWindow({ webContents: page })
    return { page, id: browser.state(key).activeId! }
  }
  const leave = () => {
    browser.setAway(key, window as never)
    browser.present(app as never, key, null)
  }
  return { browser, children, window, opener, users, tabs, popup, leave }
}

describe('a page that closes itself (desktop issue 2651)', () => {
  let it2: ReturnType<typeof setup>
  beforeEach(() => {
    vi.useFakeTimers()
    it2 = setup()
  })
  afterEach(() => vi.useRealTimers())
  const ids = () => it2.browser.state(key).tabs.map(tab => tab.id)

  it('takes its tab with it, and the page that opened it is back on screen for the user and the bot', () => {
    const { page, id } = it2.popup()
    expect(ids()).toEqual(['opener', id, 'users'])
    page.close()
    expect(ids()).toEqual(['opener', 'users'])
    expect(it2.browser.state(key)).toMatchObject({ activeId: 'opener', botTabId: 'opener' })
    expect(it2.children).toEqual([it2.tabs[0]!.view])
  })

  it('leaves nothing behind that a chat switch trips over while the bot goes on', () => {
    it2.popup().page.close()
    expect(it2.leave).not.toThrow()
    expect(it2.children).toEqual([it2.tabs[0]!.view])
    expect(it2.browser.hands(key)?.tabId).toBe('opener')
  })

  it('does the same out of view, once its chat has left the screen', () => {
    const { page } = it2.popup()
    it2.leave()
    expect(() => page.close()).not.toThrow()
    expect(ids()).toEqual(['opener', 'users'])
    expect(it2.children).toEqual([it2.tabs[0]!.view])
  })

  it('gives the bot back the page that opened it, never the tab the user is on', () => {
    const { page } = it2.popup()
    it2.browser.activate(key, 'users')
    page.close()
    expect(it2.browser.state(key)).toMatchObject({ activeId: 'users', botTabId: 'opener' })
    expect(it2.browser.hands(key)?.tabId).toBe('opener')
  })

  it('goes to the tab beside it when the page that opened it has gone too', () => {
    const { page } = it2.popup()
    it2.browser.close(key, 'opener')
    page.close()
    expect(ids()).toEqual(['users'])
    expect(it2.browser.state(key).activeId).toBe('users')
  })

  it('a tab the user closes still closes its page once, and gives way to the one after it', () => {
    const { page, id } = it2.popup()
    it2.browser.close(key, id)
    expect(page.close).toHaveBeenCalledTimes(1)
    expect(it2.browser.state(key).activeId).toBe('users')
    expect(it2.children).toEqual([it2.tabs[1]!.view])
  })
})
