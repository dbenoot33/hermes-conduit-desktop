/**
 * The words that end a live call, after the phone's VoiceSpokenCommands.asksToEndCall: Conduit reads what the user
 * said itself, so a call closes even when the model hands the words over as a request or says nothing. Only a whole
 * utterance counts ("Okay, hang up please."), never one that only has the words in it ("Don't hang up", "hang up the
 * laundry reminder"). A goodbye inside a longer sentence is the model's to notice ("End call:", end_conversation).
 */
import { language, type Language } from '../../../shared/i18n'
import { HANG_UP_PHRASES } from './classicVoice'

/** The phone's built-in end phrases ("Built-in end conversation phrases" in its string catalog). */
const END_PHRASES: Record<Language, string> = {
  en: "goodbye|bye|end conversation|that's all",
  de: "tschüss|auf wiedersehen|gespräch beenden|das war's",
  es: 'adiós|chao|terminar conversación|eso es todo',
  fr: "au revoir|bye|terminer la conversation|c'est tout",
  id: 'sampai jumpa|dadah|akhiri percakapan|sudah cukup',
  it: 'arrivederci|ciao ciao|termina la conversazione|è tutto',
  ja: 'さようなら|バイバイ|じゃあね|会話を終了|以上です',
  ko: '안녕히 계세요|잘 있어|대화 종료|이제 됐어',
  pl: 'do widzenia|pa pa|zakończ rozmowę|to wszystko',
  'pt-BR': 'tchau|até logo|encerrar conversa|é só isso',
  ru: 'пока|до свидания|закончить разговор|это всё',
  tr: 'hoşça kal|görüşürüz|konuşmayı bitir|bu kadar',
  'zh-Hans': '再见|拜拜|结束对话|就这样吧',
  'zh-Hant': '再見|掰掰|拜拜|結束對話|就這樣吧'
}

/** Said around an end phrase ("okay, goodbye", "bye, thanks"), pairs ahead of their single words. */
const BEFORE = [['all', 'right'], ['thank', 'you'], ['ok'], ['okay'], ['alright'], ['thanks'], ['cool'], ['great'], ['well'], ['so'], ['please'], ['好的'], ['好'], ['谢谢']]
const AFTER = [['for', 'now'], ['thank', 'you'], ['thanks'], ['now'], ['then'], ['please'], ['谢谢']]

