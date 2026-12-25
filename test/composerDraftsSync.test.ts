// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  DraftStore,
  chatDraft,
  clearDraftClears,
  draftStoreKey,
  loadDraftClears,
  parseDraftKey,
  recordDraftClear,
  type DraftDisk
} from '../src/renderer/src/state/composerDrafts'
import { copyHostData, finishHostMove } from '../src/renderer/src/state/hostData'
import { cleanDraft, type DraftChange, type StoredDraftEntry } from '../src/shared/composerDrafts'

const host = 'https://one'
const key = (profile: string, id: string) => draftStoreKey(host, chatDraft(profile, id))
const words = (text: string) => ({ text, attachments: [], quotes: [] })

beforeEach(() => localStorage.clear())

describe('draft timestamps and tombstones', () => {
  it('bumps updatedAt only when the words change locally', () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    store.save(key('work', 's1'), words('a'))
    expect(store.updatedAtOf(key('work', 's1'))).toBe(100)
    now = 200
    store.save(key('work', 's1'), words('a'))
    expect(store.updatedAtOf(key('work', 's1'))).toBe(100)
    now = 300
    store.save(key('work', 's1'), words('b'))
    expect(store.updatedAtOf(key('work', 's1'))).toBe(300)
  })

  it('loads a legacy draft with time 0 and keeps updatedAt on disk', () => {
    const legacy: StoredDraftEntry[] = [{ key: key('default', 'old'), draft: { text: 'old', attachments: [], quotes: [] } }]
    let now = 50
    const store = new DraftStore(12, { read: () => legacy, send: () => undefined }, () => now)
    expect(store.updatedAtOf(key('default', 'old'))).toBe(0)
    store.save(key('default', 'old'), words('new'))
    const changes: DraftChange[] = []
    const disk: DraftDisk = {
      read: () => legacy,
      send: sent => {
        changes.push(...sent)
      }
    }
    const second = new DraftStore(12, disk, () => now)
    second.save(key('default', 'two'), words('two'))
    second.flush()
    expect(changes).toEqual([{ kind: 'set', key: key('default', 'two'), draft: { text: 'two', attachments: [], quotes: [], updatedAt: 50 } }])
    expect(cleanDraft({ text: 'x', attachments: [], quotes: [], updatedAt: 123 })?.updatedAt).toBe(123)
    expect(cleanDraft({ text: 'x', attachments: [], quotes: [] })?.updatedAt).toBeUndefined()
    // A draft restored from the disk has its time again.
    const restored = new DraftStore(12, { read: () => changes.flatMap(c => (c.kind === 'set' ? [{ key: c.key, draft: c.draft }] : [])), send: () => undefined })
    expect(restored.updatedAtOf(key('default', 'two'))).toBe(50)
  })

  it('keeps a clear as a tombstone across stores, and a new edit takes it back', () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    store.save(key('default', 's1'), words('half'))
    now = 200
    store.save(key('default', 's1'), words(''))
    expect(store.peek(key('default', 's1'))).toBeNull()
    expect(loadDraftClears(host)).toEqual([{ chatId: 's1', profile: 'default', at: 200 }])
    // Another launch reads the tombstone from storage.
    expect(new DraftStore().peek(key('default', 's1'))).toBeNull()
    expect(loadDraftClears(host)).toHaveLength(1)
    now = 300
    store.save(key('default', 's1'), words('again'))
    expect(loadDraftClears(host)).toEqual([])
  })

  it('never creates tombstones for eviction, host move, sign-out or New Chat', () => {
    let now = 1
    const store = new DraftStore(2, null, () => now++)
    store.save(key('default', 'a'), words('a'))
    store.save(key('default', 'b'), words('b'))
    store.save(key('default', 'c'), words('c'))
    expect(store.peek(key('default', 'a'))).toBeNull()
    expect(loadDraftClears(host)).toEqual([])
    // A New Chat clear is local only.
    const fresh = key('default', 'new')
    store.save(fresh, words('draft'))
    store.save(fresh, words(''))
    expect(loadDraftClears(host)).toEqual([])
    // A move carries the draft and its time, with no tombstone.
    const movedKey = draftStoreKey('https://new', chatDraft('default', 'c'))
    const before = store.updatedAtOf(key('default', 'c'))
    store.moveHost(host, 'https://new')
    expect(store.peek(movedKey)?.text).toBe('c')
    expect(store.updatedAtOf(movedKey)).toBe(before)
    expect(loadDraftClears(host)).toEqual([])
    expect(loadDraftClears('https://new')).toEqual([])
    // Signing out drops drafts and clears local tombstones without creating one.
    now = 900
    store.save(draftStoreKey('https://new', chatDraft('default', 'z')), words('z'))
    store.save(draftStoreKey('https://new', chatDraft('default', 'z')), words(''))
    expect(loadDraftClears('https://new')).toHaveLength(1)
    store.dropHost('https://new')
    expect(loadDraftClears('https://new')).toEqual([])
    clearDraftClears(host)
  })

  it('parses draft keys, treating an empty profile as default', () => {
    expect(parseDraftKey(key('work', 's1'))).toEqual({ host, profile: 'work', chatId: 's1' })
    expect(parseDraftKey(draftStoreKey(host, chatDraft(undefined, 's2')))).toEqual({ host, profile: 'default', chatId: 's2' })
    expect(parseDraftKey('not-a-chat-key')).toBeNull()
  })
})

