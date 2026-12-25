// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ liveNext: undefined as Promise<string | null> | undefined }))
const mocks = vi.hoisted(() => ({
  start: vi.fn(async () => true),
  stop: vi.fn(async () => ({ blob: new Blob(['test']), mime: 'audio/webm', duration: 1, live: state.liveNext })),
  cancel: vi.fn(),
  transcribe: vi.fn(async () => 'scroll down')
}))
vi.mock('../src/renderer/src/state/useRecorder', () => ({ useRecorder: () => mocks }))
// The real heardWords, its upload and live corrections' vocabulary stubbed.
vi.mock('../src/renderer/src/state/voice', async original => {
  const real = await original<typeof import('../src/renderer/src/state/voice')>()
  return { ...real, blobToBase64: () => 'test', transcribe: mocks.transcribe }
})
vi.mock('../src/renderer/src/state/dictationVocabulary', () => ({
  vocabularyReady: async () => undefined,
  applyCorrections: (text: string) => text
}))

let host: HTMLElement
let root: Root
const talk = vi.fn()
const getButton = (label: string) => [...host.querySelectorAll('button')].find(button => button.textContent === label)!
const key = (kind: string) => new KeyboardEvent(kind, { key: ' ', bubbles: true, cancelable: true })

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  state.liveNext = undefined
  mocks.transcribe.mockClear()
  talk.mockReset()
  talk.mockImplementation(async ({ mode }) => ({
    ok: true, route: 'instant', mode, steps: [{ verdict: 'allow', action: { action: 'scroll' } }], message: 'Scroll down'
  }))
  ;(window as unknown as { conduit: unknown }).conduit = { pcControl: { talk, onStopped: () => () => undefined } }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const path = '../src/renderer/src/components/TalkControlSetting'
  const { TalkControlSetting } = await import(/* @vite-ignore */ path)
  await act(async () => root.render(createElement('dl', null, createElement(TalkControlSetting, { host: 'https://fixture.invalid' }))))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

it('turns a keyboard hold into an editable draft and runs only after preview and explicit Run', async () => {
  const input = host.querySelector('input')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, 'Safari')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const mic = getButton('Hold to talk')
  await act(async () => { mic.dispatchEvent(key('keydown')) })
  expect(mic.textContent).toBe('Release to transcribe')
  // The hold streams to this Hermes as it's said (desktop#2065).
  expect(mocks.start).toHaveBeenCalledWith({ live: { host: 'https://fixture.invalid' } })
  await act(async () => { mic.dispatchEvent(key('keyup')) })
  expect(host.querySelector('textarea')!.value).toBe('scroll down')
  expect(talk).not.toHaveBeenCalled()
  expect(getButton('Run').disabled).toBe(true)
  await act(async () => { getButton('Preview').click() })
  expect(talk.mock.calls).toEqual([[{ text: 'scroll down', app: 'Safari', mode: 'dry-run' }]])
  await act(async () => { getButton('Run').click() })
  expect(talk.mock.calls[1]).toEqual([{ text: 'scroll down', app: 'Safari', mode: 'live' }])
})

it('fills the draft from the words Hermes heard live, with no upload', async () => {
  state.liveNext = Promise.resolve('open Safari')
  const mic = getButton('Hold to talk')
  await act(async () => { mic.dispatchEvent(key('keydown')) })
  await act(async () => { mic.dispatchEvent(key('keyup')) })
  expect(host.querySelector('textarea')!.value).toBe('open Safari')
  expect(mocks.transcribe).not.toHaveBeenCalled()
})

it('uploads the recording when the live words did not come', async () => {
  state.liveNext = Promise.resolve(null)
  const mic = getButton('Hold to talk')
  await act(async () => { mic.dispatchEvent(key('keydown')) })
  await act(async () => { mic.dispatchEvent(key('keyup')) })
  expect(mocks.transcribe).toHaveBeenCalledOnce()
  expect(host.querySelector('textarea')!.value).toBe('scroll down')
})
