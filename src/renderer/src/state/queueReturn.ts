import { parseQuotedMessage } from './quote'
import { composerDrafts, type ComposerDraft } from './composerDrafts'

/**
 * Words a queue dock action couldn't send, as a draft for `composerDrafts.giveBack`: a message that quoted another
 * comes back with its quote as a chip, as /undo's prefill does.
 */
export function returnedDraft(text: string, author: string): ComposerDraft {
  const quoted = parseQuotedMessage(text, author)
  return quoted ? { text: quoted.message, attachments: [], quotes: quoted.quotes } : { text, attachments: [], quotes: [] }
}

/**
 * Hands a queue dock action's unsent words back to the draft of the chat the action was taken in (desktop#1116's
 * giveBack rule): joined after whatever is typed there, or kept for that chat when another one is open now — never
 * replacing a draft over it and never landing in another chat's composer (issue 2052). The key is the one captured
 * when the click was handled, before the action's await, so a chat switch while its cancel is out cannot carry the
 * words into the new chat.
 */
export async function giveBackQueueWords(key: string, run: () => Promise<string | null>, author: string): Promise<void> {
  const words = await run()
  if (words) composerDrafts.giveBack(key, returnedDraft(words, author))
}
