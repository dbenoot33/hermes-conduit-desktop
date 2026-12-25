import { describe, expect, it, vi } from 'vitest'

// A docked chat's frame (desktop#1088): the main window covering it gives way with a still picture, and
// typing in the frame keeps the keys from the bot.

const pages = new Map<number, Record<string, unknown>>()
const mainWindow: Record<string, unknown> = {}

vi.mock('electron', () => {
  const session = () => ({
    setPermissionRequestHandler: () => undefined,
    on: () => undefined,
    setPermissionCheckHandler: () => undefined,
    setUserAgent: () => undefined,
    getUserAgent: () => 'Mozilla/5.0 Chrome/140 Electron/38',
    protocol: { handle: () => undefined, isProtocolHandled: () => false },
    webRequest: { onBeforeRequest: () => undefined, onCompleted: () => undefined, onErrorOccurred: () => undefined, onBeforeSendHeaders: () => undefined }
  })
  class WebContentsView {
    visible = true
    webContents = {
      id: 900,
      listeners: new Map<string, (...args: unknown[]) => void>(),
      on(name: string, listener: (...args: unknown[]) => void) {
        this.listeners.set(name, listener)
      },
      once: () => undefined,
      isDestroyed: () => false,
      isFocused: () => false,
      focus: vi.fn(),
      setWindowOpenHandler: () => undefined,
      ipc: { on: () => undefined },
      loadURL: async () => undefined,
      getURL: () => 'https://example.com/',
      navigationHistory: { canGoBack: () => false, canGoForward: () => false },
      zoom: 1,
      getZoomFactor() {
        return this.zoom
      },
      setZoomFactor(zoom: number) {
        this.zoom = zoom
      },
      capturePage: async () => ({ isEmpty: () => false, toDataURL: () => 'data:image/png;base64,AAAA' }),
      session: session()
    }
    setBackgroundColor() {}
    setBounds() {}
    setBorderRadius() {}
    setVisible(visible: boolean) {
      this.visible = visible
    }
  }
  return {
    BrowserWindow: { getAllWindows: () => [mainWindow], fromWebContents: () => mainWindow },
    Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
    WebContentsView,
    app: { getPath: () => '/tmp/conduit-1088', getName: () => 'Conduit' },
    clipboard: {},
    session: { fromPartition: session },
    shell: {},
    webContents: { fromId: (id: number) => pages.get(id) }
  }
})
vi.mock('../src/main/pages', () => ({ openedPageServed: () => false, serveOpenedPages: () => undefined }))

import { SharedBrowser } from '../src/main/sharedBrowser'

const key = 'https://far.example.com\u001fdefault'
const page = (id: number, extra: Record<string, unknown> = {}) => {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const made: Record<string, unknown> = {
    id,
    on: (name: string, listener: (...args: unknown[]) => void) => listeners.set(name, listener),
    once: () => undefined,
    isDestroyed: () => false,
    isFocused: () => false,
    focus: vi.fn(),
    getZoomFactor: () => 1,
    type: (input: string) => listeners.get('before-input-event')?.({}, { type: input }),
    ...extra
  }
  pages.set(id, made)
  return made
}

function docked() {
  const host = page(1)
  Object.assign(mainWindow, { webContents: host, isDestroyed: () => false, contentView: { addChildView: () => undefined, removeChildView: () => undefined }, getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }) })
  const frame = page(7, { hostWebContents: host })
  const onStill = vi.fn()
  const browser = new SharedBrowser({ onState: vi.fn(), onHere: vi.fn(), onStill })
  browser.open(key, 'https://example.com/')
  browser.frameAt(7, { x: 300, y: 0, width: 900, height: 800, covered: false })
  browser.present(frame as never, key, { x: 400, y: 40, width: 500, height: 700, covered: false })
  return { browser, frame, host, onStill }
}

