// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

// Issue 3874, desktop#1230: Gemini and Qwen Live keep the words said while the call reconnects, as GPT-Live's
// component test covers for GPT-Live. The gap itself is tested in callGap.test.ts; this is the component's wiring.

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({}), httpCancel: () => {} },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async () => undefined
}))

// Hermes' transcription: `holds` makes that many next transcriptions wait, so a drop can land while one is still on
// its way back; `answers` gives each a different answer, in order.
let holds = 0
let answers: string[] = []
let release: ((text: string) => void) | null = null
const transcribed: string[] = []
vi.mock('../src/renderer/src/state/voice', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: async (_audio: string, mime: string) => {
    transcribed.push(mime)
    const answer = answers.shift() ?? 'take the next exit'
    if (holds <= 0) return answer
    holds -= 1
    return new Promise<string>(resolve => {
      release = resolve
    })
  }
}))

type Live = { type: string; id: string; data?: string; code?: number; reason?: string }
let listener: ((event: Live) => void) | null = null
let sent: { id: string; frame: string }[] = []
let tones = 0
let opens = 0

beforeEach(() => {
  listener = null
  sent = []
  tones = 0
  opens = 0
  holds = 0
  release = null
  transcribed.length = 0
  localStorage.clear()
  const track = { stop() {}, getSettings: () => ({}), label: 'mic', enabled: true }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) }
  class Context {
    sampleRate = 16000
    currentTime = 0
    destination = {}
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
      tones += 1
      return { frequency: {}, connect: () => ({ connect() {} }), start() {}, stop() {} }
    }
    createGain() {
      return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} } }
    }
    close() {
      return Promise.resolve()
    }
  }
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = Context
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async () => {
      const id = `live-${++opens}`
      return { ok: true, id, model: 'models/gemini-4-live' }
    },
    liveOpenMinted: async () => {
      const id = `live-${++opens}`
      return { ok: true, id, model: 'models/gemini-4-live' }
    },
    liveClose: () => {},
    liveSend: (id: string, frame: string) => void sent.push({ id, frame }),
    onLive: (heard: (event: Live) => void) => {
      listener = heard
      return () => {}
    },
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} }),
    httpCancel: () => {},
    browser: { voice: async () => ({ success: false, error: 'This chat has no browser beside it.' }) }
  }
})

afterEach(() => vi.useRealTimers())

const baseProps = { profile: 'default', chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, requestChatId: 'c1' }

const mount = async (provider: 'gemini' | 'qwen' = 'gemini') => {
  const path = '../src/renderer/src/components/GeminiLiveCall.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
  const root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(mod.GeminiLiveCall as never, { ...baseProps, provider })))
  for (let i = 0; i < 6; i++) await settle()
  return { root }
}

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id = 'live-1'): Live => ({ type: 'message', id, data: JSON.stringify(body) })
/** The frames this connection was sent, as text. */
const sentTo = (id: string) => sent.filter(each => each.id === id).map(each => each.frame).join('\n')

class FakeMediaRecorder {
  static made = 0
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  private listeners: (() => void)[] = []
  constructor() {
    FakeMediaRecorder.made += 1
  }
  start() {
    this.state = 'recording'
  }
  pause() {
    this.state = 'paused'
  }
  resume() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['speech']) })
    this.listeners.forEach(listener => listener())
  }
  addEventListener(_type: string, listener: () => void) {
    this.listeners.push(listener)
  }
}

const withRecorder = async (run: () => Promise<void>) => {
  ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
  FakeMediaRecorder.made = 0
  try {
    await run()
  } finally {
    delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
  }
}

