/**
 * What this computer keeps for each owner who shares bots with it, in the
 * app's data folder, encrypted with the system keychain through Electron's
 * safeStorage (one file, one record per owner inbox). Where safeStorage
 * isn't available nothing is kept and guest access is refused
 * (GuestJoinError no_safe_storage): the keys are never written in the clear.
 * Conduit on iPhone keeps the same record in its Keychain (GuestAccessStore.swift).
 */
import type { GuestKeys } from './roomEnvelope'
import type { GuestBot } from './guestInvite'
import type { GuestUploadRef, GuestVoiceRef } from '../shared/guestFiles'
import type { GuestReminderCard } from '../shared/guestReminders'

/** A turn this computer sent that hasn't closed yet, kept so a relaunch asks after it (sync) instead of sending it again. */
export interface GuestOpenTurn {
  turn: string
  chat: string
  bot: string
  text: string
  lastContiguous: number
  sentAt: number
  retryOf: string | null
  classic?: string
  /** The Live call and handover this turn answers: a resend stays that call's, so it never runs after it. */
  live?: { call: string; delegation: string }
  /** The uploads the send named (stage 3): a resend names the same ones. Absent on a stage 2 record. */
  files?: GuestUploadRef[]
  voice?: GuestVoiceRef | null
}

export interface PendingJoin {
  req: string
  envelopeId: string
  invite: string
  secret: string
  inviteToken: string
  deviceName: string
  exp: number
}

export interface GuestAccess {
  /** The owner's guest inbox: one record per owner. */
  ownerInbox: string
  ownerName: string | null
  mailbox: string
  ownerSign: string
  ownerSeal: string
  keys: GuestKeys
  deviceId: string
  laneToken: string
  /** The join this record was made for, until its welcome arrives. */
  pendingJoin: PendingJoin | null
  /** The token the owner gave this computer to send with (from the welcome). */
  sendToken: string | null
  guestId: string | null
  guestName: string | null
  bots: GuestBot[]
  /** The inbox seq read through. */
  cursor: number
  openTurns: GuestOpenTurn[]
  /** What the owner's plugin takes past stage 2, from the welcome and every bots reply. Absent on a stage 2 record. */
  features?: string[]
  /** Settings > Notifications for this owner; absent means on. */
  notify?: boolean
  /** Arrived `guest.reminder` cards not yet dismissed, newest last (at most 20). Absent on older records. */
  reminders?: GuestReminderCard[]
  /** Reminder arrival ids already shown (redelivery dedupe), newest last (at most 50). Absent on older records. */
  reminderSeen?: string[]
  /** Which sharing of a bot this is: an id made each time the owner shares one that wasn't on the list, none for
   * those since the join. What waits in a chat's box belongs to one sharing (GuestAccess.botShares on iPhone). */
  botShares?: Record<string, string>
}

export const isJoined = (a: GuestAccess) => a.sendToken !== null && a.guestId !== null

/** Where the encrypted text lives: the app's file in production, memory in tests. */
export interface GuestVault {
  available(): boolean
  /** Null when nothing is saved; throws when what's saved can't be read. */
  read(): string | null
  write(text: string): boolean
  /** False when the saved file couldn't be deleted: the records are still there. */
  clear(): boolean
}

export class GuestAccessStore {
  /** Read on first use once the keychain answers (safeStorage isn't ready before the app is), never before. */
  private loaded: GuestAccess[] | null = null

  constructor(private readonly vault: GuestVault) {}

  /** Null while the saved file can't be read: nothing is kept, and the next use reads it again. */
  private read(): GuestAccess[] | null {
    if (this.loaded) return this.loaded
    if (!this.vault.available()) return null
    try {
      const parsed = JSON.parse(this.vault.read() ?? '[]') as unknown
      this.loaded = Array.isArray(parsed) ? parsed.filter((r): r is GuestAccess => !!r && typeof (r as GuestAccess).ownerInbox === 'string') : []
    } catch {
      return null
    }
    return this.loaded
  }

  private get records(): GuestAccess[] {
    return this.read() ?? []
  }

  /** True when a saved file exists but can't be read: the records aren't empty, they're unreadable. */
  get unreadable(): boolean {
    return this.vault.available() && this.read() === null
  }

  get available(): boolean {
    return this.vault.available()
  }

  list(): GuestAccess[] {
    return this.records.map((r) => structuredClone(r))
  }

  joined(): GuestAccess[] {
    return this.list().filter(isJoined)
  }

  access(ownerInbox: string): GuestAccess | null {
    const found = this.records.find((r) => r.ownerInbox === ownerInbox)
    return found ? structuredClone(found) : null
  }

  save(access: GuestAccess): boolean {
    // Unreadable or unavailable: a write would replace what's saved with this one record.
    const records = this.read()
    if (!records) return false
    const next = records.filter((r) => r.ownerInbox !== access.ownerInbox)
    const index = records.findIndex((r) => r.ownerInbox === access.ownerInbox)
    next.splice(index < 0 ? next.length : index, 0, structuredClone(access))
    return this.persist(next)
  }

  /** False when nothing could be written: the record stays, and Leave says it didn't go through. */
  remove(ownerInbox: string): boolean {
    const records = this.read()
    return !!records && this.persist(records.filter((r) => r.ownerInbox !== ownerInbox))
  }

  /**
   * The explicit recovery for an unreadable saved file: clears it so the guest can join again.
   * Only while unreadable (never from a normal save/remove/join path). False when the clear failed:
   * the store stays unreadable and the next attempt can try again.
   */
  resetUnreadable(): boolean {
    if (!this.unreadable) return false
    if (!this.vault.clear()) return false
    this.loaded = []
    return true
  }

  private persist(next: GuestAccess[]): boolean {
    // Unavailable: nothing was read, so nothing is written or cleared over what's saved.
    if (!this.vault.available()) return false
    if (!next.length) {
      if (!this.vault.clear()) return false
      this.loaded = []
      return true
    }
    if (!this.vault.write(JSON.stringify(next))) return false
    this.loaded = next
    return true
  }
}

/** A vault in memory, for tests. */
export function memoryVault(available = true): GuestVault & { text: string | null } {
  return {
    text: null,
    available: () => available,
    read() { return this.text },
    write(text) { this.text = text; return true },
    clear() { this.text = null; return true },
  }
}
