/**
 * The one connection to a Hermes dashboard: signs in, opens the gateway
 * socket with the vendored Hermes client, redials with backoff when it drops,
 * and passes events on to the window.
 */
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { COMPRESS_TIMEOUT_MS } from '../shared/compressTimeout'
import {
  ANSWERED_REQUEST_METHODS,
  SPEAK_STREAM_SOCKET_PATH,
  TRANSCRIBE_SOCKET_PATH,
  type AnsweredRequestMethod,
  type ConnectionStatus,
  type GatewayEventMessage,
  type PendingRequest,
  type SignInMethod,
  type SignInRequest,
  type HostSummary
} from '../shared/ipc'
import { JsonRpcGatewayError, jsonRpcErrorReason, type ServerRequest } from '../vendor/hermes-shared/json-rpc-channel'
import { clarifyAnswer, promptRequest, promptsGone, type AuthorityPrompt, type PromptKind } from './authorityPrompts'
import { JsonRpcGatewayClient, type WebSocketLike } from '../vendor/hermes-shared/json-rpc-gateway'
import type { UserDeviceAnswer, UserDeviceDeclaration } from '../vendor/hermes-shared/user-device'
import { reconnectBackoffDelayMs, isStableOpen } from '../vendor/hermes-shared/reconnect-backoff'
import { PLUGIN_OFF, PluginOff } from './pluginOff'
import { ReplayCursors, REPLAY_TIMEOUT_MS } from './replayCursors'
import { withdrawnFromQueue, withdrawnMessage } from './withdrawnMessages'
import {
  AuthError,
  CONDUIT_HEADERS,
  SESSION_TOKEN_HEADER,
  type CookieJar,
  absorbCookies,
  browserSession,
  browserSignedOut,
  endpoint,
  type Fetch,
  fetchKeepingCookies,
  cookieHeader,
  mintTicket,
  normalizeBaseUrl,
  passwordLogin,
  readOpenSessionToken,
  WebappProbeFailed,
  WebappTokenMissing,
  webSocketUrl
} from './auth'
import { cleanHeaders, httpsIssue, proxyFetch, withProxyHeaders, type ProxyHeaders } from './proxyHeaders'
import { certificateFetch, certificateSocketOptions, checkClientCertificate, type ClientCertificate } from './clientCertificates'
import type { SecureContextOptions } from 'node:tls'
import { t } from '../shared/i18n'
import { isDownloadPath, isMissingRoutePage } from './hostFiles'
import { addressNamesNothing, hostDisplayName } from '../shared/hostNames'
import { differsOnlyByScheme, hostOnOtherScheme } from '../shared/hostAddress'
import { describeConnectionFailure, droppedTransport } from './connectionFailure'
import { OidcError, canRevokeAt, oidcLogin, refreshOidc, revokeOidc, type OidcGrant } from './oidc'
import { CloudError } from './hermesCloud'

// One rotation per store and host, including a host kept open in another window.
/** What a grant renews from: its refresh handle, or its token when it has none (a Hermes Cloud agent's, an access-token-only session). */
function grantHandle(grant: OidcGrant): string {
  return grant.refresh_token || grant.access_token
}

/** The same sign-in: the same refresh handle, or for a grant without one the same token. */
function sameGrant(a: OidcGrant, b: OidcGrant): boolean {
  return grantHandle(a) === grantHandle(b)
}

const oidcRefreshes = new WeakMap<ConnectionStore, Map<string, Promise<OidcGrant>>>()
const oidcEpochs = new WeakMap<ConnectionStore, Map<string, number>>()

function invalidateOidc(store: ConnectionStore, url: string): void {
  let epochs = oidcEpochs.get(store)
  if (!epochs) oidcEpochs.set(store, epochs = new Map())
  epochs.set(url, (epochs.get(url) ?? 0) + 1)
}

/** What we keep between launches. Secrets are encrypted by the store. */
/** How a launch opens the saved hosts. */
/** A request whose headers and body aren't Conduit's JSON: a host page's (pageRequest). */
interface RawRequest {
  headers: Record<string, string>
  body?: Uint8Array<ArrayBuffer>
}

export interface RestoreOptions {
  /** Ask Which Dashboard at Launch: list two or more hosts instead of opening the last one. */
  askWhich?: boolean
}

export interface SavedConnection {
  url: string
  method: SignInMethod
  username?: string
  password?: string
  token?: string
  oidc?: OidcGrant
  cookies?: CookieJar
  /** For a proxy in front of the dashboard (Cloudflare Access, Pangolin…); sent over HTTPS only. */
  headers?: ProxyHeaders
  /** The client certificate a proxy in front of the dashboard asks for (mTLS); presented to its host only, over HTTPS. */
  certificate?: ClientCertificate
  /** In the combined group: kept connected while another host is open. */
  combined?: boolean
  /** The name the person gave it in Settings. */
  name?: string
  /** What its plugin calls its Hermes, the name of a host whose address names nothing (shared/hostNames.ts). */
  hermesName?: string
  /** The Hermes Cloud agent this host is: kept past its grant, so a sign-in that lapsed says to sign in to Hermes Cloud. */
  cloudAgent?: string
}

/** A sign-out Hermes didn't hear, kept encrypted until a later launch or reconnect retries it. */
export interface PendingSignOut {
  url: string
  refreshToken: string
  /** Epoch ms after which the handle is assumed expired and the entry is dropped. */
  expiresAt: number
  /** The host's proxy headers (Cloudflare Access and the like): the host is gone from the store by the retry. */
  headers?: ProxyHeaders
  /** Its client certificate, for the same reason. */
  certificate?: ClientCertificate
}

/** How long a failed sign-out is retried; past it the handle's own lifetime has passed. */
export const PENDING_SIGN_OUT_MS = 30 * 24 * 3_600_000

export interface ConnectionStore {
  /** The open host. */
  load(): SavedConnection | null
  /** Adds or updates a host and makes it the open one. */
  save(connection: SavedConnection): void
  /** Forgets the open host; the next one saved, if any, becomes the open one. */
  clear(): void
  /** Every saved host, without its secrets. */
  list?(): HostSummary[]
  /** Reserved addresses, not usable for reconnect or switching. */
  lockedUrls?(): string[]
  activate?(url: string): boolean
  remove?(url: string): void
  /** A saved host by its address, with its secrets. */
  get?(url: string): SavedConnection | null
  /** Saves a host's new cookies without making it the open one. */
  update?(connection: SavedConnection): void
  setCombined?(url: string, on: boolean): void
  /** Settings' Rename: '' goes back to the automatic name. */
  rename?(url: string, name: string): void
  /** What the host's plugin calls its Hermes; true when that changed anything. */
  setHermesName?(url: string, name: string): boolean
  /** Edit Connection: puts `connection` where `from` was, keeping its place and its group, and makes it the open one. */
  replace?(from: string, connection: SavedConnection): void
  /** Sign-outs Hermes has not answered yet, kept across launches. */
  pendingSignOuts?(): PendingSignOut[]
  /** Keeps a sign-out for a later retry; the same handle replaces its older entry. */
  savePendingSignOut?(entry: PendingSignOut): void
  /** Drops a sign-out once Hermes took it or its handle ran out. */
  clearPendingSignOut?(url: string, refreshToken: string): void
}

/** The Conduit plugin's capabilities route (renderer state/plugin.ts STATUS_PATH). */
export const PLUGIN_CAPABILITIES_PATH = '/api/plugins/conduit_push/capabilities'

/** Hermes' Bot Screen stream (RFB), admitted by a `display.observe` ticket. */
export const DISPLAY_SOCKET_PATH = '/api/display/ws'
/** A film's small copy for the phone, which CollaborativeIA Studio sends to the plugin (studio/mirror.ts). */
export const STUDIO_PREVIEW_PATH = /^\/api\/plugins\/conduit_push\/studio\/films\/[A-Za-z0-9_-]{8,64}\/preview\?/
/** A file the person sent from the phone for a film, which CollaborativeIA Studio downloads (studio/mirror.ts). */
export const STUDIO_PHONE_FILE_PATH = /^\/api\/plugins\/conduit_push\/studio\/films\/[A-Za-z0-9_-]{8,64}\/upload\/[A-Za-z0-9_-]{8,64}\?/
/** A film that lives on the Hermes host: its files at full quality, which Studio's window plays (studio/hostFilms.ts). */
export const STUDIO_HOST_FILE_PATH = /^\/api\/plugins\/conduit_push\/studio\/films\/[A-Za-z0-9_-]{8,64}\/(?:file|preview)\?/
/** The person's own file for a film that lives on the Hermes host, which goes to it as the phone's does. */
export const STUDIO_HOST_UPLOAD_PATH = /^\/api\/plugins\/conduit_push\/studio\/films\/[A-Za-z0-9_-]{8,64}\/upload\?/
/** A film's file on its way to the Hermes host, and one on its way back (studio/move.ts). */
export const STUDIO_MOVE_UPLOAD_PATH = /^\/api\/plugins\/conduit_push\/studio\/moves\/[0-9a-f]{20}\/file\?/
export const STUDIO_MOVE_FILE_PATH = /^\/api\/plugins\/conduit_push\/studio\/moves\/out\/[A-Za-z0-9_-]{8,64}\/file\?/

/** `tls`: the client certificate the socket presents, when its host has one. */
export type SocketFactory = (url: string, headers: Record<string, string>, tls?: SecureContextOptions) => WebSocketLike

export interface ConnectionDeps {
  fetch: Fetch
  /**
   * Run on this computer (main/thisComputer.ts): what this dashboard is told about this computer,
   * read on each socket's capabilities answer and when the setting changes. `profiles` reads the
   * dashboard's bots, so the ones not ticked are named Off.
   */
  userDevice?: (url: string, profiles: () => Promise<string[]>) => Promise<UserDeviceDeclaration | null>
  /** A `device.*` request's answer, for the dashboard it came over; null for any other request. */
  deviceRequest?: (url: string, hermes: string, method: string, params: Record<string, unknown>, id: string, botName?: (profile: string) => string) => Promise<UserDeviceAnswer<object>> | null
  /** Hermes withdrew a request (answered, timed out, its turn stopped): a `device.authorize` card goes. */
  deviceCancel?: (url: string, id: string) => void
  /** This dashboard's socket closed: its `device.authorize` cards go with their requests, and its running `device.exec` commands end (desktop issue 1815). */
  deviceClosed?: (url: string) => void
  store: ConnectionStore
  /** Opens the system browser for passkeys, not an embedded browser. */
  openExternal?: (url: string) => Promise<void>
  /**
   * Conduit's sign-in window, for a login proxy in front of the dashboard or a Hermes that signs in on its own page
   * (browserSignIn.ts). It stays open until `signedIn`, asked with the window's cookies for the dashboard each time
   * a page there loads, says they pass (the cookies to keep; null when they don't yet, and a throw when the dashboard
   * couldn't be asked, to ask again), and rejects when it is closed first.
   */
  browserSignIn?: (
    url: string,
    headers: ProxyHeaders | undefined,
    signal: AbortSignal,
    signedIn: (jar: CookieJar) => Promise<CookieJar | null>
  ) => Promise<CookieJar>
  /** Clears what the sign-in window kept for a dashboard's address (its proxy's and identity provider's cookies). */
  forgetBrowser?: (url: string) => void
  /** Authoritative store shared by the open and kept connections. */
  oidcStore?: ConnectionStore
  /** Hermes Cloud (hermesCloud.ts): a grant the portal mints for the agent whose dashboard is at `url`. */
  cloudGrant?: (agent: string, url: string) => Promise<OidcGrant>
  createSocket: SocketFactory
  /** This app's version, which it tells Hermes it is (desktop#2671). */
  appVersion?: string
  onStatus: (status: ConnectionStatus) => void
  onEvent: (event: GatewayEventMessage) => void
  /** The questions Hermes is waiting on, whenever they change. */
  onRequests?: (requests: PendingRequest[]) => void
  /** A dashboard left this computer: its bots' browsers are signed out and their storage emptied (sharedBrowser.ts). */
  forgetBrowsers?: (url: string) => void
  /**
   * One of Hermes' requests that a window's own surface answers rather than Needs you (the shared browser's
   * `preview.read` and `preview.act`): the answer, or null when nothing here shows that chat, and it's declined.
   */
  windowRequest?: (method: string, params: Record<string, unknown>, id: string) => Promise<Record<string, unknown>> | null
  /** What the host's plugin calls its Hermes, read once each time it connects ('' for nothing). */
  onHermesName?: (url: string, name: string) => void
  /** Timers, replaceable in tests. */
  setTimeout?: (fn: () => void, ms: number) => unknown
  clearTimeout?: (handle: unknown) => void
  /** A combined host kept beside the open one: a refused sign-in waits for a tap rather than trying again. */
  refusedWaits?: boolean
  /** The redial's backoff; 1 s doubling to 30 s by default. */
  backoff?: { baseDelayMs: number; capMs: number; jitter?: boolean }
}

