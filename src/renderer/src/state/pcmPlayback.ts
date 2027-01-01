/**
 * Plays a spoken stream's PCM as it comes, chunk after chunk without a gap: the user's speech server's
 * (speechServerSpeech.ts) and Hermes' own (hermesSpeechStream.ts).
 */
import { t } from '../../../shared/i18n'

/** How long the last queued audio may outstay its own length before playback is given up on. */
const DRAIN_GRACE_MS = 5_000

export interface PcmPlayback {
  play(samples: Int16Array): void
  /** Whether any of it has played. */
  readonly started: boolean
  /** Settles once everything queued has played, rejecting when this computer's sound is blocked. */
  drain(): Promise<void>
  /** Ends a wait on the queued audio now. */
  settle(): void
  close(): Promise<void>
}

export function pcmPlayback(sampleRate: number): PcmPlayback {
  const ctx = new AudioContext({ sampleRate })
  // A context can start suspended (a Live call holding the audio device is
  // one way), and then everything scheduled into it waits for the next click
  // anywhere: Read Aloud stayed silent until the call was hung up (desktop
  // #940). Resume it now and again on each chunk while it isn't running.
  const wake = (): void => {
    if (ctx.state === 'suspended') void ctx.resume().catch(() => undefined)
  }
  wake()
  let firstStart: number | undefined
  let playUntil = 0
  let lastEnds: Promise<void> | null = null
  let closePromise: Promise<void> | null = null
  let settleDrain: ((error?: Error) => void) | null = null
  return {
    play(samples) {
      wake()
      const floats = new Float32Array(samples.length)
      for (let i = 0; i < samples.length; i++) floats[i] = samples[i]! / 32768
      const buffer = ctx.createBuffer(1, floats.length, sampleRate)
      buffer.copyToChannel(floats, 0)
      const source = ctx.createBufferSource()
      source.buffer = buffer
      source.connect(ctx.destination)
      const at = Math.max(ctx.currentTime + 0.02, playUntil)
      source.start(at)
      firstStart ??= at
      playUntil = at + buffer.duration
      lastEnds = new Promise(resolve => (source.onended = () => resolve()))
    },
    get started() {
      // The audio clock freezes on suspension and close. A scheduled buffer
      // may still be waiting, and a later suspension cannot undo playback.
      return firstStart !== undefined && ctx.currentTime >= firstStart
    },
    /**
     * Waits for the last queued source to end. A context that stays suspended
     * never ends it: its clock stands still, so `onended` never fires and the
     * reading would hang with its listener attached (desktop #2379). Wait only
     * as long as the queued audio would take plus a margin, and let Stop settle
     * the wait at once.
     */
    drain() {
      const ends = lastEnds
      if (ends === null) return Promise.resolve()
      return new Promise<void>((resolve, reject) => {
        let settled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = (error?: Error): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          settleDrain = null
          if (error) reject(error)
          else resolve()
        }
        const queued = Math.max(0, playUntil - ctx.currentTime) * 1000
        timer = setTimeout(
          () => finish(new Error(t('Couldn’t play the reply: this computer’s sound is blocked. Click anywhere to allow it.'))),
          queued + DRAIN_GRACE_MS
        )
        settleDrain = finish
        void ends.then(() => finish())
      })
    },
    settle: () => settleDrain?.(),
    close() {
      // A second caller (Stop began the close, `done` awaits it) gets the same promise.
      closePromise ??= ctx.close().catch(() => undefined)
      return closePromise
    }
  }
}
