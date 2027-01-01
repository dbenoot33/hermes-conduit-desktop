import { act } from 'react'
import { vi } from 'vitest'
import { settle } from './hookHarness'
import { ASK_THREAD_CLAIM_NOTE, DELEGATION_CLAIM_NOTE } from '../src/renderer/src/state/liveWorkClaim'

/**
 * Every live call screen on fake sockets, fed the frames its provider sends. No network, microphone or account.
 * vi.mock is hoisted per test file, so each file mocks `gateway` (with `liveGateway`) and `saveCall` itself.
 */

/** The host's answers a call needs to start. */
export const liveGateway = () => ({
  gateway: {
    http: async (method: string, path: string) => {
      if (String(path).includes('/local-live/status')) return { ok: true, front_model: { configured: true, available: true } }
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        return { ok: true, auth: 'subscription', ...(gptSession.ga ? { events: 'ga' } : {}), transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true }
      }
      return {}
    },
    httpCancel: () => {},
    rpc: async () => ({})
  },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
})

export type Live = { type: string; id: string; data?: string; code?: number; reason?: string }
let listener: ((event: Live) => void) | null = null
export let sent: string[] = []
let opens = 0
export interface GptChannel {
  readyState: string
  sent: string[]
  onmessage: ((event: { data: string }) => void) | null
  send(text: string): void
  addEventListener(): void
  close(): void
  [key: string]: unknown
}
export const gptChannels: GptChannel[] = []

/** The one microphone and the GPT-Live peers a call made, to see them stopped and closed. */
export const mic = { enabled: true, stopped: 0 }
export const peers: { closed: boolean }[] = []
/** What the host answers for a GPT-Live session: `ga` for the events an API key and Codex's newer endpoint send. */
export const gptSession = { ga: false }

let skew = 0
/** Time passes at once, without its timers. */
export const skip = (ms: number) => void (skew += ms)

/** Fakes the sockets, WebRTC, the microphone and the audio for one test. Call it in beforeEach, after fake timers if any. */
export function fakeLiveCalls(): void {
  const realNow = Date.now.bind(Date)
  skew = 0
  mic.enabled = true
  mic.stopped = 0
  peers.length = 0
  gptSession.ga = false
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew)
  listener = null
  sent = []
  opens = 0
  gptChannels.length = 0
  localStorage.clear()
  class FakePeer {
    iceGatheringState = 'complete'
    connectionState = 'new'
    localDescription = { sdp: 'v=0' }
    onconnectionstatechange: (() => void) | null = null
    closed = false
    constructor() {
      peers.push(this)
    }
    addTrack() {}
    createDataChannel() {
      const channel: GptChannel = {
        readyState: 'open',
        sent: [],
        onmessage: null,
        addEventListener() {},
        close() {},
        send(text: string) {
          channel.sent.push(text)
        }
      }
      gptChannels.push(channel)
      return channel
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' }
    }
    async setLocalDescription() {}
    async setRemoteDescription() {}
    addEventListener() {}
    close() {
      this.closed = true
    }
  }
  ;(globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = FakePeer
  const track = {
    stop: () => void (mic.stopped += 1),
    getSettings: () => ({}),
    label: 'mic',
    get enabled() {
      return mic.enabled
    },
    set enabled(on: boolean) {
      mic.enabled = on
    }
  }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] })
  }
  class Context {
    sampleRate = 16000
    currentTime = 0
    destination = {}
    baseLatency = 0
    outputLatency = 0
    createMediaStreamSource() {
      return { connect() {} }
    }
    createScriptProcessor() {
      return { connect() {}, disconnect() {}, bufferSize: 1024 }
    }
    createAnalyser() {
      return { connect() {}, disconnect() {}, fftSize: 256, getFloatTimeDomainData: (out: Float32Array) => out.fill(0.3) }
    }
    createOscillator() {
      return { frequency: {}, connect: () => ({ connect() {} }), start() {}, stop() {} }
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} } }
    }
    createBufferSource() {
      return { connect() {}, start() {}, stop() {}, buffer: null, onended: null }
    }
    decodeAudioData() {
      return Promise.resolve({ duration: 0.1 })
    }
    close() {
      return Promise.resolve()
    }
  }
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = Context
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async () => ({ ok: true, id: `live-${++opens}` }),
    liveOpenMinted: async () => ({ ok: true, id: `live-${++opens}`, model: 'models/gemini-4-live' }),
    liveClose: () => {},
    liveSend: (_id: string, frame: string) => void sent.push(frame),
    onLive: (heard: (event: Live) => void) => {
      listener = heard
      return () => {}
    },
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} }),
    httpCancel: () => {},
    browser: { voice: async () => ({ success: false }) }
  }
}

export const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
export const frame = (body: unknown, id: string): Live => ({ type: 'message', id, data: JSON.stringify(body) })
/** The marker the call asked the server to say back, from its readiness check. */
const markerOf = (id: string): string => {
  for (const each of sent) {
    const body = JSON.parse(each) as { type?: string; response?: { input?: { content?: { text?: string }[] }[] } }
    const text = body.type === 'response.create' ? body.response?.input?.[0]?.content?.[0]?.text : undefined
    if (text) return text
  }
  throw new Error(`no readiness check was sent to ${id}`)
}

