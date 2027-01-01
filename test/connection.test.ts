import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Connection, type SavedConnection } from '../src/main/connection'
import { SESSION_TOKEN_HEADER, type Fetch } from '../src/main/auth'
import { createHostList } from '../src/main/hosts'
import type { ConnectionStatus, GatewayEventMessage, PendingRequest } from '../src/shared/ipc'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'

/** A socket that opens on the next tick and records what's sent. */
class FakeSocket extends EventTarget {
  readyState = 0
  sent: string[] = []
  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
    opens: boolean | 'never' = true,
    /** What gateway.ready adds to its payload, such as Hermes 1.0's resumed_handshake; null: no gateway.ready yet. */
    ready: Record<string, unknown> | null = {}
  ) {
    super()
    // A socket still connecting: it never opens by itself.
    if (opens === 'never') return
    setTimeout(() => {
      if (!opens) {
        this.readyState = 3
        this.dispatchEvent(new Event('error'))
        this.dispatchEvent(Object.assign(new Event('close'), { code: 1006 }))
        return
      }
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
      if (ready) this.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true, replay_epoch: 'e1', change_events: true, ...ready } } })
    }, 0)
  }
  send(text: string) {
    this.sent.push(text)
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1000 }))
  }
  serverSends(frame: unknown) {
    this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(frame) }))
  }
  serverDrops() {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1006 }))
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

const tick = () => new Promise(resolve => setTimeout(resolve, 5))
/** Waits for `done`, up to a second: a busy CI runner can take longer than one tick to open a socket. */
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await tick()
}

function harness(opts: { reply?: (path: string, cookie: string) => Response | Promise<Response> | undefined; ticketsBeforeExpiry?: number; hosts?: boolean; forgetBrowsers?: (url: string) => void; ready?: Record<string, unknown> | null; deviceClosed?: (url: string) => void; windowRequest?: (method: string, params: Record<string, unknown>, id: string) => Promise<Record<string, unknown>> | null; onEvent?: (event: GatewayEventMessage) => void } = {}) {
  let session = 0
  let tickets = 0
  const log: string[] = []
  const sentHeaders: Headers[] = []
  const fetchImpl: Fetch = async (input, init = {}) => {
    const path = new URL(String(input)).pathname
    log.push(path)
    sentHeaders.push(new Headers(init.headers))
    const reply = opts.reply?.(path, new Headers(init.headers).get('Cookie') ?? '')
    if (reply) return reply
    if (path === '/auth/password-login') {
      session++
      return json({ ok: true }, 200, { 'Set-Cookie': `hermes_session=s${session}; Path=/` })
    }
    if (path === '/api/auth/ws-ticket') {
      const cookie = new Headers(init.headers).get('Cookie') ?? ''
      tickets++
      if (opts.ticketsBeforeExpiry !== undefined && tickets > opts.ticketsBeforeExpiry && cookie === 'hermes_session=s1') {
        return json({ detail: 'Not authenticated' }, 401)
      }
      return json({ ticket: `T${tickets}` })
    }
    if (path === '/api/profiles/sessions') return json({ sessions: [] })
    return json({ detail: 'Not Found' }, 404)
  }
  const sockets: FakeSocket[] = []
  const statuses: ConnectionStatus[] = []
  let saved: SavedConnection | null = null
  const timers: (() => void)[] = []
  const requests: PendingRequest[][] = []
  const written: { hosts: string[]; active: string | null }[] = []
  const hostList = createHostList((hosts, active) => written.push({ hosts: hosts.map(h => h.url), active }), { hosts: [], active: null })
  const connection = new Connection({
    fetch: fetchImpl,
    store: opts.hosts ? hostList : { load: () => saved, save: s => (saved = { ...s }), clear: () => (saved = null) },
    createSocket: (url, headers) => {
      const socket = new FakeSocket(url, headers, true, opts.ready)
      sockets.push(socket)
      return socket as unknown as WebSocketLike
    },
    onStatus: s => statuses.push(s),
    onEvent: opts.onEvent ?? (() => undefined),
    onRequests: list => requests.push(list),
    appVersion: '1.2.7',
    ...(opts.forgetBrowsers ? { forgetBrowsers: opts.forgetBrowsers } : {}),
    ...(opts.deviceClosed ? { deviceClosed: opts.deviceClosed } : {}),
    ...(opts.windowRequest ? { windowRequest: opts.windowRequest } : {}),
    setTimeout: fn => timers.push(fn),
    clearTimeout: () => undefined
  })
  return { connection, sockets, statuses, log, sentHeaders, timers, requests, saved: () => saved, written, hostList }
}

/** The refresh handle a logout carried, as Hermes reads it: its session cookie. */
const revokedHandle = (init?: RequestInit) => (new Headers(init?.headers).get('cookie') ?? '').replace(/^hermes_session_rt=/, '')

describe('a queued message Hermes says won’t run', () => {
  it('never reaches what listens for a turn’s end, while the running turn’s own does', async () => {
    const heard: GatewayEventMessage[] = []
    const h = harness({ onEvent: event => heard.push(event) })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    const says = (type: string, seq: number, payload: object) => h.sockets.at(-1)!.serverSends({ jsonrpc: '2.0', method: 'event', params: { type, session_id: 'w-1', seq, payload } })
    says('message.start', 1, {})
    // As gateway/session_authority.py `_settle_cancelled` sends it: a background update a newer one replaced.
    says('message.complete', 2, { text: '', content: '', admission_id: 'adm-2', outcome: 'cancelled' })
    says('message.complete', 3, { text: 'Done.', content: 'Done.', admission_id: 'adm-1', outcome: 'completed', status: 'complete' })
    expect(heard.filter(event => event.session_id === 'w-1').map(event => [event.type, event.seq])).toEqual([['message.start', 1], ['message.withdrawn', 2], ['message.complete', 3]])
    expect(heard.find(event => event.type === 'message.withdrawn')?.payload).toEqual({ admission_id: 'adm-2' })
  })
})

describe('a bot whose CollaborativeIA plugin is off (issue 2429)', () => {
  const login = { url: 'https://h', method: 'password', username: 'eric', password: 'pw' } as const

  it('sends one of its polls’ reads to Hermes, answers the rest as Hermes did, and asks again after Turn On', async () => {
    let on = false
    const h = harness({ reply: path => {
      if (path === '/api/plugins/conduit_push/profiles/plugin') return json({ on: (on = true) })
      if (path.startsWith('/api/plugins/conduit_push/')) return on ? json({ waiting: [] }) : json({ detail: 'Plugin not found' }, 404)
    } })
    await h.connection.signIn(login)
    const asked = () => h.log.filter(path => /conduit_push\/(waiting|feeds)$/.test(path)).length
    const off = { message: 'Plugin not found', code: 404 }
    await expect(h.connection.http('GET', '/api/plugins/conduit_push/waiting?profile=sleepy')).rejects.toMatchObject(off)
    expect(asked()).toBe(1)
    await expect(h.connection.http('GET', '/api/plugins/conduit_push/waiting?profile=sleepy')).rejects.toMatchObject(off)
    await expect(h.connection.http('GET', '/api/plugins/conduit_push/feeds?profile=sleepy')).rejects.toMatchObject(off)
    expect(asked()).toBe(1)
    await h.connection.http('POST', '/api/plugins/conduit_push/profiles/plugin', { name: 'sleepy' })
    await expect(h.connection.http('GET', '/api/plugins/conduit_push/waiting?profile=sleepy')).resolves.toEqual({ waiting: [] })
  })

  it('keeps asking for a route an older plugin doesn’t have', async () => {
    const h = harness({ reply: path => (path === '/api/plugins/conduit_push/feeds' ? json({ detail: 'Not Found' }, 404) : undefined) })
    await h.connection.signIn(login)
    for (let i = 0; i < 2; i++) await expect(h.connection.http('GET', '/api/plugins/conduit_push/feeds?profile=older')).rejects.toMatchObject({ code: 404 })
    expect(h.log.filter(path => path === '/api/plugins/conduit_push/feeds')).toHaveLength(2)
  })
})

describe('dropped dashboard reads', () => {
  const history = '/api/sessions/chat/messages'
  const dropped = new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'UND_ERR_SOCKET' }) })
  const login = { url: 'https://h', method: 'password', username: 'eric', password: 'pw' } as const

  it.each([
    ['GET', history, undefined],
    ['GET', '/api/sessions/chat%20a/messages', undefined],
    ['HEAD', '/api/profiles/sessions', undefined],
    ['POST', '/api/plugins/conduit_push/sessions/latest-preview', { ids: ['chat'] }]
  ] as const)('recovers a dropped %s read with the same credential', async (method, route, body) => {
    const cookies: string[] = []
    const h = harness({ reply: (path, cookie) => {
      if (path !== route) return
      cookies.push(cookie)
      if (cookies.length === 1) throw dropped
      return json({ ok: true })
    } })
    await h.connection.signIn(login)
    await expect(h.connection.http(method, `${route}?profile=work`, body)).resolves.toEqual({ ok: true })
    expect(cookies).toEqual(['hermes_session=s1', 'hermes_session=s1'])
  })

  it('recovers a broken success body once and reports the second failure', async () => {
    let calls = 0
    const h = harness({ reply: path => {
      if (path !== history) return
      if (++calls === 1) return new Response(new ReadableStream({ start(controller) { controller.error(dropped) } }))
      return json({ detail: 'gone' }, 404)
    } })
    await h.connection.signIn(login)
    await expect(h.connection.http('GET', history)).rejects.toMatchObject({ code: 404 })
    expect(calls).toBe(2)
  })

  it('does not repeat a dropped password renewal or a refused request', async () => {
    let renew = false
    const h = harness({ reply: path => {
      if (path === history) return json({}, 401)
      if (renew && path === '/auth/password-login') throw dropped
    } })
    await h.connection.signIn(login)
    renew = true
    await expect(h.connection.http('GET', history)).rejects.toThrow()
    expect(h.log.filter(path => path === history)).toHaveLength(1)
    expect(h.log.filter(path => path === '/auth/password-login')).toHaveLength(2)
  })

  it('does not retry a second drop, a timeout, a write or a GET that can claim work', async () => {
    let failure: unknown = dropped
    let calls = 0
    let target = history
    const h = harness({ reply: path => {
      if (path !== target) return
      calls++
      throw failure
    } })
    await h.connection.signIn(login)
    await expect(h.connection.http('GET', history)).rejects.toBe(dropped)
    expect(calls).toBe(2)
    const single = async (method: string, path: string, body?: unknown) => {
      target = path
      const before = calls
      await expect(h.connection.http(method, path, body)).rejects.toBe(failure)
      expect(calls).toBe(before + 1)
    }
    await single('GET', '/api/plugins/conduit_push/studio/next')
    await single('GET', '/api/auth/ws-ticket')
    await single('POST', '/api/plugins/conduit_push/chats/done', { ids: ['chat'], done: true })
    await single('POST', '/api/plugins/conduit_push/memory/recall', { query: 'hello' })
    await single('GET', '/api/sessions/..%2Fauth/messages')
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) await single(method, history, {})
    failure = Object.assign(new Error(), { code: 'ETIMEDOUT' })
    await single('GET', history)
    failure = new AggregateError([Object.assign(new Error(), { code: 'ECONNRESET' }), failure])
    await single('GET', history)
    failure = new DOMException('cancelled', 'AbortError')
    await single('GET', history)
    failure = new TypeError('fetch failed')
    await single('GET', history)
  })

  it.each(['abort', 'deadline', 'switch', 'logout'])('stops the recovery wait on %s', async action => {
    const h = harness({ reply: path => { if (path === history) throw dropped } })
    await h.connection.signIn(login)
    const stop = new AbortController()
    const pending = h.connection.http('GET', history, undefined, action === 'deadline' ? 50 : 5000, stop.signal)
    const rejected = pending.catch(error => error)
    await tick()
    if (action === 'abort') stop.abort()
    if (action === 'switch') await h.connection.signIn({ ...login, url: 'https://other' })
    if (action === 'logout') h.connection.signOut()
    expect(await rejected).toMatchObject({ name: action === 'abort' ? 'AbortError' : action === 'deadline' ? 'TimeoutError' : 'TypeError' })
    expect(h.log.filter(path => path === history)).toHaveLength(1)
  })
})

