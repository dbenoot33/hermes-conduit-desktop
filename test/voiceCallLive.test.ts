// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Hermes' live words for the next turn (liveDictation.ts), or none: the upload's then.
const state = vi.hoisted(() => ({ liveNext: undefined as Promise<string | null> | undefined }))
const mocks = vi.hoisted(() => ({
  onLevel: vi.fn(() => () => undefined),
  start: vi.fn(async (_options?: unknown) => true),
  stop: vi.fn(async () => ({ blob: new Blob(['test']), mime: 'audio/webm', duration: 1, live: state.liveNext })),
  cancel: vi.fn(),
  blobToBase64: vi.fn(async () => 'dGVzdA=='),
  transcribe: vi.fn(async () => 'uploaded words')
}))

vi.mock('../src/renderer/src/state/useRecorder', () => ({
  useRecorder: () => ({
    recording: true,
    elapsed: 0,
    error: null,
    onLevel: mocks.onLevel,
    start: mocks.start,
    stop: mocks.stop,
    cancel: mocks.cancel
  })
}))
// The real heardWords, its upload and live corrections' vocabulary stubbed.
vi.mock('../src/renderer/src/state/voice', async original => {
  const real = await original<typeof import('../src/renderer/src/state/voice')>()
  return { ...real, blobToBase64: mocks.blobToBase64, transcribe: mocks.transcribe }
})
vi.mock('../src/renderer/src/state/dictationVocabulary', () => ({
  vocabularyReady: async () => undefined,
  applyCorrections: (text: string) => text
}))

let VoiceCall: (props: Record<string, unknown>) => null
let host: HTMLElement
let root: Root
const onSay = vi.fn()
const key = (kind: string) => new KeyboardEvent(kind, { key: ' ', bubbles: true, cancelable: true })
const mic = () => host.querySelector<HTMLButtonElement>('.voice-call-round')!

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(async () => {
  localStorage.clear()
  localStorage.setItem('conduit.voice.pushToTalk', 'on')
  state.liveNext = undefined
  for (const mock of [mocks.start, mocks.stop, mocks.cancel, mocks.transcribe, mocks.blobToBase64]) mock.mockClear()
  onSay.mockClear()
  const component = '../src/renderer/src/components/VoiceCall.tsx'
  ;({ VoiceCall } = (await import(/* @vite-ignore */ component)) as { VoiceCall: typeof VoiceCall })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root.render(
      createElement(VoiceCall, {
        profile: 'furina',
        onSay,
        running: false,
        turnsDone: 0,
        lastReply: null,
        onStop: () => undefined,
        onEnd: () => undefined
      })
    )
  })
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
})

/** Holds the microphone button down and lets go: one Classic turn. */
async function oneTurn() {
  await act(async () => { mic().dispatchEvent(key('keydown')) })
  await act(async () => { mic().dispatchEvent(key('keyup')) })
}

describe('Classic call turns take Hermes’ live words', () => {
  it('streams each turn and sends the words Hermes heard live, with no upload', async () => {
    expect(mocks.start).not.toHaveBeenCalled()
    state.liveNext = Promise.resolve('what Hermes heard')
    await oneTurn()
    expect(mocks.start).toHaveBeenCalledTimes(1)
    const options = mocks.start.mock.calls[0]?.[0] as { live?: { host?: string; profile?: string; onPartial?: unknown } }
    expect(options.live).toEqual({ host: '', profile: 'furina', onPartial: expect.any(Function) })
    expect(mocks.stop).toHaveBeenCalledTimes(1)
    expect(onSay).toHaveBeenCalledWith('what Hermes heard')
    expect(mocks.transcribe).not.toHaveBeenCalled()
  })

  it('uploads the recording only when the live words did not come', async () => {
    state.liveNext = Promise.resolve(null)
    await oneTurn()
    expect(mocks.transcribe).toHaveBeenCalledTimes(1)
    expect(mocks.blobToBase64).toHaveBeenCalledTimes(1)
    expect(onSay).toHaveBeenCalledWith('uploaded words')
  })
})
