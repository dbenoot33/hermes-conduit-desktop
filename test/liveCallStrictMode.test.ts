// @vitest-environment happy-dom
import { StrictMode, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string) => {
      if (method === 'POST' && String(path).includes('/gpt-live/session')) {
        sessions++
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
  saveCall: async (_profile: unknown, callId: string) => {
    saves.push(callId)
  }
}))

const saves: string[] = []
let gptChannel: { onmessage?: (event: { data: string }) => void }
/** What the GPT-Live call sent over its data channel. */
const gptSent: string[] = []
let sessions = 0
let peers = 0
let closedPeers = 0

let mints = 0
let opens = 0
let liveIds: string[] = []
let closed: string[] = []
afterEach(() => { vi.unstubAllGlobals() })
beforeEach(() => {
  sessions = 0
  saves.length = 0
  mints = 0
  opens = 0
  liveIds = []
  closed = []
  // Vitest 4 + Node can leave localStorage undefined even under happy-dom.
  if (typeof localStorage === 'undefined' || !localStorage) {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        clear: () => store.clear(),
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => { store.set(key, String(value)) },
        removeItem: (key: string) => { store.delete(key) },
        get length() { return store.size },
        key: (index: number) => [...store.keys()][index] ?? null
      }
    })
  }
  localStorage.clear()
  const track = { stop() {}, getSettings: () => ({}), label: 'mic' }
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
    close() {
      return Promise.resolve()
    }
  }
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = Context
  peers = 0
  closedPeers = 0
  vi.stubGlobal('Audio', class {
    paused = false
    volume = 1
    async play() {}
    pause() { this.paused = true }
  })
  class Peer {
    iceGatheringState = 'complete'
    connectionState = 'new'
    localDescription = { sdp: 'v=0' }
    constructor() {
      peers++
    }
    addTrack() {}
    createDataChannel() {
      const channel = { addEventListener() {}, close() {}, send(text: string) { gptSent.push(text) }, readyState: 'open' }
      gptChannel = channel as typeof channel & typeof gptChannel
      return channel
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0' }
    }
    async setLocalDescription() {}
    ontrack?: (event: { streams: unknown[] }) => void
    async setRemoteDescription() {
      this.ontrack?.({ streams: [{ getAudioTracks: () => [{ enabled: true, muted: false, readyState: 'live' }] }] })
    }
    addEventListener() {}
    getSenders() {
      return []
    }
    close() {
      closedPeers++
    }
  }
  ;(globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = Peer
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async () => {
      const id = `live-${++opens}`
      liveIds.push(id)
      return { ok: true, id }
    },
    liveOpenMinted: async () => {
      mints++
      const id = `live-${mints}`
      liveIds.push(id)
      return { ok: true, id }
    },
    liveClose: (id: string) => { closed.push(id) },
    liveSend: () => {},
    onLive: () => () => {},
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} })
  }
})

