/**
 * Live speech to text over Hermes' `/api/audio/transcribe-stream` socket, as
 * the phone's HermesLiveTranscription: `{"sample_rate": N}`, then binary
 * PCM16 frames, then `{"eos": true}`. Hermes answers `partial` frames while it
 * hears speech and one `final`, or an `error`. Every dictation here (the
 * composer's, a voice message's words, a Classic call's turn, Talk, it
 * clicks) streams while it records and keeps its recording: when the live
 * words don't come, the whole recording is uploaded as before (carried from
 * stephenlthorn's desktop#2065, which streamed Talk's).
 *
 * An `error` before any partial and before the end of speech means this
 * profile has no live speech to text (stt.streaming off, a provider without a
 * live wire): later dictations there go straight to the upload for a minute.
 * A new dictation after that can try live again. A socket that fails otherwise
 * sends only this one to the upload.
 */
import { TRANSCRIBE_SOCKET_PATH, type ConduitApi, type LiveSocketEvent } from '../../../shared/ipc'

export { TRANSCRIBE_SOCKET_PATH }

/** The phone's rate: Hermes' providers take 16 kHz mono PCM16. */
export const LIVE_SAMPLE_RATE = 16_000
/** The phone's wait for the final words after the end of speech, before the upload goes instead. */
export const FINISH_TIMEOUT_MS = 10_000
/** Audio held while the socket opens: past this the dictation goes to the upload, not to a socket that never opened. */
export const OPENING_BACKLOG_S = 30

/** Events held for one socket before liveOpen names it, and the sockets held for (their open, close and error get room past both). */
const EARLY_EVENTS = 64
const EARLY_SOCKETS = 64

/** What Hermes sends on the socket. */
type Frame = { type?: unknown; text?: unknown; transcript?: unknown }

type Bridge = Pick<ConduitApi, 'liveOpen' | 'liveSend' | 'liveClose' | 'onLive'>

/**
 * Hermes' own route takes the profile as `profile`, as the upload does (voice.ts withProfile), never the plugin's
 * `conduit_profile` that dashboardProfileQuery may choose.
 */
export const profileQuery = (profile?: string | null): Record<string, string> => (profile && profile !== 'default' ? { profile } : {})

const UNAVAILABLE_COOLDOWN_MS = 60_000
const unavailable = new Map<string, number>()
const key = (host: string | null | undefined, profile: string | null | undefined) => `${host ?? ''}\n${profile || 'default'}`

/** False during the cooldown after Hermes said this host's profile has no live speech to text. */
export function liveDictationAvailable(host: string | null | undefined, profile: string | null | undefined): boolean {
  const scope = key(host, profile)
  const retryAt = unavailable.get(scope)
  if (retryAt === undefined) return true
  if (performance.now() < retryAt) return false
  unavailable.delete(scope)
  return true
}

/** For tests. */
export function resetLiveDictation(): void {
  unavailable.clear()
}

export function pcm16(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2)
  const view = new DataView(out.buffer)
  for (let i = 0; i < samples.length; ++i) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true)
  }
  return out
}

export interface LiveDictation {
  /** The microphone's samples at LIVE_SAMPLE_RATE. */
  push(samples: Float32Array): void
  /** Seconds of audio pushed so far. */
  readonly heardSeconds: number
  /** The end of speech: the final words, or null when the recording must be uploaded instead. Once only; later calls get the same answer. */
  end(): Promise<string | null>
  cancel(): void
}

