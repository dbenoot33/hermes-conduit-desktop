import { heldRequestAnswer } from './heldAnswer'
import { CALL_CONTEXT_MARKER } from './requestWords'

/**
 * What the user said in a GPT-Live call that Hermes never got: a delegation Conduit answered itself (a chat search,
 * something read from the phone) took it, or the request it was in was refused. The next request that goes brings it as
 * context, in the block the phone's requests carry their recent conversation in, so "try again" still has the detail
 * (the phone's GPTLiveConversationController.keptEntries).
 */
export class KeptWords {
  private lines: string[] = []

  /** `said` didn't reach Hermes. A bare yes, no or wait means nothing later, so it's left out. */
  keep(said: string): void {
    const line = said.replace(/\s+/g, ' ').trim()
    if (line && !bare(line) && !this.lines.includes(line)) this.lines.push(line)
  }

  /**
   * `request` with everything kept, which now goes with it. `refused` puts it all back, the request included;
   * `leftBehind` puts back what was kept when only the request went.
   */
  take(request: string): { text: string; refused: () => void; leftBehind: () => void } {
    const lines = this.lines
    this.lines = []
    const putBack = (back: string[]) => {
      const since = this.lines
      this.lines = []
      for (const line of [...back, ...since]) this.keep(line)
    }
    return {
      text: lines.length ? `${request}${CALL_CONTEXT_MARKER}${lines.map(line => `User (handled separately): ${line}`).join('\n')}\n` : request,
      refused: () => putBack([...lines, request]),
      leftBehind: () => putBack(lines)
    }
  }
}

const bare = (line: string): boolean => {
  const answer = heldRequestAnswer(line)
  return answer.kind === 'yes' ? !answer.addition : answer.kind !== 'other' && !answer.change
}
