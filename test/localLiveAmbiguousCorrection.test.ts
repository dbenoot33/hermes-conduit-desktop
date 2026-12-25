// @vitest-environment happy-dom
// #2232 review: a Local Live correction whose delivery is ambiguous must say so,
// never report the definite FAILURE_LINE().
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { FAILURE_LINE, UNCONFIRMED_CHANGE } from '../src/renderer/src/state/localLive'

const rpcCalls: [string, Record<string, unknown>][] = []

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async () => ({}),
    rpc: async (method: string, params: Record<string, unknown>) => {
      rpcCalls.push([method, params])
      if (method === 'session.redirect' || method === 'session.steer') {
        return { status: 'rejected', authority_epoch: 'epoch-1' }
      }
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

let listener: ((event: { id: string; type: string; data?: string }) => void) | null = null
let frames: { id: string; frame: string }[] = []

beforeEach(() => {
  rpcCalls.length = 0
  listener = null
  frames = []
  localStorage.clear()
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
    liveOpen: async () => ({ ok: true, id: 'live-1' }),
    liveClose: () => {},
    liveSend: (id: string, frame: string) => void frames.push({ id, frame }),
    onLive: (heard: typeof listener) => {
      listener = heard
      return () => {}
    },
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} }),
    httpCancel: () => {}
  }
})

const saidFor = (turnId: string) =>
  frames
    .map(entry => JSON.parse(entry.frame) as { type: string; turn_id?: string; text?: string })
    .filter(frame => frame.type === 'conduit.turn.delta' && frame.turn_id === turnId)
    .map(frame => frame.text)
    .join('')

describe('Local Live ambiguous correction', () => {
  it('speaks the unconfirmed warning, not FAILURE_LINE, when a running turn may have taken it', async () => {
    const path = '../src/renderer/src/components/LocalLiveCall.tsx'
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const onSay = vi.fn()
    const baseProps = { profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay, running: false, turnsDone: 0, lastReply: '', onEnd: () => {} }
    const host = document.createElement('div')
    const root = createRoot(host)
    const draw = (running: boolean) => createElement(mod.LocalLiveCall as never, { ...baseProps, running })
    act(() => root.render(draw(false)))
    for (let i = 0; i < 6; i++) await settle()
    frames = []
    act(() => listener!({ id: 'live-1', type: 'message', data: JSON.stringify({ type: 'conduit.turn', turn_id: 't1', text: 'Make it Friday' }) }))
    for (let i = 0; i < 6; i++) await settle()
    expect(onSay).toHaveBeenCalledWith('Make it Friday')

    act(() => root.render(draw(true)))
    for (let i = 0; i < 6; i++) await settle()
    act(() => listener!({ id: 'live-1', type: 'message', data: JSON.stringify({ type: 'conduit.turn', turn_id: 't2', text: 'Change it to Friday' }) }))
    for (let i = 0; i < 6; i++) await settle()

    expect(rpcCalls).toContainEqual(['session.redirect', expect.objectContaining({ session_id: 's', text: 'Change it to Friday' })])
    expect(saidFor('t2')).toBe(UNCONFIRMED_CHANGE())
    expect(saidFor('t2')).not.toBe(FAILURE_LINE())
    act(() => root.unmount())
  })
})
