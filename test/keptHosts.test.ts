import { describe, expect, it } from 'vitest'
import type { Fetch } from '../src/main/auth'
import { createHostList } from '../src/main/hosts'
import { KEPT_BACKOFF, KEPT_RPC_METHODS, KeptHosts, keptGuestInviteWritable, keptGuestLiveWritable, keptPinWritable, keptProfileDeleteWritable, keptRpcWritable, MAX_KEPT, STOP_GRACE_MS } from '../src/main/keptHosts'
import { Connection, type SavedConnection } from '../src/main/connection'
import type { ConnectionStatus, KeptHost } from '../src/shared/ipc'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'
import { badgeLetters } from '../src/shared/hostNames'
import {
  badgeColor,
  BADGE_PALETTE,
  hostBadge,
  launchRows,
  openBotAfterSwitch,
  showProfileAfterSwitch,
  takeProfileAfterSwitch,
  editProfileAfterSwitch,
  takeEditProfileAfterSwitch,
  otherHostsChats,
  keptChatsPath,
  mergeKeptChats,
  combinedRooms,
  dropKeptCopy,
  keptRoomsByHost,
  openRoomAfterSwitch,
  takeRoomAfterSwitch,
  AFTER_SWITCH_MS,
  KEPT_CHATS_PER_PROFILE,
  otherHostsWaiting,
  profileNames,
  pulseChips,
  takeBotAfterSwitch,
  keptWorkKey,
  keptWorkPath,
  withoutTheirWork,
  type KeptWaitingRow,
  type OtherChatRow,
  type OtherRoom
} from '../src/renderer/src/state/keptHosts'
import { sameBotWork } from '../src/renderer/src/state/work'
import type { WaitingRow } from '../src/renderer/src/state/needsYou'
import type { Room } from '../src/renderer/src/state/groups'
import type { RoomCopy } from '../src/renderer/src/state/roomCopies'

class FakeSocket extends EventTarget {
  readyState = 0
  constructor(readonly url: string) {
    super()
    setTimeout(() => {
      if (this.readyState === 3) return
      this.readyState = 1
      this.dispatchEvent(new Event('open'))
    }, 0)
  }
  sent: string[] = []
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
  drop() {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1006 }))
  }
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })
const tick = () => new Promise(resolve => setTimeout(resolve, 5))
async function until(done: () => boolean) {
  for (let i = 0; i < 200 && !done(); i++) await tick()
}

const host = (url: string, extra: Partial<SavedConnection> = {}): SavedConnection => ({ url, method: 'token', token: 't', combined: true, ...extra })
const open = (url: string): ConnectionStatus => ({ phase: 'open', url })

