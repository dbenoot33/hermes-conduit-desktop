import { dayLabel } from './groups'
import { includedInAll } from './profileGroups'
/**
 * Hermes scheduled-job Inbox (`cron/inbox.py`, `gateway/session_inbox.py`):
 * profile-scoped finished (and running) cron runs delivered with `--deliver inbox`,
 * with backend-authoritative read state (`last_read_at` watermark) shared across
 * Hermes Desktop, Web, and Conduit.
 */

export interface InboxItem {
  sessionId: string
  jobId: string
  jobName: string
  /** Unix seconds. */
  deliveredAt: number
  preview: string
  unread: boolean
  running: boolean
  /** The profile whose store listed it, when All profiles reads several (hermes-conduit issue 4615). */
  profile?: string
}

export interface InboxListResponse {
  items: InboxItem[]
  unreadCount: number
}

export interface InboxState {
  scope: string
  /** True once this host answered `inbox.list`; false on `-32601` (older server). */
  available: boolean
  /** True once this host explicitly answered `-32601` for `inbox.list`. */
  unsupported: boolean
  /** True once the current scope's first list landed. */
  loaded: boolean
  /** Non-null when the current scope's first list failed. */
  loadError: string | null
  items: InboxItem[]
  unreadCount: number
  /** sessionId -> desired unread value for in-flight `inbox.read` writes. */
  pendingWrites: Record<string, boolean>
  /**
   * sessionId -> the newest in-flight write's token and the unread value the
   * server last held before it (what a failure rolls back to), as the phone's
   * HermesInbox keeps (issue 1826): an older write's answer can't settle a
   * newer one's.
   */
  pendingChains: Record<string, { token: number; baseline: boolean }>
  /** The last write token handed out. */
  writeToken: number
  /** Bumped when a write settles, so a list fetched before it is dropped. */
  readEpoch: number
}

export const INBOX_LIST_LIMIT = 200

export function initialInboxState(): InboxState {
  return {
    scope: '',
    available: false,
    unsupported: false,
    loaded: false,
    loadError: null,
    items: [],
    unreadCount: 0,
    pendingWrites: {},
    pendingChains: {},
    writeToken: 0,
    readEpoch: 0
  }
}

export function inboxScopeKey(host: string | null | undefined, profile: string | null | undefined | readonly string[]): string {
  // Several profiles read together (All profiles, hermes-conduit issue 4615): one scope whatever their order.
  if (Array.isArray(profile)) {
    const names = [...new Set(profile.map(name => (name.trim() || 'default').toLowerCase()))].sort()
    return `${host ?? ''}\u0000${names.length ? names.join('\u0001') : 'default'}`
  }
  const normalizedProfile = ((profile as string | null | undefined) ?? '').trim() || 'default'
  return `${host ?? ''}\u0000${normalizedProfile}`
}

/** Several profiles' lists as one: newest first, each run tagged with its profile, the unread counts added. */
export function mergeInboxLists(lists: readonly { profile: string; response: InboxListResponse }[]): InboxListResponse {
  const items = lists.flatMap(({ profile, response }) => response.items.map(item => ({ ...item, profile })))
  items.sort((a, b) => b.deliveredAt - a.deliveredAt)
  return { items, unreadCount: lists.reduce((sum, list) => sum + list.response.unreadCount, 0) }
}

/**
 * The profiles the Inbox's scheduled jobs are read from: the Chats list's profile, or under All the main profile
 * (as `default`, which reads the dashboard's own store) and every other profile All lists, each once whatever its
 * case. The main profile's bot, by either name, is that `default` (hermes-conduit issue 4615).
 */
export function inboxProfilesFor(
  chatProfile: string | null | undefined,
  bots: { name: string; isDefault?: boolean }[],
  leftOut: string[]
): string[] {
  if (chatProfile) return [chatProfile]
  const main = new Set(bots.filter(bot => bot.isDefault).map(bot => bot.name.toLowerCase()))
  const profiles = ['default']
  for (const name of includedInAll(bots.map(bot => bot.name), leftOut)) {
    if (main.has(name.toLowerCase()) || name.toLowerCase() === 'default') continue
    if (!profiles.some(p => p.toLowerCase() === name.toLowerCase())) profiles.push(name)
  }
  return profiles
}

