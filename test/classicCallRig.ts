/**
 * A mounted Classic call over a chat whose reply is written at a pace, a Hermes that speaks it as the real
 * `/api/audio/speak-stream` and `/api/audio/speak` do, and an audio sink that notes what played and when.
 * Used under vi fake timers, whose clock every part shares; the mocks stay in the test file.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import type { LiveSocketEvent } from '../src/shared/ipc'
import { addPendingUser, applyEvent, emptyTranscript, type TranscriptState } from '../src/renderer/src/state/transcript'

/** Hermes' voice: how long a sentence takes to make, and to say, per character. */
const MAKE_MS = 300
const SAY_MS = 40
const RATE = 1000

/** What was heard, from when to when. `how` names the stream or the single recording. */
export interface Heard {
  words: string
  how: 'stream' | 'recording'
  from: number
  to: number
}

export const now = () => performance.now()

/** speech.synthesis.streaming SentenceChunker: a sentence ends at . ! ? before a space, or at a blank line, past 20 characters. */
class Chunker {
  buf = ''
  feed(delta: string): string[] {
    this.buf += delta
    const out: string[] = []
    let start = 0
    for (;;) {
      const boundary = /(?<=[.!?])\s|\n\n/g
      boundary.lastIndex = start
      const match = boundary.exec(this.buf)
      if (!match) return out
      const end = match.index + match[0].length
      if (this.buf.slice(0, end).trim().length < 20) {
        start = end
        continue
      }
      out.push(this.buf.slice(0, end).trim())
      this.buf = this.buf.slice(end)
      start = 0
    }
  }
  flush(): string[] {
    const tail = this.buf.trim()
    this.buf = ''
    return tail ? [tail] : []
  }
}

export type HostMode = 'streams' | 'no route' | 'fallback' | 'empty' | 'silent'

/** One speak-stream socket on the host's side (hermes_cli/web_routers/audio.py speak_stream_ws). */
class HostSocket {
  received: string[] = []
  gone = false
  private chunker = new Chunker()
  private spoke = false
  private making: Promise<void> = Promise.resolve()
  private idle: ReturnType<typeof setTimeout> | undefined
  constructor(readonly id: string, readonly query: Record<string, string> | undefined, private host: FakeHermes) {}
  take(data: string) {
    const frame = JSON.parse(data) as { text?: string; done?: boolean }
    clearTimeout(this.idle)
    if (frame.text) {
      this.received.push(frame.text)
      this.say(this.chunker.feed(frame.text))
      // The real one flushes a finished sentence after half a second without words, anything else after two.
      this.idle = setTimeout(() => this.say(this.chunker.flush()), /[.!?…:]\s*$/.test(this.chunker.buf) ? 500 : 2000)
    }
    if (frame.done) {
      this.say(this.chunker.flush())
      if (this.host.mode === 'silent') return
      this.making = this.making.then(() => this.tell(this.host.mode === 'fallback' && !this.spoke ? { type: 'fallback', error: 'No voice.' } : { type: 'end' }))
    }
  }
  tell(row: Record<string, unknown>) {
    if (this.gone) return
    this.host.emit({ id: this.id, type: 'message', data: JSON.stringify(row) })
  }
  drop() {
    if (this.gone) return
    this.gone = true
    this.host.emit({ id: this.id, type: 'close', code: 1006, reason: '' })
  }
  private say(sentences: string[]) {
    for (const words of sentences)
      this.making = this.making.then(async () => {
        await new Promise(resolve => setTimeout(resolve, MAKE_MS))
        if (this.gone || this.host.mode !== 'streams') return
        if (!this.spoke) this.tell({ type: 'start', sample_rate: RATE, channels: 1 })
        this.spoke = true
        // A frame can end halfway through a sample: every sentence is sent as two odd-length ones.
        const samples = new Int16Array(Math.max(3, words.length * SAY_MS)).fill(this.host.voice(words))
        const bytes = new Uint8Array(samples.buffer)
        this.host.emit({ id: this.id, type: 'binary', data: bytes.slice(0, 3) })
        this.host.emit({ id: this.id, type: 'binary', data: bytes.slice(3) })
      })
  }
}

