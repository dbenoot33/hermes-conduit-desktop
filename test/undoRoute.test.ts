// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'
import { forgetChatNotes } from '../src/renderer/src/state/chatNotes'
import { rewindChat, rewindTarget, rewindTurns, undoChat, undoCount, undoTarget } from '../src/renderer/src/state/undo'

type Event = { type: string; session_id?: string; payload?: unknown }
type Call = { method: string; params?: Record<string, unknown> }
let listeners: ((event: Event) => void)[] = []
let resumes: Record<string, unknown[]> = {}
let calls: Call[] = []
/** What `session.undo` answers, per call; the last one repeats. */
let undoAnswers: { removed: number }[] = []
/** After how many answered `session.undo` calls the gateway drops the connection (a mid-`/undo N` failure). */
let undoFailsAfter: number | null = null
/** The refusal Hermes answers a refused command with (as `slash.exec` gives it for /undo). */
const REFUSED = { ok: false, error: 'unsupported_command', code: -32000, reason: 'unsupported_command' }

beforeEach(() => {
  forgetTranscripts()
  forgetChatLengths()
  forgetChatNotes()
  listeners = []
  resumes = {}
  calls = []
  undoAnswers = [{ removed: 2 }]
  undoFailsAfter = null
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'session.resume') {
        const id = String(params.session_id)
        return Promise.resolve({ ok: true, result: { session_id: `live-${id}`, stored_session_id: id, messages: resumes[id] ?? [] } })
      }
      if (method === 'session.undo') {
        if (undoFailsAfter !== null && calls.filter(call => call.method === 'session.undo').length > undoFailsAfter) {
          return Promise.resolve({ ok: false, error: 'the connection went away', code: 500 })
        }
        const answer = undoAnswers.length > 1 ? undoAnswers.shift()! : undoAnswers[0]!
        return Promise.resolve({ ok: true, result: answer })
      }
      // A gateway whose slash.exec refuses /undo, as the issue reports.
      if (method === 'slash.exec') return Promise.resolve(REFUSED)
      return Promise.resolve({ ok: true, result: {} })
    },
    httpOutcome: async () => ({ ok: false, error: 'none', code: 404 }),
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
})

/** Stored rows as Hermes sends them, each with its row id. */
const rows = (from: number, ...texts: string[]) =>
  texts.flatMap((text, i) => [
    { role: 'user', content: text, row_id: from + 2 * i },
    { role: 'assistant', content: `re: ${text}`, row_id: from + 2 * i + 1 }
  ])
type Props = { storedId: string | null }
const chatInApp = ({ storedId }: Props) => {
  const chat = useChat(storedId, undefined, false, true, false, undefined, 'h1')
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}
const mount = (props: Props) => {
  const rendered = renderHook(chatInApp, props)
  mounted.push(rendered)
  return rendered
}
const methods = () => calls.map(call => call.method)
const undoCall = (at = 0) => calls.filter(call => call.method === 'session.undo')[at]

/** A chat on the session authority (`sessionAuthority` true): its session.mutate answers the rewind. */
const chatOnAuthority = ({ storedId }: Props) => {
  const chat = useChat(storedId, undefined, true, true, false, undefined, 'h1')
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}
const mountAuthority = (props: Props) => {
  const rendered = renderHook(chatOnAuthority, props)
  mounted.push(rendered)
  return rendered
}
/** The authority's session.mutate, fenced by a mutation snapshot the test's HTTP mock answers. */
const authority = (rewindAnswer: Record<string, unknown> = { rewound_count: 4, target_message: { content: 'two' } }) => {
  const conduit = (window as unknown as {
    conduit: {
      rpcOutcome: (method: string, params?: Record<string, unknown>) => Promise<unknown>
      httpOutcome: (method: string, path: string, body?: unknown) => Promise<unknown>
    }
  }).conduit
  const base = conduit.rpcOutcome
  const mutations: Record<string, unknown>[] = []
  let revision = 7
  conduit.rpcOutcome = (method, params) => {
    if (method === 'session.mutate') {
      calls.push({ method, params })
      mutations.push(params ?? {})
      return Promise.resolve({ ok: true, result: rewindAnswer })
    }
    return base(method, params)
  }
  conduit.httpOutcome = async (method, path) => {
    if (method === 'GET' && path.includes('/mutation-snapshot')) {
      return { ok: true, result: { runtime_revision: revision++, runtime_generation: 3 } }
    }
    return { ok: false, error: 'none', code: 404 }
  }
  return mutations
}

