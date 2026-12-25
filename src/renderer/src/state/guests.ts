/**
 * Settings > Multiplayer > Guests, after the phone's GuestsClient.swift: the
 * people this Hermes shares bots with, over the plugin's `/guests` routes
 * (notifier dashboard/api/guests.py), shown while the plugin reports the
 * `guests` capability. An invite is an `https://hermesconduit.app/join#…` link
 * (or the older `conduit://guest#…`) the guest pastes or opens; it carries a
 * one-time secret, so it's never logged.
 */
import { useEffect, useState } from 'react'
import { t } from '../../../shared/i18n'
import { GUEST_INVITE_PREFIX, GUEST_WEB_INVITE_PREFIX } from '../../../shared/guestTypes'
import { familyTrustNote, joinSentences } from './guestCopy'

export const GUESTS_CAPABILITY = 'guests'
export const GUESTS_PATH = '/api/plugins/conduit_push/guests'
/** Past the plugin's own 50 s for a call that waits on the mailbox. */
export const GUESTS_MAILBOX_TIMEOUT_MS = 55_000
export { GUEST_INVITE_PREFIX, GUEST_WEB_INVITE_PREFIX }
/** The daily limits offered, `null` for off (the phone's). */
export const DAILY_LIMITS: (number | null)[] = [null, 10, 25, 50, 100]
export const MAX_GUEST_NAME = 64

export type GuestMode = 'shared' | 'private'

export interface OwnerGuestDevice { id: string; name: string; lastSeen: number | null }
export interface OwnerGuestAllowed { bot: string; pattern: string }
export interface OwnerGuest {
  id: string
  name: string
  mode: GuestMode
  /** Every bot in the grant, including stale ones. */
  bots: string[]
  /** Confirmed stale IDs, in the host's order. Null: an older plugin did not send stale_bots. */
  staleBots: string[] | null
  /** Opaque grant revision. Null: an older plugin did not send grant_revision. */
  grantRevision: string | null
  capPerDay: number | null
  /** "Can run commands and schedule jobs": off unless the owner turns it on. */
  commands: boolean
  devices: OwnerGuestDevice[]
  turnsToday: number
  turnsThisMonth: number
  allowed: OwnerGuestAllowed[]
  revoked: boolean
}
export interface GuestsList {
  guests: OwnerGuest[]
  privateSessions: Set<string>
  /** False when a guest row could not be decoded; owner management rejects it instead of treating the row as absent. */
  complete: boolean
}
export interface GuestInviteMade { url: string; id: string; name: string; expiresAt: number }

/** A refusal from the guests routes, by its code. */
export class GuestsError extends Error {
  constructor(readonly code: string, message = code) {
    super(message)
    this.name = 'GuestsError'
  }
}

export type GuestsHttp = <T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, timeoutMs?: number) => Promise<T>

type Json = Record<string, unknown>
const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)
const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/

function segment(id: string): string {
  if (!SEGMENT.test(id)) throw new GuestsError('invalid')
  return id
}

/** The code a dashboard refusal carries: the bridge passes `detail` on as "code: message". */
export function guestsCode(error: unknown): string | null {
  if (error instanceof GuestsError) return error.code
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return /^([a-z_]+):/.exec(message)?.[1] ?? null
}

/** The host's own message after a refusal's `code: ` prefix, when it gave one. */
function guestsDetail(error: unknown, code: string): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const text = (message.startsWith(`${code}:`) ? message.slice(code.length + 1) : message).trim()
  return text && text !== code ? text : ''
}

