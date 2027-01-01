import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { browserKey, type BrowserAwayTask } from '../src/shared/sharedBrowser'

// Desktop issue 2007: a bot in the middle of a browser task goes on in its own tab when the user opens another chat.

const fake = vi.hoisted(() => ({ deps: null as null | { onState(state: unknown): void }, browser: null as null | Record<string, ReturnType<typeof vi.fn>>, windows: new Map<number, unknown>() }))
const handlers = new Map<string, (...args: never[]) => unknown>()
const sent: { to: number; channel: string; payload: unknown }[] = []

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [...fake.windows.values()], fromWebContents: (page: { id: number }) => fake.windows.get(page.id) ?? null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-2007', getName: () => 'Conduit', on: vi.fn() },
  clipboard: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)
  },
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: { fromId: (id: number) => (fake.windows.has(id) ? { isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ to: id, channel, payload }) } : null) }
}))
vi.mock('../src/main/sharedBrowserWindows', () => ({ createBrowserWindow: vi.fn() }))
vi.mock('../src/main/sharedBrowser', () => ({
  SharedBrowser: class {
    state = vi.fn((key: string) => ({ key, tabs: [], activeId: 't', inWindow: false, working: !idleKeys.has(key), paused: pausedKeys.has(key) }))
    hasPanel = vi.fn(() => true)
    presents = vi.fn(() => true)
    shown = vi.fn(() => true)
    openForBot = vi.fn((_key: string, url: string) => ({ url, shown: true }))
    closeForBot = vi.fn(() => ({ asked: 'https://a.example/', closed: ['https://a.example/'], open: [], openTotal: 0, matched: 1 }))
    botPage = vi.fn((key: string) => ({ tabId: `tab of ${key}`, url: 'https://a.example/', title: 'A', contents: {} }))
    hands = vi.fn((key: string) => ({ tabId: `tab of ${key}`, contents: {}, page: { who: 'Bot', key } }))
    botName = vi.fn((key: string) => key.split('\u001f')[1])
    paused = vi.fn((key: string) => pausedKeys.has(key))
    marking = vi.fn(() => false)
    lookingAway = vi.fn(() => false)
    pinned = vi.fn(() => ({ tabId: 't', document: 'd' }))
    claims = vi.fn()
    drives = vi.fn()
    release = vi.fn()
    activate = vi.fn()
    setAway = vi.fn()
    forget = vi.fn()
    command = vi.fn()
    handsDone = vi.fn()
    setWorking = vi.fn()
    setAsking = vi.fn()
    closeAll = vi.fn()
    focusRequests: unknown
    constructor(deps: { onState(state: unknown): void }) {
      fake.deps = deps
      fake.browser = this as unknown as Record<string, ReturnType<typeof vi.fn>>
    }
  }
}))
vi.mock('../src/main/sharedBrowserHands', async importOriginal => ({ ...(await importOriginal<typeof import('../src/main/sharedBrowserHands')>()), actOnPage: vi.fn(async () => ({ success: true, acted: 'clicked' })) }))

import { installSharedBrowser } from '../src/main/sharedBrowserApp'
import { actOnPage } from '../src/main/sharedBrowserHands'
import { OTHER_BOT_BROWSING, PAUSED, WORKING_BETWEEN_STEPS_MS } from '../src/main/sharedBrowserBot'

const HOST = 'https://hermes.example.com'
const A = { sessionId: 's-a', key: browserKey(HOST, 'furina'), open: { storedId: 'stored-a', title: 'Furina', botChat: true } }
const B = { sessionId: 's-b', key: browserKey(HOST, 'raiden'), open: { storedId: 'stored-b' } }
const C = { sessionId: 's-c', key: browserKey(HOST, 'herta'), open: { storedId: 'stored-c' } }
const MAIN = 1
const CHAT_WINDOW = 2
const pausedKeys = new Set<string>()
const idleKeys = new Set<string>()
const deadPages = new Set<number>()

const pages = new Map<number, { id: number; once: ReturnType<typeof vi.fn> }>()
const pageOf = (id: number) => {
  if (!pages.has(id)) pages.set(id, { id, once: vi.fn() })
  return { sender: pages.get(id) }
}
const show = (chat: typeof A | typeof B | null, id = MAIN) => handlers.get(IPC.browserChat)!(pageOf(id) as never, (chat ?? { sessionId: null, key: null }) as never)
const tasks = () => handlers.get(IPC.browserAway)!(pageOf(MAIN) as never) as BrowserAwayTask[]
const told = () => sent.filter(s => s.channel === IPC.browserAway).at(-1)

