/**
 * Join as guest (design: Invite and identity). The computer makes a key pair
 * and an inbox for this owner, lets the owner's lane send into it, and sends
 * its join sealed to the owner with the invite's one-time sender. The record
 * is saved before the join goes, so a relaunch can finish one that was cut
 * off: the same keys and the same join again, which the owner answers with
 * the welcome it kept (guest_handlers.finish_join). Conduit on iPhone's twin
 * is Conduit/Services/Guests/GuestJoin.swift.
 */
import { randomBytes } from 'node:crypto'
import { fromB64u } from './pairCrypto'
import { guestInbox, newGuestKeys, openEnvelope, sealEnvelope, type OpenedEnvelope } from './roomEnvelope'
import { GuestMailboxError, isToken, MAX_WAIT_S, type Delivered, type GuestMailboxing } from './guestMailbox'
import { isJoined, type GuestAccess, type GuestAccessStore } from './guestAccess'
import { inviteExpired, usableBots, type GuestBot, type GuestInvite } from './guestInvite'
import { avatarOf, featuresOf } from '../shared/guestFiles'

/** The sender the owner's lane sends into the guest's inbox as. */
export const LANE_SENDER = 'lane'
export const JOIN_ANSWER_WAIT_S = 20
export const JOIN_TOTAL_WAIT_S = 60
const MAX_DEVICE_NAME = 80

export type GuestJoinErrorCode = 'expired' | 'used' | 'unknown' | 'already_joined' | 'joining' | 'unavailable' | 'unreachable' | 'timed_out' | 'no_safe_storage' | 'store_unreadable' | 'storage_unavailable' | 'stale_bot'

export class GuestJoinError extends Error {
  constructor(readonly code: GuestJoinErrorCode) {
    super(code)
    this.name = 'GuestJoinError'
  }

  /** The owner's refusal code (guest_handlers.on_join / finish_join). */
  static fromOwner(code: string): GuestJoinError {
    const known: Record<string, GuestJoinErrorCode> = {
      invite_expired: 'expired', invite_used: 'used', invite_unknown: 'unknown', already_joined: 'already_joined', stale_bot: 'stale_bot',
    }
    return new GuestJoinError(known[code] ?? 'unavailable')
  }
}

/** `count` random base64url characters. */
export const randomId = (count: number) => randomBytes(Math.ceil((count * 3) / 4) + 1).toString('base64url').slice(0, count)

export interface JoinClock {
  /** Unix seconds. */
  now(): number
  sleep(ms: number): Promise<void>
}

