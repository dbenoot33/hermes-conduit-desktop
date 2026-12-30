import { heldRequestAnswer } from './heldAnswer'
import { CALL_CONTEXT_MARKER, carries, comparable } from './requestWords'

/** A turn of the call: one object for as long as the call holds it. */
export interface CallLine {
  role: 'user' | 'assistant'
  text: string
}

/** The most of the conversation one request brings, newest first. The phone's GPTLiveConversationController.unheardContextCharacters. */
export const CALL_CONTEXT_CHARACTERS = 24_000

/**
 * What a GPT-Live call's next request brings Hermes for context, in the block the phone's requests use: everything both
 * sides said since the last request Hermes took (Eric, 2026-12-30), so a talked-through idea is all in "save a brief".
 * Kept apart, and never cut: what the user said that Hermes should have got and didn't. A delegation Conduit answered
 * itself (a chat search, something read from the phone) took it, or its request was refused (the phone's
 * GPTLiveConversationController.keptEntries).
 */
export class KeptWords {
  private lines: string[] = []
  /** Turns a request Hermes took brought already, or that were its own words. */
  private went = new WeakSet<CallLine>()
  /** The last request as it went: its own words can reach the transcript after it. */
  private last = ''

  /** `said` didn't reach Hermes. A bare yes, no or wait means nothing later, so it's left out. */
  keep(said: string): void {
    const line = flat(said)
    if (line && !bare(line) && !this.lines.includes(line)) this.lines.push(line)
  }

  /**
   * `request` with everything kept and the `turns` since the last one, which now go with it. `refused` puts it all
   * back, the request included; `leftBehind` puts back the context when only the request went.
   */
  take(request: string, turns: readonly CallLine[] = []): { text: string; refused: () => void; leftBehind: () => void } {
    const lines = this.lines
    const before = this.last
    this.lines = []
    const newTurns = turns.filter(turn => !this.went.has(turn))
    for (const turn of newTurns) this.went.add(turn)
    // The last request's own words, finished only after it went.
    const late = newTurns.find(turn => turn.role === 'user')
    const text = compose(request, lines, newTurns.filter(turn => turn !== late || !within(before, turn.text)))
    this.last = text
    const putBack = (back: string[], heard: CallLine[]) => {
      const since = this.lines
      this.lines = []
      for (const line of [...back, ...since]) this.keep(line)
      for (const turn of heard) this.went.delete(turn)
    }
    return {
      text,
      refused: () => {
        if (this.last === text) this.last = before
        putBack([...lines, request], newTurns)
      },
      leftBehind: () => {
        if (this.last === text) this.last = request
        putBack(lines, newTurns.filter(turn => turn.role !== 'user' || !within(request, turn.text)))
      }
    }
  }
}

const HANDLED = 'User (handled separately): '

function compose(request: string, kept: string[], turns: CallLine[]): string {
  // The turns that are the request itself say nothing more.
  let end = turns.length
  while (end > 0 && turns[end - 1]!.role === 'user' && within(request, turns[end - 1]!.text)) end--
  const block: string[] = []
  const users: string[] = []
  let room = CALL_CONTEXT_CHARACTERS
  for (const turn of turns.slice(0, end).reverse()) {
    const text = flat(turn.text)
    if (!text) continue
    const line = (turn.role === 'assistant' ? 'Assistant: ' : within(request, text) ? 'User: ' : HANDLED) + text
    if (line.length > room) break
    room -= line.length
    block.unshift(line)
    if (turn.role === 'user') users.unshift(text)
  }
  // Kept words the turns don't have: too far back, or said before their turn was finished.
  const said = users.join(' ')
  block.unshift(...kept.filter(line => !within(said, line)).map(line => HANDLED + line))
  return block.length ? `${request}${CALL_CONTEXT_MARKER}${block.join('\n')}\n` : request
}

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim()

const within = (text: string, words: string): boolean => {
  const own = comparable(words)
  return !!own && carries(text, own)
}

const bare = (line: string): boolean => {
  const answer = heldRequestAnswer(line)
  return answer.kind === 'yes' ? !answer.addition : answer.kind !== 'other' && !answer.change
}
