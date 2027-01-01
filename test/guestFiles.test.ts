import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { deviceZone } from '../src/shared/guestReminders'
import { GuestAccessStore, memoryVault, type GuestAccess } from '../src/main/guestAccess'
import { GuestSession } from '../src/main/guestSession'
import type { OpenedEnvelope } from '../src/main/roomEnvelope'
import { GuestTranscript } from '../src/shared/guestTranscript'
import { CHUNK_BYTES, chunkCount, isFileName, newUploadId, safeName } from '../src/shared/guestFiles'
import { FakeOwnerMailbox, OWNER, TestClock, vectorKeys } from './guestFakes'

interface Envelope { kind: string; id: string; body: Record<string, unknown> }
const vectors = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'guest_vectors.json'), 'utf8')) as { envelopes: Envelope[] }
const vector = (kind: string, id?: string) => vectors.envelopes.find((e) => e.kind === kind && (!id || e.id === id))!.body
const withoutReq = (body: Record<string, unknown>) => {
  const { req: _req, ...rest } = body
  return rest
}

function access(over: Partial<GuestAccess> = {}): GuestAccess {
  return {
    ownerInbox: OWNER.inbox, ownerName: 'Eric', mailbox: 'https://rooms.milim.dev', ownerSign: OWNER.sign_public, ownerSeal: OWNER.seal_public,
    keys: vectorKeys('guest'), deviceId: 'dev_mei_mac', laneToken: 'lane-token-0123456789', pendingJoin: null,
    sendToken: 'send-token-abcdefghijklmnop', guestId: 'g_mei', guestName: 'Mei', bots: [{ id: 'furina', name: 'Furina' }], cursor: 0,
    openTurns: [], ...over,
  }
}

type Respond = (o: OpenedEnvelope) => [string, Record<string, unknown>][]
function fixture(respond: Respond = () => [], over: Partial<GuestAccess> = {}) {
  const clock = new TestClock()
  const a = access(over)
  const store = new GuestAccessStore(memoryVault())
  store.save(a)
  const mailbox = new FakeOwnerMailbox(clock, a.keys)
  mailbox.respond = respond
  const session = new GuestSession(a, store, mailbox, { now: () => clock.now(), requestWait: 0.2 })
  return { store, mailbox, session }
}
const ok = (o: OpenedEnvelope, data: Record<string, unknown>): [string, Record<string, unknown>][] => [['guest.reply', { req: o.body.req, ok: true, data }]]