const deps = { rpc: vi.fn(), openChat: vi.fn(), closed: vi.fn() }
let app: ReturnType<typeof installSharedBrowser>
let n = 0
/** A press of that chat's bot; null is "declined": no window here answers for it. */
const press = async (sessionId: string, id = `r-${++n}`) => {
  const reply = app.request(HOST, 'preview.act', { action: 'click', ref: 'e1', session_id: sessionId }, id)
  return reply ? (JSON.parse(((await reply) as { value: string }).value) as { success: boolean; error?: string }) : null
}
const event = (type: string, sessionId: string, more: Record<string, unknown> = {}) => app.event(HOST, { type, session_id: sessionId, ...more } as never)
const actedIn = () => vi.mocked(actOnPage).mock.calls.map(([page]) => (page as unknown as { key: string }).key)

beforeEach(() => {
  vi.useFakeTimers()
  handlers.clear()
  pages.clear()
  pausedKeys.clear()
  idleKeys.clear()
  deadPages.clear()
  sent.length = 0
  vi.mocked(actOnPage).mockClear()
  for (const dep of Object.values(deps)) dep.mockReset()
  fake.windows.clear()
  for (const id of [MAIN, CHAT_WINDOW]) fake.windows.set(id, { isDestroyed: () => false, on: vi.fn(), once: vi.fn(), webContents: {
    id,
    isDestroyed: () => deadPages.has(id),
    // As Electron's does once the page has gone.
    send: (channel: string, payload: unknown) => {
      if (deadPages.has(id)) throw new TypeError('Object has been destroyed')
      sent.push({ to: id, channel, payload })
    }
  } })
  app = installSharedBrowser({ ...deps, runsShell: window => window.webContents.id === MAIN })
})
afterEach(() => vi.useRealTimers())

/** Furina used her browser with her chat on screen, then the user opened Raiden's. */
const leave = async () => {
  show(A)
  expect(await press('s-a')).toMatchObject({ success: true })
  show(B)
}

