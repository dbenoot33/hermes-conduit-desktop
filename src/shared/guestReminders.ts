/**
 * Guest reminders on the wire (hermes-conduit-notifier guest_protocol.py): the rows a
 * `guest.reminders` answer carries, the `guest.reminder` arrival card, and the words
 * the list shows for a reminder's repeat and time. Shared by the main process
 * (guestSession.ts) and the renderer (state/guestReminders.ts, GuestReminders.tsx).
 * Conduit on iPhone's twin is GuestReminders.swift.
 */
import { locale as uiLocale, t } from './i18n'

/** The device's CURRENT IANA time zone, read per request, never at launch. */
export function deviceZone(): string {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
    return typeof zone === 'string' && zone ? zone : 'UTC'
  } catch {
    return 'UTC'
  }
}

export type GuestReminderHow = 'notification' | 'message' | 'call'
export type GuestReminderUnit = 'hour' | 'day' | 'week' | 'month' | 'year'
export type GuestReminderAction = 'list' | 'pause' | 'resume' | 'delete'

/** `unit` is kept as a string: a unit a newer owner adds must not drop the row. */
export interface GuestReminderRepeat {
  unit: GuestReminderUnit | (string & {})
  interval: number
  /** 0 = Monday … 6 = Sunday; only for week. */
  days?: number[]
}

export interface GuestReminderRow {
  /** 16 lowercase hex. */
  id: string
  bot: string
  text: string
  /** Known values are notification/message; an unknown one shows as notification. */
  how: GuestReminderHow | (string & {})
  /** Epoch seconds, null when paused. */
  at: number | null
  /** IANA zone whose wall clock `start` is in. */
  zone: string
  /** Wall clock in `zone`, "2026-12-26T17:00". */
  start: string
  repeat: GuestReminderRepeat | null
  paused: boolean
}

/** One of the owner's own scheduled jobs of that bot (read only, Shared guests only). */
export interface GuestReminderJob {
  bot: string
  name: string
  at: number | null
  paused: boolean
}

export interface GuestRemindersData {
  reminders: GuestReminderRow[]
  others: GuestReminderJob[]
}

/** An unsolicited `guest.reminder` envelope: a reminder came round. */
export interface GuestReminderCard {
  /** "<reminder>.<due>", the redelivery key. */
  id: string
  bot: string
  text: string
  /** Epoch seconds it was due for. */
  due: number
  /** The chat it was also written into as a message, when there was one. */
  chat?: string
}

/** Owner to window: one reminder arrived for that owner. */
export interface GuestReminderEvent {
  owner: string
  reminder: GuestReminderCard
  /** It calls: until when it rings (epoch seconds). Absent when it doesn't, or when a call here has the sound. */
  ring?: number
}

/** How a reminder that calls ended, on every device but the one that settled it. */
export interface GuestRingOver {
  owner: string
  id: string
  outcome: string
}

/** The owner's ok to an answer: the words to read, and whether a call here has the sound by now. */
export interface GuestRingAnswer { text: string; busy: boolean }

export const isRingId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{16}\.[0-9]{1,12}$/.test(value)

/** Until when a `guest.reminder` rings, or null for one that doesn't call or whose call is over. */
export function decodeRing(body: unknown): number | null {
  const r = record(body), ring = record(r?.ring)
  return ring && isRingId(r?.id) && ring.over === undefined && finite(ring.until) ? ring.until : null
}

export const GUEST_CHAT_REFRESH_EVENT = 'conduit:guest-chat-refresh'
export const GUEST_OPEN_HOME_EVENT = 'conduit:guest-open-home'

export const REMINDER_ID = /^[0-9a-f]{16}$/
export const isReminderId = (value: unknown): value is string => typeof value === 'string' && REMINDER_ID.test(value)
/** Newest arrived reminder cards kept on the guest's record. */
export const MAX_REMINDER_CARDS = 20
/** Last arrived reminder ids kept for redelivery dedupe (including dismissed ones). */
export const MAX_REMINDER_SEEN = 50

const REMINDER_START = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** One row, tolerantly: unknown how/unit/fields stay; a malformed row is null (dropped by the list). */
export function decodeReminderRow(value: unknown): GuestReminderRow | null {
  const r = record(value)
  if (!r) return null
  if (!isReminderId(r.id)) return null
  if (typeof r.bot !== 'string' || !r.bot) return null
  if (typeof r.text !== 'string') return null
  if (typeof r.how !== 'string' || !r.how) return null
  if (r.at !== null && !finite(r.at)) return null
  if (typeof r.zone !== 'string' || !r.zone) return null
  if (typeof r.start !== 'string' || !REMINDER_START.test(r.start)) return null
  if (typeof r.paused !== 'boolean') return null
  let repeat: GuestReminderRepeat | null = null
  if (r.repeat !== null && r.repeat !== undefined) {
    const rep = record(r.repeat)
    if (!rep) return null
    if (typeof rep.unit !== 'string' || !rep.unit) return null
    if (!finite(rep.interval) || !Number.isInteger(rep.interval) || rep.interval < 1 || rep.interval > 99) return null
    let days: number[] | undefined
    if (rep.days !== undefined) {
      if (!Array.isArray(rep.days)) return null
      const valid = rep.days.filter((d): d is number => finite(d) && Number.isInteger(d) && d >= 0 && d <= 6)
      if (valid.length) days = [...new Set(valid)].sort((a, b) => a - b)
    }
    repeat = { unit: rep.unit, interval: rep.interval, ...(days ? { days } : {}) }
  }
  return {
    id: r.id, bot: r.bot, text: r.text, how: r.how, at: r.at === null ? null : r.at,
    zone: r.zone, start: r.start, repeat, paused: r.paused,
  }
}

