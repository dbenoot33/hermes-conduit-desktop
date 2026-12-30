// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

// Issue 2056 (leftover from #2054's reviews): a "Job 2: …" follow-up that Hermes took in goes out as
// commentary, never speakable (issue 2041: the voice spoke as a messenger after its own acknowledgement);
// a not-sent or failed one stays speakable so the voice tells the user.

let redirect: (sessionId: string) => unknown = () => ({ status: 'redirected' })
/** The session a background job's chat gets; none, and it can't start. */
let session: string | null = null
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
      if (method === 'session.redirect' || method === 'session.steer') return redirect(String(params.session_id ?? ''))
      if (method === 'session.create' && session) return { session_id: session }
      return {}
    }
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
const LEDGER_KEY = 'conduit.voiceJobs.v1'

beforeEach(() => {
  peers.length = 0
  channels.length = 0
  rpcCalls.length = 0
  session = null
  redirect = () => ({ status: 'redirected' })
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

// A running job an earlier call in this chat left: the call restores it from its saved ledger (VoiceJobs.keepWith).
const seedRunningJob = () =>
  localStorage.setItem(
    LEDGER_KEY,
    JSON.stringify([
      {
        profile: 'default',
        chat: 'c1',
        title: 'Book a table',
        stored: 'stored1',
        sid: 's1',
        sentAt: Date.now() - 1000,
        status: 'running'
      }
    ])
  )

const deliver = (channel: Channel, message: Record<string, unknown>) => act(() => channel.onmessage?.({ data: JSON.stringify(message) }))
const delegate = (channel: Channel, id: string, text: string) =>
  deliver(channel, {
    type: 'delegation.created',
    item: { type: 'delegation', target: 'client', id, content: [{ type: 'input_text', text }] }
  })
/** What the call appended for one delegation, with the channel it went out on. */
const appends = (channel: Channel, id: string) =>
  channel.sent
    .map(text => JSON.parse(text) as Record<string, unknown>)
    .filter(m => m.delegation_item_id === id || m.delegation_id === id)
    .map(m => ({
      channel: typeof m.channel === 'string' ? m.channel : null,
      text: typeof m.content === 'string' ? m.content : ((m.content as { text?: string }[] | undefined)?.[0]?.text ?? '')
    }))

async function startCall(onSay: (text: string, contextLeft?: () => void) => unknown = () => {}, more: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/GptLiveCall'
  const mod = (await import(/* @vite-ignore */ path)) as { GptLiveCall: unknown }
  const host = document.createElement('div')
  const root = createRoot(host)
  const props = { profile: 'default', chatId: 'c1', items: [], onSay, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, ...more }
  act(() => root.render(createElement(mod.GptLiveCall as never, props)))
  for (let i = 0; i < 6; i++) await settle()
  return { host, root }
}

describe("GPT-Live's job follow-ups (issue 2041)", () => {
  it('puts a "Job 1:" handed over before its transcript into the job, once the words themselves change it (hermes-conduit issue 5128)', async () => {
    seedRunningJob()
    const { root } = await startCall()
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    for (const [id, said] of [['early', 'Actually, make it Alex.'], ['room', 'Can you pass the salt?']] as const) {
      deliver(channel, { type: 'input_audio_buffer.speech_started' })
      delegate(channel, id, 'Job 1: change the name to Alex')
      deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: said } })
      for (let i = 0; i < 6; i++) await settle()
    }
    const changes = rpcCalls.filter(([method]) => method === 'session.redirect' || method === 'session.steer')
    expect(changes).toEqual([['session.redirect', expect.objectContaining({ session_id: 's1', text: '(voice) Actually, make it Alex.' })]])
    act(() => root.unmount())
  })

  it('sends a taken-in "Job 1:" follow-up as commentary, never speakable', async () => {
    seedRunningJob()
    redirect = () => ({ status: 'redirected' })
    const { root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'make it Alex' } })
    delegate(channels[0]!, 'd1', 'Job 1: make it Alex')
    for (let i = 0; i < 6; i++) await settle()

    // A new id with no speech, a replay racing the next utterance, and a
    // model-supplied marker on room talk can never interrupt it again.
    delegate(channels[0]!, 'repeat', 'Job 1: use Alex instead')
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'Can you pass the salt?' } })
    delegate(channels[0]!, 'd1', 'Job 1: cancel that')
    delegate(channels[0]!, 'room', 'Job 1: cancel that')
    await settle()
    expect(rpcCalls.filter(([method]) => method === 'session.redirect' || method === 'session.steer')).toHaveLength(1)
    const sent = appends(channels[0]!, 'd1')
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.every(m => m.channel === 'commentary')).toBe(true)
    expect(sent.map(m => m.text).join(' ')).toContain('changes course now')
    expect(rpcCalls).toContainEqual(['session.redirect', expect.objectContaining({ session_id: 's1', text: '(voice) make it Alex' })])
    act(() => root.unmount())
  })

  it('steers additions once and never escalates a possibly delivered authority rejection', async () => {
    seedRunningJob()
    redirect = () => ({ status: 'rejected', execution_generation: 7 })
    const { root } = await startCall()
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: 'Also include parking' } })
    delegate(channel, 'extra', 'Add to job 1: include parking')
    for (let i = 0; i < 6; i++) await settle()
    expect(rpcCalls.filter(([method]) => method === 'session.redirect' || method === 'session.steer')).toEqual([
      ['session.steer', expect.objectContaining({ text: '(voice) Also include parking' })]
    ])
    expect(appends(channel, 'extra')[0]?.text).toContain('may have reached')
    act(() => root.unmount())
  })

  it('sends an "and … too" reschedule as a correction, not an additive steer (#2250)', async () => {
    seedRunningJob()
    redirect = () => ({ status: 'redirected' })
    const { root } = await startCall()
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: 'And move it to Friday too.' } })
    delegate(channel, 'move', 'Job 1: change it to Friday')
    for (let i = 0; i < 6; i++) await settle()
    expect(rpcCalls.filter(([method]) => method === 'session.redirect' || method === 'session.steer')).toEqual([
      ['session.redirect', expect.objectContaining({ session_id: 's1', text: '(voice) And move it to Friday too.' })]
    ])
    expect(appends(channel, 'move')[0]?.text).toContain('changes course now')
    act(() => root.unmount())
  })

  it('keeps an unconfirmed redirect separate from a refusal in both Live paths', async () => {
    redirect = () => ({ status: 'rejected', authority_epoch: 'epoch' })
    const { correctTurn, UNCONFIRMED_CHANGE } = await import('../src/renderer/src/state/localLive')
    expect(await correctTurn('s1', 'Change it to Friday')).toBe('unconfirmed')
    expect(UNCONFIRMED_CHANGE()).toContain('may already have received')
    expect(rpcCalls.map(([method]) => method)).toEqual(['session.redirect'])
  })

  it('keeps a not-sent or failed follow-up speakable', async () => {
    seedRunningJob()
    redirect = () => ({ status: 'rejected' })
    const { root } = await startCall()
    deliver(channels[0]!, { type: 'session.started' })
    // Hermes says nothing was running to take the words.
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'make it Alex' } })
    delegate(channels[0]!, 'd1', 'Job 1: make it Alex')
    for (let i = 0; i < 6; i++) await settle()
    // No such job at all.
    deliver(channels[0]!, { type: 'turn.done', turn: { role: 'user', transcript: 'make it Alex' } })
    delegate(channels[0]!, 'd2', 'Job 9: make it Alex')
    for (let i = 0; i < 6; i++) await settle()

    const notSent = appends(channels[0]!, 'd1')
    expect(notSent.length).toBeGreaterThan(0)
    expect(notSent.every(m => m.channel === 'speakable')).toBe(true)
    expect(notSent.map(m => m.text).join(' ')).toContain('had already finished')
    const unknown = appends(channels[0]!, 'd2')
    expect(unknown.length).toBeGreaterThan(0)
    expect(unknown.every(m => m.channel === 'speakable')).toBe(true)
    expect(unknown.map(m => m.text).join(' ')).toContain('Unknown job_id')
    act(() => root.unmount())
  })
})

