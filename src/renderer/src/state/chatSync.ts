/**
 * Composer drafts and starred chats across devices, after the phone's
 * ChatSync: the host keeps a newest-wins record per chat per profile at
 * `/chats/sync`, and this computer merges its local marks and drafts with it.
 * Drafts carry their words and quotes only (attachments and workspace
 * references stay here); clearing a draft leaves a tombstone so other devices
 * clear theirs too, and a newer edit takes the tombstone back.
 */
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react'
import type { ChatRow } from './chats'
import { migrateStarKeys, mergeStars, type ChatMarks, type StarSyncRecord } from './chatMarks'
import {
  chatDraft,
  draftStoreKey,
  forgetDraftClear,
  isNewChatDraftId,
  loadDraftClears,
  parseDraftKey,
  syncedQuotes,
  type DraftClear,
  type DraftStore,
  type SyncedQuote,
  type SyncDraftRecord
} from './composerDrafts'
import { DEVICE_NAME, installationId } from './pinnedOrder'

export const CHAT_SYNC_CAPABILITY = 'chat-sync'
export const CHAT_SYNC_PATH = '/api/plugins/conduit_push/chats/sync'
/** How long after a local change the sync goes out. */
export const CHAT_SYNC_DEBOUNCE_MS = 1_500
/** A light poll while connected, so another device's change arrives. */
export const CHAT_SYNC_POLL_MS = 30_000

/** A profile's sync route; the default profile takes no query, like conduit-prefs. */
export const syncPath = (profile?: string | null) =>
  profile && profile !== 'default' ? `${CHAT_SYNC_PATH}?profile=${encodeURIComponent(profile)}` : CHAT_SYNC_PATH

type Http = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>

/** A timestamp the host sent: epoch milliseconds, zero for an edit kept before sync. */
const timestamp = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
const obj = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

function parseQuote(raw: unknown): SyncedQuote | null {
  const q = obj(raw)
  if (!q || typeof q.author !== 'string' || typeof q.text !== 'string') return null
  return { author: q.author, text: q.text, ...(typeof q.comment === 'string' && q.comment ? { comment: q.comment } : {}) }
}

/** The route's answer, or null when it isn't one (an older plugin, a refusal, a broken reply). */
export function parseSyncSnapshot(raw: unknown): {
  drafts: Record<string, SyncDraftRecord>
  stars: Record<string, StarSyncRecord>
} | null {
  const body = obj(raw)
  if (!body || body.ok !== true) return null
  const rawDrafts = obj(body.drafts)
  const rawStars = obj(body.stars)
  if (!rawDrafts || !rawStars) return null
  const drafts: Record<string, SyncDraftRecord> = {}
  for (const [chatId, value] of Object.entries(rawDrafts)) {
    if (!chatId || isNewChatDraftId(chatId)) continue
    const row = obj(value)
    if (!row || !timestamp(row.updated_at)) continue
    if (row.cleared === true) {
      drafts[chatId] = { cleared: true, updatedAt: row.updated_at }
      continue
    }
    if (typeof row.text !== 'string') continue
    const quotes = Array.isArray(row.quotes) ? row.quotes.map(parseQuote).filter((q): q is SyncedQuote => q !== null) : []
    if (row.text === '' && quotes.length === 0) continue
    drafts[chatId] = { text: row.text, quotes, updatedAt: row.updated_at }
  }
  const stars: Record<string, StarSyncRecord> = {}
  for (const [chatId, value] of Object.entries(rawStars)) {
    if (!chatId) continue
    const row = obj(value)
    if (!row || typeof row.starred !== 'boolean' || !timestamp(row.updated_at)) continue
    stars[chatId] = { starred: row.starred, updatedAt: row.updated_at }
  }
  return { drafts, stars }
}

/** One local draft as mergeDrafts sees it. */
export interface LocalDraftSync {
  key: string
  profile: string
  chatId: string
  text: string
  quotes: SyncedQuote[]
  updatedAt: number
  /** Whether it has words or quotes to sync (a files-only draft stays here). */
  syncable: boolean
}

export interface DraftMergePlan {
  /** Local drafts and tombstones newer than the host, or host lacks the chat. */
  uploads: Record<string, SyncDraftRecord>
  /** Host records newer than this computer's, to apply. */
  applies: { chatId: string; record: SyncDraftRecord; key?: string }[]
  /** Local tombstones the host's newer record (or a newer local edit) takes back. */
  forget: string[]
}