/** An open socket one Connection hands another: a kept combined host's, taken up by a switch to it. */
export interface HandedSocket {
  url: string
  client: JsonRpcGatewayClient
  openToken: string | null
  sessionAuthority?: boolean
  /** Its gateway.ready came, or was waited for once: a send on it needn't wait again. */
  readied?: boolean
  pending: Waiting[]
  /** The profile each chat's calls named, so a prompt waiting across the hand-over is still answered in it. */
  profiles?: [string, string][]
  /** Its bots' display names, by profile, so the ask and the bar still name them after the hand-over. */
  botTitles?: [string, string][]
  /** The chats it resumed and the device and window requests it took, so neither is done again on it. */
  resumed: string[]
  answered: string[]
  /** Where its chats' events stood (`ReplayCursors.groups`), so the next socket to that host still replays them. */
  cursors: ReturnType<ReplayCursors['groups']>
}

/** The chats whose profile a connection keeps for answering the authority's prompts. */
const MOST_PROFILES = 500

/** One of Hermes' asks waiting here: a server request, or the session authority's prompt (authorityPrompts.ts). */
type Waiting = { request: ServerRequest; prompt?: undefined; entry: PendingRequest } | { request?: undefined; prompt: AuthorityPrompt; entry: PendingRequest }

/** Keep an outside cancel and the request's own timeout: either one stops a hanging host. */
export function requestSignal(signal: AbortSignal | undefined, timeoutMs = 30_000): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

// GET alone is not proof of a read: Studio's /next can claim work, and a
// ticket can be spent. Admit known dashboard JSON reads, not arbitrary plugins.
const dashboardReads = new Set([
  '/api/status', '/api/health', '/api/profiles', '/api/profiles/sessions', '/api/sessions/search',
  '/api/config', '/api/config/schema', '/api/fs/list', '/api/fs/read-text', '/api/fs/read-data-url',
  '/api/analytics/models', '/api/analytics/usage', '/api/cron/jobs', '/api/skills', '/api/skills/content',
  ...[
    'capabilities', 'profiles/avatars', 'workstreams', 'workstreams/settings', 'waiting', 'guests', 'guests/chat-authors', 'chats/sync', 'chats/done', 'bots/read',
    'sessions/usage', 'sessions/live-work', 'sessions/kanban-tasks', 'sessions/reply-speeds',
    'memory/context', 'personality', 'web-search/status', 'conduit-prefs', 'project-pins', 'pages', 'feeds'
  ].map(route => `/api/plugins/conduit_push/${route}`)
])

function dashboardRead(method: string, path: string, body: unknown): boolean {
  const route = path.split('?', 1)[0]
  if (method === 'POST') {
    // These two lookups batch chat IDs in JSON rather than in the URL.
    return (route === '/api/plugins/conduit_push/sessions/last-visible' || route === '/api/plugins/conduit_push/sessions/latest-preview') &&
      !!body && typeof body === 'object' && Array.isArray((body as { ids?: unknown }).ids)
  }
  if (body !== undefined || (method !== 'GET' && method !== 'HEAD')) return false
  return dashboardReads.has(route) || /^\/api\/sessions\/(?:[\w:-]|%20|%3[Aa])+(?:\/(?:messages|mutation-snapshot))?$/.test(route)
}

/** How long a send waits for a new socket's gateway.ready, which says whether the gateway owns its sessions. */
const READY_WAIT_MS = 3_000

/**
 * A gateway that owns its sessions refuses a `prompt.submit` with no
 * `submission_id`. The chat's own send names one; every other turn Conduit
 * starts (Studio's poke, a call's background job, a follow-up) gets one
 * here, so none of them is refused as invalid_params.
 */
export function withSubmissionId(method: string, params: Record<string, unknown>, sessionAuthority: boolean): Record<string, unknown> {
  if (method !== 'prompt.submit' || !sessionAuthority || (typeof params.submission_id === 'string' && params.submission_id)) return params
  return { ...params, submission_id: randomUUID() }
}

/** The device and window requests a socket remembers having taken, and the chats it holds, newest kept. */
const ANSWERED_ON_SOCKET = 256

export class Connection {
  private saved: SavedConnection | null = null
  /** Clients whose gateway.ready has come (or was waited for once), so it is known whether they own their sessions. */
  private readied = new WeakSet<JsonRpcGatewayClient>()
  private readyWaiters: { client: JsonRpcGatewayClient; go: () => void }[] = []
  private client: JsonRpcGatewayClient | null = null
  /** Each chat's replay cursor on each dashboard (`replayCursors.ts`): kept across sockets for the next one's resume. */
  private cursors = new ReplayCursors()
  /** The chats a client's socket has resumed: a resume of one of them sends no reconnect replay. */
  private resumedOn = new WeakMap<JsonRpcGatewayClient, Set<string>>()
  /**
   * The chats a socket is asking `session.events.since` for: one recheck in flight per chat, and the newest end
   * that arrived while it was on its way, for one follow-up once it settles (desktop#2586).
   */
  private rechecking = new WeakMap<JsonRpcGatewayClient, Map<string, { follow: boolean; again?: number | undefined }>>()
  /** The chats held only because their replay went out, until a resume of them lands. */
  private heldByReplay = new WeakMap<JsonRpcGatewayClient, Set<string>>()
  /**
   * The device and window requests a socket is answering, by id: the reconnect replay's answer and the resume's both
   * carry a chat's open requests, so the same request can come twice, and it is answered once.
   */
  private answering = new WeakMap<JsonRpcGatewayClient, Set<string>>()
  /** Takes this connection's handlers off its client, so the client can be handed on. */
  private unbind: (() => void)[] = []
  private status: ConnectionStatus = { phase: 'signed-out' }
  private attempt = 0
  private openedAt: number | null = null
  private retryTimer: unknown = null
  /** An ungated dashboard's session token, read from its page at each dial. */
  private openToken: string | null = null
  private locked = false
  /** Bumped on every sign-in and sign-out, so a late dial from an earlier one is dropped. */
  private generation = 0
  /** The bots whose plugin Hermes said is off, so their polls stay here (issue 2429). */
  private readonly pluginOff = new PluginOff()
  /** Approvals and questions waiting on an answer from this window, by request id. */
  private readonly pending = new Map<string, Waiting>()
  /** The profile each chat's calls name, for answering the authority's prompts in a chat on another profile. */
  private readonly profiles = new Map<string, string>()
  /** The host whose chats `profiles` holds: another host's chats may share a session id. */
  private profilesHost: string | null = null
  /** The app's own asks, answered here (see `ask`). */
  private readonly asks = new Map<string, { entry: PendingRequest; settle: (result: Record<string, unknown> | null) => void }>()
  private readonly setTimer: (fn: () => void, ms: number) => unknown
  private readonly newOidc = new WeakSet<SavedConnection>()
  private signingIn?: { id?: string; generation: number; browserOrigin?: string }
  private browserSignIn: AbortController | null = null
  /** The typed-address Hermes Cloud sign-in in flight, cancellable until it commits, as a browser one is. */
  private cloudSignIn: object | null = null
  /** A host the sign-in window just signed in to, dialing and not saved yet: cancelling the sign-in lets it go. */
  private newBrowser: SavedConnection | null = null
  /** One look at whether a sign-in window's cookies still pass, shared by the requests that were refused together. */
  private browserCheck: Promise<true | string> | null = null
  /**
   * One sign-in again with the saved password, shared by the requests and dials a dashboard refused together. When
   * its sign-in key changes (Hermes without a set key makes a new one at every restart), every open request gets a
   * 401 at once, and one sign-in each trips Hermes' password rate limit.
   */
  private passwordRenewal: { saved: SavedConnection; done: Promise<void> } | null = null
  private readonly clearTimer: (handle: unknown) => void

