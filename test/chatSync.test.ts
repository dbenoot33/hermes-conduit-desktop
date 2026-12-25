// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import type { ChatMarks } from '../src/renderer/src/state/chatMarks'
import {
  CHAT_SYNC_DEBOUNCE_MS,
  CHAT_SYNC_POLL_MS,
  chatSyncProfiles,
  mergeDrafts,
  parseSyncSnapshot,
  syncChatsOnce,
  syncPath,
  useChatSync,
  type LocalDraftSync
} from '../src/renderer/src/state/chatSync'
import {
  DraftStore,
  chatDraft,
  draftStoreKey,
  loadDraftClears,
  recordDraftClear,
  type SyncDraftRecord
} from '../src/renderer/src/state/composerDrafts'
import type { ChatRow } from '../src/renderer/src/state/chats'

const host = 'https://one'
const key = (profile: string, id: string) => draftStoreKey(host, chatDraft(profile, id))
const marks = (extra: Partial<ChatMarks> = {}): ChatMarks => ({ stars: [], seen: {}, baseline: 1000, unread: [], ...extra })
const row = (id: string, profile?: string, lineageRoot?: string): ChatRow => ({ id, title: id, pinned: false, profile, lineageRoot, activeAt: 1000 })
const localDraft = (profile: string, chatId: string, text: string, updatedAt: number, syncable = text !== ''): LocalDraftSync => ({
  key: draftStoreKey(host, chatDraft(profile, chatId)),
  profile,
  chatId,
  text,
  quotes: [],
  updatedAt,
  syncable
})
const snapshot = (extra: { drafts?: Record<string, unknown>; stars?: Record<string, unknown> } = {}) => ({
  ok: true,
  revision: 1,
  server_time: 1,
  drafts: extra.drafts ?? {},
  stars: extra.stars ?? {}
})

beforeEach(() => localStorage.clear())

describe('the sync snapshot parser', () => {
  it('reads drafts, tombstones and stars, skipping malformed entries', () => {
    expect(
      parseSyncSnapshot({
        ok: true,
        revision: 2,
        server_time: 10,
        drafts: {
          a: { text: 'hi', quotes: [{ author: 'A', text: 'Q', comment: 'C' }, { author: 'no text' }], updated_at: 5 },
          b: { cleared: true, updated_at: 6 },
          c: { text: '', quotes: [], updated_at: 7 },
          d: { text: 3, updated_at: 8 },
          e: { text: 'bad time', updated_at: -1 },
          new: { text: 'new chat', updated_at: 9 }
        },
        stars: { a: { starred: true, updated_at: 11 }, b: { starred: 'yes', updated_at: 12 }, c: { starred: false } }
      })
    ).toEqual({
      drafts: {
        a: { text: 'hi', quotes: [{ author: 'A', text: 'Q', comment: 'C' }], updatedAt: 5 },
        b: { cleared: true, updatedAt: 6 }
      },
      stars: { a: { starred: true, updatedAt: 11 } }
    })
  })

  it('ignores malformed responses', () => {
    expect(parseSyncSnapshot(null)).toBeNull()
    expect(parseSyncSnapshot('nope')).toBeNull()
    expect(parseSyncSnapshot({ ok: false, drafts: {}, stars: {} })).toBeNull()
    expect(parseSyncSnapshot({ ok: true, drafts: [], stars: {} })).toBeNull()
    expect(parseSyncSnapshot({ ok: true, drafts: {}, stars: [] })).toBeNull()
    expect(parseSyncSnapshot({ ok: true })).toBeNull()
    expect(parseSyncSnapshot({ ok: true, drafts: {}, stars: {} })).toEqual({ drafts: {}, stars: {} })
  })

  it('names the default profile route without a query', () => {
    expect(syncPath('default')).toBe('/api/plugins/conduit_push/chats/sync')
    expect(syncPath('work')).toBe('/api/plugins/conduit_push/chats/sync?profile=work')
    expect(syncPath('my bot')).toBe('/api/plugins/conduit_push/chats/sync?profile=my%20bot')
  })
})