describe('/undo on the session authority (issue 1947)', () => {
  it('takes the turn back with a session.mutate rewind, not a refused slash.exec, and hands the words back', async () => {
    resumes.a = rows(1, 'one', 'two')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(methods()).not.toContain('session.undo')
    expect(methods()).not.toContain('slash.exec')
    expect(mutations).toHaveLength(1)
    expect(mutations[0]).toMatchObject({
      session_id: 'a',
      operation: 'rewind',
      payload: { target_message_id: 3 },
      expected_revision: 7,
      expected_generation: 3
    })
    expect(outcome).toEqual({ kind: 'prefill', text: 'two', created: null })
  })

  it('rewinds to the Nth user turn from the end', async () => {
    resumes.a = rows(1, 'one', 'two')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo 2', [])
    })
    expect(mutations[0]).toMatchObject({ operation: 'rewind', payload: { target_message_id: 1 } })
    expect(outcome).toEqual({ kind: 'prefill', text: 'one', created: null })
  })

  it('retries by rewinding the last turn and sending its words again', async () => {
    resumes.a = rows(1, 'one', 'two')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/retry', [])
    })
    expect(mutations[0]).toMatchObject({ operation: 'rewind', payload: { target_message_id: 3 } })
    expect(outcome).toEqual({ kind: 'done', created: null })
    const sent = calls.find(call => call.method === 'prompt.submit')
    expect(sent?.params).toMatchObject({ session_id: 'live-a', text: 'two' })
  })

  it('sends a call’s request again with what it carried for Hermes, and puts back the request alone', async () => {
    const sent = '(voice) two\n\n[Recent voice conversation, for context only. Do just the request above.]\nUser: hi\nAssistant: Hello.'
    resumes.a = rows(1, 'one', sent)
    authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/retry', [])
    })
    expect(calls.find(call => call.method === 'prompt.submit')?.params).toMatchObject({ text: sent })
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(outcome).toMatchObject({ kind: 'prefill', text: '(voice) two' })
  })

  it('says there is nothing to undo when the snapshot holds fewer turns, without slash.exec', async () => {
    resumes.a = rows(1, 'one')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo 9', [])
    })
    expect(mutations).toHaveLength(0)
    expect(methods()).not.toContain('slash.exec')
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to undo.')
  })
})

