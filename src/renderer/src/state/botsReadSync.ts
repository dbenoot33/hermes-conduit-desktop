/**
 * Bot Chats and group chats read on one device read on the others, after the
 * phone's BotsReadSync (hermes-conduit issue 5584): the plugin keeps how far
 * each was read (`/bots/read`), this computer sends what the user reads here
 * and takes up what they read elsewhere, so the bots list's dots clear
 * everywhere (state/botsUnread keeps what this computer has seen).
 *
 * Only a chat or room the user is looking at is sent: one left open while the
 * window is behind another app reads here, as it always has, but the phone
 * keeps its dot until the window is in front again. A room's or bot's first
 * mark, made as it's first listed, isn't a read and is never sent. What
 * couldn't be sent waits in localStorage, which a chat's own window and the
 * docked pages share with the main window, the one that sends.
 */
import { useEffect, useRef } from 'react'
import { roomSeenKey, seeBot, seeRoom, type BotsSeen } from './botsUnread'

export const BOTS_READ_CAPABILITY = 'bots-read'
export const BOTS_READ_PATH = '/api/plugins/conduit_push/bots/read'
/** Between reads of what the other devices read. */
export const BOTS_READ_POLL_MS = 30_000
/** The least time between two sends to one dashboard, so a busy turn's steps don't each make one. */
export const BOTS_READ_GAP_MS = 5_000

const UNSENT_KEY = 'conduit.botsReadUnsent'
/** Said in this window when a read is kept: `storage` events reach only the others. */
const UNSENT_EVENT = 'conduit:bots-read-unsent'
/** At most this many of each wait; the oldest go first. */
const LIMIT = 500

export interface BotsRead {
  /** "host\tprofile" → when the Bot Chat was read, in ms on this computer's clock. */
  bots: Record<string, number>
  /** "host\troom id" → the newest event of the room's log read. */
  rooms: Record<string, number>
}

const numbers = (value: unknown): Record<string, number> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] >= 0))
    : {}

export function loadUnsentReads(): BotsRead {
  try {
    const raw = JSON.parse(localStorage.getItem(UNSENT_KEY) ?? 'null') as Partial<BotsRead> | null
    return { bots: numbers(raw?.bots), rooms: numbers(raw?.rooms) }
  } catch {
    return { bots: {}, rooms: {} }
  }
}

function saveUnsentReads(reads: BotsRead): void {
  // The newest kept last, so the oldest go past the limit.
  const newest = (record: Record<string, number>) => Object.fromEntries(Object.entries(record).slice(-LIMIT))
  try {
    if (!Object.keys(reads.bots).length && !Object.keys(reads.rooms).length) localStorage.removeItem(UNSENT_KEY)
    else localStorage.setItem(UNSENT_KEY, JSON.stringify({ bots: newest(reads.bots), rooms: newest(reads.rooms) }))
  } catch {
    // The other devices keep their dot until the chat is read again.
  }
}

function keepUnsent(kind: keyof BotsRead, key: string, value: number): void {
  const reads = loadUnsentReads()
  if (value <= (reads[kind][key] ?? -1)) return
  delete reads[kind][key]
  reads[kind][key] = value
  saveUnsentReads(reads)
  window.dispatchEvent(new Event(UNSENT_EVENT))
}

/** The user read this Bot Chat up to `at` (ms). */
export const noteBotRead = (host: string, profile: string, at: number): void => keepUnsent('bots', `${host}\t${profile.toLowerCase()}`, at)
/** The user read this room up to event `seq`. */
export const noteRoomRead = (host: string, roomId: string, seq: number): void => keepUnsent('rooms', roomSeenKey(host, roomId), seq)

/** What `host` keeps: when each Bot Chat was read (ms, the host's clock) and each room's newest event read; null when it's no answer. */
export function parseBotsRead(body: unknown): BotsRead | null {
  const o = body && typeof body === 'object' ? (body as Record<string, unknown>) : null
  if (!o || o.ok !== true || !o.bots || !o.rooms) return null
  return { bots: Object.fromEntries(Object.entries(numbers(o.bots)).map(([name, at]) => [name, at * 1000])), rooms: numbers(o.rooms) }
}

/** The host's reads taken up; the same object when they're no news. A room not listed here yet starts read, as any does (seedRooms). */
export function withHostReads(seen: BotsSeen, host: string, read: BotsRead): BotsSeen {
  let next = seen
  for (const [name, at] of Object.entries(read.bots)) if (at > seen.baseline) next = seeBot(next, host, name, at)
  for (const [roomId, seq] of Object.entries(read.rooms)) if (next.rooms[roomSeenKey(host, roomId)] !== undefined) next = seeRoom(next, host, roomId, seq)
  return next
}

type Http = (method: 'GET' | 'POST', path: string, body?: unknown) => Promise<unknown>