describe('applying remote drafts', () => {
  it('replaces words and quotes but keeps this device’s files and references', () => {
    const store = new DraftStore()
    const file = { id: 'f1', name: 'cat.png', kind: 'image' as const, mime: 'image/png', size: 3, base64: 'AQID' }
    const reference = { id: 'r1', name: 'a.txt', path: '/a.txt', kind: 'file' as const }
    const heard: string[] = []
    store.onLocalChange(k => heard.push(k))
    store.save(key('work', 's1'), { text: 'older words', attachments: [file], references: [reference], quotes: [] })
    heard.length = 0
    const changed = store.applyRemote(key('work', 's1'), {
      text: 'newer host words',
      quotes: [{ author: 'Furina', text: 'quoted', comment: 'why' }],
      updatedAt: 500
    })
    expect(changed).toBe(true)
    const kept = store.peek(key('work', 's1'))!
    expect(kept.text).toBe('newer host words')
    expect(kept.quotes).toEqual([{ author: 'Furina', text: 'quoted', comment: 'why' }])
    expect(kept.attachments).toEqual([file])
    expect(kept.references).toEqual([reference])
    expect(store.updatedAtOf(key('work', 's1'))).toBe(500)
    expect(heard).toEqual([])
  })

  it('removes the whole draft on a host clear and never notifies a local edit', () => {
    const store = new DraftStore()
    const file = { id: 'f1', name: 'cat.png', kind: 'image' as const, mime: 'image/png', size: 3, base64: 'AQID' }
    const heard: string[] = []
    store.onLocalChange(k => heard.push(k))
    store.save(key('work', 's1'), { text: '', attachments: [file], quotes: [] })
    heard.length = 0
    expect(store.applyRemote(key('work', 's1'), { cleared: true, updatedAt: 600 })).toBe(true)
    expect(store.peek(key('work', 's1'))).toBeNull()
    expect(heard).toEqual([])
  })

  it('notifies local saves and clears so sync hears them', () => {
    const store = new DraftStore()
    const heard: string[] = []
    store.onLocalChange(k => heard.push(k))
    store.save(key('work', 's1'), words('a'))
    expect(heard).toEqual([key('work', 's1')])
    store.save(key('work', 's1'), words('a'))
    expect(heard).toHaveLength(1)
    store.save(key('work', 's1'), words(''))
    expect(heard).toHaveLength(2)
  })
})


describe('other windows and open composers', () => {
  it('applies a pop-out window’s words and clear, tells sync, and updates a showing composer', () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    const heard: string[] = []
    const shown: unknown[] = []
    store.onLocalChange(k => heard.push(k))
    store.show(key('work', 's1'), {
      putBack: () => undefined,
      typeIn: () => undefined,
      replace: draft => shown.push(draft)
    })
    store.applyPeerChanges([{ kind: 'set', key: key('work', 's1'), draft: { text: 'from the pop-out', attachments: [], quotes: [], updatedAt: 200 } }])
    expect(store.peek(key('work', 's1'))?.text).toBe('from the pop-out')
    expect(store.updatedAtOf(key('work', 's1'))).toBe(200)
    expect(shown.at(-1)).toEqual(words('from the pop-out'))
    expect(heard).toEqual([key('work', 's1')])
    store.applyPeerChanges([{ kind: 'drop', key: key('work', 's1'), at: 300 }])
    expect(store.peek(key('work', 's1'))).toBeNull()
    expect(shown.at(-1)).toEqual({ text: '', attachments: [], quotes: [] })
    expect(heard).toHaveLength(2)
  })

  it('shows the host’s newer words or clear in a composer that is open, so closing it keeps nothing older', () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    const shown: unknown[] = []
    store.show(key('work', 's1'), {
      putBack: () => undefined,
      typeIn: () => undefined,
      replace: draft => shown.push(draft)
    })
    store.save(key('work', 's1'), words('typing here'))
    expect(store.applyRemote(key('work', 's1'), { text: 'from the phone', quotes: [], updatedAt: 300 })).toBe(true)
    expect(store.peek(key('work', 's1'))?.text).toBe('from the phone')
    expect(shown.at(-1)).toEqual(words('from the phone'))
    expect(store.applyRemote(key('work', 's1'), { cleared: true, updatedAt: 400 })).toBe(true)
    expect(store.peek(key('work', 's1'))).toBeNull()
    expect(shown.at(-1)).toEqual({ text: '', attachments: [], quotes: [] })
  })
})

