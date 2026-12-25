import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { DraftChange, StoredDraftEntry } from '../src/shared/composerDrafts'

const dir = mkdtempSync(join(tmpdir(), 'conduit-drafts-'))
vi.mock('electron', () => ({ app: { getPath: () => dir } }))

const { DraftStore, chatDraft, draftStoreKey } = await import('../src/renderer/src/state/composerDrafts')
const list = join(dir, 'ComposerDrafts', 'drafts.json')
const files = join(dir, 'ComposerDrafts', 'files')

type Main = typeof import('../src/main/composerDrafts')
let main: Main

const picture = { id: 'p1', name: 'cat.png', kind: 'image' as const, mime: 'image/png', size: 3, base64: 'AQID' }
const key = draftStoreKey('https://one', chatDraft('default', 's1'))
const other = draftStoreKey('https://two', chatDraft('default', 's1'))

/** A window's store wired to this launch's main process, as the preload wires it. */
const windowStore = () => new DraftStore(12, { read: () => main.composerDraftsForWindow(), send: (changes: DraftChange[]) => main.changeComposerDrafts(JSON.parse(JSON.stringify(changes))) })

describe('drafts kept across a quit (issue 4311)', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules()
    rmSync(join(dir, 'ComposerDrafts'), { recursive: true, force: true })
    main = await import('../src/main/composerDrafts')
  })
  afterEach(() => vi.useRealTimers())

  const relaunch = async () => {
    main.flushComposerDrafts(true)
    vi.resetModules()
    main = await import('../src/main/composerDrafts')
  }

  it('brings back words, a file and a reply in the next launch', async () => {
    const store = windowStore()
    store.save(key, { text: 'half a thought', attachments: [picture], quotes: [{ author: 'Furina', text: 'Earlier', comment: 'about this' }] })
    vi.advanceTimersByTime(1000)
    await relaunch()
    const next = windowStore()
    expect(next.peek(key)).toEqual({ text: 'half a thought', attachments: [picture], quotes: [{ author: 'Furina', text: 'Earlier', comment: 'about this' }] })
  })

  it('brings back a room quote’s thread id in the next launch (desktop#2259)', async () => {
    const store = windowStore()
    store.save(key, { text: 'in the thread', attachments: [], quotes: [{ author: 'Ada', text: 'Earlier', threadId: 't1' }] })
    vi.advanceTimersByTime(1000)
    await relaunch()
    const next = windowStore()
    expect(next.peek(key)?.quotes).toEqual([{ author: 'Ada', text: 'Earlier', threadId: 't1' }])
  })

  it('sends a file’s bytes once, then names it by id', () => {
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => [],
      send: changes => {
        sent.push(changes)
      }
    })
    store.save(key, { text: 'a', attachments: [picture], quotes: [] })
    store.flush()
    store.save(key, { text: 'ab', attachments: [picture], quotes: [] })
    store.flush()
    const first = sent[0]![0] as Extract<DraftChange, { kind: 'set' }>
    const second = sent[1]![0] as Extract<DraftChange, { kind: 'set' }>
    expect(first.draft.attachments[0]!.base64).toBe('AQID')
    expect(second.draft.attachments[0]!.base64).toBeUndefined()
  })

  it('sends nothing for a draft put back as it was', () => {
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => [],
      send: changes => {
        sent.push(changes)
      }
    })
    const draft = { text: 'kept', attachments: [picture], quotes: [] }
    store.save(key, draft)
    store.flush()
    store.save(key, { ...draft })
    store.save(other, { text: '', attachments: [], quotes: [] })
    store.flush()
    expect(sent).toHaveLength(1)
  })

  it('waits a second after the last change, and sends at once when the window goes', () => {
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => [],
      send: changes => {
        sent.push(changes)
      }
    })
    store.save(key, { text: 'h', attachments: [], quotes: [] })
    vi.advanceTimersByTime(500)
    store.save(key, { text: 'hi', attachments: [], quotes: [] })
    vi.advanceTimersByTime(500)
    expect(sent).toEqual([])
    store.flush()
    expect(sent).toEqual([[{ kind: 'set', key, draft: { text: 'hi', attachments: [], quotes: [], updatedAt: expect.any(Number) } }]])
  })

  it('forgets a sent draft, and a signed-out host’s drafts and files, every window’s included', async () => {
    const one = windowStore()
    const two = windowStore()
    one.save(key, { text: 'kept by one', attachments: [picture], quotes: [] })
    two.save(other, { text: 'on two', attachments: [], quotes: [] })
    one.flush()
    two.flush()
    main.flushComposerDrafts()
    expect(readdirSync(files)).toHaveLength(1)
    // The second window never had the first one's draft, and signs out of its host all the same.
    two.dropHost('https://one')
    main.flushComposerDrafts()
    expect(readdirSync(files)).toHaveLength(0)
    two.save(other, { text: '', attachments: [], quotes: [] })
    two.flush()
    main.flushComposerDrafts()
    expect(existsSync(list)).toBe(false)
    await relaunch()
    expect(windowStore().size).toBe(0)
  })

  it('keeps a host’s drafts under its new address', async () => {
    const store = windowStore()
    store.save(key, { text: 'moving', attachments: [], quotes: [] })
    store.moveHost('https://one', 'https://new')
    await relaunch()
    const moved = draftStoreKey('https://new', chatDraft('default', 's1'))
    expect(windowStore().peek(moved)?.text).toBe('moving')
    expect(windowStore().peek(key)).toBeNull()
  })

  it('leaves out a file whose copy is gone, and keeps only the 12 most recent', async () => {
    const store = windowStore()
    store.save(key, { text: 'with a file', attachments: [picture], quotes: [] })
    for (let i = 0; i < 13; i++) store.save(`k${i}`, { text: `draft ${i}`, attachments: [], quotes: [] })
    store.flush()
    await relaunch()
    const entries: StoredDraftEntry[] = main.composerDraftsForWindow()
    expect(entries).toHaveLength(12)
    expect(entries.map(e => e.key)).not.toContain(key)
    // The evicted draft's file is let go at launch.
    expect(existsSync(files) ? readdirSync(files) : []).toHaveLength(0)

    const again = windowStore()
    again.save(key, { text: '', attachments: [picture], quotes: [] })
    again.flush()
    main.flushComposerDrafts()
    rmSync(files, { recursive: true, force: true })
    expect(main.composerDraftsForWindow().find(e => e.key === key)).toBeUndefined()
  })

  it('sets a torn list aside and starts with none, keeping the files it names', async () => {
    const store = windowStore()
    store.save(key, { text: 'x', attachments: [picture], quotes: [] })
    store.flush()
    main.flushComposerDrafts()
    writeFileSync(list, '{"drafts":')
    vi.resetModules()
    main = await import('../src/main/composerDrafts')
    expect(main.composerDraftsForWindow()).toEqual([])
    expect(readFileSync(`${list}.corrupt`, 'utf8')).toBe('{"drafts":')
    expect(readdirSync(files)).toHaveLength(1)
  })

  it('sends a file again when the main process could not keep its bytes (desktop#1588)', () => {
    // The staging folder can't be made, as a full disk would stop it: the first send keeps the words but not the file.
    mkdirSync(join(dir, 'ComposerDrafts'), { recursive: true })
    writeFileSync(files, 'not a folder')
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => main.composerDraftsForWindow(),
      send: changes => {
        const copied = JSON.parse(JSON.stringify(changes)) as DraftChange[]
        sent.push(copied)
        return main.changeComposerDrafts(copied)
      }
    })
    store.save(key, { text: 'with a file', attachments: [picture], quotes: [] })
    store.flush()
    expect(sent[0]![0]).toEqual({ kind: 'set', key, draft: { text: 'with a file', attachments: [{ ...picture }], quotes: [], updatedAt: expect.any(Number) } })
    // Kept for its words; the file it couldn't write is still in the draft on screen, but the main process has no copy.
    expect(main.composerDraftsForWindow().find(e => e.key === key)?.draft.attachments).toEqual([])

    rmSync(files)
    store.save(key, { text: 'with a file, and more', attachments: [picture], quotes: [] })
    store.flush()
    const again = sent[1]![0] as Extract<DraftChange, { kind: 'set' }>
    expect(again.draft.attachments[0]!.base64).toBe('AQID')
    main.flushComposerDrafts()
    expect(readdirSync(files)).toHaveLength(1)
  })

  it('sends the file again on the quit flush, with no edit in between (desktop#1588)', () => {
    mkdirSync(join(dir, 'ComposerDrafts'), { recursive: true })
    writeFileSync(files, 'not a folder')
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => main.composerDraftsForWindow(),
      send: changes => {
        const copied = JSON.parse(JSON.stringify(changes)) as DraftChange[]
        sent.push(copied)
        return main.changeComposerDrafts(copied)
      }
    })
    store.save(key, { text: 'with a file', attachments: [picture], quotes: [] })
    store.flush()
    expect(sent).toHaveLength(1)
    rmSync(files)
    // The window goes right after the failed write: the quit's flush carries the file's bytes again, no edit needed.
    store.flush()
    expect(sent).toHaveLength(2)
    expect((sent[1]![0] as Extract<DraftChange, { kind: 'set' }>).draft.attachments[0]!.base64).toBe('AQID')
    main.flushComposerDrafts()
    expect(readdirSync(files)).toHaveLength(1)
  })

  it('sends the file again under the new address after a move, with no edit (desktop#1588)', () => {
    mkdirSync(join(dir, 'ComposerDrafts'), { recursive: true })
    writeFileSync(files, 'not a folder')
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => main.composerDraftsForWindow(),
      send: changes => {
        const copied = JSON.parse(JSON.stringify(changes)) as DraftChange[]
        sent.push(copied)
        return main.changeComposerDrafts(copied)
      }
    })
    store.save(key, { text: 'with a file', attachments: [picture], quotes: [] })
    store.flush()
    expect(sent).toHaveLength(1)
    // Edit Connection moves the host while the file is still unkept: the move's own flush fails on the file again.
    store.moveHost('https://one', 'https://new')
    expect(sent).toHaveLength(2)
    rmSync(files)
    // The quit carries the retry under the moved draft's new key, not the address the move already left.
    store.flush()
    expect(sent).toHaveLength(3)
    const moved = draftStoreKey('https://new', chatDraft('default', 's1'))
    expect(sent[2]![0]).toMatchObject({ kind: 'set', key: moved })
    expect((sent[2]![0] as Extract<DraftChange, { kind: 'set' }>).draft.attachments[0]!.base64).toBe('AQID')
    main.flushComposerDrafts()
    expect(readdirSync(files)).toHaveLength(1)
  })
})

