// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { KEPT_CAPABILITIES_RETRY_MS, KEPT_CHATS_CHANGE_WAIT_MS, keptChatsRead, useKeptCanDisband, keptWorkKey, patchKeptChat, refreshKeptHostChats, useKeptChats, useKeptGuestHosts, useKeptRooms, useKeptWork, useListedOthers, type OtherBot, type OtherChatRow } from '../src/renderer/src/state/keptHosts'
import { STATUS_PATH } from '../src/renderer/src/state/plugin'
import { COPIES_PATH } from '../src/renderer/src/state/roomCopies'
import { PREFS_PATH } from '../src/renderer/src/state/pinnedOrder'
import { useShownAgain } from '../src/renderer/src/state/keptScroll'
import type { BotWork } from '../src/renderer/src/state/useWork'
import type { KeptHost } from '../src/shared/ipc'

const HOST = 'https://far.example'
type Outcome = { ok: true; result: unknown } | { ok: false; error: string }
let prefs: Outcome = { ok: true, result: { values: {} } }
let paths: string[] = []

beforeEach(() => {
  localStorage.clear()
  paths = []
  prefs = { ok: true, result: { values: {} } }
  ;(window as unknown as { conduit: unknown }).conduit = {
    keptRpc: async (_url: string, method: string) => (method === 'groups.list' ? { ok: true, result: { rooms: [] } } : { ok: false, error: 'no' }),
    keptHttp: async (_url: string, path: string): Promise<Outcome> => {
      paths.push(path)
      if (path === COPIES_PATH) return { ok: true, result: { copies: [] } }
      if (path === PREFS_PATH) return prefs
      if (path.startsWith('/api/plugins/conduit_push/workstreams')) return { ok: true, result: { counts: { working: 1, needs_you: 0 } } }
      return { ok: false, error: 'not served' }
    }
  }
})
afterEach(() => vi.useRealTimers())

const live: KeptHost[] = [{ url: HOST, state: 'live' }]
const order = () => localStorage.getItem(`conduit.groupRoomOrder.${HOST}`)

describe("a kept host's synced room order (desktop#248)", () => {
  it('is saved, cleaned, from its prefs on each read', async () => {
    prefs = { ok: true, result: { values: { 'groups.order': { value: ['r2', '', 'r1', 'r2', 7] } } } }
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptRooms(kept, true), { kept: live })
    await settle()
    expect(JSON.parse(order() ?? 'null')).toEqual(['r2', 'r1'])
    hook.unmount()
  })

  it('a value that is not a list, or a failed read, leaves the saved order as it was', async () => {
    localStorage.setItem(`conduit.groupRoomOrder.${HOST}`, JSON.stringify(['kept']))
    prefs = { ok: true, result: { values: { 'groups.order': { value: 'r1' } } } }
    const first = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptRooms(kept, true), { kept: live })
    await settle()
    expect(order()).toBe(JSON.stringify(['kept']))
    first.unmount()

    prefs = { ok: false, error: 'offline' }
    const second = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptRooms(kept, true), { kept: live })
    await settle()
    expect(order()).toBe(JSON.stringify(['kept']))
    second.unmount()
  })
})

describe("another host's bots' workstreams, which aren't chats of its list (desktop#2436)", () => {
  const rows = [
    { id: 'plain', title: 'Plain', pinned: false, host: HOST, profile: 'mira' },
    { id: 's-W1', title: 'Login bug · 6e69f0b9322f', pinned: false, host: HOST, profile: 'mira' }
  ] as OtherChatRow[]
  const work = (doing: string, sessions = ['s-W1']) => new Map([[keptWorkKey(HOST, 'mira'), { working: 1, needsYou: 0, doing, chats: [], sessions }]])

  it('leave the same list however often the bot moves on, and stay out while its work is read again', () => {
    const hook = renderHook(({ work }: { work: ReadonlyMap<string, BotWork> }) => useListedOthers(rows, work), { work: new Map() })
    expect(hook.result().map(r => r.id)).toEqual(['plain', 's-W1'])
    hook.rerender({ work: work('Reading') })
    const listed = hook.result()
    expect(listed.map(r => r.id)).toEqual(['plain'])
    hook.rerender({ work: work('Testing') })
    expect(hook.result()).toBe(listed)
    // Chats was away: its bots' work is read again after its chats are.
    hook.rerender({ work: new Map() })
    expect(hook.result()).toBe(listed)
    hook.unmount()
  })
})