/**
 * The name a run's profile tag shows under All: the bot's title, and for `default` the main profile's bot, whatever
 * it is called (hermes-conduit issue 4615).
 */
export function inboxProfileLabel(profile: string, bots: { name: string; title?: string; isDefault?: boolean }[]): string {
  const name = profile.toLowerCase()
  const bot =
    bots.find(bot => bot.name.toLowerCase() === name) ?? (name === 'default' ? bots.find(bot => bot.isDefault) : undefined)
  return bot?.title || bot?.name || profile
}

/** Another profile's list failed under All: a failed refresh, not a Hermes without the Inbox. */
export class InboxOtherProfileError extends Error {
  constructor(readonly profile: string, readonly underlying: unknown) {
    super('inbox.list failed for another profile', { cause: underlying })
    this.name = 'InboxOtherProfileError'
  }
}

/**
 * Every profile's list, each asked whatever another answers. The first profile's failure is thrown as it came;
 * another's as an InboxOtherProfileError.
 */
export async function settleInboxLists(
  profiles: readonly string[],
  list: (profile: string) => Promise<InboxListResponse>
): Promise<{ profile: string; response: InboxListResponse }[]> {
  const settled = await Promise.allSettled(profiles.map(profile => list(profile)))
  return settled.map((result, index) => {
    if (result.status === 'fulfilled') return { profile: profiles[index], response: result.value }
    throw index === 0 ? result.reason : new InboxOtherProfileError(profiles[index], result.reason)
  })
}

/** The `profile` an Inbox RPC names: none for the default profile's store. */
export function inboxRpcProfile(profile: string | null | undefined): string | null {
  const name = (profile ?? '').trim()
  return name && name !== 'default' ? name : null
}

export function isMissingInboxRpc(error: unknown): boolean {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (code === -32601) return true
  }
  const message = error instanceof Error ? error.message : String(error ?? '')
  const lowered = message.toLowerCase()
  return (
    lowered.includes('-32601') ||
    lowered.includes('method not found') ||
    lowered.includes('unknown method') ||
    lowered.includes('no such method')
  )
}

export function decodeInboxItem(raw: unknown): InboxItem | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const sessionId = typeof row.session_id === 'string' ? row.session_id.trim() : ''
  if (!sessionId) return null
  const jobId = typeof row.job_id === 'string' ? row.job_id : ''
  const jobName = typeof row.job_name === 'string' && row.job_name.trim() ? row.job_name.trim() : jobId || sessionId
  const deliveredAt = typeof row.delivered_at === 'number' && Number.isFinite(row.delivered_at) ? row.delivered_at : 0
  const preview = typeof row.preview === 'string' ? row.preview.trim() : ''
  const unread = Boolean(row.unread)
  const running = Boolean(row.running)
  return { sessionId, jobId, jobName, deliveredAt, preview, unread, running }
}

export function decodeInboxList(raw: unknown): InboxListResponse {
  if (!raw || typeof raw !== 'object') return { items: [], unreadCount: 0 }
  const obj = raw as Record<string, unknown>
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  const items = rawItems.map(decodeInboxItem).filter((item): item is InboxItem => item !== null)
  const unreadCount =
    typeof obj.unread_count === 'number' && Number.isFinite(obj.unread_count)
      ? Math.max(0, Math.floor(obj.unread_count))
      : items.filter(item => item.unread).length
  return { items, unreadCount }
}

export function enterInboxScope(state: InboxState, nextScope: string, resetAvailability = false): InboxState {
  if (state.scope === nextScope && !resetAvailability) return state
  return {
    scope: nextScope,
    available: resetAvailability ? false : state.available,
    unsupported: resetAvailability ? false : state.unsupported,
    loaded: false,
    loadError: null,
    items: [],
    unreadCount: 0,
    pendingWrites: {},
    pendingChains: {},
    writeToken: state.writeToken,
    readEpoch: state.readEpoch + 1
  }
}

