/**
 * The bots list's unread dots, after the phone's Bots Home (hermes-conduit
 * issue 4349): a bot whose Bot Chat moved on since it was last open here, and
 * a group chat with messages since it was last on screen, wear a gold dot on
 * the face, and the app icon's number counts them.
 *
 * Kept on this computer, as the chat list's read state is (state/chatMarks):
 * a Bot Chat by the activity time the roster gives (`lastActive`, ms) it was
 * last seen at, a room by the newest event of its log (`latestSeq`) shown.
 * Activity from before the first look counts as read, so this update doesn't
 * light every bot up; a room is read up to what it held when first listed.
 * What's read here and on the user's other devices is kept in step through the
 * plugin (state/botsReadSync, hermes-conduit issue 5584).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { noteBotRead, useReadOnceWatched } from './botsReadSync'

export interface BotsSeen {
  /** Bot Chat activity at or before this (ms) counts as read. */
  baseline: number
  /** "host\tprofile" → the Bot Chat's activity time last seen, in ms. */
  bots: Record<string, number>
  /** "host\troom id" → the newest event of the room's log seen. */
  rooms: Record<string, number>
}

const STORAGE_KEY = 'conduit.botsSeen'
/** Said in this window when a mark is saved outside the hook (a chat window or docked chat): `storage` events reach only the others. */
const BOTS_SEEN_EVENT = 'conduit:bots-seen'
/** At most this many of each are kept; the oldest go first. */
const LIMIT = 2000

export const botSeenKey = (host: string, profile: string) => `${host}\t${profile.toLowerCase()}`
export const roomSeenKey = (host: string, roomId: string) => `${host}\t${roomId}`

export function loadBotsSeen(now = Date.now()): BotsSeen {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<BotsSeen> | null
    if (raw && typeof raw.baseline === 'number') {
      const record = (value: unknown) => (value && typeof value === 'object' ? (value as Record<string, number>) : {})
      return { baseline: raw.baseline, bots: record(raw.bots), rooms: record(raw.rooms) }
    }
  } catch {
    // A fresh start.
  }
  return { baseline: now, bots: {}, rooms: {} }
}

const newest = (record: Record<string, number>) => {
  const entries = Object.entries(record)
  return entries.length > LIMIT ? Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, LIMIT)) : record
}

export function saveBotsSeen(seen: BotsSeen): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...seen, bots: newest(seen.bots), rooms: newest(seen.rooms) }))
  } catch {
    // Kept for this window only.
  }
}

/** Whether the bot's Bot Chat moved on since it was last seen here; never while it's open, nor for a bot with no Bot Chat (its activity is another chat's). */
export function botUnread(seen: BotsSeen, host: string, bot: { name: string; lastActive?: number; botChatId?: string }, open = false): boolean {
  if (open || !bot.lastActive || !bot.botChatId) return false
  return bot.lastActive > Math.max(seen.baseline, seen.bots[botSeenKey(host, bot.name)] ?? 0)
}

/** The Bot Chat as read up to `at`; the same object when that's no news. */
export function seeBot(seen: BotsSeen, host: string, profile: string, at: number | undefined): BotsSeen {
  const key = botSeenKey(host, profile)
  if (!at || at <= (seen.bots[key] ?? 0)) return seen
  return { ...seen, bots: { ...seen.bots, [key]: at } }
}

/** Whether the room got messages since it was last on screen; never while it's open, nor one never seen (seedRooms). */
export function roomUnread(seen: BotsSeen, host: string, room: { roomId: string; latestSeq?: number }, open = false): boolean {
  if (open || room.latestSeq === undefined) return false
  const at = seen.rooms[roomSeenKey(host, room.roomId)]
  return at !== undefined && room.latestSeq > at
}

/** The room as read up to event `seq`; the same object when that's no news. */
export function seeRoom(seen: BotsSeen, host: string, roomId: string, seq: number | undefined): BotsSeen {
  const key = roomSeenKey(host, roomId)
  if (seq === undefined || seq <= (seen.rooms[key] ?? -1)) return seen
  return { ...seen, rooms: { ...seen.rooms, [key]: seq } }
}

/** Each room listed for the first time read up to what it holds; the same object when none is new. */
export function seedRooms(seen: BotsSeen, host: string, rooms: readonly { roomId: string; latestSeq?: number }[]): BotsSeen {
  let next = seen
  for (const room of rooms) {
    if (room.latestSeq !== undefined && next.rooms[roomSeenKey(host, room.roomId)] === undefined) next = seeRoom(next, host, room.roomId, room.latestSeq)
  }
  return next
}