export const realClock: JoinClock = {
  now: () => Date.now() / 1000,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/** `body` sealed to this owner from this computer, its link the device id. */
export function sealToOwner(access: GuestAccess, kind: string, id: string, body: Record<string, unknown>, at: number): Buffer {
  return sealEnvelope({
    body, kind, id, link: access.deviceId, from: access.keys, toSign: fromB64u(access.ownerSign), toSeal: fromB64u(access.ownerSeal),
    at: Math.floor(at),
  })
}

/** An envelope from this owner's lane, opened and checked, or null. */
export function openFromOwner(access: GuestAccess, delivered: Delivered, now: number): OpenedEnvelope | null {
  if (delivered.sender !== LANE_SENDER) return null
  try {
    const opened = openEnvelope(delivered.data, access.keys, fromB64u(access.ownerSign), Math.floor(now))
    return opened.from === access.ownerInbox ? opened : null
  } catch {
    return null
  }
}

export const botsOf = (rows: unknown): GuestBot[] | null => Array.isArray(rows)
  ? rows.flatMap((row: unknown) => {
    const r = row as { id?: unknown; name?: unknown; avatar?: unknown; live?: unknown }
    if (!r || typeof r.id !== 'string' || typeof r.name !== 'string') return []
    const avatar = avatarOf(r.avatar)
    return [{ id: r.id, name: r.name, ...(avatar ? { avatar } : {}), ...(r.live === true ? { live: true as const } : {}) }]
  })
  : null

export async function joinAsGuest(invite: GuestInvite, deviceName: string, store: GuestAccessStore, mailbox: GuestMailboxing,
  clock: JoinClock = realClock): Promise<GuestAccess> {
  if (!store.available) throw new GuestJoinError('no_safe_storage')
  if (store.unreadable) throw new GuestJoinError('store_unreadable')
  if (inviteExpired(invite, clock.now())) throw new GuestJoinError('expired')
  const existing = store.access(invite.inbox)
  if (existing) {
    if (isJoined(existing)) throw new GuestJoinError('already_joined')
    if (existing.pendingJoin?.invite === invite.invite) return finishJoin(existing, store, mailbox, clock)
    // The save below replaces this record; a failed remove leaves nothing behind that save doesn't overwrite.
    store.remove(invite.inbox)
  }
  const req = 'j' + randomId(15)
  const name = deviceName.trim().slice(0, MAX_DEVICE_NAME)
  const access: GuestAccess = {
    ownerInbox: invite.inbox, ownerName: invite.owner, mailbox: invite.mailbox, ownerSign: invite.sign, ownerSeal: invite.seal,
    keys: newGuestKeys(), deviceId: 'd' + randomId(21), laneToken: randomId(43),
    pendingJoin: {
      req, envelopeId: `j.${req}`, invite: invite.invite, secret: invite.secret, inviteToken: invite.token,
      deviceName: name || 'CollaborativeIA', exp: invite.exp,
    },
    sendToken: null, guestId: null, guestName: null, bots: invite.bots, cursor: 0, openTurns: [],
  }
  if (!store.save(access)) throw new GuestJoinError(store.unreadable ? 'store_unreadable' : 'storage_unavailable')
  return finishJoin(access, store, mailbox, clock)
}

/** Sends a saved join (again) and waits for its answer. */
export async function finishJoin(saved: GuestAccess, store: GuestAccessStore, mailbox: GuestMailboxing,
  clock: JoinClock = realClock): Promise<GuestAccess> {
  const pending = saved.pendingJoin
  if (!pending) return saved
  const access = structuredClone(saved)
  try {
    await mailbox.register(access.keys)
    await mailbox.putSender(LANE_SENDER, access.laneToken, access.keys)
  } catch (error) {
    if (error instanceof GuestMailboxError) throw new GuestJoinError(error.retryable ? 'unreachable' : 'unavailable')
    throw error
  }
  const body = {
    req: pending.req, invite: pending.invite, secret: pending.secret, inbox: guestInbox(access.keys), sign: access.keys.signPublic,
    seal: access.keys.sealPublic, token: access.laneToken, mailbox: access.mailbox, device: { name: pending.deviceName },
  }
  const envelope = sealToOwner(access, 'guest.join', pending.envelopeId, body, clock.now())
  const started = clock.now()
  let sentAt: number | null = null
  let resent = false
  // Left (or replaced by another invite) while this waited: it's no longer the join to finish.
  const current = () => {
    if (store.access(access.ownerInbox)?.pendingJoin?.req !== pending.req) {
      throw new GuestJoinError(store.unreadable ? 'store_unreadable' : 'unavailable')
    }
  }
  /** A record that should go, or the local storage failure that kept it. */
  const removeSaved = () => {
    if (!store.remove(access.ownerInbox)) throw new GuestJoinError(store.unreadable ? 'store_unreadable' : 'storage_unavailable')
  }
  while (clock.now() - started < JOIN_TOTAL_WAIT_S) {
    current()
    if (sentAt === null || (!resent && clock.now() - sentAt >= JOIN_ANSWER_WAIT_S)) {
      try {
        await mailbox.send(access.ownerInbox, pending.inviteToken, envelope, pending.envelopeId)
      } catch (error) {
        if (error instanceof GuestMailboxError && (error.status === 401 || error.status === 404)) {
          // The invite's sender is gone: used, expired or cancelled.
          current()
          removeSaved()
          throw new GuestJoinError(pending.exp <= clock.now() ? 'expired' : 'used')
        }
        if (error instanceof GuestMailboxError && error.retryable) {
          await clock.sleep(2000)
          continue
        }
        throw error
      }
      resent = sentAt !== null
      sentAt = clock.now()
    }
    const wait = Math.max(1, Math.min(MAX_WAIT_S, Math.floor(JOIN_TOTAL_WAIT_S - (clock.now() - started))))
    let page: { envelopes: Delivered[]; next: number }
    try {
      page = await mailbox.fetch(access.keys, access.cursor, 50, wait)
    } catch (error) {
      if (error instanceof GuestMailboxError && error.retryable) {
        await clock.sleep(2000)
        continue
      }
      throw error
    }
    for (const delivered of page.envelopes) {
      const opened = openFromOwner(access, delivered, clock.now())
      if (!opened || opened.body.req !== pending.req) continue
      const b = opened.body
      if (opened.kind === 'guest.welcome' && typeof b.guest === 'string' && typeof b.token === 'string' && isToken(b.token)) {
        access.guestId = b.guest
        access.sendToken = b.token
        if (typeof b.owner === 'string' && b.owner) access.ownerName = b.owner
        const bots = botsOf(b.bots)
        if (bots) access.bots = usableBots(bots)
        access.features = featuresOf(b.features)
        access.pendingJoin = null
      } else if (opened.kind === 'guest.reply' && b.ok === false) {
        const code = typeof b.code === 'string' ? b.code : 'unavailable'
        current()
        if (code !== 'unavailable') removeSaved()
        else {
          // Read past it, so a later try reaches the owner's next answer rather than this one again.
          access.cursor = Math.max(access.cursor, delivered.seq)
          if (!store.save(access)) throw new GuestJoinError(store.unreadable ? 'store_unreadable' : 'storage_unavailable')
          await mailbox.ack(access.keys, delivered.seq).catch(() => undefined)
        }
        throw GuestJoinError.fromOwner(code)
      } else if (opened.kind === 'guest.revoked') {
        current()
        removeSaved()
        throw new GuestJoinError('used')
      }
    }
    access.cursor = Math.max(access.cursor, page.next)
    const last = page.envelopes.at(-1)
    if (last) await mailbox.ack(access.keys, last.seq).catch(() => undefined)
    if (isJoined(access)) {
      current()
      if (!store.save(access)) throw new GuestJoinError(store.unreadable ? 'store_unreadable' : 'storage_unavailable')
      return access
    }
  }
  throw new GuestJoinError('timed_out')
}
