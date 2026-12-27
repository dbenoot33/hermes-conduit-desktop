// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { GuestsError, guestsClient, guestsCode, guestsMessage, isGuestPrivate, guestStarterLine, readGuestChats, refreshGuestChats, useGuestChats, withGuestStarter, type GuestsHttp, type OwnerGuest } from '../src/renderer/src/state/guests'

const row = (over: Record<string, unknown> = {}) => ({
  id: 'g_mei', name: 'Mei', mode: 'shared', bots: ['furina'], cap_per_day: null, commands: false,
  devices: [{ id: 'd1', name: 'Mei’s iPhone', last_seen: 1_797_600_000 }], usage: { today: { turns: 2 }, month: { turns: 40 } },
  allowed: [{ bot: 'furina', pattern: 'ls *' }], revoked: false, ...over,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function recorder(answer: (method: string, path: string, body: unknown) => unknown) {
  const calls: { method: string; path: string; body: unknown; timeoutMs?: number }[] = []
  const http: GuestsHttp = async <T,>(method: string, path: string, body?: unknown, timeoutMs?: number) => {
    calls.push({ method, path, body, timeoutMs })
    return answer(method, path, body) as T
  }
  return { calls, client: guestsClient(http) }
}

// A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
const OWNER_GUESTS = '../src/renderer/src/components/OwnerGuests.tsx'
const owner = async () => (await import(/* @vite-ignore */ OWNER_GUESTS)) as {
  useOwnerGuests: (client: unknown) => { guests: { commands: boolean }[]; errors: Record<string, string>; load: () => Promise<void>; setCommands: (id: string, on: boolean) => Promise<void> }
  GuestSheet: unknown
}

interface OwnerModel {
  guests: OwnerGuest[]
  errors: Record<string, string>
  loadError: string | null
  load: () => Promise<void>
  setCommands: (id: string, on: boolean) => Promise<void>
  setName: (id: string, name: string) => Promise<void>
  setMode: (id: string, mode: 'shared' | 'private') => Promise<void>
  setDailyLimit: (id: string, limit: number | null) => Promise<void>
  setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
  clearAllowed: (id: string, allowed: { bot: string; pattern: string }) => Promise<void>
  removeDevice: (id: string, device: string) => Promise<boolean>
  stillStopping: Record<string, string>
}

const ownerHook = async () =>
  ((await owner()) as unknown as { useOwnerGuests: (client: unknown) => OwnerModel }).useOwnerGuests
const ready = { check: async () => ({ status: 'ready' as const, blockers: new Map<string, string | null>() }), status: () => 'ready' as const }

describe('guests client', () => {
  it('an invite shows the plugin’s https link, else its conduit:// one', async () => {
    let answer: Record<string, unknown> = { url: 'conduit://guest#abc', invite: { id: 'inv1', name: 'Mei', expires_at: 1 } }
    const { client } = recorder(() => answer)
    expect((await client.invite('Mei', 'shared', ['furina'], null)).url).toBe('conduit://guest#abc')
    answer = { ...answer, link: 'https://example.com/join#abc' }
    expect((await client.invite('Mei', 'shared', ['furina'], null)).url).toBe('conduit://guest#abc')
  })

  it('client requests and parses every route', async () => {
    const { calls, client } = recorder((method, path) => {
      if (method === 'GET' && path.endsWith('/guests')) return { guests: [row(), row({ id: 'g_x', revoked: true })], private_sessions: ['s_private'] }
      if (path.endsWith('/invites')) return { url: 'conduit://guest#abc', link: 'https://hermesconduit.app/join#abc', invite: { id: 'inv1', name: 'Mei', expires_at: 1_797_686_400 } }
      if (path.includes('chat-authors')) return { c1: { name: 'Mei' }, c2: {} }
      if (method === 'PATCH' || path.includes('/allowed')) return { guest: row({ commands: true }) }
      return { ok: true }
    })
    const list = await client.list()
    expect(list.guests[0]).toMatchObject({ id: 'g_mei', commands: false, turnsToday: 2, turnsThisMonth: 40, capPerDay: null })
    expect(list.guests[0]!.devices[0]).toEqual({ id: 'd1', name: 'Mei’s iPhone', lastSeen: 1_797_600_000 })
    expect([...list.privateSessions]).toEqual(['s_private'])
    expect(list.complete).toBe(true)
    expect(await client.invite('Mei', 'private', ['furina'], 'Eric')).toEqual({ url: 'https://hermesconduit.app/join#abc', id: 'inv1', name: 'Mei', expiresAt: 1_797_686_400 })
    expect(calls.at(-1)).toMatchObject({ method: 'POST', body: { name: 'Mei', mode: 'private', bots: ['furina'], owner: 'Eric' }, timeoutMs: 55_000 })
    await client.invite('Mei', 'shared', ['furina'], null, 'g_mei')
    expect(calls.at(-1)!.body).toEqual({ name: 'Mei', mode: 'shared', bots: ['furina'], guest_id: 'g_mei' })
    expect([...(await client.chatAuthors(['c2', 'c1', 'c1']))]).toEqual([['c1', 'Mei']])
    expect(calls.at(-1)!.path).toBe('/api/plugins/conduit_push/guests/chat-authors?ids=c1%2Cc2')
    expect((await client.update('g_mei', { commands: true, capPerDay: null })).commands).toBe(true)
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', path: '/api/plugins/conduit_push/guests/g_mei', body: { commands: true, cap_per_day: null } })
    await client.clearAllowed('g_mei', { bot: 'furina', pattern: 'ls *' })
    expect(calls.at(-1)!.path).toBe('/api/plugins/conduit_push/guests/g_mei/allowed?bot=furina&pattern=ls%20*')
    await client.revoke('g_mei', true)
    expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: '/api/plugins/conduit_push/guests/g_mei?delete_chats=1', timeoutMs: 55_000 })
    await client.removeDevice('g_mei', 'd1')
    expect(calls.at(-1)!.path).toBe('/api/plugins/conduit_push/guests/g_mei/devices/d1')
    await expect(client.revoke('../x', false)).rejects.toThrow(GuestsError)
  })

  it('parses stale_bots and grant_revision, keeping missing fields distinct from authoritative stale', async () => {
    const { client } = recorder(() => ({
      guests: [
        row({ bots: ['furina', 'gone'], stale_bots: ['gone'], grant_revision: 'rev-1' }),
        row({ id: 'g_old', bots: ['furina', 'hidden'] }),
        row({ id: 'g_empty', bots: ['furina'], stale_bots: [], grant_revision: 'rev-2' }),
        row({ id: 'g_bad', bots: ['furina'], stale_bots: ['furina', 'other'], grant_revision: '' }),
      ],
    }))
    const list = await client.list()
    expect(list.guests[0]).toMatchObject({ bots: ['furina', 'gone'], staleBots: ['gone'], grantRevision: 'rev-1' })
    expect(list.guests[1]).toMatchObject({ bots: ['furina', 'hidden'], staleBots: null, grantRevision: null })
    expect(list.guests[2]).toMatchObject({ bots: ['furina'], staleBots: [], grantRevision: 'rev-2' })
    expect(list.guests[3]).toMatchObject({ bots: ['furina'], staleBots: null, grantRevision: null })
  })

  it('list flags a partially decoded roster while keeping valid rows and private sessions', async () => {
    const { client } = recorder(() => ({
      guests: [row(), { id: 'g_bad' }, row({ id: 'g_ok' })],
      private_sessions: ['s_private'],
    }))
    const list = await client.list()
    expect(list.guests.map((g) => g.id)).toEqual(['g_mei', 'g_ok'])
    expect(list.complete).toBe(false)
    expect([...list.privateSessions]).toEqual(['s_private'])
  })

  it('sends grant_revision with bot PATCHes and device invites, and omits it on an old host', async () => {
    const { calls, client } = recorder((method, path) => {
      if (path.endsWith('/invites')) return { url: 'conduit://guest#abc', invite: { id: 'inv1', name: 'Mei', expires_at: 1 } }
      if (method === 'PATCH') return { guest: row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-2' }) }
      return { guests: [] }
    })
    await client.update('g_mei', { bots: ['furina'], grantRevision: 'rev-1' })
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { bots: ['furina'], grant_revision: 'rev-1' } })
    await client.update('g_mei', { commands: true, grantRevision: 'rev-1' })
    expect(calls.at(-1)!.body).toEqual({ commands: true })
    await client.update('g_mei', { bots: ['furina'], grantRevision: null })
    expect(calls.at(-1)!.body).toEqual({ bots: ['furina'] })
    await client.invite('Mei', 'shared', ['furina'], 'Eric', 'g_mei', 'rev-1')
    expect(calls.at(-1)!.body).toEqual({ name: 'Mei', mode: 'shared', bots: ['furina'], guest_id: 'g_mei', grant_revision: 'rev-1', owner: 'Eric' })
    await client.invite('Mei', 'shared', ['furina'], 'Eric', 'g_mei', null)
    expect(calls.at(-1)!.body).toEqual({ name: 'Mei', mode: 'shared', bots: ['furina'], guest_id: 'g_mei', owner: 'Eric' })
  })

  it('client maps error codes', async () => {
    const { client } = recorder(() => { throw new Error("run_still_going: The guest's reply is still stopping") })
    const error = await client.revoke('g_mei', false).catch((e) => e)
    expect(guestsCode(error)).toBe('run_still_going')
    expect(guestsMessage(error, 'Mei')).toBe("Mei's reply is still stopping. Try again in a moment.")
    expect(guestsMessage(new GuestsError('too_many_invites'))).toBe("You've made too many invites. Wait for one to be used or to expire.")
    expect(guestsMessage(new GuestsError('something_new'))).toBe("Hermes couldn't change this guest. Try again.")
    expect(guestsMessage(new Error('HTTP 502'))).toBe('HTTP 502')
    expect(guestsMessage(new GuestsError('grant_changed'))).toContain('changed somewhere else')
    expect(guestsMessage(new GuestsError('grant_changed'))).toContain('Reload')
    expect(guestsMessage(new GuestsError('stale_bot'))).toContain('no longer on this host')
    expect(guestsMessage(new GuestsError('stale_bot'))).not.toContain('Set up')
    expect(guestsMessage(new GuestsError('incomplete_roster'))).toBe("Couldn't read the guest list. Try again.")
    expect(guestsMessage(new GuestsError('unknown_bot'))).toContain("isn't on this Hermes")
  })

  it("private sessions are read again while the window stays open", async () => {
    vi.useFakeTimers()
    try {
      let reads = 0
      const http: GuestsHttp = async <T,>() => {
        reads += 1
        return { guests: [], private_sessions: reads > 1 ? ['s_new'] : [] } as T
      }
      const hook = renderHook(() => useGuestChats(true, 'h', http), undefined)
      await vi.advanceTimersByTimeAsync(0)
      expect(hook.result().hidden.has('s_new')).toBe(false)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(hook.result().hidden.has('s_new')).toBe(true)
      hook.unmount()
    } finally { vi.useRealTimers() }
  })

  it('a rename or a removal is read at once, and an older answer can’t undo it', async () => {
    const answers: ReturnType<typeof deferred<unknown>>[] = []
    const http = (async () => { const answer = deferred<unknown>(); answers.push(answer); return answer.promise }) as GuestsHttp
    const list = (name: string) => ({ guests: [], private_sessions: [], shared_sessions: [{ id: 's1', bot: 'furina', name }] })
    const hook = renderHook(() => useGuestChats(true, 'h', http), undefined)
    refreshGuestChats()
    expect(answers).toHaveLength(2)
    answers[1]!.resolve(list('Mei Lin'))
    await settle()
    answers[0]!.resolve(list('Mei'))
    await settle()
    expect(hook.result().starters.get('s1')?.name).toBe('Mei Lin')
    refreshGuestChats()
    answers[2]!.reject(new Error('offline'))
    await settle()
    expect(hook.result().starters.size).toBe(1)
    refreshGuestChats()
    answers[3]!.reject(Object.assign(new Error('gone'), { code: 404 }))
    await settle()
    expect(hook.result().starters.size).toBe(0)
    hook.unmount()
    refreshGuestChats()
    expect(answers).toHaveLength(4)
  })

  it('private sessions left out of the chat list', () => {
    const hidden = new Set(['s_private'])
    expect(isGuestPrivate(['s_other', 's_private'], hidden)).toBe(true)
    expect(isGuestPrivate(['s_other', undefined], hidden)).toBe(false)
    expect(isGuestPrivate(['s_private'], new Set())).toBe(false)
  })

  it("labels only the Shared chats the plugin says a guest started", async () => {
    const chats = (await readGuestChats(async () => ({
      guests: [],
      private_sessions: ['s_private'],
      shared_sessions: [
        { id: 's_mei', bot: 'furina', guest: 'g_mei', name: 'Mei' }, { id: 's_gone', bot: 'default', guest: 'g_x', name: null },
        { id: 's_private', bot: 'furina', guest: 'g_ben', name: 'Ben' }, { id: 7 }, null,
      ],
    })))!
    const line = (chat: { id: string; lineageRoot?: string; profile?: string }) => guestStarterLine(withGuestStarter(chat, chats))
    expect(line({ id: 's_mei', profile: 'furina' })).toBe('Mei started this')
    expect(line({ id: 's_tip', lineageRoot: 's_mei', profile: 'Furina' })).toBe('Mei started this')
    // Removed since: still a guest's, and nobody's name.
    expect(line({ id: 's_gone' })).toBe('A guest started this')
    // Another bot's chat with the same id, a Private one, the owner's own, and one nothing is known about.
    expect(line({ id: 's_mei', profile: 'zhongli' })).toBeNull()
    expect(line({ id: 's_private', profile: 'furina' })).toBeNull()
    const own = { id: 's_own', title: 'Mei started this', profile: 'furina' }
    expect(withGuestStarter(own, chats)).toBe(own)
  })

  it('an older plugin, one without guests and a failed read name nobody', async () => {
    expect((await readGuestChats(async () => ({ guests: [], private_sessions: [] })))!.starters.size).toBe(0)
    expect((await readGuestChats(async () => { throw Object.assign(new Error('gone'), { code: 404 }) }))!.starters.size).toBe(0)
    expect(await readGuestChats(async () => { throw new Error('offline') })).toBeNull()
  })
})

