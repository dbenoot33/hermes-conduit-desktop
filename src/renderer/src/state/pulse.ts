/**
 * The Pulse screen, after the phone's (PulseFeed.swift): the cards Pulse
 * brought (follow-ups, report items, reports, morning briefs) from the
 * Conduit plugin's `/pulse/feed`, and what a tap on one tells Pulse: a
 * thumbs up or down (with why), Done, Not now, Do it. Pulse is one per
 * host, so nothing here names a profile.
 */
import { parseLook, statusTitle, type PulseLook } from './pulseLook'
import { t } from '../../../shared/i18n'

export const PULSE = '/api/plugins/conduit_push/pulse'

export interface PulseCard {
  id: number
  /** "followup", "noticed" (one of a report's items), "report" or "brief". */
  kind: string
  /** "push", "screen" or "brief". */
  level: string
  title: string
  quote: string
  news: string
  why: string
  profile: string
  chatId: string
  chatTitle: string
  /** The Kanban task whose worker's session the chat is; "" for one not named. */
  kanbanTask?: string
  /** What it's about, as Pulse keys it ("item:41", "job:default:3", a feed report's "feed:…", plugin 0.150.0). */
  subject?: string
  /**
   * Why Do it goes past the card's chat (notifier 0.228.0, issue 3827): "gateway" for a messaging
   * platform's chat, "idle" for one quiet for three days, "cron" for a scheduled job's run, which
   * takes no messages (issue 5522). Do it opens a new chat in its place.
   */
  doItElsewhere?: string
  /**
   * Where Do it went the last time it got a card of this kind done (notifier 0.235.0): Do it goes there first, ahead
   * of Settings > Pulse's bot (Eric, 2026-12-05).
   */
  doItLike?: DoItLike
  itemId?: number
  /** A report item's topic ("date", "promise", "deadline"…). */
  topic: string
  createdAt?: number
  seenAt?: number
  briefedAt?: number
  dismissedAt?: number
  restUntil?: number
  doneAt?: number
  doneBy: string
  /** "up", "down" or "". */
  rating: string
  reason: string
  ratedAt?: number
  /** Why it came back after a Do it that stalled: "unsent", "not_done" or "". */
  back: string
  backActedAt?: number
  /** When Do it was last tapped on it (plugin 0.222.6): it stays up, in progress, until it's done, put away or back (notifier issue 1234). */
  actedAt?: number
  /** What its turn looked at first: "calendar", "phone", "contacts", "maps", "web", "location". */
  looked: string[]
  /** The pick it was made from (plugin 0.150.0, asked with looks=1). */
  look: PulseLook | null
  /** Rewritten since, because the thing it follows changed. */
  updatedAt?: number
  /** A suggestion's (kind "proposal", 0.98.0): what Add asks the phone to add. */
  proposal: PulseProposal | null
}

export type ProposalState = 'waiting' | 'adding' | 'added' | 'changed' | 'failed' | 'not_added' | 'expired' | 'removing' | 'removed'
const PROPOSAL_STATES: ProposalState[] = ['waiting', 'adding', 'added', 'changed', 'failed', 'not_added', 'expired', 'removing', 'removed']

/**
 * A suggestion Pulse made instead of changing the phone (plugin 0.98.0,
 * `pulse_proposals`), after the phone's PulseProposal: an event or reminder
 * its turn would have added. Add asks the phone for it, which asks there
 * first when another device tapped Add.
 */
export interface PulseProposal {
  id: number
  /** "add_event" or "add_reminder". */
  kind: string
  /** What it adds and where, in the plugin's words ("Add to Personal: Dinner at Nopa, Sat 25 Oct, 19:00 to 21:00"). */
  line: string
  state: ProposalState
  /** The phone's reason, when it couldn't add it or changed it. */
  note: string
}

export function parseProposal(raw: unknown): PulseProposal | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = int(row.id)
  const state = row.state as ProposalState
  if (id === undefined || !PROPOSAL_STATES.includes(state)) return null
  return { id, kind: str(row.kind), line: str(row.line), state, note: str(row.note) }
}

/** Still to settle: waiting for Add, or on its way to the phone. */
export const proposalIsOpen = (p: PulseProposal) => p.state === 'waiting' || p.state === 'adding'
/** Undo takes it off the phone again. */
export const proposalCanUndo = (p: PulseProposal) => p.state === 'added' || p.state === 'changed'
export const proposalInFlight = (p: PulseProposal) => p.state === 'adding' || p.state === 'removing'

