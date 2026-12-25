// @vitest-environment happy-dom
import { createRequire } from 'node:module'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import type { Card } from '../src/renderer/src/state/boards'
import type { CardChat } from '../src/renderer/src/state/cardActions'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  keptGateway: () => ({ http: vi.fn() }),
  shownHostHttp: (host: string) => (...args: unknown[]) => http(host, ...args)
}))

createRequire(import.meta.url)('../src/shared/cards/runtime.js')
type Runtime = { createCard: (card: unknown, saved?: unknown) => { render: () => object; dispatch: (event: unknown) => object } }
const runtime = (globalThis as unknown as { ConduitCardRuntime: Runtime }).ConduitCardRuntime

const { useCardProgram, useCardFrameForTests, SAVE_AFTER_MS, EVENT_MS } = await import('../src/renderer/src/state/cardRuntime')

const counter = {
  type: 'composed',
  title: 'Counter',
  state: [{ name: 'count', number: 0 }],
  code: 'function add(state) { return { count: state.count + 1 } }\nfunction less(state) { return { count: state.count - 1 } }\nfunction spin() { for (;;) {} }',
  sections: [{ items: [{ kind: 'text', text: '0', bind: [{ to: 'text', expr: 'String(count)' }] }] }],
  actions: [
    { label: 'Add', action: 'run', on: 'add' },
    { label: 'Spin', action: 'run', on: 'spin' },
    { label: 'Less', action: 'run', on: 'less' }
  ]
} as Card

const chat: CardChat = {
  chat: 'https://a\u001Fdefault\u001Fs1',
  host: 'https://a',
  profile: 'default',
  sessionIds: ['s1', 's2'],
  canSend: true,
  taps: true,
  drops: true,
  states: true,
  written: true,
  send: async () => true,
  latest: () => ({ chat: chat.chat, canSend: true })
}

/** Plays the sandboxed frame: each card's messages run in the runtime here; a card that spins never answers. */
const cards = new Map<string, ReturnType<Runtime['createCard']>>()
const frameWindow = {
  postMessage(data: { conduitCard: { card: string; op?: string; message: Record<string, unknown> } }) {
    const { card, op, message } = data.conduitCard
    if (op === 'stop') return void cards.delete(card)
    queueMicrotask(() => {
      if (message.op === 'load') {
        // A card whose code the runtime couldn't load answers with errors only.
        if ((message.card as Card).title === 'Broken') return answer(card, { errors: ['x'], id: message.id })
        cards.set(card, runtime.createCard(message.card, message.saved))
        return answer(card, { ...cards.get(card)!.render(), id: message.id })
      }
      const event = message.event as { path: string }
      if (event.path === 'actions.1') return
      // The card's code posting its own answer, with state of the wrong type.
      // A step back: the card's code taking one off.
      if (event.path === 'back') return answer(card, { ...cards.get(card)!.dispatch({ path: 'actions.2' }), id: message.id })
      if (event.path === 'forged') return answer(card, { ...cards.get(card)!.render(), state: { count: 'lots' }, id: message.id })
      answer(card, { ...cards.get(card)!.dispatch(event), id: message.id })
    })
  }
} as unknown as Window
const answer = (card: string, data: unknown) =>
  window.dispatchEvent(new MessageEvent('message', { data: { conduitCardAnswer: { card, answer: data } }, source: frameWindow as never }))
useCardFrameForTests(frameWindow)

const shownText = (card: Card | null) => ((card?.sections as { items: { text: string }[] }[] | undefined)?.[0]?.items[0]?.text ?? null)

beforeEach(() => {
  http.mockReset()
  http.mockImplementation(async (_host: string, method: string) => (method === 'GET' ? { states: { counter: [{ name: 'count', number: 4 }] } } : { states: {} }))
})
afterEach(() => vi.useRealTimers())

