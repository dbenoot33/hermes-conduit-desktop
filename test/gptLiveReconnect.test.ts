// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallResume } from '../src/renderer/src/state/voiceSave'
import { gptLiveMemory } from '../src/renderer/src/state/gptLiveMemory'
import { settle } from './hookHarness'
import { NOTHING_TO_SEND, REJOIN_NOTE } from '../src/renderer/src/state/gptLive'
import { LeaveTaking } from '../src/renderer/src/state/endCall'

// Issue 3874: a GPT-Live call whose connection drops opens a new session for the same call, with the call so far.

const lookup = vi.fn(async (_path: string, _body: Record<string, unknown>, _timeout?: number, _signal?: AbortSignal, _host?: string): Promise<unknown> => ({ ok: true, available: true, results: 'Reference only.' }))
const bodies: Record<string, unknown>[] = []
let refuse = false
let answerNo = false
let gaEvents = false
let onOffer: (() => void) | undefined
let beforeDispatch: (() => void) | undefined
let briefingRestOf: ((briefing: string) => string) | undefined
const chatReads: string[] = []
vi.mock('../src/renderer/src/gateway', async original => ({
  ...(await original<typeof import('../src/renderer/src/gateway')>()),
  gateway: {
    http: async (method: string, path: string, body?: Record<string, unknown>, timeout?: number, signal?: AbortSignal, host?: string) => {
      if (path.includes('/gpt-live/session')) beforeDispatch?.()
      if (typeof body === 'function') body = (body as () => Record<string, unknown>)()
      if (path.includes('/memory/context')) return { ok: true, available: true, context: 'Startup reference', recall: true, voice_recall_timeout_ms: 1900 }
      if (path.includes('/memory/recall')) return lookup(path, body!, timeout, signal, host)
      if (path.startsWith('/api/sessions/search?')) return { results: [{ session_id: 'gpu', title: 'GPU' }] }
      if (path.startsWith('/api/sessions/gpu/messages?')) chatReads.push(path)
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        bodies.push(body ?? {})
        onOffer?.()
        if (refuse) throw new Error('No network.')
        if (answerNo) return { ok: false, detail: 'GPT-Live is off on this host.' }
        const rest = briefingRestOf && typeof body?.briefing === 'string' ? briefingRestOf(body.briefing) : undefined
        return { ok: true, auth: 'subscription', ...(gaEvents ? { events: 'ga' } : {}), transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true, ...(rest ? { briefing_rest: rest } : {}) }
      }
      return {}
    }
  },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))

const transcribed: string[] = []
// `holds` makes that many next transcriptions wait, so a drop's words can come back after a turn the new session
// already heard.
let holds = 0
let release: ((text: string) => void) | null = null
let tones = 0
vi.mock('../src/renderer/src/state/voice', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: async (_audio: string, mime: string) => {
    transcribed.push(mime)
    if (holds <= 0) return 'take the next exit'
    holds -= 1
    return new Promise<string>(resolve => {
      release = resolve
    })
  }
}))

// The call's saved turns, in the order the save gets them.
let savedTurns: { role: string; text: string }[] = []
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async (_profile: unknown, _call: unknown, _kind: unknown, turns: { role: string; text: string }[]) => {
    savedTurns = turns.map(turn => ({ role: turn.role, text: turn.text }))
  }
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
  lookup.mockClear()
  onOffer = undefined
  beforeDispatch = undefined
  briefingRestOf = undefined
  bodies.length = 0
  peers.length = 0
  channels.length = 0
  refuse = false
  answerNo = false
  gaEvents = false
  transcribed.length = 0
  tones = 0
  holds = 0
  release = null
  savedTurns = []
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
const fail = (peer: Peer) =>
  act(() => {
    peer.connectionState = 'failed'
    peer.onconnectionstatechange?.()
  })
// The first reconnect runs on a zero-delay timer, not a microtask. Wait
// for the next session before delivering speech or checking its refusal.
const nextSession = async () => {
  await act(async () => { await vi.waitFor(() => expect(bodies).toHaveLength(2), { interval: 5 }) })
}
const said = (channel: Channel) => channel.sent.map(text => JSON.stringify(JSON.parse(text)))

const GptLiveCallRef: { current: unknown } = { current: null }

let endedByHand = 0
async function startCall(onSay: (text: string) => void = () => {}, dashboard = '', profile = 'default', resume?: CallResume) {
  const path = '../src/renderer/src/components/GptLiveCall'
  const mod = (await import(/* @vite-ignore */ path)) as { GptLiveCall: unknown }
  const host = document.createElement('div')
  const root = createRoot(host)
  const props = { resume, host: dashboard, memoryGrant: gptLiveMemory(dashboard, profile).capture(), profile, chatId: 'c1', items: [], onSay, running: false, turnsDone: 0, lastReply: '', onEnd: () => void (endedByHand += 1) }
  GptLiveCallRef.current = mod.GptLiveCall
  act(() => root.render(createElement(mod.GptLiveCall as never, props)))
  for (let i = 0; i < 6; i++) await settle()
  return { host, root, props }
}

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

