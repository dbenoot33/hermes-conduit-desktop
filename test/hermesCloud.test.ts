import { describe, expect, it } from 'vitest'
import { CloudError, HermesCloud, PORTAL_CLIENT_ID, PORTAL_SCOPE, type CloudState } from '../src/main/hermesCloud'
import { Connection } from '../src/main/connection'
import type { Fetch } from '../src/main/auth'
import { createHostList } from '../src/main/hosts'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'

const PORTAL = 'https://portal.example'
const AGENT_URL = 'https://agent-1.cloud.example'

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

interface Sent {
  path: string
  method: string
  body: Record<string, string> | null
  authorization: string | null
}

function memoryStorage(initial: CloudState | null = null) {
  let state = initial
  return {
    storage: { load: () => state, save: (next: CloudState) => (state = structuredClone(next)) },
    state: () => state
  }
}

const signedIn = (tokens: Partial<CloudState['tokens']> = {}, bindings?: CloudState['bindings']): CloudState => ({
  portal: PORTAL,
  tokens: { access_token: 'portal-access', refresh_token: 'portal-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, ...tokens },
  ...(bindings ? { bindings } : {})
})

/** A portal: the token endpoint and the agents list, each answer picked by the test. */
function portal(answer: (sent: Sent) => Response | undefined) {
  const sent: Sent[] = []
  const fetchImpl: Fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const entry: Sent = {
      path: url.pathname,
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, string>) : null,
      authorization: new Headers(init.headers).get('authorization')
    }
    sent.push(entry)
    expect(init.redirect).toBe('manual')
    expect(init.credentials).toBe('omit')
    const custom = answer(entry)
    if (custom) return custom
    if (entry.path === '/api/agents') {
      return json({ agents: [{ id: 'agent-1', name: 'Furina', status: 'RUNNING', dashboardUrl: `${AGENT_URL}/` }], org: { id: 'org-1', name: 'Team', isPersonal: false } })
    }
    if (entry.path === '/api/oauth/token' && entry.body?.grant_type === 'urn:ietf:params:oauth:grant-type:token-exchange') {
      return json({ access_token: `agent-token-${sent.length}`, token_type: 'Bearer', expires_in: 900 })
    }
    return json({ error: 'not_found' }, 404)
  }
  return { fetchImpl, sent }
}

