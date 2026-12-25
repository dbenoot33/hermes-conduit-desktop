/**
 * The person's dictation words and corrections, after the phone's
 * DictationVocabulary.swift (hermes-conduit: Dictation words and corrections,
 * issue 4858): names and terms they use, and what speech to text heard and
 * what they meant. One list per Hermes, kept by the plugin
 * (`/dictation/vocabulary`, capability `dictation-vocabulary`), so the phone,
 * the iPad and this app share it and Hermes' own speech to text expects the
 * words on every recording. This computer keeps a copy for when Hermes is out
 * of reach, and the whole list on a Hermes without the route.
 *
 * Corrections fix what Hermes transcribes, whatever it was for (dictation,
 * Classic voice, a live call's gap), and the lines live calls write down of
 * what the person said; live calls are told both, as the phone's are. A
 * correction is learned only from the person's own edits of a dictation,
 * with their yes.
 */
import { pinnedHttp, type DashboardHttp } from '../gateway'

export const VOCABULARY_PATH = '/api/plugins/conduit_push/dictation/vocabulary'
export const EDITS_PATH = '/api/plugins/conduit_push/dictation/vocabulary/edits'
export const LEARN_PATH = '/api/plugins/conduit_push/dictation/corrections'
export const VOCABULARY_CAPABILITY = 'dictation-vocabulary'
export const EDITS_CAPABILITY = 'dictation-vocabulary-edits'
/** Fired on this window when the list changes. */
export const VOCABULARY_EVENT = 'conduit:dictation-vocabulary'

export const MAX_WORDS = 100
export const MAX_CORRECTIONS = 100
export const MAX_LENGTH = 60

export interface DictationCorrection {
  heard: string
  written: string
}

export interface Vocabulary {
  words: string[]
  corrections: DictationCorrection[]
}

export interface VocabularyDelta {
  add_words: string[]
  remove_words: string[]
  set_corrections: DictationCorrection[]
  remove_corrections: string[]
}

export interface HostVocabularyAnswer {
  vocabulary: Vocabulary
  hermesId?: string
  edits: boolean
}

export interface QuarantinedVocabulary {
  host: string
  hermes_id?: string
  vocabulary: Vocabulary
  delta?: VocabularyDelta
  legacy?: boolean
}

/** This computer's own list: for a Hermes that doesn't keep one, and merged into the first Hermes that keeps one. */
const STORE_KEY = 'conduit.dictation.vocabulary'
/** A copy of each Hermes' list, by host, for when it's out of reach: one Hermes' list never serves or merges into another's. */
const hostKey = (host: string) => `${STORE_KEY}@${host}`
/** Hosts whose Hermes keeps the list, as last read. */
const SHARED_KEY = 'conduit.dictation.vocabularyShared'
/** The host this computer's own list has merged into: it never merges into another Hermes. */
const MERGED_KEY = 'conduit.dictation.vocabularyMerged'
/** Legacy (before per-host deltas) hosts with an unsent whole list: quarantined, never guessed. */
const PENDING_KEY = 'conduit.dictation.vocabularyPending'
/** The last list the host confirmed, per host; pending changes are the delta to the desired copy. */
const baseKey = (host: string) => `${STORE_KEY}Base@${host}`
/** The host's Hermes identity and whether it supports per-entry edits, as last read. */
const metaKey = (host: string) => `${STORE_KEY}Meta@${host}`
/** This computer's own list as it was while a host's route was missing, to rebase edits made meanwhile. */
const ownBaseKey = (host: string) => `${STORE_KEY}OwnBase@${host}`
/** Pending lists whose host identity couldn't be verified: preserved, never sent to a guessed Hermes. */
export const QUARANTINE_KEY = 'conduit.dictation.vocabularyQuarantine'

// MARK: Lists

/** One entry as kept: spaces collapsed, at most MAX_LENGTH characters. */
export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return [...value.split(/\s+/).filter(Boolean).join(' ')].slice(0, MAX_LENGTH).join('')
}

/** Words in order, empty ones dropped, a repeat (ignoring case) keeping the first spelling. */
export function cleanWords(words: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of words) {
    const word = cleanText(value)
    const key = word.toLowerCase()
    if (!word || seen.has(key)) continue
    seen.add(key)
    result.push(word)
    if (result.length === MAX_WORDS) break
  }
  return result
}

const correctionId = (pair: DictationCorrection) => pair.heard.toLowerCase()

/** One pair as kept, or null for one that changes nothing. */
export function cleanCorrection(pair: unknown): DictationCorrection | null {
  if (!pair || typeof pair !== 'object') return null
  const heard = cleanText((pair as Record<string, unknown>).heard)
  const written = cleanText((pair as Record<string, unknown>).written)
  return heard && written && heard !== written ? { heard, written } : null
}

/** Pairs in order; a later one for the same heard words (ignoring case) replaces the earlier, the newest kept past the limit. */
export function cleanCorrections(pairs: readonly unknown[]): DictationCorrection[] {
  let result: DictationCorrection[] = []
  for (const value of pairs) {
    const pair = cleanCorrection(value)
    if (!pair) continue
    result = result.filter(each => correctionId(each) !== correctionId(pair))
    result.push(pair)
  }
  return result.slice(-MAX_CORRECTIONS)
}

/** Words without the storage limit, so a rejected excess stays pending instead of evicting another entry. */
function rawWords(words: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of words) {
    const word = cleanText(value)
    const key = word.toLowerCase()
    if (!word || seen.has(key)) continue
    seen.add(key)
    result.push(word)
  }
  return result
}

/** Pairs without the storage limit; a later pair for the same heard words replaces the earlier. */
function rawCorrections(pairs: readonly unknown[]): DictationCorrection[] {
  let result: DictationCorrection[] = []
  for (const value of pairs) {
    const pair = cleanCorrection(value)
    if (!pair) continue
    result = result.filter(each => correctionId(each) !== correctionId(pair))
    result.push(pair)
  }
  return result
}