/**
 * Takes a list answer. `fetchedAtEpoch`: the state's `readEpoch` when the
 * list was asked for; a write that settled since makes the answer older than
 * what the row shows, so it's dropped (`isStaleInboxList`) and the caller asks
 * again, as the phone drops it by `fetchedAtEpoch` (issue 1826).
 */
export function applyInboxList(state: InboxState, response: InboxListResponse, targetScope: string, fetchedAtEpoch?: number): InboxState {
  if (state.scope !== targetScope) return state
  if (isStaleInboxList(state, fetchedAtEpoch)) return state
  let adjustedUnread = response.unreadCount
  const nextPending: Record<string, boolean> = {}
  const nextChains: InboxState['pendingChains'] = {}
  const merged = response.items.map(item => {
    const desired = state.pendingWrites[item.sessionId]
    if (desired === undefined) return item
    if (item.unread === desired) {
      return item
    }
    nextPending[item.sessionId] = desired
    const chain = state.pendingChains[item.sessionId]
    // The list is the server's newest word: a failure rolls back to it.
    if (chain) nextChains[item.sessionId] = { ...chain, baseline: item.unread }
    adjustedUnread += desired ? 1 : -1
    return { ...item, unread: desired }
  })
  return {
    ...state,
    available: true,
    unsupported: false,
    loaded: true,
    loadError: null,
    items: merged,
    unreadCount: Math.max(0, adjustedUnread),
    pendingWrites: nextPending,
    pendingChains: nextChains
  }
}

/** Whether a list asked for at `fetchedAtEpoch` predates a write that settled since. */
export function isStaleInboxList(state: InboxState, fetchedAtEpoch?: number): boolean {
  return fetchedAtEpoch !== undefined && fetchedAtEpoch !== state.readEpoch
}

export function applyInboxUnsupported(state: InboxState, targetScope: string): InboxState {
  if (state.scope !== targetScope) return state
  return {
    ...state,
    available: false,
    unsupported: true,
    loaded: false,
    loadError: null,
    items: [],
    unreadCount: 0,
    pendingWrites: {},
    pendingChains: {},
    readEpoch: state.readEpoch + 1
  }
}

export function applyInboxError(state: InboxState, message: string, targetScope: string): InboxState {
  if (state.scope !== targetScope) return state
  if (state.loaded) return state
  return { ...state, loadError: message }
}

/**
 * Shows a read toggle at once and hands out its write's token: the answer to
 * that write settles the row only while it is the row's newest (issue 1826).
 */
export function beginOptimisticInboxRead(
  state: InboxState,
  sessionId: string,
  read: boolean,
  targetScope: string
): { state: InboxState; changed: boolean; token: number } {
  if (state.scope !== targetScope) return { state, changed: false, token: 0 }
  const desiredUnread = !read
  const index = state.items.findIndex(item => item.sessionId === sessionId)
  if (index < 0 || state.items[index]!.unread === desiredUnread) {
    return { state, changed: false, token: 0 }
  }
  const token = state.writeToken + 1
  // The first write of a chain keeps what the server held; a later one keeps the chain's.
  const baseline = state.pendingChains[sessionId]?.baseline ?? state.items[index]!.unread
  const items = state.items.map((item, i) => (i === index ? { ...item, unread: desiredUnread } : item))
  return {
    changed: true,
    token,
    state: {
      ...state,
      items,
      unreadCount: Math.max(0, state.unreadCount + (desiredUnread ? 1 : -1)),
      pendingWrites: { ...state.pendingWrites, [sessionId]: desiredUnread },
      pendingChains: { ...state.pendingChains, [sessionId]: { token, baseline } },
      writeToken: token
    }
  }
}

