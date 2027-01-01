// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'
import { CATCH_UP_SETTLE_MS } from '../src/renderer/src/state/chatCatchUp'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { memoryLargeStore, type LargeStore } from '../src/renderer/src/state/keptLarge'
import { saveTranscript, setSavedChatStore } from '../src/renderer/src/state/savedTranscripts'
import { withKeptRows, type HistoryRow, type TranscriptItem, type TranscriptState } from '../src/renderer/src/state/transcript'
import { forgetTranscripts, keepTranscript } from '../src/renderer/src/state/transcriptCache'

// A chat's session and its newest page are asked for at once, and whichever rows are here first are drawn: on Eric's
// host either one takes a second or more at times, and an open used to wait for one before it asked for the other.

const HOST = 'https://h'
type Event = { type: string; session_id?: string; payload?: unknown }
type Outcome = { ok: true; result: unknown } | { ok: false; error: string; code?: number; reason?: string }

const row = (id: number): HistoryRow => ({ id, role: id % 2 ? 'user' : 'assistant', content: `message ${id}` }) as HistoryRow
const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => row(from + i))

/** Each request in the order it was sent, answered when the test says so. */
let asked: { what: 'session' | 'whole session' | 'page' | string; answer: (outcome: Outcome) => void }[] = []
let listeners: ((event: Event) => void)[] = []

beforeEach(() => {
  forgetTranscripts(HOST)
  forgetChatLengths()
  setSavedChatStore(memoryLargeStore())
  asked = []
  listeners = []
  const ask = (what: string) => new Promise<Outcome>(answer => asked.push({ what, answer }))
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: (method: string, params: Record<string, unknown>) =>
      method === 'session.resume' ? ask(params.omit_messages ? 'session' : 'whole session') : Promise.resolve({ ok: true, result: {} }),
    httpOutcome: (_method: string, path: string) => {
      if (path.includes('/messages?')) return ask(path.includes('limit=1&') ? 'newest row' : /offset=0&/.test(path) ? 'page' : 'older page')
      return Promise.resolve({ ok: false, error: 'not here', code: 404 })
    },
    onEvent: (listener: (event: Event) => void) => {
      listeners.push(listener)
      return () => (listeners = listeners.filter(l => l !== listener))
    }
  }
})

let mounted: { unmount: () => void }[] = []
afterEach(() => {
  mounted.forEach(hook => hook.unmount())
  mounted = []
  setSavedChatStore(null)
  vi.useRealTimers()
})

const open = (id: string | null = 'a') => {
  const hook = renderHook(({ id }: { id: string | null }) => {
    const chat = useChat(id, undefined, true, true, false, undefined, HOST)
    return { ...chat, transcript: useTranscript(chat.transcriptStore) }
  }, { id })
  mounted.push(hook)
  return hook
}
const texts = (hook: ReturnType<typeof open>) => hook.result().transcript.items.map(i => ('text' in i ? i.text : i.kind))
const answer = async (what: string, outcome: Outcome) => {
  const at = asked.findIndex(request => request.what === what)
  if (at < 0) throw new Error(`never asked for: ${what}; asked for ${asked.map(a => a.what).join(', ')}`)
  const [request] = asked.splice(at, 1)
  await act(async () => request!.answer(outcome))
  await settle()
}
const session = (extra: Record<string, unknown> = {}): Outcome => ({
  ok: true,
  result: { session_id: 'live-a', stored_session_id: 'a', messages: [], messages_omitted: true, message_count: 4, running: false, ...extra }
})
const page = (messages: HistoryRow[]): Outcome => ({ ok: true, result: { messages } })
const said = (...ids: number[]) => ids.map(id => `message ${id}`)
const emit = (event: Event) => act(() => listeners.forEach(l => l(event)))
/** A saved copy is read from the computer, a few turns of the event loop away. */
const readSaved = () => act(async () => new Promise(resolve => setTimeout(resolve, 5)))
const copy = (...ids: number[]): TranscriptState => ({
  running: false,
  items: ids.map(id => ({ kind: id % 2 ? 'user' : 'assistant', key: `row-${id}`, text: `message ${id}` }) as TranscriptItem)
})

