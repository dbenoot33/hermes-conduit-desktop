// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeaveTaking } from '../src/renderer/src/state/endCall'
import { settle } from './hookHarness'

// Issue 3874, desktop#1230: Local Live keeps the words said while the call reconnects, in either mode. The gap
// itself is tested in callGap.test.ts; this is the component's wiring.

// What the plugin says about the host's Local Live; `omni_direct` is agent mode.
let status: Record<string, unknown> = {}
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async (_method: string, path: string) => (path.includes('/local-live/status') ? status : {}), httpCancel: () => {} },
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
  status = {}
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

const baseProps = { profile: 'default', chatId: 'c1', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', onEnd: () => {}, requestChatId: 'c1' }

let shown: HTMLElement | null = null
const mount = async () => {
  const path = '../src/renderer/src/components/LocalLiveCall.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
  const host = document.createElement('div')
  shown = host
  const root = createRoot(host)
  act(() => root.render(createElement(mod.LocalLiveCall as never, { ...baseProps })))
  for (let i = 0; i < 6; i++) await settle()
  return { root, host }
}

// The waits of LeaveTaking, short.
beforeEach(() => void Object.assign(LeaveTaking, { QUIET_MS: 60, ANSWER_MS: 20_000 }))
const quiet = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 120))))

const hear = async (event: Live) => {
  act(() => listener?.(event))
  for (let i = 0; i < 6; i++) await settle()
}
const frame = (body: unknown, id: string): Live => ({ type: 'message', id, data: JSON.stringify(body) })
const sentTo = (id: string) => sent.filter(each => each.id === id).map(each => each.frame).join('\n')

/** The marker the call asked the server to say back, from its readiness check. */
const markerOf = (id: string): string => {
  for (const each of sent.filter(entry => entry.id === id)) {
    const body = JSON.parse(each.frame) as { type?: string; response?: { input?: { content?: { text?: string }[] }[] } }
    const text = body.type === 'response.create' ? body.response?.input?.[0]?.content?.[0]?.text : undefined
    if (text) return text
  }
  throw new Error('no readiness check was sent')
}

/** The session setup, then the check's own answer, which makes the call ready. */
const bringUp = async (id: string) => {
  await hear(frame({ type: 'session.updated' }, id))
  const marker = markerOf(id)
  await hear(frame({ type: 'conduit.turn', turn_id: `t-${id}`, text: marker }, id))
}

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

describe('a Local Live call that drops (desktop#1230)', () => {
  it('records the microphone while it reconnects, plays one cue, and gives the new session those words', async () => {
    await withRecorder(async () => {
      const { root } = await mount()
      await hear({ type: 'open', id: 'live-1' })
      await bringUp('live-1')
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      expect(FakeMediaRecorder.made).toBe(1)
      // One cue per drop: two notes.
      expect(tones).toBe(2)
      await hear({ type: 'open', id: 'live-2' })
      await bringUp('live-2')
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
      await bringUp('live-1')
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      await bringUp('live-2')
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
      await bringUp('live-1')
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      // Ready again: Hermes starts transcribing, and the call drops before the words come back.
      await bringUp('live-2')
      expect(transcribed).toEqual(['audio/webm'])
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-3' })
      await bringUp('live-3')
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
      await bringUp('live-1')
      await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
      await hear({ type: 'open', id: 'live-2' })
      // Ready again: Hermes starts transcribing, and the call drops before the words come back.
      await bringUp('live-2')
      expect(transcribed).toEqual(['audio/webm'])
      await hear({ type: 'close', id: 'live-2', code: 1006, reason: '' })
      await act(async () => release?.('take the next exit'))
      for (let i = 0; i < 6; i++) await settle()
      await hear({ type: 'open', id: 'live-3' })
      await bringUp('live-3')
      expect(sentTo('live-3')).toContain('take the next exit')
      await hear(frame({ type: 'response.done' }, 'live-3')) // the setup check's own
      expect(muted).toBe(false)
      await hear(frame({ type: 'response.done' }, 'live-3'))
      expect(muted).toBe(false)
      await quiet()
      expect(muted).toBe(true)
      act(() => root.unmount())
    })
  })
})

