/**
 * Settings > Multiplayer > Guests, after the phone's GuestsClient.swift: the
 * people this Hermes shares bots with, over the plugin's `/guests` routes
 * (notifier dashboard/api/guests.py), shown while the plugin reports the
 * `guests` capability. An invite is an `https://hermesconduit.app/join#…` link
 * (or the older `conduit://guest#…`) the guest pastes or opens; it carries a
 * one-time secret, so it's never logged.
 */
import { useEffect, useState } from 'react'
import { locale, t } from '../../../shared/i18n'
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
  /** Live calls this month: seconds, and the most OpenAI bills for them in US dollars. */
  callSecondsThisMonth?: number
  callCostThisMonth?: number
  allowed: OwnerGuestAllowed[]
  revoked: boolean
}
export interface GuestsList {
  guests: OwnerGuest[]
  privateSessions: Set<string>
  /** Who started each Shared chat a guest did, by chat id; empty from a plugin that doesn't say. */
  starters: GuestStarters
  /** False when a guest row could not be decoded; owner management rejects it instead of treating the row as absent. */
  complete: boolean
}
/**
 * The guest who started a Shared chat, from the plugin's record of it (`shared_sessions`). `bot` is whose chat it is, so
 * an id two bots share labels only the right one; `name` is null once the guest was removed.
 */
export interface GuestStarter { bot: string; name: string | null }
export type GuestStarters = ReadonlyMap<string, GuestStarter>
/** What a dashboard's plugin says of guests' chats: the Private ones its lists leave out, and who started the Shared ones. */
export interface GuestChats { hidden: ReadonlySet<string>; starters: GuestStarters }
/** Whether a bot takes guests' Live calls, and what keeps one from starting (`no_key`, `other_service`, `no_calls`). */
export interface GuestLiveSetting { enabled: boolean; available: boolean; reason: string | null }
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
    ...(num(obj(usage.month).call_seconds) ? { callSecondsThisMonth: num(obj(usage.month).call_seconds)!, callCostThisMonth: num(obj(usage.month).call_cost_usd) ?? undefined } : {}),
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

function parseStarters(value: unknown): GuestStarters {
  const starters = new Map<string, GuestStarter>()
  for (const item of Array.isArray(value) ? value : []) {
    const row = obj(item)
    if (typeof row.id !== 'string' || !row.id || typeof row.bot !== 'string') continue
    starters.set(row.id, { bot: row.bot, name: typeof row.name === 'string' && row.name ? row.name : null })
  }
  return starters
}

/** `row` with the guest who started it, from the plugin's record alone. A Private chat, one the owner started and one the plugin doesn't know stay as they are. */
export function withGuestStarter<T extends { id: string; lineageRoot?: string; profile?: string }>(row: T, chats: GuestChats): T & { guestStarter?: string | null } {
  const ids = [row.id, row.lineageRoot]
  const starter = ids.map(id => id && chats.starters.get(id)).find(found => !!found)
  if (!starter || isGuestPrivate(ids, chats.hidden) || starter.bot.toLowerCase() !== (row.profile || 'default').toLowerCase()) return row
  return { ...row, guestStarter: starter.name }
}

/** "Mei started this", "A guest started this" once that guest was removed, or null for every other chat. */
export const guestStarterLine = (row: { guestStarter?: string | null }): string | null =>
  row.guestStarter === undefined ? null : row.guestStarter === null ? t('A guest started this') : t('{name} started this', { name: row.guestStarter })

/** Check after reading rows, on the dashboard they came from. A missing route is a
 * pre-guests host; an incomplete response or a failed read cannot clear exclusions. */