describe('a Gemini Live call that drops (desktop#1230)', () => {
  it('records the microphone while it reconnects, plays one cue, and gives the new session those words', async () => {
    await withRecorder(async () => {
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ setupComplete: {} }, 'live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      expect(FakeMediaRecorder.made).toBe(1)
      // One cue per drop: two notes.
      expect(tones).toBe(2)
      await hear({ type: 'open', id: 'live-2' })
      await hear(frame({ setupComplete: {} }, 'live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      const back = sentTo('live-2')
      expect(back).toContain('While the connection was down')
      expect(back).toContain('take the next exit')
      act(() => root.unmount())
    })
  })

  it('carries the words over a second drop and sends them with the next connection', async () => {
    await withRecorder(async () => {
      holds = 1
      answers = ['take the next exit', 'then left']
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ setupComplete: {} }, 'live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      // The new connection is ready: Hermes starts transcribing, and the call drops again before the words come back.
      await hear(frame({ setupComplete: {} }, 'live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      expect(sentTo('live-3')).toBe('')
      await hear({ type: 'open', id: 'live-3' })
      await hear(frame({ setupComplete: {} }, 'live-3'))
      expect(transcribed).toEqual(['audio/webm', 'audio/webm'])
      const back = sentTo('live-3')
      expect(back).toContain('While the connection was down')
      expect(back).toContain('take the next exit then left')
      act(() => root.unmount())
    })
  })
})

describe('a Qwen Live call that drops (desktop#1230)', () => {
  it('records the microphone while it reconnects and gives the new session those words', async () => {
    await withRecorder(async () => {
      const { root } = await mount('qwen')
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ type: 'session.updated' }, 'live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      expect(FakeMediaRecorder.made).toBe(1)
      expect(tones).toBe(2)
      await hear({ type: 'open', id: 'live-2' })
      await hear(frame({ type: 'session.updated' }, 'live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      const back = sentTo('live-2')
      expect(back).toContain('conversation.item.create')
      expect(back).toContain('While the connection was down')
      expect(back).toContain('take the next exit')
      act(() => root.unmount())
    })
  })
})

describe("a Qwen Live call Qwen ends as idle (hermes-conduit#4307)", () => {
  it('closes that socket and opens a new session instead of failing', async () => {
    await withRecorder(async () => {
      const closed: string[] = []
      const conduit = (window as unknown as { conduit: { liveClose: (id: string) => void } }).conduit
      const before = conduit.liveClose
      conduit.liveClose = id => void closed.push(id)
      try {
        const { root } = await mount('qwen')
        await hear({ type: 'open', id: 'live-1' })
        await hear(frame({ type: 'session.updated' }, 'live-1'))
        await hear(
          frame({ type: 'error', error: { type: 'invalid_request_error', code: 'response_idle_timeout', message: 'Your session was closed because no response was generated for 300 seconds.' } }, 'live-1')
        )
        expect(closed).toContain('live-1')
        // The new connection is set up as any reconnect's.
        await hear({ type: 'open', id: 'live-2' })
        expect(sentTo('live-2')).toContain('session.update')
        // The old socket's close, landing late, opens nothing more.
        await hear({ type: 'close', id: 'live-1', code: 1007, reason: '' })
        await hear(frame({ type: 'session.updated' }, 'live-2'))
        expect(sentTo('live-3')).toBe('')
        act(() => root.unmount())
      } finally {
        conduit.liveClose = before
      }
    })
  })
})

describe('a Qwen Live call on a Bailian Token Plan (hermes-conduit#4715)', () => {
  it('tells the model of a shown picture, unseen, and sends no image', async () => {
    const conduit = (window as unknown as { conduit: { liveOpenMinted: unknown } }).conduit
    conduit.liveOpenMinted = async () => ({ ok: true, id: `live-${++opens}`, model: 'qwen-audio-3.0-realtime-plus', voice: 'longanqian', tokenPlan: true })
    const path = '../src/renderer/src/components/GeminiLiveCall.tsx'
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    const show = (props: Record<string, unknown>) => act(() => root.render(createElement(mod.GeminiLiveCall as never, { ...baseProps, provider: 'qwen', ...props })))
    show({})
    for (let i = 0; i < 6; i++) await settle()
    await hear({ type: 'open', id: 'live-1' })
    expect(sentTo('live-1')).toContain('"voice":"longanqian"')
    await hear(frame({ type: 'session.updated' }, 'live-1'))
    show({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: 'abc' } })
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 450))
    })
    const out = sentTo('live-1')
    expect(out).toContain("You can't see it")
    expect(out).not.toContain('input_image_buffer.append')
    act(() => root.unmount())
  })
})