/** Where it stands, as its card says it once Add was tapped (or it settled without it). */
export function proposalStateText(p: PulseProposal): string {
  const event = p.kind === 'add_event'
  switch (p.state) {
    case 'waiting':
      return ''
    case 'adding':
      return t('Adding…')
    case 'added':
      return event ? t('Added to your calendar') : t('Added to your reminders')
    case 'changed':
      return t('Added, then changed on your phone')
    case 'failed':
      return t("Couldn't add it")
    case 'not_added':
      return t('Not added')
    case 'expired':
      return t('Expired')
    case 'removing':
      return t('Removing…')
    case 'removed':
      return event ? t('Removed from your calendar') : t('Removed from your reminders')
  }
}

export type QuietReason = 'until' | 'day'

export interface PulseFeed {
  cards: PulseCard[]
  unseen: number
  /** How many cards are urgent, due today or overdue, for the app icon's number; 0 from an older plugin. */
  due: number
  homeChatId: string
  /** The profile Pulse runs in: a card from no chat gets a new chat there. */
  profile: string
  quietNow: QuietReason | null
  quietEndsAt?: number
  /** Pulse's turns failing in a row, in the plugin's words (plugin 0.225.0):
   * how many and since when; "" while they get through or from an older plugin. */
  trouble: string
  /** What Pulse lost sight of (plugin 0.293.0): a source shared with it that stopped syncing. */
  lostAccess: LostAccess[]
}

/** A source Pulse lost sight of: the phone's calendar and reminders, or where you are, not synced for two days. */
export interface LostAccess {
  source: 'phone' | 'location'
  device: string
  /** Milliseconds. */
  since: number
}

export function parseLostAccess(raw: unknown): LostAccess[] {
  return (Array.isArray(raw) ? raw : []).flatMap(item => {
    const o = (item ?? {}) as Record<string, unknown>
    const since = when(o.since)
    return (o.source === 'phone' || o.source === 'location') && since !== undefined
      ? [{ source: o.source, device: str(o.device).trim(), since }]
      : []
  })
}

/** The banner's words for one. */
export function lostAccessLine(lost: LostAccess, language?: string): string {
  const device = lost.device || t('your phone')
  const day = new Date(lost.since).toLocaleDateString(language, { weekday: 'short', day: 'numeric', month: 'short' })
  return lost.source === 'phone'
    ? t('Pulse hasn’t had an update from {device} since {day}, so it may have missed changes to your calendar or reminders. Opening CollaborativeIA there catches it up.', { device, day })
    : t('Pulse hasn’t heard where you are from {device} since {day}. Opening CollaborativeIA there catches it up.', { device, day })
}

const str = (value: unknown): string => (typeof value === 'string' ? value : '')
const int = (value: unknown): number | undefined => (typeof value === 'number' && Number.isInteger(value) ? value : undefined)
/** The plugin's epoch seconds as milliseconds. */
const when = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value * 1000 : undefined)

export function parseCard(raw: unknown): PulseCard | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = int(row.id)
  if (id === undefined) return null
  return {
    id,
    kind: str(row.kind),
    level: str(row.level),
    title: str(row.title),
    quote: str(row.quote),
    news: str(row.news),
    why: str(row.why),
    profile: str(row.profile),
    chatId: str(row.chat_id),
    chatTitle: str(row.chat_title),
    kanbanTask: typeof row.kanban_task === 'string' ? row.kanban_task : undefined,
    subject: str(row.subject) || undefined,
    doItElsewhere: str(row.do_it_elsewhere) || undefined,
    doItLike: doItLike(row.do_it_like),
    itemId: int(row.item_id),
    topic: str(row.topic),
    createdAt: when(row.created_at),
    seenAt: when(row.seen_at),
    briefedAt: when(row.briefed_at),
    dismissedAt: when(row.dismissed_at),
    restUntil: when(row.rest_until),
    doneAt: when(row.done_at),
    doneBy: str(row.done_by),
    rating: str(row.rating),
    reason: str(row.reason),
    ratedAt: when(row.rated_at),
    back: str(row.back),
    backActedAt: when(row.back_acted_at),
    actedAt: when(row.acted_at),
    looked: Array.isArray(row.looked) ? row.looked.filter((s): s is string => typeof s === 'string') : [],
    look: parseLook(row.look),
    updatedAt: when(row.updated_at),
    proposal: parseProposal(row.proposal)
  }
}

