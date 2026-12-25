import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LEARN_PATH,
  VOCABULARY_PATH,
  applyCorrections,
  cleanCorrections,
  correctionCandidates,
  forgetDictated,
  isShared,
  learnCorrection,
  mergedVocabulary,
  noteDictated,
  parseVocabulary,
  readVocabulary,
  saveVocabulary,
  syncVocabulary,
  syncVocabularyOnce,
  takeCorrections,
  tokens,
  vocabularyHints,
  vocabularyNote,
  type DictationCorrection
} from '../src/renderer/src/state/dictationVocabulary'
import { briefing } from '../src/renderer/src/state/gptLive'

const pair = (heard: string, written: string): DictationCorrection => ({ heard, written })

// Issue 4858, after the phone's DictationVocabularyTests: the same cases, so both apps fix and learn alike.
describe('dictation words and corrections (issue 4858)', () => {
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

  it('replaces whole words ignoring case', () => {
    const corrections = [pair('zt one one one three a', 'ZD-111-3A'), pair('milan', 'Milim'), pair('con', 'Conduit')]
    expect(applyCorrections('Order zt one one one three a for Milan.', corrections)).toBe('Order ZD-111-3A for Milim.')
    expect(applyCorrections('The content is fine', corrections)).toBe('The content is fine')
    expect(applyCorrections('con, then con', corrections)).toBe('Conduit, then Conduit')
    expect(applyCorrections('', corrections)).toBe('')
  })

  it('takes the longest match first', () => {
    const corrections = [pair('hermes', 'Hermes'), pair('hermes agent', 'Hermes Agent')]
    expect(applyCorrections('ask hermes agent and hermes', corrections)).toBe('ask Hermes Agent and Hermes')
  })

  it('matches inside scripts written without spaces', () => {
    expect(applyCorrections('我在用康杜特写代码', [pair('康杜特', 'Conduit')])).toBe('我在用Conduit写代码')
  })

  it('keeps the newest correction for the same heard words', () => {
    expect(cleanCorrections([pair(' milan ', 'Milan'), pair('Milan', 'Milim'), pair('x', 'x'), pair('', 'y'), pair('MILAN', 'Milim 2')])).toEqual([
      pair('MILAN', 'Milim 2')
    ])
    const many = Array.from({ length: 150 }, (_, i) => pair(`heard ${i}`, `written ${i}`))
    const kept = cleanCorrections(many)
    expect(kept).toHaveLength(100)
    expect(kept.at(-1)).toEqual(pair('heard 149', 'written 149'))
  })

  it('tells live calls the words and corrections, the phone’s note word for word', () => {
    expect(vocabularyHints({ words: ['Conduit', 'Milim'], corrections: [pair('milan', 'Milim'), pair('zt', 'ZD-111')] })).toEqual(['Conduit', 'Milim', 'ZD-111'])
    expect(vocabularyNote({ words: [], corrections: [] })).toBe('')
    const note = vocabularyNote({ words: ['Conduit'], corrections: [pair('milan', 'Milim')] })
    expect(note).toContain('"Conduit", "Milim"')
    expect(note).toContain('"milan" means "Milim"')
    const long = vocabularyNote({ words: Array.from({ length: 100 }, (_, i) => `Word number ${i}`), corrections: [] }, 300)
    expect([...long]).toHaveLength(300)
    expect(long.endsWith('…')).toBe(true)
  })

  it('puts the note before the call’s language rule', () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Conduit'], corrections: [] }))
    const text = briefing('en')
    expect(text.indexOf("The user's own words")).toBeGreaterThan(0)
    expect(text.indexOf("The user's own words")).toBeLessThan(text.indexOf('\nLanguage:'))
  })

  it('reads the host’s list and merges this computer’s', () => {
    const host = parseVocabulary({ vocabulary: { words: ['Conduit', 'conduit', 3], corrections: [{ heard: 'milan', written: 'Milim' }, { heard: 'bad' }] } })
    expect(host).toEqual({ words: ['Conduit'], corrections: [pair('milan', 'Milim')] })
    expect(parseVocabulary({ ok: true })).toBeNull()
    expect(
      mergedVocabulary({ words: ['Conduit'], corrections: [pair('milan', 'Milim')] }, { words: ['conduit', 'Hermes'], corrections: [pair('Milan', 'Milan Kundera'), pair('zt', 'ZD')] })
    ).toEqual({ words: ['Conduit', 'Hermes'], corrections: [pair('milan', 'Milim'), pair('zt', 'ZD')] })
  })

  it('merges into full lists without losing what only this computer had', () => {
    const words = Array.from({ length: 100 }, (_, i) => `word${i}`)
    const corrections = Array.from({ length: 100 }, (_, i) => pair(`heard${i}`, `written${i}`))
    const merged = mergedVocabulary({ words, corrections }, { words: ['word5', 'Offline'], corrections: [pair('heard5', 'other'), pair('zt', 'ZD')] })
    expect(merged.words).toHaveLength(100)
    expect(merged.words.at(-1)).toBe('Offline')
    expect(merged.words).not.toContain('word0')
    expect(merged.corrections).toHaveLength(100)
    expect(merged.corrections.at(-1)).toEqual(pair('zt', 'ZD'))
    expect(merged.corrections).toContainEqual(pair('heard5', 'written5'))
  })

  it('finds the words typed over a dictation', () => {
    expect(correctionCandidates('Please order zt one one one three a for Milan today', 'Please order ZD-111-3A for Milim today.', [])).toEqual([
      pair('zt one one one three a', 'ZD-111-3A'),
      pair('Milan', 'Milim')
    ])
    expect(correctionCandidates('我在用康杜特写代码', '我在用Conduit写代码', [])).toEqual([pair('康杜特', 'Conduit')])
  })

  it('offers only short replacements', () => {
    expect(correctionCandidates('send it to Milan tomorrow', 'send it to Milim tomorrow', [])).toEqual([pair('Milan', 'Milim')])
    expect(correctionCandidates('send it to Milan', 'send it to Milan, then call me back', [])).toEqual([])
    expect(correctionCandidates('the weather is nice', 'The weather is nice.', [])).toEqual([])
    expect(correctionCandidates('send it to Milan', 'send it to Milim', [pair('Milan', 'Milim')])).toEqual([])
    expect(correctionCandidates('one two three four five six seven eight', 'completely different words written over the whole thing instead', [])).toEqual([])
    expect(correctionCandidates('a b c d e f g h', 'x b y d z f w h', [])).toEqual([])
    // A short message rewritten is another message too.
    expect(correctionCandidates('hello there', 'hi friend', [])).toEqual([])
  })

  it('keeps joiners inside words', () => {
    expect(tokens("Order ZD-111-3A, it's v1.2 - ok.").map(each => each.text)).toEqual(['Order', 'ZD-111-3A', "it's", 'v1.2', 'ok'])
  })

  it('reads a draft’s dictation against its sent message once', () => {
    noteDictated('chat', 'send it to Milan')
    expect(takeCorrections('chat', 'send it to Milim')).toEqual([pair('Milan', 'Milim')])
    expect(takeCorrections('chat', 'send it to Milim')).toEqual([])
    noteDictated('chat', 'hello there')
    forgetDictated('chat')
    expect(takeCorrections('chat', 'good morning')).toEqual([])
  })

  it('keeps the list on a Hermes that keeps one, merging this computer’s the first time', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Hermes'], corrections: [] }))
    const calls: [string, string, unknown][] = []
    let kept = { words: ['Conduit'], corrections: [] as DictationCorrection[] }
    const http = (async (method: string, path: string, body?: unknown) => {
      calls.push([method, path, body])
      if (method === 'PUT') kept = body as typeof kept
      if (method === 'POST') kept = { ...kept, corrections: [...kept.corrections, body as DictationCorrection] }
      return { ok: true, vocabulary: kept }
    }) as never
    expect(await syncVocabulary('h', http)).toBe(true)
    expect(calls.map(c => c[0])).toEqual(['GET', 'PUT'])
    expect(readVocabulary('h').words).toEqual(['Conduit', 'Hermes'])
    expect(isShared('h')).toBe(true)
    // Merged once: the next read takes the host's list as it is.
    kept = { words: ['Conduit'], corrections: [] }
    await syncVocabulary('h', http)
    expect(readVocabulary('h').words).toEqual(['Conduit'])
    await learnCorrection(pair('milan', 'Milim'), 'h', http)
    expect(calls.at(-1)?.[1]).toBe(LEARN_PATH)
    expect(readVocabulary('h').corrections).toEqual([pair('milan', 'Milim')])
    await saveVocabulary({ words: ['Conduit', 'Zed'], corrections: [] }, 'h', http)
    expect(calls.at(-1)?.slice(0, 2)).toEqual(['PUT', VOCABULARY_PATH])
    expect(readVocabulary('h')).toEqual({ words: ['Conduit', 'Zed'], corrections: [] })
    // This computer's own list stays its own.
    expect(readVocabulary(null).words).toEqual(['Hermes'])
  })

  it('reads the whole draft as dictation left it, typed words before it included', () => {
    noteDictated('chat', 'Please contact Milan')
    expect(takeCorrections('chat', 'Please contact Milim')).toEqual([pair('Milan', 'Milim')])
  })

  it('sends writes in order, an older reply never replacing a newer edit', async () => {
    const http = (async (method: string, _path: string, body?: unknown) => {
      if (method === 'GET') return { vocabulary: { words: [], corrections: [] } }
      // The first write answers last.
      const words = (body as { words: string[] }).words
      await new Promise(resolve => setTimeout(resolve, words.length === 1 ? 20 : 0))
      return { vocabulary: body }
    }) as never
    await syncVocabulary('order', http)
    const first = saveVocabulary({ words: ['A'], corrections: [] }, 'order', http)
    const second = saveVocabulary({ words: ['A', 'B'], corrections: [] }, 'order', http)
    await Promise.all([first, second])
    expect(readVocabulary('order').words).toEqual(['A', 'B'])
  })

  it('never merges one Hermes’ list into another’s', async () => {
    const lists: Record<string, { words: string[]; corrections: DictationCorrection[] }> = {
      a: { words: ['Alpha'], corrections: [] },
      b: { words: ['Beta'], corrections: [] }
    }
    const httpFor = (host: string) =>
      (async (method: string, _path: string, body?: unknown) => {
        if (method === 'PUT') lists[host] = body as never
        return { vocabulary: lists[host] }
      }) as never
    expect(await syncVocabulary('a', httpFor('a'))).toBe(true)
    await saveVocabulary({ words: ['Alpha', 'Apple'], corrections: [] }, 'a', httpFor('a'))
    expect(await syncVocabulary('b', httpFor('b'))).toBe(true)
    expect(lists.b!.words).toEqual(['Beta'])
    expect(readVocabulary('b').words).toEqual(['Beta'])
    expect(readVocabulary('a').words).toEqual(['Alpha', 'Apple'])
    // A Hermes without the route uses this computer's own list, not A's.
    const missing = (async () => {
      throw Object.assign(new Error('Not found'), { code: 404 })
    }) as never
    expect(await syncVocabulary('old', missing)).toBe(false)
    expect(readVocabulary('old').words).toEqual([])
  })

  it('merges a change its Hermes didn’t take on the next read', async () => {
    let list = { words: ['Conduit'], corrections: [] as DictationCorrection[] }
    let down = false
    const http = (async (method: string, _path: string, body?: unknown) => {
      if (down) throw Object.assign(new Error('unreachable'), { code: 503 })
      if (method === 'PUT') list = body as never
      return { vocabulary: list }
    }) as never
    await syncVocabulary('p', http)
    down = true
    await saveVocabulary({ words: ['Conduit', 'Offline'], corrections: [] }, 'p', http)
    expect(readVocabulary('p').words).toEqual(['Conduit', 'Offline'])
    down = false
    list = { words: ['Conduit', 'Phone'], corrections: [] }
    expect(await syncVocabulary('p', http)).toBe(true)
    expect(list.words).toEqual(['Conduit', 'Phone', 'Offline'])
  })

  it('merges what waited here when the route comes back after going away', async () => {
    let list = { words: ['Conduit'], corrections: [] as DictationCorrection[] }
    let answer: 'ok' | 'down' | 'gone' = 'ok'
    const http = (async (method: string, _path: string, body?: unknown) => {
      if (answer === 'down') throw Object.assign(new Error('unreachable'), { code: 503 })
      if (answer === 'gone') throw Object.assign(new Error('Not found'), { code: 404 })
      if (method === 'PUT') list = body as never
      return { vocabulary: list }
    }) as never
    await syncVocabulary('r', http)
    answer = 'down'
    await saveVocabulary({ words: ['Conduit', 'Offline'], corrections: [] }, 'r', http)
    // An older plugin for a while: edits go to this computer's own list.
    answer = 'gone'
    expect(await syncVocabulary('r', http)).toBe(false)
    await saveVocabulary({ words: ['Meanwhile'], corrections: [] }, 'r', http)
    expect(readVocabulary(null).words).toEqual(['Meanwhile'])
    answer = 'ok'
    expect(await syncVocabulary('r', http)).toBe(true)
    expect(list.words).toEqual(['Conduit', 'Meanwhile', 'Offline'])
    expect(readVocabulary('r').words).toEqual(['Conduit', 'Meanwhile', 'Offline'])
  })

  it('keeps a read’s answer when only another Hermes’ list was edited meanwhile', async () => {
    const lists: Record<string, { words: string[]; corrections: DictationCorrection[] }> = {
      a: { words: ['Alpha'], corrections: [] },
      b: { words: ['Beta'], corrections: [] }
    }
    let release = () => {}
    const held = new Promise<void>(resolve => (release = resolve))
    const httpFor = (host: string, hold = false) =>
      (async (method: string, _path: string, body?: unknown) => {
        if (method === 'PUT') lists[host] = body as never
        if (hold && method === 'GET') await held
        return { vocabulary: lists[host] }
      }) as never
    await syncVocabulary('a', httpFor('a'))
    await syncVocabulary('b', httpFor('b'))
    lists.b = { words: ['Beta', 'Phone'], corrections: [] }
    const reading = syncVocabulary('b', httpFor('b', true))
    await saveVocabulary({ words: ['Alpha', 'Apple'], corrections: [] }, 'a', httpFor('a'))
    release()
    expect(await reading).toBe(true)
    expect(readVocabulary('b').words).toEqual(['Beta', 'Phone'])
  })

  it('keeps a change its Hermes didn’t take through a correction it did', async () => {
    let list = { words: ['Conduit'], corrections: [] as DictationCorrection[] }
    let failing = false
    const http = (async (method: string, _path: string, body?: unknown) => {
      if (failing) throw Object.assign(new Error('unreachable'), { code: 503 })
      if (method === 'PUT') list = body as never
      if (method === 'POST') list = { ...list, corrections: [...list.corrections, body as DictationCorrection] }
      return { vocabulary: list }
    }) as never
    await syncVocabulary('k', http)
    failing = true
    await saveVocabulary({ words: ['Conduit', 'Offline'], corrections: [] }, 'k', http)
    failing = false
    await learnCorrection(pair('milan', 'Milim'), 'k', http)
    expect(readVocabulary('k').words).toEqual(['Conduit', 'Offline'])
    expect(await syncVocabulary('k', http)).toBe(true)
    expect(list.words).toEqual(['Conduit', 'Offline'])
  })

  it('shares a list it read when its merge isn’t taken, sending it next time', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Offline'], corrections: [] }))
    let list = { words: ['Alpha'], corrections: [] as DictationCorrection[] }
    let failPut = true
    const http = (async (method: string, _path: string, body?: unknown) => {
      if (method === 'PUT') {
        if (failPut) throw Object.assign(new Error('unreachable'), { code: 503 })
        list = body as never
      }
      return { vocabulary: list }
    }) as never
    expect(await syncVocabulary('m', http)).toBe(true)
    expect(isShared('m')).toBe(true)
    expect(readVocabulary('m').words).toEqual(['Alpha', 'Offline'])
    expect(list.words).toEqual(['Alpha'])
    failPut = false
    expect(await syncVocabulary('m', http)).toBe(true)
    expect(list.words).toEqual(['Alpha', 'Offline'])
  })

  it('keeps an edit made while a merge that fails is on its way', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: ['Offline'], corrections: [] }))
    const list = { words: ['Alpha'], corrections: [] as DictationCorrection[] }
    let edit: Promise<unknown> | null = null
    const http = (async (method: string) => {
      if (method === 'PUT') {
        edit ??= saveVocabulary({ words: ['Offline', 'Meanwhile'], corrections: [] }, 'w', http)
        throw Object.assign(new Error('unreachable'), { code: 503 })
      }
      return { vocabulary: list }
    }) as never
    expect(await syncVocabulary('w', http)).toBe(true)
    await edit
    expect(readVocabulary('w').words).toEqual(['Alpha', 'Offline', 'Meanwhile'])
  })

  it('keeps a correction rewritten while a merge that fails is on its way', async () => {
    localStorage.setItem('conduit.dictation.vocabulary', JSON.stringify({ words: [], corrections: [pair('zee', 'Zed A')] }))
    const list = { words: ['Alpha'], corrections: [] as DictationCorrection[] }
    let edit: Promise<unknown> | null = null
    const http = (async (method: string) => {
      if (method === 'PUT') {
        edit ??= saveVocabulary({ words: [], corrections: [pair('zee', 'Zed B')] }, 'z', http)
        throw Object.assign(new Error('unreachable'), { code: 503 })
      }
      return { vocabulary: list }
    }) as never
    expect(await syncVocabulary('z', http)).toBe(true)
    await edit
    expect(readVocabulary('z').corrections).toEqual([pair('zee', 'Zed B')])
  })

  it('asks a Hermes without the route once a session', async () => {
    let asked = 0
    const http = (async () => {
      asked++
      throw Object.assign(new Error('Not found'), { code: 404 })
    }) as never
    expect(await syncVocabularyOnce('once', http)).toBe(false)
    expect(await syncVocabularyOnce('once', http)).toBe(false)
    expect(asked).toBe(1)
  })

  it('stays shared through a failed read', async () => {
    await syncVocabulary('h', (async () => ({ vocabulary: { words: ['Conduit'], corrections: [] } })) as never)
    const failing = (async () => {
      throw Object.assign(new Error('timed out'), { code: 503 })
    }) as never
    expect(await syncVocabulary('h', failing)).toBe(false)
    expect(isShared('h')).toBe(true)
  })

  it('keeps the list on this computer for a Hermes without the route', async () => {
    const http = (async () => {
      throw Object.assign(new Error('Not found'), { code: 404 })
    }) as never
    expect(await syncVocabulary('old', http)).toBe(false)
    expect(isShared('old')).toBe(false)
    await saveVocabulary({ words: ['Conduit'], corrections: [] }, 'old', http)
    expect(readVocabulary().words).toEqual(['Conduit'])
  })
})
