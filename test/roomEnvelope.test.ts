import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { b64u, fromB64u, inboxId, ownerAuthorization } from '../src/main/pairCrypto'
import { EnvelopeError, type GuestKeys, MAX_ENVELOPE_BYTES, newGuestKeys, openEnvelope, sealEnvelope, signingKey } from '../src/main/roomEnvelope'

interface Identity { sign_private: string; sign_public: string; seal_private: string; seal_public: string; inbox: string }
interface Vectors {
  identities: Record<string, Identity>
  envelopes: { ephemeral_private: string; nonce: string; at: number; link: string; id: string; kind: string; from: string; to: string; sender_sign: string | null; body: Record<string, unknown>; data: string }[]
  open_only: { code: string; as: string; sender_sign: string | null; data: string; now?: number }[]
  mailbox_auth: { method: string; host: string; target: string; ts: number; nonce: string; body_b64u: string; authorization: string }[]
}

const vectors = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'guest_vectors.json'), 'utf8')) as Vectors
const keys = (name: string): GuestKeys => {
  const id = vectors.identities[name]
  return { signPrivate: id.sign_private, signPublic: id.sign_public, sealPrivate: id.seal_private, sealPublic: id.seal_public }
}

describe('room envelopes', () => {
  it('seal matches every vector byte for byte', () => {
    expect(vectors.envelopes.length).toBeGreaterThan(10)
    for (const v of vectors.envelopes) {
      const to = vectors.identities[v.to]
      const data = sealEnvelope({
        body: v.body, kind: v.kind, id: v.id, link: v.link, from: keys(v.from), toSign: fromB64u(to.sign_public),
        toSeal: fromB64u(to.seal_public), at: v.at, ephemeral: fromB64u(v.ephemeral_private), nonce: fromB64u(v.nonce),
      })
      expect(data.toString('utf8'), `${v.kind} ${v.id}`).toBe(v.data)
    }
  })

  it('open reads every vector', () => {
    for (const v of vectors.envelopes) {
      const opened = openEnvelope(Buffer.from(v.data, 'utf8'), keys(v.to), v.sender_sign ? fromB64u(v.sender_sign) : null, v.at)
      expect(opened.kind).toBe(v.kind)
      expect(opened.id).toBe(v.id)
      expect(opened.body).toEqual(v.body)
      expect(b64u(opened.senderSign)).toBe(vectors.identities[v.from].sign_public)
    }
  })

  it('open refusals match their codes', () => {
    expect(vectors.open_only.map((v) => v.code)).toContain('stale')
    for (const v of vectors.open_only) {
      let code = ''
      try {
        openEnvelope(Buffer.from(v.data, 'utf8'), keys(v.as), v.sender_sign ? fromB64u(v.sender_sign) : null, v.now)
      } catch (error) {
        code = (error as EnvelopeError).code
      }
      expect(code, v.code).toBe(v.code)
    }
  })

  it('inbox is sha256 of the sign key', () => {
    for (const id of Object.values(vectors.identities)) expect(inboxId(fromB64u(id.sign_public))).toBe(id.inbox)
  })

  it('signer matches every mailbox_auth vector', () => {
    const guest = keys('guest')
    for (const v of vectors.mailbox_auth) {
      const header = ownerAuthorization(signingKey(guest), v.method, v.host, v.target, fromB64u(v.body_b64u), v.ts * 1000, v.nonce)
      expect(header).toBe(v.authorization)
    }
  })

  it('too large is refused', () => {
    const owner = vectors.identities.owner
    const seal = () => sealEnvelope({
      body: { text: 'x'.repeat(MAX_ENVELOPE_BYTES) }, kind: 'guest.send', id: 'q.1', link: 'dev_x', from: newGuestKeys(),
      toSign: fromB64u(owner.sign_public), toSeal: fromB64u(owner.seal_public), at: 1_797_600_000,
    })
    expect(seal).toThrow(EnvelopeError)
    expect(() => openEnvelope(Buffer.alloc(MAX_ENVELOPE_BYTES + 1, 32), keys('owner'), null)).toThrow('too_large')
  })

  it('a fresh round trip opens, with a first message carrying its key', () => {
    const guest = newGuestKeys()
    const owner = vectors.identities.owner
    const data = sealEnvelope({
      body: { req: 'r1', sign: guest.signPublic, name: 'Mei' }, kind: 'guest.join', id: 'j.r1', link: 'gi-inv', from: guest,
      toSign: fromB64u(owner.sign_public), toSeal: fromB64u(owner.seal_public), at: 1_797_600_000,
    })
    const opened = openEnvelope(data, keys('owner'), null, 1_797_600_000)
    expect(opened.body.name).toBe('Mei')
    expect(b64u(opened.senderSign)).toBe(guest.signPublic)
  })
})
