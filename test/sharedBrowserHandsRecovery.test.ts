import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-recovery', getName: () => 'Conduit' },
  clipboard: {},
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: { fromId: () => null }
}))

import { SharedBrowser } from '../src/main/sharedBrowser'

const key = 'https://hermes.example.com\u001fdefault'

function contents(id: number) {
  return {
    id,
    on: vi.fn(),
    once: vi.fn(),
    isDestroyed: () => false,
    executeJavaScript: vi.fn(async () => ''),
    executeJavaScriptInIsolatedWorld: vi.fn(async (_world: number, _scripts: { code: string }[]) => 'hands'),
    sendInputEvent: vi.fn(),
    getZoomFactor: () => 1,
    getUserAgent: () => 'Fixture',
    setUserAgent: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    ipc: { on: vi.fn() },
    session: { getUserAgent: () => 'Fixture' },
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    isLoadingMainFrame: () => false,
    isFocused: () => false,
    stop: vi.fn(),
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    loadURL: vi.fn(async (): Promise<void> => undefined)
  }
}

/** A browser whose only tab is the bot's page on screen. */
function ready(document = 4, loads = 2) {
  const onNote = vi.fn()
  const browser = new SharedBrowser({ onState: vi.fn(), onHere: vi.fn(), onStill: vi.fn(), onNote })
  const page = contents(1)
  const view = { webContents: page, getBounds: () => ({ x: 0, y: 0, width: 640, height: 480 }) }
  const tab = {
    id: 't1',
    view,
    url: 'https://example.com/a',
    title: 'A',
    loading: false,
    byBot: true,
    ready: true,
    document,
    loads
  }
  const window = {
    isDestroyed: () => false,
    getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    webContents: { id: 99, isFocused: () => false, isDestroyed: () => false }
  }
  const space = {
    key,
    tabs: [tab],
    activeId: 't1',
    botTabId: 't1',
    presenters: new Map(),
    windowContents: null,
    attached: { window, tabId: 't1' },
    working: false,
    paused: false,
    still: null,
    holder: null
  }
  ;(browser as unknown as { spaces: Map<string, unknown> }).spaces.set(key, space)
  const emit = (event: string, ...args: unknown[]) => {
    for (const [name, listener] of page.on.mock.calls as unknown as [string, (...args: unknown[]) => void][]) {
      if (name === event) listener(...args)
    }
  }
  ;(browser as unknown as { wire(space: unknown, tab: unknown, contents: unknown): void }).wire(space, tab, page)
  const start = () => emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: tab.url })
  return { browser, space, tab, page, emit, start, onNote }
}

describe('the navigation an explicit hard reload requested', () => {
  it('reloads the page through the tab’s own reload so a page that came from a POST keeps its data', () => {
    const { browser, page, emit, start, tab } = ready()
    const reload = browser.hands(key)!.page.reload!()
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    // A fresh loadURL would send a GET of the address: what the form posted would be gone.
    expect(page.loadURL).not.toHaveBeenCalled()
    expect(page.reload).not.toHaveBeenCalled()
    expect(reload.failed()).toBe(false)
    expect(reload.document()).toBeUndefined()
    start()
    emit('dom-ready')
    emit('did-finish-load')
    expect(reload.document()).toBe(tab.document)
  })

  it('records the ready document only once its own navigation has finished loading', () => {
    const { browser, emit, start, tab } = ready()
    const reload = browser.hands(key)!.page.reload!()
    expect(reload.document()).toBeUndefined()
    start()
    emit('dom-ready')
    // The frame is in, but the load has not finished: the reload is not confirmed yet.
    expect(reload.document()).toBeUndefined()
    emit('did-finish-load')
    expect(reload.document()).toBe(tab.document)
    expect(reload.failed()).toBe(false)
  })

  it('fails when its load is aborted or replaced before finishing', () => {
    const { browser, emit, start, tab } = ready()
    const reload = browser.hands(key)!.page.reload!()
    start()
    emit('dom-ready')
    emit('did-fail-load', undefined, -3, 'ERR_ABORTED', tab.url, true)
    expect(reload.failed()).toBe(true)
    expect(reload.document()).toBeUndefined()
  })

  it('fails when another navigation replaces the one it started', () => {
    const { browser, start } = ready()
    const reload = browser.hands(key)!.page.reload!()
    start()
    expect(reload.failed()).toBe(false)
    start()
    expect(reload.failed()).toBe(true)
  })

  it('fails when the reload request throws', () => {
    const { browser, page } = ready()
    page.reloadIgnoringCache.mockImplementationOnce(() => { throw new Error('destroyed') })
    expect(browser.hands(key)!.page.reload!().failed()).toBe(true)
  })

  it('fails when the load finishes without a ready document', () => {
    const { browser, emit, start } = ready()
    const reload = browser.hands(key)!.page.reload!()
    start()
    emit('did-finish-load')
    expect(reload.failed()).toBe(true)
    expect(reload.document()).toBeUndefined()
  })

  it('refuses a user stop', () => {
    const { browser, page, emit, start, tab } = ready()
    const reload = browser.hands(key)!.page.reload!()
    start()
    browser.command(key, { kind: 'stop', tabId: 't1' })
    emit('did-fail-load', undefined, -3, 'ERR_ABORTED', tab.url, true)
    expect(page.stop).toHaveBeenCalledTimes(1)
    expect(reload.failed()).toBe(true)
  })

  it('refuses a replaced guest and a newer reload token', () => {
    const { browser, tab, page } = ready()
    const hands = browser.hands(key)!.page
    const first = hands.reload!()
    const second = hands.reload!()
    expect(first.failed()).toBe(true)
    expect(second.failed()).toBe(false)
    tab.view = { ...tab.view, webContents: contents(2) }
    expect(second.failed()).toBe(true)
    expect(browser.hands(key)!.page.reload!().failed()).toBe(false)
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(2)
  })
})

