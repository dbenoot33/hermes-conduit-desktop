import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { browserKey } from '../src/shared/sharedBrowser'

// desktop#1088: a chat from another dashboard, docked in the main window, lays its bot's browser beside it.
const fake = vi.hoisted(() => ({ browser: null as null | Record<string, ReturnType<typeof vi.fn>>, popup: vi.fn(), mainWindow: { isDestroyed: () => false } }))
const handlers = new Map<string, (...args: never[]) => unknown>()
const mainPage = { id: 10, isDestroyed: () => false }
const docked = { id: 20, isDestroyed: () => false, hostWebContents: mainPage, on: vi.fn(), once: vi.fn() }
const stray = { id: 30, isDestroyed: () => false, hostWebContents: null, once: vi.fn() }

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: mainPage }], fromWebContents: (contents: unknown) => (contents === mainPage ? fake.mainWindow : null) },
  Menu: { buildFromTemplate: () => ({ popup: fake.popup }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-1059', getName: () => 'Conduit', on: vi.fn() },
  clipboard: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)
  },
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: { fromId: (id: number) => (id === 20 ? docked : id === 30 ? stray : null) }
}))

vi.mock('../src/main/sharedBrowserWindows', () => ({ createBrowserWindow: vi.fn() }))

vi.mock('../src/main/sharedBrowser', () => ({
  SharedBrowser: class {
    present = vi.fn()
    frameAt = vi.fn()
    forget = vi.fn()
    closeAll = vi.fn()
    release = vi.fn()
    zoomMenu = vi.fn(() => [])
    focusRequests: unknown
    constructor() {
      fake.browser = this as unknown as Record<string, ReturnType<typeof vi.fn>>
    }
  }
}))

import { installSharedBrowser } from '../src/main/sharedBrowserApp'

const key = browserKey('https://far.example.com', 'default')
const at = { x: 300, y: 40, width: 900, height: 700, covered: false }