describe("another host's bot renamed only in case (desktop#249)", () => {
  it('is read under its new spelling, and keeps its entry', async () => {
    const bot = (name: string): OtherBot[] => [{ host: HOST, bot: { name, hasAvatar: false } as OtherBot['bot'] }]
    const hook = renderHook(({ others }: { others: OtherBot[] }) => useKeptWork(others, true), { others: bot('Mira') })
    await settle()
    expect(paths.filter(p => p.includes('workstreams'))).toEqual(['/api/plugins/conduit_push/workstreams?profile=Mira'])
    expect(hook.result().get(keptWorkKey(HOST, 'Mira'))).toEqual({ working: 1, needsYou: 0, doing: null, chats: [], sessions: [] })

    paths = []
    hook.rerender({ others: bot('mira') })
    await settle()
    expect(paths.filter(p => p.includes('workstreams'))).toEqual(['/api/plugins/conduit_push/workstreams?profile=mira'])
    expect(keptWorkKey(HOST, 'mira')).toBe(keptWorkKey(HOST, 'Mira'))
    expect(hook.result().get(keptWorkKey(HOST, 'mira'))).toEqual({ working: 1, needsYou: 0, doing: null, chats: [], sessions: [] })
    hook.unmount()
  })
})

describe('a kept pane shown again (desktop#256)', () => {
  it('calls onShown only as it comes back from away, in that render', () => {
    const shown = vi.fn()
    const hook = renderHook(({ away }: { away: boolean }) => useShownAgain(away, shown), { away: false })
    hook.rerender({ away: false })
    expect(shown).not.toHaveBeenCalled()
    hook.rerender({ away: true })
    expect(shown).not.toHaveBeenCalled()
    hook.rerender({ away: false })
    expect(shown).toHaveBeenCalledTimes(1)
    hook.rerender({ away: false })
    expect(shown).toHaveBeenCalledTimes(1)
    hook.unmount()
  })

  it("runs before the children's layout effects, where the Bots list restores its scroll", () => {
    const log: string[] = []
    const Child = () => {
      useLayoutEffect(() => void log.push('child drew'))
      return null
    }
    const Pane = ({ away }: { away: boolean }) => {
      useShownAgain(away, () => log.push('shown'))
      return createElement(Child)
    }
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Pane, { away: true })))
    log.length = 0
    act(() => root.render(createElement(Pane, { away: false })))
    expect(log).toEqual(['shown', 'child drew'])
    act(() => root.unmount())
  })
})

describe("a kept host's own chat changes", () => {
  it('read its chats once they settle, not on the minute', async () => {
    vi.useFakeTimers()
    let changed: ((url: string) => void) | undefined
    let otherReads = 0
    const chatReads = () => paths.filter(p => p.includes('/api/profiles/sessions')).length - otherReads
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    const http = conduit.keptHttp as (url: string, path: string) => Promise<Outcome>
    conduit.keptHttp = async (url: string, path: string): Promise<Outcome> => {
      if (path.endsWith('/guests')) return { ok: true, result: { private_sessions: [] } }
      if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
      if (path.includes('/api/profiles/sessions')) {
        paths.push(path)
        if (url !== HOST) {
          otherReads++
          return { ok: true, result: { sessions: [] } }
        }
        return { ok: true, result: { sessions: [{ id: 'made-there', title: 'Made there', message_count: 1, last_active: 2 }] } }
      }
      return http(url, path)
    }
    conduit.onKeptChatsChanged = (listener: (url: string) => void) => {
      changed = listener
      return () => (changed = undefined)
    }
    const other: KeptHost = { url: 'https://other.example', state: 'live' }
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptChats(kept, true), { kept: [...live, other] })
    await settle()
    expect(chatReads()).toBe(1)
    expect(otherReads).toBe(1)

    // A burst from it is one read, after the wait.
    changed?.(HOST)
    changed?.(HOST)
    changed?.('https://not-kept.example')
    await settle()
    expect(chatReads()).toBe(1)
    await act(async () => vi.advanceTimersByTime(KEPT_CHATS_CHANGE_WAIT_MS))
    await settle()
    expect(chatReads()).toBe(2)
    expect(otherReads).toBe(1)
    expect(hook.result().map(r => r.id)).toContain('made-there')

    // Let go, nothing waits on it.
    changed?.(HOST)
    hook.unmount()
    expect(changed).toBeUndefined()
    await act(async () => vi.advanceTimersByTime(KEPT_CHATS_CHANGE_WAIT_MS))
    expect(chatReads()).toBe(2)
  })
})

