/**
 * Combined dashboards (the phone's AppState+CombinedDashboards.swift, stage
 * 3): the hosts switched on in Settings' Combine Dashboards, two or more,
 * are one group. Once the host on screen has connected, or while it's
 * reconnecting (so one that's down doesn't lock the rest out, hermes-conduit
 * issue 3898), the group's others
 * sign in quietly beside it with what was saved for them, up to eleven at
 * once (twelve with the one on screen), and stay connected while it's in use.
 * The main window reads what it shows of them (Needs you) through `http`;
 * their events, requests and status go only to the chat windows open on
 * them (`connection`), which use their sockets whole. One whose sign-in is refused waits until it's
 * opened, and one that can't connect is tried again after 30 s, doubling to
 * 5 minutes. Switching to one takes up its open socket.
 */
import { Connection, type ConnectionDeps, type ConnectionStore, type HandedSocket, type SocketFactory } from './connection'
import type { Fetch } from './auth'
import type { OidcGrant } from './oidc'
import { BOTS_META_KEY } from '../shared/botsMeta'
import type { ConnectionStatus, GatewayEventMessage, KeptHost, KeptHostState, PendingRequest } from '../shared/ipc'

/**
 * Kept beside the one on screen: twelve live dashboards on a computer, where the phone keeps stage 0's
 * four for its memory and battery. A desktop runs every Hermes someone has at once (eight, Lyuseefur,
 * 2026-12-06), and a kept host is one socket and a minute's reads.
 */
export const MAX_KEPT = 11
/** What the window may ask a kept host over its socket. */
export const KEPT_RPC_METHODS: readonly string[] = ['profiles.list', 'profiles.get_asset', 'groups.list', 'model.options', 'pet.info.meta', 'pet.info', 'setup.runtime_check', 'session.active_list', 'groups.capabilities']
/**
 * The changes a kept socket takes: a bot's look in Hermes' `ui_meta['hermes-bots']` and nothing
 * else in that call, so a category filed or renamed on the combined Bots grid reaches another
 * dashboard's bots without a switch, as the phone writes them; and New Bot made there in place
 * (the phone's BotEditorSheet, no switch): the profile itself and its picture; and a room it hosts
 * deleted from its row in the bots list (`groups.disband`, the room's id and nothing else).
 */
export function keptRpcWritable(method: string, params: Record<string, unknown>): boolean {
  // Delete Group Chat from another dashboard's room row, with no switch (#3280's audit): that room alone.
  if (method === 'groups.disband') return typeof params.room_id === 'string' && !!params.room_id && Object.keys(params).every(key => key === 'room_id')
  if (method === 'profiles.create') return typeof params.name === 'string' && !!params.name
  if (method === 'profiles.set_asset')
    return typeof params.name === 'string' && params.asset === 'avatar' && Object.keys(params).every(key => key === 'name' || key === 'asset' || key === 'data')
  if (method !== 'profiles.configure' || typeof params.name !== 'string') return false
  if (!Object.keys(params).every(key => key === 'name' || key === 'ui_meta' || key === 'ui_meta_expected_revisions')) return false
  const botsOnly = (value: unknown) =>
    !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0 && Object.keys(value).every(key => key === BOTS_META_KEY)
  return botsOnly(params.ui_meta) && (params.ui_meta_expected_revisions === undefined || botsOnly(params.ui_meta_expected_revisions))
}
/**
 * What another dashboard takes besides reads: its scheduled jobs and its task board, which Tasks
 * shows and changes in place, with no switch (Eric, 2026-11-22: Scheduled's faces and Board's
 * dropdown reach every combined dashboard), its Conduit plugin's update, which Settings >
 * Conduit plugin starts there (Eric, 2026-11-28), its Live Pages, which the Live Pages list deletes
 * and whose own data a page opened from it saves (Eric, 2026-12-08: the list reaches every combined
 * dashboard), its Inbox feeds, which the Inbox creates, changes, deletes and marks read in place (Eric,
 * 2026-12-11: feeds reach every combined dashboard), a new bot's Conduit plugin, which New Bot turns on
 * when it makes the bot there in place, Control from Hermes' answers to its ticked bots (`/pc/result`, `/pc/ask`,
 * `/pc/stop`, `/pc/computer`), which ask from every combined dashboard with no switch (#3280's audit), which plugin versions its Hermes installs (`/self/channel`, issue 5289), and a chat's pin flag, synced pinned order (`keptPinWritable`, issue 1427) or synced chat categories
 * (issue 3899). A kept card's words and tables (`/boards/export`) are only written out: nothing there changes.
 */