export function parseFeed(raw: unknown): PulseFeed {
  const object = (raw ?? {}) as Record<string, unknown>
  const quiet = object.quiet_now === 'until' || object.quiet_now === 'day' ? object.quiet_now : null
  return {
    cards: (Array.isArray(object.cards) ? object.cards : []).map(parseCard).filter((card): card is PulseCard => card !== null),
    unseen: int(object.unseen) ?? 0,
    due: Math.max(0, int(object.due) ?? 0),
    homeChatId: str(object.home_chat_id),
    profile: str(object.profile) || 'default',
    quietNow: quiet,
    quietEndsAt: quiet ? when(object.quiet_ends_at) : undefined,
    trouble: str(object.trouble).trim(),
    lostAccess: parseLostAccess(object.lost_access)
  }
}

const isNoticed = (card: PulseCard) => card.kind === 'noticed'
/** A report item Pulse found on its own: nothing remembered is behind it. */
const isFound = (card: PulseCard) => isNoticed(card) && card.itemId === undefined

/** Done or swiped away: under Done and cleared. */
export const isCleared = (card: PulseCard) =>
  card.doneAt !== undefined || card.dismissedAt !== undefined || (card.kind === 'proposal' && !(card.proposal && proposalIsOpen(card.proposal)))

/**
 * The cards New lists after a feed read: the ones unseen when the page's first read landed, and any unseen card a
 * later read brings, as one back from a rest (phone issue 4566). `current` comes back when nothing joins, so the page
 * draws nothing for an unchanged read.
 */
export function freshAfterRead(current: ReadonlySet<number> | null, cards: readonly PulseCard[]): Set<number> {
  const unseen = cards.filter(card => !card.seenAt && !isCleared(card)).map(card => card.id)
  if (current && unseen.every(id => current.has(id))) return current as Set<number>
  return new Set([...(current ?? []), ...unseen])
}

/** How long the Pulse page waits before a read tries a failed mark-seen again. */
export const SEEN_RETRY_MS = 30_000

/**
 * Whether a feed read marks the cards seen: when a card joined New, or when an earlier mark failed and its retry time
 * has come. The reload a failed mark brings comes before that time, so a host that keeps refusing isn't asked in a loop.
 */
export function markSeenDue(joined: boolean, retryAt: number | null, now: number): boolean {
  return joined || (retryAt !== null && now >= retryAt)
}

/** Put away by Not now or Wrong time, and not done meanwhile. */
export const isResting = (card: PulseCard) => card.dismissedAt !== undefined && card.doneAt === undefined

/** Held for the morning brief and not in one yet. */
export const isHeld = (card: PulseCard) => card.level === 'brief' && card.briefedAt === undefined

/** Follow-ups and report items take thumbs; a whole report or brief is Hermes' own reply. */
export const isRatable = (card: PulseCard) => card.kind === 'followup' || isNoticed(card)

/** Done: a follow-up or report item, one Pulse found on its own too. */
export const canBeDone = (card: PulseCard) => (card.kind === 'followup' || isNoticed(card)) && (card.itemId !== undefined || isFound(card))

const hasReminder = (card: PulseCard) => !!(card.news || card.title)

/** Do it: in the chat it came from, or a new chat for one from no chat. */
export const canAct = (card: PulseCard) =>
  (card.kind === 'followup' || isNoticed(card)) && hasReminder(card) && !isCleared(card) &&
  // A calendar entry's card with no named step is a reminder: nothing to do but go (Eric, 2026-12-03).
  card.look?.reminder !== true

/** Not now's "Don't bring it back": only a card without Done (a whole report). */
export const canPutAwayForGood = (card: PulseCard) => !canBeDone(card)

/** Pulse put it away following the calendar: its day or time changed, or its entry is cancelled or gone (notifier issue 1334). */
export const isPutAwayByCalendar = (card: PulseCard) => !isResting(card) && (card.doneBy === 'moved' || card.doneBy === 'calendar')

/**
 * The morning brief's own card folds, as the phone's does, where other cards have Not now (phone issue 4139):
 * resting a brief only hid it until the next one replaced it. A fold is kept on this computer for that brief,
 * by its host, its id and when it came, so another host's brief with the same id (two briefs made the same
 * second) stays open.
 */
