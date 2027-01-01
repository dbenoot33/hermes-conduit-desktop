// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { refusesCwdExplicit, useChat } from '../src/renderer/src/state/useChat'
import { GatewayError } from '../src/renderer/src/gateway'
import { approvalMark, noteApprovalModeSaved, yoloOn } from '../src/renderer/src/state/approvalMode'
import { forgetTranscripts, keyOf } from '../src/renderer/src/state/transcriptCache'
import { isCompressing } from '../src/renderer/src/state/compress'
import { forgetChatLengths, noteChatLength } from '../src/renderer/src/state/chatLength'
import { settleRunning } from '../src/renderer/src/state/longChat'
import { useTranscript, useTranscriptValue } from '../src/renderer/src/state/transcriptStore'
import { catalogChanged, useCommands } from '../src/renderer/src/state/useCommands'

// The composers' catalog refresh, counted (hermes-conduit issue 3695).
vi.mock('../src/renderer/src/state/useCommands', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/state/useCommands')>()
  return { ...actual, catalogChanged: vi.fn(actual.catalogChanged) }
})

type Event = { type: string; session_id?: string; payload?: unknown }
let listeners: ((event: Event) => void)[] = []
let resumes: Record<string, { messages: unknown[]; held?: boolean; info?: Record<string, unknown> }> = {}
let pendingResumes: (() => void)[] = []
let holdResumes = false
let calls: string[] = []
let rpcCalls: { method: string; params: Record<string, unknown> }[] = []
let heldCompress: ((result: unknown) => void) | null = null
let holdCompress = false
let failures: unknown[] = []
let resumeLive: string | undefined

beforeEach(() => {
  failures = []
  resumeLive = undefined
  // Kept through a drop now, so an earlier test's chats go by hand.
  for (const host of ['', 'h1', 'h2']) forgetTranscripts(host)
  forgetChatLengths()
  listeners = []
  resumes = {}
  pendingResumes = []
  holdResumes = false
  calls = []
  rpcCalls = []
  heldCompress = null
  holdCompress = false
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: (method: string, params: Record<string, unknown>) => {
      calls.push(method)
      rpcCalls.push({ method, params })
      if (method === 'session.resume') {
        const id = String(params.session_id)
        const messages = resumes[id]?.messages ?? []
        // As Hermes answers: a resume asked without its messages only counts them, and the REST page has them.
        const rows = params.omit_messages ? { messages: [], messages_omitted: true, message_count: messages.length } : { messages, message_count: messages.length }
        const answer = { ok: true, result: { session_id: resumeLive ?? `live-${id}`, stored_session_id: id, ...rows, ...(resumes[id]?.info ? { info: resumes[id]!.info } : {}) } }
        if (!holdResumes) return Promise.resolve(answer)
        return new Promise(resolve => pendingResumes.push(() => resolve(answer)))
      }
      if (method === 'session.compress' && holdCompress) {
        return new Promise(resolve => (heldCompress = result => resolve({ ok: true, result })))
      }
      if (method === 'session.create') return Promise.resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } })
      if (method === 'message.react' && failures.length) return Promise.resolve(failures.shift())
      if (method === 'message.react') return Promise.resolve({ ok: true, result: { row_id: params.row_id, reactions: [{ emoji: params.emoji, author: 'user' }] } })
      return Promise.resolve({ ok: true, result: {} })
    },
    httpOutcome: async (_method: string, path: string) => {
      const id = /^\/api\/sessions\/([^/]+)\/messages\?.*offset=0&/.exec(path)?.[1]
      return id ? { ok: true, result: { messages: resumes[id]?.messages ?? [] } } : { ok: false, error: 'none', code: 404 }
    },
    onEvent: (listener: (event: Event) => void) => {
      listeners.push(listener)
      return () => (listeners = listeners.filter(l => l !== listener))
    }
  }
})

const history = (...texts: string[]) => texts.flatMap(text => [
  { role: 'user', content: text },
  { role: 'assistant', content: `re: ${text}` }
])
let mounted: { unmount: () => void }[] = []
afterEach(() => {
  mounted.forEach(hook => hook.unmount())
  mounted = []
})

const words = (state: { items: { kind: string; text?: string }[] }) => state.items.map(i => i.text ?? i.kind)
type Props = { storedId: string | null; connected: boolean; url?: string; profile?: string; sessionAuthority?: boolean; folder?: string; draft?: number; draftProfile?: string }
// As App calls it: each dashboard keeps its own transcripts (desktop#233).
const chatInApp = ({ storedId, connected, url, profile, sessionAuthority, folder, draft, draftProfile }: Props) => {
  const chat = useChat(storedId, profile, sessionAuthority ?? false, connected, false, folder, url, draft, undefined, undefined, draftProfile)
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}
const mount: typeof renderHook = (hook, props) => {
  const rendered = renderHook(hook, props)
  mounted.push(rendered)
  return rendered
}
const emit = (event: Event) => act(() => listeners.forEach(l => l(event)))

describe('the session a chat on screen is known by (desktop issue 2007)', () => {
  it('is never the last chat’s while the page already names the next bot', async () => {
    const drawn: string[] = []
    const seen = (props: Props) => {
      const chat = chatInApp(props)
      drawn.push(`${props.profile} ${props.storedId}: ${chat.shownSession}`)
      return chat
    }
    const hook = mount(seen, { storedId: 'a', connected: true, profile: 'furina' })
    await settle()
    expect(hook.result().shownSession).toBe('live-a')
    hook.rerender({ storedId: 'b', connected: true, profile: 'raiden' })
    await settle()
    expect(hook.result().shownSession).toBe('live-b')
    hook.rerender({ storedId: null, connected: true, profile: 'herta' })
    await settle()
    expect(hook.result().shownSession).toBeNull()
    expect([...new Set(drawn)]).toEqual(['furina a: null', 'furina a: live-a', 'raiden b: null', 'raiden b: live-b', 'herta null: null'])
  })

  it('stays a chat’s own as its first message makes it', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, profile: 'furina' })
    await settle()
    await act(async () => void (await hook.result().send('hello', [])))
    await settle()
    expect(hook.result().shownSession).toBe('live-new')
    hook.rerender({ storedId: 'new', connected: true, profile: 'furina' })
    expect(hook.result().shownSession).toBe('live-new')
  })
})

describe('tapbacks after a reset or compression', () => {
  const open = async () => {
    resumes.a = { messages: [
      { role: 'assistant', content: 'same', row_id: 2 },
      { role: 'user', content: 'again' },
      { role: 'assistant', content: 'same', row_id: 4 }
    ] }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', profile: 'furina' })
    await settle()
    rpcCalls = []
    resumeLive = 'fresh'
    return hook
  }
  const writes = () => rpcCalls.filter(c => c.method === 'message.react').map(c => c.params)
  const missing = { ok: false, error: 'not_found', code: 4001, reason: 'not_found' }

  it('resumes once in the bot profile and retries only the same row, then uses the new runtime', async () => {
    const hook = await open()
    failures.push(missing)
    await act(async () => hook.result().react('row-2', '👍'))
    expect(rpcCalls.filter(c => c.method === 'session.resume').map(c => c.params)).toEqual([
      { session_id: 'a', profile: 'furina', source: 'desktop', cols: 96, omit_messages: true }
    ])
    await act(async () => hook.result().react('row-4', '❤️'))
    const first = { session_id: 'live-a', row_id: 2, author: 'user', emoji: '👍', profile: 'furina' }
    expect(writes()).toEqual([first, { ...first, session_id: 'fresh' }, { ...first, session_id: 'fresh', row_id: 4, emoji: '❤️' }])
  })

  it('rolls back an excluded row without redirecting or poisoning later picks', async () => {
    const hook = await open()
    failures.push(missing, missing)
    await act(async () => hook.result().react('row-2', '👍'))
    expect(hook.result().transcript.items[0]).toMatchObject({ reactions: [] })
    expect(JSON.stringify(hook.result().transcript)).toContain('Try a newer reply')
    await act(async () => hook.result().react('row-4', '❤️'))
    expect(writes().map(p => [p.session_id, p.row_id])).toEqual([['live-a', 2], ['fresh', 2], ['fresh', 4]])
  })

  it('reads back the whole turn when recovery joins another device mid-reply', async () => {
    vi.useFakeTimers()
    try {
      const hook = await open()
      const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
      const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
      conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
        if (method !== 'session.resume') return base(method, params)
        conduit.rpcOutcome = base
        return Promise.resolve({ ok: true, result: {
          session_id: 'fresh', stored_session_id: 'a', running: true, inflight: { assistant: 'first half' }
        } })
      }
      failures.push(missing)
      await act(async () => hook.result().react('row-2', '👍'))
      resumes.a = { messages: [...resumes.a!.messages, ...history('other device')] }
      emit({ type: 'message.delta', session_id: 'fresh', payload: { text: 'last half' } })
      emit({ type: 'message.complete', session_id: 'fresh', payload: {} })
      await act(async () => { vi.advanceTimersByTime(2000) })
      await settle()
      expect(words(hook.result().transcript)).toContain('re: other device')
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not give an earlier live reply the row of a turn joined before its first delta', async () => {
    resumes.a = { messages: [
      { role: 'assistant', content: 'saved', row_id: 2 },
      { role: 'user', content: 'one more' },
      { role: 'assistant', content: 'previous live reply' }
    ] }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => method === 'session.resume'
      ? Promise.resolve({ ok: true, result: { session_id: 'fresh', stored_session_id: 'a', running: true } })
      : base(method, params)
    failures.push(missing)
    await act(async () => hook.result().react('row-2', '👍'))
    emit({ type: 'message.complete', session_id: 'fresh', payload: {
      text: 'new answer', persisted_turn: { final_assistant_row_id: 9 }
    } })
    const replies = hook.result().transcript.items.filter(i => i.kind === 'assistant')
    expect(replies.map(i => [i.text, i.rowId])).toEqual([
      ['saved', 2], ['previous live reply', undefined], ['new answer', 9]
    ])
  })

  it('refreshes without replaying a moving newest target', async () => {
    resumes.a = { messages: [{ role: 'assistant', content: 'live' }] }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    resumeLive = 'fresh'
    failures.push(missing)
    await act(async () => hook.result().react(hook.result().transcript.items[0]!.key, '👍'))
    expect(writes()).toEqual([{ session_id: 'live-a', author: 'user', emoji: '👍', newest_role: 'assistant' }])
    expect(hook.result().transcript.items[0]).toMatchObject({ reactions: [] })
    expect(JSON.stringify(hook.result().transcript)).toContain('Reopen this chat')
  })

  it('recovers the dashboard’s explicit missing-session refusal too', async () => {
    const hook = await open()
    failures.push({ ok: false, error: 'session not found', code: 4001 })
    await act(async () => hook.result().react('row-2', '👍'))
    expect(writes().map(p => [p.session_id, p.row_id])).toEqual([['live-a', 2], ['fresh', 2]])
  })

  it('never repeats an uncertain toggle or a permission refusal', async () => {
    const hook = await open()
    failures.push({ ok: false, error: 'timeout' }, { ...missing, reason: 'permission_denied' })
    for (const emoji of ['👍', '❤️']) await act(async () => hook.result().react('row-2', emoji))
    expect(writes()).toHaveLength(2)
    expect(rpcCalls.some(c => c.method === 'session.resume')).toBe(false)
  })

  it('does not replay after leaving while resume is pending', async () => {
    const hook = await open()
    failures.push(missing)
    holdResumes = true
    const pick = hook.result().react('row-2', '👍')
    await settle()
    expect(pendingResumes).toHaveLength(1)
    hook.unmount()
    mounted = []
    pendingResumes[0]!()
    await pick
    expect(writes()).toHaveLength(1)
  })
})