describe('a GPT-Live call that drops (issue 3874)', () => {
  it('takes the words said while it reconnected as the request, with GA events too', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    gaEvents = true
    const asked: string[] = []
    try {
      const { root } = await startCall(text => asked.push(text))
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      // GA delegations carry no text: the request is the user's own words, here the ones said meanwhile.
      deliver(channels[1]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
      for (let i = 0; i < 6; i++) await settle()
      expect(said(channels[1]!).join('\n')).not.toContain(JSON.stringify(NOTHING_TO_SEND).slice(1, 40))
      expect(asked.join('\n')).toContain('take the next exit')
      act(() => root.unmount())
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('ends the call on a goodbye said while it reconnected, with no word that it is back', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    holds = 1
    const asked: string[] = []
    try {
      const { root } = await startCall(text => asked.push(text))
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      release!('Hang up.')
      for (let i = 0; i < 6; i++) await settle()
      expect(said(channels[1]!).join('\n')).not.toContain('While the connection was down')
      await act(async () => { await vi.waitFor(() => expect(peers[1]!.closed).toBe(true), { timeout: 3000, interval: 50 }) })
      expect(savedTurns).toEqual([{ role: 'user', text: 'Hang up.' }])
      expect(asked).toEqual([])
      act(() => root.unmount())
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('answers a request from the first of two drops, then ends the call on the goodbye in the second', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    holds = 1
    try {
      const { root } = await startCall()
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      const first = release!
      fail(peers[1]!)
      await nextSession()
      first('Book a table.')
      for (let i = 0; i < 6; i++) await settle()
      holds = 1
      deliver(channels[2]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      release!('Goodbye.')
      for (let i = 0; i < 6; i++) await settle()
      expect(said(channels[2]!).join('\n')).toContain('Book a table.')
      expect(peers[2]!.closed).toBe(false)
      Object.assign(LeaveTaking, { QUIET_MS: 60_000 })
      deliver(channels[2]!, { type: 'turn.done', turn: { role: 'assistant', transcript: 'Sure.' } })
      await act(async () => void (await new Promise(resolve => setTimeout(resolve, 2400))))
      expect(peers[2]!.closed).toBe(false)
      Object.assign(LeaveTaking, { QUIET_MS: 60 })
      deliver(channels[2]!, { type: 'turn.done', turn: { role: 'assistant', transcript: 'Booked. Bye!' } })
      await act(async () => { await vi.waitFor(() => expect(peers[2]!.closed).toBe(true), { timeout: 6000, interval: 50 }) })
      act(() => root.unmount())
    } finally {
      Object.assign(LeaveTaking, { QUIET_MS: 3000 })
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  }, 15_000)

  it('records the microphone while it reconnects and gives the new session those words', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    FakeMediaRecorder.made = 0
    try {
      const { host, root } = await startCall()
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      expect(FakeMediaRecorder.made).toBe(1)
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      expect(transcribed).toEqual(['audio/webm'])
      const sent = said(channels[1]!).join('\n')
      expect(sent).toContain('While the connection was down')
      expect(sent).toContain('take the next exit')
      expect(host.textContent).toContain('take the next exit')
      act(() => root.unmount())
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('opens a new session with the call so far, says it is back, and never greets again', async () => {
    const { host, root } = await startCall()
    expect(bodies).toHaveLength(1)
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Find a coffee place on my way.' } })
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'assistant', transcript: 'Sure, which way are you headed?' } })

    fail(peers[0]!)
    expect(peers[0]!.closed).toBe(true)
    await nextSession()
    expect(host.textContent).toContain('Reconnecting')
    expect(bodies).toHaveLength(2)
    const history = JSON.stringify(bodies[1]!.history)
    expect(history).toContain('Find a coffee place on my way.')
    expect(history).toContain('Sure, which way are you headed?')

    deliver(channels[1]!, { type: 'session.started' })
    expect(said(channels[1]!).some(text => text.includes("you're back"))).toBe(true)
    expect(said(channels[1]!).join('\n')).toContain(JSON.stringify(REJOIN_NOTE).slice(1, 40))
    expect(host.textContent).toContain('Listening')
    act(() => root.unmount())
  })

  it('tries three more sessions, then fails with the last reason', async () => {
    const { host, root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    vi.useFakeTimers()
    refuse = true
    fail(peers[0]!)
    for (let i = 0; i < 4; i++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
    }
    expect(bodies).toHaveLength(5)
    expect(host.textContent).toContain('No network.')
    act(() => root.unmount())
  })

  it('plays the drop cue once for a drop, not again on its retries', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    try {
      const { root } = await startCall()
      deliver(channels[0]!, { type: 'session.started' })
      vi.useFakeTimers()
      refuse = true
      fail(peers[0]!)
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_000)
        })
      }
      expect(bodies.length).toBeGreaterThan(2)
      // One cue: two notes.
      expect(tones).toBe(2)
      act(() => root.unmount())
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('keeps the words said during a drop ahead of a turn the new session heard first', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    holds = 1
    const asked: string[] = []
    try {
      const { root } = await startCall(text => asked.push(text))
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      // The new session starts while Hermes is still transcribing what was said during the drop.
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      // A turn the new session hears finishes before those words come back.
      deliver(channels[1]!, { type: 'turn.done', turn: { role: 'user', transcript: 'book it for eight' } })
      for (let i = 0; i < 6; i++) await settle()
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      // The next request carries both, in the order they were spoken.
      deliver(channels[1]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
      for (let i = 0; i < 6; i++) await settle()
      const request = asked.at(-1) ?? ''
      expect(request).toContain('take the next exit')
      expect(request).toContain('book it for eight')
      expect(request.indexOf('take the next exit')).toBeLessThan(request.indexOf('book it for eight'))
      act(() => root.unmount())
      // The saved call keeps that order too.
      expect(savedTurns.map(turn => turn.text)).toEqual(['take the next exit', 'book it for eight'])
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('waits out a short disconnect, and reconnects after 6 s of one', async () => {
    const { root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    vi.useFakeTimers()
    try {
      const blip = (state: string) =>
        act(() => {
          peers[0]!.connectionState = state
          peers[0]!.onconnectionstatechange?.()
        })
      blip('disconnected')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      blip('connected')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(bodies).toHaveLength(1)
      blip('disconnected')
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_100)
      })
      expect(peers[0]!.closed).toBe(true)
      expect(bodies).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
    act(() => root.unmount())
  })

  it('rejoins and passes on a waiting question once even if the gap recording cannot be read', async () => {
    vi.stubGlobal('MediaRecorder', FakeMediaRecorder)
    const { root, props } = await startCall()
    const read = vi.spyOn(Blob.prototype, 'arrayBuffer').mockRejectedValueOnce(new DOMException('Read failed', 'NotReadableError'))
    try {
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      const request = { id: 'r1', method: 'approval', sessionId: 's1', params: { description: 'Review the demo' }, receivedAt: 1 }
      act(() => root.render(createElement(GptLiveCallRef.current as never, { ...props, requests: [request] })))
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      expect(read).toHaveBeenCalledOnce()
      expect(transcribed).toEqual([])
      const sent = said(channels[1]!).join('\n')
      expect(sent).toContain("you're back")
      expect(sent.split('Review the demo')).toHaveLength(2)
      expect(sent.indexOf('Review the demo')).toBeGreaterThan(sent.indexOf("you're back"))
      expect(sent).not.toContain('While the connection was down')
    } finally {
      read.mockRestore()
      act(() => root.unmount())
      vi.unstubAllGlobals()
    }
  })

  it('gives the new session what came in for the model while the call was down', async () => {
    const { host, root, props } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    fail(peers[0]!)
    // Hermes asks for an OK mid-reconnect: it waits for the new session, after the rejoin note.
    const request = { id: 'r1', method: 'approval', sessionId: 's1', params: { description: 'Delete the build folder' }, receivedAt: 1 }
    act(() => root.render(createElement(GptLiveCallRef.current as never, { ...props, requests: [request] })))
    await nextSession()
    expect(said(channels[1]!).join('\n')).not.toContain('Delete the build folder')
    deliver(channels[1]!, { type: 'session.started' })
    const sent = said(channels[1]!).join('\n')
    expect(sent).toContain('Delete the build folder')
    expect(sent.indexOf('Delete the build folder')).toBeGreaterThan(sent.indexOf("you're back"))
    expect(host.textContent).toContain('Listening')
    act(() => root.unmount())
  })

  it("counts a new session whose connection fails before it starts as a failed attempt", async () => {
    const { host, root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    vi.useFakeTimers()
    try {
      fail(peers[0]!)
      for (let i = 1; i <= 4; i++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000)
        })
        fail(peers[i]!)
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })
    } finally {
      vi.useRealTimers()
    }
    expect(bodies).toHaveLength(5)
    expect(host.textContent).toContain('The GPT-Live connection was lost.')
    act(() => root.unmount())
  })

  it('fails at once when the host refuses the new session', async () => {
    const { host, root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    answerNo = true
    fail(peers[0]!)
    await nextSession()
    expect(bodies).toHaveLength(2)
    expect(host.textContent).toContain('GPT-Live is off on this host.')
    act(() => root.unmount())
  })

  it('fails a call whose connection is lost before it started', async () => {
    const { host, root } = await startCall()
    fail(peers[0]!)
    await settle()
    expect(bodies).toHaveLength(1)
    expect(host.textContent).toContain('The GPT-Live connection was lost.')
    act(() => root.unmount())
  })
})

describe("GPT-Live's start window (issue 4487)", () => {
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  const connect = (peer: Peer) =>
    act(() => {
      peer.connectionState = 'connected'
      peer.onconnectionstatechange?.()
    })

  it('gives a connection that came up late its time to start', async () => {
    vi.useFakeTimers()
    const { host, root } = await startCall()
    // As on 5G through Tailscale: WebRTC connects 11.6 s after the answer.
    await advance(11_600)
    connect(peers[0]!)
    // Past the first 15 s deadline, inside the 10 s after the connection.
    await advance(6_000)
    expect(host.textContent).not.toContain("GPT-Live didn't start the conversation")
    deliver(channels[0]!, { type: 'session.started' })
    await advance(20_000)
    expect(host.textContent).not.toContain("GPT-Live didn't start the conversation")
    expect(bodies).toHaveLength(1)
    act(() => root.unmount())
  })

  it('waits once more for a connection still negotiating, then fails', async () => {
    vi.useFakeTimers()
    const { host, root } = await startCall()
    await advance(15_100)
    expect(host.textContent).not.toContain("GPT-Live didn't start the conversation")
    await advance(15_000)
    expect(host.textContent).toContain("GPT-Live didn't start the conversation")
    act(() => root.unmount())
  })

  it('keeps the first deadline for a connection that came up early', async () => {
    vi.useFakeTimers()
    const { host, root } = await startCall()
    await advance(1_000)
    connect(peers[0]!)
    await advance(13_900)
    expect(host.textContent).not.toContain("GPT-Live didn't start the conversation")
    await advance(200)
    expect(host.textContent).toContain("GPT-Live didn't start the conversation")
    act(() => root.unmount())
  })
})

describe('GPT-Live reservations across provider callbacks', () => {
  const send = (id: string, text: string) =>
    deliver(channels[0]!, { type: 'delegation.created', item: { id, type: 'delegation', target: 'client', content: [{ type: 'input_text', text }] } })
  const final = (transcript: string) => deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript } })

  it('answers an uncorrelated early call on expiry without delegating later conversation', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    send('expired', 'Check the route')
    final('Please pass the salt')
    act(() => { vi.advanceTimersByTime(5100) })
    expect(said(channel).filter(line => line.includes('No matching user input'))).toHaveLength(1)
    expect(asked).toEqual([])
    act(() => root.unmount())
  })

  it('uses only the actual user final for a paraphrased early handoff', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    deliver(channel, { type: 'input_audio_buffer.speech_started' })
    send('paraphrase', 'Estimate travel time')
    final('How long does it take to drive to Boston?')
    await settle()
    act(() => { vi.advanceTimersByTime(5100) })
    expect(asked).toEqual(['How long does it take to drive to Boston?'])
    expect(said(channel).some(line => line.includes('No matching user input'))).toBe(false)
    act(() => root.unmount())
  })

  it('only lets one valid read continue a successful search without fresh speech', async () => {
    chatReads.length = 0
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    final('Read my GPU chat')
    send('search', 'Find chat: GPU')
    await settle()
    send('invalid', 'Read chat: 2')
    send('search', 'Read chat: 1')
    expect(chatReads).toHaveLength(0)
    send('read', 'Read chat: 1')
    expect(chatReads).toHaveLength(1)
    send('replay', 'Read chat: 1')
    send('job', 'New job: send this')
    await settle()
    expect(chatReads).toHaveLength(1)
    expect(asked).toEqual([])
    act(() => root.unmount())
  })

  it('uses a delayed matching final once even after assistant completion, not unrelated room talk', async () => {
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    send('early', 'Check the route')
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'assistant', transcript: 'Okay.' } })
    expect(asked).toEqual([])
    deliver(channels[0]!, { type: 'input_audio_buffer.speech_started' })
    final('Check the route.')
    send('early', 'Check the route')
    send('late', 'Check the route')
    final('Please pass the salt')
    await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Check the route.')
    act(() => root.unmount())
  })

  it('reserves a textless GA handoff only for an already signalled utterance', async () => {
    gaEvents = true
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, { type: 'input_audio_buffer.speech_started' })
    deliver(channels[0]!, { type: 'session.delegation.created', delegation: { id: 'early' } })
    deliver(channels[0]!, { type: 'session.input_transcript.delta', delta: 'Check the route' })
    expect(asked).toEqual([])
    deliver(channels[0]!, { type: 'session.output_transcript.delta', delta: 'Okay.' })
    await settle()
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain('Check the route')
    act(() => root.unmount())
  })
})

