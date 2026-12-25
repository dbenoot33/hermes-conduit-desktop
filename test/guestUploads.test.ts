import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GuestUploads, UPLOAD_TTL_MS, type GuestUploading } from '../src/main/guestUploads'
import { GuestRequestError } from '../src/main/guestSession'
import { CHUNK_BYTES, MAX_FILE_BYTES } from '../src/shared/guestFiles'

const OWNER = 'ownerInbox0123456789abcdefghijklmnopqrstuvw'

class FakeOwner implements GuestUploading {
  held = new Map<string, Set<number>>()
  chunks: { upload: string; i: number; size: number }[] = []
  attaches = 0
  /** Chunks dropped on their way, once each. */
  drop = new Set<number>()
  refuse: string | null = null
  async uploadChunk(chunk: { upload: string; size: number; i: number; of: number; data: Buffer; sha256: string }) {
    this.chunks.push({ upload: chunk.upload, i: chunk.i, size: chunk.data.length })
    if (this.drop.delete(chunk.i)) return
    const held = this.held.get(chunk.upload) ?? new Set()
    held.add(chunk.i)
    this.held.set(chunk.upload, held)
    this.of = chunk.of
  }
  of = 1
  async attach(upload: string) {
    this.attaches += 1
    if (this.refuse) throw new GuestRequestError(this.refuse)
    // As the plugin answers an upload none of whose chunks came.
    if (!this.held.has(upload)) throw new GuestRequestError('no_upload')
    const held = this.held.get(upload)!
    const missing = Array.from({ length: this.of }, (_, i) => i).filter((i) => !held.has(i))
    return missing.length ? { stored: false as const, missing } : { stored: true as const, size: 0, name: 'x' }
  }
}

const bytes = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => i % 251))