/** Newest edit per chat wins for drafts and tombstones, scoped to one profile. */
export function mergeDrafts(
  profile: string,
  local: readonly LocalDraftSync[],
  clears: readonly DraftClear[],
  host: Readonly<Record<string, SyncDraftRecord>>
): DraftMergePlan {
  const wanted = (profile || 'default').toLowerCase()
  const mine = new Map<string, LocalDraftSync>()
  for (const entry of local) {
    if (!entry.chatId || isNewChatDraftId(entry.chatId)) continue
    if ((entry.profile || 'default').toLowerCase() !== wanted) continue
    mine.set(entry.chatId, entry)
  }
  const cleared = new Map<string, number>()
  for (const clear of clears) {
    if (!clear.chatId || isNewChatDraftId(clear.chatId)) continue
    if ((clear.profile || 'default').toLowerCase() !== wanted) continue
    const prev = cleared.get(clear.chatId)
    if (prev === undefined || clear.at > prev) cleared.set(clear.chatId, clear.at)
  }
  const theirs = new Map<string, SyncDraftRecord>()
  for (const [chatId, record] of Object.entries(host)) if (chatId && !isNewChatDraftId(chatId)) theirs.set(chatId, record)
  const uploads: Record<string, SyncDraftRecord> = {}
  const applies: DraftMergePlan['applies'] = []
  const forgot = new Set<string>()
  const ids = new Set([...mine.keys(), ...cleared.keys(), ...theirs.keys()])
  for (const chatId of ids) {
    const draft = mine.get(chatId)
    const clearAt = cleared.get(chatId)
    const hostRecord = theirs.get(chatId)
    type Candidate = { kind: 'clear' | 'draft' | 'localOnly'; at: number }
    let cand: Candidate | undefined
    if (draft && clearAt !== undefined && clearAt > draft.updatedAt) {
      cand = { kind: 'clear', at: clearAt }
    } else if (draft) {
      if (clearAt !== undefined) forgot.add(chatId)
      cand = { kind: draft.syncable ? 'draft' : 'localOnly', at: draft.updatedAt }
    } else if (clearAt !== undefined) {
      cand = { kind: 'clear', at: clearAt }
    }
    const upload = (candidate: Candidate) => {
      if (candidate.kind === 'localOnly') return
      if (candidate.kind === 'clear') uploads[chatId] = { cleared: true, updatedAt: candidate.at }
      else if (draft) uploads[chatId] = { text: draft.text, quotes: syncedQuotes(draft.quotes), updatedAt: candidate.at }
    }
    if (cand) {
      if (!hostRecord || cand.at > hostRecord.updatedAt) {
        upload(cand)
        continue
      }
      const hostClears = 'cleared' in hostRecord && hostRecord.cleared
      if (!hostClears) {
        applies.push({ chatId, record: hostRecord, ...(draft ? { key: draft.key } : {}) })
      } else if (draft) {
        applies.push({ chatId, record: hostRecord, key: draft.key })
      }
      if (clearAt !== undefined) forgot.add(chatId)
    } else if (hostRecord) {
      const hostClears = 'cleared' in hostRecord && hostRecord.cleared
      if (!hostClears) applies.push({ chatId, record: hostRecord })
    }
  }
  return { uploads, applies, forget: [...forgot] }
}

/** Every profile with a chat, mark, draft or tombstone on `host`, plus the one selected. */
export function chatSyncProfiles(
  host: string,
  rows: readonly ChatRow[],
  marks: ChatMarks,
  store: DraftStore,
  selectedProfile?: string | null
): string[] {
  const found = new Map<string, string>()
  const add = (profile?: string | null) => {
    const name = profile || 'default'
    const key = name.toLowerCase()
    if (!found.has(key)) found.set(key, name)
  }
  add(selectedProfile ?? 'default')
  for (const row of rows) add(row.profile)
  for (const key of [...marks.stars, ...marks.unread, ...Object.keys(marks.seen), ...Object.keys(marks.starTimes ?? {})]) {
    const tab = key.indexOf('\t')
    if (tab > 0) add(key.slice(0, tab))
  }
  if (host) {
    for (const entry of store.draftsForHost(host)) add(entry.profile)
    for (const clear of loadDraftClears(host)) add(clear.profile)
  }
  return [...found.values()].sort()
}

export interface SyncChatsContext {
  host: string
  http: Http
  store: DraftStore
  marksRef: MutableRefObject<ChatMarks>
  applyMarks: (next: ChatMarks) => void
  rows: readonly ChatRow[]
  selectedProfile?: string | null
  isCurrent?: () => boolean
}