function harness(hosts: SavedConnection[], opts: { refuse?: string[]; down?: string[]; beforeStop?: (url: string) => Promise<unknown> | void; windowed?: () => string[]; onStatus?: (url: string, status: ConnectionStatus) => void } = {}) {
  const written: SavedConnection[][] = []
  const store = createHostList(list => written.push(list), { hosts, active: hosts[0]?.url ?? null })
  const sockets: FakeSocket[] = []
  const changes: KeptHost[][] = []
  const timers: { fn: () => void; ms: number }[] = []
  const fetchImpl: Fetch = async (input, init) => {
    const url = new URL(String(input))
    const origin = url.origin
    if (opts.down?.includes(origin)) throw new TypeError('fetch failed')
    if (url.pathname === '/auth/password-login') {
      if (opts.refuse?.includes(origin)) return json({ detail: 'Bad password' }, 401)
      return json({ ok: true }, 200, { 'Set-Cookie': 'hermes_session=s1; Path=/' })
    }
    if (url.pathname === '/api/auth/ws-ticket') return opts.refuse?.includes(origin) ? json({ detail: 'Not authenticated' }, 401) : json({ ticket: 'T' })
    if (url.pathname === '/api/profiles') return json({ profiles: [{ name: 'default' }, { name: 'mira' }] })
    if (url.pathname.startsWith('/api/profiles/') || url.pathname === '/api/plugins/conduit_push/guests/invites')
      return json({ method: init?.method ?? 'GET', path: url.pathname })
    if (url.pathname.startsWith('/api/cron/jobs') || url.pathname.startsWith('/api/plugins/kanban/')) return json({ method: init?.method ?? 'GET', path: url.pathname })
    if (url.pathname.startsWith('/api/sessions/') || ['/api/plugins/conduit_push/conduit-prefs', '/api/plugins/conduit_push/workstreams/settings'].includes(url.pathname))
      return json({ method: init?.method ?? 'GET', path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (url.pathname === '/api/plugins/conduit_push/capabilities') return json({ ok: true, name: `Hermes at ${url.hostname}` })
    return json({ detail: 'Not Found' }, 404)
  }
  const hermesNames: [string, string][] = []
  const statuses: [string, string][] = []
  const events: [string, string][] = []
  const kept = new KeptHosts({
    fetch: fetchImpl,
    store,
    createSocket: url => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket as unknown as WebSocketLike
    },
    onChange: list => changes.push(list),
    windowed: opts.windowed,
    onHermesName: (url, name) => hermesNames.push([url, name]),
    onStatus: (url, status) => {
      statuses.push([url, status.phase])
      opts.onStatus?.(url, status)
    },
    onEvent: (url, event) => events.push([url, event.type]),
    beforeStop: opts.beforeStop,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: () => undefined
  })
  const state = (url: string) => kept.list().find(h => h.url === url)?.state
  return { kept, store, sockets, changes, timers, written, state, hermesNames, statuses, events }
}

describe('combined dashboards in the main process', () => {
  it("reads each kept host's Hermes name once it connects", async () => {
    const h = harness([host('https://a.example'), host('https://b.example'), host('http://10.0.0.2:9119')])
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live' && h.hermesNames.length > 0)
    // Only an address that names nothing asks: a DNS name is never replaced.
    expect(h.hermesNames).toEqual([['http://10.0.0.2:9119', 'Hermes at 10.0.0.2']])
  })

  it("connects the group's others once the one on screen has, and drops their events", async () => {
    const h = harness([host('https://a.example'), host('https://b.example'), host('https://c.example')])
    h.kept.sync({ phase: 'connecting', url: 'https://a.example' })
    expect(h.kept.list()).toEqual([])
    h.kept.sync(open('https://a.example'))
    expect(h.kept.list().map(k => k.url)).toEqual(['https://b.example', 'https://c.example'])
    await until(() => h.state('https://b.example') === 'live' && h.state('https://c.example') === 'live')
    expect(h.kept.list()).toEqual([
      { url: 'https://b.example', state: 'live' },
      { url: 'https://c.example', state: 'live' }
    ])
    expect(h.sockets.map(s => new URL(s.url).host)).toEqual(['b.example', 'c.example'])
    // Reads go through the kept connection.
    expect(await h.kept.http('https://b.example', '/api/profiles')).toEqual({ profiles: [{ name: 'default' }, { name: 'mira' }] })
    // Tasks changes another dashboard's scheduled jobs and task board in place; nothing else is written there.
    expect(await h.kept.http('https://b.example', '/api/cron/jobs/j1/pause?profile=mira', 'POST', { profile: 'mira' })).toEqual({ method: 'POST', path: '/api/cron/jobs/j1/pause' })
    expect(await h.kept.http('https://b.example', '/api/plugins/kanban/tasks/t1', 'PATCH', { status: 'done' })).toEqual({ method: 'PATCH', path: '/api/plugins/kanban/tasks/t1' })
    await expect(h.kept.http('https://b.example', '/api/sessions/s1', 'DELETE')).rejects.toThrow(/Only reads/)
    // Turning the new way of working on for that Hermes goes through; a bot's own work settings stay blocked.
    const work = '/api/plugins/conduit_push/workstreams/settings'
    expect(await h.kept.http('https://b.example', work, 'POST', { managed_work_host: 'on' })).toEqual({ method: 'POST', path: work, body: { managed_work_host: 'on' } })
    await expect(h.kept.http('https://b.example', work, 'POST', { enabled: 'off' })).rejects.toThrow(/Only reads/)
    // Pinning/unpinning and syncing chats.pinned_order go through; rename, archive, delete, and other prefs stay blocked (issue 1427).
    expect(await h.kept.http('https://b.example', '/api/sessions/s1?profile=mira', 'PATCH', { pinned: true, profile: 'mira', expected_revision: 2 })).toEqual({
      method: 'PATCH',
      path: '/api/sessions/s1',
      body: { pinned: true, profile: 'mira', expected_revision: 2 }
    })
    expect(
      await h.kept.http('https://b.example', '/api/plugins/conduit_push/conduit-prefs?profile=mira', 'PUT', {
        installation_id: 'desktop-1',
        device: 'CollaborativeIA for desktop',
        changes: { 'chats.pinned_order': ['s1'] }
      })
    ).toMatchObject({ method: 'PUT', path: '/api/plugins/conduit_push/conduit-prefs' })
    await expect(h.kept.http('https://b.example', '/api/sessions/s1', 'PATCH', { title: 'renamed' })).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/sessions/s1', 'PATCH', { pinned: true, title: 'sneaky' })).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/sessions/s1/extra', 'PATCH', { pinned: true })).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/plugins/conduit_push/conduit-prefs', 'PUT', { changes: { 'bots.order': ['a'] } })).rejects.toThrow(/Only reads/)
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.pinned_order': null } })).toBe(true)
    // Filing another combined host's chat syncs its chats.categories, alone and well formed (issue 3899).
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.categories': { order: ['Work'], chats: { default: { s1: 'Work' } } } } })).toBe(true)
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.categories': null } })).toBe(true)
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.categories': { order: 'Work', chats: {} } } })).toBe(false)
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.categories': { order: [], chats: { default: { s1: 3 } } } } })).toBe(false)
    expect(keptPinWritable('PUT', '/api/plugins/conduit_push/conduit-prefs', { changes: { 'chats.categories': null, 'bots.order': [] } })).toBe(false)
    expect(keptPinWritable('PATCH', '/api/sessions/%2e%2e/x', { pinned: true })).toBe(false)
    await expect(h.kept.http('https://b.example', '/api/cron/jobs/../../sessions/s1', 'DELETE')).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/cron/jobsx', 'POST')).rejects.toThrow(/Only reads/)
    // Dot segments the URL parser would resolve, percent-encoded or not, never get past the prefix.
    for (const sneaky of ['/api/plugins/kanban/%2e%2e/%2e%2e/%2e%2e/api/sessions/s1', '/api/plugins/kanban/%2E%2E/x', '/api/cron/jobs/.%2e/x', '/api/cron/jobs/%2e./x'])
      await expect(h.kept.http('https://b.example', sneaky, 'DELETE')).rejects.toThrow(/Only reads/)
    // Only reads go over a kept socket.
    await expect(h.kept.rpc('https://b.example', 'prompt.submit', {})).rejects.toThrow(/Only reads/)
    await expect(h.kept.rpc('https://b.example', 'profiles.set_asset', {})).rejects.toThrow(/Only reads/)
    await expect(h.kept.rpc('https://b.example', 'profiles.delete', { name: 'x' })).rejects.toThrow(/Only reads/)
    // A bot's look is the one change: nothing else rides along in that call.
    await expect(h.kept.rpc('https://b.example', 'profiles.configure', { name: 'x', soul: 'y' })).rejects.toThrow(/Only reads/)
    await expect(h.kept.rpc('https://b.example', 'profiles.configure', { name: 'x', ui_meta: { other: {} } })).rejects.toThrow(/Only reads/)
    // Its bots' pictures are a read, and so are its list of group chats and its models (a scheduled job's there).
    expect(KEPT_RPC_METHODS).toEqual(['profiles.list', 'profiles.get_asset', 'groups.list', 'model.options', 'pet.info.meta', 'pet.info', 'setup.runtime_check', 'session.active_list', 'groups.capabilities'])
    await expect(h.kept.rpc('https://d.example', 'profiles.list')).rejects.toThrow(/Not connected/)
    // One not connected now says the request never left, as the dashboard showing does (desktop#744 review).
    await expect(h.kept.rpc('https://d.example', 'profiles.list')).rejects.toMatchObject({ data: { reason: 'not_connected' } })
    await expect(h.kept.http('https://d.example', '/api/profiles')).rejects.toMatchObject({ data: { reason: 'not_connected' } })
  })

  it("connects the group's others beside one on screen that's down, so one Hermes down never locks the group out (hermes-conduit issue 3898)", async () => {
    const h = harness([host('https://a.example'), host('https://b.example')])
    h.kept.sync({ phase: 'reconnecting', url: 'https://a.example', error: 'fetch failed', retryInSeconds: 2 })
    expect(h.kept.list().map(k => k.url)).toEqual(['https://b.example'])
    await until(() => h.state('https://b.example') === 'live')
    expect(h.state('https://b.example')).toBe('live')
    // Signed out or refused on screen isn't down: nothing starts.
    const refused = harness([host('https://a.example'), host('https://b.example')])
    refused.kept.sync({ phase: 'failed', url: 'https://a.example', error: 'Sign in again.' })
    expect(refused.kept.list()).toEqual([])
  })

  it('needs two in the group, keeps at most eleven beside the one on screen, and connects beside one left out', async () => {
    const one = harness([host('https://a.example', { combined: undefined }), host('https://b.example')])
    one.kept.sync(open('https://a.example'))
    expect(one.kept.list()).toEqual([])

    const urls = 'abcdefghijklmn'.split('').map(n => `https://${n}.example`)
    const many = harness([host('https://z.example', { combined: undefined }), ...urls.map(u => host(u))])
    many.kept.sync(open('https://z.example'))
    expect(MAX_KEPT).toBe(11)
    expect(many.kept.list().map(k => k.url)).toEqual(urls.slice(0, MAX_KEPT))
  })

  it('keeps a host with a dashboard window of its own, combined or not, first, and lets it go when the window closes', async () => {
    let windowed: string[] = ['https://c.example']
    const h = harness(
      [host('https://a.example', { combined: undefined }), host('https://b.example', { combined: undefined }), host('https://c.example', { combined: undefined })],
      { windowed: () => windowed }
    )
    h.kept.sync(open('https://a.example'))
    expect(h.kept.wanted('https://a.example')).toEqual(['https://c.example'])
    expect(h.kept.list().map(k => k.url)).toEqual(['https://c.example'])
    // The one on screen, and one no longer saved, are never kept for a window.
    windowed = ['https://a.example', 'https://gone.example', 'https://c.example']
    expect(h.kept.wanted('https://a.example')).toEqual(['https://c.example'])
    windowed = []
    h.kept.sync(open('https://a.example'))
    expect(h.kept.list()).toEqual([])
  })

  it('puts dashboard windows before the combined group, inside the cap', () => {
    const urls = 'abcdefghijklmn'.split('').map(n => `https://${n}.example`)
    const h = harness([host('https://z.example', { combined: undefined }), ...urls.map(u => host(u)), host('https://w.example', { combined: undefined })], {
      windowed: () => ['https://w.example', 'https://c.example']
    })
    const wanted = h.kept.wanted('https://z.example')
    expect(wanted.length).toBe(MAX_KEPT)
    expect(wanted.slice(0, 3)).toEqual(['https://w.example', 'https://c.example', 'https://a.example'])
    expect(wanted.filter(u => u === 'https://c.example')).toHaveLength(1)
  })

  it("hands a kept host's connection, status and events to the chat windows open on it, until it's let go", async () => {
    const h = harness([host('https://a.example'), host('https://b.example'), host('https://c.example', { combined: undefined })])
    // The hosts a chat window can stay on beside the one on screen, connected yet or not.
    expect(h.kept.wanted('https://a.example')).toEqual(['https://b.example'])
    expect(h.kept.connection('https://b.example')).toBeNull()
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    expect(h.statuses).toContainEqual(['https://b.example', 'open'])
    const kept = h.kept.connection('https://b.example')!
    expect(kept.current()).toMatchObject({ phase: 'open', url: 'https://b.example' })
    h.sockets[0]!.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'message.delta', session_id: 's1', payload: { text: 'hi' } } })
    await until(() => h.events.length > 0)
    expect(h.events).toEqual([['https://b.example', 'message.delta']])
    // Let go (here a sign-out): nothing more from it.
    const before = h.statuses.length
    h.kept.sync({ phase: 'signed-out' })
    h.sockets[0]!.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'message.delta', session_id: 's1', payload: { text: 'more' } } })
    await tick()
    expect(h.statuses).toHaveLength(before)
    expect(h.events).toHaveLength(1)
    expect(h.kept.connection('https://b.example')).toBeNull()
  })

  it('lets the switch target go and keeps the one left, once the new one has connected', async () => {
    const h = harness([host('https://a.example'), host('https://b.example')])
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    const socket = h.sockets[0]!
    h.kept.sync({ phase: 'connecting', url: 'https://b.example' })
    expect(h.kept.list()).toEqual([])
    expect(socket.readyState).toBe(3)
    h.kept.sync(open('https://b.example'))
    expect(h.kept.list().map(k => k.url)).toEqual(['https://a.example'])
  })

  it("lets a stopping host's last work go through its connection before it closes (desktop#351)", async () => {
    let finish = () => {}
    const during: (Connection | null)[] = []
    const h = harness([host('https://a.example'), host('https://b.example')], {
      beforeStop: url => {
        during.push(h.kept.connection(url))
        return new Promise<void>(resolve => (finish = resolve))
      }
    })
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    const socket = h.sockets[0]!
    h.kept.sync({ phase: 'locked' })
    // Its work found the connection, which stays open, though no longer kept, until that work is done.
    expect(during).toHaveLength(1)
    expect(during[0]).not.toBeNull()
    expect(h.kept.list()).toEqual([])
    expect(h.kept.connection('https://b.example')).toBeNull()
    expect(socket.readyState).toBe(1)
    finish()
    await tick()
    expect(socket.readyState).toBe(3)
  })

  it("closes a stopping host's connection after the grace even when its last work hangs", async () => {
    const h = harness([host('https://a.example'), host('https://b.example')], { beforeStop: () => new Promise(() => {}) })
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    const socket = h.sockets[0]!
    h.kept.sync({ phase: 'locked' })
    expect(socket.readyState).toBe(1)
    const grace = h.timers.find(t => t.ms === STOP_GRACE_MS)!
    grace.fn()
    expect(socket.readyState).toBe(3)
  })

  it('clears the grace timer once the last work settles first', async () => {
    const cleared: unknown[] = []
    const h = harness([host('https://a.example'), host('https://b.example')], { beforeStop: () => Promise.resolve() })
    ;(h.kept as unknown as { deps: { clearTimeout: (handle: unknown) => void } }).deps.clearTimeout = handle => cleared.push(handle)
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    h.kept.sync({ phase: 'locked' })
    await tick()
    expect(h.sockets[0]!.readyState).toBe(3)
    expect(cleared).toHaveLength(1)
  })

  it('lets everything go on sign-out, a lock, or the group dropping under two', async () => {
    const h = harness([host('https://a.example'), host('https://b.example')])
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    h.kept.sync({ phase: 'locked' })
    expect(h.kept.list()).toEqual([])
    h.kept.sync(open('https://a.example'))
    expect(h.kept.list()).toHaveLength(1)
    h.store.setCombined!('https://b.example', false)
    h.kept.sync(open('https://a.example'))
    expect(h.kept.list()).toEqual([])
    expect(h.changes.at(-1)).toEqual([])
  })

  it('says a refused sign-in needs a tap, and tries one that is down again on the long backoff', async () => {
    const h = harness([host('https://a.example'), host('https://b.example', { method: 'password', username: 'e', password: 'x', token: undefined }), host('https://c.example', { method: 'open', token: undefined })], {
      refuse: ['https://b.example'],
      down: ['https://c.example']
    })
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'signIn' && h.state('https://c.example') === 'down')
    expect(h.state('https://b.example')).toBe('signIn')
    expect(h.state('https://c.example')).toBe('down')
    // Only the one that's down waits on a retry, 30 s first.
    expect(h.timers.map(t => t.ms)).toEqual([KEPT_BACKOFF.baseDelayMs])
  })

  it('is live by the time its first open status is told, so a move onto it then takes up its socket (issue 3898)', async () => {
    let taken: unknown = undefined
    let kept: KeptHosts | null = null
    const h = harness([host('https://a.example'), host('https://b.example')], {
      onStatus: (url, status) => {
        // As main's move off a down host does: the window switches to the kept host as it opens.
        if (url === 'https://b.example' && status.phase === 'open' && taken === undefined) taken = kept!.take(url)
      }
    })
    kept = h.kept
    h.kept.sync({ phase: 'reconnecting', url: 'https://a.example' })
    await until(() => taken !== undefined)
    expect(taken).not.toBeNull()
  })

  it('saves a kept host’s new cookies without opening it, and a sign-in again keeps it combined', () => {
    const h = harness([host('https://a.example'), host('https://b.example')])
    h.store.update!({ ...host('https://b.example'), combined: undefined, cookies: { s: '2' } })
    expect(h.store.load()!.url).toBe('https://a.example')
    expect(h.store.get!('https://b.example')).toMatchObject({ cookies: { s: '2' }, combined: true })
    h.store.save({ url: 'https://b.example', method: 'token', token: 'new' })
    expect(h.store.list!().find(x => x.url === 'https://b.example')).toMatchObject({ combined: true })
  })
})