describe('Hermes Cloud', () => {
  it('signs in through the portal as hermes-desktop with loopback PKCE, then lists the agents', async () => {
    const { storage, state } = memoryStorage()
    const { fetchImpl, sent } = portal(entry => {
      if (entry.path === '/api/oauth/token' && entry.body?.grant_type === 'authorization_code') {
        return json({ access_token: 'portal-access', refresh_token: 'portal-refresh', expires_in: 3600 })
      }
      return undefined
    })
    let authorize: URL | null = null
    const cloud = new HermesCloud({
      fetch: fetchImpl,
      storage,
      portal: PORTAL,
      openExternal: async url => {
        authorize = new URL(url)
        const redirect = authorize.searchParams.get('redirect_uri')!
        // The browser comes back with the code, as the portal sends it.
        setTimeout(() => void globalThis.fetch(`${redirect}?code=the-code&state=${authorize!.searchParams.get('state')}`).catch(() => undefined), 0)
      }
    })
    const status = await cloud.signIn()
    expect(authorize!.origin + authorize!.pathname).toBe(`${PORTAL}/oauth/authorize`)
    expect(authorize!.searchParams.get('client_id')).toBe(PORTAL_CLIENT_ID)
    expect(authorize!.searchParams.get('scope')).toBe(PORTAL_SCOPE)
    expect(authorize!.searchParams.get('code_challenge_method')).toBe('S256')
    expect(authorize!.searchParams.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)
    const redeem = sent.find(s => s.body?.grant_type === 'authorization_code')!
    expect(redeem.body).toMatchObject({ client_id: 'hermes-desktop', code: 'the-code', redirect_uri: authorize!.searchParams.get('redirect_uri') })
    expect(redeem.body?.code_verifier).toBeTruthy()
    expect(status).toEqual({ signedIn: true, team: 'Team', agents: [{ id: 'agent-1', name: 'Furina', status: 'RUNNING', url: AGENT_URL, sleeping: false }] })
    expect(sent.find(s => s.path === '/api/agents')?.authorization).toBe('Bearer portal-access')
    expect(state()?.tokens?.refresh_token).toBe('portal-refresh')
    expect(state()?.bindings?.[AGENT_URL]?.agent).toBe('agent-1')
  })

  it('mints an agent grant only for the address the portal listed, reading the list again once it is old', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: 0 } }))
    const { fetchImpl, sent } = portal(() => undefined)
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    const grant = await cloud.agentGrant('agent-1', AGENT_URL)
    expect(sent.map(s => s.path)).toEqual(['/api/agents', '/api/oauth/token'])
    expect(sent[1].body).toMatchObject({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      client_id: 'hermes-desktop',
      subject_token: 'portal-access',
      audience: 'agent:agent-1'
    })
    expect(grant).toMatchObject({ refresh_token: '', provider: 'hermes-cloud-agent', cloud_agent: 'agent-1' })
    expect(grant.expires_at).toBeGreaterThan(Date.now() / 1000 + 800)
    // Listed just now: the next grant goes without listing again.
    await cloud.agentGrant('agent-1', AGENT_URL)
    expect(sent.filter(s => s.path === '/api/agents')).toHaveLength(1)
  })

  it('never mints a grant for an address the portal lists as another agent, or not at all', async () => {
    const { storage } = memoryStorage(signedIn())
    const { fetchImpl, sent } = portal(() => undefined)
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-2', AGENT_URL)).rejects.toMatchObject({ kind: 'access' })
    await expect(cloud.agentGrant('agent-1', 'https://elsewhere.example')).rejects.toMatchObject({ kind: 'access' })
    await expect(cloud.agentGrant('agent-1', 'http://agent-1.cloud.example')).rejects.toMatchObject({ kind: 'access' })
    expect(sent.some(s => s.body?.grant_type?.includes('token-exchange'))).toBe(false)
  })

  it('renews the portal token once on invalid_grant and keeps the rotated pair before using it', async () => {
    const { storage, state } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let exchanges = 0
    const { fetchImpl, sent } = portal(entry => {
      if (entry.body?.grant_type === 'refresh_token') return json({ access_token: 'portal-access-2', refresh_token: 'portal-refresh-2', expires_in: 3600 })
      if (entry.body?.grant_type?.includes('token-exchange')) {
        exchanges++
        if (exchanges === 1) return json({ error: 'invalid_grant' }, 400)
      }
      return undefined
    })
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await cloud.agentGrant('agent-1', AGENT_URL)
    expect(sent.find(s => s.body?.grant_type === 'refresh_token')?.body).toMatchObject({ client_id: 'hermes-desktop', refresh_token: 'portal-refresh' })
    expect(sent.filter(s => s.body?.grant_type?.includes('token-exchange')).map(s => s.body?.subject_token)).toEqual(['portal-access', 'portal-access-2'])
    expect(state()?.tokens).toMatchObject({ access_token: 'portal-access-2', refresh_token: 'portal-refresh-2' })
  })

  it('says the agent is out of reach on invalid_target, and waits as long as a 429 asks', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let next: Response | undefined = json({ error: 'invalid_target' }, 400)
    const { fetchImpl, sent } = portal(entry => (entry.body?.grant_type?.includes('token-exchange') ? next : undefined))
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'access' })
    next = json({ error: 'rate_limited' }, 429, { 'Retry-After': '30' })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy', retryIn: 30 })
    const before = sent.length
    next = undefined
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toBeInstanceOf(CloudError)
    expect(sent.length).toBe(before)
  })

  it('ends a renewal a sign-out cut short as cancelled, not as a sign-in that ended', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (!entry.body?.grant_type?.includes('token-exchange')) return undefined
      cloud.signOut()
      return json({ error: 'invalid_grant' }, 400)
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    // 'failed' leaves the agent's grant alone; 'signIn' would forget it and ask to sign in to Hermes Cloud again.
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
  })

  it('ends a grant whose agent list a sign-out cut short as cancelled, not as a sign-in that ended', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: 0 } }))
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (entry.path !== '/api/agents') return undefined
      cloud.signOut()
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    // 'failed' leaves the agent's grant alone; 'access' would forget it and ask to sign in to Hermes Cloud again.
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
  })

  it('ends a grant whose token renewal a sign-out cut short as cancelled, not as a sign-in that ended', async () => {
    const { storage } = memoryStorage(signedIn({ expires_at: 1 }, { [AGENT_URL]: { agent: 'agent-1', at: 0 } }))
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (entry.body?.grant_type !== 'refresh_token') return undefined
      cloud.signOut()
      return json({ access_token: 'portal-access-2', refresh_token: 'portal-refresh-2', expires_in: 3600 })
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
  })

  it('forgets a portal sign-in the portal refuses to renew', async () => {
    const { storage, state } = memoryStorage(signedIn({ expires_at: 1 }))
    const { fetchImpl } = portal(entry => (entry.body?.grant_type === 'refresh_token' ? json({ error: 'invalid_grant' }, 400) : undefined))
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    expect(await cloud.status()).toEqual({ signedIn: false })
    expect(state()?.tokens).toBeUndefined()
    expect(cloud.signedIn).toBe(false)
  })

  it('waits out a 429 on the portal refresh and keeps the wait for the refresh and the exchange (phone issue 4849)', async () => {
    const { storage, state } = memoryStorage(signedIn({ expires_at: 1 }, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    const { fetchImpl, sent } = portal(entry =>
      entry.body?.grant_type === 'refresh_token' ? json({ error: 'slow_down' }, 429, { 'Retry-After': '30' }) : undefined
    )
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy', retryIn: 30 })
    // A wait keeps the sign-in.
    expect(state()?.tokens?.refresh_token).toBe('portal-refresh')
    const before = sent.length
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy' })
    await expect(cloud.status()).rejects.toMatchObject({ kind: 'busy' })
    expect(sent.length).toBe(before)
  })

  it('keeps no wait for a 429 that lands after a sign-out (phone issue 4850)', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let cloud!: HermesCloud
    let limited = true
    const { fetchImpl } = portal(entry => {
      if (!entry.body?.grant_type?.includes('token-exchange') || !limited) return undefined
      limited = false
      cloud.signOut()
      return json({ error: 'slow_down' }, 429, { 'Retry-After': '30' })
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
    // Signed in again: its exchange goes out at once.
    storage.save(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).resolves.toMatchObject({ cloud_agent: 'agent-1' })
  })

  it('cancels an exchange the portal refuses after a sign-out, never access lost (phone #4885 review)', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (!entry.body?.grant_type?.includes('token-exchange')) return undefined
      cloud.signOut()
      return json({ error: 'invalid_target' }, 403)
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
  })

  it('cancels a grant the portal gives after a sign-out (phone #4890 review)', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (!entry.body?.grant_type?.includes('token-exchange')) return undefined
      cloud.signOut()
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'failed' })
  })

  it('never lets a shorter Retry-After cut a wait already asked for (phone #4890 review)', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    const waits = ['30', '5']
    const { fetchImpl } = portal(entry => {
      if (!entry.body?.grant_type?.includes('token-exchange')) return undefined
      return json({ error: 'slow_down' }, 429, { 'Retry-After': waits.shift() ?? '5' })
    })
    const cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    const results = await Promise.allSettled([cloud.agentGrant('agent-1', AGENT_URL), cloud.agentGrant('agent-1', AGENT_URL)])
    const seconds = results.map(result => (result.status === 'rejected' ? (result.reason as { retryIn?: number }).retryIn : undefined))
    expect(seconds.every(wait => wait !== undefined && wait >= 29)).toBe(true)
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy' })
  })

  it('holds the retry after a renewed token when another request took a wait meanwhile', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: Date.now() } }))
    let cloud!: HermesCloud
    let exchanges = 0
    const { fetchImpl } = portal(entry => {
      if (entry.body?.grant_type?.includes('token-exchange')) {
        exchanges += 1
        return json({ error: 'invalid_grant' }, 400)
      }
      if (entry.body?.grant_type === 'refresh_token') {
        // Another dashboard's exchange takes a wait while this token renews.
        ;(cloud as unknown as { exchangeNotBefore: number }).exchangeNotBefore = Date.now() + 30_000
        return json({ access_token: 'portal-access-2', refresh_token: 'portal-refresh-2', expires_in: 3600 })
      }
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy' })
    expect(exchanges).toBe(1)
  })

  it('holds an exchange whose list was read while another request took a wait', async () => {
    const { storage } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: 0 } }))
    let cloud!: HermesCloud
    let other = true
    const { fetchImpl, sent } = portal(entry => {
      if (entry.path === '/api/agents' && other) {
        other = false
        // Another dashboard's exchange takes a wait while this list is out.
        ;(cloud as unknown as { exchangeNotBefore: number }).exchangeNotBefore = Date.now() + 30_000
      }
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toMatchObject({ kind: 'busy' })
    expect(sent.some(s => s.body?.grant_type?.includes('token-exchange'))).toBe(false)
  })

  it('shows nothing for a list that fails after a sign-out (phone issue 4850)', async () => {
    const { storage } = memoryStorage(signedIn())
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (entry.path !== '/api/agents') return undefined
      cloud.signOut()
      return json({ error: 'busy' }, 503)
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    expect(await cloud.status()).toEqual({ signedIn: false })
  })

  it('shows no list that answers after a sign-out (phone issue 4850)', async () => {
    const { storage } = memoryStorage(signedIn())
    let cloud!: HermesCloud
    const { fetchImpl } = portal(entry => {
      if (entry.path === '/api/agents') cloud.signOut()
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    expect(await cloud.status()).toEqual({ signedIn: false })
  })

  it('binds no address from a list that answers after another sign-in (desktop issue 2099)', async () => {
    const { storage, state } = memoryStorage(signedIn({}, { [AGENT_URL]: { agent: 'agent-1', at: 0 } }))
    let cloud!: HermesCloud
    const { fetchImpl, sent } = portal(entry => {
      if (entry.path === '/api/agents') {
        // Account A's list is on its way when the user signs out and signs in as account B.
        cloud.signOut()
        storage.save(signedIn({ access_token: 'access-B', refresh_token: 'refresh-B' }))
      }
      return undefined
    })
    cloud = new HermesCloud({ fetch: fetchImpl, storage, portal: PORTAL })
    await expect(cloud.agentGrant('agent-1', AGENT_URL)).rejects.toBeInstanceOf(CloudError)
    expect(state()?.tokens?.access_token).toBe('access-B')
    expect(state()?.bindings).toBeUndefined()
    expect(sent.some(s => s.body?.grant_type?.includes('token-exchange'))).toBe(false)
  })
})