describe('a browser task whose chat left the screen (desktop issue 2007)', () => {
  it('goes on in its own browser, and brings nothing up', async () => {
    await leave()
    sent.length = 0
    expect(await press('s-a')).toMatchObject({ success: true })
    app.event(HOST, { type: 'preview.open', session_id: 's-a', payload: { url: 'https://a.example/next' } } as never)
    expect(fake.browser!.openForBot).toHaveBeenCalledWith(A.key, 'https://a.example/next', undefined)
    expect(actedIn()).toEqual([A.key, A.key])
    expect(sent.filter(s => s.channel === IPC.browserReveal)).toEqual([])
    expect(fake.browser!.release).not.toHaveBeenCalled()
  })

  it('goes on in any other section too, and tells the window', async () => {
    show(A)
    await press('s-a')
    show(null)
    expect(await press('s-a')).toMatchObject({ success: true })
    expect(tasks()).toEqual([{ key: A.key, botName: 'furina', state: 'working' }])
    expect(told()).toMatchObject({ to: MAIN, payload: tasks() })
  })

  it('never starts off screen: not a chat nobody opened, nor one that hadn’t used the browser', async () => {
    expect(await press('s-c')).toBeNull()
    show(A)
    show(B)
    expect(await press('s-a')).toBeNull()
    expect(actedIn()).toEqual([])
  })

  it('is let go with a chat in a window of its own, which closes rather than changes', async () => {
    show(A, CHAT_WINDOW)
    await press('s-a')
    show(null, CHAT_WINDOW)
    expect(await press('s-a')).toBeNull()
    expect(fake.browser!.release).toHaveBeenCalledWith(A.key)
  })

  it.each(['message.complete', 'message.interrupted', 'session.interrupted', 'message.start'])('is over at %s', async type => {
    await leave()
    event(type, 's-a')
    expect(await press('s-a')).toBeNull()
    expect(tasks()).toEqual([])
    expect(fake.browser!.setAway).toHaveBeenLastCalledWith(A.key, null)
  })

  it('isn’t ended by another chat’s turn, another dashboard’s, or a replayed start', async () => {
    await leave()
    event('message.complete', 's-b')
    event('message.start', 's-a', { replayed: true })
    app.event('https://other.example.com', { type: 'message.complete', session_id: 's-a' } as never)
    expect(await press('s-a')).toMatchObject({ success: true })
  })

  it('never fills a saved sign-in, which needs a page the user can see', async () => {
    const vault = () => app.request(HOST, 'preview.act', { action: 'vault', vault: { operation: 'open' }, session_id: 's-a' }, `v-${++n}`)
    show(A)
    await press('s-a')
    expect(await vault()).not.toBeNull()
    show(B)
    expect(vault()).toBeNull()
  })

  it('is held by Pause, and says so', async () => {
    await leave()
    pausedKeys.add(A.key)
    expect(await press('s-a')).toMatchObject({ success: false, error: PAUSED })
    expect(tasks()[0]).toMatchObject({ state: 'paused' })
    expect(actedIn()).toEqual([A.key])
  })

  it('still says so while the bot thinks between two steps, until its turn ends', async () => {
    await leave()
    idleKeys.add(A.key)
    expect(tasks()).toEqual([{ key: A.key, botName: 'furina', state: 'between' }])
    event('message.complete', 's-a')
    expect(tasks()).toEqual([])
  })

  it('tells the plugin itself what a close did, with no chat to do it', async () => {
    await leave()
    app.event(HOST, { type: 'preview.close', session_id: 's-a', payload: { url: 'https://a.example/' } } as never)
    expect(deps.closed).toHaveBeenCalledWith(HOST, expect.objectContaining({ sessionId: 's-a', matched: 1 }))
    expect(sent.filter(s => s.channel === IPC.browserClosed)).toEqual([])
  })

  it('opens its chat on its tab, with the page beside it', async () => {
    await leave()
    handlers.get(IPC.browserShowAway)!({} as never, A.key as never)
    expect(fake.browser!.activate).toHaveBeenCalledWith(A.key, `tab of ${A.key}`)
    expect(deps.openChat).toHaveBeenCalledWith({ storedId: 'stored-a', host: HOST, profile: 'furina', title: 'Furina', botChat: true })
    sent.length = 0
    show(A)
    expect(sent.filter(s => s.channel === IPC.browserReveal)).toHaveLength(1)
    expect(tasks()).toEqual([])
    expect(await press('s-a')).toMatchObject({ success: true })
  })

  it('comes back with no panel brought up when the user opens the chat themselves', async () => {
    await leave()
    sent.length = 0
    show(A)
    expect(sent.filter(s => s.channel === IPC.browserReveal)).toEqual([])
  })

  it('gives the browser up to another chat with the same bot that uses it', async () => {
    await leave()
    show({ ...A, sessionId: 's-a2' })
    expect(await press('s-a2')).toMatchObject({ success: true })
    expect(await press('s-a')).toBeNull()
  })
})

describe('one bot at a time (desktop issue 2007)', () => {
  it('presses nothing for a step that waited while another chat with its bot took the browser', async () => {
    await leave()
    await press('s-b')
    const parked = press('s-a')
    await vi.advanceTimersByTimeAsync(400)
    show({ ...A, sessionId: 's-a2' })
    const theirs = press('s-a2')
    event('message.complete', 's-b')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await parked).toMatchObject({ success: false })
    expect(await theirs).toMatchObject({ success: true })
    expect(actedIn().filter(key => key === A.key)).toHaveLength(2)
  })

  it('waits while the bot on screen is using its browser, then goes in once, in its own', async () => {
    await leave()
    event('message.complete', 's-c')
    await press('s-b')
    let answered: unknown
    void press('s-a').then(result => (answered = result))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(answered).toBeUndefined()
    expect(tasks()[0]).toMatchObject({ state: 'waiting' })
    event('message.complete', 's-b')
    await vi.advanceTimersByTimeAsync(300)
    expect(answered).toMatchObject({ success: true })
    expect(actedIn()).toEqual([A.key, B.key, A.key])
  })

  it('is told to come back when the other bot goes on, and has pressed nothing', async () => {
    await leave()
    const busy = setInterval(() => void press('s-b'), 1_000)
    await press('s-b')
    const result = press('s-a')
    await vi.advanceTimersByTimeAsync(60_000)
    clearInterval(busy)
    expect(await result).toMatchObject({ success: false, error: OTHER_BOT_BROWSING })
    expect(actedIn().filter(key => key === A.key)).toHaveLength(1)
  })

  it('never holds the bot on screen, and two waiting off screen don’t hold each other', async () => {
    await leave()
    await press('s-a')
    expect(await press('s-b')).toMatchObject({ success: true })
    show(C)
    await vi.advanceTimersByTimeAsync(WORKING_BETWEEN_STEPS_MS + 100)
    const both = Promise.all([press('s-a'), press('s-b')])
    await vi.advanceTimersByTimeAsync(WORKING_BETWEEN_STEPS_MS + 1_000)
    expect((await both).some(result => result?.success)).toBe(true)
  })
})