describe("the open chat's profile", () => {
  it('scopes a reaction to the profile that opened the live chat', async () => {
    resumes.a = { messages: [{ role: 'assistant', content: 'hello', row_id: 2 }] }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', profile: 'furina' })
    await settle()
    await act(async () => hook.result().react('row-2', '👍'))
    expect(rpcCalls.find(call => call.method === 'message.react')?.params).toEqual({
      session_id: 'live-a', profile: 'furina', author: 'user', emoji: '👍', row_id: 2
    })
  })

  it("scopes the opening window reads to the chat's profile", async () => {
    resumes.a = { messages: [{ role: 'assistant', content: 'hello', row_id: 2 }] }
    mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', profile: 'furina' })
    await settle()
    const usage = rpcCalls.find(call => call.method === 'session.usage')
    expect(usage?.params).toEqual({ session_id: 'live-a', profile: 'furina' })
    const breakdown = rpcCalls.find(call => call.method === 'session.context_breakdown')
    expect(breakdown?.params).toEqual({ session_id: 'live-a', profile: 'furina' })
  })

  it('does not send a profile for a default chat', async () => {
    resumes.a = { messages: [{ role: 'assistant', content: 'hello', row_id: 2 }] }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    await act(async () => hook.result().react('row-2', '👍'))
    expect(rpcCalls.find(call => call.method === 'message.react')?.params).toEqual({
      session_id: 'live-a', author: 'user', emoji: '👍', row_id: 2
    })
    expect(rpcCalls.find(call => call.method === 'session.usage')?.params).toEqual({ session_id: 'live-a' })
    expect(rpcCalls.find(call => call.method === 'session.context_breakdown')?.params).toEqual({ session_id: 'live-a' })
  })

  it('stays the one its live session opened in on the render after a pick, then becomes the new one', async () => {
    const renders: { liveId: string | null; profile?: string }[] = []
    const hook = mount(
      (props: Props) => {
        const chat = chatInApp(props)
        renders.push({ liveId: chat.chat.liveId, profile: chat.chat.profile })
        return chat
      },
      { storedId: 'a', connected: true, url: 'h1', profile: 'furina' }
    )
    await settle()
    expect(hook.result().chat).toMatchObject({ liveId: 'live-a', profile: 'furina' })
    hook.rerender({ storedId: 'b', connected: true, url: 'h1', profile: 'zhongli' })
    await settle()
    expect(hook.result().chat).toMatchObject({ liveId: 'live-b', profile: 'zhongli' })
    // Every render that still held Furina's session said so.
    expect(renders.filter(r => r.liveId === 'live-a').every(r => r.profile === 'furina')).toBe(true)
  })
})

describe("the transcript cache's wiring (desktop#218)", () => {
  it('draws a chat left a moment ago at once while its resume runs', async () => {
    resumes.a = { messages: history('one') }
    resumes.b = { messages: history('two') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    holdResumes = true
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    expect(words(hook.result().transcript)).toEqual(['one', 're: one'])
  })

  it.each([
    ['with a chat open', 'b' as string | null],
    ['with none open', null]
  ])('still draws a kept transcript after the connection drops, %s (mcchung52, 2026-12-22)', async (_label, open) => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: open, connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: open, connected: false, url: 'h1' })
    hook.rerender({ storedId: open, connected: true, url: 'h1' })
    await settle()
    holdResumes = true
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    expect(words(hook.result().transcript)).toEqual(['one', 're: one'])
  })

  it("keeps each dashboard's transcripts apart, and the old one's for coming back", async () => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    holdResumes = true
    // Another dashboard's chat of the same id never draws this one's rows.
    hook.rerender({ storedId: 'a', connected: true, url: 'h2' })
    expect(hook.result().transcript.items).toEqual([])
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    expect(words(hook.result().transcript)).toEqual(['one', 're: one'])
  })

  it('keeps a chat created here on its first leave, without resuming it', async () => {
    resumes.b = { messages: history('two') }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    await settle()
    await act(async () => {
      await hook.result().send('hello')
    })
    emit({ type: 'message.start', session_id: 'live-new' })
    emit({ type: 'message.complete', session_id: 'live-new', payload: { text: 'hi there' } })
    hook.rerender({ storedId: 'new', connected: true, url: 'h1' })
    await settle()
    expect(calls).not.toContain('session.resume')
    const drawn = words(hook.result().transcript)
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    holdResumes = true
    hook.rerender({ storedId: 'new', connected: true, url: 'h1' })
    expect(words(hook.result().transcript)).toEqual(drawn)
    expect(drawn).toContain('hello')
  })
})

