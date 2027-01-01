/**
 * /new leaves a chat for a new one, and Hermes' plugins hear of it through its
 * `on_session_reset` hook: one carries a hand-off note into the new chat
 * (hermes-conduit issue 5498). The new chat is only made on its first send, so
 * the chat it was typed in is kept by the new one's draft until then.
 */
export const REPLACED_PATH = '/api/plugins/conduit_push/sessions/replaced'

/** The longest the first message waits for the plugins, so what they add comes before it. */
export const REPLACED_WAIT_MS = 2000

type Http = (method: 'POST', path: string, body?: unknown) => Promise<unknown>

/** Per draft (undefined: this window's one new chat, Quick Ask's), the live id of the chat /new left. */
const left = new Map<number | undefined, string>()

/** /new was typed in the chat live as `liveId`, and `draft` is the new chat it opened. */
export function noteReplacedChat(draft: number | undefined, liveId: string | null | undefined): void {
  if (liveId) left.set(draft, liveId)
}

/** Quick Ask opened a new question another way (its button, Ctrl+N, a voice ask): that one replaces no chat. */
export function forgetReplacedChat(draft: number | undefined): void {
  left.delete(draft)
}

/**
 * The draft's chat was made as `made`: tells the plugin which chat it replaced, once. Never fails, and
 * a plugin without the route (before it had one) changes nothing.
 */
export async function tellReplacedChat(http: Http, path: string, draft: number | undefined, made: string): Promise<void> {
  const old = left.get(draft)
  left.delete(draft)
  if (!old || old === made) return
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>(resolve => (timer = setTimeout(resolve, REPLACED_WAIT_MS)))
  const told = http('POST', path, { old_session_id: old, new_session_id: made }).then(
    () => undefined,
    () => undefined
  )
  await Promise.race([told, waited])
  clearTimeout(timer)
}