describe('guest files on the wire', () => {
  it('an upload chunk is the vector body', async () => {
    const { session, mailbox } = fixture()
    const v = vector('guest.upload')
    await session.uploadChunk({ upload: v.upload as string, name: v.name as string, size: v.size as number, sha256: v.sha256 as string,
      i: 0, of: 1, data: Buffer.from(v.data as string, 'base64') })
    expect(mailbox.sent[0].opened!.kind).toBe('guest.upload')
    expect(withoutReq(mailbox.sent[0].opened!.body)).toEqual(withoutReq(v))
  })

  it("a chunk the owner refused refuses its upload's attach with the code", async () => {
    const upload = '20261219-0123456789abcdef0123456789abcdef'
    const { session } = fixture((o) => {
      if (o.kind === 'guest.upload') return [['guest.reply', { req: o.body.req, ok: false, code: 'upload_budget' }]]
      if (o.kind === 'guest.attach') return ok(o, { missing: [0] })
      return []
    })
    session.start()
    try {
      await session.uploadChunk({ upload, name: 'a.jpg', size: 1, sha256: '0'.repeat(64), i: 0, of: 1, data: Buffer.from('a') })
      await new Promise((r) => setTimeout(r, 30))
      await expect(session.attach(upload)).rejects.toMatchObject({ code: 'upload_budget' })
    } finally { session.stop() }
  })

  it('an attach is the vector body and reads missing', async () => {
    const answer = vectors.envelopes.find((e) => e.id === 'v.req_0000000c')!.body.data as Record<string, unknown>
    const { session, mailbox } = fixture((o) => o.kind === 'guest.attach' ? ok(o, answer) : [])
    session.start()
    try {
      const v = vector('guest.attach')
      expect(await session.attach(v.upload as string)).toEqual({ stored: false, missing: [1, 2] })
      expect(withoutReq(mailbox.sent[0].opened!.body)).toEqual(withoutReq(v))
    } finally { session.stop() }
  })

  it('a file request is the vector body and its two chunks join to the digest', async () => {
    const head = vectors.envelopes.find((e) => e.id === 'v.req_0000000e')!.body.data as Record<string, unknown>
    const chunks = vectors.envelopes.filter((e) => e.kind === 'guest.chunk').map((e) => e.body)
    const { session, mailbox } = fixture((o) => o.kind === 'guest.file'
      ? [...ok(o, head), ...chunks.map((c): [string, Record<string, unknown>] => ['guest.chunk', { ...c, req: o.body.req }])]
      : [])
    session.start()
    try {
      const v = vector('guest.file')
      const window = await session.fileWindow(v.file as string, 0)
      expect(withoutReq(mailbox.sent[0].opened!.body)).toEqual(withoutReq(v))
      expect(window.head).toMatchObject({ name: 'chart.png', of: 2, from: 0 })
      const bytes = Buffer.concat([window.chunks.get(0)!, window.chunks.get(1)!])
      expect(bytes.length).toBe(head.size)
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(head.sha256)
    } finally { session.stop() }
  })

  it('a window waits out a missing chunk and returns what came', async () => {
    const head = { file: 'f.0a1b2c3d4e5f60710a1b2c3d4e5f6071', name: 'x.bin', size: 3 * CHUNK_BYTES, mime: 'application/octet-stream', sha256: '0'.repeat(64), of: 3, from: 0 }
    const { session } = fixture((o) => o.kind === 'guest.file'
      ? [...ok(o, head), ['guest.chunk', { req: o.body.req, i: 0, data: 'AA==' }], ['guest.chunk', { req: o.body.req, i: 2, data: 'AA==' }]]
      : [])
    session.start()
    try {
      const window = await session.fileWindow(head.file, 0)
      expect([...window.chunks.keys()].sort()).toEqual([0, 2])
    } finally { session.stop() }
  })

  it('a send with a file and a voice message is the vector body', async () => {
    const v = vector('guest.send', 'r.req_0000000d')
    const { session, mailbox } = fixture((o) => o.kind === 'guest.send' ? [['guest.reply', { req: o.body.req, ok: true, data: { turn: o.body.turn, chat: o.body.chat } }]] : [])
    session.start()
    try {
      await session.send(v.chat as string, null, '', null, v.files as never, v.voice as never)
      const body = withoutReq(mailbox.sent[0].opened!.body)
      const { turn: _turn, zone, rings, ...rest } = body
      expect(zone).toBe(deviceZone())
      expect(rings).toBe(true)
      const { turn: _vturn, ...expected } = withoutReq(v)
      expect(rest).toEqual(expected)
    } finally { session.stop() }
  })

  it('a send with no words and nothing attached goes nowhere', async () => {
    const { session, mailbox } = fixture()
    await expect(session.send('c_1', null, '')).rejects.toMatchObject({ code: 'too_large' })
    expect(mailbox.sent).toHaveLength(0)
  })

  it("a resent turn names the same uploads", async () => {
    const files = [{ upload: '20261219-0123456789abcdef0123456789abcdef', name: 'menu.jpg' }]
    let sends = 0
    const { session, mailbox } = fixture((o) => {
      if (o.kind !== 'guest.send') return []
      sends += 1
      return sends === 1 ? [] : [['guest.reply', { req: o.body.req, ok: true, data: { turn: o.body.turn, chat: 'c_1' } }]]
    })
    session.start()
    try {
      await session.send('c_1', null, 'Look', null, files)
      const sent = mailbox.sent.filter((s) => s.opened?.kind === 'guest.send')
      expect(sent.length).toBeGreaterThanOrEqual(2)
      for (const s of sent) expect(s.opened!.body.files).toEqual(files)
      expect(session.access.openTurns[0].files).toEqual(files)
    } finally { session.stop() }
  })

  it('a done carries its files and cards from its last part only', () => {
    const done = vector('guest.done', 'g.turn_0000000c.0')
    const t = new GuestTranscript('turn_0000000c')
    expect(t.place('guest.done', done)).toBe(true)
    const snap = t.snapshot()
    expect(snap.files).toEqual([{ file: 'f.0a1b2c3d4e5f60710a1b2c3d4e5f6071', name: 'chart.png', size: 98314, mime: 'image/png', kind: 'image' }])
    expect(snap.cards?.cards).toHaveLength(1)
    expect(snap.cards?.markdown).toBe('**Steps:** 9,000')

    const split = new GuestTranscript('t2')
    split.place('guest.done', { turn: 't2', n: 1, part: 1, parts: 2, text: 'b', usage: {}, files: done.files })
    split.place('guest.done', { turn: 't2', n: 0, part: 0, parts: 2, text: 'a', usage: {}, files: [{ file: 'f.' + 'a'.repeat(32), name: 'no.png', size: 1, mime: 'image/png', kind: 'image' }] })
    expect(split.snapshot().text).toBe('ab')
    expect(split.snapshot().files.map((f) => f.name)).toEqual(['chart.png'])
  })

  it('a page message carries files, cards and missing pictures', async () => {
    const { session } = fixture((o) => o.kind === 'guest.page' ? ok(o, {
      messages: [{ id: 1, role: 'assistant', text: 'Here', at: 1, files: vector('guest.done', 'g.turn_0000000c.0').files,
        cards: { cards: [{ kind: 'stat' }], next: ['More'] }, missing_pictures: 2 }],
      more: false,
    }) : [])
    session.start()
    try {
      const page = await session.page('c_1')
      expect(page.messages[0].files).toHaveLength(1)
      expect(page.messages[0].cards).toEqual({ cards: [{ kind: 'stat' }], next: ['More'] })
      expect(page.messages[0].missingPictures).toBe(2)
    } finally { session.stop() }
  })

  it('bots carry their picture offer and the owner features', async () => {
    const bots = vectors.envelopes.find((e) => e.id === 'r.req_00000002' && e.kind === 'guest.reply')!.body.data as Record<string, unknown>
    const { session } = fixture((o) => o.kind === 'guest.bots' ? ok(o, { ...bots, features: ['files', 'push'] }) : [])
    session.start()
    try {
      expect(await session.refreshBots()).toBe(true)
      expect(session.access.bots[0].avatar).toEqual({ file: 'f.1b2c3d4e5f6071821b2c3d4e5f607182', revision: 'png:1766145600000000000:2048' })
      expect(session.access.features).toEqual(['files', 'push'])
    } finally { session.stop() }
  })

  it('a stage 2 record still loads', () => {
    const store = new GuestAccessStore(memoryVault())
    const a = access({ openTurns: [{ turn: 't_old', chat: 'c_1', bot: 'furina', text: 'Hi', lastContiguous: -1, sentAt: 1, retryOf: null }] })
    store.save(a)
    const loaded = store.access(OWNER.inbox)!
    expect(loaded.features).toBeUndefined()
    const session = new GuestSession(loaded, store, new FakeOwnerMailbox(new TestClock(), a.keys))
    expect(session.turnRows()[0].files).toEqual([])
  })

  it('upload ids, chunk counts and names', () => {
    expect(newUploadId(new Date(Date.UTC(2026, 11, 19, 23, 59)), '0123456789abcdef0123456789abcdef')).toBe('20261219-0123456789abcdef0123456789abcdef')
    expect(chunkCount(0)).toBe(1)
    expect(chunkCount(CHUNK_BYTES)).toBe(1)
    expect(chunkCount(CHUNK_BYTES + 1)).toBe(2)
    expect(safeName('a/b\u202ec.png')).toBe('a_b_c.png')
    expect(safeName('..')).toBe('file')
  })

  it('cleans what the owner refuses, as room_files_link._name_ok', () => {
    expect(safeName("Eric's: plan?.pdf")).toBe('Eric_s_ plan_.pdf')
    for (const bad of ['a*b', 'a"b', 'a`b', 'a<b>', 'a|b', 'a\u200bb', 'a\u2028b', 'C:x']) {
      expect(isFileName(bad)).toBe(false)
      expect(isFileName(safeName(bad))).toBe(true)
    }
    // 100 CJK characters are 300 UTF-8 bytes: cut to 255, keeping the extension.
    const long = safeName('\u6587'.repeat(100) + '.pdf')
    expect(Buffer.byteLength(long, 'utf8')).toBeLessThanOrEqual(255)
    expect(long.endsWith('.pdf')).toBe(true)
    expect(isFileName(long)).toBe(true)
    expect(isFileName('\u6587'.repeat(100))).toBe(false)
    // An owner's megabyte name is cut in one pass, not one code point at a time.
    const huge = safeName('a'.repeat(1_000_000) + '.png')
    expect(Buffer.byteLength(huge, 'utf8')).toBe(255)
    expect(huge.endsWith('.png')).toBe(true)
  })
})
