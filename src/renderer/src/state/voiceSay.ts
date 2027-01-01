/** Voice Control's own sounds: short tones, and one of this computer's voices for whoever can't see the strip. */
import { language } from '@shared/i18n'
import { localVoices, voiceFor } from './localVoice'

type Tone = 'listening' | 'question' | 'done' | 'refused'
/** Two notes each, in Hz: rising to listen, falling when refused. */
const NOTES: Record<Tone, [number, number]> = { listening: [520, 780], question: [660, 660], done: [660, 520], refused: [330, 220] }

let context: AudioContext | null = null
let saying = 0

export function voiceTone(tone: Tone): void {
  try {
    context ??= new AudioContext()
    const from = context.currentTime
    NOTES[tone].forEach((hz, i) => {
      const at = from + i * 0.09
      const note = context!.createOscillator()
      const loud = context!.createGain()
      note.frequency.value = hz
      loud.gain.setValueAtTime(0, at)
      loud.gain.linearRampToValueAtTime(0.08, at + 0.015)
      loud.gain.linearRampToValueAtTime(0, at + 0.08)
      note.connect(loud).connect(context!.destination)
      note.start(at)
      note.stop(at + 0.09)
    })
  } catch {
    // No sound output: the strip still shows it.
  }
}

export async function sayAloud(text: string): Promise<void> {
  const mine = ++saying
  const voice = voiceFor(await localVoices(), language())
  if (!voice || mine !== saying) return
  window.speechSynthesis.cancel()
  const words = new SpeechSynthesisUtterance(text)
  words.voice = voice
  words.lang = voice.lang
  window.speechSynthesis.speak(words)
}

/** Quiet before the microphone opens, or it would hear this. */
export function hushVoice(): void {
  saying++
  window.speechSynthesis?.cancel()
}