export const foldsAway = (card: PulseCard) => card.kind === 'brief'
export const briefFoldKey = (card: PulseCard, host = '') => `${host ? `${host}\u001f` : ''}${card.id}:${card.createdAt ?? 0}`
export const FOLDED_BRIEFS_KEY = 'conduit.pulse.foldedBriefs.v1'
const FOLDED_BRIEFS_MAX = 30

type FoldStore = Pick<Storage, 'getItem' | 'setItem'>

export function readFoldedBriefs(storage: FoldStore = localStorage): string[] {
  try {
    const kept = JSON.parse(storage.getItem(FOLDED_BRIEFS_KEY) ?? '[]')
    return Array.isArray(kept) ? kept.filter((key): key is string => typeof key === 'string').slice(-FOLDED_BRIEFS_MAX) : []
  } catch {
    return []
  }
}

/** Folds a brief or opens it again, and keeps the newest folds. */
export function foldBrief(key: string, folded: boolean, storage: FoldStore = localStorage): string[] {
  const next = readFoldedBriefs(storage).filter(kept => kept !== key)
  if (folded) next.push(key)
  const kept = next.slice(-FOLDED_BRIEFS_MAX)
  try {
    storage.setItem(FOLDED_BRIEFS_KEY, JSON.stringify(kept))
  } catch {
    // A full or closed store: the fold lasts while the page does.
  }
  return kept
}

/** Opens its own chat: one it came from that isn't a Kanban worker's. */
export const hasChat = (card: PulseCard) => !!card.chatId && card.kanbanTask === undefined

/** Do it can open the card's own chat, by itself or picked: never a scheduled job's run, where Hermes refuses messages (issue 5522). */
export const canDoItInOwnChat = (card: PulseCard) => hasChat(card) && card.doItElsewhere !== 'cron'

/**
 * Do it opens the card's own chat: not one Pulse says is a poor place to act, a messaging
 * platform's or one gone quiet, which gets a new chat instead (issue 3827).
 */
export const doItOpensOwnChat = (card: PulseCard, picked?: DoItTarget) =>
  canDoItInOwnChat(card) && (picked ? picked.kind === 'own' : !card.doItElsewhere)

/**
 * Where Do it goes for one card, picked from its menu (right-click on Do it), as the phone's long
 * press does: the card's own chat, a new chat, or a bot's Bot Chat (issue 3827).
 */
export type DoItTarget = { kind: 'own' } | { kind: 'new' } | { kind: 'bot'; name: string; chatId: string; title: string }

/** A bot Do it can go to: one the Bots list shows that has its Bot Chat, which acted names. */
export const doItBots = <B extends { name: string; title: string; botChatId?: string; hidden?: boolean }>(bots: readonly B[] | null | undefined) =>
  (bots ?? []).filter(bot => !bot.hidden && !!bot.botChatId)

/** Where Do it last got a card of a kind done, as the feed's "do_it_like" says: a bot's Bot Chat (its profile, "" for the main one), a new chat, or the card's own chat. */
export type DoItLike = { route: 'bot' | 'new' | 'own'; profile: string }

function doItLike(value: unknown): DoItLike | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { route, profile } = value as { route?: unknown; profile?: unknown }
  if (route !== 'bot' && route !== 'new' && route !== 'own') return undefined
  return { route, profile: typeof profile === 'string' ? profile : '' }
}

/**
 * Where Do it goes for `card` with no pick of the user's: where it last got a card of the kind done (`doItLike`), while
 * that place is still there (the bot one of `bots`, the card's own chat one it has); undefined otherwise, and Settings >
 * Pulse's bot.
 */
export function learnedDoItTarget<B extends { name: string; title: string; botChatId?: string; hidden?: boolean; isDefault?: boolean }>(
  card: PulseCard,
  bots: readonly B[] | null | undefined
): DoItTarget | undefined {
  const like = card.doItLike
  if (!like) return undefined
  if (like.route === 'new') return { kind: 'new' }
  if (like.route === 'own') return canDoItInOwnChat(card) ? { kind: 'own' } : undefined
  const bot = doItBots(bots).find(b => (like.profile ? b.name === like.profile : !!b.isDefault))
  return bot ? { kind: 'bot', name: bot.name, chatId: bot.botChatId ?? '', title: bot.title } : undefined
}

/**
 * The line a card shows when Do it goes where it last got the kind done and that isn't where it would go otherwise
 * (`saved`: Settings > Pulse's bot); null when it isn't.
 */