describe('switching to a kept combined host', () => {
  /** The window's connection beside the kept hosts, sharing their store and sockets, wired as index.ts wires them. */
  function windowHarness(hosts: SavedConnection[]) {
    const h = harness(hosts)
    const statuses: ConnectionStatus[] = []
    const events: string[] = []
    const requests: string[][] = []
    const connection = new Connection({
      fetch: async () => json({}),
      store: h.store,
      createSocket: url => {
        const socket = new FakeSocket(url)
        h.sockets.push(socket)
        return socket as unknown as WebSocketLike
      },
      onStatus: status => {
        statuses.push(status)
        h.kept.sync(status)
      },
      onEvent: event => events.push(event.type),
      onRequests: list => requests.push(list.map(r => r.id))
    })
    return { ...h, connection, statuses, events, requests }
  }

  it('takes up the kept socket rather than dialing again, and keeps the one left beside it', async () => {
    const h = windowHarness([host('https://a.example'), host('https://b.example')])
    await h.connection.restore()
    await until(() => h.connection.current().phase === 'open' && h.state('https://b.example') === 'live')
    const bSocket = h.sockets.find(s => new URL(s.url).host === 'b.example')!
    const aSocket = h.sockets.find(s => new URL(s.url).host === 'a.example')!
    // A question asked on B while it was kept comes along.
    bSocket.serverSends({ jsonrpc: '2.0', id: 'srq-b', method: 'approval', params: { session_id: 's1' } })
    const before = h.sockets.length
    expect(h.connection.switchHost('https://b.example', url => h.kept.take(url))).toBe(true)
    // Open at once, on B's own socket, with no dial for B.
    expect(h.connection.current()).toMatchObject({ phase: 'open', url: 'https://b.example' })
    expect(h.statuses.filter(s => s.url === 'https://b.example').map(s => s.phase)).toEqual(['open'])
    expect(h.sockets.slice(before).some(s => new URL(s.url).host === 'b.example')).toBe(false)
    expect(h.requests.at(-1)).toEqual(['srq-b'])
    expect(aSocket.readyState).toBe(3)
    // B's events now reach the window.
    bSocket.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'message.delta', session_id: 's1', payload: {} } })
    expect(h.events).toContain('message.delta')
    // A is kept beside it now, on a socket of its own.
    await until(() => h.state('https://a.example') === 'live')
    expect(h.kept.list()).toEqual([{ url: 'https://a.example', state: 'live' }])
    // B dropping is the window's to redial.
    bSocket.drop()
    expect(h.connection.current()).toMatchObject({ phase: 'reconnecting', url: 'https://b.example' })
  })

  it("answers the session authority's question asked on a kept host in its chat's profile after the switch (issue 3626)", async () => {
    const h = windowHarness([host('https://a.example'), host('https://b.example')])
    await h.connection.restore()
    await until(() => h.connection.current().phase === 'open' && h.state('https://b.example') === 'live')
    const bSocket = h.sockets.find(s => new URL(s.url).host === 'b.example')!
    const frames = () => bSocket.sent.map(f => JSON.parse(f) as { id?: string; method?: string; params?: Record<string, unknown> })
    // A call on B named the chat's profile while B was kept.
    const read = h.kept.rpc('https://b.example', 'model.options', { session_id: 's1', profile: 'furina' })
    await until(() => frames().some(f => f.method === 'model.options'))
    bSocket.serverSends({ jsonrpc: '2.0', id: frames().find(f => f.method === 'model.options')!.id, result: { providers: [] } })
    await read
    bSocket.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'clarify.request', session_id: 's1', payload: { kind: 'clarify', prompt_id: 'clr-b', execution_generation: 2, question: 'Which?', choices: ['A'] } } })
    expect(h.connection.switchHost('https://b.example', url => h.kept.take(url))).toBe(true)
    expect(h.requests.at(-1)).toEqual(['clr-b'])
    const answered = h.connection.answerRequest('clr-b', { answer: 'A' })
    await until(() => frames().some(f => f.method === 'clarify.respond'))
    const respond = frames().find(f => f.method === 'clarify.respond')!
    expect(respond.params).toEqual({ session_id: 's1', execution_generation: 2, prompt_id: 'clr-b', answer: 'A', profile: 'furina' })
    bSocket.serverSends({ jsonrpc: '2.0', id: respond.id, result: { status: 'resolved', prompt_id: 'clr-b' } })
    await expect(answered).resolves.toBe(true)
    // Back on A, a chat that happens to share B's session id isn't routed to B's profile.
    await until(() => h.state('https://a.example') === 'live')
    expect(h.connection.switchHost('https://a.example', url => h.kept.take(url))).toBe(true)
    const aSocket = h.sockets.filter(s => new URL(s.url).host === 'a.example').at(-1)!
    const aFrames = () => aSocket.sent.map(f => JSON.parse(f) as { id?: string; method?: string; params?: Record<string, unknown> })
    aSocket.serverSends({ jsonrpc: '2.0', method: 'event', params: { type: 'clarify.request', session_id: 's1', payload: { kind: 'clarify', prompt_id: 'clr-a', execution_generation: 1, question: 'Which?', choices: ['A'] } } })
    const onA = h.connection.answerRequest('clr-a', { answer: 'A' })
    await until(() => aFrames().some(f => f.method === 'clarify.respond'))
    const aRespond = aFrames().find(f => f.method === 'clarify.respond')!
    expect(aRespond.params).toEqual({ session_id: 's1', execution_generation: 1, prompt_id: 'clr-a', answer: 'A' })
    aSocket.serverSends({ jsonrpc: '2.0', id: aRespond.id, result: { status: 'resolved', prompt_id: 'clr-a' } })
    await expect(onA).resolves.toBe(true)
  })

  it('dials as usual when the kept host isn’t connected', async () => {
    const h = windowHarness([host('https://a.example'), host('https://b.example')])
    await h.connection.restore()
    await until(() => h.connection.current().phase === 'open')
    // B hasn't connected yet.
    expect(h.kept.take('https://b.example')).toBeNull()
    expect(h.connection.switchHost('https://b.example', url => h.kept.take(url))).toBe(true)
    expect(h.connection.current()).toMatchObject({ phase: 'connecting', url: 'https://b.example' })
    await until(() => h.connection.current().phase === 'open')
    expect(h.connection.current().url).toBe('https://b.example')
  })
})