/** Sends `host` what waits for it, if anything does, and answers what it keeps; null when it couldn't be asked. */
export async function syncBotsRead(host: string, http: Http, now: () => number = Date.now): Promise<BotsRead | null> {
  const prefix = `${host}\t`
  const waiting = loadUnsentReads()
  const mine = (record: Record<string, number>) => Object.entries(record).filter(([key]) => key.startsWith(prefix))
  const bots = mine(waiting.bots)
  const rooms = mine(waiting.rooms)
  const sending = bots.length > 0 || rooms.length > 0
  let answer: BotsRead | null
  try {
    answer = parseBotsRead(
      sending
        ? await http('POST', BOTS_READ_PATH, {
            // How long ago, not when: this computer's clock may not be the host's.
            bots: Object.fromEntries(bots.map(([key, at]) => [key.slice(prefix.length), Math.max(0, now() - at) / 1000])),
            rooms: Object.fromEntries(rooms.map(([key, seq]) => [key.slice(prefix.length), seq]))
          })
        : await http('GET', BOTS_READ_PATH)
    )
  } catch {
    return null
  }
  if (answer && sending) {
    // One read again meanwhile, here or in another window, still waits.
    const left = loadUnsentReads()
    for (const [key, at] of bots) if ((left.bots[key] ?? 0) <= at) delete left.bots[key]
    for (const [key, seq] of rooms) if ((left.rooms[key] ?? 0) <= seq) delete left.rooms[key]
    saveUnsentReads(left)
  }
  return answer
}

/** Whether something read on `host` waits to be sent. */
const waitsFor = (host: string) => {
  const { bots, rooms } = loadUnsentReads()
  return [...Object.keys(bots), ...Object.keys(rooms)].some(key => key.startsWith(`${host}\t`))
}

/**
 * Keeps the dots in step with each of `hosts` (the dashboards whose plugin
 * reports `bots-read`): at once, on window focus and every 30 s, the window
 * hidden too since the app icon's number counts the dots, and soon after a
 * read here.
 */
export function useBotsReadSync(hosts: readonly string[], httpFor: (host: string) => Http, update: (change: (current: BotsSeen) => BotsSeen) => void): void {
  const latest = useRef({ httpFor, update })
  latest.current = { httpFor, update }
  const key = hosts.join('\n')
  useEffect(() => {
    if (!key) return
    let stopped = false
    const stops = key.split('\n').map(host => {
      let timer: ReturnType<typeof setTimeout> | undefined
      let running = false
      let again = false
      let last = -Infinity
      const run = async () => {
        if (running) {
          again = true
          return
        }
        clearTimeout(timer)
        timer = undefined
        running = true
        last = Date.now()
        const read = await syncBotsRead(host, latest.current.httpFor(host))
        running = false
        if (stopped) return
        if (read) latest.current.update(current => withHostReads(current, host, read))
        if (again) {
          again = false
          soon()
        }
      }
      const soon = () => {
        if (timer || !waitsFor(host)) return
        timer = setTimeout(() => void run(), Math.max(0, Math.min(BOTS_READ_GAP_MS, last + BOTS_READ_GAP_MS - Date.now())))
      }
      const onStorage = (event: StorageEvent) => {
        if (event.key === UNSENT_KEY) soon()
      }
      const now = () => void run()
      now()
      const poll = setInterval(now, BOTS_READ_POLL_MS)
      window.addEventListener('focus', now)
      window.addEventListener('storage', onStorage)
      window.addEventListener(UNSENT_EVENT, soon)
      return () => {
        clearInterval(poll)
        clearTimeout(timer)
        window.removeEventListener('focus', now)
        window.removeEventListener('storage', onStorage)
        window.removeEventListener(UNSENT_EVENT, soon)
      }
    })
    return () => {
      stopped = true
      stops.forEach(stop => stop())
    }
  }, [key])
}

/** Whether the user is looking at this window. */
const inFront = () => document.visibilityState === 'visible' && document.hasFocus()
/** How often a docked page, which gets no focus event of the main window's, asks whether that is in front. */
const DOCKED_CHECK_MS = 5_000

/**
 * Returns a function that sends a read made now, or, with nobody looking, once
 * someone is and while `shown` still holds. `watched`: a docked page's own ask,
 * as the main window's focus is what counts there.
 */
export function useReadOnceWatched(shown: boolean, watched?: () => Promise<boolean>): (send: () => void) => void {
  const owed = useRef<(() => void) | null>(null)
  const ask = useRef(watched)
  ask.current = watched
  const docked = !!watched
  const settle = useRef(async (send: () => void) => {
    let looking = false
    try {
      looking = ask.current ? await ask.current() : inFront()
    } catch {
      // Can't tell: kept for the next ask.
    }
    if (!looking) return
    // Settled by this ask unless a later read took its place.
    if (owed.current === send) owed.current = null
    send()
  }).current
  useEffect(() => {
    if (!shown) return
    // What was left unread by the last chat shown here isn't this one's.
    owed.current = null
    const check = () => {
      if (owed.current) void settle(owed.current)
    }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    const timer = docked ? setInterval(check, DOCKED_CHECK_MS) : undefined
    return () => {
      // Gone from the screen: what nobody looked at isn't read elsewhere.
      owed.current = null
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      clearInterval(timer)
    }
  }, [shown, docked, settle])
  return useRef((send: () => void) => {
    owed.current = send
    void settle(send)
  }).current
}
