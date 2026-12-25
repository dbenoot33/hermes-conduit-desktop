import type { StagedAttachment } from './attachments'
import type { ReplyReference } from './quote'
import type { WorkspaceReference } from './workspaceReferences'
import type { DraftChange, StoredDraft, StoredDraftEntry } from '../../../shared/composerDrafts'

/** Unsent words, files and quotes, kept for the chat they were typed in. */
export interface ComposerDraft {
  text: string
  attachments: StagedAttachment[]
  references?: WorkspaceReference[]
  quotes: ReplyReference[]
}

/** A quote as the host's chat sync carries it; source, passage and at stay on this device. */
export interface SyncedQuote {
  author: string
  text: string
  comment?: string
}

/** A draft's synced words: attachments and workspace references stay on this device. */
export interface SyncDraftWords {
  text: string
  quotes: SyncedQuote[]
  updatedAt: number
}

/** A draft cleared here, kept so other devices clear theirs too. */
export interface SyncDraftTombstone {
  cleared: true
  updatedAt: number
}

export type SyncDraftRecord = SyncDraftWords | SyncDraftTombstone

/** The wire's quotes: the words, whose they are, and the user's comment when they wrote one. */
export const syncedQuotes = (quotes: readonly { author: string; text: string; comment?: string }[]): SyncedQuote[] =>
  quotes.map(quote => ({ author: quote.author, text: quote.text, ...(quote.comment ? { comment: quote.comment } : {}) }))

export const isEmptyDraft = (draft: ComposerDraft) => !draft.text && draft.attachments.length === 0 && !draft.references?.length && !draft.quotes.length

/**
 * Words coming back joined with newer ones already there: the newer words, files and reply stay as they are, and the
 * returning ones follow them, so neither is lost (desktop#1116's review).
 */
export function joinDrafts(newer: ComposerDraft, returning: ComposerDraft): ComposerDraft {
  if (isEmptyDraft(newer)) return returning
  const text = !returning.text ? newer.text : !newer.text ? returning.text : `${newer.text}\n\n${returning.text}`
  const ids = new Set(newer.attachments.map(a => a.id))
  const references = new Map((newer.references ?? []).map(reference => [reference.id, reference]))
  for (const reference of returning.references ?? []) {
    if (!references.has(reference.id)) references.set(reference.id, reference)
  }
  return {
    text,
    attachments: [...newer.attachments, ...returning.attachments.filter(a => !ids.has(a.id))],
    ...(references.size ? { references: [...references.values()] } : {}),
    quotes: newer.quotes.length ? newer.quotes : returning.quotes
  }
}

/** A draft's key: its host as well as the chat, since two hosts can share profile names and ids. */
export const draftStoreKey = (host: string, chat: string) => `${host}\u0000${chat}`

/** A chat's own draft: its profile and id ('new' before Hermes makes one). */
export const chatDraft = (profile: string | undefined, id: string | null | undefined) => `chat\u0000${profile ?? ''}\u0000${id ?? 'new'}`

/** Whether a draft id is a New Chat's, which never syncs. */
export const isNewChatDraftId = (id: string) => id === 'new' || id.startsWith('new\u0000')

/** The host, profile and chat a draft key names; null for a key that isn't a chat draft's. */
export function parseDraftKey(key: string): { host: string; profile: string; chatId: string } | null {
  const first = key.indexOf('\u0000')
  if (first <= 0) return null
  const host = key.slice(0, first)
  const rest = key.slice(first + 1)
  if (!rest.startsWith('chat\u0000')) return null
  const after = rest.slice('chat\u0000'.length)
  const sep = after.indexOf('\u0000')
  if (sep < 0) return null
  const profile = after.slice(0, sep)
  const chatId = after.slice(sep + 1)
  if (!chatId) return null
  return { host, profile: profile || 'default', chatId }
}

/** A draft cleared here; kept across quits so a clear reaches the host even after relaunch. */
export interface DraftClear {
  chatId: string
  profile: string
  at: number
}