describe('its dashboard’s connection (desktop issue 2007)', () => {
  it('joins the chat again once it’s back, and goes on', async () => {
    deps.rpc.mockResolvedValue({ session_id: 's-a', running: true })
    await leave()
    app.connected(HOST, false)
    app.connected('https://other.example.com', true)
    expect(deps.rpc).not.toHaveBeenCalled()
    app.connected(HOST, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.rpc).toHaveBeenCalledWith(HOST, 'session.resume', expect.objectContaining({ session_id: 'stored-a', profile: 'furina', omit_messages: true }))
    expect(await press('s-a')).toMatchObject({ success: true })
    // Open all along, there's nothing to join.
    app.connected(HOST, true)
    expect(deps.rpc).toHaveBeenCalledTimes(1)
  })

  it('joins a chat the user left while the connection was already down', async () => {
    deps.rpc.mockResolvedValue({ session_id: 's-a', running: true })
    show(A)
    await press('s-a')
    app.connected(HOST, false)
    show(B)
    app.connected(HOST, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(deps.rpc).toHaveBeenCalledTimes(1)
    expect(await press('s-a')).toMatchObject({ success: true })
  })

  it.each([
    ['its turn ended meanwhile', { session_id: 's-a', running: false }],
    ['Hermes started again and the chat is another session', { session_id: 's-new', running: true }]
  ])('ends where %s', async (_why, answer) => {
    deps.rpc.mockResolvedValue(answer)
    await leave()
    app.connected(HOST, false)
    app.connected(HOST, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(await press('s-a')).toBeNull()
    expect(tasks()).toEqual([])
  })

  it('asks again when Hermes isn’t settled yet, and gives up after that', async () => {
    deps.rpc.mockRejectedValueOnce(new Error('settling')).mockResolvedValue({ session_id: 's-a', running: true })
    await leave()
    app.connected(HOST, false)
    app.connected(HOST, true)
    await vi.advanceTimersByTimeAsync(500)
    expect(await press('s-a')).toMatchObject({ success: true })
    deps.rpc.mockReset().mockRejectedValue(new Error('no'))
    app.connected(HOST, false)
    app.connected(HOST, true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await press('s-a')).toBeNull()
  })

  it('is let go when the dashboard stays away', async () => {
    await leave()
    app.connected(HOST, false)
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 10)
    expect(tasks()).toEqual([])
    expect(fake.browser!.release).toHaveBeenCalledWith(A.key)
  })

  it('does a step Hermes sends again once, and answers with what it did', async () => {
    show(A)
    const first = await press('s-a', 'same')
    expect(await press('s-a', 'same')).toEqual(first)
    expect(actOnPage).toHaveBeenCalledTimes(1)
    await press('s-a', 'another')
    expect(actOnPage).toHaveBeenCalledTimes(2)
  })
})

// A closing window's page goes first: `destroyed` is heard while the window is still listed and says it isn't destroyed.
describe('a window closing in the middle of a browser task (desktop issue 2545)', () => {
  const pageGoes = (id: number) => {
    deadPages.add(id)
    for (const [event, gone] of pages.get(id)!.once.mock.calls) if (event === 'destroyed') gone()
  }
  /** The browser tells every window what it's doing, as SharedBrowser's onState does. */
  const tellsAll = () => fake.browser!.setWorking.mockImplementation((key: string) => fake.deps!.onState({ key }))

  it('ends the task with nothing asked of the page that went, and no task left to go on', async () => {
    tellsAll()
    show(A)
    await press('s-a')
    fake.browser!.setAway.mockClear()
    expect(() => pageGoes(MAIN)).not.toThrow()
    expect(fake.browser!.setAway).not.toHaveBeenCalled()
    expect(fake.browser!.release).toHaveBeenCalledWith(A.key)
    expect(await press('s-a')).toBeNull()
  })

  it('does the same for a chat in a window of its own, and still tells the windows that stay', async () => {
    tellsAll()
    show(B)
    show(A, CHAT_WINDOW)
    await press('s-a')
    sent.length = 0
    expect(() => pageGoes(CHAT_WINDOW)).not.toThrow()
    expect(sent.filter(s => s.channel === IPC.browserStateChanged).map(s => s.to)).toEqual([MAIN])
  })
})