export const KEPT_WRITE_PATHS: readonly string[] = [
  '/api/cron/jobs',
  '/api/plugins/kanban/',
  '/api/plugins/conduit_push/self/update',
  '/api/plugins/conduit_push/self/channel',
  '/api/plugins/conduit_push/pages/',
  '/api/plugins/conduit_push/boards/export',
  '/api/plugins/conduit_push/feeds',
  '/api/plugins/conduit_push/profiles/plugin',
  '/api/plugins/conduit_push/pc/',
  // Its Bot Chats and group chats read here are read on the user's other devices (hermes-conduit issue 5584).
  '/api/plugins/conduit_push/bots/read',
  // A call ringing on another combined dashboard is answered and declined through its own connection (desktop#1237).
  '/api/plugins/conduit_push/calls/presence',
  '/api/plugins/conduit_push/calls/outcomes'
]
const KEPT_WRITE_METHODS: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE']
const KEPT_PIN_SESSION_KEYS = new Set(['pinned', 'profile', 'request_id', 'expected_revision', 'expected_generation'])
const KEPT_PIN_PREFS_KEYS = new Set(['installation_id', 'device', 'changes'])
const KEPT_PIN_SYNC_KEY = 'chats.pinned_order'
const KEPT_CATEGORIES_SYNC_KEY = 'chats.categories'
const KEPT_PREFS_PATH = '/api/plugins/conduit_push/conduit-prefs'

function resolveKeptPath(path: string): string | null {
  if (/\.\.|%2e/i.test(path)) return null
  try {
    return new URL(path, 'http://kept.invalid').pathname
  } catch {
    return null
  }
}

/**
 * Whether a change may go to `path` on another dashboard: under KEPT_WRITE_PATHS once the URL
 * parser has resolved it, and with no dot segment, plain or percent-encoded, that it would resolve.
 */
export function keptWritable(path: string): boolean {
  const resolved = resolveKeptPath(path)
  if (!resolved) return false
  return KEPT_WRITE_PATHS.some(prefix => (prefix.endsWith('/') ? resolved.startsWith(prefix) : resolved === prefix || resolved.startsWith(`${prefix}/`)))
}

/** A `chats.categories` value: `{ order: string[], chats: { profile: { pinId: name } } }`, nothing else. */
function categoriesShaped(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { order, chats, ...rest } = value as Record<string, unknown>
  if (Object.keys(rest).length) return false
  if (!Array.isArray(order) || !order.every(item => typeof item === 'string')) return false
  if (!chats || typeof chats !== 'object' || Array.isArray(chats)) return false
  return Object.values(chats).every(
    filed => !!filed && typeof filed === 'object' && !Array.isArray(filed) && Object.values(filed).every(name => typeof name === 'string')
  )
}

/**
 * Narrow write rule for pinning a chat on another combined dashboard and syncing its pinned order
 * back to that host (issue 1427): only `PATCH /api/sessions/<id>` carrying `pinned` (and mutation
 * identity/profile fields), or `PUT /api/plugins/conduit_push/conduit-prefs` changing only
 * `chats.pinned_order`, or only `chats.categories` (filing its chats from the combined list, issue 3899).
 * Rename, archive, delete, and other preferences stay blocked.
 */