  constructor(private readonly deps: ConnectionDeps) {
    this.setTimer = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = deps.clearTimeout ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>))
  }

  current(): ConnectionStatus {
    return this.status
  }

  requests(): PendingRequest[] {
    return [...[...this.pending.values()].map(p => p.entry), ...[...this.asks.values()].map(a => a.entry)].sort((a, b) => a.receivedAt - b.receivedAt)
  }

  /** Sends the answer to the backend that asked; false when the request is gone (answered elsewhere, or its turn ended). */
  async answerRequest(id: string, result: Record<string, unknown>): Promise<boolean> {
    if (this.settleAsk(id, result)) return true
    const pending = this.pending.get(id)
    if (!pending) return false
    // Settlement can precede the RPC reply and carries no choice. Fence
    // progress for this prompt in every window before sending a denial.
    const denying = pending.entry.method === 'approval' && result.choice === 'deny'
    const client = this.client
    const denial = (state: string) => {
      if (denying && this.client === client) this.deps.onEvent({
        type: 'conduit.approval.denial', session_id: pending.entry.sessionId, payload: { id, state }
      })
    }
    denial('sending')
    let sent = false
    try {
      if (pending.prompt) sent = await this.answerPrompt(pending.entry, pending.prompt, result)
      else {
        pending.request.respond(result)
        this.dropRequest(id)
        sent = true
      }
      return sent
    } finally {
      denial(sent ? 'sent' : 'unconfirmed')
    }
  }

  /** The authority's prompt answered with its own verb, fenced by the turn that asked. */
  private async answerPrompt(entry: PendingRequest, prompt: AuthorityPrompt, result: Record<string, unknown>): Promise<boolean> {
    const params: Record<string, unknown> = { session_id: entry.sessionId, execution_generation: prompt.generation, prompt_id: entry.id }
    if (prompt.kind === 'approval') params.choice = typeof result.choice === 'string' ? result.choice : 'deny'
    else params.answer = clarifyAnswer(result)
    const profile = this.profilesHost === this.saved?.url ? this.profiles.get(entry.sessionId) : undefined
    if (profile) params.profile = profile
    try {
      const reply = await this.rpc<{ status?: string } | null>(`${prompt.kind}.respond`, params)
      this.dropRequest(entry.id)
      return reply?.status !== 'already_resolved'
    } catch (e) {
      // The turn that asked has ended: Hermes no longer waits.
      if (jsonRpcErrorReason(e) !== 'stale_generation') throw e
      this.dropRequest(entry.id)
      return false
    }
  }

  /** A prompt the authority asked in a chat, from its event or a snapshot. */
  private notePrompt(sessionId: string | undefined, raw: unknown, kind?: PromptKind, asking?: number): boolean {
    const noted = promptRequest(sessionId ?? '', raw, kind, asking)
    if (!noted) return false
    const kept = this.pending.get(noted.entry.id)
    if (kept && !kept.prompt) return false
    this.pending.set(noted.entry.id, { prompt: noted.prompt, entry: { ...noted.entry, receivedAt: kept?.entry.receivedAt ?? noted.entry.receivedAt } })
    return true
  }

  private noteProfile(sessionId: string, profile: string): void {
    const host = this.saved?.url ?? null
    if (this.profilesHost !== host) {
      this.profiles.clear()
      this.profilesHost = host
    }
    this.profiles.delete(sessionId)
    this.profiles.set(sessionId, profile)
    // The chats seen lately are enough: the oldest goes first.
    if (this.profiles.size > MOST_PROFILES) this.profiles.delete(this.profiles.keys().next().value!)
  }

  /** What a call tells of a chat: its profile, the server requests still open, and the authority's prompts. */
  private noteChat(method: string, params: Record<string, unknown>, result: unknown, askedAt: number): void {
    const row = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : null
    const ids = new Set(
      [params.session_id, row?.session_id, row?.stored_session_id].filter((id): id is string => typeof id === 'string' && id !== '')
    )
    if (typeof params.profile === 'string' && params.profile) for (const id of ids) this.noteProfile(id, params.profile)
    if (!row) return
    // A standalone dashboard's Hermes (no session authority) leaves the list out of a resume when nothing is open, and has
    // since it first sent these requests (upstream `_live_session_payload`), so there a resume without one says none is.
    const open = row.open_requests ?? (method === 'session.resume' && this.status.sessionAuthority === false ? [] : undefined)
    let changed = this.reconcileOpenRequests(open, ids, askedAt)
    if (Array.isArray(row.prompts) && this.status.sessionAuthority) {
      const sessionId = typeof row.session_id === 'string' && row.session_id ? row.session_id : typeof params.session_id === 'string' ? params.session_id : ''
      // A prompt that arrived while the snapshot was on its way is newer than the snapshot: it stays until the next one.
      const kept = [...this.pending.values()].flatMap(w =>
        w.prompt && w.entry.receivedAt < askedAt ? [{ id: w.entry.id, sessionId: w.entry.sessionId, prompt: w.prompt }] : []
      )
      for (const id of promptsGone(kept, row, ids)) changed = this.pending.delete(id) || changed
      // A listed prompt is the running turn's when it names none.
      const asking = row.running === true && typeof row.execution_generation === 'number' ? row.execution_generation : undefined
      for (const prompt of row.prompts) changed = this.notePrompt(sessionId, prompt, undefined, asking) || changed
    }
    if (changed) this.deps.onRequests?.(this.requests())
  }

  /**
   * Server requests a chat's snapshot no longer lists are no longer waiting: another viewer answered them, or their turn
   * ended. Without a list (`listed`) nothing is known and the kept cards stay as they were. A request that arrived while
   * the snapshot was on its way is newer than it, so it stays.
   */
  private reconcileOpenRequests(listed: unknown, sessionIds: ReadonlySet<string>, askedAt: number): boolean {
    if (!Array.isArray(listed)) return false
    const open = new Set(
      listed.map(entry => (entry && typeof entry === 'object' ? (entry as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === 'string')
    )
    let changed = false
    for (const [id, waiting] of [...this.pending]) {
      if (waiting.prompt || waiting.entry.receivedAt >= askedAt || !sessionIds.has(waiting.entry.sessionId) || open.has(id)) continue
      changed = this.pending.delete(id) || changed
    }
    return changed
  }

  /**
   * A standalone dashboard's Hermes tells no other client when one answers a request (NousResearch/hermes-agent#136709),
   * so its card would stay counted until the chat is opened again. The tool that asked ends, or its turn does, once it's
   * answered: only then, and only for a chat with a card kept here, Hermes is asked which requests are still open
   * (`session.events.since`, which always lists them). A failed read changes nothing. One request at a time per
   * chat: an end that arrives while one is on its way is not lost, it asks one more after it settles (whether it
   * answered or failed), with the newest cursor, because the answer on its way may predate that end (desktop#2586).
   */
  private recheckRequests(client: JsonRpcGatewayClient, sessionId: string, seq: number | undefined): void {
    if (![...this.pending.values()].some(w => !w.prompt && w.entry.sessionId === sessionId)) return
    let kept = this.rechecking.get(client)
    if (!kept) {
      kept = new Map()
      this.rechecking.set(client, kept)
    }
    const running = kept.get(sessionId)
    if (running) {
      running.follow = true
      running.again = seq
      return
    }
    const state = { follow: false, again: seq }
    kept.set(sessionId, state)
    const read = (lastSeq: number | undefined): void => {
      const askedAt = Date.now()
      const settle = (): void => {
        // One follow-up for every end that came while this read was on its way: its answer may be older than that end.
        if (this.client !== client || !state.follow) {
          kept.delete(sessionId)
          return
        }
        state.follow = false
        read(state.again)
      }
      void client.request<{ open_requests?: unknown } | null>('session.events.since', { session_id: sessionId, last_seen: lastSeq ?? Number.MAX_SAFE_INTEGER }, REPLAY_TIMEOUT_MS).then(
        result => {
          if (this.client === client && this.reconcileOpenRequests(result?.open_requests, new Set([sessionId]), askedAt)) this.deps.onRequests?.(this.requests())
          settle()
        },
        () => settle()
      )
    }
    read(seq)
  }

  dropRequest(id: string): void {
    if (this.settleAsk(id, null)) return
    if (this.pending.delete(id)) this.deps.onRequests?.(this.requests())
  }

  private clearRequests(): void {
    if (!this.pending.size) return
    this.pending.clear()
    // The app's own asks aren't the backend's to drop: they stay until answered or withdrawn.
    this.deps.onRequests?.(this.requests())
  }

  /**
   * An approval the app itself asks of the user for a chat on this dashboard
   * (the shared browser's guard): it's drawn, listed and answered as one of
   * Hermes' approvals is, and its answer comes back here, not to the backend.
   * `answer` is null when it's withdrawn or dismissed unanswered.
   */
  ask(sessionId: string, params: Record<string, unknown>): { id: string; answer: Promise<Record<string, unknown> | null>; withdraw(): void } {
    const id = `conduit-ask-${randomUUID()}`
    let settle: (result: Record<string, unknown> | null) => void = () => undefined
    const answer = new Promise<Record<string, unknown> | null>(resolve => (settle = resolve))
    this.asks.set(id, { entry: { id, method: 'approval', sessionId, params, receivedAt: Date.now() }, settle })
    this.deps.onRequests?.(this.requests())
    return { id, answer, withdraw: () => void this.settleAsk(id, null) }
  }

  /** The dashboard is left, or the app locked: what was asked for its chats goes unanswered, which allows nothing. */
  private withdrawAsks(): void {
    for (const id of [...this.asks.keys()]) this.settleAsk(id, null)
  }

  private settleAsk(id: string, result: Record<string, unknown> | null): boolean {
    const ask = this.asks.get(id)
    if (!ask) return false
    this.asks.delete(id)
    ask.settle(result)
    this.deps.onRequests?.(this.requests())
    return true
  }

  /** Keeps the saved hosts shut until Touch ID or Windows Hello opens them. */
  lock(): void {
    this.locked = true
    this.withdrawAsks()
    this.setStatus({ phase: 'locked', hosts: this.hosts() })
  }

  get isLocked(): boolean {
    return this.locked
  }

  /** The lock was given: opens the host that was open last time, or lists them for a pick. */
  async unlocked(options: RestoreOptions = {}): Promise<void> {
    if (!this.locked) return
    this.locked = false
    await this.restore(options)
    if (this.status.phase === 'locked') this.setStatus({ phase: 'signed-out', hosts: this.hosts() })
  }

  /**
   * Reconnects with what was saved last time, if anything. With `askWhich`
   * and two or more hosts saved, it signs in to none and lists them; a pick
   * (switchHost), a sign-in or Add another ends the wait.
   */
  async restore(options: RestoreOptions = {}): Promise<void> {
    if (this.locked) return
    if (options.askWhich && this.hosts().length > 1) return this.setStatus({ phase: 'signed-out', hosts: this.hosts(), choosing: true })
    const saved = this.deps.store.load()
    // Launch: try every sign-out Hermes didn't hear, even when no host is signed in locally.
    this.retryPendingSignOuts()
    if (!saved) return
    this.saved = saved
    const generation = ++this.generation
    this.setStatus({ ...this.identity(), phase: 'connecting' })
    await this.dial(generation)
  }

  private beginSignIn(request: SignInRequest) {
    const attempt = { id: request.attemptId, generation: ++this.generation }
    this.signingIn = attempt
    return attempt
  }

  cancelSignIn(attemptId?: string, waitingOnly = false): void {
    const attempt = this.signingIn
    if (!attempt || attempt.id !== attemptId || attempt.generation !== this.generation) return
    if (!this.browserSignIn && !this.cloudSignIn) return
    // App can remove the form on "connecting" itself. Only explicit navigation
    // can cancel a dial. Neither kind of cancellation can undo a committed host.
    const dialing = this.saved && (this.newOidc.has(this.saved) || this.saved === this.newBrowser)
    if (waitingOnly && dialing) return
    // Invalidate the pending work but let this attempt restore its old host
    // until a newer sign-in, host switch or sign-out takes over.
    attempt.generation = ++this.generation
    this.browserSignIn?.abort()
    // A Hermes Cloud grant being minted, or dialing, lands on a generation that moved on, and is dropped there.
    this.cloudSignIn = null
    if (dialing) {
      this.teardown()
      this.saved = null
      // The host that was dialing was never saved: nothing is connecting any more. A host that
      // was open before opens again once the sign-in returns (signIn, editHost).
      this.setStatus({ phase: 'signed-out', hosts: this.hosts() })
    }
    this.browserSignIn = null
  }

  /**
   * A saved host whose address this is on the other scheme (its Hermes began answering on https)
   * signs in again in its place, keeping its group, its name and its place in the list: a second
   * host beside it would leave the first unreachable. `movedFrom` is the address it had, so the
   * window moves what it keeps for the host.
   */
  async signIn(request: SignInRequest): Promise<{ ok: true; movedFrom?: string } | { ok: false; error: string }> {
    if (this.locked) return { ok: false, error: t('Unlock CollaborativeIA first.') }
    const previous = this.saved
    let moving: string | null = null
    try {
      const url = normalizeBaseUrl(request.url)
      moving = hostOnOtherScheme(this.hosts().map(host => host.url), url)
      // An exact re-login is still possible. A scheme move needs the original row.
      if (hostOnOtherScheme(this.deps.store.lockedUrls?.() ?? [], url)) return { ok: false, error: t('That address belongs to a saved dashboard that CollaborativeIA can’t unlock. Check your system keyring and restart CollaborativeIA, or sign in again at its exact saved address.') }
    } catch {
      // Not an address: the sign-in says so.
    }
    // Only a store that can replace moves the host: one that cannot saves it beside the old one, and
    // the old host stays, so nothing of it is displaced (its sign-in, its window's cookies).
    const canMove = Boolean(moving) && Boolean(this.deps.store.replace)
    const attempt = this.beginSignIn(request)
    const result: { ok: true; movedFrom?: string } | { ok: false; error: string } = await this.trySignIn(request, canMove && moving ? moving : undefined)
    if (this.signingIn === attempt) this.signingIn = undefined
    // A move, not a host saved beside the one it came from: trySignIn only replaces where the store
    // can, and a store without `replace` saves a second host, whose old address still answers.
    if (result.ok && moving && canMove) result.movedFrom = moving
    // A failed sign-in to another host goes back to the one that was open. One cancelled while
    // its browser was out left that host saved but closed its socket; it opens again too, unless a
    // newer sign-in has taken over, whose own end decides.
    if (!result.ok && attempt.generation === this.generation && previous && !this.browserSignIn && !this.cloudSignIn && (!this.saved || (this.saved === previous && !this.client && !this.retryTimer))) {
      this.open(previous)
    }
    return result
  }

  /**
   * Edit Connection, after the phone's: signs the open host in again at the
   * address and with the sign-in given, in its place. An address already
   * saved as another host is refused before anything is sent, and nothing of
   * that host is written (the two never merge). A sign-in that fails leaves
   * the host as it was. The proxy's headers stay when none are given.
   */
  async editHost(from: string, request: SignInRequest): Promise<{ ok: true; url: string } | { ok: false; error: string; savedAs?: string }> {
    if (this.locked) return { ok: false, error: t('Unlock CollaborativeIA first.') }
    const previous = this.deps.store.get?.(from) ?? (this.saved?.url === from ? this.saved : null)
    if (!previous) return { ok: false, error: t('That dashboard is no longer saved.') }
    let url: string
    try {
      url = normalizeBaseUrl(request.url)
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
    const locked = this.deps.store.lockedUrls?.() ?? []
    if (locked.includes(url) || hostOnOtherScheme(locked, url)) {
      // No savedAs: the repair screen must not offer Switch to a locked dashboard.
      return { ok: false, error: t('That address belongs to a saved dashboard that CollaborativeIA can’t unlock. Check your system keyring and restart CollaborativeIA, or sign in again at its exact saved address.') }
    }
    // Another host's address on the other scheme is that host's too (shared/hostAddress.ts).
    const owner = url === from ? null : this.deps.store.get?.(url) ? url : hostOnOtherScheme(this.hosts().map(host => host.url).filter(saved => saved !== from), url)
    if (owner) {
      return { ok: false, error: t('That address is already saved as another dashboard, so the connection was not changed. Switch to it, or sign out of it first.'), savedAs: owner }
    }
    const keepHeaders = request.headers === undefined && previous.headers && new URL(url).origin === new URL(from).origin
    // The certificate stays when none is given, at the same host (null takes it off).
    const keepCertificate = request.certificate === undefined && previous.certificate && sameHost(url, from)
    const attempt = this.beginSignIn(request)
    const result = await this.trySignIn(
      { ...request, url, headers: keepHeaders ? previous.headers : request.headers, certificate: keepCertificate ? previous.certificate : request.certificate },
      from
    )
    if (this.signingIn === attempt) this.signingIn = undefined
    if (!result.ok) {
      // Restore only for this attempt, never over a newer login at the same address.
      if (attempt.generation === this.generation && !this.cloudSignIn && (!this.saved || this.saved.url === from)) this.open(previous)
      return result
    }
    return { ok: true, url }
  }

  private async trySignIn(request: SignInRequest, replacing?: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const generation = this.generation
    this.teardown()
    let url: string
    try {
      url = normalizeBaseUrl(request.url)
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
    const cleaned = cleanHeaders(request.headers)
    if (!cleaned.ok) return { ok: false, error: cleaned.error }
    const insecure = httpsIssue(url, cleaned.headers)
    if (insecure) return { ok: false, error: insecure }
    const certificate = checkClientCertificate(request.certificate)
    if (request.certificate && !certificate) return { ok: false, error: t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.') }
    if (certificate && !url.startsWith('https://')) return { ok: false, error: t('A client certificate is only presented over HTTPS. Enter an https:// server address first.') }
    const saved: SavedConnection = { url, method: request.method, headers: cleaned.headers, ...(certificate ? { certificate } : {}) }
    let browserAttempt: AbortController | null = null
    let cloudAttempt: object | null = null
    try {
      if (request.method === 'password') {
        const username = request.username?.trim() ?? ''
        if (!username || !request.password) return { ok: false, error: t('Enter your user name and password.') }
        saved.username = username
        saved.password = request.password
        saved.cookies = await passwordLogin(url, username, request.password, this.fetchFor(saved))
      } else if (request.method === 'token') {
        const token = request.token?.trim() ?? ''
        if (!token) return { ok: false, error: t('Paste the dashboard’s session token.') }
        saved.token = token
      } else if (request.method === 'oidc') {
        const target = new URL(url)
        if (target.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
          throw new Error(t('Browser sign-in requires HTTPS, except on this computer.'))
        }
        if (saved.headers) {
          throw new Error(t('Browser sign-in cannot send proxy headers. Make the sign-in page accessible in your browser without those headers.'))
        }
        if (request.cloudAgent) {
          // A Hermes Cloud agent: the portal mints its grant from the Hermes Cloud sign-in, no page of its own.
          if (!this.deps.cloudGrant) throw new Error(t('Hermes Cloud sign-in is unavailable.'))
          cloudAttempt = {}
          this.cloudSignIn = cloudAttempt
          saved.oidc = await this.deps.cloudGrant(request.cloudAgent, url)
          saved.cloudAgent = request.cloudAgent
        } else {
          if (!this.deps.openExternal) throw new Error(t('Browser sign-in is unavailable.'))
          browserAttempt = new AbortController()
          this.browserSignIn?.abort()
          this.browserSignIn = browserAttempt
          saved.oidc = await oidcLogin(url, this.fetchFor(saved), this.deps.openExternal, browserAttempt.signal)
        }
        this.newOidc.add(saved)
      } else if (request.method === 'browser') {
        if (!this.deps.browserSignIn) throw new Error(t('Browser sign-in is unavailable.'))
        browserAttempt = new AbortController()
        this.browserSignIn?.abort()
        this.browserSignIn = browserAttempt
        if (this.signingIn) this.signingIn.browserOrigin = new URL(url).origin
        const fetchImpl = this.fetchFor(saved)
        // The window closes once its cookies open the dashboard: past the proxy, and past Hermes' own sign-in if it has one.
        // Cookies that don't pass yet keep the window open; a read that failed for another reason is tried again.
        saved.cookies = await this.deps.browserSignIn(url, saved.headers, browserAttempt.signal, jar =>
          browserSession(url, jar, fetchImpl).then(session => session.jar, error => {
            if (error instanceof AuthError && error.signedOut) return null
            throw error
          })
        )
      }
    } catch (error) {
      if (this.browserSignIn === browserAttempt) this.browserSignIn = null
      if (cloudAttempt && this.cloudSignIn === cloudAttempt) this.cloudSignIn = null
      if (request.method === 'browser') this.forgetBrowserSession(url, true)
      return { ok: false, error: (error as Error).message }
    }
    if (generation !== this.generation) {
      if (this.browserSignIn === browserAttempt) this.browserSignIn = null
      if (cloudAttempt && this.cloudSignIn === cloudAttempt) this.cloudSignIn = null
      if (saved.oidc) void revokeOidc(url, saved.oidc, this.fetchFor(saved)).catch(() => {})
      if (saved.method === 'browser') this.forgetBrowserSession(url, true)
      return { ok: false, error: t('Cancelled.') }
    }
    // The sign-in this one takes the place of (the same host signed in again, or Edit Connection's).
    if (saved.method === 'browser') this.newBrowser = saved
    const displaced = this.deps.store.get?.(replacing ?? url)
    this.saved = saved
    this.setStatus({ ...this.identity(), phase: 'connecting' })
    const error = await this.dial(generation)
    if (this.browserSignIn === browserAttempt) this.browserSignIn = null
    if (cloudAttempt && this.cloudSignIn === cloudAttempt) this.cloudSignIn = null
    if (this.newBrowser === saved) this.newBrowser = null
    if (generation !== this.generation) {
      if (saved.oidc) void revokeOidc(url, saved.oidc, this.fetchFor(saved)).catch(() => {})
      if (saved.method === 'browser') this.forgetBrowserSession(url, true)
      return { ok: false, error: t('Cancelled.') }
    }
    if (error) {
      if (saved.oidc) void revokeOidc(url, saved.oidc, this.fetchFor(saved)).catch(() => {})
      if (saved.method === 'browser') this.forgetBrowserSession(url, true)
      this.saved = null
      this.teardown()
      this.setStatus({ phase: 'signed-out', hosts: this.hosts() })
      return { ok: false, error }
    }
    if (replacing && this.deps.store.replace) this.deps.store.replace(replacing, saved)
    else this.deps.store.save(saved)
    this.newOidc.delete(saved)
    // The browser sign-in it replaced ends on Hermes too, or its refresh handle would stay good
    // at the identity provider with nothing left here to revoke it with. A host that changed scheme
    // left an address that often no longer answers, so the grant goes at the one it answers on now,
    // where that address can take a revoke at all (`revokeOidc` reaches https or this computer).
    if (displaced?.method === 'oidc' && displaced.oidc && displaced.oidc.refresh_token !== saved.oidc?.refresh_token) {
      const at = differsOnlyByScheme(displaced.url, url) && canRevokeAt(url) ? url : displaced.url
      void revokeOidc(at, displaced.oidc, this.fetchFor(displaced)).catch(() => {})
    }
    // What the sign-in window kept for the sign-in this one replaced goes, unless this one is the window's too, at that address.
    if (displaced?.method === 'browser' && (saved.method !== 'browser' || new URL(displaced.url).origin !== new URL(url).origin)) {
      this.forgetBrowserSession(displaced.url)
    }
    // The host list now holds it, and its name.
    this.setStatus({ ...this.status, hosts: this.hosts(), hostLabel: this.identityOf(saved).hostLabel })
    return { ok: true }
  }

  /**
   * Clears what the sign-in window kept for `url`'s address, unless another saved dashboard signed in through the
   * window at that address still uses it. `keepIfSaved`: a sign-in that didn't finish leaves the saved host's alone.
   */
  private forgetBrowserSession(url: string, keepIfSaved = false): void {
    const origin = new URL(url).origin
    // A late failure must leave a new sign-in window at the same origin alone.
    if (keepIfSaved && this.browserSignIn && this.signingIn?.browserOrigin === origin) return
    const inUse = this.hosts().some(h => h.method === 'browser' && new URL(h.url).origin === origin && (keepIfSaved || h.url !== url))
    if (!inUse) this.deps.forgetBrowser?.(url)
  }

  /** Signs out of the open host; the next saved one, if any, opens. */
  signOut(): void {
    if (this.locked) return
    const previous = this.saved
    if (previous?.method === 'oidc' && previous.oidc) this.forgetOidc(previous)
    // It leaves this computer, and its bots' browsers go with it: their sign-ins would be unreachable (desktop#1202).
    if (previous) this.deps.forgetBrowsers?.(previous.url)
    this.generation++
    this.withdrawAsks()
    this.teardown()
    this.saved = null
    this.openToken = null
    this.deps.store.clear()
    if (previous?.method === 'browser') this.forgetBrowserSession(previous.url)
    const next = this.deps.store.load()
    if (next) this.open(next)
    else this.setStatus({ phase: 'signed-out', hosts: this.hosts() })
  }

  /** Every saved host, without secrets. */
  hosts(): HostSummary[] {
    return this.deps.store.list?.() ?? (this.saved ? [{ url: this.saved.url, method: this.saved.method, username: this.saved.username }] : [])
  }

  /**
   * Opens another saved host in place of this one. `take` hands over that
   * host's socket when it's already open (a kept combined host), so the
   * switch takes it up rather than dialing again.
   */
  switchHost(url: string, take?: (url: string) => HandedSocket | null): boolean {
    if (this.locked) return false
    if (this.saved?.url === url) return true
    if (!this.deps.store.activate?.(url)) return false
    const next = this.deps.store.load()
    if (!next) return false
    const handed = take?.(next.url) ?? null
    if (handed && handed.url === next.url) this.adopt(next, handed)
    else {
      handed?.client.close()
      this.open(next)
    }
    return true
  }

  /**
   * Gives up this connection's open socket, its waiting requests and what
   * the socket said of itself, for another Connection to take up; this one
   * is left closed. Null unless the socket is open.
   */
  handOver(): HandedSocket | null {
    const { client, saved } = this
    if (this.status.phase !== 'open' || !client || !saved) return null
    const handed: HandedSocket = { url: saved.url, client, openToken: this.openToken, sessionAuthority: this.status.sessionAuthority, readied: this.readied.has(client), pending: [...this.pending.values()], profiles: this.profilesHost === saved.url ? [...this.profiles] : [], botTitles: this.botTitlesHost === saved.url ? [...this.botTitles] : [], resumed: [...(this.resumedOn.get(client) ?? [])], answered: [...(this.answering.get(client) ?? [])], cursors: this.cursors.groups(saved.url) }
    this.unbindClient()
    this.client = null
    this.pending.clear()
    this.close()
    return handed
  }

  /**
   * Until `client`'s gateway.ready, up to READY_WAIT_MS: a Hermes too old to
   * send one is waited for once, then taken as it is.
   */
  private async ready(client: JsonRpcGatewayClient | null): Promise<void> {
    if (!client || this.readied.has(client)) return
    await new Promise<void>(resolve => {
      const done = () => {
        this.clearTimer(timer)
        this.readyWaiters = this.readyWaiters.filter(w => w.go !== done)
        resolve()
      }
      const timer = this.setTimer(done, READY_WAIT_MS)
      this.readyWaiters.push({ client, go: done })
    })
    this.readied.add(client)
  }

  /** Takes up a socket another Connection handed over; dials afresh if it closed meanwhile. */
  private adopt(saved: SavedConnection, handed: HandedSocket): void {
    const generation = ++this.generation
    this.teardown()
    this.saved = saved
    this.openToken = handed.openToken
    this.attempt = 0
    for (const each of handed.pending) this.pending.set(each.entry.id, each)
    for (const [session, profile] of handed.profiles ?? []) this.noteProfile(session, profile)
    this.botTitles = new Map(handed.botTitles ?? [])
    this.botTitlesHost = handed.url
    if (handed.resumed.length) this.resumedOn.set(handed.client, new Set(handed.resumed))
    if (handed.answered.length) this.answering.set(handed.client, new Set(handed.answered))
    for (const [sessions, cursor] of handed.cursors) this.cursors.note(handed.url, sessions, cursor)
    // Later declarations (a bot ticked, Hermes asking again) read the bot list for this connection now.
    if (handed.client instanceof DeviceGatewayClient) handed.client.declare = this.declaration(saved.url, () => handed.client)
    // A list that hadn't come in when the socket was handed over is read now, not at the next dial.
    if (!this.botTitles.size) void this.profileNames(handed.client, saved.url).catch(() => undefined)
    // Not sent: the client's state, read as soon as it's attached, says open.
    this.status = { phase: 'connecting', ...this.identityOf(saved), sessionAuthority: handed.sessionAuthority }
    // its gateway.ready came to the Connection that handed it over (or was waited for there)
    if (handed.readied) this.readied.add(handed.client)
    this.client = handed.client
    this.attach(handed.client, generation)
    if (this.status.phase !== 'open') {
      this.unbindClient()
      this.client = null
      this.pending.clear()
      handed.client.close()
      this.open(saved)
      return
    }
    if (this.pending.size) this.deps.onRequests?.(this.requests())
  }

  /** Forgets a saved host; the open one signs out (and the next opens). */
  removeHost(url: string): void {
    if (this.locked) return
    // The open one goes through signOut, which takes its bots' browsers with it; another's go now.
    if (this.saved?.url === url) return this.signOut()
    this.deps.forgetBrowsers?.(url)
    const removed = this.deps.store.get?.(url)
    if (removed?.method === 'oidc' && removed.oidc) this.forgetOidc(removed)
    this.deps.store.remove?.(url)
    if (removed?.method === 'browser') this.forgetBrowserSession(url)
    this.setStatus({ ...this.identity(), phase: this.status.phase, error: this.status.error, retryInSeconds: this.status.retryInSeconds })
  }

  private open(saved: SavedConnection): void {
    const generation = ++this.generation
    this.teardown()
    this.retryPendingSignOuts(saved.url)
    this.saved = saved
    this.openToken = null
    this.attempt = 0
    this.setStatus({ phase: 'connecting', ...this.identityOf(saved) })
    void this.dial(generation)
  }

  /** Lets this connection go: no socket, no retry, nothing saved. */
  close(): void {
    this.generation++
    this.withdrawAsks()
    this.teardown()
    this.saved = null
    this.openToken = null
  }

  /** The saved hosts changed (one combined): the window hears the new list. */
  hostsChanged(): void {
    // A rename or its Hermes' name changes the open host's label too.
    const label = this.saved && this.status.url === this.saved.url ? { hostLabel: this.identityOf(this.saved).hostLabel } : {}
    this.setStatus({ ...this.status, ...label, hosts: this.hosts() })
  }

  /** Dials now instead of waiting for the next retry. */
  reconnectNow(): void {
    if (!this.saved || this.status.phase === 'open' || this.status.phase === 'connecting') return
    this.attempt = 0
    const generation = ++this.generation
    this.teardown()
    this.setStatus({ ...this.identity(), phase: 'connecting' })
    void this.dial(generation)
  }

  async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    // Never sent: a caller can tell it from a request that may have reached Hermes.
    if (!this.client || this.status.phase !== 'open') throw Object.assign(new Error(t('Not connected to Hermes.')), { data: { reason: 'not_connected' } })
    // A card that arrives while the snapshot is on its way is newer than the snapshot: it stays until the next one.
    const askedAt = Date.now()
    // Sent before gateway.ready, it isn't known yet whether the gateway wants a submission_id: wait for it, briefly.
    const asked = this.client
    if (method === 'prompt.submit') await this.ready(asked)
    // a socket replaced meanwhile (another host, a sign-out): never sent on the new one
    if (!this.client || this.client !== asked || this.status.phase !== 'open') throw Object.assign(new Error(t('Not connected to Hermes.')), { data: { reason: 'not_connected' } })
    const sent = withSubmissionId(method, params, this.status.sessionAuthority === true)
    const client = this.client
    const authority = this.status.sessionAuthority === true
    const replayed = method === 'session.resume' && authority && this.sendReconnectReplay(client, sent)
    let result: T
    try {
      result = await client.request<T>(method, sent, rpcTimeoutMs(method, sent))
    } catch (error) {
      // A resume that didn't land: its chat isn't held, and the next resume may replay again. One that raced
      // this one and landed holds it still.
      const sessionId = sent.session_id as string
      if (replayed && this.heldByReplay.get(client)?.delete(sessionId)) this.resumedOn.get(client)?.delete(sessionId)
      throw error
    }
    if (method === 'session.resume') this.noteResumed(client, sent, result, authority)
    this.noteChat(method, sent, result, askedAt)
    return result
  }

  /**
   * Hermes' live reconnect, as the phone sends it (hermes-conduit's map entry Reconnecting to Hermes): a chat
   * this socket hasn't resumed yet, with a cursor an earlier socket kept, gets `session.events.since` from that
   * cursor just ahead of its resume. Hermes then reopens it as the same viewer coming back, skipping the settings
   * re-read and reusing the tool inventory, which a plain resume after 30 s away rebuilt. Hermes answers a socket's
   * session requests one at a time in order, so the frame isn't waited for; its answer is dropped, as a plain
   * reconnect drops the events between sockets (the chat's rows are read again), and a refusal leaves a plain open.
   */
  private sendReconnectReplay(client: JsonRpcGatewayClient, params: Record<string, unknown>): boolean {
    const sessionId = params.session_id
    if (typeof sessionId !== 'string' || !sessionId || this.resumedOn.get(client)?.has(sessionId)) return false
    const cursor = this.cursors.cursor(this.saved?.url ?? '', sessionId)
    if (!cursor) return false
    // Held from the send, so a second resume racing this one sends no second replay.
    this.holdResumed(client, [sessionId])
    let byReplay = this.heldByReplay.get(client)
    if (!byReplay) this.heldByReplay.set(client, (byReplay = new Set()))
    byReplay.add(sessionId)
    const profile = typeof params.profile === 'string' && params.profile ? { profile: params.profile } : {}
    const dashboard = this.saved?.url ?? ''
    // A cursor Hermes can't replay (refused, or a snapshot asked for) goes, so the next resume doesn't ask again;
    // a timeout or a dropped socket keeps it.
    void client
      .request<{ snapshot_required?: unknown }>('session.events.since', { session_id: sessionId, last_seen: cursor.sequence, replay_epoch: cursor.epoch, ...profile }, REPLAY_TIMEOUT_MS)
      .then(
        result => {
          if (result?.snapshot_required === true) this.cursors.forget(dashboard, sessionId)
        },
        error => {
          if (error instanceof JsonRpcGatewayError) this.cursors.forget(dashboard, sessionId)
        }
      )
    return true
  }

  /** The chats `client`'s socket holds, newest kept. */
  private holdResumed(client: JsonRpcGatewayClient, ids: string[]): void {
    let held = this.resumedOn.get(client)
    if (!held) this.resumedOn.set(client, (held = new Set()))
    for (const id of ids) {
      held.delete(id)
      held.add(id)
    }
    for (const oldest of held) {
      if (held.size <= ANSWERED_ON_SOCKET) break
      held.delete(oldest)
    }
  }

  /** A resume's answer: its cursor under every id it answered for, and the chat held by this socket. */
  private noteResumed(client: JsonRpcGatewayClient, params: Record<string, unknown>, result: unknown, authority: boolean): void {
    const row = result && typeof result === 'object' && !Array.isArray(result) ? (result as Record<string, unknown>) : null
    const ids = [params.session_id, row?.session_id, row?.stored_session_id].filter((id): id is string => typeof id === 'string' && id !== '')
    this.holdResumed(client, ids)
    for (const id of ids) this.heldByReplay.get(client)?.delete(id)
    if (!authority || !row) return
    const epoch = row.replay_epoch
    const sequence = row.last_sequence
    if (typeof epoch !== 'string' || !epoch || typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 0) return
    this.cursors.note(this.saved?.url ?? '', ids, { epoch, sequence })
  }

  /**
   * A dashboard REST call (`/api/...`) with this sign-in's credential. A
   * password sign-in whose session ran out signs in again once.
   */
  async http<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000, signal?: AbortSignal): Promise<T> {
    const saved = this.saved
    const generation = this.generation
    const host = saved?.url ?? ''
    const plugin = this.pluginOff.ask(host, path, method === 'GET' || method === 'HEAD' || dashboardRead(method, path, body))
    if (!plugin) throw Object.assign(new Error(PLUGIN_OFF), { code: 404 })
    const deadline = requestSignal(signal, timeoutMs)
    // Only the original API fetch and its successful body can earn a retry.
    // Never restart a 401 exchange, token probe, redirect hop or native renewal.
    const current = () => this.saved === saved && generation === this.generation
    let sends = 0
    let eligible = false
    let dispatch: Fetch | undefined
    if (saved && saved.method !== 'oidc' && dashboardRead(method, path, body)) {
      dispatch = async (input, init) => {
        deadline.throwIfAborted()
        if (!current()) throw new DOMException('Connection changed', 'AbortError')
        eligible = ++sends === 1
        const answer = await this.fetchFor(saved)(input, init)
        eligible = false
        return answer
      }
    }
    const once = async () => {
      const response = await this.request(method, path, body, deadline, 'application/json', undefined, dispatch)
      eligible = sends === 1 && response.ok
      return { response, text: await response.text() }
    }
    const { response, text } = await once().catch(async error => {
      if (!eligible || !current() || !droppedTransport(error)) throw error
      // Keep the original deadline and surface its reason, not the timer's AbortError.
      try {
        await delay(350, undefined, { signal: deadline })
      } finally {
        deadline.throwIfAborted()
      }
      if (!current()) throw error
      return once()
    })
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = text
    }
    if (!response.ok) {
      const detail = (parsed as { detail?: unknown } | null)?.detail
      if (response.status === 404 && detail === PLUGIN_OFF) plugin.off()
      throw Object.assign(new Error(httpErrorText(detail, response.status)), { code: response.status })
    }
    plugin.on()
    this.pluginOff.heard(host, path, body, parsed)
    return parsed as T
  }

  /**
   * A dashboard file's bytes (`/api/fs/download`), as a response to stream to
   * disk: a file too large for a data URL saves this way, as on the phone (#569).
   * Throws Hermes' refusal as `http` does. `range` (`bytes=0-1`) asks for a
   * stretch of it, so a player streams it (a 206), where Hermes answers ranges; a 416 to it is returned, not thrown.
   */
  async download(path: string, signal?: AbortSignal, range?: string): Promise<Response> {
    if (!isDownloadPath(path)) throw new Error('Only dashboard file paths can be downloaded.')
    const response = await this.request('GET', path, undefined, signal, '*/*', range ? { headers: { Range: range } } : undefined)
    // a stretch past a file that shrank is the player's to hear as a 416, with the file's size
    if (range && response.status === 416) return response
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let detail: unknown
      try {
        detail = (JSON.parse(text) as { detail?: unknown } | null)?.detail
      } catch {
        detail = undefined
      }
      // `page`: the dashboard's own page said it has no such route (an older Hermes), not Hermes' refusal.
      const page = isMissingRoutePage(response.status, response.headers.get('content-type'))
      throw Object.assign(new Error(httpErrorText(detail, response.status)), { code: response.status, page })
    }
    return response
  }

  /**
   * A CollaborativeIA Studio file for a bot's fetch, sent to the plugin's
   * /studio/blob route as the request's body, or a film's small copy for the
   * phone (PUT /studio/films/<film>/preview). Throws Hermes' refusal as
   * `http` does.
   */
  async upload(path: string, bytes: Uint8Array<ArrayBuffer>, timeoutMs = 600_000): Promise<unknown> {
    const preview = STUDIO_PREVIEW_PATH.test(path)
    if (!preview && !STUDIO_HOST_UPLOAD_PATH.test(path) && !STUDIO_MOVE_UPLOAD_PATH.test(path) && !path.startsWith('/api/plugins/conduit_push/studio/blob?')) throw new Error('Only Studio files can be uploaded.')
    const response = await this.request(preview ? 'PUT' : 'POST', path, undefined, requestSignal(undefined, timeoutMs), 'application/json', { headers: {}, body: bytes })
    const text = await response.text()
    let parsed: unknown = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = text
    }
    if (!response.ok) throw Object.assign(new Error(httpErrorText((parsed as { detail?: unknown } | null)?.detail, response.status)), { code: response.status })
    return parsed
  }

  /**
   * A file a bot publishes to CollaborativeIA Studio, from the plugin's /studio/blob route, or one the person sent from the
   * phone for a film (/studio/films/<film>/upload/<entry>), as a response to stream to disk.
   * Bounded like the bot's own wait for the call (ten minutes), so a plugin that never answers can't hold it.
   * `range` asks a host film's file for a stretch of it, so the Studio window's player streams it.
   */
  async studioFile(path: string, signal?: AbortSignal, timeoutMs = 600_000, range?: string): Promise<Response> {
    if (!path.startsWith('/api/plugins/conduit_push/studio/blob?') && !STUDIO_PHONE_FILE_PATH.test(path) && !STUDIO_HOST_FILE_PATH.test(path) && !STUDIO_MOVE_FILE_PATH.test(path)) throw new Error('Only Studio files can be downloaded.')
    const response = await this.request('GET', path, undefined, requestSignal(signal, timeoutMs), '*/*', range ? { headers: { Range: range } } : undefined)
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let detail: unknown
      try {
        detail = (JSON.parse(text) as { detail?: unknown } | null)?.detail
      } catch {
        detail = undefined
      }
      throw Object.assign(new Error(httpErrorText(detail, response.status)), { code: response.status })
    }
    return response
  }

  /** Whether the gateway's socket is open now, so a call can go. */
  isOpen(): boolean {
    return this.status.phase === 'open'
  }

  /**
   * A page's request to a dev server on the host (the workbench's Browser
   * tabs, issue 451), wrapped for the plugin's /workspace/preview route: the
   * page's own headers ride in one header of their own, so they never mix
   * with this sign-in's, and the answer comes back wrapped the same way.
   */
  async pageRequest(path: string, method: string, headers: Record<string, string>, body: Uint8Array<ArrayBuffer> | undefined, signal?: AbortSignal): Promise<Response> {
    if (!path.startsWith(`/api/plugins/conduit_push/workspace/preview/`)) throw new Error('Only host page paths can be asked for.')
    return this.request(method, path, undefined, signal, '*/*', { headers, body })
  }

  /** Never let an auth retry or redirect replay a stale memory-bearing POST.
   * Only pinned voice endpoints receive a body callback from main. */
  private async voicePost(saved: SavedConnection, path: string, headers: Record<string, string>, signal: AbortSignal | undefined, prepare: unknown): Promise<Response> {
    if (typeof prepare !== 'function' || !signal) throw new Error('Invalid voice request.')
    const send = async (fetchImpl: Fetch, url: string, init: RequestInit) => {
      if (init.method !== 'POST') return fetchImpl(url, init)
      const payload = await prepare(signal)
      signal.throwIfAborted()
      if (!payload || this.saved !== saved) throw new Error('Voice request no longer available.')
      return fetchImpl(url, { ...init, body: JSON.stringify(payload) })
    }
    const fetchImpl = this.fetchFor(saved)
    const url = endpoint(saved.url, path)
    const init: RequestInit = { method: 'POST', headers, signal, redirect: 'manual' }
    if (saved.method === 'oidc') return send(fetchImpl, url, init)
    const browser = saved.method === 'browser'
    // Use one jar across hops. A proxy's Set-Cookie must not replace the
    // password session, nor should a deleted cookie survive in headers.
    const cookies = browser || saved.method === 'password' ? saved.cookies ?? {} : {}
    const { response, jar } = await fetchKeepingCookies(fetchImpl, url, init, cookies, { stopAtSignIn: true, send })
    if (browser) this.keepCookies(saved, jar)
    return response
  }

  /** One dashboard request with this sign-in's credential; a password sign-in whose session ran out signs in again once. */
  private async request(method: string, path: string, body: unknown, signal: AbortSignal | undefined, accept = 'application/json', raw?: RawRequest, dispatch?: Fetch): Promise<Response> {
    const saved = this.saved
    if (!saved) throw new Error(t('Not signed in.'))
    if (!path.startsWith('/api/')) throw new Error('Only dashboard API paths can be called.')
    if (saved.method === 'browser') return this.browserRequest(saved, method, path, body, signal, accept, raw, dispatch)
    const send = async (): Promise<Response> => {
      const headers: Record<string, string> = { Accept: accept, ...CONDUIT_HEADERS, ...raw?.headers }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      if (raw?.body) headers['Content-Type'] = 'application/octet-stream'
      const cookies = saved.cookies
      if (saved.method === 'oidc') headers.Authorization = `Bearer ${await this.oidcAccess(saved)}`
      if (saved.method === 'token' && saved.token) headers[SESSION_TOKEN_HEADER] = saved.token
      if (saved.method === 'open') {
        this.openToken ??= await readOpenSessionToken(saved.url, this.fetchFor(saved))
        headers[SESSION_TOKEN_HEADER] = this.openToken
      }
      if (typeof body === 'function') return this.voicePost(saved, path, headers, signal, body)
      const fetchImpl = dispatch ?? this.fetchFor(saved)
      const url = endpoint(saved.url, path)
      const init: RequestInit = { method, headers, body: raw?.body ?? (body === undefined ? undefined : JSON.stringify(body)), signal }
      // Redirects are followed on the dashboard's own origin only: fetch would take the session token and a proxy's
      // headers along to wherever one points (it drops only Authorization and cookies). A native sign-in's never are.
      const response = saved.method === 'oidc'
        ? await fetchImpl(url, { ...init, redirect: 'manual' })
        : (await fetchKeepingCookies(fetchImpl, url, init, (saved.method === 'password' && cookies) || {}, { send: (impl, at, hop) => impl(at, hop) })).response
      // Hermes rotates an expired session on an ordinary success, including a retry.
      // Don't adopt a redirect target's cookies or roll back a concurrent renewal.
      if (saved.method === 'password' && response.ok && response.headers.has('set-cookie') &&
          this.saved === saved && saved.cookies === cookies &&
          (!response.url || new URL(response.url).origin === new URL(saved.url).origin)) {
        this.keepCookies(saved, absorbCookies(cookies ?? {}, response))
      }
      return response
    }
    const sentWith = saved.cookies
    let response = await send()
    if (response.status === 401 && saved.method === 'password' && saved.username && saved.password && this.saved === saved) {
      await this.renewPassword(saved, sentWith)
      // Signing out or switching host while the sign-in was out: the old host is no longer ours to call.
      if (this.saved === saved) response = await send()
    } else if (response.status === 401 && saved.method === 'oidc' && (method === 'GET' || method === 'HEAD')) {
      await this.oidcAccess(saved, true)
      response = await send()
    } else if (response.status === 401 && saved.method === 'open') {
      this.openToken = null
      response = await send()
    }
    return response
  }

  /**
   * One dashboard request with a sign-in window's cookies. Redirects are followed on the dashboard's own origin
   * only, never to a sign-in page, and a cookie the proxy renews on the way is kept. A redirect to sign in, or a
   * 401, is checked against the dashboard's status once: cookies that no longer pass end the connection asking to
   * sign in again, as they can't be renewed from here; an ungated Hermes' new session token sends the request again.
   */
  private async browserRequest(saved: SavedConnection, method: string, path: string, body: unknown, signal: AbortSignal | undefined, accept: string, raw?: RawRequest, dispatch?: Fetch): Promise<Response> {
    // A failed sign-in stays failed for this host: don't repeat the whole status/page/token check for each queued request.
    if (this.saved === saved && this.status.phase === 'failed' && this.status.url === saved.url) {
      return new Response(JSON.stringify({ detail: this.status.error ?? t('Not signed in.') }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    }
    const send = async (): Promise<Response> => {
      const headers: Record<string, string> = { Accept: accept, ...CONDUIT_HEADERS, ...raw?.headers }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      if (raw?.body) headers['Content-Type'] = 'application/octet-stream'
      if (this.saved === saved && this.openToken) headers[SESSION_TOKEN_HEADER] = this.openToken
      if (typeof body === 'function') return this.voicePost(saved, path, headers, signal, body)
      const { response, jar } = await fetchKeepingCookies(
        dispatch ?? this.fetchFor(saved),
        endpoint(saved.url, path),
        { method, headers, body: raw?.body ?? (body === undefined ? undefined : JSON.stringify(body)), signal },
        saved.cookies ?? {},
        { stopAtSignIn: true, send: (fetchImpl, url, init) => fetchImpl(url, init) }
      )
      this.keepCookies(saved, jar)
      return response
    }
    const response = await send()
    if (!browserSignedOut(response) || this.saved !== saved) return response
    const token = this.openToken
    // True: the cookies pass. Otherwise why this computer is signed out.
    const check: Promise<true | string> = this.browserCheck ??= browserSession(saved.url, saved.cookies ?? {}, this.fetchFor(saved))
      .then(session => {
        this.keepCookies(saved, session.jar)
        if (this.saved === saved) this.openToken = session.token ?? null
        return true as const
      }, error => {
        // The loopback Webapp's token file is gone, or its probe failed: say so, rather than retrying it on every route.
        if (error instanceof WebappTokenMissing || error instanceof WebappProbeFailed) return error.message
        return error instanceof AuthError && error.signedOut ? t('Hermes signed this computer out. Sign in again.') : true
      })
      .finally(() => {
        if (this.browserCheck === check) this.browserCheck = null
      })
    const checked = await check
    if (checked !== true) {
      if (this.saved === saved && this.status.phase !== 'failed') {
        this.teardown()
        this.setStatus({ ...this.identity(), phase: 'failed', error: checked })
      }
      return response
    }
    // The cookies pass: the refusal was this route's own, unless an ungated Hermes started again with a new token.
    return this.saved === saved && this.openToken && this.openToken !== token ? send() : response
  }

  /**
   * A plugin's socket (`/api/plugins/...`, Grok Live's relay) with this
   * sign-in's credential: a fresh ticket for a password sign-in, as the
   * dashboard's own sockets take it.
   */
  async openSocket(path: string, query: Record<string, string> = {}): Promise<WebSocketLike> {
    const saved = this.saved
    if (!saved) throw new Error(t('Not signed in.'))
    // Plugin routes, a bot's screen stream (Hermes' Bot Screen), live dictation and streamed speech, which a single-use ticket admits.
    if (!path.startsWith('/api/plugins/') && path !== DISPLAY_SOCKET_PATH && path !== TRANSCRIBE_SOCKET_PATH && path !== SPEAK_STREAM_SOCKET_PATH) throw new Error('Only plugin sockets can be opened.')
    const url = new URL(await this.socketUrl(saved, path))
    for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
    const headers: Record<string, string> = { ...CONDUIT_HEADERS }
    if ((saved.method === 'password' || saved.method === 'browser') && saved.cookies) headers.Cookie = cookieHeader(saved.cookies)
    if (saved.method === 'oidc') headers.Authorization = `Bearer ${await this.oidcAccess(saved)}`
    return this.deps.createSocket(url.toString(), withProxyHeaders(headers, url.toString(), saved.url, saved.headers), certificateSocketOptions(url.toString(), saved.url, saved.certificate))
  }

  /** A saved host's client certificate, for Connection Setup's check before it signs in again. */
  savedCertificate(url: string): ClientCertificate | undefined {
    return (this.deps.store.get?.(url) ?? (this.saved?.url === url ? this.saved : null))?.certificate
  }

  /** The client certificate options a socket to `url` presents: the open host's, when `url` is on its host. */
  socketCertificate(url: string): SecureContextOptions {
    return this.saved ? certificateSocketOptions(url, this.saved.url, this.saved.certificate) : {}
  }

  private identity(): ConnectionStatus {
    const saved = this.saved
    if (!saved) return { phase: 'signed-out', hosts: this.hosts() }
    return { phase: this.status.phase, ...this.identityOf(saved), sessionAuthority: this.status.sessionAuthority }
  }

  /** Each bot's display name on the dashboard now open, by profile, from its last profiles.list (the ask and the bar name it). */
  private botTitles = new Map<string, string>()
  /** The dashboard botTitles came from: another host's names never name this one's bots. */
  private botTitlesHost = ''

  /** What `client` declares for Run on this computer, reading the dashboard's bots into this connection. */
  private declaration(url: string, client: () => JsonRpcGatewayClient): () => Promise<UserDeviceDeclaration | null> {
    return () => (this.deps.userDevice ? this.deps.userDevice(url, () => this.profileNames(client(), url)) : Promise.resolve(null))
  }

  /** A dashboard's bots, by profile name, for the declaration's Off list; their display names are kept for the ask. */
  private async profileNames(client: JsonRpcGatewayClient, url: string): Promise<string[]> {
    const body = await client.request<{ profiles?: unknown } | null>('profiles.list', {}, 10_000)
    const list: unknown[] = Array.isArray(body?.profiles) ? body.profiles : []
    const rows = list.flatMap(row => {
      const { name, display_name: title } = (row && typeof row === 'object' ? row : {}) as { name?: unknown; display_name?: unknown }
      return typeof name === 'string' && name ? [{ name, title: typeof title === 'string' ? title.trim() : '' }] : []
    })
    this.botTitles = new Map(rows.filter(row => row.title).map(row => [row.name, row.title.slice(0, 80)]))
    this.botTitlesHost = url
    return rows.map(row => row.name)
  }

  private identityOf(saved: SavedConnection): Omit<ConnectionStatus, 'phase'> {
    const hosts = this.hosts()
    const here = new URL(saved.url)
    // The port too when another saved host shares the name.
    const shared = hosts.some(h => h.url !== saved.url && new URL(h.url).hostname === here.hostname)
    // The host list's name, as Settings and the menus show it (shared/hostNames.ts).
    const listed = hosts.find(h => h.url === saved.url)?.name
    const hostLabel = listed || (shared ? here.host : here.hostname)
    return { url: saved.url, hostLabel, username: saved.username, method: saved.method, hosts }
  }

  /** Opens one socket. Returns an error message when it couldn't, after scheduling a retry. */
  private async dial(generation: number): Promise<string | null> {
    const saved = this.saved
    if (!saved) return t('Not signed in.')
    let wsUrl: string
    try {
      wsUrl = await this.socketUrl(saved)
    } catch (error) {
      if (generation !== this.generation) return 'Cancelled.'
      return this.failed(generation, error)
    }
    if (generation !== this.generation) return 'Cancelled.'

    const headers: Record<string, string> = { ...CONDUIT_HEADERS }
    // A sign-in window's cookies pass its proxy on the socket's handshake too.
    if ((saved.method === 'password' || saved.method === 'browser') && saved.cookies) headers.Cookie = cookieHeader(saved.cookies)
    if (saved.method === 'oidc') {
      try {
        headers.Authorization = `Bearer ${await this.oidcAccess(saved)}`
      } catch (error) {
        if (generation !== this.generation) return t('Cancelled.')
        return this.failed(generation, error)
      }
      // Cancelled or replaced while the token was read: no socket is made for it.
      if (generation !== this.generation) return 'Cancelled.'
    }
    const client: JsonRpcGatewayClient = new DeviceGatewayClient({
      socketFactory: url => {
        const socket = this.deps.createSocket(url, withProxyHeaders(headers, url, saved.url, saved.headers),
          certificateSocketOptions(url, saved.url, saved.certificate))
        // On timeout the gateway client removes its error listener before closing. Node's ws
        // emits the handshake abort on the next tick and throws without a listener (#2668).
        // Keep one through the handshake only. The client still handles normal dial errors.
        const handshakeDone = () => {
          socket.removeEventListener('error', handshakeDone)
          socket.removeEventListener('open', handshakeDone)
          socket.removeEventListener('close', handshakeDone)
        }
        socket.addEventListener('error', handshakeDone)
        socket.addEventListener('open', handshakeDone)
        socket.addEventListener('close', handshakeDone)
        return socket
      },
      requestIdPrefix: 'c',
      // Hermes 1.0's client probes a socket that has gone quiet under a waiting request, and closes it
      // on the first unanswered probe unless work is in flight. This process can't see which chats are
      // mid-turn (the renderer holds that), and a busy Hermes can miss one probe, so every probe gets
      // the second try: a dead socket is found about 8 s later, and a running turn isn't cut off.
      workingSessionCount: () => 1
    }, this.declaration(saved.url, () => client), this.deps.appVersion)
    this.client = client
    this.attach(client, generation)
    // A dial that was cancelled or replaced while it connected leaves no open socket behind.
    const abandon = (): string => {
      if (this.client === client) {
        this.unbindClient()
        this.client = null
      }
      client.close()
      return 'Cancelled.'
    }
    try {
      await client.connect(wsUrl)
      if (generation !== this.generation) return abandon()
      return null
    } catch (error) {
      if (generation !== this.generation) return abandon()
      return this.failed(generation, error)
    }
  }

  /** Run on this computer's setting changed: this socket tells its Hermes again (nothing off a Hermes without the bridge). */
  redeclareDevice(): void {
    this.client?.redeclareDevice()
  }

  /** What this connection hears from its client, until it's torn down or handed on. */
  private attach(client: JsonRpcGatewayClient, generation: number): void {
    this.unbindClient()
    const unbind: (() => void)[] = []
    this.unbind = unbind
    unbind.push(client.onAny(event => {
      if (this.client !== client) return
      if (event.type === 'gateway.ready') {
        const ready = event.payload as { session_authority?: boolean | null } | undefined
        this.setStatus({ ...this.status, sessionAuthority: ready?.session_authority === true })
        this.readied.add(client)
        const waiting = this.readyWaiters
        this.readyWaiters = waiting.filter(w => w.client !== client)
        for (const w of waiting) if (w.client === client) w.go()
      }
      if (event.type === 'request.cancel') {
        // Answered on another client, timed out, or the turn stopped.
        const id = (event.payload as { id?: unknown } | undefined)?.id
        if (typeof id === 'string') {
          this.dropRequest(id)
          if (this.saved) this.deps.deviceCancel?.(this.saved.url, id)
        }
      }
      if (this.status.sessionAuthority === false && event.session_id && (event.type === 'tool.complete' || event.type === 'message.complete')) {
        this.recheckRequests(client, event.session_id, event.seq)
      }
      // The session authority's approvals and questions: events to every viewer of the chat, no server request.
      if (event.type === 'approval.request' || event.type === 'clarify.request') {
        if (this.notePrompt(event.session_id, event.payload, event.type === 'approval.request' ? 'approval' : 'clarify')) this.deps.onRequests?.(this.requests())
      }
      if (event.type === 'approval.settled' || event.type === 'clarify.settled') {
        const id = (event.payload as { prompt_id?: unknown } | undefined)?.prompt_id
        if (typeof id === 'string' && this.pending.get(id)?.prompt) this.dropRequest(id)
      }
      if (this.status.sessionAuthority && event.session_id && typeof event.seq === 'number') this.cursors.advance(this.saved?.url ?? '', event.session_id, event.seq)
      // Not a turn's end, whatever listens for one: the queue's own rows come with `session.info`.
      if (withdrawnFromQueue(event)) {
        const withdrawn = withdrawnMessage(event)
        if (withdrawn) this.deps.onEvent({ ...withdrawn, session_id: event.session_id, seq: event.seq, replayed: event.replayed })
        return
      }
      const admission = (event as { admission_id?: unknown }).admission_id
      this.deps.onEvent({
        type: event.type,
        session_id: event.session_id,
        payload: event.payload,
        seq: event.seq,
        replayed: event.replayed,
        ...(typeof admission === 'string' && admission ? { admission_id: admission } : {})
      })
    }))
    // Approvals and questions wait in Needs you. Anything else (the TUI's
    // own prompts) is left to the clients that show it: a backend that
    // counts declines hears that no window here does.
    unbind.push(client.onRequest(request => {
      if (this.client !== client) return true
      let answering = this.answering.get(client)
      if (!answering) this.answering.set(client, (answering = new Set()))
      // Already taken on this socket: the first delivery answers it.
      if (answering.has(request.id)) return true
      const once = (): void => {
        answering.add(request.id)
        for (const oldest of answering) {
          if (answering.size <= ANSWERED_ON_SOCKET) break
          answering.delete(oldest)
        }
      }
      // Run on this computer: the authority answers, with the error codes Hermes reads.
      const url = this.saved?.url ?? ''
      const listed = this.hosts().find(h => h.url === url)
      const device = this.deps.deviceRequest?.(url, listed ? hostDisplayName(listed) : hermesLabel(url), request.method, request.params, request.id, profile => (this.botTitlesHost === url ? this.botTitles.get(profile) : undefined) ?? profile)
      if (device) {
        once()
        void device.then(
          answer => (answer.ok ? request.respond(answer.result as Record<string, unknown>) : request.fail(answer.code, answer.message)),
          () => request.fail(-32603, 'CollaborativeIA desktop couldn’t answer this request')
        )
        return true
      }
      if (!ANSWERED_REQUEST_METHODS.includes(request.method as AnsweredRequestMethod)) {
        // The shared browser's reads and actions, for a chat a window here shows.
        const windowAnswer = this.deps.windowRequest?.(request.method, request.params, request.id)
        if (windowAnswer) {
          once()
          void windowAnswer.then(
            result => request.respond(result),
            () => request.fail(-32603, 'CollaborativeIA desktop couldn’t answer this request')
          )
          return true
        }
        request.decline?.('CollaborativeIA desktop doesn’t answer this kind of request')
        return true
      }
      const { session_id: sessionId, ...params } = request.params
      this.pending.set(request.id, {
        request,
        entry: {
          id: request.id,
          method: request.method as AnsweredRequestMethod,
          sessionId: typeof sessionId === 'string' ? sessionId : '',
          params,
          receivedAt: this.pending.get(request.id)?.entry.receivedAt ?? Date.now()
        }
      })
      this.deps.onRequests?.(this.requests())
      return true
    }))
    unbind.push(client.onState(state => {
      if (this.client !== client) return
      if (state === 'open') {
        this.openedAt = Date.now()
        this.pluginOff.reconnected()
        this.setStatus({ ...this.identity(), phase: 'open', sessionAuthority: this.status.sessionAuthority })
        void this.readHermesName()
        // A reconnect is the other point where Hermes can be reached again.
        if (this.saved) this.retryPendingSignOuts(this.saved.url)
      } else if ((state === 'closed' || state === 'error') && this.saved) {
        this.deps.deviceClosed?.(this.saved.url)
      }
      if ((state === 'closed' || state === 'error') && this.status.phase === 'open') {
        if (isStableOpen(this.openedAt)) this.attempt = 0
        this.openedAt = null
        this.scheduleRetry(generation, t('The connection to Hermes dropped.'))
      }
    }))
  }

  /** The plugin's name for this Hermes (capabilities' `name`), for a host whose address names nothing. Quiet on failure. */
  private async readHermesName(): Promise<void> {
    const url = this.saved?.url
    // A DNS name already says which Hermes it is: its Hermes' name is never shown.
    if (!url || !this.deps.onHermesName || !addressNamesNothing(url)) return
    try {
      const body = await this.http<Record<string, unknown> | null>('GET', PLUGIN_CAPABILITIES_PATH, undefined, 8_000)
      if (this.saved?.url !== url || body?.ok !== true) return
      // No name (a plugin older than 0.188, or one with none to give): the name learned before stays.
      if (typeof body.name === 'string') this.deps.onHermesName(url, body.name)
    } catch {
      // No plugin, or it didn't answer: the name stays as it was.
    }
  }

  private unbindClient(): void {
    const unbind = this.unbind
    this.unbind = []
    for (const off of unbind) off()
  }

  private failed(generation: number, error: unknown): string {
    const message = describeConnectionFailure(error) ?? (error instanceof Error ? error.message : String(error))
    if (error instanceof AuthError && error.signedOut && (this.saved?.method !== 'password' || this.deps.refusedWaits)) {
      // A token that stopped working won't start again: ask to sign in.
      this.teardown()
      // A Hermes Cloud agent's sign-in ended at the portal, not at the agent: say which to sign in to again.
      const cloudEnded = (error as AuthError & { cloud?: boolean }).cloud === true
      this.setStatus({ ...this.identity(), phase: 'failed', error: cloudEnded ? error.message : t('Hermes signed this computer out. Sign in again.') })
      return message
    }
    this.scheduleRetry(generation, message)
    return message
  }

  private scheduleRetry(generation: number, error: string): void {
    if (generation !== this.generation) return
    // A request belongs to the socket it came on; the next one replays what's still open.
    this.clearRequests()
    if (this.client && this.saved) this.deps.deviceClosed?.(this.saved.url)
    this.client?.close()
    this.client = null
    const delay = reconnectBackoffDelayMs(this.attempt++, this.deps.backoff ?? { baseDelayMs: 1_000, capMs: 30_000 })
    this.setStatus({ ...this.identity(), phase: 'reconnecting', error, retryInSeconds: Math.ceil(delay / 1000) })
    if (this.retryTimer) this.clearTimer(this.retryTimer)
    this.retryTimer = this.setTimer(() => {
      this.retryTimer = null
      if (generation !== this.generation) return
      this.setStatus({ ...this.identity(), phase: 'connecting' })
      void this.dial(generation)
    }, delay)
  }

  /** The socket address with a fresh credential: a ticket per socket for a password sign-in. */
  /** The fetch for this host: with its proxy's headers and its client certificate, when it has them. */
  private fetchFor(saved: SavedConnection): Fetch {
    return proxyFetch(certificateFetch(this.deps.fetch, saved.url, saved.certificate), saved.url, saved.headers)
  }

  private async socketUrl(saved: SavedConnection, path?: string): Promise<string> {
    switch (saved.method) {
      case 'open':
        this.openToken = await readOpenSessionToken(saved.url, this.fetchFor(saved))
        return webSocketUrl(saved.url, { token: this.openToken }, path)
      case 'token':
        return webSocketUrl(saved.url, { token: saved.token ?? '' }, path)
      case 'oidc': {
        const send = async () => {
          const token = await this.oidcAccess(saved)
          const fetch: Fetch = (input, init = {}) => this.fetchFor(saved)(input, {
            ...init,
            headers: { ...Object.fromEntries(new Headers(init.headers)), Authorization: `Bearer ${token}` },
            redirect: 'manual'
          })
          return mintTicket(saved.url, {}, fetch)
        }
        try {
          return webSocketUrl(saved.url, { ticket: (await send()).ticket }, path)
        } catch (error) {
          // A Hermes Cloud sign-in that ended has nothing left to renew from.
          if (!(error instanceof AuthError && error.signedOut) || (error as AuthError & { cloud?: boolean }).cloud) throw error
          await this.oidcAccess(saved, true)
          return webSocketUrl(saved.url, { ticket: (await send()).ticket }, path)
        }
      }
      case 'browser': {
        // What the cookies open is asked at each dial: Hermes behind the proxy may be ungated (its token) or gated (a ticket).
        const session = await browserSession(saved.url, saved.cookies ?? {}, this.fetchFor(saved))
        this.keepCookies(saved, session.jar)
        if (this.saved === saved) this.openToken = session.token ?? null
        return webSocketUrl(saved.url, session.query, path)
      }
      case 'password': {
        const send = async () => {
          const cookies = saved.cookies
          const minted = await mintTicket(saved.url, cookies ?? {}, this.fetchFor(saved))
          if (this.saved === saved && saved.cookies === cookies) this.keepCookies(saved, minted.jar)
          return webSocketUrl(saved.url, { ticket: minted.ticket }, path)
        }
        const sentWith = saved.cookies
        try {
          return await send()
        } catch (error) {
          if (!(error instanceof AuthError && error.signedOut) || !saved.username || !saved.password || this.saved !== saved) throw error
          // The session ran out: sign in again with the saved password.
          await this.renewPassword(saved, sentWith)
          // Signing out or switching host while the sign-in was out: no ticket on the old host.
          if (this.saved !== saved) throw error
          return send()
        }
      }
    }
  }

  private forgetOidc(saved: SavedConnection): void {
    const store = this.deps.oidcStore ?? this.deps.store
    const current = this.newOidc.has(saved) ? undefined : store.get?.(saved.url)?.oidc
    invalidateOidc(store, saved.url)
    if (saved.oidc) void this.revokeForget(saved, saved.oidc)
    if (current && current.refresh_token !== saved.oidc?.refresh_token) {
      void this.revokeForget(saved, current)
    }
  }

  /** A failed revoke is kept encrypted; the local grant is cleared either way. */
  private async revokeForget(saved: SavedConnection, grant: OidcGrant): Promise<void> {
    try {
      await revokeOidc(saved.url, grant, this.fetchFor(saved))
    } catch {
      if (grant.refresh_token) {
        const entry: PendingSignOut = {
          url: saved.url,
          refreshToken: grant.refresh_token,
          expiresAt: Date.now() + PENDING_SIGN_OUT_MS,
          ...(saved.headers && Object.keys(saved.headers).length ? { headers: saved.headers } : {}),
          ...(saved.certificate ? { certificate: saved.certificate } : {})
        }
        this.pendingWrite(() => this.deps.store.savePendingSignOut?.(entry))
      }
    }
  }

  /** A pending sign-out's file couldn't be written (a full disk): the handle is let go, as before there was a file. */
  private pendingWrite(write: () => void): void {
    try {
      write()
    } catch {
      // Nothing to tell: the sign-out itself went through on this computer.
    }
  }

  /** The sign-outs being retried now, so a launch, an open and a reconnect together ask once. */
  private readonly retrying = new Set<string>()

  /** Retries sign-outs Hermes didn't hear, on launch and once a host reconnects. */
  private retryPendingSignOuts(url?: string): void {
    let pending: PendingSignOut[] = []
    try {
      pending = this.deps.store.pendingSignOuts?.() ?? []
    } catch {
      return
    }
    for (const entry of pending) {
      if (url && entry.url !== url) continue
      const clear = () => this.pendingWrite(() => this.deps.store.clearPendingSignOut?.(entry.url, entry.refreshToken))
      if (entry.expiresAt <= Date.now()) {
        clear()
        continue
      }
      const key = `${entry.url}\0${entry.refreshToken}`
      if (this.retrying.has(key)) continue
      this.retrying.add(key)
      const grant: OidcGrant = { access_token: '', refresh_token: entry.refreshToken, expires_at: 0, provider: 'pending' }
      const saved: SavedConnection = { url: entry.url, method: 'oidc', oidc: grant, ...(entry.headers ? { headers: entry.headers } : {}), ...(entry.certificate ? { certificate: entry.certificate } : {}) }
      void revokeOidc(entry.url, grant, this.fetchFor(saved))
        .then(clear)
        .catch(() => {})
        .finally(() => this.retrying.delete(key))
    }
  }

  /** Rotate once across concurrent requests and kept windows; persist before exposing the new token. */
  private async oidcAccess(saved: SavedConnection, force = false): Promise<string> {
    const target = new URL(saved.url)
    if (target.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)) {
      throw new AuthError(t('Browser sign-in requires HTTPS, except on this computer.'))
    }
    let grant = saved.oidc
    if (!grant) {
      // A Hermes Cloud agent's grant lapsed at the portal (maybe on an earlier run): sign in to Hermes Cloud again.
      if (saved.cloudAgent) throw Object.assign(new AuthError(t('Your Hermes Cloud sign-in has ended. Sign in to Hermes Cloud again.'), 401), { cloud: true })
      throw new AuthError(t('Your browser sign-in has expired. Sign in again.'), 401)
    }
    const store = this.deps.oidcStore ?? this.deps.store
    const latest = this.newOidc.has(saved) ? undefined : store.get?.(saved.url)?.oidc
    if (latest && !sameGrant(latest, grant)) {
      saved.oidc = grant = latest
      force = false
    }
    if (!force && grant.expires_at * 1000 > Date.now() + 60_000) return grant.access_token
    let pendingByHost = oidcRefreshes.get(store)
    if (!pendingByHost) {
      pendingByHost = new Map()
      oidcRefreshes.set(store, pendingByHost)
    }
    const key = `${saved.url}\0${grantHandle(grant)}`
    let pending = pendingByHost.get(key)
    if (!pending) {
      const current = grant
      const epoch = oidcEpochs.get(store)?.get(saved.url) ?? 0
      const cloudGrant = this.deps.cloudGrant
      // A Hermes Cloud agent's grant has no refresh handle: the portal mints the next one.
      const renewal = current.cloud_agent
        ? cloudGrant
          ? cloudGrant(current.cloud_agent, saved.url)
          : Promise.reject(new CloudError(t('Hermes Cloud sign-in is unavailable.'), 'signIn'))
        : refreshOidc(saved.url, current, this.fetchFor(saved))
      pending = renewal.then(next => {
        if ((oidcEpochs.get(store)?.get(saved.url) ?? 0) !== epoch) {
          void revokeOidc(saved.url, next, this.fetchFor(saved)).catch(() => {})
          throw new AuthError(t('Sign-in was cancelled.'), 401)
        }
        const stored = store.get?.(saved.url)
        if (!this.newOidc.has(saved) && stored?.oidc && sameGrant(stored.oidc, current)) {
          store.update?.({ ...stored, oidc: next })
        }
        return next
      }).catch(error => {
        const cloudEnded = error instanceof CloudError && (error.kind === 'signIn' || error.kind === 'access')
        if (!cloudEnded && (!(error instanceof OidcError) || !error.isRejected)) throw error
        const stored = store.get?.(saved.url)
        if (!this.newOidc.has(saved) && stored?.oidc && sameGrant(stored.oidc, current)) {
          store.update?.({ ...stored, oidc: undefined })
        }
        if (saved.oidc && sameGrant(saved.oidc, current)) saved.oidc = undefined
        if (cloudEnded) throw Object.assign(new AuthError((error as Error).message, 401), { cloud: true })
        throw new AuthError(t('Your browser sign-in has expired. Sign in again.'), 401)
      }).finally(() => pendingByHost!.delete(key))
      pendingByHost.set(key, pending)
    }
    try {
      saved.oidc = await pending
    } catch (error) {
      // The sign-in ended while the host was open: say so now, so the window asks to sign in
      // again rather than showing a connection whose requests all fail until the socket drops.
      if (error instanceof AuthError && error.signedOut && this.saved === saved && this.status.phase === 'open') {
        this.generation++
        this.teardown()
        this.setStatus({ ...this.identity(), phase: 'failed', error: (error as AuthError & { cloud?: boolean }).cloud === true ? error.message : t('Hermes signed this computer out. Sign in again.') })
      }
      throw error
    }
    return saved.oidc.access_token
  }

  /**
   * Signs in again with the saved password after the cookies `refused` were turned away. A request refused with
   * cookies another one already replaced only needs sending again, and one already signing in is joined.
   */
  private async renewPassword(saved: SavedConnection, refused: CookieJar | undefined): Promise<void> {
    if (cookieHeader(saved.cookies ?? {}) !== cookieHeader(refused ?? {})) return
    if (this.passwordRenewal?.saved === saved) return this.passwordRenewal.done
    const done = (async () => {
      this.keepCookies(saved, await passwordLogin(saved.url, saved.username ?? '', saved.password ?? '', this.fetchFor(saved)))
    })()
    const renewal = { saved, done }
    this.passwordRenewal = renewal
    try {
      await done
    } finally {
      if (this.passwordRenewal === renewal) this.passwordRenewal = null
    }
  }

  private keepCookies(saved: SavedConnection, jar: CookieJar): void {
    if (cookieHeader(jar) === cookieHeader(saved.cookies ?? {})) return
    saved.cookies = jar
    // The first browser dial may renew cookies. Only commit them with
    // the sign-in, even if the address already has a saved login.
    if (this.saved !== saved || saved === this.newBrowser) return
    if (this.deps.store.update) this.deps.store.update(saved)
    else if (this.deps.store.load()) this.deps.store.save(saved)
  }

  private teardown(): void {
    // A look at one host's cookies never answers for the next host this connection opens.
    this.browserCheck = null
    // A request belongs to the socket it came on; the next one replays what's still open.
    this.clearRequests()
    if (this.retryTimer) this.clearTimer(this.retryTimer)
    this.retryTimer = null
    const client = this.client
    // Signing out, switching hosts or stopping a kept host ends the socket with no listener left
    // to hear it close: its consent cards go now. (A handed-over socket is no longer this.client.)
    if (client && this.saved) this.deps.deviceClosed?.(this.saved.url)
    this.client = null
    this.unbindClient()
    client?.close()
    this.openedAt = null
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status
    this.deps.onStatus(status)
  }
}