function wireDraft(record: SyncDraftRecord) {
  if ('cleared' in record) return { cleared: true as const, updated_at: record.updatedAt }
  return { text: record.text, quotes: record.quotes, updated_at: record.updatedAt }
}

/** The POST body for this profile's older uploads, or null when there's nothing to send. */
function uploadBody(starUploads: Record<string, StarSyncRecord>, draftUploads: Record<string, SyncDraftRecord>) {
  const stars = Object.fromEntries(Object.entries(starUploads).map(([chatId, star]) => [chatId, { starred: star.starred, updated_at: star.updatedAt }]))
  const drafts = Object.fromEntries(Object.entries(draftUploads).map(([chatId, draft]) => [chatId, wireDraft(draft)]))
  if (!Object.keys(stars).length && !Object.keys(drafts).length) return null
  return {
    installation_id: installationId(),
    device: DEVICE_NAME,
    ...(Object.keys(drafts).length ? { drafts } : {}),
    ...(Object.keys(stars).length ? { stars } : {})
  }
}

function planDrafts(ctx: SyncChatsContext, host: string, profile: string, hostDrafts: Record<string, SyncDraftRecord>): DraftMergePlan {
  const local: LocalDraftSync[] = ctx.store.draftsForHost(host).map(entry => ({
    key: entry.key,
    profile: entry.profile,
    chatId: entry.chatId,
    text: entry.draft.text,
    quotes: syncedQuotes(entry.draft.quotes),
    updatedAt: entry.updatedAt,
    syncable: entry.draft.text !== '' || entry.draft.quotes.length > 0
  }))
  return mergeDrafts(profile, local, loadDraftClears(host), hostDrafts)
}

function applyDraftPlan(plan: DraftMergePlan, host: string, profile: string, store: DraftStore): void {
  for (const chatId of plan.forget) forgetDraftClear(host, profile, chatId)
  for (const apply of plan.applies) {
    const key = apply.key ?? draftStoreKey(host, chatDraft(profile, apply.chatId))
    // An open composer takes the newer words or clear too: a newer edit here uploads instead, and the store
    // updates the field so closing it can't put the old draft back.
    store.applyRemote(key, apply.record)
  }
}

/** One merge with a host snapshot: apply its newer records, and return this computer's older uploads. */
function mergeSnapshot(ctx: SyncChatsContext, profile: string, snapshot: NonNullable<ReturnType<typeof parseSyncSnapshot>>) {
  const starPlan = mergeStars(ctx.marksRef.current, profile, snapshot.stars)
  if (starPlan.marks !== ctx.marksRef.current) {
    ctx.applyMarks(starPlan.marks)
    ctx.marksRef.current = starPlan.marks
  }
  const draftPlan = planDrafts(ctx, ctx.host, profile, snapshot.drafts)
  applyDraftPlan(draftPlan, ctx.host, profile, ctx.store)
  return { starUploads: starPlan.uploads, draftUploads: draftPlan.uploads }
}

async function syncProfile(ctx: SyncChatsContext, profile: string, isCurrent: () => boolean): Promise<void> {
  let raw: unknown
  try {
    raw = await ctx.http('GET', syncPath(profile))
  } catch {
    return
  }
  if (!isCurrent()) return
  const snapshot = parseSyncSnapshot(raw)
  if (!snapshot) return
  const uploads = mergeSnapshot(ctx, profile, snapshot)
  const body = uploadBody(uploads.starUploads, uploads.draftUploads)
  if (!body || !isCurrent()) return
  let postedRaw: unknown
  try {
    postedRaw = await ctx.http('POST', syncPath(profile), body)
  } catch {
    // Local timestamps stay, so the next sync uploads them again.
    return
  }
  if (!isCurrent()) return
  const posted = parseSyncSnapshot(postedRaw)
  if (!posted) return
  mergeSnapshot(ctx, profile, posted)
}

/** One full sync of the active host: each profile's snapshot, merge and upload. */
export async function syncChatsOnce(ctx: SyncChatsContext): Promise<void> {
  if (!ctx.host) return
  const isCurrent = () => !ctx.isCurrent || ctx.isCurrent()
  const migrated = migrateStarKeys(ctx.marksRef.current, ctx.rows)
  if (migrated !== ctx.marksRef.current) {
    ctx.applyMarks(migrated)
    ctx.marksRef.current = migrated
  }
  const profiles = chatSyncProfiles(ctx.host, ctx.rows, ctx.marksRef.current, ctx.store, ctx.selectedProfile)
  await Promise.all(profiles.map(profile => syncProfile(ctx, profile, isCurrent)))
}