export class FakeHermes {
  mode: HostMode = 'streams'
  sockets: HostSocket[] = []
  /** Texts asked for as one recording, with when. */
  recordings: { text: string; at: number }[] = []
  private listeners = new Set<(event: LiveSocketEvent) => void>()
  private said: string[] = []
  /** The sample value that stands for `words` in the audio. */
  voice(words: string) {
    this.said.push(words)
    return this.said.length
  }
  wordsOf(sample: number) {
    return this.said[Math.round(sample * 32768) - 1]!
  }
  emit(event: LiveSocketEvent) {
    for (const listener of [...this.listeners]) listener(event)
  }
  bridge = {
    onLive: (listener: (event: LiveSocketEvent) => void) => {
      this.listeners.add(listener)
      return () => void this.listeners.delete(listener)
    },
    liveOpen: async (path: string, query?: Record<string, string>) => {
      if (path !== '/api/audio/speak-stream') throw new Error(`Opened ${path}`)
      if (this.mode === 'no route') return { ok: false as const, error: 'Unexpected server response: 404' }
      const socket = new HostSocket(`speak-${this.sockets.length + 1}`, query, this)
      this.sockets.push(socket)
      setTimeout(() => this.emit({ id: socket.id, type: 'open' }), 20)
      return { ok: true as const, id: socket.id }
    },
    liveSend: (id: string, data: string | Uint8Array) => {
      const socket = this.sockets.find(s => s.id === id)
      if (socket && !socket.gone) socket.take(data as string)
    },
    liveClose: (id: string) => {
      const socket = this.sockets.find(s => s.id === id)
      if (socket) socket.gone = true
    }
  }
  get listening() {
    return this.listeners.size
  }
  /** The single recording: every sentence is made before any of it comes. */
  speak = async (text: string) => {
    this.recordings.push({ text, at: now() })
    const chunker = new Chunker()
    const sentences = [...chunker.feed(text), ...chunker.flush()]
    await new Promise(resolve => setTimeout(resolve, MAKE_MS * sentences.length))
    return `data:audio/wav;base64,${encodeURIComponent(text)}`
  }
}

/** The computer's speaker: each piece of audio as it was really heard, cut off where it was stopped. */
export class Speaker {
  heard: Heard[] = []
  contexts: { closed: boolean }[] = []
  constructor(private hermes: FakeHermes) {
    const speaker = this
    vi.stubGlobal('AudioContext', class {
      state = 'running'
      closed = false
      private born = now()
      private frozen = 0
      private playing: Heard[] = []
      private timers: ReturnType<typeof setTimeout>[] = []
      constructor() { speaker.contexts.push(this) }
      get currentTime() { return this.closed ? this.frozen : (now() - this.born) / 1000 }
      resume = async () => {}
      close = async () => {
        if (this.closed) return
        this.frozen = this.currentTime
        this.closed = true
        this.timers.forEach(clearTimeout)
        for (const piece of this.playing) piece.to = Math.min(piece.to, now())
        speaker.heard = speaker.heard.filter(piece => piece.to > piece.from)
      }
      createBuffer(_channels: number, length: number, rate: number) {
        const data = new Float32Array(length)
        return { duration: length / rate, copyToChannel: (from: Float32Array) => data.set(from), data }
      }
      createBufferSource() {
        const source = {
          buffer: null as null | { duration: number; data: Float32Array },
          onended: null as null | (() => void),
          connect() {},
          start: (at: number) => {
            const from = this.born + at * 1000
            const to = from + source.buffer!.duration * 1000
            const words = speaker.hermes.wordsOf(source.buffer!.data[0]!)
            const before = this.playing.at(-1)
            if (before?.words === words) before.to = to
            else {
              const piece: Heard = { words, how: 'stream', from, to }
              this.playing.push(piece)
              speaker.heard.push(piece)
            }
            this.timers.push(setTimeout(() => source.onended?.(), to - now()))
          }
        }
        return source
      }
    })
    vi.stubGlobal('Audio', class {
      onended: null | (() => void) = null
      private piece: Heard | null = null
      private timer: ReturnType<typeof setTimeout> | undefined
      constructor(private url: string) {}
      play = async () => {
        const words = decodeURIComponent(this.url.split(',')[1]!)
        this.piece = { words, how: 'recording', from: now(), to: now() + words.length * SAY_MS }
        speaker.heard.push(this.piece)
        this.timer = setTimeout(() => this.onended?.(), words.length * SAY_MS)
      }
      pause = () => {
        clearTimeout(this.timer)
        if (this.piece) this.piece.to = Math.min(this.piece.to, now())
      }
    })
  }
  /** All the words heard, in order. */
  get words() {
    return this.heard.map(piece => piece.words).join(' ').replace(/\s+/g, ' ')
  }
}