// Notifier issue 2085: a server that says a line of its own as the call connects.
describe("a Local Live call's readiness check", () => {
  const phase = (host: HTMLElement) => host.querySelector('.voice-call')?.className.match(/phase-(\w+)/)?.[1]

  it("waits for the server's ask past a line of its own, and plays the first reply though the check's never ended", async () => {
    const { root, host } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await hear(frame({ type: 'session.updated' }, 'live-1'))
    const marker = markerOf('live-1')
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'response.done' }, 'live-1'))
    expect(phase(host)).toBe('starting')
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'conduit.turn', turn_id: 't1', text: marker }, 'live-1'))
    expect(phase(host)).toBe('listening')
    await hear(frame({ type: 'response.output_audio_transcript.delta', delta: 'stray' }, 'live-1'))
    expect(host.textContent).not.toContain('stray')
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'response.output_audio_transcript.delta', delta: 'Hello there' }, 'live-1'))
    expect(host.textContent).toContain('Hello there')
    act(() => root.unmount())
  })

  it('fails when no ask comes soon after the server answered by itself', async () => {
    const { root, host } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    vi.useFakeTimers()
    act(() => listener?.(frame({ type: 'session.updated' }, 'live-1')))
    act(() => listener?.(frame({ type: 'response.done' }, 'live-1')))
    act(() => void vi.advanceTimersByTime(2_900))
    expect(phase(host)).toBe('starting')
    act(() => void vi.advanceTimersByTime(200))
    expect(phase(host)).toBe('failed')
    expect(host.textContent).toContain('answered without asking Hermes')
    act(() => root.unmount())
  })

  it("gives the check's own response longer than that to ask, as a cold server needs", async () => {
    const { root, host } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    vi.useFakeTimers()
    act(() => listener?.(frame({ type: 'session.updated' }, 'live-1')))
    act(() => listener?.(frame({ type: 'response.done' }, 'live-1')))
    act(() => listener?.(frame({ type: 'response.created' }, 'live-1')))
    act(() => void vi.advanceTimersByTime(10_000))
    expect(phase(host)).toBe('starting')
    act(() => root.unmount())
  })

  it("doesn't fail on the pause before it tries again, though the drop came as it waited for the ask", async () => {
    const { root, host } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    await bringUp('live-1')
    await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
    await hear({ type: 'open', id: 'live-2' })
    vi.useFakeTimers()
    act(() => listener?.(frame({ type: 'session.updated' }, 'live-2')))
    act(() => listener?.(frame({ type: 'response.done' }, 'live-2')))
    act(() => void vi.advanceTimersByTime(2_500))
    act(() => listener?.({ type: 'close', id: 'live-2', code: 1006, reason: '' }))
    act(() => void vi.advanceTimersByTime(800))
    expect(phase(host)).toBe('reconnecting')
    act(() => root.unmount())
  })

  it("keeps a new connection's check unheard when the old one's was answered seconds before", async () => {
    const { root, host } = await mount()
    await hear({ type: 'open', id: 'live-1' })
    vi.useFakeTimers()
    act(() => listener?.(frame({ type: 'session.updated' }, 'live-1')))
    act(() => listener?.(frame({ type: 'conduit.turn', turn_id: 't1', text: markerOf('live-1') }, 'live-1')))
    expect(phase(host)).toBe('listening')
    act(() => listener?.({ type: 'close', id: 'live-1', code: 1006, reason: '' }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_500)))
    act(() => listener?.({ type: 'open', id: 'live-2' }))
    act(() => listener?.(frame({ type: 'session.updated' }, 'live-2')))
    expect(markerOf('live-2')).toBeTruthy()
    await act(async () => void (await vi.advanceTimersByTimeAsync(4_000)))
    act(() => listener?.(frame({ type: 'response.created' }, 'live-2')))
    act(() => listener?.(frame({ type: 'response.output_audio_transcript.delta', delta: 'stray' }, 'live-2')))
    expect(host.textContent).not.toContain('stray')
    act(() => root.unmount())
  })
})

