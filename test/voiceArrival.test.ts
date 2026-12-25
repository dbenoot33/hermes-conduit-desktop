// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { GatewayError, type DashboardHttp } from '../src/renderer/src/gateway'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'
import { voicePromptText } from '../src/renderer/src/state/voice'
import { SILENT_MS, WRITING_MS, sendOnArrival, wordsOf, type VoiceArrival } from '../src/renderer/src/state/voiceArrival'
import type { StagedAttachment } from '../src/renderer/src/state/attachments'
import { setTurnSurfaceHost } from '../src/renderer/src/state/turnSurface'

const message: VoiceArrival = { id: 'voice-0001', sessionId: 's1', path: '/up/voice-message-1.webm', ref: '@file:/up/voice-message-1.webm', seconds: 4, busy: 'queue', surface: null }
const whole = (words: string) => `@file:/up/voice-message-1.webm\n\n[Voice message, 0:04. Transcript:]\n${words}`
const sent = (text: string, status = 'queued') => ({ ok: true, state: 'sent', text, status, admission_id: 'adm-1' })

/** A dashboard that answers each call with the next of these, errors thrown. */
function dashboard(...answers: unknown[]) {
  const asked: string[] = []
  let at = 0
  const http = (async (method: string, path: string) => {
    asked.push(`${method} ${path.replace('/api/plugins/conduit_push', '')}`)
    const answer = answers[Math.min(at++, answers.length - 1)]
    if (answer instanceof Error) throw answer
    return answer
  }) as unknown as DashboardHttp
  let time = 0
  return { asked, ports: { http, reachable: () => true, wait: async (ms: number) => void (time += ms), now: () => time } }
}

describe('sendOnArrival', () => {
  it('hands it over once and waits for what Hermes wrote', async () => {
    const { asked, ports } = dashboard({ state: 'writing' }, { state: 'writing' }, sent(whole('meet at noon')))
    const arrived = await sendOnArrival(message, ports)
    expect(arrived).toEqual({ text: whole('meet at noon'), status: 'queued', admission: 'adm-1' })
    expect(asked).toEqual(['POST /voice-messages', 'GET /voice-messages/voice-0001', 'GET /voice-messages/voice-0001'])
    expect(wordsOf(arrived as never)).toBe('meet at noon')
  })

  it('leaves it to the caller when the dashboard can’t, or Hermes didn’t send it', async () => {
    for (const code of [404, 501, 503]) expect(await sendOnArrival(message, dashboard(new GatewayError('no', code)).ports)).toBeNull()
    expect(await sendOnArrival(message, dashboard({ state: 'writing' }, { state: 'failed', reason: 'not_owned' }).ports)).toBeNull()
  })

  it('asks again under the same id when nothing answered, and never sends it a second way', async () => {
    const { asked, ports } = dashboard(new Error('timed out'), sent('make it nine', 'steered'))
    const arrived = await sendOnArrival(message, ports)
    expect(asked).toEqual(['POST /voice-messages', 'POST /voice-messages'])
    expect(wordsOf(arrived as never)).toBe('make it nine')
    await expect(sendOnArrival(message, dashboard(new Error('timed out')).ports)).rejects.toThrow('Check the chat')
    // A refusal of the second try says nothing about the first.
    await expect(sendOnArrival(message, dashboard(new Error('timed out'), new GatewayError('busy', 503)).ports)).rejects.toThrow('Check the chat')
  })

  it('says so when nobody can tell whether it went', async () => {
    await expect(sendOnArrival(message, dashboard({ state: 'writing' }, { state: 'unsure' }).ports)).rejects.toThrow('Check the chat')
    // Hermes restarted: the message isn't known any more.
    await expect(sendOnArrival(message, dashboard({ state: 'writing' }, new GatewayError('no', 404)).ports)).rejects.toThrow('Check the chat')
    const silent = dashboard({ state: 'writing' }, new Error('offline'))
    await expect(sendOnArrival(message, silent.ports)).rejects.toThrow('Check the chat')
    expect(silent.ports.now()).toBeGreaterThan(SILENT_MS)
    const endless = dashboard({ state: 'writing' })
    await expect(sendOnArrival(message, endless.ports)).rejects.toThrow('Check the chat')
    expect(endless.ports.now()).toBeGreaterThan(WRITING_MS)
  })

  it('is Hermes’ once taken, when another dashboard is shown', async () => {
    const { ports } = dashboard({ state: 'writing' })
    let shown = true
    expect(await sendOnArrival(message, { ...ports, reachable: () => shown, wait: async () => void (shown = false) })).toBe('left')
  })
})

