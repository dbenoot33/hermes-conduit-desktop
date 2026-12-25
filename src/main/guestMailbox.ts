/**
 * The rooms mailbox, as a guest uses it (hermes-conduit-notifier room_mailbox.py):
 * its own inbox's owner calls, signed with the guest's key (pairCrypto.ownerAuthorization),
 * and sends into the owner's inbox with the send token the owner gave it.
 * Ids are checked before anything is sent. Conduit on iPhone's twin is
 * Conduit/Services/Guests/GuestMailbox.swift.
 */
import { createHash } from 'node:crypto'
import { b64u, ownerAuthorization } from './pairCrypto'
import { guestInbox, MESSAGE_ID, signingKey, type GuestKeys } from './roomEnvelope'

export const MAX_WAIT_S = 25
const MAX_ANSWER_BYTES = 4 * 1024 * 1024
const MAX_REFUSAL_BYTES = 4096

/** Fetch decodes compressed bodies. Bound both the declaration and the bytes we actually read. */
async function boundedText(response: Response): Promise<string> {
  const limit = response.ok ? MAX_ANSWER_BYTES : MAX_REFUSAL_BYTES
  const reader = response.body?.getReader()
  let size = 0
  const tooLarge = (): never => {
    void reader?.cancel().catch(() => undefined)
    throw new GuestMailboxError('bad_answer', response.status)
  }
  if (Number(response.headers.get('content-length')) > limit) tooLarge()
  if (!reader) return ''
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > limit) tooLarge()
    text += decoder.decode(value, { stream: true })
  }
}
/** A 401 whose Date is further off than this is the computer's clock, not its key. */
const CLOCK_SLACK_S = 300
const RETRYABLE = new Set([429, 502, 503, 504, 507])

export interface Delivered {
  seq: number
  sender: string
  data: Buffer
}

/** A rooms mailbox refusal, with the plugin's codes (room_mailbox.MailboxError). */
export class GuestMailboxError extends Error {
  constructor(readonly code: string, readonly status: number | null = null) {
    super(code)
    this.name = 'GuestMailboxError'
  }

  /** Worth waiting out and trying again: a busy or unreachable mailbox, never a refusal. */
  get retryable(): boolean {
    return this.status === null ? this.code !== 'clock_off' && this.code !== 'bad_request' : RETRYABLE.has(this.status)
  }
}

/** What the guest session and the join need from the mailbox, so tests can play the owner. */
export interface GuestMailboxing {
  register(keys: GuestKeys): Promise<void>
  putSender(sender: string, token: string, keys: GuestKeys): Promise<void>
  fetch(keys: GuestKeys, after: number, limit: number, wait: number, signal?: AbortSignal): Promise<{ envelopes: Delivered[]; next: number }>
  ack(keys: GuestKeys, through: number): Promise<void>
  send(inbox: string, token: string, data: Buffer, idempotencyKey: string, signal?: AbortSignal): Promise<void>
}

export const isToken = (token: string) => token.length >= 1 && token.length <= 512 && /^[\x21-\x7e]+$/.test(token)

type Fetch = (url: string, init: RequestInit) => Promise<Response>

export class GuestMailbox implements GuestMailboxing {
  constructor(
    readonly url: string,
    private readonly doFetch: Fetch = (url, init) => fetch(url, init),
    private readonly clock: () => number = () => Math.floor(Date.now() / 1000)
  ) {}

  async register(keys: GuestKeys): Promise<void> {
    await this.owner('POST', '/v1/inboxes', JSON.stringify({ key: keys.signPublic }), keys)
  }

