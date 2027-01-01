/**
 * Reads that can wait stand behind a chat that's opening. A chat's open is
 * one resume on the socket and one page of rows, about 80 ms on an idle
 * Hermes; the window's other reads (every bot's live chats, work, calls and
 * cleared notifications, the open chat's calls and tasks) went out with it,
 * and Hermes, answering them all at once, took up to 1.2 s for the page.
 */

/** The longest a read stands behind an opening chat: one that never lands doesn't stop the rest. */
export const BEHIND_OPEN_MS = 2_000

/** The chats opening now, in any of this window's panes. */
const opening = new Set<symbol>()
const waiting = new Set<() => void>()

/** A chat's open began; call what it returns once it's done or given up (more than once does nothing). */
export function noteChatOpening(): () => void {
  const open = Symbol('open')
  opening.add(open)
  return () => {
    if (!opening.delete(open) || opening.size) return
    for (const go of [...waiting]) go()
  }
}

/** Resolves once no chat is opening, `BEHIND_OPEN_MS` at most. */
export async function chatsOpened(): Promise<void> {
  // The effects of one render run together, in whatever order: an open that starts beside this read counts.
  await Promise.resolve()
  if (!opening.size) return
  await new Promise<void>(resolve => {
    const go = () => {
      clearTimeout(timer)
      waiting.delete(go)
      // The chat's rows are drawn first, and what waited then sees the ids its open settled on.
      setTimeout(resolve, 0)
    }
    const timer = setTimeout(go, BEHIND_OPEN_MS)
    waiting.add(go)
  })
}
