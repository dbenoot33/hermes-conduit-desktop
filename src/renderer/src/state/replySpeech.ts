/**
 * A Classic call's reply spoken while Hermes still writes it, after the phone's (VoiceConversationController's speech
 * drain): each run of its words is a stream of its own, so what Hermes says before it uses a tool is heard then, and
 * the answer after it. Only the reply's own rows are read: never its thinking, a tool, or a history's progress note.
 */
import type { HermesSpeech } from './hermesSpeechStream'
import { pageAt, startsPageAt } from './htmlInReplies'
import { startsTurn, type TranscriptItem } from './transcript'
import { spokenText } from './voice'

/** A run of a reply's words, `closed` once Hermes has gone on to something else. */
export interface ReplyPart {
  text: string
  closed: boolean
}

/** The runs of words answering the message `asker` (a row's key; the newest message once its row was read again). */
export function replyParts(items: readonly TranscriptItem[], asker: string): ReplyPart[] {
  const known = items.findIndex(item => item.key === asker)
  const from = known >= 0 ? known : items.findLastIndex(startsTurn)
  const parts: ReplyPart[] = []
  let open: ReplyPart | null = null
  const close = () => {
    if (open) open.closed = true
    open = null
  }
  for (const item of items.slice(from + 1)) {
    // A message sent meanwhile cuts the row it lands in, not the words.
    if (item.kind === 'user') continue
    if (item.kind !== 'assistant' || item.commentaryOf || item.interim === 'whole') close()
    if (item.kind !== 'assistant' || item.commentaryOf || !item.text.trim()) continue
    if (open) (open as ReplyPart).text += item.text
    else parts.push((open = { text: item.text, closed: false }))
    if (item.interim) close()
  }
  return parts
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
/** A model's own thinking left in its words: never said, nor what follows one still open. */
const THOUGHTS = /^[ \t]*<(think|thinking|reasoning|thought|REASONING_SCRATCHPAD)>[\s\S]*?(?:<\/\1>|(?![\s\S]))/gim
/** The end of a sentence with more after it, past its closing marks: "3.5" goes on. */
const SENTENCE_END = /[.!?…]+["'”’)\]*_~`]*(?=\s)|[。！？]+[”’」』）]*(?=[^。！？”’」』）])/g

const odd = (text: string, mark: RegExp) => (text.match(mark)?.length ?? 0) % 2 === 1

/** Whether `text`, the start of a line, leaves a mark, link or tag open that speech drops with what's inside. */
const leavesOpen = (text: string): boolean =>
  odd(text, /`/g) ||
  odd(text, /\*\*/g) ||
  odd(text.replace(/^\s*\*\s|\*\*/g, ''), /\*/g) ||
  odd(text, /~~/g) ||
  odd(text, /(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu) ||
  /\[[^\]]*$|\]\([^)]*$|<[a-z/!][^>]*$/i.test(text)

/**
 * How much of `text`, a reply still being written, can be said now: whole lines, and whole sentences of the line being
 * written. A code block, a card or a page waits until it closes, and a table row or a directive for its line, as speech
 * says or skips those whole.
 */
export function sayable(text: string): number {
  const lines = text.split('\n')
  const last = lines.length - 1
  let at = 0
  let end = 0
  for (let i = 0; i < last; i++) {
    let next = i + 1
    const fence = FENCE.exec(lines[i]!)?.[1]
    if (fence) {
      while (next < last && !closes(lines[next]!, fence)) next++
      if (next >= last) return end
      next++
    } else if (startsPageAt(lines, i)) {
      const page = pageAt(lines, i)
      if (!page.complete) return end
      next = page.end
    } else if (/<[a-z/!][^>]*$/i.test(lines[i]!)) return end
    for (; i < next; i++) at += lines[i]!.length + 1
    i--
    end = at - 1
  }
  const line = lines[last]!
  if (/^\s*(?:[`~]{3}|[|<])|::/.test(line)) return end
  const stops = [...line.matchAll(SENTENCE_END)].map(match => match.index + match[0].length).reverse()
  const stop = stops.find(cut => !/^\s*\d+[.)]$/.test(line.slice(0, cut)) && !leavesOpen(line.slice(0, cut)))
  return stop === undefined ? end : at + stop
}