function decodeReminderJob(value: unknown): GuestReminderJob | null {
  const r = record(value)
  if (!r) return null
  if (typeof r.bot !== 'string' || typeof r.name !== 'string') return null
  if (r.at !== null && !finite(r.at)) return null
  if (typeof r.paused !== 'boolean') return null
  return { bot: r.bot, name: r.name, at: r.at === null ? null : r.at, paused: r.paused }
}

/** Soonest first, paused last. */
export function sortReminderRows(rows: GuestReminderRow[]): GuestReminderRow[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => Number(a.row.paused) - Number(b.row.paused)
      || (a.row.paused ? 0 : (a.row.at ?? Infinity) - (b.row.at ?? Infinity))
      || a.index - b.index)
    .map(({ row }) => row)
}

/**
 * The whole `guest.reminders` answer. A malformed single row or job is dropped;
 * a malformed list (not an array) is null: an error, never an empty list.
 */
export function decodeRemindersReply(data: unknown): GuestRemindersData | null {
  const d = record(data)
  if (!d || !Array.isArray(d.reminders)) return null
  if (d.others !== undefined && !Array.isArray(d.others)) return null
  const reminders = sortReminderRows(d.reminders.flatMap((row) => {
    const decoded = decodeReminderRow(row)
    return decoded ? [decoded] : []
  }))
  const others = (d.others ?? []).flatMap((job) => {
    const decoded = decodeReminderJob(job)
    return decoded ? [decoded] : []
  })
  return { reminders, others }
}

/** An unsolicited `guest.reminder` body, or null when malformed. */
export function decodeReminderCard(body: unknown): GuestReminderCard | null {
  const r = record(body)
  if (!r) return null
  if (typeof r.id !== 'string' || !r.id || r.id.length > 128) return null
  if (typeof r.bot !== 'string' || !r.bot) return null
  if (typeof r.text !== 'string' || !r.text) return null
  if (!finite(r.due) || r.due < 0) return null
  if (r.chat !== undefined && r.chat !== null && (typeof r.chat !== 'string' || !r.chat)) return null
  const chat = typeof r.chat === 'string' && r.chat ? r.chat : undefined
  return { id: r.id, bot: r.bot, text: r.text, due: r.due, ...(chat ? { chat } : {}) }
}

export interface ReminderWordsOptions {
  /** Unix seconds; defaults to now. */
  now?: number
  /** BCP 47 locale; defaults to Conduit's chosen language (or the system's for English). */
  locale?: string
  /** Device IANA zone; defaults to the device's current zone. */
  timeZone?: string
}

function zoneParts(ms: number, timeZone: string): { year: number; month: number; day: number; hour: number; minute: number } | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date(ms))
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
    const out = { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') }
    return Object.values(out).every(Number.isFinite) ? out : null
  } catch {
    return null
  }
}

/** The instant (Unix seconds) a wall clock in a zone names, or null when unreadable. */
export function wallClockInstant(start: string, zone: string): number | null {
  const m = REMINDER_START.exec(start)
  if (!m) return null
  const [year, month, day, hour, minute] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])]
  const target = Date.UTC(year, month - 1, day, hour, minute)
  let instant = target
  for (let i = 0; i < 3; i += 1) {
    const parts = zoneParts(instant, zone)
    if (!parts) return null
    const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
    const next = target - (asUtc - instant)
    if (next === instant) break
    instant = next
  }
  return Math.floor(instant / 1000)
}

function dayNumber(parts: { year: number; month: number; day: number }): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000)
}

function localeOf(options: ReminderWordsOptions): string | undefined {
  return options.locale ?? uiLocale()
}

function timeOf(instant: number, locale: string | undefined, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric', minute: '2-digit' }).format(new Date(instant * 1000))
  } catch {
    return new Date(instant * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  }
}

/** The reminder's instant: `at`, or a paused row's wall clock in its own zone. */
export function reminderInstant(row: GuestReminderRow): number | null {
  if (row.at !== null) return row.at
  return wallClockInstant(row.start, row.zone)
}