describe('draft sync merge', () => {
  it('uploads local newer words and tombstones, applies newer host records and ignores older ones', () => {
    const local = [localDraft('work', 'a', 'mine', 200), localDraft('work', 'b', 'mine', 100), localDraft('work', 'd', 'mine', 300)]
    const clears = [
      { chatId: 'c', profile: 'work', at: 400 },
      { chatId: 'e', profile: 'work', at: 250 }
    ]
    const hostDrafts: Record<string, SyncDraftRecord> = {
      a: { text: 'theirs older', quotes: [], updatedAt: 100 },
      b: { text: 'theirs newer', quotes: [], updatedAt: 150 },
      c: { text: 'theirs older', quotes: [], updatedAt: 300 },
      d: { cleared: true, updatedAt: 200 },
      e: { cleared: true, updatedAt: 100 }
    }
    const plan = mergeDrafts('work', local, clears, hostDrafts)
    expect(plan.uploads).toEqual({
      a: { text: 'mine', quotes: [], updatedAt: 200 },
      c: { cleared: true, updatedAt: 400 },
      d: { text: 'mine', quotes: [], updatedAt: 300 },
      e: { cleared: true, updatedAt: 250 }
    })
    expect(plan.applies).toEqual([{ chatId: 'b', record: hostDrafts.b!, key: key('work', 'b') }])
    expect(plan.forget).toEqual([])
  })

  it('applies a host clear newer than a local draft and ignores one older than a newer local edit', () => {
    const plan = mergeDrafts(
      'work',
      [localDraft('work', 'below', 'local', 100), localDraft('work', 'above', 'local', 400)],
      [],
      {
        below: { cleared: true, updatedAt: 200 },
        above: { cleared: true, updatedAt: 300 },
        fresh: { text: 'host words', quotes: [{ author: 'A', text: 'Q' }], updatedAt: 500 }
      }
    )
    expect(plan.uploads).toEqual({ above: { text: 'local', quotes: [], updatedAt: 400 } })
    expect(plan.applies).toEqual([
      { chatId: 'below', record: { cleared: true, updatedAt: 200 }, key: key('work', 'below') },
      { chatId: 'fresh', record: { text: 'host words', quotes: [{ author: 'A', text: 'Q' }], updatedAt: 500 } }
    ])
  })

  it('never uploads a files-only draft and keeps profiles apart', () => {
    const plan = mergeDrafts(
      'work',
      [localDraft('work', 'files', '', 100, false), localDraft('default', 'other', 'other profile', 500)],
      [{ chatId: 'gone', profile: 'default', at: 500 }],
      {}
    )
    expect(plan.uploads).toEqual({})
    expect(plan.applies).toEqual([])
  })
})

describe('profiles to sync', () => {
  it('gathers profiles from rows, marks, drafts, tombstones and the selected profile', () => {
    localStorage.setItem('conduit.chatMarks.h', JSON.stringify({ stars: ['marked\tx'], seen: { 'seenp\ty': 1 }, baseline: 1, unread: ['unreadp\tz'] }))
    const store = new DraftStore()
    store.save(key('draftp', 's1'), { text: 'hi', attachments: [], quotes: [] })
    recordDraftClear(host, 'clearedp', 's2', 5)
    const profiles = chatSyncProfiles(
      host,
      [row('a', 'rowp')],
      marks({ stars: ['marked\tx'], seen: { 'seenp\ty': 1 }, unread: ['unreadp\tz'] }),
      store,
      'selectedp'
    )
    expect(profiles).toEqual(expect.arrayContaining(['marked', 'seenp', 'unreadp', 'draftp', 'clearedp', 'rowp', 'selectedp']))
  })
})

