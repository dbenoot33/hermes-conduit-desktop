/**
 * The renderer's reminders: per owner, the last list read from the owner's plugin,
 * the list/action requests (pause, resume, delete), arrived cards and the guest
 * reminder notifications. A reply for an owner who was left, revoked or switched
 * away from changes nothing: every request carries that owner's epoch.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { t } from '../../../shared/i18n'
import type { GuestOwner } from '../../../shared/guestTypes'
import type { GuestReminderAction, GuestReminderCard, GuestReminderJob, GuestReminderRow } from '../../../shared/guestReminders'
import { dayAndZone, reminderTimeText, sortReminderRows } from '../../../shared/guestReminders'
import { guestState } from './guestApp'
import { ownerLabel, requestErrorMessage } from './guestCopy'
import { guestRings } from './guestRing'
import { notificationsEnabled, plainLine, showSpec, type NotificationSpec } from './notifications'

export interface GuestReminderActionError {
  id: string
  code: string
  message: string
}

export interface GuestRemindersView {
  rows: GuestReminderRow[]
  others: GuestReminderJob[]
  loaded: boolean
  loading: boolean
  /** Couldn't load or refresh: the last rows (if any) stay shown. */
  error: string | null
  /** Actions in flight, by reminder id: that row's buttons are disabled. */
  busy: Readonly<Record<string, GuestReminderAction>>
  /** Why the last action refused; the refused row stays shown. */
  actionError: GuestReminderActionError | null
}

const EMPTY: GuestRemindersView = { rows: [], others: [], loaded: false, loading: false, error: null, busy: {}, actionError: null }

const reminderBot = (owner: GuestOwner) => owner.bots[0]?.name ?? t('your agent')
const gate = (owner: GuestOwner) => owner.joined && (owner.features ?? []).includes('reminders')

/**
 * Which sharing a list was read under: this guest and the bots, each with whatever says which sharing of it this is.
 * A name or a picture isn't part of it.
 */
export function reminderGrant(owner: GuestOwner): string {
  return JSON.stringify([owner.guestId, owner.bots.map((bot) => JSON.stringify({ ...bot, name: undefined, avatar: undefined })).sort()])
}

/** Why a reminder action was refused, in the person's words. */
export function reminderErrorMessage(code: string, owner: string | null): string {
  switch (code) {
    case 'gone': return t('This reminder is no longer there.')
    case 'past': return t("This reminder's time has already passed.")
    case 'too_large': return t('This reminder is too long.')
    case 'not_yours': return t('This reminder is no longer shared with you.')
    case 'unavailable': case 'unreachable': case 'timeout':
      return t("Couldn't reach {owner}'s Hermes. Check your connection and try again.", { owner: ownerLabel(owner) })
    default: return t("Couldn't change that reminder. Try again.")
  }
}

/** The next reminder the guest home's subtitle names: the soonest unpaused one. */
export function nextReminder(rows: readonly GuestReminderRow[]): GuestReminderRow | null {
  return rows.filter((row) => !row.paused && row.at !== null)
    .sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))[0] ?? null
}

/** The guest home row's subtitle: "Pick up the kids · Today, 5:00 PM", else asking the bot. */
export function reminderHomeSubtitle(owner: GuestOwner, rows: readonly GuestReminderRow[], options?: Parameters<typeof reminderTimeText>[1]): string {
  const next = nextReminder(rows)
  if (!next) return t('Ask {bot} to remind you of something', { bot: reminderBot(owner) })
  return `${next.text} · ${reminderTimeText(next, options)}`
}

/** A `guest.reminder` arrival's system notification, or null (switch off, owner gone). */
export function reminderNotificationSpec(owner: GuestOwner | undefined, reminder: GuestReminderCard,
  notificationsOn: boolean): NotificationSpec | null {
  if (!notificationsOn || !owner || owner.notify === false) return null
  const bot = owner.bots.find((b) => b.id === reminder.bot)?.name ?? reminder.bot
  return { title: bot, body: plainLine(reminder.text), tag: `guest-reminder:${owner.inbox}:${reminder.id}` }
}

