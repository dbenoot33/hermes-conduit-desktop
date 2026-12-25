/**
 * Voice in the composer and under replies, after the phone's: a recording
 * typed out by Hermes' transcription (dictation), sent as a voice message
 * (the audio as a file, the prompt saying what was said), and a reply read
 * aloud by Hermes' speech. These are Hermes' own routes, the ones Hermes
 * Desktop's voice uses, so they speak with the voice set up in Hermes.
 */
import { t } from '../../../shared/i18n'
import { gateway } from '../gateway'
import type { BusyMode } from './busyMode'
import { withSpokenCards } from './desktopCards'
import { withPagesSaid } from './htmlInReplies'
import { withReplyCardsSaid } from './replyCardBlocks'
import { applyCorrections, vocabularyReady } from './dictationVocabulary'

/** The file name a voice message gets, as the phone names it, so the chat shows it as one. */
export const VOICE_FILE_PREFIX = 'voice-message-'

const withProfile = (path: string, profile?: string) => (profile && profile !== 'default' ? `${path}?profile=${encodeURIComponent(profile)}` : path)

/** Hermes Desktop's transcription wait: three minutes at least, longer for a long recording, never past ten. */
export function transcriptionTimeout(dataUrlLength: number): number {
  return Math.min(600_000, Math.max(180_000, Math.ceil(dataUrlLength * 0.1)))
}

/** "0:14", "12:03", "1:02:03". */
export function durationLabel(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}

/** The prompt sent with a voice message, in English like Hermes' own attachment notes, as the phone words it. */
export function voicePromptText(seconds: number, transcript: string): string {
  const length = durationLabel(seconds)
  const words = transcript.trim()
  return words ? `[Voice message, ${length}. Transcript:]\n${words}` : `[Voice message, ${length}. No transcript: listen to the attached audio file if you can.]`
}

/**
 * A voice message's words still on their way (Hermes transcribing it), sent with the message so it goes to the chat
 * Send was clicked in, whichever chat is shown by the time the words come back. Its prompt is made once they do.
 */
export interface VoiceWords {
  /** Seconds. */
  seconds: number
  words: Promise<string>
  /** Set by the composer, which leaves who writes the words to the send: Hermes as the message arrives, or an upload of its own. */
  arrival?: VoiceArrivalWords
}

export interface VoiceArrivalWords {
  /** What Hermes heard while it recorded, '' when it wasn't listening. */
  live: Promise<string>
  /** Has the recording transcribed, for `words`: a dashboard that doesn't write voice messages out itself. */
  hear: () => void
  /** What Hermes wrote as the message arrived, for `words`. */
  wrote: (words: string) => void
}

/** What a send takes besides its words and files. */
export interface SendExtras {
  /** A voice message's words, still being transcribed: the text sent stands in until they come. */
  voiceWords?: VoiceWords
  /** This one send's busy mode, over the chat's setting: a typed `/queue <message>` or `/steer <message>` (slash.ts). */
  busyMode?: BusyMode
  /** A room reply's thread: it goes in the discussion of the message it quotes, not a new one. */
  replyThreadId?: string
}

/** A sent voice message's length and words, or null for any other message. */
export function parseVoiceMessage(text: string): { duration: string; transcript: string } | null {
  const match = /^\[Voice message, (\d+:\d{2}(?::\d{2})?)(?:\.[^\]\n]*)?\][ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return null
  return { duration: match[1]!, transcript: text.slice(match[0].length).trim() }
}

/** A voice message's file name. */
export function voiceFileName(extension: string, now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${VOICE_FILE_PREFIX}${stamp}.${extension}`
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

/** What Hermes heard: "" for silence, which isn't an error. */
export async function transcribe(base64: string, mime: string, profile?: string, signal?: AbortSignal, onFinal?: (raw: string) => void): Promise<string> {
  const dataUrl = `data:${mime};base64,${base64}`
  // A change made on the phone since reaches the fix-ups, read while Hermes listens.
  const ready = vocabularyReady()
  const answer = await gateway.http<{ transcript?: unknown; text?: unknown; error?: unknown }>(
    'POST',
    withProfile('/api/audio/transcribe', profile),
    { data_url: dataUrl, mime_type: mime },
    transcriptionTimeout(dataUrl.length),
    signal
  )
  if (typeof answer?.error === 'string' && answer.error) throw new Error(answer.error)
  const words = typeof answer?.transcript === 'string' ? answer.transcript : typeof answer?.text === 'string' ? answer.text : ''
  // The person's corrections, whatever the words are for (issue 4858).
  await ready
  onFinal?.(words.trim())
  return applyCorrections(words.trim())
}

/**
 * What Hermes heard in a recording: its live words when it streamed and they came (corrected as an upload's are),
 * else the whole recording uploaded, as the phone's Hermes dictation falls back.
 */
export async function heardWords(live: Promise<string | null> | undefined, upload: () => Promise<string>, onFinal?: (raw: string) => void): Promise<string> {
  return (await streamedWords(live, onFinal)) || upload()
}

/** What Hermes heard while it recorded, with your corrections; '' when it wasn't listening or heard nothing. */
export async function streamedWords(live: Promise<string | null> | undefined, onFinal?: (raw: string) => void): Promise<string> {
  const words = (live ? await live.catch(() => null) : null)?.trim()
  if (!words) return ''
  await vocabularyReady()
  onFinal?.(words)
  return applyCorrections(words)
}

/** What speech says for a card a reply wrote: that it's there, and what it's called. */
const writtenCardSaid = (title: string | null) => (title ? `${t('(There’s a card here.)')} ${title}.` : t('(There’s a card here.)'))

/** A reply as Hermes' speech says it: the words, without Markdown's marks, code, tags or links' addresses; a page or a card said to be one. */
export function spokenText(markdown: string): string {
  return withPagesSaid(withSpokenCards(withReplyCardsSaid(markdown, writtenCardSaid)), t('(There’s a page here.)'))
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
    .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
    .replace(/^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm, '')
    .replace(/\|/g, ', ')
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/^ +| +$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Speech for `text`, as a data: URL to play. */
export async function speak(text: string, profile?: string): Promise<string> {
  const answer = await gateway.http<{ data_url?: unknown; dataUrl?: unknown; error?: unknown }>('POST', withProfile('/api/audio/speak', profile), { text }, 120_000)
  if (typeof answer?.error === 'string' && answer.error) throw new Error(answer.error)
  const url = typeof answer?.data_url === 'string' ? answer.data_url : typeof answer?.dataUrl === 'string' ? answer.dataUrl : ''
  if (!url.startsWith('data:audio/')) throw new Error(t('Hermes returned invalid fallback audio.'))
  return url
}