describe('combined dashboards in the window', () => {
  const hosts = [
    { url: 'https://home.example', method: 'open' as const, combined: true },
    { url: 'https://alone.example', method: 'open' as const },
    { url: 'https://studio.example', method: 'open' as const, combined: true }
  ]
  const name = (url: string) => new URL(url).host

  it('badges only the group, by place in the saved order', () => {
    expect(hostBadge(hosts, 'https://home.example', name)).toEqual({ letter: 'H', color: BADGE_PALETTE[0], name: 'home.example' })
    expect(hostBadge(hosts, 'https://studio.example', name)).toMatchObject({ letter: 'S', color: BADGE_PALETTE[1] })
    expect(hostBadge(hosts, 'https://alone.example', name)).toBeNull()
    expect(hostBadge([hosts[0]!], 'https://home.example', name)).toBeNull()
  })

  it('numbers the group where two names start alike, so no two badges read the same', () => {
    const lan = [
      { url: 'http://192.168.1.5:9119', method: 'open' as const, combined: true },
      { url: 'http://192.168.1.6:9119', method: 'open' as const, combined: true },
      { url: 'https://studio.example', method: 'open' as const, combined: true }
    ]
    expect(lan.map(h => hostBadge(lan, h.url, name)?.letter)).toEqual(['1', '2', 'S'])
    expect(badgeLetters(['Furina', 'conduit'])).toEqual(['F', 'C'])
    // A place number that would match another's letter: every badge its place.
    expect(badgeLetters(['192.168.1.5', '192.168.1.6', '2nd home'])).toEqual(['1', '2', '3'])
  })

  it('gives a seventh member a hue of its own', () => {
    const seventh = badgeColor(6)
    expect(seventh).toMatch(/^hsl\(/)
    expect(badgeColor(7)).not.toBe(seventh)
  })

  it('reads profile names, adding default, and treats an empty list as no answer', () => {
    expect(profileNames({ profiles: [{ name: 'mira' }, 'kai'] })).toEqual(['default', 'mira', 'kai'])
    expect(profileNames({ profiles: [] })).toBeNull()
    expect(profileNames({ detail: 'x' })).toBeNull()
  })

  const row = (id: string, host?: string): WaitingRow & { host?: string } => ({ id, kind: 'question', sessionIds: ['s'], title: 'T', summary: '', questions: 1, at: 1, ...(host ? { host } : {}) })

  it('shows a wait once when two hosts are one Hermes, as this host’s', () => {
    const kept = [row('w1', 'https://studio.example'), row('w2', 'https://studio.example'), row('w2', 'https://other.example')] as KeptWaitingRow[]
    expect(otherHostsWaiting(kept, [row('w1')]).map(r => `${r.id}@${r.host}`)).toEqual(['w2@https://studio.example'])
  })

  const chat = (id: string, host?: string) => ({ id, title: id, pinned: false, ...(host ? { host } : {}) })

  it('lists another host’s chat once, and not one this host lists too', () => {
    const other = [chat('c1', 'https://studio.example'), chat('c2', 'https://studio.example'), chat('c2', 'https://third.example')] as OtherChatRow[]
    expect(otherHostsChats(other, [chat('c1')]).map(r => `${r.id}@${r.host}`)).toEqual(['c2@https://studio.example'])
    expect(otherHostsChats(other, null)).toHaveLength(2)
  })

  it('leaves out another host’s workstreams, by their own bot’s work there, one continued under a new id too', () => {
    const row = (id: string, more: Partial<OtherChatRow> = {}): OtherChatRow => ({ id, title: id, pinned: false, host: 'https://studio.example', profile: 'herta', ...more })
    const work = new Map([
      [keptWorkKey('https://studio.example', 'herta'), { working: 0, needsYou: 0, chats: [], sessions: ['s-W1', 's-W2'] }],
      [keptWorkKey('https://studio.example', 'default'), { working: 0, needsYou: 0, chats: [], sessions: ['s-W3'] }]
    ])
    const rows = [
      row('plain'),
      row('s-W1', { profile: 'Herta' }),
      row('s-W2b', { lineageRoot: 's-W2' }),
      row('s-W3', { profile: undefined }),
      // The same id with another bot, or on another host, is a chat of its own.
      row('s-W3'),
      row('s-W1', { host: 'https://third.example' })
    ]
    expect(withoutTheirWork(rows, work).map(r => `${r.id}@${r.host}`)).toEqual(['plain@https://studio.example', 's-W3@https://studio.example', 's-W1@https://third.example'])
    expect(withoutTheirWork(rows, new Map())).toHaveLength(6)
  })

  it('reads 50 of each of another host’s profiles, newest first, each chat once', () => {
    expect(KEPT_CHATS_PER_PROFILE).toBe(50)
    const path = new URL(`https://x${keptChatsPath('mira bot')}`)
    expect(path.pathname).toBe('/api/profiles/sessions')
    expect(path.searchParams.get('limit')).toBe('50')
    expect(path.searchParams.get('profile')).toBe('mira bot')
    expect(path.searchParams.get('archived')).toBe('exclude')
    const page = (rows: [string, string, number, boolean?][]) => ({
      sessions: rows.map(([id, profile, at, pinned]) => ({ id, title: id, profile, last_active: at, message_count: 3, ...(pinned ? { pinned: true } : {}) }))
    })
    const merged = mergeKeptChats('https://studio.example', [
      page([['d1', 'default', 300, true], ['d2', 'default', 100]]),
      // A Hermes that ignores `profile` answers every profile again.
      page([['m1', 'mira', 200], ['d1', 'default', 300, true]])
    ])
    expect(merged.map(r => `${r.id}@${r.host}`)).toEqual(['d1@https://studio.example', 'm1@https://studio.example', 'd2@https://studio.example'])
    expect(merged.map(r => r.pinned)).toEqual([true, false, false])
  })

  it('opens another host’s bot once that host’s bots are read', () => {
    const bot = { name: 'mira', title: 'Mira' } as never
    openBotAfterSwitch({ host: 'https://studio.example', bot })
    expect(takeBotAfterSwitch('https://studio.example', null)).toBeNull()
    expect(takeBotAfterSwitch('https://home.example', [bot])).toBeNull()
    expect(takeBotAfterSwitch('https://studio.example', [bot])).toBe(bot)
    expect(takeBotAfterSwitch('https://studio.example', [bot])).toBeNull()
  })

  it('shows another host’s profile in the chat list once that host’s bots are read, and forgets one it no longer lists', () => {
    const bot = { name: 'Mira', title: 'Mira' } as never
    showProfileAfterSwitch({ host: 'https://studio.example', bot: { name: 'mira', title: 'Mira' } as never })
    expect(takeProfileAfterSwitch('https://studio.example', null)).toBeNull()
    expect(takeProfileAfterSwitch('https://home.example', [bot])).toBeNull()
    expect(takeProfileAfterSwitch('https://studio.example', [bot])).toBe(bot)
    expect(takeProfileAfterSwitch('https://studio.example', [bot])).toBeNull()
    showProfileAfterSwitch({ host: 'https://studio.example', bot: { name: 'gone', title: 'Gone' } as never })
    expect(takeProfileAfterSwitch('https://studio.example', [bot])).toBeNull()
    expect(takeProfileAfterSwitch('https://studio.example', [{ name: 'gone', title: 'Gone' } as never])).toBeNull()
  })

  it('opens another host’s bot in its editor once that host’s bots are read, and forgets one it no longer lists', () => {
    const bot = { name: 'Mira', title: 'Mira' } as never
    editProfileAfterSwitch({ host: 'https://studio.example', bot: { name: 'mira', title: 'Mira' } as never })
    expect(takeEditProfileAfterSwitch('https://studio.example', null)).toBeNull()
    expect(takeEditProfileAfterSwitch('https://home.example', [bot])).toBeNull()
    expect(takeEditProfileAfterSwitch('https://studio.example', [bot])).toBe(bot)
    expect(takeEditProfileAfterSwitch('https://studio.example', [bot])).toBeNull()
    editProfileAfterSwitch({ host: 'https://studio.example', bot: { name: 'gone', title: 'Gone' } as never })
    expect(takeEditProfileAfterSwitch('https://studio.example', [{ name: 'mira', title: 'Mira' } as never])).toBeNull()
  })

  it('forgets a profile or bot whose switch never landed, whichever host asks next (#324)', () => {
    const bot = { name: 'mira', title: 'Mira' } as never
    const late = 1_000 + AFTER_SWITCH_MS + 1
    showProfileAfterSwitch({ host: 'https://studio.example', bot }, 1_000)
    expect(takeProfileAfterSwitch('https://home.example', [bot], late)).toBeNull()
    expect(takeProfileAfterSwitch('https://studio.example', [bot], late + 1)).toBeNull()
    openBotAfterSwitch({ host: 'https://studio.example', bot }, 1_000)
    expect(takeBotAfterSwitch('https://studio.example', [bot], late)).toBeNull()
    expect(takeBotAfterSwitch('https://studio.example', [bot], late + 1)).toBeNull()
    showProfileAfterSwitch({ host: 'https://studio.example', bot }, 1_000)
    expect(takeProfileAfterSwitch('https://studio.example', [bot], 1_000 + AFTER_SWITCH_MS)).toBe(bot)
  })

  it('gives Pulse a chip per combined host that answers, only when another has one', () => {
    const counts = new Map([['https://studio.example', 3]])
    const chips = pulseChips(hosts, 'https://home.example', 1, counts, name)
    expect(chips.map(c => [c.badge.letter, c.count, c.current])).toEqual([
      ['H', 1, true],
      ['S', 3, false]
    ])
    expect(pulseChips(hosts, 'https://home.example', 1, new Map(), name)).toEqual([])
    // A host left out of the group gets no chip, so one other host alone has none.
    expect(pulseChips(hosts, 'https://alone.example', 0, counts, name)).toEqual([])
  })

  it('lists the group as one row where its first member stands, opening the one used last', () => {
    const rows = launchRows(hosts, 'https://studio.example')
    expect(rows.map(r => (r.kind === 'group' ? `group:${r.members.length}>${r.opens}` : r.host.url))).toEqual(['group:2>https://studio.example', 'https://alone.example'])
    expect(launchRows(hosts, null)[0]).toMatchObject({ kind: 'group', opens: 'https://home.example' })
    expect(launchRows([hosts[0]!, hosts[1]!], null).every(r => r.kind === 'host')).toBe(true)
  })
})

describe('group chats in a combined group', () => {
  const member = (memberId: string) => ({ memberId, profile: memberId })
  const room = (roomId: string, members: string[], updatedAt = 1): Room => ({
    roomId,
    name: roomId,
    members: members.map(member),
    updatedAt,
    disbanded: false,
    linked: false
  })
  const copy = (roomId: string, members: string[]): RoomCopy => ({
    id: `lk-${roomId}/${roomId}`,
    roomId,
    name: roomId,
    link: `lk-${roomId}`,
    from: 'Sam',
    members: members.map(m => ({ memberId: m })),
    yours: [],
    justMe: false,
    status: 'started',
    reason: null,
    working: false,
    activity: [],
    lastSeq: 1,
    updatedAt: 1,
    out: {}
  })
  const mac = 'https://mac.example'
  const vps = 'https://vps.example'

  it('shows each room once, under the host you talk in it from (Eric, 2026-11-20)', () => {
    // Mac hosts "trip" (one of VPS' bots in it over the own Link) and
    // "plans", and has a copy of Sam's "zoo"; VPS, on screen, has copies of
    // "trip", "zoo" and "solo".
    const kept = new Map([[mac, { rooms: [room('plans', ['raiden'], 3), room('trip', ['raiden', 'furina'], 2)], copies: [copy('zoo', ['sam', 'nahida'])] }]])
    const here = [copy('trip', ['raiden', 'furina']), copy('zoo', ['sam', 'nahida']), copy('solo', ['sam'])]
    const shown = combinedRooms(vps, [mac, vps], [room('standup', ['furina'])], here, kept)
    expect(shown.copies.map(c => c.roomId)).toEqual(['solo'])
    // Mac is saved before VPS, so its group chats show before VPS' own, as Mac shows them on screen: its copies, then its rooms.
    expect(shown.after).toEqual([])
    expect(shown.before.map(o => `${o.kind}:${o.kind === 'room' ? o.room.roomId : o.copy.roomId}@${o.host}`)).toEqual([
      `copy:zoo@${mac}`,
      `room:plans@${mac}`,
      `room:trip@${mac}`
    ])
    // A room id another Hermes uses for another room (no member shared) isn't the same room.
    expect(combinedRooms(vps, [mac, vps], [], [copy('plans', ['sam'])], kept).copies.map(c => c.roomId)).toEqual(['plans'])
    // One Hermes saved at two addresses: a room both list shows once, as this host's.
    expect(combinedRooms(vps, [mac, vps], [room('plans', ['raiden'])], [], kept).before.some(o => o.kind === 'room' && o.room.roomId === 'plans')).toBe(false)
    // A copy an agent of yours waits in for your approval stays, since only its row answers it.
    expect(combinedRooms(vps, [mac, vps], [], here, kept, new Set([here[0].id])).copies.map(c => c.roomId)).toEqual(['trip', 'solo'])
    // Nothing kept: this host's copies as they are.
    expect(combinedRooms(vps, [mac, vps], [], here, new Map()).copies).toHaveLength(3)
  })

  it('keeps the group chats in place when a tap switches dashboards (Eric, 2026-11-21)', () => {
    const order = (host: string) => (host === mac ? ['trip', 'plans'] : ['standup', 'retro'])
    const macRooms = [room('plans', ['raiden'], 3), room('trip', ['raiden', 'nahida'], 2)]
    const vpsRooms = [room('retro', ['furina'], 5), room('standup', ['furina'], 4)]
    const names = (r: { before: OtherRoom[]; after: OtherRoom[] }, here: string[]) => [
      ...r.before.map(o => (o.kind === 'room' ? o.room.roomId : o.copy.roomId)),
      ...here,
      ...r.after.map(o => (o.kind === 'room' ? o.room.roomId : o.copy.roomId))
    ]
    // On Mac: VPS' rooms after Mac's, in VPS' own order.
    const onMac = combinedRooms(mac, [mac, vps], macRooms, [], new Map([[vps, { rooms: vpsRooms, copies: [] }]]), new Set(), order)
    // On VPS, after a tap on one of its rooms: Mac's before VPS', in Mac's own order.
    const onVps = combinedRooms(vps, [mac, vps], vpsRooms, [], new Map([[mac, { rooms: macRooms, copies: [] }]]), new Set(), order)
    expect(names(onMac, ['trip', 'plans'])).toEqual(['trip', 'plans', 'standup', 'retro'])
    expect(names(onVps, ['standup', 'retro'])).toEqual(['trip', 'plans', 'standup', 'retro'])
    // Three hosts, this one in the middle: the first's before it, the last's after it.
    const nas = 'https://nas.example'
    const onMacMiddle = combinedRooms(
      mac,
      [nas, mac, vps],
      macRooms,
      [],
      new Map([
        [nas, { rooms: [room('garden', ['zhongli'])], copies: [] }],
        [vps, { rooms: vpsRooms, copies: [] }]
      ]),
      new Set(),
      order
    )
    expect(names(onMacMiddle, ['trip', 'plans'])).toEqual(['garden', 'trip', 'plans', 'standup', 'retro'])
    expect(onMacMiddle.before.map(o => o.host)).toEqual([nas])
  })

  it('opens another host\'s group chat once the new host has read it', () => {
    openRoomAfterSwitch({ host: mac, kind: 'room', room: room('trip', ['raiden']) })
    expect(takeRoomAfterSwitch(vps, [room('trip', ['raiden'])], [])).toBeNull()
    expect(takeRoomAfterSwitch(mac, null, null)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [room('trip', ['raiden'])], null)).toEqual({ room: room('trip', ['raiden']) })
    expect(takeRoomAfterSwitch(mac, [room('trip', ['raiden'])], null)).toBeNull()
    // A copy waits through an early empty list (its plugin's routes not read yet) for one that holds it.
    openRoomAfterSwitch({ host: mac, kind: 'copy', copy: copy('zoo', ['sam']) }, 1_000)
    expect(takeRoomAfterSwitch(mac, [], null, 1_100)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [], [], 1_200)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [], [copy('zoo', ['sam'])], 1_300)).toEqual({ copy: copy('zoo', ['sam']) })
    expect(takeRoomAfterSwitch(mac, [], [copy('zoo', ['sam'])], 1_400)).toBeNull()
    // ...but not forever: one its host no longer lists is dropped.
    openRoomAfterSwitch({ host: mac, kind: 'copy', copy: copy('zoo', ['sam']) }, 1_000)
    expect(takeRoomAfterSwitch(mac, [], [], 1_000 + AFTER_SWITCH_MS + 1)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [], [copy('zoo', ['sam'])], 1_000 + AFTER_SWITCH_MS + 2)).toBeNull()
    // A room from a switch that never settled doesn't open on a later visit.
    openRoomAfterSwitch({ host: mac, kind: 'room', room: room('trip', ['raiden']) }, 1_000)
    expect(takeRoomAfterSwitch(mac, [room('trip', ['raiden'])], null, 1_000 + AFTER_SWITCH_MS + 1)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [room('trip', ['raiden'])], null, 1_000 + AFTER_SWITCH_MS + 2)).toBeNull()
    // An expired one goes at the next look from any host, so it can't wait for its own (desktop#231).
    openRoomAfterSwitch({ host: mac, kind: 'room', room: room('trip', ['raiden']) }, 1_000)
    expect(takeRoomAfterSwitch(vps, [], null, 1_000 + AFTER_SWITCH_MS + 1)).toBeNull()
    expect(takeRoomAfterSwitch(mac, [room('trip', ['raiden'])], null, 1_000)).toBeNull()
  })
})

