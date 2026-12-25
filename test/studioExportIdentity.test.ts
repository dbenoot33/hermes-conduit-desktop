import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { moveRecords } from '../src/main/studio/move'
import { DATA_DIR, Production } from '../src/main/studio/production'
import { saveCutCopy } from '../src/main/studio/saveCutCopy'
import { requestCutExport } from '../src/main/studio/exportSelection'
import type { ExportState } from '../src/shared/studio'

const ff = spawnSync('ffmpeg', ['-version']).status === 0
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const frames = (file: string) => Number(String(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file])).trim())

async function cutOfFrames(p: Production, target: number, kind: 'working' | 'approved' = 'working') {
  for (let attempt = 0; attempt < 240; attempt++) {
    const c = p.view('', null).cuts[kind]
    if (c?.file && c.key && c.frames === target) return { ...c, key: c.key }
    await sleep(50)
  }
  throw Error(`No ${kind} Cut with ${target} frames`)
}

async function cutWithMusic(p: Production, target = 24) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const c = p.view('', null).cuts.working
    if (c?.file && c.key && c.frames === target && c.music) return { ...c, key: c.key }
    await sleep(50)
  }
  throw Error(`No Working Cut with music at ${target} frames`)
}

type Page = (out: string) => void

async function fixture(run: (p: Production, folder: string) => Promise<void>, page?: Page) {
  const folder = mkdtempSync(join(tmpdir(), 'studio-export-identity-'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=royalblue:s=160x90:r=24:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(folder, 'clip.mp4')])
  const p = openFilm(folder, page)
  try {
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'clip', file: 'clip.mp4', out_s: 1 }] }, { files: true, by: 'tester' })
    await run(p, folder)
  } finally {
    p.close()
    await p.settled()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}

/** `page` draws a scene page's six frames; without one, no page ever renders. */
function openFilm(folder: string, page?: Page) {
  return new Production({
    folder, tools: () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }), watch: false,
    renderer: {
      render: async (_url, out) => {
        if (!page) return { stale: true }
        page(out)
        return { frames: 6 }
      },
      frames: async () => []
    },
    reach: { poke: async () => ({ ok: true }), capabilities: () => ({ live: true, why: '' }) }
  })
}

