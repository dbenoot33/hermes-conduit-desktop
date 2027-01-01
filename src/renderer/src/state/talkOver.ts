/**
 * Talking over a Classic reply: when a voice over it counts, and the few
 * seconds of microphone kept so its first words aren't lost.
 *
 * The rule is the phone's (VoiceConversationController's bargeIn...): 0.3 s
 * over a fixed level, which one quiet moment inside a word doesn't start
 * over. A room that isn't quiet, a cough or typing would stop replies on
 * anything looser.
 */
export const TALK_OVER_LEVEL = 0.075
export const TALK_OVER_MS = 300
export const TALK_OVER_DIP_MS = 40
/** One level: this much sound. */
const STEP_MS = 20
/** Kept from before the voice counted: the 0.3 s that made it count, and a soft start. */
export const KEPT_BEFORE_S = 1.5

/** Hears samples in order; true once a voice has talked long enough. */
export class TalkOverDetector {
  private readonly step: number
  private peak = 0
  private filled = 0
  /** How long the voice has gone on, or null in quiet. */
  private spoke: number | null = null
  private quiet = 0

  constructor(sampleRate: number) {
    this.step = Math.max(1, Math.round((sampleRate * STEP_MS) / 1000))
  }

  hear(samples: Float32Array): boolean {
    let counts = false
    for (const sample of samples) {
      this.peak = Math.max(this.peak, Math.abs(sample))
      if (++this.filled < this.step) continue
      if (this.level(this.peak)) counts = true
      this.peak = 0
      this.filled = 0
    }
    return counts
  }

  /** The words so far don't count (Hermes was only saying it's on something). */
  reset(): void {
    this.peak = 0
    this.filled = 0
    this.spoke = null
    this.quiet = 0
  }

  private level(peak: number): boolean {
    if (peak >= TALK_OVER_LEVEL) {
      this.spoke = this.spoke === null ? 0 : this.spoke + this.quiet + STEP_MS
      this.quiet = 0
      return this.spoke >= TALK_OVER_MS
    }
    if (this.spoke === null) return false
    this.quiet += STEP_MS
    // The next loud level would come this long after the last one.
    if (this.quiet + STEP_MS > TALK_OVER_DIP_MS) {
      this.spoke = null
      this.quiet = 0
    }
    return false
  }
}

/** A recording kept as samples, so its start can be let go of while nobody talks; a WAV once stopped. The part of MediaRecorder the recorder uses. */
export class SampleRecorder {
  state: 'inactive' | 'recording' = 'inactive'
  readonly mimeType = 'audio/wav'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  private frames: Float32Array[] = []
  private length = 0

  constructor(private readonly sampleRate: number) {}

  get seconds(): number {
    return this.length / this.sampleRate
  }

  /** What's kept, oldest first. */
  get kept(): readonly Float32Array[] {
    return this.frames
  }

  start(): void {
    this.state = 'recording'
  }

  hear(samples: Float32Array): void {
    if (this.state !== 'recording') return
    this.frames.push(samples.slice())
    this.length += samples.length
  }

  /** Lets go of all but about the last `seconds`. */
  keepLast(seconds: number): void {
    while (this.frames.length > 1 && this.length - this.frames[0]!.length >= seconds * this.sampleRate) this.length -= this.frames.shift()!.length
  }

  stop(): void {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    // As MediaRecorder's, after the caller is done.
    queueMicrotask(() => {
      if (this.length) this.ondataavailable?.({ data: new Blob([wav(this.frames, this.length, this.sampleRate)], { type: this.mimeType }) })
      this.onstop?.()
    })
  }
}

/** 16-bit mono WAV. */
function wav(frames: readonly Float32Array[], length: number, sampleRate: number): ArrayBuffer {
  const bytes = new ArrayBuffer(44 + length * 2)
  const view = new DataView(bytes)
  const text = (at: number, value: string) => [...value].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)))
  text(0, 'RIFF')
  view.setUint32(4, 36 + length * 2, true)
  text(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  text(36, 'data')
  view.setUint32(40, length * 2, true)
  let at = 44
  for (const frame of frames)
    for (const sample of frame) {
      const clamped = Math.max(-1, Math.min(1, sample))
      view.setInt16(at, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
      at += 2
    }
  return bytes
}
