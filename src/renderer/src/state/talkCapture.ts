import type { Recording } from './useRecorder'

/** One bounded hold, with no command dispatch. Late permission or transcription
 * after cancellation must never arm the form or leave the microphone open. */
export function createTalkCapture(deps: {
  start(): Promise<boolean>
  stop(): Promise<Recording | null>
  cancel(): void
  transcribe(clip: Recording, signal: AbortSignal): Promise<string>
  onPhase(phase: 'idle' | 'opening' | 'listening' | 'transcribing'): void
  onWords(words: string): void
  onError(): void
  limitMs?: number
}) {
  let phase: 'idle' | 'opening' | 'listening' | 'transcribing' = 'idle'
  let session: AbortController | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const update = (next: typeof phase) => { phase = next; deps.onPhase(next) }
  const cancel = () => {
    clearTimeout(timer)
    if (!session) return
    session.abort()
    session = null
    deps.cancel()
    update('idle')
  }
  return {
    async press() {
      if (session) return
      const attempt = new AbortController()
      session = attempt
      update('opening')
      timer = setTimeout(cancel, deps.limitMs ?? 20_000)
      try {
        const opened = await deps.start()
        if (session !== attempt) return
        if (!opened) { cancel(); deps.onError(); return }
        update('listening')
      } catch {
        if (session === attempt) { cancel(); deps.onError() }
      }
    },
    async release() {
      if (phase === 'opening') { cancel(); return }
      if (phase !== 'listening' || !session) return
      clearTimeout(timer)
      const attempt = session
      update('transcribing')
      try {
        const clip = await deps.stop()
        if (session !== attempt) return
        const words = clip ? await deps.transcribe(clip, attempt.signal) : ''
        if (session === attempt) deps.onWords(words.trim())
      } catch {
        if (session === attempt) deps.onError()
      } finally {
        if (session === attempt) { session = null; update('idle') }
      }
    },
    cancelHold() { if (phase === 'opening' || phase === 'listening') cancel() },
    cancel
  }
}
