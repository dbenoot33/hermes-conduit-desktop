/**
 * The rooms mailbox's envelopes, as the plugin's `room_envelope.py` makes and
 * opens them (v1), for guest access: a header in the clear, a body sealed to
 * the recipient's X25519 key with a fresh ephemeral key (HKDF-SHA256, then
 * ChaCha20-Poly1305 with the header lines as associated data), all signed
 * with the sender's Ed25519 key. The mailbox sees who sends to whom, never
 * what. Conduit on iPhone has the same code (Conduit/Services/Guests/RoomEnvelope.swift),
 * and both check themselves against the plugin's test/fixtures/guest_vectors.json.
 *
 * ChaCha20-Poly1305 comes from @noble/ciphers: Electron's BoringSSL has no
 * ChaCha in Node's cipher API (see pairCrypto.ts).
 */
import { chacha20poly1305 } from '@noble/ciphers/chacha'
import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto'
import { b64u, fromB64u, inboxId } from './pairCrypto'

export const ENVELOPE_VERSION = 1
export const MAX_ENVELOPE_BYTES = 262_144
const MAX_AT = 4_102_444_800
export const CLOCK_SKEW_S = 3600
export const MAX_AGE_S = 7 * 86400 + CLOCK_SKEW_S
const LABEL = 'conduit-rooms-envelope-v1'

const LINK_ID = /^[A-Za-z0-9_-]{1,48}$/
const INBOX_ID = /^[A-Za-z0-9_-]{43}$/
export const MESSAGE_ID = /^[A-Za-z0-9_.:-]{1,128}$/
const KIND = /^[a-z][a-z0-9_.]{0,63}$/
const PUBLIC_KEY = /^[A-Za-z0-9_-]{43}$/
const NONCE = /^[A-Za-z0-9_-]{16}$/
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/
const BASE64URL = /^[A-Za-z0-9_-]+$/
const FIELDS = ['v', 'link', 'from', 'to', 'id', 'kind', 'at', 'epk', 'nonce', 'ct', 'sig']

export type EnvelopeErrorCode = 'malformed' | 'too_large' | 'not_for_me' | 'wrong_sender' | 'bad_signature' | 'bad_seal' | 'stale'

export class EnvelopeError extends Error {
  constructor(readonly code: EnvelopeErrorCode, message = code) {
    super(message)
    this.name = 'EnvelopeError'
  }
}

/** A guest's keys for one owner, raw and base64url: an Ed25519 key that signs (its inbox is named after it) and an X25519 key envelopes are sealed to. */
export interface GuestKeys {
  signPrivate: string
  signPublic: string
  sealPrivate: string
  sealPublic: string
}

export interface OpenedEnvelope {
  link: string
  from: string
  to: string
  id: string
  kind: string
  at: number
  body: Record<string, unknown>
  /** The key the signature was checked with: the known one, or for a first message the one inside the body. */
  senderSign: Buffer
}

const rawPublic = (key: KeyObject) => fromB64u(key.export({ format: 'jwk' }).x as string)
const rawPrivate = (key: KeyObject) => fromB64u(key.export({ format: 'jwk' }).d as string)

export function newGuestKeys(): GuestKeys {
  const signing = generateKeyPairSync('ed25519')
  const sealing = generateKeyPairSync('x25519')
  return {
    signPrivate: b64u(rawPrivate(signing.privateKey)),
    signPublic: b64u(rawPublic(signing.publicKey)),
    sealPrivate: b64u(rawPrivate(sealing.privateKey)),
    sealPublic: b64u(rawPublic(sealing.publicKey)),
  }
}

export const guestInbox = (keys: Pick<GuestKeys, 'signPublic'>) => inboxId(fromB64u(keys.signPublic))

const okpPrivate = (crv: 'Ed25519' | 'X25519', d: Buffer, x: Buffer) =>
  createPrivateKey({ key: { kty: 'OKP', crv, d: b64u(d), x: b64u(x) }, format: 'jwk' })
const okpPublic = (crv: 'Ed25519' | 'X25519', x: Buffer) => createPublicKey({ key: { kty: 'OKP', crv, x: b64u(x) }, format: 'jwk' })

export const signingKey = (keys: Pick<GuestKeys, 'signPrivate' | 'signPublic'>) =>
  okpPrivate('Ed25519', fromB64u(keys.signPrivate), fromB64u(keys.signPublic))

