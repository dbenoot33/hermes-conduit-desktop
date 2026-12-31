import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { isNeedsYouRequest, type PendingRequest } from '../../../shared/ipc'
import { noteRequests, takeCancel } from './expiredQuestions'
import { WAITING_CHANGED } from './lockAnswer'
import { chatsOpened } from './chatOpens'
import { WAITING_HIDDEN_POLL_MS, WAITING_POLL_MS, applyWaitingProfileRead, isMissingList, listAvailable, missingPollDelay, noteChatGone, rowAnsweredHere, rowGone, rowSettled, settlementRevision, waitingFromResponse, waitingPath, waitingPollDelay, type WaitingRow } from './needsYou'

/** The same requests, as each IPC read brings fresh objects: keep the array already drawn when nothing changed. */
const sameRequests = (a: readonly PendingRequest[], b: readonly PendingRequest[]): boolean =>
  a === b || (a.length === b.length && JSON.stringify(a) === JSON.stringify(b))

/** The approvals and questions waiting on this window, as the main process holds them; `all` adds the screen install's sudo asks. */
export function useRequests(all = false): PendingRequest[] {
  const [requests, setRequests] = useState<PendingRequest[]>([])
  useEffect(() => {
    let stopped = false
    /** The latest state's token: a read that started before a push is older news and is dropped. */
    let revision = 0
    /** Which read started last: only the newest read may publish, so an older answer can't overwrite it. */
    let readSeq = 0
    const publish = (list: PendingRequest[]) => {
      // Remembered, so a question whose wait runs out keeps its card (expiredQuestions.ts).
      noteRequests(list)
      const next = all ? list : list.filter(isNeedsYouRequest)
      setRequests(previous => (sameRequests(previous, next) ? previous : next))
    }
    const take = (list: PendingRequest[]) => {
      // A push already being dispatched as the window unmounts must not reach the gone component or its stores.
      if (stopped) return
      revision++
      publish(list)
    }
    const read = () => {
      const seq = ++readSeq
      const started = revision
      void window.conduit
        .requests()
        .then(list => {
          // A push landed or a newer read started while this one was out: its answer is older news.
          if (stopped || started !== revision || seq !== readSeq) return
          publish(list)
        })
        .catch(() => undefined)
    }
    const off = window.conduit.onRequests(take)
    const offCancel = window.conduit.onEvent(event => {
      // The same in-flight rule as `take`: an event dispatched as the window unmounts changes nothing.
      if (stopped) return
      if (event.type === 'request.cancel') takeCancel(event.payload)
    })
    // A suspended window can miss the list's changes; when it comes back, the main process's copy is the truth.
    const resync = () => {
      if (!document.hidden) read()
    }
    document.addEventListener('visibilitychange', resync)
    window.addEventListener('focus', resync)
    read()
    return () => {
      stopped = true
      off()
      offCancel()
      document.removeEventListener('visibilitychange', resync)
      window.removeEventListener('focus', resync)
    }
  }, [all])
  return requests
}

/**
 * Every profile's waiting list from the Conduit plugin, read every 20 s
 * while the window is on screen (every 4 s while a relayed question's card
 * shows, so an answer from another device clears it, issue 1011) and when a
 * turn ends or an approval or question settles. While it's hidden only a profile with rows is read, once a minute,
 * so the app icon's number lets go of what was answered elsewhere. A 404 on one
 * profile drops only that profile's rows and is retried at a slower pace (doubling
 * up to ten minutes); the list is unavailable only when every profile is missing.
 * Other errors keep what that profile last showed.
 */
