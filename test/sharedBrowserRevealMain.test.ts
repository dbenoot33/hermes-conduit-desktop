import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { browserKey } from '../src/shared/sharedBrowser'

// A bot's browser call raises a popped-out Browser without taking focus and leaves the side panel alone;
// with no window of its own the chat's page is told to bring its panel up, as before. A link the user opens
// still focuses the window.

const fake = vi.hoisted(() => ({ browser: null as null | Record<string, ReturnType<typeof vi.fn>> }))
const handlers = new Map<string, (...args: never[]) => unknown>()
const sent: { to: number; channel: string; payload: unknown }[] = []
const win = vi.hoisted(() => ({
  isDestroyed: vi.fn(() => false),
  isMinimized: vi.fn(() => false),
  restore: vi.fn(),
  showInactive: vi.fn(),
  moveTop: vi.fn(),
  focus: vi.fn()
}))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-popout', getName: () => 'Conduit', on: vi.fn() },
  clipboard: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)
  },
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: {
    fromId: (id: number) => (id === 1 ? { isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ to: id, channel, payload }) } : null)
  }
}))

vi.mock('../src/main/sharedBrowserWindows', () => ({ createBrowserWindow: vi.fn(() => win) }))

vi.mock('../src/main/sharedBrowser', () => ({
  SharedBrowser: class {
    release = vi.fn()
    state = vi.fn()
    hasPanel = vi.fn()
    presents = vi.fn()
    openForBot = vi.fn(() => ({ tabId: 't', url: 'https://example.com/' }))
    openForUser = vi.fn(() => ({ tabId: 't', url: 'https://example.com/' }))
    botName = vi.fn()
    active = vi.fn()
    // The bot's own tab (desktop#1928): these tests keep it the tab on screen.
    botPage = vi.fn((key: string) => (this as unknown as { active: (key: string) => unknown }).active(key))
    lookingAway = vi.fn(() => false)
    claims = vi.fn()
    drives = vi.fn()
    hands = vi.fn()
    paused = vi.fn(() => false)
    marking = vi.fn(() => false)
    setCanMark = vi.fn()
    setWorking = vi.fn()
    setAsking = vi.fn()
    closeAll = vi.fn()
    focusRequests: unknown
    constructor() {
      fake.browser = this as unknown as Record<string, ReturnType<typeof vi.fn>>
    }
  }
}))

import { installSharedBrowser } from '../src/main/sharedBrowserApp'

const HOST = 'https://hermes.example.com'
const key = browserKey(HOST, 'default')
const page = { sender: { id: 1, once: vi.fn() } }
let app: ReturnType<typeof installSharedBrowser>

const popOut = () => handlers.get(IPC.browserOpenWindow)!(page as never, { host: HOST, profile: 'default' } as never)
const botOpens = () => app.event(HOST, { type: 'preview.open', session_id: 's1', payload: { url: 'https://example.com/' } } as never)
const reveals = () => sent.filter(s => s.channel === IPC.browserReveal)

const realPlatform = process.platform
const stubPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true })
afterEach(() => stubPlatform(realPlatform))

beforeEach(() => {
  sent.length = 0
  for (const fn of Object.values(win)) fn.mockClear()
  win.isDestroyed.mockReturnValue(false)
  win.isMinimized.mockReturnValue(false)
  app = installSharedBrowser()
  handlers.get(IPC.browserChat)!(page as never, { sessionId: 's1', key } as never)
  sent.length = 0
  win.focus.mockClear()
})

describe('a bot opens a page while the Browser is popped out', () => {
  it('raises the window without focus and sends the panel no reveal', () => {
    popOut()
    win.focus.mockClear()
    botOpens()
    expect(win.showInactive).toHaveBeenCalled()
    expect(win.moveTop).toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    expect(reveals()).toEqual([])
  })

  it.each(['win32', 'linux'] as const)('brings a minimized window back with showInactive alone on %s', platform => {
    stubPlatform(platform)
    popOut()
    win.focus.mockClear()
    win.isMinimized.mockReturnValue(true)
    botOpens()
    expect(win.showInactive).toHaveBeenCalledTimes(1)
    expect(win.moveTop).toHaveBeenCalledTimes(1)
    expect(win.restore).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    expect(reveals()).toEqual([])
  })

  it('leaves a minimized window minimized on macOS, with no call that could take focus', () => {
    stubPlatform('darwin')
    popOut()
    win.focus.mockClear()
    win.isMinimized.mockReturnValue(true)
    botOpens()
    expect(win.restore).not.toHaveBeenCalled()
    expect(win.focus).not.toHaveBeenCalled()
    expect(win.showInactive).not.toHaveBeenCalled()
    expect(win.moveTop).not.toHaveBeenCalled()
    expect(reveals()).toEqual([])
  })

  it('raises a window that is not minimized on macOS', () => {
    stubPlatform('darwin')
    popOut()
    botOpens()
    expect(win.showInactive).toHaveBeenCalled()
    expect(win.moveTop).toHaveBeenCalled()
    expect(win.restore).not.toHaveBeenCalled()
  })

  it('tells the chat’s page to bring its panel up when the Browser has no window', () => {
    botOpens()
    expect(reveals()).toEqual([{ to: 1, channel: IPC.browserReveal, payload: key }])
    expect(win.moveTop).not.toHaveBeenCalled()
  })

  it('treats a destroyed window as none', () => {
    popOut()
    win.isDestroyed.mockReturnValue(true)
    botOpens()
    expect(reveals()).toHaveLength(1)
    expect(win.moveTop).not.toHaveBeenCalled()
  })
})

describe('a link the user opens while the Browser is popped out', () => {
  it('focuses the window, as before, and sends no reveal', () => {
    popOut()
    win.focus.mockClear()
    expect(app.openLink(1, 'https://example.com/')).toBe(true)
    expect(win.focus).toHaveBeenCalledTimes(1)
    expect(win.moveTop).not.toHaveBeenCalled()
    expect(reveals()).toEqual([])
  })
})

describe('the voice open note says where the page is', () => {
  const voiceOpen = async () => (await handlers.get(IPC.browserVoice)!({ sender: page.sender } as never, { action: 'open', url: 'https://example.com/' } as never)) as { success: boolean; note: string }

  it('names the beside-the-chat browser when the panel was told', async () => {
    const r = await voiceOpen()
    expect(r.note).toContain('beside the chat')
    expect(reveals()).toHaveLength(1)
  })

  it('names the browser’s own window when it was raised', async () => {
    popOut()
    const r = await voiceOpen()
    expect(r.note).toContain('own window')
    expect(r.note).not.toContain('beside the chat')
    expect(win.showInactive).toHaveBeenCalled()
  })

  it('says the own window is minimized when macOS left it down', async () => {
    stubPlatform('darwin')
    popOut()
    win.isMinimized.mockReturnValue(true)
    const r = await voiceOpen()
    expect(r.note).toContain('minimized')
    expect(r.note).not.toContain('beside the chat')
  })
})
