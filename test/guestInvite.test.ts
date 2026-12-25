import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inviteExpired, parseGuestInvite } from '../src/main/guestInvite'

const vectors = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'guest_vectors.json'), 'utf8')) as {
  invites: { url: string; pasted: string; fields: Record<string, unknown> }[]
}
const encode = (json: object) => 'conduit://guest#' + Buffer.from(JSON.stringify(json)).toString('base64url')

describe('guest invites', () => {
  const vector = vectors.invites[0]

  it('invite parses the vector url', () => {
    const invite = parseGuestInvite(vector.url)!
    expect(invite).not.toBeNull()
    for (const [name, value] of Object.entries(vector.fields)) {
      if (name === 'v') continue
      expect((invite as unknown as Record<string, unknown>)[name], name).toEqual(value)
    }
  })

  it('invite parses from pasted text', () => {
    expect(parseGuestInvite(vector.pasted)).toEqual(parseGuestInvite(vector.url))
    expect(parseGuestInvite('no invite here')).toBeNull()
  })

  it('the https link and the older conduit:// one read as the same invite', () => {
    const payload = vector.url.split('#').pop()!
    const old = parseGuestInvite('conduit://guest#' + payload)
    expect(old).not.toBeNull()
    expect(parseGuestInvite('https://hermesconduit.app/join#' + payload)).toEqual(old)
    expect(parseGuestInvite('Join my bots: HTTPS://hermesconduit.app/join#' + payload + ' (Eric)')).toEqual(old)
    expect(parseGuestInvite('https://example.com/join#' + payload)).toBeNull()
  })

  it('invite refuses other versions and bad fields', () => {
    const fields = vector.fields
    expect(parseGuestInvite(encode({ ...fields, v: 2 }))).toBeNull()
    expect(parseGuestInvite(encode({ ...fields, mailbox: 'http://rooms.milim.dev' }))).toBeNull()
    expect(parseGuestInvite(encode({ ...fields, inbox: 'x'.repeat(43) }))).toBeNull()
    expect(parseGuestInvite(encode({ ...fields, secret: 'short' }))).toBeNull()
    expect(parseGuestInvite(encode({ ...fields, token: 'has space' }))).toBeNull()
    expect(parseGuestInvite('conduit://guest#' + 'A'.repeat(5000))).toBeNull()
    expect(parseGuestInvite(encode({ ...fields, owner: '  ' }))?.owner).toBeNull()
  })

  it('leaves out bots it cannot use and still opens (phone issue 5195)', () => {
    const bots = [{ id: 'furina', name: 'Furina' }, { id: 'furina', name: 'Again' }, { id: '', name: 'Nobody' },
      { id: ' nahida', name: 'Padded' }, { id: 'mona', name: '  ' }, { id: 'zhongli' }, null, { id: 'zhongli', name: 'Zhongli' }]
    expect(parseGuestInvite(encode({ ...vector.fields, bots }))?.bots).toEqual([{ id: 'furina', name: 'Furina' }, { id: 'zhongli', name: 'Zhongli' }])
    expect(parseGuestInvite(encode({ ...vector.fields, bots: [{ id: '', name: 'Nobody' }] }))?.bots).toEqual([])
  })

  it('expiry', () => {
    const invite = parseGuestInvite(vector.url)!
    expect(inviteExpired(invite, invite.exp - 1)).toBe(false)
    expect(inviteExpired(invite, invite.exp)).toBe(true)
  })
})