function rawVocabulary(vocabulary: Partial<Vocabulary> | null | undefined): Vocabulary {
  return {
    words: rawWords(Array.isArray(vocabulary?.words) ? vocabulary.words : []),
    corrections: rawCorrections(Array.isArray(vocabulary?.corrections) ? vocabulary.corrections : [])
  }
}

const deltaEmpty = (delta: VocabularyDelta) =>
  !delta.add_words.length && !delta.remove_words.length && !delta.set_corrections.length && !delta.remove_corrections.length

/**
 * The per-key edits turning `from` into `to`, matching words and heard phrases case-insensitively.
 * Untouched keys are left out, so they never replay over a remote delete or change. A word or
 * correction rewritten only in spelling is removed and set, and repeated local edits coalesce.
 */
export function vocabularyDelta(from: Vocabulary, to: Vocabulary): VocabularyDelta {
  const old = rawVocabulary(from)
  const next = rawVocabulary(to)
  const oldWords = new Map(old.words.map(word => [word.toLowerCase(), word]))
  const newWords = new Map(next.words.map(word => [word.toLowerCase(), word]))
  const remove_words: string[] = []
  const add_words: string[] = []
  for (const word of old.words) {
    const key = word.toLowerCase()
    const replacement = newWords.get(key)
    if (replacement === undefined || replacement !== word) remove_words.push(word)
  }
  for (const word of next.words) {
    const key = word.toLowerCase()
    const previous = oldWords.get(key)
    if (previous === undefined || previous !== word) add_words.push(word)
  }
  const oldPairs = new Map(old.corrections.map(pair => [correctionId(pair), pair]))
  const newPairs = new Map(next.corrections.map(pair => [correctionId(pair), pair]))
  const remove_corrections: string[] = []
  const set_corrections: DictationCorrection[] = []
  for (const pair of old.corrections) {
    const key = correctionId(pair)
    const replacement = newPairs.get(key)
    if (replacement === undefined) remove_corrections.push(pair.heard)
  }
  for (const pair of next.corrections) {
    const key = correctionId(pair)
    const previous = oldPairs.get(key)
    if (previous === undefined || previous.heard !== pair.heard || previous.written !== pair.written) set_corrections.push(pair)
  }
  return { add_words, remove_words, set_corrections, remove_corrections }
}

/** `vocabulary` with `delta` applied as the host applies it: removals first, then adds and sets. */
export function applyVocabularyDelta(vocabulary: Vocabulary, delta: VocabularyDelta): Vocabulary {
  const removeWords = new Set(
    delta.remove_words.map(word => cleanText(word).toLowerCase()).filter(Boolean)
  )
  const words = rawWords(vocabulary.words).filter(word => !removeWords.has(word.toLowerCase()))
  for (const raw of delta.add_words) {
    const word = cleanText(raw)
    const key = word.toLowerCase()
    if (!word) continue
    for (let i = words.length - 1; i >= 0; i--) if (words[i]!.toLowerCase() === key) words.splice(i, 1)
    words.push(word)
  }
  const removeHeard = new Set(
    delta.remove_corrections.map(heard => cleanText(heard).toLowerCase()).filter(Boolean)
  )
  let corrections = rawCorrections(vocabulary.corrections).filter(pair => !removeHeard.has(correctionId(pair)))
  for (const raw of delta.set_corrections) {
    const pair = cleanCorrection(raw)
    if (!pair) continue
    corrections = corrections.filter(each => correctionId(each) !== correctionId(pair))
    corrections.push(pair)
  }
  return rawVocabulary({ words, corrections })
}

/** The host's list with the first-merge device list: the host's spellings win collisions, only device-only entries are added. */
function initialDeviceMerge(host: Vocabulary, device: Vocabulary): Vocabulary {
  const hostList = rawVocabulary(host)
  const deviceList = rawVocabulary(device)
  const words = [...hostList.words]
  const spelled = new Set(words.map(word => word.toLowerCase()))
  for (const word of deviceList.words) {
    const key = word.toLowerCase()
    if (spelled.has(key)) continue
    spelled.add(key)
    words.push(word)
  }
  const corrections = [...hostList.corrections]
  const heard = new Set(corrections.map(correctionId))
  for (const pair of deviceList.corrections) {
    const key = correctionId(pair)
    if (heard.has(key)) continue
    heard.add(key)
    corrections.push(pair)
  }
  return rawVocabulary({ words, corrections })
}

/** Where `host`'s list is kept here: its Hermes' copy when it keeps one, else this computer's own. */
const keyFor = (host: string | null | undefined) => (host && isShared(host) ? hostKey(host) : STORE_KEY)

/** The list for `host` (this window's Hermes when not given). */
export function readVocabulary(host: string | null | undefined = shownHost): Vocabulary {
  return readKey(keyFor(host))
}

function readRawKey(key: string): Vocabulary {
  try {
    const kept = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<Vocabulary> | null
    return rawVocabulary(kept)
  } catch {
    return { words: [], corrections: [] }
  }
}

function readKey(key: string): Vocabulary {
  const kept = readRawKey(key)
  return { words: cleanWords(kept.words), corrections: cleanCorrections(kept.corrections) }
}

function writeRawKey(vocabulary: Vocabulary, key: string): Vocabulary {
  const kept = rawVocabulary(vocabulary)
  try {
    if (!kept.words.length && !kept.corrections.length) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(kept))
  } catch {
    // Kept for this session only.
  }
  return kept
}

function keepVocabulary(vocabulary: Vocabulary, key: string): Vocabulary {
  const kept = writeRawKey({ words: cleanWords(vocabulary.words), corrections: cleanCorrections(vocabulary.corrections) }, key)
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
  return kept
}

/** The host's lists from its answer, or null for an answer without them. */
export function parseVocabulary(answer: unknown): Vocabulary | null {
  const vocabulary = (answer as { vocabulary?: unknown } | null)?.vocabulary as Partial<Record<'words' | 'corrections', unknown>> | undefined
  if (!vocabulary || typeof vocabulary !== 'object') return null
  return {
    words: cleanWords(Array.isArray(vocabulary.words) ? vocabulary.words : []),
    corrections: cleanCorrections(Array.isArray(vocabulary.corrections) ? vocabulary.corrections : [])
  }
}

