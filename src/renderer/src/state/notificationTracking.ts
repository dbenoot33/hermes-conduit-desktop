/**
 * Local system notifications shown by this window, kept by tag and metadata
 * so a read, an answer, a remote clear or a waiting-list reconcile can close
 * them (`Notification.close()`), as the iPhone clears delivered notifications
 * (contract §3; desktop#4140).
 */
import { scopeMatches, type NotificationScope } from './notificationScope'
import type { ShownNotification } from './systemNotification'

export type NotificationKind = 'completion' | 'waiting' | 'other'

export interface NotificationMeta {
  tag: string
  kind: NotificationKind
  /** The chat's ids (live, stored, waiting row ids), for a read or a completion clear. */
  sessionIds?: string[]
  /** The clarify/approval request id, for a waiting clear. */
  requestId?: string
  shownAt: number
  /** A group room this notification belongs to, when the plugin names one. */
  room?: string
  host?: string
  profile?: string
}

export interface TrackedNotification extends NotificationMeta {
  notification: ShownNotification
}

/** A clear event as the plugin's `/notifications/clears` route reports it. */
export interface NotificationClearItem {
  seq?: number
  at?: number
  kind: 'completion' | 'waiting' | string
  sessionIds: string[]
  chat?: string
  slot?: string
  requestId?: string
  room?: string
  thread?: string
}

const tracked = new Map<ShownNotification, TrackedNotification>()
/** Request ids/sessions known to be listed while a waiting notification was shown (recent ones only). */
const waitingSeenRequests = new Set<string>()
const waitingSeenSessions = new Set<string>()
/** Bound on the recent waiting ids kept, so a long-running window's sets don't grow forever. */
export const MAX_WAITING_SEEN = 256

function rememberSeen(set: Set<string>, id: string): void {
  if (!id) return
  if (set.has(id)) set.delete(id)
  set.add(id)
  while (set.size > MAX_WAITING_SEEN) {
    const oldest = set.values().next().value
    if (oldest === undefined) break
    set.delete(oldest)
  }
}

/** For tests: the bounded waiting-memory sizes. */
export const waitingSeenBounds = () => ({ requests: waitingSeenRequests.size, sessions: waitingSeenSessions.size })

export function trackNotification(notification: ShownNotification, meta: NotificationMeta): TrackedNotification {
  const entry: TrackedNotification = {
    ...meta,
    sessionIds: meta.sessionIds ? [...new Set(meta.sessionIds.filter(Boolean))] : undefined,
    notification
  }
  tracked.set(notification, entry)
  if (meta.kind === 'waiting') {
    if (meta.requestId) rememberSeen(waitingSeenRequests, meta.requestId)
    for (const id of entry.sessionIds ?? []) rememberSeen(waitingSeenSessions, id)
  }
  const forget = () => {
    tracked.delete(notification)
  }
  try {
    notification.addEventListener?.('close', forget)
  } catch {
    // A stub notification without listeners still forgets when closeTrackedNotifications closes it.
  }
  try {
    const before = typeof notification.onclose === 'function' ? notification.onclose : null
    notification.onclose = function (event: Event) {
      forget()
      if (before) before.call(this, event)
    }
  } catch {
    // Ignore read-only stubs.
  }
  return entry
}

export function trackedNotifications(): TrackedNotification[] {
  return [...tracked.values()]
}

/** Close every tracked notification matching `predicate`, returning how many were closed. */
export function closeTrackedNotifications(predicate: (entry: TrackedNotification) => boolean): number {
  let closed = 0
  for (const [notification, entry] of [...tracked]) {
    let match = false
    try {
      match = predicate(entry)
    } catch {
      match = false
    }
    if (!match) continue
    tracked.delete(notification)
    if (entry.kind === 'waiting' && entry.requestId) waitingSeenRequests.delete(entry.requestId)
    try {
      notification.close()
    } catch {
      // It was already gone, or the stub has no close.
    }
    closed += 1
  }
  return closed
}

/** For tests. */
export function resetTrackedNotifications(): void {
  tracked.clear()
  waitingSeenRequests.clear()
  waitingSeenSessions.clear()
}

const clearIds = (clear: NotificationClearItem): string[] => {
  const ids = new Set<string>()
  for (const id of clear.sessionIds ?? []) if (id) ids.add(id)
  if (clear.chat) ids.add(clear.chat)
  return [...ids]
}

/** Whether a completion clear matches a completion notification (never a waiting or other one). */
export function completionClearedBy(entry: NotificationMeta, clear: NotificationClearItem, scope?: NotificationScope): boolean {
  if (entry.kind !== 'completion' || clear.kind !== 'completion') return false
  if (!scopeMatches(entry, scope)) return false
  const ids = clearIds(clear)
  const mine = entry.sessionIds ?? []
  if (ids.some(id => mine.includes(id) || entry.tag === `turn-${id}`)) return true
  if (clear.thread && entry.tag === clear.thread) return true
  if (clear.room && entry.room && entry.room === clear.room) return true
  return false
}

/**
 * Whether a waiting clear matches a waiting notification (never a completion
 * or other one). With a request id, only that exact request matches; without
 * one, the chat's ids or room do.
 */
