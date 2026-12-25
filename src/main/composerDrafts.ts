/**
 * Keeps the composer's drafts across a quit (issue 4311, as the phone's ComposerDraftStore keeps its own in
 * Application Support): ComposerDrafts/drafts.json in the data folder holds the 12 most recently left drafts, and
 * each staged file's bytes sit beside it in ComposerDrafts/files, named for the file's id. Windows send their changes
 * (shared/composerDrafts.ts); the list is written a second after the last one, at once while Conduit quits, and a
 * window that opens takes the merged list. Signing out of a host drops its drafts here too.
 */
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { keepUnreadable, writeFileAtomic } from './atomicWrite'
import { DRAFTS_KEPT, cleanDraft, isEmptyStoredDraft, type DraftChange, type StoredDraft, type StoredDraftEntry } from '../shared/composerDrafts'

const folder = () => join(app.getPath('userData'), 'ComposerDrafts')
const listPath = () => join(folder(), 'drafts.json')
const filesFolder = () => join(folder(), 'files')
/** A file's name on disk: its id hashed, so no id can name a path. */
const fileName = (id: string) => createHash('sha256').update(id).digest('hex')
const WRITE_DELAY_MS = 1000

/** The drafts, oldest left first; files by id, without their bytes. */
let drafts: Map<string, StoredDraft> | null = null
/** The list was there and couldn't be read: it's left alone this launch. */
let unreadable = false
let dirty = false
let timer: ReturnType<typeof setTimeout> | null = null
let quitting = false
/** A logoff or shutdown can be called off and Conduit runs on: the debounce comes back (as storageBackup's does). */
let finalReset: ReturnType<typeof setTimeout> | null = null
const FINAL_RESET_MS = 20_000
/**
 * Files no draft names are let go at launch and after a sign-out, not after every change: a window that sent a file's
 * bytes once names it by id from then on, and a send that didn't go brings that file back to a draft that had emptied.
 */
let sweepWanted = true

function load(): Map<string, StoredDraft> {
  if (drafts) return drafts
  drafts = new Map()
  let text: string
  try {
    text = readFileSync(listPath(), 'utf8')
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ENOENT') unreadable = true
    else sweep()
    return drafts
  }
  try {
    const parsed = JSON.parse(text) as { drafts?: unknown }
    if (!Array.isArray(parsed.drafts)) throw new Error('not ours')
    for (const raw of parsed.drafts) {
      const key = (raw as { key?: unknown })?.key
      const draft = cleanDraft((raw as { draft?: unknown })?.draft)
      if (typeof key === 'string' && draft && !isEmptyStoredDraft(draft)) drafts.set(key, draft)
    }
  } catch {
    keepUnreadable(listPath())
    drafts.clear()
    // The copy kept aside still names its files: they stay, and later launches start from a list of their own.
    sweepWanted = false
    return drafts
  }
  sweep()
  return drafts
}

function sweep(): void {
  if (!drafts || unreadable) return
  sweepWanted = false
  const named = new Set([...drafts.values()].flatMap(draft => draft.attachments.map(a => fileName(a.id))))
  try {
    for (const entry of readdirSync(filesFolder())) if (!named.has(entry)) rmSync(join(filesFolder(), entry), { force: true })
  } catch {
    // No files yet, or left for the next sweep.
  }
}

/** Every draft kept, with its files' bytes, for a window that opens. A file whose copy is gone is left out. */
export function composerDraftsForWindow(): StoredDraftEntry[] {
  return [...load()].flatMap(([key, draft]): StoredDraftEntry[] => {
    const attachments = draft.attachments.flatMap(attachment => {
      try {
        return [{ ...attachment, base64: readFileSync(join(filesFolder(), fileName(attachment.id))).toString('base64') }]
      } catch {
        return []
      }
    })
    const kept = { ...draft, attachments }
    return isEmptyStoredDraft(kept) ? [] : [{ key, draft: kept }]
  })
}

/** Keeps a file's bytes; false when they couldn't be written, so the draft goes on without it. */
function keepFile(id: string, base64: string): boolean {
  try {
    mkdirSync(filesFolder(), { recursive: true })
    writeFileAtomic(join(filesFolder(), fileName(id)), Buffer.from(base64, 'base64'), 0o600)
    return true
  } catch {
    return false
  }
}

/** Keeps a draft's files and its words; the ids whose bytes couldn't be written go back to the window. */
function withBytes(draft: StoredDraft): StoredDraft {
  const attachments = draft.attachments.map(attachment => {
    try {
      return { ...attachment, base64: readFileSync(join(filesFolder(), fileName(attachment.id))).toString('base64') }
    } catch {
      return attachment
    }
  })
  return { ...draft, attachments }
}

