/**
 * What the user says while a live call reconnects (hermes-conduit issue 3874), after the phone's LiveCallGap: the
 * provider can't hear it, so the call keeps recording its microphone from the drop until it's back, and the model is
 * given those words. The phone transcribes on the device; a computer has no recognizer of its own, so Hermes
 * transcribes the recording, as it does the computer's voice messages, once the connection is back. A soft cue says
 * the call dropped. Every live call shares it: Gemini, Qwen, Grok, Local Live and GPT-Live.
 */
import { blobToBase64, transcribe } from './voice'

/** How long a call waits for the gap's words before it goes on without them. */
export const GAP_TRANSCRIPTION_WAIT_MS = 8_000
/** A gap's recording stops here, so a long outage doesn't grow without end; what was said first is kept. */
export const GAP_MAX_MS = 60_000
const QUOTED = 1_200

/** Tells the model what the user said while the call was down, in the phone's words (LiveCallGap.note). */
export function gapNote(words: string): string {
  const quoted = words.slice(0, QUOTED).replace(/"/g, "'").replace(/\[/g, '(').replace(/\]/g, ')')
  return `[While the connection was down, the user said this, as transcribed (it may have small mistakes): "${quoted}". You didn't hear it before. If it needs an answer, answer it now; don't repeat it back.]`
}

/** A peak under this (about -40 dBFS) is silence or road noise, as on the phone (LiveCallGapRecorder.speechPeak). */
export const SPEECH_PEAK = 0.01

export interface GapRecorder {
  start(): void
  /** While the user has the call muted: nothing is kept. */
  pause(): void
  resume(): void
  /** The recording, or null when it held no speech. */
  stop(): Promise<Blob | null>
}

/** A MediaRecorder on the call's microphone, with a level meter so silence isn't sent to be transcribed; null where
 * there's none to record with. */
export function mediaGapRecorder(stream: MediaStream): GapRecorder | null {
  if (typeof MediaRecorder === 'undefined') return null
  let recorder: MediaRecorder
  try {
    recorder = new MediaRecorder(stream)
  } catch {
    return null
  }
  const parts: Blob[] = []
  recorder.ondataavailable = event => event.data.size && parts.push(event.data)
  let cap = 0
  let meter = 0
  let heard = false
  let measure = () => {}
  let ctx: AudioContext | null = null
  const listen = () => {
    if (typeof AudioContext === 'undefined') return void (heard = true)
    try {
      ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 2048
      ctx.createMediaStreamSource(stream).connect(analyser)
      const samples = new Float32Array(analyser.fftSize)
      measure = () => {
        if (heard || recorder.state !== 'recording') return
        analyser.getFloatTimeDomainData(samples)
        for (const sample of samples) if (Math.abs(sample) >= SPEECH_PEAK) return void ((heard = true), quiet())
      }
      meter = window.setInterval(measure, 50)
    } catch {
      heard = true
    }
  }
  const quiet = () => {
    window.clearInterval(meter)
    void ctx?.close().catch(() => undefined)
    ctx = null
  }
  return {
    start: () => {
      recorder.start()
      listen()
      cap = window.setTimeout(() => {
        measure()
        quiet()
        if (recorder.state !== 'inactive') recorder.stop()
      }, GAP_MAX_MS)
    },
    pause: () => recorder.state === 'recording' && recorder.pause(),
    resume: () => recorder.state === 'paused' && recorder.resume(),
    stop: () =>
      new Promise(resolve => {
        window.clearTimeout(cap)
        measure()
        quiet()
        const done = () => resolve(heard && parts.length ? new Blob(parts, { type: recorder.mimeType || 'audio/webm' }) : null)
        if (recorder.state === 'inactive') return done()
        recorder.addEventListener('stop', done, { once: true })
        recorder.stop()
      })
  }
}

/** Hermes' words for a recording, or null for none, a failure, or a wait past GAP_TRANSCRIPTION_WAIT_MS. */
export async function hermesGapWords(blob: Blob, profile?: string): Promise<string | null> {
  // A recording can become unreadable. The call still needs its no-words reply to finish rejoining.
  const audio = await blobToBase64(blob).catch(() => null)
  if (audio === null) return null
  // Once the call stops waiting, the transcription ends in main too, instead of running to its own timeout.
  const stop = new AbortController()
  const words = transcribe(audio, blob.type || 'audio/webm', profile, stop.signal).then(
    text => text.trim() || null,
    () => null
  )
  let timer = 0
  const late = new Promise<null>(resolve => {
    timer = window.setTimeout(() => {
      stop.abort()
      resolve(null)
    }, GAP_TRANSCRIPTION_WAIT_MS)
  })
  return Promise.race([words, late]).finally(() => window.clearTimeout(timer))
}

/** One call's gap: `begin` when the connection drops (true the first time in a drop), `finish` once it's back. */
export class CallGap {
  private recorder: GapRecorder | null = null
  private muted = false
  // Words a drop's call couldn't give the model (it dropped again first): they go with the next gap's.
  private carried: string | null = null
  private inFlight = 0
  /** The newest recording's own words, without those carried from an earlier drop: a goodbye after a request is still one. */
  last: string | null = null
  private finishing: Promise<void> = Promise.resolve()

  constructor(
    private readonly profile: string | undefined,
    private readonly makeRecorder: (stream: MediaStream) => GapRecorder | null = mediaGapRecorder,
    private readonly words: (blob: Blob, profile?: string) => Promise<string | null> = hermesGapWords
  ) {}

  get recording(): boolean {
    return this.recorder !== null
  }

  /** Whether `finish` has anything to give: a recording, or words carried over. */
  get pending(): boolean {
    return this.recorder !== null || this.carried !== null || this.inFlight > 0
  }

  /** Keeps words the call couldn't deliver for the next `finish`. */
  carry(words: string): void {
    this.carried = this.carried ? `${this.carried} ${words}` : words
  }

  begin(stream: MediaStream | null): boolean {
    if (this.recorder || !stream) return false
    const recorder = this.makeRecorder(stream)
    if (!recorder) return false
    try {
      recorder.start()
      if (this.muted) recorder.pause()
    } catch {
      return false
    }
    this.recorder = recorder
    return true
  }

  /** A muted user isn't recorded, as on the phone. */
  setMuted(muted: boolean): void {
    this.muted = muted
    if (muted) this.recorder?.pause()
    else this.recorder?.resume()
  }

  /**
   * The words said during the drop, with any carried over. An earlier `finish` still transcribing is waited for,
   * and words its caller carries (the call dropped again meanwhile) come with this one. Not async on purpose:
   * the caller's `then` on an earlier finish runs before a later finish reads what was carried.
   */
  finish(): Promise<string | null> {
    const recorder = this.recorder
    this.recorder = null
    const earlier = this.finishing
    this.inFlight += 1
    const run = (async () => {
      try {
        // A recorder that fails to stop has no words: the call still has to finish rejoining.
        const blob = recorder ? await recorder.stop().catch(() => null) : null
        const words = blob ? await this.words(blob, this.profile) : null
        await earlier
        const carried = this.carried
        this.carried = null
        this.last = words
        return [carried, words].filter(Boolean).join(' ') || null
      } finally {
        this.inFlight -= 1
      }
    })()
    this.finishing = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  cancel(): void {
    const recorder = this.recorder
    this.recorder = null
    this.carried = null
    void recorder?.stop()
  }
}

/** The soft cue a call plays when its connection drops, made in code like the phone's (LiveCallDropCue). */
export function playDropCue(): void {
  if (typeof AudioContext === 'undefined') return
  try {
    const ctx = new AudioContext()
    const notes: [number, number, number][] = [
      [587, 0, 0.09],
      [440, 0.13, 0.14]
    ]
    for (const [frequency, at, length] of notes) {
      const tone = ctx.createOscillator()
      const level = ctx.createGain()
      tone.frequency.value = frequency
      const start = ctx.currentTime + at
      level.gain.setValueAtTime(0, start)
      level.gain.linearRampToValueAtTime(0.12, start + 0.012)
      level.gain.setValueAtTime(0.12, start + length - 0.012)
      level.gain.linearRampToValueAtTime(0, start + length)
      tone.connect(level).connect(ctx.destination)
      tone.start(start)
      tone.stop(start + length)
    }
    window.setTimeout(() => void ctx.close().catch(() => undefined), 600)
  } catch {
    // A cue is a courtesy: the call goes on without it.
  }
}