describe('one pre-input recovery reload per tab', () => {
  it('reloads the guest ignoring cache once, then refuses another automatic recovery', () => {
    const { browser, page, onNote } = ready()
    const hands = browser.hands(key)!
    expect(hands.page.recoverUnanswered?.()).toBe(true)
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(hands.page.recoverUnanswered?.()).toBe(false)
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(onNote).toHaveBeenCalledTimes(1)
  })

  it('says on the browser bar that the page was reloaded for it', () => {
    const { browser, page, onNote } = ready()
    const hands = browser.hands(key)!
    expect(hands.page.recoverUnanswered?.()).toBe(true)
    // The page is the user's too: a half-filled form can go with the reload.
    expect(onNote).toHaveBeenCalledWith(key, 'The page was reloaded because it stopped responding', 'recovery')
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
  })

  it('keeps the note off the bar while the reloaded tab sits beneath the user’s own', () => {
    const { browser, space, page, onNote } = ready()
    const bare = space as unknown as { activeId: string; attached?: unknown; beneath?: unknown; tabs: { id: string }[] }
    const win = (space as unknown as { attached: { window: unknown } }).attached.window
    bare.tabs.push({ id: 't-user' })
    bare.activeId = 't-user'
    bare.attached = undefined
    bare.beneath = { window: win, tabId: 't1', shown: true }
    const hands = browser.hands(key)!
    expect(hands.tabId).toBe('t1')
    expect(hands.page.recoverUnanswered?.()).toBe(true)
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    // The user is looking at their own tab: a note about the bot's hidden one would sit under the wrong page.
    expect(onNote).not.toHaveBeenCalled()
  })

  it('does not reload after the tab has already navigated since the page was pinned', () => {
    const { browser, tab, page, onNote } = ready()
    const hands = browser.hands(key)!
    tab.document = 5
    expect(hands.page.recoverUnanswered?.()).toBe(false)
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled()
    expect(onNote).not.toHaveBeenCalled()
  })

  it('refuses recovery when only the load count moved without a new pinned document', () => {
    const { browser, tab, page } = ready()
    const hands = browser.hands(key)!
    tab.loads = 3
    expect(hands.page.recoverUnanswered?.()).toBe(false)
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled()
  })

  it('does not reload a replaced guest in the same tab', () => {
    const { browser, tab, page } = ready()
    const hands = browser.hands(key)!
    tab.view = { ...(tab.view as object), webContents: contents(2), getBounds: () => ({ x: 0, y: 0, width: 640, height: 480 }) }
    expect(hands.page.recoverUnanswered?.()).toBe(false)
    expect(page.reloadIgnoringCache).not.toHaveBeenCalled()
  })

  it('makes the bot reload cache-bypassing while the bar Reload stays ordinary', () => {
    const { browser, page } = ready()
    browser.command(key, { kind: 'reload', tabId: 't1', ignoreCache: true })
    expect(page.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(page.loadURL).not.toHaveBeenCalled()
    expect(page.reload).not.toHaveBeenCalled()
    browser.command(key, { kind: 'reload', tabId: 't1' })
    expect(page.reload).toHaveBeenCalledTimes(1)
  })
})
describe('the hands’ scripts', () => {
  it('run in a world of their own, where the page’s scripts can’t change what they answer (desktop issue 2516)', async () => {
    const { browser, page } = ready()
    expect(await browser.hands(key)!.page.run('1 + 1')).toBe('hands')
    expect(page.executeJavaScript).not.toHaveBeenCalled()
    const [world, scripts] = page.executeJavaScriptInIsolatedWorld.mock.calls[0]!
    // Neither the page's own world nor the preload's.
    expect([0, 999]).not.toContain(world)
    expect(scripts).toEqual([{ code: '1 + 1' }])
  })
})