describe('opening a chat asks for its session and its newest page at once', () => {
  it('sends the session first, and the page without waiting for it', async () => {
    open()
    await settle()
    expect(asked.map(a => a.what)).toEqual(['session', 'page'])
  })

  it.each([
    ['a short chat', 4],
    ['a chat longer than its page', 500]
  ])('draws %s from its page while the session is still on its way', async (_label, count) => {
    const hook = open()
    await answer('page', page(rows(1, count)))
    expect(hook.result().transcript.items).toHaveLength(count)
    expect(hook.result().loading).toBe(true)
    expect(hook.result().chat.liveId).toBeNull()
    const drawn = hook.result().transcript.items
    await answer('session', session())
    expect(hook.result().chat.liveId).toBe('live-a')
    expect(hook.result().loading).toBe(false)
    // The same rows: nothing is drawn a second time.
    expect(hook.result().transcript.items).toBe(drawn)
    expect(asked).toEqual([])
  })

  it('draws the page once it lands when the session came first', async () => {
    const hook = open()
    await answer('session', session())
    expect(hook.result().loading).toBe(true)
    await answer('page', page(rows(1, 4)))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    expect(hook.result().chat.liveId).toBe('live-a')
    expect(asked).toEqual([])
  })

  it('opens a chat with nothing stored as empty, asking for nothing more', async () => {
    const hook = open()
    await answer('page', page([]))
    await answer('session', session({ message_count: 0 }))
    expect(hook.result().loading).toBe(false)
    expect(hook.result().error).toBeNull()
    expect(hook.result().transcript.items).toEqual([])
    expect(asked).toEqual([])
  })

  it('draws no page over a refusal that came first', async () => {
    const hook = open()
    await answer('session', { ok: false, error: 'session not found', code: 4001 })
    expect(hook.result().chatGone).toBe(true)
    await answer('page', page(rows(1, 4)))
    expect(hook.result().transcript.items).toEqual([])
  })
})

describe('the render that moves to another chat', () => {
  it('is told apart, so the last chat’s rows aren’t drawn as the next one’s', async () => {
    const seen: { id: string | null; switching: boolean; rows: number }[] = []
    const hook = renderHook(({ id, profile }: { id: string | null; profile?: string }) => {
      const chat = useChat(id, profile, true, true, false, undefined, HOST)
      const transcript = useTranscript(chat.transcriptStore)
      seen.push({ id, switching: chat.switching, rows: transcript.items.length })
      return { ...chat, transcript }
    }, { id: 'a' } as { id: string | null; profile?: string })
    mounted.push(hook)
    await answer('page', page(rows(1, 4)))
    await answer('session', session())
    expect(seen.some(render => render.switching)).toBe(false)

    seen.length = 0
    hook.rerender({ id: 'b' })
    // Its rows are still the last chat's there, and every render after holds the new one's.
    expect(seen[0]).toEqual({ id: 'b', switching: true, rows: 4 })
    expect(seen.slice(1).every(render => !render.switching && render.rows === 0)).toBe(true)
    seen.length = 0
    hook.rerender({ id: 'b', profile: 'nahida' })
    expect(seen[0]!.switching).toBe(true)
    expect(seen.at(-1)!.switching).toBe(false)
  })

  it('is not one for a chat made here, whose first message is already drawn', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const base = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) =>
      method === 'session.create' ? Promise.resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } }) : base(method, params)
    const seen: boolean[] = []
    const hook = renderHook(({ id }: { id: string | null }) => {
      const chat = useChat(id, undefined, true, true, false, undefined, HOST)
      seen.push(chat.switching)
      return { ...chat, transcript: useTranscript(chat.transcriptStore) }
    }, { id: null } as { id: string | null })
    mounted.push(hook)
    await act(async () => void (await hook.result().send('hello')))
    hook.rerender({ id: 'new' })
    expect(seen).not.toContain(true)
    expect(texts(hook as ReturnType<typeof open>)).toEqual(['hello'])
  })
})

describe('the whole resume still runs where the page can’t stand for the chat', () => {
  const whole = (count: number, running = false): Outcome => ({
    ok: true,
    result: { session_id: 'live-a', stored_session_id: 'a', messages: rows(1, count).map(r => ({ ...r, row_id: r.id })), running }
  })

  it('when the page couldn’t be read', async () => {
    const hook = open()
    await answer('page', { ok: false, error: 'timed out', code: 504 })
    await answer('session', session())
    await answer('whole session', whole(4))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    expect(hook.result().chat.liveId).toBe('live-a')
  })

  it('when the page came back empty for a chat that has rows', async () => {
    const hook = open()
    await answer('page', page([]))
    await answer('session', session())
    await answer('whole session', whole(4))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
  })

  it('when the gateway refuses to leave the messages out', async () => {
    const hook = open()
    await answer('session', { ok: false, error: 'invalid params: omit_messages', code: 4000, reason: 'invalid_params' })
    await answer('whole session', whole(4))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
  })

  it('when a short chat’s turn is running, so its rows and its reply so far are from one moment', async () => {
    const hook = open()
    await answer('page', page(rows(1, 3)))
    expect(texts(hook)).toEqual(said(1, 2, 3))
    await answer('session', session({ running: true, inflight: { assistant: 'half a rep' } }))
    await answer('whole session', whole(4, true))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    expect(hook.result().transcript.running).toBe(true)
  })

  it('when a turn ended after the session answered and before the page did', async () => {
    const hook = open()
    await answer('session', session())
    emit({ type: 'message.complete', session_id: 'live-a', payload: {} })
    // Read before the turn stored its reply.
    await answer('page', page(rows(1, 3)))
    await answer('whole session', whole(4))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
  })

  it('keeps the page when that resume fails', async () => {
    const hook = open()
    await answer('page', page(rows(1, 3)))
    await answer('session', session({ running: true }))
    await answer('whole session', { ok: false, error: 'busy', code: 500 })
    // The turn and the rows are read again on their own (longChat.ts).
    await answer('session', session())
    await answer('page', page(rows(1, 4)))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    expect(hook.result().error).toBeNull()
    expect(hook.result().transcript.running).toBe(false)
  })
})