// hermes-conduit#5552: the call is back, but what they said in the drop is still being written when they say goodbye.
describe('a Local Live call told goodbye while the words from a drop are still on their way', () => {
  let said = 0
  const setUp = async (id: string) => {
    await bringUp(id)
    await hear(frame({ type: 'response.done' }, id)) // the setup check's own
  }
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
})

// desktop#2746's reviews: request_photo's card while pictures are on their way.
describe("a Local Live call's requests for a picture", () => {
  type Sent = (ok: boolean) => void
  let pictures: Sent[] = []
  const withPictures = async () => {
    pictures = []
    status = { available: true, omni_direct: true }
    Object.assign(baseProps, { onSendSnapshot: () => new Promise<boolean>(resolve => pictures.push(resolve)) })
    ;(window as unknown as { conduit: Record<string, unknown> }).conduit.screenshot = async () => 'data:image/png;base64,AAAA'
    const { root, host } = await mount()
    document.body.append(host)
    await hear({ type: 'open', id: 'live-1' })
    await bringUp('live-1')
    return { root, host }
  }
  afterEach(() => {
    delete (baseProps as { onSendSnapshot?: unknown }).onSendSnapshot
    document.body.replaceChildren()
  })
  const asks = (callId: string, id: string) =>
    hear(frame({ type: 'conduit.tool.call', call_id: callId, name: 'request_photo', arguments: JSON.stringify({ reason: `look at ${callId}` }) }, id))
  const card = (host: HTMLElement) => host.querySelector<HTMLElement>('.call-photo-request')
  const share = (host: HTMLElement) => card(host)!.querySelector<HTMLButtonElement>('button.primary')!
  const snap = async (host: HTMLElement) => {
    await act(async () => share(host).click())
    for (let i = 0; i < 6; i++) await settle()
  }
  const arrives = async (n: number) => {
    await act(async () => pictures[n](true))
    for (let i = 0; i < 6; i++) await settle()
  }
  const answersTo = (callId: string) =>
    sent
      .map(each => JSON.parse(each.frame) as { type?: string; call_id?: string; output?: string })
      .filter(body => body.type === 'conduit.tool.result' && body.call_id === callId)
      .map(body => JSON.parse(body.output!) as { status: string; message: string })

  it('answers each of three in a row once, and says the model was not shown a picture it was not sent', async () => {
    const { root, host } = await withPictures()
    await asks('a', 'live-1')
    await snap(host)
    await asks('b', 'live-1')
    await asks('c', 'live-1')
    expect(answersTo('b').map(each => each.status)).toEqual(['superseded'])
    await arrives(0)
    expect(answersTo('a').map(each => each.status)).toEqual(['sent'])
    expect(answersTo('a')[0].message).toContain('not shown')
    expect(card(host)?.textContent).toContain('look at c')
    act(() => root.unmount())
  })

  it("keeps a request after a drop busy while its own picture goes, though the old one's lands first", async () => {
    const { root, host } = await withPictures()
    await asks('a', 'live-1')
    await snap(host)
    share(host).focus()
    await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
    expect(card(host)).toBeNull()
    expect(document.activeElement?.closest('.voice-call')).toBeTruthy()
    await hear({ type: 'open', id: 'live-2' })
    await bringUp('live-2')
    await asks('b', 'live-2')
    await snap(host)
    expect(pictures).toHaveLength(2)
    await arrives(0)
    await snap(host)
    expect(pictures).toHaveLength(2)
    await arrives(1)
    expect(answersTo('b').map(each => each.status)).toEqual(['sent'])
    expect(card(host)).toBeNull()
    act(() => root.unmount())
  })
})
