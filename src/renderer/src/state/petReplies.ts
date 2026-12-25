/**
 * A bot's reply in its pet's bubble (Eric, 2026-12-18): when a bot whose pet is out on the desktop finishes a
 * reply, the pet says its first words for a while, and a click on them opens the chat. Each pet's bot's registry
 * (`session.active_list`) is read every PET_REPLY_POLL_MS while it's out; once a chat it was answering in is no longer
 * answering, the chat's newest stored rows give the reply. So it works for every chat of the bot's, the one on screen
 * or not, started anywhere, while Conduit's window is hidden too.
 */
import { atom } from 'nanostores'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PetSaid } from '../../../shared/petWindows'
import { petOutKey } from '../../../shared/petWindows'
import { lastLineOf } from './bots'
import { WORK, parseWork, workPath } from './work'
import { answeringIds, unscopedAnswer } from './liveStatus'
import { firstCharacters } from './petSaid'
import { storedRow } from './longChat'
import { fromHistory } from './transcript'
import type { HistoryRow } from './transcript'
import { lastReplyOf } from './transcriptReads'

/** How often a pet's bot's registry is read while its pet is out (a turn shorter than this can go unseen). */
export const PET_REPLY_POLL_MS = 4_000
/** How long a reply shows in the bubble. */
export const PET_REPLY_MS = 15_000
/** The most of a reply the bubble says. */
export const PET_REPLY_CHARS = 140
/** A turn whose end was seen only after this long without an answer from its registry is an old one's: it isn't said. */
export const PET_REPLY_STALE_MS = 2 * 60_000
/** How long a chat the bot's workstreams list didn't name is asked about again (a new workstream may not be listed yet). */
export const PET_REPLY_SORT_MS = 30_000
/** How long after a bot's work list failed to read it's asked again. */
export const PET_REPLY_LIST_RETRY_MS = 3 * PET_REPLY_POLL_MS
/** The newest rows read for the reply (a turn's last tool rows come before its words). */
const REPLY_ROWS = 12
const NO_REPLIES: ReadonlyMap<string, PetSaid> = new Map()
const NO_WORKING: ReadonlySet<string> = new Set()

const REPLIES_KEY = 'conduit.pets.replies'

/** Whether pets out on the desktop say their bots' replies: on unless turned off (the person who asked for it wants it). */
export const $petReplies = atom<boolean>(
  (() => {
    try {
      return localStorage.getItem(REPLIES_KEY) !== 'off'
    } catch {
      return true
    }
  })()
)

export function letPetsSayReplies(on: boolean) {
  $petReplies.set(on)
  try {
    if (on) localStorage.removeItem(REPLIES_KEY)
    else localStorage.setItem(REPLIES_KEY, 'off')
  } catch {
    // Kept for this run only.
  }
}

type Http = (method: 'GET', path: string) => Promise<unknown>
type Rpc = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export const replyRowsPath = (chatId: string, profile: string) =>
  `/api/sessions/${encodeURIComponent(chatId)}/messages?order=latest&limit=${REPLY_ROWS}&inline_images=false${
    profile && profile.toLowerCase() !== 'default' ? `&profile=${encodeURIComponent(profile)}` : ''
  }`

/**
 * A chat's newest stored rows as its reply's line, or null when the turn ended on no words of the bot's (an error,
 * a silence, a scheduled job's note). The id is the row's, so the same reply read twice is one line.
 */
export function replyLine(answer: unknown, chatId: string, profile: string, now: number): PetSaid | null {
  const rows = (answer as { messages?: unknown } | null)?.messages
  if (!Array.isArray(rows) || !rows.length) return null
  const stored = (rows as HistoryRow[]).map(storedRow)
  // Unlike an explicit read-last request, a pet announces completed answers only.
  const reply = lastReplyOf(fromHistory(stored).filter(item => item.kind !== 'assistant' || !item.commentaryOf))
  const text = reply ? lastLineOf(reply) : undefined
  if (!text) return null
  let tip = -1
  for (const row of stored) if (typeof row.row_id === 'number' && row.row_id > tip) tip = row.row_id
  const line: PetSaid = {
    id: `reply\n${chatId}\n${tip >= 0 ? tip : text}`,
    text: firstCharacters(text, PET_REPLY_CHARS) === text ? text : `${firstCharacters(text, PET_REPLY_CHARS - 1).trimEnd()}…`,
    until: now + PET_REPLY_MS,
    chat: { id: chatId, profile }
  }
  return line
}

/** The chats a registry answer has answering, each by its ids (runtime and stored). */
function answeringChats(answer: unknown): string[][] {
  const rows = (answer as { sessions?: unknown } | null)?.sessions
  if (!Array.isArray(rows)) return []
  return rows.flatMap(row => {
    const ids = answeringIds({ sessions: [row] })
    return ids.length ? [ids] : []
  })
}