describe('a Hermes Cloud agent as a dashboard', () => {
  it('signs in with the portal-minted grant and renews it from the portal, never from the dashboard', async () => {
    const store = createHostList(() => {}, { hosts: [], active: null })
    const minted: string[] = []
    const cloudGrant = async (agent: string, url: string) => {
      minted.push(`${agent}@${url}`)
      return { access_token: `agent-${minted.length}`, refresh_token: '', expires_at: minted.length === 1 ? 1 : Math.floor(Date.now() / 1000) + 900, provider: 'hermes-cloud-agent', cloud_agent: agent }
    }
    const requests: { path: string; authorization: string | null }[] = []
    const fetchImpl: Fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname
      requests.push({ path, authorization: new Headers(init.headers).get('authorization') })
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
      return json({ ok: true })
    }
    class Socket extends EventTarget {
      readyState = 0
      constructor() {
        super()
        setTimeout(() => {
          this.readyState = 1
          this.dispatchEvent(new Event('open'))
          this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } }) }))
        }, 0)
      }
      send() {}
      close() {
        this.readyState = 3
      }
    }
    const connection = new Connection({
      fetch: fetchImpl,
      store,
      cloudGrant,
      createSocket: () => new Socket() as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    })
    const result = await connection.signIn({ url: AGENT_URL, method: 'oidc', cloudAgent: 'agent-1' })
    expect(result.ok).toBe(true)
    // The first grant had run out: the next one came from the portal for the same agent and address.
    expect(minted).toEqual([`agent-1@${AGENT_URL}`, `agent-1@${AGENT_URL}`])
    expect(requests.some(r => r.path.startsWith('/auth/native'))).toBe(false)
    expect(store.get?.(AGENT_URL)?.oidc).toMatchObject({ access_token: 'agent-2', cloud_agent: 'agent-1' })
    await connection.http('GET', '/api/a')
    expect(requests.find(r => r.path === '/api/a')?.authorization).toBe('Bearer agent-2')
  })

  it('asks to sign in to Hermes Cloud again when the portal sign-in has ended', async () => {
    const url = AGENT_URL
    const grant = { access_token: 'agent-old', refresh_token: '', expires_at: 1, provider: 'hermes-cloud-agent', cloud_agent: 'agent-1' }
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: grant }], active: url })
    const statuses: { phase: string; error?: string }[] = []
    const connection = new Connection({
      fetch: async () => json({ ok: true }),
      store,
      cloudGrant: async () => {
        throw new CloudError('Your Hermes Cloud sign-in has ended. Sign in to Hermes Cloud again.', 'signIn')
      },
      createSocket: () => new EventTarget() as unknown as WebSocketLike,
      onStatus: status => statuses.push(status),
      onEvent: () => {}
    })
    await connection.restore()
    expect(statuses.at(-1)?.error).toContain('Sign in to Hermes Cloud again')
    expect(store.get?.(url)?.oidc).toBeUndefined()
  })

  it('still asks to sign in to Hermes Cloud on a later launch, once the grant is gone', async () => {
    const url = AGENT_URL
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', cloudAgent: 'agent-1' }], active: url })
    const statuses: { phase: string; error?: string }[] = []
    const connection = new Connection({
      fetch: async () => json({ ok: true }),
      store,
      cloudGrant: async () => {
        throw new Error('not asked')
      },
      createSocket: () => new EventTarget() as unknown as WebSocketLike,
      onStatus: status => statuses.push(status),
      onEvent: () => {}
    })
    await connection.restore()
    expect(statuses.at(-1)?.error).toContain('Sign in to Hermes Cloud again')
  })

  it('drops a Cloud sign-in cancelled while the portal mints its grant', async () => {
    const store = createHostList(() => {}, { hosts: [], active: null })
    let release!: () => void
    const minted = new Promise<void>(resolve => {
      release = resolve
    })
    const connection = new Connection({
      fetch: async () => json({ ok: true }),
      store,
      cloudGrant: async (agent: string) => {
        await minted
        return { access_token: 'agent-bearer', refresh_token: '', expires_at: Math.floor(Date.now() / 1000) + 900, provider: 'hermes-cloud-agent', cloud_agent: agent }
      },
      createSocket: () => new EventTarget() as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    })
    const signingIn = connection.signIn({ url: AGENT_URL, method: 'oidc', cloudAgent: 'agent-1' })
    await new Promise(resolve => setTimeout(resolve, 0))
    connection.cancelSignIn()
    release()
    const result = await signingIn
    expect(result.ok).toBe(false)
    expect(store.get?.(AGENT_URL) ?? undefined).toBeUndefined()
  })

  it('drops a Cloud sign-in cancelled after the grant lands, while it is still dialing', async () => {
    const store = createHostList(() => {}, { hosts: [], active: null })
    let release!: () => void
    const ticketAsked = new Promise<void>(resolve => {
      release = resolve
    })
    let asked!: () => void
    const dialing = new Promise<void>(resolve => {
      asked = resolve
    })
    const connection = new Connection({
      fetch: async input => {
        if (new URL(String(input)).pathname === '/api/auth/ws-ticket') {
          asked()
          await ticketAsked
          return json({ ticket: 'ticket' })
        }
        return json({ ok: true })
      },
      store,
      cloudGrant: async (agent: string) => ({ access_token: 'agent-bearer', refresh_token: '', expires_at: Math.floor(Date.now() / 1000) + 900, provider: 'hermes-cloud-agent', cloud_agent: agent }),
      createSocket: () => new EventTarget() as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    })
    const signingIn = connection.signIn({ url: AGENT_URL, method: 'oidc', cloudAgent: 'agent-1' })
    await dialing
    connection.cancelSignIn()
    release()
    const result = await signingIn
    expect(result.ok).toBe(false)
    expect(store.get?.(AGENT_URL) ?? undefined).toBeUndefined()
  })

  it('keeps a newer Cloud sign-in going when an older sign-in fails meanwhile', async () => {
    const store = createHostList(() => {}, { hosts: [], active: null })
    let loginAsked!: () => void
    const asked = new Promise<void>(resolve => (loginAsked = resolve))
    let refuseLogin!: (response: Response) => void
    const refused = new Promise<Response>(resolve => (refuseLogin = resolve))
    let grantAsked!: () => void
    const grantStarted = new Promise<void>(resolve => (grantAsked = resolve))
    let releaseGrant!: () => void
    const grantReleased = new Promise<void>(resolve => (releaseGrant = resolve))
    const fetchImpl: Fetch = async input => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/password-login') {
        loginAsked()
        return refused
      }
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
      return json({ ok: true })
    }
    const connection = new Connection({
      fetch: fetchImpl,
      store,
      cloudGrant: async (agent: string) => {
        grantAsked()
        await grantReleased
        return { access_token: 'agent-bearer', refresh_token: '', expires_at: Math.floor(Date.now() / 1000) + 900, provider: 'hermes-cloud-agent', cloud_agent: agent }
      },
      createSocket: () => new OpenSocket() as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    })
    expect((await connection.signIn({ url: 'https://one.example', method: 'token', token: 'a' })).ok).toBe(true)
    const older = connection.signIn({ url: 'https://two.example', method: 'password', username: 'eric', password: 'pw' })
    await asked
    const newer = connection.signIn({ url: AGENT_URL, method: 'oidc', cloudAgent: 'agent-1' })
    await grantStarted
    refuseLogin(json({ detail: 'bad password' }, 401))
    expect((await older).ok).toBe(false)
    releaseGrant()
    expect((await newer).ok).toBe(true)
    expect(store.load()?.url).toBe(AGENT_URL)
  })

  it('keeps a newer Cloud sign-in going when an older Edit Connection attempt fails meanwhile', async () => {
    const store = createHostList(() => {}, { hosts: [], active: null })
    let loginAsked!: () => void
    const asked = new Promise<void>(resolve => (loginAsked = resolve))
    let refuseLogin!: (response: Response) => void
    const refused = new Promise<Response>(resolve => (refuseLogin = resolve))
    let grantAsked!: () => void
    const grantStarted = new Promise<void>(resolve => (grantAsked = resolve))
    let releaseGrant!: () => void
    const grantReleased = new Promise<void>(resolve => (releaseGrant = resolve))
    const fetchImpl: Fetch = async input => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/password-login') {
        loginAsked()
        return refused
      }
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
      return json({ ok: true })
    }
    const connection = new Connection({
      fetch: fetchImpl,
      store,
      cloudGrant: async (agent: string) => {
        grantAsked()
        await grantReleased
        return { access_token: 'agent-bearer', refresh_token: '', expires_at: Math.floor(Date.now() / 1000) + 900, provider: 'hermes-cloud-agent', cloud_agent: agent }
      },
      createSocket: () => new OpenSocket() as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    })
    expect((await connection.signIn({ url: 'https://one.example', method: 'token', token: 'a' })).ok).toBe(true)
    const older = connection.editHost('https://one.example', { url: 'https://one.example', method: 'password', username: 'eric', password: 'wrong' })
    await asked
    const newer = connection.signIn({ url: AGENT_URL, method: 'oidc', cloudAgent: 'agent-1' })
    await grantStarted
    refuseLogin(json({ detail: 'bad password' }, 401))
    expect((await older).ok).toBe(false)
    releaseGrant()
    expect((await newer).ok).toBe(true)
    expect(store.load()?.url).toBe(AGENT_URL)
  })
})

/** A dashboard socket that opens and declares session authority, as the app's does. */
class OpenSocket extends EventTarget {
  readyState = 0
  constructor() {
    super()
    setTimeout(() => {
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
      this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } }) }))
    }, 0)
  }
  send() {}
  close() {
    this.readyState = 3
  }
}
