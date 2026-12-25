/**
 * A bot's workstreams where people look for them (Eric, 2026-12-23): under
 * its row in the Bots list, and in the searches, each a click from its chat.
 * The names and the order are the phone's, for its bar over a bot's composer
 * (hermes-conduit's BotWorkBarList.swift and BotWorkSearch.swift).
 */
import { t } from '../../../shared/i18n'
import type { ContentHit } from './contentSearch'
import { searchFold } from './searchFold'
import { isHeldUp, isWorking, needsYou, shownTitle, statusText, statusWord, workTone, type WorkItem, type WorkTone } from './work'

/** A workstream as the Bots list and the searches draw it. */
export interface WorkChat {
  ref: string
  sessionId: string
  title: string
  tone: WorkTone
  /** Where it stands, at its row's end: the step it's on, else its status; "" once it's simply done. */
  note: string
  /** Under way, or stopped on the user; anything else is finished. */
  going: boolean
  pinned: boolean
  /** When it finished or last changed; 0 while it's going, so its every step isn't a change to the list. */
  at: number
}

/** With less than this going on, the open bot's last finished fill its rows, as they fill the phone's bar. */
export const SIDE_LEAST = 3
/** A bot that isn't open shows no more rows than this, so a busy one can't push the others off the screen. */
export const SIDE_MOST = 5
/** How long a result nobody has opened stays under a bot that isn't open. */
export const SIDE_RECENT_MS = 24 * 60 * 60 * 1000

export function workChat(item: WorkItem): WorkChat {
  const going = needsYou(item) || isWorking(item) || isHeldUp(item) || item.status === 'waiting'
  const step = item.checklist.findIndex(one => one.state === 'doing')
  return {
    ref: item.ref,
    sessionId: item.sessionId,
    title: shownTitle(item),
    tone: workTone(item),
    note:
      !needsYou(item) && isWorking(item) && step >= 0
        ? t('Step {step} of {count}', { step: step + 1, count: item.checklist.length })
        : item.status === 'done' && !going
          ? ''
          : statusText(item),
    going,
    pinned: item.pinned,
    at: going ? 0 : item.updatedAt
  }
}

/** The workstreams with a chat to open: not asks to other bots, a call's jobs (the call's chat has those) or resolved ones. */
export const workChats = (items: readonly WorkItem[]): WorkChat[] =>
  items.filter(item => item.kind === 'workstream' && !item.fromCall && !item.closed && !!item.sessionId).map(workChat)

/** The order workstreams started in, by their numbers (W3 before W12). */
const started = (chat: WorkChat) => Number(chat.ref.replace(/\D+/g, '')) || 0

export interface SideWork {
  rows: WorkChat[]
  /** Finished ones with no row, for the open bot's last row, which opens its Work list. */
  finished: number
  /** Ones still going with no row, under a bot that isn't open. */
  more: number
}

/**
 * The rows under a bot: what waits on the user, then what runs, newest
 * started first, which holds a row still while its work moves on. A bot that
 * isn't open adds only results of the last day nobody has opened. The open
 * one adds what the user pinned and its last finished, up to three rows, so
 * its workstreams are there between jobs too; the one on screen is always
 * among them.
 */
export function sideWork(
  chats: readonly WorkChat[],
  { open = false, onScreen = null, now = Date.now() }: { open?: boolean; onScreen?: WorkChat | null; now?: number } = {}
): SideWork {
  const going = chats.filter(chat => chat.going).sort((a, b) => started(b) - started(a))
  const rows = [...going.filter(chat => chat.tone === 'needs'), ...going.filter(chat => chat.tone !== 'needs')]
  const rest = chats.filter(chat => !chat.going).sort((a, b) => b.at - a.at)
  if (!open) {
    const unseen = rest.filter(chat => (chat.tone === 'ready' || chat.tone === 'failed') && chat.at > now - SIDE_RECENT_MS)
    const shown = [...rows.slice(0, SIDE_MOST), ...unseen.slice(0, Math.max(0, SIDE_LEAST - rows.length))]
    return { rows: shown, finished: 0, more: Math.max(0, rows.length - SIDE_MOST) }
  }
  rows.push(...rest.filter(chat => chat.pinned))
  rows.push(...rest.filter(chat => !chat.pinned).slice(0, Math.max(0, SIDE_LEAST - rows.length)))
  if (onScreen && !rows.some(chat => chat.ref === onScreen.ref)) rows.push(onScreen)
  return { rows, finished: rest.filter(chat => !rows.some(row => row.ref === chat.ref)).length, more: 0 }
}

/** Names longer than this are shortened to their first part. */
export const LONG_NAME = 24
const BREAKS = [': ', ' - ', ' – ', ' — ', ' · ', ' (', ', ', '; ', '：', '（', '，', '、']

/**
 * A long title's part before its first colon, dash, bracket or comma, when
 * it's enough to know the work by ("Contributor fixes: session titles" reads
 * "Contributor fixes"); the whole title otherwise.
 */
export function shortName(title: string): string {
  const whole = title.trim()
  if ([...whole].length <= LONG_NAME) return whole
  const ends = BREAKS.map(end => whole.indexOf(end)).filter(at => at >= 0)
  if (!ends.length) return whole
  const head = whole.slice(0, Math.min(...ends)).trim()
  // One short word ("Conduit", "Fix") could be any of the bot's work.
  return head.includes(' ') || [...head].length >= 10 ? head : whole
}

