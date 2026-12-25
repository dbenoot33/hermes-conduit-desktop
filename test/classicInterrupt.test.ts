// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, expect, it, vi } from 'vitest'

const render = vi.hoisted(() => vi.fn())
const here = vi.hoisted(() => vi.fn())
const output = vi.hoisted(() => ({ current: 'hermes' }))
const start = vi.hoisted(() => vi.fn(async () => false))
vi.mock('../src/renderer/src/state/voice', async original => ({ ...await original<object>(), speak: render }))
vi.mock('../src/renderer/src/state/speechOutput', () => ({ speechOutput: () => output.current }))
vi.mock('../src/renderer/src/state/speechServerSpeech', async original => ({ ...await original<object>(), speakHere: here }))
vi.mock('../src/renderer/src/state/useRecorder', () => ({
  useRecorder: () => ({
    start, stop: async () => null, cancel: () => undefined, level: 0,
    error: null, recording: false, elapsed: 0, onLevel: () => () => undefined
  })
}))

let VoiceCall: (props: Record<string, unknown>) => null
beforeAll(async () => {
  const component = '../src/renderer/src/components/VoiceCall.tsx'
  ;({ VoiceCall } = (await import(/* @vite-ignore */ component)) as { VoiceCall: typeof VoiceCall })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const brief = { kind: 'done', title: 'Nightly backup', reason: 'The nightly backup finished', name: 'Furina' }
const props = (over: Record<string, unknown>) => ({
  onSay: () => undefined,
  running: false,
  turnsDone: 0,
  lastReply: null,
  onStop: () => undefined,
  onEnd: () => undefined,
  brief,
  ...over
})

it.each(['Interrupt', 'Hold to talk', 'Keep playing', 'Unmount', 'Replace'])('handles late Hermes audio after %s', async action => {
  render.mockClear()
  if (action === 'Hold to talk') localStorage.setItem('conduit.voice.pushToTalk', 'on')
  let resolve!: (url: string) => void
  render.mockReturnValue(new Promise<string>(done => { resolve = done }))
  const play = vi.fn()
  vi.stubGlobal('Audio', class { play = play; pause() {} })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    const call = createElement(VoiceCall, props({}))
    act(() => root.render(action === 'Replace' ? createElement(StrictMode, null, call) : call))
    expect(render).toHaveBeenCalledTimes(action === 'Replace' ? 2 : 1)
    if (action === 'Unmount') act(() => root.render(null))
    const interrupt = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Interrupt')
    if (action === 'Interrupt') await act(async () => interrupt!.click())
    if (action === 'Hold to talk') {
      const hold = container.querySelector<HTMLButtonElement>('[aria-label="Hold to talk"]')!
      await act(async () => { hold.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })) })
    }
    await act(async () => resolve('data:audio/wav;base64,AAAA'))
    expect(play).toHaveBeenCalledTimes(action === 'Keep playing' || action === 'Replace' ? 1 : 0)
  } finally {
    act(() => root.unmount())
    localStorage.removeItem('conduit.voice.pushToTalk')
    vi.unstubAllGlobals()
  }
})

it("keeps a newer line's stop when an older computer-voiced line finishes late", async () => {
  output.current = 'computer'
  const lines: { stop: ReturnType<typeof vi.fn>; finish: () => void }[] = []
  here.mockImplementation(() => {
    let finish!: () => void
    const done = new Promise<void>(resolve => { finish = resolve })
    const line = { stop: vi.fn(), finish }
    lines.push(line)
    return { stop: line.stop, done }
  })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    // StrictMode runs the opening line twice: the first is replaced by the second.
    act(() => root.render(createElement(StrictMode, null, createElement(VoiceCall, props({})))))
    expect(lines).toHaveLength(2)
    expect(lines[0].stop).toHaveBeenCalled()
    await act(async () => lines[0].finish())
    const interrupt = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Interrupt')
    await act(async () => interrupt!.click())
    expect(lines[1].stop).toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    output.current = 'hermes'
    here.mockReset()
  }
})

// Both from phoebsie's bb994691 on #2269: Continuous Conversation (on by default) listens after a line.
it.each(['computer', 'server'])('does not restart listening when interrupted %s speech finishes', async voice => {
  output.current = voice
  start.mockClear()
  const stop = vi.fn()
  let finish!: () => void
  here.mockReturnValue({ stop, done: new Promise<void>(resolve => { finish = resolve }) })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => root.render(createElement(VoiceCall, props({}))))
    const interrupt = Array.from(container.querySelectorAll('button')).find(b => b.textContent === 'Interrupt')
    await act(async () => interrupt!.click())
    expect(stop).toHaveBeenCalledOnce()
    expect(start).toHaveBeenCalledOnce()
    await act(async () => finish())
    expect(start).toHaveBeenCalledOnce()
  } finally {
    act(() => root.unmount())
    output.current = 'hermes'
    here.mockReset()
  }
})

it.each(['computer', 'server'])('listens again when %s speech finishes on its own', async voice => {
  output.current = voice
  start.mockClear()
  let finish!: () => void
  here.mockReturnValue({ stop: vi.fn(), done: new Promise<void>(resolve => { finish = resolve }) })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => root.render(createElement(VoiceCall, props({}))))
    expect(start).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(start).toHaveBeenCalledOnce()
  } finally {
    act(() => root.unmount())
    output.current = 'hermes'
    here.mockReset()
  }
})
