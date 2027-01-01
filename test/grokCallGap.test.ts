// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeaveTaking } from '../src/renderer/src/state/endCall'
import { settle } from './hookHarness'

// Issue 3874, desktop#1230: Grok Live keeps the words said while the call reconnects. The gap itself is tested in
// callGap.test.ts; this is the component's wiring.

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({}), httpCancel: () => {} },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async () => undefined
}))

// Hermes' transcription: `holds` makes that many next transcriptions wait, so a drop can land while one is still on
// its way back; `answers` gives each a different answer, in order.
let holds = 0
let answers: string[] = []
let release: ((text: string) => void) | null = null
const transcribed: string[] = []
let muted = false
vi.mock('../src/renderer/src/state/voice', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: async (_audio: string, mime: string) => {
    transcribed.push(mime)
    const answer = answers.shift() ?? 'take the next exit'
    if (holds <= 0) return answer
    holds -= 1
    return new Promise<string>(resolve => {
      release = resolve
    })
  }
}))

type Live = { type: string; id: string; data?: string; code?: number; reason?: string }
let listener: ((event: Live) => void) | null = null
let sent: { id: string; frame: string }[] = []
let tones = 0
let opens = 0

beforeEach(() => {
  listener = null
  sent = []
  tones = 0
  opens = 0
  holds = 0
  release = null
  transcribed.length = 0
  localStorage.clear()
  muted = false
  const track = { stop() {}, getSettings: () => ({}), label: 'mic', get enabled() { return !muted }, set enabled(on: boolean) { muted = !on } }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) }
  class Context {
    sampleRate = 16000
    currentTime = 0
    destination = {}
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
      tones += 1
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
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async () => {
      const id = `live-${++opens}`
      return { ok: true, id }
    },
    liveClose: () => {},
    liveSend: (id: string, frame: string) => void sent.push({ id, frame }),
    onLive: (heard: (event: Live) => void) => {
      listener = heard
      return () => {}
    },
    onEvent: () => () => {},
    httpOutcome: async () => ({ ok: true, result: {} }),
    httpCancel: () => {},
    browser: { voice: async () => ({ success: false, error: 'This chat has no browser beside it.' }) }
  }
})

afterEach(() => vi.useRealTimers())

let asked: string[] = []
beforeEach(() => (asked = []))
const baseProps = { profile: 'default', chatId: 'c1', items: [], onSay: (words: string) => void asked.push(words), running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, requestChatId: 'c1' }

let shown: HTMLElement | null = null
const mount = async () => {
  const path = '../src/renderer/src/components/GrokLiveCall.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
  shown = document.createElement('div')
  const root = createRoot(shown)
  act(() => root.render(createElement(mod.GrokLiveCall as never, { ...baseProps })))
  for (let i = 0; i < 6; i++) await settle()
  return { root }
}

// The waits of LeaveTaking, short.
beforeEach(() => void Object.assign(LeaveTaking, { QUIET_MS: 60, ANSWER_MS: 20_000 }))
const quiet = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 120))))

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id: string): Live => ({ type: 'message', id, data: JSON.stringify(body) })
/** The server's answer to the setup, which makes the session ready. */
const readyFrame = (id: string) => frame({ type: 'session.updated' }, id)
const sentTo = (id: string) => sent.filter(each => each.id === id).map(each => each.frame).join('\n')

class FakeMediaRecorder {
  static made = 0
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  private listeners: (() => void)[] = []
  constructor() {
    FakeMediaRecorder.made += 1
  }
  start() {
    this.state = 'recording'
  }
  pause() {
    this.state = 'paused'
  }
  resume() {
    this.state = 'recording'
  }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['speech']) })
    this.listeners.forEach(listener => listener())
  }
  addEventListener(_type: string, listener: () => void) {
    this.listeners.push(listener)
  }
}

const withRecorder = async (run: () => Promise<void>) => {
  ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeMediaRecorder
  FakeMediaRecorder.made = 0
  try {
    await run()
  } finally {
    delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
  }
}

