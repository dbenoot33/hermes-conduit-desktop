/**
 * A guest's reminder that calls, on this computer: it rings, and once answered here a voice of this
 * computer reads its fixed words. No microphone, turn, provider or chat is part of it. The owner's Hermes
 * settles who answered: only its ok speaks, so two devices never both do. Anything else shows the words and
 * why. Conduit on iPhone's twin is GuestReminderCalls.swift.
 */
import { language, t } from '../../../shared/i18n'
import type { GuestApi, GuestOwner } from '../../../shared/guestTypes'
import type { GuestReminderEvent, GuestRingOver } from '../../../shared/guestReminders'
import { ownerLabel } from './guestCopy'
import { reminderGrant } from './guestReminders'
import { localVoices, voiceFor } from './localVoice'

export interface GuestRing {
  /** `<reminder>.<due>`: the same on every device. */
  id: string
  owner: string
  ownerName: string | null
  bot: string
  botName: string
  text: string
  until: number
}

export type GuestRingPhase = 'ringing' | 'answering' | 'speaking' | 'said' | 'over'
export interface GuestRingView { ring: GuestRing; phase: GuestRingPhase; /** Why it wasn't read aloud, or not whole. */ why: string | null; /** Nobody answered anywhere. */ missed?: boolean }

/** What became of it, in the guest's words. */
export function ringOverText(outcome: string): string {
  switch (outcome) {
    case 'answered': case 'taken': return t('Answered on another device')
    case 'declined': return t('Declined on another device')
    case 'withdrawn': case 'gone': case 'revoked': case 'not_yours': return t('This reminder was taken back.')
    case 'missed': case 'over': return t('Missed reminder')
    default: return t('This reminder is over.')
  }
}

/** The owner's Hermes answered, and won't say otherwise. */
const REFUSED = ['taken', 'over', 'withdrawn', 'gone', 'revoked', 'not_yours']
/** Between two tries of a decline it didn't hear. */
const DECLINE_AGAIN_MS = 3000

/** Reads with a voice of this computer, never a network one. False when it has none, or was cut short. */
export async function readAloud(text: string, stopped: () => boolean): Promise<boolean> {
  const voice = voiceFor(await localVoices(), language())
  if (!voice || stopped()) return false
  const speech = new SpeechSynthesisUtterance(text)
  speech.voice = voice
  speech.lang = voice.lang
  return new Promise((resolve) => {
    speech.onend = () => resolve(!stopped())
    speech.onerror = () => resolve(false)
    window.speechSynthesis.speak(speech)
  })
}

export class GuestRings {
  private view: GuestRingView | null = null
  private grant = ''
  private timer: ReturnType<typeof setInterval> | null = null
  private listeners = new Set<() => void>()
  /** Goes up whenever what's on changes hands: an answer, a voice or a check from before it is dropped. */
  private run = 0
  /** Declined here, and the owner's Hermes hasn't heard yet, with the sharing each was under. */
  private declined = new Map<GuestRing, string>()

  constructor(private api: () => Pick<GuestApi, 'settleRing' | 'callOn' | 'dismissReminder'>,
    private read: typeof readAloud = readAloud,
    private hush: () => void = () => window.speechSynthesis?.cancel(),
    private now: () => number = () => Date.now() / 1000) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  snapshot = (): GuestRingView | null => this.view

  private set(view: GuestRingView | null): void {
    this.view = view
    for (const listener of [...this.listeners]) listener()
  }

  private get busy(): boolean { return !!this.view && this.view.phase !== 'said' && this.view.phase !== 'over' }

  /** Whether this one rings here: one at a time, on time, for a guest whose notifications from this owner are on. */
  offer(event: GuestReminderEvent, owner: GuestOwner | undefined, notificationsOn: boolean): boolean {
    const bot = owner?.bots.find((b) => b.id === event.reminder.bot)
    if (!event.ring || event.ring <= this.now() || this.busy || !notificationsOn || !owner?.joined || owner.notify === false || !bot) return false
    this.quiet()
    this.grant = reminderGrant(owner)
    this.set({ ring: { id: event.reminder.id, owner: owner.inbox, ownerName: owner.ownerName, bot: bot.id, botName: bot.name,
      text: event.reminder.text, until: event.ring }, phase: 'ringing', why: null })
    this.timer = setInterval(() => void this.check(), 500)
    return true
  }

