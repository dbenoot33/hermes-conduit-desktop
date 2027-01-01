import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { SAVED_ROWS, saveChatList, savedChatList } from './savedChatList'
import { readOnChanges } from './visibility'
import {
  CHAT_LIST_MAX_PAGES,
  CHAT_LIST_PAGE,
  chatListPath,
  keepSameRows,
  mergeRows,
  refreshFirstPage,
  responseCount,
  rowsFromResponse,
  unreadProfiles,
  type ChatRow,
  type UnreadProfile
} from './chats'

/**
 * A read that failed is tried again after this, as the phone's list tries a
 * change's failed read again (hermes-conduit#2488).
 */
const RETRY_MS = 5_000
/** Failures in a row before the list waits for the next change or reconnect, as the phone's quiet wait does. */
const RETRIES = 3

const sameUnread = (a: UnreadProfile[], b: UnreadProfile[]) =>
  a.length === b.length && a.every((x, i) => {
    const y = b[i]
    return y !== undefined && x.profile === y.profile && x.error === y.error && x.corrupt === y.corrupt
  })

/** A retry a failed read left waiting is dropped: this read, a disconnect or the list's end answers for it. */
function dropRetry(retry: { current: ReturnType<typeof setTimeout> | null }) {
  if (retry.current) clearTimeout(retry.current)
  retry.current = null
}

/**
 * The chat list, read when the connection opens and again when Hermes says
 * the sessions changed. `host`'s saved list stands in from launch until the
 * first read, saying Updating….
 *
 * Every profile's chats come from the dashboard's every-profile list. Only a
 * dashboard without it (an older Hermes, which answers 404) is read through
 * the gateway's own `session.list`, which holds the gateway's own profile's
 * chats alone (`ownProfileOnly`); any other failure fails the read, to be
 * tried again, rather than passing that list off as everyone's (desktop#400).
 */