describe('quotes kept across a quit (issue 1672)', () => {
  it('reads a draft kept before several quotes as its one quote', async () => {
    const { cleanDraft } = await import('../src/shared/composerDrafts')
    expect(cleanDraft({ text: 'hi', attachments: [], replyTo: { author: 'Furina', text: 'Earlier' } })?.quotes).toEqual([{ author: 'Furina', text: 'Earlier' }])
    expect(cleanDraft({ text: 'hi', attachments: [], replyTo: null })?.quotes).toEqual([])
    expect(
      cleanDraft({ text: '', attachments: [], quotes: [{ author: 'F', text: 'a', comment: 'why', source: 'k1', passage: true }, { text: 'no author' }] })?.quotes
    ).toEqual([{ author: 'F', text: 'a', comment: 'why', source: 'k1', passage: true }])
  })
})


describe('main process reports kept changes for other windows', () => {
  beforeEach(async () => {
    vi.resetModules()
    rmSync(join(dir, 'ComposerDrafts'), { recursive: true, force: true })
    main = await import('../src/main/composerDrafts')
  })

  it('passes the kept draft and drops to the other windows', () => {
    const kept: DraftChange[] = []
    expect(main.changeComposerDrafts([
      { kind: 'set', key, draft: { text: 'hi', attachments: [picture], quotes: [], updatedAt: 5 } },
      { kind: 'drop', key: other }
    ], kept)).toEqual([])
    expect(kept).toEqual([
      { kind: 'set', key, draft: { text: 'hi', attachments: [picture], quotes: [], updatedAt: 5 } },
      { kind: 'drop', key: other }
    ])
  })
})

