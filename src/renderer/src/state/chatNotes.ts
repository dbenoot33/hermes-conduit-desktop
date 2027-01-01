/**
 * A chat's own notes (what a slash command printed, a /btw or /background
 * answer), which Hermes never stores, kept for the chat so a re-read or an
 * open draws them again (hermes-conduit issue 3394; the phone's
 * mergeLocalNotes). Each note remembers the stored row it followed and goes
 * back after it, or by what that row said when a compaction re-stored it
 * under new ids (the copy nearest in time, when several rows say the same),
 * or by row id: after the last drawn row older than its
 * anchor, and above the drawn window when that row is gone, folded into a
 * compaction summary, or still on an unread older page (desktop#934,
 * desktop#1325). One that came while the chat wasn't on screen goes by when it
 * came, below the rows said before it (notifier#2171), as the phone places
 * every note. It goes at the end when its anchor isn't a stored row at all. The notes keep
 * their order either way. Kept per dashboard, profile and chat
 * (transcriptCache's keyOf), across launches.
 */
import type { OutputItem, TranscriptItem, TranscriptState } from './transcript'
import { isResetCommand } from './slash'

export interface ChatNote {
  /** The note's item key, unique across launches (`note-…`). */
  key: string
  /** The stored row (`row-…`) it followed; null when it came before any, left out for a note that goes at the end. */
  after?: string | null
  /** What that row said (`rowSays`): the row under its new id once a compaction re-stored it. */
  afterSays?: string
  /** When that row was said (ms), which a compaction keeps: tells it from another row with the same words. */
  afterAt?: number
  /** When it came (ms), for one that came while its chat wasn't on screen: its place until it has a row to follow. */
  cameAt?: number
  command?: string
  text: string
  format: OutputItem['format']
}

const STORAGE_KEY = 'conduit.chatNotes.v1'
/** The most notes kept, and the most text they hold together: a /background answer can run long. */
export const MAX_CHAT_NOTES = 200
export const MAX_CHAT_NOTE_CHARS = 256 * 1024

interface Kept {
  notes: Map<string, ChatNote[]>
  /** The order chats last gained a note in, oldest first, for trimming. */
  order: string[]
}

/** What was last saved, for when storage can't be read: kept for this launch only. */
let memory: [string, ChatNote[]][] = []
/** Whether the last save couldn't be written: storage then holds less than `memory`. */
let unsaved = false

const isNote = (note: unknown): note is ChatNote => {
  const n = note as Partial<ChatNote> | null
  return (
    !!n &&
    typeof n.key === 'string' &&
    typeof n.text === 'string' &&
    (n.format === 'plain' || n.format === 'markdown') &&
    (n.after === undefined || n.after === null || typeof n.after === 'string') &&
    (n.afterSays === undefined || typeof n.afterSays === 'string') &&
    (n.afterAt === undefined || typeof n.afterAt === 'number') &&
    (n.cameAt === undefined || typeof n.cameAt === 'number') &&
    (n.command === undefined || typeof n.command === 'string')
  )
}

/**
 * Read afresh each time: every chat window is a renderer of its own sharing
 * this storage, so a copy held here would write over the notes another
 * window kept since. Two windows saving in the same instant can still lose
 * one's note (localStorage has no transaction); notes are small and rare
 * enough that this is the accepted limit.
 */
function load(): Kept {
  let parsed: unknown = memory
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!unsaved) parsed = raw ? JSON.parse(raw) : []
  } catch {
    // The copy this launch last saved.
  }
  const kept: Kept = { notes: new Map(), order: [] }
  for (const entry of Array.isArray(parsed) ? parsed : []) {
    if (!Array.isArray(entry)) continue
    const [chat, list] = entry as [unknown, unknown]
    if (typeof chat !== 'string' || !Array.isArray(list)) continue
    const valid = list.filter(isNote)
    if (!valid.length || kept.notes.has(chat)) continue
    kept.notes.set(chat, valid)
    kept.order.push(chat)
  }
  return kept
}