function set(list: Map<string, StoredDraft>, key: string, raw: StoredDraft, unkept: string[]): StoredDraft | null {
  list.delete(key)
  const attachments = raw.attachments.flatMap(({ base64, ...attachment }) => {
    if (base64 === undefined) return [attachment]
    if (keepFile(attachment.id, base64)) return [attachment]
    unkept.push(attachment.id)
    return []
  })
  const draft = { ...raw, attachments }
  if (isEmptyStoredDraft(draft)) return null
  list.set(key, draft)
  while (list.size > DRAFTS_KEPT) list.delete(list.keys().next().value as string)
  return draft
}

/**
 * A window's changes, in order. Returns the ids of files whose bytes couldn't be kept (a full disk): the window
 * sends those again with its next change, since it had marked them as kept when it sent them (desktop#1588).
 */
export function changeComposerDrafts(
  changes: DraftChange[],
  applied: DraftChange[] = [],
  corrections: DraftChange[] = []
): string[] {
  if (!changes.length) return []
  const unkept: string[] = []
  const list = load()
  let mutated = false
  for (const change of changes) {
    if (change.kind === 'set') {
      const existing = list.get(change.key)
      // A stale window can't put older words over a newer edit kept here from
      // another window. Tell that window what was kept instead, with its bytes.
      if (existing && (existing.updatedAt ?? 0) > (change.draft.updatedAt ?? 0)) {
        corrections.push({ kind: 'set', key: change.key, draft: withBytes(existing) })
        continue
      }
      const draft = set(list, change.key, change.draft, unkept)
      mutated = true
      if (!draft) {
        applied.push({ kind: 'drop', key: change.key })
      } else {
        const kept = new Set(draft.attachments.map(attachment => attachment.id))
        const wire = { ...change.draft, attachments: change.draft.attachments.filter(attachment => kept.has(attachment.id)) }
        applied.push({ kind: 'set', key: change.key, draft: wire })
      }
    } else if (change.kind === 'drop') {
      const existing = list.get(change.key)
      // A clear older than a newer edit kept from another window is ignored;
      // an edit after that clear is newer and simply wins. A clear with no
      // time can't prove it is newer than a kept draft, so it is refused too.
      if (existing && (change.at === undefined || (existing.updatedAt ?? 0) > change.at)) {
        corrections.push({ kind: 'set', key: change.key, draft: withBytes(existing) })
        continue
      }
      if (list.delete(change.key)) mutated = true
      applied.push(change)
    } else if (change.kind === 'dropHost') {
      sweepWanted = true
      for (const key of [...list.keys()]) {
        if (!key.startsWith(`${change.host}\u0000`)) continue
        list.delete(key)
        mutated = true
      }
      applied.push(change)
    } else if (change.from !== change.to) {
      for (const [key, draft] of [...list]) {
        if (!key.startsWith(`${change.from}\u0000`)) continue
        list.delete(key)
        list.set(`${change.to}\u0000${key.slice(change.from.length + 1)}`, draft)
        mutated = true
      }
      applied.push(change)
    }
  }
  if (mutated) {
    dirty = true
    if (timer) clearTimeout(timer)
    timer = null
    // After the quit's flush no timer would fire: a closing window's last changes are written now.
    if (quitting) flushComposerDrafts()
    else timer = setTimeout(flushComposerDrafts, WRITE_DELAY_MS)
  }
  return unkept
}

/** Writes the list now, and after a sign-out lets go of files no draft names. `final`: Conduit is quitting. */
export function flushComposerDrafts(final = false): void {
  if (final) {
    quitting = true
    if (finalReset) clearTimeout(finalReset)
    finalReset = setTimeout(() => {
      quitting = false
      finalReset = null
    }, FINAL_RESET_MS)
  }
  if (timer) clearTimeout(timer)
  timer = null
  if (!dirty || unreadable || !drafts) return
  dirty = false
  try {
    if (drafts.size) {
      mkdirSync(folder(), { recursive: true })
      writeFileAtomic(listPath(), JSON.stringify({ drafts: [...drafts].map(([key, draft]) => ({ key, draft })) }), 0o600)
    } else rmSync(listPath(), { force: true })
  } catch {
    // Disk full or blocked: the next change tries again.
    dirty = true
    return
  }
  if (sweepWanted) sweep()
}