describe('the copy saved on this computer, with Hermes connected', () => {
  it('stands for a chat this window hasn’t shown, until Hermes’ rows are here', async () => {
    await saveTranscript('a', undefined, copy(1, 2), HOST)
    const hook = open()
    await readSaved()
    expect(texts(hook)).toEqual(said(1, 2))
    expect(hook.result().loading).toBe(true)
    await answer('page', page(rows(1, 4)))
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    await answer('session', session())
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
  })

  it('stays up when the connection goes as the chat opens', async () => {
    await saveTranscript('a', undefined, copy(1, 2), HOST)
    const hook = open()
    await readSaved()
    await answer('session', { ok: false, error: 'Not connected to Hermes.', reason: 'not_connected' })
    expect(texts(hook)).toEqual(said(1, 2))
    expect(hook.result().error).toBeTruthy()
  })

  it('is never drawn over Hermes’ rows, nor in a chat opened after', async () => {
    const store = memoryLargeStore()
    let release: () => void = () => undefined
    const slow: LargeStore = {
      ...store,
      get: async key => {
        await new Promise<void>(resolve => (release = resolve))
        return store.get(key)
      }
    }
    setSavedChatStore(store)
    await saveTranscript('a', undefined, copy(1, 2), HOST)
    setSavedChatStore(slow)
    const hook = open()
    await answer('page', page(rows(1, 4)))
    release()
    await readSaved()
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
    await answer('session', session())

    setSavedChatStore(store)
    await saveTranscript('b', undefined, copy(7, 8), HOST)
    setSavedChatStore(slow)
    hook.rerender({ id: 'b' })
    await readSaved()
    hook.rerender({ id: null })
    release()
    await readSaved()
    expect(hook.result().transcript.items).toEqual([])
  })
})

describe('a chat opened again', () => {
  it('keeps the rows it draws as they are when Hermes has nothing newer', async () => {
    const hook = open()
    await answer('page', page(rows(1, 4)))
    await answer('session', session())
    hook.rerender({ id: null })
    hook.rerender({ id: 'a' })
    const drawn = hook.result().transcript.items
    expect(drawn).toHaveLength(4)
    await answer('page', page(rows(1, 4)))
    expect(hook.result().transcript.items).toBe(drawn)
    await answer('session', session())
    expect(hook.result().transcript.items).toBe(drawn)
  })

  it('draws no pages above a chat whose page is all of it now', async () => {
    // Its first rows were undone elsewhere since it was left.
    keepTranscript('a', undefined, copy(1, 2, 3, 4), HOST, { offset: 1000, more: false })
    const hook = open()
    await answer('page', page(rows(3, 2)))
    await answer('session', session())
    expect(texts(hook)).toEqual(said(3, 4))
  })

  it('asks for rows written while it opened, once it has', async () => {
    vi.useFakeTimers()
    const hook = open()
    await answer('page', page(rows(1, 3)))
    emit({ type: 'sessions.changed' })
    await act(async () => void (await vi.advanceTimersByTimeAsync(CATCH_UP_SETTLE_MS)))
    expect(asked.map(a => a.what)).toEqual(['session'])
    await answer('session', session())
    await act(async () => void (await vi.advanceTimersByTimeAsync(CATCH_UP_SETTLE_MS)))
    await answer('newest row', page([row(4)]))
    await answer('page', page(rows(1, 4)))
    await answer('session', session())
    expect(texts(hook)).toEqual(said(1, 2, 3, 4))
  })
})

describe('rows read again', () => {
  const tool = (result?: string): TranscriptItem => ({ kind: 'tool', key: 'tool-1', toolId: 'c1', name: 'terminal', running: false, args: '{"a":1}', ...(result ? { result } : {}) }) as unknown as TranscriptItem

  it('are the ones on screen where they say the same, and new ones where they don’t', () => {
    const drawn: TranscriptState = { running: false, items: [...copy(1, 2).items, tool()] }
    const again: TranscriptState = { running: false, items: [...copy(1, 2).items, tool('done'), ...copy(3).items] }
    const joined = withKeptRows(again, drawn)
    expect(joined.items).toEqual(again.items)
    expect(joined.items[0]).toBe(drawn.items[0])
    expect(joined.items[1]).toBe(drawn.items[1])
    expect(joined.items[2]).toBe(again.items[2])
  })

  it('take what a row no longer has, and keep the rest of the state as read', () => {
    const drawn: TranscriptState = { running: false, items: [tool('done')] }
    const again: TranscriptState = { running: true, turnFrom: 1, items: [tool()] }
    const joined = withKeptRows(again, drawn)
    expect(joined.running).toBe(true)
    expect(joined.turnFrom).toBe(1)
    expect(joined.items[0]).toBe(again.items[0])
  })
})