describe('words a GPT-Live delegation took without Hermes getting them', () => {
  it('go with the next request as context, once', async () => {
    const asked: string[] = []
    const { root } = await startCall(text => (asked.push(text), new Promise(() => {})))
    const channel = channels[0]!
    const say = async (id: string, transcript: string, text: string) => {
      deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript } })
      delegate(channel, id, text)
      for (let i = 0; i < 6; i++) await settle()
    }
    deliver(channel, { type: 'session.started' })
    await say('d1', 'The garden gets three raised beds. Did we talk about it before?', 'Find chat: garden')
    expect(asked).toEqual([])
    await say('d2', 'Summarise it and save a brief.', 'Summarise it and save a brief.')
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatch(/^Summarise it and save a brief\.\n\n\[Recent voice conversation, for context only\./)
    expect(asked[0]).toContain('User (handled separately): The garden gets three raised beds. Did we talk about it before?')
    session = 's9'
    // Taken: a job after it doesn't bring them again.
    await say('d3', 'In the background, look into the roof.', 'In the background, look into the roof.')
    const prompts = rpcCalls.filter(([method]) => method === 'prompt.submit').map(([, params]) => String(params.text))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).not.toContain('raised beds')
    act(() => root.unmount())
  })

  it.each(['straight to the workstream', 'through the queue'])('wait for the next request when a workstream took only the answer, %s', async way => {
    const asked: string[] = []
    let alone = true
    const direct = way === 'straight to the workstream'
    const { root } = await startCall(
      async (text, contextLeft) => {
        asked.push(text)
        if (alone) contextLeft?.()
        return true
      },
      {
        sendToCallWorkstream: async (text: string) => {
          if (!direct) return null
          asked.push(text)
          return { message: 'Sent.', passedOn: true, ...(alone ? { leftContext: true } : {}) }
        }
      }
    )
    const channel = channels[0]!
    const say = async (id: string, transcript: string, text = transcript) => {
      deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript } })
      delegate(channel, id, text)
      for (let i = 0; i < 6; i++) await settle()
    }
    deliver(channel, { type: 'session.started' })
    await say('d1', 'The garden gets three raised beds.', 'Find chat: garden')
    await say('d2', 'Use the second plan.')
    alone = false
    session = 's9'
    // A job, which doesn't wait for the chat's reply.
    await say('d3', 'In the background, write up the garden.')
    const prompts = rpcCalls.filter(([method]) => method === 'prompt.submit').map(([, params]) => String(params.text))
    const next = direct ? asked[1] : prompts[0]
    expect(next).toContain('write up the garden.')
    expect(next).toContain('User (handled separately): The garden gets three raised beds.')
    expect(next).not.toContain('second plan')
    act(() => root.unmount())
  })

  it('go with a retry when the chat turned the request down', async () => {
    const asked: string[] = []
    let answer: (sent: boolean) => void = () => {}
    const { root } = await startCall(text => (asked.push(text), new Promise<boolean>(resolve => (answer = resolve))))
    const channel = channels[0]!
    const say = async (id: string, transcript: string) => {
      deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript } })
      delegate(channel, id, transcript)
      for (let i = 0; i < 6; i++) await settle()
    }
    deliver(channel, { type: 'session.started' })
    await say('d1', 'Write up the pond with the wooden bridge.')
    answer(false)
    for (let i = 0; i < 6; i++) await settle()
    await say('d2', 'Try that again.')
    expect(asked).toHaveLength(2)
    expect(asked[1]).toContain('User (handled separately): Write up the pond with the wooden bridge.')
    act(() => root.unmount())
  })

  it('bring what the voice said too', async () => {
    const asked: string[] = []
    const { root } = await startCall(text => (asked.push(text), new Promise(() => {})))
    const channel = channels[0]!
    deliver(channel, { type: 'session.started' })
    deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: 'What would a pond need?' } })
    deliver(channel, { type: 'turn.done', turn: { role: 'assistant', transcript: 'A liner, a pump and two metres of depth.' } })
    deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript: 'Save a brief of that.' } })
    delegate(channel, 'd1', 'Save a brief of that.')
    for (let i = 0; i < 6; i++) await settle()
    expect(asked[0]).toContain('User: What would a pond need?\nAssistant: A liner, a pump and two metres of depth.\n')
    act(() => root.unmount())
  })

  it('go with the retry of a background job that could not start', async () => {
    const { root } = await startCall()
    const channel = channels[0]!
    const say = async (id: string, transcript: string) => {
      deliver(channel, { type: 'turn.done', turn: { role: 'user', transcript } })
      delegate(channel, id, transcript)
      for (let i = 0; i < 6; i++) await settle()
    }
    deliver(channel, { type: 'session.started' })
    // The mocked session.create names no session: the job fails before Hermes has a word of it.
    await say('d1', 'In the background, write up the pond with the wooden bridge.')
    session = 's9'
    await say('d2', 'Try that again in the background.')
    const prompts = rpcCalls.filter(([method]) => method === 'prompt.submit').map(([, params]) => String(params.text))
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('Try that again in the background.')
    expect(prompts[0]).toContain('User (handled separately): In the background, write up the pond with the wooden bridge.')
    act(() => root.unmount())
  })
})