export function useChatList(connected: boolean, host = '') {
  const [saved] = useState(() => savedChatList(host))
  const [rows, setRows] = useState<ChatRow[] | null>(saved)
  const [error, setError] = useState<string | null>(null)
  /** Archived rows Hermes stamped auto-archived: voice's (see voiceList.ts) are listed with the chats. */
  const [archived, setArchived] = useState<ChatRow[]>([])
  /** The list is the gateway's own profile's: this dashboard has no every-profile list. */
  const [ownProfileOnly, setOwnProfileOnly] = useState(false)
  /** The profiles the last every-profile answer couldn't read chats from. */
  const [unread, setUnread] = useState<UnreadProfile[]>([])
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** False once a read on this connection found no every-profile list here. */
  const dashboardList = useRef(true)

  const generation = useRef(0)
  /**
   * The pages past the first are read on their own ticket: a change's refresh reads the first page over them and
   * never stops them. It did, and the list stayed at its first page (about 147 of 493 chats on a busy host) until
   * the next reconnect. `pagesFrom` is the page still to be asked for, null once they're read or on their way.
   */
  const pagesTicket = useRef(0)
  const pagesFrom = useRef<number | null>(1)
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)
  const failures = useRef(0)

  const rowsRef = useRef<ChatRow[] | null>(saved)
  /**
   * Updating… (issue 2706): rows read before the connection dropped may be
   * out of date, so the read after it says so until its first page lands.
   * The list's own refreshes over a current list say nothing; a failed read
   * stops saying it and leaves the rows stale for the next one.
   */
  const stale = useRef(!!saved)
  const [updating, setUpdating] = useState(false)

  /**
   * The first page at once, then (on a full load) the rest page by page
   * behind it. A refresh reads only the first page, over the rows it has,
   * and the pages a full load hasn't got to: one that comes before a full
   * load's first page is in answers for it, whole.
   */
  const load = useCallback(async (asked = true) => {
    const ticket = ++generation.current
    const full = asked || pagesFrom.current === 1
    if (full) {
      pagesTicket.current++
      pagesFrom.current = 1
    }
    // This read answers for the one a failed read left waiting.
    dropRetry(retry)
    // A full read opens a connection: it asks the every-profile list first, whatever an earlier one found.
    if (asked) dashboardList.current = true
    setUpdating(stale.current && !!rowsRef.current?.length)
    try {
      // Which list this read found the dashboard to have: its own finding until, still the current read, it sets
      // the shared one. A stale read that found no every-profile list must not decide that for a newer read.
      let everyProfile = dashboardList.current
      let body: unknown
      if (everyProfile) {
        try {
          body = await gateway.http('GET', chatListPath(0))
        } catch (e) {
          // Only a dashboard without the every-profile list (an older Hermes) is read through the gateway's
          // own, which holds its own profile's chats alone: it answers 404. A timeout or a refused read is no
          // such answer (desktop#400), and a timeout's abort carries a code of its own, so 404 alone counts.
          if ((e as { code?: unknown } | null)?.code !== 404) throw e
          everyProfile = false
        }
      }
      if (!everyProfile) body = await gateway.rpc('session.list', { limit: CHAT_LIST_PAGE })
      if (ticket !== generation.current) return
      dashboardList.current = everyProfile
      const first = rowsFromResponse(body)
      const pageWasFull = everyProfile && responseCount(body) >= CHAT_LIST_PAGE
      const all = keepSameRows(rowsRef.current, !full && rowsRef.current ? refreshFirstPage(rowsRef.current, first, pageWasFull) : first)
      // A refresh that brings nothing new keeps the list as it is, and its saved copy.
      if (all !== rowsRef.current) {
        rowsRef.current = all
        setRows(all)
        saveChatList(host, all)
      }
      setError(null)
      setOwnProfileOnly(!everyProfile)
      const found = everyProfile ? unreadProfiles(body) : []
      setUnread(current => (sameUnread(current, found) ? current : found))
      stale.current = false
      setUpdating(false)
      failures.current = 0
      if (!everyProfile) {
        pagesFrom.current = null
        // The gateway's own profile's chats stand alone: the archived rows read for every profile (voice's) are not
        // theirs to list.
        if (archivedRef.current.length) {
          archivedRef.current = []
          setArchived([])
        }
        return
      }
      void readArchived(full)
      if (!pageWasFull) pagesFrom.current = null
      else void readPages()
    } catch (e) {
      if (ticket !== generation.current) return
      setUpdating(false)
      setError(e instanceof Error ? e.message : String(e))
      // The list says why it couldn't be read, and reads again in a while: RETRIES times in a row at most, so a
      // dashboard that stays down isn't asked without end, and then at the next change or reconnect.
      if (failures.current >= RETRIES) return
      failures.current++
      retry.current = setTimeout(() => {
        retry.current = null
        void load(full)
      }, RETRY_MS)
    }
  }, [host])

  /** The pages past the first, from the one still due, each added to what's listed as it lands. */
  const readPages = async () => {
    let page = pagesFrom.current
    if (page === null) return
    pagesFrom.current = null
    const ticket = pagesTicket.current
    try {
      for (let count = CHAT_LIST_PAGE; page < CHAT_LIST_MAX_PAGES && count >= CHAT_LIST_PAGE; page++) {
        const body = await gateway.http('GET', chatListPath(page * CHAT_LIST_PAGE))
        if (ticket !== pagesTicket.current) return
        count = responseCount(body)
        const listed = rowsRef.current ?? []
        const merged = mergeRows(listed, rowsFromResponse(body))
        if (merged.length === listed.length) continue
        rowsRef.current = merged
        setRows(merged)
        if (page * CHAT_LIST_PAGE < SAVED_ROWS) saveChatList(host, merged)
      }
    } catch {
      // A page that fails leaves the chats already shown; the next refresh reads on from it.
      if (ticket === pagesTicket.current) pagesFrom.current = page
    }
  }

  /** The archived pages' auto-archived rows, as deep as the list reads; a refresh reads the first page only. */
  const archivedRef = useRef<ChatRow[]>([])
  const readArchived = async (full: boolean) => {
    // As deep a read as the list's own pages, and like them not stopped by a change's refresh.
    const mine = full ? pagesTicket : generation
    const ticket = mine.current
    try {
      let found: ChatRow[] = []
      for (let page = 0; page < (full ? CHAT_LIST_MAX_PAGES : 1); page++) {
        const body = await gateway.http('GET', chatListPath(page * CHAT_LIST_PAGE, 'only'))
        if (ticket !== mine.current) return
        found = [...found, ...rowsFromResponse(body).filter(r => r.autoArchived)]
        if (responseCount(body) < CHAT_LIST_PAGE) break
      }
      const next = keepSameRows(archivedRef.current, full ? found : mergeRows(archivedRef.current, found))
      if (next === archivedRef.current) return
      archivedRef.current = next
      setArchived(next)
    } catch {
      // Voice's archived rows wait for the next read.
    }
  }

  const refreshSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => void load(false), 400)
  }, [load])

  useEffect(() => {
    if (!connected) {
      // What's listed now predates the drop: the read once it's back says Updating….
      if (rowsRef.current) stale.current = true
      generation.current++
      pagesTicket.current++
      setUpdating(false)
      // Nothing is read while disconnected (the cleanup stilled the read that was out); the read once it's
      // back starts the retries over.
      failures.current = 0
      return
    }
    void load()
    // Coalesced, and slower while the window is in the background, where the list is read for the badge alone (issue 2102).
    const changes = readOnChanges(() => void load(false), 400)
    const off = window.conduit.onEvent(event => {
      if (event.type === 'sessions.changed' || event.type === 'session.title' || event.type === 'message.complete') changes.changed()
    })
    return () => {
      off()
      changes.stop()
      if (timer.current) clearTimeout(timer.current)
      // A read still out is stale from here (the list is gone, or its connection or host changed): it commits
      // nothing and leaves no retry behind, so no later read asks, under this list's host, the dashboard
      // connected since.
      generation.current++
      pagesTicket.current++
      dropRetry(retry)
    }
  }, [connected, load])

  /** Shows a row's change at once (a pin, a rename), ahead of the list Hermes sends next. */
  const patchRow = useCallback((id: string, patch: Partial<ChatRow> | null) => {
    if (patch === null && archivedRef.current.some(r => r.id === id)) {
      const nextArchived = archivedRef.current.filter(r => r.id !== id)
      archivedRef.current = nextArchived
      setArchived(nextArchived)
    }
    const current = rowsRef.current
    if (!current) return
    const next = patch === null ? current.filter(r => r.id !== id) : current.map(r => (r.id === id ? { ...r, ...patch } : r))
    rowsRef.current = next
    setRows(next)
    // A refresh that confirms it changes nothing, so the saved copy takes it now.
    saveChatList(host, next)
  }, [host])

  return { rows, archived, error, updating, ownProfileOnly, unread, refresh: refreshSoon, reload: load, patchRow }
}
