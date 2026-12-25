/**
 * Who wrote a gateway direct message's inbound rows, as the phone reads it
 * (InboundDMAuthor.swift). Hermes keeps no per-message author: a Mattermost
 * (or Telegram, Slack, …) message to a profile lands in that profile's
 * session as a plain `user` row, so in a multi-profile setup another agent's
 * words read exactly like the operator's own. What Hermes does keep is enough
 * for a DM, and only a DM:
 *
 * - The session row's `origin_json` names the platform, the `user_name` the
 *   chat is with and its `chat_type` (the row also carries `chat_type`,
 *   `user_id` and `source`). In a DM that one name is the only other writer
 *   there is; in a group or channel it is at best whoever opened the
 *   session, so those are never labelled.
 * - A row the operator submitted through a client carries a `submission_id`
 *   in its `display_metadata`; a row the gateway brought in does not.
 *
 * Anything short of that evidence stays unlabelled rather than guessed: no
 * origin (a session from before Hermes kept one, or a listing that doesn't
 * carry it), a chat type that isn't plainly a DM, a row whose payload carried
 * no `display_metadata` at all to check, and the typed rows a client writes
 * itself (a steer, a refused turn, a queued prompt). One gap is Hermes', not
 * closable here: an operator row written before `submission_id` existed, in a
 * DM whose origin Hermes kept, has no mark of its own and reads as inbound. A
 * per-message author upstream would retire this file.
 */

/** Chat types that are one other writer, as Hermes' adapters write them. "private" is left out on purpose: on some platforms it is a private channel, which has as many writers as a group. */
const DIRECT_CHAT_TYPES = new Set(['dm', 'direct', 'direct_message'])

/** Origins that aren't a messaging platform bringing someone else in. */
const LOCAL_PLATFORMS = new Set(['cli', 'local', 'tui', 'api', 'dashboard', 'web', 'conduit', 'cron', 'webhook'])

/** A JSON object as Hermes may send one: parsed, or the unparsed text of the column it was kept in (`origin_json`, an older backend's `display_metadata`). Anything malformed reads as none. */
function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/**
 * The name a session row's inbound DM rows are labelled with, or none when
 * the row doesn't prove a one-to-one gateway chat. The name alone: the chat
 * list already says which platform a chat came from, and a label repeating
 * it on every row is noise.
 */
export function inboundDMAuthorName(row: Record<string, unknown>): string | undefined {
  const origin = objectOf(row.origin_json)
  if (!origin) return undefined
  // The origin and the row must not disagree about the chat's shape: either
  // could be the stale one, and a DM that became a group is exactly the chat
  // whose rows must not take one name.
  const shapes = [origin.chat_type, row.chat_type].flatMap(value => {
    const shape = text(value)?.toLowerCase()
    return shape ? [shape] : []
  })
  if (!shapes.length || new Set(shapes).size !== 1 || !DIRECT_CHAT_TYPES.has(shapes[0]!)) return undefined
  // A gateway platform, named: a local origin (the CLI, the dashboard, an API
  // run) is the operator, whoever its `user_name` says.
  const platform = text(origin.platform)?.toLowerCase()
  if (!platform || LOCAL_PLATFORMS.has(platform)) return undefined
  // The name Hermes kept, never the row's `display_name` (the chat's own name
  // on some platforms) and never a bare `user_id`.
  return text(origin.user_name)
}

/**
 * Whether a persisted row's `display_metadata` marks it the operator's own
 * submission. None when the payload says nothing either way — the field
 * absent (a resume row, an older gateway) or unreadable — so the row is
 * never labelled on missing evidence. A present null or object without a
 * `submission_id` is Hermes saying no client submitted it.
 */
export function operatorSubmitted(metadata: unknown): boolean | undefined {
  if (metadata === undefined) return undefined
  if (metadata === null) return false
  const object = objectOf(metadata)
  if (!object) return undefined
  const submission = object.submission_id
  if (submission === undefined || submission === null) return false
  // An empty id marks nothing; any other value a client wrote is its own.
  return typeof submission === 'string' ? submission.trim() !== '' : true
}

/**
 * Whether a stored user row is one the gateway brought in, the only kind that
 * can take a DM's other writer's name. Typed user rows are a client's own
 * writing (a steer into a running turn, a refused turn's message), and a
 * queued prompt was submitted by a client however it was kept, so neither
 * counts, and neither does a row with no metadata to check.
 */
export function inboundDMRow(row: { display_kind?: string | null; display_metadata?: unknown }): boolean {
  if (row.display_kind?.trim()) return false
  if (objectOf(row.display_metadata)?._queued_prompt === true) return false
  return operatorSubmitted(row.display_metadata) === false
}

/**
 * The bot a DM's writer is, when the name Hermes kept is one of this
 * gateway's bots (a profile messaging another through Mattermost and the
 * like): its profile name or handle first (`hermes` for the main profile, as
 * a teammate's note reads one), else the one bot titled so. A name two bots
 * share is nobody's face, so it keeps its initial.
 */
export function dmAuthorBot<T extends { name: string; title: string }>(name: string, roster: readonly T[]): T | undefined {
  const wanted = name.trim().replace(/^@/, '').toLowerCase()
  if (!wanted) return undefined
  const exact = roster.find(
    bot => (bot.name.toLowerCase() === 'default' ? 'hermes' : bot.name.toLowerCase()) === wanted || bot.name.toLowerCase() === wanted
  )
  if (exact) return exact
  const titled = roster.filter(bot => bot.title.trim().toLowerCase() === wanted)
  return titled.length === 1 ? titled[0] : undefined
}