export function likeLastTimeText(card: PulseCard, learned: DoItTarget | undefined, saved: string | null): string | null {
  if (!learned) return null
  const ownByDefault = doItOpensOwnChat(card)
  const usualBot = ownByDefault ? null : saved
  if (learned.kind === 'bot')
    return usualBot === learned.name ? null : t("Do it goes to {name}'s Agent Chat, like last time", { name: learned.title })
  if (learned.kind === 'new') return ownByDefault || usualBot ? t('Do it opens a new chat, like last time') : null
  return ownByDefault ? null : t('Do it opens its chat, like last time')
}

/**
 * What Do it leaves in the composer (`words`: an Ask's, else the card's reminder), and in a chat
 * that took the place of the card's own, where it came from, so Hermes can look there.
 */
export function doItMessage(card: PulseCard, words?: string, picked?: DoItTarget): string {
  const message = words ?? actionMessage(card)
  if (!hasChat(card) || doItOpensOwnChat(card, picked)) return message
  // Its session id too (`profile/id` for a named profile), which Hermes' session search takes.
  const session = card.profile ? `${card.profile}/${card.chatId}` : card.chatId
  const cameFrom = card.chatTitle
    ? t('This came up in my chat “{title}” (session {session}). Look there if you need more of what was said.', { title: card.chatTitle, session })
    : t('This came up in another chat of mine (session {session}). Look there if you need more of what was said.', { session })
  return `${message}\n\n${cameFrom}`
}

/** The card's heading: a report item's topic, else its kind. */
export function heading(card: PulseCard): string {
  if (isNoticed(card)) return topicTitle(card.topic)
  switch (card.kind) {
    case 'followup':
      return t('Follow-ups')
    case 'report':
      return t('Reports')
    case 'brief':
      return t('Morning brief')
    case 'proposal':
      return t('Suggestion')
    default:
      return t('Pulse')
  }
}

export function topicTitle(topic: string): string {
  switch (topic) {
    case 'commitment':
      return t('Commitment')
    case 'promise':
      return t('Promise')
    case 'date':
      return t('Date')
    case 'follow-up':
      return t('Follow-up')
    case 'reminder':
      return t('Reminder')
    case 'watch':
      return t('Watching')
    case 'intention':
      return t('Plan')
    case 'interest':
      return t('Interest')
    case 'fact':
      return t('Worth knowing')
    case 'deadline':
      return t('Deadline')
    case 'next':
      return t('Next step')
    case 'prep':
      return t('Getting ready')
    default:
      return t('Noticed')
  }
}

/** A card's colour by what it's about, as the phone tints it. */
export function tint(card: PulseCard): string {
  return isNoticed(card) ? topicTint(card.topic) : 'var(--accent)'
}

/** A report item's topic's colour. */
export function topicTint(topic: string): string {
  switch (topic) {
    case 'commitment':
    case 'promise':
    case 'follow-up':
      return 'var(--accent)'
    case 'date':
    case 'reminder':
      return '#3b82f6'
    case 'watch':
      return '#a855f7'
    case 'intention':
    case 'interest':
      return '#14b8a6'
    case 'fact':
      return '#22c55e'
    case 'deadline':
      return '#f97316'
    case 'next':
      return '#6366f1'
    case 'prep':
      return 'var(--pulse-cyan)'
    default:
      return 'var(--text-3)'
  }
}

/**
 * What Do it leaves in the chat's composer: the reminder, and an ask that
 * fits what the card is about, for the user to send or change.
 */
export function actionMessage(card: PulseCard): string {
  const reminder = card.news || card.title
  if (card.kanbanTask !== undefined) {
    return card.kanbanTask
      ? t(
          "Pulse reminded me: {reminder}\n\nIt came up in the work on Kanban task {task}. Check the task on the board, and if it's stuck, get it going again.",
          { reminder, task: card.kanbanTask }
        )
      : t("Pulse reminded me: {reminder}\n\nIt came up in the work on a Kanban task. Find the task on the board, and if it's stuck, get it going again.", {
          reminder
        })
  }
  switch (card.kind === 'followup' ? 'promise' : card.topic) {
    case 'promise':
      return t('Pulse reminded me: {reminder}\n\nGo ahead with it now.', { reminder })
    case 'commitment':
    case 'reminder':
    case 'intention':
    case 'follow-up':
    case 'next':
      return t("Pulse reminded me: {reminder}\n\nLet's take care of it now.", { reminder })
    case 'date':
      return t('Pulse brought this up: {reminder}\n\nHelp me get ready for it.', { reminder })
    case 'deadline':
      return t('Pulse brought this up: {reminder}\n\nHelp me take care of it before then.', { reminder })
    case 'watch':
      return t('Pulse brought this up: {reminder}\n\nWhere does that stand now?', { reminder })
    case 'interest':
      return t('Pulse brought this up: {reminder}\n\nTell me more.', { reminder })
    default:
      return t("Pulse brought this up: {reminder}\n\nLet's look into it.", { reminder })
  }
}