/** The host's lists, install identity and edit support from a GET, edits or PUT answer. */
export function parseHostAnswer(answer: unknown): HostVocabularyAnswer | null {
  const body = answer as { vocabulary?: unknown; hermes_id?: unknown; edits?: unknown } | null
  const vocabulary = parseVocabulary(answer)
  if (!vocabulary) return null
  const hermesId = typeof body?.hermes_id === 'string' && body.hermes_id.trim() ? body.hermes_id.trim() : undefined
  return {
    vocabulary,
    hermesId,
    edits: body?.edits === true && !!hermesId
  }
}

/** This computer's lists with the host's: the host's first, then what only this computer had (the host's correction winning). */
export function mergedVocabulary(host: Vocabulary, device: Vocabulary): Vocabulary {
  const hostWords = cleanWords(host.words)
  const spelled = new Set(hostWords.map(word => word.toLowerCase()))
  const deviceOnly = cleanWords(device.words).filter(word => !spelled.has(word.toLowerCase()))
  const hostHeard = new Set(host.corrections.map(correctionId))
  return {
    // At the limit the host's oldest make room, so nothing added only here is lost.
    words: cleanWords([...hostWords.slice(Math.max(0, hostWords.length + deviceOnly.length - MAX_WORDS)), ...deviceOnly]),
    // Newest last: the limit keeps the newest, this computer's among them.
    corrections: cleanCorrections([...host.corrections, ...device.corrections.filter(pair => !hostHeard.has(correctionId(pair)))])
  }
}

// MARK: Fix-ups

const UNSPACED = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{3FFFF}]/u
const WORD = /[\p{L}\p{N}]/u
const isUnspaced = (c: string) => UNSPACED.test(c)
const isWord = (c: string) => WORD.test(c)
/** A letter or digit of a script written with spaces between its words. */
const isSpaced = (c: string) => isWord(c) && !isUnspaced(c)

/**
 * `text` with every correction made: the heard words found whole (ignoring case), the longest first, each part of
 * the text changed at most once. In scripts written without spaces (Chinese, Japanese, Thai) they match anywhere;
 * others only as whole words, so "con" never changes inside "content".
 */
export function applyCorrections(text: string, corrections: readonly DictationCorrection[] = readVocabulary().corrections): string {
  if (!text || !corrections.length) return text
  const lower = text.toLowerCase()
  // Lowercasing can change a string's length (İ): matched by position only when it didn't.
  if (lower.length !== text.length) return text
  const matches: { start: number; end: number; written: string }[] = []
  for (const pair of [...corrections].sort((a, b) => b.heard.length - a.heard.length)) {
    const heard = pair.heard.toLowerCase()
    if (!heard) continue
    let from = 0
    while (from < text.length) {
      const start = lower.indexOf(heard, from)
      if (start < 0) break
      const end = start + heard.length
      from = end
      const before = text[start - 1]
      const after = text[end]
      if (before !== undefined && isSpaced(text[start]!) && isSpaced(before)) continue
      if (after !== undefined && isSpaced(text[end - 1]!) && isSpaced(after)) continue
      if (matches.some(m => m.start < end && start < m.end)) continue
      if (text.slice(start, end) === pair.written) continue
      matches.push({ start, end, written: pair.written })
    }
  }
  if (!matches.length) return text
  let result = ''
  let cursor = 0
  for (const match of matches.sort((a, b) => a.start - b.start)) {
    result += text.slice(cursor, match.start) + match.written
    cursor = match.end
  }
  return result + text.slice(cursor)
}

/** The words and each correction's written form, as the phone tells its engines. */
export function vocabularyHints(vocabulary: Vocabulary = readVocabulary()): string[] {
  return cleanWords([...vocabulary.words, ...vocabulary.corrections.map(pair => pair.written)])
}

/**
 * The live calls' note, the phone's DictationVocabulary.liveCallNote word for word: the user's own names and terms,
 * and what a transcript of them often gets wrong. Written for the model, not UI copy; "" without any.
 */
export function vocabularyNote(vocabulary: Vocabulary = readVocabulary(), limit = 1200): string {
  const listed = vocabularyHints(vocabulary)
  if (!listed.length) return ''
  let note =
    "\nThe user's own words: names and terms they use, written the way they write them. When you hear something close to one, it's that one: say it that way and write it that way in anything you pass on (a job, a request, a card): " +
    listed.map(word => `"${word}"`).join(', ') +
    '.'
  if (vocabulary.corrections.length)
    note +=
      ' What speech to text often gets wrong in their voice, as heard and as meant: ' +
      vocabulary.corrections.map(pair => `"${pair.heard}" means "${pair.written}"`).join('; ') +
      '.'
  const points = [...note]
  return points.length > limit ? points.slice(0, limit - 1).join('') + '…' : note
}

// MARK: Learning from edits

/** The longest phrase either side of a correction, in words (each Chinese or Japanese character counts as one). */
export const LEARN_MAX_WORDS = 6
/** More separate changes than this is rewriting, not correcting. */
export const LEARN_MAX_CORRECTIONS = 3

interface Token {
  text: string
  start: number
  end: number
}

/** Words, each Chinese or Japanese character on its own; punctuation and spaces left out. A word keeps the hyphens, dots and underscores inside it. */
export function tokens(text: string): Token[] {
  const chars = [...text]
  const offsets: number[] = []
  let at = 0
  for (const c of chars) {
    offsets.push(at)
    at += c.length
  }
  offsets.push(at)
  const result: Token[] = []
  let i = 0
  while (i < chars.length) {
    const c = chars[i]!
    if (isUnspaced(c)) {
      result.push({ text: c, start: offsets[i]!, end: offsets[i + 1]! })
      i += 1
    } else if (isWord(c)) {
      let end = i + 1
      while (end < chars.length) {
        const next = chars[end]!
        if (isSpaced(next)) end += 1
        else if ("-_.'’".includes(next) && end + 1 < chars.length && isSpaced(chars[end + 1]!)) end += 1
        else break
      }
      result.push({ text: text.slice(offsets[i]!, offsets[end]!), start: offsets[i]!, end: offsets[end]! })
      i = end
    } else {
      i += 1
    }
  }
  return result
}