describe('cross-window typing and stale writes', () => {
  it('ignores an older peer set or clear while this window has newer words', () => {
    let now = 100
    const store = new DraftStore(12, null, () => now)
    store.save(key('work', 's1'), words('typing here'))
    expect(store.updatedAtOf(key('work', 's1'))).toBe(100)
    // The window is still typing at t=100; a stale older apply from another window arrives.
    store.applyPeerChanges([{ kind: 'set', key: key('work', 's1'), draft: { text: 'older phone words', attachments: [], quotes: [], updatedAt: 50 } }])
    expect(store.peek(key('work', 's1'))?.text).toBe('typing here')
    store.applyPeerChanges([{ kind: 'drop', key: key('work', 's1'), at: 60 }])
    expect(store.peek(key('work', 's1'))?.text).toBe('typing here')
    // A genuinely newer host edit from the peer applies.
    store.applyPeerChanges([{ kind: 'set', key: key('work', 's1'), draft: { text: 'newer', attachments: [], quotes: [], updatedAt: 200 } }])
    expect(store.peek(key('work', 's1'))?.text).toBe('newer')
  })

  it('keeps a local edit newer than a host timestamp from a clock ahead of this one', () => {
    let now = 1100
    const store = new DraftStore(12, null, () => now)
    const keyName = key('work', 's1')
    store.save(keyName, words('old'))
    store.applyRemote(keyName, { text: 'phone future words', quotes: [], updatedAt: 5000 })
    expect(store.updatedAtOf(keyName)).toBe(5000)
    now = 1150
    store.save(keyName, words('typing here'))
    expect(store.updatedAtOf(keyName)).toBeGreaterThan(5000)
    expect(store.peek(keyName)?.text).toBe('typing here')
    // A peer copy at the old host time can't replace the newer local edit.
    store.applyPeerChanges([{ kind: 'set', key: keyName, draft: { text: 'phone future words', attachments: [], quotes: [], updatedAt: 5000 } }])
    expect(store.peek(keyName)?.text).toBe('typing here')
  })

  it('doesn’t let an older peer set or drop undo a local clear', () => {
    let now = 200
    const store = new DraftStore(12, null, () => now)
    const keyName = key('work', 's1')
    store.save(keyName, words('old'))
    store.save(keyName, words(''))
    expect(store.peek(keyName)).toBeNull()
    store.applyPeerChanges([{ kind: 'set', key: keyName, draft: { text: 'stale words', attachments: [], quotes: [], updatedAt: 150 } }])
    expect(store.peek(keyName)).toBeNull()
    store.applyPeerChanges([{ kind: 'drop', key: keyName, at: 100 }])
    // The clear's own time is still recorded: a newer peer set applies normally.
    store.applyPeerChanges([{ kind: 'set', key: keyName, draft: { text: 'newer words', attachments: [], quotes: [], updatedAt: 300 } }])
    expect(store.peek(keyName)?.text).toBe('newer words')
  })

  it('records a peer clear so a stale peer set cannot bring the words back', () => {
    let now = 300
    const store = new DraftStore(12, null, () => now)
    const keyName = key('work', 's1')
    store.applyPeerChanges([{ kind: 'drop', key: keyName, at: 200 }])
    store.applyPeerChanges([{ kind: 'set', key: keyName, draft: { text: 'stale words', attachments: [], quotes: [], updatedAt: 150 } }])
    expect(store.peek(keyName)).toBeNull()
    store.applyPeerChanges([{ kind: 'set', key: keyName, draft: { text: 'after the clear', attachments: [], quotes: [], updatedAt: 250 } }])
    expect(store.peek(keyName)?.text).toBe('after the clear')
  })

  it('records a clear’s time on the disk drop so an older drop is ignored', () => {
    let now = 900
    const sent: DraftChange[] = []
    const store = new DraftStore(12, { read: () => [], send: changes => { sent.push(...changes) } }, () => now)
    store.save(key('work', 's1'), words('bye'))
    store.flush()
    sent.length = 0
    now = 950
    store.save(key('work', 's1'), words(''))
    store.flush()
    expect(sent).toEqual([{ kind: 'drop', key: key('work', 's1'), at: 950 }])
  })
})