describe('main process refuses a stale window write', () => {
  beforeEach(async () => {
    vi.resetModules()
    rmSync(join(dir, 'ComposerDrafts'), { recursive: true, force: true })
    main = await import('../src/main/composerDrafts')
  })

  it('keeps newer words from another window and returns them as a correction', () => {
    main.changeComposerDrafts([{ kind: 'set', key, draft: { text: 'newer window words', attachments: [], quotes: [], updatedAt: 300 } }])
    const applied: DraftChange[] = []
    const corrections: DraftChange[] = []
    expect(main.changeComposerDrafts([
      { kind: 'set', key, draft: { text: 'stale older words', attachments: [], quotes: [], updatedAt: 100 } }
    ], applied, corrections)).toEqual([])
    expect(applied).toEqual([])
    expect(corrections).toEqual([{ kind: 'set', key, draft: { text: 'newer window words', attachments: [], quotes: [], updatedAt: 300 } }])
    expect(main.composerDraftsForWindow().find(entry => entry.key === key)?.draft.text).toBe('newer window words')
  })

  it('refuses an at-less clear of a kept draft', () => {
    main.changeComposerDrafts([{ kind: 'set', key, draft: { text: 'keep me', attachments: [], quotes: [], updatedAt: 300 } }])
    const applied: DraftChange[] = []
    const corrections: DraftChange[] = []
    expect(main.changeComposerDrafts([{ kind: 'drop', key }], applied, corrections)).toEqual([])
    expect(applied).toEqual([])
    expect(corrections).toEqual([{ kind: 'set', key, draft: { text: 'keep me', attachments: [], quotes: [], updatedAt: 300 } }])
  })

  it('refuses a stale clear of a newer draft', () => {
    main.changeComposerDrafts([{ kind: 'set', key, draft: { text: 'keep me', attachments: [], quotes: [], updatedAt: 300 } }])
    const applied: DraftChange[] = []
    const corrections: DraftChange[] = []
    main.changeComposerDrafts([{ kind: 'drop', key, at: 200 }], applied, corrections)
    expect(applied).toEqual([])
    expect(corrections).toHaveLength(1)
    expect(main.composerDraftsForWindow().find(entry => entry.key === key)?.draft.text).toBe('keep me')
  })
})