/** "the" made "The" at the start of a sentence: learning it would capitalize every "the". */
const capitalizedOnly = (pair: DictationCorrection) =>
  pair.heard.toLowerCase() === pair.written.toLowerCase() && pair.heard.slice(1) === pair.written.slice(1)

/**
 * The corrections `sent` makes to `dictated`, at most LEARN_MAX_CORRECTIONS, none the person already keeps. Empty when
 * the message doesn't read as the dictation corrected: none of its words kept, or rewritten in more places or longer
 * stretches than a correction would be. Words only added or dropped aren't corrections.
 */
export function correctionCandidates(dictated: string, sent: string, known: readonly DictationCorrection[] = readVocabulary().corrections): DictationCorrection[] {
  const heard = tokens(dictated)
  const typed = tokens(sent)
  if (!heard.length || !typed.length || heard.length > 400 || typed.length > 800) return []
  const n = heard.length
  const m = typed.length
  const table = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      table[i]![j] = heard[i]!.text === typed[j]!.text ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  if (table[0]![0]! === 0) return []
  const hunks: { heard: [number, number]; typed: [number, number] }[] = []
  let i = 0
  let j = 0
  let hunkI = 0
  let hunkJ = 0
  const close = () => {
    if (i > hunkI || j > hunkJ) hunks.push({ heard: [hunkI, i], typed: [hunkJ, j] })
  }
  while (i < n || j < m) {
    if (i < n && j < m && heard[i]!.text === typed[j]!.text) {
      close()
      i += 1
      j += 1
      hunkI = i
      hunkJ = j
    } else if (j < m && (i === n || table[i]![j + 1]! >= table[i + 1]![j]!)) {
      j += 1
    } else {
      i += 1
    }
  }
  close()
  const replaced = hunks.filter(h => h.heard[1] > h.heard[0] && h.typed[1] > h.typed[0])
  if (!replaced.length || replaced.length > LEARN_MAX_CORRECTIONS) return []
  const found: DictationCorrection[] = []
  for (const hunk of replaced) {
    if (hunk.heard[1] - hunk.heard[0] > LEARN_MAX_WORDS || hunk.typed[1] - hunk.typed[0] > LEARN_MAX_WORDS) return []
    const pair = cleanCorrection({
      heard: dictated.slice(heard[hunk.heard[0]]!.start, heard[hunk.heard[1] - 1]!.end),
      written: sent.slice(typed[hunk.typed[0]]!.start, typed[hunk.typed[1] - 1]!.end)
    })
    if (!pair || capitalizedOnly(pair)) continue
    if (known.some(k => k.heard === pair.heard && k.written === pair.written)) continue
    if (found.some(f => correctionId(f) === correctionId(pair))) continue
    found.push(pair)
  }
  return found
}

/** Each draft (by its key) as dictation last left it, typed words around its words included, read against the sent message. */
const dictatedByDraft = new Map<string, string>()

export function noteDictated(key: string, draft: string): void {
  if (draft.trim()) dictatedByDraft.set(key, draft)
}

export function forgetDictated(key: string): void {
  dictatedByDraft.delete(key)
}

/** The corrections a message sent from `key` made to its dictation, the note then gone. */
export function takeCorrections(key: string, sent: string): DictationCorrection[] {
  const dictated = dictatedByDraft.get(key)
  dictatedByDraft.delete(key)
  return dictated ? correctionCandidates(dictated, sent) : []
}

// MARK: The Hermes keeping it

interface HostMeta {
  hermes_id?: string
  edits: boolean
}

function hostsIn(key: string): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown
    return new Set(Array.isArray(list) ? list.filter((h): h is string => typeof h === 'string') : [])
  } catch {
    return new Set()
  }
}

function setHost(key: string, host: string, on: boolean): void {
  const hosts = hostsIn(key)
  if (on) hosts.add(host)
  else hosts.delete(host)
  try {
    localStorage.setItem(key, JSON.stringify([...hosts]))
  } catch {
    // Asked again next time.
  }
}

/** Whether `host`'s Hermes kept the list when last asked. */
export const isShared = (host: string | null | undefined) => !!host && hostsIn(SHARED_KEY).has(host)

function readMeta(host: string): HostMeta {
  try {
    const raw = JSON.parse(localStorage.getItem(metaKey(host)) ?? 'null') as { hermes_id?: unknown; edits?: unknown } | null
    const hermesId = typeof raw?.hermes_id === 'string' && raw.hermes_id.trim() ? raw.hermes_id.trim() : undefined
    return { hermes_id: hermesId, edits: raw?.edits === true && !!hermesId }
  } catch {
    return { edits: false }
  }
}

function writeMeta(host: string, meta: HostMeta): void {
  try {
    if (meta.hermes_id || meta.edits) localStorage.setItem(metaKey(host), JSON.stringify({ hermes_id: meta.hermes_id, edits: meta.edits }))
    else localStorage.removeItem(metaKey(host))
  } catch {
    // Kept for this session only.
  }
}

function readBase(host: string): Vocabulary | null {
  try {
    const text = localStorage.getItem(baseKey(host))
    if (text === null) return null
    const raw = JSON.parse(text) as Partial<Vocabulary> | null
    if (!raw || typeof raw !== 'object') return null
    return rawVocabulary(raw)
  } catch {
    return null
  }
}