describe("a reply's delta queue (desktop#212)", () => {
  it('flushes waiting deltas before any other change, and drops them after a chat switch', async () => {
    vi.useFakeTimers()
    try {
      resumes.a = { messages: [] }
      resumes.b = { messages: [] }
      const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
      await settle()
      emit({ type: 'message.start', session_id: 'live-a' })
      emit({ type: 'message.delta', session_id: 'live-a', payload: { text: 'Hel' } })
      emit({ type: 'message.delta', session_id: 'live-a', payload: { text: 'lo' } })
      // Still waiting for a frame…
      expect(words(hook.result().transcript)).not.toContain('Hello')
      // …until another event goes: the deltas go first, so the reply reads in order.
      emit({ type: 'message.complete', session_id: 'live-a', payload: {} })
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
      expect(hook.result().transcript.running).toBe(false)
      expect(words(hook.result().transcript)).toEqual(['Hello'])

      emit({ type: 'message.start', session_id: 'live-a' })
      emit({ type: 'message.delta', session_id: 'live-a', payload: { text: 'stale' } })
      hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
      await settle()
      await act(async () => {
        vi.advanceTimersByTime(200)
      })
      expect(words(hook.result().transcript).join(' ')).not.toContain('stale')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("the window around a streaming reply (desktop#212)", () => {
  it('runs only when what it reads changes, while the transcript runs once a frame', async () => {
    vi.useFakeTimers()
    try {
      resumes.a = { messages: [] }
      let transcriptRuns = 0
      // As App reads the open chat: whether a turn runs, and the transcript drawn by a part of its own.
      const window = mount(
        ({ storedId }: { storedId: string }) => {
          const chat = useChat(storedId, undefined, false, true, false, undefined, 'h1')
          return { chat, running: useTranscriptValue(chat.transcriptStore, state => state.running) }
        },
        { storedId: 'a' }
      )
      await settle()
      const drawn = mount(() => {
        transcriptRuns++
        return useTranscript(window.result().chat.transcriptStore)
      }, {})
      emit({ type: 'message.start', session_id: 'live-a' })
      const windowRuns = window.renders()
      const before = transcriptRuns
      for (const text of ['Hel', 'lo', ' there', '!']) {
        emit({ type: 'message.delta', session_id: 'live-a', payload: { text } })
        await act(async () => {
          vi.advanceTimersByTime(120)
        })
      }
      expect(words(drawn.result())).toEqual(['Hello there!'])
      expect(transcriptRuns - before).toBeGreaterThanOrEqual(4)
      expect(window.renders()).toBe(windowRuns)
      expect(window.result().running).toBe(true)
      emit({ type: 'message.complete', session_id: 'live-a', payload: {} })
      expect(window.result().running).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a chat too long to resume whole (Hermes 4130)', () => {
  const TOO_LONG = 'This session is too long to reload safely (20001 messages; limit 20000).'
  const steps = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => {
      const id = from + i
      return id % 2
        ? { id, role: 'tool', tool_name: 'terminal', tool_call_id: `c${id - 1}`, content: 'ok' }
        : { id, role: 'assistant', content: '', tool_calls: [{ id: `c${id}`, function: { name: 'terminal', arguments: '{}' } }] }
    })
  let paths: string[] = []
  let resumeParams: Record<string, unknown>[] = []

  const serve = (pages: unknown[][], compactRefused = false) => {
    paths = []
    resumeParams = []
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'session.resume') return Promise.resolve({ ok: true, result: {} })
      resumeParams.push(params)
      if (!params.omit_messages || compactRefused) return Promise.resolve({ ok: false, error: TOO_LONG, code: 4130 })
      return Promise.resolve({ ok: true, result: { session_id: 'live-long', stored_session_id: 'long', messages: [] } })
    }
    conduit.httpOutcome = async (_method: string, path: string) => {
      paths.push(path)
      const offset = Number(/offset=(\d+)/.exec(path)?.[1] ?? 0)
      return { ok: true, result: { messages: pages[offset / 500] ?? [] } }
    }
  }

  /** The first page read fails, so the open asks for the whole resume, which Hermes refuses. */
  const failFirstPage = () => {
    const conduit = (window as unknown as { conduit: { httpOutcome: (m: string, p: string) => Promise<unknown> } }).conduit
    const read = conduit.httpOutcome
    let failed = false
    conduit.httpOutcome = (method, path) => {
      if (failed) return read(method, path)
      failed = true
      return Promise.resolve({ ok: false, error: 'timed out', code: 504 })
    }
  }

  it('opens compact on its newest stored rows, never asking for the whole of it', async () => {
    serve([[{ id: 1, role: 'user', content: 'check my mail' }, { id: 2, role: 'assistant', content: 'Two new mails.' }]])
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(resumeParams.map(p => p.omit_messages === true)).toEqual([true])
    expect(paths).toEqual([expect.stringContaining('/api/sessions/long/messages?order=latest&limit=500&offset=0&include_compacted=true')])
    expect(hook.result().error).toBeNull()
    expect(words(hook.result().transcript)).toEqual(['check my mail', 'Two new mails.'])
  })

  it('draws the newest stored rows under a note saying why, once Hermes refused the whole resume', async () => {
    serve([[{ id: 1, role: 'user', content: 'check my mail' }, { id: 2, role: 'assistant', content: 'Two new mails.' }]])
    failFirstPage()
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(resumeParams.map(p => p.omit_messages === true)).toEqual([true, false])
    expect(hook.result().error).toBeNull()
    expect(words(hook.result().transcript)).toEqual([
      'This chat is too long to open whole, so CollaborativeIA shows its newest messages.',
      'check my mail',
      'Two new mails.'
    ])
  })

  it('reads the page before as the reader scrolls up, as a long chat does (desktop#520)', async () => {
    const words500 = Array.from({ length: 500 }, (_, i) => ({ id: 2000 + i, role: i % 2 ? 'assistant' : 'user', content: `line ${2000 + i}` }))
    serve([words500, [{ id: 1, role: 'user', content: 'the first words' }]])
    failFirstPage()
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(resumeParams.map(p => p.omit_messages === true)).toEqual([true, false])
    expect(hook.result().olderRows).toBe(true)
    await act(async () => {
      await hook.result().loadOlder()
    })
    const all = words(hook.result().transcript)
    // The note stays on top; the page before goes under it.
    expect(all.slice(0, 2)).toEqual(['This chat is too long to open whole, so CollaborativeIA shows its newest messages.', 'the first words'])
    expect(hook.result().olderRows).toBe(false)
  })

  it('reads the page before one of only tool steps, so the chat opens on words', async () => {
    serve([steps(1000, 500), [{ id: 999, role: 'user', content: 'New mail arrived' }]])
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(paths.map(p => /offset=(\d+)/.exec(p)?.[1])).toEqual(['0', '500'])
    const items = hook.result().transcript.items
    // A chat past one stored page opens on its newest page by itself (desktop#291): no note saying why.
    expect(items[0]).toMatchObject({ kind: 'user', text: 'New mail arrived' })
    expect(items.some(i => i.kind === 'notice')).toBe(false)
    const tool = items.find(i => i.kind === 'tool') as { name: string; result?: string } | undefined
    expect(tool?.name).toBe('terminal')
    expect(tool?.result).toBe('ok')
  })

  it('keeps each stored row once when the chat wrote more while its pages were read', async () => {
    // The newest page shifted by two rows between the reads: page 2 serves page 1's oldest two again.
    serve([steps(1000, 500), [...steps(1000, 2), { id: 999, role: 'user', content: 'New mail arrived' }]])
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    const keys = hook.result().transcript.items.map(i => i.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('reads a running chat again after its pages, and its newest rows when its turn ended meanwhile', async () => {
    serve([[{ id: 1, role: 'user', content: 'check my mail' }]])
    let compacts = 0
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'session.resume') return Promise.resolve({ ok: true, result: {} })
      resumeParams.push(params)
      if (!params.omit_messages) return Promise.resolve({ ok: false, error: TOO_LONG, code: 4130 })
      compacts++
      const result = { session_id: 'live-long', stored_session_id: 'long', messages: [], running: compacts === 1 }
      if (compacts === 2) {
        conduit.httpOutcome = async () => ({
          ok: true,
          result: { messages: [{ id: 1, role: 'user', content: 'check my mail' }, { id: 2, role: 'assistant', content: 'All sorted.' }] }
        })
      }
      return Promise.resolve({ ok: true, result })
    }
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(compacts).toBe(2)
    expect(hook.result().transcript.running).toBe(false)
    expect(words(hook.result().transcript)).toEqual(['check my mail', 'All sorted.'])
  })

  it('fills in more than a page a running chat wrote while its pages were read', async () => {
    let reads = 0
    serve([])
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'session.resume') return Promise.resolve({ ok: true, result: {} })
      if (!params.omit_messages) return Promise.resolve({ ok: false, error: TOO_LONG, code: 4130 })
      reads++
      if (reads === 2) return Promise.resolve({ ok: false, error: 'busy', code: 5000 })
      // The first read's reply text is stale by the time the pages are read; the read after them is the turn as it is now.
      const assistant = reads === 1 ? 'stale' : 'Sorting the mail'
      return Promise.resolve({ ok: true, result: { session_id: 'live-long', stored_session_id: 'long', messages: [], running: true, inflight: { assistant } } })
    }
    // First read: the prompt. Then 700 tool rows were written: the newest page is ids 202-701, the one before 2-201 plus the prompt.
    let first = true
    conduit.httpOutcome = async (_method: string, path: string) => {
      const offset = Number(/offset=(\d+)/.exec(path)?.[1] ?? 0)
      if (first) {
        first = false
        return { ok: true, result: { messages: [{ id: 1, role: 'user', content: 'check my mail' }] } }
      }
      const all = [{ id: 1, role: 'user', content: 'check my mail' }, ...steps(2, 700)]
      return { ok: true, result: { messages: all.slice(Math.max(0, all.length - offset - 500), all.length - offset) } }
    }
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().error).toBeNull()
    const items = hook.result().transcript.items
    expect(items.filter(i => i.kind === 'tool')).toHaveLength(350)
    expect(words(hook.result().transcript)).not.toContain('stale')
  })

  it('a turn that ends while the rows are read opens ended, with its last rows (desktop#264)', async () => {
    serve([[{ id: 1, role: 'user', content: 'check my mail' }]])
    let compacts = 0
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'session.resume') return Promise.resolve({ ok: true, result: {} })
      if (!params.omit_messages) return Promise.resolve({ ok: false, error: TOO_LONG, code: 4130 })
      compacts++
      // Still running on the read after the pages; the turn ends after its rows are read, so its last row
      // only comes from the rows read again once the third read says it ended.
      if (compacts === 3) {
        conduit.httpOutcome = async () => ({
          ok: true,
          result: { messages: [{ id: 1, role: 'user', content: 'check my mail' }, { id: 2, role: 'assistant', content: 'All sorted.' }] }
        })
      }
      const running = compacts < 3
      return Promise.resolve({
        ok: true,
        result: { session_id: 'live-long', stored_session_id: 'long', messages: [], running, inflight: running ? { assistant: 'Sorting' } : null }
      })
    }
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(compacts).toBe(3)
    expect(hook.result().transcript.running).toBe(false)
    expect(words(hook.result().transcript)).toEqual(['check my mail', 'All sorted.'])
  })

  it('a failed read again keeps the card waiting on the user, not the stale reply or queue', async () => {
    const first = { running: true, inflight: { assistant: 'stale' }, pending: [{ text: 'queued' }], pending_connection: { id: 'card' } }
    const { result, rows } = await settleRunning(
      () => Promise.reject(new Error('busy')),
      async held => held,
      first,
      [{ role: 'user', content: 'hi' }]
    )
    expect(result.inflight).toBeNull()
    expect(result.pending).toBeUndefined()
    expect(result.pending_connection).toEqual({ id: 'card' })
    expect(rows).toHaveLength(1)
  })

  it('shows the refusal when the stored pages bring no rows', async () => {
    serve([[]])
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().error).toBe(TOO_LONG)
  })

  it('shows the refusal when the compact resume is refused too', async () => {
    serve([], true)
    const hook = mount(chatInApp, { storedId: 'long', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().error).toBe(TOO_LONG)
    expect(paths).toHaveLength(1)
  })
})

describe('a send while the chat is still opening (desktop#298)', () => {
  let submitted: unknown[] = []
  beforeEach(() => {
    submitted = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      if (method === 'prompt.submit') submitted.push(params.session_id)
      return rpc(method, params)
    }
  })

  it('waits for the open and sends into that chat, not a new one', async () => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: null, connected: true, url: 'h1' })
    await settle()
    holdResumes = true
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    expect(hook.result().loading).toBe(true)
    let created: unknown
    const sending = act(async () => {
      created = await hook.result().send('hello')
    })
    await settle()
    expect(calls).not.toContain('session.create')
    expect(submitted).toEqual([])
    await act(async () => pendingResumes.forEach(resume => resume()))
    await sending
    expect(created).toBeNull()
    expect(calls).not.toContain('session.create')
    expect(submitted).toEqual(['live-a'])
    expect(words(hook.result().transcript)).toEqual(['one', 're: one', 'hello'])
  })

  it('sends a message that starts while the new chat is being made into that chat, not a second one', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    let releaseCreate: () => void = () => undefined
    let creates = 0
    conduit.rpcOutcome = (method, params) => {
      if (method !== 'session.create') return rpc(method, params)
      creates += 1
      return new Promise(resolve => {
        releaseCreate = () => resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } })
      })
    }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    const pending: { first?: Promise<unknown>; second?: Promise<unknown> } = {}
    await act(async () => {
      pending.first = hook.result().send('one')
    })
    await settle()
    expect(creates).toBe(1)
    // The chat's first message is still being made when a second one starts (what a call left at
    // hang-up sent): it goes into the session the create makes, rather than making one of its own.
    await act(async () => {
      pending.second = hook.result().send('two')
    })
    await settle()
    expect(creates).toBe(1)
    releaseCreate()
    let first: unknown
    let second: unknown
    await act(async () => {
      first = await pending.first
      second = await pending.second
    })
    expect(creates).toBe(1)
    expect(second).toBe('new')
    expect(first).toBe('new')
    expect(submitted).toEqual(['live-new', 'live-new'])
  })

  it('sends nothing when the user moves to another chat meanwhile', async () => {
    holdResumes = true
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    let created: unknown
    const sending = act(async () => {
      created = await hook.result().send('hello')
    })
    await settle()
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await act(async () => pendingResumes.forEach(resume => resume()))
    await sending
    expect(created).toBe(false)
    expect(calls).not.toContain('session.create')
    expect(submitted).toEqual([])
  })

  it('opens a chat whose open failed once more, and sends into it, not a new chat', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    let failing = true
    conduit.rpcOutcome = (method, params) =>
      method === 'session.resume' && failing ? Promise.resolve({ ok: false, error: 'busy', code: 500 }) : rpc(method, params)
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().error).toBeTruthy()
    failing = false
    let created: unknown
    await act(async () => {
      created = await hook.result().send('hello')
    })
    expect(created).toBeNull()
    expect(calls).not.toContain('session.create')
    expect(submitted).toEqual(['live-a'])
    expect(hook.result().error).toBeNull()
    expect(words(hook.result().transcript)).toEqual(['one', 're: one', 'hello'])
  })

  it('gives a command back when the user moves to another chat while it waits', async () => {
    holdResumes = true
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    let outcome: unknown
    const running = act(async () => {
      outcome = await hook.result().command('/compress', [])
    })
    await settle()
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await act(async () => pendingResumes.forEach(resume => resume()))
    await running
    expect(outcome).toEqual({ kind: 'unsent' })
    expect(calls).not.toContain('session.create')
  })

  it("doesn't leave a draft showing Loading after an abandoned open", async () => {
    holdResumes = true
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    expect(hook.result().loading).toBe(true)
    hook.rerender({ storedId: null, connected: true, url: 'h1' })
    expect(hook.result().loading).toBe(false)
  })
})