export interface UseChatSyncOptions {
  host: string
  connected: boolean
  available: boolean
  http: Http
  rows: readonly ChatRow[]
  selectedProfile?: string | null
  store: DraftStore
  marks: ChatMarks
  marksRef: MutableRefObject<ChatMarks>
  applyMarks: (next: ChatMarks) => void
}

/**
 * Keeps stars and drafts in step with the host while connected and the
 * notifier reports `chat-sync`: on connect, 1.5s after a local change, on
 * window focus, and every 30s; one run at a time.
 */
export function useChatSync(options: UseChatSyncOptions): void {
  const { host, connected, available, http, rows, selectedProfile, store, marks, marksRef, applyMarks } = options
  const hostRef = useRef(host)
  hostRef.current = host
  const connectedRef = useRef(connected)
  connectedRef.current = connected
  const availableRef = useRef(available)
  availableRef.current = available
  const httpRef = useRef(http)
  httpRef.current = http
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const selectedRef = useRef(selectedProfile)
  selectedRef.current = selectedProfile
  const storeRef = useRef(store)
  storeRef.current = store
  const applyMarksRef = useRef(applyMarks)
  applyMarksRef.current = applyMarks
  const aliveRef = useRef(true)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const runningRef = useRef(false)
  const againRef = useRef(false)
  const remoteApplied = useRef<ChatMarks | null>(null)
  const prevMarks = useRef(marks)
  const runRef = useRef<() => Promise<void>>(async () => undefined)
  const scheduleRef = useRef<(delay: number) => void>(() => undefined)

  const run = useCallback(async () => {
    const runHost = hostRef.current
    if (!runHost || !connectedRef.current || !availableRef.current) return
    if (runningRef.current) {
      againRef.current = true
      return
    }
    runningRef.current = true
    const isCurrent = () => aliveRef.current && hostRef.current === runHost && connectedRef.current && availableRef.current
    try {
      await syncChatsOnce({
        host: runHost,
        http: (method, path, body) => {
          if (!isCurrent()) return Promise.reject(new Error('stale chat sync'))
          return httpRef.current(method, path, body)
        },
        store: storeRef.current,
        marksRef,
        applyMarks: next => {
          remoteApplied.current = next
          applyMarksRef.current(next)
        },
        rows: rowsRef.current,
        selectedProfile: selectedRef.current,
        isCurrent
      })
    } catch {
      // Kept for the next sync.
    } finally {
      runningRef.current = false
      if (againRef.current) {
        againRef.current = false
        if (aliveRef.current) scheduleRef.current(0)
      }
    }
  }, [marksRef])
  runRef.current = run

  const schedule = useCallback((delay: number) => {
    if (!connectedRef.current || !availableRef.current || !hostRef.current) return
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      void runRef.current()
    }, delay)
  }, [])
  scheduleRef.current = schedule

  // A changed host drops what was pending for the last one.
  useEffect(() => {
    againRef.current = false
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = null
  }, [host])

  // Connect and a notifier that now reports `chat-sync`: sync at once.
  useEffect(() => {
    if (!connected || !available || !host) return
    schedule(0)
  }, [connected, available, host, schedule])

  // A local mark change syncs soon; one the host just applied is left alone.
  useEffect(() => {
    const changed = prevMarks.current !== marks
    prevMarks.current = marks
    if (!changed) return
    if (remoteApplied.current === marks) {
      remoteApplied.current = null
      return
    }
    if (!connected || !available || !host) return
    schedule(CHAT_SYNC_DEBOUNCE_MS)
  }, [marks, connected, available, host, schedule])

  // A local draft change syncs soon; synced-in drafts never mark one.
  useEffect(() => {
    const off = store.onLocalChange(key => {
      if (!connectedRef.current || !availableRef.current || !hostRef.current) return
      const parsed = parseDraftKey(key)
      if (!parsed || parsed.host !== hostRef.current || isNewChatDraftId(parsed.chatId)) return
      schedule(CHAT_SYNC_DEBOUNCE_MS)
    })
    return off
  }, [store, schedule])

  // Back in the window: pick up the phone's changes.
  useEffect(() => {
    const onFocus = () => {
      if (connectedRef.current && availableRef.current && hostRef.current) schedule(0)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [schedule])

  useEffect(() => {
    if (!connected || !available || !host) return
    const id = setInterval(() => schedule(0), CHAT_SYNC_POLL_MS)
    return () => clearInterval(id)
  }, [connected, available, host, schedule])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])
}