describe('a GPT-Live delegation’s late words (desktop issue 2040)', () => {
  const delta = (text: string) => ({ type: 'session.input_transcript.delta', delta: text })
  const spoken = (text: string) => ({ type: 'session.output_transcript.delta', delta: text })

  it('joins a GA tail to the turn the delegation closed, in the saved call', async () => {
    gaEvents = true
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, delta('Check the weather in'))
    deliver(channels[0]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
    for (let i = 0; i < 6; i++) await settle()
    deliver(channels[0]!, delta(' Boston'))
    deliver(channels[0]!, spoken('I’ll check.'))
    for (let i = 0; i < 6; i++) await settle()
    act(() => root.unmount())
    expect(asked.join('\n')).not.toContain('Boston')
    expect(savedTurns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['Check the weather in Boston'])
  })

  it('corrects the raw phrase across the GA delegation boundary once', async () => {
    gaEvents = true
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ corrections: [
      { heard: 'weather in', written: 'forecast for' },
      { heard: 'weather in Boston', written: 'Boston weather' }
    ] }))
    const asked: string[] = []
    const { root } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, delta('Check the weather in'))
    deliver(channels[0]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
    for (let i = 0; i < 6; i++) await settle()
    deliver(channels[0]!, delta(' Boston'))
    deliver(channels[0]!, spoken('I’ll check.'))
    for (let i = 0; i < 6; i++) await settle()
    act(() => root.unmount())
    expect(asked.join('\n')).not.toContain('Boston')
    expect(savedTurns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['Check the Boston weather'])
  })

  it('joins a GA tail to a reconnect-inserted last user turn and corrects across that boundary', async () => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    gaEvents = true
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ corrections: [{ heard: 'next exit soon', written: 'next exit early' }] }))
    const asked: string[] = []
    try {
      const { root } = await startCall(text => asked.push(text))
      deliver(channels[0]!, { type: 'session.started' })
      // The call drops: what was said meanwhile comes back as the saved call's last user turn.
      fail(peers[0]!)
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      for (let i = 0; i < 6; i++) await settle()
      // GA: the delegation carries no text, closes that turn, and a late tail joins and corrects it.
      deliver(channels[1]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
      for (let i = 0; i < 6; i++) await settle()
      deliver(channels[1]!, delta(' soon'))
      deliver(channels[1]!, spoken('I’ll check.'))
      for (let i = 0; i < 6; i++) await settle()
      act(() => root.unmount())
      expect(savedTurns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['take the next exit early'])
      // One saved corrected turn: the tail was not dispatched and recall consent stayed off.
      expect(asked.join('\n')).not.toContain('soon')
      expect(lookup.mock.calls).toEqual([])
      expect(gptLiveMemory('', 'default').read()).toBe('off')
    } finally {
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  })

  it('keeps a GA tail its own turn when the delegation closed no user turn', async () => {
    gaEvents = true
    const { root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, delta('Book a table'))
    deliver(channels[0]!, spoken('Sure.'))
    deliver(channels[0]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
    for (let i = 0; i < 6; i++) await settle()
    deliver(channels[0]!, delta('for eight'))
    deliver(channels[0]!, spoken('Done.'))
    for (let i = 0; i < 6; i++) await settle()
    act(() => root.unmount())
    expect(savedTurns.map(turn => turn.text).slice(0, 3)).toEqual(['Book a table', 'Sure.', 'for eight'])
  })
})