export type DownReason = 'not_relevant' | 'already_knew' | 'too_late' | 'too_often' | 'wrong_time'
export const DOWN_REASONS: DownReason[] = ['not_relevant', 'already_knew', 'too_late', 'too_often', 'wrong_time']

export function reasonTitle(reason: string): string {
  switch (reason) {
    case 'not_relevant':
      return t('Not relevant')
    case 'already_knew':
      return t('I already knew')
    case 'too_late':
      return t('Too late')
    case 'too_often':
      return t('Too often')
    case 'wrong_time':
      return t('Wrong time')
    default:
      return ''
  }
}

export type Rest = 'half_hour' | 'later_today' | 'tomorrow' | 'next_week'
export const RESTS: Rest[] = ['later_today', 'tomorrow', 'next_week']

export function restChoices(capabilities: readonly string[] | null): Rest[] {
  return capabilities?.includes('pulse_rest') && capabilities.includes('pulse_half_hour')
    ? ['half_hour', ...RESTS]
    : RESTS
}

export function restTitle(rest: Rest): string {
  if (rest === 'half_hour') return t('+30 minutes')
  return rest === 'later_today' ? t('Later today') : rest === 'tomorrow' ? t('Tomorrow') : t('Next week')
}

const dayStart = (ms: number) => {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

/** When a card put off comes back, or Pulse's quiet ends, as the phone says it. */
export function backText(at: number, now = Date.now(), language?: string): string {
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000)
  if (days <= 0) return t('Back later today')
  if (days === 1) return t('Back tomorrow')
  if (days < 7) return t('Back on {day}', { day: new Date(at).toLocaleDateString(language, { weekday: 'long' }) })
  return t('Back next week')
}

/** A put-away or done card's label: what put it away and when it comes back, or who saw it done. */
export function clearedTitle(card: PulseCard, now = Date.now(), language?: string): string {
  if (!isResting(card)) {
    // Put away by Pulse following the calendar (notifier issue 1334): what the card said about a day stopped being true. Not done.
    if (card.doneBy === 'moved') return t('The day changed')
    if (card.doneBy === 'calendar') return t('No longer on the calendar')
    return card.doneBy === 'pulse' ? t('Done, seen in the chat') : t('Done')
  }
  const wrongTime = card.reason === 'wrong_time' && card.ratedAt !== undefined && Math.abs((card.dismissedAt ?? 0) - card.ratedAt) < 1000
  const away = wrongTime ? t('Wrong time') : t('Not now')
  return card.restUntil ? `${away} · ${backText(card.restUntil, now, language)}` : away
}

/**
 * Do it was tapped and the card isn't done or put away: dimmed and marked In
 * progress, as on the phone (notifier issue 1234). A card back after a
 * Do it that stalled is new from when it came back (`createdAt`), so only a
 * tap since then counts: Do it again starts over.
 */
export const isInProgress = (card: PulseCard) =>
  card.actedAt !== undefined && !isCleared(card) && card.actedAt >= (card.createdAt ?? 0)

/** "In progress · Do it 5 minutes ago", for a card in progress. */
export function inProgressText(card: PulseCard, now = Date.now(), language?: string): string | null {
  if (!isInProgress(card)) return null
  return t('In progress · Do it {when}', { when: relativeTime(card.actedAt!, now, language) })
}

/**
 * A card as shown, with a Do it tapped here (`tapped`) before the feed was
 * read again: the later of the two taps, but never one from before the card
 * came back as new (plugin 0.222.7: a rest that ended resets `createdAt`).
 */
export function withTapHere(card: PulseCard, tapped: number | undefined): PulseCard {
  if (tapped === undefined || tapped < (card.createdAt ?? 0)) return card
  if (card.actedAt !== undefined && card.actedAt >= tapped) return card
  return { ...card, actedAt: tapped }
}