describe('a Grok Live call that drops (desktop#1230)', () => {
  it('records the microphone while it reconnects, plays one cue, and gives the new session those words', async () => {
    await withRecorder(async () => {
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(readyFrame('live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      expect(FakeMediaRecorder.made).toBe(1)
      // One cue per drop: two notes.
      expect(tones).toBe(2)
      await hear({ type: 'open', id: 'live-2' })
      await hear(readyFrame('live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      const back = sentTo('live-2')
      expect(back).toContain('While the connection was down')
      expect(back).toContain('take the next exit')
      act(() => root.unmount())
    })
  })

  it('ends the call on a goodbye said while it reconnected, with nothing sent for it', async () => {
    await withRecorder(async () => {
      answers.push('Hang up.')
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(readyFrame('live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      await hear(readyFrame('live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      expect(sentTo('live-2')).not.toContain('Hang up.')
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it('carries the words over a second drop and sends them with the next session', async () => {
    await withRecorder(async () => {
      holds = 1
      answers = ['take the next exit', 'then left']
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(readyFrame('live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      // Ready again: Hermes starts transcribing, and the call drops before the words come back.
      await hear(readyFrame('live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-3' })
      await hear(readyFrame('live-3'))
      const back = sentTo('live-3')
      expect(back).toContain('While the connection was down')
      expect(back).toContain('take the next exit then left')
      act(() => root.unmount())
    })
  })

  it('answers a request from the first of two drops, then ends the call on the goodbye in the second', async () => {
    await withRecorder(async () => {
      holds = 1
      answers = ['take the next exit', 'Goodbye.']
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await hear(readyFrame('live-1'))
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      // Ready again: Hermes starts transcribing, and the call drops before the words come back.
      await hear(readyFrame('live-2'))
      expect(transcribed).toEqual(['audio/webm'])
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-3' })
      await hear(readyFrame('live-3'))
      expect(sentTo('live-3')).toContain('take the next exit')
      expect(muted).toBe(false)
      // "Sure." is a turn of its own: the request is handed over after it, and still goes.
      await hear(frame({ type: 'response.done' }, 'live-3'))
      await hear(frame({ type: 'response.function_call_arguments.done', call_id: 'c1', name: 'ask_thread', arguments: '{"request":"Take the next exit"}' }, 'live-3'))
      await quiet()
      expect(muted).toBe(false)
      await act(async () => void (await vi.waitFor(() => expect(asked).toEqual(['Take the next exit']), { timeout: 4000 })))
      expect(muted).toBe(false)
      await hear(frame({ type: 'response.done' }, 'live-3'))
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })
})

// hermes-conduit#5552: the call is back, but what they said in the drop is still being written when they say goodbye.
describe('a Grok Live call told goodbye while the words from a drop are still on their way', () => {
  let said = 0
  const setUp = (id: string) => hear(readyFrame(id))
  const drop = async (from: string, to: string) => {
    await hear({ type: 'close', id: from, code: 1006, reason: '' })
    await hear({ type: 'open', id: to })
    await setUp(to)
  }
  const back = async () => {
    holds = 1
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await setUp('live-1')
    await drop('live-1', 'live-2')
    expect(transcribed).toEqual(['audio/webm'])
    return root
  }
  const wrote = async (words: string) => {
    await act(async () => release?.(words))
    for (let i = 0; i < 6; i++) await settle()
  }
  const says = (words: string, id = 'live-2') => hear(frame({ type: 'conversation.item.input_audio_transcription.completed', item_id: `u-${++said}`, transcript: words }, id))
  const modelDone = (id = 'live-2') => hear(frame({ type: 'response.done' }, id))
  const notes = (id = 'live-2') => sentTo(id).split('While the connection was down').length - 1

  it('gives the model the request once, then ends the call', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      await modelDone()
      await quiet()
      expect(muted).toBe(false)
      await wrote('Book a table.')
      expect(sentTo('live-2')).toContain('Book a table.')
      expect(notes()).toBe(1)
      expect(muted).toBe(false)
      await modelDone()
      await quiet()
      expect(muted).toBe(true)
      expect(notes()).toBe(1)
      act(() => root.unmount())
    })
  })

  it('still waits for the request when they say goodbye again', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      await wrote('Book a table.')
      await says('Goodbye.')
      await quiet()
      expect(muted).toBe(false)
      expect(notes()).toBe(1)
      await modelDone()
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it('keeps the request and the goodbye over another drop', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      const first = release
      // Nothing more is said in the second drop.
      answers = ['']
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => first?.('Book a table.'))
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-3' })
      await setUp('live-3')
      expect(notes('live-2')).toBe(0)
      expect(sentTo('live-3')).toContain('Book a table.')
      expect(notes('live-3')).toBe(1)
      expect(muted).toBe(false)
      await modelDone('live-3')
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it('ends the call at once when no words came of it, and when nothing was on its way', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      await modelDone()
      expect(muted).toBe(false)
      await wrote('')
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
    muted = false
    opens = 0
    const { root } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await setUp('live-1')
    await says('Goodbye.', 'live-1')
    await modelDone('live-1')
    expect(muted).toBe(true)
    act(() => root.unmount())
  })

  it('ends at once on the End button', async () => {
    let ended = 0
    baseProps.onEnd = () => void (ended += 1)
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      expect(ended).toBe(0)
      await act(async () => shown!.querySelector<HTMLButtonElement>('button[aria-label="End call"]')!.click())
      expect(ended).toBe(1)
      act(() => root.unmount())
    })
    baseProps.onEnd = () => {}
  })

  it('keeps a request it was given when the next drop holds only a goodbye', async () => {
    await withRecorder(async () => {
      const root = await back()
      await wrote('Book a table.')
      expect(notes()).toBe(1)
      // Cut off before it answered. "Goodbye." is all they say in the next drop.
      answers = ['Goodbye.']
      await drop('live-2', 'live-3')
      expect(muted).toBe(false)
      expect(sentTo('live-3')).not.toContain('Goodbye')
      await modelDone('live-3')
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it('stays on when they go on talking after the goodbye', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      await says('Wait, one more thing.')
      await wrote('Book a table.')
      expect(notes()).toBe(1)
      await modelDone()
      await quiet()
      expect(muted).toBe(false)
      act(() => root.unmount())
    })
  })

  it("holds the model's own end_conversation until it has the request", async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Okay, goodbye then, talk to you soon.')
      await hear(frame({ type: 'response.function_call_arguments.done', call_id: 'e1', name: 'end_conversation', arguments: '{}' }, 'live-2'))
      await quiet()
      expect(muted).toBe(false)
      expect(sentTo('live-2')).toContain('not_ended')
      await wrote('Book a table.')
      expect(notes()).toBe(1)
      await modelDone() // the held call's own answer
      await modelDone()
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it("ends after the model's own end_conversation when the goodbye is written behind it", async () => {
    await withRecorder(async () => {
      const root = await back()
      await hear(frame({ type: 'response.function_call_arguments.done', call_id: 'e1', name: 'end_conversation', arguments: '{}' }, 'live-2'))
      // Their goodbye is written after the model acted on it.
      await says('Okay, goodbye then, talk to you soon.')
      await quiet()
      expect(muted).toBe(false)
      expect(sentTo('live-2')).toContain('not_ended')
      await wrote('Book a table.')
      expect(notes()).toBe(1)
      await modelDone() // the held call's own answer
      await modelDone()
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })

  it('lets the model hand the request over after the goodbye', async () => {
    await withRecorder(async () => {
      const root = await back()
      await says('Goodbye.')
      await wrote('Book a table.')
      await hear(frame({ type: 'response.function_call_arguments.done', call_id: 'a1', name: 'ask_thread', arguments: '{"request":"Book a table"}' }, 'live-2'))
      await act(async () => void (await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 4000 })))
      // Hermes reads the user's own words beside the model's: the ones from the drop too, not just the goodbye.
      expect(asked[0]).toMatch(/^Book a table\n[^]*\nBook a table\.\nGoodbye\.$/)
      expect(muted).toBe(false)
      act(() => root.unmount())
    })
  })
})