describe("a docked chat's browser under something of the main window's (desktop#1088)", () => {
  it('gives way with a still picture, the page hidden', async () => {
    const { browser, onStill } = docked()
    const view = (browser as unknown as { spaces: Map<string, { tabs: { view: { visible: boolean } }[] }> }).spaces.get(key)!.tabs[0].view
    expect(view.visible).toBe(true)
    browser.frameAt(7, { x: 300, y: 0, width: 900, height: 800, covered: true })
    await vi.waitFor(() => expect(onStill).toHaveBeenCalledWith(7, key, 'data:image/png;base64,AAAA'))
    expect(view.visible).toBe(false)
    expect(onStill).toHaveBeenCalledTimes(1)
    browser.frameAt(7, { x: 300, y: 0, width: 900, height: 800, covered: false })
    expect(view.visible).toBe(true)
    expect(onStill).toHaveBeenLastCalledWith(7, key, null)
  })

  it("keeps the keys from the bot while someone types in the docked chat", () => {
    const { browser, frame } = docked()
    const hands = browser.hands(key)!
    ;(frame.type as (input: string) => void)('keyDown')
    hands.page.focus()
    expect(hands.contents.focus).not.toHaveBeenCalled()
  })

  it('takes the keys from the docked chat and gives them back to it after', () => {
    const { browser, frame } = docked()
    frame.isFocused = () => true
    const hands = browser.hands(key)!
    hands.page.focus()
    expect(hands.contents.focus).toHaveBeenCalledTimes(1)
    ;(hands.contents as unknown as { isFocused: () => boolean }).isFocused = () => true
    browser.handsDone(key, hands.tabId)
    expect(frame.focus).toHaveBeenCalledTimes(1)
  })

  it('fits a wide page into the narrow panel, and keeps a size the user picks (desktop issue 1154)', () => {
    const { browser } = docked()
    const contents = (browser as unknown as { spaces: Map<string, { tabs: { view: { webContents: { zoom: number } } }[] }> }).spaces.get(key)!.tabs[0].view.webContents
    // 500 px of page: a 1024-wide page would want 0.48, held at half.
    expect(contents.zoom).toBe(0.5)
    expect(browser.state(key).zoom).toEqual({ fit: true, factor: 0.5 })
    browser.command(key, { kind: 'zoom', to: 'actual' })
    expect(contents.zoom).toBe(1)
    expect(browser.state(key).zoom).toEqual({ fit: false, factor: 1 })
    browser.command(key, { kind: 'zoom', to: 'in' })
    expect(contents.zoom).toBe(1.1)
    browser.command(key, { kind: 'zoom', to: 'fit' })
    expect(contents.zoom).toBe(0.5)
    expect(browser.state(key).zoom).toEqual({ fit: true, factor: 0.5 })
  })

  it('takes a browser’s zoom keys in its page, and the Mac menu’s while the page has the keys (desktop issue 1154)', () => {
    const { browser } = docked()
    type Contents = { zoom: number; isFocused: () => boolean; listeners: Map<string, (...args: unknown[]) => void> }
    const contents = (browser as unknown as { spaces: Map<string, { tabs: { view: { webContents: Contents } }[] }> }).spaces.get(key)!.tabs[0].view.webContents
    const press = (input: string) => {
      const event = { preventDefault: vi.fn() }
      contents.listeners.get('before-input-event')!(event, { type: 'keyDown', key: input, meta: process.platform === 'darwin', control: process.platform !== 'darwin', alt: false, shift: false })
      return event.preventDefault
    }
    expect(press('=')).toHaveBeenCalled()
    expect(contents.zoom).toBe(0.67)
    press('-')
    press('-')
    expect(contents.zoom).toBe(0.33)
    press('0')
    expect(contents.zoom).toBe(0.5)
    // The Mac's View menu has Cmd + = - 0 for the chat's text: they go to the page only while it has the keys.
    expect(browser.zoomFocusedPage('in')).toBe(false)
    contents.isFocused = () => true
    expect(browser.zoomFocusedPage('in')).toBe(true)
    expect(contents.zoom).toBe(0.67)
  })
})
