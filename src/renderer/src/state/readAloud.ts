/**
 * Read Aloud: one reply at a time, spoken by Hermes' voice, this
 * computer's or the speech server's, as Settings > Voice picks (speechOutput.ts). Asking for
 * another stops the first; the message playing is told to whoever listens,
 * so its menu says Stop. Each reading keeps a trace of how it went
 * (Settings > Last Read Aloud), without the reply's words.
 */
import { useState, useSyncExternalStore } from 'react'
import { startReadingTrace, type CallTrace } from './callTrace'
import { withoutDrawnCards } from './media'
import { speak, spokenText } from './voice'
import { speechOutput } from './speechOutput'
import { speakHere } from './speechServerSpeech'
import { readAloudSpeed } from './classicVoice'

let playing: { key: string; audio: HTMLAudioElement | null; trace: CallTrace; stop?: () => void } | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach(listener => listener())

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The message being read or fetched, by its key. */
export function useReadingKey(): string | null {
  const now = () => playing?.key ?? null
  return useSyncExternalStore(subscribe, now, now)
}

export function stopReading() {
  if (playing) {
    playing.trace.end('stopped')
  }
  playing?.audio?.pause()
  playing?.stop?.()
  playing = null
  tell()
}

/** Stops the reading of `key` if it's the one playing, for a page that takes its Stop away with it. */
export function stopReadingOf(key: string) {
  if (playing?.key === key) stopReading()
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`
/** A data URL's size and kind, for the trace: never its audio. */
function clipSize(url: string): string {
  const comma = url.indexOf(',')
  const kind = url.slice(5, comma).split(';')[0] || 'audio'
  return `${Math.round(((url.length - comma - 1) * 3) / 4 / 1024)} KB of ${kind}`
}

/** Reads `text` aloud; throws when Hermes can't speak it. */
export async function readAloud(key: string, text: string, profile?: string): Promise<void> {
  stopReading()
  const words = spokenText(text)
  if (!words) return
  const trace = startReadingTrace(`Reading a reply: ${words.length} of its ${text.length} characters to speak`)
  const mine: NonNullable<typeof playing> = { key, audio: null, trace }
  playing = mine
  tell()
  const asked = Date.now()
  const output = speechOutput(profile)
  if (output !== 'hermes') {
    trace.step(output === 'computer' ? 'Speaking with this computer’s voice' : 'Speaking with your speech server')
    const spoken = speakHere(words, output, profile, step => trace.step(step), readAloudSpeed())
    mine.stop = spoken.stop
    trace.step('Playing')
    try {
      await spoken.done
      if (playing === mine) {
        trace.end('finished playing')
        playing = null
        tell()
      }
    } catch (e) {
      trace.step(`Failed: ${e instanceof Error ? e.message : 'error'}`)
      if (playing === mine) {
        trace.end('error')
        playing = null
        tell()
      }
      throw e
    }
    return
  }
  try {
    trace.step('Speaking with Hermes speech')
    const url = await speak(words, profile)
    trace.step(`Hermes speech answered after ${seconds(Date.now() - asked)}: ${clipSize(url)}`)
    if (playing !== mine) return
    const audio = new Audio(url)
    // Faster without a higher voice: the browser keeps the pitch.
    audio.defaultPlaybackRate = audio.playbackRate = readAloudSpeed()
    mine.audio = audio
    audio.onloadedmetadata = () => Number.isFinite(audio.duration) && trace.step(`Audio is ${audio.duration.toFixed(1)} s long`)
    let started = false
    audio.onplaying = () => {
      trace.step(started ? 'Playing again' : 'Playing')
      started = true
    }
    // Before the first audio, waiting is only the clip loading.
    audio.onwaiting = () => started && trace.step('Playback waiting for audio')
    audio.onerror = () => {
      trace.step(`Playback failed (${audio.error?.code ?? '?'})`)
      if (playing === mine) {
        trace.end('error')
        playing = null
        tell()
      }
    }
    audio.onended = () => {
      if (playing !== mine) return
      trace.end('finished playing')
      playing = null
      tell()
    }
    await audio.play()
  } catch (e) {
    trace.step(`Failed: ${e instanceof Error ? e.name : 'error'}`)
    if (playing === mine) {
      trace.end('error')
      playing = null
      tell()
    }
    throw e
  }
}

/**
 * What Read Aloud says of a report (an Inbox feed's, a scheduled job's card): its title, then its text, without the
 * files it delivered. A feed report's links are for clicking, so they aren't part of it.
 */
export function reportSpoken(title: string, body: string): string {
  return [title.trim(), withoutDrawnCards(body).trim()].filter(Boolean).join('\n\n')
}

/** A Read Aloud button's state for one text: whether it's being read, the click that starts or stops it, and why the last try failed. */
export function useReadAloud(key: string, text: () => string, profile?: string): { reading: boolean; onToggle: () => void; problem: string | null } {
  const reading = useReadingKey() === key
  // Kept with the text it was about, so another one shown in its place doesn't say it.
  const [problem, setProblem] = useState<{ key: string; message: string } | null>(null)
  return {
    reading,
    onToggle: () => {
      setProblem(null)
      if (reading) return stopReading()
      readAloud(key, text(), profile).catch(e => setProblem({ key, message: e instanceof Error ? e.message : String(e) }))
    },
    problem: problem && problem.key === key ? problem.message : null
  }
}

const AUTO_KEY = 'conduit.readRepliesAloud'

/** Settings > Read replies aloud: each reply in the open chat is read as its turn ends. Off by default, as on the phone. */
export function readsRepliesAloud(): boolean {
  try {
    return localStorage.getItem(AUTO_KEY) === 'on'
  } catch {
    return false
  }
}

export function setReadsRepliesAloud(on: boolean): void {
  try {
    localStorage.setItem(AUTO_KEY, on ? 'on' : 'off')
  } catch {
    // Private storage: off stands.
  }
  if (!on) stopReading()
}
