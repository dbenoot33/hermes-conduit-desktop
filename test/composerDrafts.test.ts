import { describe, expect, it } from 'vitest'
import { DraftStore, chatDraft, claimedDraftKey, draftStoreKey, isEmptyDraft, joinDrafts } from '../src/renderer/src/state/composerDrafts'
import type { DraftChange } from '../src/shared/composerDrafts'
import type { WorkspaceReference } from '../src/renderer/src/state/workspaceReferences'

const words = (text: string) => ({ text, attachments: [], quotes: [] })

describe('composer drafts', () => {
  it('keeps the newer copy of a workspace reference when a refused send returns the same one', () => {
    const newer: WorkspaceReference = { id: 'report', name: 'report.txt', path: '/work/report.txt', kind: 'file' }
    const another: WorkspaceReference = { id: 'photos', name: 'photos', path: '/work/photos', kind: 'folder' }
    const draft = joinDrafts(
      { ...words(''), references: [newer] },
      { ...words(''), references: [{ ...newer, name: 'older name' }, another] }
    )
    expect(draft.references).toEqual([newer, another])
  })

  it('keeps a draft for its own chat until an empty one replaces it', () => {
    const store = new DraftStore()
    const a = draftStoreKey('https://one', chatDraft('default', 's1'))
    const b = draftStoreKey('https://one', chatDraft('default', 's2'))
    store.save(a, words('half a thought'))
    expect(store.peek(a)?.text).toBe('half a thought')
    expect(store.peek(b)).toBeNull()
    store.save(a, words(''))
    expect(store.peek(a)).toBeNull()
  })

  it('tells hosts, profiles and new chats apart', () => {
    const one = draftStoreKey('https://one', chatDraft('default', null))
    expect(one).not.toBe(draftStoreKey('https://two', chatDraft('default', null)))
    expect(one).not.toBe(draftStoreKey('https://one', chatDraft('work', null)))
    expect(chatDraft('default', undefined)).toBe(chatDraft('default', null))
  })

  it('holds the 12 most recently left drafts, like the phone', () => {
    const store = new DraftStore()
    for (let i = 0; i < 14; i++) store.save(`k${i}`, words(`draft ${i}`))
    expect(store.size).toBe(12)
    expect(store.peek('k0')).toBeNull()
    expect(store.peek('k1')).toBeNull()
    expect(store.peek('k13')?.text).toBe('draft 13')
    // Leaving a chat again makes its draft the newest.
    store.save('k2', words('draft 2 again'))
    store.save('k14', words('draft 14'))
    expect(store.peek('k2')?.text).toBe('draft 2 again')
    expect(store.peek('k3')).toBeNull()
  })

  it('evicts the draft left longest ago, not the one whose words changed longest ago', () => {
    let now = 100
    const store = new DraftStore(2, null, () => now)
    store.save('a', words('a words'))
    now = 200
    store.save('b', words('b words'))
    now = 300
    // Leaving a again with the same words keeps its time but makes it the newest draft here.
    store.save('a', words('a words'))
    now = 400
    store.save('c', words('c words'))
    expect(store.peek('b')).toBeNull()
    expect(store.peek('a')?.text).toBe('a words')
    expect(store.peek('c')?.text).toBe('c words')
  })

  it('evicts by the words’ time when a host record needs the room', () => {
    let now = 500
    const store = new DraftStore(2, null, () => now)
    store.save('a', words('old words'))
    now = 600
    store.save('b', words('new words'))
    now = 700
    store.save('a', words('old words'))
    // A host record from 650 fits between the two: 'a' (words from 500) is the weakest, though 'b' was left first.
    expect(store.applyRemote('c', { text: 'host words', quotes: [], updatedAt: 650 })).toBe(true)
    expect(store.peek('a')).toBeNull()
    expect(store.peek('b')?.text).toBe('new words')
    expect(store.peek('c')?.text).toBe('host words')
  })

  it("drops a signed-out host's drafts and keeps the others", () => {
    const store = new DraftStore()
    store.save(draftStoreKey('https://one', 'room'), words('one'))
    store.save(draftStoreKey('https://one:8443', 'room'), words('other port'))
    store.save(draftStoreKey('https://two', 'room'), words('two'))
    store.dropHost('https://one')
    expect(store.peek(draftStoreKey('https://one', 'room'))).toBeNull()
    expect(store.peek(draftStoreKey('https://one:8443', 'room'))?.text).toBe('other port')
    expect(store.peek(draftStoreKey('https://two', 'room'))?.text).toBe('two')
  })

  it('counts a quoted reply or a file as a draft', () => {
    expect(isEmptyDraft(words(''))).toBe(true)
    expect(isEmptyDraft({ text: '', attachments: [], quotes: [{ text: 'quoted' } as never] })).toBe(false)
  })

  it('keeps a room quote’s thread as part of the draft the disk hears (desktop#2259)', () => {
    const sent: DraftChange[][] = []
    const store = new DraftStore(12, {
      read: () => [],
      send: changes => {
        sent.push(changes)
      }
    })
    const quote = { author: 'Ada', text: 'in the thread' }
    store.save('room', { text: '', attachments: [], quotes: [quote] })
    store.flush()
    store.save('room', { text: '', attachments: [], quotes: [{ ...quote, threadId: 't1' }] })
    store.flush()
    expect(store.peek('room')?.quotes[0]?.threadId).toBe('t1')
    expect(sent).toHaveLength(2)
    expect((sent[1]![0] as Extract<DraftChange, { kind: 'set' }>).draft.quotes).toEqual([{ ...quote, threadId: 't1' }])
  })
})