export function keptPinWritable(method: string, path: string, body: unknown): boolean {
  const resolved = resolveKeptPath(path)
  if (!resolved || !body || typeof body !== 'object' || Array.isArray(body)) return false
  const record = body as Record<string, unknown>
  if (method === 'PATCH') {
    if (!/^\/api\/sessions\/[^/]+$/.test(resolved)) return false
    if (typeof record.pinned !== 'boolean') return false
    return Object.keys(record).every(key => KEPT_PIN_SESSION_KEYS.has(key))
  }
  if (method === 'PUT' && resolved === KEPT_PREFS_PATH) {
    if (!Object.keys(record).every(key => KEPT_PIN_PREFS_KEYS.has(key))) return false
    const changes = record.changes
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return false
    const changeKeys = Object.keys(changes as Record<string, unknown>)
    if (changeKeys.length !== 1) return false
    const value = (changes as Record<string, unknown>)[changeKeys[0]!]
    if (changeKeys[0] === KEPT_CATEGORIES_SYNC_KEY) return value === null || categoriesShaped(value)
    if (changeKeys[0] !== KEPT_PIN_SYNC_KEY) return false
    return value === null || (Array.isArray(value) && value.every(item => typeof item === 'string'))
  }
  return false
}
/**
 * Whether a change is a card tap's drop on another dashboard: `DELETE /boards/taps?id=` alone, which forgets a tap
 * whose message couldn't go after a dashboard switch (desktop#2146), so no later message there hears it. Any window
 * may send it: a chat window's card taps too. Never a new tap: that goes only to the shown dashboard.
 */
export function keptTapDropWritable(method: string, path: string): boolean {
  if (method !== 'DELETE' || /\.\.|%2e/i.test(path)) return false
  try {
    const url = new URL(path, 'http://kept.invalid')
    const keys = [...url.searchParams.keys()]
    return (
      url.pathname === '/api/plugins/conduit_push/boards/taps' &&
      new Set(keys).size === keys.length &&
      url.searchParams.getAll('id').length === 1 &&
      /^[0-9a-f]{1,64}$/.test(url.searchParams.get('id') ?? '') &&
      keys.every(key => key === 'id' || key === 'profile' || key === 'conduit_profile')
    )
  } catch {
    return false
  }
}
/**
 * Whether a change deletes a bot on another dashboard: `DELETE /api/profiles/<name>` alone, from a far bot's
 * Delete Bot (the same route the phone's delete uses). One profile name, nothing else.
 */
export function keptProfileDeleteWritable(method: string, path: string, body?: unknown): boolean {
  if (method !== 'DELETE' || body !== undefined || /\.\.|%2e|%2f/i.test(path)) return false
  try {
    const url = new URL(path, 'http://kept.invalid')
    return url.search === '' && /^\/api\/profiles\/[^/]+$/.test(url.pathname)
  } catch {
    return false
  }
}

/**
 * Whether a change makes a guest invite on another dashboard: `POST /api/plugins/conduit_push/guests/invites`
 * alone, from a far bot's Share with a guest.
 */
export function keptGuestInviteWritable(method: string, path: string, body?: unknown): boolean {
  if (method !== 'POST' || !body || typeof body !== 'object' || Array.isArray(body) || /\.\.|%2e/i.test(path)) return false
  try {
    const url = new URL(path, 'http://kept.invalid')
    return url.pathname === '/api/plugins/conduit_push/guests/invites' && url.search === ''
  } catch {
    return false
  }
}

/** Only the interactive room setup for a shared bot, never other room writes. */
export function keptGuestSetupWritable(method: string, path: string, body: unknown): boolean {
  if (method !== 'POST' || !body || typeof body !== 'object' || Array.isArray(body)) return false
  if (!/^\/api\/plugins\/conduit_push\/rooms\/setup(?:\?(?:conduit_)?profile=[A-Za-z0-9][A-Za-z0-9_.-]{0,63})?$/.test(path)) return false
  const row = body as Record<string, unknown>
  return typeof row.interrupt === 'boolean' && Object.keys(row).every(key =>
    key === 'interrupt' || ((key === 'ceiling' || key === 'mcp_servers') && Array.isArray(row[key]) && row[key].every(v => typeof v === 'string')))
}

