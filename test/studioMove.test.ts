import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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

/**
 * Moves the fake clock a second at a time until `done`, letting the real file I/O a move does run between ticks. It
 * stops after ten seconds of real time, not a count of ticks: a busy machine's disk can take longer than two thousand
 * turns of the event loop, which pass in a few milliseconds.
 */
async function tickUntil(done: () => boolean): Promise<void> {
  const until = performance.now() + 10_000
  while (!done() && performance.now() < until) {
    await vi.advanceTimersByTimeAsync(1000)
    await new Promise(r => setImmediate(r))
  }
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

  it('never carries a file Studio is still writing, which would be gone before it was copied', () => {
    const f = film()
    mkdirSync(join(f, '.conduit-studio', 'renders'), { recursive: true })
    mkdirSync(join(f, '.conduit-studio', 'frames'), { recursive: true })
    writeFileSync(join(f, '.conduit-studio', 'frames', 'c0ffee.png'), 'a frame')
    for (const n of ['renders/s1-ab.mp4.part.mp4', 'renders/s1-ab.mp4.frames', 'cuts/w2.mp4.tmp.mp4', 'cuts/w2.mp4.v.mp4', 'cuts/w2.mp4.txt', 'state.json.tmp', 'state.json.42.part', '.mirror.4242.json', 'poster.jpg.4242.1797346800000.jpg', 'frames/tmp-ab12-over.png', 'frames/tmp-look-3.png']) writeFileSync(join(f, '.conduit-studio', n), 'x')
    // the person's own files keep whatever names they have
    writeFileSync(join(f, 'take.part.mp4'), 'mine')
    expect(filmFiles(f).map(x => x.path).sort()).toEqual(['.conduit-studio/cuts/w.mp4', '.conduit-studio/frames/c0ffee.png', '.conduit-studio/state.json', 'clip.mov', 'take.part.mp4'])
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
    const from = 'C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime'
    const text = JSON.stringify({ cuts: { working: { file: 'C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime\\.conduit-studio\\cuts\\w.mp4' } }, other: 'c:/users/micro/videos/collaborativeia studio/anime/clip.mov', near: 'C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime 2\\x.mp4', words: 'Anime', agents: { a: { kind: 'hermes', host: 'https://pc' }, b: { kind: 'codex' } } })
    const s = JSON.parse(movedState(text, from, '/root/.hermes/studio/films/Anime', 'hermes-host'))
    expect(s.cuts.working.file).toBe('/root/.hermes/studio/films/Anime/.conduit-studio/cuts/w.mp4')
    expect(s.other).toBe('/root/.hermes/studio/films/Anime/clip.mov')
    // a folder that only starts with the same name isn't this one
    expect(s.near).toBe('C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime 2\\x.mp4')
    expect(s.words).toBe('Anime')
    expect(s.agents).toEqual({ a: { kind: 'hermes', host: 'hermes-host' }, b: { kind: 'codex' } })
    const back = JSON.parse(movedState(JSON.stringify(s), '/root/.hermes/studio/films/Anime', 'C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime 3', 'https://10.1.10.52:9119'))
    expect(back.cuts.working.file).toBe('C:\\Users\\Micro\\Videos\\CollaborativeIA Studio\\Anime 3\\.conduit-studio\\cuts\\w.mp4')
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
    // in words the computer shows in its own language, not the parser's
    expect(JSON.parse(readFileSync(join(bad, 'cccccccccccccccccccc', 'failed.json'), 'utf8')).why).toBe('Studio couldn’t read the film’s record. Try again in a moment.')
    expect(existsSync(join(root, 'films', 'Broken'))).toBe(false)
  })

  it('takes a move by renaming its ready.json, so a move the plugin stopped is never taken, nor a taken one stopped', () => {
    const root = tmp()
    const moves = join(root, 'engine', 'moves')
    const move = (m: string, film: string, folder: string) => {
      mkdirSync(join(moves, m, 'staging', '.conduit-studio'), { recursive: true })
      writeFileSync(join(moves, m, 'staging', '.conduit-studio', 'state.json'), JSON.stringify({ id: film }))
      writeFileSync(join(moves, m, 'manifest.json'), JSON.stringify({ film, folder }))
      writeFileSync(join(moves, m, 'ready.json'), JSON.stringify({ from: `/pc/${folder}` }))
      return join(moves, m)
    }
    // taken: ready.json is the engine's now (the plugin's stop finds no ready.json to rename, and refuses)
    const one = move('11111111111111111111', 'a1a1a1a1a1', 'One')
    const [a] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    expect(a.folder).toBe(join(root, 'films', 'One'))
    expect(existsSync(join(one, 'ready.json'))).toBe(false)
    expect(JSON.parse(readFileSync(join(one, 'taken.json'), 'utf8'))).toEqual({ from: '/pc/One' })
    settleMove(moves, a.move, { film: a.film })
    // stopped: the plugin renamed ready.json first, so the engine leaves it
    const two = move('22222222222222222222', 'b2b2b2b2b2', 'Two')
    renameSync(join(two, 'ready.json'), join(two, 'stopped.json'))
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(existsSync(join(root, 'films', 'Two'))).toBe(false)
    // taken by an engine that stopped before its folder went among the films: the next pass finishes it
    const three = move('33333333333333333333', 'c3c3c3c3c3', 'Three')
    renameSync(join(three, 'ready.json'), join(three, 'taken.json'))
    const [c] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    expect(c.film).toBe('c3c3c3c3c3')
    expect(c.folder).toBe(join(root, 'films', 'Three'))
    settleMove(moves, c.move, { film: c.film })
    // and one that stopped after its folder went among the films: that folder is the film, opened, not a second
    // copy or a failed send
    const four = move('44444444444444444444', 'd4d4d4d4d4', 'Four')
    const [d] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    expect(existsSync(join(four, 'staging'))).toBe(false)
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([d])
    expect(existsSync(join(root, 'films', 'Four 2'))).toBe(false)
    expect(existsSync(join(four, 'failed.json'))).toBe(false)
    // opened already when the engine stopped: it's said to be taken
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host', id => id === 'd4d4d4d4d4')).toEqual([])
    expect(JSON.parse(readFileSync(join(four, 'adopted.json'), 'utf8'))).toEqual({ film: 'd4d4d4d4d4' })
    // its folder went among the films, then went from there before the next pass: failed, in the person's words
    const five = move('55555555555555555555', 'e5e5e5e5e5', 'Five')
    const [e] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    rmSync(e.folder, { recursive: true, force: true })
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(JSON.parse(readFileSync(join(five, 'failed.json'), 'utf8')).why).toBe('Studio on your Hermes host couldn’t take that film.')
    // and a where-it-went whose folder isn't a path: the same words, never a raw TypeError
    const six = move('66666666666666666666', 'f6f6f6f6f6', 'Six')
    renameSync(join(six, 'ready.json'), join(six, 'taken.json'))
    rmSync(join(six, 'staging'), { recursive: true, force: true })
    writeFileSync(join(six, 'target.json'), JSON.stringify({ folder: 42 }))
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(JSON.parse(readFileSync(join(six, 'failed.json'), 'utf8')).why).toBe('Studio on your Hermes host couldn’t take that film.')
    const sixNull = move('66666666666666666667', 'f7f6f6f6f6', 'Six null')
    renameSync(join(sixNull, 'ready.json'), join(sixNull, 'taken.json'))
    rmSync(join(sixNull, 'staging'), { recursive: true, force: true })
    writeFileSync(join(sixNull, 'target.json'), 'null')
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([])
    expect(JSON.parse(readFileSync(join(sixNull, 'failed.json'), 'utf8')).why).toBe('Studio on your Hermes host couldn’t take that film.')
    // a film sent again while its first send waited, put among the films and not yet opened: the first is the film,
    // whichever the folder listing names first, and the second is said to be a duplicate
    const seven = move('99999999999999999999', 'a7a7a7a7a7', 'Seven')
    const [g] = takeArrivals(moves, join(root, 'films'), 'hermes-host')
    const again = move('00000000000000000000', 'a7a7a7a7a7', 'Seven')
    expect(takeArrivals(moves, join(root, 'films'), 'hermes-host')).toEqual([g])
    expect(existsSync(join(root, 'films', 'Seven 2'))).toBe(false)
    expect(JSON.parse(readFileSync(join(again, 'failed.json'), 'utf8')).why).toMatch(/has this film already/)
    expect(existsSync(join(seven, 'failed.json'))).toBe(false)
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

  describe('the outbound file list', () => {
    it.each(['reused', 'requested', 'added', 'renamed', 'backoff', 'upload retry', 'excluded'])('checks the local files again (%s)', async change => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
      try {
        const folder = film()
        const clip = join(folder, 'clip.mov')
        const cut = join(folder, '.conduit-studio', 'cuts', 'w.mp4')
        const added = join(folder, 'new.mov')
        let uploads = 0
        let finishes = 0
        let stops = 0
        let polls = 0
        const link: MoveLink = {
          http: async <T,>(method: string, path: string, body?: unknown) => {
            if (path === BASE + '/studio/moves') {
              const { files } = body as { files: unknown[] }
              expect(files).toContainEqual({ path: 'clip.mov', size: 4, sha256: sha('clip') })
              return { move: '0123456789abcdef0123', need: change === 'reused' ? [] : ['clip.mov'], need_bytes: 4, reused_bytes: 3, free_bytes: 10 ** 10, fits: true } as T
            }
            if (path.endsWith('/done')) {
              finishes++
              if (change === 'backoff' && finishes === 1) {
                writeFileSync(added, 'late')
                throw Object.assign(new Error('busy'), { code: 429 })
              }
            }
            if (method === 'DELETE') {
              stops++
              if (change === 'added') throw new Error('stop reply lost')
            }
            if (method === 'GET') {
              polls++
              return { state: 'adopted' } as T
            }
            return { ok: true } as T
          },
          studioFile: async () => { throw new Error('unexpected download') },
          upload: async () => {
            uploads++
            if (change === 'upload retry' && uploads === 1) {
              writeFileSync(clip, 'longer')
              throw Object.assign(new Error('busy'), { code: 429 })
            }
            if (change === 'added') writeFileSync(added, 'late')
            if (change === 'renamed') renameSync(cut, added)
            if (change === 'excluded') writeFileSync(join(folder, '.conduit-studio', 'mirror.json'), '{"local":true}')
            return { ok: true }
          }
        }
        const confirm = async () => {
          if (change === 'reused' || change === 'requested') {
            // Same number of bytes, with a distinct write time even on coarse filesystems.
            writeFileSync(clip, 'edit')
            utimesSync(clip, 1, 1)
          }
          return true
        }
        let result: string | undefined
        void sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Film', folder }, confirm }).then(r => (result = r), (e: Error) => (result = e.message))
        await tickUntil(() => result !== undefined)
        if (change === 'excluded') {
          expect(result).toBe('moved')
          expect([uploads, finishes, stops, polls]).toEqual([1, 1, 0, 1])
          return
        }
        expect(result).toMatch(/film changed/)
        const beforeUpload = change === 'reused' || change === 'requested'
        expect(uploads).toBe(beforeUpload ? 0 : 1)
        expect(finishes).toBe(change === 'backoff' ? 1 : 0)
        expect([stops, polls]).toEqual([1, 0])
        expect(readFileSync(clip, 'utf8')).toBe(beforeUpload ? 'edit' : change === 'upload retry' ? 'longer' : 'clip')
        if (change === 'added' || change === 'backoff') expect(readFileSync(added, 'utf8')).toBe('late')
        if (change === 'renamed') expect(readFileSync(added, 'utf8')).toBe('cut')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('waits for the engine’s answer when a done’s answer was lost but the host had taken the film', async () => {
    const folder = film()
    let stops = 0
    const link: MoveLink = {
      http: async <T,>(method: string, path: string) => {
        if (path === `${BASE}/studio/moves`) return { move: '0123456789abcdef0123', need: [], need_bytes: 0, reused_bytes: 0, free_bytes: 10 ** 10, fits: true } as T
        // the done went through, its answer didn't
        if (path.endsWith('/done')) throw Object.assign(new Error('timed out'), { code: 0 })
        if (method === 'DELETE') {
          stops++
          throw Object.assign(new Error('The host is taking that film already'), { code: 409 })
        }
        return { state: 'adopted', film: 'a1b2c3d4e5' } as T
      },
      studioFile: async () => new Response(''),
      upload: async () => ({ ok: true })
    }
    expect(await sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true })).toBe('moved')
    expect(stops).toBe(1)
  })

  it('asks where the move stands when neither a done nor its stop was answered', async () => {
    const folder = film()
    const run = async (state: string, failAt: 'done' | 'upload') => {
      let stops = 0
      const link: MoveLink = {
        http: async <T,>(method: string, path: string) => {
          if (path === `${BASE}/studio/moves`) return { move: '0123456789abcdef0123', need: ['clip.mov'], need_bytes: 4, reused_bytes: 0, free_bytes: 10 ** 10, fits: true } as T
          if (path.endsWith('/done')) {
            if (failAt === 'done') throw new Error('socket closed')
            return { ok: true } as T
          }
          if (method === 'DELETE') {
            stops++
            throw new Error('socket closed')
          }
          if (state === 'gone') throw Object.assign(new Error('not found'), { code: 404 })
          if (state === 'unanswered') throw new Error('socket closed')
          return { state } as T
        },
        studioFile: async () => new Response(''),
        upload: async () => {
          if (failAt === 'upload') throw new Error('upload cut off')
          return { ok: true }
        }
      }
      const sent = sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true })
      return { sent, stops: () => stops }
    }
    // the done got there and the engine took the film: moved, not failed
    const taken = await run('adopted', 'done')
    expect(await taken.sent).toBe('moved')
    // the done never got there: the send's own error, and the move is stopped again
    const cut = await run('sending', 'upload')
    await expect(cut.sent).rejects.toThrow(/upload cut off/)
    expect(cut.stops()).toBe(2)
    // the host has no such move any more (it was stopped there): the send's own error, never a wait
    const gone = await run('gone', 'done')
    await expect(gone.sent).rejects.toThrow(/socket closed/)
    // and the host never answering at all for the whole wait: still the send's own error, not "its engine isn't
    // running"
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    try {
      const silent = await run('unanswered', 'done')
      let said: string | undefined
      void silent.sent.then(() => (said = 'moved'), (e: Error) => (said = e.message))
      // the files are read for real meanwhile, so each tick lets that I/O run too
      await tickUntil(() => said !== undefined)
      expect(said).toBe('socket closed')
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits out a host that says it has had too many requests, sending and bringing back, and gives up after a while', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] })
    const tick = tickUntil
    const busy = () => Object.assign(new Error('Too many Studio requests; try again shortly'), { code: 429 })
    try {
      // a send: the host turns two files away, then takes them
      const folder = film()
      let refused = 0
      let doneRefused = 0
      const uploads: string[] = []
      const link: MoveLink = {
        http: async <T,>(method: string, path: string) => {
          // and the done right after the last file, once
          if (path.endsWith('/done') && doneRefused++ === 0) throw busy()
          if (path === `${BASE}/studio/moves`) return { move: '0123456789abcdef0123', need: ['clip.mov', '.conduit-studio/state.json'], need_bytes: 8, reused_bytes: 0, free_bytes: 10 ** 10, fits: true } as T
          if (method === 'GET') return { state: 'adopted' } as T
          return { ok: true } as T
        },
        studioFile: async () => new Response(''),
        upload: async path => {
          if (refused++ < 2) throw busy()
          uploads.push(new URL(path, 'http://x').searchParams.get('path')!)
          return { ok: true }
        }
      }
      let sent: string | undefined
      void sendToHost({ link, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true }).then(r => (sent = r), (e: Error) => (sent = e.message))
      await tick(() => sent !== undefined)
      expect(sent).toBe('moved')
      expect(uploads).toEqual(['clip.mov', '.conduit-studio/state.json'])
      expect(doneRefused).toBe(2)
      // bringing back: one file turned away once, then sent
      const home = tmp()
      let asked = 0
      let released = 0
      const state = JSON.stringify({ id: 'a1b2c3d4e5' })
      const out: MoveLink = {
        http: async <T,>(_method: string, path: string) => {
          // the release after every file came, once
          if (path.endsWith('/release')) {
            if (released++ === 0) throw busy()
            return { ok: true } as T
          }
          return { folder: 'Duel', from: '/root/.hermes/studio/films/Duel', files: [{ path: 'clip.mov', size: 4 }, { path: '.conduit-studio/state.json', size: state.length }], bytes: 4 + state.length } as T
        },
        studioFile: async path => {
          if (asked++ === 0) throw busy()
          return new Response(path.endsWith('state.json') ? state : 'clip')
        },
        upload: async () => ({})
      }
      let came: string | null | undefined
      void bringHere({ link: out, film: 'a1b2c3d4e5', home, hermes: 'h', free: () => 10 ** 10, confirm: async () => true }).then(r => (came = r), (e: Error) => (came = e.message))
      await tick(() => came !== undefined)
      expect(came).toBe(join(home, 'Duel'))
      expect(readFileSync(join(home, 'Duel', 'clip.mov'), 'utf8')).toBe('clip')
      expect(released).toBe(2)
      // a host that never stops turning it away: the move ends with its words, after the wait
      const never: MoveLink = { ...link, upload: async () => Promise.reject(busy()) }
      let ended: string | undefined
      void sendToHost({ link: never, film: { id: 'a1b2c3d4e5', title: 'Anime', folder }, confirm: async () => true }).then(r => (ended = r), (e: Error) => (ended = e.message))
      await tick(() => ended !== undefined)
      expect(ended).toMatch(/Too many Studio requests/)
    } finally {
      vi.useRealTimers()
    }
  })

  describe('inbound release', () => {
    const id = 'a1b2c3d4e5'
    const state = '.conduit-studio/state.json'
    const from = '/films/Duel'
    const valid = JSON.stringify({ id, file: from + '/clip.mov' })
    function incoming(record: string | null, release: () => unknown) {
      const home = tmp()
      const files: Record<string, string> = { 'clip.mov': 'cut' }
      if (record !== null) files[state] = record
      const link: MoveLink = {
        http: async <T,>(method: string, path: string) => {
          if (method === 'POST') {
            expect(path).toBe(BASE + '/studio/moves/out/' + id + '/release')
            return release() as T
          }
          return { folder: 'Duel', from, files: Object.entries(files).map(([path, text]) => ({ path, size: text.length })), bytes: 3 + (record?.length ?? 0) } as T
        },
        studioFile: async path => new Response(files[new URL(path, 'http://fixture.invalid').searchParams.get('path')!]),
        upload: async () => { throw new Error('unexpected upload') }
      }
      return { home, run: () => bringHere({ link, film: id, home, hermes: 'fixture', free: () => 10 ** 10, confirm: async () => true }) }
    }

    it.each([null, '{}', '{"id":"other"}', 'bad json'])('refuses a missing, mismatched or unreadable record (%s)', async record => {
      const release = vi.fn(() => ({ ok: true }))
      const { home, run } = incoming(record, release)
      await expect(run()).rejects.toThrow(/record/)
      expect(release).not.toHaveBeenCalled()
      expect(readdirSync(home)).toEqual([])
    })

    it.each(['lost', 'empty', 'negative'])('keeps the fitted local copy when the release reply is %s', async reply => {
      const release = vi.fn(() => {
        if (reply === 'lost') throw new Error('connection closed after dispatch')
        return reply === 'empty' ? {} : { ok: false }
      })
      const { home, run } = incoming(valid, release)
      // An earlier local copy already occupies the first name.
      mkdirSync(join(home, 'Duel'))
      writeFileSync(join(home, 'Duel', 'clip.mov'), 'previous')
      const folder = join(home, 'Duel 2')
      const outcome = await run().catch((e: Error) => e)
      expect(release).toHaveBeenCalledTimes(1)
      expect(existsSync(join(folder, state))).toBe(true)
      expect(JSON.parse(readFileSync(join(folder, state), 'utf8'))).toEqual({ id, file: join(folder, 'clip.mov') })
      expect(readFileSync(join(folder, 'clip.mov'), 'utf8')).toBe('cut')
      expect(readFileSync(join(home, 'Duel', 'clip.mov'), 'utf8')).toBe('previous')
      expect(outcome).toBeInstanceOf(Error)
      expect((outcome as Error).message).toContain(folder)
    })
  })

  it('brings a host film here, its record fit for this computer, then the engine lets it go', async () => {
    const home = tmp()
    const files: Record<string, string> = { '.conduit-studio/state.json': JSON.stringify({ id: 'a1b2c3d4e5', file: '/root/.hermes/studio/films/Duel/.conduit-studio/cuts/w.mp4', agents: { a: { kind: 'hermes', host: 'hermes-host' } } }), '.conduit-studio/cuts/w.mp4': 'cut' }
    const posted: string[] = []
    const link: MoveLink = {
      http: async <T,>(method: string, path: string) => {
        if (method === 'POST') {
          posted.push(path)
          return { ok: true } as T
        }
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
