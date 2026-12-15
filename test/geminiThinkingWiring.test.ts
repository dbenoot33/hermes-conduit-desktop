// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({}) },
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
// The model the host names on each connection (the plugin's CONDUIT_GEMINI_LIVE_MODEL).
let model = 'models/gemini-4-live'
let opens = 0

beforeEach(() => {
  listener = null
  sent = []
  opens = 0
  model = 'models/gemini-4-live'
  localStorage.clear()
  const track = { stop() {}, getSettings: () => ({}), label: 'mic' }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) }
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
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async () => {
      const id = `live-${++opens}`
      return { ok: true, id, model }
    },
    liveOpenMinted: async () => {
      const id = `live-${++opens}`
      return { ok: true, id, model }
    },
    liveClose: () => {},
    liveSend: (_id: string, frame: string) => void sent.push(frame),
    onLive: (heard: (event: Live) => void) => {
      listener = heard
      return () => {}
    },
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} }),
    browser: { voice: async () => ({ success: false, error: 'This chat has no browser beside it.' }) }
  }
})

const baseProps = { chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, requestChatId: 'c1' }

const mount = async () => {
  const path = '../src/renderer/src/components/GeminiLiveCall.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
  const root = createRoot(document.createElement('div'))
  const show = (props: Record<string, unknown>) => act(() => root.render(createElement(mod.GeminiLiveCall as never, { ...baseProps, ...props })))
  show({})
  for (let i = 0; i < 6; i++) await settle()
  return { root, show }
}

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 3; i++) await settle()
}
const frame = (body: unknown, id = 'live-1'): Live => ({ type: 'message', id, data: JSON.stringify(body) })
/** The call's 200 ms quiet check, given a few turns. */
const poll = async () => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 450))
  })
}
const turns = () => sent.filter(f => f.includes('"clientContent"'))
const setup = () => sent.find(f => f.includes('"setup"')) ?? ''
const answered = () => sent.filter(f => f.includes('"toolResponse"')).at(-1) ?? ''

