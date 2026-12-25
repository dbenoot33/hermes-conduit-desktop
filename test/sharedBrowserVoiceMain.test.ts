import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { browserKey } from '../src/shared/sharedBrowser'
import { VOICE_READS_OFF } from '../src/main/sharedBrowserVoice'

const fake = vi.hoisted(() => ({ browser: null as null | Record<string, ReturnType<typeof vi.fn>> }))
const handlers = new Map<string, (...args: never[]) => unknown>()
const sent: { channel: string; payload: unknown }[] = []

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-982', getName: () => 'Conduit', on: vi.fn() },
  clipboard: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)
  },
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: {
    fromId: (id: number) =>
      id === 1 ? { isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ channel, payload }) } : null
  }
}))

vi.mock('../src/main/sharedBrowserWindows', () => ({ createBrowserWindow: vi.fn() }))

vi.mock('../src/main/sharedBrowser', () => ({
  SharedBrowser: class {
    release = vi.fn()
    state = vi.fn()
    hasPanel = vi.fn()
    presents = vi.fn()
    openForBot = vi.fn()
    active = vi.fn()
    // The bot's own tab (desktop#1928): these tests keep it the tab on screen.
    botPage = vi.fn((key: string) => (this as unknown as { active: (key: string) => unknown }).active(key))
    lookingAway = vi.fn(() => false)
    claims = vi.fn()
    drives = vi.fn()
    hands = vi.fn()
    paused = vi.fn(() => false)
    marking = vi.fn(() => false)
    command = vi.fn()
    handsDone = vi.fn()
    setWorking = vi.fn()
    setAsking = vi.fn()
    closeAll = vi.fn()
    focusRequests: unknown
    constructor() {
      fake.browser = this as unknown as Record<string, ReturnType<typeof vi.fn>>
    }
  }
}))

vi.mock('../src/main/sharedBrowserHands', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/sharedBrowserHands')>()
  return {
    ...actual,
    actOnPage: vi.fn(async () => ({
      success: true,
      acted: 'scrolled the page 720 px down',
      view: { scrollY: 720, pageHeight: 4000, height: 800, atTop: false, atBottom: false },
      title: 'Example',
      url: 'https://example.com/scroll'
    })),
    landed: vi.fn(async () => ({ success: true, acted: 'went back', view: { scrollY: 0, pageHeight: 800, height: 800, atTop: true, atBottom: true }, title: 'Example', url: 'https://example.com/back' }))
  }
})

import { installSharedBrowser } from '../src/main/sharedBrowserApp'

const key = browserKey('https://hermes.example.com', 'default')
const page = { sender: { id: 1, once: vi.fn() } }

const chat = () => {
  const handler = handlers.get(IPC.browserChat)!
  handler(page as never, { sessionId: 's-1', key } as never)
}

const voice = (raw: Record<string, unknown>) => handlers.get(IPC.browserVoice)!(page as never, raw as never) as Promise<Record<string, unknown>>

beforeEach(() => {
  handlers.clear()
  sent.length = 0
  installSharedBrowser()
  chat()
  const browser = fake.browser!
  browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example' }], activeId: 't', inWindow: false, working: false, paused: false })
  browser.hasPanel.mockReturnValue(true)
  browser.presents.mockReturnValue(false)
  browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
  browser.hands.mockReturnValue({ tabId: 't', contents: {}, page: { who: {} } })
})