/** The row's unread value set to `unread`, with the count kept in step. */
function withUnread(state: InboxState, sessionId: string, unread: boolean): Pick<InboxState, 'items' | 'unreadCount'> {
  const index = state.items.findIndex(item => item.sessionId === sessionId)
  if (index < 0 || state.items[index]!.unread === unread) return { items: state.items, unreadCount: state.unreadCount }
  return {
    items: state.items.map((item, i) => (i === index ? { ...item, unread } : item)),
    unreadCount: Math.max(0, state.unreadCount + (unread ? 1 : -1))
  }
}

function withoutChain(state: InboxState, sessionId: string): Pick<InboxState, 'pendingWrites' | 'pendingChains'> {
  const pendingWrites = { ...state.pendingWrites }
  const pendingChains = { ...state.pendingChains }
  delete pendingWrites[sessionId]
  delete pendingChains[sessionId]
  return { pendingWrites, pendingChains }
}

/**
 * Write `token` answered with the server's `unread`. The row's newest write
 * settles the row; an older one only tells what the server holds now, the
 * newer write's rollback baseline. With no chain left, something newer
 * already settled the row (the newest write's own answer, or a list showing
 * what it asked for), so a late answer leaves the row as it is.
 */
export function confirmOptimisticInboxRead(state: InboxState, sessionId: string, unread: boolean, targetScope: string, token: number): InboxState {
  if (state.scope !== targetScope) return state
  const chain = state.pendingChains[sessionId]
  const readEpoch = state.readEpoch + 1
  if (!chain) return { ...state, readEpoch }
  if (chain.token !== token) {
    return { ...state, readEpoch, pendingChains: { ...state.pendingChains, [sessionId]: { ...chain, baseline: unread } } }
  }
  return { ...state, ...withUnread(state, sessionId, unread), ...withoutChain(state, sessionId), readEpoch }
}

/**
 * Write `token` failed. The row's newest write puts the row back at what the
 * server last held; an older one leaves the newer write to settle it.
 */
export function rollbackOptimisticInboxRead(state: InboxState, sessionId: string, targetScope: string, token: number): InboxState {
  if (state.scope !== targetScope) return state
  const chain = state.pendingChains[sessionId]
  if (!chain || chain.token !== token) return state
  return { ...state, ...withUnread(state, sessionId, chain.baseline), ...withoutChain(state, sessionId), readEpoch: state.readEpoch + 1 }
}

/**
 * A run Hermes deleted leaves the list, and its unread the count. A list asked for before that is dropped, or it
 * would bring the row back.
 */
export function forgetInboxItem(state: InboxState, sessionId: string, targetScope: string): InboxState {
  if (state.scope !== targetScope) return state
  const readEpoch = state.readEpoch + 1
  const gone = state.items.find(item => item.sessionId === sessionId)
  if (!gone) return { ...state, readEpoch }
  return {
    ...state,
    ...withoutChain(state, sessionId),
    items: state.items.filter(item => item !== gone),
    unreadCount: Math.max(0, state.unreadCount - (gone.unread ? 1 : 0)),
    readEpoch
  }
}

export interface InboxDay {
  /** The date's own, whatever its label says at midnight and whichever run is first, so its rows stay as they are. */
  key: string
  /** Null for runs with no time. */
  day: string | null
  items: InboxItem[]
}

/** The runs by the day they arrived, in the list's order (hermes-conduit issue 5309). */
export function inboxDays(items: readonly InboxItem[], now: number): InboxDay[] {
  const days: (InboxDay & { date: string })[] = []
  for (const item of items) {
    const at = item.deliveredAt * 1000
    const date = at > 0 ? new Date(at).toDateString() : ''
    const last = days.at(-1)
    if (last && last.date === date) last.items.push(item)
    // A list out of order can come back to a day.
    else days.push({ key: `${date}#${days.filter(other => other.date === date).length}`, date, day: date ? dayLabel(at, now) : null, items: [item] })
  }
  return days
}

export function isRunningInboxSession(state: InboxState, sessionId: string | null | undefined): boolean {
  if (!sessionId) return false
  return state.items.some(item => item.sessionId === sessionId && item.running)
}
