// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'

/**
 * Hermes 1.0.7 runs both messages waiting behind a reply as one turn: its `message.start` names the first, and the
 * `session.info` after it lists both `started` in that turn's generation. The chat's live events bring the second
 * back into the first's bubble (joinBatched through useChat's `batched`).
 */

type Event = { type: string; session_id?: string; payload?: unknown }
let listeners: ((event: Event) => void)[] = []
let admissions = 0

beforeEach(() => {
  forgetTranscripts()
  forgetChatLengths()
  listeners = []
  admissions = 0
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string, params: Record<string, unknown>) => {
      if (method === 'session.resume') {
        if (params.omit_messages) return { ok: true, result: { session_id: String(params.session_id), running: true, execution_generation: 6 } }
        return { ok: true, result: { session_id: 'live-a', stored_session_id: 'a', messages: [] } }
      }
      if (method === 'prompt.submit') return { ok: true, result: { status: 'queued', admission_id: `adm-${++admissions}` } }
      return { ok: true, result: {} }
    },
    httpOutcome: async (method: string, path: string) =>
      method === 'GET' && path.startsWith('/api/config')
        ? { ok: true, result: { display: { busy_input_mode: 'queue' } } }
        : { ok: false, error: 'none', code: 404 },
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

const chatOnWebapp = () => {
  const chat = useChat('a', undefined, true, true, false, undefined, 'h1')
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}
const emit = (event: Event) => act(() => listeners.forEach(l => l({ session_id: 'live-a', ...event })))
const pending = (status: (admission: string) => string) =>
  ['adm-1', 'adm-2'].map((admission, i) => ({
    admission_id: admission, input_id: `in-${i}`, text: i ? 'Second' : 'First', sequence: i + 2, status: status(admission),
    ...(status(admission) === 'started' ? { execution_generation: 7 } : {})
  }))

describe("a batched turn's messages in the chat (Hermes 1.0.7)", () => {
  it('come back together in the first one’s bubble when the turn starts', async () => {
    const hook = renderHook(chatOnWebapp, {})
    mounted.push(hook)
    await settle()
    emit({ type: 'message.start', payload: { admission_id: 'adm-0' } })
    await settle()
    await act(async () => {
      await hook.result().send('First')
      await hook.result().send('Second')
    })
    emit({ type: 'session.info', payload: { running: true, pending: pending(() => 'queued') } })
    await settle()
    expect((hook.result().transcript.held ?? []).map(h => h.item.text)).toEqual(['First', 'Second'])

    emit({ type: 'message.complete', payload: { text: '' } })
    emit({ type: 'message.start', payload: { admission_id: 'adm-1' } })
    emit({ type: 'session.info', payload: { running: true, pending: pending(() => 'started') } })
    await settle()
    expect(hook.result().transcript.held ?? []).toEqual([])
    expect(hook.result().transcript.items.filter(i => i.kind === 'user').map(i => ('text' in i ? i.text : ''))).toEqual(['First\n\nSecond'])
  })
})