describe('owner guests', () => {
  it('commands switch is off by default and patches', async () => {
    const { useOwnerGuests, GuestSheet } = await owner()
    const { calls, client } = recorder((method) => (method === 'GET' ? { guests: [row()] } : { guest: row({ commands: true }) }))
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(hook.result().guests[0]!.commands).toBe(false)
    const root = createRoot(document.createElement('div'))
    await act(async () => { root.render(createElement(GuestSheet as never, { guest: hook.result().guests[0], bots: [{ id: 'furina', name: 'Furina' }], owner: 'Eric', model: hook.result(), onClose: () => {} })) })
    const commands = document.querySelector('.guest-owner-group input[role="switch"]') as HTMLInputElement
    expect(commands.checked).toBe(false)
    expect(commands.closest('label')?.textContent).toContain('Can run commands and schedule jobs')
    expect(document.querySelector('.guest-owner-group')?.textContent).toContain("Lets Mei's turns use the terminal")
    act(() => root.unmount())
    await hook.result().setCommands('g_mei', true)
    await settle()
    expect(calls.at(-1)).toMatchObject({ method: 'PATCH', body: { commands: true } })
    expect(hook.result().guests[0]!.commands).toBe(true)
    hook.unmount()
  })

  it('a list read while a change is on its way keeps showing the change, then its failure shows the row read', async () => {
    const useOwnerGuests = await ownerHook()
    let refuse!: (error: Error) => void
    let name = 'Mei'
    const { client } = recorder((method) => method === 'GET' ? { guests: [row({ name })] }
      : new Promise((_, reject) => { refuse = reject }))
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const change = hook.result().setCommands('g_mei', true)
    await settle()
    name = 'Mei Lin'
    await hook.result().load()
    await settle()
    expect(hook.result().guests[0]).toMatchObject({ commands: true, name: 'Mei Lin' })
    refuse(new Error('storage_unavailable: no'))
    await change
    await settle()
    expect(hook.result().guests[0]).toMatchObject({ commands: false, name: 'Mei Lin' })
    hook.unmount()
  })

  it('commands switch reverts when the patch fails', async () => {
    const { useOwnerGuests } = await owner()
    const { client } = recorder((method) => {
      if (method === 'GET') return { guests: [row()] }
      throw new Error('storage_unavailable: The guests files on this host can’t be written')
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    await hook.result().setCommands('g_mei', true)
    await settle()
    expect(hook.result().guests[0]!.commands).toBe(false)
    expect(hook.result().errors.g_mei).toBe("Hermes couldn't change this guest. Try again.")
    hook.unmount()
  })

  it("a failed change doesn't undo another that the plugin took", async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setName: (id: string, name: string) => Promise<void>; setCommands: (id: string, on: boolean) => Promise<void>
      guests: { name: string; commands: boolean }[]; errors: Record<string, string> } }
    const { client } = recorder((method, _path, body) => {
      if (method === 'GET') return { guests: [row()] }
      if ((body as { name?: string }).name) return new Promise((_, reject) => setTimeout(() => reject(new Error('unavailable: no')), 50))
      return { guest: row({ commands: true }) }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const naming = hook.result().setName('g_mei', 'Mia')
    await settle()
    const switching = hook.result().setCommands('g_mei', true)
    await Promise.all([naming, switching])
    await settle()
    expect(hook.result().guests[0]!.commands).toBe(true)
    expect(hook.result().guests[0]!.name).toBe('Mei')
    expect(hook.result().errors.g_mei).toBeTruthy()
    hook.unmount()
  })

  it('revoke run_still_going shows try again, and revoke sends delete private chats', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => { load: () => Promise<void>; revoke: (id: string, del: boolean) => Promise<boolean>; stillStopping: Record<string, string>; guests: unknown[] } }
    let refuse = true
    const { calls, client } = recorder((method) => {
      if (method === 'GET') return { guests: [row()] }
      if (refuse) throw new Error('run_still_going: still stopping')
      return { ok: true }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(await hook.result().revoke('g_mei', true)).toBe(false)
    await settle()
    expect(hook.result().stillStopping.g_mei).toBe("Mei's reply is still stopping. Try again in a moment.")
    refuse = false
    expect(await hook.result().revoke('g_mei', true)).toBe(true)
    await settle()
    expect(calls.at(-1)!.path).toContain('delete_chats=1')
    expect(hook.result().guests).toEqual([])
    hook.unmount()
  })

  it('try again on a device removal still stopping removes the device again, not the guest', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; removeDevice: (id: string, device: string) => Promise<boolean>; stopAgain: (id: string) => Promise<boolean>
      stillStopping: Record<string, string>; guests: { devices: unknown[] }[] } }
    let refuse = true
    const { calls, client } = recorder((method) => {
      if (method === 'GET') return { guests: [row()] }
      if (refuse) throw new Error('run_still_going: still stopping')
      return { ok: true }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(await hook.result().removeDevice('g_mei', 'd1')).toBe(false)
    await settle()
    expect(hook.result().stillStopping.g_mei).toBeTruthy()
    refuse = false
    expect(await hook.result().stopAgain('g_mei')).toBe(true)
    await settle()
    expect(calls.at(-1)!.method).toBe('DELETE')
    expect(calls.at(-1)!.path).toBe('/api/plugins/conduit_push/guests/g_mei/devices/d1')
    expect(hook.result().guests).toHaveLength(1)
    expect(hook.result().guests[0]!.devices).toEqual([])
    expect(hook.result().stillStopping.g_mei).toBeFalsy()
    hook.unmount()
  })

  it('a grant_changed conflict reloads and does not send a queued stale draft or retry', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[] }[]; errors: Record<string, string> } }
    let patches = 0
    const { calls, client } = recorder((method, _path, body) => {
      if (method === 'GET') return { guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-2' })] }
      if (method === 'PATCH') {
        patches += 1
        void body
        throw new Error('grant_changed: bots changed')
      }
      return {}
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    const first = hook.result().setBot('g_mei', 'mei', true, readiness)
    const second = hook.result().setBot('g_mei', 'furina', false, readiness)
    await Promise.all([first, second])
    await settle()
    expect(patches).toBe(1)
    expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(1)
    expect(hook.result().errors.g_mei).toContain('changed somewhere else')
    expect(hook.result().guests[0]!.bots).toEqual(['furina'])
    hook.unmount()
  })

  it('a late owner list reply cannot re-display a guest removed by a grant_changed reload', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { id: string }[]; errors: Record<string, string> } }
    const delayed = deferred<unknown>()
    let reads = 0
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })] }
        if (reads === 2) return delayed.promise
        return { guests: [] }
      }
      throw new Error('grant_changed: bots changed')
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const pending = hook.result().load()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    await hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await settle()
    expect(reads).toBe(3)
    expect(hook.result().guests).toEqual([])
    delayed.resolve({ guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })] })
    await pending
    await settle()
    expect(hook.result().guests).toEqual([])
    expect(hook.result().errors.g_mei).toContain('changed somewhere else')
    hook.unmount()
  })

  it('a late owner list reply cannot replace a newer confirmed grant', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[]; grantRevision: string | null }[]; errors: Record<string, string> } }
    const delayed = deferred<unknown>()
    let reads = 0
    let patches = 0
    const { calls, client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })] }
        if (reads === 2) return delayed.promise
        return { guests: [row({ bots: ['furina', 'nahida'], stale_bots: [], grant_revision: 'rev-2' })] }
      }
      patches += 1
      if (patches === 1) throw new Error('grant_changed: bots changed')
      return { guest: row({ bots: ['furina', 'nahida', 'zhongli'], stale_bots: [], grant_revision: 'rev-3' }) }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const pending = hook.result().load()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    await hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await settle()
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    delayed.resolve({ guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })] })
    await pending
    await settle()
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    await hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await settle()
    expect(patches).toBe(2)
    expect((calls.at(-1)!.body as { grant_revision: string }).grant_revision).toBe('rev-2')
    hook.unmount()
  })

  it('a late owner list reply cannot re-display a revoked guest', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; revoke: (id: string, del: boolean) => Promise<boolean>; guests: { id: string }[] } }
    const delayed = deferred<unknown>()
    let reads = 0
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        return reads === 2 ? delayed.promise : { guests: [row()] }
      }
      return { ok: true }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const pending = hook.result().load()
    expect(await hook.result().revoke('g_mei', false)).toBe(true)
    await settle()
    expect(hook.result().guests).toEqual([])
    delayed.resolve({ guests: [row()] })
    await pending
    await settle()
    expect(hook.result().guests).toEqual([])
    hook.unmount()
  })

  it('a late owner list error cannot replace a newer list', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; guests: { id: string }[]; loadError: string | null } }
    const delayed = deferred<unknown>()
    let reads = 0
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 2) return delayed.promise
        return { guests: reads === 1 ? [row()] : [] }
      }
      return {}
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const stale = hook.result().load()
    await hook.result().load()
    await settle()
    expect(hook.result().guests).toEqual([])
    delayed.reject(new Error('HTTP 502'))
    await stale
    await settle()
    expect(hook.result().guests).toEqual([])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('a late owner list error after revoke does not show', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; revoke: (id: string, del: boolean) => Promise<boolean>; guests: { id: string }[]; loadError: string | null } }
    const delayed = deferred<unknown>()
    let reads = 0
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        return reads === 2 ? delayed.promise : { guests: [row()] }
      }
      return { ok: true }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const stale = hook.result().load()
    expect(await hook.result().revoke('g_mei', false)).toBe(true)
    await settle()
    delayed.reject(new Error('HTTP 502'))
    await stale
    await settle()
    expect(hook.result().guests).toEqual([])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('a partially decoded first owner list still shows its decoded active guests', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; guests: { id: string }[]; loadError: string | null } }
    let reads = 0
    const { client } = recorder((method) => {
      if (method !== 'GET') return {}
      reads += 1
      if (reads === 1) return { guests: [row({ id: 'g_good' }), { id: 'g_mei' }] }
      return { guests: [row({ id: 'g_good' }), row({ id: 'g_mei' })] }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_good'])
    expect(hook.result().loadError).toBe("Couldn't read the guest list. Try again.")
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_good', 'g_mei'])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('a partially decoded owner list shows decoded rows, retains missing ones, honors explicit revokes and retries', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; guests: { id: string }[]; loadError: string | null } }
    let reads = 0
    const { client } = recorder((method) => {
      if (method !== 'GET') return {}
      reads += 1
      if (reads === 1) return { guests: [row({ id: 'g_mei' }), row({ id: 'g_old' }), row({ id: 'g_keep' })] }
      if (reads === 2) return { guests: [row({ id: 'g_new' }), row({ id: 'g_old', revoked: true }), { id: 'g_mei' }] }
      return { guests: [] }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_mei', 'g_old', 'g_keep'])
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_mei', 'g_keep', 'g_new'])
    expect(hook.result().loadError).toBe("Couldn't read the guest list. Try again.")
    await hook.result().load()
    await settle()
    expect(hook.result().guests).toEqual([])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('a newer failed owner list does not suppress an older successful conflict load', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[]; grantRevision: string | null }[]; loadError: string | null } }
    const delayed = deferred<unknown>()
    let reads = 0
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })] }
        if (reads === 2) return delayed.promise
        if (reads === 3) throw new Error('HTTP 502')
        return { guests: [] }
      }
      throw new Error('grant_changed: bots changed')
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    await hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await settle()
    expect(reads).toBe(2)
    await hook.result().load()
    await settle()
    expect(hook.result().loadError).toBe('HTTP 502')
    delayed.resolve({ guests: [row({ bots: ['furina', 'nahida'], stale_bots: [], grant_revision: 'rev-2' })] })
    await settle()
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    expect(hook.result().loadError).toBe('HTTP 502')
    hook.unmount()
  })

  it('shows a new guest once when a partial list names them twice', async () => {
    const useOwnerGuests = await ownerHook()
    const { client } = recorder(() => ({ guests: [row({ id: 'g_new' }), row({ id: 'g_new' })], complete: false }))
    const hook = renderHook(() => useOwnerGuests({ ...(client as object), list: async () => {
      const list = await (client as { list: () => Promise<{ guests: unknown[] }> }).list()
      return { guests: [list.guests[0], list.guests[0]], complete: false }
    } }), undefined)
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_new'])
    hook.unmount()
  })

  it("reads the list again when another guest's change lands during a conflict's read", async () => {
    const useOwnerGuests = await ownerHook()
    const delayed = deferred<unknown>()
    const other = row({ id: 'g_other', commands: false })
    let reads = 0
    const { client } = recorder((method, path) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' }), other] }
        if (reads === 2) return delayed.promise
        return { guests: [row({ bots: ['furina', 'nahida'], stale_bots: [], grant_revision: 'rev-2' }), { ...other, commands: true }] }
      }
      if (path.includes('g_other')) return { guest: { ...other, commands: true } }
      throw new Error('grant_changed: bots changed')
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    await hook.result().setBot('g_mei', 'zhongli', true, ready)
    expect(reads).toBe(2) // the conflict's read, not answered yet
    await hook.result().setCommands('g_other', true)
    await settle()
    expect(reads).toBe(3)
    delayed.resolve({ guests: [] }) // the older read never shows
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_mei', 'g_other'])
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    hook.unmount()
  })

  it("an older list doesn't end the wait of a change refused after it started", async () => {
    const useOwnerGuests = await ownerHook()
    const older = deferred<unknown>()
    const newer = deferred<unknown>()
    const mei = row({ bots: ['furina'], stale_bots: [], grant_revision: 'rev-1' })
    const other = row({ id: 'g_other', commands: false })
    let reads = 0
    const { client } = recorder((method, path) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [mei, other] }
        if (reads === 2) return older.promise
        if (reads === 3) return newer.promise
        return { guests: [row({ bots: ['furina', 'nahida'], stale_bots: [], grant_revision: 'rev-2' }), { ...other, commands: true }] }
      }
      if (path.includes('g_other')) return { guest: { ...other, commands: true } }
      throw new Error('grant_changed: bots changed')
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    void hook.result().load()
    await hook.result().setBot('g_mei', 'zhongli', true, ready)
    expect(reads).toBe(3) // the refusal's own read
    older.resolve({ guests: [mei, other] })
    await settle()
    await hook.result().setCommands('g_other', true) // the refusal's read can't be shown any more
    await settle()
    expect(reads).toBe(4)
    newer.resolve({ guests: [] })
    await settle()
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    hook.unmount()
  })

  it('says nothing for a revoked guest when a change queued before the revoke fails', async () => {
    const useOwnerGuests = await ownerHook() as unknown as (c: unknown) => OwnerModel & { revoke: (id: string, chats: boolean) => Promise<boolean> }
    const patch = deferred<unknown>()
    const { client } = recorder((method) => {
      if (method === 'GET') return { guests: [row({})] }
      if (method === 'PATCH') return patch.promise.then(() => { throw new Error('unknown_guest: gone') })
      return { ok: true }
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const change = hook.result().setCommands('g_mei', true)
    expect(await hook.result().revoke('g_mei', false)).toBe(true)
    patch.resolve(undefined)
    await change
    await settle()
    expect(hook.result().guests).toEqual([])
    expect(hook.result().errors).toEqual({})
    hook.unmount()
  })

  it('forgets per-guest hook state once a list no longer names the guest, keeping the others', async () => {
    const useOwnerGuests = await ownerHook() as unknown as (c: unknown) => OwnerModel & {
      revoke: (id: string, chats: boolean) => Promise<boolean>; stopAgain: (id: string) => Promise<boolean>
    }
    let listed = [row({}), row({ id: 'g_other', commands: false })]
    let deletes = 0
    const { client } = recorder((method) => {
      if (method === 'GET') return { guests: listed }
      if (method === 'PATCH') throw new Error('storage_unavailable: nope')
      if (method === 'DELETE') { deletes += 1; throw new Error('run_still_going: still stopping') }
      return { ok: true }
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    await hook.result().setCommands('g_mei', true)
    await hook.result().setCommands('g_other', true)
    await settle()
    expect(Object.keys(hook.result().errors).sort()).toEqual(['g_mei', 'g_other'])
    expect(await hook.result().revoke('g_mei', false)).toBe(false)
    await settle()
    expect(hook.result().stillStopping.g_mei).toBeTruthy()
    listed = [row({ id: 'g_other', commands: false })]
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_other'])
    expect(hook.result().errors.g_other).toBeTruthy()
    expect(hook.result().stillStopping).toEqual({})
    expect(await hook.result().stopAgain('g_mei')).toBe(false)
    expect(deletes).toBe(1)
    hook.unmount()
  })

  it('refuses a bot draft whose confirmed grant moved before send, without setup or PATCH', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[]; grantRevision: string | null }[]; errors: Record<string, string> } }
    let reads = 0
    const { calls, client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        return { guests: [row({ bots: reads === 1 ? ['furina'] : ['furina', 'nahida'], stale_bots: [], grant_revision: reads === 1 ? 'rev-1' : 'rev-2' })] }
      }
      throw new Error('a stale draft must not send a PATCH')
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    let release!: (value: unknown) => void
    const check = vi.fn(() => new Promise((resolve) => { release = resolve }))
    const readiness = { check, status: () => 'ready' }
    const draft = hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await settle()
    await hook.result().load()
    await settle()
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    release({ status: 'ready', blockers: new Map() })
    await draft
    await settle()
    expect(check).toHaveBeenCalledTimes(1)
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([])
    expect(hook.result().errors.g_mei).toContain('changed somewhere else')
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    hook.unmount()
  })

  it('a queued bot addition after an earlier successful grant change is refused, not rebased', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[]; grantRevision: string | null }[]; errors: Record<string, string> } }
    let patches = 0
    let reads = 0
    const { calls, client } = recorder((method, _path, body) => {
      if (method === 'GET') {
        reads += 1
        return { guests: [row({ bots: reads === 1 ? ['furina'] : ['furina', 'mei'], stale_bots: [], grant_revision: reads === 1 ? 'rev-1' : 'rev-2' })] }
      }
      if (method === 'PATCH') {
        patches += 1
        expect((body as { grant_revision: string }).grant_revision).toBe('rev-1')
        return { guest: row({ bots: ['furina', 'mei'], stale_bots: [], grant_revision: 'rev-2' }) }
      }
      return {}
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    const firstSave = hook.result().setBot('g_mei', 'mei', true, readiness)
    const secondSave = hook.result().setBot('g_mei', 'zhongli', true, readiness)
    await Promise.all([firstSave, secondSave])
    await settle()
    expect(patches).toBe(1)
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1)
    expect(hook.result().errors.g_mei).toContain('changed somewhere else')
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'mei'])
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    hook.unmount()
  })

  it('a stale_bot refusal reloads the guest and keeps truthful repair copy', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; setBot: (id: string, bot: string, on: boolean, readiness: unknown) => Promise<void>
      guests: { bots: string[] }[]; errors: Record<string, string> } }
    const { calls, client } = recorder((method) => {
      if (method === 'GET') return { guests: [row({ bots: ['furina', 'zhongli'], stale_bots: ['furina'], grant_revision: 'rev-1' })] }
      throw new Error('stale_bot: furina is gone')
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const readiness = { check: async () => ({ status: 'ready', blockers: new Map() }), status: () => 'ready' }
    await hook.result().setBot('g_mei', 'furina', false, readiness)
    await settle()
    expect(calls.filter((c) => c.method === 'GET').length).toBeGreaterThan(1)
    expect(hook.result().errors.g_mei).toContain('no longer on this host')
    expect(hook.result().errors.g_mei).not.toContain('Set up')
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'zhongli'])
    hook.unmount()
  })

  it('a delayed owner list reply cannot restore commands, mode, limits, names or allowed entries', async () => {
    const useOwnerGuests = await ownerHook()
    const cases: {
      name: string
      before: Record<string, unknown>
      after: Record<string, unknown>
      expected: Partial<OwnerGuest>
      mutate: (model: OwnerModel) => Promise<void>
      body?: unknown
    }[] = [
      { name: 'commands', before: { commands: false }, after: { commands: true }, expected: { commands: true }, mutate: (m) => m.setCommands('g_mei', true), body: { commands: true } },
      { name: 'mode', before: { mode: 'shared' }, after: { mode: 'private' }, expected: { mode: 'private' }, mutate: (m) => m.setMode('g_mei', 'private'), body: { mode: 'private' } },
      { name: 'daily limit', before: { cap_per_day: null }, after: { cap_per_day: 25 }, expected: { capPerDay: 25 }, mutate: (m) => m.setDailyLimit('g_mei', 25), body: { cap_per_day: 25 } },
      { name: 'name', before: { name: 'Mei' }, after: { name: 'Mia' }, expected: { name: 'Mia' }, mutate: (m) => m.setName('g_mei', 'Mia'), body: { name: 'Mia' } },
      { name: 'allowed', before: { allowed: [{ bot: 'furina', pattern: 'ls *' }] }, after: { allowed: [] }, expected: { allowed: [] }, mutate: (m) => m.clearAllowed('g_mei', { bot: 'furina', pattern: 'ls *' }) },
    ]
    for (const midflight of [false, true]) {
      for (const c of cases) {
        const delayed = deferred<unknown>()
        const patch = deferred<unknown>()
        const started = deferred<void>()
        let reads = 0
        const { calls, client } = recorder((method) => {
          if (method === 'GET') {
            reads += 1
            return reads === 1 ? { guests: [row(c.before)] } : delayed.promise
          }
          if (midflight) {
            started.resolve()
            return patch.promise
          }
          return { guest: row(c.after) }
        })
        const hook = renderHook(() => useOwnerGuests(client), undefined)
        await hook.result().load()
        await settle()
        let late: Promise<void>
        if (midflight) {
          const changing = c.mutate(hook.result())
          await started.promise
          late = hook.result().load()
          await settle()
          patch.resolve({ guest: row(c.after) })
          await changing
        } else {
          late = hook.result().load()
          await settle()
          await c.mutate(hook.result())
        }
        await settle()
        expect(hook.result().guests[0], `${c.name} ${midflight ? 'midflight' : 'before'} mutation`).toMatchObject(c.expected)
        if (c.body) expect(calls.filter((call) => call.method === 'PATCH').at(-1)?.body).toEqual(c.body)
        delayed.resolve({ guests: [row(c.before)] })
        await late
        await settle()
        expect(hook.result().guests[0], `${c.name} ${midflight ? 'midflight' : 'before'} after stale list`).toMatchObject(c.expected)
        expect(hook.result().loadError).toBeNull()
        hook.unmount()
      }
    }
  })

  for (const revision of ['rev-1', undefined]) {
    it(`a delayed list reply after bot removal cannot re-grant the bot (${revision ? 'revision host' : 'older host'})`, async () => {
      const useOwnerGuests = await ownerHook()
      const delayed = deferred<unknown>()
      let reads = 0
      const before = row({ bots: ['laifu', 'kumo', 'mei'], stale_bots: [], ...(revision ? { grant_revision: revision } : {}) })
      const { calls, client } = recorder((method, _path, body) => {
        if (method === 'GET') {
          reads += 1
          return reads === 1 ? { guests: [before] } : delayed.promise
        }
        const patch = body as { bots: string[]; grant_revision?: string }
        const next = calls.filter((call) => call.method === 'PATCH').length
        return { guest: row({ bots: patch.bots, stale_bots: [], ...(revision ? { grant_revision: `rev-${next + 1}` } : {}) }) }
      })
      const hook = renderHook(() => useOwnerGuests(client), undefined)
      await hook.result().load()
      await settle()
      const late = hook.result().load()
      await hook.result().setBot('g_mei', 'kumo', false, ready)
      await settle()
      expect(hook.result().guests[0]!.bots).toEqual(['laifu', 'mei'])
      delayed.resolve({ guests: [before] })
      await late
      await settle()
      expect(hook.result().guests[0]!.bots).toEqual(['laifu', 'mei'])
      expect(hook.result().guests[0]!.grantRevision).toBe(revision ? 'rev-2' : null)
      await hook.result().setBot('g_mei', 'mei', false, ready)
      await settle()
      expect(hook.result().guests[0]!.bots).toEqual(['laifu'])
      expect(calls.filter((call) => call.method === 'PATCH').map((call) => call.body)).toEqual([
        { bots: ['laifu', 'mei'], ...(revision ? { grant_revision: revision } : {}) },
        { bots: ['laifu'], ...(revision ? { grant_revision: 'rev-2' } : {}) },
      ])
      hook.unmount()
    })
  }

  it('a removed device is not restored by a delayed list reply or a later rollback', async () => {
    const useOwnerGuests = await ownerHook()
    const delayed = deferred<unknown>()
    let reads = 0
    const before = row({
      devices: [{ id: 'd1', name: 'Mei’s iPhone', last_seen: 1 }, { id: 'd2', name: 'Mei’s iPad', last_seen: 2 }],
    })
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        return reads === 1 ? { guests: [before] } : delayed.promise
      }
      if (method === 'DELETE') return { ok: true }
      throw new Error('unavailable: no')
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const late = hook.result().load()
    expect(await hook.result().removeDevice('g_mei', 'd1')).toBe(true)
    await settle()
    expect(hook.result().guests[0]!.devices.map((d) => d.id)).toEqual(['d2'])
    await hook.result().setName('g_mei', 'Mia')
    await settle()
    expect(hook.result().errors.g_mei).toBeTruthy()
    expect(hook.result().guests[0]!.name).toBe('Mei')
    delayed.resolve({ guests: [before] })
    await late
    await settle()
    expect(hook.result().guests[0]!.name).toBe('Mei')
    expect(hook.result().guests[0]!.devices.map((d) => d.id)).toEqual(['d2'])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('a stale owner list error after a successful change or device removal does not show', async () => {
    const useOwnerGuests = await ownerHook()
    for (const kind of ['change', 'device'] as const) {
      const delayed = deferred<unknown>()
      let reads = 0
      const before = row()
      const { client } = recorder((method) => {
        if (method === 'GET') {
          reads += 1
          return reads === 1 ? { guests: [before] } : delayed.promise
        }
        if (method === 'DELETE') return { ok: true }
        return { guest: row({ commands: true }) }
      })
      const hook = renderHook(() => useOwnerGuests(client), undefined)
      await hook.result().load()
      await settle()
      const late = hook.result().load()
      if (kind === 'change') await hook.result().setCommands('g_mei', true)
      else expect(await hook.result().removeDevice('g_mei', 'd1')).toBe(true)
      await settle()
      delayed.reject(new Error('HTTP 502'))
      await late
      await settle()
      expect(hook.result().loadError).toBeNull()
      expect(hook.result().guests[0]!.commands).toBe(kind === 'change')
      expect(hook.result().guests[0]!.devices).toHaveLength(kind === 'change' ? 1 : 0)
      hook.unmount()
    }
  })

  it('a stale list reply after a mutation keeps other guests and later conflict refreshes still apply', async () => {
    const useOwnerGuests = await ownerHook()
    const delayed = deferred<unknown>()
    let reads = 0
    let patches = 0
    const first = row({ id: 'g_mei', commands: false })
    const other = row({ id: 'g_other', name: 'Zhongli', commands: false })
    const { client } = recorder((method) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) return { guests: [first, other] }
        if (reads === 2) return delayed.promise
        return { guests: [row({ id: 'g_mei', bots: ['furina', 'nahida'], stale_bots: [], grant_revision: 'rev-2' }), other] }
      }
      patches += 1
      if (patches === 1) return { guest: row({ id: 'g_mei', commands: true, grant_revision: 'rev-1' }) }
      throw new Error('grant_changed: bots changed')
    })
    const hook = renderHook(() => useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    const late = hook.result().load()
    await hook.result().setCommands('g_mei', true)
    await settle()
    delayed.resolve({ guests: [first, other] })
    await late
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_mei', 'g_other'])
    expect(hook.result().guests[0]!.commands).toBe(true)
    expect(hook.result().guests[1]!.name).toBe('Zhongli')
    await hook.result().setBot('g_mei', 'zhongli', true, ready)
    await settle()
    expect(reads).toBeGreaterThanOrEqual(3)
    expect(hook.result().guests[0]!.bots).toEqual(['furina', 'nahida'])
    expect(hook.result().guests[0]!.grantRevision).toBe('rev-2')
    expect(hook.result().errors.g_mei).toContain('changed somewhere else')
    hook.unmount()
  })

  it('a partial owner list keeps active and retained rows in previous display order and appends new rows', async () => {
    const mod = await owner() as unknown as { useOwnerGuests: (c: unknown) => {
      load: () => Promise<void>; guests: { id: string }[]; loadError: string | null } }
    let reads = 0
    const { client } = recorder((method) => {
      if (method !== 'GET') return {}
      reads += 1
      if (reads === 1) return { guests: [row({ id: 'g_a' }), row({ id: 'g_b' }), row({ id: 'g_c' }), row({ id: 'g_d' }), row({ id: 'g_e' })] }
      if (reads === 2) return { guests: [
        row({ id: 'g_c' }),
        row({ id: 'g_new' }),
        row({ id: 'g_a' }),
        { id: 'g_b' },
        row({ id: 'g_e', revoked: true }),
      ] }
      return { guests: [row({ id: 'g_a' }), row({ id: 'g_b' }), row({ id: 'g_c' }), row({ id: 'g_d' }), row({ id: 'g_e' }), row({ id: 'g_new' })] }
    })
    const hook = renderHook(() => mod.useOwnerGuests(client), undefined)
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_a', 'g_b', 'g_c', 'g_d', 'g_e'])
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_a', 'g_b', 'g_c', 'g_d', 'g_new'])
    expect(hook.result().loadError).toBe("Couldn't read the guest list. Try again.")
    await hook.result().load()
    await settle()
    expect(hook.result().guests.map((g) => g.id)).toEqual(['g_a', 'g_b', 'g_c', 'g_d', 'g_e', 'g_new'])
    expect(hook.result().loadError).toBeNull()
    hook.unmount()
  })

  it('owner summary shows a same-key stale ID without mapping it to the replacement name', async () => {
    const mod = await owner() as unknown as { guestSummary: (guest: Record<string, unknown>, bots: { id: string; name: string }[]) => string }
    const text = mod.guestSummary(
      { ...row({ bots: ['furina'], stale_bots: ['furina'], grant_revision: 'rev-1' }), staleBots: ['furina'] },
      [{ id: 'furina', name: 'New Furina' }],
    )
    expect(text).toContain('furina')
    expect(text).toContain('No longer on this host')
    expect(text).not.toContain('New Furina')
  })
})