describe('a voice message to a Hermes that writes them out', () => {
  let rpcs: { method: string; params: Record<string, unknown> }[] = []
  let posted: Record<string, unknown>[] = []
  let outcome: Record<string, unknown> = {}
  let taken: { ok: boolean; result?: unknown; error?: string; code?: number } = { ok: true, result: { state: 'writing' } }
  let running = false
  const file: StagedAttachment = { id: 'voice-1', name: 'voice-message-1.webm', kind: 'file', mime: 'audio/webm', size: 3, base64: 'AAAA' }

  beforeEach(() => {
    forgetTranscripts()
    forgetChatLengths()
    rpcs = []
    posted = []
    running = false
    taken = { ok: true, result: { state: 'writing' } }
    setTurnSurfaceHost('')
    setTurnSurfaceHost('h1')
    ;(window as unknown as { conduit: unknown }).conduit = {
      platform: 'darwin',
      rpcOutcome: async (method: string, params: Record<string, unknown>) => {
        rpcs.push({ method, params })
        if (method === 'session.resume') return { ok: true, result: { session_id: 'live-a', stored_session_id: 'a', messages: [], running } }
        if (method === 'file.attach') return { ok: true, result: { path: `/up/${String(params.name)}`, ref_text: `@file:/up/${String(params.name)}` } }
        return { ok: true, result: { status: 'accepted' } }
      },
      httpOutcome: async (method: string, path: string, body: Record<string, unknown>) => {
        if (path.includes('/capabilities')) return { ok: true, result: { ok: true, plugin_version: '0.400.0', capabilities: ['voice-messages', 'turn-surface'] } }
        if (path.includes('/config')) return { ok: true, result: { display: { busy_input_mode: 'steer' } } }
        if (path.includes('/voice-messages')) {
          if (method === 'GET') return { ok: true, result: outcome }
          posted.push(body)
          return taken
        }
        return { ok: false, error: 'none', code: 404 }
      },
      onEvent: () => () => undefined
    }
  })

  let mounted: { unmount: () => void }[] = []
  afterEach(() => {
    mounted.forEach(hook => hook.unmount())
    mounted = []
  })

  const chatShowing = ({ id }: { id: string }) => {
    const chat = useChat(id, undefined, false, true, false, undefined, 'h1')
    return { ...chat, transcript: useTranscript(chat.transcriptStore) }
  }
  const sendIt = async (live = '') => {
    const hook = renderHook(chatShowing, { id: 'a' })
    mounted.push(hook)
    await settle()
    let settleWords: (words: string) => void = () => undefined
    const words = new Promise<string>(resolve => (settleWords = resolve))
    const hear = vi.fn(() => settleWords(live || 'heard by upload'))
    const wrote = vi.fn(settleWords)
    let went: unknown
    await act(async () => {
      went = await hook.result().send(voicePromptText(4, ''), [file], undefined, { voiceWords: { seconds: 4, words, arrival: { live: Promise.resolve(live), hear, wrote } } })
    })
    return { went, hear, wrote, methods: rpcs.map(c => c.method), rows: hook.result().transcript.items.filter(i => i.kind === 'user') }
  }

  it('goes up once, and its bubble takes the words Hermes wrote', async () => {
    outcome = sent(whole('meet at noon'))
    const { went, hear, wrote, methods, rows } = await sendIt()
    expect(went).not.toBe(false)
    expect(methods.filter(m => m === 'file.attach')).toHaveLength(1)
    expect(methods).not.toContain('prompt.submit')
    expect(hear).not.toHaveBeenCalled()
    expect(wrote).toHaveBeenCalledWith('meet at noon')
    expect(posted).toEqual([
      expect.objectContaining({ session_id: 'live-a', path: '/up/voice-message-1.webm', ref: '@file:/up/voice-message-1.webm', seconds: 4, busy: 'steer', turn_surface: { surface: 'mac', input: 'typed' } })
    ])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ text: '[Voice message, 0:04. Transcript:]\nmeet at noon' })
  })

  it('shows the words alone when the running reply took them', async () => {
    running = true
    outcome = sent('make it nine', 'steered')
    const { methods, rows } = await sendIt()
    expect(methods).not.toContain('session.steer')
    expect(rows[0]).toMatchObject({ text: 'make it nine', steer: true, attachments: [] })
  })

  it('goes as before when Hermes didn’t send it, the recording not going up twice', async () => {
    outcome = { state: 'failed', reason: 'not_owned' }
    const { went, hear, methods } = await sendIt()
    expect(went).not.toBe(false)
    expect(hear).toHaveBeenCalledTimes(1)
    expect(methods.filter(m => m === 'file.attach' || m === 'prompt.submit')).toEqual(['file.attach', 'prompt.submit'])
    expect(String(rpcs.find(c => c.method === 'prompt.submit')?.params.text)).toContain('heard by upload')
  })

  it('goes with the words Hermes heard live, which are here already', async () => {
    const { hear } = await sendIt('heard live')
    expect(hear).toHaveBeenCalledTimes(1)
    expect(posted).toEqual([])
    expect(String(rpcs.find(c => c.method === 'prompt.submit')?.params.text)).toContain('heard live')
  })

  it('comes back when nobody can say whether it went', async () => {
    outcome = { state: 'unsure' }
    const { went, methods } = await sendIt()
    expect(went).toBe(false)
    expect(methods).not.toContain('prompt.submit')
  })
})