/** Only turning the new way of working on for another dashboard's Hermes (state/managedWork.ts), never a bot's own work settings. */
export function keptManagedWorkWritable(method: string, path: string, body: unknown): boolean {
  if (method !== 'POST' || path !== '/api/plugins/conduit_push/workstreams/settings') return false
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  return Object.keys(body).length === 1 && (body as Record<string, unknown>).managed_work_host === 'on'
}

/** Only a bot's Live calls switch for guests, turned on or off while sharing it. */
export function keptGuestLiveWritable(method: string, path: string, body: unknown): boolean {
  if (method !== 'POST' || path !== '/api/plugins/conduit_push/guests/live' || !body || typeof body !== 'object' || Array.isArray(body)) return false
  const row = body as Record<string, unknown>
  return Object.keys(row).length === 2 && typeof row.enabled === 'boolean' && typeof row.bot === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(row.bot)
}

/**
 * Whether a window's request pinned to `asked` (a host's URL) may go through the connection that now serves
 * `through`: one that names no host goes wherever the window's requests go, one that names a host goes only there.
 * A send queued before a dashboard switch would otherwise land on the dashboard shown after it (issue 1024).
 */
export function pinnedHostMatches(asked: unknown, through: string | null): boolean {
  return asked === undefined || (typeof asked === 'string' && asked !== '' && asked === through)
}
export const KEPT_BACKOFF = { baseDelayMs: 30_000, capMs: 300_000, jitter: false }
/** The longest a stopped kept host's connection stays open for its `beforeStop` work (a screen's hand back tries for 13 s). */
export const STOP_GRACE_MS = 15_000

export interface KeptHostsDeps {
  fetch: Fetch
  store: ConnectionStore
  /** A Hermes Cloud agent's next grant (connection.ts's cloudGrant). */
  cloudGrant?: (agent: string, url: string) => Promise<OidcGrant>
  createSocket: SocketFactory
  /** This app's version, as Connection's. */
  appVersion?: string
  onChange: (hosts: KeptHost[]) => void
  /** The hosts with a dashboard window of their own (main/dashboardWindows.ts), kept whether combined or not. */
  windowed?: () => readonly string[]
  onHermesName?: (url: string, name: string) => void
  /** A kept host's status, events and requests, for the chat windows open on it. */
  onStatus?: (url: string, status: ConnectionStatus) => void
  onEvent?: (url: string, event: GatewayEventMessage) => void
  onRequests?: (url: string, requests: PendingRequest[]) => void
  /** One of Hermes' requests a window's own surface answers (connection.ts's windowRequest), for the host it came from. */
  windowRequest?: (url: string, method: string, params: Record<string, unknown>, id: string) => Promise<Record<string, unknown>> | null
  /** Run on this computer, on each kept host's socket as on the main one (connection.ts's userDevice and deviceRequest). */
  userDevice?: ConnectionDeps['userDevice']
  deviceRequest?: ConnectionDeps['deviceRequest']
  deviceCancel?: ConnectionDeps['deviceCancel']
  deviceClosed?: ConnectionDeps['deviceClosed']
  /**
   * A kept host is about to stop (it left the group, or the one on screen signed out): what still has to go
   * through its connection, such as handing back its bots' screens (desktop#351). The connection is still
   * `connection(url)` while this runs, and closes once what it returns settles, or after `STOP_GRACE_MS`.
   */
  beforeStop?: (url: string) => Promise<unknown> | void
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
}

const stateOf = (status: ConnectionStatus): KeptHostState | null =>
  status.phase === 'open' ? 'live' : status.phase === 'connecting' ? 'connecting' : status.phase === 'reconnecting' ? 'down' : status.phase === 'failed' ? 'signIn' : null