describe("a notification's chat on a dashboard switched away from", () => {
  it('opens once that dashboard is back, there alone, and never on a later visit', async () => {
    const { AFTER_SWITCH_MS, openChatAfterSwitch, takeChatAfterSwitch } = await import('../src/renderer/src/state/keptHosts')
    const chat = { storedId: 'bc-herta', profile: 'herta', title: 'Herta', botChat: true }
    openChatAfterSwitch('https://a.example', chat, 1_000)
    expect(takeChatAfterSwitch('https://b.example', 1_500)).toBeNull()
    expect(takeChatAfterSwitch('https://a.example', 2_000)).toEqual(chat)
    expect(takeChatAfterSwitch('https://a.example', 2_000)).toBeNull()
    openChatAfterSwitch('https://a.example', chat, 1_000)
    expect(takeChatAfterSwitch('https://a.example', 1_001 + AFTER_SWITCH_MS)).toBeNull()
  })
})

describe('a switch a dashboard window took', () => {
  it('drops what waited for it, so a later switch there opens none of it', async () => {
    const {
      forgetAfterSwitch,
      showProfileAfterSwitch,
      takeProfileAfterSwitch,
      newChatAfterSwitch,
      takeNewChatAfterSwitch,
      editProfileAfterSwitch,
      takeEditProfileAfterSwitch,
      openChatAfterSwitch,
      takeChatAfterSwitch
    } = await import('../src/renderer/src/state/keptHosts')
    newChatAfterSwitch('https://b.example', { text: 'Hi', profile: 'default', sends: false } as never)
    showProfileAfterSwitch({ host: 'https://c.example', bot: { name: 'raiden' } } as never)
    editProfileAfterSwitch({ host: 'https://b.example', bot: { name: 'mira' } } as never)
    openChatAfterSwitch('https://b.example', { storedId: 's-1', profile: 'mira' })
    forgetAfterSwitch('https://b.example')
    expect(takeChatAfterSwitch('https://b.example')).toBeNull()
    expect(takeNewChatAfterSwitch('https://b.example')).toBeNull()
    // The Edit Bot asked for on a switch that didn't happen doesn't open the editor on a later one.
    expect(takeEditProfileAfterSwitch('https://b.example', [{ name: 'mira' }] as never)).toBeNull()
    // Another host's carry stays.
    expect(takeProfileAfterSwitch('https://c.example', [{ name: 'raiden' }] as never)?.name).toBe('raiden')
  })
})