describe('the connection', () => {
  it('restores an OIDC host, rotates an expired grant once, and uses the new bearer for tickets and requests', async () => {
    const url = 'https://hermes.example.com'
    const old = { access_token: 'old-access', refresh_token: 'old-refresh', expires_at: 1, provider: 'self-hosted' }
    const next = { access_token: 'new-access', refresh_token: 'new-refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, provider: 'self-hosted' }
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
    const requests: { path: string; authorization: string | null }[] = []
    let refreshes = 0
    let socketHeaders: Record<string, string> = {}
    const fetchImpl: Fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname
      requests.push({ path, authorization: new Headers(init.headers).get('authorization') })
      if (path === '/auth/native/refresh') {
        refreshes++
        return json(next)
      }
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
      return json({ ok: true })
    }
    const connection = new Connection({
      fetch: fetchImpl,
      store,
      createSocket: (socketUrl, headers) => {
        socketHeaders = headers
        return new FakeSocket(socketUrl, headers) as unknown as WebSocketLike
      },
      onStatus: () => {},
      onEvent: () => {}
    })
    await connection.restore()
    await Promise.all([connection.http('GET', '/api/a'), connection.http('GET', '/api/b')])
    expect(refreshes).toBe(1)
    expect(store.get?.(url)?.oidc).toEqual(next)
    expect(requests.filter(r => r.path.startsWith('/api/')).every(r => r.authorization === 'Bearer new-access')).toBe(true)
    expect(socketHeaders.Authorization).toBe('Bearer new-access')
  })
  it('shares a refresh between active and kept connections and persists the rotated grant', async () => {
    const url = 'https://hermes.example.com'
    const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: 1, provider: 'self-hosted' }
    const next = { ...old, access_token: 'new', refresh_token: 'new-refresh', expires_at: Date.now() / 1000 + 3600 }
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
    const pinned = { load: () => store.get?.(url) ?? null, save: (s: SavedConnection) => store.update?.(s), clear: () => {} }
    let refreshes = 0
    const response = Promise.withResolvers<Response>()
    const fetchImpl: Fetch = async input => {
      if (new URL(String(input)).pathname === '/auth/native/refresh') {
        refreshes++
        return response.promise
      }
      return json({ ticket: 'ticket' })
    }
    const deps = {
      fetch: fetchImpl,
      createSocket: (address: string, headers: Record<string, string>) => new FakeSocket(address, headers) as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {}
    }
    const active = new Connection({ ...deps, store })
    const kept = new Connection({ ...deps, store: pinned, oidcStore: store })
    const both = Promise.all([active.restore(), kept.restore()])
    expect(refreshes).toBe(1)
    response.resolve(json(next))
    await both
    expect(store.get?.(url)?.oidc).toEqual(next)
  })

  it('revokes a rotated grant that arrives after sign-out', async () => {
    const url = 'https://hermes.example.com'
    const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: 1, provider: 'self-hosted' }
    const next = { ...old, access_token: 'new', refresh_token: 'new-refresh', expires_at: Date.now() / 1000 + 3600 }
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
    const response = Promise.withResolvers<Response>()
    const revoked: string[] = []
    const fetchImpl: Fetch = async (input, init) => {
      const path = new URL(String(input)).pathname
      if (path === '/auth/native/refresh') return response.promise
      if (path === '/auth/logout') revoked.push(revokedHandle(init))
      return json({})
    }
    const connection = new Connection({
      fetch: fetchImpl, store,
      createSocket: (address, headers) => new FakeSocket(address, headers) as unknown as WebSocketLike,
      onStatus: () => {}, onEvent: () => {}
    })
    const restoring = connection.restore()
    connection.signOut()
    response.resolve(json(next))
    await restoring
    await until(() => revoked.includes('new-refresh'))
    expect(revoked).toEqual(expect.arrayContaining(['old-refresh', 'new-refresh']))
    expect(store.get?.(url)).toBeNull()
  })
  it('uses the newly authenticated account rather than the saved account when signing in again', async () => {
    const url = 'https://hermes.example.com'
    const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: Date.now() / 1000 + 3600, provider: 'self-hosted' }
    const next = { ...old, access_token: 'new', refresh_token: 'new-refresh' }
    const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
    let ticketBearer: string | null = null
    const connection = new Connection({
      store,
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path === '/auth/native/token') return json(next)
        if (path === '/api/auth/ws-ticket') ticketBearer = new Headers(init?.headers).get('authorization')
        return json({ ticket: 'ticket' })
      },
      openExternal: async address => {
        const authorize = new URL(address)
        const callback = new URL(authorize.searchParams.get('redirect_uri')!)
        callback.searchParams.set('state', authorize.searchParams.get('state')!)
        callback.searchParams.set('code', 'new-code')
        await fetch(callback)
      },
      createSocket: (address, headers) => new FakeSocket(address, headers) as unknown as WebSocketLike,
      onStatus: () => {}, onEvent: () => {}
    })
    expect(await connection.signIn({ url, method: 'oidc' })).toEqual({ ok: true })
    expect(ticketBearer).toBe('Bearer new')
    expect(store.get?.(url)?.oidc).toEqual(next)
  })
  it('cancels after token exchange while the initial ticket is pending and revokes the new grant', async () => {
    const url = 'https://hermes.example.com'
    const grant = { access_token: 'new', refresh_token: 'new-refresh', expires_at: Date.now() / 1000 + 3600, provider: 'self-hosted' }
    const store = createHostList(() => {}, { hosts: [], active: null })
    const ticket = Promise.withResolvers<Response>()
    const started = Promise.withResolvers<void>()
    const revoked: string[] = []
    const connection = new Connection({
      store,
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path === '/auth/native/token') return json(grant)
        if (path === '/api/auth/ws-ticket') { started.resolve(); return ticket.promise }
        if (path === '/auth/logout') revoked.push(revokedHandle(init))
        return json({})
      },
      openExternal: async address => {
        const authorize = new URL(address)
        const callback = new URL(authorize.searchParams.get('redirect_uri')!)
        callback.searchParams.set('state', authorize.searchParams.get('state')!)
        callback.searchParams.set('code', 'code')
        await fetch(callback)
      },
      createSocket: (address, headers) => new FakeSocket(address, headers) as unknown as WebSocketLike,
      onStatus: () => {}, onEvent: () => {}
    })
    const signingIn = connection.signIn({ url, method: 'oidc' })
    await started.promise
    connection.cancelSignIn()
    ticket.resolve(json({ ticket: 'ticket' }))
    expect(await signingIn).toMatchObject({ ok: false })
    await until(() => revoked.includes('new-refresh'))
    expect(revoked).toContain('new-refresh')
    expect(store.get?.(url)).toBeNull()
  })

  describe('browser sign-in leftovers (#414, #417)', () => {
    const url = 'https://hermes.example.com'
    const fresh = () => Date.now() / 1000 + 3600
    /** The browser coming back with a code, as the system browser's redirect does. */
    const browserReturns = async (address: string) => {
      const authorize = new URL(address)
      const callback = new URL(authorize.searchParams.get('redirect_uri')!)
      callback.searchParams.set('state', authorize.searchParams.get('state')!)
      callback.searchParams.set('code', 'code')
      await fetch(callback)
    }
    const sockets = () => {
      const made: FakeSocket[] = []
      return { made, create: (address: string, headers: Record<string, string>) => (made.push(new FakeSocket(address, headers)), made.at(-1) as unknown as WebSocketLike) }
    }

    it('ends the sign-in it replaces on Hermes when the same host signs in again', async () => {
      const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const next = { ...old, access_token: 'new', refresh_token: 'new-refresh' }
      const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
      const revoked: string[] = []
      const connection = new Connection({
        store,
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/token') return json(next)
          if (path === '/auth/logout') revoked.push(revokedHandle(init))
          return json({ ticket: 'ticket' })
        },
        openExternal: browserReturns,
        createSocket: sockets().create,
        onStatus: () => {}, onEvent: () => {}
      })
      expect(await connection.signIn({ url, method: 'oidc' })).toEqual({ ok: true })
      await until(() => revoked.length > 0)
      // The displaced grant only: the new one is the sign-in now.
      expect(revoked).toEqual(['old-refresh'])
      expect(store.get?.(url)?.oidc).toEqual(next)
    })

    it("ends the displaced sign-in on Edit Connection, and a removed host's too", async () => {
      const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const other = { access_token: 'o', refresh_token: 'other-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const next = { ...old, access_token: 'new', refresh_token: 'new-refresh' }
      const second = 'https://second.example.com'
      const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }, { url: second, method: 'oidc', oidc: other }], active: url })
      const revoked: string[] = []
      const connection = new Connection({
        store,
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/token') return json(next)
          if (path === '/auth/logout') revoked.push(`${new URL(String(input)).host} ${revokedHandle(init)}`)
          return json({ ticket: 'ticket' })
        },
        openExternal: browserReturns,
        createSocket: sockets().create,
        onStatus: () => {}, onEvent: () => {}
      })
      await connection.restore()
      expect(await connection.editHost(url, { url, method: 'oidc' })).toEqual({ ok: true, url })
      await until(() => revoked.length > 0)
      expect(revoked).toEqual(['hermes.example.com old-refresh'])
      connection.removeHost(second)
      await until(() => revoked.length > 1)
      expect(revoked).toContain('second.example.com other-refresh')
      expect(store.get?.(second)).toBeNull()
    })

    it('opens the host that was open again when a browser sign-in to another is cancelled', async () => {
      const store = createHostList(() => {}, { hosts: [], active: null })
      const made = sockets()
      const opened = Promise.withResolvers<void>()
      const connection = new Connection({
        store,
        fetch: async () => json({ ticket: 'ticket' }),
        // The browser is out and never comes back.
        openExternal: async () => opened.resolve(),
        createSocket: made.create,
        onStatus: () => {}, onEvent: () => {}
      })
      await connection.signIn({ url: 'https://one.example.com', method: 'token', token: 'a' })
      await until(() => connection.current().phase === 'open')
      const signingIn = connection.signIn({ url, method: 'oidc' })
      await opened.promise
      connection.cancelSignIn()
      expect(await signingIn).toMatchObject({ ok: false })
      await until(() => made.made.length === 2 && made.made[1]!.readyState === 1)
      // A live socket again, not an "open" left over a closed one.
      expect(connection.current()).toMatchObject({ phase: 'open', url: 'https://one.example.com' })
      expect(made.made[0]!.readyState).toBe(3)
      expect(made.made[1]!.readyState).toBe(1)
    })

    it('says signed out when a first sign-in is cancelled after the browser returned', async () => {
      const grant = { access_token: 'new', refresh_token: 'new-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const store = createHostList(() => {}, { hosts: [], active: null })
      const ticket = Promise.withResolvers<Response>()
      const started = Promise.withResolvers<void>()
      const statuses: ConnectionStatus[] = []
      const connection = new Connection({
        store,
        fetch: async input => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/token') return json(grant)
          if (path === '/api/auth/ws-ticket') { started.resolve(); return ticket.promise }
          return json({})
        },
        openExternal: browserReturns,
        createSocket: sockets().create,
        onStatus: status => statuses.push(status), onEvent: () => {}
      })
      const signingIn = connection.signIn({ url, method: 'oidc' })
      await started.promise
      expect(connection.current().phase).toBe('connecting')
      connection.cancelSignIn()
      expect(connection.current().phase).toBe('signed-out')
      ticket.resolve(json({ ticket: 'ticket' }))
      expect(await signingIn).toMatchObject({ ok: false })
      expect(connection.current()).toMatchObject({ phase: 'signed-out' })
      expect(connection.current().url).toBeUndefined()
    })

    it('leaves no socket behind when the sign-in is cancelled while its socket connects', async () => {
      const grant = { access_token: 'new', refresh_token: 'new-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const store = createHostList(() => {}, { hosts: [], active: null })
      /** A socket still connecting: it never opens by itself. */
      class HeldSocket extends EventTarget {
        readyState = 0
        send() {}
        close() {
          if (this.readyState === 3) return
          this.readyState = 3
          this.dispatchEvent(Object.assign(new Event('close'), { code: 1000 }))
        }
      }
      const made: HeldSocket[] = []
      const connection = new Connection({
        store,
        fetch: async input => (new URL(String(input)).pathname === '/auth/native/token' ? json(grant) : json({ ticket: 'ticket' })),
        openExternal: browserReturns,
        createSocket: () => (made.push(new HeldSocket()), made.at(-1) as unknown as WebSocketLike),
        onStatus: () => {}, onEvent: () => {}
      })
      const signingIn = connection.signIn({ url, method: 'oidc' })
      await until(() => made.length > 0)
      expect(made).toHaveLength(1)
      connection.cancelSignIn()
      expect(await signingIn).toMatchObject({ ok: false })
      await tick()
      expect(made.every(socket => socket.readyState === 3)).toBe(true)
      expect(connection.current().phase).toBe('signed-out')
      expect(store.get?.(url)).toBeNull()
    })

    it('asks to sign in again as soon as a refresh is refused while the host is open', async () => {
      const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
      const made = sockets()
      let refused = false
      const connection = new Connection({
        store,
        fetch: async input => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/refresh') return json({ detail: 'revoked' }, 401)
          if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
          // Hermes stops taking the access token.
          return refused ? json({ detail: 'expired' }, 401) : json({ ok: true })
        },
        createSocket: made.create,
        onStatus: () => {}, onEvent: () => {}
      })
      await connection.restore()
      await until(() => connection.current().phase === 'open')
      refused = true
      await expect(connection.http('GET', '/api/a')).rejects.toThrow('Sign in again')
      expect(connection.current()).toMatchObject({ phase: 'failed', url, error: 'Hermes signed this computer out. Sign in again.' })
      expect(made.made[0]!.readyState).toBe(3)
      expect(store.get?.(url)?.oidc).toBeUndefined()
    })

    it('refreshes once and sends a read again when Hermes refuses the access token', async () => {
      const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const next = { ...old, access_token: 'new', refresh_token: 'new-refresh' }
      const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
      const bearers: (string | null)[] = []
      let refreshes = 0
      const connection = new Connection({
        store,
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/refresh') { refreshes++; return json(next) }
          if (path === '/api/auth/ws-ticket') return json({ ticket: 'ticket' })
          const bearer = new Headers(init?.headers).get('authorization')
          bearers.push(bearer)
          return bearer === 'Bearer new' ? json({ ok: true }) : json({ detail: 'expired' }, 401)
        },
        createSocket: sockets().create,
        onStatus: () => {}, onEvent: () => {}
      })
      await connection.restore()
      await until(() => connection.current().phase === 'open')
      expect(await connection.http('GET', '/api/a')).toEqual({ ok: true })
      expect(bearers).toEqual(['Bearer old', 'Bearer new'])
      expect(refreshes).toBe(1)
      expect(store.get?.(url)?.oidc).toEqual(next)
      expect(connection.current().phase).toBe('open')
    })

    it('mints the socket ticket again after a refresh when the first bearer is refused', async () => {
      const old = { access_token: 'old', refresh_token: 'old-refresh', expires_at: fresh(), provider: 'self-hosted' }
      const next = { ...old, access_token: 'new', refresh_token: 'new-refresh' }
      const store = createHostList(() => {}, { hosts: [{ url, method: 'oidc', oidc: old }], active: url })
      const tickets: (string | null)[] = []
      const connection = new Connection({
        store,
        fetch: async (input, init) => {
          const path = new URL(String(input)).pathname
          if (path === '/auth/native/refresh') return json(next)
          if (path === '/api/auth/ws-ticket') {
            const bearer = new Headers(init?.headers).get('authorization')
            tickets.push(bearer)
            return bearer === 'Bearer new' ? json({ ticket: 'ticket' }) : json({ detail: 'expired' }, 401)
          }
          return json({ ok: true })
        },
        createSocket: sockets().create,
        onStatus: () => {}, onEvent: () => {}
      })
      await connection.restore()
      await until(() => connection.current().phase === 'open')
      expect(tickets).toEqual(['Bearer old', 'Bearer new'])
      expect(connection.current().phase).toBe('open')
    })
  })

  it('signs in with a password and opens the socket with a ticket and the cookie', async () => {
    const h = harness()
    const result = await h.connection.signIn({ url: 'https://hermes.example.com/', method: 'password', username: 'eric', password: 'pw' })
    expect(result).toEqual({ ok: true })
    await tick()
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0]!.url).toBe('wss://hermes.example.com/api/ws?ticket=T1')
    expect(h.sockets[0]!.headers).toEqual({ 'X-Conduit-Client': 'conduit', 'X-Conduit-Platform': 'desktop', Cookie: 'hermes_session=s1' })
    expect(h.connection.current()).toMatchObject({ phase: 'open', hostLabel: 'hermes.example.com', username: 'eric', sessionAuthority: true })
    expect(h.saved()).toMatchObject({ url: 'https://hermes.example.com', method: 'password', password: 'pw', cookies: { hermes_session: 's1' } })
    // It says it answers server requests, as Hermes' own clients do.
    expect(h.sockets[0]!.sent.some(f => f.includes('client.capabilities'))).toBe(true)
  })

  it('says it is Conduit on a computer, in a call of its own (issue 2671)', async () => {
    for (const ready of [undefined, { resumed_handshake: true }]) {
      const h = harness({ ready })
      await h.connection.signIn({ url: 'https://hermes.example.com', method: 'password', username: 'eric', password: 'pw' })
      const said = () => h.sockets[0]!.sent.map(f => JSON.parse(f) as { method: string; params?: object }).filter(f => f.method === 'client.capabilities' && 'client' in (f.params ?? {}))
      await until(() => said().length > 0)
      expect(said().map(f => f.params)).toEqual([{ client: { name: 'conduit-desktop', version: '1.2.7', kind: 'desktop' } }])
    }
  })

  it('opens with client.hello on a Hermes that offers it, and with client.capabilities on the same socket when hello is refused', async () => {
    const h = harness({ ready: { resumed_handshake: true } })
    expect(await h.connection.signIn({ url: 'https://hermes.example.com', method: 'password', username: 'eric', password: 'pw' })).toEqual({ ok: true })
    const socket = h.sockets[0]!
    const frames = () => socket.sent.map(f => JSON.parse(f) as { id: string; method: string })
    await until(() => frames().some(f => f.method === 'client.hello'))
    expect(frames()[0]!.method).toBe('client.hello')
    expect(frames().some(f => f.method === 'client.capabilities' && 'server_requests' in ((f as { params?: object }).params ?? {}))).toBe(false)
    // A Hermes that advertised it but can't answer: the legacy probe follows, with no redial.
    socket.serverSends({ jsonrpc: '2.0', id: frames()[0]!.id, error: { code: -32601, message: 'Method not found' } })
    await until(() => frames().some(f => f.method === 'client.capabilities' && 'server_requests' in ((f as { params?: object }).params ?? {})))
    expect(frames().some(f => f.method === 'client.capabilities' && 'server_requests' in ((f as { params?: object }).params ?? {}))).toBe(true)
    expect(h.sockets).toHaveLength(1)
    expect(h.connection.current().phase).toBe('open')
  })

  it('brings waiting cards back from a client.hello answer, with no second socket and no legacy probe (issue 1495)', async () => {
    const h = harness({ ready: { resumed_handshake: true } })
    expect(await h.connection.signIn({ url: 'https://hermes.example.com', method: 'password', username: 'eric', password: 'pw' })).toEqual({ ok: true })
    const socket = h.sockets[0]!
    const frames = () => socket.sent.map(f => JSON.parse(f) as { id: string; method: string; params?: object })
    await until(() => frames().some(f => f.method === 'client.hello'))
    expect(h.connection.requests()).toEqual([])
    // Hermes 1.0 answers with what the legacy probe and the replay used to bring, in one result.
    socket.serverSends({
      jsonrpc: '2.0',
      id: frames()[0]!.id,
      result: {
        capabilities_result: { server_requests: ['approval', 'clarify'] },
        skin_etag: 'e1',
        per_session_replay: true,
        open_requests: [
          { id: 'srq-21', method: 'approval', params: { session_id: 'live-1', command: 'ls' } },
          { id: 'srq-22', method: 'clarify', params: { session_id: 'live-2', questions: [{ qid: 'q1', question: 'Which?', choices: ['A'] }] } }
        ]
      }
    })
    await until(() => h.connection.requests().length === 2)
    expect(h.connection.requests()).toEqual([
      expect.objectContaining({ id: 'srq-21', method: 'approval', sessionId: 'live-1' }),
      expect.objectContaining({ id: 'srq-22', method: 'clarify', sessionId: 'live-2' })
    ])
    expect(h.requests.at(-1)!.map(r => r.id)).toEqual(['srq-21', 'srq-22'])
    expect(frames().some(f => f.method === 'client.capabilities' && 'server_requests' in (f.params ?? {}))).toBe(false)
    expect(h.sockets).toHaveLength(1)
    expect(h.connection.current().phase).toBe('open')
  })

  it('sends a proxy’s headers on every request and the socket, over HTTPS only', async () => {
    const h = harness()
    const headers = { 'CF-Access-Client-Id': 'id.access', 'CF-Access-Client-Secret': 'shh', 'X-Pangolin': 'p' }
    expect(await h.connection.signIn({ url: 'https://hermes.example.com', method: 'password', username: 'eric', password: 'pw', headers })).toEqual({ ok: true })
    await tick()
    for (const sent of h.sentHeaders) {
      expect(sent.get('CF-Access-Client-Id')).toBe('id.access')
      expect(sent.get('X-Pangolin')).toBe('p')
    }
    expect(h.sockets[0]!.headers).toMatchObject({ 'CF-Access-Client-Secret': 'shh', Cookie: 'hermes_session=s1' })
    expect(h.saved()?.headers).toEqual(headers)
    await h.connection.http('GET', '/api/profiles/sessions')
    expect(h.sentHeaders.at(-1)!.get('CF-Access-Client-Secret')).toBe('shh')

    // Plain http never carries them, so it says so rather than dropping them.
    const plain = harness()
    expect(await plain.connection.signIn({ url: 'http://192.168.1.20:9119', method: 'password', username: 'eric', password: 'pw', headers })).toEqual({
      ok: false,
      error: 'Extra headers are only sent over HTTPS. Enter an https:// server address first.'
    })
    expect(plain.log).toEqual([])
  })

  it('refuses headers Conduit sets itself, or half a Cloudflare token', async () => {
    const h = harness()
    expect(await h.connection.signIn({ url: 'https://h', method: 'token', token: 't', headers: { Cookie: 'x' } })).toMatchObject({ ok: false })
    expect(await h.connection.signIn({ url: 'https://h', method: 'token', token: 't', headers: { 'CF-Access-Client-Id': 'id' } })).toMatchObject({
      ok: false,
      error: 'A Cloudflare Access service token needs both its client ID and its secret.'
    })
    expect(await h.connection.signIn({ url: 'https://h', method: 'token', token: 't', headers: { 'Bad Name': 'v' } })).toMatchObject({ ok: false })
    expect(h.saved()).toBeNull()
  })

  it('redials after a drop, signing in again when the session ran out', async () => {
    const h = harness({ ticketsBeforeExpiry: 1 })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await tick()
    h.sockets[0]!.serverDrops()
    expect(h.connection.current().phase).toBe('reconnecting')
    expect(h.timers).toHaveLength(1)
    h.timers[0]!()
    await tick()
    await tick()
    expect(h.log).toEqual(['/auth/password-login', '/api/auth/ws-ticket', '/api/auth/ws-ticket', '/auth/password-login', '/api/auth/ws-ticket'])
    expect(h.sockets).toHaveLength(2)
    expect(h.sockets[1]!.url).toBe('wss://h/api/ws?ticket=T3')
    expect(h.sockets[1]!.headers.Cookie).toBe('hermes_session=s2')
    expect(h.connection.current().phase).toBe('open')
    expect(h.saved()?.cookies).toEqual({ hermes_session: 's2' })
  })

  it('keeps a silent password renewal for subsequent requests without reopening the socket', async () => {
    let expired = false
    let renewals = 0
    const h = harness({ reply: (path, cookie) => {
      if (path !== '/api/read') return
      const response = json({ ok: true })
      if (expired && cookie.includes('hermes_session=s1')) {
        renewals++
        response.headers.append('Set-Cookie', 'hermes_session=fresh; HttpOnly')
        response.headers.append('Set-Cookie', 'hermes_session_rt=rotated; HttpOnly')
      }
      return response
    } })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    for (let i = 0; i < 20; i++) await h.connection.http('GET', '/api/read')
    expect(renewals).toBe(0)
    expired = true
    for (let i = 0; i < 20; i++) await h.connection.http('GET', '/api/read')
    expect(renewals).toBe(1)
    expect(h.saved()?.cookies).toEqual({ hermes_session: 'fresh', hermes_session_rt: 'rotated' })
    expect(h.sentHeaders.at(-1)?.get('Cookie')).toContain('hermes_session_rt=rotated')
    expect(h.sockets).toHaveLength(1)
  })

  it('keeps cookies from a password retry, not the 401 or an older in-flight response', async () => {
    let release!: (response: Response) => void
    const slow = new Promise<Response>(resolve => { release = resolve })
    const h = harness({ reply: (path, cookie) => {
      if (path === '/api/slow') return slow
      if (path === '/api/retry') return cookie === 'hermes_session=s1'
        ? json({}, 401, { 'Set-Cookie': 'hermes_session=; Max-Age=0' })
        : json({ cookie }, 200, { 'Set-Cookie': 'hermes_session=fresh' })
    } })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    const pending = h.connection.http('GET', '/api/slow')
    expect(await h.connection.http('GET', '/api/retry')).toEqual({ cookie: 'hermes_session=s2' })
    release(json({}, 200, { 'Set-Cookie': 'hermes_session=stale' }))
    await pending
    expect(h.saved()?.cookies).toEqual({ hermes_session: 'fresh' })
  })

  it.each(['logout', 'switch'])('ignores successful password replies after %s', async action => {
    let release!: (response: Response) => void
    const slow = new Promise<Response>(resolve => { release = resolve })
    const h = harness({ reply: path => path === '/api/slow' ? slow : undefined })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    const pending = h.connection.http('GET', '/api/slow')
    if (action === 'logout') h.connection.signOut()
    else await h.connection.signIn({ url: 'https://other', method: 'password', username: 'eric', password: 'pw' })
    release(json({}, 200, { 'Set-Cookie': 'hermes_session=stale' }))
    await pending
    if (action === 'logout') expect(h.saved()).toBeNull()
    else expect(h.saved()).toMatchObject({ url: 'https://other', cookies: { hermes_session: 's2' } })
  })

  it('does not let a delayed ticket undo a successful HTTP renewal or accept a foreign redirect cookie', async () => {
    let release!: (response: Response) => void
    const slow = new Promise<Response>(resolve => { release = resolve })
    let delayTicket = false
    const h = harness({ reply: path => {
      if (delayTicket && path === '/api/auth/ws-ticket') return slow
      if (path === '/api/read') return json({}, 200, { 'Set-Cookie': 'hermes_session=fresh' })
      if (path === '/api/redirect') {
        const foreign = json({}, 200, { 'Set-Cookie': 'hermes_session=foreign' })
        return Object.defineProperty(foreign, 'url', { value: 'https://other/destination' })
      }
    } })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    delayTicket = true
    const pending = h.connection.openSocket('/api/plugins/example')
    await h.connection.http('GET', '/api/read')
    release(json({ ticket: 'T' }))
    await pending
    expect(h.sockets.at(-1)?.headers.Cookie).toBe('hermes_session=fresh')
    await h.connection.http('GET', '/api/redirect')
    expect(h.saved()?.cookies).toEqual({ hermes_session: 'fresh' })
  })

  it.each(['logout', 'switch'])('does not send a request again when %s interrupts its password renewal', async action => {
    let release!: (response: Response) => void
    const held = new Promise<Response>(resolve => { release = resolve })
    let holdLogin = false
    const h = harness({ reply: (path, cookie) => {
      if (holdLogin && path === '/auth/password-login') return held
      if (path === '/api/write') return cookie.includes('hermes_session=s1') ? json({ detail: 'invalid_or_expired_session' }, 401) : json({ ok: true })
    } })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await until(() => h.connection.current().phase === 'open')
    holdLogin = true
    const pending = h.connection.http('POST', '/api/write', { x: 1 })
    await until(() => h.log.filter(path => path === '/auth/password-login').length === 2)
    if (action === 'logout') h.connection.signOut()
    else {
      holdLogin = false
      await h.connection.signIn({ url: 'https://other', method: 'password', username: 'eric', password: 'pw' })
    }
    release(json({ ok: true }, 200, { 'Set-Cookie': 'hermes_session=renewed' }))
    await expect(pending).rejects.toMatchObject({ code: 401 })
    expect(h.log.filter(path => path === '/api/write')).toHaveLength(1)
    if (action === 'logout') expect(h.saved()).toBeNull()
    else expect(h.saved()).toMatchObject({ url: 'https://other', cookies: { hermes_session: 's2' } })
  })

  it.each(['logout', 'switch'])('mints no socket ticket on the old host when %s interrupts a password renewal', async action => {
    let release!: (response: Response) => void
    const held = new Promise<Response>(resolve => { release = resolve })
    let holdLogin = false
    let expired = false
    const h = harness({ reply: (path, cookie) => {
      if (holdLogin && path === '/auth/password-login') return held
      if (expired && path === '/api/auth/ws-ticket' && cookie.includes('hermes_session=s1')) return json({ detail: 'invalid_or_expired_session' }, 401)
    } })
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await until(() => h.connection.current().phase === 'open')
    expired = true
    holdLogin = true
    const pending = h.connection.openSocket('/api/plugins/example')
    await until(() => h.log.filter(path => path === '/auth/password-login').length === 2)
    if (action === 'logout') h.connection.signOut()
    else {
      holdLogin = false
      await h.connection.signIn({ url: 'https://other', method: 'password', username: 'eric', password: 'pw' })
    }
    release(json({ ok: true }, 200, { 'Set-Cookie': 'hermes_session=renewed' }))
    await expect(pending).rejects.toThrow()
    expect(h.sentHeaders.filter(headers => (headers.get('Cookie') ?? '').includes('renewed'))).toHaveLength(0)
    expect(h.sockets.filter(socket => socket.url.startsWith('wss://h/'))).toHaveLength(1)
    if (action === 'logout') expect(h.saved()).toBeNull()
    else expect(h.saved()).toMatchObject({ url: 'https://other', cookies: { hermes_session: 's2' } })
  })

  it('signs in once for the requests a restart refused together, and sends each again with the new session', async () => {
    let session = 0
    let live = ''
    let signedIn = () => {}
    let renewed = new Promise<void>(resolve => (signedIn = resolve))
    const log: string[] = []
    const fetchImpl: Fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname
      log.push(path)
      if (path === '/auth/password-login') {
        await tick()
        live = `s${++session}`
        signedIn()
        return json({ ok: true }, 200, { 'Set-Cookie': `hermes_session=${live}; Path=/` })
      }
      const cookie = new Headers(init.headers).get('Cookie') ?? ''
      // A slow answer: refused with the old cookies, but only once the others' sign-in has finished.
      if (path === '/api/slow' && cookie !== `hermes_session=${live}`) {
        await renewed
        await tick()
        return json({ detail: 'invalid_or_expired_session' }, 401)
      }
      if (cookie !== `hermes_session=${live}`) return json({ detail: 'invalid_or_expired_session' }, 401)
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'T' })
      if (path === '/api/profiles/sessions') return json({ sessions: [] })
      return json({ ok: path })
    }
    let saved: SavedConnection | null = null
    const connection = new Connection({
      fetch: fetchImpl,
      store: { load: () => saved, save: s => (saved = { ...s }), clear: () => (saved = null) },
      createSocket: (url, headers) => new FakeSocket(url, headers) as unknown as WebSocketLike,
      onStatus: () => undefined,
      onEvent: () => undefined,
      onRequests: () => undefined,
      setTimeout: () => undefined,
      clearTimeout: () => undefined
    })
    await connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await until(() => connection.current().phase === 'open')
    // The gateway restarted with a new sign-in key: every cookie it gave out is dead.
    live = 'restarted'
    renewed = new Promise<void>(resolve => (signedIn = resolve))
    log.length = 0
    // `/api/slow` is refused with the old cookies after the others' sign-in finished: it goes again without another.
    const answers = await Promise.all(['/api/a', '/api/b', '/api/c', '/api/d', '/api/slow'].map(path => connection.http('GET', path)))
    expect(answers).toEqual([{ ok: '/api/a' }, { ok: '/api/b' }, { ok: '/api/c' }, { ok: '/api/d' }, { ok: '/api/slow' }])
    expect(log.filter(path => path === '/auth/password-login')).toHaveLength(1)
    expect(log.filter(path => path === '/api/slow')).toHaveLength(2)
    expect(saved!.cookies).toEqual({ hermes_session: 's2' })
  })

  it('shares one sign-in between a redial and a request refused together', async () => {
    let session = 0
    let live = ''
    const log: string[] = []
    const fetchImpl: Fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname
      log.push(path)
      if (path === '/auth/password-login') {
        await tick()
        live = `s${++session}`
        return json({ ok: true }, 200, { 'Set-Cookie': `hermes_session=${live}; Path=/` })
      }
      const cookie = new Headers(init.headers).get('Cookie') ?? ''
      if (cookie !== `hermes_session=${live}`) return json({ detail: 'invalid_or_expired_session' }, 401)
      if (path === '/api/auth/ws-ticket') return json({ ticket: `T${session}` })
      if (path === '/api/profiles/sessions') return json({ sessions: [] })
      return json({ ok: path })
    }
    const sockets: FakeSocket[] = []
    const timers: (() => void)[] = []
    let saved: SavedConnection | null = null
    const connection = new Connection({
      fetch: fetchImpl,
      store: { load: () => saved, save: s => (saved = { ...s }), clear: () => (saved = null) },
      createSocket: (url, headers) => {
        const socket = new FakeSocket(url, headers)
        sockets.push(socket)
        return socket as unknown as WebSocketLike
      },
      onStatus: () => undefined,
      onEvent: () => undefined,
      onRequests: () => undefined,
      setTimeout: fn => timers.push(fn),
      clearTimeout: () => undefined
    })
    await connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await until(() => connection.current().phase === 'open')
    // The gateway restarted with a new sign-in key: the socket drops and every cookie is dead.
    live = 'restarted'
    sockets[0]!.serverDrops()
    log.length = 0
    timers.at(-1)!()
    expect(await connection.http('GET', '/api/a')).toEqual({ ok: '/api/a' })
    await until(() => connection.current().phase === 'open')
    expect(log.filter(path => path === '/auth/password-login')).toHaveLength(1)
    expect(sockets.at(-1)!.headers.Cookie).toBe('hermes_session=s2')
  })

  it('doesn’t sign in again with the password of a host signed out of while its request was out', async () => {
    let session = 0
    let live = ''
    let answer = () => {}
    const log: string[] = []
    const fetchImpl: Fetch = async input => {
      const path = new URL(String(input)).pathname
      log.push(path)
      if (path === '/auth/password-login') {
        live = `s${++session}`
        return json({ ok: true }, 200, { 'Set-Cookie': `hermes_session=${live}; Path=/` })
      }
      if (path === '/api/slow') {
        await new Promise<void>(resolve => (answer = resolve))
        return json({ detail: 'invalid_or_expired_session' }, 401)
      }
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'T' })
      if (path === '/api/profiles/sessions') return json({ sessions: [] })
      return json({ ok: path })
    }
    let saved: SavedConnection | null = null
    const connection = new Connection({
      fetch: fetchImpl,
      store: { load: () => saved, save: s => (saved = { ...s }), clear: () => (saved = null) },
      createSocket: (url, headers) => new FakeSocket(url, headers) as unknown as WebSocketLike,
      onStatus: () => undefined,
      onEvent: () => undefined,
      onRequests: () => undefined,
      setTimeout: () => undefined,
      clearTimeout: () => undefined
    })
    await connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await until(() => connection.current().phase === 'open')
    const slow = connection.http('GET', '/api/slow')
    await until(() => log.includes('/api/slow'))
    connection.signOut()
    log.length = 0
    answer()
    await expect(slow).rejects.toThrow()
    expect(log).not.toContain('/auth/password-login')
  })

  it('refuses a wrong password without saving anything', async () => {
    const h = harness()
    const result = await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: '' })
    expect(result).toEqual({ ok: false, error: 'Enter your user name and password.' })
    expect(h.saved()).toBeNull()
  })

  it('signs out: closes the socket and forgets the sign-in', async () => {
    const h = harness()
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    expect(h.sockets[0]!.url).toBe('wss://h/api/ws?token=tok')
    h.connection.signOut()
    expect(h.sockets[0]!.readyState).toBe(3)
    expect(h.saved()).toBeNull()
    expect(h.connection.current()).toEqual({ phase: 'signed-out', hosts: [] })
    await expect(h.connection.rpc('session.list')).rejects.toThrow('Not connected')
  })

  it('makes REST calls with the sign-in, only under /api/', async () => {
    const h = harness()
    await h.connection.signIn({ url: 'https://h', method: 'password', username: 'eric', password: 'pw' })
    await expect(h.connection.http('GET', '/api/profiles/sessions?limit=1')).resolves.toEqual({ sessions: [] })
    await expect(h.connection.http('GET', '/auth/logout')).rejects.toThrow('Only dashboard API paths')
  })
})