describe("a docked chat's browser beside it", () => {
  let app: ReturnType<typeof installSharedBrowser>

  beforeEach(() => {
    handlers.clear()
    docked.on.mockClear()
    docked.once.mockClear()
    app = installSharedBrowser()
  })

  it("takes a docked chat's panel, and its frame's place from the window holding it", () => {
    const present = handlers.get(IPC.browserPresent) as (...args: unknown[]) => void
    present({ sender: docked }, key, { x: 500, y: 50, width: 400, height: 600, covered: false }, 'Furina')
    expect(fake.browser!.present).toHaveBeenCalledWith(docked, key, expect.objectContaining({ x: 500, width: 400 }), 'Furina', false)
    const frameAt = handlers.get(IPC.browserFrameAt) as (...args: unknown[]) => void
    frameAt({ sender: mainPage }, 20, at)
    expect(fake.browser!.frameAt).toHaveBeenCalledWith(20, at)
    // A reloaded chat shows nothing until it says so again; a move within its page keeps it.
    const navigated = docked.on.mock.calls.find(([event]) => event === 'did-start-navigation')?.[1] as (navigation: unknown) => void
    navigated({ isMainFrame: true, isSameDocument: true })
    expect(fake.browser!.forget).not.toHaveBeenCalled()
    navigated({ isMainFrame: true, isSameDocument: false })
    expect(fake.browser!.forget).toHaveBeenCalledWith(20)
    // Gone with its frame.
    const gone = docked.once.mock.calls.find(([event]) => event === 'destroyed')?.[1] as () => void
    gone()
    expect(fake.browser!.frameAt).toHaveBeenLastCalledWith(20, null)
    expect(fake.browser!.forget).toHaveBeenCalledWith(20)
  })

  it("hears a frame's place only from the page holding it, and no panel from a page that isn't the app's", () => {
    const frameAt = handlers.get(IPC.browserFrameAt) as (...args: unknown[]) => void
    frameAt({ sender: { id: 99 } }, 20, at)
    frameAt({ sender: mainPage }, 30, at)
    frameAt({ sender: mainPage }, 'twenty', at)
    expect(fake.browser!.frameAt).not.toHaveBeenCalled()
    const present = handlers.get(IPC.browserPresent) as (...args: unknown[]) => void
    present({ sender: stray }, key, at, 'Furina')
    expect(fake.browser!.present).not.toHaveBeenCalled()
  })

  // desktop#1091: a reload drops the chat's entry, and the reloaded chat says where it is again; that
  // must not add another destroyed listener to the same page every time.
  it("watches a docked chat's page once, however often the chat reloads", () => {
    const frameAt = handlers.get(IPC.browserFrameAt) as (...args: unknown[]) => void
    const chat = handlers.get(IPC.browserChat) as (...args: unknown[]) => void
    frameAt({ sender: mainPage }, 20, at)
    const navigated = docked.on.mock.calls.find(([event]) => event === 'did-start-navigation')?.[1] as (navigation: unknown) => void
    const destroyed = () => docked.once.mock.calls.filter(([event]) => event === 'destroyed')
    expect(destroyed()).toHaveLength(1) // the frame's own going
    for (let reload = 0; reload < 12; reload++) {
      navigated({ isMainFrame: true, isSameDocument: false })
      chat({ sender: docked }, { sessionId: 's-1', key })
      // The frame's going, and the chat entry's: no third listener, and no thirteenth after twelve reloads.
      expect(destroyed()).toHaveLength(2)
    }
    // The reloaded chat is still the one this page shows, so its links and panels keep finding it.
    expect(app.chatBrowser(20)).toBe(key)
  })

  it("drops the chat entry with its page, and watches a page that comes back", () => {
    const chat = handlers.get(IPC.browserChat) as (...args: unknown[]) => void
    const destroyed = () => docked.once.mock.calls.filter(([event]) => event === 'destroyed')
    chat({ sender: docked }, { sessionId: 's-1', key })
    expect(app.chatBrowser(20)).toBe(key)
    const gone = destroyed()[0][1] as () => void
    gone()
    expect(app.chatBrowser(20)).toBeNull()
    // A page that comes back under the same id is watched again, so its entry still goes with it.
    chat({ sender: docked }, { sessionId: 's-2', key })
    expect(destroyed()).toHaveLength(2)
    expect(app.chatBrowser(20)).toBe(key)
    const goneAgain = destroyed()[1][1] as () => void
    goneAgain()
    expect(app.chatBrowser(20)).toBeNull()
  })

  // desktop#1928: a chat no page shows any more lets go of the bot's tab, whether its page moved to another
  // chat or went after a navigation had already dropped its entry.
  it("lets go of the bot's tab when its chat leaves the page, by a switch or after a navigation", () => {
    const frameAt = handlers.get(IPC.browserFrameAt) as (...args: unknown[]) => void
    frameAt({ sender: mainPage }, 20, at)
    const chat = handlers.get(IPC.browserChat) as (...args: unknown[]) => void
    chat({ sender: docked }, { sessionId: 's-1', key })
    fake.browser!.release.mockClear()
    chat({ sender: docked }, { sessionId: 's-1', key })
    expect(fake.browser!.release).not.toHaveBeenCalled()
    chat({ sender: docked }, { sessionId: 's-2', key })
    expect(fake.browser!.release).toHaveBeenCalledWith(key)
    fake.browser!.release.mockClear()
    const navigated = docked.on.mock.calls.find(([event]) => event === 'did-start-navigation')?.[1] as (navigation: unknown) => void
    navigated({ isMainFrame: true, isSameDocument: false })
    expect(app.chatBrowser(20)).toBeNull()
    const gone = docked.once.mock.calls.filter(([event]) => event === 'destroyed').at(-1)![1] as () => void
    gone()
    expect(fake.browser!.release).toHaveBeenCalledWith(key)
  })

  it("pops the page size menu over the window holding a docked chat (desktop issue 1154)", () => {
    const zoomMenu = handlers.get(IPC.browserZoomMenu) as (...args: unknown[]) => void
    fake.popup.mockClear()
    zoomMenu({ sender: docked }, key)
    expect(fake.browser!.zoomMenu).toHaveBeenCalledWith(key)
    expect(fake.popup).toHaveBeenCalledWith({ window: fake.mainWindow })
    fake.popup.mockClear()
    zoomMenu({ sender: stray }, key)
    expect(fake.popup).not.toHaveBeenCalled()
  })
})