describe("another host's bots' pills", () => {
  it('reads each bot\'s work as its host names it, keyed by host and name', () => {
    expect(keptWorkPath('default', true)).toBe('/api/plugins/conduit_push/workstreams')
    expect(keptWorkPath('Conduit Chan', true)).toBe('/api/plugins/conduit_push/workstreams?conduit_profile=Conduit%20Chan')
    // A plugin that doesn't list dashboard-profiles reads ?profile=.
    expect(keptWorkPath('mira', false)).toBe('/api/plugins/conduit_push/workstreams?profile=mira')
    expect(keptWorkKey('https://a.example', 'Mira')).toBe(keptWorkKey('https://a.example', 'mira'))
    expect(keptWorkKey('https://a.example', 'mira')).not.toBe(keptWorkKey('https://b.example', 'mira'))
  })
})

describe("other hosts' bots' work (desktop#231)", () => {
  it('reads the same answer as no change', () => {
    const a = new Map([[keptWorkKey('https://mac.example', 'Nahida'), { working: 1, needsYou: 0 }]])
    expect(sameBotWork(a, new Map([[keptWorkKey('https://mac.example', 'nahida'), { working: 1, needsYou: 0 }]]))).toBe(true)
    expect(sameBotWork(a, new Map([[keptWorkKey('https://mac.example', 'nahida'), { working: 1, needsYou: 1 }]]))).toBe(false)
    // A new step under its name is a change too.
    expect(sameBotWork(new Map([[keptWorkKey('https://mac.example', 'nahida'), { working: 1, needsYou: 0, doing: 'Add tests' }]]), new Map([[keptWorkKey('https://mac.example', 'nahida'), { working: 1, needsYou: 0, doing: 'Run the full suite' }]]))).toBe(false)
    expect(sameBotWork(a, new Map())).toBe(false)
  })
})


