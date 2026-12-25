/**
 * Hermes moving a running turn to its fallback model (`status.update` of kind `fallback`): the
 * model chip shows the route now serving the reply, as on the phone (hermes-conduit 4432). The
 * session's info is read once, never Hermes' own copy; a gateway without `session.info` names
 * the model in its `session.usage`.
 */

type Rpc = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const named = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value : undefined)

/** Whether a `status.update` says Hermes switched the turn to a fallback model. */
export function isFallbackStatus(payload: unknown): boolean {
  return named(record(payload).kind)?.toLowerCase() === 'fallback'
}

/**
 * The model and provider the session runs on now; null when Hermes names neither. A route half
 * named by `session.info` (a provider, no model) is completed from `session.usage`, so the chip
 * never pairs the fallback's provider with the main model, or the reverse.
 *
 * A route whose provider nobody names carries `provider: undefined` rather than leaving the key
 * out: the chat merges the route over its own settings, so an absent provider would keep the
 * main route's provider beside the fallback's model (desktop#1705). The usage is read at most
 * once per call, whichever half it completes. Both reads name the profile that opened the
 * session, when it isn't the default, so Hermes finds a non-default chat.
 */
export async function readFallbackRoute(rpc: Rpc, sessionId: string, profile?: string): Promise<{ model?: string; provider?: string } | null> {
  if (!sessionId) return null
  const scoped = { session_id: sessionId, ...(profile ? { profile } : {}) }
  let usage: Record<string, unknown> | null = null
  const readUsage = async (): Promise<Record<string, unknown>> =>
    (usage ??= await rpc<unknown>('session.usage', scoped).then(record, () => ({})))
  const info = await rpc<unknown>('session.info', scoped).then(record, () => null)
  let model: string | undefined
  let provider: string | undefined
  if (info) {
    const row = Object.keys(record(info.info)).length ? record(info.info) : info
    model = named(row.model) ?? named(record(row.usage).model)
    provider = named(row.provider) ?? named(record(row.usage).provider)
  }
  if (!model) {
    const answer = await readUsage()
    model = named(record(answer.usage).model) ?? named(answer.model)
  }
  if (model && !provider) {
    const answer = await readUsage()
    provider = named(record(answer.usage).provider) ?? named(answer.provider)
  }
  // A provider alone would leave the main model beside the fallback's provider.
  if (!model) return null
  return { model, provider }
}