/** The public half of a raw X25519 private key. */
export function x25519PublicOf(privateRaw: Buffer): Buffer {
  // Node needs x beside d in a JWK; a PKCS#8 wrap of the raw key carries d alone.
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), privateRaw])
  return rawPublic(createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })))
}

/** The synchronous form (the typings list only the callback one). */
const agree = diffieHellman as unknown as (options: { privateKey: KeyObject; publicKey: KeyObject }) => Buffer

interface Header {
  link: string
  from: string
  to: string
  id: string
  kind: string
  at: number
}

function check(header: Header) {
  const ok = typeof header.link === 'string' && LINK_ID.test(header.link)
    && typeof header.from === 'string' && INBOX_ID.test(header.from)
    && typeof header.to === 'string' && INBOX_ID.test(header.to)
    && typeof header.id === 'string' && MESSAGE_ID.test(header.id)
    && typeof header.kind === 'string' && KIND.test(header.kind)
    && Number.isInteger(header.at) && header.at >= 0 && header.at <= MAX_AT
  if (!ok) throw new EnvelopeError('malformed')
}

const headerLines = (h: Header, epk: string) =>
  [LABEL, String(ENVELOPE_VERSION), h.link, h.from, h.to, h.id, h.kind, String(h.at), epk].join('\n')

const signedBytes = (h: Header, epk: string, nonce: string, ct: string) => Buffer.from(`${headerLines(h, epk)}\n${nonce}\n${ct}`)

function bodyKey(privateKey: KeyObject, peer: Buffer, ephemeralPublic: Buffer, recipientSeal: Buffer): Buffer {
  let shared: Buffer
  try {
    shared = agree({ privateKey, publicKey: okpPublic('X25519', peer) })
  } catch {
    throw new EnvelopeError('bad_seal')
  }
  // The plugin refuses an all-zero result (sealing.agree).
  if (shared.every((byte) => byte === 0)) throw new EnvelopeError('bad_seal')
  const salt = createHash('sha256').update(LABEL).digest()
  const info = Buffer.concat([Buffer.from(`${LABEL}\nbody\n`), ephemeralPublic, recipientSeal])
  return Buffer.from(hkdfSync('sha256', shared, salt, info, 32))
}

export interface SealOptions {
  body: Record<string, unknown>
  kind: string
  id: string
  link: string
  from: GuestKeys
  toSign: Buffer
  toSeal: Buffer
  at: number
  /** For the vector tests only (a raw X25519 private key): real sends leave it out. */
  ephemeral?: Buffer
  /** For the vector tests only (12 bytes). */
  nonce?: Buffer
}

/** `body` sealed to the recipient and signed by `from`, as the bytes to send. */
export function sealEnvelope(o: SealOptions): Buffer {
  if (!o.body || typeof o.body !== 'object' || Array.isArray(o.body) || o.toSign.length !== 32 || o.toSeal.length !== 32) {
    throw new EnvelopeError('malformed')
  }
  const header: Header = { link: o.link, from: guestInbox(o.from), to: inboxId(o.toSign), id: o.id, kind: o.kind, at: o.at }
  check(header)
  const ephemeralRaw = o.ephemeral ?? rawPrivate(generateKeyPairSync('x25519').privateKey)
  const ephemeralPublic = x25519PublicOf(ephemeralRaw)
  const epk = b64u(ephemeralPublic)
  const key = bodyKey(okpPrivate('X25519', ephemeralRaw, ephemeralPublic), o.toSeal, ephemeralPublic, o.toSeal)
  const nonce = o.nonce ?? randomBytes(12)
  const plaintext = Buffer.from(JSON.stringify(o.body), 'utf8')
  const sealed = chacha20poly1305(key, nonce, Buffer.from(headerLines(header, epk))).encrypt(plaintext)
  const nonceText = b64u(nonce)
  const ct = b64u(sealed)
  const sig = b64u(sign(null, signedBytes(header, epk, nonceText, ct), signingKey(o.from)))
  const data = Buffer.from(JSON.stringify({
    v: ENVELOPE_VERSION, link: header.link, from: header.from, to: header.to, id: header.id, kind: header.kind, at: header.at,
    epk, nonce: nonceText, ct, sig,
  }), 'utf8')
  if (data.length > MAX_ENVELOPE_BYTES) throw new EnvelopeError('too_large')
  return data
}