describe('capacity, moves and carries', () => {
  it('keeps the newest drafts when the host has more than the store capacity and settles', () => {
    const store = new DraftStore(2, null, () => 100)
    store.applyRemote(key('work', 'a'), { text: 'a', quotes: [], updatedAt: 100 })
    store.applyRemote(key('work', 'b'), { text: 'b', quotes: [], updatedAt: 200 })
    store.applyRemote(key('work', 'c'), { text: 'c', quotes: [], updatedAt: 300 })
    expect(store.size).toBe(2)
    expect(store.peek(key('work', 'a'))).toBeNull()
    expect(store.peek(key('work', 'b'))?.text).toBe('b')
    expect(store.peek(key('work', 'c'))?.text).toBe('c')
    // The next sync re-offers the old host draft: it's ignored without churn.
    expect(store.applyRemote(key('work', 'a'), { text: 'a', quotes: [], updatedAt: 100 })).toBe(false)
    expect(store.size).toBe(2)
    expect(store.peek(key('work', 'b'))?.text).toBe('b')
  })

  it('moves recorded clears with the host address', () => {
    const store = new DraftStore()
    recordDraftClear(host, 'work', 's1', 123)
    store.moveHost(host, 'https://new')
    expect(loadDraftClears(host)).toEqual([])
    expect(loadDraftClears('https://new')).toEqual([{ chatId: 's1', profile: 'work', at: 123 }])
  })

  it('keeps the newest clears when both hosts have one during a move', () => {
    const target = 'https://new'
    recordDraftClear(host, 'work', 's1', 100)
    recordDraftClear(target, 'work', 's1', 200)
    copyHostData(host, target)
    const store = new DraftStore()
    store.moveHost(host, target)
    finishHostMove(host, target)
    expect(loadDraftClears(host)).toEqual([])
    expect(loadDraftClears(target)).toEqual([{ chatId: 's1', profile: 'work', at: 200 }])
  })

  it('merges clears in the sign-in order (copy → finish → moveHost) too', () => {
    const target = 'https://new'
    recordDraftClear(host, 'work', 's1', 100)
    recordDraftClear(target, 'work', 's1', 200)
    copyHostData(host, target)
    finishHostMove(host, target)
    new DraftStore().moveHost(host, target)
    expect(loadDraftClears(host)).toEqual([])
    expect(loadDraftClears(target)).toEqual([{ chatId: 's1', profile: 'work', at: 200 }])
  })

  it('doesn’t leave an at-less drop behind when a pending draft is evicted', () => {
    const sent: DraftChange[][] = []
    let first = true
    const store = new DraftStore(1, {
      read: () => [],
      send: changes => {
        sent.push(changes)
        if (first) {
          first = false
          return ['p1']
        }
        return []
      }
    })
    store.save(key('work', 's1'), { text: 'one', attachments: [{ id: 'p1', name: 'a.png', kind: 'image', mime: 'image/png', size: 1, base64: 'AQ==' }], quotes: [] })
    store.flush()
    store.save(key('work', 's2'), words('two'))
    store.flush()
    expect(sent[1]).toEqual([
      { kind: 'set', key: key('work', 's2'), draft: { text: 'two', attachments: [], quotes: [], updatedAt: expect.any(Number) } }
    ])
  })

  it('ignores an at-less peer drop while it holds the draft', () => {
    const store = new DraftStore(12, null, () => 100)
    store.save(key('work', 's1'), words('keep me'))
    store.applyPeerChanges([{ kind: 'drop', key: key('work', 's1') }])
    expect(store.peek(key('work', 's1'))?.text).toBe('keep me')
  })

  it('carries a draft with its old timestamp and a timestamped drop', () => {
    const sent: DraftChange[][] = []
    let now = 100
    const store = new DraftStore(12, { read: () => [], send: changes => { sent.push(changes); return [] } }, () => now)
    const from = key('work', 'from')
    const to = key('work', 'to')
    store.save(from, words('carried'))
    now = 200
    store.carry(from, to)
    store.flush()
    expect(sent.at(-1)).toEqual([
      { kind: 'drop', key: from, at: 100 },
      { kind: 'set', key: to, draft: { text: 'carried', attachments: [], quotes: [], updatedAt: 200 } }
    ])
  })

  it('remaps pending unsent changes when a peer moves the host', () => {
    const sent: DraftChange[] = []
    const store = new DraftStore(12, { read: () => [], send: changes => { sent.push(...changes) } })
    const oldKey = key('work', 's1')
    const newKey = draftStoreKey('https://new', chatDraft('work', 's1'))
    store.save(oldKey, words('pending'))
    store.applyPeerChanges([{ kind: 'moveHost', from: host, to: 'https://new' }])
    store.flush()
    expect(sent).toEqual([
      { kind: 'set', key: newKey, draft: { text: 'pending', attachments: [], quotes: [], updatedAt: expect.any(Number) } }
    ])
  })
})