export function useWaiting(connected: boolean, profiles: readonly string[]) {
  const [rows, setRows] = useState<WaitingRow[]>([])
  const [available, setAvailable] = useState(true)
  /** Profiles whose plugin answered 404 / Not Found for the waiting list. */
  const missing = useRef(new Set<string>())
  const byProfile = useRef(new Map<string, WaitingRow[]>())
  /** Per profile: reads in a row that failed, when it is next due, and which read last landed. */
  const failedReads = useRef(new Map<string, number>())
  /** Per profile: 404s in a row, which pace a missing list's next read. */
  const missedReads = useRef(new Map<string, number>())
  const dueAt = useRef(new Map<string, number>())
  const landed = useRef(new Map<string, number>())
  const started = useRef(0)
  /** The settlement revision the published rows were drawn at. */
  const publishedRevision = useRef(0)
  /** The running effect's reader, so `refresh` re-times the poll as every other trigger does. */
  const paced = useRef<(() => Promise<void>) | null>(null)
  const profileKey = profiles.join('\n')
  /** The profiles in the latest list, set during render: a read that lands afterwards checks it against what it read. */
  const currentNames = useRef<readonly string[]>([])
  currentNames.current = profileKey ? profileKey.split('\n') : ['']

  /** Reads the profiles that are due (all of them when `all`); each is timed from its own rows and failures. */
  const read = useCallback(
    async (all = true) => {
      await chatsOpened()
      const names = profileKey ? profileKey.split('\n') : ['']
      const now = Date.now()
      // A profile whose list is missing waits out its own, longer pace even when everything else is read (a turn
      // ending, the window shown again): asking it each time would send a host without the plugin a 404 per bot.
      let due = names.filter(name => (all && !missing.current.has(name)) || (dueAt.current.get(name) ?? 0) <= now)
      if (document.hidden) {
        // Only what's counted can go stale: a profile with rows is read at its slow pace, whatever asked for the read.
        const counted = (name: string) => !!byProfile.current.get(name)?.length
        // The rest aren't read, so the timer doesn't wake sooner than the slow hidden poll (a shown window reads on visibilitychange).
        for (const name of due) if (!counted(name)) dueAt.current.set(name, Math.max(dueAt.current.get(name) ?? 0, now + WAITING_HIDDEN_POLL_MS))
        due = due.filter(name => counted(name) && (dueAt.current.get(name) ?? 0) <= now)
        if (!due.length) return
      }
      const seq = ++started.current
      await Promise.all(
        due.map(async name => {
          let failed = false
          let result: WaitingRow[] | null = null
          let errorMessage: string | undefined
          try {
            result = waitingFromResponse(await gateway.http('GET', waitingPath(name || undefined)), name || undefined)
          } catch (e) {
            errorMessage = e instanceof Error ? e.message : String(e)
            // Quiet on other errors: the profile keeps what it showed. 404 is per-profile below.
            failed = true
          }
          // A profile that left the list while its read was in flight is not brought back by the answer.
          if (!currentNames.current.includes(name)) return
          // A read that started before one that already landed is older news: it changes nothing.
          if (seq < (landed.current.get(name) ?? 0)) return
          landed.current.set(name, seq)
          if (result) {
            applyWaitingProfileRead(name, { ok: true, rows: result }, byProfile.current, missing.current)
          } else if (failed) {
            applyWaitingProfileRead(name, { ok: false, message: errorMessage }, byProfile.current, missing.current)
          }
          failedReads.current.set(name, failed ? (failedReads.current.get(name) ?? 0) + 1 : 0)
          // Only a 404 lengthens a missing list's pace: an outage's other failures leave it where it was, so a
          // plugin installed meanwhile isn't kept waiting ten minutes once the network is back.
          if (!failed) missedReads.current.delete(name)
          else if (isMissingList(errorMessage)) missedReads.current.set(name, (missedReads.current.get(name) ?? 0) + 1)
          dueAt.current.set(
            name,
            Date.now() +
              (missing.current.has(name)
                ? missingPollDelay(missedReads.current.get(name) ?? 1)
                : document.hidden
                  ? WAITING_HIDDEN_POLL_MS
                  : waitingPollDelay(byProfile.current.get(name) ?? [], failedReads.current.get(name) ?? 0))
          )
        })
      )
      // Only the newest read prunes, with its own profile list (an older read would drop a profile added since). Every read
      // publishes what the cache holds now, so an older full read's accepted profiles show without waiting for another poll.
      if (seq === started.current) {
        for (const name of [...byProfile.current.keys()]) {
          if (names.includes(name)) continue
          byProfile.current.delete(name)
          failedReads.current.delete(name)
          dueAt.current.delete(name)
          landed.current.delete(name)
          missing.current.delete(name)
          missedReads.current.delete(name)
        }
        for (const name of [...missing.current]) {
          if (!names.includes(name)) missing.current.delete(name)
        }
      }
      // A question answered here leaves the list, the counts and the chat's waiting mark with its card, not at the
      // next read the plugin drops the row in (which, without a card holding the short pace, can be the 20 s poll).
      // Oldest first, as `rowCards` offers rows its answers: `rowAnsweredHere` claims an answer for the row it takes, and
      // the wait that was open when the question was answered is that one, not a later row asking the same words.
      const merged = [...byProfile.current.values()]
        .flat()
        .sort((a, b) => a.at - b.at)
        .filter(row => !rowSettled(row) && !rowGone(row) && !rowAnsweredHere(row))
        .sort((a, b) => b.at - a.at)
      // Same rows as before and nothing settled since: keep the old array, so nothing downstream re-runs.
      const revision = settlementRevision()
      const unchanged = revision === publishedRevision.current
      publishedRevision.current = revision
      setRows(prev => (unchanged && JSON.stringify(prev) === JSON.stringify(merged) ? prev : merged))
      // From the list as it is now: a read that started before a bot was added must not say the list is missing
      // on the strength of the bots it knew.
      setAvailable(listAvailable(currentNames.current, missing.current))
    },
    [profileKey]
  )

  useEffect(() => {
    if (!connected) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    // Whatever asked for a read, the next one is timed from the rows it returned: a card that just appeared speeds its profile's poll up.
    const run = async (all = true) => {
      try {
        await read(all)
      } finally {
        if (!stopped) {
          if (timer) clearTimeout(timer)
          const names = profileKey ? profileKey.split('\n') : ['']
          const soonest = Math.min(...names.map(name => dueAt.current.get(name) ?? Date.now() + WAITING_POLL_MS))
          timer = setTimeout(() => void run(false), Math.max(0, soonest - Date.now()))
        }
      }
    }
    paced.current = () => run()
    void run()
    const onVisible = () => {
      if (!document.hidden) void run()
    }
    document.addEventListener('visibilitychange', onVisible)
    const onChanged = () => void run()
    window.addEventListener(WAITING_CHANGED, onChanged)
    let soon: ReturnType<typeof setTimeout> | null = null
    const off = window.conduit.onEvent(event => {
      if (event.type === 'message.complete' || event.type === 'request.cancel') {
        if (soon) clearTimeout(soon)
        soon = setTimeout(() => void run(), 800)
      }
      // An approval or question settled, here or on another device: its row goes now, not at the next poll.
      // A replayed one is history, and the reconnect reads the list anyway.
      if ((event.type === 'approval.settled' || event.type === 'clarify.settled') && !event.replayed) void run()
    })
    return () => {
      stopped = true
      paced.current = null
      if (timer) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener(WAITING_CHANGED, onChanged)
      off()
      if (soon) clearTimeout(soon)
    }
  }, [connected, read, profileKey])

  // A chat in a window of its own found its chat gone: the main process passes it here, and that chat's approval
  // leaves Needs you at once, as a docked chat's does (issue 1300). Both keys are marked as the chat window's own
  // gone path does (useChat): its own dashboard's rows carry no host, a kept one's do, and one Hermes saved at two
  // addresses lists the same chat's row once, under either.
  useEffect(
    () =>
      window.conduit.onChatGone(({ id, host }) => {
        const at = Date.now()
        noteChatGone([id], at)
        noteChatGone([id], at, host ?? '')
        window.dispatchEvent(new Event(WAITING_CHANGED))
      }),
    []
  )

  const refresh = useCallback(() => (paced.current ? paced.current() : read()), [read])
  // Always surface rows we have: one missing profile must not blank the others.
  return { rows, available, refresh }
}