describe('a live call in a dev build (desktop#669)', () => {
  it.each([
    ['Gemini', 'GeminiLiveCall', {}],
    ['Qwen', 'GeminiLiveCall', { provider: 'qwen' }],
    ['Grok', 'GrokLiveCall', {}],
    ['Local', 'LocalLiveCall', {}]
  ])('opens %s once under StrictMode’s double mount', async (_label, name, extra) => {
    const path = `../src/renderer/src/components/${name}.tsx`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const Component = mod[name]!
    const host = document.createElement('div')
    const root = createRoot(host)
    const props = { chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, ...extra }
    act(() => root.render(createElement(StrictMode, null, createElement(Component as never, props))))
    for (let i = 0; i < 6; i++) await settle()
    // The first mount aborts before it opens anything; exactly one socket stays for the real call.
    expect(liveIds.length - closed.length).toBe(1)
    expect(opens + mints).toBe(liveIds.length)
    // The first run's teardown saved its empty call; the real call saves once more when it ends.
    const before = saves.length
    act(() => root.unmount())
    await settle()
    // Teardown closes the surviving socket, too.
    expect(closed).toEqual(liveIds)
    expect(saves.length).toBe(before + 1)
  })

  it('delivers a GPT Live request queued behind a turn that the call did not start', async () => {
    const path = '../src/renderer/src/components/GptLiveCall.tsx'
    const { GptLiveCall } = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    const onSay = vi.fn(async () => true)
    const draw = (running: boolean, turnsDone: number, lastReply = '') => createElement(GptLiveCall as never, {
      profile: 'default', chatId: 'c1', items: [], onSay, running, turnsDone, lastReply, onEnd: () => {}
    })
    try {
      gptSent.length = 0
      vi.useFakeTimers()
      act(() => root.render(draw(true, 0)))
      for (let i = 0; i < 6; i++) await settle()
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'session.started' }) }))
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'turn.done', turn: { role: 'user', transcript: 'Check the calendar' } }) }))
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'delegation.created', item: {
        id: 'd1', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'Check the calendar' }]
      } }) }))
      expect(onSay).not.toHaveBeenCalled()
      // The chat draws `running` false first and counts the finished turn a render later: the request waits for
      // the count, so that turn's reply isn't taken for the request's own.
      act(() => root.render(draw(false, 0, 'The earlier answer')))
      expect(onSay).not.toHaveBeenCalled()
      act(() => root.render(draw(false, 1, 'The earlier answer')))
      expect(onSay).toHaveBeenCalledExactlyOnceWith('Check the calendar', expect.any(Function))
      await settle()
      const told = () => gptSent.filter(text => text.includes('The earlier answer'))
      expect(told()).toEqual([])
      // Its own turn runs and ends: only now is a reply told on the delegation.
      act(() => root.render(draw(true, 1, 'The earlier answer')))
      act(() => root.render(draw(false, 1, 'The calendar is clear')))
      act(() => root.render(draw(false, 2, 'The calendar is clear')))
      await settle()
      const replies = () => gptSent.filter(text => text.includes('The calendar is clear'))
      expect(replies()).toHaveLength(0)
      act(() => { vi.advanceTimersByTime(2500) })
      expect(replies()).toHaveLength(1)
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'turn.done', turn: { role: 'assistant', transcript: 'The calendar is clear' } }) }))
      act(() => { vi.advanceTimersByTime(12000) })
      expect(replies()).toHaveLength(1)
      expect(told()).toEqual([])
      expect(onSay).toHaveBeenCalledOnce()
    } finally {
      act(() => root.unmount())
      vi.useRealTimers()
    }
  })

  it('sends a queued GPT Live request after a short wait when the finished turn is never counted', async () => {
    const path = '../src/renderer/src/components/GptLiveCall.tsx'
    const { GptLiveCall } = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    const onSay = vi.fn(async () => true)
    const draw = (running: boolean) => createElement(GptLiveCall as never, {
      profile: 'default', chatId: 'c1', items: [], onSay, running, turnsDone: 0, lastReply: '', onEnd: () => {}
    })
    try {
      act(() => root.render(draw(true)))
      for (let i = 0; i < 6; i++) await settle()
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'session.started' }) }))
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'turn.done', turn: { role: 'user', transcript: 'Check the weather' } }) }))
      act(() => gptChannel.onmessage!({ data: JSON.stringify({ type: 'delegation.created', item: {
        id: 'd2', type: 'delegation', target: 'client', content: [{ type: 'input_text', text: 'Check the weather' }]
      } }) }))
      vi.useFakeTimers()
      act(() => root.render(draw(false)))
      act(() => root.render(draw(false)))
      expect(onSay).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1_499) })
      expect(onSay).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(onSay).toHaveBeenCalledExactlyOnceWith('Check the weather', expect.any(Function))
    } finally {
      vi.useRealTimers()
      act(() => root.unmount())
    }
  })

  // Desktop issue 736: GPT-Live starts through WebRTC and a host session, not the relay socket.
  it('opens GPT-Live once under StrictMode’s double mount', async () => {
    const path = '../src/renderer/src/components/GptLiveCall.tsx'
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const host = document.createElement('div')
    const root = createRoot(host)
    const props = { profile: 'default', chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {} }
    act(() => root.render(createElement(StrictMode, null, createElement(mod.GptLiveCall as never, props))))
    for (let i = 0; i < 6; i++) await settle()
    // One host session and one live peer for the real call.
    expect(sessions).toBe(1)
    expect(peers - closedPeers).toBe(1)
    const before = saves.length
    act(() => root.unmount())
    await settle()
    expect(closedPeers).toBe(peers)
    expect(saves.length).toBe(before + 1)
  })
})