describe('the turns a rewind snapshot holds', () => {
  it('keeps live user turns only, in order, with their row ids and words', () => {
    const messages = [
      { role: 'user', row_id: 4, content: 'one' },
      { role: 'assistant', row_id: 5, content: 're: one' },
      { role: 'user', row_id: 9, content: [{ type: 'text', text: 'two' }], display_kind: 'steer' },
      { role: 'user', row_id: 11, content: 'gone', archived: true },
      { role: 'user', row_id: 13, content: 'summary', _compressed_summary: true },
      { role: 'user', row_id: 15, content: 'brief', display_kind: 'internal_notification' },
      { role: 'user', content: 'no row id' }
    ]
    expect(rewindTurns(messages)).toEqual([
      { rowId: 4, text: 'one' },
      { rowId: 9, text: 'two' }
    ])
    expect(rewindTarget(rewindTurns(messages), 1)).toEqual({ rowId: 9, text: 'two' })
    expect(rewindTarget(rewindTurns(messages), 2)).toEqual({ rowId: 4, text: 'one' })
    expect(rewindTarget(rewindTurns(messages), 3)).toBeNull()
  })

  it('reads a row the way the transcript draws it: its text field, its typed words, and a flagged summary', () => {
    const messages = [
      { role: 'user', row_id: 21, text: 'from the text field' },
      { role: 'user', row_id: 23, content: 'scaffold --- user said: typed words', display_metadata: { typed_ask: 'typed words' } },
      { role: 'user', row_id: 25, content: 'hidden carrier', metadata: { _compressed_summary: 1 } },
      { role: 'user', row_id: 27, content: 'summary carrier', _compressed_summary: 1 }
    ]
    expect(rewindTurns(messages)).toEqual([
      { rowId: 21, text: 'from the text field' },
      { rowId: 23, text: 'typed words' }
    ])
  })

  it('answers nothing taken on a status nothing rewind and reads the receipt’s target words', async () => {
    const rpc = async <T,>(method: string): Promise<T> => {
      if (method === 'session.resume') return { messages: [{ role: 'user', row_id: 4, content: 'from snapshot' }] } as T
      return { status: 'nothing' } as T
    }
    const http = async <T,>(): Promise<T> => ({ runtime_revision: 1, runtime_generation: 1 }) as T
    expect(await rewindChat(rpc, http, 'a', undefined, 1, '')).toEqual({ message: '', removed: 0 })
    const words = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      void params
      if (method === 'session.resume') return { messages: [{ role: 'user', row_id: 4, content: 'from snapshot' }] } as T
      return { rewound_count: 2, target_message: { content: 'receipt words' } } as T
    }
    expect(await rewindChat(words, http, 'a', undefined, 1, '')).toEqual({ message: 'receipt words', removed: 2 })
  })
})

describe('the rewind target comes from the message the transcript names (issue 1947’s review)', () => {
  it('rewinds to the row the transcript names when the snapshot has an extra turn the chat never drew', async () => {
    resumes.a = rows(1, 'one', 'two')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    // The snapshot now also lists a turn sent elsewhere (row 5): `/undo` on row 3 must take
    // row 3 back (and with it row 5), never take row 5 as if it were the message edited.
    resumes.a = [
      { role: 'user', row_id: 3, content: 'two' },
      { role: 'user', row_id: 5, content: 'sent elsewhere' }
    ]
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(mutations[0]).toMatchObject({ operation: 'rewind', payload: { target_message_id: 3 } })
    expect(outcome).toEqual({ kind: 'prefill', text: 'two', created: null })
  })

  it('rewinds to a message the snapshot ordinal would have missed because it skips an archived row', async () => {
    resumes.a = rows(1, 'one', 'two', 'three')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    resumes.a = [
      { role: 'user', row_id: 1, content: 'one' },
      { role: 'user', row_id: 3, content: 'two', archived: true },
      { role: 'user', row_id: 5, content: 'three' }
    ]
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo 3', [])
    })
    expect(mutations[0]).toMatchObject({ operation: 'rewind', payload: { target_message_id: 1 } })
    expect(outcome).toEqual({ kind: 'prefill', text: 'one', created: null })
  })

  it('refuses a drawn message with no durable row id instead of rewinding the snapshot’s last turn', async () => {
    resumes.a = [{ role: 'user', content: 'one' }]
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    resumes.a = [{ role: 'user', row_id: 4, content: 'four' }]
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(mutations).toHaveLength(0)
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to undo.')
  })

  it('refuses a message whose own row is not a rewind turn in the snapshot', async () => {
    resumes.a = rows(1, 'one')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    resumes.a = [
      { role: 'user', row_id: 1, content: 'one', archived: true },
      { role: 'user', row_id: 3, content: 'two' }
    ]
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(mutations).toHaveLength(0)
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to undo.')
  })

  it('refuses /retry on a turn with no words to send before taking it back', async () => {
    resumes.a = [
      { role: 'user', row_id: 1, content: 'one' },
      { role: 'assistant', row_id: 2, content: 're: one' },
      { role: 'user', row_id: 3, content: '@image:/tmp/pic.png' },
      { role: 'assistant', row_id: 4, content: 're: picture' }
    ]
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/retry', [])
    })
    expect(mutations).toHaveLength(0)
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to retry.')
  })

  it('asks the snapshot again when the resume says the chat is between two states', async () => {
    resumes.a = rows(1, 'one', 'two')
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    const conduit = (window as unknown as {
      conduit: { rpcOutcome: (method: string, params?: Record<string, unknown>) => Promise<unknown> }
    }).conduit
    const base = conduit.rpcOutcome
    let unsettled = false
    conduit.rpcOutcome = (method, params) => {
      if (method === 'session.resume' && params?.source === 'desktop' && !unsettled) {
        unsettled = true
        return Promise.resolve({ ok: false, error: 'session between two states', code: 4009 })
      }
      return base(method, params)
    }
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(unsettled).toBe(true)
    expect(mutations[0]).toMatchObject({ operation: 'rewind', payload: { target_message_id: 3 } })
    expect(outcome).toEqual({ kind: 'prefill', text: 'two', created: null })
  })

  it('refuses /retry without a drawn turn when the snapshot’s last turn has no words', async () => {
    resumes.a = [{ role: 'assistant', row_id: 1, content: 'hello' }]
    const mutations = authority()
    const hook = mountAuthority({ storedId: 'a' })
    await settle()
    resumes.a = [{ role: 'user', row_id: 4, content: '@image:/tmp/pic.png' }]
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/retry', [])
    })
    expect(mutations).toHaveLength(0)
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to retry.')
  })

  it('reads the receipt’s target words as the transcript reads the row', async () => {
    const http = async <T,>(): Promise<T> => ({ runtime_revision: 1, runtime_generation: 1 }) as T
    const rpc = async <T,>(method: string): Promise<T> => {
      if (method === 'session.resume') return { messages: [{ role: 'user', row_id: 4, content: 'from snapshot' }] } as T
      return {
        rewound_count: 2,
        target_message: { content: 'shown\n[END OF PRIOR CONTEXT \u2014 COMPACTION SUMMARY BELOW]\nsummarized away' }
      } as T
    }
    expect(await rewindChat(rpc, http, 'a', undefined, 1, '')).toEqual({ message: 'shown', removed: 2 })
  })
})