/**
 * A request's budget: two minutes (three for a room's upload), or for an
 * upload about 1 s for every 64 KB it carries if that is longer (about
 * 0.5 Mbit/s), as on the phone.
 */
/** A refusal's words: Hermes' `detail`, which can be a string or `{ code, message }`, or the plugin's `{ code, note }`. */
export function httpErrorText(detail: unknown, status: number): string {
  if (typeof detail === 'string' && detail) return detail
  if (detail && typeof detail === 'object') {
    const row = detail as { code?: unknown; error?: unknown; message?: unknown; note?: unknown }
    const words = [row.code ?? row.error, row.message ?? row.note].filter((part): part is string => typeof part === 'string' && !!part)
    if (words.length) return words.join(': ')
  }
  return `HTTP ${status}`
}

const PLUGIN_INSTALL_TIMEOUT_MS = 180_000
/**
 * Hatching a pet is many image calls: four first looks take minutes, and drawing its rows up to half an hour with
 * Hermes' own retries. The waits are Hermes Desktop's (7 minutes, an hour), so Conduit never gives up before Hermes does.
 */
const PET_DRAFTS_TIMEOUT_MS = 420_000
const PET_HATCH_TIMEOUT_MS = 3_600_000

/**
 * A compression's summary is an LLM call over the whole chat: it gets the wait Hermes' own clients give it (660 s).
 * A plugin install or update clones and scans a repository: three minutes, as its dashboard route had. A pet's
 * hatching takes Hermes Desktop's waits.
 */
