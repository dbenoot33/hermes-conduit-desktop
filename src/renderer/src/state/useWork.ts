import { useCallback, useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { WORK, botDoing, onWorkLimits, parseWork, readWork, sameWork, workPath, type WorkCapacity, type WorkItem, type WorkSnapshot } from './work'
import { chatsOpened } from './chatOpens'
import { everyWhileVisible, readOnChanges } from './visibility'
import { dashboardHost } from './dashboardProfile'
import { workChats, type WorkChat } from './workSide'

/** This host's bot's work list, its workstream chats asked for only when they changed (readWork). */
const readGatewayWork = (path: string): Promise<unknown> =>
  readWork(`${dashboardHost()}\u0000${path}`, path, asked => gateway.http('GET', asked))

/**
 * A bot's work, read when its profile opens and again as turns end, and
 * every few seconds while `live` (its Bot Chat, a workstream's chat or the
 * Work panel is open). Null when the host's plugin has no workstreams.
 */
export function useWork(profile: string | undefined, connected: boolean, live: boolean, enabled = true) {
  // A linked pane can switch bots before the load effect runs. Never lend it the previous bot's rows.
  const [loaded, setLoaded] = useState<{ bot: string; snapshot: WorkSnapshot } | null>(null)
  const [failed, setFailed] = useState<{ bot: string; error: string } | null>(null)
  const generation = useRef(0)
  /** Bumped when its limit changed: a read asked before that says nothing current. */
  const limits = useRef(0)
  const bot = profile ?? 'default'
  const snapshot = enabled && loaded?.bot === bot ? loaded.snapshot : null
  const error = failed?.bot === bot ? failed.error : null

  /** Reads the work again; answers what it read, or null when it read nothing current (a failure, or another bot since). */
  const load = useCallback(async (): Promise<WorkSnapshot | null> => {
    const mine = generation.current
    let limit = limits.current
    try {
      await chatsOpened()
      if (generation.current !== mine) return null
      limit = limits.current
      const answer = parseWork(await readGatewayWork(workPath(WORK, bot)))
      if (generation.current !== mine || limits.current !== limit) return null
      setLoaded({ bot, snapshot: answer })
      setFailed(null)
      return answer
    } catch (e) {
      if (generation.current !== mine || limits.current !== limit) return null
      // An older plugin, or none: no Work panel, rather than an error.
      if ((e as { code?: unknown }).code === 404) {
        setLoaded(null)
        setFailed(null)
      } else setFailed({ bot, error: e instanceof Error ? e.message : String(e) })
      return null
    }
  }, [bot])

  useEffect(() => {
    generation.current += 1
    setLoaded(null)
    setFailed(null)
    if (!connected || !enabled) return
    void load()
    // Coalesced, and slower while the window is in the background (issue 2102).
    const changes = readOnChanges(() => void load(), 800)
    const off = window.conduit.onEvent(event => {
      if (event.type === 'message.complete' || event.type === 'sessions.changed' || event.type === 'approval.request') changes.changed()
    })
    return () => {
      off()
      changes.stop()
    }
  }, [bot, connected, load, enabled])

  useEffect(() => {
    if (!connected || !enabled || !live) return
    // Only while the window shows; showing it again reads at once.
    return everyWhileVisible(() => void load(), 6000)
  }, [connected, enabled, live, load])

  // Edit Bot can be open beside it: the old number goes at once, and the new one is asked for.
  useEffect(() => {
    if (!connected || !enabled) return
    return onWorkLimits((host, changed) => {
      if (host !== dashboardHost() || changed !== bot) return
      limits.current += 1
      setLoaded(current => (current?.bot === bot && current.snapshot.capacity ? { bot, snapshot: { ...current.snapshot, capacity: null } } : current))
      void load()
    })
  }, [bot, connected, enabled, load])

  // The first page of the bot's Resolved list, read when a reply's card or
  // ref names work its open list doesn't (the phone's resolvedLists), and
  // again once more work is resolved. Kept per count, so a card asks once.
  const [resolved, setResolved] = useState<{ bot: string; count: number; items: WorkItem[] } | null>(null)
  const resolvedRead = useRef<string | null>(null)
  /** The newest read asked: only its answer is kept, whatever count it was for. */
  const resolvedAsk = useRef(0)
  const resolvedCount = snapshot?.resolvedCount ?? 0
  const readResolved = useCallback(() => {
    if (!connected || !enabled || resolvedCount <= 0) return
    const key = `${bot}\u001f${resolvedCount}`
    if (resolvedRead.current === key) return
    resolvedRead.current = key
    const mine = generation.current
    const ask = ++resolvedAsk.current
    gateway
      .http('GET', workPath(`${WORK}?resolved=1`, bot))
      .then(answer => {
        // A read answered after a newer one was asked is dropped.
        if (generation.current !== mine || ask !== resolvedAsk.current) return
        setResolved({ bot, count: resolvedCount, items: parseWork(answer).items })
      })
      .catch(() => {
        // Asked again by the next card or count, not in a loop.
        if (resolvedRead.current === key) resolvedRead.current = null
      })
  }, [bot, connected, resolvedCount, enabled])
  useEffect(() => {
    resolvedRead.current = null
    resolvedAsk.current += 1
    setResolved(null)
  }, [bot, connected])
  // A count that fell (the plugin's history started over) makes the page kept stale.
  useEffect(() => {
    if (resolved && resolvedCount < resolved.count) {
      // A read already asked at the new count stands; one for the old count is dropped.
      if (resolvedRead.current === `${resolved.bot}\u001f${resolved.count}`) {
        resolvedRead.current = null
        resolvedAsk.current += 1
      }
      setResolved(null)
    }
  }, [resolved, resolvedCount])

  return { bot, snapshot, error, reload: load, resolved: resolved?.bot === bot ? resolved.items : null, readResolved }
}

/**
 * Every bot's workstream chats, so the Chats list leaves them to their
 * bots, resolved ones too, and each bot's counts for its Bots home pill.
 * Read when the roster changes and as sessions change or turns end.
 */
export interface BotWork {
  working: number
  /** How many wait on their own jobs (plugin 0.350.0+). */
  waiting?: number | null
  /** How many more it could start, as its last read said; null once a read since failed. */
  capacity?: WorkCapacity | null
  needsYou: number
  /** What it's doing now (botDoing), shown under its name while it works. */
  doing?: string | null
  /** Its workstreams, for their rows under it in the Bots list and the searches (workSide.ts). */
  chats?: readonly WorkChat[]
  /** The chats of every workstream it ever had, resolved ones too. */
  sessions?: readonly string[]
}

/** Whether a bot's work changes by itself: it works, or waits on something that starts it again. */
const goesOn = (work: Pick<BotWork, 'working' | 'waiting'> | undefined) => !!work && (work.working > 0 || (work.waiting ?? 0) > 0)

/** How often the Bots list reads work again while a bot works, for the step it's on. */
export const DOING_POLL_MS = 5000
/** Failed reads in a row a bot's last answer stands in for before the bot is dropped. */
export const STAND_IN_READS = 3

export function useWorkSessions(profiles: string[], connected: boolean): { sessions: ReadonlySet<string>; byBot: ReadonlyMap<string, BotWork> } {
  const [state, setState] = useState<{ sessions: ReadonlySet<string>; byBot: ReadonlyMap<string, BotWork> }>({ sessions: new Set(), byBot: new Map() })
  const key = profiles.join('\n')
  useEffect(() => {
    if (!connected || !profiles.length) return
    let live = true
    const last = new Map<string, WorkSnapshot>()
    const failures = new Map<string, number>()
    /** How often each bot's limit changed: a read asked before the last change doesn't know how many are free. */
    const limits = new Map<string, number>()
    let reading = false
    let refreshRosterAgain = false
    let poll: (() => void) | null = null
    let ticks = 0
    const read = async (all: boolean) => {
      if (!live) return
      if (reading) {
        // Timer ticks can wait. A session change must still be observed after this read.
        refreshRosterAgain ||= all
        return
      }
      // One that waits goes on with no event of its own, so it's read on as one that works.
      const targets = all ? profiles : profiles.filter(profile => goesOn(last.get(profile)))
      if (!targets.length) return
      reading = true
      try {
        let next = 0
        const readNext = async () => {
          while (live && next < targets.length) {
            await chatsOpened()
            if (!live) return
            const profile = targets[next++]!
            const limit = limits.get(profile)
            const answer = await readGatewayWork(workPath(WORK, profile))
              .then(answer => parseWork(answer))
              .catch(() => null)
            if (!live) return
            if (answer) {
              last.set(profile, limits.get(profile) === limit ? answer : { ...answer, capacity: null })
              failures.delete(profile)
            } else {
              // A failed read keeps what that bot last said, so one plugin hiccup neither drops its row's step nor stops the poll;
              // after a few failures in a row the bot is dropped, as a plugin that's gone for good says nothing.
              // A bot this read skipped isn't aged.
              const failed = (failures.get(profile) ?? 0) + 1
              failures.set(profile, failed)
              const kept = last.get(profile)
              if (failed >= STAND_IN_READS) last.delete(profile)
              else if (kept?.capacity) last.set(profile, { ...kept, capacity: null }) // how many are free is only as good as its read
            }
          }
        }
        // Two at a time, each behind a chat that's opening: a fleet's work reads never compete with it.
        await Promise.all(targets.length === 1 ? [readNext()] : [readNext(), readNext()])
        if (!live) return
        const byBot = new Map<string, BotWork>()
        const sessions = new Set<string>()
        for (const profile of profiles) {
          const answer = last.get(profile)
          if (!answer) continue
          byBot.set(profile, { working: answer.working, waiting: answer.waiting, capacity: answer.capacity, needsYou: answer.needsYou, doing: botDoing(answer), chats: workChats(answer.items), sessions: answer.sessionIds })
          for (const id of answer.sessionIds) sessions.add(id)
        }
        // The same answer keeps the same state, so the Chats list and Bots home don't redraw for nothing (desktop#199).
        setState(current => (sameWork(current, sessions, byBot) ? current : { sessions, byBot }))
        // While any bot works, read the working ones every few seconds, so each row follows the step it's on.
        const busy = [...byBot.values()].some(goesOn)
        if (busy && !poll) {
          ticks = 0
          // Refresh active steps at full speed; periodically discover changes without an event.
          poll = everyWhileVisible(() => void read(++ticks % 4 === 0), DOING_POLL_MS)
        } else if (!busy && poll) {
          poll()
          poll = null
          // The last bot this tick read stopped: read them all once more, so one that started meanwhile
          // without an event is still found before the poll goes quiet.
          if (!all && targets.length < profiles.length) refreshRosterAgain = true
        }
      } finally {
        reading = false
        if (live && refreshRosterAgain) {
          refreshRosterAgain = false
          void read(true)
        }
      }
    }
    void read(true)
    // Every bot's work is read on a change: coalesced, and slower while the window is in the background (issue 2102).
    const changes = readOnChanges(() => void read(true), 3000)
    const off = window.conduit.onEvent(event => {
      if (event.type === 'sessions.changed' || event.type === 'message.complete') changes.changed()
    })
    // A bot with nothing going isn't read on a timer, so its number would stay (hermes-conduit issue 5468).
    const offLimits = onWorkLimits((host, bot) => {
      if (host !== dashboardHost() || !profiles.includes(bot)) return
      limits.set(bot, (limits.get(bot) ?? 0) + 1)
      const kept = last.get(bot)
      if (kept) last.set(bot, { ...kept, capacity: null })
      setState(current => {
        const shown = current.byBot.get(bot)
        return shown?.capacity ? { ...current, byBot: new Map(current.byBot).set(bot, { ...shown, capacity: null }) } : current
      })
      void read(true)
    })
    return () => {
      live = false
      off()
      offLimits()
      poll?.()
      changes.stop()
    }
  }, [key, connected])
  return state
}