describe('one sync pass', () => {
  it('merges each profile, uploads only local newer records, strips device-only draft data and persists host changes', async () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    const file = { id: 'f1', name: 'cat.png', kind: 'image' as const, mime: 'image/png', size: 3, base64: 'AQID' }
    const reference = { id: 'r1', name: 'a.txt', path: '/a.txt', kind: 'file' as const }
    const quote = { author: 'Furina', text: 'quoted', comment: 'why', source: 'row-1', passage: true as const, at: 2 }
    // Local newer words on chat2, with a file and local-only quote marks that stay here.
    now = 500
    store.save(key('work', 'chat2'), { text: 'local draft', attachments: [file], references: [reference], quotes: [quote] })
    // Older files-only draft chat4, to be removed by a newer host tombstone.
    now = 50
    store.save(key('work', 'chat4'), { text: '', attachments: [file], quotes: [] })
    // Local draft chat5 is older than the host's, so the host replaces its words and keeps its file.
    now = 100
    store.save(key('work', 'chat5'), { text: 'old local', attachments: [file], quotes: [] })
    const marksRef = { current: marks({ stars: ['work\tchat1'], starTimes: { 'work\tchat1': 300 } }) }
    const heard: ChatMarks[] = []
    const calls: { method: string; path: string; body?: unknown }[] = []
    const hostSnapshot = snapshot({
      drafts: {
        chat2: { text: 'host old', updated_at: 100 },
        chat3: { text: 'host words', quotes: [{ author: 'Atlas', text: 'from host' }], updated_at: 600 },
        chat4: { cleared: true, updated_at: 700 },
        chat5: { text: 'new host words', quotes: [], updated_at: 400 }
      },
      stars: {
        chat1: { starred: false, updated_at: 200 },
        chat3: { starred: true, updated_at: 900 }
      }
    })
    const http = vi.fn(async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      calls.push({ method, path, body })
      if (method === 'GET') return hostSnapshot
      return hostSnapshot
    })
    await syncChatsOnce({
      host,
      http,
      store,
      marksRef,
      applyMarks: next => heard.push(next),
      rows: [row('chat1', 'work'), row('chat3', 'work')],
      selectedProfile: 'work'
    })
    const get = calls.find(c => c.method === 'GET')
    const post = calls.find(c => c.method === 'POST')
    expect(get?.path).toBe('/api/plugins/conduit_push/chats/sync?profile=work')
    expect(post?.path).toBe('/api/plugins/conduit_push/chats/sync?profile=work')
    const body = post?.body as {
      installation_id: string
      device: string
      drafts: Record<string, unknown>
      stars: Record<string, unknown>
    }
    expect(typeof body.installation_id).toBe('string')
    expect(body.device).toBe('CollaborativeIA for desktop')
    expect(body.drafts.chat2).toEqual({
      text: 'local draft',
      quotes: [{ author: 'Furina', text: 'quoted', comment: 'why' }],
      updated_at: 500
    })
    expect(JSON.stringify(body)).not.toContain('base64')
    expect(JSON.stringify(body)).not.toContain('AQID')
    expect(body.drafts.chat4).toBeUndefined()
    expect(body.drafts.chat5).toBeUndefined()
    expect(body.stars).toEqual({ chat1: { starred: true, updated_at: 300 } })

    // Local draft kept its file and reference while the host's older copy was ignored.
    const chat2 = store.peek(key('work', 'chat2'))!
    expect(chat2.text).toBe('local draft')
    expect(chat2.attachments).toEqual([file])
    expect(chat2.references).toEqual([reference])
    expect(store.updatedAtOf(key('work', 'chat2'))).toBe(500)

    // Host newer draft applied.
    const chat3 = store.peek(key('work', 'chat3'))!
    expect(chat3.text).toBe('host words')
    expect(chat3.quotes).toEqual([{ author: 'Atlas', text: 'from host' }])
    expect(store.updatedAtOf(key('work', 'chat3'))).toBe(600)

    // Host tombstone removed the whole older files-only draft, file included.
    expect(store.peek(key('work', 'chat4'))).toBeNull()

    // Host's newer words replaced chat5's, keeping its file.
    const chat5 = store.peek(key('work', 'chat5'))!
    expect(chat5.text).toBe('new host words')
    expect(chat5.attachments).toEqual([file])

    // Stars: local newer stayed and uploaded; host newer (unstar chat1 older ignored, star chat3 added) applied.
    expect(marksRef.current.stars).toEqual(expect.arrayContaining(['work\tchat1', 'work\tchat3']))
    expect(marksRef.current.starTimes?.['work\tchat3']).toBe(900)
    expect(heard).toHaveLength(1)
  })

  it('syncs profiles separately and keeps tombstones for the only upload', async () => {
    const store = new DraftStore()
    recordDraftClear(host, 'work', 'gone', 800)
    const marksRef = { current: marks() }
    const calls: { method: string; path: string; body?: unknown }[] = []
    const http = vi.fn(async (method: 'GET' | 'POST', path: string, body?: unknown) => {
      calls.push({ method, path, body })
      return snapshot()
    })
    await syncChatsOnce({
      host,
      http,
      store,
      marksRef,
      applyMarks: () => undefined,
      rows: [row('a', 'default'), row('b', 'work')],
      selectedProfile: 'work'
    })
    expect(calls.filter(c => c.method === 'GET').map(c => c.path).sort()).toEqual([
      '/api/plugins/conduit_push/chats/sync',
      '/api/plugins/conduit_push/chats/sync?profile=work'
    ])
    const post = calls.filter(c => c.method === 'POST')
    expect(post).toHaveLength(1)
    expect(post[0]!.path).toBe('/api/plugins/conduit_push/chats/sync?profile=work')
    expect(post[0]!.body).toMatchObject({ drafts: { gone: { cleared: true, updated_at: 800 } } })
    expect(loadDraftClears(host)).toEqual([{ chatId: 'gone', profile: 'work', at: 800 }])
  })

  it('ignores malformed answers and offline failures without throwing or uploading', async () => {
    const store = new DraftStore()
    store.save(key('default', 's1'), { text: 'kept', attachments: [], quotes: [] })
    const marksRef = { current: marks({ stars: ['default\ts2'], starTimes: { 'default\ts2': 10 } }) }
    const http = vi.fn(async (method: 'GET' | 'POST') => {
      if (method === 'GET') return { ok: true, drafts: [], stars: {} }
      return snapshot()
    })
    await expect(
      syncChatsOnce({ host, http, store, marksRef, applyMarks: () => undefined, rows: [], selectedProfile: 'default' })
    ).resolves.toBeUndefined()
    expect(http).toHaveBeenCalledTimes(1)
    expect(store.peek(key('default', 's1'))?.text).toBe('kept')
    expect(marksRef.current.stars).toEqual(['default\ts2'])

    const offline = vi.fn(async () => {
      throw new Error('offline')
    })
    await expect(
      syncChatsOnce({ host, http: offline, store, marksRef, applyMarks: () => undefined, rows: [], selectedProfile: 'default' })
    ).resolves.toBeUndefined()
    expect(offline).toHaveBeenCalledTimes(1)
    expect(store.peek(key('default', 's1'))?.text).toBe('kept')
    expect(marksRef.current.starTimes?.['default\ts2']).toBe(10)
  })

  it('migrates legacy star keys for listed rows before syncing', async () => {
    const store = new DraftStore()
    const marksRef = { current: marks({ stars: ['work\ttip'] }) }
    const http = vi.fn(async (_method: 'GET' | 'POST', _path: string, _body?: unknown) => snapshot())
    await syncChatsOnce({
      host,
      http,
      store,
      marksRef,
      applyMarks: () => undefined,
      rows: [row('tip', 'work', 'root')],
      selectedProfile: 'work'
    })
    expect(marksRef.current.stars).toEqual(['work\troot'])
    expect(marksRef.current.starTimes).toEqual({ 'work\troot': 0 })
    const post = http.mock.calls.find(c => c[0] === 'POST')
    expect(post?.[2]).toMatchObject({ stars: { root: { starred: true, updated_at: 0 } } })
  })
})