class GuestRemindersStore {
  private states = new Map<string, GuestRemindersView>()
  private epochs = new Map<string, number>()
  private inflight = new Map<string, Promise<void>>()
  private listeners = new Set<() => void>()
  private active: string | null = null
  private grants = new Map<string, string>()
  /** Requests by the order they were asked in, and the one each shown list is from. */
  private asked = 0
  private shown = new Map<string, number>()
  /** The last request asked for when an owner's last refusal came: only a list asked for after it takes its words away. */
  private refused = new Map<string, number>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  private epoch(owner: string): number {
    return this.epochs.get(owner) ?? 0
  }

  private set(owner: string, next: GuestRemindersView): void {
    this.states.set(owner, next)
    this.notify()
  }

  private patch(owner: string, change: (current: GuestRemindersView) => GuestRemindersView): void {
    this.set(owner, change(this.states.get(owner) ?? EMPTY))
  }

  snapshot(owner: string): GuestRemindersView {
    return this.states.get(owner) ?? EMPTY
  }

  /** Invalidates in-flight replies for an owner and clears the in-flight marks they carried. */
  private invalidate(owner: string): void {
    this.epochs.set(owner, this.epoch(owner) + 1)
    this.inflight.delete(owner)
    const current = this.states.get(owner)
    if (!current) return
    if (current.loading || Object.keys(current.busy).length) this.set(owner, { ...current, loading: false, busy: {} })
  }

  private drop(owner: string): void {
    this.epochs.set(owner, this.epoch(owner) + 1)
    this.inflight.delete(owner)
    if (this.active === owner) this.active = null
    if (this.states.delete(owner)) this.notify()
  }

  /** False once, when the owner's sharing changed since the list was read: what was shown goes, and answers still coming change nothing. */
  private sameGrant(owner: GuestOwner): boolean {
    const now = reminderGrant(owner), before = this.grants.get(owner.inbox)
    this.grants.set(owner.inbox, now)
    if (before === undefined || before === now) return true
    this.drop(owner.inbox)
    return false
  }

  /** The reminders screen is showing this owner; switching away discards the old owner's pending replies. */
  watch(owner: string): void {
    if (this.active !== owner) {
      if (this.active) this.invalidate(this.active)
      this.active = owner
    }
  }

  release(owner: string): void {
    if (this.active === owner) {
      this.active = null
      this.invalidate(owner)
    }
  }

  /** Owners who left, were revoked or lost the feature lose their kept list (joining again starts clean). */
  syncOwners(owners: readonly GuestOwner[]): void {
    const kept = new Set(owners.filter(gate).map((owner) => owner.inbox))
    for (const owner of [...new Set([...this.states.keys(), ...this.epochs.keys(), ...this.inflight.keys()])]) {
      if (!kept.has(owner)) this.drop(owner)
    }
    for (const owner of owners) if (kept.has(owner.inbox) && this.grants.has(owner.inbox)) this.sameGrant(owner)
  }

  /** `follow`: the read an action's own answer asks for, which leaves that action's refusal standing. */
  async load(owner: GuestOwner, force = false, follow = false): Promise<void> {
    if (!gate(owner)) return
    this.sameGrant(owner)
    if (!force) {
      const running = this.inflight.get(owner.inbox)
      if (running) return running
    }
    const epoch = this.epoch(owner.inbox)
    const order = ++this.asked
    const bot = reminderBot(owner)
    this.patch(owner.inbox, (current) => ({ ...current, loading: true, error: null }))
    let run!: Promise<void>
    run = (async () => {
      try {
        const outcome = await window.conduit.guest.reminders(owner.inbox, 'list')
        if (this.epoch(owner.inbox) !== epoch) return
        if (order < (this.shown.get(owner.inbox) ?? 0)) {
          // A later answer is shown already: this one says how things were before it.
          this.patch(owner.inbox, (current) => ({ ...current, loading: false }))
          return
        }
        if (outcome.ok) this.shown.set(owner.inbox, order)
        if (outcome.ok) {
          this.patch(owner.inbox, (current) => ({
            ...current, rows: sortReminderRows(outcome.value.reminders), others: outcome.value.others,
            loaded: true, loading: false, error: null,
            actionError: !follow && order > (this.refused.get(owner.inbox) ?? 0) ? null : current.actionError,
          }))
        } else {
          this.patch(owner.inbox, (current) => ({
            ...current, loading: false, loaded: current.loaded,
            error: requestErrorMessage(outcome.code, bot, owner.ownerName),
          }))
        }
      } catch {
        if (this.epoch(owner.inbox) !== epoch) return
        this.patch(owner.inbox, (current) => ({
          ...current, loading: false, loaded: current.loaded,
          error: t("Couldn't reach {owner}'s Hermes. Check your connection and try again.", { owner: ownerLabel(owner.ownerName) }),
        }))
      } finally {
        if (this.inflight.get(owner.inbox) === run) this.inflight.delete(owner.inbox)
      }
    })()
    this.inflight.set(owner.inbox, run)
    return run
  }