const bringUp = async (id: string) => {
  await hear(frame({ type: 'session.updated' }, id))
  const marker = markerOf(id)
  await hear(frame({ type: 'conduit.turn', turn_id: `t-${id}`, text: marker }, id))
}

export interface Mode {
  name: string
  component: string
  props?: Record<string, unknown>
  note: string
  up: () => Promise<void>
  user: (text: string) => Promise<void>
  model: (text: string) => Promise<void>
  /** The model hands the request over. */
  call: (id: string, request: string) => Promise<void>
}

let item = 0
const gemini: Omit<Mode, 'name'> = {
  component: 'GeminiLiveCall',
  note: ASK_THREAD_CLAIM_NOTE,
  up: async () => {
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
  },
  user: text => hear(frame({ serverContent: { inputTranscription: { text } } }, 'live-1')),
  model: async text => {
    await hear(frame({ serverContent: { outputTranscription: { text } } }, 'live-1'))
    await hear(frame({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } }, 'live-1'))
  },
  call: (id, request) => hear(frame({ toolCall: { functionCalls: [{ id, name: 'ask_thread', args: { request } }] } }, 'live-1'))
}
const realtime = {
  user: async (text: string) => {
    await hear(frame({ type: 'input_audio_buffer.speech_started' }, 'live-1'))
    skew += 1000
    await hear(frame({ type: 'input_audio_buffer.speech_stopped' }, 'live-1'))
    await hear(frame({ type: 'conversation.item.input_audio_transcription.completed', item_id: `i-${++item}`, transcript: text }, 'live-1'))
  },
  model: async (text: string) => {
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'response.output_audio_transcript.delta', delta: text }, 'live-1'))
    await hear(frame({ type: 'response.output_audio_transcript.done', transcript: text }, 'live-1'))
    await hear(frame({ type: 'response.done' }, 'live-1'))
  }
}
export const gpt = (body: Record<string, unknown>) => {
  act(() => gptChannels[0]!.onmessage?.({ data: JSON.stringify(body) }))
  return settle()
}

export const MODES: Mode[] = [
  { name: 'Gemini', ...gemini },
  {
    name: 'Qwen',
    component: 'GeminiLiveCall',
    props: { provider: 'qwen' },
    note: ASK_THREAD_CLAIM_NOTE,
    up: async () => {
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ type: 'session.updated' }, 'live-1'))
    },
    user: realtime.user,
    model: async text => {
      const response = { id: `r-${++item}` }
      await hear(frame({ type: 'response.created', response }, 'live-1'))
      await hear(frame({ type: 'response.audio_transcript.delta', response_id: response.id, delta: text }, 'live-1'))
      await hear(frame({ type: 'response.done', response: { ...response, status: 'completed' } }, 'live-1'))
    },
    call: async (id, request) => {
      const response = { id: `r-${++item}` }
      await hear(frame({ type: 'response.created', response }, 'live-1'))
      await hear(frame({ type: 'response.output_item.added', response_id: response.id, item: { id: `item-${id}`, type: 'function_call', call_id: id, name: 'ask_thread' } }, 'live-1'))
      await hear(frame({ type: 'response.function_call_arguments.done', response_id: response.id, item_id: `item-${id}`, call_id: id, name: 'ask_thread', arguments: JSON.stringify({ request }) }, 'live-1'))
      await hear(frame({ type: 'response.done', response: { ...response, status: 'completed' } }, 'live-1'))
    }
  },
  {
    name: 'Grok',
    component: 'GrokLiveCall',
    note: ASK_THREAD_CLAIM_NOTE,
    up: async () => {
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ type: 'session.updated' }, 'live-1'))
    },
    ...realtime,
    call: (id, request) => hear(frame({ type: 'response.function_call_arguments.done', call_id: id, name: 'ask_thread', arguments: JSON.stringify({ request }) }, 'live-1'))
  },
  {
    name: "Local Live's fast model",
    component: 'LocalLiveCall',
    note: ASK_THREAD_CLAIM_NOTE,
    up: async () => {
      await hear({ type: 'open', id: 'live-1' })
      await bringUp('live-1')
      // The check's own response ends: what follows is the conversation.
      await hear(frame({ type: 'response.done' }, 'live-1'))
    },
    ...realtime,
    call: (id, request) => hear(frame({ type: 'conduit.tool.call', call_id: id, name: 'ask_thread', arguments: { request } }, 'live-1'))
  },
  {
    name: 'GPT-Live',
    component: 'GptLiveCall',
    note: DELEGATION_CLAIM_NOTE,
    up: async () => gpt({ type: 'session.started' }),
    user: text => gpt({ type: 'turn.done', turn: { role: 'user', transcript: text } }),
    model: text => gpt({ type: 'turn.done', turn: { role: 'assistant', transcript: text } }),
    call: (id, request) => gpt({ type: 'delegation.created', item: { type: 'delegation', target: 'client', id, content: [{ type: 'input_text', text: request }] } })
  }
]

/** Everything the model was given, as one text: GPT-Live's notes go in pieces. */
export const given = (mode: Mode) => {
  if (mode.component !== 'GptLiveCall') return sent.join('\n').replace(/\\"/g, '"')
  const pieces: string[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') for (const [key, each] of Object.entries(value)) key === 'text' && typeof each === 'string' ? pieces.push(each) : walk(each)
  }
  for (const text of gptChannels[0]!.sent) walk(JSON.parse(text))
  return pieces.join('')
}