describe('useChatSync scheduling', () => {
  const baseOptions = (overrides: Partial<Parameters<typeof useChatSync>[0]> = {}) => {
    const store = new DraftStore()
    const marksRef = { current: marks() }
    const http = vi.fn(async (_method: 'GET' | 'POST', _path: string, _body?: unknown) => snapshot())
    const applyMarks = vi.fn((next: ChatMarks) => {
      marksRef.current = next
    })
    return {
      store,
      marksRef,
      http,
      applyMarks,
      options: {
        host,
        connected: true,
        available: false,
        http,
        rows: [],
        selectedProfile: 'default',
        store,
        marks: marksRef.current,
        marksRef,
        applyMarks,
        ...overrides
      }
    }
  }

  it('makes no requests without the chat-sync capability, then syncs on connect, local changes, focus and poll', async () => {
    vi.useFakeTimers()
    try {
      const { store, marksRef, http, applyMarks, options } = baseOptions()
      const hook = renderHook((p: typeof options) => useChatSync(p), options)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(http).not.toHaveBeenCalled()
      hook.rerender({ ...options, available: true })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(http.mock.calls.filter(c => c[0] === 'GET')).toHaveLength(1)

      // Local draft changes wait for the debounce, then sync.
      store.save(key('default', 's1'), { text: 'typed', attachments: [], quotes: [] })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHAT_SYNC_DEBOUNCE_MS - 1)
      })
      expect(http.mock.calls.filter(c => c[0] === 'GET')).toHaveLength(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1)
      })
      expect(http.mock.calls.filter(c => c[0] === 'GET')).toHaveLength(2)
      const post = http.mock.calls.find(c => c[0] === 'POST')
      expect(post?.[2]).toMatchObject({ drafts: { s1: { text: 'typed' } } })

      // Window focus syncs at once.
      await act(async () => {
        window.dispatchEvent(new Event('focus'))
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(http.mock.calls.filter(c => c[0] === 'GET')).toHaveLength(3)

      // And a 30-second poll while connected.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHAT_SYNC_POLL_MS)
      })
      expect(http.mock.calls.filter(c => c[0] === 'GET')).toHaveLength(4)

      // A local mark change syncs too.
      const nextMarks = marks({ stars: ['default\tstarred'], starTimes: { 'default\tstarred': 50 } })
      marksRef.current = nextMarks
      hook.rerender({ ...options, available: true, marks: nextMarks })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(CHAT_SYNC_DEBOUNCE_MS)
      })
      expect(http.mock.calls.some(c => (c[2] as { stars?: Record<string, unknown> } | undefined)?.stars?.starred)).toBe(true)
      expect(applyMarks).not.toHaveBeenCalled()
      hook.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