describe('guest uploads', () => {
  it('stages, hashes and refuses past 16 MB', () => {
    const root = mkdtempSync(join(tmpdir(), 'gu-'))
    const uploads = new GuestUploads(root, OWNER)
    const staged = uploads.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    expect(staged.upload).toMatch(/^\d{8}-[0-9a-f]{32}$/)
    expect(staged.kind).toBe('image')
    expect(existsSync(join(root, OWNER, staged.upload, 'data'))).toBe(true)
    expect(() => uploads.stage('big.bin', Buffer.alloc(MAX_FILE_BYTES + 1), 'application/octet-stream')).toThrow(GuestRequestError)
  })

  it('sends every chunk then attaches', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    expect(await uploads.store(owner, [staged.upload])).toEqual([{ upload: staged.upload, name: 'menu.jpg' }])
    expect(owner.chunks.map((c) => c.i).sort()).toEqual([0, 1, 2])
    expect(owner.chunks.find((c) => c.i === 2)!.size).toBe(200_000 - 2 * CHUNK_BYTES)
    expect(owner.attaches).toBe(1)
  })

  it('resends only what attach says is missing', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    owner.drop.add(1)
    await uploads.store(owner, [staged.upload])
    expect(owner.chunks.map((c) => c.i)).toHaveLength(4)
    expect(owner.chunks.at(-1)!.i).toBe(1)
  })

  it('treats an attach that says not stored but nothing missing as stored', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    owner.attach = async () => ({ stored: false as const, missing: [] })
    expect(await uploads.store(owner, [staged.upload])).toEqual([{ upload: staged.upload, name: 'menu.jpg' }])
    expect(owner.chunks.map((c) => c.i).sort()).toEqual([0, 1, 2])
  })

  it('resumes from attach missing after a restart', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gu-'))
    const first = new GuestUploads(root, OWNER)
    const staged = first.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    owner.refuse = 'unreachable'
    await expect(first.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'unreachable' })
    // The owner kept chunks 0 and 2; a relaunch asks before sending anything.
    owner.refuse = null
    owner.held.set(staged.upload, new Set([0, 2]))
    owner.chunks = []
    const relaunched = new GuestUploads(root, OWNER)
    await relaunched.store(owner, [staged.upload])
    expect(owner.chunks.map((c) => c.i)).toEqual([1])
  })

  it('resumes after a quit partway through the first round', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gu-'))
    const first = new GuestUploads(root, OWNER)
    const staged = first.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    const send = owner.uploadChunk.bind(owner)
    owner.uploadChunk = async (chunk) => { if (chunk.i === 2) throw new GuestRequestError('unreachable'); return send(chunk) }
    await expect(first.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'unreachable' })
    expect([...owner.held.get(staged.upload)!].sort()).toEqual([0, 1])
    owner.uploadChunk = send
    owner.chunks = []
    const relaunched = new GuestUploads(root, OWNER)
    await relaunched.store(owner, [staged.upload])
    expect(owner.chunks.map((c) => c.i)).toEqual([2])
  })

  it('sends everything when the owner has none of a sent upload', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gu-'))
    const first = new GuestUploads(root, OWNER)
    const staged = first.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    const send = owner.uploadChunk.bind(owner)
    owner.uploadChunk = async () => { throw new GuestRequestError('unreachable') }
    await expect(first.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'unreachable' })
    owner.uploadChunk = send
    owner.chunks = []
    await new GuestUploads(root, OWNER).store(owner, [staged.upload])
    expect(owner.chunks.map((c) => c.i).sort()).toEqual([0, 1, 2])
  })

  it('fails an item with its refusal code', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(10), 'image/jpeg')
    const owner = new FakeOwner()
    owner.refuse = 'upload_budget'
    await expect(uploads.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'upload_budget' })
  })

  it('a staged copy that is gone locally says so, not that it is still on its way', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(10), 'image/jpeg')
    uploads.remove(staged.upload)
    await expect(uploads.store(new FakeOwner(), [staged.upload])).rejects.toMatchObject({ code: 'upload_missing' })
  })

  it('an upload that never completes is bad_upload', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(10), 'image/jpeg')
    const owner = new FakeOwner()
    owner.uploadChunk = async () => undefined
    await expect(uploads.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'bad_upload' })
  })

  it('reports progress across files and stops when cancelled', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const a = uploads.stage('a.jpg', bytes(200_000), 'image/jpeg')
    const b = uploads.stage('b.jpg', bytes(10), 'image/jpeg')
    const seen: [number, number, string][] = []
    await uploads.store(new FakeOwner(), [a.upload, b.upload], { onProgress: (done, total, name) => seen.push([done, total, name]) })
    expect(seen[0]).toEqual([0, 4, 'a.jpg'])
    expect(seen.at(-1)).toEqual([4, 4, 'b.jpg'])
    const big = uploads.stage('big.bin', bytes(1_000_000), 'application/octet-stream')
    const owner = new FakeOwner()
    let cancelled = false
    const result = await uploads.store(owner, [big.upload], {
      cancelled: () => cancelled,
      onProgress: (done) => { if (done >= 1) cancelled = true },
    }).then(() => 'ok', (error: GuestRequestError) => error.code)
    expect(result).toBe('cancelled')
    expect(owner.chunks.length).toBeLessThan(11)
  })

  it('a marked-sent upload the owner has none of does not count as stored', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const staged = uploads.stage('menu.jpg', bytes(200_000), 'image/jpeg')
    const owner = new FakeOwner()
    const send = owner.uploadChunk.bind(owner)
    owner.uploadChunk = async () => { throw new GuestRequestError('unreachable') }
    await expect(uploads.store(owner, [staged.upload])).rejects.toMatchObject({ code: 'unreachable' })
    owner.uploadChunk = send
    owner.chunks = []
    const seen: [number, number][] = []
    await uploads.store(owner, [staged.upload], { onProgress: (done, total) => seen.push([done, total]) })
    expect(seen[0]).toEqual([0, 3])
    expect(seen[1]?.[0]).toBe(1)
  })

  it('a cancel while the last chunk is in flight cancels before attach and send', async () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    const one = uploads.stage('one.txt', bytes(10), 'text/plain')
    const owner = new FakeOwner()
    const send = owner.uploadChunk.bind(owner)
    let cancelled = false
    owner.uploadChunk = async (chunk) => { await send(chunk); cancelled = true }
    await expect(uploads.store(owner, [one.upload], { cancelled: () => cancelled })).rejects.toMatchObject({ code: 'cancelled' })
    expect(owner.attaches).toBe(0)
  })

  it('sweeps folders older than a day and wipes an owner', () => {
    const root = mkdtempSync(join(tmpdir(), 'gu-'))
    let now = Date.now()
    const uploads = new GuestUploads(root, OWNER, () => now)
    const old = uploads.stage('old.txt', bytes(3), 'text/plain')
    const fresh = uploads.stage('new.txt', bytes(3), 'text/plain')
    const past = (now - UPLOAD_TTL_MS - 1000) / 1000
    utimesSync(join(root, OWNER, old.upload), past, past)
    uploads.sweep()
    expect(readdirSync(join(root, OWNER))).toEqual([fresh.upload])
    uploads.wipe()
    expect(existsSync(join(root, OWNER))).toBe(false)
    now += 1
  })

  it('names are made safe for the owner', () => {
    const uploads = new GuestUploads(mkdtempSync(join(tmpdir(), 'gu-')), OWNER)
    expect(uploads.stage('../evil\u202e.txt', bytes(1), 'text/plain').name).toBe('.._evil_.txt')
    expect(createHash('sha256').update(bytes(1)).digest('hex')).toHaveLength(64)
  })
})