describe("a kept host's chats read", () => {
  it('publishes only chats checked against that host’s private exclusions after fetching them', async () => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.onKeptChatsChanged = () => () => {}
    let checked = false
    const reads: string[] = []
    conduit.keptHttp = async (host: string, path: string): Promise<Outcome> => {
      expect(host).toBe(HOST)
      if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
      if (path.endsWith('/guests')) {
        reads.push('guests')
        return { ok: true, result: { private_sessions: checked ? ['root'] : null } }
      }
      reads.push('chats')
      return { ok: true, result: { sessions: [
        { id: 'tip', _lineage_root_id: 'root', message_count: 1 }, { id: 'shared', message_count: 1 }
      ] } }
    }
    const hook = renderHook(() => useKeptChats(live, true), {})
    await settle()
    expect(hook.result()).toEqual([])
    checked = true
    act(() => refreshKeptHostChats(HOST))
    await settle()
    expect(reads).toEqual(['chats', 'guests', 'chats', 'guests'])
    expect(hook.result().map(row => row.id)).toEqual(['shared'])
    hook.unmount()
  })

  it('counts as read after a read that lists none, not after reads that all fail, and not past the hook', async () => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    let fail = true
    conduit.onKeptChatsChanged = () => () => {}
    conduit.keptHttp = async (_url: string, path: string): Promise<Outcome> => {
      if (fail) return { ok: false, error: 'down' }
      if (path.endsWith('/guests')) return { ok: true, result: { private_sessions: [] } }
      if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
      return { ok: true, result: { sessions: [] } }
    }
    const failed = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptChats(kept, true), { kept: live })
    await settle()
    expect(keptChatsRead.has(HOST)).toBe(false)
    failed.unmount()

    fail = false
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptChats(kept, true), { kept: live })
    await settle()
    expect(hook.result()).toEqual([])
    expect(keptChatsRead.has(HOST)).toBe(true)
    // A switch remounts the hook, whose rows start empty: nothing reads as read until it reads again.
    hook.unmount()
    expect(keptChatsRead.has(HOST)).toBe(false)
  })

  it('optimistically patches a kept chat pin flag and refreshes that host on demand (issue 1427)', async () => {
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    let serverPinned = false
    let reads = 0
    conduit.onKeptChatsChanged = () => () => {}
    conduit.keptHttp = async (_url: string, path: string): Promise<Outcome> => {
      if (path.endsWith('/guests')) return { ok: true, result: { private_sessions: [] } }
      if (path === '/api/profiles') return { ok: true, result: { profiles: [{ name: 'default' }] } }
      if (path.includes('/api/profiles/sessions')) {
        reads++
        return { ok: true, result: { sessions: [{ id: 'c1', title: 'Chat 1', message_count: 1, last_active: 10, pinned: serverPinned }] } }
      }
      return { ok: false, error: 'not served' }
    }
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptChats(kept, true), { kept: live })
    await settle()
    expect(reads).toBe(1)
    expect(hook.result()[0]?.pinned).toBe(false)

    act(() => patchKeptChat(HOST, 'c1', { pinned: true }))
    expect(hook.result()[0]?.pinned).toBe(true)

    serverPinned = true
    act(() => refreshKeptHostChats(HOST))
    await settle()
    expect(reads).toBe(2)
    expect(hook.result()[0]?.pinned).toBe(true)
    hook.unmount()
  })
})