describe('a chat picked while offline (desktop#283)', () => {
  // The chat's newest stored page can land before its session does, and holds neither.
  it('keeps the reply and the message on their way as the connection comes back, until the session is in', async () => {
    resumes = { a: { messages: history('one') } }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    emit({ type: 'message.start', session_id: 'live-a' })
    emit({ type: 'message.delta', session_id: 'live-a', payload: { text: 'so far' } })
    await settle()
    const midTurn = words(hook.result().transcript)
    expect(midTurn.join(' ')).toContain('so far')
    expect(hook.result().transcript.running).toBe(true)
    hook.rerender({ storedId: 'a', connected: false, url: 'h1' })
    await settle()
    holdResumes = true
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().loading).toBe(true)
    expect(words(hook.result().transcript)).toEqual(midTurn)
    expect(hook.result().transcript.running).toBe(true)
    holdResumes = false
    resumes = { a: { messages: history('one', 'two') } }
    pendingResumes.splice(0).forEach(answer => answer())
    await settle()
    expect(hook.result().loading).toBe(false)
  })

  it("starts blank instead of showing the last chat's rows, and the open chat stays drawn through a drop", async () => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: 'a', connected: false, url: 'h1' })
    expect(words(hook.result().transcript)).toEqual(['one', 're: one'])
    hook.rerender({ storedId: 'b', connected: false, url: 'h1' })
    expect(hook.result().chat.storedId).toBe('b')
    expect(hook.result().transcript.items).toEqual([])
  })
})

describe('tool answers on opening a chat again (desktop#293)', () => {
  it.each([
    ['takes them from the page the chat opened on', true, 'a'],
    ['reads nothing more for a call that page has no arguments for', false, 'c']
  ])('%s', async (_label, withArgs, id) => {
    const paths: string[] = []
    const conduit = (window as unknown as { conduit: { httpOutcome: unknown } }).conduit
    conduit.httpOutcome = async (_method: string, path: string) => {
      paths.push(path)
      return { ok: true, result: { messages: [{ role: 'assistant', tool_calls: [{ id: 'c1', function: { name: 'terminal', arguments: withArgs ? '{"command":"ls"}' : undefined } }] }, { role: 'tool', tool_call_id: 'c1', content: 'a.txt' }] } }
    }
    resumes[id] = { messages: [{ role: 'user', content: 'list' }, { role: 'tool', tool_call_id: 'c1', name: 'terminal', content: '' }] }
    const hook = mount(chatInApp, { storedId: id, connected: true, url: 'h1' })
    await settle()
    const boardReads = () => paths.filter(p => p.includes(`/api/sessions/${id}/messages`) && !p.includes('include_compacted=true'))
    const tool = () => hook.result().transcript.items.find(i => i.kind === 'tool') as { result?: string } | undefined
    expect(tool()?.result).toBe('a.txt')
    expect(boardReads()).toHaveLength(0)
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    hook.rerender({ storedId: id, connected: true, url: 'h1' })
    await settle()
    expect(tool()?.result).toBe('a.txt')
    expect(boardReads()).toHaveLength(0)
  })
})

