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
  forgetInboxItem,
  enterInboxScope,
  inboxRpcProfile,
  settleInboxLists,
  InboxOtherProfileError,
  inboxScopeKey,
  initialInboxState,
  mergeInboxLists,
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
  /** Takes a run Hermes deleted off the list: call it as the delete starts, and its answer once Hermes has deleted it. */
  forgetting: (sessionId: string) => () => void
  isRunningSession: (sessionId: string | null | undefined) => boolean
}

/**
 * Keeps the active host's Hermes Inbox (`inbox.list` / `inbox.read`) for `profiles` synchronized via
 * `sessions.changed` (coalesced) and a slow backstop poll: the Chats list's profile, or every profile
 * All lists, as the phone reads All's (hermes-conduit issue 4615).
 */
export function useInbox(connected: boolean, host: string | null | undefined, profiles: readonly string[]): InboxHandle {
  const scope = inboxScopeKey(host, profiles)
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
  const profilesRef = useRef(profiles)
  profilesRef.current = profiles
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
    const targetProfiles = profilesRef.current.length ? profilesRef.current : ['default']
    if (!connectedRef.current) return

    const list = async (profile: string) => {
      const params: Record<string, unknown> = { limit: INBOX_LIST_LIMIT }
      const named = inboxRpcProfile(profile)
      if (named) params.profile = named
      return decodeInboxList(await gateway.rpc('inbox.list', params))
    }

    const fetchedAtEpoch = stateRef.current.readEpoch
    try {
      // One profile's list as before; several merged, each run tagged with its profile.
      // Every profile is asked whatever another answers; another profile's failure (an older Hermes there included)
      // fails this refresh, never marks the Inbox unsupported, which is the first profile's to say.
      const response =
        targetProfiles.length === 1
          ? await list(targetProfiles[0])
          : mergeInboxLists(await settleInboxLists(targetProfiles, list))
      if (scopeRef.current !== targetScope) return
      // A write settled while the list was out: the answer is older than the rows, ask again.
      if (isStaleInboxList(stateRef.current, fetchedAtEpoch)) {
        rerunRef.current = true
        return
      }
      updateState(prev => applyInboxList(prev, response, targetScope, fetchedAtEpoch))
    } catch (error) {
      if (error instanceof InboxOtherProfileError) console.warn(`Inbox: ${error.profile}'s list failed`, error.underlying)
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
    // In the store that listed it.
    const targetProfile = stateRef.current.items.find(item => item.sessionId === sessionId)?.profile ?? profilesRef.current[0]
    const result = beginOptimisticInboxRead(stateRef.current, sessionId, read, targetScope)
    if (!result.changed) return
    stateRef.current = result.state
    setState(result.state)

    const params: Record<string, unknown> = { session_id: sessionId, read }
    const named = inboxRpcProfile(targetProfile)
    if (named) params.profile = named

    try {
      const raw = (await gateway.rpc('inbox.read', params)) as { unread?: unknown } | null
      const serverUnread = typeof raw?.unread === 'boolean' ? raw.unread : !read
      updateState(prev => confirmOptimisticInboxRead(prev, sessionId, serverUnread, targetScope, result.token))
    } catch {
      updateState(prev => rollbackOptimisticInboxRead(prev, sessionId, targetScope, result.token))
    }
  }, [updateState])

  const forgetting = useCallback(
    (sessionId: string) => {
      // The list it was deleted from: another dashboard's or profile's, shown since, keeps its own rows.
      const targetScope = scopeRef.current
      return () => void updateState(prev => forgetInboxItem(prev, sessionId, targetScope))
    },
    [updateState]
  )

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
    forgetting,
    isRunningSession
  }
}