export function rpcTimeoutMs(method: string, params: Record<string, unknown>): number {
  if (method === 'session.compress' || (method === 'session.mutate' && params.operation === 'compress')) return COMPRESS_TIMEOUT_MS
  if (method === 'plugins.manage' && (params.action === 'install' || params.action === 'update')) return Math.max(PLUGIN_INSTALL_TIMEOUT_MS, uploadTimeoutMs(params))
  if (method === 'pet.generate') return PET_DRAFTS_TIMEOUT_MS
  if (method === 'pet.hatch') return PET_HATCH_TIMEOUT_MS
  return uploadTimeoutMs(params)
}

export function uploadTimeoutMs(params: Record<string, unknown>): number {
  let characters = 0
  for (const key of ['content_base64', 'data_url', 'data', 'data_base64']) {
    const value = params[key]
    if (typeof value === 'string') characters += value.length
  }
  // A group room's upload has a three-minute floor.
  const floor = typeof params.data_base64 === 'string' ? 180_000 : 120_000
  return Math.max(floor, Math.ceil(characters / 64))
}

/** The gateway client, offering this computer through Run on this computer's declaration. */
class DeviceGatewayClient extends JsonRpcGatewayClient {
  constructor(
    options: ConstructorParameters<typeof JsonRpcGatewayClient>[0],
    /** Replaced when another Connection takes the socket up, so its declarations name that one's bots. */
    public declare: () => Promise<UserDeviceDeclaration | null>,
    private readonly appVersion?: string
  ) {
    super(options)
  }

  protected override userDevice(): Promise<UserDeviceDeclaration | null> {
    return this.declare()
  }

  /**
   * Conduit on a computer: Hermes names its turns by it, and one asked to stay quiet on the phone while the
   * person is at a computer counts it as one (desktop#2671).
   */
  protected override clientIdentity() {
    return { name: 'conduit-desktop', version: this.appVersion ?? null, kind: 'desktop' }
  }
}


/** The Hermes an ask names: its address' host. */
function hermesLabel(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

/** Whether two dashboard addresses are on the same host and port (a client certificate is chosen for a host). */
function sameHost(a: string, b: string): boolean {
  try {
    const x = new URL(a)
    const y = new URL(b)
    const port = (u: URL) => u.port || (u.protocol === 'http:' ? '80' : '443')
    return x.hostname.toLowerCase() === y.hostname.toLowerCase() && port(x) === port(y)
  } catch {
    return false
  }
}