// Until a reply arrives either side of an attempted edit may be on the host.
// Retain touched keys even if the user undoes the edit back to the baseline.
function pendingDelta(host: string, base: Vocabulary, desired: Vocabulary): VocabularyDelta {
  const delta = vocabularyDelta(base, desired)
  let uncertain: VocabularyDelta | undefined
  try {
    uncertain = normalizeQuarantineDelta(JSON.parse(localStorage.getItem(baseKey(host)) ?? 'null')?.uncertain)
  } catch {
    return delta
  }
  if (!uncertain) return delta
  const words = new Set([...uncertain.add_words, ...uncertain.remove_words].map(w => w.toLowerCase()))
  for (const w of [...delta.add_words, ...delta.remove_words]) words.delete(w.toLowerCase())
  for (const key of words) {
    const word = desired.words.find(w => w.toLowerCase() === key)
    if (word) delta.add_words.push(word)
    else delta.remove_words.push(key)
  }
  const pairs = new Set([...uncertain.set_corrections.map(correctionId), ...uncertain.remove_corrections.map(h => h.toLowerCase())])
  for (const pair of delta.set_corrections) pairs.delete(correctionId(pair))
  for (const h of delta.remove_corrections) pairs.delete(h.toLowerCase())
  for (const key of pairs) {
    const pair = desired.corrections.find(p => correctionId(p) === key)
    if (pair) delta.set_corrections.push(pair)
    else delta.remove_corrections.push(key)
  }
  return delta
}

function writeBase(host: string, vocabulary: Vocabulary, uncertain?: VocabularyDelta): void {
  try {
    localStorage.setItem(baseKey(host), JSON.stringify({ ...rawVocabulary(vocabulary), uncertain }))
  } catch {
    // Kept for this session only.
  }
}

function readOwnBase(host: string): Vocabulary | null {
  try {
    const text = localStorage.getItem(ownBaseKey(host))
    if (text === null) return null
    const raw = JSON.parse(text) as Partial<Vocabulary> | null
    if (!raw || typeof raw !== 'object') return null
    return rawVocabulary(raw)
  } catch {
    return null
  }
}

function writeOwnBase(host: string, vocabulary: Vocabulary): void {
  try {
    localStorage.setItem(ownBaseKey(host), JSON.stringify(rawVocabulary(vocabulary)))
  } catch {
    // Asked again next time.
  }
}

function clearOwnBase(host: string): void {
  try {
    localStorage.removeItem(ownBaseKey(host))
  } catch {
    // Nothing to clear.
  }
}

function normalizeQuarantineDelta(raw: unknown): VocabularyDelta | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const body = raw as Record<string, unknown>
  return {
    add_words: rawWords(Array.isArray(body.add_words) ? body.add_words : []),
    remove_words: rawWords(Array.isArray(body.remove_words) ? body.remove_words : []),
    set_corrections: rawCorrections(Array.isArray(body.set_corrections) ? body.set_corrections : []),
    remove_corrections: rawWords(Array.isArray(body.remove_corrections) ? body.remove_corrections : [])
  }
}

/** Pending lists whose host identity couldn't be verified, preserved rather than sent to a guessed Hermes. */
export function quarantinedVocabularies(): QuarantinedVocabulary[] {
  try {
    const list = JSON.parse(localStorage.getItem(QUARANTINE_KEY) ?? '[]') as unknown
    if (!Array.isArray(list)) return []
    return list
      .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && typeof (entry as Record<string, unknown>).host === 'string')
      .map(entry => ({
        host: String(entry.host),
        hermes_id: typeof entry.hermes_id === 'string' ? entry.hermes_id : undefined,
        vocabulary: rawVocabulary(entry.vocabulary as Partial<Vocabulary> | undefined),
        delta: normalizeQuarantineDelta(entry.delta),
        legacy: entry.legacy === true
      }))
  } catch {
    return []
  }
}

function quarantinePending(host: string, meta: HostMeta, legacy: boolean, extra?: VocabularyDelta): boolean {
  let desired = readRawKey(hostKey(host))
  const base = readBase(host)
  if (extra && !deltaEmpty(extra)) desired = applyVocabularyDelta(desired, extra)
  const delta = base ? vocabularyDelta(base, desired) : undefined
  try {
    const list = JSON.parse(localStorage.getItem(QUARANTINE_KEY) ?? '[]') as unknown
    const entries = Array.isArray(list) ? [...list] : []
    entries.push({ host, hermes_id: meta.hermes_id, vocabulary: desired, delta, legacy })
    localStorage.setItem(QUARANTINE_KEY, JSON.stringify(entries))
    return true
  } catch {
    // The original host slot is still the only durable copy.
    return false
  }
}

const hasLegacyPending = (host: string) => hostsIn(PENDING_KEY).has(host)
const clearLegacyPending = (host: string) => setHost(PENDING_KEY, host, false)
const claimMerged = (host: string) => setHost(MERGED_KEY, host, true)

function handleMissingRoute(host: string, snapshot?: Vocabulary): void {
  const wasShared = isShared(host)
  setHost(SHARED_KEY, host, false)
  if (readOwnBase(host) === null && (wasShared || hostsIn(MERGED_KEY).has(host))) {
    writeOwnBase(host, snapshot ?? readRawKey(STORE_KEY))
  }
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
}

const errorCode = (error: unknown): number | undefined => {
  const value = (error as { code?: unknown } | null)?.code
  return typeof value === 'number' ? value : undefined
}

interface HostRunner {
  chain: Promise<unknown>
  flush: Promise<Vocabulary> | null
  flushAgain: boolean
  http?: DashboardHttp
}

const runners = new Map<string, HostRunner>()

function runnerFor(host: string): HostRunner {
  let runner = runners.get(host)
  if (!runner) {
    runner = { chain: Promise.resolve(), flush: null, flushAgain: false }
    runners.set(host, runner)
  }
  return runner
}

/** Network work for one dashboard goes one at a time; another dashboard's awaits never block or clobber it. */
function enqueueHost<T>(host: string, task: () => Promise<T>): Promise<T> {
  const runner = runnerFor(host)
  const run = runner.chain.catch(() => undefined).then(task)
  runner.chain = run.then(() => undefined, () => undefined)
  return run
}

function editsBody(hermesId: string, delta: VocabularyDelta): Record<string, unknown> {
  return {
    hermes_id: hermesId,
    add_words: delta.add_words,
    remove_words: delta.remove_words,
    set_corrections: delta.set_corrections.map(pair => ({ heard: pair.heard, written: pair.written })),
    remove_corrections: delta.remove_corrections
  }
}

