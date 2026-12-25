import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { browserKey } from '../src/shared/sharedBrowser'
import type { UserAsk } from '../src/main/sharedBrowserApp'

// Desktop issue 861: a late "Allow once" is for the chat it was asked in, and only while that chat is on screen.

const fake = vi.hoisted(() => ({ browser: null as null | Record<string, ReturnType<typeof vi.fn>> }))
const handlers = new Map<string, (...args: never[]) => unknown>()
const sent: { to: number; channel: string; payload: unknown }[] = []

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-861', getName: () => 'Conduit', on: vi.fn() },
  clipboard: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler),
    on: (channel: string, handler: (...args: never[]) => unknown) => handlers.set(channel, handler)
  },
  session: { fromPartition: () => ({}) },
  shell: {},
  webContents: {
    fromId: (id: number) => (id === 1 || id === 2 ? { isDestroyed: () => false, send: (channel: string, payload: unknown) => sent.push({ to: id, channel, payload }) } : null)
  }
}))

vi.mock('../src/main/sharedBrowserWindows', () => ({ createBrowserWindow: vi.fn() }))

vi.mock('../src/main/sharedBrowser', () => ({
  SharedBrowser: class {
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
    release = vi.fn()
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

// The page's press: a checkout button the guard holds, put to the guard as the real driver does.
const PLACE_ORDER = { mode: 'click', label: 'Place order', control: 'button', submits: true, writes: false, pays: false, site: 'shop.example.com', url: 'https://shop.example.com/checkout', title: 'Checkout' }

vi.mock('../src/main/sharedBrowserHands', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/main/sharedBrowserHands')>()
  return {
    ...actual,
    actOnPage: vi.fn(async (_page: unknown, _action: unknown, _signal: unknown, guard: (press: unknown, target: string, typed?: string) => Promise<{ refuse?: unknown }>) => {
      const held = await guard(PLACE_ORDER, 'Place order', undefined)
      return held.refuse ?? { success: true, acted: 'clicked Place order' }
    })
  }
})

import { installSharedBrowser } from '../src/main/sharedBrowserApp'
import { actOnPage, FRAME_UNANSWERED, UNANSWERED_AFTER_RELOAD, type HandsPage } from '../src/main/sharedBrowserHands'

const HOST = 'https://hermes.example.com'
const key = browserKey(HOST, 'default')
const pageOf = (id: number) => ({ sender: { id, once: vi.fn() } })
const showChat = (id: number, sessionId: string) => handlers.get(IPC.browserChat)!(pageOf(id) as never, { sessionId, key } as never)
const closeChat = (id: number) => handlers.get(IPC.browserChat)!(pageOf(id) as never, {} as never)

let asks: { sessionId: string; answer: (result: Record<string, unknown> | null) => void }[] = []
let app: ReturnType<typeof installSharedBrowser>

let n = 0
const press = async (sessionId: string) => {
  const reply = (await app.request(HOST, 'preview.act', { action: 'click', ref: 'e1', session_id: sessionId }, `${sessionId}-${++n}`)) as { value: string }
  return JSON.parse(reply.value) as Record<string, unknown>
}

/** A press the user doesn't answer before the bot stops waiting. */
const heldPress = async (sessionId: string) => {
  const result = press(sessionId)
  await vi.advanceTimersByTimeAsync(30_000)
  return result
}

beforeEach(() => {
  vi.useFakeTimers()
  handlers.clear()
  sent.length = 0
  asks = []
  app = installSharedBrowser({
    ask: (_host, sessionId): UserAsk => {
      let answer!: (result: Record<string, unknown> | null) => void
      const promise = new Promise<Record<string, unknown> | null>(resolve => (answer = resolve))
      asks.push({ sessionId, answer })
      return { id: `ask-${asks.length}`, answer: promise, withdraw: () => answer(null) }
    }
  })
  const browser = fake.browser!
  browser.state.mockReturnValue({ key, tabs: [{ id: 't', url: PLACE_ORDER.url, title: 'Checkout' }], activeId: 't', inWindow: false, working: false, paused: false })
  browser.hasPanel.mockReturnValue(true)
  browser.presents.mockReturnValue(true)
  browser.active.mockReturnValue({ tabId: 't', url: PLACE_ORDER.url, title: 'Checkout', contents: {} })
  browser.hands.mockReturnValue({ tabId: 't', contents: {}, page: { who: 'Shopper' } })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a turn interrupted while its locate is pending', () => {
  async function locating(fails = false, id: string | null = 'pending') {
    showChat(1, 's-1')
    const actual = await vi.importActual<typeof import('../src/main/sharedBrowserHands')>('../src/main/sharedBrowserHands')
    const recovery = vi.fn(() => true)
    const send = vi.fn()
    let reject!: (error: Error) => void
    const locate = new Promise<unknown>((_resolve, no) => { reject = no })
    const page: HandsPage = {
      run: vi.fn(() => locate), send, focus: vi.fn(), loads: () => 0, loading: () => false,
      pointer: { x: 0, y: 0, placed: false }, mac: false, who: 'Shopper', recoverUnanswered: recovery
    }
    fake.browser!.hands.mockReturnValue({ tabId: 't', contents: {}, page })
    let signal!: AbortSignal
    vi.mocked(actOnPage).mockImplementationOnce((page, action, stop, guard) => {
      signal = stop
      return actual.actOnPage(page, action, stop, guard)
    })
    const result = app.request(HOST, 'preview.act', { action: 'click', ref: 'e1', session_id: 's-1' }, id ?? undefined)
    await vi.advanceTimersByTimeAsync(0)
    expect(signal.aborted).toBe(false)
    const finish = async () => {
      if (fails) reject(new Error(FRAME_UNANSWERED))
      await vi.advanceTimersByTimeAsync(8_001)
      const reply = await result as { value: string }
      return JSON.parse(reply.value) as Record<string, unknown>
    }
    return { signal, recovery, send, finish }
  }

  it.each(['message.interrupted', 'session.interrupted'])('aborts on matching %s before a silent locate can recover', async type => {
    const { signal, recovery, send, finish } = await locating()
    // The controller is already aborted when the working line releases the tab.
    fake.browser!.release.mockImplementation(() => expect(signal.aborted).toBe(true))
    app.event(HOST, { type, session_id: 's-1' })
    expect(signal.aborted).toBe(true)
    expect(await finish()).toMatchObject({ success: false })
    expect(recovery).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it('aborts even without a request id, before a failed locate can recover', async () => {
    const { signal, recovery, send, finish } = await locating(true, null)
    app.event(HOST, { type: 'session.interrupted', session_id: 's-1' })
    expect(signal.aborted).toBe(true)
    expect(await finish()).toMatchObject({ success: false })
    expect(recovery).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    { host: 'https://other.example.com', session_id: 's-1', replayed: false },
    { host: HOST, session_id: 's-2', replayed: false },
    { host: HOST, session_id: 's-1', replayed: true }
  ])('ignores an unrelated or replayed interruption: %j', async ({ host, ...event }) => {
    const { signal, recovery, send, finish } = await locating(true)
    app.event(host, { type: 'message.interrupted', ...event })
    expect(signal.aborted).toBe(false)
    expect(await finish()).toMatchObject({ success: false, error: UNANSWERED_AFTER_RELOAD })
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('cancels a matching queued action without stopping another session’s active one', async () => {
    const { signal, finish } = await locating(true)
    showChat(2, 's-2')
    const queued = press('s-2')
    app.event(HOST, { type: 'session.interrupted', session_id: 's-2' })
    expect(signal.aborted).toBe(false)
    await finish()
    expect(await queued).toMatchObject({ success: false })
    expect(asks).toEqual([])
  })

  it.each([
    ['action', { action: 'click', ref: 'e1' }],
    ['look', { action: 'look' }]
  ])('cancels a matching queued no-ID %s after an interruption', async (_name, params) => {
    const { signal, finish } = await locating(true)
    showChat(2, 's-2')
    const queued = app.request(HOST, 'preview.act', { ...params, session_id: 's-2' }, undefined)
    if (!queued) throw new Error('no reply')
    app.event(HOST, { type: 'session.interrupted', session_id: 's-2' })
    expect(signal.aborted).toBe(false)
    await finish()
    expect(JSON.parse(((await queued) as { value: string }).value)).toMatchObject({ success: false })
    expect(asks).toEqual([])
  })
})

describe('a late Allow once (desktop issue 861)', () => {
  it('lets only the chat it was asked in through, and another chat with the bot is asked for its own', async () => {
    showChat(1, 's-1')
    showChat(2, 's-2')
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    expect(asks.map(a => a.sessionId)).toEqual(['s-1'])

    asks[0].answer({ choice: 'once' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.filter(s => s.channel === IPC.browserGoAhead).map(s => s.to)).toEqual([1])

    // The other chat's identical press is held and asked about, not let through on s-1's Allow.
    expect(await heldPress('s-2')).toMatchObject({ success: false })
    expect(asks.map(a => a.sessionId)).toEqual(['s-1', 's-2'])

    // s-1's retry goes in unasked, once.
    expect(await press('s-1')).toMatchObject({ success: true })
    expect(asks).toHaveLength(2)
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    expect(asks).toHaveLength(3)
  })

  it("answers the bot's own retry that is waiting on the same card, with no go-ahead and no once armed", async () => {
    showChat(1, 's-1')
    // The first press is held and the bot stops waiting before the answer.
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    expect(asks).toHaveLength(1)

    // The bot asks again for the same press: it waits on that same card, not a second one.
    const retry = press('s-1')
    await vi.advanceTimersByTimeAsync(0)
    expect(asks).toHaveLength(1)

    asks[0].answer({ choice: 'once' })
    await vi.advanceTimersByTimeAsync(0)

    // The waiting retry goes in through the answer itself. No go-ahead is sent: the press happens here.
    expect(await retry).toMatchObject({ success: true })
    expect(sent.filter(s => s.channel === IPC.browserGoAhead)).toEqual([])

    // Nothing was armed for later: the next press is put to the user again.
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    expect(asks).toHaveLength(2)
  })

  it('keeps no once when the chat that was asked is gone before the answer', async () => {
    showChat(1, 's-1')
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    closeChat(1)

    asks[0].answer({ choice: 'once' })
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.filter(s => s.channel === IPC.browserGoAhead)).toEqual([])

    // The chat back on screen is asked again: nothing was armed while nobody could hear the go-ahead.
    showChat(1, 's-1')
    expect(await heldPress('s-1')).toMatchObject({ success: false })
    expect(asks).toHaveLength(2)
  })
})