// Eric, 2026-12-04 (desktop#1221): the Thinking wiring the pure helpers can't see.
describe('a Gemini Live call with a thinking model', () => {
  it('holds a queued update while the model still works, and sends it once idle', async () => {
    const { root, show } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    expect(setup()).toContain('"thinkingConfig":{"thinkingLevel":"HIGH"}')
    await hear(frame({ setupComplete: {} }))
    sent = []
    // The model works on after its last words: a queued update must wait for IDLE.
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS' } }))
    show({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await poll()
    expect(turns()).toEqual([])
    await hear(frame({ serverContent: { interactionStatus: 'IDLE' } }))
    await poll()
    expect(turns()).toHaveLength(1)
    expect(turns()[0]).toContain('picture')
    act(() => root.unmount())
  })

  it('lets go of a held update when the connection is replaced', async () => {
    const { root, show } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }))
    sent = []
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS' } }))
    show({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await poll()
    expect(turns()).toEqual([])
    // The socket drops mid-work: the new connection starts idle, so the update is not held by the old one.
    await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
    for (let i = 0; i < 6; i++) await settle()
    await hear({ type: 'open', id: 'live-2' })
    await hear(frame({ setupComplete: {} }, 'live-2'))
    await poll()
    expect(turns()).toHaveLength(1)
    expect(turns()[0]).toContain('picture')
    act(() => root.unmount())
  })

  it('re-derives Thinking from the host’s model on the new connection', async () => {
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    sent = []
    // The host now names an older model: no thinking setup, and scheduling stays on tool answers.
    model = 'models/gemini-3.8-live'
    await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
    for (let i = 0; i < 6; i++) await settle()
    await hear({ type: 'open', id: 'live-2' })
    // The setup frame itself must be sent, or the "no thinkingConfig" below passes vacuously.
    expect(setup()).toContain('"setup"')
    expect(setup()).not.toContain('thinkingConfig')
    await hear(frame({ setupComplete: {} }, 'live-2'))
    await hear(frame({ toolCall: { functionCalls: [{ id: 'call-1', name: 'read_last_reply', args: {} }] } }, 'live-2'))
    expect(answered()).toContain('"scheduling":"WHEN_IDLE"')
    act(() => root.unmount())
  })

  // Issue 4588: thinking that keeps saying it's checking and never calls a function hands off to a session without it.
  it('hands off to a session without thinking when the fillers come with no function call', async () => {
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    await hear(frame({ sessionResumptionUpdate: { newHandle: 'h-1', resumable: true } }, 'live-1'))
    await hear(frame({ serverContent: { inputTranscription: { text: 'check the traffic' } } }, 'live-1'))
    // One "let me check" is normal.
    await hear(frame({ serverContent: { outputTranscription: { text: 'Checking.' }, interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    for (let i = 0; i < 6; i++) await settle()
    expect(opens).toBe(1)
    // A second with no function call is the stall.
    sent = []
    await hear(frame({ serverContent: { outputTranscription: { text: 'Still checking.' }, interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    for (let i = 0; i < 6; i++) await settle()
    expect(opens).toBe(2)
    // The retiring connection's newer handle doesn't come back for the new setup to resume.
    await hear(frame({ sessionResumptionUpdate: { newHandle: 'h-2', resumable: true } }, 'live-1'))
    await hear({ type: 'open', id: 'live-2' })
    expect(setup()).toContain('"setup"')
    expect(setup()).not.toContain('thinkingConfig')
    expect(setup()).not.toContain('h-1')
    expect(setup()).not.toContain('h-2')
    await hear(frame({ setupComplete: {} }, 'live-2'))
    const recap = turns().at(-1) ?? ''
    expect(recap).toContain('never called a tool')
    expect(recap).toContain('User: check the traffic')
    // The new session runs in fast mode: its tool answers keep scheduling.
    await hear(frame({ toolCall: { functionCalls: [{ id: 'call-1', name: 'read_last_reply', args: {} }] } }, 'live-2'))
    expect(answered()).toContain('"scheduling":"WHEN_IDLE"')
    act(() => root.unmount())
  })

  it('stays on the thinking session when a function call comes before the fresh one takes over', async () => {
    const { thinkingStalledRecently } = await import('../src/renderer/src/state/geminiLive')
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    for (let i = 0; i < 6; i++) await settle()
    expect(opens).toBe(2)
    expect(thinkingStalledRecently('gemini-4-live')).toBe(true)
    await hear(frame({ toolCall: { functionCalls: [{ id: 'call-1', name: 'read_last_reply', args: {} }] } }, 'live-1'))
    expect(thinkingStalledRecently('gemini-4-live')).toBe(false)
    // The dropped handoff never takes over or gets a recap.
    sent = []
    await hear({ type: 'open', id: 'live-2' })
    await hear(frame({ setupComplete: {} }, 'live-2'))
    expect(turns().some(t => t.includes('never called a tool'))).toBe(false)
    act(() => root.unmount())
  })

  it('puts words heard while the fresh session set up in its recap', async () => {
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    for (let i = 0; i < 6; i++) await settle()
    await hear(frame({ serverContent: { inputTranscription: { text: 'are you there' } } }, 'live-1'))
    await hear({ type: 'open', id: 'live-2' })
    await hear(frame({ setupComplete: {} }, 'live-2'))
    expect(turns().at(-1) ?? '').toContain('User: are you there')
    act(() => root.unmount())
  })

  it('keeps thinking when its fillers come around a function call', async () => {
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    await hear(frame({ toolCall: { functionCalls: [{ id: 'call-1', name: 'read_last_reply', args: {} }] } }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    await hear(frame({ serverContent: { interactionStatus: 'IN_PROGRESS', turnComplete: true } }, 'live-1'))
    for (let i = 0; i < 6; i++) await settle()
    expect(opens).toBe(1)
    act(() => root.unmount())
  })

  it('starts without thinking for a day after it stalled on the model', async () => {
    const { noteThinkingStall, thinkingStalledRecently, STALL_REMEMBERED_MS } = await import('../src/renderer/src/state/geminiLive')
    noteThinkingStall('models/gemini-4-live')
    expect(thinkingStalledRecently('gemini-4-live')).toBe(true)
    expect(thinkingStalledRecently('gemini-4-live', Date.now() + STALL_REMEMBERED_MS + 1)).toBe(false)
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    expect(setup()).toContain('"setup"')
    expect(setup()).not.toContain('thinkingConfig')
    act(() => root.unmount())
  })

  it('strips scheduling from a tool answer for a thinking model', async () => {
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ setupComplete: {} }, 'live-1'))
    sent = []
    await hear(frame({ toolCall: { functionCalls: [{ id: 'call-1', name: 'read_last_reply', args: {} }] } }, 'live-1'))
    expect(answered()).toContain('"toolResponse"')
    expect(answered()).not.toContain('"scheduling"')
    act(() => root.unmount())
  })
})