/**
 * Which chats stopped answering since the last read: each chat a bot was answering in then (by its ids) that isn't
 * now, whatever its other chats are doing (a Bot Chat's turn ends while its workstreams run on). A registry that
 * didn't answer, or answered with rows that can't tell (#647), says nothing about its bot's chats.
 */
export function stoppedAnswering(
  was: ReadonlyMap<string, readonly (readonly string[])[]>,
  answers: readonly [name: string, answer: unknown][]
): { now: Map<string, readonly (readonly string[])[]>; stopped: [name: string, ids: readonly string[]][] } {
  const now = new Map<string, readonly (readonly string[])[]>()
  const stopped: [string, readonly string[]][] = []
  for (const [name, answer] of answers) {
    const before = was.get(name) ?? []
    if (answer === null || unscopedAnswer(answer)) {
      if (before.length) now.set(name, before)
      continue
    }
    const chats = answeringChats(answer)
    if (chats.length) now.set(name, chats)
    const still = new Set(chats.flat())
    for (const chat of before) if (!chat.some(id => still.has(id))) stopped.push([name, chat])
  }
  return { now, stopped }
}

/** The bot's workstreams' chat ids, by its workstreams list; null when the list couldn't be read. */
export async function workstreamIds(http: Http, name: string): Promise<ReadonlySet<string> | null> {
  const answer = await http('GET', workPath(WORK, name)).catch(() => null)
  return answer === null ? null : new Set(parseWork(answer).sessionIds)
}

/** Whether `ids` are one of the bot's workstreams, by its workstreams list (a failed read says no). */
export async function isWorkstream(http: Http, name: string, ids: readonly string[]): Promise<boolean> {
  const workstreams = await workstreamIds(http, name)
  return !!workstreams && ids.some(id => workstreams.has(id))
}

/**
 * Each pet out's bot read every PET_REPLY_POLL_MS while `reading` (`out`, their bots' profiles): `working` holds the
 * ones answering now in a chat that isn't one of their workstreams (by petOutKey), so a pet stands still while its
 * bot works on what you asked even when the shared registry read has backed off, and walks on while only its
 * workstreams run (Eric, 2026-12-19), and `replies` the replies they're saying now, by petOutKey, while `saying`. A chat's ids are the
 * registry's (runtime and stored): the first one the store answers for is the chat's.
 */