/** Saves the Bot Chat as read up to `at` at once, outside React's state (so a closing chat window's last mark is kept), and tells this window's lists. */
export function markBotSeen(host: string, profile: string, at: number): void {
  const stored = loadBotsSeen()
  const next = seeBot(stored, host, profile, at)
  if (next === stored) return
  saveBotsSeen(next)
  window.dispatchEvent(new Event(BOTS_SEEN_EVENT))
}

/**
 * The bot whose Bot Chat is on screen. The roster names a Bot Chat by its newest segment, so once Hermes compacts it
 * the chat on screen goes by an older id: a pick made as a Bot Chat, or one that matched before, is still that bot's.
 * A remembered match belongs to the dashboard it was made on; another dashboard starts fresh (desktop#2586).
 * Otherwise the app icon would count the chat being read, with no dot in the bots list to say why (desktop issue 2568).
 */
export function useShownBot<B extends { name: string; botChatId?: string }>(
  bots: readonly B[] | null | undefined,
  selected: { id: string | null; profile?: string; botChat?: boolean },
  host = ''
): B | undefined {
  const matched = useRef<{ host: string; id: string; name: string } | null>(null)
  if (!selected.id) return undefined
  const byId = bots?.find(bot => bot.botChatId === selected.id)
  if (byId) {
    matched.current = { host, id: selected.id, name: byId.name }
    return byId
  }
  const remembered = matched.current?.host === host && matched.current.id === selected.id ? matched.current.name : undefined
  const name = selected.botChat ? (selected.profile ?? 'default') : remembered
  return name === undefined ? undefined : bots?.find(bot => bot.name.toLowerCase() === name.toLowerCase())
}

/**
 * While a Bot Chat shows (`host` and `profile` given), it's read up to now: when it comes up, as `activity` moves (its
 * replies landing, a turn ending) and when it goes. The roster's activity time comes from a debounced read that can
 * land after it's left, so the mark doesn't wait on it (DeepSeek, desktop#2005). The user's other devices read it too
 * once this window is in front, or, for a docked page, once `watched` says the main one is (issue 5584), and only while
 * the chat is `live`: a saved copy, drawn while it opens or Hermes can't be reached, may lack its newest reply.
 */
export function useSeesBotChat(host: string | undefined, profile: string | undefined, live: boolean, activity: readonly unknown[], watched?: () => Promise<boolean>): void {
  const readOnceWatched = useReadOnceWatched(!!host && !!profile && live, watched)
  useEffect(() => {
    if (!host || !profile) return
    const see = () => {
      markBotSeen(host, profile, Date.now())
      if (live) readOnceWatched(() => noteBotRead(host, profile, Date.now()))
    }
    see()
    return see
  }, [host, profile, live, ...activity])
}

/** Two copies as one: each bot and room at the later of the two, so no window's mark is lost. */
export function mergeBotsSeen(a: BotsSeen, b: BotsSeen): BotsSeen {
  const later = (x: Record<string, number>, y: Record<string, number>) => {
    const out = { ...x }
    for (const [key, value] of Object.entries(y)) if (!(key in out) || value > out[key]) out[key] = value
    return out
  }
  return { baseline: Math.min(a.baseline, b.baseline), bots: later(a.bots, b.bots), rooms: later(a.rooms, b.rooms) }
}

/** The window's bots' and rooms' read state, saved as it changes; `storage` events keep windows in step. */
export function useBotsSeen(): [BotsSeen, (change: (current: BotsSeen) => BotsSeen) => void] {
  const [seen, setSeen] = useState<BotsSeen>(() => {
    const loaded = loadBotsSeen()
    // The first look sets the baseline, kept so a relaunch doesn't move it.
    if (localStorage.getItem(STORAGE_KEY) === null) saveBotsSeen(loaded)
    return loaded
  })
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY) setSeen(loadBotsSeen())
    }
    const onMarked = () => setSeen(current => mergeBotsSeen(loadBotsSeen(current.baseline), current))
    window.addEventListener('storage', onStorage)
    window.addEventListener(BOTS_SEEN_EVENT, onMarked)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(BOTS_SEEN_EVENT, onMarked)
    }
  }, [])
  const update = useCallback((change: (current: BotsSeen) => BotsSeen) => {
    setSeen(current => {
      const next = change(current)
      if (next === current) return current
      // Every window writes this one key: what another saved since this window last heard stays (GLM, desktop#2005).
      const merged = mergeBotsSeen(loadBotsSeen(next.baseline), next)
      saveBotsSeen(merged)
      return merged
    })
  }, [])
  return [seen, update]
}
