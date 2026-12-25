// The Cut's assembly is frame-exact: cuts and crossfades land on the frames
// the plan names, whatever the GOP boundaries (Eric, 2026-12-10: preview may
// differ from export in quality, never in editorial timing). Needs FFmpeg.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { MIX_RATE, assemble, clipFrames, conform, cutKey, encodeArgs, layout, mixFilter, probeFrames, type Tools } from '../src/main/studio/media'

const FPS = 30
const ENCODE = encodeArgs(FPS)

const has = (cmd: string) => {
  try {
    execFileSync(cmd, ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const tools: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }
const dir = mkdtempSync(join(tmpdir(), 'studio-media-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const clip = (name: string, color: string, frames: number) => {
  const f = join(dir, name)
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=64x36:r=${FPS}`, '-frames:v', String(frames), ...ENCODE, '-y', f])
  return f
}
const rgbAt = (file: string, n: number) => {
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${n})`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
  const mid = (18 * 64 + 32) * 3
  return [raw[mid], raw[mid + 1], raw[mid + 2]]
}

describe.skipIf(!has('ffmpeg') || !has('ffprobe'))('Cut assembly', () => {
  it('cuts and crossfades on the exact frames of the plan', async () => {
    const red = clip('red.mp4', 'red', 60)
    const blue = clip('blue.mp4', 'blue', 60)
    const items = [
      { file: red, in: 7, out: 52 },
      { file: blue, in: 3, out: 40, xfadeIn: 6 }
    ]
    const { starts, frames } = layout(items)
    expect(starts).toEqual([0, 39])
    expect(frames).toBe(45 + 37 - 6)
    const a = await assemble(tools, join(dir, 'parts'), join(dir, 'cuts'), items, null)
    expect(a.frames).toBe(frames)
    expect(await probeFrames(tools, a.file)).toBe(frames)
    const [r1, , b1] = rgbAt(a.file, 38)
    expect(r1).toBeGreaterThan(200)
    expect(b1).toBeLessThan(60)
    const [r2, , b2] = rgbAt(a.file, 39 + 6)
    expect(r2).toBeLessThan(60)
    expect(b2).toBeGreaterThan(200)
    // halfway through the crossfade it is neither
    const [r3, , b3] = rgbAt(a.file, 39 + 3)
    expect(r3).toBeGreaterThan(60)
    expect(b3).toBeGreaterThan(60)
    expect((await assemble(tools, join(dir, 'parts'), join(dir, 'cuts'), items, null)).reused).toBe(true)
  }, 60_000)

  it('names a vanished sound apart from a changed one mid-mix, discarding the preview either way', async () => {
    const shot = clip('red-sound.mp4', 'red', 30)
    const song = join(dir, 'sound.wav')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=300:d=1', '-y', song])
    const items = [{ file: shot, in: 0, out: 30 }]
    const parts = join(dir, 'parts-sound')
    const cuts = join(dir, 'cuts-sound')
    for (const [drift, message] of [['unavailable', 'became unavailable'], ['changed', 'changed during'], ['unstable', 'could not be read']] as const) {
      const audio = { identity: `probe-${drift}`, status: async () => drift }
      const out = join(cuts, `cut-${cutKey(items, song, 0, FPS, undefined, audio.identity)}.mp4`)
      await expect(assemble(tools, parts, cuts, items, song, 0, FPS, undefined, audio)).rejects.toThrow(message)
      expect(existsSync(out)).toBe(false)
      expect(existsSync(out + '.tmp.mp4')).toBe(false)
    }
  }, 60_000)

  it('re-encodes a shot made with another encoder instead of copying its GOPs into the Cut', async () => {
    const red = clip('red-mixed.mp4', 'red', 60)
    // the shot was made with the hardware encoder, this session encodes with the CPU one
    const items = [{ file: red, in: 0, out: 45, encoded: 'h264_nvenc' as const }]
    const parts = join(dir, 'parts-mixed')
    const cuts = join(dir, 'cuts-mixed')
    const a = await assemble(tools, parts, cuts, items, null)
    // its own GOPs are not copied next to this Cut's edges: the whole span is encoded again with the Cut's encoder
    expect(existsSync(join(parts, 'red-mixed.mp4.libx264.gops'))).toBe(false)
    expect(readdirSync(parts).some(f => f.includes('_libx264_'))).toBe(true)
    expect(await probeFrames(tools, a.file)).toBe(45)
  }, 60_000)

  it('conforms a 24 fps clip to Studio frames without changing its length', async () => {
    const src = join(dir, 'shot24.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x240:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', src])
    const out = join(dir, 'shot24-conformed.mp4')
    expect(await conform(tools, src, out, { w: 1920, h: 1080 }, FPS)).toBe(2 * FPS)
    const dims = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', out]).toString().trim()
    expect(dims).toBe('960,540')
    const [png] = await clipFrames(tools, src, [1], { size: { w: 1920, h: 1080 }, box: [100, 100, 200, 100], scale: 0.25 })
    expect(png.subarray(1, 4).toString()).toBe('PNG')
    const [jpg] = await clipFrames(tools, src, [0.5], { size: { w: 1920, h: 1080 }, jpeg: true, scale: 0.25 })
    expect(jpg[0]).toBe(0xff)
  }, 60_000)
})

it('makes a new Cut key when the music file is replaced at the same path', () => {
  const song = join(dir, 'song.wav')
  writeFileSync(song, 'mix one')
  const items = [{ file: '/x/a.mp4', in: 0, out: 30 }]
  const k1 = cutKey(items, song)
  writeFileSync(song, 'mix number two')
  utimesSync(song, new Date(), new Date(Date.now() + 5000))
  expect(cutKey(items, song)).not.toBe(k1)
  expect(cutKey(items, null)).toBe(cutKey(items, null))
  // a mix carries the renderer's version, so a Cut cached by an earlier renderer gets a fresh key
  const mix = { clips: [{ file: song, start: 10 }] }
  const fresh = cutKey(items, song, 0, 24, mix)
  expect(fresh).toBe(cutKey(items, song, 0, 24, { clips: [{ file: song, start: 10 }] }))
  expect(cutKey(items, song, 0, 24)).not.toBe(fresh)
})

it('gives a Cut another key when the encoder changes', () => {
  const items = [{ file: '/x/a.mp4', in: 0, out: 30 }]
  // a Cut is one encoder's work: the same shots encoded by another one are another Cut
  expect(cutKey(items, null, 0, 30, undefined, undefined, 'libx264')).not.toBe(cutKey(items, null, 0, 30, undefined, undefined, 'h264_nvenc'))
})

it('delays sounds by samples, not whole milliseconds', () => {
  const clip = (start: number) => mixFilter(false, { clips: [{ file: 'hit.wav', start }] }, 40, 24)
  // 24 fps frame 890 is 37.083333 s: 1,780,000 samples at 48 kHz (37,083 ms was 1,779,984)
  expect(clip(890)).toContain('adelay=delays=1780000S:all=1')
  expect(clip(890)).not.toContain('delays=37083')
  expect(clip(0)).not.toContain('adelay')
  // fractional rates: 23.976 fps (24000/1001) is 2002 samples a frame; 29.97 fps (30000/1001) is 1601.6
  expect(mixFilter(false, { clips: [{ file: 'hit.wav', start: 37 }] }, 40, 24000 / 1001)).toContain('adelay=delays=74074S:all=1')
  expect(mixFilter(false, { clips: [{ file: 'hit.wav', start: 61 }] }, 40, 30000 / 1001)).toContain('adelay=delays=97698S:all=1')
})

describe.skipIf(!has('ffmpeg'))('sample-accurate sound placement', () => {
  // One non-zero sample in a plain PCM WAV (no encoder, so the impulse's place is the filter's alone).
  const impulseAt = (rate: number) => {
    const f = join(dir, `impulse-${rate}.wav`)
    const samples = Math.round(rate / 10)
    const wav = Buffer.alloc(44 + samples * 2)
    wav.write('RIFF', 0)
    wav.writeUInt32LE(36 + samples * 2, 4)
    wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16)
    wav.writeUInt16LE(1, 20)
    wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(rate, 24)
    wav.writeUInt32LE(rate * 2, 28)
    wav.writeUInt16LE(2, 32)
    wav.writeUInt16LE(16, 34)
    wav.write('data', 36)
    wav.writeUInt32LE(samples * 2, 40)
    wav.writeInt16LE(12000, 44)
    writeFileSync(f, wav)
    return f
  }
  const impulse = impulseAt(MIX_RATE)
  const firstSample = (start: number, fps: number, len: number, file = impulse) => {
    const pcm = execFileSync('ffmpeg', [
      '-v', 'error', '-i', file, '-i', file, '-filter_complex', mixFilter(false, { clips: [{ file, start }] }, len, fps),
      '-map', '[mix]', '-f', 's16le', '-'
    ], { maxBuffer: len * MIX_RATE * 4 + 1024 })
    for (let i = 0; i + 1 < pcm.length / 2; i++) if (pcm.readInt16LE(i * 2) !== 0) return Math.floor(i / 2)
    return -1
  }
  it('lands frame 890 at 24 fps on sample 1,780,000', () => {
    expect(firstSample(890, 24, 38)).toBe(1_780_000)
  }, 60_000)
  it('lands fractional frame rates on their own exact sample', () => {
    // 23.976 fps (24000/1001) is 2002 samples a frame: frame 890 is 1,781,780 samples
    expect(firstSample(890, 24000 / 1001, 38)).toBe(890 * 2002)
    // 29.97 fps (30000/1001): 890 * 48000 / (30000/1001) = 1,425,424 samples
    expect(firstSample(890, 30000 / 1001, 38)).toBe(Math.round((890 * MIX_RATE * 1001) / 30000))
  }, 60_000)
  it('conforms a 44.1 kHz sound to the 48 kHz mix before delaying it by samples', () => {
    // the resampler runs before adelay, so the impulse still starts on sample 1,780,000 at 48 kHz
    expect(firstSample(890, 24, 38, impulseAt(44100))).toBe(1_780_000)
  }, 60_000)
})
