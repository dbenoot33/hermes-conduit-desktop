import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { GuestDownloads, type GuestFetching } from '../src/main/guestDownloads'
import { GuestRequestError, type FileHead } from '../src/main/guestSession'
import { CHUNK_BYTES, FILE_WINDOW, MAX_FILE_BYTES, type GuestFileRow } from '../src/shared/guestFiles'

const OWNER = 'ownerInbox0123456789abcdefghijklmnopqrstuvw'
const OFFER = 'f.0a1b2c3d4e5f60710a1b2c3d4e5f6071'

class FakeFiles implements GuestFetching {
  windows: number[] = []
  /** Chunks left out of the first window that would carry them. */
  skip = new Set<number>()
  error: string | null = null
  digest: string
  constructor(public bytes: Buffer) {
    this.digest = createHash('sha256').update(bytes).digest('hex')
  }
  get of() { return Math.max(1, Math.ceil(this.bytes.length / CHUNK_BYTES)) }
  async fileWindow(offer: string, from: number) {
    this.windows.push(from)
    if (this.error) throw new GuestRequestError(this.error)
    const head: FileHead = { file: offer, name: 'x', size: this.bytes.length, mime: 'image/png', sha256: this.digest, of: this.of, from }
    const chunks = new Map<number, Buffer>()
    for (let i = from; i < Math.min(this.of, from + FILE_WINDOW); i += 1) {
      if (this.skip.delete(i)) continue
      chunks.set(i, this.bytes.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES))
    }
    return { head, chunks }
  }
}

const file = (name = 'chart.png', over: Partial<GuestFileRow> = {}): GuestFileRow => ({ file: OFFER, name, size: 0, mime: 'image/png', kind: 'image', ...over })
const bytes = (n: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * 7) % 256))

// A bot's picture is kept at avatars/<sha256(bot)>/<sha256(revision)>: two digests, so no two ids or
// revisions share a name.
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const avatarFolder = (root: string, bot: string) => join(root, OWNER, 'avatars', digest(bot))
const avatarFile = (root: string, bot: string, revision: string) => join(avatarFolder(root, bot), digest(revision))