describe('dropKeptCopy', () => {
  it('takes a copy deleted in place off its host’s list at once, leaving the rest', () => {
    const url = 'https://far.example'
    const copy = (id: string) => ({ id }) as never
    keptRoomsByHost.set(url, { rooms: [], copies: [copy('a'), copy('b')], at: 1 })
    dropKeptCopy(url, 'a')
    expect(keptRoomsByHost.get(url)?.copies.map(c => c.id)).toEqual(['b'])
    keptRoomsByHost.delete(url)
  })
})

describe('keptRpcWritable', () => {
  it("takes only a bot's look in ui_meta['hermes-bots']", () => {
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: { 'hermes-bots': { sectionName: 'Home' } } })).toBe(true)
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: { 'hermes-bots': {} }, ui_meta_expected_revisions: { 'hermes-bots': 3 } })).toBe(true)
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: { 'hermes-bots': {} }, description: 'x' })).toBe(false)
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: { 'hermes-bots': {}, other: {} } })).toBe(false)
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: { 'hermes-bots': {} }, ui_meta_expected_revisions: { other: 1 } })).toBe(false)
    expect(keptRpcWritable('profiles.configure', { ui_meta: { 'hermes-bots': {} } })).toBe(false)
    expect(keptRpcWritable('profiles.configure', { name: 'a', ui_meta: [] })).toBe(false)
  })

  it('takes a room it hosts deleted from its row, by the room id alone', () => {
    expect(keptRpcWritable('groups.disband', { room_id: 'r1' })).toBe(true)
    expect(keptRpcWritable('groups.disband', { room_id: '' })).toBe(false)
    expect(keptRpcWritable('groups.disband', { room_id: 'r1', force: true })).toBe(false)
    expect(keptRpcWritable('groups.disband', {})).toBe(false)
    expect(keptRpcWritable('groups.leave', { room_id: 'r1' })).toBe(false)
  })

  it('takes New Bot made there in place: the profile and its picture, nothing else of a profile', () => {
    expect(keptRpcWritable('profiles.create', { name: 'scout', description: 'Finds things', clone_from: 'default' })).toBe(true)
    expect(keptRpcWritable('profiles.create', { description: 'no name' })).toBe(false)
    expect(keptRpcWritable('profiles.create', { name: '' })).toBe(false)
    expect(keptRpcWritable('profiles.set_asset', { name: 'scout', asset: 'avatar', data: 'data:image/png;base64,AA' })).toBe(true)
    expect(keptRpcWritable('profiles.set_asset', { name: 'scout', asset: 'soul', data: 'x' })).toBe(false)
    expect(keptRpcWritable('profiles.set_asset', { name: 'scout', asset: 'avatar', data: 'x', path: '/etc' })).toBe(false)
    for (const method of ['profiles.delete', 'profiles.rename', 'config.set']) expect(keptRpcWritable(method, { name: 'scout' })).toBe(false)
  })
})