/** Six frames of one colour, always the same size and time (an MP4 `free` box fills it up). */
function colorClip(file: string, color: string) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=0.25`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file])
  const data = readFileSync(file)
  const free = Buffer.alloc(16384 - data.length)
  free.writeUInt32BE(free.length)
  free.write('free', 4)
  writeFileSync(file, Buffer.concat([data, free]))
  utimesSync(file, 1700000000, 1700000000)
}

/** The red of every frame, in the middle of the picture. */
const redsOf = (file: string) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=2:2,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])].filter((_, i) => i % 3 === 0)

const longer = (p: Production) => p.setPlanFrom({ edit: [{ id: 'clip', out_s: 2 }] }, { files: true, by: 'tester' })

describe.skipIf(!ff)('exports the displayed Cut identity', () => {
  it('keeps the reviewed picture when the last layer is removed before the plan rescan', async () => {
    await fixture(async (p, folder) => {
      p.setStage({ w: 320, h: 180 })
      const dest = join(folder, 'export.mp4')
      const plan = join(folder, DATA_DIR, 'cut.json')
      const reds = (file: string) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=2:2,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])].filter((_, i) => i % 3 === 0)
      for (const color of ['blue', 'red']) {
        execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90`, '-frames:v', '1', join(folder, color + '.bmp')])
      }
      p.setPlanFrom({ rate: 24, scenes: [{ id: 'clip', file: 'blue.bmp', out_s: 0.25, ops: [{ op: 'layer', file: 'red.bmp', fit: 'cover' }] }] }, { files: true, by: 'tester' })
      const shown = await cutOfFrames(p, 6)
      const original = readFileSync(plan, 'utf8')
      const edit = JSON.parse(original)
      delete edit.scenes[0].ops
      // A folder edit can land while the picker is open, before the watcher updates scene hashes.
      const req = await requestCutExport(p, 'working', shown.key, async () => {
        writeFileSync(plan, JSON.stringify(edit))
        return dest
      })
      const saved = await req!.completion
      expect(Math.min(...reds(shown.file!))).toBeGreaterThan(200)
      expect(saved.done).toBe(true)
      expect(frames(dest)).toBe(6)
      expect(reds(dest)).toHaveLength(6)
      expect.soft(Math.min(...reds(dest))).toBeGreaterThan(200)
      expect.soft(saved.fromPreview).toEqual(['clip'])
      writeFileSync(plan, original)
      const retry = await p.exportCut('working', dest, shown.key)
      expect(retry.done).toBe(true)
      expect(retry.fromPreview).toBeUndefined()
      expect(Math.min(...reds(dest))).toBeGreaterThan(200)
    })
  }, 45_000)

  it('keeps the displayed layer when another picture replaces it at the same size and time', async () => {
    await fixture(async (p, folder) => {
      p.setStage({ w: 320, h: 180 })
      const logo = join(folder, 'logo.bmp')
      const dest = join(folder, 'export.mp4')
      const paint = (color: string) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90`, '-frames:v', '1', logo])
        utimesSync(logo, 1700000000, 1700000000)
      }
      const center = (file: string) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=2:2,scale=1:1', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])]
      paint('red')
      const original = readFileSync(logo)
      p.setPlanFrom({ rate: 24, scenes: [{ id: 'clip', file: 'clip.mp4', out_s: 0.25, ops: [{ op: 'layer', file: 'logo.bmp', fit: 'cover' }] }] }, { files: true, by: 'tester' })
      const shown = await cutOfFrames(p, 6)
      expect(center(shown.file!)[0]).toBeGreaterThan(200)
      paint('lime')
      expect(statSync(logo).size).toBe(original.length)
      p.rescan()
      const saved = await p.exportCut('working', dest, shown.key)
      expect(saved.done).toBe(true)
      expect(frames(dest)).toBe(6)
      expect.soft(center(dest)[0]).toBeGreaterThan(200)
      expect.soft(saved.fromPreview).toEqual(['clip'])
      writeFileSync(logo, original)
      utimesSync(logo, 1700000000, 1700000000)
      const retry = await p.exportCut('working', dest, shown.key)
      expect(retry.done).toBe(true)
      expect(retry.fromPreview).toBeUndefined()
      expect(center(dest)[0]).toBeGreaterThan(200)
    })
  }, 45_000)
  it('uses the reviewed preview if the base video changes without changing size or time', async () => {
    await fixture(async (p, folder) => {
      p.setStage({ w: 320, h: 180 })
      const video = join(folder, 'base.mp4')
      const dest = join(folder, 'export.mp4')
      const paint = (color: string) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=160x90:r=24:d=0.25`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video])
        // A valid MP4 free box keeps the file length identical across encoders and colors.
        const data = readFileSync(video)
        const free = Buffer.alloc(16384 - data.length)
        free.writeUInt32BE(free.length)
        free.write('free', 4)
        writeFileSync(video, Buffer.concat([data, free]))
        utimesSync(video, 1700000000, 1700000000)
      }
      const reds = (file: string) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=2:2,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'])].filter((_, i) => i % 3 === 0)
      paint('red')
      const original = readFileSync(video)
      p.setPlanFrom({ rate: 24, scenes: [{ id: 'clip', file: 'base.mp4' }] }, { files: true, by: 'tester' })
      const shown = await cutOfFrames(p, 6)
      expect(Math.min(...reds(shown.file!))).toBeGreaterThan(200)
      paint('lime')
      expect(statSync(video).size).toBe(original.length)
      expect(Math.max(...reds(video))).toBeLessThan(30)
      p.rescan()
      expect(p.view('', null).cuts.working?.key).toBe(shown.key)
      const saved = await p.exportCut('working', dest, shown.key)
      expect(saved.done).toBe(true)
      expect(reds(dest)).toHaveLength(6)
      expect.soft(Math.min(...reds(dest))).toBeGreaterThan(200)
      expect.soft(saved.fromPreview).toEqual(['clip'])
      writeFileSync(video, original)
      utimesSync(video, 1700000000, 1700000000)
      const retry = await p.exportCut('working', dest, shown.key)
      expect(retry.done).toBe(true)
      expect(retry.fromPreview).toBeUndefined()
      expect(Math.min(...reds(dest))).toBeGreaterThan(200)
    })
  }, 45_000)

  it('keeps the reviewed picture when a scene page loses its last layer before the plan rescan', async () => {
    await fixture(async (p, folder) => {
      p.setStage({ w: 320, h: 180 })
      const dest = join(folder, 'export.mp4')
      const plan = join(folder, DATA_DIR, 'cut.json')
      mkdirSync(join(folder, 'scenes'))
      writeFileSync(join(folder, 'scenes', 'page.tsx'), 'export default () => null\n')
      colorClip(join(folder, 'red.mp4'), 'red')
      p.setPlanFrom({ rate: 24, scenes: [{ id: 'page', ops: [{ op: 'layer', file: 'red.mp4', fit: 'cover' }] }] }, { files: true, by: 'tester' })
      const shown = await cutOfFrames(p, 6)
      expect(Math.min(...redsOf(shown.file!))).toBeGreaterThan(200)
      const full = await p.exportCut('working', dest, shown.key)
      expect(full).toMatchObject({ done: true })
      expect(full.fromPreview).toBeUndefined()
      const edit = JSON.parse(readFileSync(plan, 'utf8'))
      delete edit.scenes[0].ops
      writeFileSync(plan, JSON.stringify(edit))
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true, fromPreview: ['page'] })
      expect(redsOf(dest)).toHaveLength(6)
      expect(Math.min(...redsOf(dest))).toBeGreaterThan(200)
      // a page with no edits of its own still exports at full quality
      p.rescan()
      let plain = await cutOfFrames(p, 6)
      for (let i = 0; i < 240 && plain.key === shown.key; i++) {
        await sleep(50)
        plain = await cutOfFrames(p, 6)
      }
      expect(plain.key).not.toBe(shown.key)
      const own = await p.exportCut('working', dest, plain.key)
      expect(own).toMatchObject({ done: true })
      expect(own.fromPreview).toBeUndefined()
      expect(Math.max(...redsOf(dest))).toBeLessThan(60)
    }, out => colorClip(out, 'blue'))
  }, 45_000)

  it.each([
    ['clip', 'is only touched'], ['clip', 'is swapped and put back'], ['clip', 'keeps changing'],
    ['layer', 'is only touched'], ['layer', 'is swapped and put back'], ['layer', 'keeps changing']
  ])('makes a shot again, once, when its %s %s while it is made', async (what, how) => {
    await fixture(async (p, folder) => {
      p.setStage({ w: 320, h: 180 })
      const source = join(folder, 'source.mp4')
      const dest = join(folder, 'export.mp4')
      colorClip(source, 'lime')
      const other = readFileSync(source)
      colorClip(source, 'red')
      const own = readFileSync(source)
      const put = (data: Buffer) => {
        writeFileSync(source, data)
        utimesSync(source, 1700000000, 1700000000)
      }
      const touch = () => chmodSync(source, (statSync(source).mode & 0o777) === 0o600 ? 0o644 : 0o600)
      const ops = [{ op: 'layer', file: 'source.mp4', fit: 'cover' }]
      p.setPlanFrom({ rate: 24, scenes: [what === 'clip' ? { id: 'clip', file: 'source.mp4' } : { id: 'clip', file: 'clip.mp4', out_s: 0.25, ops }] }, { files: true, by: 'tester' })
      const shown = await cutOfFrames(p, 6)
      expect(Math.min(...redsOf(shown.file!))).toBeGreaterThan(200)
      // Each making looks at the source before it reads it, after that, and once FFmpeg is done with it.
      const internal = p as unknown as { sourceVersion: (file: string) => unknown }
      const look = internal.sourceVersion.bind(p)
      let looks = 0
      internal.sourceVersion = file => {
        if (file !== source) return look(file)
        looks++
        if (how === 'is swapped and put back' && looks === 3) put(own)
        const seen = look(file)
        if (how === 'is swapped and put back' && looks === 2) put(other)
        if ((how === 'is only touched' && looks === 2) || (how === 'keeps changing' && looks % 3 === 2)) touch()
        return seen
      }
      const saved = await p.exportCut('working', dest, shown.key)
      expect(saved.done).toBe(true)
      expect(saved.fromPreview).toEqual(how === 'keeps changing' ? ['clip'] : undefined)
      expect(looks).toBe(6)
      expect(redsOf(dest)).toHaveLength(6)
      expect(Math.min(...redsOf(dest))).toBeGreaterThan(200)
    })
  }, 45_000)

  it.each(['preview save', 'external edit'])('keeps a newer %s made while the full-size shot is rendering', async change => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      const dest = join(folder, 'destination.mp4')
      if (change === 'external edit') cpSync(join(folder, 'clip.mp4'), dest)
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      const fullShot = internal.fullShot
      const newer = readFileSync(shown.file!)
      internal.fullShot = async () => {
        if (change === 'preview save') await saveCutCopy(shown.file!, dest)
        else writeFileSync(dest, newer)
        return false
      }
      const older = await p.exportCut('working', dest, shown.key)
      internal.fullShot = fullShot
      expect(older.error).toMatch(/destination changed/)
      expect(older.done).toBeFalsy()
      expect(readFileSync(dest).equals(newer)).toBe(true)
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true, file: dest })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('honours Stop while the last sound check is pending and allows a new export', async () => {
    await fixture(async (p, folder) => {
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=1', join(folder, 'song.wav')])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'existing.mp4')
      cpSync(join(folder, 'clip.mp4'), dest)
      const original = readFileSync(dest)
      const neighbor = join(p.data, 'export', 'run-neighbor', 'other.mp4')
      cpSync(dest, neighbor)
      const internal = p as unknown as { audioIdentity: (...args: unknown[]) => Promise<{ status: () => Promise<string> }> }
      const identify = internal.audioIdentity.bind(p)
      let checks = 0
      internal.audioIdentity = async (...args) => {
        const audio = await identify(...args)
        const status = audio.status
        audio.status = async () => {
          const result = await status()
          if (++checks === 2) p.cancelExport()
          return result
        }
        return audio
      }
      const stopped = await p.exportCut('working', dest, shown.key)
      expect(checks).toBe(2)
      expect(existsSync(neighbor)).toBe(true)
      expect.soft(stopped).toMatchObject({ error: 'Stopped' })
      expect.soft(stopped.done).toBeFalsy()
      expect.soft(readFileSync(dest).equals(original)).toBe(true)
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true, file: dest })
      expect(frames(dest)).toBe(24)
      expect(readFileSync(neighbor).equals(original)).toBe(true)
    })
  }, 45_000)

  it('renders the held earlier Working Cut, not the latest hidden behind Load', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.showing(shown.file!)
      longer(p)
      const newest = await cutOfFrames(p, 48)
      expect(newest.key).not.toBe(shown.key)
      // This signature explicitly exercises the new IPC contract on both main (red) and candidate (green).
      const exportCut = p.exportCut.bind(p) as (kind: 'working' | 'approved', to: string, key: string) => Promise<ExportState>
      const dest = join(folder, 'held-export.mp4')
      expect(await exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
      expect(p.view('', null).cuts.working?.key).toBe(newest.key)
    })
  }, 45_000)

  it('keeps the render identity when a clip in-point is trimmed and restored', async () => {
    await fixture(async p => {
      const old = await cutOfFrames(p, 24)
      p.setPlanFrom({ edit: [{ id: 'clip', in_s: 0.5 }] }, { files: true, by: 'tester' })
      const trimmed = await cutOfFrames(p, 12)
      expect(trimmed.key).not.toBe(old.key)
      expect(trimmed.items[0]).toMatchObject({ hash: old.items[0].hash, version: old.items[0].version, in: 12, out: 24 })
      p.setPlanFrom({ edit: [{ id: 'clip', in_s: null }] }, { files: true, by: 'tester' })
      expect((await cutOfFrames(p, 24)).items[0]).toEqual(old.items[0])
    })
  }, 45_000)

  it('keeps the captured key when the Cut changes while the destination dialog is pending', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      const dest = join(folder, 'after-dialog.mp4')
      let choose!: (file: string) => void
      const request = requestCutExport(p, 'working', shown.key, () => new Promise(resolve => { choose = resolve }))
      expect(existsSync(dest)).toBe(false)
      longer(p)
      const newest = await cutOfFrames(p, 48)
      expect(newest.key).not.toBe(shown.key)
      choose(dest)
      const job = await request
      expect(await job?.completion).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a different render version even if it has the same scene hash', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      // The exact render was pruned while the file played; a similarly hashed later render remains.
      shown.items[0].version += 100
      const dest = join(folder, 'unavailable-render.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('Some shots') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('exports a moved held Cut with its music and sound clips, but not a changed mix', async () => {
    await fixture(async (source, folder) => {
      const sound = (path: string, hz: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=2`, path])
      sound(join(folder, 'song.wav'), 300)
      sound(join(folder, 'hit.wav'), 440)
      source.setPlanFrom({ music: 'song.wav', audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      for (let i = 0; i < 240 && !source.view('', null).cuts.working?.mix?.clips?.length; i++) await sleep(50)
      const shown = await cutOfFrames(source, 24)
      expect(shown.mix?.clips).toHaveLength(1)
      source.close() // flush the debounced state.json write before copying
      await source.settled()
      const moved = mkdtempSync(join(tmpdir(), 'studio-moved-'))
      try {
        cpSync(folder, moved, { recursive: true, preserveTimestamps: true })
        moveRecords(join(moved, DATA_DIR), folder, moved)
        const p = openFilm(moved)
        try {
          const held = p.view('', null).cuts.working!
          expect(held.key).toBe(shown.key)
          expect(held.mix?.clips?.[0].file).toBe(join(moved, 'hit.wav'))
          p.showing(held.file!)
          longer(p)
          await cutOfFrames(p, 48)
          const dest = join(moved, 'held.mp4')
          expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
          expect(frames(dest)).toBe(24)
          sound(join(moved, 'hit.wav'), 880)
          const refused = join(moved, 'changed.mp4')
          expect(await p.exportCut('working', refused, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
          expect(existsSync(refused)).toBe(false)
        } finally {
          p.close()
          await p.settled()
        }
      } finally {
        rmSync(moved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    })
  }, 45_000)

  it('refuses edited soundtrack bytes in an otherwise held exact Cut', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const sound = (hz: number, duration: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=${duration}`, song])
      sound(300, 1)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !shown?.music; i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.music).toBe('song.wav')
      sound(600, 2)
      const dest = join(folder, 'unavailable-mix.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('refuses a lost Approved identity, never silently exporting a different one', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      expect(p.approveCut(shown.key)).toBe(1)
      const approved = await cutOfFrames(p, 24, 'approved')
      const dest = join(folder, 'missing-approved-identity.mp4')
      const exportCut = p.exportCut.bind(p) as (kind: 'working' | 'approved', to: string, key: string) => Promise<ExportState>
      expect(await exportCut('approved', dest, approved.key + '-gone')).toMatchObject({ error: expect.stringMatching(/requested Cut|that Cut|no longer/i) })
      expect(existsSync(dest)).toBe(false)
      expect(p.view('', null).cuts.approved?.key).toBe(approved.key)
      const exact = join(folder, 'approved-exact.mp4')
      const job = await requestCutExport(p, 'approved', approved.key, async () => exact)
      expect(await job?.completion).toMatchObject({ cut: 'approved', done: true })
      expect(frames(exact)).toBe(24)
    })
  }, 45_000)

  it('keeps the displayed held Working Cut exportable through seven or more newer edits', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.showing(shown.file!)
      let newest = shown
      for (const target of [30, 36, 42, 48, 54, 60, 66]) {
        p.setPlanFrom({ edit: [{ id: 'clip', out_s: target / 24 }] }, { files: true, by: 'tester' })
        newest = await cutOfFrames(p, target)
      }
      expect(newest.key).not.toBe(shown.key)
      const dest = join(folder, 'held-after-seven.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
      expect(p.view('', null).cuts.working?.key).toBe(newest.key)
      // a Cut gone from the history gets save-a-copy advice, never the newer Cut
      expect(p.exportRefusal('working', shown.key + '-gone')).toContain('Save a copy')
    })
  }, 120_000)

  it('rejects a same-size soundtrack replacement with preserved timestamps', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const tone = (hz: number) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=1`, song])
        utimesSync(song, 1700000000, 1700000000)
        return statSync(song)
      }
      const first = tone(300)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const second = tone(880)
      expect([second.size, second.mtimeMs]).toEqual([first.size, first.mtimeMs])
      const dest = join(folder, 'replacement.mp4')
      writeFileSync(dest, 'keep me')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
      await p.rebuild('working')
      const rebuilt = await cutWithMusic(p)
      expect(rebuilt.key).not.toBe(shown.key)
      expect(await p.exportCut('working', dest, rebuilt.key)).toMatchObject({ done: true })
    })
  }, 45_000)

  it('exports a held Cut when an encoder upgrade changed its preview audio packets but not its sources', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      // what an FFmpeg upgrade does: the same sources, other AAC packets in the preview file
      const packets = (file: string) => String(execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:a:0', '-c:a', 'copy', '-f', 'hash', '-hash', 'sha256', '-']))
      const before = packets(shown.file!)
      const upgraded = join(folder, 'cut-upgraded.mp4')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', shown.file!, '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '96k', upgraded])
      renameSync(upgraded, shown.file!)
      expect(packets(shown.file!)).not.toBe(before)
      const dest = join(folder, 'upgraded-export.mp4')
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a held Cut whose preview file vanished while exporting as unavailable, not as changed audio', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'gone-preview.mp4')
      const job = p.exportCut('working', dest, shown.key)
      rmSync(shown.file!, { force: true })
      expect(await job).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('exports a Cut with sound clips but no music even when a leftover musicIn sits on the plan', async () => {
    await fixture(async (p, folder) => {
      const sound = (path: string, hz: number) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=2`, path])
      sound(join(folder, 'song.wav'), 300)
      sound(join(folder, 'hit.wav'), 440)
      p.setPlanFrom({ music: 'song.wav', musicIn: 0.5, audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      let withSong = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(withSong?.music && withSong.mix?.clips?.length); i++) {
        await sleep(50)
        withSong = p.view('', null).cuts.working
      }
      expect(withSong?.music).toBe('song.wav')
      expect(withSong?.mix?.clips).toHaveLength(1)
      // removing the music leaves musicIn on the plan; assemble ignores it without music and stores no musicIn on the Cut
      p.setPlanFrom({ music: null }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(shown?.key && shown.key !== withSong!.key && !shown.music && shown.mix?.clips?.length); i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.key).not.toBe(withSong!.key)
      expect(p.view('', null).plan.musicIn).toBe(0.5)
      expect(shown?.music).toBeUndefined()
      expect(shown?.mix?.clips).toHaveLength(1)
      const dest = join(folder, 'no-music-export.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a Cut whose sound source became unreadable before rendering as unavailable, not as changed audio', async () => {
    await fixture(async (p, folder) => {
      const hit = join(folder, 'hit.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=440:d=2', hit])
      p.setPlanFrom({ audio: [{ file: 'hit.wav', at: 0.1 }] }, { files: true, by: 'tester' })
      let shown = p.view('', null).cuts.working
      for (let i = 0; i < 240 && !(shown?.key && shown.mix?.clips?.length); i++) {
        await sleep(50)
        shown = p.view('', null).cuts.working
      }
      expect(shown?.mix?.clips).toHaveLength(1)
      // a source that is really gone before rendering (audioIdentity returns null) is a missing source, not changed audio
      const internal = p as unknown as { audioIdentity: () => Promise<null> }
      internal.audioIdentity = async () => null
      const dest = join(folder, 'unreadable-source.mp4')
      expect(await p.exportCut('working', dest, shown!.key)).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('does not publish if a sound disappears during the full-size render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'lost.mp4')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        rmSync(song)
        return false // conform the existing preview, then check the sources again
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('no longer available') })
      expect(existsSync(dest)).toBe(false)
    })
  }, 45_000)

  it('treats a metadata-only touch as the same sound and a same-size replacement as changed', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      type Identity = { identity: string; status: () => Promise<'same' | 'changed' | 'unavailable'> }
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<Identity | 'unstable' | null> }
      const id = await internal.audioIdentity(song, 0, shown.mix ?? {}, 24)
      expect(typeof id).toBe('object')
      const held = id as Identity
      // chmod moves ctime only; the bytes are unchanged, so the sound did not change
      chmodSync(song, 0o600)
      expect(await held.status()).toBe('same')
      // a same-size replacement that keeps the timestamps still changes the bytes
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=1', song])
      utimesSync(song, 1700000000, 1700000000)
      expect(await held.status()).toBe('changed')
    })
  }, 45_000)

  it('reports a source replaced while it was read as unstable, not as a read failure', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      await cutWithMusic(p)
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<unknown> }
      const reading = internal.audioIdentity(song, 0, {}, 24)
      // the source's generation was taken before the first read; replacing it with a different length now is a race, not a read failure
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=2', song])
      expect(await reading).toBe('unstable')
    })
  }, 45_000)

  it('tells the rebuild to try again when a sound changes while it is read, keeping the Cut', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const internal = p as unknown as { audioIdentity: () => Promise<'unstable'> }
      internal.audioIdentity = async () => 'unstable'
      await expect(p.rebuild('working')).rejects.toThrow('Try again')
      expect(p.view('', null).cuts.working?.key).toBe(shown.key)
    })
  }, 45_000)

  it('exports a held Cut after a metadata-only touch during the full-size render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'touched.mp4')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        const mode = statSync(song).mode & 0o777
        chmodSync(song, mode === 0o600 ? 0o644 : 0o600) // moves ctime only, the bytes stay the same
        return false // conform the existing preview, then check the sources again
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ done: true })
      expect(frames(dest)).toBe(24)
    })
  }, 45_000)

  it('refuses a same-size soundtrack replacement with preserved timestamps made during the render', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      const tone = (hz: number) => {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=f=${hz}:d=1`, song])
        utimesSync(song, 1700000000, 1700000000)
        return statSync(song)
      }
      const first = tone(300)
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'mid-render-replacement.mp4')
      writeFileSync(dest, 'keep me')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        const second = tone(880)
        expect([second.size, second.mtimeMs]).toEqual([first.size, first.mtimeMs])
        return false
      }
      expect(await p.exportCut('working', dest, shown.key)).toMatchObject({ error: expect.stringContaining('audio in that Cut changed') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
    })
  }, 45_000)

  it('refuses a Cut whose sound changed while it was being read with retry advice, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'unstable.mp4')
      writeFileSync(dest, 'keep me')
      const job = p.exportCut('working', dest, shown.key)
      // the export took the source's generation before its first read; replacing it now makes the read unstable
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=880:d=2', song])
      expect(await job).toMatchObject({ error: expect.stringContaining('Try again') })
      expect(readFileSync(dest, 'utf8')).toBe('keep me')
    })
  }, 45_000)

  it('reports a source that is there but can no longer be read as unstable, not as a missing file', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      type Identity = { identity: string; status: () => Promise<'same' | 'changed' | 'unavailable' | 'unstable'> }
      const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<Identity | 'unstable' | null> }
      const id = await internal.audioIdentity(song, 0, shown.mix ?? {}, 24)
      expect(typeof id).toBe('object')
      const held = id as Identity
      // the file is still there (its stat reads fine), it just can't be read any more: a locked file, not a missing one
      chmodSync(song, 0o000)
      try {
        expect(await held.status()).toBe('unstable')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('offers a retry when a sound source can no longer be read during the render, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'locked-source.mp4')
      writeFileSync(dest, 'keep me')
      const internal = p as unknown as { fullShot: () => Promise<boolean> }
      internal.fullShot = async () => {
        chmodSync(song, 0o000) // the source is there, but a writer's lock keeps it from being read
        return false // conform the existing preview, then check the sources again
      }
      try {
        const result = await p.exportCut('working', dest, shown.key)
        expect(result.error).toContain('Try again')
        expect(result.error).not.toContain('no longer available')
        expect(readFileSync(dest, 'utf8')).toBe('keep me')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('reports a source that is locked before the first read as unstable, not as a missing file', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      await cutWithMusic(p)
      // the file is there (its stat reads fine), it just can't be read: a locked file, not a missing one
      chmodSync(song, 0o000)
      try {
        const internal = p as unknown as { audioIdentity: (m: string | null, i: number, mix: object, fps: number) => Promise<unknown> }
        expect(await internal.audioIdentity(song, 0, {}, 24)).toBe('unstable')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('offers a retry when the sound source is locked before the export starts, keeping the destination', async () => {
    await fixture(async (p, folder) => {
      const song = join(folder, 'song.wav')
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=1', song])
      p.setPlanFrom({ music: 'song.wav' }, { files: true, by: 'tester' })
      const shown = await cutWithMusic(p)
      const dest = join(folder, 'locked-before-export.mp4')
      writeFileSync(dest, 'keep me')
      chmodSync(song, 0o000) // a writer's lock on the source, before the export reads it
      try {
        const result = await p.exportCut('working', dest, shown.key)
        expect(result.error).toContain('Try again')
        expect(result.error).not.toContain('no longer available')
        expect(readFileSync(dest, 'utf8')).toBe('keep me')
      } finally {
        chmodSync(song, 0o600)
      }
    })
  }, 45_000)

  it('refuses a legacy Cut with no saved mix before the dialog and on export, writing nothing', async () => {
    await fixture(async (p, folder) => {
      const shown = await cutOfFrames(p, 24)
      p.close()
      await p.settled()
      const stateFile = join(folder, DATA_DIR, 'state.json')
      const state = JSON.parse(readFileSync(stateFile, 'utf8')) as { cuts: { working: Record<string, unknown> } }
      delete state.cuts.working.mix
      delete state.cuts.working.audio
      writeFileSync(stateFile, JSON.stringify(state, null, 1))
      const legacy = openFilm(folder)
      try {
        const key = legacy.view('', null).cuts.working?.key
        expect(key).toBe(shown.key)
        const dest = join(folder, 'legacy-export.mp4')
        let asked: string | undefined
        await expect(requestCutExport(legacy, 'working', key!, async () => ((asked = dest), dest))).rejects.toThrow('no saved audio mix')
        expect(asked).toBeUndefined()
        expect(await legacy.exportCut('working', dest, key!)).toMatchObject({ error: expect.stringContaining('no saved audio mix') })
        expect(existsSync(dest)).toBe(false)
      } finally {
        legacy.close()
        await legacy.settled()
      }
    })
  }, 45_000)
})