export function liveDictation(options: {
  host?: string | null
  profile?: string | null
  onPartial?: (text: string) => void
  bridge?: Bridge
  finishMs?: number
}): LiveDictation {
  const bridge = options.bridge ?? window.conduit
  const finishMs = options.finishMs ?? FINISH_TIMEOUT_MS
  let id: string | null = null
  let open = false
  let done = false
  let ending = false
  let sawPartial = false
  let heard = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let queue: Uint8Array[] = []
  // Events that came before liveOpen named this socket, by socket: the window's other sockets can't crowd out its own.
  let early = new Map<string, LiveSocketEvent[]>()
  let settle!: (words: string | null) => void
  const final = new Promise<string | null>(resolve => (settle = resolve))
  const finish = (words: string | null) => {
    if (done) return
    done = true
    clearTimeout(timer)
    queue = []
    early = new Map()
    stopListening()
    if (id) bridge.liveClose(id)
    // Hermes' own clients upload a recording whose live words came back empty: a whole-file pass can still fill it.
    settle(words?.trim() || null)
  }
  const flush = () => {
    if (!id || !open || done) return
    for (const frame of queue) bridge.liveSend(id, frame)
    queue = []
    if (ending) bridge.liveSend(id, '{"eos":true}')
  }
  const handle = (event: LiveSocketEvent) => {
    if (done) return
    if (id === null) {
      // The open may come before liveOpen answers with the socket's id.
      // Its open, close and error always find room, past other sockets' words (desktop#2101): a dropped open
      // would hold the audio, a dropped close the end, until the timeouts.
      const held = early.get(event.id) ?? []
      const lifecycle = event.type === 'open' || event.type === 'close' || event.type === 'error'
      const words = held.filter(item => item.type !== 'open' && item.type !== 'close' && item.type !== 'error').length
      const room = held.length ? (lifecycle ? held.length < EARLY_EVENTS + 4 : words < EARLY_EVENTS) : early.size < (lifecycle ? EARLY_SOCKETS * 2 : EARLY_SOCKETS)
      if (room) early.set(event.id, [...held, event])
      return
    }
    if (event.id !== id) return
    if (event.type === 'open') {
      open = true
      bridge.liveSend(id, JSON.stringify({ sample_rate: LIVE_SAMPLE_RATE }))
      flush()
    } else if (event.type === 'close' || event.type === 'error') finish(null)
    else if (event.type === 'message') {
      let frame: Frame
      try {
        const parsed: unknown = JSON.parse(event.data)
        if (!parsed || typeof parsed !== 'object') return
        frame = parsed as Frame
      } catch {
        return
      }
      if (frame.type === 'partial') {
        const text = typeof frame.text === 'string' ? frame.text.trim() : ''
        if (!text) return
        sawPartial = true
        options.onPartial?.(text)
      } else if (frame.type === 'final') {
        finish(ending && typeof frame.transcript === 'string' ? frame.transcript : null)
      } else if (frame.type === 'error') {
        if (!sawPartial && !ending) unavailable.set(key(options.host, options.profile), performance.now() + UNAVAILABLE_COOLDOWN_MS)
        finish(null)
      }
    }
  }
  const stopListening = bridge.onLive(handle)
  // A bridge that can't open it (the website demo's answers nothing) leaves the recording to the upload.
  let opening: ReturnType<Bridge['liveOpen']>
  try {
    opening = Promise.resolve(bridge.liveOpen(TRANSCRIBE_SOCKET_PATH, profileQuery(options.profile)))
  } catch {
    opening = Promise.resolve({ ok: false as const, error: 'No socket.' })
  }
  void opening
    .then(opened => {
      if (!opened?.ok) return finish(null)
      if (done) return bridge.liveClose(opened.id)
      id = opened.id
      const pending = early.get(opened.id) ?? []
      early = new Map()
      for (const event of pending) handle(event)
    })
    .catch(() => finish(null))
  return {
    push(samples) {
      if (done || ending || !samples.length) return
      heard += samples.length / LIVE_SAMPLE_RATE
      const frame = pcm16(samples)
      if (id && open) return bridge.liveSend(id, frame)
      if (heard > OPENING_BACKLOG_S) return finish(null)
      queue.push(frame)
    },
    get heardSeconds() {
      return heard
    },
    end() {
      if (done || ending) return final
      ending = true
      timer = setTimeout(() => finish(null), finishMs)
      flush()
      return final
    },
    cancel() {
      finish(null)
    }
  }
}