export function parseGuest(value: unknown): OwnerGuest | null {
  const row = obj(value)
  if (typeof row.id !== 'string' || typeof row.name !== 'string' || (row.mode !== 'shared' && row.mode !== 'private')) return null
  const usage = obj(row.usage)
  const bots = Array.isArray(row.bots) ? row.bots.filter((b): b is string => typeof b === 'string') : []
  // Absent/malformed stale_bots is an older plugin, not proof of anything; only a valid ordered subset is authoritative.
  const rawStale = row.stale_bots
  const staleBots = Array.isArray(rawStale) && rawStale.every((b) => typeof b === 'string' && bots.includes(b))
    ? [...new Set(rawStale as string[])] : null
  const rawRevision = row.grant_revision
  const grantRevision = typeof rawRevision === 'string' && rawRevision.trim() ? rawRevision : null
  return {
    id: row.id, name: row.name, mode: row.mode,
    bots, staleBots, grantRevision,
    capPerDay: num(row.cap_per_day),
    commands: row.commands === true,
    devices: (Array.isArray(row.devices) ? row.devices : []).flatMap((d) => {
      const device = obj(d)
      return typeof device.id === 'string' ? [{ id: device.id, name: typeof device.name === 'string' ? device.name : '', lastSeen: num(device.last_seen) }] : []
    }),
    turnsToday: num(obj(usage.today).turns) ?? 0,
    turnsThisMonth: num(obj(usage.month).turns) ?? 0,
    allowed: (Array.isArray(row.allowed) ? row.allowed : []).flatMap((a) => {
      const entry = obj(a)
      return typeof entry.bot === 'string' && typeof entry.pattern === 'string' ? [{ bot: entry.bot, pattern: entry.pattern }] : []
    }),
    revoked: row.revoked === true,
  }
}

export const lastSeen = (guest: OwnerGuest): number | null =>
  guest.devices.reduce<number | null>((latest, d) => (d.lastSeen !== null && (latest === null || d.lastSeen > latest) ? d.lastSeen : latest), null)

export type GuestBotStatus = 'present' | 'stale' | 'missing'
/** Stale is authoritative from stale_bots; a roster gap alone is only missing, never deleted. */
export function guestBotStatus(guest: Pick<OwnerGuest, 'bots' | 'staleBots'>, id: string, rosterIds: readonly string[]): GuestBotStatus {
  if (guest.staleBots?.includes(id)) return 'stale'
  return rosterIds.includes(id) ? 'present' : 'missing'
}

/** A chat this Hermes keeps for a Private guest: left out of the owner's chat list. */
export const isGuestPrivate = (ids: readonly (string | null | undefined)[], hidden: ReadonlySet<string>) =>
  hidden.size > 0 && ids.some((id) => !!id && hidden.has(id))

/** Check after reading rows, on the dashboard they came from. A missing route is a
 * pre-guests host; an incomplete response or a failed read cannot clear exclusions. */
export async function privateChatIds(read: (path: string) => Promise<unknown>): Promise<ReadonlySet<string> | null> {
  try {
    const ids = obj(await read(GUESTS_PATH)).private_sessions
    return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0 && id === id.trim()) ? new Set(ids) : null
  } catch (error) {
    return (error as { code?: number } | null)?.code === 404 ? NONE : null
  }
}