describe('Needs you requests', () => {
  async function open() {
    const h = harness()
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    return h
  }
  const sentFrames = (socket: FakeSocket) => socket.sent.map(f => JSON.parse(f) as Record<string, unknown>)

  it('holds an approval until it is answered, then sends the choice back', async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends({ jsonrpc: '2.0', id: 'srq-1', method: 'approval', params: { session_id: 'live-1', command: 'rm -rf build', description: 'Delete the build folder', choices: ['once', 'deny'] } })
    expect(h.connection.requests()).toEqual([
      expect.objectContaining({ id: 'srq-1', method: 'approval', sessionId: 'live-1', params: { command: 'rm -rf build', description: 'Delete the build folder', choices: ['once', 'deny'] } })
    ])
    expect(h.requests.at(-1)).toHaveLength(1)
    await expect(h.connection.answerRequest('srq-1', { choice: 'once' })).resolves.toBe(true)
    expect(sentFrames(socket)).toContainEqual({ jsonrpc: '2.0', id: 'srq-1', result: { choice: 'once' } })
    expect(h.connection.requests()).toEqual([])
    await expect(h.connection.answerRequest('srq-1', { choice: 'deny' })).resolves.toBe(false)
  })

  it('drops a request the gateway withdraws', async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends({ jsonrpc: '2.0', id: 'srq-2', method: 'clarify', params: { session_id: 'live-1', questions: [{ qid: 'q1', question: 'Which?', choices: ['A'], multi_select: false }] } })
    expect(h.connection.requests()).toHaveLength(1)
    socket.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'request.cancel', session_id: 'live-1', payload: { id: 'srq-2', method: 'clarify', reason: 'answered elsewhere' } } })
    expect(h.connection.requests()).toEqual([])
  })

  it('leaves other kinds of request to the clients that show them', async () => {
    const h = await open()
    h.sockets[0]!.serverSends({ jsonrpc: '2.0', id: 'srq-3', method: 'theme.pick', params: { session_id: 'live-1' } })
    expect(h.connection.requests()).toEqual([])
    // Not answered as unhandled, which would tell Hermes no client can answer it.
    expect(sentFrames(h.sockets[0]!).some(f => f.id === 'srq-3' && (f.error as { code?: number } | undefined)?.code === -32601)).toBe(false)
  })

  /** Answers the call `method` the connection sent last, with `reply` (a result, or `{ error }`). */
  async function replyTo(socket: FakeSocket, method: string, reply: unknown) {
    await until(() => sentFrames(socket).some(f => f.method === method))
    const frame = sentFrames(socket).filter(f => f.method === method).at(-1)!
    const error = (reply as { error?: unknown } | null)?.error
    socket.serverSends(error ? { jsonrpc: '2.0', id: frame.id, error } : { jsonrpc: '2.0', id: frame.id, result: reply })
    return frame.params as Record<string, unknown>
  }
  const event = (type: string, payload: unknown, sessionId = 'live-1') => ({ jsonrpc: '2.0', method: 'event', params: { type, session_id: sessionId, payload } })

  it('names a submission_id on every prompt.submit to a gateway that owns its sessions, keeping one the caller named', async () => {
    const h = await open()
    const socket = h.sockets[0]!
    // A Studio poke, a call's background job, a follow-up: none names one, and such a gateway refuses that as invalid_params.
    const hidden = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'changes wait', display_kind: 'hidden' })
    const sent = await replyTo(socket, 'prompt.submit', { status: 'queued' })
    await hidden
    expect(sent).toMatchObject({ session_id: 'live-1', text: 'changes wait', display_kind: 'hidden' })
    expect(sent.submission_id).toMatch(/^[0-9a-f-]{36}$/)
    // The chat's own send names its own, which the queue keeps.
    const own = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'hi', submission_id: 'mine' })
    expect((await replyTo(socket, 'prompt.submit', { status: 'queued' })).submission_id).toBe('mine')
    await own
    // Other calls are left as they were.
    const listed = h.connection.rpc('session.list', {})
    expect(await replyTo(socket, 'session.list', { sessions: [] })).toEqual({})
    await listed
  })

  it('holds a prompt.submit sent before gateway.ready until it says whether the gateway owns its sessions', async () => {
    const h = harness({ ready: null })
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    const socket = h.sockets[0]!
    const asked = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'hi', submission_id: '' })
    await tick()
    expect(sentFrames(socket).some(f => f.method === 'prompt.submit')).toBe(false)
    socket.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } })
    // an empty id is no id
    expect((await replyTo(socket, 'prompt.submit', { status: 'queued' })).submission_id).toMatch(/^[0-9a-f-]{36}$/)
    await asked
  })

  it('waits only once for a Hermes that sends no gateway.ready, then sends as it is', async () => {
    const h = harness({ ready: null })
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    const socket = h.sockets[0]!
    const before = h.timers.length
    const one = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'one' }).catch(() => {})
    await tick()
    expect(sentFrames(socket).filter(f => f.method === 'prompt.submit')).toHaveLength(0)
    // the ready wait (READY_WAIT_MS) runs out
    for (const fire of h.timers.slice(before)) fire()
    await until(() => sentFrames(socket).some(f => f.method === 'prompt.submit'))
    const two = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'two' }).catch(() => {})
    await until(() => sentFrames(socket).filter(f => f.method === 'prompt.submit').length === 2)
    const sent = sentFrames(socket).filter(f => f.method === 'prompt.submit').map(f => f.params as Record<string, unknown>)
    expect(sent).toEqual([{ session_id: 'live-1', text: 'one' }, { session_id: 'live-1', text: 'two' }])
    void one
    void two
  })

  it('never sends a held prompt.submit on the socket that replaced the one it waited on', async () => {
    const h = harness({ ready: null })
    await h.connection.signIn({ url: 'https://one.example', method: 'token', token: 'tok' })
    await tick()
    const held = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'for one' })
    await tick()
    await h.connection.signIn({ url: 'https://two.example', method: 'token', token: 'tok' })
    await until(() => h.sockets.length === 2)
    await tick()
    const second = h.sockets[1]!
    second.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'gateway.ready', payload: { session_authority: true } } })
    await tick()
    expect(sentFrames(second).some(f => f.method === 'prompt.submit')).toBe(false)
    // the old wait runs out and the send fails as never sent
    for (const fire of h.timers) fire()
    await expect(held).rejects.toThrow('Not connected')
  })

  it('a socket handed to another connection keeps what its gateway.ready said, so a send on it doesn’t wait', async () => {
    const h = harness()
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    const handed = h.connection.handOver()!
    expect(handed.readied).toBe(true)
    expect(handed.sessionAuthority).toBe(true)
  })

  it('tells Run on this computer its socket ended on sign-out, but not when the socket is handed over', async () => {
    const closed: string[] = []
    const h = harness({ deviceClosed: url => closed.push(url) })
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    h.connection.handOver()
    expect(closed).toEqual([])
    const g = harness({ deviceClosed: url => closed.push(url) })
    await g.connection.signIn({ url: 'https://g', method: 'token', token: 'tok' })
    await tick()
    g.connection.signOut()
    expect(closed).toEqual(['https://g'])
  })

  it('the connection that takes up a handed socket sends on it at once: its gateway.ready already came', async () => {
    const one = harness()
    await one.connection.signIn({ url: 'https://b', method: 'token', token: 'tok' })
    await tick()
    const socket = one.sockets[0]!
    const two = harness({ hosts: true })
    two.hostList.save({ url: 'https://b', method: 'token', token: 'tok' })
    two.hostList.save({ url: 'https://a', method: 'token', token: 'tok' })
    expect(two.connection.switchHost('https://b', () => one.connection.handOver())).toBe(true)
    await tick()
    expect(two.sockets).toHaveLength(0)
    const asked = two.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'hi' }).catch(() => {})
    await tick()
    // sent without a ready wait running out: no timer fired
    const sent = sentFrames(socket).filter(f => f.method === 'prompt.submit').map(f => f.params as Record<string, unknown>)
    expect(sent).toHaveLength(1)
    expect(typeof sent[0]!.submission_id).toBe('string')
    void asked
  })

  it('hands its bots’ display names over with the socket, and reads them for the connection that took it up', async () => {
    type Titled = { profileNames(client: unknown, url: string): Promise<string[]>; botTitles: Map<string, string>; botTitlesHost: string }
    const one = harness()
    await one.connection.signIn({ url: 'https://b', method: 'token', token: 'tok' })
    await tick()
    const list = { request: async () => ({ profiles: [{ name: 'default', display_name: 'Furina' }, { name: 'raiden' }] }) }
    expect(await (one.connection as unknown as Titled).profileNames(list, 'https://b')).toEqual(['default', 'raiden'])
    const two = harness({ hosts: true })
    two.hostList.save({ url: 'https://b', method: 'token', token: 'tok' })
    two.hostList.save({ url: 'https://a', method: 'token', token: 'tok' })
    // Another host's names never stand for this one's.
    ;(two.connection as unknown as Titled).botTitles = new Map([['default', 'Nahida']])
    ;(two.connection as unknown as Titled).botTitlesHost = 'https://a'
    expect(two.connection.switchHost('https://b', () => one.connection.handOver())).toBe(true)
    await tick()
    const taken = two.connection as unknown as Titled
    expect([...taken.botTitles]).toEqual([['default', 'Furina']])
    expect(taken.botTitlesHost).toBe('https://b')
  })

  it('hands over the device and window requests its socket took, so the one that takes it up answers none again', async () => {
    const asked: string[] = []
    const windowRequest = (method: string, _params: Record<string, unknown>, id: string) => (asked.push(`${method}:${id}`), Promise.resolve({ ok: true }))
    const one = harness({ windowRequest })
    await one.connection.signIn({ url: 'https://b', method: 'token', token: 'tok' })
    await tick()
    const socket = one.sockets[0]!
    const open = { id: 'srq-30', method: 'preview.act', params: { session_id: 'live-1', action: 'click' } }
    socket.serverSends({ jsonrpc: '2.0', ...open })
    const two = harness({ hosts: true, windowRequest })
    two.hostList.save({ url: 'https://b', method: 'token', token: 'tok' })
    two.hostList.save({ url: 'https://a', method: 'token', token: 'tok' })
    expect(two.connection.switchHost('https://b', () => one.connection.handOver())).toBe(true)
    await tick()
    const opened = two.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', { session_id: 'live-1', prompts: [], open_requests: [open] })
    await opened
    expect(asked).toEqual(['preview.act:srq-30'])
  })

  it('hands over the chats its socket resumed and their cursors: no replay on it, one on the next socket', async () => {
    const one = harness()
    await one.connection.signIn({ url: 'https://b', method: 'token', token: 'tok' })
    await tick()
    const socket = one.sockets[0]!
    const opened = one.connection.rpc('session.resume', { session_id: 'live-7' })
    await replyTo(socket, 'session.resume', { session_id: 'live-7', replay_epoch: 'ep', last_sequence: 4, prompts: [] })
    await opened
    const two = harness({ hosts: true })
    two.hostList.save({ url: 'https://b', method: 'token', token: 'tok' })
    two.hostList.save({ url: 'https://a', method: 'token', token: 'tok' })
    expect(two.connection.switchHost('https://b', () => one.connection.handOver())).toBe(true)
    await tick()
    const before = socket.sent.length
    const again = two.connection.rpc('session.resume', { session_id: 'live-7' })
    await until(() => sentFrames(socket).slice(before).some(f => f.method === 'session.resume'))
    expect(sentFrames(socket).slice(before).map(f => f.method)).toEqual(['session.resume'])
    await replyTo(socket, 'session.resume', { session_id: 'live-7', prompts: [] })
    await again
    socket.serverDrops()
    two.timers.at(-1)!()
    await tick()
    await tick()
    const next = two.sockets.at(-1)!
    const from = next.sent.length
    const reopened = two.connection.rpc('session.resume', { session_id: 'live-7' })
    await until(() => sentFrames(next).slice(from).some(f => f.method === 'session.resume'))
    const replay = sentFrames(next).slice(from)[0]!
    expect(replay.method).toBe('session.events.since')
    expect(replay.params).toMatchObject({ session_id: 'live-7', last_seen: 4, replay_epoch: 'ep' })
    next.serverSends({ jsonrpc: '2.0', id: replay.id, result: { events: [], snapshot_required: false } })
    await replyTo(next, 'session.resume', { session_id: 'live-7', prompts: [] })
    await reopened
  })

  it('reads the bots’ names on the socket it took up when none came over with it', async () => {
    type Titled = { botTitles: Map<string, string>; botTitlesHost: string }
    const one = harness()
    await one.connection.signIn({ url: 'https://b', method: 'token', token: 'tok' })
    await tick()
    const socket = one.sockets[0]!
    const two = harness({ hosts: true })
    two.hostList.save({ url: 'https://b', method: 'token', token: 'tok' })
    two.hostList.save({ url: 'https://a', method: 'token', token: 'tok' })
    expect(two.connection.switchHost('https://b', () => one.connection.handOver())).toBe(true)
    await replyTo(socket, 'profiles.list', { profiles: [{ name: 'default', display_name: 'Furina' }] })
    await until(() => (two.connection as unknown as Titled).botTitles.size > 0)
    expect([...(two.connection as unknown as Titled).botTitles]).toEqual([['default', 'Furina']])
    expect((two.connection as unknown as Titled).botTitlesHost).toBe('https://b')
  })

  it('adds no submission_id for a gateway without session authority', async () => {
    const h = harness({ ready: { session_authority: false } })
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    const socket = h.sockets[0]!
    const asked = h.connection.rpc('prompt.submit', { session_id: 'live-1', text: 'hi' })
    expect(await replyTo(socket, 'prompt.submit', { status: 'queued' })).toEqual({ session_id: 'live-1', text: 'hi' })
    await asked
  })

  it("draws the session authority's question and answers it with clarify.respond, in the chat's profile (issue 3626)", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    // The chat was opened on another profile: its answer is routed there.
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1', profile: 'furina' })
    await replyTo(socket, 'session.resume', { session_id: 'live-1', running: true, execution_generation: 3, prompts: [] })
    await opened
    socket.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-1', execution_generation: 3, question: 'Which ones?', choices: ['A', 'B', 'C'], multi_select: true }))
    expect(h.connection.requests()).toEqual([
      expect.objectContaining({
        id: 'clr-1',
        method: 'clarify',
        sessionId: 'live-1',
        authority: true,
        params: { questions: [{ qid: 'clr-1', question: 'Which ones?', choices: ['A', 'B', 'C'], multi_select: true }] }
      })
    ])
    const answered = h.connection.answerRequest('clr-1', { answer: ['A', 'C'] })
    expect(await replyTo(socket, 'clarify.respond', { status: 'resolved', prompt_id: 'clr-1' })).toEqual({
      session_id: 'live-1',
      execution_generation: 3,
      prompt_id: 'clr-1',
      answer: 'A, C',
      profile: 'furina'
    })
    await expect(answered).resolves.toBe(true)
    expect(h.connection.requests()).toEqual([])
  })

  it("never routes another host's chat to a profile learned on the last host, however the switch came", async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1', profile: 'furina' })
    await replyTo(first, 'session.resume', { session_id: 'live-1', running: true, execution_generation: 3, prompts: [] })
    await opened
    // Signed out, then into another Hermes whose chat shares the session id.
    h.connection.signOut()
    expect(await h.connection.signIn({ url: 'https://other', method: 'token', token: 'tok' })).toEqual({ ok: true })
    await tick()
    const second = h.sockets.at(-1)!
    expect(second).not.toBe(first)
    second.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-9', execution_generation: 1, question: 'Which?', choices: ['A'] }))
    const answered = h.connection.answerRequest('clr-9', { answer: 'A' })
    expect(await replyTo(second, 'clarify.respond', { status: 'resolved', prompt_id: 'clr-9' })).toEqual({ session_id: 'live-1', execution_generation: 1, prompt_id: 'clr-9', answer: 'A' })
    await expect(answered).resolves.toBe(true)
  })

  it('fences a denial before the authority broadcasts settlement without a choice', async () => {
    const heard: GatewayEventMessage[] = []
    const h = harness({ onEvent: e => heard.push(e) })
    await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
    await tick()
    const socket = h.sockets[0]!
    socket.serverSends(event('approval.request', { kind: 'approval', prompt_id: 'p', execution_generation: 5, command: 'make', choices: ['once', 'deny'] }))
    const answered = h.connection.answerRequest('p', { choice: 'deny' })
    socket.serverSends(event('approval.settled', { prompt_id: 'p', execution_generation: 5 }))
    await replyTo(socket, 'approval.respond', { status: 'resolved', prompt_id: 'p' })
    await expect(answered).resolves.toBe(true)
    expect(heard.slice(-3)).toMatchObject([
      { type: 'conduit.approval.denial', session_id: 'live-1', payload: { id: 'p', state: 'sending' } },
      { type: 'approval.settled' },
      { type: 'conduit.approval.denial', session_id: 'live-1', payload: { id: 'p', state: 'sent' } }
    ])
  })

  it("answers the authority's approval with approval.respond; one answered elsewhere reads as gone", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends(event('approval.request', { kind: 'approval', prompt_id: 'apr-1', execution_generation: 5, command: 'rm -rf build', description: 'Delete the build folder', choices: ['once', 'deny'] }))
    expect(h.connection.requests()).toEqual([
      expect.objectContaining({ id: 'apr-1', method: 'approval', authority: true, params: { command: 'rm -rf build', description: 'Delete the build folder', choices: ['once', 'deny'] } })
    ])
    const answered = h.connection.answerRequest('apr-1', { choice: 'once' })
    expect(await replyTo(socket, 'approval.respond', { status: 'already_resolved', prompt_id: 'apr-1' })).toEqual({
      session_id: 'live-1',
      execution_generation: 5,
      prompt_id: 'apr-1',
      choice: 'once'
    })
    await expect(answered).resolves.toBe(false)
    expect(h.connection.requests()).toEqual([])
  })

  it("lets go of the authority's prompt once it's settled, or its turn has ended", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-2', execution_generation: 1, question: 'Go on?', choices: [] }))
    socket.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-3', execution_generation: 1, question: 'Which?', choices: ['A'] }))
    expect(h.connection.requests()).toHaveLength(2)
    socket.serverSends(event('clarify.settled', { prompt_id: 'clr-2', execution_generation: 1 }))
    expect(h.connection.requests().map(r => r.id)).toEqual(['clr-3'])
    const answered = h.connection.answerRequest('clr-3', {})
    expect((await replyTo(socket, 'clarify.respond', { error: { code: 4001, message: 'stale_generation', data: { reason: 'stale_generation' } } })).answer).toBe('')
    await expect(answered).resolves.toBe(false)
    expect(h.connection.requests()).toEqual([])
  })

  it("takes the authority's open prompts from a chat's snapshot, and lets go of the ones it no longer lists", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    const first = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', {
      session_id: 'live-1',
      running: true,
      execution_generation: 7,
      prompts: [{ kind: 'clarify', prompt_id: 'clr-4', execution_generation: 7, question: 'Which?', choices: ['A', 'B'] }]
    })
    await first
    expect(h.connection.requests()).toEqual([expect.objectContaining({ id: 'clr-4', method: 'clarify', sessionId: 'live-1', authority: true })])
    await tick()
    const second = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', { session_id: 'live-1', running: false, execution_generation: 7, prompts: [] })
    await second
    expect(h.connection.requests()).toEqual([])
  })

  it("lets go of the authority's prompt the running turn's snapshot no longer lists", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-5', execution_generation: 7, question: 'Which?', choices: ['A'] }))
    expect(h.connection.requests()).toHaveLength(1)
    await tick()
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', { session_id: 'live-1', running: true, execution_generation: 7, prompts: [] })
    await opened
    expect(h.connection.requests()).toEqual([])
  })

  it("keeps the authority's prompt a later turn asked while the snapshot was on its way", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends(event('clarify.request', { kind: 'clarify', prompt_id: 'clr-6', execution_generation: 8, question: 'Which?', choices: ['A'] }))
    await tick()
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', { session_id: 'live-1', running: true, execution_generation: 7, prompts: [] })
    await opened
    expect(h.connection.requests().map(r => r.id)).toEqual(['clr-6'])
  })

  it("lets go of a server request a chat's snapshot no longer lists, and keeps the ones it does", async () => {
    const h = await open()
    const socket = h.sockets[0]!
    socket.serverSends({ jsonrpc: '2.0', id: 'srq-10', method: 'clarify', params: { session_id: 'live-1', questions: [{ qid: 'q1', question: 'Which?', choices: ['A'] }] } })
    socket.serverSends({ jsonrpc: '2.0', id: 'srq-11', method: 'approval', params: { session_id: 'live-1', command: 'ls' } })
    expect(h.connection.requests()).toHaveLength(2)
    await tick()
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(socket, 'session.resume', {
      session_id: 'live-1',
      running: true,
      execution_generation: 3,
      prompts: [],
      open_requests: [{ id: 'srq-11', method: 'approval', params: { session_id: 'live-1', command: 'ls' } }]
    })
    await opened
    expect(h.connection.requests()).toEqual([expect.objectContaining({ id: 'srq-11', method: 'approval', sessionId: 'live-1' })])
  })

  describe('a standalone dashboard, without the session authority (issue 2568)', () => {
    const asked = (id: string, sessionId = 'live-1') => ({ jsonrpc: '2.0', id, method: 'clarify', params: { session_id: sessionId, question: 'Which?' } })
    const says = (type: string, sessionId = 'live-1', seq = 9) => ({ jsonrpc: '2.0', method: 'event', params: { type, session_id: sessionId, seq, payload: {} } })
    async function standalone(ready: Record<string, unknown> = { session_authority: false }) {
      const h = harness({ ready })
      await h.connection.signIn({ url: 'https://h', method: 'token', token: 'tok' })
      await tick()
      return { h, socket: h.sockets[0]!, ids: () => h.connection.requests().map(r => r.id) }
    }

    it('lets go of a question answered elsewhere when the chat opens and its resume lists none open', async () => {
      const { h, socket, ids } = await standalone()
      socket.serverSends(asked('srq-40'))
      socket.serverSends(asked('srq-41', 'live-2'))
      await tick()
      const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
      // Asked while the resume was on its way: newer than it.
      socket.serverSends(asked('srq-42'))
      await replyTo(socket, 'session.resume', { session_id: 'live-1', running: false, messages: [] })
      await opened
      expect(ids()).toEqual(['srq-41', 'srq-42'])
    })

    it('keeps its cards when another call, or a refused resume, says nothing of them', async () => {
      const { h, socket, ids } = await standalone()
      socket.serverSends(asked('srq-43'))
      await tick()
      const titled = h.connection.rpc('session.title', { session_id: 'live-1' })
      await replyTo(socket, 'session.title', { session_id: 'live-1', title: 'x' })
      await titled
      const refused = h.connection.rpc('session.resume', { session_id: 'live-1' })
      await replyTo(socket, 'session.resume', { error: { code: 4007, message: 'session not found' } })
      await expect(refused).rejects.toThrow()
      expect(ids()).toEqual(['srq-43'])
    })

    it('keeps its cards on the session authority, which always sends the list, when a resume has none', async () => {
      const { h, socket, ids } = await standalone({ session_authority: true })
      socket.serverSends(asked('srq-44'))
      await tick()
      const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
      await replyTo(socket, 'session.resume', { session_id: 'live-1' })
      await opened
      socket.serverSends(says('tool.complete'))
      await tick()
      expect(ids()).toEqual(['srq-44'])
      expect(sentFrames(socket).filter(f => f.method === 'session.events.since')).toEqual([])
    })

    it('asks what is still open once a tool or the turn ends, with the chat left closed', async () => {
      const { h, socket, ids } = await standalone()
      const rechecks = () => sentFrames(socket).filter(f => f.method === 'session.events.since')
      // No card kept for the chat: nothing is asked.
      socket.serverSends(says('tool.complete'))
      socket.serverSends(asked('srq-45'))
      socket.serverSends(asked('srq-46'))
      await tick()
      socket.serverSends(says('tool.complete', 'live-2'))
      socket.serverSends(says('message.delta'))
      expect(rechecks()).toEqual([])
      socket.serverSends(says('tool.complete'))
      expect(rechecks().map(f => f.params)).toEqual([{ session_id: 'live-1', last_seen: 9 }])
      const open = { id: 'srq-46', method: 'clarify', params: { session_id: 'live-1', question: 'Which?' } }
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[0]!.id, result: { events: [], open_requests: [open] } })
      await tick()
      // The one still open stays.
      expect(ids()).toEqual(['srq-46'])
      socket.serverSends(says('message.complete', 'live-1', 12))
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[1]!.id, error: { code: -32000, message: 'busy' } })
      await tick()
      expect(ids()).toEqual(['srq-46'])
      socket.serverSends(says('message.complete', 'live-1', 13))
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[2]!.id, result: { events: [], open_requests: [] } })
      await tick()
      expect(ids()).toEqual([])
      expect(h.requests.at(-1)).toEqual([])
    })

    it('keeps one session.events.since in flight per chat, and follows up once for ends during it (desktop#2586)', async () => {
      const { socket, ids } = await standalone()
      const rechecks = () => sentFrames(socket).filter(f => f.method === 'session.events.since')
      socket.serverSends(asked('srq-47'))
      await tick()
      socket.serverSends(says('tool.complete', 'live-1', 10))
      socket.serverSends(says('message.complete', 'live-1', 11))
      await tick()
      expect(rechecks()).toHaveLength(1)
      expect(rechecks()[0]!.params).toEqual({ session_id: 'live-1', last_seen: 10 })
      const stillOpen = { id: 'srq-47', method: 'clarify', params: { session_id: 'live-1', question: 'Which?' } }
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[0]!.id, result: { events: [], open_requests: [stillOpen] } })
      await tick()
      // The ends that arrived while the first read was on its way: one follow-up, with the newest cursor.
      expect(rechecks()).toHaveLength(2)
      expect(rechecks()[1]!.params).toEqual({ session_id: 'live-1', last_seen: 11 })
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[1]!.id, result: { events: [], open_requests: [stillOpen] } })
      await tick()
      // Its answer settled: nothing else is asked until the next end.
      expect(rechecks()).toHaveLength(2)
      expect(ids()).toEqual(['srq-47'])
    })

    it('still runs the follow-up when the read that shared the ends fails (desktop#2586)', async () => {
      const { socket, ids } = await standalone()
      const rechecks = () => sentFrames(socket).filter(f => f.method === 'session.events.since')
      socket.serverSends(asked('srq-48'))
      await tick()
      socket.serverSends(says('tool.complete', 'live-1', 10))
      socket.serverSends(says('message.complete', 'live-1', 11))
      await tick()
      expect(rechecks()).toHaveLength(1)
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[0]!.id, error: { code: -32000, message: 'busy' } })
      await tick()
      expect(rechecks()).toHaveLength(2)
      expect(rechecks()[1]!.params).toEqual({ session_id: 'live-1', last_seen: 11 })
      socket.serverSends({ jsonrpc: '2.0', id: rechecks()[1]!.id, result: { events: [], open_requests: [] } })
      await tick()
      expect(ids()).toEqual([])
    })
  })

  it('forgets requests when the socket drops for a retry, so the next one replays only what is open', async () => {
    const h = await open()
    h.sockets[0]!.serverSends({ jsonrpc: '2.0', id: 'srq-12', method: 'approval', params: { session_id: 'live-1' } })
    expect(h.connection.requests()).toHaveLength(1)
    h.sockets[0]!.serverDrops()
    expect(h.connection.requests()).toEqual([])
    expect(h.requests.at(-1)).toEqual([])
  })

  it("sends the chat's replay cursor just ahead of its resume on the next socket, never on the one that holds it", async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1', profile: 'furina' })
    await replyTo(first, 'session.resume', { session_id: 'live-1', replay_epoch: 'ep', last_sequence: 10, prompts: [] })
    await opened
    first.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'status.update', session_id: 'live-1', seq: 14, payload: {} } })
    // The socket already holds the chat: a plain resume.
    const again = h.connection.rpc('session.resume', { session_id: 'live-1', profile: 'furina' })
    await replyTo(first, 'session.resume', { session_id: 'live-1', prompts: [] })
    await again
    expect(sentFrames(first).filter(f => f.method === 'session.events.since')).toEqual([])

    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    expect(second).not.toBe(first)
    const before = second.sent.length
    const reopened = h.connection.rpc('session.resume', { session_id: 'live-1', profile: 'furina' })
    await until(() => sentFrames(second).some(f => f.method === 'session.resume'))
    const frames = sentFrames(second).slice(before)
    expect(frames.map(f => f.method)).toEqual(['session.events.since', 'session.resume'])
    expect(frames[0]!.params).toEqual({ session_id: 'live-1', last_seen: 14, replay_epoch: 'ep', profile: 'furina' })
    // Its answer is no caller's; the resume's lands as before.
    second.serverSends({ jsonrpc: '2.0', id: frames[0]!.id, result: { events: [], snapshot_required: false } })
    await replyTo(second, 'session.resume', { session_id: 'live-1', replay_epoch: 'ep', last_sequence: 20, prompts: [] })
    await expect(reopened).resolves.toMatchObject({ session_id: 'live-1' })
  })

  it('forgets a cursor Hermes refuses to replay, so the next socket resumes plainly', async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-3' })
    await replyTo(first, 'session.resume', { session_id: 'live-3', replay_epoch: 'ep', last_sequence: 4, prompts: [] })
    await opened
    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    const before = second.sent.length
    const reopened = h.connection.rpc('session.resume', { session_id: 'live-3' })
    await until(() => sentFrames(second).some(f => f.method === 'session.resume'))
    const replay = sentFrames(second).slice(before)[0]!
    expect(replay.method).toBe('session.events.since')
    second.serverSends({ jsonrpc: '2.0', id: replay.id, error: { code: -32602, message: 'refused' } })
    await tick()
    // A resume that names no cursor leaves none.
    await replyTo(second, 'session.resume', { session_id: 'live-3', prompts: [] })
    await reopened
    second.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const third = h.sockets.at(-1)!
    const later = third.sent.length
    const plain = h.connection.rpc('session.resume', { session_id: 'live-3' })
    await until(() => sentFrames(third).some(f => f.method === 'session.resume'))
    expect(sentFrames(third).slice(later).map(f => f.method)).toEqual(['session.resume'])
    await replyTo(third, 'session.resume', { session_id: 'live-3', prompts: [] })
    await plain
  })

  it('answers a request the replay and the resume both hand over once', async () => {
    const asked: string[] = []
    const h = harness({ windowRequest: (method, _params, id) => (asked.push(`${method}:${id}`), Promise.resolve({ ok: true })) })
    await h.connection.signIn({ url: 'https://hermes.example', method: 'token', token: 'tok' })
    await tick()
    const first = h.sockets.at(-1)!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await replyTo(first, 'session.resume', { session_id: 'live-1', replay_epoch: 'ep', last_sequence: 3, prompts: [] })
    await opened
    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    const before = second.sent.length
    const open = { id: 'srq-20', method: 'preview.act', params: { session_id: 'live-1', action: 'click' } }
    const reopened = h.connection.rpc('session.resume', { session_id: 'live-1' })
    await until(() => sentFrames(second).some(f => f.method === 'session.resume'))
    const replay = sentFrames(second).slice(before)[0]!
    expect(replay.method).toBe('session.events.since')
    second.serverSends({ jsonrpc: '2.0', id: replay.id, result: { events: [], snapshot_required: false, open_requests: [open] } })
    await tick()
    await replyTo(second, 'session.resume', { session_id: 'live-1', replay_epoch: 'ep', last_sequence: 5, prompts: [], open_requests: [open] })
    await reopened
    expect(asked).toEqual(['preview.act:srq-20'])
  })

  it('forgets a cursor whose replay Hermes answers with a snapshot request', async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-4' })
    await replyTo(first, 'session.resume', { session_id: 'live-4', replay_epoch: 'ep', last_sequence: 2, prompts: [] })
    await opened
    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    const before = second.sent.length
    const reopened = h.connection.rpc('session.resume', { session_id: 'live-4' })
    await until(() => sentFrames(second).some(f => f.method === 'session.resume'))
    const replay = sentFrames(second).slice(before)[0]!
    second.serverSends({ jsonrpc: '2.0', id: replay.id, result: { events: [], snapshot_required: true } })
    await tick()
    await replyTo(second, 'session.resume', { session_id: 'live-4', prompts: [] })
    await reopened
    second.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const third = h.sockets.at(-1)!
    const later = third.sent.length
    const plain = h.connection.rpc('session.resume', { session_id: 'live-4' })
    await until(() => sentFrames(third).some(f => f.method === 'session.resume'))
    expect(sentFrames(third).slice(later).map(f => f.method)).toEqual(['session.resume'])
    await replyTo(third, 'session.resume', { session_id: 'live-4', prompts: [] })
    await plain
  })

  it('sends one replay for two resumes of a chat racing on a new socket', async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-5' })
    await replyTo(first, 'session.resume', { session_id: 'live-5', replay_epoch: 'ep', last_sequence: 1, prompts: [] })
    await opened
    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    const before = second.sent.length
    const a = h.connection.rpc('session.resume', { session_id: 'live-5' })
    const b = h.connection.rpc('session.resume', { session_id: 'live-5' })
    await until(() => sentFrames(second).filter(f => f.method === 'session.resume').length === 2)
    expect(sentFrames(second).slice(before).map(f => f.method)).toEqual(['session.events.since', 'session.resume', 'session.resume'])
    const replay = sentFrames(second).slice(before)[0]!
    second.serverSends({ jsonrpc: '2.0', id: replay.id, result: { events: [], snapshot_required: false } })
    for (const frame of sentFrames(second).slice(before).filter(f => f.method === 'session.resume')) {
      second.serverSends({ jsonrpc: '2.0', id: frame.id, result: { session_id: 'live-5', prompts: [] } })
    }
    await Promise.all([a, b])
  })

  it('keeps a chat held when the racing resume that sent its replay fails after the other landed', async () => {
    const h = await open()
    const first = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-6' })
    await replyTo(first, 'session.resume', { session_id: 'live-6', replay_epoch: 'ep', last_sequence: 1, prompts: [] })
    await opened
    first.serverDrops()
    h.timers.at(-1)!()
    await tick()
    await tick()
    const second = h.sockets.at(-1)!
    const before = second.sent.length
    const a = h.connection.rpc('session.resume', { session_id: 'live-6' }).then(() => 'landed', () => 'failed')
    const b = h.connection.rpc('session.resume', { session_id: 'live-6' }).then(() => 'landed', () => 'failed')
    await until(() => sentFrames(second).filter(f => f.method === 'session.resume').length === 2)
    const [replay, sentA, sentB] = sentFrames(second).slice(before)
    second.serverSends({ jsonrpc: '2.0', id: replay!.id, result: { events: [], snapshot_required: false } })
    // The one that sent no replay lands; the one that sent it fails.
    second.serverSends({ jsonrpc: '2.0', id: sentB!.id, result: { session_id: 'live-6', prompts: [] } })
    second.serverSends({ jsonrpc: '2.0', id: sentA!.id, error: { code: -32000, message: 'busy' } })
    expect(await Promise.all([a, b])).toEqual(['failed', 'landed'])
    const later = second.sent.length
    const again = h.connection.rpc('session.resume', { session_id: 'live-6' })
    await until(() => sentFrames(second).slice(later).some(f => f.method === 'session.resume'))
    expect(sentFrames(second).slice(later).map(f => f.method)).toEqual(['session.resume'])
    await replyTo(second, 'session.resume', { session_id: 'live-6', prompts: [] })
    await again
  })

  it('sends no replay for a chat no socket has resumed', async () => {
    const h = await open()
    const socket = h.sockets[0]!
    const opened = h.connection.rpc('session.resume', { session_id: 'live-2' })
    await replyTo(socket, 'session.resume', { session_id: 'live-2', prompts: [] })
    await opened
    expect(sentFrames(socket).some(f => f.method === 'session.events.since')).toBe(false)
  })

  it('forgets requests when the socket goes', async () => {
    const h = await open()
    h.sockets[0]!.serverSends({ jsonrpc: '2.0', id: 'srq-4', method: 'approval', params: { session_id: 'live-1' } })
    h.connection.signOut()
    expect(h.connection.requests()).toEqual([])
    expect(h.requests.at(-1)).toEqual([])
  })
})

