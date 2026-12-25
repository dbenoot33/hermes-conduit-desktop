// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

const rpcCalls: [string, Record<string, unknown>][] = []
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string) => {
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        return { ok: true, auth: 'subscription', transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true }
      }
      return {}
    },
    rpc: async (method: string, params: Record<string, unknown>) => {
      rpcCalls.push([method, params])
      return {}
    },
    httpCancel: () => {}
  },
  keptGateway: () => ({ http: async () => ({}), rpc: async () => ({}) }),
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
type Live = { type: string; id: string; data?: string; code?: number; reason?: string }
let listener: ((event: Live) => void) | null = null
let liveSent: { id: string; frame: string }[] = []
let opens = 0

beforeEach(() => {
  peers.length = 0
  channels.length = 0
  rpcCalls.length = 0
  listener = null
  liveSent = []
  opens = 0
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
    createScriptProcessor() {
      return { connect() {}, disconnect() {}, bufferSize: 1024 }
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
    liveSend: (id: string, frame: string) => liveSent.push({ id, frame }),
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

const deliver = (channel: Channel, message: Record<string, unknown>) => act(() => channel.onmessage?.({ data: JSON.stringify(message) }))
const delegate = (channel: Channel, id: string, text: string) =>
  deliver(channel, {
    type: 'delegation.created',
    item: { type: 'delegation', target: 'client', id, content: [{ type: 'input_text', text }] }
  })
const appends = (channel: Channel, id: string) =>
  channel.sent
    .map(text => JSON.parse(text) as Record<string, unknown>)
    .filter(m => m.delegation_item_id === id || m.delegation_id === id)
    .map(m => (typeof m.content === 'string' ? m.content : ((m.content as { text?: string }[] | undefined)?.[0]?.text ?? '')))

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id = 'live-1'): Live => ({ type: 'message', id, data: JSON.stringify(body) })
const sentTo = (id: string) => liveSent.filter(each => each.id === id).map(each => each.frame).join('\n')

describe('a live mode on a workstream call routes requests through the workstream handler', () => {
  it('GPT-Live delegations answer from the workstream result, with no chat turn or job (accepted, refused, unknown)', async () => {
    const path = '../src/renderer/src/components/GptLiveCall'
    const mod = (await import(/* @vite-ignore */ path)) as { GptLiveCall: unknown }
    const results = [
      { message: 'Sent to this workstream.', passedOn: true, text: 'Please start the work on W3' },
      { message: "Hermes couldn't pass that to this workstream just now.", passedOn: false, text: 'Please start the work on W3' },
      { message: 'Hermes didn’t answer whether this workstream got that.', passedOn: true, text: 'Please start the work on W3' },
      { message: 'Sent to this workstream.', passedOn: true, text: 'Please do that in the background' }
    ]
    for (const result of results) {
      channels.length = 0
      rpcCalls.length = 0
      const calls: string[] = []
      const onSay = vi.fn()
      const root = createRoot(document.createElement('div'))
      act(() =>
        root.render(
          createElement(mod.GptLiveCall as never, {
            profile: 'default',
            chatId: 'c1',
            items: [],
            onSay,
            running: false,
            turnsDone: 0,
            lastReply: '',
            onEnd: () => {},
            sendToCallWorkstream: async (request: string) => {
              calls.push(request)
              return result
            }
          })
        )
      )
      for (let i = 0; i < 6; i++) await settle()
      deliver(channels[0]!, { type: 'session.started' })
      deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: result.text } })
      delegate(channels[0]!, 'd1', result.text)
      for (let i = 0; i < 8; i++) await settle()
      delegate(channels[0]!, 'd1', result.text)
      delegate(channels[0]!, 'd2', `Rephrased: ${result.text}`)
      await settle()
      expect(calls).toHaveLength(1)
      expect(calls.join(' ')).toContain(result.text.includes('background') ? 'background' : 'start the work on W3')
      expect(appends(channels[0]!, 'd1').join(' ')).toContain(result.message)
      expect(rpcCalls.filter(call => call[0] === 'session.create' || call[0] === 'prompt.submit')).toEqual([])
      expect(onSay).not.toHaveBeenCalled()
      act(() => root.unmount())
    }
  })

  it('Gemini ask_thread answers from the workstream result, with no chat turn or job (accepted, refused, unknown)', async () => {
    const path = '../src/renderer/src/components/GeminiLiveCall.tsx'
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const results = [
      { message: 'Sent to this workstream.', passedOn: true, status: 'workstream' },
      { message: "Hermes couldn't pass that to this workstream just now.", passedOn: false, status: 'not_sent' },
      { message: 'Hermes didn’t answer whether this workstream got that.', passedOn: true, status: 'workstream' }
    ]
    vi.useFakeTimers()
    for (const result of results) {
      liveSent = []
      opens = 0
      const calls: string[] = []
      const onSay = vi.fn()
      const root = createRoot(document.createElement('div'))
      act(() =>
        root.render(
          createElement(mod.GeminiLiveCall as never, {
            profile: 'default',
            chatId: 'c1',
            items: [],
            onSay,
            running: false,
            turnsDone: 0,
            lastReply: '',
            onEnd: () => {},
            requestChatId: 'c1',
            provider: 'gemini',
            sendToCallWorkstream: async (request: string) => {
              calls.push(request)
              return result
            }
          })
        )
      )
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-1' })
      await hear(frame({ setupComplete: {} }, 'live-1'))
      await hear(frame({ toolCall: { functionCalls: [{ id: 'call1', name: 'ask_thread', args: { request: 'start the work on W3' } }] } }, 'live-1'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_300)
      })
      for (let i = 0; i < 6; i++) await settle()
      expect(calls.join(' ')).toContain('start the work on W3')
      const sent = sentTo('live-1')
      expect(sent).toContain(result.status)
      expect(sent).toContain(result.message)
      expect(onSay).not.toHaveBeenCalled()
      act(() => root.unmount())
    }
  })
})