describe("the shared browser's voice handler", () => {
  it('counts this window’s open panel as showing, even when the other window holds the page', async () => {
    const reply = await voice({ action: 'look' })
    expect(reply).toMatchObject({ success: true, showing: true, page: { title: 'Example', address: 'https://example.com/' } })
    expect(fake.browser!.hasPanel).toHaveBeenCalledWith(1, key)
    expect(fake.browser!.presents).not.toHaveBeenCalled()
  })

  it('refuses a read when the call was not allowed to read', async () => {
    expect(await voice({ action: 'read', reads: false })).toEqual({ success: false, error: VOICE_READS_OFF })
  })

  it('opens through the bot’s open and reveals the panel', async () => {
    fake.browser!.openForBot.mockReturnValue({ tabId: 't', url: 'https://example.com/' })
    const reply = await voice({ action: 'open', url: 'example.com' })
    expect(fake.browser!.openForBot).toHaveBeenCalledWith(key, 'https://example.com/')
    expect(reply).toMatchObject({ success: true, did: 'opened the page', address: 'https://example.com/' })
    expect(sent).toContainEqual({ channel: IPC.browserReveal, payload: key })
  })

  it('scrolls through the bot’s act, keeping the page’s controls out', async () => {
    const reply = await voice({ action: 'scroll', to: 'down' })
    expect(reply).toMatchObject({ success: true, did: 'scrolled the page 720 px down', now: 'about 23% of the way down', title: 'Example', address: 'https://example.com/scroll' })
    expect(reply).not.toHaveProperty('elements')
    expect(fake.browser!.handsDone).toHaveBeenCalledWith(key, 't')
  })

  it('goes back through the bot’s act too', async () => {
    fake.browser!.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example', canGoBack: true }], activeId: 't', inWindow: false, working: false, paused: false })
    const reply = await voice({ action: 'back' })
    expect(fake.browser!.command).toHaveBeenCalledWith(key, { kind: 'back', tabId: 't' })
    expect(reply).toMatchObject({ success: true, did: 'went back', address: 'https://example.com/back' })
  })
})