describe('more than one Hermes', () => {
  it('keeps each host signed in and switches between them', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await tick()
    await h.connection.signIn({ url: 'https://two', method: 'token', token: 'b' })
    await tick()
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://two', hosts: [{ url: 'https://one' }, { url: 'https://two' }] })
    expect(h.connection.switchHost('https://one')).toBe(true)
    await until(() => h.connection.current().phase === 'open')
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://one' })
    expect(h.sockets.at(-1)!.url).toBe('wss://one/api/ws?token=a')
    expect(h.written.at(-1)).toEqual({ hosts: ['https://one', 'https://two'], active: 'https://one' })
    expect(h.connection.switchHost('https://nowhere')).toBe(false)
  })

  it('signing out of one opens the next, and removing another keeps this one open', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await h.connection.signIn({ url: 'https://two', method: 'token', token: 'b' })
    await h.connection.signIn({ url: 'https://three', method: 'token', token: 'c' })
    await tick()
    h.connection.removeHost('https://one')
    expect(h.connection.current()).toMatchObject({ url: 'https://three', hosts: [{ url: 'https://two' }, { url: 'https://three' }] })
    h.connection.signOut()
    await tick()
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://two', hosts: [{ url: 'https://two' }] })
    h.connection.signOut()
    expect(h.connection.current()).toEqual({ phase: 'signed-out', hosts: [] })
  })

  it('clears a removed dashboard’s browsers, and nothing while locked (desktop#1202)', async () => {
    const forgotten: string[] = []
    const h = harness({ hosts: true, forgetBrowsers: url => forgotten.push(url) })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await h.connection.signIn({ url: 'https://two', method: 'token', token: 'b' })
    await tick()
    h.connection.removeHost('https://one')
    expect(forgotten).toEqual(['https://one'])
    // Locked, nothing is removed: its browsers stay as they are.
    h.connection.lock()
    h.connection.removeHost('https://two')
    expect(forgotten).toEqual(['https://one'])
  })

  it('clears the shown dashboard’s browsers when it is signed out (desktop#1202)', async () => {
    const forgotten: string[] = []
    const h = harness({ hosts: true, forgetBrowsers: url => forgotten.push(url) })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await h.connection.signIn({ url: 'https://two', method: 'token', token: 'b' })
    await tick()
    h.connection.signOut()
    expect(forgotten).toEqual(['https://two'])
    await tick()
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://one' })
    // Nothing was removed by the locked call below, so nothing more of it is cleared.
    h.connection.lock()
    h.connection.signOut()
    expect(forgotten).toEqual(['https://two'])
  })

  it('labels the open host by the name it was given', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await tick()
    expect(h.connection.current()).toMatchObject({ hostLabel: 'one' })
    h.hostList.rename!('https://one', 'Studio')
    h.connection.hostsChanged()
    expect(h.connection.current()).toMatchObject({ hostLabel: 'Studio' })
    // Named with its own address, it reads exactly as Settings does, port and all.
    h.hostList.rename!('https://one', 'one:9119')
    h.connection.hostsChanged()
    expect(h.connection.current()).toMatchObject({ hostLabel: 'one:9119' })
  })

  it('labels an unnamed host on an IP address with its port, as Settings does', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'http://192.168.1.5:9119', method: 'token', token: 'a' })
    await tick()
    expect(h.connection.current()).toMatchObject({ hostLabel: '192.168.1.5:9119' })
  })

  it('a failed sign-in to another host goes back to the open one', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await tick()
    const result = await h.connection.signIn({ url: 'https://two', method: 'password', username: 'eric', password: '' })
    expect(result.ok).toBe(false)
    await tick()
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://one' })
    expect(h.hostList.list!()).toEqual([{ url: 'https://one', method: 'token', username: undefined, name: 'one' }])
  })

  it('stays shut while locked, then opens the last host once unlocked', async () => {
    const h = harness({ hosts: true })
    await h.connection.signIn({ url: 'https://one', method: 'token', token: 'a' })
    await h.connection.signIn({ url: 'https://two', method: 'token', token: 'b' })
    await tick()
    const fresh = harness({ hosts: true })
    for (const host of h.hostList.list!()) fresh.hostList.save({ url: host.url, method: host.method, token: host.url === 'https://one' ? 'a' : 'b' })
    fresh.connection.lock()
    expect(fresh.connection.current()).toEqual({ phase: 'locked', hosts: [{ url: 'https://one', method: 'token', username: undefined, name: 'one' }, { url: 'https://two', method: 'token', username: undefined, name: 'two' }] })
    await fresh.connection.restore()
    expect(fresh.connection.switchHost('https://one')).toBe(false)
    expect((await fresh.connection.signIn({ url: 'https://three', method: 'token', token: 'c' })).ok).toBe(false)
    fresh.connection.signOut()
    fresh.connection.removeHost('https://one')
    await tick()
    expect(fresh.sockets).toHaveLength(0)
    expect(fresh.connection.current().phase).toBe('locked')
    await fresh.connection.unlocked()
    await tick()
    expect(fresh.connection.current()).toMatchObject({ phase: 'open', url: 'https://two' })
    expect(fresh.connection.isLocked).toBe(false)
  })
  it('with Ask Which Dashboard at Launch, lists two or more hosts until one is picked', async () => {
    const one = harness({ hosts: true })
    one.hostList.save({ url: 'https://one', method: 'token', token: 'a' })
    await one.connection.restore({ askWhich: true })
    await tick()
    // One host: nothing to choose, so it opens.
    expect(one.connection.current()).toMatchObject({ phase: 'open', url: 'https://one' })

    const two = harness({ hosts: true })
    two.hostList.save({ url: 'https://one', method: 'token', token: 'a' })
    two.hostList.save({ url: 'https://two', method: 'token', token: 'b' })
    two.connection.lock()
    await two.connection.unlocked({ askWhich: true })
    await tick()
    expect(two.sockets).toHaveLength(0)
    expect(two.connection.current()).toMatchObject({ phase: 'signed-out', choosing: true, hosts: [{ url: 'https://one' }, { url: 'https://two' }] })
    // The pick opens that host, not the last one used, and ends the wait.
    expect(two.connection.switchHost('https://one')).toBe(true)
    await tick()
    expect(two.connection.current()).toMatchObject({ phase: 'open', url: 'https://one' })
    expect(two.connection.current().choosing).toBeUndefined()
  })
})

