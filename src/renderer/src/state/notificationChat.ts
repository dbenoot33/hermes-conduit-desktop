/**
 * The chat a notification is about: what names it, and what its click opens. Worked out again at the click, since the
 * chat may have been compacted into a new session, renamed, or its bot's list read only since.
 */
import type { OpenChatRequest } from '../../../shared/ipc'
import { sameResolvedProfile, type Bot } from './bots'
import { sessionPath } from './chatActions'
import type { ChatRow } from './chats'
import type { WaitingRow } from './needsYou'
import type { ChatRef } from './notifications'
import { cleanTitle } from './text'

export interface NotifiedChat {
  /** The session the event named. */
  sessionId: string
  /** Every other id the chat is known by. */
  ids: readonly string[]
  /** What this window kept of the chat when it opened it, or the session the plugin named for one it never opened. */
  ref?: ChatRef
  /** The dashboard it's on. */
  host: string
}

/** What the window lists of the dashboard on screen. */
export interface ListedChats {
  host: string
  bots: readonly Bot[]
  rows: readonly ChatRow[]
  waiting: readonly WaitingRow[]
}

/**
 * The notified chat as this window knows it now, or undefined when nothing here does. A Bot Chat goes by its bot, at
 * the session the roster has for it. What's listed counts only for a chat on the same dashboard: profile names repeat
 * across them.
 */
export function notifiedRef({ sessionId, ids: known, ref, host }: NotifiedChat, listed: ListedChats): ChatRef | undefined {
  if (listed.host !== host) return ref
  const { bots } = listed
  const ids = new Set([sessionId, ...known, ...(ref?.storedId ? [ref.storedId] : [])])
  const botOf = (name: string | undefined) => bots.find(b => sameResolvedProfile(b.name, name, bots))
  const itsBot = bots.find(b => b.botChatId && ids.has(b.botChatId)) ?? (ref?.botChat ? botOf(ref.profile) : undefined)
  if (itsBot) return { storedId: itsBot.botChatId ?? ref?.storedId ?? null, profile: itsBot.name, title: itsBot.title, bot: itsBot.title, botChat: true }
  const row = listed.rows.find(r => ids.has(r.id))
  // A room's wait opens from Needs you, as its row does.
  const waits = listed.waiting.find(w => !w.roomId && w.sessionIds.some(id => ids.has(id)))
  const found = ref ?? (row ? { storedId: row.id, profile: row.profile } : waits ? { storedId: waits.sessionIds[0] ?? null, profile: waits.profile } : undefined)
  return found && { ...found, title: found.title ?? row?.title ?? waits?.title, bot: found.bot ?? botOf(found.profile)?.title }
}

/** How long a notification waits to learn whose chat it's about. */
const WHOSE_WAIT_MS = 3_000

/** `answer`, or undefined once `ms` have passed. */
function within<T>(answer: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<undefined>(resolve => (timer = setTimeout(() => resolve(undefined), ms)))
  return Promise.race([answer, late]).finally(() => clearTimeout(timer))
}

/**
 * The stored session behind a live id, on a Hermes without session authority, where the two differ and everything kept
 * about a chat (its title, the plugin's decision on its reply) goes by the stored one. `session.active_list` lists
 * every profile's.
 */
export async function storedIdOf(rpc: (method: string) => Promise<unknown>, liveId: string, waitMs = WHOSE_WAIT_MS): Promise<string | undefined> {
  const answer = (await within(rpc('session.active_list').catch(() => null), waitMs)) as { sessions?: unknown } | null | undefined
  const rows = Array.isArray(answer?.sessions) ? (answer.sessions as ({ id?: unknown; session_key?: unknown } | null)[]) : []
  const key = rows.find(row => row?.id === liveId)?.session_key
  return typeof key === 'string' && key ? key : undefined
}

/**
 * Whose chat an id is, asked of Hermes under each of `profiles`, for one nothing here lists: a workstream, a chat on
 * another device, one whose turn failed before the plugin kept a decision. Only the very session counts, and only when
 * one profile alone has it, so a chat is never named after another's bot.
 */
export async function whoseChat(
  http: (method: 'GET', path: string) => Promise<unknown>,
  id: string,
  profiles: readonly (string | undefined)[],
  waitMs = WHOSE_WAIT_MS
): Promise<ChatRef | undefined> {
  const asked = Promise.all(
    [...new Set(profiles.length ? profiles : [undefined])].map(async profile => {
      const row = (await http('GET', sessionPath(id, profile)).catch(() => null)) as { id?: unknown; title?: unknown } | null
      if (row?.id !== id) return []
      const title = typeof row.title === 'string' ? cleanTitle(row.title) : ''
      return [{ storedId: id, ...(profile ? { profile } : {}), ...(title ? { title } : {}) }]
    })
  )
  const found = ((await within(asked, waitMs)) ?? []).flat()
  return found.length === 1 ? found[0] : undefined
}

/** What a click opens: null for a chat with no stored session to open. */
export function notifiedOpen(ref: ChatRef | undefined, host: string): OpenChatRequest | null {
  if (!ref?.storedId) return null
  const title = ref.botChat ? (ref.bot ?? ref.title) : ref.title
  return { storedId: ref.storedId, ...(ref.profile ? { profile: ref.profile } : {}), ...(title ? { title } : {}), host, ...(ref.botChat ? { botChat: true } : {}) }
}
