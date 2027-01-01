/**
 * Cross-device notification clears (hermes-conduit #4140): the desktop reports
 * a chat read to its host plugin, and polls the plugin's profile-scoped clear
 * log so a clear made on another device closes local notifications here.
 * The first request for a profile only records the sequence number, so old
 * clears are never replayed; the route is optional, so a 404 backs off.
 */
import { useEffect, useRef } from 'react'
import { gateway } from '../gateway'
import { chatsOpened } from './chatOpens'
import {
  closeTrackedNotifications,
  completionClearedBy,
  waitingClearedBy,
  type NotificationClearItem
} from './notificationTracking'
import { normalizeHost, normalizeProfile, profileKey, notificationScope, scopeMatches } from './notificationScope'

export const NOTIFICATION_CLEAR_PATH = '/api/plugins/conduit_push/notifications/clear'
export const NOTIFICATION_CLEARS_PATH = '/api/plugins/conduit_push/notifications/clears'
export const NOTIFICATION_CLEAR_CAPABILITY = 'notifications-clear'
export const CLEARS_POLL_MS = 4_000
/** Backoff after the clears route answers 404 (plugin too old or missing). */
export const CLEARS_MISSING_BASE_MS = 30_000
export const CLEARS_MISSING_MAX_MS = 10 * 60_000

export function clearsMissingBackoff(misses: number): number {
  return Math.min(CLEARS_MISSING_BASE_MS * 2 ** Math.min(Math.max(misses, 1) - 1, 8), CLEARS_MISSING_MAX_MS)
}

export function notificationClearPath(profile?: string): string {
  const name = normalizeProfile(profile)
  return name ? `${NOTIFICATION_CLEAR_PATH}?profile=${encodeURIComponent(name)}` : NOTIFICATION_CLEAR_PATH
}

export function notificationClearsPath(profile?: string, after?: number): string {
  const name = normalizeProfile(profile)
  const params = new URLSearchParams()
  if (name) params.set('profile', name)
  if (after !== undefined) params.set('after', String(after))
  const query = params.toString()
  return query ? `${NOTIFICATION_CLEARS_PATH}?${query}` : NOTIFICATION_CLEARS_PATH
}

const isNotFound = (error: unknown): boolean => {
  const e = error as { code?: unknown; message?: unknown } | null
  if (typeof e?.code === 'number') return e.code === 404
  const message = typeof e?.message === 'string' ? e.message.trim() : ''
  return /\b404\b/.test(message) || /^(?:http\s+)?not found$/i.test(message)
}

const str = (value: unknown) => (typeof value === 'string' ? value : undefined)

/** Parse `GET /notifications/clears` ({ seq, clears }). */
export function clearsFrom(body: unknown): { seq: number | null; clears: NotificationClearItem[] } {
  const root = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const seq = typeof root.seq === 'number' && Number.isFinite(root.seq) ? root.seq : null
  const clears: NotificationClearItem[] = []
  for (const raw of Array.isArray(root.clears) ? root.clears : []) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const kind = str(item.kind) ?? ''
    if (kind !== 'completion' && kind !== 'waiting') continue
    const sessionIds = Array.isArray(item.session_ids)
      ? item.session_ids.filter((id): id is string => typeof id === 'string' && !!id)
      : []
    const chat = str(item.chat) || undefined
    const requestId = str(item.request_id) || undefined
    const room = str(item.room) || undefined
    const slot = str(item.slot) || undefined
    const thread = str(item.thread) || undefined
    if (!sessionIds.length && !chat && !requestId && !room && !slot && !thread) continue
    clears.push({
      ...(typeof item.seq === 'number' ? { seq: item.seq } : {}),
      ...(typeof item.at === 'number' ? { at: item.at } : {}),
      kind,
      sessionIds,
      ...(chat ? { chat } : {}),
      ...(slot ? { slot } : {}),
      ...(requestId ? { requestId } : {}),
      ...(room ? { room } : {}),
      ...(thread ? { thread } : {})
    })
  }
  return { seq, clears }
}

/** Apply one remote clear locally: completion closes matching completions, waiting closes its request or reconciles. */
export function applyNotificationClear(
  clear: NotificationClearItem,
  onWaitingClear?: () => void,
  scope?: { host?: string; profile?: string }
): number {
  if (clear.kind === 'completion') {
    return closeTrackedNotifications(entry => completionClearedBy(entry, clear, scope))
  }
  if (clear.kind === 'waiting') {
    if (clear.requestId) {
      const closed = closeTrackedNotifications(
        entry => entry.kind === 'waiting' && entry.requestId === clear.requestId && scopeMatches(entry, scope)
      )
      if (!closed) onWaitingClear?.()
      return closed
    }
    const closed = closeTrackedNotifications(entry => waitingClearedBy(entry, clear, scope))
    onWaitingClear?.()
    return closed
  }
  return 0
}

/** A chat read report sent to the plugin; 404 backs off per host+profile, other failures are ignored. */
const readBackoff = new Map<string, { misses: number; blockedUntil: number }>()
const readBackoffKey = (host: string | undefined, profile?: string) => `${normalizeHost(host)}\u0000${profileKey(profile)}`