describe('Local Live on a workstream or Bot Chat call', () => {
  it('routes a non-agent request while the chat is busy, speaks the outcome, and does not mark non-agent reports spoken', async () => {
    const path = '../src/renderer/src/components/LocalLiveCall.tsx'
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const calls: string[] = []
    const onSay = vi.fn()
    const onReportSpoken = vi.fn()
    const frames: string[] = []
    ;(window as unknown as { conduit: Record<string, unknown> }).conduit.liveSend = (_id: string, frame: string) => frames.push(frame)
    const root = createRoot(document.createElement('div'))
    act(() =>
      root.render(
        createElement(mod.LocalLiveCall as never, {
          profile: 'default',
          chatId: 'c1',
          items: [],
          onSay,
          running: true,
          turnsDone: 0,
          lastReply: '',
          onEnd: () => {},
          requests: [],
          reports: [{ id: 'r1', text: 'W3 finished.' }],
          onReportSpoken,
          sendToCallWorkstream: async (request: string) => {
            calls.push(request)
            return { message: 'Sent to this workstream.', passedOn: true }
          }
        })
      )
    )
    for (let i = 0; i < 6; i++) await settle()
    expect(onReportSpoken).not.toHaveBeenCalled()
    await act(async () => {
      listener?.({
        id: 'live-1',
        type: 'message',
        data: JSON.stringify({ type: 'conduit.turn', turn_id: 't1', text: 'start W3' })
      })
    })
    for (let i = 0; i < 6; i++) await settle()
    expect(calls).toContain('start W3')
    expect(onSay).not.toHaveBeenCalled()
    expect(frames.join('')).toContain('Sent to this workstream')
    expect(onReportSpoken).not.toHaveBeenCalled()
    act(() => root.unmount())
  })
})