  /** While it rings or reads: rung out, or a call here took the sound. */
  private async check(): Promise<void> {
    const run = this.run
    if (this.view?.phase === 'ringing' && this.now() >= this.view.ring.until) return this.miss()
    const taken = await this.api().callOn().catch(() => false)
    if (!taken || run !== this.run || !this.busy) return
    if (this.view?.phase === 'ringing') this.miss()
    else this.end(t("Another call is on, so it wasn't read aloud."))
  }

  over(over: GuestRingOver): void {
    const view = this.view
    if (!view || view.ring.id !== over.id || view.ring.owner !== over.owner) return
    const withdrawn = over.outcome === 'withdrawn'
    // One that wasn't read keeps its words up, until they're taken back. With its answer still on the way, it isn't read.
    if (view.phase !== 'ringing' && !(withdrawn && (view.phase === 'over' || view.phase === 'answering'))) return
    if (over.outcome === 'missed') this.miss()
    else this.end(ringOverText(over.outcome), withdrawn)
  }

  /** Left, revoked, or the bot taken back or shared anew: nothing of it stays up. */
  syncOwners(owners: readonly GuestOwner[]): void {
    for (const [ring, grant] of this.declined) {
      const owner = owners.find((o) => o.inbox === ring.owner && o.joined)
      if (!owner || reminderGrant(owner) !== grant) this.declined.delete(ring)
    }
    const view = this.view
    if (!view) return
    const owner = owners.find((o) => o.inbox === view.ring.owner && o.joined)
    if (!owner || reminderGrant(owner) !== this.grant) this.close()
  }

  async answer(): Promise<void> {
    const view = this.view
    if (view?.phase !== 'ringing') return
    const run = ++this.run
    const { ring } = view
    this.set({ ...view, phase: 'answering' })
    const outcome = await this.api().settleRing(ring.owner, ring.id, 'answer').catch(() => ({ ok: false as const, code: 'unreachable' }))
    if (run !== this.run) return
    if (!outcome.ok) {
      const known = REFUSED.includes(outcome.code)
      return this.end(known ? ringOverText(outcome.code)
        : t("Couldn't reach {owner}'s Hermes, so it wasn't read aloud.", { owner: ownerLabel(ring.ownerName) }), known && !['taken', 'over'].includes(outcome.code))
    }
    const said = { ...ring, text: outcome.value.text }
    // Never speaking first: its end would cut off what the other call reads.
    if (outcome.value.busy) {
      this.set({ ring: said, phase: 'answering', why: null })
      return this.end(t("Another call is on, so it wasn't read aloud."))
    }
    this.set({ ring: said, phase: 'speaking', why: null })
    const whole = await this.read(said.text, () => run !== this.run).catch(() => false)
    if (run !== this.run) return
    if (!whole) return this.end(t('Some of it may not have been read aloud.'))
    // Heard whole: its card has nothing left to say.
    void this.api().dismissReminder(ring.owner, ring.id).catch(() => undefined)
    this.quiet()
    this.set({ ring: said, phase: 'said', why: null })
  }

  decline(): void {
    const view = this.view
    if (view?.phase !== 'ringing') return
    this.declined.set(view.ring, this.grant)
    this.close()
    void this.tellDeclined(view.ring)
  }

  /** Until the owner's Hermes hears it, or the ring's minute is over: another device could still answer. */
  private async tellDeclined(ring: GuestRing): Promise<void> {
    while (this.declined.has(ring)) {
      const outcome = await this.api().settleRing(ring.owner, ring.id, 'decline').catch(() => ({ ok: false as const, code: 'unreachable' }))
      if (outcome.ok || REFUSED.includes(outcome.code)) break
      await new Promise((resolve) => setTimeout(resolve, DECLINE_AGAIN_MS))
      if (this.now() >= ring.until) break
    }
    this.declined.delete(ring)
  }

  /** Done, or Stop while it's being read. */
  close(): void {
    this.quiet()
    this.set(null)
  }

  private miss(): void {
    this.end(t('Missed reminder'))
    if (this.view) this.set({ ...this.view, missed: true })
  }

  private end(why: string, forget = false): void {
    const ring = this.view?.ring
    this.quiet()
    // Taken back: its words aren't shown any more either, nor its card.
    if (ring && forget) void this.api().dismissReminder(ring.owner, ring.id).catch(() => undefined)
    if (ring) this.set({ ring: forget ? { ...ring, text: '' } : ring, phase: 'over', why })
  }

  private quiet(): void {
    this.run += 1
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.view?.phase === 'speaking') this.hush()
  }
}

export const guestRings = new GuestRings(() => window.conduit.guest)