describe('a dashboard signed in through the sign-in window', () => {
  const url = 'https://hermes.example.com'
  const redirect = (location: string) => new Response(null, { status: 302, headers: { Location: location } })

  /**
   * Runs `body` against a Hermes home of its own, and a suffix that keeps the
   * real `~/.hermes` out of the lookup, so a case's outcome doesn't change with
   * the machine running the suite. `token` is what the fixture home's Webapp
   * token file holds, when it holds one.
   */
  async function inHermesHome(token: string | null, body: () => Promise<void>): Promise<void> {
    const home = mkdtempSync(join(tmpdir(), 'conduit-webapp-'))
    if (token) {
      mkdirSync(join(home, 'webapp'))
      writeFileSync(join(home, 'webapp', 'session-token'), token)
    }
    const before = { home: process.env.HERMES_HOME, suffix: process.env.HERMES_DATA_DIR_SUFFIX }
    process.env.HERMES_HOME = home
    process.env.HERMES_DATA_DIR_SUFFIX = `-${basename(home)}`
    try {
      await body()
    } finally {
      if (before.home === undefined) delete process.env.HERMES_HOME
      else process.env.HERMES_HOME = before.home
      if (before.suffix === undefined) delete process.env.HERMES_DATA_DIR_SUFFIX
      else process.env.HERMES_DATA_DIR_SUFFIX = before.suffix
      rmSync(home, { recursive: true, force: true })
    }
  }

  /** A Hermes behind a login proxy: `passes` says whether the proxy's cookie is still good, `gated` whether Hermes asks for its own session. */
  function proxied(opts: { gated?: boolean; heldSockets?: boolean; url?: string } = {}) {
    const state = { passes: true, down: false, token: 'open-1', refused: new Set<string>(), answers: new Map<string, () => Response>(), hold: null as PromiseWithResolvers<void> | null }
    const seen: { path: string; headers: Headers }[] = []
    const fetchImpl: Fetch = async (input, init = {}) => {
      const path = new URL(String(input)).pathname
      const headers = new Headers(init.headers)
      seen.push({ path, headers })
      // A dial held mid-way, so a test can act while it is still connecting.
      if (state.hold) await state.hold.promise
      if (state.down) return new Response('bad gateway', { status: 502 })
      if (!state.passes || !(headers.get('cookie') ?? '').includes('_proxy=')) return redirect('https://accounts.google.com/login')
      if (state.refused.has(path)) return json({ detail: 'not yours' }, 401)
      const answer = state.answers.get(path)
      if (answer) return answer()
      if (path === '/api/status') return json({ auth_required: !!opts.gated }, 200, { 'Set-Cookie': '_proxy=renewed; Path=/' })
      if (path === '/api/auth/ws-ticket') return json({ ticket: 'tk' })
      if (path === '/') return new Response(`<script>window.__HERMES_SESSION_TOKEN__ = "${state.token}"</script>`)
      if (path === '/api/x' && headers.get('x-hermes-session-token') !== state.token && !opts.gated) return json({ detail: 'bad token' }, 401)
      return json({ ok: true })
    }
    const sockets: FakeSocket[] = []
    const statuses: ConnectionStatus[] = []
    const forgotten: string[] = []
    const windows: { url: string; headers?: Record<string, string>; signal: AbortSignal; signedIn: (jar: Record<string, string>) => Promise<Record<string, string> | null>; resolve: (jar: Record<string, string>) => void }[] = []
    let answer: (jar: Record<string, string>) => void = () => {}
    const timers: (() => void)[] = []
    const store = createHostList(() => {}, { hosts: [], active: null })
    const connection = new Connection({
      fetch: fetchImpl,
      store,
      browserSignIn: (windowUrl, headers, signal, signedIn) => {
        return new Promise((resolve, reject) => {
          windows.push({ url: windowUrl, headers, signal, signedIn, resolve })
          answer = resolve
          signal.addEventListener('abort', () => reject(new Error('Sign-in was cancelled.')))
        })
      },
      forgetBrowser: forgotUrl => forgotten.push(forgotUrl),
      createSocket: (socketUrl, headers) => {
        const socket = new FakeSocket(socketUrl, headers, opts.heldSockets ? 'never' : true)
        sockets.push(socket)
        return socket as unknown as WebSocketLike
      },
      onStatus: s => statuses.push(s),
      onEvent: () => {},
      setTimeout: fn => timers.push(fn),
      clearTimeout: () => {}
    })
    const signIn = async (jar: Record<string, string> = { _proxy: 'first' }) => {
      const result = connection.signIn({ url: opts.url ?? url, method: 'browser' })
      await until(() => windows.length > 0)
      answer(jar)
      return result
    }
    return { connection, store, state, seen, sockets, statuses, forgotten, windows, timers, signIn }
  }

  it('signs in with the window’s cookies: an ungated Hermes’ token on the socket, the cookies on its handshake and on requests', async () => {
    const h = proxied()
    expect(await h.signIn()).toEqual({ ok: true })
    await until(() => h.connection.current().phase === 'open')
    expect(h.windows[0]!.url).toBe(url)
    // The window is told its cookies pass only once they open the dashboard.
    expect(await h.windows[0]!.signedIn({ _proxy: 'first' })).toEqual({ _proxy: 'renewed' })
    expect(await h.windows[0]!.signedIn({})).toBeNull()
    expect(h.sockets[0]!.url).toBe('wss://hermes.example.com/api/ws?token=open-1')
    expect(h.sockets[0]!.headers.Cookie).toBe('_proxy=renewed')
    // The cookie the proxy renewed is the one saved.
    expect(h.store.get?.(url)).toMatchObject({ method: 'browser', cookies: { _proxy: 'renewed' } })
    await h.connection.http('GET', '/api/x')
    const sent = h.seen.at(-1)!
    expect(sent.headers.get('cookie')).toBe('_proxy=renewed')
    expect(sent.headers.get('x-hermes-session-token')).toBe('open-1')
  })

  it('takes a ticket from a gated Hermes, and opens a plugin socket the same way', async () => {
    const h = proxied({ gated: true })
    expect(await h.signIn({ _proxy: 'first', hermes_session: 's' })).toEqual({ ok: true })
    await until(() => h.connection.current().phase === 'open')
    expect(h.sockets[0]!.url).toBe('wss://hermes.example.com/api/ws?ticket=tk')
    expect(h.sockets[0]!.headers.Cookie).toBe('_proxy=renewed; hermes_session=s')
    await h.connection.openSocket('/api/plugins/conduit_push/live', { a: '1' })
    expect(h.sockets[1]!.url).toBe('wss://hermes.example.com/api/plugins/conduit_push/live?ticket=tk&a=1')
    expect(h.sockets[1]!.headers.Cookie).toBe('_proxy=renewed; hermes_session=s')
    // Live dictation's socket, Hermes' own, opens the same way (liveDictation.ts); other core routes don't.
    await h.connection.openSocket('/api/audio/transcribe-stream', { profile: 'furina' })
    expect(h.sockets[2]!.url).toBe('wss://hermes.example.com/api/audio/transcribe-stream?ticket=tk&profile=furina')
    // So does Hermes' streamed speech, which a Classic call speaks with (hermesSpeechStream.ts).
    await h.connection.openSocket('/api/audio/speak-stream', { profile: 'furina' })
    expect(h.sockets[3]!.url).toBe('wss://hermes.example.com/api/audio/speak-stream?ticket=tk&profile=furina')
    await expect(h.connection.openSocket('/api/ws')).rejects.toThrow('Only plugin sockets can be opened.')
    await h.connection.http('GET', '/api/x')
    expect(h.seen.at(-1)!.headers.has('x-hermes-session-token')).toBe(false)
  })

  it('asks to sign in again when the proxy sends a request to its sign-in page, once for the requests refused together', async () => {
    const h = proxied()
    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    h.state.passes = false
    const before = h.seen.length
    const failures = await Promise.all([h.connection.http('GET', '/api/a').catch(e => e as Error), h.connection.http('GET', '/api/b').catch(e => e as Error)])
    expect(failures.every(f => f instanceof Error)).toBe(true)
    expect(h.connection.current()).toMatchObject({ phase: 'failed', error: 'Hermes signed this computer out. Sign in again.' })
    // The two requests, and one look at the status for both.
    expect(h.seen.slice(before).map(s => s.path).sort()).toEqual(['/api/a', '/api/b', '/api/status'])
    expect(h.sockets[0]!.readyState).toBe(3)
    // The host stays saved, for Repair.
    expect(h.store.get?.(url)?.method).toBe('browser')
  })

  it('leaves the connection open when one route answers 401 on its own, and takes an ungated Hermes’ new token', async () => {
    const h = proxied()
    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    h.state.refused.add('/api/plugins/thing')
    await expect(h.connection.http('GET', '/api/plugins/thing')).rejects.toThrow('not yours')
    expect(h.connection.current().phase).toBe('open')
    // Hermes started again: its page prints a new token, and the request goes again with it.
    h.state.token = 'open-2'
    expect(await h.connection.http('GET', '/api/x')).toEqual({ ok: true })
    expect(h.seen.at(-1)!.headers.get('x-hermes-session-token')).toBe('open-2')
    expect(h.connection.current().phase).toBe('open')
  })

  it('names the token file when the loopback Webapp stops printing its token and the file can’t be read', async () => {
    await inHermesHome(null, async () => {
      const h = proxied({ url: 'http://127.0.0.1:9120' })
      await h.signIn()
      await until(() => h.connection.current().phase === 'open')
      // The gateway started again as another user: no token in the page, and no token file to probe with.
      h.state.token = ''
      await expect(h.connection.http('GET', '/api/x')).rejects.toThrow()
      expect(h.connection.current()).toMatchObject({ phase: 'failed', error: expect.stringContaining('webapp/session-token') })
    })
  })

  it('probes the loopback Webapp’s token file with the sign-in window’s cookies, so a gated host answers the probe itself', async () => {
    const token = 'b'.repeat(43)
    await inHermesHome(token, async () => {
      const h = proxied({ url: 'http://127.0.0.1:9120' })
      await h.signIn()
      await until(() => h.connection.current().phase === 'open')
      // The Webapp started again without printing its token: the file's has to be read through the gate,
      // which renews the proxy's cookie on the way.
      h.state.token = ''
      h.state.answers.set('/api/config', () => json({ ok: true }, 200, { 'Set-Cookie': '_proxy=probe; Path=/' }))
      await expect(h.connection.http('GET', '/api/x')).rejects.toThrow()
      // The probe carried the window's cookies, so the gate answered it instead of bouncing it to its login page.
      expect(h.seen.filter(s => s.path === '/api/config').at(-1)!.headers.get('cookie') ?? '').toContain('_proxy=')
      expect(h.connection.current().phase).toBe('open')
      // And the file's token went out on the request again, with the cookie the probe's answer renewed.
      const again = h.seen.at(-1)!
      expect(again.headers.get('x-hermes-session-token')).toBe(token)
      expect(again.headers.get('cookie')).toBe('_proxy=probe')
    })
  })

  it('says the loopback Webapp didn’t answer when its /api/config probe fails, not the token file', async () => {
    await inHermesHome('a'.repeat(43), async () => {
      const h = proxied({ url: 'http://127.0.0.1:9120' })
      await h.signIn()
      await until(() => h.connection.current().phase === 'open')
      // The token is on disk, but the Webapp errors on the probe that would take it.
      h.state.token = ''
      h.state.answers.set('/api/config', () => new Response('unavailable', { status: 503 }))
      await expect(h.connection.http('GET', '/api/x')).rejects.toThrow()
      const status = h.connection.current()
      expect(status).toMatchObject({ phase: 'failed', error: expect.stringContaining('didn’t answer') })
      expect(status.error).not.toContain('webapp/session-token')
    })
  })

  it('answers a request after a failed sign-in with its 401 at once, without checking the sign-in again', async () => {
    const h = proxied()
    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    h.state.passes = false
    await expect(h.connection.http('GET', '/api/a')).rejects.toThrow()
    const failed = h.connection.current()
    expect(failed.phase).toBe('failed')
    const before = h.seen.length
    await expect(h.connection.http('GET', '/api/x')).rejects.toThrow(failed.error!)
    expect(h.seen.slice(before).map(s => s.path)).toEqual([])
  })

  it('asks to sign in again at a dial the cookies no longer pass, instead of retrying', async () => {
    const h = proxied()
    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    h.state.passes = false
    h.sockets[0]!.serverDrops()
    await until(() => h.connection.current().phase === 'reconnecting')
    h.timers.at(-1)!()
    await until(() => h.connection.current().phase === 'failed')
    expect(h.connection.current()).toMatchObject({ phase: 'failed', error: 'Hermes signed this computer out. Sign in again.' })
    expect(h.sockets).toHaveLength(1)
  })

  it('clears what the window kept when the sign-in is cancelled, signed out or removed, and not while a saved host uses it', async () => {
    const h = proxied()
    const cancelled = h.connection.signIn({ url, method: 'browser' })
    await until(() => h.windows.length > 0)
    h.connection.cancelSignIn()
    expect(await cancelled).toEqual({ ok: false, error: 'Sign-in was cancelled.' })
    expect(h.windows[0]!.signal.aborted).toBe(true)
    expect(h.forgotten).toEqual([url])

    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    // Signing in again to the saved host and closing the window leaves its session alone.
    const again = h.connection.signIn({ url, method: 'browser' })
    await until(() => h.windows.length > 2)
    h.connection.cancelSignIn()
    await again
    expect(h.forgotten).toEqual([url])
    await until(() => h.connection.current().phase === 'open')
    h.connection.signOut()
    expect(h.forgotten).toEqual([url, url])
    expect(h.connection.current().phase).toBe('signed-out')
  })

  it('says signed out, with no socket left, when a first sign-in is cancelled after the window closed', async () => {
    const h = proxied({ gated: true })
    h.state.hold = Promise.withResolvers<void>()
    const signingIn = h.signIn({ _proxy: 'first', hermes_session: 's' })
    await until(() => h.connection.current().phase === 'connecting')
    h.connection.cancelSignIn()
    expect(h.connection.current().phase).toBe('signed-out')
    h.state.hold.resolve()
    expect(await signingIn).toMatchObject({ ok: false })
    await tick()
    expect(h.connection.current()).toMatchObject({ phase: 'signed-out' })
    expect(h.connection.current().url).toBeUndefined()
    expect(h.sockets.every(socket => socket.readyState === 3)).toBe(true)
    expect(h.store.get?.(url)).toBeFalsy()
    expect(h.forgotten).toEqual([url])
  })

  it('leaves no socket behind when the sign-in is cancelled while its socket connects', async () => {
    // The browser analogue of the OIDC test above (desktop#511): the dial is past browserSession, on the socket itself.
    const h = proxied({ heldSockets: true })
    const signingIn = h.signIn()
    await until(() => h.sockets.length > 0)
    expect(h.sockets).toHaveLength(1)
    h.connection.cancelSignIn()
    expect(await signingIn).toMatchObject({ ok: false })
    await tick()
    expect(h.sockets.every(socket => socket.readyState === 3)).toBe(true)
    expect(h.connection.current().phase).toBe('signed-out')
    expect(h.store.get?.(url)).toBeFalsy()
  })

  it('opens the host that was open again when a sign-in to another is cancelled after the window closed', async () => {
    const h = proxied()
    await h.signIn()
    await until(() => h.connection.current().phase === 'open')
    const other = 'https://other.example.com'
    const signingIn = h.connection.signIn({ url: other, method: 'browser' })
    await until(() => h.windows.length > 1)
    h.state.hold = Promise.withResolvers<void>()
    h.windows.at(-1)!.resolve({ _proxy: 'second' })
    await until(() => h.connection.current().phase === 'connecting' && h.connection.current().url === other)
    h.connection.cancelSignIn()
    h.state.hold.resolve()
    h.state.hold = null
    expect(await signingIn).toMatchObject({ ok: false })
    await until(() => h.connection.current().phase === 'open')
    expect(h.connection.current()).toMatchObject({ phase: 'open', url })
    expect(h.store.get?.(other)).toBeFalsy()
  })

  it('asks the window to try again when the dashboard couldn’t be asked, and to wait when the cookies don’t pass', async () => {
    const h = proxied()
    const signingIn = h.connection.signIn({ url, method: 'browser' })
    await until(() => h.windows.length > 0)
    expect(await h.windows[0]!.signedIn({})).toBeNull()
    h.state.down = true
    await expect(h.windows[0]!.signedIn({ _proxy: 'first' })).rejects.toThrow()
    h.state.down = false
    expect(await h.windows[0]!.signedIn({ _proxy: 'first' })).toEqual({ _proxy: 'renewed' })
    h.connection.cancelSignIn()
    await signingIn
  })

  it('says so when this build has no sign-in window', async () => {
    const connection = new Connection({ fetch: async () => json({}), store: createHostList(() => {}, { hosts: [], active: null }), createSocket: () => { throw new Error('none') }, onStatus: () => {}, onEvent: () => {} })
    expect(await connection.signIn({ url, method: 'browser' })).toEqual({ ok: false, error: 'Browser sign-in is unavailable.' })
  })
})

