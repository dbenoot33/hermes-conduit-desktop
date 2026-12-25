/**
 * The owner's side of the rooms mailbox for guest tests: opens what the guest
 * sends with the vectors' owner keys, hands each to `respond`, and puts the
 * answers, sealed by the owner, in the guest's inbox as "lane". Conduit on
 * iPhone's twin is GuestFakeOwnerMailbox in ConduitTests/GuestAccessTests+Session.swift.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { b64u, fromB64u } from '../src/main/pairCrypto'
import { openEnvelope, sealEnvelope, type GuestKeys, type OpenedEnvelope } from '../src/main/roomEnvelope'
import type { Delivered, GuestMailboxError, GuestMailboxing } from '../src/main/guestMailbox'
import { LANE_SENDER, randomId, type JoinClock } from '../src/main/guestJoin'
import type { GuestInvite } from '../src/main/guestInvite'

const vectors = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'guest_vectors.json'), 'utf8')) as {
  identities: Record<string, { sign_private: string; sign_public: string; seal_private: string; seal_public: string; inbox: string }>
}

export const vectorKeys = (name: string): GuestKeys => {
  const id = vectors.identities[name]
  return { signPrivate: id.sign_private, signPublic: id.sign_public, sealPrivate: id.seal_private, sealPublic: id.seal_public }
}
export const OWNER = vectors.identities.owner
export const START = 1_797_600_000

export class TestClock implements JoinClock {
  constructor(public seconds = START) {}
  now() { return this.seconds }
  advance(by: number) { this.seconds += by }
  async sleep(ms: number) { this.seconds += ms / 1000; await new Promise((r) => setTimeout(r, 0)) }
}

export interface Sent { token: string; idempotencyKey: string; opened: OpenedEnvelope | null }

export class FakeOwnerMailbox implements GuestMailboxing {
  readonly owner = vectorKeys('owner')
  registered: string[] = []
  senders: { sender: string; token: string }[] = []
  sent: Sent[] = []
  acks: number[] = []
  pending: Delivered[] = []
  seq = 0
  guestSign: string | null = null
  guestSeal: string | null = null
  respond: (opened: OpenedEnvelope) => [string, Record<string, unknown>][] = () => []
  /** An empty long poll moves the clock by its whole wait (joins and Leave time out by it). */
  advancesOnEmptyPoll = false
  /** A refusal for the nth send (from 0), or null to take it. */
  sendError: (index: number) => GuestMailboxError | null = () => null

  constructor(readonly clock: TestClock, guest?: GuestKeys) {
    this.guestSign = guest?.signPublic ?? null
    this.guestSeal = guest?.sealPublic ?? null
  }

  get kinds() { return this.sent.map((s) => s.opened?.kind ?? 'refused') }

  async register(keys: GuestKeys) { this.registered.push(keys.signPublic) }
  async putSender(sender: string, token: string) { this.senders.push({ sender, token }) }

  async fetch(_keys: GuestKeys, after: number, _limit: number, wait: number, signal?: AbortSignal) {
    const page = this.pending.filter((d) => d.seq > after)
    if (!page.length) {
      if (this.advancesOnEmptyPoll) this.clock.advance(wait)
      await new Promise((r) => setTimeout(r, 2))
      if (signal?.aborted) throw new Error('aborted')
      return { envelopes: [], next: after }
    }
    return { envelopes: page, next: page[page.length - 1].seq }
  }

  async ack(_keys: GuestKeys, through: number) {
    this.acks.push(through)
    this.pending = this.pending.filter((d) => d.seq > through)
  }

  async send(_inbox: string, token: string, data: Buffer, idempotencyKey: string) {
    const error = this.sendError(this.sent.length)
    if (error) {
      this.sent.push({ token, idempotencyKey, opened: null })
      throw error
    }
    const opened = openEnvelope(data, this.owner, this.guestSign ? fromB64u(this.guestSign) : null)
    if (!this.guestSign && typeof opened.body.sign === 'string') this.guestSign = opened.body.sign
    if (!this.guestSeal && typeof opened.body.seal === 'string') this.guestSeal = opened.body.seal
    this.sent.push({ token, idempotencyKey, opened })
    for (const [kind, body] of this.respond(opened)) this.deliver(kind, body, opened.link)
  }

  sealedForGuest(kind: string, body: Record<string, unknown>, link: string, seq: number, sender = LANE_SENDER): Delivered {
    const data = sealEnvelope({
      body, kind, id: 'o.' + randomId(12), link, from: this.owner, toSign: fromB64u(this.guestSign!), toSeal: fromB64u(this.guestSeal!),
      at: Math.floor(this.clock.now()),
    })
    return { seq, sender, data }
  }

  /** An envelope from the owner's lane into the guest's inbox. */
  deliver(kind: string, body: Record<string, unknown>, link: string, sender = LANE_SENDER) {
    this.seq += 1
    this.pending.push(this.sealedForGuest(kind, body, link, this.seq, sender))
  }
}

export function testInvite(over: Partial<GuestInvite> = {}): GuestInvite {
  return {
    owner: 'Eric', mailbox: 'https://rooms.milim.dev', inbox: OWNER.inbox, sign: OWNER.sign_public, seal: OWNER.seal_public,
    invite: 'inv_abc123', token: 'invite-token-0123456789', secret: 's3cret-s3cret-s3cret', exp: START + 86_400,
    bots: [{ id: 'furina', name: 'Furina' }], ...over,
  }
}

export const welcomeFor = (opened: OpenedEnvelope): [string, Record<string, unknown>][] => opened.kind === 'guest.join'
  ? [['guest.welcome', { req: opened.body.req, guest: 'g_mei', owner: 'Eric', token: 'send-token-abcdefghijklmnop', bots: [{ id: 'furina', name: 'Furina' }, { id: 'zhongli', name: 'Zhongli' }] }]]
  : []

export { b64u }