/** A kept host not connected now: the request never left, which the renderer tells apart (`not_connected`). */
const notConnected = () => Object.assign(new Error('Not connected to that Hermes.'), { data: { reason: 'not_connected' } })

export class KeptHosts {
  private readonly kept = new Map<string, { connection: Connection; state: KeptHostState }>()

  constructor(private readonly deps: KeptHostsDeps) {}

  /** Run on this computer's setting changed: every kept socket tells its Hermes again. */
  redeclareDevice(): void {
    for (const kept of this.kept.values()) kept.connection.redeclareDevice()
  }

  list(): KeptHost[] {
    return [...this.kept.entries()].map(([url, { state }]) => ({ url, state }))
  }

  /** Follows the host on screen: keeps the group's others while it's signed in, starting them once it has connected. */
  sync(active: ConnectionStatus): void {
    if (!active.url || active.phase === 'signed-out' || active.phase === 'locked') return this.stopAll()
    const wanted = this.wanted(active.url)
    if (!wanted.length) return this.stopAll()
    let changed = false
    for (const url of [...this.kept.keys()]) {
      if (!wanted.includes(url)) changed = this.stop(url) || changed
    }
    // One on screen that's down (reconnecting) doesn't hold the rest back: they connect beside it anyway, and one that
    // does can be opened in its place (hermes-conduit issue 3898).
    if (active.phase === 'open' || active.phase === 'reconnecting') {
      for (const url of wanted) if (!this.kept.has(url)) changed = this.start(url) || changed
    }
    if (changed) this.deps.onChange(this.list())
  }

  /**
   * The hosts kept beside this one on screen, whether connected yet or not: each with a dashboard window of its own
   * first (still saved), then the combined group's others.
   */
  wanted(active: string): string[] {
    const saved = this.deps.store.list?.() ?? []
    const windowed = (this.deps.windowed?.() ?? []).filter(url => url !== active && saved.some(h => h.url === url))
    const group = saved.filter(h => h.combined)
    const combined = group.length < 2 ? [] : group.filter(h => h.url !== active && !windowed.includes(h.url)).map(h => h.url)
    return [...windowed, ...combined].slice(0, MAX_KEPT)
  }

  /** A kept host's connection whole, for a chat window open on it; null when it isn't kept. */
  connection(url: string): Connection | null {
    return this.kept.get(url)?.connection ?? null
  }

  stopAll(): void {
    if (!this.kept.size) return
    for (const url of [...this.kept.keys()]) this.stop(url)
    this.deps.onChange([])
  }

  /**
   * A switch to a kept host takes up its open socket rather than dialing
   * again (the phone's promotion of a live combined host). Null when it isn't
   * kept or isn't connected, and the switch dials as usual.
   */
  take(url: string): HandedSocket | null {
    const kept = this.kept.get(url)
    if (!kept || kept.state !== 'live') return null
    const handed = kept.connection.handOver()
    this.kept.delete(url)
    kept.connection.close()
    this.deps.onChange(this.list())
    return handed
  }

  /**
   * A request through a kept host's connection: a GET for anything it shows, and a change only to
   * what Tasks changes in place there (KEPT_WRITE_PATHS); the rest opens through a switch.
   */
  async http<T>(url: string, path: string, method = 'GET', body?: unknown, timeoutMs?: number): Promise<T> {
    if (
      method !== 'GET' &&
      !(KEPT_WRITE_METHODS.includes(method) && keptWritable(path)) &&
      !keptPinWritable(method, path, body) &&
      !keptTapDropWritable(method, path) &&
      !keptProfileDeleteWritable(method, path, body) &&
      !keptGuestInviteWritable(method, path, body) &&
      !keptGuestSetupWritable(method, path, body) &&
      !keptGuestLiveWritable(method, path, body) &&
      !keptManagedWorkWritable(method, path, body)
    )
      throw new Error('Only reads can go to another dashboard.')
    const kept = this.kept.get(url)
    if (!kept || kept.state !== 'live') throw notConnected()
    return method === 'GET' ? kept.connection.http<T>('GET', path, undefined, timeoutMs ?? 6_000) : kept.connection.http<T>(method, path, body, timeoutMs)
  }