  async putSender(sender: string, token: string, keys: GuestKeys): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(sender) || !isToken(token)) throw new GuestMailboxError('bad_request')
    const hash = b64u(createHash('sha256').update(token).digest())
    await this.owner('PUT', `/v1/inboxes/${guestInbox(keys)}/senders/${sender}`, JSON.stringify({ token_sha256: hash }), keys)
  }

  async fetch(keys: GuestKeys, after: number, limit = 50, wait = MAX_WAIT_S, signal?: AbortSignal): Promise<{ envelopes: Delivered[]; next: number }> {
    const seconds = Math.max(0, Math.min(wait, MAX_WAIT_S))
    let target = `/v1/inboxes/${guestInbox(keys)}/envelopes?after=${Math.max(0, after)}&limit=${limit}`
    if (seconds > 0) target += `&wait=${seconds}`
    const text = await this.owner('GET', target, null, keys, (seconds + 30) * 1000, signal)
    let page: { envelopes?: unknown; next?: unknown }
    try {
      page = JSON.parse(text) as typeof page
    } catch {
      throw new GuestMailboxError('bad_answer', 200)
    }
    if (!Array.isArray(page.envelopes) || typeof page.next !== 'number') throw new GuestMailboxError('bad_answer', 200)
    const envelopes = page.envelopes.map((row: unknown) => {
      const r = row as { seq?: unknown; sender?: unknown; body?: unknown }
      if (typeof r.seq !== 'number' || typeof r.sender !== 'string' || typeof r.body !== 'string') throw new GuestMailboxError('bad_answer', 200)
      return { seq: r.seq, sender: r.sender, data: Buffer.from(r.body, 'base64') }
    })
    return { envelopes, next: page.next }
  }

  async ack(keys: GuestKeys, through: number): Promise<void> {
    if (through <= 0) return
    await this.owner('POST', `/v1/inboxes/${guestInbox(keys)}/ack`, JSON.stringify({ through }), keys)
  }

  async send(inbox: string, token: string, data: Buffer, idempotencyKey: string, signal?: AbortSignal): Promise<void> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(inbox) || !isToken(token) || !MESSAGE_ID.test(idempotencyKey)) throw new GuestMailboxError('bad_request')
    await this.perform(new URL(`v1/inboxes/${inbox}/envelopes`, this.base()).toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Idempotency-Key': idempotencyKey },
      body: new Uint8Array(data),
    }, null, 30_000, signal)
  }

  private base() {
    return this.url.endsWith('/') ? this.url : `${this.url}/`
  }

  private async owner(method: string, target: string, body: string | null, keys: GuestKeys, timeout = 30_000, signal?: AbortSignal): Promise<string> {
    const full = new URL(target, this.base())
    const bytes = Buffer.from(body ?? '', 'utf8')
    const ts = this.clock()
    const headers: Record<string, string> = {
      Authorization: ownerAuthorization(signingKey(keys), method, full.host.toLowerCase(), target, bytes, ts * 1000),
    }
    if (body !== null) headers['Content-Type'] = 'application/json'
    return this.perform(full.toString(), { method, headers, ...(body !== null ? { body: bytes } : {}) }, ts, timeout, signal)
  }

  private async perform(url: string, init: RequestInit, signedAt: number | null, timeout: number, signal?: AbortSignal): Promise<string> {
    const timer = AbortSignal.timeout(timeout)
    let response: Response
    try {
      response = await this.doFetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timer]) : timer })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new GuestMailboxError('unreachable')
    }
    let text = ''
    try {
      text = await boundedText(response)
    } catch (error) {
      // An unreadable refusal still carries its HTTP status (including clock skew and revocation).
      if (signal?.aborted) throw error
      if (response.ok) {
        // A connection lost after the headers isn't a refusal: a POST may have reached the owner.
        if (error instanceof GuestMailboxError) throw error
        throw new GuestMailboxError('unreachable')
      }
    }
    if (response.status >= 200 && response.status < 300) return text
    if (response.status === 401 && signedAt !== null) {
      const date = Date.parse(response.headers.get('date') ?? '')
      if (Number.isFinite(date) && Math.abs(date / 1000 - signedAt) > CLOCK_SLACK_S) throw new GuestMailboxError('clock_off', 401)
    }
    let named: string | undefined
    try {
      const parsed = JSON.parse(text) as { error?: unknown }
      if (typeof parsed.error === 'string') named = parsed.error
    } catch {
      // not JSON
    }
    const fallback: Record<number, string> = { 401: 'unauthorized', 404: 'not_found', 429: 'rate_limited' }
    throw new GuestMailboxError(named ?? fallback[response.status] ?? 'bad_answer', response.status)
  }
}