describe('a GA approval answered by the user’s own words (desktop issue 2057)', () => {
  it('answers the waiting approval from a plain yes when the GA delegation carries no text', async () => {
    gaEvents = true
    const answerRequest = vi.fn(async () => true)
    ;(window as unknown as { conduit: unknown }).conduit = {
      onEvent: () => () => {},
      httpOutcome: async () => ({ ok: true, result: {} }),
      answerRequest
    }
    const asked: string[] = []
    const { root, props } = await startCall(text => asked.push(text))
    deliver(channels[0]!, { type: 'session.started' })
    const request = { id: 'a1', method: 'approval', sessionId: 's1', params: { description: 'Delete the build folder', command: 'rm -rf build' }, receivedAt: 1 }
    act(() => root.render(createElement(GptLiveCallRef.current as never, { ...props, requests: [request] })))
    for (let i = 0; i < 6; i++) await settle()
    // GA: the user's words arrive on input events, and the delegation that answers carries no text.
    deliver(channels[0]!, { type: 'session.input_transcript.delta', delta: 'yes' })
    deliver(channels[0]!, { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } })
    for (let i = 0; i < 6; i++) await settle()
    expect(answerRequest).toHaveBeenCalledWith('a1', { choice: 'once' })
    expect(asked).toEqual([])
    expect(said(channels[0]!).join('\n')).toContain('Allowed once. Hermes goes on.')
    act(() => root.unmount())
  })
})