export function waitingClearedBy(entry: NotificationMeta, clear: NotificationClearItem, scope?: NotificationScope): boolean {
  if (entry.kind !== 'waiting' || clear.kind !== 'waiting') return false
  if (!scopeMatches(entry, scope)) return false
  if (clear.requestId) return entry.requestId === clear.requestId
  const ids = clearIds(clear)
  const mine = entry.sessionIds ?? []
  if (ids.some(id => mine.includes(id) || entry.tag === `ask-${id}`)) return true
  if (clear.thread && entry.tag === clear.thread) return true
  if (clear.room && entry.room && entry.room === clear.room) return true
  return false
}

export function clearMatchesNotification(entry: NotificationMeta, clear: NotificationClearItem, scope?: NotificationScope): boolean {
  if (clear.kind === 'completion') return completionClearedBy(entry, clear, scope)
  if (clear.kind === 'waiting') return waitingClearedBy(entry, clear, scope)
  return false
}

/** Close completion notifications for a chat the user just read or sent into. */
export function closeCompletionNotificationsForSessions(sessionIds: readonly string[], scope?: NotificationScope): number {
  const ids = new Set(sessionIds.filter(Boolean))
  if (!ids.size) return 0
  return closeTrackedNotifications(
    entry =>
      entry.kind === 'completion' &&
      scopeMatches(entry, scope) &&
      ((entry.sessionIds?.some(id => ids.has(id)) ?? false) || (entry.tag.startsWith('turn-') && ids.has(entry.tag.slice('turn-'.length))))
  )
}

/**
 * The ids a chat goes by for reads and notifications: its own live/stored/request ids and any waiting row's ids
 * that include one of them (a popped-out chat's stored id may only be in the row).
 */
export function chatReadIds(
  baseIds: readonly (string | null | undefined)[],
  rows: readonly { sessionIds: readonly string[] }[] = []
): string[] {
  const base = baseIds.filter((id): id is string => typeof id === 'string' && !!id)
  const ids = new Set(base)
  for (const row of rows) if (row.sessionIds.some(id => base.includes(id))) for (const id of row.sessionIds) if (id) ids.add(id)
  return [...ids]
}

export interface WaitingListSources {
  requests?: readonly { id: string; sessionId?: string }[]
  presented?: readonly { prompt: { id: string; sessionId?: string | null } }[]
  waitingRows?: readonly { sessionIds?: readonly string[]; decision?: { requestId: string } }[]
}

/** The request ids and session ids an authoritative waiting-list read currently lists. */
export function waitingListIds(sources: WaitingListSources): { requestIds: string[]; sessionIds: string[] } {
  const requestIds = new Set<string>()
  const sessionIds = new Set<string>()
  for (const request of sources.requests ?? []) {
    if (request.id) requestIds.add(request.id)
    if (request.sessionId) sessionIds.add(request.sessionId)
  }
  for (const item of sources.presented ?? []) {
    if (item.prompt.id) requestIds.add(item.prompt.id)
    if (item.prompt.sessionId) sessionIds.add(item.prompt.sessionId)
  }
  for (const row of sources.waitingRows ?? []) {
    if (row.decision?.requestId) requestIds.add(row.decision.requestId)
    for (const id of row.sessionIds ?? []) if (id) sessionIds.add(id)
  }
  return { requestIds: [...requestIds], sessionIds: [...sessionIds] }
}

/**
 * Close tracked waiting notifications whose request/session is no longer in
 * the authoritative lists. Only entries previously present (or created from
 * a listed request) are closed, so an initial empty or unavailable list never
 * closes anything.
 */
export function reconcileWaitingNotifications(
  present: { requestIds?: Iterable<string>; sessionIds?: Iterable<string> },
  options: { loaded?: boolean; scope?: NotificationScope } | boolean = true
): number {
  const loaded = typeof options === 'boolean' ? options : (options.loaded ?? true)
  if (!loaded) return 0
  const scope = typeof options === 'boolean' ? undefined : options.scope
  const requestIds = new Set([...(present.requestIds ?? [])].filter(Boolean))
  const sessionIds = new Set([...(present.sessionIds ?? [])].filter(Boolean))
  // Remember only this window's tracked waiting ids still listed, keeping the recent memory bounded.
  for (const entry of trackedNotifications()) {
    if (entry.kind !== 'waiting' || !scopeMatches(entry, scope)) continue
    if (entry.requestId && requestIds.has(entry.requestId)) rememberSeen(waitingSeenRequests, entry.requestId)
    for (const id of entry.sessionIds ?? []) if (sessionIds.has(id)) rememberSeen(waitingSeenSessions, id)
  }
  return closeTrackedNotifications(entry => {
    if (entry.kind !== 'waiting' || !scopeMatches(entry, scope)) return false
    if (entry.requestId) {
      if (requestIds.has(entry.requestId)) return false
      return waitingSeenRequests.has(entry.requestId)
    }
    const mine = entry.sessionIds ?? []
    if (!mine.length) return false
    if (mine.some(id => sessionIds.has(id))) return false
    return mine.some(id => waitingSeenSessions.has(id))
  })
}