export async function readGuestChats(read: (path: string) => Promise<unknown>): Promise<GuestChats | null> {
  try {
    const answer = obj(await read(GUESTS_PATH))
    const ids = answer.private_sessions
    return Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.length > 0 && id === id.trim())
      ? { hidden: new Set(ids), starters: parseStarters(answer.shared_sessions) }
      : null
  } catch (error) {
    return (error as { code?: number } | null)?.code === 404 ? NO_GUEST_CHATS : null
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
        starters: parseStarters(response.shared_sessions),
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
    /** Each bot's Live calls setting; null on a plugin without them. */
    async live(bots: readonly string[]): Promise<Map<string, GuestLiveSetting> | null> {
      if (!bots.length) return new Map()
      const response = await call('GET', `${GUESTS_PATH}/live?bots=${encodeURIComponent([...new Set(bots)].join(','))}`).catch(() => null)
      if (!response || !response.bots) return null
      return new Map(Object.entries(obj(response.bots)).map(([bot, value]) => [bot, liveSetting(value)]))
    },
    async setLive(bot: string, enabled: boolean): Promise<GuestLiveSetting> {
      return liveSetting(await call('POST', `${GUESTS_PATH}/live`, { bot, enabled }))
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

function liveSetting(value: unknown): GuestLiveSetting {
  const row = obj(value)
  return { enabled: row.enabled === true, available: row.available === true, reason: typeof row.reason === 'string' ? row.reason : null }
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
/** Live calls and the most OpenAI bills for their voice; the bot's own work on them is in its turns. */
export const callUsageLine = (guest: OwnerGuest) => {
  if (!guest.callSecondsThisMonth) return null
  const count = Math.max(1, Math.round(guest.callSecondsThisMonth / 60))
  return guest.callCostThisMonth === undefined ? t('{count} min on Live calls this month', { count })
    : t('{count} min on Live calls this month, at most {cost}', { count,
      cost: guest.callCostThisMonth.toLocaleString(locale(), { style: 'currency', currency: 'USD' }) })
}
export const usageLine = (guest: OwnerGuest) =>
  [t('{count} turns this month', { count: guest.turnsThisMonth }), callUsageLine(guest)].filter(Boolean).join(' · ')

/** Why a bot can't take guests' Live calls now, in the owner's words. */
export function liveProblem(setting: GuestLiveSetting): string | null {
  switch (setting.reason) {
    case null: return null
    case 'no_key': return t('Live calls need an OpenAI API key on this Hermes. A ChatGPT plan is for its owner only.')
    case 'other_service': return t("Live calls for guests need OpenAI's own API. This agent's voice uses another service.")
    case 'no_calls': return t("This agent's settings allow 0 API calls a day.")
    default: return t("Live calls aren't available for this agent.")
  }
}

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

export const NO_GUEST_CHATS: GuestChats = { hidden: new Set(), starters: new Map() }

/**
 * The chats this Hermes keeps for Private guests, read when the dashboard opens and when the window comes
 * back to the front, so the owner's chat list leaves them out, and who started the Shared chats guests did. Empty on a plugin without guests.
 */
export const GUEST_PRIVATE_REFRESH_MS = 30_000

const asking = new Set<() => void>()
/** Reads them again now: a guest was renamed or removed, or a list that shows them opens. */
export const refreshGuestChats = () => asking.forEach(ask => ask())

export function useGuestChats(connected: boolean, host: string, http: GuestsHttp): GuestChats {
  const [read, setRead] = useState<{ host: string; chats: GuestChats }>({ host, chats: NO_GUEST_CHATS })
  useEffect(() => {
    if (!connected) return
    let live = true
    let asked = 0
    let answered = 0
    const ask = () => {
      const mine = ++asked
      void guestsClient(http).list().then(
        (list) => {
          // A read that began before one already shown can't bring its names back.
          if (!live || mine < answered) return
          answered = mine
          setRead({ host, chats: { hidden: list.privateSessions, starters: list.starters } })
        },
        (error: { code?: number } | null) => {
          // A plugin without guests now: nothing it said before still holds. Any other failure keeps the last answer.
          if (!live || mine < answered || error?.code !== 404) return
          answered = mine
          setRead({ host, chats: NO_GUEST_CHATS })
        }
      )
    }
    ask()
    asking.add(ask)
    window.addEventListener('focus', ask)
    // Again every 30 s, so a Private guest's new chat leaves the list while the window stays open.
    const timer = setInterval(ask, GUEST_PRIVATE_REFRESH_MS)
    return () => {
      live = false
      asking.delete(ask)
      window.removeEventListener('focus', ask)
      clearInterval(timer)
    }
  }, [connected, host]) // eslint-disable-line react-hooks/exhaustive-deps
  return read.host === host ? read.chats : NO_GUEST_CHATS
}