describe("a far bot's actions through another dashboard's kept connection", () => {
  it('lets DELETE /api/profiles/<one name> through, alone', () => {
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina')).toBe(true)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/scout-2')).toBe(true)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina%20copy')).toBe(true)
  })

  it('never lets another method, route, query, body or path through', () => {
    expect(keptProfileDeleteWritable('POST', '/api/profiles/furina')).toBe(false)
    expect(keptProfileDeleteWritable('GET', '/api/profiles/furina')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina/settings')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina?force=1')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina', { force: true })).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/../sessions/s1')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/%2e%2e/sessions/s1')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/profiles/furina%2f..%2fsessions')).toBe(false)
    expect(keptProfileDeleteWritable('DELETE', '/api/sessions/s1')).toBe(false)
  })

  it("lets only a bot's Live calls switch through while sharing it", () => {
    const path = '/api/plugins/conduit_push/guests/live'
    expect(keptGuestLiveWritable('POST', path, { bot: 'furina', enabled: true })).toBe(true)
    for (const [method, at, body] of [['PATCH', path, { bot: 'furina', enabled: true }], ['POST', path + '?x=1', { bot: 'furina', enabled: true }],
      ['POST', '/api/plugins/conduit_push/guests', { bot: 'furina', enabled: true }], ['POST', path, { bot: 'furina', enabled: 1 }],
      ['POST', path, { bot: '../x', enabled: true }], ['POST', path, { bot: 'furina', enabled: true, more: 1 }], ['POST', path, undefined]] as const) {
      expect(keptGuestLiveWritable(method, at, body)).toBe(false)
    }
  })

  it('lets POST /guests/invites alone through for Share with a guest', () => {
    const invite = { name: 'Sam', mode: 'shared', bots: ['furina'] }
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/invites', invite)).toBe(true)
    expect(keptGuestInviteWritable('GET', '/api/plugins/conduit_push/guests/invites', invite)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests', invite)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/invites/revoke', invite)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/invites?x=1', invite)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/%2e%2e/invites', invite)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/invites', undefined)).toBe(false)
    expect(keptGuestInviteWritable('POST', '/api/plugins/conduit_push/guests/invites', ['x'])).toBe(false)
    expect(keptGuestInviteWritable('PATCH', '/api/plugins/conduit_push/guests/invites', invite)).toBe(false)
  })

  it("sends those two changes over a live kept host's connection and refuses the rest", async () => {
    const h = harness([host('https://a.example'), host('https://b.example')])
    h.kept.sync(open('https://a.example'))
    await until(() => h.state('https://b.example') === 'live')
    expect(await h.kept.http('https://b.example', '/api/profiles/furina', 'DELETE')).toEqual({
      method: 'DELETE',
      path: '/api/profiles/furina'
    })
    expect(
      await h.kept.http('https://b.example', '/api/plugins/conduit_push/guests/invites', 'POST', { name: 'Sam', mode: 'shared', bots: ['furina'] })
    ).toEqual({ method: 'POST', path: '/api/plugins/conduit_push/guests/invites' })
    await expect(h.kept.http('https://b.example', '/api/profiles/furina', 'PUT', { description: 'x' })).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/profiles/furina/settings', 'DELETE')).rejects.toThrow(/Only reads/)
    await expect(h.kept.http('https://b.example', '/api/plugins/conduit_push/guests', 'POST', { name: 'Sam' })).rejects.toThrow(/Only reads/)
  })
})
