import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  EDITS_PATH,
  LEARN_PATH,
  MAX_LENGTH,
  MAX_WORDS,
  QUARANTINE_KEY,
  VOCABULARY_PATH,
  applyVocabularyDelta,
  cleanText,
  isShared,
  learnCorrection,
  parseHostAnswer,
  quarantinedVocabularies,
  readVocabulary,
  saveVocabulary,
  syncVocabulary,
  vocabularyDelta,
  type DictationCorrection
} from '../src/renderer/src/state/dictationVocabulary'

const pair = (heard: string, written: string): DictationCorrection => ({ heard, written })
const HOST_ID = 'a'.repeat(32)

/** A Hermes' in-memory list, with the new edit route or the older whole-list routes. */
class FakeHermes {
  words: string[]
  corrections: DictationCorrection[]
  calls: { method: string; path: string; body: unknown }[] = []
  missing = false
  down = false
  failNext: { method?: string; path?: string; code: number } | null = null

  constructor(
    public hermesId: string | undefined,
    public edits: boolean,
    words: string[] = [],
    corrections: DictationCorrection[] = []
  ) {
    this.words = [...words]
    this.corrections = [...corrections]
  }

  answer(extra: Record<string, unknown> = {}) {
    const body: Record<string, unknown> = {
      ok: true,
      vocabulary: { words: [...this.words], corrections: this.corrections.map(p => ({ ...p })) },
      ...extra
    }
    if (this.hermesId) body.hermes_id = this.hermesId
    if (this.edits && this.hermesId) body.edits = true
    return body
  }

  private error(code: number, message = 'refused') {
    return Object.assign(new Error(message), { code })
  }

  http = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    this.calls.push({ method, path, body })
    if (this.missing) throw this.error(404, 'Not found')
    if (this.down) throw this.error(503, 'unreachable')
    if (this.failNext && (!this.failNext.method || this.failNext.method === method) && (!this.failNext.path || this.failNext.path === path)) {
      const code = this.failNext.code
      this.failNext = null
      throw this.error(code)
    }
    if (method === 'GET' && path === VOCABULARY_PATH) return this.answer()
    if (method === 'POST' && path === EDITS_PATH) {
      const edit = body as Record<string, unknown>
      for (const key of ['hermes_id', 'add_words', 'remove_words', 'set_corrections', 'remove_corrections']) {
        expect(edit).toHaveProperty(key)
      }
      for (const key of ['add_words', 'remove_words', 'set_corrections', 'remove_corrections']) expect(Array.isArray(edit[key])).toBe(true)
      if (!this.edits || !this.hermesId || edit.hermes_id !== this.hermesId) throw this.error(409, 'wrong identity')
      const words = [...this.words]
      const removeWords = new Set((edit.remove_words as string[]).map(w => cleanText(w).toLowerCase()))
      let nextWords = words.filter(w => !removeWords.has(w.toLowerCase()))
      for (const raw of edit.add_words as string[]) {
        const word = cleanText(raw)
        if (!word) continue
        const index = nextWords.findIndex(w => w.toLowerCase() === word.toLowerCase())
        if (index >= 0) nextWords[index] = word
        else {
          if (nextWords.length >= MAX_WORDS) throw this.error(400, 'words is limited')
          nextWords.push(word)
        }
      }
      const removeHeard = new Set((edit.remove_corrections as string[]).map(h => cleanText(h).toLowerCase()))
      let corrections = this.corrections.filter(pair => !removeHeard.has(pair.heard.toLowerCase()))
      for (const raw of edit.set_corrections as DictationCorrection[]) {
        const heard = cleanText(raw.heard)
        const written = cleanText(raw.written)
        if (!heard || !written || heard === written) throw this.error(400, 'bad correction')
        const index = corrections.findIndex(p => p.heard.toLowerCase() === heard.toLowerCase())
        if (index >= 0) {
          if (corrections[index]!.heard === heard && corrections[index]!.written === written) continue
          corrections.splice(index, 1)
          corrections.push({ heard, written })
        } else {
          if (corrections.length >= 100) throw this.error(400, 'corrections is limited')
          corrections.push({ heard, written })
        }
      }
      this.words = nextWords
      this.corrections = corrections
      return this.answer()
    }
    if (method === 'PUT' && path === VOCABULARY_PATH) {
      if (this.edits && this.hermesId) throw this.error(400, 'use edits')
      const next = body as { words: string[]; corrections: DictationCorrection[] }
      this.words = next.words.slice(0, MAX_WORDS)
      this.corrections = next.corrections.slice(-100)
      return this.answer()
    }
    if (method === 'POST' && path === LEARN_PATH) {
      if (this.edits && this.hermesId) throw this.error(400, 'use edits')
      const next = body as DictationCorrection
      this.corrections = [...this.corrections.filter(p => p.heard.toLowerCase() !== next.heard.toLowerCase()), next].slice(-100)
      return this.answer()
    }
    throw this.error(404, 'unknown route')
  }
}

