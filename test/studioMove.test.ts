import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { STUDIO_MOVE_FILE_PATH, STUDIO_MOVE_UPLOAD_PATH } from '../src/main/connection'
import { bringHere, filmFiles, freeFolder, insideFilm, moveRecords, movedState, sendToHost, settleMove, takeArrivals, writeWhole, type MoveLink } from '../src/main/studio/move'

// a disk that refuses the part files of the records named here, as a full or read-only one would
const refused = vi.hoisted(() => ({ parts: null as RegExp | null, renames: null as RegExp | null }))
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    writeFileSync: ((file: Parameters<typeof fs.writeFileSync>[0], ...rest: unknown[]) => {
      if (refused.parts?.test(String(file))) throw Object.assign(new Error('EIO: i/o error, write'), { code: 'EIO' })
      return (fs.writeFileSync as (...a: unknown[]) => void)(file, ...rest)
    }) as typeof fs.writeFileSync,
    renameSync: ((from: Parameters<typeof fs.renameSync>[0], to: Parameters<typeof fs.renameSync>[1]) => {
      if (refused.renames?.test(String(from))) throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
      return fs.renameSync(from, to)
    }) as typeof fs.renameSync
  }
})
const parts = (dir: string) => readdirSync(dir).filter(n => n.endsWith('.conduit-part'))

const BASE = '/api/plugins/conduit_push'
const tmp = () => mkdtempSync(join(tmpdir(), 'studio-move-'))
const sha = (s: string) => createHash('sha256').update(s).digest('hex')