/** Sends this host's pending per-key delta through POST edits, reconciling edits made meanwhile. */
async function deliverNew(host: string, http: DashboardHttp, meta: HostMeta, maxRounds = 3): Promise<boolean> {
  const hermesId = meta.hermes_id
  if (!hermesId) return false
  for (let round = 0; round < maxRounds; round++) {
    const base = readBase(host)
    if (!base) return false
    const desiredBefore = readRawKey(hostKey(host))
    const delta = pendingDelta(host, base, desiredBefore)
    if (deltaEmpty(delta)) return true
    writeBase(host, base, delta)
    let answer: unknown
    try {
      answer = await http('POST', EDITS_PATH, editsBody(hermesId, delta))
    } catch {
      return false
    }
    const parsed = parseHostAnswer(answer)
    if (!parsed || parsed.hermesId !== hermesId || !parsed.edits) return false
    const response = rawVocabulary(parsed.vocabulary)
    const desiredNow = readRawKey(hostKey(host))
    const newer = vocabularyDelta(desiredBefore, desiredNow)
    const merged = deltaEmpty(newer) ? response : applyVocabularyDelta(response, newer)
    writeBase(host, response)
    writeRawKey(merged, hostKey(host))
    writeMeta(host, { hermes_id: hermesId, edits: true })
    if (deltaEmpty(newer)) return true
  }
  return false
}

interface LegacyDelivery {
  fresh: boolean
  maxRounds?: number
}

/**
 * Legacy servers replace the whole list. Read a fresh copy first (when `fresh`) and rebase only
 * this host's pending delta before PUT, so another device's changes stay. Never send identified
 * pending edits to an unverified legacy host.
 */
async function deliverLegacy(host: string, http: DashboardHttp, meta: HostMeta, options: LegacyDelivery): Promise<boolean> {
  let currentMeta = meta
  let freshRequested = options.fresh
  const maxRounds = options.maxRounds ?? 3
  for (let round = 0; round < maxRounds; round++) {
    if (freshRequested) {
      let answer: unknown
      try {
        answer = await http('GET', VOCABULARY_PATH)
      } catch (error) {
        if (errorCode(error) === 404) handleMissingRoute(host)
        return false
      }
      const parsed = parseHostAnswer(answer)
      if (!parsed) return false
      if (parsed.edits) return false
      if ((parsed.hermesId ?? undefined) !== (currentMeta.hermes_id ?? undefined)) return false
      const fresh = rawVocabulary(parsed.vocabulary)
      const oldBase = readBase(host) ?? { words: [], corrections: [] }
      const desiredNow = readRawKey(hostKey(host))
      const pending = pendingDelta(host, oldBase, desiredNow)
      const rebased = deltaEmpty(pending) ? fresh : applyVocabularyDelta(fresh, pending)
      writeBase(host, fresh)
      writeRawKey(rebased, hostKey(host))
      currentMeta = { hermes_id: parsed.hermesId, edits: false }
      writeMeta(host, currentMeta)
      freshRequested = false
    }
    const base = readBase(host)
    if (!base) return false
    const desiredBefore = readRawKey(hostKey(host))
    const delta = pendingDelta(host, base, desiredBefore)
    if (deltaEmpty(delta)) return true
    writeBase(host, base, delta)
    let answer: unknown
    try {
      answer = await http('PUT', VOCABULARY_PATH, {
        words: cleanWords(desiredBefore.words.slice(-MAX_WORDS)),
        corrections: cleanCorrections(desiredBefore.corrections)
      })
    } catch (error) {
      if (errorCode(error) === 404) handleMissingRoute(host)
      return false
    }
    const parsed = parseHostAnswer(answer)
    if (!parsed || parsed.edits) return false
    if ((parsed.hermesId ?? undefined) !== (currentMeta.hermes_id ?? undefined)) return false
    const response = rawVocabulary(parsed.vocabulary)
    const desiredNow = readRawKey(hostKey(host))
    const newer = vocabularyDelta(desiredBefore, desiredNow)
    const merged = deltaEmpty(newer) ? response : applyVocabularyDelta(response, newer)
    writeBase(host, response)
    writeRawKey(merged, hostKey(host))
    writeMeta(host, { hermes_id: currentMeta.hermes_id, edits: false })
    if (deltaEmpty(newer)) return true
    freshRequested = true
  }
  return false
}

/** A correction learned on an unverified legacy server's per-item route. */
async function sendLearnLegacy(host: string, http: DashboardHttp, pair: DictationCorrection): Promise<void> {
  if (!isShared(host)) return
  const meta = readMeta(host)
  if (meta.hermes_id !== undefined || meta.edits) return
  const desiredBefore = readRawKey(hostKey(host))
  const base = readBase(host)
  if (!base) return
  const pending = pendingDelta(host, base, desiredBefore)
  // A second Remember or Settings edit may already have joined the queue.
  // A one-pair reply cannot acknowledge that larger batch.
  if (!onlyLearnedCorrection(pending, pair)) {
    if (!deltaEmpty(pending)) await deliverLegacy(host, http, meta, { fresh: true })
    return
  }
  writeBase(host, base, pending)
  let answer: unknown
  try {
    answer = await http('POST', LEARN_PATH, pair)
  } catch {
    return
  }
  const parsed = parseHostAnswer(answer)
  if (!parsed || parsed.hermesId !== undefined || parsed.edits) return
  const response = rawVocabulary(parsed.vocabulary)
  const desiredNow = readRawKey(hostKey(host))
  const newer = vocabularyDelta(desiredBefore, desiredNow)
  const merged = deltaEmpty(newer) ? response : applyVocabularyDelta(response, newer)
  writeBase(host, response)
  writeRawKey(merged, hostKey(host))
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
}

/**
 * Reads `host`'s list into its copy here. Pending changes are the per-key delta from the host's
 * last confirmed baseline to the desired copy; only those reapply over a fresh read. 'missing'
 * for a Hermes that doesn't keep one (a plugin without the route), 'failed' when unreachable.
 */
