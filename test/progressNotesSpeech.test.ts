// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

// desktop#2227 follow-up: display progress notes are not automatic speech, while an explicit
// Read Last Reply still sees them (iOS #5109).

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

beforeEach(() => {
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
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id: string): Live => ({ type: 'message', id, data: JSON.stringify(body) })
const frames = () => sent.map(text => JSON.parse(text) as Record<string, unknown>)
const deltaText = () =>
  frames()
    .filter(each => each.type === 'conduit.turn.delta')
    .map(each => String(each.text ?? ''))
    .join('')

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

const note = (key: string, text: string, of: string) => ({ kind: 'assistant', key, text, commentaryOf: of, streaming: false })
const user = (key: string, text: string) => ({ kind: 'user', key, text })
const answer = (key: string, text: string, streaming = true) => ({ kind: 'assistant', key, text, streaming })

describe('Local Live automatic speech skips display progress notes (#2227)', () => {
  const mount = async (extra: Record<string, unknown> = {}) => {
    const said: string[] = []
    const path = '../src/renderer/src/components/LocalLiveCall.tsx'
    const { LocalLiveCall } = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    let props: Record<string, unknown> = {
      profile: 'default',
      chatId: 'c1',
      liveId: 's',
      items: [],
      onSay: (text: string) => void said.push(text),
      running: false,
      turnsDone: 0,
      lastReply: '',
      readableReply: '',
      lastFailure: null,
      onEnd: () => {},
      requestChatId: 'c1',
      ...extra
    }
    const draw = (next: Record<string, unknown>) => {
      props = { ...props, ...next }
      act(() => root.render(createElement(LocalLiveCall as never, props)))
    }
    draw({})
    for (let i = 0; i < 6; i++) await settle()
    return {
      root,
      said,
      redraw: async (next: Record<string, unknown>) => {
        draw(next)
        for (let i = 0; i < 6; i++) await settle()
      }
    }
  }

  it('does not stream a note before an answer or a trailing note, and still streams the answer', async () => {
    const call = await mount({ lastReply: '', readableReply: '' })
    try {
      await hear({ type: 'open', id: 'live-1' })
      await bringUp('live-1')
      await hear(frame({ type: 'conduit.turn', turn_id: 't-chat', text: 'Check the build' }, 'live-1'))
      expect(call.said).toEqual(['Check the build'])
      sent = []
      await call.redraw({
        running: true,
        turnsDone: 0,
        items: [user('u1', 'Check the build'), note('n1', 'Checking the build.', 'row-1')]
      })
      expect(deltaText()).toBe('')
      expect(deltaText()).not.toContain('Checking the build.')

      sent = []
      await call.redraw({
        items: [user('u1', 'Check the build'), note('n1', 'Checking the build.', 'row-1'), answer('a1', 'Done')]
      })
      expect(deltaText()).toContain('Done')
      expect(deltaText()).not.toContain('Checking the build.')

      sent = []
      await call.redraw({
        items: [
          user('u1', 'Check the build'),
          note('n1', 'Checking the build.', 'row-1'),
          answer('a1', 'Done now.'),
          note('n2', 'Still checking.', 'row-2')
        ]
      })
      expect(deltaText()).toContain('now.')
      expect(deltaText()).not.toContain('Checking')
      expect(deltaText()).not.toContain('Still checking.')
    } finally {
      act(() => call.root.unmount())
    }
  })

  it('does not fall back to a note as the spoken reply when the turn ends without an answer', async () => {
    const call = await mount({ lastReply: '', readableReply: 'Checking the path.' })
    try {
      await hear({ type: 'open', id: 'live-1' })
      await bringUp('live-1')
      await hear(frame({ type: 'conduit.turn', turn_id: 't-chat', text: 'Check the path' }, 'live-1'))
      sent = []
      await call.redraw({
        running: true,
        turnsDone: 0,
        items: [user('u1', 'Check the path'), note('n1', 'Checking the path.', 'row-1')]
      })
      await call.redraw({
        running: false,
        turnsDone: 1,
        lastReply: '',
        readableReply: 'Checking the path.',
        items: [user('u1', 'Check the path'), note('n1', 'Checking the path.', 'row-1')]
      })
      expect(deltaText()).toBe('')
      expect(deltaText()).not.toContain('Checking the path.')
    } finally {
      act(() => call.root.unmount())
    }
  })

  it('keeps an explicit read_last_reply reading the display note through readableReply', async () => {
    localStorage.setItem('conduit.localLiveAgent', 'true')
    const items = [user('u1', 'Check the path'), note('n1', 'Checking the path.', 'row-1')]
    const call = await mount({ items, lastReply: null, readableReply: 'Checking the path.' })
    try {
      await hear({ type: 'open', id: 'live-1' })
      await bringUp('live-1')
      sent = []
      await hear(frame({
        type: 'conduit.tool.call', call_id: 'c1', name: 'read_last_reply', arguments: '{}'
      }, 'live-1'))
      const result = frames().find(each => each.type === 'conduit.tool.result' && each.call_id === 'c1') as
        | { output?: string; speak?: boolean }
        | undefined
      expect(result).toBeDefined()
      expect(JSON.parse(result?.output ?? '{}')).toEqual({ reply: 'Checking the path.', status: 'ok' })
    } finally {
      act(() => call.root.unmount())
    }
  })
})

// desktop#2252 (leftover from #2243's reviews): the other live calls' explicit readback stays wired
// to the optional readableReply, not to lastReply, when the two differ.
describe('Explicit readback reads readableReply in GPT-Live, Gemini Live and Grok Live (#2252)', () => {
  const baseProps = {
    profile: 'default',
    chatId: 'c1',
    items: [],
    onSay: () => {},
    running: false,
    turnsDone: 0,
    lastReply: 'Old answer.',
    readableReply: 'Checking the path.',
    onEnd: () => {},
    requestChatId: 'c1'
  }

  const mount = async (file: string, component: string) => {
    const path = `../src/renderer/src/components/${file}`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(mod[component]! as never, baseProps)))
    for (let i = 0; i < 6; i++) await settle()
    return root
  }

  it('Gemini Live: read_last_reply returns readableReply, not lastReply', async () => {
    const root = await mount('GeminiLiveCall.tsx', 'GeminiLiveCall')
    try {
      expect(listener).not.toBeNull()
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ setupComplete: {} }, 'live-1'))
      sent = []
      await hear(frame({ toolCall: { functionCalls: [{ id: 'c1', name: 'read_last_reply', args: {} }] } }, 'live-1'))
      const tool = frames()
        .map(each => each.toolResponse as { functionResponses?: { id?: string; name?: string; response?: { status?: string; reply?: string } }[] } | undefined)
        .flatMap(toolResponse => toolResponse?.functionResponses ?? [])
        .find(response => response.id === 'c1')
      expect(tool?.name).toBe('read_last_reply')
      expect(tool?.response).toMatchObject({ status: 'ok', reply: 'Checking the path.' })
      expect(JSON.stringify(tool?.response)).not.toContain('Old answer.')
    } finally {
      act(() => root.unmount())
    }
  })

  it('Grok Live: read_last_reply returns readableReply, not lastReply', async () => {
    const root = await mount('GrokLiveCall.tsx', 'GrokLiveCall')
    try {
      expect(listener).not.toBeNull()
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ type: 'session.updated' }, 'live-1'))
      sent = []
      await hear(frame({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'read_last_reply', arguments: '{}' }, 'live-1'))
      const output = frames().find(each => each.type === 'conversation.item.create')?.item as
        | { call_id?: string; type?: string; output?: string }
        | undefined
      expect(output?.type).toBe('function_call_output')
      expect(output?.call_id).toBe('c1')
      const result = JSON.parse(output?.output ?? '{}') as { status?: string; reply?: string }
      expect(result).toEqual({ status: 'ok', reply: 'Checking the path.' })
      expect(output?.output).not.toContain('Old answer.')
    } finally {
      act(() => root.unmount())
    }
  })

  it('GPT-Live: the Read back: marker reads readableReply, not lastReply', async () => {
    const root = await mount('GptLiveCall', 'GptLiveCall')
    try {
      const channel = gptChannels[0]
      expect(channel).toBeDefined()
      const deliver = (message: Record<string, unknown>) =>
        act(() => channel!.onmessage?.({ data: JSON.stringify(message) }))
      deliver({ type: 'session.started' })
      deliver({ type: 'turn.done', turn: { role: 'user', transcript: 'read it back' } })
      deliver({
        type: 'delegation.created',
        item: { type: 'delegation', target: 'client', id: 'd1', content: [{ type: 'input_text', text: 'Read back:' }] }
      })
      for (let i = 0; i < 6; i++) await settle()
      const messages = channel!.sent
        .map(text => JSON.parse(text) as Record<string, unknown>)
        .filter(message => message.delegation_item_id === 'd1' || message.delegation_id === 'd1')
      const text = messages
        .map(message =>
          typeof message.content === 'string'
            ? message.content
            : ((message.content as { text?: string }[] | undefined)?.[0]?.text ?? '')
        )
        .join('\n')
      expect(text).toContain('<read_back>\nChecking the path.\n</read_back>')
      expect(text).toContain('word for word')
      expect(text).not.toContain('Old answer.')
    } finally {
      act(() => root.unmount())
    }
  })
})