  /**
   * A read over a kept host's socket: only what lists that host's bots, reads their pictures, lists its group chats
   * and lists its models (a far scheduled job's model picker), reads its bots' pets (the small pet by a far bot's
   * face), reads whether a new bot reaches a model; and a bot's look and a new bot (keptRpcWritable).
   */
  async rpc<T>(url: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (!KEPT_RPC_METHODS.includes(method) && !keptRpcWritable(method, params)) throw new Error('Only reads can go to another dashboard.')
    const kept = this.kept.get(url)
    if (!kept || kept.state !== 'live') throw notConnected()
    return kept.connection.rpc<T>(method, params)
  }

  private start(url: string): boolean {
    const store = this.deps.store
    if (!store.get?.(url)) return false
    const pinned: ConnectionStore = {
      load: () => store.get?.(url) ?? null,
      save: saved => store.update?.(saved),
      update: saved => store.update?.(saved),
      clear: () => undefined,
      list: () => store.list?.() ?? []
    }
    const connection: Connection = new Connection({
      fetch: this.deps.fetch,
      store: pinned,
      oidcStore: store,
      cloudGrant: this.deps.cloudGrant,
      createSocket: this.deps.createSocket,
      appVersion: this.deps.appVersion,
      onStatus: status => {
        const kept = this.kept.get(url)
        // One handed over to a switch, or stopped, says nothing more.
        if (kept?.connection !== connection) return
        // Its state first: what the status sets off (the main window moving onto it, desktop issue 3898's move) may
        // take up its socket at once, which only a live one hands over.
        const state = stateOf(status)
        if (state && state !== kept.state) {
          kept.state = state
          this.deps.onChange(this.list())
        }
        this.deps.onStatus?.(url, status)
      },
      // Only to the chat windows open on it: the main window opens it through the usual sync.
      onEvent: event => {
        if (this.kept.get(url)?.connection === connection) this.deps.onEvent?.(url, event)
      },
      onRequests: requests => {
        if (this.kept.get(url)?.connection === connection) this.deps.onRequests?.(url, requests)
      },
      windowRequest: (method, params, id) => (this.kept.get(url)?.connection === connection ? (this.deps.windowRequest?.(url, method, params, id) ?? null) : null),
      onHermesName: this.deps.onHermesName,
      userDevice: this.deps.userDevice,
      deviceRequest: (u, hermes, method, params, id, botName) => (this.kept.get(url)?.connection === connection ? (this.deps.deviceRequest?.(u, hermes, method, params, id, botName) ?? null) : null),
      deviceCancel: this.deps.deviceCancel,
      deviceClosed: this.deps.deviceClosed,
      refusedWaits: true,
      backoff: KEPT_BACKOFF,
      setTimeout: this.deps.setTimeout,
      clearTimeout: this.deps.clearTimeout
    })
    this.kept.set(url, { connection, state: 'connecting' })
    void connection.restore()
    return true
  }

  private stop(url: string): boolean {
    const kept = this.kept.get(url)
    if (!kept) return false
    // Run while it's still kept, so what it sends finds the connection.
    const last = this.deps.beforeStop?.(url)
    this.kept.delete(url)
    if (!last) {
      kept.connection.close()
      return true
    }
    // It says nothing more (it's no longer kept), and closes once that work is done.
    let closed = false
    let grace: unknown = null
    const close = () => {
      if (closed) return
      closed = true
      if (grace !== null) (this.deps.clearTimeout ?? (h => clearTimeout(h as ReturnType<typeof setTimeout>)))(grace)
      kept.connection.close()
    }
    grace = (this.deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms)))(close, STOP_GRACE_MS)
    void Promise.resolve(last).then(close, close)
    return true
  }
}
