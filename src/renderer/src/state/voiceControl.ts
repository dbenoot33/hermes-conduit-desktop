/**
 * Voice Control, one press of the talk key at a time: it listens, then scrolls the window in front or asks before
 * sending the words to Hermes. The microphone, the scrolling and the sending are handed in, so every path here is
 * tested without them. A press, an answer or Escape that comes late finds its turn over and does nothing.
 */
import { t } from '../../../shared/i18n'
import { parseVoiceAnswer, parseVoiceRequest } from '../../../shared/voiceCommands'

/** Where the words come from: Hermes dictation or the offline model (voiceEars.ts). */
export interface Ear {
  /** The microphone, open once this answers null; else why it isn't, said to the user. */
  open(partial: (words: string) => void): Promise<string | null>
  /** Closes the microphone and gives the words; a throw's message is said to the user. */
  finish(): Promise<string>
  cancel(): void
}

export type VoiceView =
  | { at: 'idle' }
  | { at: 'opening'; asked?: string }
  | { at: 'listening'; words: string; asked?: string }
  | { at: 'thinking'; words: string }
  | { at: 'ask'; text: string; note: string }
  | { at: 'scrolling' }
  | { at: 'done'; title: string; body: string; bad: boolean }

export interface VoiceDeps {
  ear(): Ear
  view(view: VoiceView): void
  /** Why it can't start now, or null. */
  refusal(): string | null
  scroll(text: string): Promise<{ ok: boolean; message: string }>
  stopScroll(): void
  send(text: string): Promise<string | null>
  languages(): string[]
  now?(): number
}

export const LISTEN_MS = 60_000
/** A question left alone goes away; it's never taken for a yes. */
export const ASK_MS = 60_000
export const KEEP_SCROLLING_MS = 30_000
export const DONE_MS = 3200
export const BAD_MS = 7000
const AGAIN_MS = 15_000

export function createVoiceControl(deps: VoiceDeps) {
  const now = deps.now ?? (() => performance.now())
  let at: VoiceView['at'] = 'idle'
  let turn = 0
  let ear: Ear | null = null
  let question: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: { text: string; at: number } | null = null

  const show = (view: VoiceView) => {
    at = view.at
    deps.view(view)
  }
  const later = (ms: number, run: () => void) => {
    clearTimeout(timer)
    timer = setTimeout(run, ms)
  }
  const done = (title: string, body = '', bad = false) => {
    turn++
    question = null
    show({ at: 'done', title, body, bad })
    later(bad ? BAD_MS : DONE_MS, () => show({ at: 'idle' }))
  }
  const ask = (text: string, note = '') => {
    turn++
    question = text
    show({ at: 'ask', text, note })
    later(ASK_MS, () => done(t('No answer, so nothing was sent.')))
  }
  const failed = (error: unknown) => done(error instanceof Error && error.message ? error.message : t('Voice command unavailable. Check microphone access and Hermes dictation.'), '', true)

  async function listen() {
    const mine = ++turn
    const asked = question ?? undefined
    clearTimeout(timer)
    const own = deps.ear()
    ear = own
    show({ at: 'opening', asked })
    let refused: string | null
    try {
      refused = await own.open(words => mine === turn && at === 'listening' && show({ at: 'listening', words, asked }))
    } catch (error) {
      if (mine !== turn) return
      ear = null
      return failed(error)
    }
    if (mine !== turn) return
    if (refused !== null) {
      ear = null
      return done(refused, '', true)
    }
    show({ at: 'listening', words: '', asked })
    later(LISTEN_MS, () => void finish())
  }

  async function finish() {
    const own = ear
    if (!own) return
    const mine = ++turn
    ear = null
    clearTimeout(timer)
    show({ at: 'thinking', words: '' })
    try {
      const words = await own.finish()
      if (mine === turn) act(words)
    } catch (error) {
      if (mine === turn) failed(error)
    }
  }

  function act(words: string) {
    const said = words.trim()
    if (question !== null) {
      const text = question
      if (!said) return ask(text, t('No words heard.'))
      const answer = parseVoiceAnswer(said, deps.languages())
      if (answer === 'yes') return void yes()
      if (answer === 'no') return done(t('Cancelled.'))
      return ask(text, t('I heard “{words}”.', { words: said }))
    }
    const request = parseVoiceRequest(said, deps.languages())
    switch (request.kind) {
      case 'empty':
        return done(t('No words heard.'))
      case 'stop':
        return done(t('Cancelled.'))
      case 'not':
        return done(t('Nothing done.'), t('I heard “{words}”.', { words: said }))
      case 'again':
        return last && now() - last.at <= AGAIN_MS ? void scroll(last.text) : ask(said)
      case 'scroll':
        return void scroll(request.text)
      case 'keep':
        return void keepScrolling(request.up)
      case 'hermes':
        return ask(request.text)
    }
  }

  async function scroll(text: string) {
    const mine = ++turn
    clearTimeout(timer)
    show({ at: 'scrolling' })
    const result = await deps.scroll(text).catch(() => ({ ok: false, message: '' }))
    if (mine !== turn) return
    if (!result.ok) return done(result.message || t('The action failed.'), '', true)
    last = { text, at: now() }
    done(text.includes(' up') ? t('Scrolled up.') : t('Scrolled down.'))
  }

  async function keepScrolling(up: boolean) {
    const mine = ++turn
    clearTimeout(timer)
    show({ at: 'scrolling' })
    const until = now() + KEEP_SCROLLING_MS
    while (now() < until) {
      const result = await deps.scroll(up ? 'scroll up 2' : 'scroll down 2').catch(() => ({ ok: false, message: '' }))
      if (mine !== turn) return
      if (!result.ok) return done(result.message || t('The action failed.'), '', true)
      await new Promise(resolve => setTimeout(resolve, 250))
      if (mine !== turn) return
    }
    done(t('Stopped.'))
  }

  async function yes() {
    // Once: the same press on two paths (the key and the button) sends one question.
    if (question === null) return
    const text = question
    const mine = ++turn
    question = null
    ear?.cancel()
    ear = null
    clearTimeout(timer)
    show({ at: 'thinking', words: '' })
    const problem = await deps.send(text).catch(() => t('Not connected to Hermes.'))
    if (mine !== turn) return
    if (problem !== null) done(problem, '', true)
    else done(t('Sent. The answer is in Quick Ask.'))
  }

  function cancel(title = t('Cancelled.')) {
    if (at === 'idle') return
    if (at === 'done') {
      clearTimeout(timer)
      return show({ at: 'idle' })
    }
    ear?.cancel()
    ear = null
    deps.stopScroll()
    done(title)
  }

  return {
    press() {
      if (at === 'listening') return void finish()
      if (at === 'scrolling') return cancel(t('Stopped.'))
      if (at === 'opening' || at === 'thinking') return cancel()
      const refused = deps.refusal()
      if (refused !== null) return done(refused, '', true)
      void listen()
    },
    yes: () => void yes(),
    cancel: () => cancel(at === 'scrolling' ? t('Stopped.') : undefined),
    /** Its page goes: nothing is shown any more, and nothing goes on. */
    dispose() {
      turn++
      question = null
      clearTimeout(timer)
      ear?.cancel()
      ear = null
      deps.stopScroll()
    }
  }
}