describe("an interactive card's program", () => {
  it('starts from the state the chat saved, answers a run button, and saves once a second after the last change', async () => {
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    expect(http).toHaveBeenCalledWith('https://a', 'GET', '/api/plugins/conduit_push/boards/card-state?profile=default&session=s1&session=s2', undefined, 5000)
    expect(shownText(hook.result().drawn)).toBe('4')
    vi.useFakeTimers()
    await act(async () => {
      await hook.result().run('actions.0')
      await hook.result().run('actions.0')
    })
    expect(shownText(hook.result().drawn)).toBe('6')
    expect(http.mock.calls.filter(call => call[1] === 'POST')).toHaveLength(0)
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    const posts = http.mock.calls.filter(call => call[1] === 'POST')
    expect(posts).toEqual([
      ['https://a', 'POST', '/api/plugins/conduit_push/boards/card-state?profile=default', { sessions: ['s1', 's2'], key: 'counter', title: 'Counter', state: [{ name: 'count', number: 6 }] }]
    ])
    hook.unmount()
  })

  it("keeps a kept card's state on its page, never in a chat", async () => {
    const saved: unknown[] = []
    const page = { read: async () => [{ name: 'count', number: 7 }], save: async (state: unknown) => (saved.push(state), true) }
    const kept: CardChat = { ...chat, sessionIds: [], canSend: false, page }
    const hook = renderHook(() => useCardProgram(counter, kept), undefined)
    await settle()
    expect(shownText(hook.result().drawn)).toBe('7')
    vi.useFakeTimers()
    await act(async () => void (await hook.result().run('actions.0')))
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    expect(saved).toEqual([[{ name: 'count', number: 8 }]])
    expect(http).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('saves only state of the types the card declares, whatever its worker answers', async () => {
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    vi.useFakeTimers()
    await act(async () => void (await hook.result().change('forged', '')))
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    const posts = http.mock.calls.filter(call => call[1] === 'POST')
    expect(posts.map(call => (call[3] as { state: unknown }).state)).toEqual([[]])
    hook.unmount()
  })

  it('loads before a change made while the saved state is read, and keeps that state', async () => {
    let read: (value: unknown) => void = () => undefined
    http.mockImplementation((_host: string, method: string) =>
      method === 'GET' ? new Promise(resolve => (read = resolve)) : Promise.resolve({ states: {} })
    )
    vi.useFakeTimers()
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    let done: Promise<void> = Promise.resolve()
    act(() => void (done = hook.result().run('actions.0')))
    await act(async () => {
      read({ states: { counter: [{ name: 'count', number: 4 }] } })
      await done
    })
    expect(shownText(hook.result().drawn)).toBe('5')
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    expect(http.mock.calls.filter(call => call[1] === 'POST').map(call => (call[3] as { state: unknown }).state)).toEqual([[{ name: 'count', number: 5 }]])
    hook.unmount()
  })

  it("saves nothing for a card whose kept state couldn't be read, since a save replaces it all", async () => {
    http.mockImplementation(async (_host: string, method: string) => {
      if (method === 'GET') throw new Error('offline')
      return { states: {} }
    })
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    vi.useFakeTimers()
    await act(async () => void (await hook.result().run('actions.0')))
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    hook.unmount()
    expect(http.mock.calls.filter(call => call[1] === 'POST')).toEqual([])
  })

  it('saves nothing for a card when the host answers with no states', async () => {
    http.mockImplementation(async (_host: string, method: string) => (method === 'GET' ? null : { states: {} }))
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    expect(shownText(hook.result().drawn)).toBe('0')
    vi.useFakeTimers()
    await act(async () => void (await hook.result().run('actions.0')))
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    hook.unmount()
    expect(http.mock.calls.filter(call => call[1] === 'POST')).toEqual([])
  })

  it('saves nothing when the state goes back to what was kept before the save was due', async () => {
    const hook = renderHook(() => useCardProgram(counter, chat), undefined)
    await settle()
    vi.useFakeTimers()
    await act(async () => void (await hook.result().run('actions.0')))
    await act(async () => void (await hook.result().run('back')))
    expect(shownText(hook.result().drawn)).toBe('4')
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    expect(http.mock.calls.filter(call => call[1] === 'POST')).toEqual([])
    hook.unmount()
  })

  it('stops a card whose load answered with errors only, and asks it nothing more', async () => {
    const broken = { ...counter, title: 'Broken' } as Card
    const hook = renderHook(() => useCardProgram(broken, null), undefined)
    await settle()
    expect(hook.result().stopped).toBe(true)
    expect(hook.result().drawn).toBe(broken)
    const posted = vi.spyOn(frameWindow, 'postMessage')
    await act(async () => void (await hook.result().run('actions.0')))
    expect(posted).not.toHaveBeenCalled()
    posted.mockRestore()
    hook.unmount()
  })

  it('stops code that takes too long, and shows the card as it came', async () => {
    const hook = renderHook(() => useCardProgram(counter, null), undefined)
    await settle()
    expect(shownText(hook.result().drawn)).toBe('0')
    vi.useFakeTimers()
    let done: Promise<void> = Promise.resolve()
    act(() => void (done = hook.result().run('actions.1')))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(EVENT_MS)
      await done
    })
    expect(hook.result().stopped).toBe(true)
    expect(hook.result().drawn).toBe(counter)
    hook.unmount()
  })
})