describe('Delete Group Chat on another combined dashboard’s rooms (#3280 audit)', () => {
  it('is offered only where the host can disband, and a failed read is asked again', async () => {
    vi.useFakeTimers()
    let fails = true
    ;(window as unknown as { conduit: { keptRpc: unknown } }).conduit.keptRpc = async (url: string, method: string) => {
      if (method !== 'groups.capabilities') return { ok: false, error: 'no' }
      if (url === HOST) return fails ? { ok: false, error: 'down' } : { ok: true, result: { methods: ['groups.disband'] } }
      return { ok: true, result: {} }
    }
    const two: KeptHost[] = [...live, { url: 'https://other.example', state: 'live' }]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptCanDisband(kept, true), { kept: two })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect([...hook.result()]).toEqual([])
    fails = false
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect([...hook.result()]).toEqual([HOST])
    hook.unmount()
  })

  it('asks only a host whose read failed again, and never one whose Hermes has no groups.capabilities', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    ;(window as unknown as { conduit: { keptRpc: unknown } }).conduit.keptRpc = async (url: string, method: string) => {
      if (method !== 'groups.capabilities') return { ok: false, error: 'no' }
      asked.push(url)
      if (url === HOST) return { ok: false, error: 'down' }
      return { ok: false, error: 'Method not found: groups.capabilities', code: -32601 }
    }
    const two: KeptHost[] = [...live, { url: 'https://other.example', state: 'live' }]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptCanDisband(kept, true), { kept: two })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(asked.sort()).toEqual([HOST, 'https://other.example'].sort())
    asked.length = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect(asked).toEqual([HOST])
    hook.unmount()
  })

  it('asks a host that left and came back again, after a retry that left it out', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    let otherFails = true
    ;(window as unknown as { conduit: { keptRpc: unknown } }).conduit.keptRpc = async (url: string, method: string) => {
      if (method !== 'groups.capabilities') return { ok: false, error: 'no' }
      asked.push(url)
      if (url === HOST) return { ok: true, result: { methods: ['groups.disband'] } }
      return otherFails ? { ok: false, error: 'down' } : { ok: true, result: {} }
    }
    const other: KeptHost = { url: 'https://other.example', state: 'live' }
    const both: KeptHost[] = [...live, other]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptCanDisband(kept, true), { kept: both })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    otherFails = false
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect([...hook.result()]).toEqual([HOST])
    hook.rerender({ kept: [other] })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect([...hook.result()]).toEqual([])
    asked.length = 0
    hook.rerender({ kept: both })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(asked).toContain(HOST)
    expect([...hook.result()]).toEqual([HOST])
    hook.unmount()
  })
})

describe('Share with a guest on another combined dashboard’s bots (far-host menu)', () => {
  it('offers a host only where its plugin reports guests, and asks a host whose read failed again', async () => {
    vi.useFakeTimers()
    let fails = true
    ;(window as unknown as { conduit: { keptHttp: unknown } }).conduit.keptHttp = async (url: string, path: string) => {
      if (path !== STATUS_PATH) return { ok: false, error: 'not served' }
      if (url === HOST) return fails ? { ok: false, error: 'down' } : { ok: true, result: { capabilities: ['guests'] } }
      return { ok: true, result: { capabilities: [] } }
    }
    const two: KeptHost[] = [...live, { url: 'https://other.example', state: 'live' }]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptGuestHosts(kept, true), { kept: two })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect([...hook.result()]).toEqual([])
    fails = false
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect([...hook.result()]).toEqual([HOST])
    hook.unmount()
  })

  it('asks only a host whose read failed again, never one that answered or whose Hermes has no status route', async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    ;(window as unknown as { conduit: { keptHttp: unknown } }).conduit.keptHttp = async (url: string, path: string) => {
      if (path !== STATUS_PATH) return { ok: false, error: 'not served' }
      asked.push(url)
      if (url === HOST) return { ok: false, error: 'down' }
      return { ok: false, error: 'Not Found', code: 404 }
    }
    const two: KeptHost[] = [...live, { url: 'https://other.example', state: 'live' }]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptGuestHosts(kept, true), { kept: two })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(asked.sort()).toEqual([HOST, 'https://other.example'].sort())
    asked.length = 0
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect(asked).toEqual([HOST])
    hook.unmount()
  })
})

describe('Share with a guest across a narrowed retry', () => {
  it('keeps a host that answered guests when another host is asked again alone', async () => {
    vi.useFakeTimers()
    const A = 'https://a.example'
    const B = 'https://b.example'
    let bFails = true
    ;(window as unknown as { conduit: { keptHttp: unknown } }).conduit.keptHttp = async (url: string, path: string) => {
      if (path !== STATUS_PATH) return { ok: false, error: 'not served' }
      if (url === A) return { ok: true, result: { capabilities: ['guests'] } }
      return bFails ? { ok: false, error: 'down' } : { ok: true, result: { capabilities: [] } }
    }
    const both: KeptHost[] = [
      { url: A, state: 'live' },
      { url: B, state: 'live' }
    ]
    const hook = renderHook(({ kept }: { kept: KeptHost[] }) => useKeptGuestHosts(kept, true), { kept: both })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect([...hook.result()]).toEqual([A])
    bFails = false
    await act(async () => { await vi.advanceTimersByTimeAsync(KEPT_CAPABILITIES_RETRY_MS) })
    expect([...hook.result()]).toEqual([A])
    hook.unmount()
  })
})
