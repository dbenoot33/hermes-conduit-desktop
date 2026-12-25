// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { isClassicEndCommand } from '../src/renderer/src/state/classicVoice'
import { MAX_TURN_S } from '../src/renderer/src/state/call'

const mic = vi.hoisted(() => ({
  elapsed: 0,
  words: 'same request',
  level: (_value: number) => {},
  start: vi.fn(async () => true),
  stop: vi.fn(async () => ({ live: Promise.resolve(mic.words), duration: 1 })),
  onLevel: (callback: (level: number) => void) => { mic.level = callback; return () => {} },
  recording: true,
  cancel: vi.fn()
}))
vi.mock('../src/renderer/src/state/useRecorder', () => ({ useRecorder: () => mic }))
vi.mock('../src/renderer/src/state/dictationVocabulary', () => ({
  vocabularyReady: async () => {},
  applyCorrections: (text: string) => text === 'hand up' ? 'hang up' : text
}))

let root: Root
let host: HTMLElement
const onSay = vi.fn()
const onEnd = vi.fn()
const key = (type: string) => host.querySelector('.voice-call-round')!.dispatchEvent(new KeyboardEvent(type, { key: ' ', bubbles: true }))
async function render(turnsDone: number) {
  // The node test project doesn't compile JSX; Vitest loads the component.
  const path = '../src/renderer/src/components/VoiceCall.tsx'
  const { VoiceCall } = await import(/* @vite-ignore */ path)
  await act(async () => {
    root.render(createElement(VoiceCall, { running: false, turnsDone, lastReply: null, onStop: vi.fn(), onSay, onEnd }))
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  localStorage.setItem('conduit.voice.pushToTalk', 'on')
  host = document.createElement('div')
  root = createRoot(host)
  mic.elapsed = 0
  mic.words = 'same request'
  vi.clearAllMocks()
})
afterEach(() => {
  act(() => root.unmount())
  localStorage.clear()
})

it('claims the recording once when the cap and release race; identical new speech still goes', async () => {
  mic.elapsed = MAX_TURN_S
  await render(0)
  await act(async () => { key('keydown') })
  await act(async () => { mic.level(0); key('keyup') })
  expect(mic.stop).toHaveBeenCalledTimes(1)
  expect(onSay).toHaveBeenCalledTimes(1)
  mic.elapsed = 0
  await render(1)
  await act(async () => { key('keydown') })
  await act(async () => { key('keyup') })
  expect(onSay.mock.calls).toEqual([['same request'], ['same request']])
})

it('does not resubmit a clipped French final on either delayed reply edge', async () => {
  vi.useFakeTimers()
  try {
    mic.words = "Ouais, c'est bon, tu peux raccro"
    mic.elapsed = MAX_TURN_S
    await render(0)
    await act(async () => { key('keydown') })
    const oldLevel = mic.level
    await act(async () => { oldLevel(0); key('keyup') })
    for (const [count, delay] of [[1, 11000], [2, 7500]] as const) {
      await act(async () => { vi.advanceTimersByTime(delay) })
      await render(count)
      await act(async () => { vi.advanceTimersByTime(300); oldLevel(0) })
    }
    expect(onSay.mock.calls).toEqual([[mic.words]])
    expect(onEnd).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

it('does not retry a rejected send when a late microphone start resolves', async () => {
  let opened!: (value: boolean) => void
  mic.start.mockImplementationOnce(() => new Promise(resolve => { opened = resolve }))
  onSay.mockRejectedValueOnce(new Error('timeout'))
  await render(0)
  await act(async () => { key('keydown') })
  await act(async () => { key('keyup') })
  await act(async () => { opened(true) })
  expect(mic.stop).toHaveBeenCalledTimes(1)
  expect(onSay).toHaveBeenCalledTimes(1)
})

it.each(['Hang up!!', 'You can hang up.', 'Ouais, c’est bon, tu peux raccrocher!', 'Please end the call'])('consumes a complete command locally: %s', async words => {
  mic.words = words
  await render(0)
  await act(async () => { key('keydown') })
  await act(async () => { key('keyup') })
  expect(onEnd).toHaveBeenCalledTimes(1)
  expect(onSay).not.toHaveBeenCalled()
})

it('neither a correction nor a forced cutoff authorizes ending the call', async () => {
  mic.words = 'hand up'
  await render(0)
  await act(async () => { key('keydown') })
  await act(async () => { key('keyup') })
  mic.words = 'hang up'
  mic.elapsed = MAX_TURN_S
  await render(1)
  await act(async () => { key('keydown') })
  await act(async () => { mic.level(0) })
  expect(onEnd).not.toHaveBeenCalled()
  expect(onSay).toHaveBeenCalledTimes(2)
})

it('drops a final that arrives after manual hang-up', async () => {
  let finish!: (text: string) => void
  const live = new Promise<string>(resolve => { finish = resolve })
  mic.stop.mockResolvedValueOnce({ live, duration: 1 })
  await render(0)
  await act(async () => { key('keydown') })
  await act(async () => { key('keyup') })
  await act(async () => { host.querySelector<HTMLButtonElement>('.end')!.click() })
  await act(async () => { finish('same request') })
  expect(onEnd).toHaveBeenCalledTimes(1)
  expect(onSay).not.toHaveBeenCalled()
})

it('rejects fragments, questions, quotes, reported speech and negation', () => {
  for (const text of ['Ouais, c’est bon, tu peux raccro', 'hang up...', 'hang up..', 'hang up…', 'hang up!.', 'end the call?', '“hang up”', '« tu peux raccrocher »',
    'he said hang up', 'don’t hang up', 'ne raccroche pas', 'End call: goodbye', 'hang up and call me']) {
    expect(isClassicEndCommand(text)).toBe(false)
  }
})

it('accepts emphatic trailing punctuation and a period before it only', () => {
  for (const text of ['Hang up!', 'Hang up!!!', 'Hang up.!']) expect(isClassicEndCommand(text)).toBe(true)
  expect(isClassicEndCommand('Hang up!.')).toBe(false)
})
