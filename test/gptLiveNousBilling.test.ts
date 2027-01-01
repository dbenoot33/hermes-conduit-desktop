// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fakeLiveCalls, gptChannels, peers } from './liveCallScreens'
import { settle } from './hookHarness'
import { gptLiveBilling, gptLiveVoice, setGptLiveBilling, setGptLiveVoice, type Billing } from '../src/renderer/src/state/gptLive'

// A call on Nous credits is billed until the host closes it: every way a session ends has to tell the host, once.

const posts: { path: string; body: Record<string, unknown> }[] = []
let offline = 0
let answer: () => Promise<unknown> = async () => ({})
const releases = () => posts.filter(post => post.path.includes('/gpt-live/release')).map(post => post.body.release_id)
const starts = () => posts.filter(post => post.path.includes('/gpt-live/session')).map(post => post.body)

vi.mock('../src/renderer/src/gateway', async original => ({
  ...(await original<typeof import('../src/renderer/src/gateway')>()),
  gateway: {
    http: async (method: string, path: string, body?: unknown) => {
      if (method !== 'POST' || !path.includes('/gpt-live/')) return {}
      posts.push({ path, body: (typeof body === 'function' ? body() : body) as Record<string, unknown> })
      if (path.includes('/gpt-live/session')) return answer()
      if (offline > 0) {
        offline -= 1
        throw new Error('No network.')
      }
      return { ok: true }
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
  saveCall: async () => {}
}))

const answered = (auth: Billing) => async () => ({ ok: true, auth, transport: { type: 'webrtc', sdp: 'v=0 answer' }, briefing_applied: true })

beforeEach(() => {
  fakeLiveCalls()
  posts.length = 0
  offline = 0
  answer = answered('nous')
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function startCall(billing: Billing) {
  setGptLiveBilling(billing)
  const path = '../src/renderer/src/components/GptLiveCall'
  const { GptLiveCall } = (await import(/* @vite-ignore */ path)) as { GptLiveCall: unknown }
  const host = document.createElement('div')
  const root = createRoot(host)
  const props = { host: '', profile: 'work', chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {} }
  act(() => root.render(createElement(GptLiveCall as never, props)))
  for (let i = 0; i < 6; i++) await settle()
  return { host, root }
}

it('says the call is on Nous credits and closes it at hang-up, once', async () => {
  const { host, root } = await startCall('nous')
  expect(starts()).toHaveLength(1)
  expect(starts()[0]).toMatchObject({ billing: 'nous', start_id: expect.any(String) })
  expect(host.textContent).toContain('Nous credits · billed per second')
  act(() => gptChannels[0]!.onmessage?.({ data: JSON.stringify({ type: 'session.started' }) }))
  expect(releases()).toEqual([])
  act(() => (host.querySelector('.voice-call-round.end') as HTMLButtonElement).click())
  act(() => root.unmount())
  expect(releases()).toEqual([starts()[0]!.start_id])
  expect(posts.at(-1)!.path).toContain('profile=work')
})

it('closes a call hung up before the host answered, and one the host started on another path', async () => {
  answer = () => new Promise(() => {})
  const waiting = await startCall('nous')
  act(() => waiting.root.unmount())
  expect(releases()).toEqual([starts()[0]!.start_id])

  posts.length = 0
  answer = answered('subscription')
  const refused = await startCall('nous')
  expect(refused.host.textContent).toContain('Hermes did not start GPT-Live on Nous credits')
  expect(peers.at(-1)!.closed).toBe(true)
  expect(releases()).toEqual([starts()[0]!.start_id])
  act(() => refused.root.unmount())
})

it('closes the dropped session before a reconnect opens another, on the billing the call started on', async () => {
  const { root } = await startCall('nous')
  act(() => gptChannels[0]!.onmessage?.({ data: JSON.stringify({ type: 'session.started' }) }))
  setGptLiveBilling('subscription')
  const peer = peers[0] as unknown as { connectionState: string; onconnectionstatechange: () => void }
  act(() => {
    peer.connectionState = 'failed'
    peer.onconnectionstatechange()
  })
  await act(async () => {
    await vi.waitFor(() => expect(starts()).toHaveLength(2), { interval: 5 })
  })
  const [first, second] = starts()
  expect(second).toMatchObject({ billing: 'nous' })
  expect(second!.start_id).not.toBe(first!.start_id)
  expect(releases()).toEqual([first!.start_id])
  act(() => root.unmount())
  expect(releases()).toEqual([first!.start_id, second!.start_id])
})

it('tells the host again when the network was gone at hang-up', async () => {
  const { root } = await startCall('nous')
  vi.useFakeTimers()
  offline = 2
  act(() => root.unmount())
  await vi.advanceTimersByTimeAsync(60_000)
  const id = starts()[0]!.start_id
  expect(releases()).toEqual([id, id, id])
})

it('stops telling the host after its last try', async () => {
  const { root } = await startCall('nous')
  vi.useFakeTimers()
  offline = 99
  act(() => root.unmount())
  await vi.advanceTimersByTimeAsync(24_000)
  expect(releases()).toHaveLength(4) // at hang-up, then after 2, 6 and 15 seconds
  await vi.advanceTimersByTimeAsync(600_000)
  expect(releases()).toHaveLength(4)
})

it('has nothing to close on the ChatGPT plan or the API key', async () => {
  for (const billing of ['subscription', 'api'] as const) {
    posts.length = 0
    answer = answered(billing)
    const { root } = await startCall(billing)
    act(() => root.unmount())
    expect(starts()[0]).not.toHaveProperty('start_id')
    expect(starts()[0]).toMatchObject({ billing })
    expect(releases()).toEqual([])
  }
})

it('keeps each billing its own voice and reads an unknown billing as the ChatGPT plan', () => {
  setGptLiveVoice('api', 'marin')
  setGptLiveVoice('nous', 'gleam')
  expect([gptLiveVoice('subscription'), gptLiveVoice('api'), gptLiveVoice('nous')]).toEqual(['', 'marin', 'gleam'])
  setGptLiveBilling('nous')
  expect(gptLiveBilling()).toBe('nous')
  localStorage.setItem('conduit.gptLiveBilling', 'someone-else')
  expect(gptLiveBilling()).toBe('subscription')
})