describe("model and run settings before a new chat's first message", () => {
  it('stores model, reasoning, speed and yolo on a draft without making RPC calls', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setReasoning('high')
      await hook.result().setSpeed('fast')
      await hook.result().setYolo(true)
    })
    expect(outcome).toEqual({ kind: 'switched', deferred: false })
    expect(calls).toEqual([])
    expect(hook.result().chat).toMatchObject({
      storedId: null,
      liveId: null,
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoning: 'high',
      speed: 'fast',
      yolo: true
    })
  })

  it('forwards draft picks to session.create and sets yolo via config.set on hermes dashboard', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      if (method === 'session.create') {
        return Promise.resolve({
          ok: true,
          result: {
            session_id: 'live-new',
            stored_session_id: 'new',
            info: { model: params.model, provider: params.provider, reasoning_effort: params.reasoning_effort, fast: true }
          }
        })
      }
      if (method === 'config.set') {
        return Promise.resolve({ ok: true, result: { info: { yolo: true } } })
      }
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', sessionAuthority: false })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setReasoning('high')
      await hook.result().setSpeed('fast')
      await hook.result().setYolo(true)
      await hook.result().send('hello')
    })

    const createCall = sentRpc.find(c => c.method === 'session.create')
    expect(createCall?.params).toMatchObject({
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      reasoning_effort: 'high',
      service_tier: 'priority'
    })
    expect(createCall?.params.yolo).toBeUndefined()
    const yoloIndex = sentRpc.findIndex(c => c.method === 'config.set' && c.params.key === 'yolo')
    const submitIndex = sentRpc.findIndex(c => c.method === 'prompt.submit')
    expect(yoloIndex).toBeGreaterThan(0)
    expect(yoloIndex).toBeLessThan(submitIndex)
    expect(sentRpc[yoloIndex]?.params).toMatchObject({ key: 'yolo', value: '1', session_id: 'live-new' })
    expect(hook.result().chat.yolo).toBe(true)
  })

  it("gives a conduit://new link's title to the chat session.create makes, and none without one", async () => {
    const created: Record<string, unknown>[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      if (method === 'session.create') created.push(params)
      return baseRpc(method, params)
    }
    const titled = mount(() => useChat(null, undefined, false, true, false, undefined, 'h1', 1, 'Lisbon'), {})
    await act(async () => {
      await titled.result().send('Plan the trip')
    })
    const plain = mount(() => useChat(null, undefined, false, true, false, undefined, 'h1', 2), {})
    await act(async () => {
      await plain.result().send('hello')
    })
    expect(created[0]?.title).toBe('Lisbon')
    expect(created[1]?.title).toBeUndefined()
  })

  it('sends a pick made while session.create is out to the session it made (#431)', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    let made!: () => void
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      if (method === 'session.create') {
        return new Promise(resolve => {
          made = () => resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new', info: { model: params.model, provider: params.provider } } })
        })
      }
      if (method === 'config.set') return Promise.resolve({ ok: true, result: { info: { reasoning_effort: 'high' } } })
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', sessionAuthority: false })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
    })
    let sending!: Promise<unknown>
    let picking!: Promise<unknown>
    await act(async () => {
      sending = hook.result().send('hello')
      await settle()
      // The create is out with the first pick; the Model sheet is still open.
      picking = hook.result().setReasoning('high')
      await settle()
    })
    expect(sentRpc.find(c => c.method === 'session.create')?.params).toMatchObject({ model: 'claude-opus-4-6', provider: 'anthropic' })
    expect(sentRpc.some(c => c.method === 'config.set')).toBe(false)
    await act(async () => {
      made()
      await sending
      await picking
    })
    // The later pick reached the session, so the chip and the session agree.
    const set = sentRpc.find(c => c.method === 'config.set' && c.params.key === 'reasoning')
    expect(set?.params).toMatchObject({ value: 'high', session_id: 'live-new' })
    expect(hook.result().chat.reasoning).toBe('high')
  })

  it('keeps a pick made in a new draft while an earlier chat’s create is still out', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    let made!: () => void
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      if (method === 'session.create') {
        return new Promise(resolve => {
          made = () => resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } })
        })
      }
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'a', sessionAuthority: false })
    let sending!: Promise<unknown>
    await act(async () => {
      sending = hook.result().send('hello')
      await settle()
    })
    // The person moves to a new chat for another bot while the first chat's create is out.
    await act(async () => {
      hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'b', sessionAuthority: false })
      await settle()
    })
    await act(async () => {
      await hook.result().setReasoning('high')
    })
    expect(hook.result().chat.reasoning).toBe('high')
    await act(async () => {
      made()
      await sending
    })
    expect(hook.result().chat.reasoning).toBe('high')
    expect(sentRpc.some(c => c.method === 'config.set')).toBe(false)
  })

  it('forwards draft reasoning, ultrafast service_tier and yolo directly to session.create under sessionAuthority', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      if (method === 'session.create') {
        return Promise.resolve({
          ok: true,
          result: {
            session_id: 'live-auth',
            stored_session_id: 'auth',
            info: { model: params.model, provider: params.provider, reasoning_effort: params.reasoning, fast: true, service_tier: 'ultrafast', yolo: true }
          }
        })
      }
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', sessionAuthority: true })
    await act(async () => {
      await hook.result().setModel('gpt-5.4', 'openai')
      await hook.result().setReasoning('xhigh')
      await hook.result().setSpeed('ultrafast')
      await hook.result().setYolo(true)
      await hook.result().send('hello')
    })

    const createCall = sentRpc.find(c => c.method === 'session.create')
    expect(createCall?.params).toMatchObject({
      model: 'gpt-5.4',
      provider: 'openai',
      reasoning: 'xhigh',
      service_tier: 'ultrafast',
      yolo: true
    })
    expect(sentRpc.some(c => c.method === 'config.set')).toBe(false)
  })

  it('keeps New Chat picks when the stored profile key resolves to a renamed profile', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'planner', draftProfile: 'planner' })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setYolo(true)
    })
    // The roster resolves planner to riri while this draft stays open.
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'riri', draftProfile: 'planner' })
    expect(hook.result().chat.model).toBe('claude-opus-4-6')
    expect(hook.result().chat.yolo).toBe(true)
    // Opening a New Chat for another stored profile still starts clean.
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'furina', draft: 2, draftProfile: 'furina' })
    expect(hook.result().chat.model).toBeUndefined()
    expect(hook.result().chat.yolo).toBeUndefined()
  })

  it('clears draft overrides when switching profile or opening another chat', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'default' })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setYolo(true)
    })
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work' })
    expect(hook.result().chat.model).toBeUndefined()
    expect(hook.result().chat.yolo).toBeUndefined()

    await act(async () => {
      await hook.result().setModel('gpt-5.4', 'openai')
    })
    resumes.a = { messages: history('one') }
    hook.rerender({ storedId: 'a', connected: true, url: 'h1', profile: 'work' })
    await settle()
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work' })
    await act(async () => {
      await hook.result().send('fresh')
    })

    const createCall = sentRpc.find(c => c.method === 'session.create')
    expect(createCall?.params.model).toBeUndefined()
    expect(createCall?.params.provider).toBeUndefined()
    expect(createCall?.params.yolo).toBeUndefined()
  })

  it('keeps a new chat’s picks when only its folder changes (Project chip, desktop#605)', async () => {
    const sentRpc: { method: string; params: Record<string, unknown> }[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push({ method, params })
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work' })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setYolo(true)
    })
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', folder: '/srv/site' })
    expect(hook.result().chat).toMatchObject({ model: 'claude-opus-4-6', yolo: true, cwd: '/srv/site' })
    await act(async () => {
      await hook.result().send('hello')
    })

    const createCall = sentRpc.find(c => c.method === 'session.create')
    expect(createCall?.params).toMatchObject({ model: 'claude-opus-4-6', provider: 'anthropic', cwd: '/srv/site' })
  })

  it('starts another New Chat clean, even from a project draft (#654 review)', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work', folder: '/srv/site', draft: 1 })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setYolo(true)
    })
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 2 })
    expect(hook.result().chat.model).toBeUndefined()
    expect(hook.result().chat.yolo).toBeUndefined()
    expect(hook.result().chat.cwd).toBeUndefined()
  })

  it('gives a New Chat’s picks back when its tab shows again, and none to another (#656 review)', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work', draft: 1 })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
      await hook.result().setYolo(true)
    })
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 2 })
    expect(hook.result().chat.model).toBeUndefined()
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 1 })
    expect(hook.result().chat.model).toBe('claude-opus-4-6')
    expect(hook.result().chat.yolo).toBe(true)
    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 2 })
    expect(hook.result().chat.yolo).toBeUndefined()
  })

  it('does not treat a stored chat still resuming as a draft in setModel', async () => {
    holdResumes = true
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    expect(hook.result().loading).toBe(true)
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().setModel('claude-opus-4-6', 'anthropic')
    })
    expect(outcome).toMatchObject({ kind: 'failed' })
    expect(hook.result().chat.model).toBeUndefined()
    expect(calls).toEqual(['session.resume'])
  })

  it('opens the model panel on /model in a draft without creating a session', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/model', [])
    })
    expect(outcome).toEqual({ kind: 'model', created: null })
    expect(calls).not.toContain('session.create')
  })

  it('/restart is Restart Gateway, asked in Conduit, never sent to Hermes (hermes-conduit issue 4292)', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/restart', [])
    })
    expect(outcome).toEqual({ kind: 'restart' })
    expect(calls).not.toContain('slash.exec')
    expect(calls).not.toContain('session.create')
  })

  it('reverts draft yolo and emits a notice if config.set fails, without aborting the first send', async () => {
    const sentRpc: string[] = []
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const baseRpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      sentRpc.push(method)
      if (method === 'config.set' && params.key === 'yolo') {
        return Promise.resolve({ ok: false, error: 'yolo refused', code: 4001 })
      }
      return baseRpc(method, params)
    }

    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', sessionAuthority: false })
    await act(async () => {
      await hook.result().setYolo(true)
      await hook.result().send('hello')
    })

    expect(sentRpc).toContain('session.create')
    expect(sentRpc).toContain('config.set')
    expect(sentRpc).toContain('prompt.submit')
    expect(hook.result().chat.yolo).toBeUndefined()
    expect(hook.result().transcript.items.some(i => i.kind === 'notice' && 'text' in i && i.text === 'yolo refused')).toBe(true)
  })
})

describe('whether a chat has rows before the ones it holds, while it opens (desktop#486)', () => {
  it('takes one past a page, or of unknown length, to have them, and a short one not to', async () => {
    holdResumes = true
    const hook = mount(chatInApp, { storedId: 'unknown', connected: true })
    await settle()
    expect(hook.result().loading).toBe(true)
    // It opens on its newest page too (resumeChat), so calls from before its rows wait as they will then.
    expect(hook.result().olderRows).toBe(true)
    noteChatLength('short', 12)
    hook.rerender({ storedId: 'short', connected: true })
    await settle()
    expect(hook.result().loading).toBe(true)
    expect(hook.result().olderRows).toBe(false)
    noteChatLength('long', 900)
    hook.rerender({ storedId: 'long', connected: true })
    await settle()
    expect(hook.result().olderRows).toBe(true)
    // A draft has no stored rows at all.
    hook.rerender({ storedId: null, connected: true })
    await settle()
    expect(hook.result().olderRows).toBe(false)
  })
})

