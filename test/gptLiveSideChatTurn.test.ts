// @vitest-environment happy-dom
import { modelWords } from '../src/renderer/src/state/requestWords'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { NO_REPLY } from '../src/renderer/src/state/gptLive'

// Issue 1501: a request sent while the side chat is still being decided took the home chat's turn count, and the
// side chat's own count (0) then read as a finished turn: the reply was dropped and the model was told there was none.

const bodies: Record<string, unknown>[] = []
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string, body?: Record<string, unknown>) => {
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        bodies.push(body ?? {})
        return { ok: true, auth: 'subscription', transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true }
      }
      return {}
    }
  },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))

vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async () => undefined
}))

interface Channel {
  readyState: string
  sent: string[]
  onmessage: ((event: { data: string }) => void) | null
}
interface Peer {
  connectionState: string
  onconnectionstatechange: (() => void) | null
  closed: boolean
}
const peers: Peer[] = []
const channels: Channel[] = []

beforeEach(() => {
  bodies.length = 0
  peers.length = 0
  channels.length = 0
  localStorage.clear()
  const track = { stop() {}, getSettings: () => ({}), label: 'mic', enabled: true }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
    getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] })
  }
  class Context {
    sampleRate = 16000
    currentTime = 0
    destination = {}
    createMediaStreamSource() {
      return { connect() {} }
    }
    createAnalyser() {
      return { connect() {}, disconnect() {}, getByteTimeDomainData() {}, getFloatTimeDomainData: (out: Float32Array) => out.fill(0.3), fftSize: 256 }
    }
    createOscillator() {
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
  class FakePeer implements Peer {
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
      const channel: Channel & Record<string, unknown> = {
        readyState: 'open',
        sent: [],
        onmessage: null,
        addEventListener() {},
        close() {},
        send(text: string) {
          channel.sent.push(text)
        }
      }
      channels.push(channel)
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
  ;(window as unknown as { conduit: unknown }).conduit = { onEvent: () => () => {}, httpOutcome: async () => ({ ok: true, result: {} }) }
})

afterEach(() => vi.useRealTimers())

const deliver = (channel: Channel, message: Record<string, unknown>) => act(() => channel.onmessage?.({ data: JSON.stringify(message) }))
const said = (channel: Channel) => channel.sent.map(text => JSON.stringify(JSON.parse(text)))

type Props = {
  profile: string
  chatId: string
  items: unknown[]
  onSay: (text: string) => void
  running: boolean
  turnsDone: number
  lastReply: string | null
  onEnd: () => void
  requestChatId: string | null
  sideChatId?: string | null
}

async function startCall(over: Partial<Props> = {}) {
  const path = '../src/renderer/src/components/GptLiveCall'
  const mod = (await import(/* @vite-ignore */ path)) as { GptLiveCall: unknown }
  const root = createRoot(document.createElement('div'))
  const current: Props = { profile: 'default', chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, requestChatId: 'c1', ...over }
  const draw = (next: Partial<Props> = {}) => {
    Object.assign(current, next)
    act(() => root.render(createElement(mod.GptLiveCall as never, { ...current })))
  }
  draw()
  for (let i = 0; i < 6; i++) await settle()
  return { root, draw }
}

describe('a request sent while the side chat is being decided (issue 1501)', () => {
  it('does not turn a changed conversation or fresh delegation IDs into new requests after completion', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    const { root, draw } = await startCall({ onSay: text => asked.push(text) })
    const channel = channels[0]!
    const request = 'Which format is better? And how long is the route?'
    const user = () => deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: request } })
    const send = (id: string) => deliver(channel, {
      type: 'delegation.created', item: { type: 'delegation', target: 'client', id, content: [{ type: 'input_text', text: 'Find the route time.' }] }
    })
    deliver(channel, { type: 'session.started' })
    user()
    send('one')
    await settle()
    draw({ running: true })
    draw({ running: false, turnsDone: 1, lastReply: 'Use PDF. The route takes 43 minutes.' })
    for (const [id, delay] of [['two', 12000], ['three', 19000]] as const) {
      act(() => { vi.advanceTimersByTime(delay) })
      deliver(channel, { type: 'turn.done', turn: { role: 'assistant', transcript: id === 'two' ? 'Use PDF. The route takes 43 minutes.' : 'Is there anything else?' } })
      send(id)
      await settle()
    }
    expect(asked).toEqual([request])
    user()
    send('four')
    await settle()
    expect(asked).toHaveLength(2)
    // What the voice said meanwhile comes along for context.
    expect(modelWords(asked[1]!)).toBe(request)
    expect(asked[1]).toContain('Assistant: Is there anything else?')
    act(() => root.unmount())
  })

  it('is matched against the side chat it went into, and tells its reply', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    // The home chat had five finished turns while the side chat was still being decided: the call sees its count.
    const { root, draw } = await startCall({ requestChatId: null, turnsDone: 5, onSay: text => asked.push(text) })
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Book a table for two.' } })
    deliver(channels[0]!, {
      type: 'delegation.created',
      item: { type: 'delegation', target: 'client', id: 'd1', content: [{ type: 'input_text', text: 'Book a table for two.' }] }
    })
    for (let i = 0; i < 6; i++) await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Book a table for two.')

    // The side chat is decided as ChatCall draws it: one commit with the side chat on and its id still to come, so the
    // call hears the side chat's own count (0) while requestChatId is still null. The request keeps waiting.
    draw({ requestChatId: null, sideChatId: null, turnsDone: 0 })
    for (let i = 0; i < 6; i++) await settle()
    expect(said(channels[0]!).join('\n')).not.toContain(NO_REPLY)

    // The request's own send resolves, and the side chat's id lands.
    draw({ requestChatId: 'side-1', sideChatId: 'side-1', turnsDone: 0 })
    for (let i = 0; i < 6; i++) await settle()
    expect(said(channels[0]!).join('\n')).not.toContain(NO_REPLY)

    // The request's own turn in the side chat: it runs, then finishes as the side chat's first turn, with a reply.
    draw({ requestChatId: 'side-1', sideChatId: 'side-1', running: true, turnsDone: 0 })
    for (let i = 0; i < 6; i++) await settle()
    draw({ requestChatId: 'side-1', sideChatId: 'side-1', running: false, turnsDone: 1, lastReply: 'Booked for eight, a table for two.' })
    for (let i = 0; i < 6; i++) await settle()

    act(() => { vi.advanceTimersByTime(2500) })
    const sent = said(channels[0]!).join('\n')
    // The reply's text, whole across the 500-byte pieces it went in.
    const told = channels[0]!.sent.map(text => (JSON.parse(text) as { content?: { text?: string }[] }).content?.[0]?.text ?? '').join('')
    expect(told).toContain('Booked for eight, a table for two.')
    expect(sent).not.toContain(NO_REPLY)
    act(() => root.unmount())
  })
})
