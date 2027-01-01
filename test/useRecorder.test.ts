// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useRecorder, MAX_RECORDING_S } from '../src/renderer/src/state/useRecorder'

const { liveMock, availableMock } = vi.hoisted(() => ({ liveMock: vi.fn(), availableMock: vi.fn(() => true) }))
vi.mock('../src/renderer/src/state/liveDictation', () => ({ LIVE_SAMPLE_RATE: 16000, liveDictation: liveMock, liveDictationAvailable: availableMock }))

let root: Root
let hook: ReturnType<typeof useRecorder>
let failure: string
const tracks: { stop: ReturnType<typeof vi.fn> }[] = []
const recorders: Recorder[] = []
const contexts: Context[] = []

function check(stage: string) {
  if (failure === stage) throw new Error(stage)
}
class Recorder {
  static isTypeSupported() { return true }
  state = 'inactive'
  onstop: (() => void) | null = null
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  constructor() { check('recorder'); recorders.push(this) }
  start() { check('start'); this.state = 'recording' }
  stop() { this.state = 'inactive' }
}
class Context {
  sampleRate: number
  options: { sampleRate?: number } | undefined
  tap = {
    onaudioprocess: null as ((event: { inputBuffer: { getChannelData: () => Float32Array } }) => void) | null,
    connect: () => ({ connect: vi.fn() })
  }
  createScriptProcessor() { return this.tap }
  createGain() { return { gain: { value: 1 } } }
  async resume() {}
  close = vi.fn(async () => {})
  constructor(options?: { sampleRate?: number }) {
    check('context')
    this.options = options
    this.sampleRate = options?.sampleRate ?? 48000
    contexts.push(this)
  }
  createAnalyser() { return { fftSize: 0 } }
  createMediaStreamSource() { return { connect: () => check('connect') } }
}
function Probe() {
  hook = useRecorder()
  return null
}
beforeEach(() => {
  liveMock.mockReset()
  availableMock.mockReset()
  availableMock.mockReturnValue(true)
  failure = ''
  tracks.length = contexts.length = recorders.length = 0
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('MediaRecorder', Recorder)
  vi.stubGlobal('AudioContext', Context)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => {
    const track = { stop: vi.fn() }
    tracks.push(track)
    return { getTracks: () => [track] }
  } } })
  root = createRoot(document.createElement('div'))
  act(() => root.render(createElement(Probe)))
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each(['recorder', 'context', 'connect', 'start'])('releases acquired audio on %s failure and allows retry', async stage => {
  failure = stage
  let started: boolean | undefined
  await act(async () => { started = await hook.start() })
  expect(tracks[0]!.stop).toHaveBeenCalledOnce()
  for (const context of contexts) expect(context.close).toHaveBeenCalledOnce()
  expect(started).toBe(false)
  expect(hook.recording).toBe(false)
  expect(hook.error).toBe(stage)
  failure = ''
  await act(async () => { expect(await hook.start()).toBe(true) })
  expect(hook.recording).toBe(true)
  act(() => hook.cancel())
  expect(tracks[1]!.stop).toHaveBeenCalledOnce()
})

it('ignores a queued stop from a cancelled recorder while a new clip finishes', async () => {
  await act(async () => { await hook.start() })
  const oldStop = recorders[0]!.onstop!
  const first = hook.stop()
  act(() => hook.cancel())
  expect(await first).toBeNull()
  await act(async () => { await hook.start() })
  const second = hook.stop()
  act(() => oldStop())
  expect(tracks[1]!.stop).not.toHaveBeenCalled()
  expect(hook.recording).toBe(true)
  recorders[1]!.ondataavailable!({ data: new Blob(['new']) })
  act(() => recorders[1]!.onstop!())
  expect(await (await second)?.blob.text()).toBe('new')
  expect(tracks[1]!.stop).toHaveBeenCalledOnce()
  expect(contexts[1]!.close).toHaveBeenCalledOnce()
  expect(hook.recording).toBe(false)
})

it('discards a stream that arrives after cancellation', async () => {
  await act(async () => {
    const start = hook.start()
    hook.cancel()
    await start
  })
  expect(tracks[0]!.stop).toHaveBeenCalledOnce()
  expect(recorders).toHaveLength(0)
})