function parse(data: Buffer): { header: Header; fields: Record<string, unknown> } {
  if (data.length > MAX_ENVELOPE_BYTES) throw new EnvelopeError('too_large')
  let fields: unknown
  try {
    fields = JSON.parse(data.toString('utf8'))
  } catch {
    throw new EnvelopeError('malformed')
  }
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new EnvelopeError('malformed')
  const f = fields as Record<string, unknown>
  const names = Object.keys(f)
  if (names.length !== FIELDS.length || !FIELDS.every((name) => names.includes(name)) || f.v !== ENVELOPE_VERSION) {
    throw new EnvelopeError('malformed')
  }
  const header = { link: f.link, from: f.from, to: f.to, id: f.id, kind: f.kind, at: f.at } as Header
  check(header)
  for (const [name, pattern] of [['epk', PUBLIC_KEY], ['nonce', NONCE], ['ct', BASE64URL], ['sig', SIGNATURE]] as const) {
    if (typeof f[name] !== 'string' || !pattern.test(f[name] as string)) throw new EnvelopeError('malformed')
  }
  return { header, fields: f }
}

/** The header, unchecked: who it says it's from. Nothing in it counts until openEnvelope checks it. */
export function peekEnvelope(data: Buffer): { from: string; link: string; kind: string } {
  const { header } = parse(data)
  return { from: header.from, link: header.link, kind: header.kind }
}

function verifies(signPublic: Buffer, message: Buffer, signature: Buffer): boolean {
  if (signPublic.length !== 32 || signature.length !== 64) return false
  try {
    return verify(null, message, okpPublic('Ed25519', signPublic), signature)
  } catch {
    return false
  }
}

/**
 * The checked header and body. `senderSign` is the sender's known signing key, or null for a
 * first message whose key rides inside the body (`sign`). With `now` (Unix seconds), `at` must be fresh.
 */
export function openEnvelope(data: Buffer, keys: GuestKeys, senderSign: Buffer | null, now?: number): OpenedEnvelope {
  const { header, fields } = parse(data)
  if (header.to !== guestInbox(keys)) throw new EnvelopeError('not_for_me')
  const epk = fields.epk as string
  const nonceText = fields.nonce as string
  const ct = fields.ct as string
  const signed = signedBytes(header, epk, nonceText, ct)
  const signature = fromB64u(fields.sig as string)
  if (senderSign) {
    if (inboxId(senderSign) !== header.from) throw new EnvelopeError('wrong_sender')
    if (!verifies(senderSign, signed, signature)) throw new EnvelopeError('bad_signature')
  }
  const ephemeralPublic = fromB64u(epk)
  const key = bodyKey(okpPrivate('X25519', fromB64u(keys.sealPrivate), fromB64u(keys.sealPublic)), ephemeralPublic, ephemeralPublic,
    fromB64u(keys.sealPublic))
  const nonce = fromB64u(nonceText)
  const sealed = fromB64u(ct)
  if (nonce.length !== 12 || sealed.length < 16) throw new EnvelopeError('malformed')
  let plaintext: Uint8Array
  try {
    plaintext = chacha20poly1305(key, nonce, Buffer.from(headerLines(header, epk))).decrypt(sealed)
  } catch {
    throw new EnvelopeError('bad_seal')
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.from(plaintext).toString('utf8'))
  } catch {
    body = null
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new EnvelopeError('malformed')
  let checkedSign = senderSign
  if (!checkedSign) {
    const inner = (body as Record<string, unknown>).sign
    const key = typeof inner === 'string' && PUBLIC_KEY.test(inner) ? fromB64u(inner) : null
    if (!key || inboxId(key) !== header.from) throw new EnvelopeError('wrong_sender')
    if (!verifies(key, signed, signature)) throw new EnvelopeError('bad_signature')
    checkedSign = key
  }
  if (now !== undefined && (header.at < now - MAX_AGE_S || header.at > now + CLOCK_SKEW_S)) throw new EnvelopeError('stale')
  return { ...header, body: body as Record<string, unknown>, senderSign: Buffer.from(checkedSign) }
}
