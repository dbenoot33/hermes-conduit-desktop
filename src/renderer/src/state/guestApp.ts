/**
 * The renderer's view of guest access: the owners this computer is a guest
 * of, and the turns the main process is placing for them (guestService.ts).
 * Every window reads the same turns, so a reply, a Stop or an answered
 * approval shows in each.
 */
import { useSyncExternalStore } from 'react'
import type { GuestOwner, GuestTurnEvent, GuestTurnRow } from '../../../shared/guestTypes'
import { GUEST_CHAT_REFRESH_EVENT } from '../../../shared/guestReminders'
import { keepWordsOnlyFor } from './guestUnsent'

/** Settings > Multiplayer > Shared with you: the guest app over the full app (App.tsx listens). */
export const OPEN_GUEST_APP_EVENT = 'conduit:open-guest-app'

export type GuestTurnEntry = GuestTurnRow

type Listener = () => void

/** Owners and turns, kept once per window. */
class GuestState {
  owners: GuestOwner[] | null = null
  private turns = new Map<string, Map<string, GuestTurnEntry>>()
  private versions = new Map<string, number>()
  /** Turn ids the main process said are gone (refused), so a hydration read that predates the refusal can't bring them back. */
  private gone = new Map<string, Set<string>>()
  private listeners = new Set<Listener>()
  private hydrated = new Set<string>()
  private started = false

  subscribe = (listener: Listener) => {
    this.start()
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private notify() {
    for (const listener of this.listeners) listener()
  }

  private start() {
    if (this.started || !window.conduit?.guest) return
    this.started = true
    window.conduit.guest.onTurn((event) => this.take(event))
    window.conduit.guest.onOwners(() => void this.refresh())
    // A reminder written into a chat that is open: refresh that chat's page (GuestChat listens).
    window.conduit.guest.onReminder?.((event) => {
      const chat = event?.reminder?.chat
      if (chat) window.dispatchEvent?.(new CustomEvent(GUEST_CHAT_REFRESH_EVENT, { detail: { owner: event.owner, chat } }))
    })
    void this.refresh()
  }

  async refresh(): Promise<void> {
    const read = await window.conduit.guest.owners().catch(() => null)
    // A failed read (or a stand-in with no guest access, as in the website demo) keeps what was known.
    this.owners = Array.isArray(read) ? read : (this.owners ?? [])
    // An owner left or revoked takes its turns with it, so joining again starts clean.
    const joined = new Set(this.owners.filter((o) => o.joined).map((o) => o.inbox))
    for (const owner of [...this.turns.keys(), ...this.hydrated]) {
      if (joined.has(owner)) continue
      this.turns.delete(owner)
      this.hydrated.delete(owner)
      this.gone.delete(owner)
    }
    keepWordsOnlyFor(this.owners)
    this.notify()
  }

  /** One turn's snapshot, from the main process. Exported through `takeTurn` for the tests. */
  take(event: GuestTurnEvent) {
    this.put(event.owner, [event])
  }

  /** Takes a batch of turns with one redraw, so hydrating a long list isn't a notify per row. */
  private put(owner: string, events: GuestTurnEvent[]) {
    if (!events.length) return
    const turns = new Map(this.turns.get(owner) ?? [])
    const gone = this.gone.get(owner) ?? new Set<string>()
    for (const event of events) {
      const { owner: _owner, ...row } = event
      if (event.gone) {
        turns.delete(event.snapshot.turn)
        gone.add(event.snapshot.turn)
        if (gone.size > 500) gone.delete(gone.values().next().value!)
      } else {
        turns.set(event.snapshot.turn, row)
        gone.delete(event.snapshot.turn)
      }
    }
    this.turns.set(owner, turns)
    this.gone.set(owner, gone)
    this.versions.set(owner, (this.versions.get(owner) ?? 0) + 1)
    this.notify()
  }

  turnsOf(owner: string): Map<string, GuestTurnEntry> {
    if (!this.hydrated.has(owner) && window.conduit?.guest) {
      this.hydrated.add(owner)
      void window.conduit.guest.turns(owner).then((rows) => {
        const current = this.turns.get(owner)
        const gone = this.gone.get(owner)
        this.put(owner, rows
          .filter((row) => !current?.has(row.snapshot.turn) && !gone?.has(row.snapshot.turn))
          .map((row) => ({ owner, ...row })))
      }).catch(() => undefined)
    }
    return this.turns.get(owner) ?? EMPTY
  }
}

const EMPTY = new Map<string, GuestTurnEntry>()
export const guestState = new GuestState()

/** The owners this computer is a guest of, joins still finishing too; null until read. */
export function useGuestOwners(): GuestOwner[] | null {
  return useSyncExternalStore(guestState.subscribe, () => guestState.owners)
}

/** The turns this computer is placing for one owner, by turn id. */
export function useGuestTurns(owner: string): Map<string, GuestTurnEntry> {
  return useSyncExternalStore(guestState.subscribe, () => guestState.turnsOf(owner), () => EMPTY)
}