/** Words someone quotes aren't theirs to be taken at. */
const QUOTED = /["“”„«»「」『』]|^\s*['‘]/

/** The words without spaces, punctuation and courtesies: a transcript's "Good bye." is "goodbye". */
function spoken(text: string): string {
  const words = text.toLowerCase().replaceAll('’', "'").split(/(?:(?!')[\p{P}\s])+/u).map(word => word.replace(/^'+|'+$/g, '')).filter(Boolean)
  const strip = (courtesies: string[][], from: (length: number) => number): boolean => {
    const found = courtesies.find(each => words.length > each.length && each.every((word, i) => words[from(each.length) + i] === word))
    if (found) words.splice(from(found.length), found.length)
    return !!found
  }
  let more = true
  while (more) more = strip(BEFORE, () => 0) || strip(AFTER, length => words.length - length)
  return words.join('')
}

/** `text` is one to `limit` of `keys` back to back ("bye bye", "Bye. Goodbye."). */
function inSequence(text: string, keys: string[], limit = 3): boolean {
  return limit > 0 && keys.some(key => text.startsWith(key) && (text.length === key.length || inSequence(text.slice(key.length), keys, limit - 1)))
}

/** Whether a whole utterance asks to end the call. English counts in every language, as the calls always took it. */
export function asksToEndCall(utterance: string): boolean {
  if (QUOTED.test(utterance)) return false
  const said = spoken(utterance)
  if (!said) return false
  const phrases = [...END_PHRASES.en.split('|'), ...END_PHRASES[language()].split('|'), ...HANG_UP_PHRASES]
  return inSequence(said, phrases.map(spoken))
}

const endPhrases = (): string[] => [...END_PHRASES.en.split('|'), ...END_PHRASES[language()].split('|')]
const plain = (text: string): string => text.toLowerCase().replaceAll('’', "'").split(/(?:(?!')[\p{P}\s])+/u).filter(Boolean).join(' ')

/** Whether words say goodbye, also inside a longer sentence ("Okay, goodbye then, talk to you soon."). Asking to hang up
 * has to be all they say: "Goodbye. Wait, don't hang up" is no goodbye. */
export function saysGoodbye(words: string): boolean {
  if (QUOTED.test(words)) return false
  if (asksToEndCall(words)) return true
  const text = plain(words)
  if (HANG_UP_PHRASES.some(phrase => ` ${text} `.includes(` ${plain(phrase)} `)) || asksToStay(words)) return false
  return hasGoodbye(text)
}

/** One clause that asks for the call to go on: "No wait", "Hold on a second", "Please don't hang up yet". */
const STAY = new RegExp(
  `^(?:(?:no|oh|okay|ok|please|actually) )*(?:wait|hold on|hang on)(?: (?:just )?(?:(?:a|one) (?:second|sec|moment|minute|bit|while)|one more thing))?$|\\b(?:don't|dont|do not|not|never) (?:(?:say|saying) (?:goodbye|bye)|(?:${HANG_UP_PHRASES.join('|')}))\\b`
)

/** "Wait, don't hang up", "Don't say goodbye yet": they ask for the call to go on (English), and say no goodbye after it. */
export function asksToStay(words: string): boolean {
  for (const clause of words.split(/[.!?,;:…—。！？，、]/).reverse()) {
    const said = plain(clause)
    if (STAY.test(said)) return true
    if (asksToEndCall(clause) || hasGoodbye(said)) return false
  }
  return false
}

/** A goodbye anywhere in `text`, words parted by one space. */
function hasGoodbye(text: string): boolean {
  return endPhrases().some(phrase => {
    const key = plain(phrase)
    // Chinese and Japanese are written without spaces.
    return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(key) ? text.includes(key) : ` ${text} `.includes(` ${key} `)
  })
}

/** Whether words still being written say goodbye, or may go on to: "Good", "Okay,", "Hang". */
export function mayBeGoodbye(open: string): boolean {
  if (saysGoodbye(open) || startsAHangUp(open)) return true
  const key = spoken(open)
  return !key || BEFORE.some(each => each.join('').startsWith(key)) || endPhrases().some(phrase => spoken(phrase).startsWith(key))
}

/** The words of several drops, without the goodbye the `last` of them was: no part of what they asked for. */
export function withoutGoodbye(words: string, last: string | null): string {
  return last && asksToEndCall(last) && words.endsWith(last) ? words.slice(0, -last.length).trim() : words
}

const SENTENCE_END = /[.!?。！？؟…]\s*$/

/** "Hang", "End the": the start of asking to hang up, before the rest is written. */
export function startsAHangUp(utterance: string): boolean {
  const said = utterance.toLowerCase().split(/[\p{P}\s]+/u).filter(Boolean)
  while (said.length > 1 && BEFORE.some(each => each.length === 1 && each[0] === said[0])) said.shift()
  return said.length > 0 && HANG_UP_PHRASES.some(phrase => {
    const words = phrase.split(' ')
    // Not "you can" or "go ahead": they answer things too.
    return /^(?:hang|end|close)$/.test(words[0]!) && said.length < words.length && said.every((word, i) => word === words[i])
  })
}

/** Whether words handed over before their turn ended may still turn into a hang-up, or out of one ("Hang up… the laundry"). */
export function mayGoOnToHangUp(open: string): boolean {
  return !SENTENCE_END.test(open) && (asksToEndCall(open) || startsAHangUp(open))
}

/** Whether the last words of a turn already handed over end the call: a goodbye of its own, after a finished sentence
 * or begun as a new one ("Check the weather" … "Goodbye."), else what they make of the words before them
 * ("Please don't" … "hang up."). */
export function tailEndsCall(tail: string, before: string): boolean {
  return asksToEndCall(SENTENCE_END.test(before) || /^\P{L}*\p{Lu}/u.test(tail) ? tail : `${before} ${tail}`)
}

/**
 * The words a handoff took on a call whose handoffs close the user's turn: ones begun soon after finish them, also
 * when the model spoke in between ("Please don't" … "Sure." … "hang up."), since transcription runs behind the audio.
 */
export class HandedOverWords {
  static readonly WINDOW_MS = 5000
  private last: { text: string; at: number } | null = null
  private before: string | null = null
  private begun = false

  took(text: string, now = Date.now()): void {
    this.last = { text, at: now }
  }

  /** The user speaks: only a turn's first words say what it follows. */
  heard(now = Date.now()): void {
    if (this.begun) return
    this.begun = true
    this.before = this.last && now - this.last.at <= HandedOverWords.WINDOW_MS ? this.last.text : null
    this.last = null
  }

  /** Their turn is over: the words it finishes, or null for a turn of its own. */
  finish(now = Date.now()): string | null {
    this.heard(now)
    const before = this.before
    this.before = null
    this.begun = false
    return before
  }
}

/**
 * They asked for something in a drop of the connection and then said goodbye, in a later drop or out loud once it was
 * back: the call ends once the model is done with the request. Its first finished turn may only be "Sure.", said before
 * it hands the request over, so the call waits for quiet, and for the answer to what was handed over, but never long:
 * Hermes' later answer is in the chat.
 */
export class LeaveTaking {
  static readonly QUIET_MS = 3000
  static readonly TAIL_MS = 2000
  static readonly ANSWER_MS = 15_000
  private timer = 0
  private dueAt = 0
  // When the call would have ended, had they not begun to talk again: a goodbye said twice doesn't start the wait over.
  private takenBackDue = 0
  private leaving = false
  // The handoffs whose answer is still to come: one answered, or cancelled, says nothing of the others.
  private owed = new Set<string>()

  private paused = false
  // Recordings of a drop still being written: the model has none of those words yet.
  private writing = 0
  // The model was given what they said in a drop. `doneAt`: when it last finished a turn since.
  private given = false
  private doneAt = 0
  // Another drop came before it had been quiet long enough: not settled, however long the call is down.
  private cutOff = false
  // The goodbye was said out loud since the last drop, so after everything the recording holds.
  private outLoud = false
  // When the model closed the call itself, while the call stays.
  private modelEndedAt = 0
  // What they said since, and the word it may have cut in two.
  private late = ''
  private begun = ''

  /**
   * `held`: their request is still being put right (the model spoke of work it never handed over), which gets a while
   * longer.
   */
  constructor(private readonly end: () => void, private readonly held: () => boolean = () => false) {}

  start(): void {
    this.leaving = true
    this.paused = false
    // The model answered already: only quiet is waited for.
    const ms = this.given && this.doneAt && !this.writing && !this.owed.size ? LeaveTaking.QUIET_MS : LeaveTaking.ANSWER_MS
    this.wait(this.takenBackDue ? Math.min(ms, Math.max(0, this.takenBackDue - Date.now())) : ms)
    this.takenBackDue = 0
  }

  /** What they said in a drop is being written, for the model to get. */
  written(): void {
    this.writing += 1
  }

  /**
   * The words of a drop are here. `last`: what they said in the newest one, if anything; `ends`: it was a goodbye.
   * Whether a goodbye stands is then known: said out loud since, or in that drop, or before one they said nothing in.
   */
  came(last: string | null, ends: boolean): void {
    this.writing -= 1
    if (last && ends) this.start()
    else if (last && !this.outLoud) this.cancel()
    else this.resume()
  }

  /** Dropped again before the model could have them: they go with the next drop's. */
  dropped(): void {
    this.writing -= 1
  }

  /** The model is given the words of a drop now. */
  gave(): void {
    this.settle()
    // What was handed over for an earlier drop's request is still owed; other work never holds the call.
    if (!this.given) this.owed.clear()
    this.given = true
    this.doneAt = 0
    this.cutOff = false
    this.wait(LeaveTaking.ANSWER_MS)
  }

  /** No words came of the drop: with nothing asked, a goodbye said out loud since ends the call now. */
  nothing(): void {
    this.writing -= 1
    if (this.leaving && this.outLoud && !this.unsettled) this.end()
    else this.resume()
  }

  /** How long the model has to be quiet to be done with the request: longer while something it handed over has no answer. */
  private get stillness(): number {
    return this.owed.size ? LeaveTaking.ANSWER_MS : LeaveTaking.QUIET_MS
  }

  /** The model is done with what it was given once it has been quiet since. */
  private settle(): void {
    if (this.doneAt && !this.cutOff && Date.now() - this.doneAt > this.stillness) this.given = false
  }

  /** Something they asked for in a drop is still to reach the model, or it isn't done with it. */
  private get unsettled(): boolean {
    return this.writing > 0 || (this.given && (this.cutOff || !(this.doneAt && Date.now() - this.doneAt > this.stillness)))
  }

  /**
   * They said goodbye out loud. True: the call stays for what they asked for in a drop, and ends by itself. Said again
   * meanwhile, or heard twice, it changes nothing.
   */
  goodbye(): boolean {
    if (this.leaving) return (this.outLoud = true)
    if (!this.unsettled) return false
    this.start()
    this.outLoud = true
    return true
  }

  /** A drop held nothing but a goodbye. False: nothing they asked for before it is still open, so the call ends now. */
  goodbyeInDrop(): boolean {
    this.writing -= 1
    if (!this.unsettled) return false
    this.start()
    return true
  }

  /** A goodbye was said, and the call stays for what they asked for. */
  get stays(): boolean {
    return this.leaving
  }

  /** The model closes the call itself: not before it was given what they said in a drop.
   * `open` is what they're saying so far, when it comes in pieces: a word cut in two ("Goodb" … "ye") is read whole. */
  modelEnds(call: string, open = ''): boolean {
    if (!this.writing) return false
    this.goodbye()
    this.modelEndedAt = Date.now()
    this.late = ''
    this.begun = /\p{L}*$/u.exec(open)![0]
    this.told(call)
    return true
  }

  /** Words from a drop are still being written: the model has none of them yet. */
  get isWriting(): boolean {
    return this.writing > 0
  }

  private get isTail(): boolean {
    return Date.now() - this.modelEndedAt <= LeaveTaking.TAIL_MS
  }

  /**
   * They go on talking: a piece of what they say, or (`line`) all of it so far. Right after the model closed the call it
   * may be the goodbye it heard, written late; anything else ("Wait, don't hang up") keeps the call.
   */
  heard(words: string, line = false): void {
    if (this.isTail) {
      if (!line && !this.late && /^\p{L}/u.test(words)) this.late = this.begun
      this.late = line ? words : this.late + words
      if (mayBeGoodbye(this.late)) return
    }
    this.cancel()
  }

  /** Their turn is written out. One whose words were all there before the model closed the call is what it closed it on,
   * and so is one that came whole, with no pieces, unless it asks to stay. */
  finished(turn: string): void {
    if (!this.isTail || asksToStay(turn) || (this.late && !saysGoodbye(this.late) && !saysGoodbye(turn))) this.cancel()
    if (!asksToEndCall(turn)) this.wentOn()
    // The next turn is read by itself.
    this.late = this.begun = ''
  }

  /** What they went on to say was no goodbye said again: the next one starts the wait over. */
  wentOn(): void {
    this.takenBackDue = 0
  }

  /** They said something else, or the call is ending already. */
  cancel(): void {
    if (this.leaving) this.takenBackDue = this.paused ? 0 : this.dueAt
    this.leaving = this.paused = this.outLoud = false
    this.modelEndedAt = 0
    window.clearTimeout(this.timer)
  }

  /** The connection dropped again: they may say something else meanwhile. */
  pause(): void {
    this.paused = this.leaving
    this.takenBackDue = 0
    this.outLoud = false
    this.settle()
    this.cutOff = this.given
    window.clearTimeout(this.timer)
  }

  /** It's back, and they said nothing: the goodbye stands. */
  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.wait(LeaveTaking.ANSWER_MS)
  }

  modelSpeaks(): void {
    // Going on before it was quiet for long: that turn wasn't its last about the request.
    this.settle()
    this.doneAt = 0
    this.wait(LeaveTaking.ANSWER_MS)
  }

  /** The model handed work over: what it says before the answer doesn't end the call. */
  handedOver(id: string): void {
    this.owed.add(id)
    this.wait(LeaveTaking.ANSWER_MS)
  }

  /** The model was given that one's answer. */
  told(id: string): void {
    this.settle()
    // Other work's answer changes nothing.
    if (!this.owed.delete(id)) return
    // It has yet to say that answer.
    if (this.given && this.doneAt) this.doneAt = Date.now()
    this.wait(LeaveTaking.ANSWER_MS)
  }

  modelFinished(): void {
    this.settle()
    if (this.given) this.doneAt = Date.now()
    this.cutOff = false
    this.wait(this.owed.size || this.writing ? LeaveTaking.ANSWER_MS : LeaveTaking.QUIET_MS)
  }

  private wait(ms: number): void {
    if (!this.leaving) this.takenBackDue = 0
    if (!this.leaving || this.paused) return
    window.clearTimeout(this.timer)
    this.dueAt = Date.now() + ms
    const latest = Date.now() + ms + LeaveTaking.ANSWER_MS
    const due = () => {
      if (this.held() && Date.now() < latest) {
        this.timer = window.setTimeout(due, 200)
        return
      }
      this.leaving = false
      this.end()
    }
    this.timer = window.setTimeout(due, ms)
  }
}

/** Answers the model's end_conversation while what they said in a drop is still being written. Not UI copy. */
export const NOT_ENDED = {
  status: 'not_ended',
  message:
    "The call isn't closed yet: what the user said while the connection was down is still to reach you, and comes next. Say nothing about this. Take care of it when it comes; the call then closes by itself."
}

/** Answers a goodbye the model hands over while the call stays for what they said in a drop, which it has already. Not UI copy. */
export const GOODBYE_HELD = {
  status: 'not_ended',
  message:
    "Nothing went to Hermes for this: the user said goodbye. The call closes by itself once you're done with what they said while the connection was down. Say nothing about this."
}

/**
 * What the user said last on a call whose transcript comes in pieces, for a goodbye the model doesn't act on.
 * A pause isn't an end ("Hang up… the coat"): the words count once the model answered them, or once they read as
 * finished and it's quiet.
 */
export class LastUtterance {
  private text = ''
  private replied = false
  private cut = false

  /** `whole`: each transcript is a whole utterance, written with or without its period (Qwen), not a piece (Gemini). */
  constructor(private readonly whole = false) {}

  heard(piece: string): void {
    if (this.replied || this.whole) this.text = ''
    if (this.whole) this.cut = false
    this.replied = false
    this.text += piece
  }

  /** The model's words: what the user says after them is another utterance. */
  spoke(): void {
    this.replied = true
    this.cut = false
  }

  /** The user talked over the model: its turn ending answers nothing they say now. */
  interrupted(): void {
    this.cut = true
  }

  /** The model's turn ended: whether it answered words that end the call. */
  answered(): boolean {
    const cut = this.cut
    this.cut = false
    if (cut) return false
    this.replied = true
    return asksToEndCall(this.text)
  }

  /** Whether the words end the call as they stand. */
  get ends(): boolean {
    return (this.whole || /[.!?。！？]\s*$/.test(this.text)) && asksToEndCall(this.text)
  }
}