describe('a redirect of a signed-in request', () => {
  // Desktop issue 2516: fetch takes any header but Authorization and cookies along to wherever a redirect points.
  it.each(['token', 'open', 'password'] as const)('is followed on the dashboard only, so a %s sign-in and a proxy’s headers never leave it', async method => {
    const seen: { url: string; method: string; token: string | null; cookie: string | null; proxy: string | null }[] = []
    const moved = (to: string, status = 302) => new Response(null, { status, headers: { Location: to } })
    const fetchImpl: Fetch = async (input, init = {}) => {
      const url = String(input)
      const headers = new Headers(init.headers)
      seen.push({ url, method: init.method ?? 'GET', token: headers.get(SESSION_TOKEN_HEADER), cookie: headers.get('cookie'), proxy: headers.get('cf-access-client-secret') })
      const { origin, pathname } = new URL(url)
      if (origin !== 'https://h') return json({ took: true })
      // Fetch's own following, with the headers it keeps: what the request must not ask for.
      const answer = (location: string, status?: number): Promise<Response> | Response => (init.redirect === 'manual' ? moved(location, status) : fetchImpl(new URL(location, url).href, init))
      if (pathname === '/') return new Response('<script>window.__HERMES_SESSION_TOKEN__="tok"</script>', { headers: { 'Content-Type': 'text/html' } })
      if (pathname === '/auth/password-login') return new Response('{}', { headers: { 'Set-Cookie': 'session=s1; Path=/' } })
      if (pathname === '/api/auth/ws-ticket') return json({ ticket: 'T' })
      if (pathname === '/api/elsewhere') return answer('https://other.example/take')
      if (pathname === '/api/moved') return answer('/api/here')
      if (pathname === '/api/kept') return answer('/api/here', 307)
      return json({ ok: true })
    }
    const connection = new Connection({
      fetch: fetchImpl,
      store: { load: () => null, save: () => {}, clear: () => {} },
      createSocket: () => new FakeSocket('wss://h/ws', {}, true) as unknown as WebSocketLike,
      onStatus: () => {},
      onEvent: () => {},
      setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
      clearTimeout: () => undefined
    })
    const signIn = { url: 'https://h', method, headers: { 'CF-Access-Client-Id': 'id', 'CF-Access-Client-Secret': 'proxy' }, ...(method === 'token' ? { token: 'tok' } : {}), ...(method === 'password' ? { username: 'eva', password: 'pw' } : {}) }
    expect(await connection.signIn(signIn as Parameters<typeof connection.signIn>[0])).toMatchObject({ ok: true })
    seen.length = 0

    await expect(connection.http('GET', '/api/elsewhere')).rejects.toMatchObject({ code: 302 })
    expect(seen.map(s => s.url)).toEqual(['https://h/api/elsewhere'])

    const carried = method === 'password' ? { token: null, cookie: 'session=s1' } : { token: 'tok', cookie: null }
    expect(await connection.http('GET', '/api/moved')).toEqual({ ok: true })
    expect(seen.at(-1)).toEqual({ url: 'https://h/api/here', method: 'GET', proxy: 'proxy', ...carried })
    expect(await connection.http('POST', '/api/kept', { a: 1 })).toEqual({ ok: true })
    expect(seen.at(-1)).toEqual({ url: 'https://h/api/here', method: 'POST', proxy: 'proxy', ...carried })
  })
})