/** Saves `kept`, with `chat` as the newest to gain a note when one is named. */
function save(kept: Kept, chat?: string): void {
  const order = chat === undefined ? kept.order : [...kept.order.filter(key => key !== chat), chat]
  // Past either limit the oldest notes go, the chats that gained one longest ago first; the newest always stays.
  const all = order.flatMap(key => (kept.notes.get(key) ?? []).map(note => ({ key, note })))
  let chars = all.reduce((sum, entry) => sum + entry.note.text.length, 0)
  let dropped = 0
  while (all.length - dropped > 1 && (all.length - dropped > MAX_CHAT_NOTES || chars > MAX_CHAT_NOTE_CHARS)) {
    chars -= all[dropped]!.note.text.length
    dropped++
  }
  const grouped = new Map<string, ChatNote[]>()
  for (const { key, note } of all.slice(dropped)) grouped.set(key, [...(grouped.get(key) ?? []), note])
  memory = [...grouped.entries()]
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(memory))
    unsaved = false
  } catch {
    // Kept for this launch only.
    unsaved = true
  }
}

const isRow = (item: TranscriptItem) => item.key.startsWith('row-')

/** How long a row's words are kept to find it by. */
const SAYS_CHARS = 400

/** A stored row as a note finds it again after a compaction re-stores it: its kind and its first words. */
function rowSays(item: TranscriptItem): string | undefined {
  if (!isRow(item)) return undefined
  return saysOf(item.kind, (item as { text?: unknown }).text)
}

function saysOf(kind: string, text: unknown): string | undefined {
  return typeof text === 'string' && text.trim() ? `${kind}\t${text.trim().slice(0, SAYS_CHARS)}` : undefined
}

function saidAt(item: TranscriptItem): number | undefined {
  const at = (item as { at?: unknown }).at
  return typeof at === 'number' ? at : undefined
}

// Output labeled with a reset command is the Bot Chat's immediate explanation:
// other chats navigate away, and the compaction result itself is labeled /compress.
// Don't replay the explanation as transcript history, including older saved copies.
function isResetReceipt(item: { command?: string }): boolean {
  return item.command !== undefined && isResetCommand(item.command)
}

/** Leave immediate command receipts out of the in-memory transcript used on reopen. */
export function withoutResetReceipts(state: TranscriptState): TranscriptState {
  const items = state.items.filter(item => item.kind !== 'output' || !isResetReceipt(item))
  return items.length === state.items.length ? state : { ...state, items }
}

/**
 * The output items `state` draws, each with the stored row it follows. A
 * live turn's message that knows its stored row (`rowId`: a reply's from the
 * turn's end, a message's from a reaction on it) counts as that row: a note run right after a reply follows the reply,
 * which is drawn under its live key until the chat is read again
 * (desktop#1758). One drawn after a message Hermes hadn't stored yet goes at
 * the end, never above that message once it's stored.
 */
function notesIn(state: TranscriptState): ChatNote[] {
  const found: ChatNote[] = []
  let after: string | null = null
  let afterSays: string | undefined
  let afterAt: number | undefined
  let pastStored = false
  for (const item of state.items) {
    if (item.kind === 'output') {
      if (isResetReceipt(item)) continue
      const place = pastStored ? {} : { after, ...(afterSays ? { afterSays } : {}), ...(afterAt !== undefined ? { afterAt } : {}) }
      found.push({ key: item.key, ...place, ...(item.command ? { command: item.command } : {}), text: item.text, format: item.format })
    } else if (isRow(item)) {
      after = item.key
      afterSays = rowSays(item)
      afterAt = saidAt(item)
      pastStored = false
    } else if ((item.kind === 'user' || item.kind === 'assistant') && item.rowId) {
      after = `row-${item.rowId}`
      afterSays = saysOf(item.kind, item.text)
      afterAt = saidAt(item)
      pastStored = false
    } else if (item.kind === 'user' || item.kind === 'assistant') {
      pastStored = true
    }
  }
  return found
}

/**
 * Keeps the notes the chat draws now, with those it kept before that it
 * doesn't draw. A kept note with no place (it came while its row wasn't
 * stored yet, or while the chat was off screen) takes the place it's drawn
 * in now that it has one, so the next read puts it back there rather than
 * at the end, below every turn since (desktop#1758).
 */
export function rememberChatNotes(chat: string, state: TranscriptState): void {
  const drawn = notesIn(state)
  if (!drawn.length) return
  const store = load()
  const kept = store.notes.get(chat) ?? []
  const { updated, changed } = placedIn(kept, drawn)
  const known = new Set(kept.map(note => note.key))
  const fresh = drawn.filter(note => !known.has(note.key))
  if (!fresh.length && !changed) return
  store.notes.set(chat, [...updated, ...fresh])
  save(store, chat)
}