describe('dictation vocabulary per-entry edits (issue 4877)', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key)
    })
    vi.stubGlobal('window', { dispatchEvent: () => true })
  })

  it('parses GET identity and edits, advertising edit support only with an identity', () => {
    expect(parseHostAnswer({ vocabulary: { words: ['A'], corrections: [] }, hermes_id: HOST_ID, edits: true })).toMatchObject({
      hermesId: HOST_ID,
      edits: true
    })
    expect(parseHostAnswer({ vocabulary: { words: ['A'], corrections: [] }, hermes_id: HOST_ID, edits: false })).toMatchObject({
      hermesId: HOST_ID,
      edits: false
    })
    expect(parseHostAnswer({ vocabulary: { words: ['A'], corrections: [] }, edits: true })?.edits).toBe(false)
    expect(parseHostAnswer({ vocabulary: { words: ['A'], corrections: [] }, hermes_id: '', edits: true })?.hermesId).toBeUndefined()
    expect(parseHostAnswer({ ok: true })).toBeNull()
  })

  it('merges this computer’s initial list into the first host only, host spelling winning collisions', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({
      words: ['conduit', 'Hermes'],
      corrections: [pair('milan', 'Milam'), pair('zt', 'ZD-111')]
    }))
    const a = new FakeHermes(HOST_ID, true, ['Conduit'], [pair('Milan', 'Milim')])
    expect(await syncVocabulary('a', a.http as never)).toBe(true)
    const post = a.calls.find(call => call.method === 'POST' && call.path === EDITS_PATH)
    expect(post).toBeTruthy()
    expect(post!.body).toEqual({
      hermes_id: HOST_ID,
      add_words: ['Hermes'],
      remove_words: [],
      set_corrections: [pair('zt', 'ZD-111')],
      remove_corrections: []
    })
    expect(a.calls.some(call => call.method === 'PUT')).toBe(false)
    expect(readVocabulary('a')).toEqual({
      words: ['Conduit', 'Hermes'],
      corrections: [pair('Milan', 'Milim'), pair('zt', 'ZD-111')]
    })

    // The device's own list is already merged into A: B never gets it.
    const b = new FakeHermes('b'.repeat(32), true, ['Beta'])
    expect(await syncVocabulary('b', b.http as never)).toBe(true)
    expect(b.calls.filter(call => call.method === 'POST')).toEqual([])
    expect(readVocabulary('b')).toEqual({ words: ['Beta'], corrections: [] })
    expect(a.words).toEqual(['Conduit', 'Hermes'])
  })

  it('sends offline deletes, rewrites and coalesced edits as per-key deltas', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit', 'Old'], [pair('milan', 'Milim'), pair('gone', 'Gone')])
    expect(await syncVocabulary('h', hermes.http as never)).toBe(true)
    const before = hermes.calls.length
    await saveVocabulary({ words: ['Conduit'], corrections: [pair('milan', 'Milan Kundera')] }, 'h', hermes.http as never)
    const edit = hermes.calls.slice(before).find(call => call.method === 'POST' && call.path === EDITS_PATH)
    expect(edit!.body).toEqual({
      hermes_id: HOST_ID,
      add_words: [],
      remove_words: ['Old'],
      set_corrections: [pair('milan', 'Milan Kundera')],
      remove_corrections: ['gone']
    })
    expect(readVocabulary('h')).toEqual({ words: ['Conduit'], corrections: [pair('milan', 'Milan Kundera')] })

    // Coalescing: add then remove the same word before it goes out makes no request.
    const calls = hermes.calls.length
    const adding = saveVocabulary({ words: ['Conduit', 'Temp'], corrections: [pair('milan', 'Milan Kundera')] }, 'h', hermes.http as never)
    const removing = saveVocabulary({ words: ['Conduit'], corrections: [pair('milan', 'Milan Kundera')] }, 'h', hermes.http as never)
    await Promise.all([adding, removing])
    expect(hermes.calls.slice(calls).filter(call => call.method === 'POST')).toEqual([])
    expect(readVocabulary('h')).toEqual({ words: ['Conduit'], corrections: [pair('milan', 'Milan Kundera')] })
  })

  it('rewrites a word differing only in spelling with remove then add', async () => {
    expect(
      vocabularyDelta({ words: ['Conduit'], corrections: [] }, { words: ['CONDUIT'], corrections: [] })
    ).toEqual({ add_words: ['CONDUIT'], remove_words: ['Conduit'], set_corrections: [], remove_corrections: [] })
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('h', hermes.http as never)
    await saveVocabulary({ words: ['CONDUIT'], corrections: [] }, 'h', hermes.http as never)
    expect(hermes.words).toEqual(['CONDUIT'])
    expect(readVocabulary('h').words).toEqual(['CONDUIT'])
    expect(applyVocabularyDelta({ words: ['Conduit'], corrections: [] }, { add_words: ['CONDUIT'], remove_words: ['Conduit'], set_corrections: [], remove_corrections: [] }).words).toEqual(['CONDUIT'])
  })

  it('does not replay untouched local entries over remote deletes or changes', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit', 'Keep'], [pair('milan', 'Milim'), pair('here', 'Hear')])
    await syncVocabulary('h', hermes.http as never)
    // Another device deletes Keep and changes Milan; this device had no pending edit to either.
    hermes.words = ['Conduit']
    hermes.corrections = [pair('milan', 'Milan K'), pair('new', 'New')]
    const before = hermes.calls.length
    expect(await syncVocabulary('h', hermes.http as never)).toBe(true)
    expect(hermes.calls.slice(before).filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
    expect(readVocabulary('h')).toEqual({ words: ['Conduit'], corrections: [pair('milan', 'Milan K'), pair('new', 'New')] })
  })

  it('rebases a pending local edit onto fresher remote state without clobbering other keys', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit', 'Keep'])
    await syncVocabulary('h', hermes.http as never)
    // Offline deletion of Keep while the server is unreachable.
    hermes.down = true
    await saveVocabulary({ words: ['Conduit'], corrections: [] }, 'h', hermes.http as never)
    expect(readVocabulary('h').words).toEqual(['Conduit'])
    hermes.down = false
    hermes.words = ['Conduit', 'Keep', 'Phone']
    const before = hermes.calls.length
    expect(await syncVocabulary('h', hermes.http as never)).toBe(true)
    const edit = hermes.calls.slice(before).find(call => call.method === 'POST' && call.path === EDITS_PATH)
    expect(edit!.body).toMatchObject({ remove_words: ['Keep'], add_words: [], set_corrections: [], remove_corrections: [] })
    expect(hermes.words).toEqual(['Conduit', 'Phone'])
    expect(readVocabulary('h').words).toEqual(['Conduit', 'Phone'])
  })

  it('keeps local changes made while a read, edits request or legacy write is in flight', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('h', hermes.http as never)

    let releaseGet = () => {}
    const heldGet = new Promise<void>(resolve => (releaseGet = resolve))
    let editDuringGet: Promise<unknown> | null = null
    const slowGet = async (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && !editDuringGet) {
        editDuringGet = saveVocabulary({ words: ['Conduit', 'Meanwhile'], corrections: [] }, 'h', hermes.http as never)
        await heldGet
      }
      return hermes.http(method, path, body)
    }
    const reading = syncVocabulary('h', slowGet as never)
    releaseGet()
    await Promise.all([reading, editDuringGet])
    expect(hermes.words).toEqual(['Conduit', 'Meanwhile'])
    expect(readVocabulary('h').words).toEqual(['Conduit', 'Meanwhile'])

    let releasePost = () => {}
    const heldPost = new Promise<void>(resolve => (releasePost = resolve))
    let editDuringPost: Promise<unknown> | null = null
    const slowPost = async (method: string, path: string, body?: unknown) => {
      if (method === 'POST' && path === EDITS_PATH && !editDuringPost) {
        editDuringPost = saveVocabulary({ words: ['Conduit', 'Meanwhile', 'A', 'Fresher'], corrections: [] }, 'h', hermes.http as never)
        await heldPost
      }
      return hermes.http(method, path, body)
    }
    const saving = saveVocabulary({ words: ['Conduit', 'Meanwhile', 'A'], corrections: [] }, 'h', slowPost as never)
    releasePost()
    await Promise.all([saving, editDuringPost])
    expect(hermes.words).toEqual(['Conduit', 'Meanwhile', 'A', 'Fresher'])
    expect(readVocabulary('h').words).toEqual(['Conduit', 'Meanwhile', 'A', 'Fresher'])
  })

  it('never lets another host’s edit clobber a host read in flight', async () => {
    const a = new FakeHermes(HOST_ID, true, ['Alpha'])
    const b = new FakeHermes('b'.repeat(32), true, ['Beta'])
    await syncVocabulary('a', a.http as never)
    await syncVocabulary('b', b.http as never)

    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    const slowB = async (method: string, path: string, body?: unknown) => {
      if (method === 'GET') await held
      return b.http(method, path, body)
    }
    const readingB = syncVocabulary('b', slowB as never)
    await saveVocabulary({ words: ['Alpha', 'Apple'], corrections: [] }, 'a', a.http as never)
    release()
    expect(await readingB).toBe(true)
    expect(readVocabulary('b').words).toEqual(['Beta'])
    expect(readVocabulary('a').words).toEqual(['Alpha', 'Apple'])
    expect(a.words).toEqual(['Alpha', 'Apple'])
  })

  it('quarantines old-host pending edits when a dashboard now points at another Hermes', async () => {
    const oldHost = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('s', oldHost.http as never)
    oldHost.down = true
    await saveVocabulary({ words: ['Conduit', 'Offline'], corrections: [] }, 's', oldHost.http as never)
    expect(readVocabulary('s').words).toEqual(['Conduit', 'Offline'])

    const newHost = new FakeHermes('b'.repeat(32), true, ['Other'])
    expect(await syncVocabulary('s', newHost.http as never)).toBe(true)
    expect(newHost.calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
    expect(readVocabulary('s')).toEqual({ words: ['Other'], corrections: [] })
    const quarantined = quarantinedVocabularies()
    expect(quarantined).toHaveLength(1)
    expect(quarantined[0]).toMatchObject({ host: 's', hermes_id: HOST_ID, vocabulary: { words: ['Conduit', 'Offline'], corrections: [] } })
    expect(localStorage.getItem(QUARANTINE_KEY)).toContain('Offline')
  })

  it('quarantines legacy pending without an identity instead of guessing at an upgraded host', async () => {
    localStorage.setItem('conduit.dictation.vocabulary@old', JSON.stringify({ words: ['Old', 'Pending'], corrections: [] }))
    localStorage.setItem('conduit.dictation.vocabularyPending', JSON.stringify(['old']))
    localStorage.setItem('conduit.dictation.vocabularyMerged', JSON.stringify(['old']))
    localStorage.setItem('conduit.dictation.vocabularyShared', JSON.stringify(['old']))
    // This computer's own list must not leak into the upgraded (possibly repointed) Hermes either.
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Device'], corrections: [] }))
    const host = new FakeHermes(HOST_ID, true, ['Remote'])
    expect(await syncVocabulary('old', host.http as never)).toBe(true)
    expect(host.calls.filter(call => call.method === 'POST' || call.method === 'PUT')).toEqual([])
    expect(readVocabulary('old')).toEqual({ words: ['Remote'], corrections: [] })
    expect(quarantinedVocabularies()[0]).toMatchObject({ host: 'old', legacy: true, vocabulary: { words: ['Old', 'Pending'], corrections: [] } })
  })

  it('keeps legacy servers compatible with fresh GET/rebase before PUT and no identity guessing', async () => {
    const legacy = new FakeHermes(undefined, false, ['Conduit'])
    await syncVocabulary('legacy', legacy.http as never)
    expect(legacy.calls.filter(call => call.method === 'PUT')).toEqual([])

    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    let releaseReady = false
    const slowGet = async (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && releaseReady) await held
      return legacy.http(method, path, body)
    }
    await saveVocabulary({ words: ['Conduit', 'Local'], corrections: [] }, 'legacy', slowGet as never)
    releaseReady = true
    // Another device added Phone while this save is rebasing on a fresh read.
    legacy.words = ['Conduit', 'Local', 'Phone']
    const saving = saveVocabulary({ words: ['Conduit', 'Local', 'Local2'], corrections: [] }, 'legacy', slowGet as never)
    release()
    await saving
    expect(legacy.words).toEqual(['Conduit', 'Local', 'Phone', 'Local2'])
    expect(readVocabulary('legacy').words).toEqual(['Conduit', 'Local', 'Phone', 'Local2'])

    // Learning a lone correction still uses the old per-item learn route.
    const before = legacy.calls.length
    await learnCorrection(pair('milan', 'Milim'), 'legacy', legacy.http as never)
    expect(legacy.calls.slice(before).at(-1)?.path).toBe(LEARN_PATH)
    expect(legacy.words).toEqual(['Conduit', 'Local', 'Phone', 'Local2'])
  })

  it('keeps another device’s change when Settings saves a list this computer has not re-read', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('h', hermes.http as never)
    // Phone added Phone; this computer's Settings list still only knows Conduit, then adds New.
    hermes.words = ['Conduit', 'Phone']
    await saveVocabulary({ words: ['Conduit', 'New'], corrections: [] }, 'h', hermes.http as never)
    expect(hermes.words).toEqual(['Conduit', 'Phone', 'New'])
    expect(readVocabulary('h').words).toEqual(['Conduit', 'Phone', 'New'])

    const legacy = new FakeHermes(undefined, false, ['Conduit'])
    await syncVocabulary('old', legacy.http as never)
    legacy.words = ['Conduit', 'Phone']
    await saveVocabulary({ words: ['Conduit', 'New'], corrections: [] }, 'old', legacy.http as never)
    expect(legacy.words).toEqual(['Conduit', 'Phone', 'New'])
    expect(readVocabulary('old').words).toEqual(['Conduit', 'Phone', 'New'])
  })

  it('merges the device’s initial list into only one of two first connects started together', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Device'], corrections: [] }))
    const a = new FakeHermes('a'.repeat(32), true, ['Alpha'])
    const b = new FakeHermes('b'.repeat(32), true, ['Beta'])
    expect(await Promise.all([syncVocabulary('a', a.http as never), syncVocabulary('b', b.http as never)])).toEqual([true, true])
    const merged = [a, b].filter(host => host.calls.some(call => call.method === 'POST' && call.path === EDITS_PATH))
    expect(merged).toHaveLength(1)
    const lists = [readVocabulary('a').words, readVocabulary('b').words]
    expect(lists.filter(words => words.includes('Device'))).toHaveLength(1)
  })

  it('keeps route-gone edits and pending host deltas for the new route when it returns', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('gone', hermes.http as never)
    hermes.down = true
    await saveVocabulary({ words: ['Conduit', 'Queued'], corrections: [] }, 'gone', hermes.http as never)
    hermes.missing = true
    expect(await syncVocabulary('gone', hermes.http as never)).toBe(false)
    expect(isShared('gone')).toBe(false)
    await saveVocabulary({ words: ['Meanwhile'], corrections: [] }, 'gone', hermes.http as never)
    hermes.missing = false
    hermes.down = false
    hermes.words = ['Conduit', 'Phone']
    expect(await syncVocabulary('gone', hermes.http as never)).toBe(true)
    expect(hermes.words).toEqual(['Conduit', 'Phone', 'Meanwhile', 'Queued'])
    expect(readVocabulary('gone').words).toEqual(['Conduit', 'Phone', 'Meanwhile', 'Queued'])
  })

  it('keeps a correction rewritten during the first connect over the host’s collision', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({
      words: [],
      corrections: [pair('milan', 'Milim')]
    }))
    const hermes = new FakeHermes(HOST_ID, true, [], [pair('Milan', 'Milim')])
    let rewrite: Promise<unknown> | null = null
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    const slowGet = async (method: string, path: string, body?: unknown) => {
      if (method === 'GET' && !rewrite) {
        // The person corrects the wording while the initial connect is still reading.
        rewrite = saveVocabulary({ words: [], corrections: [pair('milan', 'Milam')] }, 'fresh', hermes.http as never)
        await held
      }
      return hermes.http(method, path, body)
    }
    const reading = syncVocabulary('fresh', slowGet as never)
    release()
    expect(await reading).toBe(true)
    await rewrite
    expect(readVocabulary('fresh').corrections).toEqual([pair('milan', 'Milam')])
    expect(hermes.corrections).toEqual([pair('milan', 'Milam')])
  })

  it('marks a read shared after repeated edits during its send, keeping the remaining edits pending', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Base'])
    await syncVocabulary('rounds', hermes.http as never)
    hermes.down = true
    await saveVocabulary({ words: ['Base', 'W0'], corrections: [] }, 'rounds', hermes.http as never)
    hermes.down = false
    let writes = 0
    let pendingEdit: Promise<unknown> | null = null
    const busy = async (method: string, path: string, body?: unknown) => {
      if (method === 'POST' && path === EDITS_PATH && writes < 4) {
        writes += 1
        pendingEdit = saveVocabulary({ words: ['Base', `W${writes}`], corrections: [] }, 'rounds', hermes.http as never)
      }
      return hermes.http(method, path, body)
    }
    expect(await syncVocabulary('rounds', busy as never)).toBe(true)
    // Three send rounds ran and the read still counted as shared; the fourth edit is still pending.
    expect(isShared('rounds')).toBe(true)
    expect(hermes.words).toEqual(['Base', 'W2'])
    await pendingEdit
    expect(hermes.words).toEqual(['Base', 'W3'])
    // Whatever the three rounds left unsent is still pending and goes out on the next read.
    expect(await syncVocabulary('rounds', hermes.http as never)).toBe(true)
    expect(hermes.words.at(-1)).toBe('W3')
  })

  it('never sends identified pending edits to a legacy host that cannot verify its identity', async () => {
    const host = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('v', host.http as never)
    host.down = true
    await saveVocabulary({ words: ['Conduit', 'Pending'], corrections: [] }, 'v', host.http as never)
    host.down = false
    // Downgraded / repointed at an old plugin without hermes_id or edits support.
    const legacy = new FakeHermes(undefined, false, ['Other'])
    expect(await syncVocabulary('v', legacy.http as never)).toBe(true)
    expect(legacy.calls.filter(call => call.method === 'PUT' || call.method === 'POST')).toEqual([])
    expect(readVocabulary('v').words).toEqual(['Other'])
    expect(quarantinedVocabularies().some(entry => entry.vocabulary.words.includes('Pending'))).toBe(true)
  })

  it('can save on a legacy host with an unreadable local baseline', async () => {
    const host = new FakeHermes(undefined, false, ['Remote'])
    await syncVocabulary('damaged', host.http as never)
    localStorage.setItem('conduit.dictation.vocabularyBase@damaged', '{bad')
    await saveVocabulary({ words: ['Remote', 'Local'], corrections: [] }, 'damaged', host.http as never)
    expect(host.words).toEqual(['Remote', 'Local'])
  })

  it('drops a hosted word that Settings removes on a legacy host with an unreadable local baseline', async () => {
    const host = new FakeHermes(undefined, false, ['Remote', 'Other'])
    await syncVocabulary('removed', host.http as never)
    localStorage.setItem('conduit.dictation.vocabularyBase@removed', '{bad')
    await saveVocabulary({ words: ['Remote'], corrections: [] }, 'removed', host.http as never)
    expect(host.words).toEqual(['Remote'])
    expect(readVocabulary('removed').words).toEqual(['Remote'])
  })

  it('learns a correction on a legacy host with an unreadable baseline without replaying stale local entries over remote edits', async () => {
    const host = new FakeHermes(undefined, false, ['Conduit', 'Keep'], [pair('here', 'Hear'), pair('milan', 'Milim')])
    await syncVocabulary('learning', host.http as never)
    // Another device deleted Keep, rewrote Milan and added Phone while this computer's baseline is unreadable.
    host.words = ['Conduit', 'Phone']
    host.corrections = [pair('here', 'Hear'), pair('milan', 'Milan K')]
    localStorage.setItem('conduit.dictation.vocabularyBase@learning', '{bad')
    await learnCorrection(pair('new', 'New'), 'learning', host.http as never)
    expect(host.words).toEqual(['Conduit', 'Phone'])
    expect(host.corrections).toEqual([pair('here', 'Hear'), pair('milan', 'Milan K'), pair('new', 'New')])
    expect(readVocabulary('learning')).toEqual({
      words: ['Conduit', 'Phone'],
      corrections: [pair('here', 'Hear'), pair('milan', 'Milan K'), pair('new', 'New')]
    })
  })

  it('keeps all corrections accepted in one legacy Remember action', async () => {
    const host = new FakeHermes(undefined, false, [])
    await syncVocabulary('multi', host.http as never)
    const pairs = [pair('one', 'A'), pair('two', 'B')]
    await Promise.all(pairs.map(item => learnCorrection(item, 'multi', host.http as never)))
    expect(host.corrections).toEqual(pairs)
    expect(readVocabulary('multi').corrections).toEqual(pairs)
  })

  it('makes room for this computer’s word when importing into a full legacy list', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Extra'], corrections: [] }))
    const host = new FakeHermes(undefined, false, Array.from({ length: MAX_WORDS }, (_, i) => `word${i}`))
    await syncVocabulary('legacy-full', host.http as never)
    expect(host.words).toContain('Extra')
    expect(host.words).not.toContain('word0')
    expect(readVocabulary('legacy-full').words).toEqual(host.words)
  })

  it('preserves an undo when the host applied the delete but the reply was lost', async () => {
    const host = new FakeHermes(HOST_ID, true, ['Restore'])
    await syncVocabulary('undo', host.http as never)
    const lost = async (method: string, path: string, body?: unknown) => {
      await host.http(method, path, body)
      throw new Error('lost reply')
    }
    await saveVocabulary({ words: [], corrections: [] }, 'undo', lost as never)
    expect(host.words).toEqual([])
    await saveVocabulary({ words: ['Restore'], corrections: [] }, 'undo', host.http as never)
    await syncVocabulary('undo', host.http as never)
    expect(host.words).toEqual(['Restore'])
  })

  it('retains the original pending copy when quarantine storage is full', async () => {
    const a = new FakeHermes(HOST_ID, true, ['Old'])
    await syncVocabulary('quota', a.http as never)
    a.failNext = { method: 'POST', path: EDITS_PATH, code: 503 }
    await saveVocabulary({ words: ['Old', 'Pending'], corrections: [] }, 'quota', a.http as never)
    const b = new FakeHermes('b'.repeat(32), true, ['Other'])
    const write = localStorage.setItem
    localStorage.setItem = (key, value) => {
      if (key === 'conduit.dictation.vocabularyQuarantine') throw new Error('quota')
      write(key, value)
    }
    expect(await syncVocabulary('quota', b.http as never)).toBe(false)
    localStorage.setItem = write
    await syncVocabulary('quota', a.http as never)
    expect(a.words).toEqual(['Old', 'Pending'])
    expect(b.calls.map(c => c.method)).toEqual(['GET'])
  })

  it('keeps pending edits retryable after 400/409/503 rejections', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('r', hermes.http as never)
    hermes.failNext = { method: 'POST', path: EDITS_PATH, code: 409 }
    await saveVocabulary({ words: ['Conduit', 'Retry'], corrections: [] }, 'r', hermes.http as never)
    expect(hermes.words).toEqual(['Conduit'])
    expect(readVocabulary('r').words).toEqual(['Conduit', 'Retry'])

    hermes.failNext = { method: 'POST', path: EDITS_PATH, code: 400 }
    await saveVocabulary({ words: ['Conduit', 'Retry', 'Again'], corrections: [] }, 'r', hermes.http as never)
    expect(readVocabulary('r').words).toEqual(['Conduit', 'Retry', 'Again'])

    hermes.failNext = { method: 'POST', path: EDITS_PATH, code: 503 }
    expect(await syncVocabulary('r', hermes.http as never)).toBe(true)
    expect(readVocabulary('r').words).toEqual(['Conduit', 'Retry', 'Again'])

    expect(await syncVocabulary('r', hermes.http as never)).toBe(true)
    expect(hermes.words).toEqual(['Conduit', 'Retry', 'Again'])
    expect(readVocabulary('r').words).toEqual(['Conduit', 'Retry', 'Again'])
    // Replaying the accepted edit is idempotent and now leaves nothing pending.
    const before = hermes.calls.length
    await syncVocabulary('r', hermes.http as never)
    expect(hermes.calls.slice(before).filter(call => call.method === 'POST')).toEqual([])
  })

  it('refuses to send excess additions that would evict unrelated host entries and keeps them pending', async () => {
    const words = Array.from({ length: MAX_WORDS }, (_, i) => `word${i}`)
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Extra'], corrections: [] }))
    const hermes = new FakeHermes(HOST_ID, true, words)
    expect(await syncVocabulary('full', hermes.http as never)).toBe(true)
    const first = hermes.calls.find(call => call.method === 'POST' && call.path === EDITS_PATH)
    expect(first!.body).toMatchObject({ add_words: ['Extra'], remove_words: [] })
    expect(hermes.words).toHaveLength(MAX_WORDS)
    expect(hermes.words).not.toContain('Extra')
    expect(hermes.words).toContain('word0')
    // Still pending: the next read tries again rather than silently dropping it or evicting word0.
    const before = hermes.calls.length
    await syncVocabulary('full', hermes.http as never)
    const retry = hermes.calls.slice(before).find(call => call.method === 'POST' && call.path === EDITS_PATH)
    expect(retry!.body).toMatchObject({ add_words: ['Extra'], remove_words: [] })
  })

  it('uses POST edits with the host identity when learning a correction and keeps 60-char limits', async () => {
    const hermes = new FakeHermes(HOST_ID, true, ['Conduit'])
    await syncVocabulary('l', hermes.http as never)
    await learnCorrection(pair('milan', 'Milim'), 'l', hermes.http as never)
    const edit = hermes.calls.filter(call => call.method === 'POST' && call.path === EDITS_PATH).at(-1)
    expect(edit!.body).toEqual({
      hermes_id: HOST_ID,
      add_words: [],
      remove_words: [],
      set_corrections: [pair('milan', 'Milim')],
      remove_corrections: []
    })
    expect(hermes.corrections).toEqual([pair('milan', 'Milim')])
    expect(cleanText('x'.repeat(100))).toHaveLength(MAX_LENGTH)
    expect(MAX_LENGTH).toBe(60)
  })

  it('serializes writes in order without an older reply replacing a newer edit', async () => {
    const hermes = new FakeHermes(HOST_ID, true, [])
    await syncVocabulary('order', hermes.http as never)
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    let heldOnce = false
    const slow = async (method: string, path: string, body?: unknown) => {
      if (method === 'POST' && !heldOnce) {
        heldOnce = true
        await held
      }
      return hermes.http(method, path, body)
    }
    const first = saveVocabulary({ words: ['A'], corrections: [] }, 'order', slow as never)
    const second = saveVocabulary({ words: ['A', 'B'], corrections: [] }, 'order', slow as never)
    release()
    await Promise.all([first, second])
    expect(hermes.words).toEqual(['A', 'B'])
    expect(readVocabulary('order').words).toEqual(['A', 'B'])
  })

  it('reads state through the new route when only a legacy shared marker was stored', async () => {
    localStorage.setItem('conduit.dictation.vocabularyShared', JSON.stringify(['x']))
    const hermes = new FakeHermes(HOST_ID, true, ['X'])
    expect(isShared('x')).toBe(true)
    expect(await syncVocabulary('x', hermes.http as never)).toBe(true)
    expect(readVocabulary('x').words).toEqual(['X'])
  })
})