/**
 * Each row's name, by its ref. Two that start the same would look the same,
 * cut to the row, so their numbers go first ("W12 · Release notes"): with
 * one of the bot's (`among`) that has no row here too, which it could be
 * taken for, and so a name stays put as the other comes and goes.
 */
export function sideNames(rows: readonly WorkChat[], among: readonly WorkChat[] = []): ReadonlyMap<string, string> {
  const start = (name: string) => [...name].slice(0, LONG_NAME).join('').toLowerCase()
  const starts = new Map([...among, ...rows].map(row => [row.ref, start(shortName(row.title))]))
  const counts = new Map<string, number>()
  for (const name of starts.values()) counts.set(name, (counts.get(name) ?? 0) + 1)
  return new Map(
    rows.map(row => {
      const name = shortName(row.title)
      return [row.ref, row.ref && counts.get(start(name))! > 1 ? `${row.ref} · ${name}` : name]
    })
  )
}

/** The workstreams whose name or number holds the query, what's going first, then the last finished. */
export function namedWork(chats: readonly WorkChat[], query: string): WorkChat[] {
  const needle = searchFold(query.trim())
  if (!needle) return []
  return chats
    .filter(chat => searchFold(chat.title).includes(needle) || searchFold(chat.ref) === needle)
    .sort((a, b) => Number(b.going) - Number(a.going) || (a.going ? started(b) - started(a) : b.at - a.at))
}

/** Hermes' name for a workstream's chat ends in a code that keeps two of one name apart ("Login bug · 6e69f0b9322f"). */
const CHAT_CODE = / · [0-9a-f]{12}$/

/** A workstream a Chats search found. */
export interface WorkMatch {
  key: string
  /** The other combined dashboard its bot is on; none for the one on screen. */
  host?: string
  profile: string
  botName: string
  sessionId: string
  title: string
  /** Its number and where it stands: "" for a resolved one, known only by its chat. */
  ref: string
  note: string
}

/** One bot whose workstreams a search looks through. */
export interface WorkBot {
  host?: string
  profile: string
  botName: string
  chats: readonly WorkChat[]
  /** The chats of every workstream it ever had: a resolved one has left `chats`. */
  sessions?: readonly string[]
}

const matchOf = (bot: WorkBot, chat: WorkChat): WorkMatch => ({
  key: `${bot.host ?? ''}\u0000${bot.profile.toLowerCase()}\u0000${chat.sessionId}`,
  ...(bot.host ? { host: bot.host } : {}),
  profile: bot.profile,
  botName: bot.botName,
  sessionId: chat.sessionId,
  title: chat.title,
  ref: chat.ref,
  note: chat.note || statusWord('done')
})

/** The workstreams a search finds by name among `bots`: what's going on any of them, then the last finished. */
export function workNamed(bots: readonly WorkBot[], query: string): WorkMatch[] {
  const found = bots.flatMap(bot => namedWork(bot.chats, query).map(chat => ({ chat, match: matchOf(bot, chat) })))
  const finished = found.filter(one => !one.chat.going).sort((a, b) => b.chat.at - a.chat.at)
  return [...found.filter(one => one.chat.going), ...finished].map(one => one.match)
}

/** Whether one of `ids` is the chat of a workstream of this bot's, a resolved one's too. */
export const isItsWork = (work: { chats?: readonly WorkChat[]; sessions?: readonly string[] } | undefined, ids: readonly (string | null | undefined)[]): boolean =>
  !!work && (!!work.chats?.some(chat => ids.includes(chat.sessionId)) || !!work.sessions?.some(id => ids.includes(id)))

/** The workstream on screen, for its bot's rows: another dashboard's chat says only its id and title, and a resolved one has left `chats`. */
export function workOnScreen(work: { chats?: readonly WorkChat[]; sessions?: readonly string[] } | undefined, chat: { id: string; title?: string }): WorkChat | null {
  if (!isItsWork(work, [chat.id])) return null
  return (
    work?.chats?.find(one => one.sessionId === chat.id) ??
    { ref: '', sessionId: chat.id, title: (chat.title ?? '').replace(CHAT_CODE, ''), tone: 'done', note: '', going: false, pinned: false, at: 0 }
  )
}

/**
 * The workstream a message match was found in, or null for an ordinary
 * chat's. Its own bot's only, since two can hold a chat of the same id. A
 * resolved one has left its bot's list, and is known only by its chat.
 */
export function workOfHit(hit: ContentHit, bots: readonly WorkBot[]): WorkMatch | null {
  const ids = [hit.sessionId, ...(hit.lineageRoot ? [hit.lineageRoot] : [])]
  const bot = bots.find(one => (one.host ?? '') === (hit.host ?? '') && one.profile.toLowerCase() === hit.profile.toLowerCase())
  if (!bot || !isItsWork(bot, ids)) return null
  const chat = bot.chats.find(one => ids.includes(one.sessionId))
  if (chat) return matchOf(bot, chat)
  return {
    key: `${hit.host ?? ''}\u0000${hit.profile.toLowerCase()}\u0000${hit.sessionId}`,
    ...(hit.host ? { host: hit.host } : {}),
    profile: hit.profile,
    botName: bot.botName,
    sessionId: hit.sessionId,
    title: hit.title.replace(CHAT_CODE, ''),
    ref: '',
    note: ''
  }
}

/** Whose a match is, at its row's end ("Herta · W12"). */
export const matchPlace = (match: WorkMatch): string => (match.ref ? `${match.botName} · ${match.ref}` : match.botName)
