/**
 * Hermes' notice that a message waiting in a chat's queue won't run (`SessionAuthority._settle_cancelled`): one the user
 * took back or edited, one put into the running reply, or a background update a newer one replaced. It comes as a
 * `message.complete` with no text and no `status`, while another turn may be running in the chat. Read as that turn's
 * end, it told of a reply nobody wrote, drew the running reply as over and forgot what it had said so far.
 * A turn's own end always says its `status`.
 */
export function withdrawnFromQueue(event: { type: string; payload?: unknown }): boolean {
  if (event.type !== 'message.complete' || !event.payload || typeof event.payload !== 'object') return false
  const { outcome, status, text, content, rendered } = event.payload as Record<string, unknown>
  return (outcome === 'cancelled' || outcome === 'steered') && status == null && !text && !content && !rendered
}

/**
 * What the windows hear of it instead: `message.withdrawn`, for whoever waits on that very message's answer
 * (a call's background job, VoiceJobs). Null for one put into the running reply, which answers it.
 */
export function withdrawnMessage(event: { type: string; payload?: unknown }): { type: string; payload: { admission_id: string } } | null {
  const { outcome, admission_id } = (event.payload ?? {}) as { outcome?: unknown; admission_id?: unknown }
  return outcome === 'cancelled' && typeof admission_id === 'string' && admission_id ? { type: 'message.withdrawn', payload: { admission_id } } : null
}
