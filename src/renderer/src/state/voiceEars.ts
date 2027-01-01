/**
 * Voice Control's two ways to hear. Hermes dictation streams to the dashboard as every dictation in Conduit does. The
 * offline model (Wake phrase's) hears it on this computer; when it can't, that's said, and the audio goes nowhere else.
 */
import { t } from '../../../shared/i18n'
import type { Ear } from './voiceControl'
import type { Recording, LiveOptions } from './useRecorder'
import { blobToBase64, heardWords, transcribe } from './voice'

export interface VoiceRecorder {
  start(options?: { live?: LiveOptions }): Promise<boolean>
  stop(): Promise<Recording | null>
  cancel(): void
}

export function hermesEar(recorder: VoiceRecorder, host: string): Ear {
  const abort = new AbortController()
  return {
    async open(partial) {
      const opened = await recorder.start({ live: { host, onPartial: partial } })
      return opened ? null : t('Voice command unavailable. Check microphone access and Hermes dictation.')
    },
    async finish() {
      const clip = await recorder.stop()
      if (!clip) return ''
      try {
        return await heardWords(clip.live, async () => {
          const data = await blobToBase64(clip.blob)
          return abort.signal.aborted ? '' : transcribe(data, clip.mime, undefined, abort.signal)
        })
      } catch {
        throw new Error(t('Voice command unavailable. Check microphone access and Hermes dictation.'))
      }
    },
    cancel() {
      abort.abort()
      recorder.cancel()
    }
  }
}

type Wake = Pick<Window['conduit']['wake'], 'guestListen' | 'onGuestHeard' | 'modelCopy'>
/** The engine reads its model from disk first, which can take a while on a slow one. */
const OPEN_MS = 30_000
const FINISH_MS = 15_000

export function localEar(wake: Wake): Ear {
  const id = `voice-${crypto.randomUUID()}`
  let ended = false
  let listening = false
  let opened: ((ready: boolean) => void) | null = null
  let heard: ((words: string | null) => void) | null = null
  const end = () => {
    if (ended) return
    ended = true
    off()
    if (listening) wake.guestListen(id, 'end')
    opened?.(false)
    heard?.(null)
  }
  const off = wake.onGuestHeard(event => {
    if (event.id !== id || ended) return
    if (event.ready) opened?.(true)
    else if (typeof event.text === 'string' && heard) {
      heard(event.text)
      end()
    } else end()
  })
  const within = <T,>(ms: number, late: T, run: (answer: (value: T) => void) => void) =>
    new Promise<T>(resolve => {
      const timer = setTimeout(() => resolve(late), ms)
      run(value => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  return {
    async open() {
      const model = await wake.modelCopy().catch(() => null)
      if (ended) return ''
      if (!model) {
        end()
        return t('Offline speech isn’t installed. Nothing was recorded or sent.')
      }
      const ready = await within(OPEN_MS, false, answer => {
        opened = answer
        listening = true
        wake.guestListen(id, 'command')
      })
      opened = null
      if (ready) return null
      end()
      return t('Offline speech didn’t start. Nothing was sent.')
    },
    async finish() {
      const words = ended
        ? null
        : await within<string | null>(FINISH_MS, null, answer => {
            heard = answer
            wake.guestListen(id, 'finish')
          })
      end()
      if (words === null) throw new Error(t('Offline speech stopped. Nothing was sent.'))
      return words
    },
    cancel: end
  }
}
