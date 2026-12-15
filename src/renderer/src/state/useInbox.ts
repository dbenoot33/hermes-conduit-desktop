import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { gateway } from '../gateway'
import {
  INBOX_LIST_LIMIT,
  applyInboxError,
  applyInboxList,
  applyInboxUnsupported,
  beginOptimisticInboxRead,
  confirmOptimisticInboxRead,
  decodeInboxList,
  enterInboxScope,
  inboxScopeKey,
  initialInboxState,
  isMissingInboxRpc,
  isRunningInboxSession,
  isStaleInboxList,
  rollbackOptimisticInboxRead,
  type InboxItem,
  type InboxState
} from './inbox'

const TICK_COALESCE_MS = 1_500
const BACKSTOP_POLL_MS = 60_000

export interface InboxHandle {
  available: boolean
  unsupported: boolean
  loaded: boolean
  loadError: string | null
  items: InboxItem[]
  unreadCount: number
  refreshing: boolean
  refresh: () => Promise<void>
  markRead: (sessionId: string, read?: boolean) => Promise<void>
  isRunningSession: (sessionId: string | null | undefined) => boolean
}

/**
 * Keeps the active host & profile's Hermes Inbox (`inbox.list` / `inbox.read`)
 * synchronized via `sessions.changed` (coalesced) and a slow backstop poll.
 */
export function useInbox(connected: boolean, host: string | null | undefined, profile: string | null | undefined): InboxHandle {
  const scope = inboxScopeKey(host, profile)
  const normalizedProfile = (profile ?? '').trim()
  const [state, setState] = useState<InboxState>(() => enterInboxScope(initialInboxState(), scope, true))
  const [refreshing, setRefreshing] = useState(false)

  const stateRef = useRef(state)
  const updateState = useCallback((fn: (prev: InboxState) => InboxState) => {
    const next = fn(stateRef.current)
    stateRef.current = next
    setState(next)
    return next
  }, [])

  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const hostRef = useRef(host ?? '')
  const profileRef = useRef(normalizedProfile)
  profileRef.current = normalizedProfile
  const connectedRef = useRef(connected)
  connectedRef.current = connected

  const inFlightRef = useRef<Promise<void> | null>(null)
  const rerunRef = useRef(false)

  // Reset cache when host or profile changes; reset availability only when host changes.
  useEffect(() => {
    const hostChanged = hostRef.current !== (host ?? '')
    hostRef.current = host ?? ''
    updateState(prev => enterInboxScope(prev, scope, hostChanged))
  }, [host, scope, updateState])

  const fetchOnce = useCallback(async () => {
    const targetScope = scopeRef.current
    const targetProfile = profileRef.current
    if (!connectedRef.current) return

    const params: Record<string, unknown> = { limit: INBOX_LIST_LIMIT }
    if (targetProfile && targetProfile !== 'default') {
      params.profile = targetProfile
    }

    const fetchedAtEpoch = stateRef.current.readEpoch
    try {
      const raw = await gateway.rpc('inbox.list', params)
      if (scopeRef.current !== targetScope) return
      const response = decodeInboxList(raw)
      // A write settled while the list was out: the answer is older than the rows, ask again.
      if (isStaleInboxList(stateRef.current, fetchedAtEpoch)) {
        rerunRef.current = true
        return
      }
      updateState(prev => applyInboxList(prev, response, targetScope, fetchedAtEpoch))
    } catch (error) {
      if (scopeRef.current !== targetScope) return
      if (isMissingInboxRpc(error)) {
        updateState(prev => applyInboxUnsupported(prev, targetScope))
      } else {
        updateState(prev => applyInboxError(prev, t('Could not load Inbox.'), targetScope))
      }
    }
  }, [updateState])

  const refresh = useCallback(async () => {
    if (inFlightRef.current) {
      rerunRef.current = true
      return inFlightRef.current
    }
    setRefreshing(true)
    const run = (async () => {
      try {
        do {
          rerunRef.current = false
          await fetchOnce()
        } while (rerunRef.current && connectedRef.current)
      } finally {
        inFlightRef.current = null
        setRefreshing(false)
      }
    })()
    inFlightRef.current = run
    return run
  }, [fetchOnce])

  // Initial fetch on connect / scope change, coalesced refresh on `sessions.changed`, and backstop poll.
  useEffect(() => {
    if (!connected) return
    void refresh()

    let tickTimer: ReturnType<typeof setTimeout> | null = null
    const offEvent = window.conduit.onEvent(event => {
      if (event.type !== 'sessions.changed') return
      if (tickTimer !== null) return
      tickTimer = setTimeout(() => {
        tickTimer = null
        if (connectedRef.current) void refresh()
      }, TICK_COALESCE_MS)
    })

    const pollTimer = setInterval(() => {
      if (connectedRef.current) void refresh()
    }, BACKSTOP_POLL_MS)

    return () => {
      offEvent()
      if (tickTimer !== null) clearTimeout(tickTimer)
      clearInterval(pollTimer)
    }
  }, [connected, scope, refresh])

  const markRead = useCallback(async (sessionId: string, read = true) => {
    const targetScope = scopeRef.current
    const targetProfile = profileRef.current
    const result = beginOptimisticInboxRead(stateRef.current, sessionId, read, targetScope)
    if (!result.changed) return
    stateRef.current = result.state
    setState(result.state)

    const params: Record<string, unknown> = { session_id: sessionId, read }
    if (targetProfile && targetProfile !== 'default') {
      params.profile = targetProfile
    }

    try {
      const raw = (await gateway.rpc('inbox.read', params)) as { unread?: unknown } | null
      const serverUnread = typeof raw?.unread === 'boolean' ? raw.unread : !read
      updateState(prev => confirmOptimisticInboxRead(prev, sessionId, serverUnread, targetScope, result.token))
    } catch {
      updateState(prev => rollbackOptimisticInboxRead(prev, sessionId, targetScope, result.token))
    }
  }, [updateState])

  const isRunningSession = useCallback((sessionId: string | null | undefined) => isRunningInboxSession(state, sessionId), [state])

  return {
    available: state.available,
    unsupported: state.unsupported,
    loaded: state.loaded,
    loadError: state.loadError,
    items: state.items,
    unreadCount: state.unreadCount,
    refreshing,
    refresh,
    markRead,
    isRunningSession
  }
}