describe('/undo through the session authority (issue 1619)', () => {
  it('takes the turn back with session.undo instead of a refused slash.exec, and hands the words back', async () => {
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(methods()).not.toContain('slash.exec')
    expect(methods()).toContain('session.undo')
    expect(undoCall()!.params).toEqual({ session_id: 'live-a', intent: 'undo' })
    // Edit and resend: the message returns to the composer.
    expect(outcome).toEqual({ kind: 'prefill', text: 'two', created: null })
  })

  it('takes N turns back, one call each, and hands back the Nth message', async () => {
    undoAnswers = [{ removed: 2 }, { removed: 2 }]
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo 2', [])
    })
    expect(calls.filter(call => call.method === 'session.undo')).toHaveLength(2)
    expect(outcome).toEqual({ kind: 'prefill', text: 'one', created: null })
  })

  it('says so when Hermes has nothing left to take', async () => {
    undoAnswers = [{ removed: 0 }]
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(outcome).toEqual({ kind: 'done', created: null })
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to undo.')
  })

  it('retries by taking the last turn back and sending its words again', async () => {
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/retry', [])
    })
    expect(methods()).not.toContain('slash.exec')
    expect(undoCall()!.params).toEqual({ session_id: 'live-a', intent: 'retry' })
    expect(outcome).toEqual({ kind: 'done', created: null })
    const sent = calls.find(call => call.method === 'prompt.submit')
    expect(sent?.params).toMatchObject({ session_id: 'live-a', text: 'two' })
  })

  it('says nothing to retry when there is no turn to send again', async () => {
    undoAnswers = [{ removed: 0 }]
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/retry', [])
    })
    expect(calls.some(call => call.method === 'prompt.submit')).toBe(false)
    const note = hook.result().transcript.items.findLast(item => item.kind === 'output')
    expect(note && 'text' in note ? note.text : null).toBe('Nothing to retry.')
  })

  it('reads the chat again when an undo call fails halfway, so it draws what Hermes kept', async () => {
    undoAnswers = [{ removed: 2 }]
    undoFailsAfter = 1
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    const opens = calls.filter(call => call.method === 'session.resume').length
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo 2', [])
    })
    expect(outcome).toEqual({ kind: 'done', created: null })
    expect(calls.filter(call => call.method === 'session.undo')).toHaveLength(2)
    expect(calls.filter(call => call.method === 'session.resume').length).toBeGreaterThan(opens)
    const note = hook.result().transcript.items.find(item => item.kind === 'notice')
    expect(note && 'text' in note ? note.text : null).toContain('Command failed')
  })

  it('leaves a gateway without session.undo on its own /undo through slash.exec', async () => {
    const conduit = (window as unknown as { conduit: { rpcOutcome: (m: string, p: Record<string, unknown>) => Promise<unknown> } }).conduit
    const rpc = conduit.rpcOutcome
    conduit.rpcOutcome = (method, params) => {
      if (method === 'session.undo') {
        calls.push({ method, params })
        return Promise.resolve({ ok: false, error: 'unknown method: session.undo', code: -32601 })
      }
      if (method === 'slash.exec') {
        calls.push({ method, params })
        return Promise.resolve({ ok: true, result: { type: 'prefill', message: 'from Hermes' } })
      }
      return rpc(method, params)
    }
    resumes.a = rows(1, 'one', 'two')
    const hook = mount({ storedId: 'a' })
    await settle()
    let outcome: unknown
    await act(async () => {
      outcome = await hook.result().command('/undo', [])
    })
    expect(methods()).toContain('slash.exec')
    expect(outcome).toEqual({ kind: 'prefill', text: 'from Hermes', created: null })
  })

  it('stays Hermes’ own when the chat holds fewer messages than the count', async () => {
    resumes.a = rows(1, 'one')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/undo 9', [])
    })
    expect(methods()).not.toContain('session.undo')
    expect(methods()).toContain('slash.exec')
  })
})