/** The microphone: `say` makes it hear one utterance, then a pause. */
export function fakeMic() {
  const mic = {
    elapsed: 1,
    words: '',
    level: (_value: number) => {},
    recording: true,
    error: null,
    /** While the microphone waits for a voice over a reply: that voice. */
    over: null as null | ((forget: () => void) => void),
    start: vi.fn(async (options?: { onVoice?: (forget: () => void) => void }) => {
      mic.over = options?.onVoice ?? null
      return true
    }),
    take: vi.fn(() => {
      if (!mic.over) return false
      mic.over = null
      return true
    }),
    stop: vi.fn(async () => ({ live: Promise.resolve(mic.words), duration: 1 })),
    onLevel: (callback: (level: number) => void) => {
      mic.level = callback
      return () => {}
    },
    cancel: vi.fn(() => {
      mic.over = null
    })
  }
  return mic
}

export class ClassicCall {
  chat: TranscriptState = emptyTranscript
  done = 0
  container = document.createElement('div')
  private root = createRoot(this.container)
  stops = 0
  ended = 0
  constructor(
    private VoiceCall: (props: Record<string, unknown>) => null,
    private mic: ReturnType<typeof fakeMic>,
    private lastReply: (items: TranscriptState['items']) => string | null,
    private lastFailure: (items: TranscriptState['items']) => string | null,
    private over: Record<string, unknown> = {}
  ) {}
  draw() {
    act(() =>
      this.root.render(
        createElement(this.VoiceCall, {
          profile: 'furina',
          onSay: (text: string) => {
            this.chat = addPendingUser(this.chat, text)
            return null
          },
          running: this.chat.running,
          turnsDone: this.done,
          lastReply: this.lastReply(this.chat.items),
          lastFailure: this.lastFailure(this.chat.items),
          home: { items: this.chat.items, running: this.chat.running, turnsDone: this.done, turnEnd: this.chat.turnEnd, loading: false },
          onStop: () => void this.stops++,
          onEnd: () => void this.ended++,
          ...this.over
        })
      )
    )
  }
  event(type: string, payload: Record<string, unknown> = {}) {
    this.chat = applyEvent(this.chat, { type, payload })
    if (type === 'message.complete' || type === 'message.interrupted') this.done++
    this.draw()
  }
  async wait(ms: number) {
    // In small steps, so what a timer sets off is drawn before the next one.
    for (let left = ms; left > 0; left -= 20) await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(20, left))))
  }
  /** The person says `words`, then pauses: the call sends them and Hermes starts its turn. */
  async say(words: string) {
    await this.ask(words)
    this.event('message.start')
  }
  /** The person says `words`, which the call sends; Hermes may still be busy. */
  async ask(words: string) {
    this.mic.words = words
    this.mic.level(0.5)
    await this.wait(600)
    this.mic.level(0.5)
    await this.wait(20)
    this.mic.level(0)
    await this.wait(5000)
    this.mic.level(0)
    await this.wait(20)
    this.draw()
  }
  /** Writes `text` a word every `ms`. */
  async write(text: string, ms = 50) {
    for (const piece of text.match(/\S+\s*|\s+/g) ?? []) {
      this.event('message.delta', { text: piece })
      await this.wait(ms)
    }
  }
  get status() {
    return this.container.querySelector('.voice-call-words strong')!.textContent
  }
  get problem() {
    return this.container.querySelector('.voice-call-problem')?.textContent ?? null
  }
  async press(name: string) {
    const button = [...this.container.querySelectorAll('button')].find(b => b.textContent === name || b.getAttribute('aria-label') === name)
    if (!button) throw new Error(`No ${name}`)
    await act(async () => button.click())
  }
  close() {
    act(() => this.root.unmount())
  }
}