export const draftClearsKey = (host: string) => `conduit.chatSync.draftClears.${host}`
const legacyDraftClearsKey = (host: string) => `conduit.chatSync.${host}.draftClears`

export function loadDraftClears(host: string): DraftClear[] {
  if (!host) return []
  try {
    const stored = localStorage.getItem(draftClearsKey(host)) ?? localStorage.getItem(legacyDraftClearsKey(host))
    const raw: unknown = JSON.parse(stored ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.flatMap((value): DraftClear[] => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const row = value as Record<string, unknown>
      if (typeof row.chatId !== 'string' || !row.chatId || typeof row.profile !== 'string' || typeof row.at !== 'number' || !Number.isFinite(row.at)) return []
      return [{ chatId: row.chatId, profile: row.profile || 'default', at: row.at }]
    })
  } catch {
    return []
  }
}

export function saveDraftClears(host: string, clears: readonly DraftClear[]): void {
  if (!host) return
  try {
    if (clears.length) localStorage.setItem(draftClearsKey(host), JSON.stringify(clears))
    else localStorage.removeItem(draftClearsKey(host))
    localStorage.removeItem(legacyDraftClearsKey(host))
  } catch {
    // Kept for this window only.
  }
}

export function recordDraftClear(host: string, profile: string, chatId: string, at: number): void {
  if (!host || !chatId || isNewChatDraftId(chatId)) return
  const name = profile || 'default'
  const kept = loadDraftClears(host).filter(clear => !(clear.chatId === chatId && clear.profile.toLowerCase() === name.toLowerCase()))
  kept.push({ chatId, profile: name, at })
  saveDraftClears(host, kept)
}

export function forgetDraftClear(host: string, profile: string, chatId: string): void {
  if (!host) return
  const name = (profile || 'default').toLowerCase()
  const kept = loadDraftClears(host)
  const next = kept.filter(clear => !(clear.chatId === chatId && clear.profile.toLowerCase() === name))
  if (next.length !== kept.length) saveDraftClears(host, next)
}

export function clearDraftClears(host: string): void {
  if (!host) return
  try {
    localStorage.removeItem(draftClearsKey(host))
    localStorage.removeItem(legacyDraftClearsKey(host))
  } catch {
    // Nothing to clear.
  }
}

/**
 * Two keys naming the same draft under another profile: the tab's New Chat key keeps its draft tab when a roster read
 * names the bot for a New Chat that was sent from while still bot-less, and a chat's id stays its own when a profile is
 * learned late. The words and the sends still out belong to that draft, so they follow the key (desktop#1130's review).
 */
export const sameDraftTab = (a: string, b: string) => a !== b && a.slice(a.lastIndexOf('\u0000')) === b.slice(b.lastIndexOf('\u0000'))

/**
 * The draft a send from a New Chat just made, for the composer to take over: only while that chat is the one open, so a
 * later chat switch never carries another chat's draft into it (desktop#1130). The profile comes from the open chat, the
 * one the composer keys by, so a claim can never name a key the composer isn't showing.
 */
export const claimedDraftKey = (claim: { id: string } | null, open: { id: string | null; profile?: string }): string | null =>
  claim && open.id === claim.id ? chatDraft(open.profile, claim.id) : null

/** A composer on screen, as the store reaches it. */
export interface ShownComposer {
  /** A failed send's words, put in after anything newer in its field (joinDrafts). */
  putBack: (draft: ComposerDraft) => void
  /** Words added where the caret is, or at the end. */
  typeIn: (words: string) => void
  /** New words from another window or the host, or an empty draft when the draft was cleared. */
  replace?: (draft: ComposerDraft) => void
}