/** `kept` with each note that had no place given the one it's drawn in. */
function placedIn(kept: readonly ChatNote[], drawn: readonly ChatNote[]): { updated: ChatNote[]; changed: boolean } {
  const placed = new Map(drawn.filter(note => typeof note.after === 'string').map(note => [note.key, note]))
  let changed = false
  const updated = kept.map(note => {
    const now = note.after === undefined ? placed.get(note.key) : undefined
    if (!now) return note
    changed = true
    return {
      ...note,
      after: now.after,
      ...(now.afterSays ? { afterSays: now.afterSays } : {}),
      ...(now.afterAt !== undefined ? { afterAt: now.afterAt } : {})
    }
  })
  return { updated, changed }
}

/**
 * Keeps where the chat's stored rows, just read, first drew a note with no
 * place (a /compress that ended while another chat showed). Kept now, not
 * when the chat is left: quitting the app leaves no chat, so every launch put
 * the note at the end again, below the turns since (notifier#2171).
 */
export function placeChatNotes(chat: string, state: TranscriptState): void {
  const store = load()
  const kept = store.notes.get(chat)
  if (!kept?.some(note => note.after === undefined)) return
  const { updated, changed } = placedIn(kept, notesIn(state))
  if (!changed) return
  store.notes.set(chat, updated)
  save(store)
}

/** A note for a chat that isn't on screen any more (a command that ended after the chat was left). */
export function addChatNote(chat: string, note: Omit<ChatNote, 'key' | 'after'>): void {
  if (isResetReceipt(note)) return
  const store = load()
  store.notes.set(chat, [...(store.notes.get(chat) ?? []), { key: newNoteKey(), cameAt: Date.now(), ...note }])
  save(store, chat)
}

/**
 * Forgets one kept note, whichever chat keeps it (note keys are unique across
 * launches), so no re-read or open draws it again: the reader removed it
 * (hermes-conduit issue 3696; the phone's removeLocalNote).
 */
export function forgetChatNote(key: string): void {
  const store = load()
  let found = false
  for (const [chat, list] of store.notes) {
    const rest = list.filter(note => note.key !== key)
    if (rest.length === list.length) continue
    found = true
    if (rest.length) store.notes.set(chat, rest)
    else store.notes.delete(chat)
  }
  if (found) save(store)
}

/** The notes kept for a chat. */
export function chatNotes(chat: string): readonly ChatNote[] {
  return load().notes.get(chat) ?? []
}

/** A note's item key: unique across launches, so a kept note is never taken for another. */
export function newNoteKey(): string {
  return `note-${crypto.randomUUID()}`
}

/**
 * `state` with the kept notes it doesn't draw put back: each after the row
 * it followed, or by what that row said when a compaction re-stored it,
 * then by its stored row's id, never above a note that came before it. A row
 * that is gone, folded into a compaction summary, or still on an unread
 * older page is found by the id order all the same: the note goes after the
 * last drawn row older than it, above the drawn window when there is none,
 * never at the end among newer turns (desktop#1325).
 */