describe('guest downloads', () => {
  it('joins three windows and checks the digest', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const data = bytes(40 * CHUNK_BYTES - 5)
    const owner = new FakeFiles(data)
    const outcome = await downloads.fetch(owner, file())
    expect(outcome.kind).toBe('ready')
    expect(owner.windows).toEqual([0, 16, 32])
    expect(readFileSync((outcome as { path: string }).path).equals(data)).toBe(true)
    expect(downloads.kept(file())).toBe((outcome as { path: string }).path)
  })

  it('keeps nothing when the digest differs', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(1000))
    owner.digest = '0'.repeat(64)
    expect((await downloads.fetch(owner, file())).kind).toBe('failed')
    expect(existsSync(join(root, OWNER)) ? readdirSync(join(root, OWNER), { recursive: true }) : []).toEqual([])
    owner.digest = createHash('sha256').update(owner.bytes).digest('hex')
    expect((await downloads.fetch(owner, file())).kind).toBe('ready')
    expect(owner.windows).toEqual([0, 0])
  })

  it('says no longer available for gone and not_yours', async () => {
    const downloads = new GuestDownloads(mkdtempSync(join(tmpdir(), 'gd-')), OWNER)
    for (const code of ['gone', 'not_yours']) {
      const owner = new FakeFiles(bytes(10))
      owner.error = code
      expect((await downloads.fetch(owner, file())).kind).toBe('unavailable')
    }
    const owner = new FakeFiles(bytes(10))
    owner.error = 'unreachable'
    expect((await downloads.fetch(owner, file())).kind).toBe('failed')
  })

  it('asks from the first gap', async () => {
    const downloads = new GuestDownloads(mkdtempSync(join(tmpdir(), 'gd-')), OWNER)
    const owner = new FakeFiles(bytes(20 * CHUNK_BYTES))
    owner.skip.add(7)
    expect((await downloads.fetch(owner, file())).kind).toBe('ready')
    expect(owner.windows).toEqual([0, 7])
  })

  it('two fetches of one offer make one chain', async () => {
    const downloads = new GuestDownloads(mkdtempSync(join(tmpdir(), 'gd-')), OWNER)
    const owner = new FakeFiles(bytes(100))
    const [a, b] = await Promise.all([downloads.fetch(owner, file()), downloads.fetch(owner, file())])
    expect(a).toEqual(b)
    expect(owner.windows).toEqual([0])
  })

  it('guest file paths never leave the owner folder', () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    expect(downloads.pathFor('f.' + 'z'.repeat(32), 'a.png')).toBeNull()
    expect(downloads.pathFor('../' + OFFER, 'a.png')).toBeNull()
    const odd = downloads.pathFor(OFFER, '../../etc/passwd')!
    expect(odd.startsWith(join(root, OWNER, OFFER))).toBe(true)
    expect(downloads.pathFor(OFFER, '..')!.startsWith(join(root, OWNER, OFFER))).toBe(true)
  })

  it('a bot picture is fetched once per revision and a new one replaces it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(50))
    const first = await downloads.fetchAvatar(owner, 'furina', { file: OFFER, revision: 'png:1:50' })
    await downloads.fetchAvatar(owner, 'furina', { file: OFFER, revision: 'png:1:50' })
    expect(owner.windows).toHaveLength(1)
    const second = await downloads.fetchAvatar(owner, 'furina', { file: OFFER, revision: 'png:2:50' })
    expect(first.kind).toBe('ready')
    expect(second.kind).toBe('ready')
    expect(readdirSync(join(root, OWNER, 'avatars'))).toHaveLength(1)
  })

  it("a bot's picture cleanup leaves another bot's picture alone when one name prefixes the other", async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(50))
    await downloads.fetchAvatar(owner, 'work', { file: OFFER, revision: 'png:1:50' })
    await downloads.fetchAvatar(owner, 'work-2', { file: OFFER, revision: 'png:1:50' })
    const before = [avatarFile(root, 'work', 'png:1:50'), avatarFile(root, 'work-2', 'png:1:50')]
    expect(before.every((path) => existsSync(path))).toBe(true)
    await downloads.fetchAvatar(owner, 'work', { file: OFFER, revision: 'png:2:50' })
    expect(readdirSync(avatarFolder(root, 'work'))).toEqual([digest('png:2:50')])
    expect(readdirSync(avatarFolder(root, 'work-2'))).toEqual([digest('png:1:50')])
  })

  it('bots whose ids sanitize alike or differ only in case each keep their own picture', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(50))
    // `work_1` and `work*1` both sanitize to `work_1`; `Work_1` is its own id only where names keep case.
    const bots = ['work_1', 'work*1', 'Work_1']
    for (const bot of bots) await downloads.fetchAvatar(owner, bot, { file: OFFER, revision: 'png:1:50' })
    expect(readdirSync(join(root, OWNER, 'avatars'))).toHaveLength(3)
    await downloads.fetchAvatar(owner, 'work_1', { file: OFFER, revision: 'png:2:50' })
    for (const bot of bots) {
      expect(readdirSync(avatarFolder(root, bot))).toEqual([digest(bot === 'work_1' ? 'png:2:50' : 'png:1:50')])
    }
  })

  it('revisions that sanitize alike or differ only in case are pictures of their own', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(50))
    for (const revision of ['png:1:50', 'png_1_50', 'PNG:1:50']) {
      expect((await downloads.fetchAvatar(owner, 'furina', { file: OFFER, revision })).kind).toBe('ready')
    }
    // None answered from another revision's kept file; the last revision's picture is the one kept.
    expect(owner.windows).toHaveLength(3)
    expect(readdirSync(avatarFolder(root, 'furina'))).toEqual([digest('PNG:1:50')])
  })

  it('wipe removes the owner folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    await downloads.fetch(new FakeFiles(bytes(10)), file())
    downloads.wipe()
    expect(existsSync(join(root, OWNER))).toBe(false)
  })

  it("an owner's head past 16 MB, or with a chunk count that doesn't fit, keeps nothing", async () => {
    for (const change of [{ size: MAX_FILE_BYTES + 1 }, { of: 5 }]) {
      const root = mkdtempSync(join(tmpdir(), 'gd-'))
      const owner = new FakeFiles(bytes(10))
      const window = owner.fileWindow.bind(owner)
      owner.fileWindow = async (offer: string, from: number) => {
        const got = await window(offer, from)
        return { ...got, head: { ...got.head, ...change } }
      }
      expect((await new GuestDownloads(root, OWNER).fetch(owner, file())).kind).toBe('failed')
      expect(existsSync(join(root, OWNER))).toBe(false)
      // Refused at the first head: no further window is asked for.
      expect(owner.windows).toHaveLength(1)
    }
  })

  it('a download still running at a wipe writes nothing back', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gd-'))
    const downloads = new GuestDownloads(root, OWNER)
    const owner = new FakeFiles(bytes(10))
    let release = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const window = owner.fileWindow.bind(owner)
    owner.fileWindow = async (offer: string, from: number) => { await gate; return window(offer, from) }
    const fetching = downloads.fetch(owner, file())
    downloads.wipe()
    release()
    expect((await fetching).kind).toBe('unavailable')
    expect(existsSync(join(root, OWNER))).toBe(false)
  })
})

describe("a bot's file is never run", () => {
  it('no guest handler opens a file with the system', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf8')
    const guestHandlers = source.split('ipcMain.handle(IPC.guest').slice(1).map((h) => h.split('ipcMain.handle(')[0])
    expect(guestHandlers.length).toBeGreaterThan(5)
    for (const handler of guestHandlers) expect(handler).not.toMatch(/shell\.open(Path|External)/)
  })
})