export function usePetReplies(
  rpc: Rpc,
  http: Http,
  out: readonly string[],
  reading: boolean,
  saying: boolean,
  host: string
): { replies: ReadonlyMap<string, PetSaid>; working: ReadonlySet<string> } {
  const [replyState, setReplies] = useState({ host, lines: NO_REPLIES })
  const [workState, setWorking] = useState({ host, bots: NO_WORKING })
  const replies = replyState.host === host ? replyState.lines : NO_REPLIES
  const working = workState.host === host ? workState.bots : NO_WORKING
  const calls = useRef({ rpc, http, saying, host })
  useLayoutEffect(() => {
    calls.current = { rpc, http, saying, host }
  }, [rpc, http, saying, host])
  const names = reading ? [...new Map(out.map(name => [petOutKey(name), name || 'default'])).values()].sort() : []
  const namesKey = names.join('\n')

  // A pet put back in, or the replies turned off: its line goes.
  useEffect(() => {
    const keep = new Set(namesKey && saying ? namesKey.split('\n').map(petOutKey) : [])
    setReplies(current => {
      if (calls.current.host !== host) return current
      if (current.host !== host) return { host, lines: NO_REPLIES }
      if (!current.lines.size) return current
      const kept = new Map([...current.lines].filter(([key]) => keep.has(key)))
      return kept.size === current.lines.size ? current : { host, lines: kept }
    })
  }, [host, namesKey, saying])

  // Each line goes when its time is up.
  useEffect(() => {
    if (!replies.size) return
    const next = Math.min(...[...replies.values()].map(line => line.until))
    const timer = window.setTimeout(
      () => setReplies(current => {
        if (calls.current.host !== host || current.host !== host || current.lines !== replies) return current
        return { host, lines: new Map([...current.lines].filter(([, line]) => line.until > Date.now())) }
      }),
      Math.max(0, next - Date.now()) + 20
    )
    return () => window.clearTimeout(timer)
  }, [host, replies])

  useEffect(() => {
    setWorking(current => {
      if (calls.current.host !== host) return current
      if (current.host === host && ((host && namesKey) || !current.bots.size)) return current
      return { host, bots: NO_WORKING }
    })
    if (!host || !namesKey) return
    const bots = namesKey.split('\n')
    let live = true
    const active = () => live && calls.current.host === host
    const get: Http = (method, path) => active() ? calls.current.http(method, path) : Promise.resolve(null)
    let timer: number | undefined
    let was = new Map<string, readonly (readonly string[])[]>()
    // When each bot's registry last answered (this computer's clock); each reply search's turn, in the order the
    // turns were seen ending, and the turn of the line each pet says.
    const heard = new Map<string, number>()
    // Whether each chat (by its ids) is one of its bot's workstreams, once its bot's list has said.
    const kinds = new Map<string, boolean>()
    // When each chat was first seen answering: a workstream's chat can be listed answering before its bot's list names
    // it, so a chat the list didn't name is asked about again until PET_REPLY_SORT_MS has passed.
    const seen = new Map<string, number>()
    const settled = (key: string) => {
      const at = seen.get(key)
      return kinds.get(key) === true || (kinds.has(key) && at !== undefined && Date.now() - at >= PET_REPLY_SORT_MS)
    }
    // When each bot's list last failed to read: it's asked again only every few reads (a host without the plugin's
    // route would otherwise be asked every read for a whole turn), while its pet holds.
    const failed = new Map<string, number>()
    const chatKey = (name: string, ids: readonly string[]) => `${petOutKey(name)}\n${ids.join('\n')}`
    const sort = async (now: ReadonlyMap<string, readonly (readonly string[])[]>) => {
      await Promise.all(
        [...now].map(async ([name, chats]) => {
          for (const ids of chats) if (!seen.has(chatKey(name, ids))) seen.set(chatKey(name, ids), Date.now())
          if (chats.every(ids => settled(chatKey(name, ids)))) return
          const lastFailed = failed.get(name)
          if (lastFailed !== undefined && Date.now() - lastFailed < PET_REPLY_LIST_RETRY_MS) return
          const workstreams = await workstreamIds(get, name)
          if (!active()) return
          // Unread, a chat counts as one you talk in (its pet holds) and is asked about again a little later.
          if (!workstreams) failed.set(name, Date.now())
          else failed.delete(name)
          if (workstreams) for (const ids of chats) kinds.set(chatKey(name, ids), ids.some(id => workstreams.has(id)))
        })
      )
    }
    let searches = 0
    const shown = new Map<string, number>()
    const say = async (name: string, ids: readonly string[]) => {
      const key = petOutKey(name)
      const search = ++searches
      const newer = () => (shown.get(key) ?? 0) > search
      // A workstream's end isn't said: its report comes back through the chat it was started from (Eric, 2026-12-19).
      // Asked afresh at its end: the list names a workstream by then.
      if (kinds.get(chatKey(name, ids)) === true || (await isWorkstream(get, name, ids))) return
      if (!active() || !calls.current.saying || newer()) return
      for (const id of ids) {
        const answer = await get('GET', replyRowsPath(id, name)).catch(() => null)
        // Gone, turned off, or a turn seen ending later already says its reply for this pet.
        if (!active() || !calls.current.saying || newer()) return
        const line = replyLine(answer, id, name, Date.now())
        // A chat with no rows here (another id of it), or whose turn ended on no words: the next chat may have them.
        if (!line) continue
        shown.set(key, search)
        setReplies(current => {
          if (!active() || !calls.current.saying) return current
          const lines = current.host === host ? current.lines : NO_REPLIES
          return lines.get(key)?.id === line.id ? current : { host, lines: new Map(lines).set(key, line) }
        })
        return
      }
    }
    const read = async () => {
      if (!active()) return
      const answers = await Promise.all(
        bots.map(async (name): Promise<[string, unknown]> => {
          if (!active()) return [name, null]
          const params = name.toLowerCase() !== 'default' ? { profile: name } : {}
          return [name, await calls.current.rpc('session.active_list', params).catch(() => null)]
        })
      )
      if (!active()) return
      const { now, stopped } = stoppedAnswering(was, answers)
      was = now
      const at = Date.now()
      // A turn that ended while its registry wasn't answering ended at some time in that gap: too old to say past the limit.
      const recent = stopped.filter(([name]) => at - (heard.get(name) ?? at) <= PET_REPLY_STALE_MS)
      for (const [name, answer] of answers) if (answer !== null && !unscopedAnswer(answer)) heard.set(name, at)
      await sort(now)
      if (!active()) return
      const busy = [...now]
        .filter(([name, chats]) => chats.some(ids => kinds.get(chatKey(name, ids)) !== true))
        .map(([name]) => petOutKey(name))
        .sort()
      setWorking(current => {
        if (!active()) return current
        if (current.host === host && current.bots.size === busy.length && busy.every(key => current.bots.has(key))) return current
        return { host, bots: new Set(busy) }
      })
      if (active() && calls.current.saying) for (const [name, ids] of recent) void say(name, ids)
      if (active()) timer = window.setTimeout(() => void read(), PET_REPLY_POLL_MS)
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [host, namesKey])

  return { replies, working }
}

/** What each pet says: its bot's own line through its pet (conduit_pet_say) first, else its newest reply. */
export function petLines(said: ReadonlyMap<string, PetSaid>, replies: ReadonlyMap<string, PetSaid>): ReadonlyMap<string, PetSaid> {
  if (!replies.size) return said
  const lines = new Map(replies)
  for (const [key, line] of said) lines.set(key, line)
  return lines
}