describe("the open chat's prompt cache (hermes-agent#161103)", () => {
  it('takes the resume’s deadline, follows the usage frames, and leaves it behind with the chat', async () => {
    resumes.a = { messages: history('one'), info: { usage: { calls: 1, cache_warm_until: 1_700_000_300 } } }
    resumes.b = { messages: history('two') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().chat.cacheWarmUntil).toBe(1_700_000_300)

    // A keep-alive moves it on; a partial frame changes nothing; another chat's frame isn't this one's.
    emit({ type: 'session.usage', session_id: 'live-a', payload: { prompt_cache_warm_until: 1_700_000_600, usage: { calls: 2, cache_warm_until: 1_700_000_600 } } })
    emit({ type: 'session.usage', session_id: 'live-a', payload: { usage: { context_used: 10, context_max: 100 } } })
    emit({ type: 'session.usage', session_id: 'live-b', payload: { prompt_cache_warm_until: 0 } })
    expect(hook.result().chat.cacheWarmUntil).toBe(1_700_000_600)

    // A complete view without it: unknown. A model switch, compaction or /new: cold.
    emit({ type: 'session.usage', session_id: 'live-a', payload: { usage: { calls: 3 } } })
    expect(hook.result().chat.cacheWarmUntil).toBeUndefined()
    emit({ type: 'session.usage', session_id: 'live-a', payload: { prompt_cache_warm_until: 0 } })
    expect(hook.result().chat.cacheWarmUntil).toBe(0)

    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().chat.cacheWarmUntil).toBeUndefined()
  })
})

describe("a new chat's context baseline", () => {
  const baselineReads: string[] = []
  beforeEach(() => {
    baselineReads.length = 0
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async (_method: string, path: string) => {
      if (!path.startsWith('/api/plugins/conduit_push/context/baseline')) return { ok: false, error: 'none', code: 404 }
      baselineReads.push(path)
      return { ok: true, result: { categories: [{ id: 'system_prompt', label: 'System prompt', tokens: 20000 }], context_used: 20000, context_max: 200000, context_percent: 10 } }
    }
  })

  it('shows on a new chat before its first message, and is read again for another New Chat and a model pick', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work', draft: 1 })
    await settle()
    expect(hook.result().chat.context).toEqual({ used: 20000, max: 200000, percent: 10 })
    expect(baselineReads).toHaveLength(1)

    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 2 })
    await settle()
    expect(hook.result().chat.context?.max).toBe(200000)
    expect(baselineReads).toHaveLength(2)

    hook.rerender({ storedId: null, connected: true, url: 'h1', profile: 'work', draft: 2, folder: '/srv/site' })
    await settle()
    expect(baselineReads).toHaveLength(3)

    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
    })
    await settle()
    expect(baselineReads.at(-1)).toContain('model=claude-opus-4-6&provider=anthropic')
  })

  it('keeps the baseline through a reasoning pick after a model pick', async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work', draft: 1 })
    await settle()
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
    })
    await settle()
    expect(hook.result().chat.context?.max).toBe(200000)
    await act(async () => {
      await hook.result().setReasoning('high')
    })
    await settle()
    expect(hook.result().chat.context?.max).toBe(200000)
  })

  it("drops the last model's baseline on a pick, so a failed read leaves the ring at 0%", async () => {
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'work', draft: 1 })
    await settle()
    expect(hook.result().chat.context?.max).toBe(200000)
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async () => ({ ok: false, error: 'unavailable', code: 503 })
    await act(async () => {
      await hook.result().setModel('claude-opus-4-6', 'anthropic')
    })
    await settle()
    expect(hook.result().chat.context).toBeUndefined()
  })

  it('is never read for a stored chat', async () => {
    mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(baselineReads).toEqual([])
  })
})

describe('/reload-skills (hermes-conduit issue 3695)', () => {
  const answering = (answers: Record<string, unknown>) => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method in answers) {
        calls.push(method)
        return Promise.resolve(answers[method])
      }
      return base(method, params)
    }
  }

  it("reads every composer's catalog again after skills.reload, under Hermes' words", async () => {
    vi.mocked(catalogChanged).mockClear()
    answering({ 'skills.reload': { ok: true, result: { output: 'Added: deploy-notes' } } })
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    await act(async () => {
      await hook.result().command('/reload-skills', [])
    })
    expect(calls).toContain('skills.reload')
    expect(calls).not.toContain('slash.exec')
    expect(catalogChanged).toHaveBeenCalledTimes(1)
    expect(words(hook.result().transcript)).toContain('Added: deploy-notes')
  })

  it('reads it again too when a gateway without skills.reload rescans through slash.exec', async () => {
    vi.mocked(catalogChanged).mockClear()
    answering({
      'skills.reload': { ok: false, error: 'method not found', code: -32601 },
      'slash.exec': { ok: true, result: { type: 'output', output: 'Rescanned 4 skills.' } }
    })
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    await act(async () => {
      await hook.result().command('/reload-skills', [])
    })
    expect(calls).toContain('slash.exec')
    expect(catalogChanged).toHaveBeenCalledTimes(1)
  })

  it("runs Hermes 0.23.6's /reload skills and /reload mcp through the reload calls", async () => {
    vi.mocked(catalogChanged).mockClear()
    answering({
      'skills.reload': { ok: true, result: { output: 'Added: deploy-notes' } },
      'reload.mcp': { ok: true, result: { status: 'reloaded' } }
    })
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    await act(async () => {
      await hook.result().command('/reload skills', [])
      await hook.result().command('/reload mcp now', [])
    })
    expect(calls).toEqual(expect.arrayContaining(['skills.reload', 'reload.mcp']))
    expect(calls).not.toContain('slash.exec')
    expect(catalogChanged).toHaveBeenCalledTimes(1)
    expect(words(hook.result().transcript)).toContain('MCP servers reloaded.')
  })

  it('leaves the catalog alone when the reload is refused', async () => {
    vi.mocked(catalogChanged).mockClear()
    answering({ 'skills.reload': { ok: false, error: 'boom', code: 5000 } })
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    await act(async () => {
      await hook.result().command('/reload-skills', [])
    })
    expect(catalogChanged).not.toHaveBeenCalled()
  })
})

describe('a chat Hermes says it hasn’t got (hermes-conduit 5227)', () => {
  const refusing = (times: number) => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    const asked = { resumes: 0 }
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method === 'session.resume' && ++asked.resumes <= times) {
        return Promise.resolve({ ok: false, error: 'session.resume (not_found)', code: 4001, reason: 'not_found' })
      }
      return base(method, params)
    }
    return asked
  }

  it('is asked for once more, and opens when it’s there', async () => {
    const asked = refusing(1)
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await vi.waitFor(() => expect(hook.result().chat.liveId).toBe('live-a'), { timeout: 3_000 })
    expect(asked.resumes).toBe(2)
  })

  it('stays refused when it isn’t there the second time', async () => {
    const asked = refusing(99)
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await vi.waitFor(() => expect(asked.resumes).toBe(2), { timeout: 3_000 })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 1_500))
    })
    expect(asked.resumes).toBe(2)
    expect(hook.result().chat.liveId).toBeFalsy()
  })
})

describe("a refused send's turn-surface report (#899)", () => {
  it('is forgotten under the chat it was made in when a send that resumed a reaped runtime is refused', async () => {
    const discarded: unknown[] = []
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async (method: string, path: string, body: unknown) => {
      if (path.endsWith('/capabilities')) return { ok: true, result: { capabilities: ['turn-surface', 'turn-surface-discard'] } }
      if (method === 'POST' && path.endsWith('/turn-surface/discard')) discarded.push(body)
      return { ok: true, result: {} }
    }
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    let submits = 0
    let resumed = 0
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method === 'prompt.submit') {
        submits++
        // The runtime was reaped, then the send into the resumed one is refused.
        return Promise.resolve(submits === 1 ? { ok: false, error: 'session not found', code: 4001 } : { ok: false, error: 'refused', code: 4009 })
      }
      if (method === 'session.resume' && ++resumed > 1) return Promise.resolve({ ok: true, result: { session_id: 'live-a2', stored_session_id: 'a', messages: [] } })
      return base(method, params)
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().chat.liveId).toBe('live-a')
    await act(async () => {
      await hook.result().send('hello')
    })
    await settle()
    expect(submits).toBe(2)
    expect(hook.result().chat.liveId).toBe('live-a2')
    // The discard hashes the words off the main thread first: wait for it, not a fixed number of ticks.
    await vi.waitFor(() => expect(discarded).toEqual([expect.objectContaining({ session_id: 'live-a' })]))
  })
})

