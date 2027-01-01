// A clip is prepared once for every scene and export shot that shows it (#2680), never at the cost of a frame:
// the rate filter's place, the shared files and an export that stops early all give the pictures they gave before.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { conformFilter, conformVideo, sameFile, type Tools } from '../src/main/studio/media'
import { DATA_DIR, Production } from '../src/main/studio/production'

const dir = mkdtempSync(join(tmpdir(), 'studio-clip-reuse-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const ok = process.platform !== 'win32' && spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0

/** FFmpeg that writes down each run's arguments. */
function logged(name: string): { tools: Tools; conforms: () => string[] } {
  const log = join(dir, `${name}.log`)
  const bin = join(dir, name)
  writeFileSync(log, '')
  writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${log}"\nexec ffmpeg "$@"\n`)
  chmodSync(bin, 0o755)
  // a conform is the one run that fits the video stream of a file into the frame at the Cut's rate
  return { tools: { ffmpeg: bin, ffprobe: 'ffprobe' }, conforms: () => readFileSync(log, 'utf8').split('\n').filter(l => l.includes('-map 0:v:0 -vf') && l.includes('fps=')) }
}

const make = (file: string, rate: string, seconds: number, extra: string[] = []) =>
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=160x90:r=${rate}:d=${seconds}`, ...extra, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file])
const pictures = (file: string, vf?: string) =>
  String(execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-map', '0:v:0', ...(vf ? ['-vf', vf] : []), '-pix_fmt', 'yuv420p', '-f', 'framemd5', '-'])).split('\n').filter(l => l && !l.startsWith('#')).map(l => l.split(',').at(-1)!.trim())

async function until<T>(read: () => T | false | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 400; i++) {
    const v = read()
    if (v) return v
    await new Promise(r => setTimeout(r, 50))
  }
  throw new Error(`never: ${what}`)
}

async function film(tools: Tools, run: (p: Production, folder: string) => Promise<void>) {
  const folder = mkdtempSync(join(dir, 'film-'))
  make(join(folder, 'clip.mp4'), '60', 3)
  const p = new Production({
    folder, tools: () => tools, watch: false,
    renderer: { render: async () => ({ stale: true }), frames: async () => [] },
    reach: { poke: async () => ({ ok: true }), capabilities: () => ({ live: true, why: '' }) }
  })
  try {
    await run(p, folder)
  } finally {
    p.close()
    await p.settled()
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}
const cut = (p: Production, frames: number) =>
  until(() => { const c = p.view('', null).cuts.working; return c?.file && c.key && c.frames === frames ? { ...c, key: c.key, file: c.file } : null }, `a Cut of ${frames} frames`)
const plan = (p: Production, x: Record<string, unknown>) => p.setPlanFrom(x, { files: true, by: 'tester' })

describe('conformFilter', () => {
  it('drops a faster clip’s extra frames before scaling, and scales a slower one before repeating them', () => {
    expect(conformFilter(960, 540, 30, 100)).toMatch(/^fps=30,scale=/)
    expect(conformFilter(960, 540, 30, 24)).toMatch(/,fps=30$/)
    expect(conformFilter(960, 540, 30, 30)).toMatch(/,fps=30$/)
    expect(conformFilter(960, 540, 30, null)).toMatch(/,fps=30$/)
  })
})

describe.skipIf(!ok)('conforming a clip', () => {
  it('gives the same pictures in either order: faster, slower, NTSC and variable-rate clips', () => {
    const cases: [string, string, number, string[]?][] = [
      ['100', '100', 30], ['24', '24', 30], ['5994', '60000/1001', 30], ['50to24', '50', 24000 / 1001],
      ['vfr', '60', 30, ['-vf', "select='lt(n,40)+not(mod(n,7))'", '-fps_mode', 'vfr']]
    ]
    for (const [name, rate, fps, extra] of cases) {
      const f = join(dir, `order-${name}.mp4`)
      make(f, rate, 2, extra)
      const early = pictures(f, conformFilter(96, 96, fps, 1000))
      expect(early.length, name).toBeGreaterThan(20)
      expect(early, name).toEqual(pictures(f, conformFilter(96, 96, fps, null)))
    }
  })

  it('stops after the frames asked for, which are the first of the whole', async () => {
    const src = join(dir, 'until.mp4')
    make(src, '60', 2)
    const { tools } = logged('ff-until')
    const size = { w: 160, h: 90 }
    expect((await conformVideo(tools, src, join(dir, 'whole.mp4'), size, 30)).frames).toBe(60)
    expect((await conformVideo(tools, src, join(dir, 'first.mp4'), size, 30, true, 'libx264', 31)).frames).toBe(31)
  })

  it('decodes on the card that encodes, and keeps NVENC when only its decoder fails', async () => {
    const src = join(dir, 'card.mp4')
    make(src, '60', 1)
    const size = { w: 160, h: 90 }
    for (const decodes of [true, false]) {
      const log = join(dir, `card-${decodes}.log`)
      const bin = join(dir, `ff-card-${decodes}`)
      // stands in for a card: NVENC's arguments make the file with x264, and the decoder fails when told to
      writeFileSync(bin, `#!/bin/sh\necho "$*" >> "${log}"\n${decodes ? '' : 'case "$*" in *"-hwaccel cuda"*) echo "no decoder" >&2; exit 1;; esac\n'}for a; do out="$a"; done\nexec ffmpeg -v error -y -i "${src}" -vf fps=30 "$out"\n`)
      chmodSync(bin, 0o755)
      const tools: Tools = { ffmpeg: bin, ffprobe: 'ffprobe', video: { preference: 'auto', encoder: 'h264_nvenc', reason: null } }
      expect(await conformVideo(tools, src, join(dir, `card-${decodes}.mp4`), size, 30)).toEqual({ frames: 30, encoder: 'h264_nvenc' })
      const runs = readFileSync(log, 'utf8').trim().split('\n')
      expect(runs).toHaveLength(decodes ? 1 : 2)
      expect(runs[0]).toMatch(/-hwaccel cuda -i .*h264_nvenc/)
      if (!decodes) expect(runs[1]).not.toContain('-hwaccel')
      expect(tools.video?.encoder).toBe('h264_nvenc')
    }
    // the CPU encoder never asks for a card
    const { tools, conforms } = logged('ff-cpu')
    await conformVideo(tools, src, join(dir, 'cpu.mp4'), size, 30)
    expect(conforms()[0]).not.toContain('-hwaccel')
  })

  it('a shared file outlives the name it was shared from', async () => {
    const a = join(dir, 'a.bin')
    const b = join(dir, 'b.bin')
    writeFileSync(a, 'picture')
    await sameFile(a, b)
    rmSync(a)
    expect(readFileSync(b, 'utf8')).toBe('picture')
    // a name already taken is replaced, through a copy
    writeFileSync(a, 'newer')
    await sameFile(a, b)
    expect(readFileSync(b, 'utf8')).toBe('newer')
  })
})