/** Why a card came back after a Do it that stalled, in the app's words. */
export function backReason(card: PulseCard, now = Date.now(), language?: string): string | null {
  if (!card.backActedAt) return null
  const when = relativeTime(card.backActedAt, now, language)
  if (card.back === 'unsent') return t("You tapped Do it {when} but didn't send it.", { when })
  if (card.back === 'not_done') return t("You tapped Do it {when}, and it isn't done yet.", { when })
  return null
}

function relativeTime(at: number, now: number, language?: string): string {
  const format = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
  const minutes = Math.round((at - now) / 60_000)
  if (Math.abs(minutes) < 60) return format.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return format.format(hours, 'hour')
  return format.format(Math.round(hours / 24), 'day')
}

/** "Before writing this, Pulse looked at your calendar and the web." */
export function lookedText(card: PulseCard, language?: string): string | null {
  const names = card.looked.map(lookedSource).filter((name): name is string => !!name)
  if (!names.length) return null
  const list = new Intl.ListFormat(language, { type: 'conjunction' }).format(names)
  return t('Before writing this, Pulse looked at {list}.', { list })
}

function lookedSource(label: string): string | null {
  switch (label) {
    case 'calendar':
      return t('your calendar')
    case 'phone':
      return t('your phone')
    case 'contacts':
      return t('your contacts')
    case 'maps':
      return t('Maps')
    case 'web':
      return t('the web')
    case 'location':
      return t('where you are')
    default:
      return null
  }
}