describe('GPT-Live automatic memory in a mounted call', () => {
  const host = 'https://a.example'
  const owner = gptLiveMemory(host, 'caller')
  const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
  const queries = () => lookup.mock.calls.map(([, body]) => body.query)
  const start = async () => {
    vi.useFakeTimers()
    const asked = vi.fn()
    const { root } = await startCall(asked, host, 'caller')
    const dc = channels.at(-1)!
    deliver(dc, { type: 'session.started' })
    return { root, asked, dc }
  }
  const input = (dc: Channel, text: string) => deliver(dc, { type: 'input_transcript.added', item: { text } })
  const final = (dc: Channel, transcript: string) => deliver(dc, { type: 'turn.done', turn: { role: 'user', transcript } })
  const instructionsSent = (dc: Channel) => dc.sent.map(row => JSON.parse(row)).flatMap(row => {
    if (row.type === 'session.instructions.append') return [String(row.content)]
    if (row.type !== 'session.context.append') return []
    const parts = (row.content as { text?: string }[]).map(part => part.text ?? '')
    return parts.length && parts[0]!.startsWith('[Background instructions only.') ? parts : []
  }).join('')

  it.each([false, true])('revocation after IPC but before session dispatch omits memory, not the rules (GA: %s)', async ga => {
    gaEvents = ga
    owner.set('automatic')
    beforeDispatch = () => { owner.set('off'); owner.set('automatic') }
    const { root, dc } = await start()
    expect(bodies).toHaveLength(1)
    expect(bodies[0]!.briefing).not.toContain('Startup reference')
    expect(bodies[0]!.briefing).toContain('Conduit voice app rules')
    expect(bodies[0]!.briefing).toContain('Language:')
    expect(dc.sent.join('')).not.toContain('Startup reference')
    act(() => root.unmount())
  })

  it('keeps GA instructions without memory if consent changes during the session POST', async () => {
    gaEvents = true
    owner.set('automatic')
    onOffer = () => owner.set('off')
    const { root, dc } = await start()
    expect(bodies[0]!.briefing).toContain('Startup reference')
    const instructions = dc.sent.map(row => JSON.parse(row)).filter(row => row.type === 'session.instructions.append').map(row => row.content).join('')
    expect(instructions).not.toContain('Startup reference')
    expect(instructions).toContain('Conduit voice app rules')
    expect(instructions).toContain('Language:')
    act(() => root.unmount())
  })

  it('sends only the closing rules when a server-seeded briefing is rebuilt after memory revocation', async () => {
    owner.set('automatic')
    briefingRestOf = briefed => briefed.slice(briefed.indexOf('<hermes_memory>'))
    onOffer = () => owner.set('off')
    const { root, dc } = await start()
    expect(bodies[0]!.briefing).toContain('Startup reference')
    const instructions = instructionsSent(dc)
    expect(instructions).not.toContain('Startup reference')
    expect(instructions).not.toContain('Conduit voice app rules')
    expect(instructions).toContain('Asking first is off for this call')
    expect(instructions).toContain('Language:')
    act(() => root.unmount())
  })

  it('sends only the unapplied closing suffix of a partially seeded briefing after revocation', async () => {
    owner.set('automatic')
    briefingRestOf = briefed => briefed.slice(briefed.lastIndexOf('\nLanguage: '))
    onOffer = () => owner.set('off')
    const { root, dc } = await start()
    const instructions = instructionsSent(dc)
    expect(instructions).not.toContain('Startup reference')
    expect(instructions).not.toContain('Asking first is off for this call')
    expect(instructions).toContain('Language:')
    act(() => root.unmount())
  })

  it.each(['closing', 'body'])('takes a remainder with outer whitespace as the same verified %s', async shape => {
    owner.set('automatic')
    let rest = ''
    briefingRestOf = briefed => {
      const at = briefed.lastIndexOf('\nLanguage: ')
      rest = shape === 'closing' ? briefed.slice(at).trim() : briefed.slice(0, at).trim().slice(-24).trim()
      return `\n ${rest} \n`
    }
    onOffer = () => owner.set('off')
    const { root, dc } = await start()
    // Sent in chunks, each with its own heading.
    const instructions = instructionsSent(dc).replaceAll("[Background instructions only. Don't respond.] ", '')
    expect(rest).not.toBe('')
    expect(instructions).toContain(rest)
    expect(instructions).not.toContain('Startup reference')
    // The fallback for a remainder it can't verify would say this.
    expect(instructions).not.toContain('Asking first is off for this call')
    act(() => root.unmount())
  })

  it('does not repeat seeded instructions when the notifier already seeded Language', async () => {
    owner.set('automatic')
    let rest = ''
    briefingRestOf = briefed => {
      const body = briefed.slice(0, briefed.lastIndexOf('\nLanguage: ')).trim()
      return rest = body.slice(-24).trim()
    }
    onOffer = () => owner.set('off')
    const { root, dc } = await start()
    const instructions = instructionsSent(dc)
    expect(rest).not.toBe('')
    expect(instructions).toContain(rest)
    expect(instructions).not.toContain('Startup reference')
    expect(instructions).not.toContain('Asking first is off for this call')
    expect(instructions).not.toContain('Language:')
    act(() => root.unmount())
  })

  it('replays the unapplied memory-free remainder when the POST already sent the rebuilt briefing', async () => {
    owner.set('automatic')
    beforeDispatch = () => { owner.set('off'); owner.set('automatic') }
    briefingRestOf = briefed => briefed.slice(briefed.indexOf('Answer yourself'))
    const { root, dc } = await start()
    expect(bodies[0]!.briefing).not.toContain('Startup reference')
    const instructions = instructionsSent(dc)
    expect(instructions).not.toContain('Startup reference')
    expect(instructions).toContain('Answer yourself')
    expect(instructions).toContain('Language:')
    act(() => root.unmount())
  })

  it.each([
    { before: 'Before I forget,', after: ' what is my email?' },
    { before: 'Before I forget,', after: '' },
    { before: '', after: 'What was my previous address?' },
    { before: '', after: 'A late frameless delta', delayed: 'frameless' },
    { before: '', after: 'A late GA delta', delayed: 'ga' }
  ])('defers Automatic picked from Settings mid-turn, with $before then $after', async ({ before, after, delayed }) => {
    gaEvents = delayed === 'ga'
    const path = '../src/renderer/src/components/VoiceModeSettings.tsx'
    const { VoiceModeSettings } = await import(/* @vite-ignore */ path)
    localStorage.setItem('conduit.voiceMode', 'gpt')
    const { root, dc, asked } = await start()
    const page = document.createElement('div')
    document.body.append(page)
    const settings = createRoot(page)
    try {
      await act(async () => settings.render(createElement(VoiceModeSettings, { host, profile: 'caller', speaksWith: '', onOpen: () => {} })))
      const control = page.querySelector<HTMLButtonElement>('[data-setting="voice.liveMemory"] button')!
      expect(control.textContent).toContain('Off')
      expect(page.textContent).toContain('next new call')
      if (!delayed) deliver(dc, { type: 'input_audio_buffer.speech_started' })
      if (before) input(dc, before)
      act(() => control.click())
      const automatic = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(row => row.textContent?.trim() === 'Automatic')!
      await act(async () => automatic.click())
      expect(control.textContent).toContain('Automatic')
      if (gaEvents) {
        deliver(dc, { type: 'input_audio_buffer.speech_started' })
        deliver(dc, { type: 'session.input_transcript.delta', delta: after })
      } else {
        if (after) input(dc, after)
        final(dc, `${before}${after}`)
        final(dc, `Earlier private correction,${after}`)
      }
      await advance(4000)
      expect(queries()).toEqual([])
      if (delayed) {
        if (gaEvents) deliver(dc, { type: 'session.input_transcript.delta', delta: 'Next question' })
        else {
          input(dc, 'Next question')
          final(dc, 'Next question')
        }
        await advance(4000)
        expect(queries()).toEqual([])
      }
      expect(asked).not.toHaveBeenCalled()
    } finally {
      act(() => { settings.unmount(); root.unmount() })
      page.remove()
    }
  })

  it('does not treat an entire burst queued before consent as new audio', async () => {
    const { root, dc } = await start()
    owner.set('automatic')
    for (const text of ['A', 'B', 'C']) {
      input(dc, text)
      final(dc, text)
    }
    await advance(400)
    act(() => root.unmount())
    expect(queries()).toEqual([])
  })

  it('does not search a delayed portion of a phrase that was already spoken', async () => {
    const { root, dc } = await start()
    input(dc, 'First private')
    owner.set('automatic')
    input(dc, ' delayed private suffix')
    final(dc, 'First private delayed private suffix')
    final(dc, 'Private corrected phrase')
    await advance(400)
    act(() => root.unmount())
    expect(queries()).toEqual([])
  })

  it('keeps an ambiguous final local without suppressing a normal queued report', async () => {
    vi.useFakeTimers()
    const asked = vi.fn()
    const { root, props } = await startCall(asked, host, 'caller')
    const dc = channels[0]!
    deliver(dc, { type: 'session.started' })
    deliver(dc, { type: 'input_audio_buffer.speech_started' })
    owner.set('automatic')
    const reports = [{ id: 'job-report', text: 'The meeting is at noon.' }]
    act(() => root.render(createElement(GptLiveCallRef.current as never, { ...props, reports })))
    final(dc, 'ambiguous final')
    await advance(2500)
    expect(queries()).toEqual([])
    expect(asked).not.toHaveBeenCalled()
    expect(dc.sent.filter(row => row.includes('The meeting is at noon.'))).toHaveLength(1)
    input(dc, 'Next question')
    final(dc, 'Next question')
    await advance(400)
    expect(queries()).toEqual([])
    act(() => root.unmount())
  })

  it.each([false, true])('keeps local controls out of recall before a late delegation (GA: %s)', async ga => {
    gaEvents = ga
    owner.set('automatic')
    const { root, dc } = await start()
    for (const words of [
      'Job 2: hold that',
      'hold that',
      'never mind',
      'Read chat: 2',
      'Find chat: GPU',
      'Call me:',
      'call me when it is done',
      'Mode: ask first',
      'check with me before sending things to Hermes',
      'ask me first',
      'Can you please ask me first',
      'Hermes, ask me first',
      'stop checking',
      'Would you please stop checking',
      'stop asking me',
      'send directly',
      'read the last reply',
      'read the message back to me',
      'say that again'
    ]) {
      if (ga) deliver(dc, { type: 'session.input_transcript.delta', delta: words })
      else final(dc, words)
      await advance(3500)
      expect(queries()).toEqual([])
    }
    act(() => root.unmount())
  })

  it('keeps a read-back local when assistant speech splits its words, and searches an ordinary question', async () => {
    gaEvents = true
    owner.set('automatic')
    const { root, dc } = await start()
    deliver(dc, { type: 'session.input_transcript.delta', delta: 'read the' })
    await advance(1000)
    deliver(dc, { type: 'session.output_transcript.delta', delta: 'One moment.' })
    deliver(dc, { type: 'session.input_transcript.delta', delta: ' last reply' })
    await advance(3500)
    expect(queries()).toEqual([])
    deliver(dc, { type: 'session.input_transcript.delta', delta: 'What did I say that upset him?' })
    await advance(4000)
    expect(queries()).toEqual(['What did I say that upset him?'])
    act(() => root.unmount())
  })

  it.each(['Job 2: hold that', 'Read chat: 2', 'Find chat: GPU', 'Call me:'])('drops a pending lookup on the local marker %s', async marker => {
    owner.set('automatic')
    const { root, dc } = await start()
    final(dc, 'the second one')
    deliver(dc, { type: 'delegation.created', item: { id: 'local', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: marker }] } })
    await advance(400)
    expect(queries()).toEqual([])
    act(() => root.unmount())
  })

  it('never searches a cumulative final or archive correction across opt-in; no submit or speech', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ corrections: [{ heard: 'weather in Boston', written: 'Boston weather' }] }))
    const { root, asked, dc } = await start()
    input(dc, 'Check the weather in')
    owner.set('automatic')
    input(dc, ' Boston')
    final(dc, 'Check the weather in Boston')
    gptLiveMemory(host, 'other').set('automatic')
    gptLiveMemory('https://b.example', 'caller').set('automatic')
    await advance(400)
    expect(queries()).toEqual([])
    expect(dc.sent.some(row => row.includes('Reference only.'))).toBe(false)
    expect(asked).not.toHaveBeenCalled()
    act(() => root.unmount())
    expect(savedTurns.filter(turn => turn.role === 'user').map(turn => turn.text)).toEqual(['Check the Boston weather'])
  })

  it('only the next new call can send, and an unrelated profile cannot withdraw it', async () => {
    const old = await start()
    owner.set('automatic')
    input(old.dc, 'Late question')
    final(old.dc, 'Late question')
    await advance(400)
    expect(queries()).toEqual([])
    act(() => old.root.unmount())
    const { root, dc, asked } = await start()
    gptLiveMemory(host, 'other').set('automatic')
    gptLiveMemory('https://b.example', 'caller').set('automatic')
    input(dc, 'Boston')
    final(dc, 'Boston')
    await advance(400)
    expect(queries()).toEqual(['Boston'])
    expect(lookup.mock.calls[0]).toEqual(['/api/plugins/conduit_push/memory/recall?profile=caller', expect.objectContaining({ timeout_ms: 1900 }), 2150, expect.anything(), host])
    const references = dc.sent.map(row => JSON.parse(row)).filter(row => JSON.stringify(row).includes('Reference only.'))
    expect(references).toEqual([expect.objectContaining({ type: 'session.context.append', channel: 'commentary' })])
    expect(asked).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('keeps GA input through assistant speech but never searches a delegated tail or repeats work', async () => {
    gaEvents = true
    owner.set('automatic')
    const { root, asked, dc } = await start()
    deliver(dc, { type: 'session.input_transcript.delta', delta: 'Check the weather in' })
    deliver(dc, { type: 'session.input_transcript.delta', delta: ' Bos' })
    deliver(dc, { type: 'session.output_transcript.delta', delta: 'Checking.' })
    await advance(1800)
    expect(queries()).toEqual([])
    deliver(dc, { type: 'session.input_transcript.delta', delta: 'ton' })
    const job = { type: 'session.delegation.created', delegation: { id: 'd1', target: 'client' } }
    deliver(dc, job)
    deliver(dc, job)
    deliver(dc, { type: 'session.input_transcript.delta', delta: ' tomorrow' })
    await advance(4000)
    expect(queries()).toEqual(['Check the weather in Boston'])
    expect(asked).toHaveBeenCalledTimes(1)
    expect(dc.sent.map(row => JSON.parse(row)).filter(row => JSON.stringify(row).includes('Reference only.'))).toEqual([expect.objectContaining({ type: 'session.thinking.append', delegation_id: null })])
    act(() => root.unmount())
  })

  it('withdraws Automatic during debounce and cannot restore it until the next call', async () => {
    owner.set('automatic')
    const { root, dc } = await start()
    final(dc, 'pending')
    owner.set('startup')
    owner.set('automatic')
    await advance(500)
    input(dc, 'new speech')
    final(dc, 'new speech')
    await advance(4000)
    expect(queries()).toEqual([])
    act(() => root.unmount())
  })

  it.each(['off', 'startup', 'revoked'] as const)('reconnect with history never acquires Automatic from %s', async mode => {
    if (mode !== 'off') owner.set(mode === 'revoked' ? 'automatic' : mode)
    const { root, dc } = await start()
    input(dc, 'history')
    final(dc, 'history')
    fail(peers[0]!)
    if (mode === 'revoked') owner.set('off')
    owner.set('automatic')
    await advance(100)
    expect(JSON.stringify(bodies[1]!.history)).toContain('history')
    const rejoined = channels[1]!
    deliver(rejoined, { type: 'session.started' })
    input(rejoined, 'New question')
    final(rejoined, 'New question')
    await advance(4000)
    expect(queries()).toEqual([])
    act(() => root.unmount())
  })

  it.each([false, true])('manual Resume opens fresh input and never searches the saved seed or rejoin recap (GA: %s)', async ga => {
    vi.useFakeTimers()
    gaEvents = ga
    const prior = await start()
    input(prior.dc, 'Saved user question')
    final(prior.dc, 'Saved user question')
    owner.set('automatic')
    act(() => prior.root.unmount())
    const asked = vi.fn()
    const resume: CallResume = { callId: 'archive', turns: [{ role: 'user', text: 'Saved user question' }, { role: 'assistant', text: 'Old answer' }], from: 2 }
    const { root } = await startCall(asked, host, 'caller', resume)
    const dc = channels[1]!
    expect(peers[0]!.closed).toBe(true)
    expect(peers[1]).not.toBe(peers[0])
    expect(bodies[1]!.history).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Saved user question' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Old answer' }] }
    ])
    deliver(dc, { type: 'session.started' })
    for (const item of bodies[1]!.history as Record<string, unknown>[]) {
      deliver(dc, item)
      deliver(dc, { type: 'conversation.item.created', item })
    }
    final(prior.dc, 'late old channel')
    await advance(4000)
    expect(queries()).toEqual([])
    if (ga) deliver(dc, { type: 'session.input_transcript.delta', delta: 'Fresh speech' })
    else {
      input(dc, 'Fresh speech')
      final(dc, 'Fresh speech')
    }
    await advance(4000)
    expect(queries()).toEqual(['Fresh speech'])
    fail(peers[1]!)
    await advance(100)
    expect(JSON.stringify(bodies[2]!.history)).toContain('Fresh speech')
    deliver(channels[2]!, { type: 'session.started' })
    await advance(4000)
    expect(queries()).toEqual(['Fresh speech'])
    expect(asked).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('a continuously authorized reconnect only searches new speech, with a fresh reference', async () => {
    owner.set('automatic')
    const { root, dc } = await start()
    final(dc, 'First')
    await advance(400)
    fail(peers[0]!)
    await advance(100)
    const rejoined = channels[1]!
    deliver(rejoined, { type: 'session.started' })
    await advance(3500)
    expect(queries()).toEqual(['First'])
    input(rejoined, 'Second')
    final(rejoined, 'Second')
    await advance(400)
    expect(queries()).toEqual(['First', 'Second'])
    const turns = lookup.mock.calls.map(([, body]) => body.voice_turn as Record<string, unknown>)
    expect(turns[1]!.call_id).not.toEqual(turns[0]!.call_id)
    expect(turns[1]!.previous_revision).toBeUndefined()
    act(() => root.unmount())
  })

  it.each(['off', 'disconnect', 'hangup'] as const)('aborts on %s and ignores an uncancellable result', async reason => {
    owner.set('automatic')
    let release!: (value: unknown) => void
    lookup.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const { root, dc } = await start()
    expect(bodies[0]!.briefing).toContain('Startup reference')
    final(dc, 'first')
    await advance(350)
    expect(queries()).toEqual(['first'])
    if (reason === 'off') {
      owner.set('off')
      owner.set('automatic')
      input(dc, 'after')
      final(dc, 'after')
    }
    if (reason === 'hangup') act(() => root.unmount())
    if (reason === 'disconnect') {
      fail(peers[0]!)
      owner.set('off')
      await advance(100)
      expect(bodies[1]!.briefing).not.toContain('Startup reference')
      deliver(channels[1]!, { type: 'session.started' })
      input(channels[1]!, 'before')
      owner.set('automatic')
      input(channels[1]!, ' after')
      final(channels[1]!, 'before after')
      final(dc, 'old channel')
    }
    expect(lookup.mock.calls[0]![3]?.aborted).toBe(true)
    release({ ok: true, available: true, results: 'Retired fact' })
    await advance(4000)
    expect(queries()).toEqual(['first'])
    expect(channels.flatMap(channel => channel.sent).join(' ')).not.toContain('Retired fact')
    if (reason !== 'hangup') act(() => root.unmount())
  })
})