/** The same words, files, references and reply, by value (ignoring identity of a fresh array), as the composer keeps them. */
function sameDraft(kept: ComposerDraft | undefined, draft: ComposerDraft): boolean {
  if (!kept) return isEmptyDraft(draft)
  const same = <T>(a: readonly T[] = [], b: readonly T[] = [], eq: (x: T, y: T) => boolean = (x, y) => x === y) =>
    a.length === b.length && a.every((item, at) => eq(item, b[at]!))
  const sameQuote = (a: ReplyReference, b: ReplyReference) =>
    a === b ||
    (a.author === b.author &&
      a.text === b.text &&
      (a.comment ?? '') === (b.comment ?? '') &&
      (a.source ?? '') === (b.source ?? '') &&
      (a.passage ?? false) === (b.passage ?? false) &&
      (a.at ?? 0) === (b.at ?? 0) &&
      (a.threadId ?? '') === (b.threadId ?? ''))
  const sameAttachment = (a: StagedAttachment, b: StagedAttachment) =>
    a === b ||
    (a.id === b.id &&
      a.name === b.name &&
      a.kind === b.kind &&
      a.mime === b.mime &&
      a.size === b.size &&
      (a.pastedText ?? '') === (b.pastedText ?? '') &&
      a.base64 === b.base64)
  const sameReference = (a: WorkspaceReference, b: WorkspaceReference) =>
    a === b || (a.id === b.id && a.path === b.path && a.name === b.name && a.kind === b.kind && (a.profile ?? '') === (b.profile ?? ''))
  return (
    kept.text === draft.text &&
    same(kept.quotes, draft.quotes, sameQuote) &&
    same(kept.attachments, draft.attachments, sameAttachment) &&
    same(kept.references, draft.references, sameReference)
  )
}

/** The same synced quote fields, ignoring device-local source, passage and at. */
function sameQuotes(a: readonly SyncedQuote[], b: readonly SyncedQuote[]): boolean {
  return a.length === b.length && a.every((quote, i) => quote.author === b[i]!.author && quote.text === b[i]!.text && (quote.comment ?? '') === (b[i]!.comment ?? ''))
}

/** Where drafts outlive a quit: the main process's list (main/composerDrafts.ts). */
export interface DraftDisk {
  read(): StoredDraftEntry[]
  /** Sends the changes; the ids of files whose bytes it couldn't keep come back. */
  send(changes: DraftChange[]): string[] | void
}

/** A second after the last keystroke, as the phone's store writes. */
const DISK_DELAY_MS = 1000

/**
 * The phone's ComposerDraftStore: the 12 most recently left drafts, newest last. With a disk they outlive a quit
 * (issue 4311): the store starts with the drafts kept there, and sends each change a second after the last one, a
 * file's bytes only the first time.
 */
export class DraftStore {
  private drafts = new Map<string, ComposerDraft>()
  /** When each draft's words last changed, in ms (0 for a draft kept before sync). */
  private timestamps = new Map<string, number>()
  /** The composers showing each draft now, newest last: words on their way back go to the one on screen, not the one they left. */
  private shown = new Map<string, ShownComposer[]>()
  /** Drafts changed since the last send to the disk. */
  private unsent = new Set<string>()
  /** When a draft was cleared here, so a stale disk drop can't beat a newer edit. */
  private dropTimes = new Map<string, number>()
  /** Files whose bytes the disk has: a draft names them by id from then on. */
  private onDisk = new WeakSet<StagedAttachment>()
  private listeners = new Set<(key: string) => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  constructor(
    private capacity = 12,
    private disk: DraftDisk | null = null,
    private now: () => number = Date.now
  ) {
    let kept: StoredDraftEntry[] = []
    try {
      const read: unknown = disk?.read()
      if (Array.isArray(read)) kept = read
    } catch {
      // Nothing kept to read: the store starts empty.
    }
    for (const { key, draft } of kept.slice(-Math.max(capacity, 0))) {
      const attachments = draft.attachments.flatMap((a): StagedAttachment[] => (a.base64 === undefined ? [] : [{ ...a, base64: a.base64 }]))
      for (const attachment of attachments) this.onDisk.add(attachment)
      const restored: ComposerDraft = { text: draft.text, attachments, ...(draft.references?.length ? { references: draft.references } : {}), quotes: draft.quotes }
      if (!isEmptyDraft(restored)) {
        this.drafts.set(key, restored)
        this.timestamps.set(key, typeof draft.updatedAt === 'number' && Number.isFinite(draft.updatedAt) && draft.updatedAt > 0 ? draft.updatedAt : 0)
      }
    }
  }

