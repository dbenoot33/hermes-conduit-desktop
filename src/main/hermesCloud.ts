/**
 * Hermes Cloud: signing in to the Nous portal once and connecting to the
 * agents it hosts for you, as Hermes Desktop does.
 *
 * - Sign-in opens the system browser at the portal's `/oauth/authorize` as its
 *   public client `hermes-desktop` (RFC 8252 loopback + PKCE S256, scopes
 *   `agents:read agents:connect`); the portal handles login, team choice and
 *   consent there. The code goes to `POST /api/oauth/token`, which answers with
 *   an access token and a rotating refresh token.
 * - `GET /api/agents` with that token lists the team's agents and their
 *   dashboard addresses. That list is the only authority for which address is
 *   which agent: a token minted for an agent goes only to the address the
 *   portal listed for it within the last few minutes, read again otherwise.
 * - An agent's dashboard takes a bearer the portal mints for it by token
 *   exchange (RFC 8693, audience `agent:<id>`). It has no refresh token; it
 *   renews by exchanging again. The bearer is the host's `oidc` grant
 *   (`cloud_agent` names its agent), so every request, socket ticket and file
 *   the dashboard serves goes as it does for a browser sign-in.
 *
 * Everything takes its `fetch` and its storage as arguments, so the tests can
 * stand in for the portal.
 */
import { createHash, randomBytes } from 'node:crypto'
import { t } from '../shared/i18n'
import { receiveCode, type OidcGrant } from './oidc'

export const PORTAL_CLIENT_ID = 'hermes-desktop'
export const PORTAL_SCOPE = 'agents:read agents:connect'
export const DEFAULT_PORTAL_URL = 'https://portal.nousresearch.com'
const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange'
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token'
/** The provider a Cloud agent's grant names. */
export const CLOUD_AGENT_PROVIDER = 'hermes-cloud-agent'

const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 256 * 1024
/** How long a listed address stays the agent's without listing again (Hermes Desktop's five minutes). */
export const BINDING_MAX_AGE_MS = 5 * 60_000
/** A token answer without `expires_in` or a readable expiry lives this long, not forever and not not at all. */
const FALLBACK_TTL_SECONDS = 300
const RETRY_AFTER_DEFAULT_SECONDS = 60
const RETRY_AFTER_MAX_SECONDS = 15 * 60

export interface PortalTokens {
  access_token: string
  refresh_token: string
  /** Unix seconds. */
  expires_at: number
}

/** What is kept between launches: the portal sign-in and the addresses it last listed. */
export interface CloudState {
  portal: string
  tokens?: PortalTokens
  /** Dashboard address → agent id and when the portal last listed it there (ms). */
  bindings?: Record<string, { agent: string; at: number }>
}

export interface CloudStorage {
  load(): CloudState | null
  save(state: CloudState): void
}

export interface CloudAgent {
  id: string
  name: string
  /** The portal's word for its state (RUNNING, STOPPED, …). */
  status: string
  /** Its dashboard address, or null while it has none to open. */
  url: string | null
  /** Asleep, and woken by opening it. */
  sleeping: boolean
}

export interface CloudStatus {
  signedIn: boolean
  /** The team the sign-in chose, when the portal named it. */
  team?: string
  agents?: CloudAgent[]
}

/**
 * `signIn`: there is no portal sign-in (any more), so sign in to Hermes Cloud again.
 * `access`: the portal says this sign-in may not reach that agent.
 * `busy`: the portal asked to wait (`retryIn` seconds). `failed`: anything else, worth trying again.
 */
export type CloudErrorKind = 'signIn' | 'access' | 'busy' | 'failed'

export class CloudError extends Error {
  constructor(
    message: string,
    readonly kind: CloudErrorKind,
    readonly retryIn?: number
  ) {
    super(message)
    this.name = 'CloudError'
  }
}

class PortalHttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly retryAfter: string | null
  ) {
    super(`HTTP ${status}`)
  }
}

function trimUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

/** The address a dashboard is saved under, for comparing the portal's list with saved hosts. */
export function agentAddress(url: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(url.trim())
  } catch {
    return null
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  // Cloud dashboards are https; plain http only on this computer (a test portal).
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) return null
  if (parsed.username || parsed.password) return null
  parsed.hash = ''
  parsed.search = ''
  return parsed.toString().replace(/\/+$/, '')
}

function jwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function expiresAt(body: Record<string, unknown>, token: string, now: number): number {
  const expiresIn = Number(body.expires_in)
  if (Number.isFinite(expiresIn) && expiresIn > 0) return now + Math.floor(expiresIn)
  const exp = Number(jwtClaims(token)?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp : now + FALLBACK_TTL_SECONDS
}

function bearerToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]+$/.test(value)
}

function retrySeconds(header: string | null, nowMs: number): number {
  if (header) {
    const seconds = Number(header)
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(Math.max(Math.ceil(seconds), 1), RETRY_AFTER_MAX_SECONDS)
    const date = Date.parse(header)
    if (Number.isFinite(date)) return Math.min(Math.max(Math.ceil((date - nowMs) / 1000), 1), RETRY_AFTER_MAX_SECONDS)
  }
  return RETRY_AFTER_DEFAULT_SECONDS
}

export interface HermesCloudDeps {
  fetch: typeof fetch
  storage: CloudStorage
  openExternal?: (url: string) => Promise<void>
  /** The portal's address; HERMES_PORTAL_BASE_URL or NOUS_PORTAL_BASE_URL, as Hermes reads it, else Nous'. */
  portal?: string
  now?: () => number
}

export function portalFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  return trimUrl(env.HERMES_PORTAL_BASE_URL || env.NOUS_PORTAL_BASE_URL || DEFAULT_PORTAL_URL)
}

export class HermesCloud {
  private readonly portal: string
  private refreshing: Promise<string | null> | null = null
  private signInAttempt: AbortController | null = null
  /** Monotonic-enough ms before which no exchange goes: the portal asked to wait. */
  private exchangeNotBefore = 0
  /** Bumped on every sign-in and sign-out, so a refresh that lands after one keeps nothing. */
  private epoch = 0

  constructor(private readonly deps: HermesCloudDeps) {
    this.portal = trimUrl(deps.portal ?? portalFromEnv())
  }