// hermes-conduit#5552: the call is back, but what they said in the drop is still being written when they say goodbye.
describe('a GPT-Live call told goodbye while the words from a drop are still on their way', () => {
  let onSay: string[] = []
  const rest = async () => { for (let i = 0; i < 6; i++) await settle() }
  const waits = (ms: number) => act(async () => void (await new Promise(resolve => setTimeout(resolve, ms))))
  const says = async (channel: Channel, words: string) => {
    deliver(channel, { type: 'input_transcript.added', item: { text: words } })
    deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: words } })
    await rest()
  }
  const modelSays = async (channel: Channel, words: string) => {
    deliver(channel, { type: 'turn.done', turn: { role: 'assistant', transcript: words } })
    await rest()
  }
  const notes = (channel: Channel) => said(channel).join('\n').split('While the connection was down').length - 1
  const closes = (peer: Peer) => act(async () => { await vi.waitFor(() => expect(peer.closed).toBe(true), { timeout: 6000, interval: 50 }) })
  const inCall = async (run: (host: HTMLElement) => Promise<void>) => {
    ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
    Object.assign(LeaveTaking, { QUIET_MS: 60, ANSWER_MS: 20_000 })
    holds = 1
    try {
      onSay = []
      const { root, host } = await startCall(text => onSay.push(text))
      deliver(channels[0]!, { type: 'session.started' })
      fail(peers[0]!)
      await nextSession()
      deliver(channels[1]!, { type: 'session.started' })
      await rest()
      await run(host)
      act(() => root.unmount())
    } finally {
      Object.assign(LeaveTaking, { QUIET_MS: 3000, ANSWER_MS: 15_000 })
      delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    }
  }

  it('gives the model the request once, then ends the call', () =>
    inCall(async () => {
      await says(channels[1]!, 'Goodbye.')
      await waits(2400)
      expect(peers[1]!.closed).toBe(false)
      release!('Book a table.')
      await rest()
      expect(said(channels[1]!).join('\n')).toContain('Book a table.')
      expect(notes(channels[1]!)).toBe(1)
      await modelSays(channels[1]!, 'Booked. Bye!')
      await closes(peers[1]!)
      expect(notes(channels[1]!)).toBe(1)
    }), 15_000)

  it('still waits for the request when they say goodbye again', () =>
    inCall(async () => {
      await says(channels[1]!, 'Goodbye.')
      release!('Book a table.')
      await rest()
      await says(channels[1]!, 'Goodbye.')
      await waits(2400)
      expect(peers[1]!.closed).toBe(false)
      await modelSays(channels[1]!, 'Booked. Bye!')
      await closes(peers[1]!)
    }), 15_000)

  it('ends the call when no words came of it, and never answers the goodbye with a request', () =>
    inCall(async () => {
      await says(channels[1]!, 'Goodbye.')
      release!('')
      await rest()
      await closes(peers[1]!)
      expect(notes(channels[1]!)).toBe(0)
    }), 15_000)

  it('keeps the request and the goodbye over another drop', () =>
    inCall(async () => {
      await says(channels[1]!, 'Goodbye.')
      const first = release!
      holds = 1
      fail(peers[1]!)
      await act(async () => { await vi.waitFor(() => expect(channels).toHaveLength(3), { interval: 5 }) })
      first('Book a table.')
      await rest()
      deliver(channels[2]!, { type: 'session.started' })
      await rest()
      release!('')
      await rest()
      expect(notes(channels[1]!)).toBe(0)
      expect(notes(channels[2]!)).toBe(1)
      expect(peers[2]!.closed).toBe(false)
      await modelSays(channels[2]!, 'Booked. Bye!')
      await closes(peers[2]!)
    }), 15_000)

  it('sends Hermes the request handed over after the goodbye, never the goodbye', () =>
    inCall(async () => {
      deliver(channels[1]!, { type: 'input_transcript.added', item: { text: 'Goodbye' } })
      deliver(channels[1]!, { type: 'delegation.created', item: { id: 'd0', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'Goodbye' }] } })
      deliver(channels[1]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Goodbye.' } })
      await rest()
      release!('Book a table.')
      await rest()
      deliver(channels[1]!, { type: 'delegation.created', item: { id: 'd1', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'Book a table' }] } })
      await rest()
      expect(onSay.join(' ')).toContain('Book a table')
      expect(onSay.join(' ')).not.toMatch(/goodbye/i)
      expect(peers[1]!.closed).toBe(false)
    }), 15_000)

  it('ends at once on the End button', () =>
    inCall(async host => {
      await says(channels[1]!, 'Goodbye.')
      const before = endedByHand
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="End call"]')!.click())
      expect(endedByHand).toBe(before + 1)
    }), 15_000)

  const hands = async (channel: Channel, id: string, text: string) => {
    deliver(channel, { type: 'delegation.created', item: { id, type: 'delegation', target: 'client', content: [{ type: 'input_text', text }] } })
    await rest()
  }

  it('still sends Hermes a request it was given before the goodbye', () =>
    inCall(async () => {
      release!('Book a table.')
      await rest()
      await says(channels[1]!, 'Goodbye.')
      await hands(channels[1]!, 'd1', 'Book a table')
      expect(onSay.join(' ')).toContain('Book a table')
      expect(onSay.join(' ')).not.toMatch(/goodbye/i)
      expect(onSay).toHaveLength(1)
      expect(peers[1]!.closed).toBe(false)
    }), 15_000)

  it('sends a request handed over in the middle of the goodbye, and only once', () =>
    inCall(async () => {
      release!('Book a table.')
      await rest()
      deliver(channels[1]!, { type: 'input_transcript.added', item: { text: 'Goodbye' } })
      await hands(channels[1]!, 'd0', 'Goodbye')
      await hands(channels[1]!, 'd1', 'Book a table')
      expect(onSay).toEqual([])
      deliver(channels[1]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Goodbye.' } })
      await rest()
      expect(onSay).toHaveLength(1)
      expect(onSay[0]).toContain('Book a table')
      expect(onSay[0]).not.toMatch(/goodbye/i)
      expect(peers[1]!.closed).toBe(false)
    }), 15_000)

  it('keeps a request it was given when the next drop holds only a goodbye', () =>
    inCall(async () => {
      release!('Book a table.')
      await rest()
      holds = 1
      fail(peers[1]!)
      await act(async () => { await vi.waitFor(() => expect(channels).toHaveLength(3), { interval: 5 }) })
      deliver(channels[2]!, { type: 'session.started' })
      await rest()
      release!('Goodbye.')
      await rest()
      expect(peers[2]!.closed).toBe(false)
      expect(notes(channels[2]!)).toBe(0)
      await hands(channels[2]!, 'd1', 'Book a table')
      expect(onSay).toHaveLength(1)
      expect(onSay[0]).not.toMatch(/goodbye/i)
    }), 15_000)

  it("closes after the model's own end, though the goodbye it answers is finished later", () =>
    inCall(async () => {
      deliver(channels[1]!, { type: 'input_transcript.added', item: { text: 'Okay, goodbye then, talk to you soon' } })
      await hands(channels[1]!, 'd0', 'End call: they said goodbye')
      expect(peers[1]!.closed).toBe(false)
      expect(said(channels[1]!).join(' ')).toContain("The call isn't closed yet")
      deliver(channels[1]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Okay, goodbye then, talk to you soon.' } })
      await rest()
      release!('Book a table.')
      await rest()
      await modelSays(channels[1]!, 'Booked. Bye!')
      await closes(peers[1]!)
    }), 15_000)

  it.each([['Okay, goodbye then, talk to you soon.', 0], ['Wait, one more thing.', 2100]])("after the model's own end, takes %j as the goodbye or as new words", (again, later) =>
    inCall(async () => {
      await says(channels[1]!, 'Okay, goodbye then, talk to you soon')
      await hands(channels[1]!, 'd0', 'End call: they said goodbye')
      await waits(later)
      deliver(channels[1]!, { type: 'turn.done', turn: { role: 'user', transcript: again } })
      await rest()
      release!('Book a table.')
      await rest()
      await modelSays(channels[1]!, 'Booked. Bye!')
      if (!later) return closes(peers[1]!)
      await waits(2400)
      expect(peers[1]!.closed).toBe(false)
    }), 15_000)

  it('stays on when they go on talking after the goodbye', () =>
    inCall(async () => {
      await says(channels[1]!, 'Goodbye.')
      await says(channels[1]!, 'Wait, one more thing.')
      release!('Book a table.')
      await rest()
      await modelSays(channels[1]!, 'Sure.')
      await waits(2400)
      expect(notes(channels[1]!)).toBe(1)
      expect(peers[1]!.closed).toBe(false)
    }), 15_000)
})