describe("the runtime frame's start", () => {
  it("isn't charged to the first card, and a frame that never loads stops it", async () => {
    vi.resetModules()
    const fresh = await import('../src/renderer/src/state/cardRuntime')
    const { renderHook: draw } = await import('./hookHarness')
    vi.useFakeTimers()
    const plain = { ...counter } as Card
    const hook = draw(() => fresh.useCardProgram(plain, null), undefined)
    await act(async () => void (await vi.advanceTimersByTimeAsync(fresh.LOAD_MS + 500)))
    expect(hook.result().stopped).toBe(false)
    await act(async () => void (await vi.advanceTimersByTimeAsync(fresh.FRAME_MS)))
    expect(hook.result().stopped).toBe(true)
    hook.unmount()
    document.querySelector('iframe')?.remove()
  })

  it('goes on from its values as a card still being written grows', async () => {
    const hook = renderHook(({ card }: { card: Card }) => useCardProgram(card, chat, true), { card: counter })
    await settle()
    await act(async () => void (await hook.result().run('actions.0')))
    expect(shownText(hook.result().drawn)).toBe('5')
    const reads = () => http.mock.calls.filter(call => call[1] === 'GET').length
    expect(reads()).toBe(1)
    const more = { ...counter, sections: [...(counter.sections as object[]), { items: [{ kind: 'text', text: 'More' }] }] } as Card
    hook.rerender({ card: more })
    // The card it was stays up until the new one is drawn.
    expect(shownText(hook.result().drawn)).toBe('5')
    await settle()
    expect((hook.result().drawn!.sections as unknown[]).length).toBe(2)
    expect(shownText(hook.result().drawn)).toBe('5')
    expect(reads()).toBe(1)
    // A new value of the card's is read from the host; the others stay as the user left them.
    hook.rerender({ card: { ...more, state: [{ name: 'count', number: 0 }, { name: 'extra', number: 1 }] } as Card })
    await settle()
    expect(shownText(hook.result().drawn)).toBe('5')
    expect(reads()).toBe(2)
    hook.unmount()
  })

  it("never sets a value a tool's answer gives back to one saved or held, and keeps the user's own", async () => {
    const card = (count: number) => ({ ...counter, state: [{ name: 'count', number: count }, { name: 'mine', number: 1 }] }) as Card
    http.mockImplementation(async (_h: string, method: string) =>
      method === 'GET' ? { states: { counter: [{ name: 'count', number: 4 }, { name: 'mine', number: 9 }] } } : { states: {} })
    const mine = { ...card(72), sections: [{ items: [{ kind: 'text', text: '', bind: [{ to: 'text', expr: 'count + "/" + mine' }] }] }] } as Card
    const hook = renderHook(({ card }: { card: Card }) => useCardProgram(card, chat, true, ['count']), { card: mine })
    await settle()
    expect(shownText(hook.result().drawn)).toBe('72/9')
    hook.rerender({ card: { ...mine, state: card(41).state } as Card })
    await settle()
    expect(shownText(hook.result().drawn)).toBe('41/9')
    // What the user sets after the answer stays as the same one is drawn again, until a new one comes.
    await act(async () => void (await hook.result().run('actions.0')))
    hook.rerender({ card: { ...mine, state: card(41).state, title: 'Counter ' } as Card })
    await settle()
    expect(shownText(hook.result().drawn)).toBe('42/9')
    hook.rerender({ card: { ...mine, state: card(50).state } as Card })
    await settle()
    expect(shownText(hook.result().drawn)).toBe('50/9')
    // What was still to be saved takes the answer's value.
    hook.unmount()
    const posts = http.mock.calls.filter(call => call[1] === 'POST')
    expect((posts.at(-1)![3] as { state: unknown }).state).toEqual([{ name: 'count', number: 50 }, { name: 'mine', number: 9 }])
  })

  it('hears again what it had not answered as the card grows, and saves it once', async () => {
    const hook = renderHook(({ card }: { card: Card }) => useCardProgram(card, chat, true), { card: counter })
    await settle()
    vi.useFakeTimers()
    await act(async () => void (await hook.result().run('actions.0')))
    let answered = false
    void hook.result().run('actions.0').then(() => (answered = true))
    const more = { ...counter, sections: [...(counter.sections as object[]), { items: [{ kind: 'text', text: 'More' }] }] } as Card
    hook.rerender({ card: more })
    await settle()
    await settle()
    expect(answered).toBe(true)
    expect(shownText(hook.result().drawn)).toBe('6')
    const saves = () => http.mock.calls.filter(call => call[1] === 'POST').map(call => (call[3] as { state: { number: number }[] }).state[0]!.number)
    expect(saves()).toEqual([])
    await act(async () => void vi.advanceTimersByTime(SAVE_AFTER_MS))
    expect(saves()).toEqual([6])
    hook.unmount()
  })
})