describe.skipIf(!ok)('a clip several scenes show', () => {
  it('is prepared once, whichever scenes show it and however Studio makes them', async () => {
    const { tools, conforms } = logged('ff-scenes')
    await film(tools, async (p, folder) => {
      plan(p, { rate: 30, scenes: [
        { id: 'a', file: 'clip.mp4', out_s: 1 },
        { id: 'b', file: 'clip.mp4', in_s: 1, out_s: 2 },
        { id: 'fast', file: 'clip.mp4', out_s: 2, ops: [{ op: 'speed', rate: 2 }] }
      ] })
      await cut(p, 90)
      expect(conforms()).toHaveLength(1)
      const s = p.view('', null).scenes
      const [a, b] = [s.a.renders.at(-1)!, s.b.renders.at(-1)!]
      expect(b.file).not.toBe(a.file)
      expect(statSync(b.file).ino).toBe(statSync(a.file).ino)
      // an audition added later, the first scene gone from the plan
      plan(p, { rate: 30, scenes: [{ id: 'later', file: 'clip.mp4', in_s: 0.5, out_s: 1.5 }] })
      await cut(p, 30)
      expect(conforms()).toHaveLength(1)
      // the same name with other footage is another clip
      make(join(folder, 'clip.mp4'), '50', 2)
      p.rescan()
      await until(() => p.view('', null).scenes.later.version === 2 && p.view('', null).scenes.later.renders.length === 2, 'the new clip prepared')
      expect(conforms()).toHaveLength(2)
    })
  }, 60_000)

  it('is prepared again for a plain shot when the file there came from another encoder', async () => {
    const { tools, conforms } = logged('ff-encoder')
    await film(tools, async p => {
      plan(p, { rate: 30, scenes: [{ id: 'a', file: 'clip.mp4', out_s: 1 }] })
      await cut(p, 30)
      // as if NVENC had made it before this session went to the CPU
      const st = (p as unknown as { s: { scenes: Record<string, { renders: { encoder: string }[] }> } }).s
      st.scenes.a.renders[0].encoder = 'h264_nvenc'
      plan(p, { rate: 30, scenes: [{ id: 'b', file: 'clip.mp4', out_s: 1 }] })
      await until(() => p.view('', null).scenes.b?.renders.length, 'b prepared')
      expect(conforms()).toHaveLength(2)
      expect(p.view('', null).scenes.b.renders[0].encoder).toBe('libx264')
    })
  }, 60_000)

  it('is made at full size once for an export, only as far as its shots go, with the Cut’s own frames', async () => {
    const { tools, conforms } = logged('ff-export')
    await film(tools, async (p, folder) => {
      p.setStage({ w: 160, h: 90 })
      plan(p, { rate: 30, scenes: [
        { id: 'a', file: 'clip.mp4', in_s: 0.1, out_s: 0.5 },
        { id: 'b', file: 'clip.mp4', in_s: 1, out_s: 1.7 }
      ] })
      const shown = await cut(p, 33)
      const before = conforms().length
      const dest = join(folder, 'export.mp4')
      const saved = await p.exportCut('working', dest, shown.key)
      expect(saved.done).toBe(true)
      expect(saved.fromPreview).toBeUndefined()
      const made = conforms().slice(before)
      expect(made).toHaveLength(1)
      expect(made[0]).toContain('-frames:v 51 ')
      // the stage is no wider than a preview, so the export's pictures are the Cut's, frame by frame but for encoding
      const psnr = spawnSync('ffmpeg', ['-i', dest, '-i', shown.file, '-lavfi', 'psnr', '-f', 'null', '-']).stderr.toString()
      expect(pictures(dest)).toHaveLength(33)
      expect(Number(/min:([\d.]+|inf)/.exec(psnr)![1].replace('inf', '99'))).toBeGreaterThan(30)
      expect(existsSync(join(folder, DATA_DIR, 'export'))).toBe(false)
    })
  }, 60_000)

  it('is made whole for an export when Studio makes one of its shots from it', async () => {
    const { tools, conforms } = logged('ff-export-made')
    await film(tools, async (p, folder) => {
      plan(p, { rate: 30, scenes: [
        { id: 'a', file: 'clip.mp4', out_s: 0.5 },
        { id: 'back', file: 'clip.mp4', in_s: 2, out_s: 3, ops: [{ op: 'reverse' }] }
      ] })
      const shown = await cut(p, 45)
      const before = conforms().length
      const saved = await p.exportCut('working', join(folder, 'export.mp4'), shown.key)
      expect(saved.done).toBe(true)
      expect(saved.fromPreview).toBeUndefined()
      const made = conforms().slice(before)
      expect(made).toHaveLength(1)
      expect(made[0]).not.toContain('-frames:v')
      expect(readdirSync(folder)).toContain('export.mp4')
    })
  }, 60_000)
})