const closes = (line: string, fence: string) => {
  const mark = /^ {0,3}(`{3,}|~{3,})[ \t]*\r?$/.exec(line)?.[1]
  return !!mark && mark[0] === fence[0] && mark.length >= fence.length
}

const bare = (text: string) => text.replace(/\s+/g, '')

/** Cuts one run of words, as it grows, into the pieces to say. */
export class PartWords {
  /** The words taken so far, without their spaces: a row read again may space them otherwise. */
  private taken = ''
  /** The newest text that went on from them. */
  private text = ''

  /** What can be said now of `text`, '' for nothing yet; all the rest once `closed`. */
  next(text: string, closed: boolean): string {
    const shown = text.replace(THOUGHTS, '')
    // Words that no longer go on from what was said (a plugin rewrote the reply): the rest is said as it was written.
    if (bare(shown).startsWith(this.taken)) this.text = shown
    else if (!closed) return ''
    const rest = this.text.slice(this.offset())
    const cut = closed ? rest.length : sayable(rest)
    const words = spokenText(rest.slice(0, cut))
    this.taken += bare(rest.slice(0, cut))
    if (!words) return ''
    // Hermes speaks a sentence once it sees the space after it, and pauses at a blank line.
    const lead = /^\s*\n\s*\n/.test(rest) ? '\n\n' : ''
    const after = rest.slice(cut)
    return `${lead}${words}${/^[^\S\n]*\n/.test(after) ? '\n' : /^\s/.test(after) ? ' ' : ''}`
  }

  private offset(): number {
    let left = this.taken.length
    let at = 0
    while (left > 0 && at < this.text.length) if (!/\s/.test(this.text[at++]!)) left--
    return at
  }
}

interface Part {
  words: PartWords
  queue: string[]
  closed: boolean
  finished: boolean
  /** Its stream failed, or it was cut short: nothing more of it is said. */
  dropped: boolean
}

export interface ReplySpeechHooks {
  open(onSpeaking: () => void): HermesSpeech
  /** Its words are heard now. */
  speaking(): void
  /** All said so far, with the reply still being written. */
  waiting(): void
  /** Hermes' speech stopped after some of these words were heard: they aren't said again. */
  failed(message: string): void
  /** The reply has ended and everything of it was said. */
  finished(): void
  /** The reply has ended, and Hermes couldn't stream it before any of what's left was heard. */
  unstreamed(): void
}

/** Says one reply's parts in order as they grow. */
export class ReplySpeech {
  private parts: Part[] = []
  private at = 0
  private stream: HermesSpeech | null = null
  private ended = false
  private settled = false
  /** This Hermes couldn't stream it: the finished reply is said as one recording instead. */
  private refused = false
  private audible = false

  constructor(private hooks: ReplySpeechHooks) {}

  /** The reply as it is now; `ended` once nothing more of it comes. */
  feed(parts: readonly ReplyPart[], ended = false): void {
    if (this.settled) return
    this.ended ||= ended
    if (!this.refused)
      parts.forEach((part, i) => {
        const mine = (this.parts[i] ??= { words: new PartWords(), queue: [], closed: false, finished: false, dropped: false })
        if (mine.closed) return
        mine.closed = part.closed || ended
        const piece = mine.words.next(part.text, mine.closed)
        if (piece && !mine.dropped) mine.queue.push(piece)
      })
    if (ended) for (const part of this.parts) part.closed = true
    this.pump()
  }

  /** What's heard is only words Hermes said on its way to more work. */
  get onTheWay(): boolean {
    return !this.ended && !!this.stream && this.at === this.parts.length - 1 && this.parts[this.at]!.closed
  }

  get streams(): boolean {
    return !this.refused
  }

  /** Leaves out the rest of the part being said; the reply goes on. */
  skip(): void {
    const part = this.parts[this.at]
    const stream = this.stream
    this.stream = null
    if (part) part.dropped = true
    stream?.stop()
    this.pump()
  }

  stop(): void {
    this.settled = true
    const stream = this.stream
    this.stream = null
    stream?.stop()
  }

  private pump(): void {
    if (this.settled) return
    while (!this.refused && this.at < this.parts.length) {
      const part = this.parts[this.at]!
      if (part.dropped) part.queue = []
      if (!this.stream) {
        if (!part.queue.length) {
          if (!part.closed) break
          this.at++
          continue
        }
        this.stream = this.follow()
      }
      for (const words of part.queue.splice(0)) this.stream.append(words)
      if (part.closed && !part.finished) {
        part.finished = true
        this.stream.finish()
      }
      return
    }
    if (this.ended) {
      this.settled = true
      if (this.refused) this.hooks.unstreamed()
      else this.hooks.finished()
    } else if (this.audible) {
      this.audible = false
      this.hooks.waiting()
    }
  }

  private follow(): HermesSpeech {
    const stream = this.hooks.open(() => {
      if (this.stream !== stream) return
      this.audible = true
      this.hooks.speaking()
    })
    stream.done.then(
      () => {
        if (this.stream !== stream) return
        this.stream = null
        this.at++
        this.pump()
      },
      (error: unknown) => {
        if (this.stream !== stream) return
        this.stream = null
        if (stream.started) {
          this.parts[this.at]!.dropped = true
          this.hooks.failed(error instanceof Error ? error.message : String(error))
        } else this.refused = true
        this.pump()
      }
    )
    return stream
  }
}
