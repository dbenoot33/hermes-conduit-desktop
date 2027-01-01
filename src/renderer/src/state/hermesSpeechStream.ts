/**
 * Hermes' streamed speech (`/api/audio/speak-stream`), after the phone's HermesSpeechStream: `{"text": …}` frames as
 * the words are written, then `{"done": true}`. Hermes cuts the sentences itself and answers `start` with the sample
 * rate, binary PCM16 as each sentence is spoken, and `end`; or `fallback` when it could speak none of it.
 *
 * `done` settles once everything it said has played. It rejects when the stream failed: `started` then tells whether
 * any of it was heard, since only words nobody heard may be spoken again another way.
 */
import { t } from '../../../shared/i18n'
import { SPEAK_STREAM_SOCKET_PATH, type ConduitApi, type LiveSocketEvent } from '../../../shared/ipc'
import { profileQuery } from './liveDictation'
import { pcmPlayback, type PcmPlayback } from './pcmPlayback'

/** The phone's waits once all the words are sent: for the first audio, then between audio (a slow voice pauses between sentences). */
export const FIRST_AUDIO_MS = 20_000
export const NEXT_AUDIO_MS = 60_000
const DEFAULT_RATE = 24_000

export interface HermesSpeech {
  append(text: string): void
  /** No more words come. */
  finish(): void
  stop(): void
  readonly started: boolean
  readonly done: Promise<void>
}

type Bridge = Pick<ConduitApi, 'liveOpen' | 'liveSend' | 'liveClose' | 'onLive'>

export function hermesSpeech(options: { profile?: string; onSpeaking?: () => void; bridge?: Bridge }): HermesSpeech {
  const bridge = options.bridge ?? window.conduit
  let id: string | null = null
  let open = false
  let over = false
  let finishing = false
  let rate = DEFAULT_RATE
  let playback: PcmPlayback | null = null
  /** Half a sample a frame ended on. */
  let half: number | null = null
  let queue: string[] = []
  let idle: ReturnType<typeof setTimeout> | undefined
  /** What the window's sockets told before liveOpen named this one: only an open, a close or an error can come that early. */
  let early: LiveSocketEvent[] = []
  let settle!: (played: Promise<void>) => void
  const done = new Promise<void>(resolve => (settle = resolve))
  // The rejection is the caller's to read; never an unhandled one.
  done.catch(() => undefined)

  const end = (error?: Error) => {
    if (over) return
    over = true
    clearTimeout(idle)
    queue = []
    early = []
    stopListening()
    if (id) bridge.liveClose(id)
    const player = playback
    // What already came is played out, also when the rest of it failed.
    settle(
      (player?.drain() ?? Promise.resolve())
        .then(() => {
          if (error) throw error
        })
        .finally(() => player?.close())
    )
  }
  const failed = (message?: string) => end(new Error(message || t('Hermes speech stream failed.')))
  const lost = () => end(new Error(t('Lost the connection to Hermes speech.')))
  const armIdle = () => {
    clearTimeout(idle)
    if (over || !finishing) return
    idle = setTimeout(() => end(new Error(t('Hermes speech streaming timed out.'))), playback ? NEXT_AUDIO_MS : FIRST_AUDIO_MS)
  }
  const send = (row: Record<string, unknown>) => {
    const frame = JSON.stringify(row)
    if (id && open) bridge.liveSend(id, frame)
    else queue.push(frame)
  }
  const play = (bytes: Uint8Array) => {
    // Hermes sends what its voice gives it, so a frame can end halfway through a sample.
    const whole = new Uint8Array(bytes.byteLength + (half === null ? 0 : 1))
    if (half !== null) whole[0] = half
    whole.set(bytes, whole.length - bytes.byteLength)
    half = whole.length % 2 ? whole[whole.length - 1]! : null
    const samples = new Int16Array(whole.buffer, 0, Math.floor(whole.length / 2))
    if (!samples.length) return
    const first = !playback
    playback ??= pcmPlayback(rate)
    playback.play(samples)
    if (first) options.onSpeaking?.()
  }
  const control = (data: string) => {
    let frame: Record<string, unknown> | null
    try {
      frame = JSON.parse(data) as Record<string, unknown> | null
    } catch {
      return
    }
    const reason = typeof frame?.message === 'string' ? frame.message : typeof frame?.error === 'string' ? frame.error : ''
    if (frame?.type === 'start') {
      if (typeof frame.sample_rate === 'number' && frame.sample_rate > 0) rate = frame.sample_rate
    } else if (frame?.type === 'end') {
      // An end before all the words were sent, or without a sound, leaves them unsaid.
      if (finishing && playback) end()
      else failed()
    } else if (frame?.type === 'fallback' || frame?.type === 'error') failed(reason)
  }
  const handle = (event: LiveSocketEvent) => {
    if (over) return
    if (id === null) {
      if (event.type !== 'message' && event.type !== 'binary') early = [...early.slice(-63), event]
      return
    }
    if (event.id !== id) return
    if (event.type === 'open') {
      open = true
      for (const frame of queue) bridge.liveSend(id, frame)
      queue = []
      return
    }
    if (event.type === 'close' || event.type === 'error') return lost()
    if (event.type === 'binary') play(event.data)
    else control(event.data)
    armIdle()
  }
  const stopListening = bridge.onLive(handle)
  // A bridge that can't open it (the website demo's answers nothing) leaves the reply to the single recording.
  void Promise.resolve()
    .then(() => bridge.liveOpen(SPEAK_STREAM_SOCKET_PATH, profileQuery(options.profile)))
    .then(opened => {
      if (!opened?.ok) return lost()
      if (over) return bridge.liveClose(opened.id)
      id = opened.id
      const pending = early
      early = []
      for (const event of pending) handle(event)
    })
    .catch(lost)
  return {
    append: text => {
      if (!over && !finishing && text) send({ text })
    },
    finish: () => {
      if (over || finishing) return
      finishing = true
      send({ done: true })
      armIdle()
    },
    stop: () => {
      // Also while the last of it plays out: the wait on that ends now.
      end()
      playback?.settle()
      void playback?.close()
    },
    get started() {
      return playback?.started ?? false
    },
    done
  }
}