it('streams to Hermes while it records, at the stream’s rate, only from the recording that owns the tap', async () => {
  const streams: { push: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; heardSeconds: number }[] = []
  liveMock.mockImplementation(() => {
    const live = { push: vi.fn(), end: vi.fn(async () => 'live words'), cancel: vi.fn(), heardSeconds: 0 }
    streams.push(live)
    return live
  })
  await act(async () => { await hook.start({ live: { host: 'https://h.test', profile: 'furina' } }) })
  expect(liveMock).toHaveBeenCalledWith({ host: 'https://h.test', profile: 'furina' })
  expect(contexts[0]!.options).toEqual({ sampleRate: 16000 })
  const send = contexts[0]!.tap.onaudioprocess!
  const samples = new Float32Array([0.2])
  const event = { inputBuffer: { getChannelData: () => samples } }
  send(event)
  expect(streams[0]!.push).toHaveBeenCalledWith(samples)
  act(() => hook.cancel())
  expect(streams[0]!.cancel).toHaveBeenCalledOnce()
  send(event)
  expect(streams[0]!.push).toHaveBeenCalledOnce()

  // A recording whose stream heard all of it carries the live words; one whose capture stalled doesn't.
  await act(async () => { await hook.start({ live: { profile: 'furina' } }) })
  streams[1]!.heardSeconds = 99
  const whole = hook.stop()
  recorders[1]!.ondataavailable!({ data: new Blob(['a']) })
  act(() => recorders[1]!.onstop!())
  await expect((await whole)?.live).resolves.toBe('live words')

  await act(async () => { await hook.start({ live: { profile: 'furina' } }) })
  vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 5000)
  const stalled = hook.stop()
  recorders[2]!.ondataavailable!({ data: new Blob(['b']) })
  act(() => recorders[2]!.onstop!())
  expect((await stalled)?.live).toBeUndefined()
  expect(streams[2]!.cancel).toHaveBeenCalled()
})

it('a profile with no live speech to text records only', async () => {
  availableMock.mockReturnValue(false)
  await act(async () => { await hook.start({ live: { profile: 'zhongli' } }) })
  expect(liveMock).not.toHaveBeenCalled()
  expect(contexts[0]!.options).toBeUndefined()
})

it('hands a recording the length cap stopped to onCapped instead of dropping it', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] })
  try {
    const capped: { blob: Blob }[] = []
    await act(async () => { await hook.start({ onCapped: (recording) => { capped.push(recording) } }) })
    recorders[0]!.ondataavailable!({ data: new Blob(['long']) })
    await act(async () => { vi.advanceTimersByTime(MAX_RECORDING_S * 1000 + 250) })
    expect(recorders[0]!.state).toBe('inactive')
    act(() => recorders[0]!.onstop!())
    expect(capped).toHaveLength(1)
    expect(await capped[0]!.blob.text()).toBe('long')
    expect(hook.recording).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('waits for a voice without recording, then records from just before it, streaming what it kept', async () => {
  const live = { push: vi.fn(), end: vi.fn(async () => 'live words'), cancel: vi.fn(), heardSeconds: 99 }
  liveMock.mockReturnValue(live)
  const onVoice = vi.fn()
  await act(async () => { await hook.start({ onVoice }) })
  expect(hook.recording).toBe(false)
  expect(recorders).toHaveLength(0)
  const hear = (level: number, blocks: number) => {
    for (let i = 0; i < blocks; i++) contexts[0]!.tap.onaudioprocess!({ inputBuffer: { getChannelData: () => new Float32Array(1024).fill(level) } })
  }
  hear(0, 100)
  expect(onVoice).not.toHaveBeenCalled()
  hear(0.2, 6)
  expect(onVoice).toHaveBeenCalled()
  expect(liveMock).not.toHaveBeenCalled()
  act(() => void expect(hook.take({ profile: 'furina' })).toBe(true))
  expect(hook.recording).toBe(true)
  // About a second and a half kept, not all 6.8 s.
  const kept = live.push.mock.calls.length
  expect(kept).toBeGreaterThan(20)
  expect(kept).toBeLessThan(26)
  hear(0.2, 10)
  expect(live.push).toHaveBeenCalledTimes(kept + 10)
  let clip: Awaited<ReturnType<typeof hook.stop>> = null
  await act(async () => { clip = await hook.stop() })
  expect(clip!.mime).toBe('audio/wav')
  expect(clip!.blob.size).toBe(44 + (kept + 10) * 1024 * 2)
  await expect(clip!.live).resolves.toBe('live words')
  expect(tracks[0]!.stop).toHaveBeenCalledOnce()
  expect(hook.take()).toBe(false)
})

it('lets go of a microphone nobody talked into', async () => {
  await act(async () => { await hook.start({ onVoice: vi.fn() }) })
  act(() => hook.cancel())
  expect(tracks[0]!.stop).toHaveBeenCalledOnce()
  expect(hook.take()).toBe(false)
  await act(async () => { await hook.start() })
  expect(hook.recording).toBe(true)
})