  /** Pause, resume or delete one reminder: the answer's whole list replaces the shown one; a refusal keeps the row and says why. */
  async act(owner: GuestOwner, action: GuestReminderAction, id: string): Promise<void> {
    // A row from before the sharing changed is another grant's: its tap does nothing.
    if (!gate(owner) || action === 'list' || !this.sameGrant(owner)) return
    const current = this.states.get(owner.inbox) ?? EMPTY
    if (current.busy[id]) return
    const epoch = this.epoch(owner.inbox)
    const order = ++this.asked
    this.patch(owner.inbox, (state) => ({
      ...state,
      busy: { ...state.busy, [id]: action },
      actionError: state.actionError?.id === id ? null : state.actionError,
    }))
    const clearBusy = (state: GuestRemindersView): GuestRemindersView => {
      const busy = { ...state.busy }
      delete busy[id]
      return { ...state, busy }
    }
    try {
      const outcome = await window.conduit.guest.reminders(owner.inbox, action, id)
      if (this.epoch(owner.inbox) !== epoch) return
      if (!outcome.ok) this.refused.set(owner.inbox, this.asked)
      if (outcome.ok && order < (this.shown.get(owner.inbox) ?? 0)) {
        // Overtaken by a later answer, which may not know of this change.
        this.patch(owner.inbox, clearBusy)
        void this.load(owner, true, true)
      } else if (outcome.ok) {
        this.shown.set(owner.inbox, order)
        this.patch(owner.inbox, (state) => ({
          ...clearBusy(state),
          rows: sortReminderRows(outcome.value.reminders), others: outcome.value.others, loaded: true, loading: false, error: null,
          actionError: state.actionError?.id === id ? null : state.actionError,
        }))
      } else if (outcome.code === 'gone') {
        if (action === 'delete') {
          // Deleted meanwhile (or not theirs): treat a delete as done, and read the rest back.
          this.patch(owner.inbox, (state) => ({
            ...clearBusy(state),
            rows: state.rows.filter((row) => row.id !== id),
            actionError: state.actionError?.id === id ? null : state.actionError,
          }))
        } else {
          this.patch(owner.inbox, (state) => ({
            ...clearBusy(state),
            actionError: { id, code: outcome.code, message: reminderErrorMessage(outcome.code, owner.ownerName) },
          }))
        }
        void this.load(owner, true, true)
      } else {
        this.patch(owner.inbox, (state) => ({
          ...clearBusy(state),
          actionError: { id, code: outcome.code, message: reminderErrorMessage(outcome.code, owner.ownerName) },
        }))
      }
    } catch {
      if (this.epoch(owner.inbox) !== epoch) return
      this.refused.set(owner.inbox, this.asked)
      this.patch(owner.inbox, (state) => ({
        ...clearBusy(state),
        actionError: { id, code: 'unavailable', message: reminderErrorMessage('unavailable', owner.ownerName) },
      }))
    }
  }

  reset(): void {
    this.states.clear()
    this.epochs.clear()
    this.grants.clear()
    this.shown.clear()
    this.refused.clear()
    this.inflight.clear()
    this.active = null
    this.notify()
  }
}