  private nowMs(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private state(): CloudState {
    const kept = this.deps.storage.load()
    // A sign-in kept for another portal (an override that changed) isn't this one's.
    return kept && kept.portal === this.portal ? kept : { portal: this.portal }
  }

  private write(state: CloudState): void {
    this.deps.storage.save(state)
  }

  get signedIn(): boolean {
    const tokens = this.state().tokens
    return Boolean(tokens && (tokens.refresh_token || tokens.expires_at * 1000 > this.nowMs()))
  }

  /** The agents this sign-in reaches; nothing when signed out. */
  async status(): Promise<CloudStatus> {
    if (!this.signedIn) return { signedIn: false }
    const epoch = this.epoch
    try {
      const listing = await this.listAgents()
      // A sign-out or sign-in while the list was out makes it another account's (or nobody's): not shown.
      if (epoch !== this.epoch) return { signedIn: this.signedIn }
      return { signedIn: true, ...listing }
    } catch (error) {
      if (error instanceof CloudError && error.kind === 'signIn') return { signedIn: false }
      // Nor is a list that failed after one (phone issue 4850): no error under the signed-out panel.
      if (epoch !== this.epoch) return { signedIn: this.signedIn }
      throw error
    }
  }

  /** Signs in to the portal in the browser, then lists the agents. A sign-in already kept is used as it is. */
  async signIn(): Promise<CloudStatus> {
    if (!this.deps.openExternal) throw new CloudError(t('Browser sign-in is unavailable.'), 'failed')
    this.signInAttempt?.abort()
    const attempt = new AbortController()
    this.signInAttempt = attempt
    const epoch = ++this.epoch
    // The code goes to the same token endpoint: a wait it asked for holds it, before any browser opens.
    try {
      this.waitOutPortalLimit()
    } catch (error) {
      if (this.signInAttempt === attempt) this.signInAttempt = null
      throw error
    }
    const verifier = randomBytes(32).toString('base64url')
    const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url')
    const state = randomBytes(32).toString('base64url')
    const authorize = new URL(`${this.portal}/oauth/authorize`)
    authorize.searchParams.set('response_type', 'code')
    authorize.searchParams.set('client_id', PORTAL_CLIENT_ID)
    authorize.searchParams.set('state', state)
    authorize.searchParams.set('code_challenge', challenge)
    authorize.searchParams.set('code_challenge_method', 'S256')
    authorize.searchParams.set('scope', PORTAL_SCOPE)
    let tokens: PortalTokens
    try {
      const { code, redirectUri } = await receiveCode(authorize, state, this.deps.openExternal, attempt.signal)
      tokens = this.portalTokens(
        await this.post({ grant_type: 'authorization_code', client_id: PORTAL_CLIENT_ID, code, code_verifier: verifier, redirect_uri: redirectUri })
      )
    } catch (error) {
      if (error instanceof CloudError) throw error
      if (error instanceof PortalHttpError && (error.status === 429 || error.code === 'slow_down')) throw this.portalLimited(error, epoch)
      if (error instanceof PortalHttpError) throw new CloudError(t('Hermes Cloud didn’t finish the sign-in (HTTP {status}). Try again.', { status: error.status }), 'failed')
      throw new CloudError((error as Error).message, 'failed')
    } finally {
      if (this.signInAttempt === attempt) this.signInAttempt = null
    }
    if (epoch !== this.epoch || attempt.signal.aborted) throw new CloudError(t('Sign-in was cancelled.'), 'failed')
    // Another team's sign-in lists other agents: what the last one listed is no longer known.
    this.write({ portal: this.portal, tokens })
    return { signedIn: true, ...(await this.listAgents()) }
  }

  /** Closes the browser sign-in still waiting for its answer. */
  cancelSignIn(): void {
    this.signInAttempt?.abort()
  }

  /** Forgets the portal sign-in on this computer. Dashboards already connected keep their grants until those run out. */
  signOut(): void {
    this.epoch++
    this.signInAttempt?.abort()
    this.write({ portal: this.portal })
  }

  /** The portal's access token, renewed once across callers when it is near its end; null once there is no sign-in. */
  private async accessToken(force = false, rejected?: string): Promise<string | null> {
    const tokens = this.state().tokens
    if (!tokens) return null
    if (rejected && tokens.access_token !== rejected) return tokens.access_token
    if (!force && tokens.expires_at * 1000 > this.nowMs() + 60_000) return tokens.access_token
    if (!tokens.refresh_token) {
      if (tokens.expires_at * 1000 > this.nowMs() && !force) return tokens.access_token
      this.write({ ...this.state(), tokens: undefined })
      return null
    }
    if (this.refreshing) return this.refreshing
    // The portal's token endpoint is one: a wait it asked for holds the refresh too (phone issue 4849).
    this.waitOutPortalLimit()
    const epoch = this.epoch
    const spent = tokens.refresh_token
    this.refreshing = (async () => {
      try {
        const next = this.portalTokens(await this.post({ grant_type: 'refresh_token', client_id: PORTAL_CLIENT_ID, refresh_token: spent }))
        // A sign-in or sign-out meanwhile wins; the rotated pair is kept before anyone uses it.
        const current = this.state()
        if (epoch !== this.epoch || current.tokens?.refresh_token !== spent) return current.tokens?.access_token ?? null
        this.write({ ...current, tokens: next })
        return next.access_token
      } catch (error) {
        if (error instanceof PortalHttpError && (error.status === 401 || (error.status === 400 && (error.code === 'invalid_grant' || error.code === 'unauthorized_client')))) {
          const current = this.state()
          if (current.tokens?.refresh_token === spent) this.write({ ...current, tokens: undefined })
          return null
        }
        if (error instanceof PortalHttpError && (error.status === 429 || error.code === 'slow_down')) throw this.portalLimited(error, epoch)
        throw this.failure(error)
      } finally {
        this.refreshing = null
      }
    })()
    return this.refreshing
  }

  /**
   * No portal token left to exchange, or the portal refused it: the sign-in ended, unless a sign-out or sign-in
   * meanwhile took it. Then the renewal is nobody's, and the agent's grant stays for the next try.
   */
  private endedSince(epoch: number): CloudError {
    return epoch === this.epoch ? this.signInAgain() : new CloudError(t('Sign-in was cancelled.'), 'failed')
  }

  private signInAgain(): CloudError {
    return new CloudError(t('Your Hermes Cloud sign-in has ended. Sign in to Hermes Cloud again.'), 'signIn')
  }

  private failure(error: unknown): CloudError {
    if (error instanceof CloudError) return error
    if (error instanceof PortalHttpError) return new CloudError(t('Hermes Cloud couldn’t answer (HTTP {status}). Try again in a moment.', { status: error.status }), 'failed')
    return new CloudError(t('Couldn’t reach Hermes Cloud. Check your connection and try again.'), 'failed')
  }

  /** `GET /api/agents`: the team's agents, and the addresses kept as theirs. */
  private async listAgents(): Promise<{ team?: string; agents: CloudAgent[] }> {
    const epoch = this.epoch
    let token = await this.accessToken()
    if (!token) throw this.signInAgain()
    let body: Record<string, unknown>
    try {
      body = await this.get('/api/agents', token)
    } catch (error) {
      if (!(error instanceof PortalHttpError) || error.status !== 401) throw this.failure(error)
      const renewed = await this.accessToken(true, token)
      if (!renewed || renewed === token) throw this.signInAgain()
      token = renewed
      try {
        body = await this.get('/api/agents', token)
      } catch (retry) {
        if (retry instanceof PortalHttpError && retry.status === 401) throw this.signInAgain()
        throw this.failure(retry)
      }
    }
    // A sign-out or another sign-in meanwhile makes this list the last account's: it neither
    // shows nor binds an address, so the new sign-in's agents stay its own.
    if (epoch !== this.epoch) throw new CloudError(t('Sign-in was cancelled.'), 'failed')
    const rows = Array.isArray(body.agents) ? body.agents : []
    const agents: CloudAgent[] = []
    const bindings: Record<string, { agent: string; at: number }> = {}
    const at = this.nowMs()
    for (const row of rows) {
      if (!row || typeof row !== 'object') continue
      const raw = row as Record<string, unknown>
      if (typeof raw.id !== 'string' || !raw.id) continue
      const url = typeof raw.dashboardUrl === 'string' ? agentAddress(raw.dashboardUrl) : null
      agents.push({
        id: raw.id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : raw.id,
        status: typeof raw.status === 'string' ? raw.status : '',
        url,
        sleeping: raw.isSleeping === true
      })
      if (url) bindings[url] = { agent: raw.id, at }
    }
    const org = body.org && typeof body.org === 'object' ? (body.org as Record<string, unknown>) : null
    // The list is a whole snapshot: an address it no longer lists is no agent's.
    const current = this.state()
    if (current.tokens) this.write({ ...current, bindings })
    const team = typeof org?.name === 'string' && org.name.trim() && org.isPersonal !== true ? org.name.trim() : undefined
    return { ...(team ? { team } : {}), agents }
  }

  /** The agent the portal lists at `url`, read again when the last list is older than a few minutes. */
  private async boundAgent(url: string): Promise<string | null> {
    const kept = this.state().bindings?.[url]
    if (kept && this.nowMs() - kept.at <= BINDING_MAX_AGE_MS) return kept.agent
    await this.listAgents()
    return this.state().bindings?.[url]?.agent ?? null
  }

  /**
   * A grant for agent `agent`'s dashboard at `url`: minted by the portal for that agent, and
   * only when the portal lists that agent at that address. `invalid_grant` may be a token
   * that just ran out, so it gets one renewed token; past that, the agent is out of reach.
   */
  async agentGrant(agent: string, url: string): Promise<OidcGrant> {
    const address = agentAddress(url)
    if (!address) throw new CloudError(t('Hermes Cloud dashboards are reached over HTTPS.'), 'access')
    this.waitOutPortalLimit()
    const epoch = this.epoch
    try {
      if ((await this.boundAgent(address)) !== agent) {
        throw new CloudError(t('Hermes Cloud no longer lists this agent at this address. Sign in to it again from Hermes Cloud.'), 'access')
      }
    } catch (error) {
      // A sign-out or another sign-in while the list was read ended this attempt: the agent's grant stays for the next try.
      if (epoch !== this.epoch && error instanceof CloudError && (error.kind === 'signIn' || error.kind === 'access')) throw this.endedSince(epoch)
      throw error
    }
    let subject = await this.accessToken()
    if (!subject) throw this.endedSince(epoch)
    for (let attempt = 0; ; attempt++) {
      // A wait another request took while this one read the list, or while its token was renewed, holds it too.
      this.waitOutPortalLimit()
      try {
        const body = await this.post({
          grant_type: TOKEN_EXCHANGE,
          client_id: PORTAL_CLIENT_ID,
          subject_token: subject,
          subject_token_type: ACCESS_TOKEN_TYPE,
          audience: `agent:${agent}`
        })
        const token = body.access_token
        if (!bearerToken(token)) throw new CloudError(t('Hermes Cloud answered without a sign-in for this agent.'), 'failed')
        // A grant answering a request sent before a sign-out or sign-in is nobody's either.
        if (epoch !== this.epoch) throw this.endedSince(epoch)
        return {
          access_token: token,
          refresh_token: '',
          expires_at: expiresAt(body, token, Math.floor(this.nowMs() / 1000)),
          provider: CLOUD_AGENT_PROVIDER,
          cloud_agent: agent
        }
      } catch (error) {
        if (error instanceof CloudError) throw error
        // An answer to a request sent before a sign-out or sign-in is nobody's, whatever it says.
        if (epoch !== this.epoch) throw this.endedSince(epoch)
        if (!(error instanceof PortalHttpError)) throw this.failure(error)
        if (error.status === 429 || error.code === 'slow_down') throw this.portalLimited(error, epoch)
        if (error.code === 'invalid_target') throw this.accessLost()
        if ((error.code === 'invalid_grant' || error.status === 401) && attempt === 0) {
          const renewed = await this.accessToken(true, subject)
          if (!renewed) throw this.endedSince(epoch)
          if (renewed !== subject) {
            subject = renewed
            continue
          }
        }
        if (error.code === 'invalid_grant' || error.status === 403) throw this.accessLost()
        if (error.status === 401) throw this.endedSince(epoch)
        throw this.failure(error)
      }
    }
  }

  /** A wait the portal asked for that hasn't run out yet. */
  private waitOutPortalLimit(): void {
    const wait = Math.ceil((this.exchangeNotBefore - this.nowMs()) / 1000)
    if (wait > 0) throw new CloudError(t('Hermes Cloud asked CollaborativeIA to wait {seconds} s before connecting again.', { seconds: wait }), 'busy', wait)
  }

  /**
   * A 429 or `slow_down` from the token endpoint, on either exchange: its Retry-After is kept for both. One for a
   * request sent before a sign-out or sign-in is nobody's: cancelled, and no wait is kept.
   */
  private portalLimited(error: PortalHttpError, epoch: number): CloudError {
    if (epoch !== this.epoch) return new CloudError(t('Sign-in was cancelled.'), 'failed')
    // A shorter answer never cuts a wait already asked for: the longer one stands, and what's left of it is said.
    const asked = this.nowMs() + retrySeconds(error.retryAfter, this.nowMs()) * 1000
    this.exchangeNotBefore = Math.max(this.exchangeNotBefore, asked)
    const seconds = Math.max(Math.ceil((this.exchangeNotBefore - this.nowMs()) / 1000), 1)
    return new CloudError(t('Hermes Cloud asked CollaborativeIA to wait {seconds} s before connecting again.', { seconds }), 'busy', seconds)
  }

  private accessLost(): CloudError {
    return new CloudError(t('Your Hermes Cloud account can no longer reach this agent.'), 'access')
  }

  private portalTokens(body: Record<string, unknown>): PortalTokens {
    const access = body.access_token
    const refresh = body.refresh_token
    if (!bearerToken(access) || typeof refresh !== 'string' || !refresh.trim()) {
      throw new CloudError(t('Hermes Cloud answered with a sign-in CollaborativeIA can’t use. Try again.'), 'failed')
    }
    return { access_token: access, refresh_token: refresh, expires_at: expiresAt(body, access, Math.floor(this.nowMs() / 1000)) }
  }

  private post(body: Record<string, string>): Promise<Record<string, unknown>> {
    return this.request(`${this.portal}/api/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body)
    })
  }

  private get(path: string, bearer: string): Promise<Record<string, unknown>> {
    return this.request(`${this.portal}${path}`, { method: 'GET', headers: { Accept: 'application/json', Authorization: `Bearer ${bearer}` } })
  }

  /** Cookieless JSON, never following a redirect with a token on it, read up to a cap. */
  private async request(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    const response = await this.deps.fetch(url, {
      ...init,
      credentials: 'omit',
      redirect: 'manual',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    const text = await readCapped(response)
    let body: unknown = null
    try {
      body = text ? JSON.parse(text) : null
    } catch {
      body = null
    }
    if (!response.ok) {
      const code = body && typeof body === 'object' && typeof (body as Record<string, unknown>).error === 'string' ? ((body as Record<string, unknown>).error as string) : null
      throw new PortalHttpError(response.status, code, response.headers.get('retry-after'))
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CloudError(t('Hermes Cloud sent an answer CollaborativeIA can’t read.'), 'failed')
    return body as Record<string, unknown>
  }
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_RESPONSE_BYTES) {
      void reader.cancel().catch(() => undefined)
      throw new CloudError(t('Hermes Cloud sent an answer CollaborativeIA can’t read.'), 'failed')
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks, size))
}
