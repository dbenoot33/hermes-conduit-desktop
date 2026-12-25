// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { ASK_THREAD_CLAIM_NOTE, DELEGATION_CLAIM_NOTE } from '../src/renderer/src/state/liveWorkClaim'

// hermes-conduit issue 5324: a live voice said "I've created the note" and "Got it, I'll update it" over four turns
// and never called anything. Every call screen, fed what a provider sends, tells the voice that nothing ran.

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string) => {
      if (String(path).includes('/local-live/status')) return { ok: true, front_model: { configured: true, available: true } }
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        return { ok: true, auth: 'subscription', transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true }
      }
      return {}
    },
    httpCancel: () => {},
    rpc: async () => ({})
  },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async () => undefined
}))

type Live = { type: string; id: string; data?: string; code?: number; reason?: string }
let listener: ((event: Live) => void) | null = null
let sent: string[] = []
let opens = 0
interface GptChannel {
  readyState: string
  sent: string[]
  onmessage: ((event: { data: string }) => void) | null
  send(text: string): void
  addEventListener(): void
  close(): void
  [key: string]: unknown
}
const gptChannels: GptChannel[] = []

let skew = 0
const realNow = Date.now.bind(Date)

beforeEach(() => {
  skew = 0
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
  const track = { stop() {}, getSettings: () => ({}), label: 'mic', enabled: true }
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
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id: string): Live => ({ type: 'message', id, data: JSON.stringify(body) })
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

/** Time passes with nobody talking: long enough for the call's own quiet checks. */
const quietFor = async (ms: number) => {
  skew += ms
  await act(async () => void (await new Promise(resolve => setTimeout(resolve, 320))))
}

interface Mode {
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
const gpt = (body: Record<string, unknown>) => {
  act(() => gptChannels[0]!.onmessage?.({ data: JSON.stringify(body) }))
  return settle()
}

const MODES: Mode[] = [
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
const given = (mode: Mode) => {
  if (mode.component !== 'GptLiveCall') return sent.join('\n').replace(/\\"/g, '"')
  const pieces: string[] = []
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') for (const [key, each] of Object.entries(value)) key === 'text' && typeof each === 'string' ? pieces.push(each) : walk(each)
  }
  for (const text of gptChannels[0]!.sent) walk(JSON.parse(text))
  return pieces.join('')
}
const notes = (mode: Mode) => given(mode).split('nothing has run for what the user last asked').length - 1

describe.each(MODES)('$name saying it did work it never handed over', mode => {
  const start = async (onSay: (text: string) => void = () => {}) => {
    localStorage.setItem('conduit.localLiveAgent', 'true')
    const path = `../src/renderer/src/components/${mode.component}.tsx`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    const props = { profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay, running: false, turnsDone: 0, lastReply: '', readableReply: '', lastFailure: null, onEnd: () => {}, requestChatId: 'c1', ...mode.props }
    act(() => root.render(createElement(mod[mode.component]! as never, props)))
    for (let i = 0; i < 6; i++) await settle()
    await mode.up()
    return root
  }

  it('is told nothing ran, for the claim and again for the correction', async () => {
    const asked: string[] = []
    const root = await start(text => void asked.push(text))
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.model("I've created the Obsidian note.")
      expect(notes(mode)).toBe(0)
      await quietFor(10_000)
      expect(notes(mode)).toBe(1)
      expect(given(mode)).toContain(mode.note.slice(-60))
      await quietFor(20_000)
      expect(notes(mode)).toBe(1)
      await mode.user('Make it forty centimetres high.')
      await mode.model("Got it, I'll update it.")
      await quietFor(10_000)
      expect(notes(mode)).toBe(2)
      // Only the voice is told: Conduit sends nothing on a guess.
      expect(asked).toEqual([])
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it when the request was handed over', async () => {
    const asked: string[] = []
    const root = await start(text => void asked.push(text))
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.call('call-1', 'Create an Obsidian note for the project with the dimensions.')
      for (let i = 0; i < 6; i++) await settle()
      await mode.model("Got it, I'll create it.")
      await quietFor(10_000)
      expect(asked).toHaveLength(1)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })

  it('is told of a correction said right after the request went', async () => {
    const root = await start()
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.call('call-1', 'Create an Obsidian note for the project with the dimensions.')
      await mode.model('On it.')
      await mode.user('Make it forty centimetres high.')
      await mode.model("Got it, I'll update it. Anything else?")
      await quietFor(10_000)
      expect(notes(mode)).toBe(1)
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it once the user called the request off', async () => {
    const root = await start()
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.model("Got it, I'll create it.")
      await mode.user('Never mind.')
      await quietFor(10_000)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it for ordinary talk', async () => {
    const root = await start()
    try {
      await mode.user('How tall is the Eiffel Tower?')
      await mode.model('About three hundred and thirty metres.')
      await mode.user('Tell me a joke.')
      await mode.model("Why did the scarecrow win a prize? He was outstanding in his field.")
      await quietFor(10_000)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })
})

describe('the instructions of the modes that acknowledge first', () => {
  it('say that only a call starts work, once, beside the other modes\' own wording', async () => {
    const { instructions } = await import('../src/renderer/src/state/geminiLive')
    const { instructions: grok } = await import('../src/renderer/src/state/grokLive')
    const { WORK_CLAIMS_RULE } = await import('../src/renderer/src/state/liveCall')
    expect(instructions({}).split(WORK_CLAIMS_RULE)).toHaveLength(2)
    expect(WORK_CLAIMS_RULE).toContain("Never say anything was started, created, changed, saved, sent or done unless a tool's result")
    const other = grok({ now: new Date(0), timeZone: 'UTC' } as never)
    expect(other).not.toContain(WORK_CLAIMS_RULE)
    expect(other).toContain("unless a tool's result said so")
  })
})

describe('a reply the user cut into, and what else reaches the voice meanwhile', () => {
  const mount = async (component: string, extra: Record<string, unknown> = {}) => {
    const path = `../src/renderer/src/components/${component}.tsx`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    let props: Record<string, unknown> = { profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', readableReply: '', lastFailure: null, onEnd: () => {}, requestChatId: 'c1', ...extra }
    const draw = (next: Record<string, unknown> = {}) => {
      props = { ...props, ...next }
      act(() => root.render(createElement(mod[component]! as never, props)))
    }
    draw()
    for (let i = 0; i < 6; i++) await settle()
    return { root, draw }
  }
  const mode = (name: string) => MODES.find(each => each.name === name)!

  it('Gemini: a claim the user talked over still counts', async () => {
    const { root } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    await gemini.user('Create a note with the dimensions.')
    await hear(frame({ serverContent: { outputTranscription: { text: "I've created the note. It has the" } } }, 'live-1'))
    await hear(frame({ serverContent: { interrupted: true } }, 'live-1'))
    await hear(frame({ serverContent: { turnComplete: true } }, 'live-1'))
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it('Grok: a claim the user talked over still counts', async () => {
    const { root } = await mount('GrokLiveCall')
    const grok = mode('Grok')
    await grok.up()
    await grok.user('Create a note with the dimensions.')
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'response.output_audio_transcript.delta', delta: "I've created the note. It has the" }, 'live-1'))
    await hear(frame({ type: 'input_audio_buffer.speech_started' }, 'live-1'))
    await hear(frame({ type: 'response.done' }, 'live-1'))
    await hear(frame({ type: 'input_audio_buffer.speech_stopped' }, 'live-1'))
    await quietFor(10_000)
    expect(notes(grok)).toBe(1)
    act(() => root.unmount())
  })

  it("Gemini: a picture shown meanwhile doesn't lose the claim", async () => {
    const { root, draw } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    await gemini.user('Create a note with the dimensions.')
    await gemini.model("I've created the note.")
    draw({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await quietFor(3000)
    expect(given(gemini)).toContain('picture')
    expect(notes(gemini)).toBe(0)
    await gemini.model('I see it.')
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it('Gemini: a picture nobody answered hides no later claim', async () => {
    const { root, draw } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    draw({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await quietFor(3000)
    expect(given(gemini)).toContain('picture')
    await gemini.user('Create a note with the dimensions.')
    await gemini.model("I've created the note.")
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it("GPT-Live: a chat lookup isn't the work, and a note the peer refused goes again", async () => {
    const { root } = await mount('GptLiveCall')
    const live = mode('GPT-Live')
    await live.up()
    await live.user('Create a note with the dimensions.')
    await live.model("I've created the note.")
    await gpt({ type: 'delegation.created', item: { type: 'delegation', target: 'client', id: 'd1', content: [{ type: 'input_text', text: 'Find chat: the dimensions' }] } })
    const channel = gptChannels[0]!
    const send = channel.send
    let refused = 0
    channel.send = text => {
      if (!text.includes('nothing has run')) return send(text)
      refused += 1
      throw new Error('closed')
    }
    await quietFor(20_000)
    expect(refused).toBe(1)
    channel.send = send
    await quietFor(10_000)
    expect(notes(live)).toBe(1)
    act(() => root.unmount())
  })
})