export function withChatNotes(state: TranscriptState, kept: readonly ChatNote[]): TranscriptState {
  if (!kept.length) return state
  const drawn = new Set(state.items.map(item => item.key))
  const missing = kept.filter(note => !drawn.has(note.key) && !isResetReceipt(note))
  if (!missing.length) return state
  const at = new Map<string, number>()
  // The rows drawn saying each thing: a re-stored row's new place is among them.
  const says = new Map<string, number[]>()
  state.items.forEach((item, index) => {
    at.set(item.key, index)
    const said = rowSays(item)
    if (!said) return
    const copies = says.get(said)
    if (copies) copies.push(index)
    else says.set(said, [index])
  })
  // The notes by the item they go after: -1 is the top, items.length - 1 the end.
  const after = new Map<number, OutputItem[]>()
  // A long-chat notice stays above the notes, as prependOlder expects it to lead.
  const top = state.items[0]?.key === 'long-chat' ? 0 : -1
  let floor = top
  for (const note of missing) {
    const end = state.items.length - 1
    const afterKey = note.after
    const found = afterKey === undefined || afterKey === null ? undefined : at.get(afterKey)
    // A compaction stores its kept rows under new ids: place the note by the old row's words, then by its id.
    const bySays = found === undefined && note.afterSays !== undefined ? nearestCopy(state, says.get(note.afterSays), note) : undefined
    const byId =
      found === undefined && bySays === undefined && afterKey !== null && afterKey !== undefined
        ? afterRowId(state, afterKey)
        : null
    const placed = found ?? bySays ?? byId
    const anchor = afterKey === null || placed === -1 ? top : afterKey === undefined ? cameAfter(state, note, top) : (placed ?? end)
    floor = Math.max(floor, anchor)
    const item: OutputItem = { kind: 'output', key: note.key, ...(note.command ? { command: note.command } : {}), text: note.text, format: note.format }
    after.set(floor, [...(after.get(floor) ?? []), item])
  }
  const items: TranscriptItem[] = [...(after.get(-1) ?? [])]
  state.items.forEach((item, index) => items.push(item, ...(after.get(index) ?? [])))
  // The turn boundary is an index: a note put above it moves it down by that note, as prependOlder does.
  let above = 0
  if (state.turnFrom !== undefined) {
    for (const [floor, list] of after) if (floor < state.turnFrom) above += list.length
  }
  return state.turnFrom === undefined ? { ...state, items } : { ...state, items, turnFrom: state.turnFrom + above }
}

/** The index of the last row said before a note with no row to follow came; the end when neither says when. */
function cameAfter(state: TranscriptState, note: ChatNote, top: number): number {
  const end = state.items.length - 1
  if (note.cameAt === undefined || !state.items.some(item => saidAt(item) !== undefined)) return end
  const later = state.items.findIndex(item => (saidAt(item) ?? 0) > note.cameAt!)
  return later < 0 ? end : Math.max(top, later - 1)
}

/**
 * Which of the rows saying what a note's row said is that row. A chat says
 * "Done." many times over, and taking the last drew the note, and every note
 * after it, below the newest turns (notifier#2171). A compaction keeps a
 * row's time but not its id, so the nearest in time is it; a note kept
 * before times were, or a row without one, goes by the nearest id.
 */
function nearestCopy(state: TranscriptState, copies: readonly number[] | undefined, note: ChatNote): number | undefined {
  if (!copies || copies.length < 2) return copies?.[0]
  const timed = note.afterAt !== undefined && copies.every(index => saidAt(state.items[index]!) !== undefined)
  const from = timed ? note.afterAt! : rowNumber(note.after ?? '')
  if (from === null) return copies.at(-1)
  const away = (index: number) => Math.abs((timed ? saidAt(state.items[index]!)! : (rowNumber(state.items[index]!.key) ?? Infinity)) - from)
  return copies.reduce((best, index) => (away(index) < away(best) ? index : best))
}

/** The index of the last drawn `row-` older than `anchor`; -1 when every drawn row is newer. */
function afterRowId(state: TranscriptState, anchor: string): number | null {
  const id = rowNumber(anchor)
  if (id === null) return null
  let found = -1
  state.items.forEach((item, index) => {
    if (!isRow(item)) return
    const drawn = rowNumber(item.key)
    if (drawn !== null && drawn < id) found = index
  })
  return found
}

/** Hermes' stored row ids only grow, so their number says where a note belongs after a compaction. */
function rowNumber(key: string): number | null {
  const match = /^row-(\d+)$/.exec(key)
  return match ? Number(match[1]) : null
}

/**
 * `state` without one of its notes: a note taken out above a running turn's
 * boundary moves that index up with it, as withdrawPendingUser does.
 */
export function withoutChatNote(state: TranscriptState, key: string): TranscriptState {
  const index = state.items.findIndex(item => item.kind === 'output' && item.key === key)
  if (index < 0) return state
  const turnFrom = state.turnFrom === undefined || state.turnFrom <= index ? state.turnFrom : state.turnFrom - 1
  return { ...state, items: state.items.filter((_, at) => at !== index), turnFrom }
}

/** Forgets every kept note (tests). */
export function forgetChatNotes(): void {
  memory = []
  unsaved = false
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Nothing kept.
  }
}
