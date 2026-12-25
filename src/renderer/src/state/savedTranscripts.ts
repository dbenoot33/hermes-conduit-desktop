/**
 * The last chats read on each dashboard, kept on this computer, so a chat
 * still opens on what it had when Hermes can't be reached, the app just
 * started included (mcchung52, 2026-12-22: "if connection is lost, I cannot
 * see the past conversations"), as the phone's saved copies do. The open
 * always reads the chat again once it's connected, and that replaces the copy.
 * transcriptCache.ts is the same for this window alone, and is read first.
 */
import { indexedLargeStore, memoryLargeStore, type LargeStore } from './keptLarge'
import { forgetTranscript, keyOf, standIn } from './transcriptCache'
import type { TranscriptItem, TranscriptState } from './transcript'

/** The chats kept for each dashboard, the ones saved last. */
export const SAVED_CHATS = 50
/** The JSON characters one chat may take; a longer one keeps its newest rows. */
export const SAVED_CHAT_CHARS = 1_000_000
/** How long an open chat rests before it's saved, so a run of changes is one write. */
export const SAVE_AFTER_MS = 2000

/** Bumped when a saved copy from an older version could no longer be drawn. */
const FORMAT = 1

let store: LargeStore | null = null
let savedHosts: readonly string[] = []
/** The dashboards taken out while this window ran: a chat of theirs still open saves nothing more. */
let removedHosts = new Set<string>()
/** One write at a time, in order, so a chat deleted right after it was left stays deleted. */
let queue: Promise<unknown> = Promise.resolve()

/** The store in use: IndexedDB in the app, in memory where there's none (tests). */
const chats = () => (store ??= typeof indexedDB === 'undefined' ? memoryLargeStore() : indexedLargeStore('conduit-saved-chats'))

/** For tests: another store, or the default again with null. */
export function setSavedChatStore(next: LargeStore | null): void {
  store = next
  savedHosts = []
  removedHosts = new Set()
  queue = Promise.resolve()
}

/** Beside each chat, when it was saved: small enough to read for them all when one has to go. */
const timeOf = (key: string) => `${key}\nat`
const isTime = (key: string) => key.split('\n').length === 4
const hostOf = (key: string) => key.slice(0, key.indexOf('\n'))

function inOrder<T>(act: () => Promise<T>): Promise<T | undefined> {
  const run = queue.then(act).catch(() => undefined)
  queue = run
  return run
}

/** A row without the bytes a picture or file sent from this window carries: they are on the host once the chat is read. */
function withoutBytes(item: TranscriptItem): TranscriptItem {
  if (item.kind !== 'user' || !item.attachments?.some(a => a.preview || a.staged)) return item
  return { ...item, attachments: item.attachments.map(({ kind, value }) => ({ kind, value })) }
}

/** What is saved of a chat: its rows with nothing running, the newest that fit; null when there's nothing to draw. */
export function chatToSave(state: TranscriptState): { items: TranscriptItem[]; plan?: TranscriptState['plan'] } | null {
  const copy = standIn(state)
  if (!copy) return null
  // A row too long for the copy on its own (a pasted log) is left out, so the rest of the chat is still kept.
  const sized = copy.items
    .map(item => withoutBytes(item))
    .map(item => ({ item, chars: JSON.stringify(item).length }))
    .filter(row => row.chars <= SAVED_CHAT_CHARS)
  let from = sized.length
  for (let chars = 0; from > 0; from--) {
    chars += sized[from - 1]!.chars
    if (chars > SAVED_CHAT_CHARS) break
  }
  const items = sized.slice(from).map(entry => entry.item)
  return items.length ? { items, ...(copy.plan ? { plan: copy.plan } : {}) } : null
}

/** Saves a chat as it is now. One with nothing to draw (its open failed) leaves what was saved. */
export function saveTranscript(storedId: string, profile: string | undefined, state: TranscriptState, host = ''): Promise<void> {
  return inOrder(async () => {
    if (!host || removedHosts.has(host)) return
    const chat = chatToSave(state)
    if (!chat) return
    const key = keyOf(storedId, profile, host)
    await chats().put(key, { format: FORMAT, ...chat })
    await chats().put(timeOf(key), Date.now())
    const mine = (await chats().keys()).filter(k => hostOf(k) === host && !isTime(k))
    if (mine.length <= SAVED_CHATS) return
    const times = new Map<string, number>()
    for (const k of mine) times.set(k, Number(await chats().get(timeOf(k))) || 0)
    // The one just saved stays, whatever the clock says.
    const oldest = mine.filter(k => k !== key).sort((a, b) => times.get(a)! - times.get(b)!)
    for (const k of oldest.slice(0, mine.length - SAVED_CHATS)) await remove(k)
  }) as Promise<void>
}

async function remove(key: string): Promise<void> {
  await chats().remove(key)
  await chats().remove(timeOf(key))
}

/** The copy saved for a chat, or null. */
export async function savedTranscript(storedId: string, profile: string | undefined, host = ''): Promise<TranscriptState | null> {
  // After the writes on their way, so a chat left a moment ago in this window is read as it was left.
  const saved = (await inOrder(() => chats().get(keyOf(storedId, profile, host)))) as { format?: unknown; items?: unknown; plan?: TranscriptState['plan'] } | undefined
  if (saved?.format !== FORMAT || !Array.isArray(saved.items) || !saved.items.length) return null
  return { items: saved.items as TranscriptItem[], running: false, ...(saved.plan ? { plan: saved.plan } : {}) }
}

/** A chat deleted, or one Hermes says is gone: neither this window nor this computer keeps it. */
export async function forgetSavedTranscript(storedId: string, profile: string | undefined, host = ''): Promise<void> {
  forgetTranscript(storedId, profile, host)
  await inOrder(() => remove(keyOf(storedId, profile, host)))
}

/** The chats of every dashboard not in `hosts` (signed out or removed) go. */
export async function forgetSavedTranscriptHosts(hosts: readonly string[]): Promise<void> {
  for (const host of savedHosts) if (!hosts.includes(host)) removedHosts.add(host)
  for (const host of hosts) removedHosts.delete(host)
  savedHosts = [...hosts]
  await inOrder(async () => {
    for (const key of await chats().keys()) if (!hosts.includes(hostOf(key))) await chats().remove(key)
  })
}