describe('a send from a connection that never opened the chat (notifier#1433)', () => {
  it('resumes the chat on this connection and sends the same message once more', async () => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    const submitted: Record<string, unknown>[] = []
    const resumedIds: unknown[] = []
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method === 'prompt.submit') {
        submitted.push({ ...params })
        // Hermes 0.23.6, from a socket that hasn't resumed the chat since the reconnect.
        return Promise.resolve(
          submitted.length === 1
            ? { ok: false, error: 'permission_denied', code: 4001, reason: 'permission_denied', detail: 'resume required' }
            : { ok: true, result: { status: 'queued' } }
        )
      }
      if (method === 'session.resume') resumedIds.push(params.session_id)
      return base(method, params)
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', sessionAuthority: true })
    await settle()
    expect(hook.result().chat.liveId).toBe('live-a')
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().send('still there?')
    })
    await settle()
    expect(outcome).not.toBe(false)
    expect(submitted).toHaveLength(2)
    // Under the same submission id: Hermes admitted nothing, and can't admit it twice.
    expect(submitted[1]!.submission_id).toBe(submitted[0]!.submission_id)
    // The chat's open, then the resume on this connection by its live id.
    expect(resumedIds.at(-1)).toBe('live-a')
    expect(hook.result().transcript.items.some(item => item.kind === 'notice')).toBe(false)
  })
})

describe('the command catalog read (hermes-conduit issue 4264)', () => {
  it("waits for the chat's resume, then goes once", async () => {
    holdResumes = true
    mount(
      (props: Props) => {
        const chat = chatInApp(props)
        useCommands(props.profile, props.connected, chat.chatOpening)
        return chat
      },
      { storedId: 'a', connected: true, url: 'h1', sessionAuthority: true }
    )
    await settle()
    expect(calls).toContain('session.resume')
    expect(calls).not.toContain('commands.catalog')
    await act(async () => pendingResumes.splice(0).forEach(release => release()))
    await settle()
    expect(calls.filter(call => call === 'commands.catalog')).toHaveLength(1)
    expect(calls.indexOf('commands.catalog')).toBeGreaterThan(calls.indexOf('session.resume'))
  })
})

describe('chatOpening (hermes-conduit issue 4264)', () => {
  it('is true from the render that starts an open, through a reconnect, and false once the chat is open', async () => {
    const renders: boolean[] = []
    const hook = mount(
      (props: Props) => {
        const chat = chatInApp(props)
        renders.push(chat.chatOpening)
        return chat
      },
      { storedId: 'a', connected: true, url: 'h1', sessionAuthority: true }
    )
    // The first render, whose effects start the open, already says so: `loading` isn't set yet there.
    expect(renders[0]).toBe(true)
    await settle()
    expect(hook.result().chat.liveId).toBe('live-a')
    expect(hook.result().chatOpening).toBe(false)
    hook.rerender({ storedId: 'a', connected: false, url: 'h1', sessionAuthority: true })
    await settle()
    expect(hook.result().chatOpening).toBe(false)
    renders.length = 0
    hook.rerender({ storedId: 'a', connected: true, url: 'h1', sessionAuthority: true })
    expect(renders[0]).toBe(true)
    await settle()
    expect(hook.result().chatOpening).toBe(false)
  })
})

describe("a refused send's turn-surface report when its takeover fails (#899)", () => {
  it("is forgotten with Hermes' refusal, though the takeover's own words end the send", async () => {
    const discarded: unknown[] = []
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async (method: string, path: string, body: unknown) => {
      if (path.endsWith('/capabilities')) return { ok: true, result: { capabilities: ['turn-surface', 'turn-surface-discard'] } }
      if (method === 'POST' && path.endsWith('/turn-surface/discard')) discarded.push(body)
      // This computer holds the chat itself: the takeover can't go on.
      if (method === 'POST' && path.includes('/sessions/takeover')) return { ok: true, result: { status: 'same_host' } }
      return { ok: true, result: {} }
    }
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    let submits = 0
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method === 'prompt.submit') {
        submits++
        return Promise.resolve({ ok: false, error: 'held by another app', code: 4009, reason: 'SESSION_NOT_OWNED' })
      }
      return base(method, params)
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    let sent: unknown
    await act(async () => {
      sent = await hook.result().send('hello')
    })
    await settle()
    expect(sent).toBe(false)
    expect(submits).toBe(1)
    // The discard goes once the plugin's capabilities are read and the words hashed.
    await vi.waitFor(() => expect(discarded).toEqual([expect.objectContaining({ session_id: 'live-a' })]))
  })
})