function film(): string {
  const f = tmp()
  mkdirSync(join(f, '.conduit-studio', 'cuts'), { recursive: true })
  mkdirSync(join(f, '.conduit-studio', 'proxies'), { recursive: true })
  mkdirSync(join(f, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(f, '.conduit-studio', 'state.json'), JSON.stringify({ id: 'a1b2c3d4e5', cuts: { working: { file: join(f, '.conduit-studio', 'cuts', 'w.mp4') } }, agents: { a: { kind: 'hermes', host: 'https://10.1.10.52:9119' } } }))
  writeFileSync(join(f, '.conduit-studio', 'cuts', 'w.mp4'), 'cut')
  writeFileSync(join(f, '.conduit-studio', 'proxies', 'w.mp4'), 'small')
  writeFileSync(join(f, '.conduit-studio', 'mirror.json'), '{}')
  writeFileSync(join(f, 'clip.mov'), 'clip')
  writeFileSync(join(f, 'node_modules', 'x', 'i.js'), '')
  return f
}

describe('moving a film', () => {
  it('takes its folder without tools’ files, the phone’s small copies or where its copy for the phone went', () => {
    expect(filmFiles(film()).map(f => f.path).sort()).toEqual(['.conduit-studio/cuts/w.mp4', '.conduit-studio/state.json', 'clip.mov'])
  })

  it('never carries a record’s part file a crash left between its write and its rename', () => {
    const f = film()
    // the rename refused, as a crash just after the write would leave it
    refused.renames = /state\.json\.[0-9a-f]{6}\.conduit-part$/
    try {
      expect(() => writeWhole(join(f, '.conduit-studio', 'state.json'), '{}')).toThrow()
    } finally {
      refused.renames = null
    }
    // the catch took it; one a crash left stays, under the same name, and the film's files skip it
    writeFileSync(join(f, '.conduit-studio', 'state.json.abc123.conduit-part'), '{}')
    expect(filmFiles(f).map(x => x.path).sort()).toEqual(['.conduit-studio/cuts/w.mp4', '.conduit-studio/state.json', 'clip.mov'])
  })

  it.skipIf(process.platform === 'win32')('never follows a link out of the film, nor round in a loop', () => {
    const f = film()
    const outside = tmp()
    writeFileSync(join(outside, 'secret.txt'), 'x')
    symlinkSync(join(outside, 'secret.txt'), join(f, 'linked.txt'))
    symlinkSync(f, join(f, 'loop'))
    expect(filmFiles(f).map(x => x.path).sort()).toEqual(['.conduit-studio/cuts/w.mp4', '.conduit-studio/state.json', 'clip.mov'])
  })

  it('fits its record to the new place: the folder’s paths, with that system’s separators, and the Hermes its bots are on', () => {
    const from = 'C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime'
    const text = JSON.stringify({ cuts: { working: { file: 'C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime\\.conduit-studio\\cuts\\w.mp4' } }, other: 'c:/users/micro/videos/conduit studio/anime/clip.mov', near: 'C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime 2\\x.mp4', words: 'Anime', agents: { a: { kind: 'hermes', host: 'https://pc' }, b: { kind: 'codex' } } })
    const s = JSON.parse(movedState(text, from, '/root/.hermes/studio/films/Anime', 'hermes-host'))
    expect(s.cuts.working.file).toBe('/root/.hermes/studio/films/Anime/.conduit-studio/cuts/w.mp4')
    expect(s.other).toBe('/root/.hermes/studio/films/Anime/clip.mov')
    // a folder that only starts with the same name isn't this one
    expect(s.near).toBe('C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime 2\\x.mp4')
    expect(s.words).toBe('Anime')
    expect(s.agents).toEqual({ a: { kind: 'hermes', host: 'hermes-host' }, b: { kind: 'codex' } })
    const back = JSON.parse(movedState(JSON.stringify(s), '/root/.hermes/studio/films/Anime', 'C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime 3', 'https://10.1.10.52:9119'))
    expect(back.cuts.working.file).toBe('C:\\Users\\Micro\\Videos\\Conduit Studio\\Anime 3\\.conduit-studio\\cuts\\w.mp4')
    expect(back.agents.a.host).toBe('https://10.1.10.52:9119')
  })

  it('fits the plan too when it names a path in the old folder, and leaves it as written otherwise', () => {
    const data = join(tmp(), '.conduit-studio')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'state.json'), '{}')
    const plan = '{"scenes":[{"id":"s1","file":"C:\\\\PC\\\\Anime\\\\shelf\\\\a.mp4"},{"id":"s2","file":"shelf/b.mp4"}],"music":null}'
    writeFileSync(join(data, 'cut.json'), plan)
    moveRecords(data, 'C:\\PC\\Anime', '/srv/films/Anime')
    const moved = JSON.parse(readFileSync(join(data, 'cut.json'), 'utf8'))
    expect(moved.scenes.map((s: { file: string }) => s.file)).toEqual(['/srv/films/Anime/shelf/a.mp4', 'shelf/b.mp4'])
    // a plan with nothing of the old folder keeps its bytes, so its version is the same after the move
    const relative = '{"scenes":[{"id":"s2","file":"shelf/b.mp4"}]}'
    writeFileSync(join(data, 'cut.json'), relative)
    moveRecords(data, 'C:\\PC\\Anime', '/srv/films/Anime')
    expect(readFileSync(join(data, 'cut.json'), 'utf8')).toBe(relative)
    // one that can't be read stays for the film to fix
    writeFileSync(join(data, 'cut.json'), '{"scenes')
    expect(() => moveRecords(data, 'C:\\PC\\Anime', '/srv/films/Anime')).not.toThrow()
    expect(readFileSync(join(data, 'cut.json'), 'utf8')).toBe('{"scenes')
  })

  it('opens a film that arrived whole on the host among the engine’s films, its record fit for there', () => {
    const root = tmp()
    const moves = join(root, 'engine', 'moves')
    const staging = join(moves, '0123456789abcdef0123', 'staging')
    mkdirSync(join(staging, '.conduit-studio'), { recursive: true })
    writeFileSync(join(staging, '.conduit-studio', 'state.json'), JSON.stringify({ file: 'C:\\PC\\Anime\\.conduit-studio\\cuts\\w.mp4', agents: { a: { kind: 'hermes', host: 'https://pc' } } }))
    writeFileSync(join(moves, '0123456789abcdef0123', 'manifest.json'), JSON.stringify({ film: 'a1b2c3d4e5', folder: 'Anime' }))
    // not until the plugin says every file is there
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    writeFileSync(join(moves, '0123456789abcdef0123', 'ready.json'), JSON.stringify({ from: 'C:\\PC\\Anime' }))
    mkdirSync(join(root, 'films', 'Anime'), { recursive: true })
    const [a] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    expect(a.folder).toBe(join(root, 'films', 'Anime 2'))
    const s = JSON.parse(readFileSync(join(a.folder, '.conduit-studio', 'state.json'), 'utf8'))
    expect(s.file).toBe(`${join(root, 'films', 'Anime 2')}/.conduit-studio/cuts/w.mp4`)
    expect(s.agents.a.host).toBe('hermes-host')
    settleMove(moves, a.move, { film: 'a1b2c3d4e5' })
    expect(JSON.parse(readFileSync(join(moves, a.move, 'adopted.json'), 'utf8'))).toEqual({ film: 'a1b2c3d4e5' })
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(freeFolder(join(root, 'films'), 'A/B:C')).toBe(join(root, 'films', 'A-B-C'))
    // the same film sent again: the first stays the only one, and the sender hears why, keeping its own copy
    const again = join(moves, 'fedcba9876543210fedc')
    mkdirSync(join(again, 'staging'), { recursive: true })
    writeFileSync(join(again, 'manifest.json'), JSON.stringify({ film: 'a1b2c3d4e5', folder: 'Anime' }))
    writeFileSync(join(again, 'ready.json'), JSON.stringify({ from: 'C:\\PC\\Anime' }))
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host', id => id === 'a1b2c3d4e5')).toEqual([])
    expect(existsSync(join(again, 'adopted.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(again, 'failed.json'), 'utf8')).why).toMatch(/has this film already/)
    expect(existsSync(join(root, 'films', 'Anime 3'))).toBe(false)
    // two sends ready in the same pass, the engine down for the first: one film
    const two = tmp()
    for (const m of ['aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbb']) {
      mkdirSync(join(two, m, 'staging'), { recursive: true })
      writeFileSync(join(two, m, 'manifest.json'), JSON.stringify({ film: 'f6e5d4c3b2', folder: 'Duel' }))
      writeFileSync(join(two, m, 'ready.json'), JSON.stringify({ from: '/pc/Duel' }))
    }
    expect(takeArrivals(two, join(root, 'films'), 'hermes-host')).toHaveLength(1)
    expect(['aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbb'].filter(m => existsSync(join(two, m, 'adopted.json')))).toHaveLength(0)
    expect(['aaaaaaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbbbbbb'].filter(m => existsSync(join(two, m, 'failed.json')))).toHaveLength(1)
    // a record that can't be read fails the move and leaves nothing among the films
    const bad = tmp()
    mkdirSync(join(bad, 'cccccccccccccccccccc', 'staging', '.conduit-studio'), { recursive: true })
    writeFileSync(join(bad, 'cccccccccccccccccccc', 'staging', '.conduit-studio', 'state.json'), '{"cut')
    writeFileSync(join(bad, 'cccccccccccccccccccc', 'manifest.json'), JSON.stringify({ film: 'c1c2c3c4c5', folder: 'Broken' }))
    writeFileSync(join(bad, 'cccccccccccccccccccc', 'ready.json'), JSON.stringify({ from: '/pc/Broken' }))
    expect(takeArrivals(bad, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(existsSync(join(bad, 'cccccccccccccccccccc', 'failed.json'))).toBe(true)
    expect(existsSync(join(root, 'films', 'Broken'))).toBe(false)
  })

  it('reads and writes only inside the film, whatever the other side names', async () => {
    expect(['cuts/a.mp4', '.conduit-studio/state.json'].every(insideFilm)).toBe(true)
    expect(['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', '', 'a//b', './a'].some(insideFilm)).toBe(false)
    const folder = film()
    const link: MoveLink = {
      http: async <T,>(_m: string, path: string) =>
        (path === `${BASE}/studio/moves` ? { move: '0123456789abcdef0123', need: ['../../secret'], need_bytes: 1, reused_bytes: 0, free_bytes: 10 ** 10, fits: true } : { ok: true }) as T,
      studioFile: async () => new Response(''),
      upload: async () => {
        throw new Error('nothing is sent')
      }
    }
    await expect(sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true })).rejects.toThrow(/isn’t in this film/)
    const home = tmp()
    const out: MoveLink = {
      http: async <T,>() => ({ folder: 'Duel', from: '/x', files: [{ path: '../../outside.txt', size: 1 }], bytes: 1 }) as T,
      studioFile: async () => new Response('x'),
      upload: async () => ({})
    }
    await expect(bringHere({ link: out, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true })).rejects.toThrow(/outside the film/)
    expect(existsSync(join(home, '..', 'outside.txt'))).toBe(false)
  })

  it('sends only what the host lacks, after the person’s yes on the sizes', async () => {
    const folder = film()
    const calls: { method: string; path: string; body?: unknown }[] = []
    let state = 'ready'
    const link: MoveLink = {
      http: async <T,>(method: string, path: string, body?: unknown) => {
        calls.push({ method, path, body })
        if (path === `${BASE}/studio/moves`) return { move: '0123456789abcdef0123', need: ['clip.mov'], need_bytes: 4, reused_bytes: 3, free_bytes: 10 ** 10, fits: true } as T
        if (method === 'GET') return { state } as T
        return { ok: true } as T
      },
      studioFile: async () => new Response(''),
      upload: async path => (calls.push({ method: 'UPLOAD', path }), { ok: true })
    }
    const asked: unknown[] = []
    state = 'adopted'
    expect(await sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async s => (asked.push(s), true) })).toBe('moved')
    expect(asked).toEqual([{ send: 4, reused: 3, free: 10 ** 10, fits: true }])
    const listed = calls[0].body as { files: { path: string; sha256: string }[]; folder: string }
    expect(listed.files.find(f => f.path === 'clip.mov')?.sha256).toBe(sha('clip'))
    const up = calls.find(c => c.method === 'UPLOAD')!
    expect(STUDIO_MOVE_UPLOAD_PATH.test(up.path)).toBe(true)
    expect(calls.find(c => c.path.endsWith('/done'))?.body).toEqual({ from: folder })
    // a no sends nothing and drops the move
    calls.length = 0
    expect(await sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => false })).toBe('cancelled')
    expect(calls.map(c => c.method)).toEqual(['POST', 'DELETE'])
    // the engine's refusal is said
    state = 'failed'
    await expect(sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true })).rejects.toThrow(/couldn’t take/)
  })

  it('brings a host film here, its record fit for this computer, then the engine lets it go', async () => {
    const home = tmp()
    const files: Record<string, string> = { '.conduit-studio/state.json': JSON.stringify({ file: '/root/.hermes/studio/films/Duel/.conduit-studio/cuts/w.mp4', agents: { a: { kind: 'hermes', host: 'hermes-host' } } }), '.conduit-studio/cuts/w.mp4': 'cut' }
    const posted: string[] = []
    const link: MoveLink = {
      http: async <T,>(method: string, path: string) => {
        if (method === 'POST') posted.push(path)
        return { folder: 'Duel', from: '/root/.hermes/studio/films/Duel', files: Object.entries(files).map(([path, v]) => ({ path, size: v.length })), bytes: 10 } as T
      },
      studioFile: async path => {
        expect(STUDIO_MOVE_FILE_PATH.test(path)).toBe(true)
        return new Response(files[new URL(path, 'http://x').searchParams.get('path')!])
      },
      upload: async () => ({})
    }
    const folder = await bringHere({ link, film: 'a1b2c3d4e5', home, hermes: 'https://10.1.10.52:9119', free: () => 10 ** 10, confirm: async () => true })
    expect(folder).toBe(join(home, 'Duel'))
    const s = JSON.parse(readFileSync(join(folder!, '.conduit-studio', 'state.json'), 'utf8'))
    expect(s.file).toBe(join(home, 'Duel', '.conduit-studio', 'cuts', 'w.mp4'))
    expect(s.agents.a.host).toBe('https://10.1.10.52:9119')
    expect(posted).toEqual([`${BASE}/studio/moves/out/a1b2c3d4e5/release`])
    // no room: nothing comes, nothing is let go
    expect(await bringHere({ link, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 100, confirm: async s => !s.fits && false })).toBeNull()
    expect(existsSync(join(home, 'Duel 2'))).toBe(false)
    // a file that comes short, or longer than listed, fails the move before the host lets go of anything
    for (const body of ['cu', 'cutcutcut']) {
      posted.length = 0
      const odd: MoveLink = { ...link, studioFile: async path => new Response(new URL(path, 'http://x').searchParams.get('path')!.endsWith('w.mp4') ? body : files['.conduit-studio/state.json']) }
      await expect(bringHere({ link: odd, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true })).rejects.toThrow()
      expect(posted).toEqual([])
      expect(existsSync(join(home, 'Duel 2'))).toBe(false)
    }
    // the space asked about is what the files add up to, whatever total the host gives
    const asked: number[] = []
    await bringHere({ link, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async s => (asked.push(s.send), false) })
    expect(asked).toEqual([files['.conduit-studio/state.json'].length + 3])
    // a render or a save on the host while the files came: no torn copy here, and the host keeps the film
    posted.length = 0
    let lists = 0
    const busy: MoveLink = {
      ...link,
      http: async <T,>(method: string, path: string, body?: unknown) => {
        if (method === 'GET' && path.endsWith('/moves/out/a1b2c3d4e5') && ++lists === 2) {
          return { folder: 'Duel', from: '/root/.hermes/studio/films/Duel', files: [...Object.entries(files).map(([p, v]) => ({ path: p, size: v.length })), { path: '.conduit-studio/renders/new.mp4', size: 9 }], bytes: 19 } as T
        }
        return link.http<T>(method, path, body)
      }
    }
    await expect(bringHere({ link: busy, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true })).rejects.toThrow(/changed on your Hermes host/)
    expect(posted).toEqual([])
    expect(existsSync(join(home, 'Duel 2'))).toBe(false)
    // a same-size save shows by its time, where the host gives one
    lists = 0
    const timed = (n: number) =>
      ({ folder: 'Duel', from: '/root/.hermes/studio/films/Duel', files: Object.entries(files).map(([p, v]) => ({ path: p, size: v.length, mtime: p.endsWith('state.json') ? n : 1 })), bytes: 10 })
    const saved: MoveLink = {
      ...link,
      http: async <T,>(method: string, path: string, body?: unknown) =>
        method === 'GET' && path.endsWith('/moves/out/a1b2c3d4e5') ? (timed(++lists === 1 ? 100 : 200) as T) : link.http<T>(method, path, body)
    }
    await expect(bringHere({ link: saved, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true })).rejects.toThrow(/changed on your Hermes host/)
    expect(posted).toEqual([])
    // a listing that names one file twice for one that's gone is no copy of the film either
    lists = 0
    const doubled: MoveLink = {
      ...link,
      http: async <T,>(method: string, path: string, body?: unknown) => {
        if (method === 'GET' && path.endsWith('/moves/out/a1b2c3d4e5') && ++lists === 2) {
          const one = { path: '.conduit-studio/state.json', size: files['.conduit-studio/state.json'].length }
          return { folder: 'Duel', from: '/root/.hermes/studio/films/Duel', files: [one, one], bytes: 10 } as T
        }
        return link.http<T>(method, path, body)
      }
    }
    await expect(bringHere({ link: doubled, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true })).rejects.toThrow(/changed on your Hermes host/)
    expect(posted).toEqual([])
  })

  it('writes a record whole or leaves it as it was, with no part file after a failed rename', () => {
    const dir = tmp()
    // a folder in the record's place: the part file is written, the rename refused
    mkdirSync(join(dir, 'adopted.json', 'x'), { recursive: true })
    expect(() => writeWhole(join(dir, 'adopted.json'), '{}')).toThrow()
    expect(parts(dir)).toEqual([])
    // one written is named as every part file is, so a crash's leftover is never a film's file
    writeWhole(join(dir, 'state.json'), '{}')
    expect(readFileSync(join(dir, 'state.json'), 'utf8')).toBe('{}')
    // and a plan the disk won't give fails the move, in words, rather than adopt one that points into the folder it left
    const data = join(tmp(), '.conduit-studio')
    mkdirSync(join(data, 'cut.json'), { recursive: true })
    expect(() => moveRecords(data, '/pc/Anime', '/srv/Anime')).toThrow(/couldn’t read the film’s plan\. Try again/)
    // the record too, in words the computer shows in its own language
    const bare = join(tmp(), '.conduit-studio')
    mkdirSync(join(bare, 'state.json'), { recursive: true })
    expect(() => moveRecords(bare, '/pc/Anime', '/srv/Anime')).toThrow(/^Studio couldn’t read the film’s record\. Try again in a moment\.$/)
  })

  it('fails a move whose fitted plan can’t be written, and leaves no part file in the film', () => {
    const data = join(tmp(), '.conduit-studio')
    mkdirSync(data, { recursive: true })
    writeFileSync(join(data, 'cut.json'), '{"scenes":[{"id":"s1","file":"/pc/Anime/a.mp4"}]}')
    refused.parts = /cut\.json\.[0-9a-f]{6}\.conduit-part$/
    try {
      expect(() => moveRecords(data, '/pc/Anime', '/srv/Anime')).toThrow(/EIO/)
      expect(readFileSync(join(data, 'cut.json'), 'utf8')).toContain('/pc/Anime/a.mp4')
      expect(parts(data)).toEqual([])
    // and an arrival with such a plan is a failed move, with nothing among the films
    const moves = tmp()
    const films = tmp()
    const staged = join(moves, 'eeeeeeeeeeeeeeeeeeee', 'staging', '.conduit-studio')
      mkdirSync(staged, { recursive: true })
      writeFileSync(join(staged, 'cut.json'), '{"scenes":[{"id":"s1","file":"/pc/Anime/a.mp4"}]}')
      writeFileSync(join(moves, 'eeeeeeeeeeeeeeeeeeee', 'manifest.json'), JSON.stringify({ film: 'e1e2e3e4e5', folder: 'Anime' }))
      writeFileSync(join(moves, 'eeeeeeeeeeeeeeeeeeee', 'ready.json'), JSON.stringify({ from: '/pc/Anime' }))
      expect(takeArrivals(moves, films, 'hermes-host')).toEqual([])
      expect(existsSync(join(moves, 'eeeeeeeeeeeeeeeeeeee', 'failed.json'))).toBe(true)
      expect(existsSync(join(films, 'Anime'))).toBe(false)
    } finally {
      refused.parts = null
    }
  })

  it('says how a move went in a file that is whole or not there', () => {
    const moves = tmp()
    mkdirSync(join(moves, 'dddddddddddddddddddd', 'staging'), { recursive: true })
    settleMove(moves, 'dddddddddddddddddddd', { why: 'No room' })
    expect(JSON.parse(readFileSync(join(moves, 'dddddddddddddddddddd', 'failed.json'), 'utf8'))).toEqual({ why: 'No room' })
    expect(parts(join(moves, 'dddddddddddddddddddd'))).toEqual([])
    expect(existsSync(join(moves, 'dddddddddddddddddddd', 'staging'))).toBe(false)
  })
})