  /** Hears a draft whose words changed here (not one the host synced in). */
  onLocalChange(listener: (key: string) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  private notify(key: string): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(key)
      } catch {
        // A listener fails alone.
      }
    }
  }

  private changed(key: string): void {
    if (!this.disk) return
    this.unsent.add(key)
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), DISK_DELAY_MS)
  }

  private removePeerKey(key: string): void {
    this.drafts.delete(key)
    this.timestamps.delete(key)
  }

  /**
   * The kept draft whose words changed longest ago. Only a host record (`applyRemote`) evicts by this:
   * drafts left here or sent by a peer window evict in touch order instead (see `save`), because a host
   * timestamp can sit on either side of this clock.
   */
  private weakest(): { key: string; at: number } | null {
    let gone: string | null = null
    let oldest = Infinity
    for (const draftKey of this.drafts.keys()) {
      const at = this.timestamps.get(draftKey) ?? 0
      if (at < oldest) {
        oldest = at
        gone = draftKey
      }
    }
    return gone === null ? null : { key: gone, at: oldest }
  }

  /** Puts a peer or host draft into the composer showing it, if any. */
  private replaceShown(key: string, draft: ComposerDraft): void {
    const list = this.shown.get(key)
    if (!list?.length) return
    for (const composer of [...list]) {
      if (!composer.replace) continue
      try {
        composer.replace({
          text: draft.text,
          attachments: [...draft.attachments],
          ...(draft.references?.length ? { references: [...draft.references] } : {}),
          quotes: draft.quotes.map(quote => ({ ...quote }))
        })
      } catch {
        // A composer fails alone.
      }
    }
  }

  private stored(key: string, draft: ComposerDraft): StoredDraft {
    const updatedAt = this.timestamps.get(key) ?? 0
    return {
      text: draft.text,
      attachments: draft.attachments.map(attachment => {
        const { base64, ...rest } = attachment
        if (this.onDisk.has(attachment)) return rest
        this.onDisk.add(attachment)
        return { ...rest, base64 }
      }),
      ...(draft.references?.length ? { references: draft.references } : {}),
      quotes: draft.quotes,
      updatedAt
    }
  }

  /** Sends what changed now: a window closing, a sign-out, or a second after the last change. */
  flush(then: DraftChange[] = []): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (!this.disk) return
    const changes = [...this.unsent].map((key): DraftChange => {
      const draft = this.drafts.get(key)
      if (draft) return { kind: 'set', key, draft: this.stored(key, draft) }
      const at = this.dropTimes.get(key)
      return { kind: 'drop', key, ...(at !== undefined ? { at } : {}) }
    })
    this.unsent.clear()
    changes.push(...then)
    if (!changes.length) return
    let unkept: string[] = []
    try {
      unkept = this.disk.send(changes) ?? []
    } catch {
      // The main process is gone (the window is closing): nothing more to keep.
      return
    }
    // A file the main process couldn't write (a full disk) is sent again with the next change, not named by id.
    if (unkept.length) this.forgot(unkept)
  }

  /**
   * The main process couldn't keep these files' bytes: their drafts go back into the queue, so the next flush sends
   * them again. No timer is armed, so a full disk is retried once on the next natural flush (a quit's included) and
   * doesn't spin; before, the ids were only gone from the on-disk set and a quit right after the failed write lost
   * the file for good.
   */
  private forgot(ids: string[]): void {
    const gone = new Set(ids)
    for (const [key, draft] of this.drafts) {
      let missed = false
      for (const attachment of draft.attachments) {
        if (!gone.has(attachment.id)) continue
        this.onDisk.delete(attachment)
        missed = true
      }
      if (missed) this.unsent.add(key)
    }
  }

  /**
   * A composer shows this draft until the returned call. Words coming back to it (a failed send, a dictation's
   * transcript) reach it here, whichever composer they left: that one may have closed or been replaced since (desktop#1112).
   */
  show(key: string, composer: ShownComposer): () => void {
    const list = this.shown.get(key) ?? []
    list.push(composer)
    this.shown.set(key, list)
    return () => {
      const now = this.shown.get(key)
      if (!now) return
      const at = now.lastIndexOf(composer)
      if (at >= 0) now.splice(at, 1)
      if (!now.length) this.shown.delete(key)
    }
  }

  /**
   * A send that didn't go comes back to its chat's draft, never resent: into the composer showing that chat now, or kept
   * for it when none is. Something newer typed or kept there stays as it is, and the words follow it.
   */
  giveBack(key: string, draft: ComposerDraft): void {
    if (isEmptyDraft(draft)) return
    const composer = this.shown.get(key)?.at(-1)
    if (composer) composer.putBack(draft)
    else this.save(key, joinDrafts(this.drafts.get(key) ?? { text: '', attachments: [], quotes: [] }, draft))
  }

  /**
   * A New Chat got its id: its draft belongs to the chat now, and the New Chat's own key stays empty, so the tab's next
   * one starts blank (desktop#1130). Anything already kept for the chat follows the newer words here.
   */
  carry(from: string, to: string): ComposerDraft | null {
    if (from === to) return this.peek(to)
    const moved = this.drafts.get(from)
    if (!moved) return this.peek(to)
    const movedAt = this.timestamps.get(from) ?? 0
    this.drafts.delete(from)
    this.timestamps.delete(from)
    this.dropTimes.set(from, movedAt)
    this.changed(from)
    this.save(to, joinDrafts(moved, this.drafts.get(to) ?? { text: '', attachments: [], quotes: [] }))
    return this.peek(to)
  }

  /** A dictation's words join its chat's draft: typed into the composer showing it, or added to the kept draft. */
  addWords(key: string, words: string): void {
    if (!words) return
    const composer = this.shown.get(key)?.at(-1)
    if (composer) return composer.typeIn(words)
    const kept = this.drafts.get(key) ?? { text: '', attachments: [], quotes: [] }
    this.save(key, { ...kept, text: kept.text ? `${kept.text} ${words}` : words })
  }

  /** Keeps a draft (an empty one drops what was kept). A local edit bumps its time unless the words are the same. */
  save(key: string, draft: ComposerDraft): void {
    const prev = this.drafts.get(key)
    const empty = isEmptyDraft(draft)
    // A chat opened again puts its kept draft back as it was: nothing for the disk to write.
    if (sameDraft(prev, draft)) {
      this.drafts.delete(key)
      if (empty || this.capacity <= 0) {
        this.timestamps.delete(key)
        return
      }
      // Leaving a chat again makes its draft the newest, keeping its time.
      this.drafts.set(key, {
        ...draft,
        attachments: [...draft.attachments],
        ...(draft.references?.length ? { references: [...draft.references] } : {})
      })
      return
    }
    // Never move backwards under a host timestamp ahead of this clock: the
    // next local edit stays newer than the copy it replaces.
    const at = Math.max(this.now(), (this.timestamps.get(key) ?? 0) + 1)
    const parsed = parseDraftKey(key)
    const real = parsed && !isNewChatDraftId(parsed.chatId) ? parsed : null
    if (empty || this.capacity <= 0) {
      // Clearing the words is a tombstone other devices hear of; an eviction or sign-out never does.
      if (prev && empty && real) recordDraftClear(real.host, real.profile, real.chatId, at)
      this.drafts.delete(key)
      this.timestamps.delete(key)
      if (prev) this.dropTimes.set(key, at)
      this.changed(key)
      if (prev) this.notify(key)
      return
    }
    // A new edit takes back a clear this computer kept for the chat.
    if (real && !prev) forgetDraftClear(real.host, real.profile, real.chatId)
    this.dropTimes.delete(key)
    this.drafts.delete(key)
    this.drafts.set(key, {
      ...draft,
      attachments: [...draft.attachments],
      ...(draft.references?.length ? { references: [...draft.references] } : {})
    })
    this.timestamps.set(key, at)
    // Touch order, not the words' timestamps: the 12 most recently left drafts are kept (the phone's),
    // and leaving a chat again makes its draft the newest while keeping its time.
    while (this.drafts.size > this.capacity) {
      const gone = this.drafts.keys().next().value as string
      this.drafts.delete(gone)
      this.timestamps.delete(gone)
      // An eviction is not a clear: don't leave a pending at-less drop behind.
      this.unsent.delete(gone)
    }
    this.changed(key)
    this.notify(key)
  }

  peek(key: string): ComposerDraft | null {
    return this.drafts.get(key) ?? null
  }

  /** When this draft's words last changed, in ms (0 for one kept before sync). */
  updatedAtOf(key: string): number {
    return this.timestamps.get(key) ?? 0
  }

  /** Every real chat draft kept for `host`, for the sync merge. */
  draftsForHost(host: string): { key: string; profile: string; chatId: string; draft: ComposerDraft; updatedAt: number }[] {
    return [...this.drafts].flatMap(entry => {
      const [key, draft] = entry
      const parsed = parseDraftKey(key)
      if (!parsed || parsed.host !== host || isNewChatDraftId(parsed.chatId)) return []
      return [{ key, profile: parsed.profile, chatId: parsed.chatId, draft, updatedAt: this.timestamps.get(key) ?? 0 }]
    })
  }

  /**
   * Another window's change to the main process's kept drafts: a pop-out chat's typing, clear, sign-out or host move.
   * Applies it to this window's store and any open composer without writing the disk back, and tells sync listeners
   * so the main window uploads a pop-out's local edit (never a host-applied one: the sender is skipped by the main
   * process, and `applyRemote` doesn't notify).
   */
  applyPeerChanges(changes: readonly DraftChange[]): void {
    for (const change of changes) {
      if (change.kind === 'set') {
        // A newer local edit here (another window typing) isn't replaced by an
        // older change; its flush uploads and the main process keeps the newer.
        const incomingAt = change.draft.updatedAt ?? 0
        if ((this.timestamps.get(change.key) ?? 0) > incomingAt) continue
        const clearedAt = this.dropTimes.get(change.key)
        if (clearedAt !== undefined && incomingAt <= clearedAt) continue
        this.dropTimes.delete(change.key)
        const prev = this.drafts.get(change.key)
        const draft: ComposerDraft = {
          text: change.draft.text,
          attachments: change.draft.attachments.flatMap(attachment => {
            const existing = prev?.attachments.find(entry => entry.id === attachment.id)
            if (existing) return [existing]
            if (attachment.base64 === undefined) return []
            return [{ ...attachment, base64: attachment.base64 }]
          }),
          ...(change.draft.references?.length ? { references: change.draft.references } : {}),
          quotes: change.draft.quotes
        }
        if (isEmptyDraft(draft)) {
          this.removePeerKey(change.key)
          this.replaceShown(change.key, { text: '', attachments: [], quotes: [] })
          this.notify(change.key)
          continue
        }
        for (const attachment of draft.attachments) this.onDisk.add(attachment)
        this.drafts.delete(change.key)
        this.drafts.set(change.key, draft)
        this.timestamps.set(change.key, incomingAt > 0 ? incomingAt : 0)
        // Touch order as in `save`: the draft just received is this window's newest, whatever time the
        // other window's clock stamped it with; only a host record evicts by time (`weakest`).
        while (this.drafts.size > this.capacity) {
          const gone = this.drafts.keys().next().value as string
          this.removePeerKey(gone)
          this.unsent.delete(gone)
        }
        this.replaceShown(change.key, draft)
        this.notify(change.key)
      } else if (change.kind === 'drop') {
        // A clear older than a newer local edit here doesn't drop the words
        // the person is still typing; their next save keeps and uploads them.
        if (change.at === undefined && this.drafts.has(change.key)) continue
        if (change.at !== undefined && (this.timestamps.get(change.key) ?? 0) > change.at) continue
        const clearedAt = this.dropTimes.get(change.key)
        if (clearedAt !== undefined && change.at !== undefined && change.at < clearedAt) continue
        if (change.at !== undefined) this.dropTimes.set(change.key, Math.max(clearedAt ?? 0, change.at))
        this.removePeerKey(change.key)
        this.replaceShown(change.key, { text: '', attachments: [], quotes: [] })
        this.notify(change.key)
      } else if (change.kind === 'dropHost') {
        for (const key of [...this.drafts.keys()]) {
          if (!key.startsWith(`${change.host}\u0000`)) continue
          this.removePeerKey(key)
          this.replaceShown(key, { text: '', attachments: [], quotes: [] })
        }
        for (const key of [...this.dropTimes.keys()]) if (key.startsWith(`${change.host}\u0000`)) this.dropTimes.delete(key)
        for (const key of [...this.unsent]) if (key.startsWith(`${change.host}\u0000`)) this.unsent.delete(key)
      } else if (change.kind === 'moveHost' && change.from !== change.to) {
        for (const key of [...this.drafts.keys()]) {
          if (!key.startsWith(`${change.from}\u0000`)) continue
          const draft = this.drafts.get(key)
          const at = this.timestamps.get(key)
          this.removePeerKey(key)
          if (!draft) continue
          const next = `${change.to}\u0000${key.slice(change.from.length + 1)}`
          this.drafts.set(next, draft)
          if (at !== undefined) this.timestamps.set(next, at)
        }
        for (const key of [...this.dropTimes.keys()]) {
          if (!key.startsWith(`${change.from}\u0000`)) continue
          const at = this.dropTimes.get(key)
          this.dropTimes.delete(key)
          if (at !== undefined) this.dropTimes.set(`${change.to}\u0000${key.slice(change.from.length + 1)}`, at)
        }
        for (const key of [...this.unsent]) {
          if (!key.startsWith(`${change.from}\u0000`)) continue
          this.unsent.delete(key)
          this.unsent.add(`${change.to}\u0000${key.slice(change.from.length + 1)}`)
        }
      }
    }
  }

  /**
   * Words the host has: replaces the draft's synced words and quotes with the host's, keeping this device's
   * attachments and workspace references; a tombstone drops the whole draft. An open composer showing this chat
   * takes the newer words or clear too, so closing it can't put the old draft back. Never marks a local edit.
   */
  applyRemote(key: string, record: SyncDraftRecord): boolean {
    const parsed = parseDraftKey(key)
    const real = parsed && !isNewChatDraftId(parsed.chatId) ? parsed : null
    const forget = () => {
      if (real) forgetDraftClear(real.host, real.profile, real.chatId)
    }
    const prev = this.drafts.get(key)
    if ('cleared' in record && record.cleared) {
      forget()
      if (!prev) return false
      this.drafts.delete(key)
      this.timestamps.delete(key)
      this.dropTimes.set(key, record.updatedAt)
      this.changed(key)
      this.replaceShown(key, { text: '', attachments: [], quotes: [] })
      this.flush()
      return true
    }
    if ('cleared' in record) return false
    if (record.text === '' && record.quotes.length === 0) return false
    const same = !!prev && prev.text === record.text && sameQuotes(prev.quotes, record.quotes)
    if (same && this.updatedAtOf(key) === record.updatedAt) {
      forget()
      return false
    }
    if (this.capacity <= 0) return false
    const next: ComposerDraft = prev
      ? {
          ...prev,
          text: record.text,
          quotes: same ? prev.quotes : record.quotes.map(quote => ({ ...quote })),
          attachments: [...prev.attachments],
          ...(prev.references?.length ? { references: [...prev.references] } : {})
        }
      : { text: record.text, attachments: [], quotes: record.quotes.map(quote => ({ ...quote })) }
    if (isEmptyDraft(next)) return false
    if (!this.drafts.has(key) && this.drafts.size >= this.capacity) {
      const oldest = this.weakest()
      if (!oldest || record.updatedAt <= oldest.at) return false
    }
    this.dropTimes.delete(key)
    // One write, before the eviction loop: the draft just inserted must not read as the weakest.
    this.timestamps.set(key, record.updatedAt)
    if (!same) {
      this.drafts.delete(key)
      this.drafts.set(key, next)
      while (this.drafts.size > this.capacity) {
        const gone = this.weakest()
        if (!gone) break
        this.removePeerKey(gone.key)
        this.unsent.delete(gone.key)
      }
    }
    this.changed(key)
    if (!same) {
      this.replaceShown(key, next)
      this.flush()
    }
    forget()
    return true
  }

  /** A host signed out: its drafts go, without clearing other devices' drafts. */
  dropHost(host: string): void {
    for (const key of [...this.drafts.keys()])
      if (key.startsWith(`${host}\u0000`)) {
        this.drafts.delete(key)
        this.timestamps.delete(key)
      }
    for (const key of [...this.unsent]) if (key.startsWith(`${host}\u0000`)) this.unsent.delete(key)
    clearDraftClears(host)
    // Every window's drafts for it go, the ones only another window kept included.
    this.flush([{ kind: 'dropHost', host }])
  }

  /** Edit Connection moved a host to a new address: its drafts go with it, without clearing other devices' drafts. */
  moveHost(from: string, to: string): void {
    if (from === to) return
    // Clears kept under the old address move with the host too.
    const oldClears = loadDraftClears(from)
    if (oldClears.length) {
      const merged = new Map(loadDraftClears(to).map(clear => [`${clear.chatId}\u0000${clear.profile.toLowerCase()}`, clear]))
      for (const clear of oldClears) {
        const name = `${clear.chatId}\u0000${clear.profile.toLowerCase()}`
        const existing = merged.get(name)
        if (!existing || clear.at > existing.at) merged.set(name, clear)
      }
      saveDraftClears(to, [...merged.values()])
      clearDraftClears(from)
    }
    // What this window changed goes under the old address first, so the move carries it.
    this.flush([{ kind: 'moveHost', from, to }])
    for (const [key, draft] of [...this.drafts]) {
      if (!key.startsWith(`${from}\u0000`)) continue
      this.drafts.delete(key)
      const next = `${to}\u0000${key.slice(from.length + 1)}`
      this.drafts.set(next, draft)
      const at = this.timestamps.get(key)
      this.timestamps.delete(key)
      if (at !== undefined) this.timestamps.set(next, at)
    }
    // A draft waiting to be sent again follows the host too, or the retry names the address the move already left and
    // the moved draft's file is lost at the next quit (desktop#1588).
    for (const key of [...this.unsent]) {
      if (!key.startsWith(`${from}\u0000`)) continue
      this.unsent.delete(key)
      this.unsent.add(`${to}\u0000${key.slice(from.length + 1)}`)
    }
    for (const key of [...this.dropTimes.keys()]) {
      if (!key.startsWith(`${from}\u0000`)) continue
      const at = this.dropTimes.get(key)
      this.dropTimes.delete(key)
      if (at !== undefined) this.dropTimes.set(`${to}\u0000${key.slice(from.length + 1)}`, at)
    }
  }

  get size(): number {
    return this.drafts.size
  }
}

/** The main process's list, when this window has one (not in tests, not in the website's demo). */
function mainProcessDisk(): DraftDisk | null {
  const api = (
    globalThis as {
      conduit?: { composerDrafts?: () => StoredDraftEntry[]; changeComposerDrafts?: (changes: DraftChange[]) => string[] | void }
    }
  ).conduit
  if (!api?.composerDrafts || !api.changeComposerDrafts) return null
  const read = api.composerDrafts
  const send = api.changeComposerDrafts
  return { read: () => read(), send: changes => send(changes) }
}

export const composerDrafts = new DraftStore(12, mainProcessDisk())

// Every window takes the main process's merged changes, so a pop-out's words reach sync and the host's clear or
// newer words reach an open pop-out composer.
const conduits = (globalThis as { conduit?: { onComposerDraftsChanged?: (listener: (changes: DraftChange[]) => void) => () => void } }).conduit
if (conduits?.onComposerDraftsChanged) {
  conduits.onComposerDraftsChanged(changes => composerDrafts.applyPeerChanges(changes))
}

// A window closing or reloading sends its last keystrokes rather than wait out the second.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => composerDrafts.flush())
  window.addEventListener('beforeunload', () => composerDrafts.flush())
}