export function resetNotificationClearState(): void {
  readBackoff.clear()
}

type ClearPost = (path: string, body: unknown) => Promise<unknown>

export async function reportNotificationRead(
  profile: string | undefined,
  sessionIds: readonly string[],
  hostOrPost?: string | ClearPost,
  maybePost?: ClearPost
): Promise<boolean> {
  const host = typeof hostOrPost === 'string' ? hostOrPost : ''
  const post: ClearPost =
    typeof hostOrPost === 'function' ? hostOrPost : (maybePost ?? ((path, body) => gateway.http('POST', path, body, 10_000)))
  const ids = [...new Set(sessionIds.filter(Boolean))].slice(0, 16)
  if (!ids.length) return false
  const key = readBackoffKey(host, profile)
  const state = readBackoff.get(key)
  if (state && Date.now() < state.blockedUntil) return false
  try {
    await post(notificationClearPath(profile), { session_ids: ids, kind: 'completion' })
    readBackoff.delete(key)
    return true
  } catch (error) {
    if (isNotFound(error)) {
      const misses = (state?.misses ?? 0) + 1
      readBackoff.set(key, { misses, blockedUntil: Date.now() + clearsMissingBackoff(misses) })
      if (readBackoff.size > 64) {
        const oldest = readBackoff.keys().next().value
        if (oldest !== undefined) readBackoff.delete(oldest)
      }
    }
    return false
  }
}

export interface NotificationClearOptions {
  /** Every dashboard profile to poll (the default profile is '' or 'default'). */
  profiles?: readonly string[]
  /** Called for a waiting clear without a tracked request, so waiting notifications can be reconciled. */
  onWaitingClear?: () => void
}

/**
 * Poll every profile's `notifications/clears` log on the active host while
 * connected, closing local notifications the clear names. Runs immediately on
 * focus and every 4 s; a profile's first answer records its seq and ignores
 * its clears.
 */
export function useNotificationClears(connected: boolean, host: string, options: NotificationClearOptions = {}): void {
  const profiles = options.profiles?.length ? options.profiles : ['']
  const canonical = new Map<string, string>()
  for (const raw of profiles) {
    const name = normalizeProfile(raw)
    const key = name.toLowerCase()
    if (!canonical.has(key)) canonical.set(key, name)
  }
  const profileKeyNames = [...canonical.keys()].sort()
  const profileNamesKey = profileKeyNames.join('\n')
  const profileNames = profileKeyNames.map(key => canonical.get(key) ?? '')
  const onWaitingClear = useRef(options.onWaitingClear)
  onWaitingClear.current = options.onWaitingClear
  const seqs = useRef(new Map<string, number>())
  const missed = useRef(new Map<string, number>())
  const dueAt = useRef(new Map<string, number>())
  const generation = useRef(0)

  useEffect(() => {
    if (!connected) return
    const gen = ++generation.current
    let stopped = false
    const current = () => !stopped && gen === generation.current
    const names = profileNamesKey ? profileNames : ['']
    const inFlight = new Set<string>()
    const read = async () => {
      await chatsOpened()
      if (!current()) return
      const now = Date.now()
      await Promise.all(
        names.map(async name => {
          if (inFlight.has(name)) return
          const key = `${normalizeHost(host)}\u0000${name.toLowerCase()}`
          if ((dueAt.current.get(key) ?? 0) > now) return
          const known = seqs.current.get(key)
          const first = known === undefined
          inFlight.add(name)
          let body: unknown
          try {
            body = await gateway.http('GET', notificationClearsPath(name || undefined, first ? undefined : known))
          } catch (error) {
            if (!current()) return
            if (isNotFound(error)) {
              const misses = (missed.current.get(key) ?? 0) + 1
              missed.current.set(key, misses)
              dueAt.current.set(key, Date.now() + clearsMissingBackoff(misses))
            }
            return
          } finally {
            inFlight.delete(name)
          }
          if (!current()) return
          const parsed = clearsFrom(body)
          const latest = seqs.current.get(key)
          // A stale answer never moves the sequence backwards or replays clears already seen.
          if (parsed.seq !== null && latest !== undefined && parsed.seq < latest) return
          missed.current.delete(key)
          dueAt.current.delete(key)
          if (parsed.seq !== null) seqs.current.set(key, latest === undefined ? parsed.seq : Math.max(latest, parsed.seq))
          if (first) return
          const after = known ?? latest
          const scope = notificationScope(host, name || undefined)
          for (const clear of parsed.clears) {
            if (clear.seq !== undefined && after !== undefined && clear.seq <= after) continue
            applyNotificationClear(clear, onWaitingClear.current, scope)
          }
        })
      )
    }
    void read()
    const timer = setInterval(() => void read(), CLEARS_POLL_MS)
    const onFocus = () => void read()
    const onVisibility = () => {
      if (!document.hidden) void read()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stopped = true
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [connected, host, profileNamesKey])
}