export const guestReminders = new GuestRemindersStore()

/** Draws again when this computer's day or time zone changes, so an app left open never says "Tomorrow" a day late. */
export function useDayAndZone(): void {
  const [, setDay] = useState(() => dayAndZone())
  useEffect(() => {
    const timer = setInterval(() => setDay(dayAndZone()), 30_000)
    return () => clearInterval(timer)
  }, [])
}

/** The reminders list state for one owner; loads it once when the feature is on. */
export function useGuestReminders(owner: GuestOwner | null): GuestRemindersView {
  const inbox = owner?.inbox ?? ''
  const state = useSyncExternalStore(guestReminders.subscribe, () => guestReminders.snapshot(inbox), () => guestReminders.snapshot(inbox))
  const on = !!owner && gate(owner)
  const grant = owner ? reminderGrant(owner) : ''
  useEffect(() => {
    if (!owner || !on) return
    guestReminders.watch(inbox)
    void guestReminders.load(owner)
    return () => { guestReminders.release(inbox) }
  }, [inbox, on, grant]) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

/**
 * The guest home row's subtitle source: loads the list only when the feature is on, and again whenever `when`
 * changes. The row stays on screen, so without it one set in a chat, or one that came round, would never show.
 */
export function useGuestReminderSummary(owner: GuestOwner, when = ''): string {
  const state = useSyncExternalStore(guestReminders.subscribe, () => guestReminders.snapshot(owner.inbox), () => guestReminders.snapshot(owner.inbox))
  const on = gate(owner)
  useEffect(() => {
    if (on) void guestReminders.load(owner)
  }, [owner.inbox, on, when, reminderGrant(owner)]) // eslint-disable-line react-hooks/exhaustive-deps
  // Until the owner has answered, nothing says there are none.
  return on && state.loaded ? reminderHomeSubtitle(owner, state.rows) : ''
}

/** Dismisses an arrived reminder card on the saved record. */
export async function dismissGuestReminder(owner: string, id: string): Promise<void> {
  try {
    await window.conduit.guest.dismissReminder(owner, id)
  } catch {
    // The owner/record is gone, or this computer couldn't save: nothing else to do here.
  }
}

/**
 * In the main window: notifies for arrived guest reminders under the guest's
 * notifications switch, words only, once per id. A click opens the chat it was
 * written into, or the guest home.
 */
export function useGuestReminderNotifications(enabled: boolean,
  open: { chat: (owner: string, bot: string, chat: string) => void; home: (owner: string) => void }): void {
  const seen = useRef(new Set<string>())
  const opener = useRef(open)
  opener.current = open
  useEffect(() => {
    const guest = window.conduit?.guest
    if (!enabled || !guest?.onReminder) return
    return guest.onReminder((event) => { void (async () => {
      const reminder = event?.reminder
      if (!reminder || !event.owner) return
      const find = () => guestState.owners?.find((o) => o.inbox === event.owner)
      // One that comes before this window has read its owners isn't lost for it.
      if (!find()) await guestState.refresh()
      const owner = find()
      if (!owner) return
      // With the guest's own id: joined again, they're told again.
      const key = `${event.owner}:${owner.guestId ?? ''}:${reminder.id}`
      if (seen.current.has(key)) return
      seen.current.add(key)
      if (seen.current.size > 200) {
        const oldest = seen.current.values().next().value
        if (oldest !== undefined) seen.current.delete(oldest)
      }
      // One that rings brings its own notification, with Answer and Decline on it.
      if (guestRings.offer(event, owner, notificationsEnabled())) return
      if (!notificationsEnabled() || typeof Notification === 'undefined') return
      const spec = reminderNotificationSpec(owner, reminder, true)
      if (!spec) return
      const n = showSpec(spec)
      n.onclick = () => {
        window.conduit.window.show()
        if (reminder.chat) opener.current.chat(event.owner, reminder.bot, reminder.chat)
        else opener.current.home(event.owner)
      }
    })() })
  }, [enabled])
}