async function readHost(host: string, http: DashboardHttp): Promise<'shared' | 'missing' | 'failed'> {
  const startDesired = readRawKey(hostKey(host))
  const startBase = readBase(host)
  const meta = readMeta(host)
  const ownSnapshot = readRawKey(STORE_KEY)
  const ownBase = readOwnBase(host)
  const legacyPending = hasLegacyPending(host)
  let answer: unknown
  try {
    answer = await http('GET', VOCABULARY_PATH)
  } catch (error) {
    if (errorCode(error) !== 404) return 'failed'
    handleMissingRoute(host, ownSnapshot)
    return 'missing'
  }
  const parsed = parseHostAnswer(answer)
  if (!parsed) return 'missing'
  const remote = rawVocabulary(parsed.vocabulary)
  const identityChanged = !!meta.hermes_id && meta.hermes_id !== parsed.hermesId
  const desiredAfterGet = readRawKey(hostKey(host))
  const pendingNow = startBase ? pendingDelta(host, startBase, desiredAfterGet) : null
  const hasPendingNow = !!pendingNow && !deltaEmpty(pendingNow)
  const pendingNoIdentity = !meta.hermes_id && !!parsed.hermesId && hasPendingNow
  const reset = identityChanged || legacyPending || pendingNoIdentity
  if (reset) {
    const ownBaseReset = readOwnBase(host)
    const ownResetDelta = ownBaseReset !== null ? vocabularyDelta(ownBaseReset, readRawKey(STORE_KEY)) : null
    const ownHasPending = !!ownResetDelta && !deltaEmpty(ownResetDelta)
    if (legacyPending || hasPendingNow || ownHasPending) {
      if (!quarantinePending(host, meta, legacyPending, ownResetDelta ?? undefined)) {
        setHost(SHARED_KEY, host, false)
        window.dispatchEvent(new Event(VOCABULARY_EVENT))
        return 'failed'
      }
    }
    if (legacyPending) clearLegacyPending(host)
    clearOwnBase(host)
    writeBase(host, remote)
    writeRawKey(remote, hostKey(host))
    const nextMeta: HostMeta = { hermes_id: parsed.hermesId, edits: parsed.edits && !!parsed.hermesId }
    writeMeta(host, nextMeta)
    if (hostsIn(MERGED_KEY).size === 0) claimMerged(host)
    setHost(SHARED_KEY, host, true)
    window.dispatchEvent(new Event(VOCABULARY_EVENT))
    return 'shared'
  }

  let desired = remote
  if (ownBase !== null) {
    const ownNow = readRawKey(STORE_KEY)
    const ownDelta = vocabularyDelta(ownBase, ownNow)
    if (!deltaEmpty(ownDelta)) desired = applyVocabularyDelta(desired, ownDelta)
  }
  const shouldMergeOwn = hostsIn(MERGED_KEY).size === 0
  if (shouldMergeOwn) {
    const ownNow = readRawKey(STORE_KEY)
    desired = parsed.edits ? initialDeviceMerge(desired, ownSnapshot) : mergedVocabulary(desired, ownSnapshot)
    const ownDelta = vocabularyDelta(ownSnapshot, ownNow)
    if (!deltaEmpty(ownDelta)) desired = applyVocabularyDelta(desired, ownDelta)
    claimMerged(host)
  }
  if (startBase) {
    const pending = pendingDelta(host, startBase, desiredAfterGet)
    if (!deltaEmpty(pending)) desired = applyVocabularyDelta(desired, pending)
  } else {
    // An edit to the host copy made while the first read was on its way wins over the host's collision.
    const changedMeanwhile = vocabularyDelta(startDesired, desiredAfterGet)
    if (!deltaEmpty(changedMeanwhile)) desired = applyVocabularyDelta(desired, changedMeanwhile)
  }
  writeBase(host, remote)
  writeRawKey(desired, hostKey(host))
  const nextMeta: HostMeta = { hermes_id: parsed.hermesId, edits: parsed.edits && !!parsed.hermesId }
  writeMeta(host, nextMeta)
  if (ownBase !== null) clearOwnBase(host)

  const useEdits = nextMeta.edits && !!nextMeta.hermes_id
  let ownSeen = readRawKey(STORE_KEY)
  for (let round = 0; round < 3; round++) {
    if (useEdits) await deliverNew(host, http, nextMeta, 3)
    else await deliverLegacy(host, http, nextMeta, { fresh: false, maxRounds: 3 })
    const ownNow = readRawKey(STORE_KEY)
    const ownDelta = vocabularyDelta(ownSeen, shouldMergeOwn || ownBase !== null ? ownNow : ownSeen)
    if (!deltaEmpty(ownDelta)) {
      const current = readRawKey(hostKey(host))
      writeRawKey(applyVocabularyDelta(current, ownDelta), hostKey(host))
      ownSeen = ownNow
      continue
    }
    // A failed delivery stays pending for the next read or edit.
    break
  }
  setHost(SHARED_KEY, host, true)
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
  return 'shared'
}

function readHostQueued(host: string, http: DashboardHttp): Promise<'shared' | 'missing' | 'failed'> {
  return enqueueHost(host, () => readHost(host, http))
}

/** Reads `host`'s list into its copy here. False when its Hermes doesn't keep one or couldn't be reached. */
export async function syncVocabulary(host: string, http: DashboardHttp = pinnedHttp(host ?? undefined)): Promise<boolean> {
  return (await readHostQueued(host, http)) === 'shared'
}

const readThisSession = new Set<string>()
const reading = new Map<string, Promise<boolean>>()

/**
 * `host`'s list, read once a session, so a change made on the phone arrives. A Hermes without the route is asked once;
 * a read that failed is tried again next time. Reopening forces a fresh read even after a 404 or a pending GET.
 */