describe("the profile's approval mode (issue 1061)", () => {
  const withConfig = (mode: () => unknown) => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async (_method: string, path: string) =>
      path.startsWith('/api/config') ? { ok: true, result: { approvals: { mode: mode() } } } : { ok: false, error: 'none', code: 404 }
  }

  it("writes the model panel's approval mode to the chat's profile, and the chat takes it", async () => {
    let mode: unknown = 'manual'
    const writes: { method: string; path: string; body: unknown }[] = []
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = async (method: string, path: string, body: unknown) => {
      if (!path.startsWith('/api/config')) return { ok: false, error: 'none', code: 404 }
      if (method === 'PUT') {
        writes.push({ method, path, body })
        mode = (body as { config?: { approvals?: { mode?: unknown } } }).config?.approvals?.mode
      }
      return { ok: true, result: { approvals: { mode } } }
    }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'furina' })
    await settle()
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'manual', held: false })
    await act(async () => {
      await hook.result().setApprovalMode('smart')
    })
    await settle()
    expect(writes.map(w => w.path)).toEqual(['/api/config?profile=furina'])
    expect(mode).toBe('smart')
    expect(hook.result().chat.approvalMode).toBe('smart')
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'smart', held: false })
  })

  it('reads the mode again after a typed /approvals sets it', async () => {
    let mode = 'smart'
    withConfig(() => mode)
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) =>
      method === 'slash.exec'
        ? (calls.push(method), Promise.resolve({ ok: true, result: { type: 'output', output: 'Approval mode: manual' } }))
        : base(method, params)
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    mode = 'manual'
    await act(async () => {
      await hook.result().command('/approvals manual', [])
    })
    await settle()
    expect(calls).toContain('slash.exec')
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'manual', held: false })
  })

  it('reads the mode again after a typed alias resolves to /approvals', async () => {
    let mode = 'smart'
    withConfig(() => mode)
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    const ran: string[] = []
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'slash.exec') return base(method, params)
      calls.push(method)
      ran.push(String(params.command))
      return Promise.resolve(
        ran.length === 1
          ? { ok: true, result: { type: 'alias', target: '/approvals' } }
          : { ok: true, result: { type: 'output', output: 'Approval mode: manual' } },
      )
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    mode = 'manual'
    await act(async () => {
      await hook.result().command('/appr manual', [])
    })
    await settle()
    expect(ran).toHaveLength(2)
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'manual', held: false })
  })

  it('reads the history again after a typed alias resolves to /undo', async () => {
    withConfig(() => 'smart')
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    const ran: string[] = []
    let resumes = 0
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method === 'session.resume') resumes += 1
      if (method !== 'slash.exec') return base(method, params)
      ran.push(String(params.command))
      return Promise.resolve(
        ran.length === 1
          ? { ok: true, result: { type: 'alias', target: '/undo' } }
          : { ok: true, result: { type: 'output', output: 'Undid the last turn' } },
      )
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    const before = resumes
    await act(async () => {
      await hook.result().command('/takeback', [])
    })
    await settle()
    expect(ran).toEqual(['/takeback', '/undo'])
    expect(resumes).toBeGreaterThan(before)
  })

  it("shows YOLO held on in a new chat when the profile's mode is off, and the chat's switch writes nothing", async () => {
    withConfig(() => 'off')
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    await settle()
    expect(hook.result().chat.approvalMode).toBe('off')
    expect(yoloOn(hook.result().chat)).toBe(true)
    await act(async () => {
      await hook.result().setYolo(false)
    })
    expect(calls).toEqual([])
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'off', held: true })
  })

  it('sends no YOLO pick made before the profile\'s off mode was read', async () => {
    let answer: () => void = () => undefined
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.httpOutcome = (_method: string, path: string) =>
      path.startsWith('/api/config')
        ? new Promise(resolve => (answer = () => resolve({ ok: true, result: { approvals: { mode: 'off' } } })))
        : Promise.resolve({ ok: false, error: 'none', code: 404 })
    const sent: { method: string; params: Record<string, unknown> }[] = []
    const baseRpc = conduit.rpcOutcome as (m: string, p: Record<string, unknown>) => Promise<unknown>
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      sent.push({ method, params })
      return baseRpc(method, params)
    }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1' })
    await act(async () => {
      await hook.result().setYolo(false)
    })
    expect(hook.result().chat.yolo).toBe(false)
    answer()
    await settle()
    await act(async () => {
      await hook.result().send('hello')
    })
    expect(sent.find(c => c.method === 'session.create')?.params.yolo).toBeUndefined()
    expect(sent.some(c => c.method === 'config.set' && c.params.key === 'yolo')).toBe(false)
  })

  it("takes the session's approval_mode when it opens, and reads the config again when Settings saves it", async () => {
    let mode = 'manual'
    withConfig(() => mode)
    resumes.a = { messages: history('one'), info: { approval_mode: 'manual', yolo: false } }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(yoloOn(hook.result().chat)).toBe(false)
    mode = 'off'
    act(() => noteApprovalModeSaved('furina'))
    await settle()
    // Another profile's save doesn't touch this chat.
    expect(hook.result().chat.approvalMode).toBe('manual')
    act(() => noteApprovalModeSaved(''))
    await settle()
    expect(hook.result().chat.approvalMode).toBe('off')
    expect(yoloOn(hook.result().chat)).toBe(true)
    // A session.info carrying the mode from before the save doesn't undo it.
    emit({ type: 'session.info', session_id: 'live-a', payload: { approval_mode: 'manual' } } as unknown as Event)
    await settle()
    expect(yoloOn(hook.result().chat)).toBe(true)
  })

  it("reads the mode from Hermes on the Webapp, whose chat info never says it, and again when Settings saves it", async () => {
    let mode = 'off'
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
    const asked: Record<string, unknown>[] = []
    conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
      if (method !== 'config.get') return base(method, params)
      asked.push(params)
      return Promise.resolve({ ok: true, result: { value: mode } })
    }
    resumes.a = { messages: history('one'), info: { yolo: false } }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', profile: 'yelan', sessionAuthority: true })
    await settle()
    expect(asked).toEqual([{ key: 'approvals.mode', profile: 'yelan' }])
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'off', held: true })
    mode = 'smart'
    act(() => noteApprovalModeSaved('yelan'))
    await settle()
    expect(asked).toHaveLength(2)
    expect(approvalMark(hook.result().chat)).toEqual({ mode: 'smart', held: false })
  })

  it('tries a failed read on the Webapp once more, so one dropped request leaves no YOLO switch', async () => {
    vi.useFakeTimers()
    try {
      const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
      const base = conduit.rpcOutcome as (method: string, params: Record<string, unknown>) => Promise<unknown>
      let asks = 0
      conduit.rpcOutcome = (method: string, params: Record<string, unknown>) => {
        if (method !== 'config.get') return base(method, params)
        asks += 1
        return Promise.resolve(asks === 1 ? { ok: false, error: 'socket dropped' } : { ok: true, result: { value: 'off' } })
      }
      resumes.a = { messages: history('one'), info: { yolo: false } }
      const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1', sessionAuthority: true })
      await settle()
      expect(asks).toBe(1)
      expect(hook.result().chat.approvalMode).toBeUndefined()
      await act(async () => {
        vi.advanceTimersByTime(2000)
      })
      await settle()
      expect(asks).toBe(2)
      expect(approvalMark(hook.result().chat)).toEqual({ mode: 'off', held: true })
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('a compression Hermes runs (hermes-conduit 3846)', () => {
  it('shows from compacting to compacted, then reads the history again; session.info moves the ring', async () => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    emit({ type: 'session.info', session_id: 'live-a', payload: { usage: { context_used: 5000, context_max: 100000 } } })
    expect(hook.result().chat.context).toMatchObject({ used: 5000, max: 100000, percent: 5 })
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacting', text: '🗜️ Compressing…' } })
    expect(hook.result().compressing).toBe(true)
    const resumed = calls.filter(c => c === 'session.resume').length
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacted', text: 'done' } })
    await settle()
    expect(hook.result().compressing).toBe(false)
    expect(calls.filter(c => c === 'session.resume').length).toBe(resumed + 1)
    expect(calls).toContain('session.context_breakdown')
  })

  it("ends one whose edge came while another chat was on screen", async () => {
    resumes.a = { messages: history('one') }
    resumes.b = { messages: history('two') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacting', text: '🗜️ Compressing…' } })
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().compressing).toBe(false)
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacted', text: 'done' } })
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().compressing).toBe(false)
  })

  it("keeps a send on its way when the compacted edge lands", async () => {
    resumes.a = { messages: history('one') }
    mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    const resumed = calls.filter(c => c === 'session.resume').length
    emit({ type: 'message.start', session_id: 'live-a' })
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacted', text: 'done' } })
    await settle()
    expect(calls.filter(c => c === 'session.resume').length).toBe(resumed)
  })

  it('ends a /compress Hermes answered pending after the user moved to another chat', async () => {
    resumes.a = { messages: history('one') }
    resumes.b = { messages: history('two') }
    holdCompress = true
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    // Not in act: React holds the switch below until an act scope ends.
    const running = hook.result().command('/compress', [])
    await settle()
    expect(heldCompress).not.toBeNull()
    expect(hook.result().compressing).toBe(true)
    hook.rerender({ storedId: 'b', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().compressing).toBe(false)
    await act(async () => {
      heldCompress!({ status: 'pending' })
      await running
    })
    // Hermes goes on compressing: the claim holds for chat a until its edge.
    expect(isCompressing(keyOf('a', undefined, 'h1'))).toBe(true)
    emit({ type: 'status.update', session_id: 'live-a', payload: { kind: 'compacted', text: 'done' } })
    hook.rerender({ storedId: 'a', connected: true, url: 'h1' })
    await settle()
    expect(hook.result().compressing).toBe(false)
  })
})

describe('a new chat in a project folder (hermes-conduit#3910)', () => {
  it('sends cwd_explicit: true with the project folder and falls back once when an older gateway refuses the key', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    const seen: Record<string, unknown>[] = []
    conduit.rpcOutcome = (method, params) => {
      if (method !== 'session.create') return rpc(method, params)
      seen.push({ ...params })
      if (seen.length === 1) {
        return Promise.resolve({
          ok: false,
          code: 4000,
          error: 'invalid params for session.create: cwd_explicit: Extra inputs are not permitted'
        })
      }
      return Promise.resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } })
    }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'atlas', folder: '/repo/app' })
    await act(async () => {
      await hook.result().send('hello')
    })
    expect(seen).toHaveLength(2)
    expect(seen[0]).toMatchObject({ profile: 'atlas', cwd: '/repo/app', cwd_explicit: true })
    expect(seen[1]).toMatchObject({ profile: 'atlas', cwd: '/repo/app' })
    expect(seen[1]).not.toHaveProperty('cwd_explicit')
  })

  it('omits cwd and cwd_explicit for a plain chat without a project folder', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    const seen: Record<string, unknown>[] = []
    conduit.rpcOutcome = (method, params) => {
      if (method !== 'session.create') return rpc(method, params)
      seen.push({ ...params })
      return Promise.resolve({ ok: true, result: { session_id: 'live-new', stored_session_id: 'new' } })
    }
    const hook = mount(chatInApp, { storedId: null, connected: true, url: 'h1', profile: 'atlas' })
    await act(async () => {
      await hook.result().send('hello')
    })
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toHaveProperty('cwd')
    expect(seen[0]).not.toHaveProperty('cwd_explicit')
  })

  it('only treats unknown-param refusals naming cwd_explicit as fallbackable', () => {
    expect(refusesCwdExplicit(new GatewayError('invalid params for session.create: cwd_explicit: Extra inputs are not permitted', 4000))).toBe(true)
    expect(refusesCwdExplicit(new GatewayError('invalid_params', 4001, 'invalid_params', 'unknown field cwd_explicit'))).toBe(true)
    expect(refusesCwdExplicit(new GatewayError('invalid params for session.create: cwd: not a dir', 4000))).toBe(false)
    expect(refusesCwdExplicit(new GatewayError('cwd_explicit busy', 4090))).toBe(false)
  })
})

describe('the session’s usage reading for plugins (host.state.focusedUsage)', () => {
  it('keeps what the backend streams on session.usage and message.complete', async () => {
    resumes.a = { messages: history('one') }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    emit({ type: 'session.usage', session_id: 'live-a', payload: { usage: { input_tokens: 12, context_used: 10, context_max: 100 } } })
    expect(hook.result().chat.usage).toEqual({ input_tokens: 12, context_used: 10, context_max: 100 })
    emit({ type: 'message.complete', session_id: 'live-a', payload: { status: 'ok', usage: { input_tokens: 13, context_used: 10, context_max: 100 } } })
    expect(hook.result().chat.usage).toEqual({ input_tokens: 13, context_used: 10, context_max: 100 })
  })
})

describe('a voice message whose send fails after another turn confirmed its bubble', () => {
  it('puts the notice under the voice bubble, not under the typed one still waiting', async () => {
    resumes.a = { messages: [] }
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      if (method === 'prompt.submit' && String(params.text).startsWith('[Voice message')) return Promise.resolve({ ok: false, error: 'refused', code: 5000 })
      return rpc(method, params)
    }
    const hook = mount(chatInApp, { storedId: 'a', connected: true, url: 'h1' })
    await settle()
    let hear: (words: string) => void = () => undefined
    const heard = new Promise<string>(resolve => (hear = resolve))
    let voiceSend: Promise<unknown> = Promise.resolve()
    await act(async () => {
      voiceSend = hook.result().send('[Voice message, 0:04]', [], undefined, { voiceWords: { seconds: 4, words: heard } })
    })
    await settle()
    await act(async () => {
      await hook.result().send('and the wine')
    })
    // The typed message's turn starts, confirming the oldest pending bubble: the voice one.
    emit({ type: 'message.start', session_id: 'live-a' })
    await act(async () => {
      hear('book the table for eight')
      await voiceSend
    })
    const rows = hook.result().transcript.items.filter(i => i.kind === 'user' || i.kind === 'notice')
    expect(rows.map(i => i.kind)).toEqual(['user', 'notice', 'user'])
    expect(rows[1]).toMatchObject({ kind: 'notice', tone: 'error' })
    expect(rows[2]).toMatchObject({ kind: 'user', text: 'and the wine' })
  })
})