export function guestsClient(http: GuestsHttp) {
  const call = async (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, timeoutMs?: number): Promise<Json> => {
    try {
      return obj(await http(method, path, body, timeoutMs))
    } catch (error) {
      const code = guestsCode(error)
      throw code ? new GuestsError(code, error instanceof Error ? error.message : code) : error
    }
  }
  const guestOf = (response: Json): OwnerGuest => {
    const guest = parseGuest(response.guest)
    if (!guest) throw new GuestsError('invalid_response')
    return guest
  }
  return {
    async list(): Promise<GuestsList> {
      const response = await call('GET', GUESTS_PATH)
      if (!Array.isArray(response.guests)) throw new GuestsError('invalid_response')
      const rows = response.guests.map((row) => parseGuest(row))
      return {
        guests: rows.filter((guest): guest is OwnerGuest => guest !== null),
        privateSessions: new Set(Array.isArray(response.private_sessions) ? response.private_sessions.filter((s): s is string => typeof s === 'string') : []),
        complete: rows.every((guest) => guest !== null),
      }
    },
    async invite(name: string, mode: GuestMode, bots: string[], owner: string | null, guestId?: string, grantRevision?: string | null): Promise<GuestInviteMade> {
      const body: Json = { name, mode, bots }
      if (guestId) body.guest_id = guestId
      if (guestId && grantRevision) body.grant_revision = grantRevision
      if (owner) body.owner = owner
      const response = await call('POST', `${GUESTS_PATH}/invites`, body, GUESTS_MAILBOX_TIMEOUT_MS)
      const invite = obj(response.invite)
      const expires = num(invite.expires_at)
      if (typeof response.url !== 'string' || ![GUEST_WEB_INVITE_PREFIX, GUEST_INVITE_PREFIX].some(prefix => (response.url as string).startsWith(prefix)) || typeof invite.id !== 'string' || expires === null) {
        throw new GuestsError('invalid_response')
      }
      // The tappable https link where the plugin sends one (`link`), else the conduit:// one.
      const link = typeof response.link === 'string' && response.link.startsWith(GUEST_WEB_INVITE_PREFIX) ? response.link : response.url
      return { url: link, id: invite.id, name: typeof invite.name === 'string' ? invite.name : name, expiresAt: expires }
    },
    async chatAuthors(ids: readonly string[]): Promise<Map<string, string>> {
      const wanted = [...new Set(ids)].sort().slice(0, 200)
      if (!wanted.length) return new Map()
      const response = await call('GET', `${GUESTS_PATH}/chat-authors?ids=${encodeURIComponent(wanted.join(','))}`)
      const names = new Map<string, string>()
      for (const [chat, value] of Object.entries(response)) {
        const name = obj(value).name
        if (typeof name === 'string') names.set(chat, name)
      }
      return names
    },
    async update(id: string, change: { name?: string; mode?: GuestMode; bots?: string[]; grantRevision?: string | null; capPerDay?: number | null; commands?: boolean }): Promise<OwnerGuest> {
      const body: Json = {}
      if (change.name !== undefined) body.name = change.name
      if (change.mode !== undefined) body.mode = change.mode
      if (change.bots !== undefined) {
        body.bots = change.bots
        if (change.grantRevision) body.grant_revision = change.grantRevision
      }
      if (change.capPerDay !== undefined) body.cap_per_day = change.capPerDay
      if (change.commands !== undefined) body.commands = change.commands
      return guestOf(await call('PATCH', `${GUESTS_PATH}/${segment(id)}`, body))
    },
    async clearAllowed(id: string, allowed: OwnerGuestAllowed): Promise<OwnerGuest> {
      return guestOf(await call('DELETE', `${GUESTS_PATH}/${segment(id)}/allowed?bot=${encodeURIComponent(allowed.bot)}&pattern=${encodeURIComponent(allowed.pattern)}`))
    },
    async revoke(id: string, deletePrivateChats: boolean): Promise<void> {
      const response = await call('DELETE', `${GUESTS_PATH}/${segment(id)}?delete_chats=${deletePrivateChats ? 1 : 0}`, undefined, GUESTS_MAILBOX_TIMEOUT_MS)
      if (response.ok !== true) throw new GuestsError('invalid_response')
    },
    async removeDevice(id: string, device: string): Promise<void> {
      const response = await call('DELETE', `${GUESTS_PATH}/${segment(id)}/devices/${segment(device)}`, undefined, GUESTS_MAILBOX_TIMEOUT_MS)
      if (response.ok !== true) throw new GuestsError('invalid_response')
    },
  }
}

export type GuestsClient = ReturnType<typeof guestsClient>