describe('the words /undo reads', () => {
  it('counts one turn when nothing follows, and refuses a count that is not a number', () => {
    expect(undoCount('')).toBe(1)
    expect(undoCount('  3 ')).toBe(3)
    expect(undoCount('0')).toBe(1)
    expect(undoCount('two')).toBeNull()
  })

  it('picks the Nth message of yours from the end, skipping one still on its way', () => {
    const item = (key: string, text: string, extra: Record<string, unknown> = {}) => ({ kind: 'user' as const, key, text, ...extra })
    const items = [
      item('u1', 'one', { rowId: 11 }),
      { kind: 'assistant' as const, key: 'a1', text: 're: one', streaming: false },
      item('u2', 'two', { rowId: 13 }),
      item('u3', 'three', { pending: true })
    ] as never
    expect(undoTarget(items, 1)).toEqual({ text: 'two', rowId: 13 })
    expect(undoTarget(items, 2)).toEqual({ text: 'one', rowId: 11 })
    expect(undoTarget(items, 3)).toBeNull()
    const unnumbered = [item('u4', 'four')] as never
    expect(undoTarget(unnumbered, 1)).toEqual({ text: 'four' })
  })

  it('answers with nothing taken when Hermes’ transcript is already empty', async () => {
    const seen: Call[] = []
    const rpc = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      seen.push({ method, params })
      return { removed: 0 } as T
    }
    expect(await undoChat(rpc, 's1', undefined, 1, 'two')).toEqual({ message: '', removed: 0 })
    expect(seen).toEqual([{ method: 'session.undo', params: { session_id: 's1', intent: 'undo' } }])
  })

  it('stops after a turn that took nothing rather than sending the rest', async () => {
    const seen: Call[] = []
    const answers = [{ removed: 2 }, { removed: 0 }]
    const rpc = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      seen.push({ method, params })
      return answers.shift() as T
    }
    // Two turns went back, so the message is still worth handing over.
    expect(await undoChat(rpc, 's1', 'work', 5, 'two')).toEqual({ message: 'two', removed: 2 })
    expect(seen).toHaveLength(2)
    expect(seen[0]!.params).toEqual({ session_id: 's1', intent: 'undo', profile: 'work' })
  })
})