/** The time for today's card, else the weekday and time. */
export function stamp(at: number, now = Date.now(), language?: string): string {
  const date = new Date(at)
  return dayStart(at) === dayStart(now)
    ? date.toLocaleTimeString(language, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleString(language, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

export interface PulseLayout {
  fresh: PulseCard[]
  earlier: PulseCard[]
  cleared: PulseCard[]
}

/**
 * The screen's sections: what's new since the last look (the cards unseen
 * when the screen opened), earlier ones, and Done and cleared. `keep`: cards
 * just acted on, kept where they were until the screen is left.
 *
 * Only the newest morning brief stays up, as on the phone (PulseLayout):
 * each morning's replaces the one before, and older ones go to Done and
 * cleared. The cards a brief brought are cards of their own, so what's
 * still open from an older one stays on the screen.
 */
export function layout(cards: PulseCard[], fresh: ReadonlySet<number>, keep: ReadonlySet<number> = new Set()): PulseLayout {
  const newest = newestBrief(cards)
  const away = (card: PulseCard) => (isCleared(card) || (card.kind === 'brief' && card.id !== newest)) && !keep.has(card.id)
  const open = cards.filter(card => !away(card))
  return {
    fresh: open.filter(card => fresh.has(card.id)),
    earlier: open.filter(card => !fresh.has(card.id)),
    cleared: cards.filter(away)
  }
}

/** The Pulse page's width (px) from which it lays the cards across the window: the brief in a column, the rest in columns beside it (desktop issue 1060). */
export const PULSE_WIDE_MIN = 1000

/** On a wide window, the open morning brief (the newest, open or kept) goes in a column of its own; the cards it brought stay cards of their own. */
export function sideBrief(sections: PulseLayout): PulseCard | undefined {
  return [...sections.fresh, ...sections.earlier].find(card => card.kind === 'brief')
}

/** A filter on the Pulse page: the cards under one heading, a status card's Warning or Failing apart from its heading's (desktop issue 1060). */
export interface PulseGroup {
  key: string
  title: string
  count: number
  /** A status card's state, drawn in its frame's colour. */
  tone?: 'warn' | 'fail'
}

/** The filter a card falls under: Warning or Failing for a status card in trouble, else its heading. */
export function groupOf(card: PulseCard): { key: string; title: string; tone?: 'warn' | 'fail' } {
  const body = card.kind === 'proposal' ? null : card.look?.body
  if (body?.shape === 'status' && body.state !== 'ok') return { key: `status:${body.state}`, title: statusTitle(body.state), tone: body.state }
  // Keyed by kind and topic, not the words, which change with the language.
  return { key: isNoticed(card) ? `topic:${card.topic}` : `kind:${card.kind}`, title: heading(card) }
}

/** The filters for the open cards, in the order their first card comes, each with its count; none while every card shares one. */
export function groups(cards: readonly PulseCard[]): PulseGroup[] {
  const found = new Map<string, PulseGroup>()
  for (const card of cards) {
    const group = groupOf(card)
    const known = found.get(group.key)
    if (known) known.count++
    else found.set(group.key, { ...group, count: 1 })
  }
  return found.size > 1 ? [...found.values()] : []
}

/**
 * Splits cards into `count` columns in their order, each into the column
 * that's shortest so far (the left one on a tie), so the newest stay at the
 * top and no column runs long. A card not yet measured counts `guess` px.
 */
export function packColumns<T extends { id: number }>(cards: readonly T[], heights: ReadonlyMap<number, number>, count: number, guess = 160): T[][] {
  const columns: T[][] = Array.from({ length: Math.max(1, count) }, () => [])
  const used = columns.map(() => 0)
  for (const card of cards) {
    let at = 0
    for (let i = 1; i < used.length; i++) if (used[i] < used[at] - 0.5) at = i
    columns[at].push(card)
    used[at] += heights.get(card.id) ?? guess
  }
  return columns
}

/** The newest morning brief's id, by when it came (then id); undefined with none. */
function newestBrief(cards: readonly PulseCard[]): number | undefined {
  let newest: PulseCard | undefined
  for (const card of cards) {
    if (card.kind !== 'brief') continue
    if (!newest || (card.createdAt ?? 0) > (newest.createdAt ?? 0) || ((card.createdAt ?? 0) === (newest.createdAt ?? 0) && card.id > newest.id)) newest = card
  }
  return newest?.id
}

/** Pulse refuses with {"code": …}: its words for the codes a tap meets. */
export function refusalText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  // A suggestion's Add, Not now or Undo: the plugin's code, else the phone's own reason (PulseRefusal on the phone).
  const [, code, note] = /^([a-z]+(?:_[a-z]+)*)(?:: ([\s\S]+))?$/.exec(text) ?? [] // httpErrorText's "code: note"
  switch (code) {
    case 'already_added':
      return t('This suggestion was already added.')
    case 'dismissed':
      return t('This suggestion was set aside with Not now.')
    case 'expired':
      return t('This suggestion has expired.')
    case 'not_added':
      return t("There's nothing on your phone to remove.")
    case 'already_undone':
      return t('Undo was already tapped for this suggestion.')
    case 'unknown_event':
    case 'unknown_reminder':
      return t("Your phone hasn't told Hermes about it yet. Try again in a moment.")
    case 'changed':
      return t('Pulse changed in the meantime. Try again.')
  }
  if (note) return note
  if (/not_found/.test(text)) return t('Pulse no longer has that one.')
  // Add to Pulse (plugin 0.227.0).
  if (/reminders_off/.test(text)) return t("Turn on Pulse's memory and follow-ups first.")
  if (/pulse_off/.test(text)) return t('Turn on Pulse first.')
  if (/\bpast\b/.test(text)) return t('That time has already passed.')
  if (/too_far/.test(text)) return t('Pick a time within a year.')
  return text
}

/** The plugin takes Add to Pulse: something to bring up later, as "@pulse" does in a chat (0.227.0, notifier issue 1274). */
export const ASKS_CAPABILITY = 'pulse_asks'

const pad = (n: number) => String(n).padStart(2, '0')

/** A moment as a datetime-local input shows it, in this computer's zone. */
export function localInput(at: Date): string {
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`
}

/** Tomorrow at 9:00, the time "@pulse" uses when none is said, as the input shows it. */
export function tomorrowMorning(now = new Date()): string {
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0)
  return localInput(at)
}

/** A datetime-local input's value as epoch seconds, or null for none or a value it can't read. */
export function inputMoment(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null
  const at = new Date(value).getTime()
  return Number.isFinite(at) ? Math.round(at / 1000) : null
}

/** What Add to Pulse sends (POST /pulse/asks); the plugin's limit is 300 characters. */
export function askBody(what: string, when: string): { what: string; at: number } | null {
  const text = what.trim()
  const at = inputMoment(when)
  return text && text.length <= 300 && at !== null ? { what: text, at } : null
}

/** Rewritten at least a second after it came (0.150.0). */
export const wasUpdated = (card: PulseCard) => card.updatedAt !== undefined && card.createdAt !== undefined && card.updatedAt - card.createdAt >= 1000

/**
 * What an added ask's Undo says once Pulse answered it: nothing when the item
 * was forgotten, a note when it was no longer open (`forgotten: false`: Pulse
 * already brought it up), so a no-op doesn't read as done (issue 1825).
 */
export function askUndoNote(answer: unknown): string | null {
  return answer && typeof answer === 'object' && (answer as { forgotten?: unknown }).forgotten === false
    ? t("Pulse already brought that up, so there's nothing to undo.")
    : null
}