/** A guests refusal in the owner's words. */
export function guestsMessage(error: unknown, guest?: string): string {
  const code = guestsCode(error)
  switch (code) {
    case 'too_many_invites': return t("You've made too many invites. Wait for one to be used or to expire.")
    case 'too_many_guests': return t('You have as many guests as one Hermes can keep. Revoke one to add another.')
    case 'mailbox_unavailable': case 'timed_out': return t("Couldn't reach the mailbox. Try again.")
    case 'run_still_going': return t("{guest}'s reply is still stopping. Try again in a moment.", { guest: guest || t('Your guest') })
    case 'revoked': return t('This guest is being revoked.')
    case 'unknown_guest': return t("This guest isn't here anymore.")
    case 'unknown_device': return t("This device isn't this guest's anymore.")
    case 'unknown_bot': return t("One of those agents isn't on this Hermes anymore.")
    case 'grant_changed': return t("This guest's agents changed somewhere else. Reload and check the agents shown now before trying again.")
    case 'stale_bot': return t("One of this guest's agents is no longer on this host. Remove or replace it, then try again.")
    case 'incomplete_roster': return t("Couldn't read the guest list. Try again.")
    case 'bot_not_ready': return guestsDetail(error, 'bot_not_ready')
      || t("A agent here isn't set up for sharing yet. Open Settings > Multiplayer, pick it and click Set up, then share again.")
    case null: return error instanceof Error ? error.message : String(error)
    default: return t("Hermes couldn't change this guest. Try again.")
  }
}

export const commandsCaption = (name: string) =>
  t("Lets {name}'s turns use the terminal, run code, schedule jobs and control the desktop, and reach the Hermes folder. Off keeps those out; the agent tells {name} why.", { name })
export const modeName = (mode: GuestMode) => (mode === 'shared' ? t('Shared') : t('Private'))
export const dailyLimitName = (limit: number | null) => (limit === null ? t('Off') : t('{count} turns', { count: limit }))
export const usageLine = (guest: OwnerGuest) => t('{count} turns this month', { count: guest.turnsThisMonth })

export function modeText(mode: GuestMode, guest: string, bot: string, multiple = false): string {
  return mode === 'shared'
    ? multiple
      ? t('{guest} can see all your chats with these agents, including past ones. You can see theirs too.', { guest })
      : t('One {bot} for both of you. {guest} sees all your chats with {bot}, including every past one, and you see theirs.', { bot, guest })
    : t("{guest} starts fresh with their own chats. Your chats with {bot} stay yours, and you don't see theirs in CollaborativeIA.", { bot, guest })
}

export const permissionsNote = (guest: string, bot: string, multiple = false) =>
  multiple
    ? t("{guest} can do what these agents' permissions allow, on your Hermes and your keys.", { guest })
    : t("{guest} can do what {bot}'s permissions allow, on your Hermes and your keys.", { guest, bot })

/** Before the invite code: the family trust, who can read the chats, and conditional model-provider processing. The guest sits mid-sentence, so an unnamed guest takes the lowercase fallback. */
export const shareRiskNote = (guest: string) =>
  joinSentences(familyTrustNote(), t('You can still read messages and files your Hermes processes, even in Private chats. If your Hermes uses a hosted AI model, its provider may also process what {guest} sends.', { guest: guest || t('your guest') }))

const NONE: ReadonlySet<string> = new Set()

/**
 * The chats this Hermes keeps for Private guests, read when the dashboard opens and when the window comes
 * back to the front, so the owner's chat list leaves them out. Empty on a plugin without guests.
 */
export const GUEST_PRIVATE_REFRESH_MS = 30_000

export function useGuestPrivateSessions(connected: boolean, host: string, http: GuestsHttp): ReadonlySet<string> {
  const [hidden, setHidden] = useState<{ host: string; ids: ReadonlySet<string> }>({ host, ids: NONE })
  useEffect(() => {
    if (!connected) return
    let live = true
    const read = () => void guestsClient(http).list().then(
      (list) => live && setHidden({ host, ids: list.privateSessions }),
      () => undefined
    )
    read()
    window.addEventListener('focus', read)
    // Again every 30 s, so a Private guest's new chat leaves the list while the window stays open.
    const timer = setInterval(read, GUEST_PRIVATE_REFRESH_MS)
    return () => {
      live = false
      window.removeEventListener('focus', read)
      clearInterval(timer)
    }
  }, [connected, host]) // eslint-disable-line react-hooks/exhaustive-deps
  return hidden.host === host ? hidden.ids : NONE
}