describe("the bot's look at the page (drive_preview action look)", () => {
  const app = () => {
    handlers.clear()
    const installed = installSharedBrowser()
    chat()
    return installed
  }
  const look = (installed: ReturnType<typeof installSharedBrowser>) =>
    installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-1') as Promise<{ value: string }>

  it('answers a picture of the page on screen, with secrets hidden while it is taken', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example' }], activeId: 't', inWindow: false, working: false, paused: false })
    browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    const scripts: string[] = []
    const picture = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => picture, toJPEG: () => Buffer.from('jpeg') }
    const contents = { executeJavaScript: vi.fn(async (code: string) => (scripts.push(code), 0)), capturePage: vi.fn(async () => picture) }
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    const reply = JSON.parse((await look(installed)).value) as Record<string, unknown>
    expect(reply).toMatchObject({ success: true, url: 'https://example.com/', title: 'Example', screenshot: `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}` })
    expect(scripts).toHaveLength(2)
    expect(scripts[0]).toContain('__conduitLookHeld')
    expect(contents.capturePage).toHaveBeenCalledTimes(1)
  })

  it('takes two looks one after the other, and puts the fields back even when the hide fails', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example' }], activeId: 't', inWindow: false, working: false, paused: false })
    const order: string[] = []
    const picture = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => picture, toJPEG: () => Buffer.from('jpeg') }
    let hides = 0
    const contents = {
      executeJavaScript: vi.fn(async (code: string) => {
        const hide = code.includes('defineProperty')
        order.push(hide ? 'hide' : 'show')
        if (hide && ++hides === 1) throw new Error('page refused')
        return 0
      }),
      capturePage: vi.fn(async () => picture)
    }
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    const ask = (action: string) => installed.request('https://hermes.example.com', 'preview.act', { action, session_id: 's-1' }, action) as Promise<{ value: string }>
    const [first, second] = await Promise.all([ask(' Look '), ask('look')])
    expect(JSON.parse(first.value)).toMatchObject({ success: false })
    expect(JSON.parse(second.value)).toMatchObject({ success: true })
    expect(order).toEqual(['hide', 'show', 'hide', 'show'])
  })

  it('names the tab the picture was taken of, and a cancelled look never starts', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/a', title: 'A' }, { id: 'u', url: 'https://example.com/b', title: 'B' }], activeId: 'u', inWindow: false, working: false, paused: false })
    browser.active.mockReturnValue({ tabId: 'u', url: 'https://example.com/b', title: 'B', contents: {} })
    const picture = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => picture, toJPEG: () => Buffer.from('jpeg') }
    const contents = { executeJavaScript: vi.fn(async () => 0), capturePage: vi.fn(async () => picture) }
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    const reply = JSON.parse(((await installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-2')) as { value: string }).value)
    expect(reply).toMatchObject({ success: true, url: 'https://example.com/a', title: 'A' })
    // Behind a look still capturing, a second is cancelled before its turn.
    let release!: () => void
    contents.capturePage.mockImplementationOnce(() => new Promise(resolve => (release = () => resolve(picture))))
    const first = installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-3') as Promise<{ value: string }>
    const second = installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-4') as Promise<{ value: string }>
    await vi.waitFor(() => expect(contents.capturePage).toHaveBeenCalledTimes(2))
    installed.event('https://hermes.example.com', { type: 'request.cancel', payload: { id: 'r-4' } } as never)
    release()
    expect(JSON.parse((await first).value)).toMatchObject({ success: true })
    expect(JSON.parse((await second).value)).toMatchObject({ success: false })
    expect(contents.capturePage).toHaveBeenCalledTimes(2)
  })

  it('gives up on a page that stops answering, puts the fields back and lets the next look run', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example' }], activeId: 't', inWindow: false, working: false, paused: false })
    browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    const picture = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => picture, toJPEG: () => Buffer.from('jpeg') }
    const order: string[] = []
    const contents = {
      executeJavaScript: vi.fn(async (code: string) => (order.push(code.includes('defineProperty') ? 'hide' : 'show'), 0)),
      capturePage: vi.fn(async () => picture)
    }
    contents.capturePage.mockImplementationOnce(() => new Promise(() => undefined))
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    vi.useFakeTimers()
    const hung = look(installed)
    const next = installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-9') as Promise<{ value: string }>
    await vi.advanceTimersByTimeAsync(6000)
    vi.useRealTimers()
    const reply = JSON.parse((await hung).value) as Record<string, unknown>
    expect(reply.success).toBe(false)
    expect(reply).not.toHaveProperty('screenshot')
    expect(JSON.parse((await next).value)).toMatchObject({ success: true })
    expect(order).toEqual(['hide', 'show', 'hide', 'show'])
  })

  it('hands over no picture when Hermes gave up while it was taken', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example' }], activeId: 't', inWindow: false, working: false, paused: false })
    browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    const picture = { isEmpty: () => false, getSize: () => ({ width: 800, height: 600 }), resize: () => picture, toJPEG: () => Buffer.from('jpeg') }
    let release!: () => void
    const contents = { executeJavaScript: vi.fn(async () => 0), capturePage: vi.fn(() => new Promise(resolve => (release = () => resolve(picture)))) }
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    const pending = installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-8') as Promise<{ value: string }>
    await vi.waitFor(() => expect(contents.capturePage).toHaveBeenCalledTimes(1))
    installed.event('https://hermes.example.com', { type: 'request.cancel', payload: { id: 'r-8' } } as never)
    release()
    const reply = JSON.parse((await pending).value) as Record<string, unknown>
    expect(reply.success).toBe(false)
    expect(reply).not.toHaveProperty('screenshot')
  })

  it('hides nothing and takes no picture when Hermes gave up while the page loaded', async () => {
    const installed = app()
    const browser = fake.browser!
    browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: 'https://example.com/', title: 'Example', loading: true }], activeId: 't', inWindow: false, working: false, paused: false })
    browser.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    const contents = { executeJavaScript: vi.fn(async () => 0), capturePage: vi.fn() }
    browser.hands.mockReturnValue({ tabId: 't', contents, page: { who: {} } })
    vi.useFakeTimers()
    const pending = installed.request('https://hermes.example.com', 'preview.act', { action: 'look', session_id: 's-1' }, 'r-7') as Promise<{ value: string }>
    await vi.advanceTimersByTimeAsync(300)
    installed.event('https://hermes.example.com', { type: 'request.cancel', payload: { id: 'r-7' } } as never)
    await vi.runAllTimersAsync()
    vi.useRealTimers()
    const reply = JSON.parse((await pending).value) as Record<string, unknown>
    expect(reply.success).toBe(false)
    expect(contents.executeJavaScript).not.toHaveBeenCalled()
    expect(contents.capturePage).not.toHaveBeenCalled()
  })

  it('says so when the browser is not on screen', async () => {
    const installed = app()
    fake.browser!.active.mockReturnValue({ tabId: 't', url: 'https://example.com/', title: 'Example', contents: {} })
    fake.browser!.hands.mockReturnValue(null)
    vi.useFakeTimers()
    const pending = look(installed)
    await vi.runAllTimersAsync()
    vi.useRealTimers()
    const reply = JSON.parse((await pending).value) as Record<string, unknown>
    expect(reply.success).toBe(false)
    expect(String(reply.error)).toContain('nothing to look at')
  })
})