export function syncVocabularyOnce(host: string | null | undefined, http?: DashboardHttp): Promise<boolean> {
  if (!host) return Promise.resolve(false)
  if (readThisSession.has(host)) return Promise.resolve(isShared(host))
  const running = reading.get(host)
  if (running) return running
  const read = readHostQueued(host, http ?? pinnedHttp(host))
    .catch(() => 'failed' as const)
    .then(outcome => {
      if (reading.get(host) === read) {
        reading.delete(host)
        if (outcome !== 'failed') readThisSession.add(host)
      }
      return outcome === 'shared'
    })
  reading.set(host, read)
  return read
}

let shownHost: string | null = null

/** This window's Hermes: its list is read as it opens, so dictation, a voice message or a call there uses its own. */
export function showVocabularyHost(host: string | null | undefined): void {
  const next = host || null
  if (next === shownHost) return
  shownHost = next
  if (shownHost) void syncVocabularyOnce(shownHost)
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
}

/** Every window follows its own dashboard (main.tsx), whichever page it draws. */
export function followVocabularyHost(): void {
  // A window reconnecting still belongs to its Hermes: its copy here is used meanwhile, and read again once it's
  // back, so a change made elsewhere (or a route an update brought back) arrives before Settings sends the list.
  let open = false
  const show = (status: { phase?: string; url?: string } | null | undefined) => {
    const host = status?.url || null
    const reopened = !open && status?.phase === 'open'
    open = status?.phase === 'open'
    if (host && reopened) {
      // The per-host queue orders this GET behind any pre-disconnect read.
      reading.delete(host)
      readThisSession.delete(host)
    }
    showVocabularyHost(host)
    if (host && reopened) {
      void syncVocabularyOnce(host).then(() => window.dispatchEvent(new Event(VOCABULARY_EVENT)))
    }
  }
  window.conduit.onStatus(show)
  void window.conduit.status().then(show, () => undefined)
}

/** The list for `host` (this window's) before a transcription uses it: read first, waiting at most `waitMs`. */
export async function vocabularyReady(host: string | null | undefined = shownHost, waitMs = 2000): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([syncVocabularyOnce(host), new Promise(resolve => (timer = setTimeout(resolve, waitMs)))])
  clearTimeout(timer)
}

/** Sends this host's pending delta, one write at a time, coalescing local changes made meanwhile. */
async function flushHost(host: string, http: DashboardHttp): Promise<'done' | 'failed'> {
  if (!isShared(host)) return 'done'
  const meta = readMeta(host)
  if (meta.edits && meta.hermes_id) return (await deliverNew(host, http, meta, 3)) ? 'done' : 'failed'
  return (await deliverLegacy(host, http, meta, { fresh: true, maxRounds: 3 })) ? 'done' : 'failed'
}

function requestFlush(host: string, http: DashboardHttp): Promise<Vocabulary> {
  const runner = runnerFor(host)
  runner.http = http
  if (runner.flush) {
    runner.flushAgain = true
    return runner.flush
  }
  let resolve!: (value: Vocabulary) => void
  const promise = new Promise<Vocabulary>(res => (resolve = res))
  runner.flush = promise
  runner.flushAgain = false
  void enqueueHost(host, async () => {
    let result = readVocabulary(host)
    try {
      for (let round = 0; round < 3; round++) {
        runner.flushAgain = false
        const outcome = await flushHost(host, runner.http ?? http)
        result = readVocabulary(host)
        if (!runner.flushAgain || outcome === 'failed') break
      }
    } catch {
      result = readVocabulary(host)
    } finally {
      runner.flush = null
      runner.flushAgain = false
      resolve(result)
    }
  }).catch(() => undefined)
  return promise
}

/** Settings' lists, here at once and sent as `host`'s pending delta when its Hermes keeps them. */
export async function saveVocabulary(vocabulary: Vocabulary, host: string | null, http: DashboardHttp = pinnedHttp(host ?? undefined)): Promise<Vocabulary> {
  const cleaned = { words: cleanWords(vocabulary.words), corrections: cleanCorrections(vocabulary.corrections) }
  if (!host || !isShared(host)) return keepVocabulary(cleaned, keyFor(host))
  // Snapshot the pre-edit list if the baseline was lost. A fresh GET alone
  // cannot tell which keys the user just removed from that list.
  if (!readBase(host)) writeBase(host, readRawKey(hostKey(host)))
  writeRawKey(cleaned, hostKey(host))
  window.dispatchEvent(new Event(VOCABULARY_EVENT))
  return requestFlush(host, http)
}

function onlyLearnedCorrection(delta: VocabularyDelta, pair: DictationCorrection): boolean {
  return (
    !delta.add_words.length &&
    !delta.remove_words.length &&
    !delta.remove_corrections.length &&
    delta.set_corrections.length === 1 &&
    delta.set_corrections[0]!.heard === pair.heard &&
    delta.set_corrections[0]!.written === pair.written
  )
}

/** A correction the person said yes to. On the Hermes it's added to whatever its list holds by then. */
export async function learnCorrection(pair: DictationCorrection, host: string | null, http: DashboardHttp = pinnedHttp(host ?? undefined)): Promise<void> {
  const clean = cleanCorrection(pair)
  if (!clean) return
  if (!host || !isShared(host)) {
    const now = readVocabulary(host)
    keepVocabulary({ ...now, corrections: [...now.corrections, clean] }, keyFor(host))
    return
  }
  const meta = readMeta(host)
  const before = readRawKey(hostKey(host))
  if (!readBase(host)) writeBase(host, before)
  const base = readBase(host)
  const hadPending = !!base && !deltaEmpty(pendingDelta(host, base, before))
  keepVocabulary({ ...before, corrections: [...before.corrections, clean] }, hostKey(host))
  const after = readRawKey(hostKey(host))
  if (meta.edits && meta.hermes_id) {
    await requestFlush(host, http)
    return
  }
  if (!hadPending && meta.hermes_id === undefined && !meta.edits) {
    const delta = base ? vocabularyDelta(base, after) : null
    if (delta && onlyLearnedCorrection(delta, clean)) {
      await enqueueHost(host, () => sendLearnLegacy(host, http, clean))
      return
    }
  }
  await requestFlush(host, http)
}