describe("a New Chat's draft, once the chat has its id (desktop#1130)", () => {
  it('moves to the chat and leaves the New Chat key blank for the tab to reuse', () => {
    const store = new DraftStore()
    const fresh = draftStoreKey('https://one', chatDraft('default', 'new\u0000tab1'))
    const chat = draftStoreKey('https://one', chatDraft('default', 's1'))
    store.save(fresh, words('typed after the send'))
    expect(store.carry(fresh, chat)?.text).toBe('typed after the send')
    expect(store.peek(fresh)).toBeNull()
    expect(store.peek(chat)?.text).toBe('typed after the send')
  })

  it('keeps the words newer than a draft already kept for the chat', () => {
    const store = new DraftStore()
    store.save('fresh', words('newer'))
    store.save('chat', words('older'))
    store.carry('fresh', 'chat')
    expect(store.peek('chat')?.text).toBe('newer\n\nolder')
    expect(store.peek('fresh')).toBeNull()
  })

  it('carries files and a reply along with the words', () => {
    const store = new DraftStore()
    const file = { id: 'f1' } as never
    const reply = { id: 'r1', text: 'quoted' } as never
    store.save('fresh', { text: '', attachments: [file], quotes: [reply] })
    store.carry('fresh', 'chat')
    const kept = store.peek('chat')!
    expect(kept.attachments.map(a => (a as { id: string }).id)).toEqual(['f1'])
    expect((kept.quotes[0] as unknown as { id: string } | undefined)?.id).toBe('r1')
  })

  it('leaves what the chat already keeps alone when nothing waits in the New Chat key', () => {
    const store = new DraftStore()
    store.save('chat', words('kept for the chat'))
    expect(store.carry('fresh', 'chat')?.text).toBe('kept for the chat')
    expect(store.peek('fresh')).toBeNull()
  })
})

describe('the draft a New Chat’s send made (desktop#1130)', () => {
  it('names the chat’s key only while that chat is the one open', () => {
    const claim = { id: 's1' }
    expect(claimedDraftKey(claim, { id: 's1', profile: 'work' })).toBe(chatDraft('work', 's1'))
    expect(claimedDraftKey(claim, { id: 's2', profile: 'work' })).toBeNull()
    expect(claimedDraftKey(claim, { id: null, profile: 'work' })).toBeNull()
  })

  it('keys by the profile the open chat has now, not the one the send started in', () => {
    // The roster lands while the send is out and names the bot: the composer keys by that profile, and so does the claim.
    expect(claimedDraftKey({ id: 's1' }, { id: 's1', profile: 'beacon' })).toBe(chatDraft('beacon', 's1'))
  })

  it('claims nothing without a send', () => {
    expect(claimedDraftKey(null, { id: 's1' })).toBeNull()
  })
})