/** "Today, 5:00 PM", "Tomorrow, 5:00 PM" or "Fri, Dec 26, 5:00 PM", for an instant in the device's zone. */
export function instantTimeText(instant: number, options: ReminderWordsOptions = {}): string {
  const now = options.now ?? Date.now() / 1000
  const timeZone = options.timeZone ?? deviceZone()
  const locale = localeOf(options)
  const target = zoneParts(instant * 1000, timeZone)
  const today = zoneParts(now * 1000, timeZone)
  if (target && today) {
    const days = dayNumber(target) - dayNumber(today)
    const time = timeOf(instant, locale, timeZone)
    if (days === 0) return t('Today, {time}', { time })
    if (days === 1) return t('Tomorrow, {time}', { time })
  }
  try {
    const sameYear = target && today && target.year === today.year
    return new Intl.DateTimeFormat(locale, {
      timeZone, weekday: 'short', month: 'short', day: 'numeric',
      ...(sameYear ? {} : { year: 'numeric' }),
      hour: 'numeric', minute: '2-digit',
    }).format(new Date(instant * 1000))
  } catch {
    return timeOf(instant, locale, timeZone)
  }
}

/** The reminder's time in the reader's locale: Today / Tomorrow / weekday+date, in the device's zone. */
export function reminderTimeText(row: GuestReminderRow, options: ReminderWordsOptions = {}): string {
  const instant = reminderInstant(row)
  if (instant === null) return row.start
  // A paused one that repeats shows only its time of day: its first date is long past, and its next isn't
  // known until it's resumed.
  if (row.at === null && row.repeat) return row.repeat.unit === 'hour' ? '' : timeOf(instant, localeOf(options), options.timeZone ?? deviceZone())
  return instantTimeText(instant, options)
}

/** "Every weekday", "Every day", "Every 2 weeks on Tue, Fri", …; null for no repeat. */
export function reminderRepeatText(repeat: GuestReminderRepeat | null, locale?: string): string | null {
  if (!repeat) return null
  const count = repeat.interval
  const one = count === 1
  const listLocale = locale ?? uiLocale()
  const dayNames = (days: number[]) => days.map((day) => {
    try {
      return new Intl.DateTimeFormat(listLocale, { weekday: 'short', timeZone: 'UTC' })
        .format(new Date(Date.UTC(2024, 0, 1 + day)))
    } catch {
      return new Date(Date.UTC(2024, 0, 1 + day)).toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })
    }
  }).join(', ')
  switch (repeat.unit) {
    case 'hour': return one ? t('Every hour') : t('Every {count} hours', { count })
    case 'day': return one ? t('Every day') : t('Every {count} days', { count })
    case 'week': {
      const days = repeat.days?.length ? repeat.days : null
      if (!days) return one ? t('Every week') : t('Every {count} weeks', { count })
      const named = dayNames(days)
      if (one && days.length === 5 && days.every((d, i) => d === i)) return t('Every weekday')
      return one ? t('Every week on {days}', { days: named }) : t('Every {count} weeks on {days}', { count, days: named })
    }
    case 'month': return one ? t('Every month') : t('Every {count} months', { count })
    case 'year': return one ? t('Every year') : t('Every {count} years', { count })
    default: return t('Repeats')
  }
}

/** Whether two zones' clocks read the same through the year: the same zone, or another name for it. */
function sameClock(a: string, b: string, now: number): boolean {
  if (a === b) return true
  return [0, 3, 6, 9].every((quarter) => {
    const at = (now + quarter * 91 * 86_400) * 1000
    const [one, two] = [zoneParts(at, a), zoneParts(at, b)]
    return !!one && !!two && JSON.stringify(one) === JSON.stringify(two)
  })
}

/**
 * The row's repeat. Its days are those of the zone it was set in, and its time reads in this computer's: where the two
 * clocks differ, days carry the zone's name, as Scheduled does on iPhone ("Every week on Mon (Asia/Tokyo)").
 */
export function reminderRowRepeatText(row: GuestReminderRow, options: ReminderWordsOptions = {}): string | null {
  const words = reminderRepeatText(row.repeat, options.locale)
  if (!words || row.repeat?.unit !== 'week' || !row.repeat.days?.length) return words
  const now = options.now ?? Date.now() / 1000
  if (!zoneParts(now * 1000, row.zone) || sameClock(row.zone, options.timeZone ?? deviceZone(), now)) return words
  return t('{text} ({zone})', { text: words, zone: row.zone })
}

/** This computer's day and zone: what "Today" and every time on the list are read by. */
export function dayAndZone(now = Date.now()): string {
  const zone = deviceZone()
  const parts = zoneParts(now, zone)
  return `${zone}:${parts ? dayNumber(parts) : ''}`
}

/** How a reminder arrives: unknown values from a newer owner read as a notification. */
export function reminderHowText(how: string): string {
  return how === 'message' ? t('Notification and message') : how === 'call' ? t('Rings and reads aloud') : t('Notification')
}
