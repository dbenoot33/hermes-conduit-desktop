// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import { ChatCheck, CHECK_BRIDGE_MS, CHECK_DELAY_MS } from '../src/renderer/src/state/chatCheck'
import { memoryLargeStore } from '../src/renderer/src/state/keptLarge'
import { savedTranscript, saveTranscript, setSavedChatStore } from '../src/renderer/src/state/savedTranscripts'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import type { TranscriptItem } from '../src/renderer/src/state/transcript'
import { useChat } from '../src/renderer/src/state/useChat'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('what the open chat says about reading its messages', () => {
  const heard = (check: ChatCheck) => {
    const seen: string[] = []
    check.subscribe(() => seen.push(check.get()))
    return seen
  }

  it('says nothing of a read that lands quickly, and draws nothing for it', () => {
    const check = new ChatCheck()
    const seen = heard(check)
    const end = check.begin()
    vi.advanceTimersByTime(CHECK_DELAY_MS - 1)
    end()
    check.pass()
    vi.advanceTimersByTime(60_000)
    expect(seen).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('shows a slow read, and goes once it’s done', () => {
    const check = new ChatCheck()
    const end = check.begin()
    vi.advanceTimersByTime(CHECK_DELAY_MS)
    expect(check.get()).toBe('checking')
    end()
    end()
    vi.advanceTimersByTime(CHECK_BRIDGE_MS)
    expect(check.get()).toBe('hidden')
    check.begin()
    vi.advanceTimersByTime(CHECK_DELAY_MS - 1)
    expect(check.get()).toBe('hidden')
  })

  it('takes two reads of one check as one: no blink, no second wait', () => {
    const check = new ChatCheck()
    const seen = heard(check)
    const first = check.begin()
    vi.advanceTimersByTime(500)
    first()
    vi.advanceTimersByTime(100)
    const second = check.begin()
    vi.advanceTimersByTime(200)
    expect(check.get()).toBe('checking')
    second()
    vi.advanceTimersByTime(100)
    check.begin()
    vi.advanceTimersByTime(1_000)
    expect(seen).toEqual(['checking'])
  })

  it('gives a read after the pause its own wait when the timer runs late', () => {
    for (const shown of [false, true]) {
      const check = new ChatCheck()
      const end = check.begin()
      vi.advanceTimersByTime(shown ? CHECK_DELAY_MS : 500)
      end()
      // The clock moves on, and the timer hasn't run yet.
      vi.setSystemTime(Date.now() + CHECK_BRIDGE_MS + 100)
      check.begin()
      expect(check.get()).toBe('hidden')
      vi.advanceTimersByTime(CHECK_DELAY_MS - 1)
      expect(check.get()).toBe('hidden')
      vi.advanceTimersByTime(1)
      expect(check.get()).toBe('checking')
    }
  })

  it('keeps a failure up through its retry until a read works', () => {
    const check = new ChatCheck()
    const end = check.begin()
    check.fail()
    end()
    expect(check.get()).toBe('hidden')
    vi.advanceTimersByTime(CHECK_BRIDGE_MS)
    expect(check.get()).toBe('failed')
    vi.advanceTimersByTime(600_000)
    expect(check.get()).toBe('failed')
    const again = check.begin()
    expect(check.get()).toBe('retrying')
    check.fail()
    again()
    expect(check.get()).toBe('failed')
    const last = check.begin()
    check.pass()
    last()
    expect(check.get()).toBe('hidden')
    vi.advanceTimersByTime(60_000)
    expect(check.get()).toBe('hidden')
  })

  it('never speaks for the chat before', () => {
    for (const slow of [true, false]) {
      const check = new ChatCheck()
      const end = check.begin()
      if (!slow) check.fail()
      if (!slow) end()
      vi.advanceTimersByTime(CHECK_DELAY_MS)
      expect(check.get()).toBe(slow ? 'checking' : 'failed')
      check.reset()
      expect(check.get()).toBe('hidden')
      check.begin()
      end()
      vi.advanceTimersByTime(CHECK_DELAY_MS)
      expect(check.get()).toBe('checking')
    }
  })
})

type Listener = (event: { type: string; session_id?: string }) => void
type Answer = { ok: true; result: unknown } | { ok: false; error: string; code?: number }

describe('the reads of an open chat', () => {
  let listeners: Listener[] = []
  let sent: string[] = []
  let resume: () => Promise<Answer>
  let tip: () => Promise<Answer>
  const chat = (rows: { role: string; text: string; row_id: number }[]): Answer => ({ ok: true, result: { session_id: 'live-1', stored_session_id: 's1', running: false, messages: rows } })
  const first = { role: 'user', text: 'Write the report', row_id: 1 }
  const second = { role: 'assistant', text: 'Written elsewhere', row_id: 2 }
  const newest = (id: number): Answer => ({ ok: true, result: { messages: [{ role: 'assistant', id }] } })
  const lost: Answer = { ok: false, error: 'socket hang up' }

  beforeEach(() => {
    setSavedChatStore(memoryLargeStore())
    forgetTranscripts('https://h')
    listeners = []
    sent = []
    resume = async () => chat([first])
    tip = async () => newest(1)
    ;(window as unknown as { conduit: unknown }).conduit = {
      platform: 'win32',
      rpcOutcome: async (method: string) => {
        sent.push(method)
        return method === 'session.resume' ? resume() : { ok: false, error: 'not here', code: 404 }
      },
      httpOutcome: async (_method: string, path: string) => (path.includes('limit=1&') ? tip() : { ok: false, error: 'not here', code: 404 }),
      onEvent: (listener: Listener) => {
        listeners.push(listener)
        return () => (listeners = listeners.filter(l => l !== listener))
      }
    }
  })

  const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  const changed = async () => {
    act(() => listeners.forEach(l => l({ type: 'sessions.changed' })))
    await wait(2_000)
  }
  const open = async (id = 's1') => {
    const hook = renderHook(({ id, connected }: { id: string; connected: boolean }) => useChat(id, undefined, false, connected, false, undefined, 'https://h'), { id, connected: true })
    await wait(300)
    return hook
  }
  const texts = (hook: Awaited<ReturnType<typeof open>>) => hook.result().transcriptStore.get().items.map(i => ('text' in i ? i.text : i.kind))

  it('says nothing, and draws nothing again, when the chat is up to date', async () => {
    const hook = await open()
    const renders = hook.renders()
    await changed()
    expect(hook.result().check.get()).toBe('hidden')
    expect(hook.renders()).toBe(renders)
    hook.unmount()
  })

  it('warns when the newest row can’t be read, and a later read takes it down', async () => {
    const hook = await open()
    tip = async () => lost
    await changed()
    expect(hook.result().check.get()).toBe('failed')
    tip = async () => newest(1)
    await changed()
    expect(hook.result().check.get()).toBe('hidden')
    hook.unmount()
  })

  it('leaves a refusal alone: another try would hear the same', async () => {
    const hook = await open()
    tip = async () => ({ ok: false, error: 'no such chat', code: 404 })
    await changed()
    expect(hook.result().check.get()).toBe('hidden')
    hook.unmount()
  })

  it('reads the whole chat again after a whole read failed, and never takes its newest row alone for it', async () => {
    const hook = await open()
    resume = async () => lost
    act(() => listeners.forEach(l => l({ type: 'session.replay_gap', session_id: 'live-1' })))
    await wait(300)
    expect(hook.result().check.get()).toBe('failed')
    // The newest row is one it has drawn; what the gap lost may still be missing.
    await changed()
    expect(hook.result().check.get()).toBe('failed')
    resume = async () => chat([first, second])
    await changed()
    expect(hook.result().check.get()).toBe('hidden')
    expect(texts(hook)).toEqual(['Write the report', 'Written elsewhere'])
    hook.unmount()
  })

  it('Retry reads the chat once however often it’s pressed, and sends nothing', async () => {
    const hook = await open()
    tip = async () => lost
    await changed()
    let answer: (a: Answer) => void = () => {}
    resume = () => new Promise(resolve => (answer = resolve))
    sent = []
    act(() => {
      hook.result().checkAgain()
      hook.result().checkAgain()
    })
    expect(hook.result().check.get()).toBe('retrying')
    expect(sent).toEqual(['session.resume'])
    answer(chat([first, second]))
    // Its rows came without the pages' route, so the open may ask for them whole: still only reads.
    resume = async () => chat([first, second])
    await wait(300)
    expect(hook.result().check.get()).toBe('hidden')
    expect(texts(hook)).toEqual(['Write the report', 'Written elsewhere'])
    expect(sent.filter(m => m === 'prompt.submit' || m === 'session.create')).toEqual([])
    hook.unmount()
  })

  it.each([503, 5000, 5001])('keeps the right chat with a read-only Retry after error %i', async code => {
    const hook = await open()
    resume = async () => ({ ok: false, error: 'busy', code })
    hook.rerender({ id: 's2', connected: true })
    await wait(300)
    // Never read here: nothing to keep, so the error line speaks alone.
    expect(hook.result().check.failed()).toBe(false)
    expect(hook.result().error).toBe('busy')
    hook.rerender({ id: 's1', connected: true })
    await wait(300)
    expect(texts(hook)).toEqual(['Write the report'])
    expect(hook.result().check.get()).toBe('failed')
    expect(hook.result().error).toBe('busy')
    sent = []
    resume = async () => chat([first, second])
    act(() => {
      hook.result().checkAgain()
      hook.result().checkAgain()
    })
    await wait(300)
    expect(hook.result().check.get()).toBe('hidden')
    expect(hook.result().error).toBeNull()
    expect(sent).toEqual(['session.resume'])
    expect(hook.result().chat.liveId).toBe('live-1')
    expect(texts(hook)).toEqual(['Write the report', 'Written elsewhere'])
    hook.unmount()
  })

  it('accepts a saved copy that arrives after a storage error, but not after access is withdrawn on Retry', async () => {
    const store = memoryLargeStore()
    let release!: () => void
    const gate = new Promise<void>(resolve => (release = resolve))
    setSavedChatStore({ ...store, get: async key => { await gate; return store.get(key) } })
    await saveTranscript('s1', undefined, { running: false, items: [{ kind: 'user', key: '1', text: 'saved' } as TranscriptItem] }, 'https://h')
    resume = async () => ({ ok: false, code: 5001, reason: 'storage_unavailable', error: 'storage_unavailable' })
    const hook = await open()
    expect(hook.result().error).toBe('storage_unavailable')
    release()
    await wait(300)
    expect(texts(hook)).toEqual(['saved'])
    expect(hook.result().check.get()).toBe('failed')
    resume = async () => ({ ok: false, code: 4001, reason: 'permission_denied', error: 'permission_denied' })
    act(() => hook.result().checkAgain())
    await wait(300)
    expect(texts(hook)).toEqual([])
    expect(hook.result().error).toBe('permission_denied')
    expect(hook.result().check.get()).toBe('hidden')
    expect(await savedTranscript('s1', undefined, 'https://h')).toBeNull()
    hook.rerender({ id: 's1', connected: false })
    await wait(300)
    expect(texts(hook)).toEqual([])
    hook.unmount()
  })

  it.each(['host', 'profile'])('never borrows a dropped chat across a %s change with the same id', async field => {
    const here = { host: 'https://h', profile: 'default', connected: true }
    const hook = renderHook(({ host, profile, connected }: typeof here) => useChat('s1', profile, false, connected, false, undefined, host), here)
    await wait(300)
    expect(hook.result().transcriptStore.get().items).toHaveLength(1)
    hook.rerender({ ...here, connected: false })
    resume = async () => ({ ok: false, code: 5000, error: 'storage busy' })
    hook.rerender({ ...here, [field]: field === 'host' ? 'https://other' : 'other' })
    expect(hook.result().transcriptStore.get().items).toHaveLength(0)
    await wait(300)
    expect(hook.result().transcriptStore.get().items).toHaveLength(0)
    expect(hook.result().error).toBe('storage busy')
    hook.unmount()
  })

  it.each([
    { code: 4001, reason: 'permission_denied' },
    { code: 403, reason: 'forbidden' },
    { code: 4064, reason: 'profile_mismatch' },
    { code: 4132, reason: 'kanban' },
    { code: 5000, reason: 'permission_denied' }
  ])('a refusal beats the copy: $code $reason', async ({ code, reason }) => {
    const hook = await open()
    hook.rerender({ id: 's1', connected: false })
    expect(texts(hook)).toEqual(['Write the report'])
    resume = async () => ({ ok: false, code, reason, error: reason })
    hook.rerender({ id: 's1', connected: true })
    await wait(300)
    expect(texts(hook)).toEqual([])
    expect(hook.result().error).toBeTruthy()
    expect(hook.result().check.failed()).toBe(false)
    hook.rerender({ id: 's1', connected: false })
    await wait(300)
    expect(texts(hook)).toEqual([])
    hook.unmount()
  })

  it.each(['before', 'after', 'accepted'])('keeps a send across a failed reconnect: %s the read', async order => {
    const hook = await open()
    const bridge = (window as unknown as { conduit: { rpcOutcome: (method: string) => Promise<Answer> } }).conduit
    const rpc = bridge.rpcOutcome
    let answer!: (result: Answer) => void
    bridge.rpcOutcome = method => {
      if (method !== 'prompt.submit') return rpc(method)
      sent.push(method)
      return new Promise(resolve => (answer = resolve))
    }
    act(() => void hook.result().send('Still here'))
    await wait(10)
    expect(texts(hook)).toEqual(['Write the report', 'Still here'])
    hook.rerender({ id: 's1', connected: false })
    let failOpen!: (result: Answer) => void
    resume = () => new Promise(resolve => (failOpen = resolve))
    hook.rerender({ id: 's1', connected: true })
    await wait(10)
    if (order === 'before') {
      answer(lost)
      await wait(10)
    }
    failOpen({ ok: false, code: 5001, error: 'storage_unavailable' })
    await wait(300)
    if (order !== 'before') {
      answer(order === 'accepted' ? { ok: true, result: { status: 'queued' } } : lost)
      await wait(10)
    }
    expect(texts(hook)).toEqual(['Write the report', 'Still here', ...(order === 'accepted' ? [] : ['Not sent: socket hang up'])])
    expect(hook.result().check.get()).toBe('failed')
    resume = async () => chat([first, second])
    act(() => hook.result().checkAgain())
    await wait(300)
    expect(hook.result().chat.liveId).toBe('live-1')
    expect(sent.filter(method => method === 'prompt.submit')).toHaveLength(1)
    hook.unmount()
  })

  it('counts an open as a check only once the chat has rows on screen', async () => {
    let answer: (a: Answer) => void = () => {}
    resume = () => new Promise(resolve => (answer = resolve))
    // One no test before has read, so no copy of it was kept.
    const hook = await open('fresh')
    await wait(2_000)
    expect(hook.result().check.get()).toBe('hidden')
    resume = async () => chat([first])
    answer(chat([first]))
    await wait(100)
    expect(texts(hook)).toEqual(['Write the report'])
    expect(hook.result().check.get()).toBe('hidden')
    // Back in it, its kept rows stand while it's read again.
    hook.rerender({ id: 's2', connected: true })
    await wait(300)
    resume = () => new Promise(resolve => (answer = resolve))
    hook.rerender({ id: 'fresh', connected: true })
    await wait(1_000)
    expect(hook.result().check.get()).toBe('checking')
    resume = async () => chat([first])
    answer(chat([first]))
    await wait(500)
    expect(hook.result().check.get()).toBe('hidden')
    hook.unmount()
  })

  it('drops a warning with the chat, and with the connection', async () => {
    const hook = await open()
    tip = async () => lost
    await changed()
    expect(hook.result().check.get()).toBe('failed')
    hook.rerender({ id: 's2', connected: true })
    expect(hook.result().check.get()).toBe('hidden')
    await wait(300)
    await changed()
    expect(hook.result().check.get()).toBe('failed')
    hook.rerender({ id: 's2', connected: false })
    await wait(5_000)
    expect(hook.result().check.get()).toBe('hidden')
    hook.unmount()
  })
})

describe('where it shows', () => {
  let root: Root | null = null
  let host: HTMLElement
  beforeEach(() => {
    ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
      get: (target, key: string) => (key in target ? target[key] : () => () => {})
    })
    host = document.createElement('div')
    root = createRoot(host)
  })
  afterEach(() => act(() => root?.unmount()))
  const row = { kind: 'user', key: 'row-1', text: 'Hello' } as TranscriptItem
  const load = async (path: string, name: string) => ((await import(/* @vite-ignore */ path)) as Record<string, Parameters<typeof createElement>[0]>)[name]!

  it('draws a mark over the chat for a slow read only, never over a running turn or the next chat', async () => {
    const LiveTranscript = await load('../src/renderer/src/components/Transcript.tsx', 'LiveTranscript')
    const store = new TranscriptStore({ running: false, items: [row] })
    const check = new ChatCheck()
    const show = (props: object = {}) => act(() => root!.render(createElement(LiveTranscript as never, { store, check, chatId: 'a', loading: true, error: null, ...props })))
    const mark = () => host.querySelector('.chat-check-dot')
    show()
    expect(host.textContent).not.toContain('Loading…')
    expect(mark()).toBeNull()
    // Its live region is there before its words, or a screen reader may not say them.
    const region = host.querySelector('.jump-latest-dock [role="status"]')
    expect(region?.textContent).toBe('')
    const end = check.begin()
    act(() => void vi.advanceTimersByTime(CHECK_DELAY_MS))
    expect(mark()).not.toBeNull()
    expect(host.contains(region) && region?.textContent).toBe('Checking for new messages…')
    act(() => store.set({ running: true, items: [row] }))
    act(() => void vi.advanceTimersByTime(300))
    expect(mark()).toBeNull()
    act(() => store.set({ running: false, items: [row] }))
    expect(mark()).not.toBeNull()
    end()
    act(() => check.reset())
    show({ chatId: 'b' })
    expect(mark()).toBeNull()
    expect(region?.textContent).toBe('')
  })

  it('says a failure once, with a Retry that waits while it reads', async () => {
    const ChatCheckLine = await load('../src/renderer/src/components/ChatCheckLine.tsx', 'ChatCheckLine')
    const store = new TranscriptStore({ running: false, items: [row] })
    const check = new ChatCheck()
    const onRetry = vi.fn()
    const show = (connected: boolean, elsewhere = false) =>
      act(() => root!.render(createElement(ChatCheckLine as never, { store, check, connected, elsewhere, onRetry })))
    show(true)
    expect(host.innerHTML).toBe('')
    act(() => {
      check.fail()
      vi.advanceTimersByTime(CHECK_BRIDGE_MS)
    })
    expect(host.textContent).toContain('Couldn’t check for new messages')
    act(() => host.querySelector('button')!.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
    act(() => void check.begin())
    act(() => host.querySelector('button')!.click())
    expect(onRetry).toHaveBeenCalledTimes(1)
    act(() => store.set({ running: true, items: [row] }))
    expect(host.innerHTML).toBe('')
    act(() => store.set({ running: false, items: [row] }))
    show(true, true)
    expect(host.innerHTML).toBe('')
    show(false)
    expect(host.innerHTML).toBe('')
  })

  it('holds Retry while a message is on its way, and leaves the keyboard in the message box once it works', async () => {
    const ChatCheckLine = await load('../src/renderer/src/components/ChatCheckLine.tsx', 'ChatCheckLine')
    const store = new TranscriptStore({ running: false, items: [{ ...row, pending: true } as TranscriptItem] })
    const check = new ChatCheck()
    const onRetry = vi.fn()
    document.body.append(host)
    act(() =>
      root!.render(
        createElement('div', null, createElement(ChatCheckLine as never, { store, check, connected: true, elsewhere: false, onRetry }), createElement('div', { className: 'composer' }, createElement('textarea', { 'aria-label': 'Message' })))
      )
    )
    act(() => {
      check.fail()
      vi.advanceTimersByTime(CHECK_BRIDGE_MS)
    })
    act(() => host.querySelector('button')!.click())
    expect(onRetry).not.toHaveBeenCalled()
    expect(host.querySelector('button')!.getAttribute('aria-disabled')).toBe('true')
    act(() => store.set({ running: false, items: [row] }))
    host.querySelector('button')!.focus()
    act(() => check.pass())
    expect(host.querySelector('.chat-check-line')).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('textarea'))
    host.remove()
  })
})
