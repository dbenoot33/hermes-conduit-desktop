/**
 * CollaborativeIA Studio's media work, all through FFmpeg: encoding a scene's frames,
 * assembling a Cut frame-exactly, one exact frame of a file, loudness for the
 * music lane. Kept free of Electron so it is tested on its own.
 *
 * Timing in a Cut is exactly the timing of its scenes (Eric, 2026-12-10:
 * preview may differ from export in resolution and quality, never in
 * editorial timing). Every scene render is encoded with a fixed GOP and no
 * B-frames, so a Cut is whole GOPs copied byte for byte, plus re-encoded
 * partial GOPs at in and out points, plus crossfades rendered as pieces of
 * their own, joined with the concat demuxer.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { availableParallelism } from 'node:os'
import { existsSync, linkSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { Writable } from 'node:stream'
import { STRIP_H, STRIP_W, type EncoderPreference, type Param, type VideoEncoder, type VideoEncoding } from '../../shared/studio'

/** Frames per GOP: the smallest piece a Cut copies untouched. */
export const GOP = 15

/** A frame rate as FFmpeg reads it: NTSC's exactly (24000/1001), the rest as whole numbers. */
export function rateArg(fps: number): string {
  const ntsc = Math.round(fps * 1.001)
  return Number.isInteger(fps) ? String(fps) : Math.abs(fps - (ntsc * 1000) / 1001) < 1e-6 ? `${ntsc * 1000}/1001` : fps.toFixed(6)
}

/** The hardware encoder Studio uses when the computer can encode with it (NVIDIA NVENC). */
export const HARDWARE_ENCODER = 'h264_nvenc' as const

/**
 * How every Studio render and Cut piece is encoded, at the Cut's frame rate: fixed GOP and no B-frames, so a Cut is
 * whole GOPs copied byte for byte. x264 and NVENC keep that shape with their own options: x264 gets its CRF and
 * keyframe controls, NVENC its constant-quality VBR and forced IDR keyframes, never the x264 flags it would reject.
 */
export function encodeArgs(fps: number, encoder: VideoEncoder = 'libx264'): string[] {
  if (encoder === HARDWARE_ENCODER)
    return [
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      '-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '20', '-b:v', '0', '-pix_fmt', 'yuv420p',
      '-r', rateArg(fps), '-g', String(GOP), '-bf', '0', '-no-scenecut', '1', '-forced-idr', '1'
    ]
  return [
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-r', rateArg(fps), '-g', String(GOP), '-keyint_min', String(GOP), '-sc_threshold', '0', '-bf', '0'
  ]
}

export interface Tools {
  ffmpeg: string
  ffprobe: string
  /** The encoder this computer encodes with now (resolved when FFmpeg is found), and the reason for a CPU fallback. */
  video?: VideoEncoding
}

/** The encoder these tools encode with now; CPU until a hardware encoder was proven to work. */
export function videoEncoder(tools: Tools): VideoEncoder {
  return tools.video?.encoder ?? 'libx264'
}

/** A one-line reason from an FFmpeg failure, short enough for Studio's status line. */
function shortReason(e: unknown): string {
  const raw = String((e as Error)?.message ?? e).replace(/^FFmpeg stopped \(\d+\):\s*/, '')
  const line = raw.split('\n').map(x => x.trim()).find(Boolean) ?? 'FFmpeg failed'
  return line.length > 180 ? line.slice(0, 177) + '…' : line
}

const probes = new Map<string, { ok: boolean; reason: string | null }>()

/**
 * Whether this computer can really encode with NVENC: FFmpeg listing an encoder says nothing about the driver and
 * card, so a tiny actual encode decides it. Cached per FFmpeg binary for this process; a failure is remembered as
 * the fallback reason.
 */
export async function probeHardwareEncoder(tools: Tools): Promise<{ ok: boolean; reason: string | null }> {
  const cached = probes.get(tools.ffmpeg)
  if (cached) return cached
  let res: { ok: boolean; reason: string | null }
  try {
    await ffSlot(() =>
      ffNow(tools, ['-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30', '-frames:v', '3', ...encodeArgs(30, HARDWARE_ENCODER), '-an', '-f', 'null', '-'])
    )
    res = { ok: true, reason: null }
  } catch (e) {
    res = { ok: false, reason: shortReason(e) }
  }
  probes.set(tools.ffmpeg, res)
  return res
}

/**
 * The encoder Studio encodes with for `preference`: CPU when asked; Auto and GPU use NVENC only after the probe
 * proves it encodes, and otherwise fall back to x264 with the reason shown in Studio.
 */
export async function resolveVideoEncoding(tools: Tools, preference: EncoderPreference): Promise<VideoEncoding> {
  if (preference === 'cpu') return { preference, encoder: 'libx264', reason: null }
  // an explicit GPU choice probes again: a driver that failed once may work now, and the choice should not stay stuck
  if (preference === 'gpu') probes.delete(tools.ffmpeg)
  const probe = await probeHardwareEncoder(tools)
  if (probe.ok) return { preference, encoder: HARDWARE_ENCODER, reason: null }
  return { preference, encoder: 'libx264', reason: probe.reason ?? 'NVENC is not available' }
}

/** The encoder changed while a run was under way: what it made would mix two encoders, so it is not kept. */
export function encoderChanged(): Error {
  return Object.assign(new Error('The video encoder changed while this ran'), { code: 'encoder_changed' })
}

/** Switches these tools to x264 after a hardware encode failed, so the rest of the session uses CPU and Studio shows why. */
export function fallBackToCpu(tools: Tools, why: unknown): void {
  const cur = tools.video ?? { preference: 'auto' as const, encoder: 'libx264' as const, reason: null }
  if (cur.encoder === 'libx264') return
  const reason = shortReason(why)
  tools.video = { preference: cur.preference, encoder: 'libx264', reason }
  probes.set(tools.ffmpeg, { ok: false, reason })
}

/**
 * How many FFmpeg runs (FFprobe's included, and a compose as one) go at once in this process, across every film it
 * has open: each production renders one scene at a time, but the host's engine opens every film it keeps and each
 * starts its own (notifier#1569). The rest wait their turn, first come first served.
 */
export const FF_SLOTS = Math.max(2, Math.min(3, Math.floor(availableParallelism() / 2)))
let ffBusy = 0
const ffWaiting: (() => void)[] = []

/**
 * Runs `run` in one of the FF_SLOTS. Whatever runs in a slot spawns FFmpeg itself and never waits on another slot,
 * so a full set of slots always finishes.
 */
export async function ffSlot<T>(run: () => Promise<T>): Promise<T> {
  if (ffBusy < FF_SLOTS) ffBusy++
  else await new Promise<void>(r => ffWaiting.push(r))
  try {
    return await run()
  } finally {
    // handed on whole to the next in line, or given back
    const next = ffWaiting.shift()
    if (next) next()
    else ffBusy--
  }
}

/** Runs FFmpeg; `input` writes its stdin (frames), and the promise settles when FFmpeg exits. */
export function ff(tools: Tools, args: string[], input?: (stdin: Writable) => void | Promise<void>): Promise<void> {
  return ffSlot(() => ffNow(tools, args, input))
}

/**
 * Runs an encode whose arguments depend on the encoder: if the hardware encoder fails, Studio switches to CPU
 * (fallBackToCpu, so the status line says why) and runs the same work again with x264.
 *
 * `enc` pins the encoder for a run that must not change under it (a Cut's pieces, one encoder for the whole Cut).
 * The error says which encoder actually failed, so a caller doesn't blame the hardware one for a CPU run.
 * Returns the encoder that made the file: `enc` when it worked, x264 when the hardware run fell back to CPU.
 */
async function ffVideo(tools: Tools, build: (encoder: VideoEncoder) => string[], enc = videoEncoder(tools)): Promise<VideoEncoder> {
  try {
    await ff(tools, build(enc))
    return enc
  } catch (e) {
    if (enc === 'libx264') throw Object.assign(e as Error, { encoder: 'libx264' })
    // only a CPU run that works proves the hardware encoder was what failed; a second failure is the real error
    try {
      await ff(tools, build('libx264'))
    } catch (cpuError) {
      throw Object.assign(cpuError as Error, { encoder: 'libx264' })
    }
    fallBackToCpu(tools, e)
    return 'libx264'
  }
}

function ffNow(tools: Tools, args: string[], input?: (stdin: Writable) => void | Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: [input ? 'pipe' : 'ignore', 'ignore', 'pipe'], windowsHide: true })
    let err = ''
    p.stderr?.on('data', d => (err += String(d)))
    p.on('error', reject)
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`FFmpeg stopped (${code}): ${err.slice(-400).trim()}`))))
    if (input && p.stdin) void input(p.stdin)
  })
}

function capture(cmd: string, args: string[]): Promise<Buffer> {
  return ffSlot(() => captureNow(cmd, args))
}

function captureNow(cmd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out: Buffer[] = []
    let err = ''
    p.stdout.on('data', d => out.push(d))
    p.stderr.on('data', d => (err += String(d)))
    p.on('error', reject)
    p.on('close', code => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(err.slice(-300).trim() || `exit ${code}`))))
  })
}

/** A file's sound as mono 32-bit float samples at the rate given. */
export async function decodeMono(tools: Tools, file: string, rate: number, span?: { from: number; seconds: number }): Promise<Float32Array> {
  const window = span ? ['-ss', String(span.from), '-t', String(span.seconds)] : []
  const b = await capture(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...window, '-i', file, '-vn', '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-'])
  const out = new Float32Array(b.length >> 2)
  for (let i = 0; i < out.length; i++) out[i] = b.readFloatLE(i * 4)
  return out
}

/** How many video frames a file has (counted, not estimated). */
export async function probeFrames(tools: Tools, file: string): Promise<number> {
  const out = await capture(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file])
  const n = parseInt(String(out), 10)
  if (!(n >= 0)) throw new Error('FFprobe could not count the frames')
  return n
}

/** How long a file plays, in seconds. */
export async function probeSeconds(tools: Tools, file: string): Promise<number> {
  const out = await capture(tools.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file])
  const n = parseFloat(String(out))
  if (!(n > 0)) throw new Error('FFprobe could not read how long it is')
  return n
}

/** A video's own frame rate (its first video stream's), or null for audio or a rate FFprobe can't tell. */
export async function probeRate(tools: Tools, file: string): Promise<number | null> {
  const out = String(await capture(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate', '-of', 'csv=p=0', file])).trim()
  const [n, d] = out.split('/').map(Number)
  const r = d ? n / d : n
  return r > 0 && r < 1000 ? Math.round(r * 1e6) / 1e6 : null
}

/** How many frames a second a video really holds, on average (a variable-rate one's too), or null when FFprobe can't tell. */
async function averageRate(tools: Tools, file: string): Promise<number | null> {
  try {
    const out = String(await capture(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=avg_frame_rate', '-of', 'csv=p=0', file])).trim()
    const [n, d] = out.split('/').map(Number)
    return n > 0 && d > 0 ? n / d : null
  } catch {
    return null
  }
}

/** The version line of a tool, or null when it doesn't run. */
export async function toolVersion(cmd: string): Promise<string | null> {
  try {
    return String(await capture(cmd, ['-version'])).split('\n')[0]?.trim() || null
  } catch {
    return null
  }
}

/** Encoder for one scene render: write JPEG frames to `frame`, then `finish`. `enc` pins the encoder that makes it. */
export function encoder(tools: Tools, out: string, size: { w: number; h: number }, fps: number, enc: VideoEncoder = videoEncoder(tools)) {
  let stdin: Writable | null = null
  let ready!: () => void
  const started = new Promise<void>(r => (ready = r))
  const done = ff(tools, ['-f', 'image2pipe', '-framerate', rateArg(fps), '-c:v', 'mjpeg', '-i', '-', '-vf', `scale=${size.w}:${size.h}:out_color_matrix=bt709`, ...encodeArgs(fps, enc), '-an', '-movflags', '+faststart', out], s => {
    stdin = s
    // FFmpeg gone mid-render: `done` says why, a write to it never throws
    s.on('error', () => {})
    ready()
  }).catch(e => {
    // this run was encoding with `enc`: a failure here is the encoder's, not a decode's
    throw Object.assign(e as Error, { encoder: enc })
  })
  done.catch(() => {})
  // an FFmpeg that never started (no such command) settles `done` without opening stdin
  const opened = Promise.race([started, done.then(() => {}, () => {})])
  return {
    async frame(jpeg: Buffer) {
      await opened
      if (!stdin) return void (await done)
      // a dead FFmpeg never drains: its exit fails the frame instead of leaving the render waiting
      if (!stdin!.write(jpeg)) await Promise.race([new Promise(r => stdin!.once('drain', r)), done])
    },
    async finish() {
      await opened
      stdin?.end()
      await done
    },
    async abort() {
      await opened
      stdin?.destroy()
      await done.catch(() => {})
    }
  }
}

/** Preview renders are at most this wide; the Cut may differ from export in size, never in timing. */
export const PREVIEW_W = 960

/** The size a preview render of a `size` frame is encoded at; `full` keeps the frame's own size (an export). */
export function previewSize(size: { w: number; h: number }, full = false): { w: number; h: number } {
  const w = Math.min(full ? size.w : PREVIEW_W, size.w) & ~1
  return { w, h: Math.round((size.h * w) / size.w) & ~1 }
}

/** Fits any picture into a w×h frame, letterboxed, keeping its own timing. */
const fit = (w: number, h: number) => `scale=${w}:${h}:force_original_aspect_ratio=decrease:out_color_matrix=bt709,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1`

/**
 * A clip as a Cut can use it: the Cut's frame rate and GOP, the preview size,
 * no sound. The fps filter keeps the clip's timing (a 24 fps shot stays as
 * long in a 30 fps Cut), so a second on the Stage is a second on the Cut; at
 * the clip's own rate every frame is kept as it is.
 */
export async function conform(tools: Tools, src: string, out: string, size: { w: number; h: number }, fps: number, full = false, enc?: VideoEncoder, until?: number): Promise<number> {
  return (await conformVideo(tools, src, out, size, fps, full, enc, until)).frames
}

/**
 * The filters a clip is conformed with. The rate filter picks frames by their time and never touches a picture, so
 * either order gives the same frames: it goes wherever fewer frames are left to scale. A 100 fps clip in a 30 fps Cut
 * drops its extra frames first (half the work, #2680); a slower clip is scaled before its frames are repeated.
 */
export function conformFilter(w: number, h: number, fps: number, sourceRate: number | null): string {
  const rate = `fps=${rateArg(fps)}`
  return sourceRate !== null && sourceRate > fps ? `${rate},${fit(w, h)}` : `${fit(w, h)},${rate}`
}

/**
 * Like conform, and says which encoder made the file: `enc` pinned at the start of the run, or x264 when the hardware
 * run fell back to CPU. `until` stops after that many of its frames, for an export that uses no more of the clip.
 */
export async function conformVideo(tools: Tools, src: string, out: string, size: { w: number; h: number }, fps: number, full = false, enc = videoEncoder(tools), until?: number): Promise<{ frames: number; encoder: VideoEncoder }> {
  const p = previewSize(size, full)
  const tmp = out + '.part.mp4'
  const vf = conformFilter(p.w, p.h, fps, await averageRate(tools, src))
  let used: VideoEncoder
  try {
    const args = (e: VideoEncoder) => ['-i', src, '-map', '0:v:0', '-vf', vf, ...encodeArgs(fps, e), ...(until ? ['-frames:v', String(until)] : []), '-an', '-movflags', '+faststart', tmp]
    // A card that encodes also decodes: the same pictures for about a tenth of the CPU's work (#2680, measured on
    // NVENC). They are scaled here all the same, since the card scales to other pixels. FFmpeg itself decodes on the
    // CPU what the card can't; a run that fails for any other reason goes again without the card's decoder, so the
    // encoder is only blamed for what it did.
    const onCard = enc === HARDWARE_ENCODER && (await ff(tools, ['-hwaccel', 'cuda', ...args(enc)]).then(() => true, () => false))
    used = onCard ? enc : await ffVideo(tools, args, enc)
    renameSync(tmp, out)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
  return { frames: await probeFrames(tools, out), encoder: used }
}

/**
 * The file `from` under a second name: a hard link, which takes no time or room, or a copy where the disk has none.
 * Studio never writes into a finished render, it replaces it, so removing or remaking either name leaves the other.
 */
export async function sameFile(from: string, to: string): Promise<void> {
  try {
    linkSync(from, to)
    return
  } catch {
    /* another disk, or one without hard links (exFAT) */
  }
  const tmp = to + '.part.mp4'
  try {
    await copyFile(from, tmp)
    renameSync(tmp, to)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

/** Pictures of a clip at exact times (seconds), at the production's frame size, a region outlined in red. */
export async function clipFrames(tools: Tools, src: string, times: number[], o: { size: { w: number; h: number }; box?: number[] | null; scale?: number; jpeg?: boolean }): Promise<Buffer[]> {
  const w = Math.round(o.size.w * (o.scale ?? 1)) & ~1
  const h = Math.round(o.size.h * (o.scale ?? 1)) & ~1
  const k = w / o.size.w
  const b = o.box?.map(x => Math.round(x * k))
  const mark = b ? `,drawbox=x=${b[0]}:y=${b[1]}:w=${b[2]}:h=${b[3]}:color=0xff3b6b:t=${Math.max(2, Math.round(4 * k))}` : ''
  const out: Buffer[] = []
  for (const t of times) {
    out.push(
      await capture(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', Math.max(0, t).toFixed(6), '-i', src, '-frames:v', '1', '-vf', fit(w, h) + mark, '-f', 'image2pipe', '-c:v', o.jpeg ? 'mjpeg' : 'png', ...(o.jpeg ? ['-q:v', '3'] : []), '-'])
    )
  }
  return out
}

// ---- assembly

async function gops(tools: Tools, dir: string, src: string, enc: VideoEncoder): Promise<string> {
  const d = join(dir, basename(src, '.mp4') + '.' + enc + '.gops')
  if (existsSync(join(d, 'done'))) return d
  mkdirSync(d, { recursive: true })
  // only keyframes up to the clip's length: a Windows command line stops at 32k characters
  const n = await probeFrames(tools, src)
  const at: number[] = []
  for (let i = GOP; i < n; i += GOP) at.push(i)
  await ff(tools, ['-i', src, '-c', 'copy', '-an', '-f', 'segment', '-segment_format', 'mp4', '-reset_timestamps', '1', ...(at.length ? ['-segment_frames', at.join(',')] : []), join(d, '%05d.mp4')])
  writeFileSync(join(d, 'done'), '')
  return d
}

/** Frames [a, b) of src, exactly, re-encoded. */
async function reencode(tools: Tools, dir: string, src: string, a: number, b: number, fps: number, enc: VideoEncoder): Promise<string> {
  // the piece's name says the encoder that made it: another encoder's piece is another file
  const name = (e: VideoEncoder) => `${basename(src, '.mp4')}_${e}_${a}_${b}.mp4`
  const out = join(dir, name(enc))
  if (existsSync(out)) return out
  const g0 = Math.floor(a / GOP) * GOP
  let used: VideoEncoder
  try {
    used = await ffVideo(tools, e => ['-ss', (g0 / fps).toFixed(6), '-i', src, '-vf', `trim=start_frame=${a - g0}:end_frame=${b - g0},setpts=PTS-STARTPTS`, ...encodeArgs(fps, e), '-an', join(dir, name(e) + '.tmp.mp4')], enc)
  } catch (e) {
    // a failed hardware attempt leaves no partial file behind under its own name
    for (const x of new Set<VideoEncoder>([enc, 'libx264'])) rmSync(join(dir, name(x) + '.tmp.mp4'), { force: true })
    throw e
  }
  // the hardware attempt that fell back left its partial file behind too
  if (used !== enc) rmSync(join(dir, name(enc) + '.tmp.mp4'), { force: true })
  const final = join(dir, name(used))
  renameSync(final + '.tmp.mp4', final)
  return final
}

async function pieces(tools: Tools, dir: string, src: string, a: number, b: number, fps: number, enc: VideoEncoder, encoded?: VideoEncoder): Promise<string[]> {
  if (b <= a) return []
  // A shot made with another encoder can't be copied into this Cut: its GOPs and this Cut's edges would differ.
  // The whole span is encoded again with the Cut's encoder instead.
  if (encoded && encoded !== enc) return [await reencode(tools, dir, src, a, b, fps, enc)]
  const k0 = Math.ceil(a / GOP) * GOP
  const k1 = Math.floor(b / GOP) * GOP
  if (k0 >= k1) return [await reencode(tools, dir, src, a, b, fps, enc)]
  const d = await gops(tools, dir, src, enc)
  const out: string[] = []
  if (a < k0) out.push(await reencode(tools, dir, src, a, k0, fps, enc))
  for (let i = k0 / GOP; i < k1 / GOP; i++) out.push(join(d, String(i).padStart(5, '0') + '.mp4'))
  if (k1 < b) out.push(await reencode(tools, dir, src, k1, b, fps, enc))
  return out
}

async function crossfade(tools: Tools, dir: string, sx: string, bx: number, sy: string, cy: number, n: number, fps: number, enc: VideoEncoder): Promise<string> {
  const name = (e: VideoEncoder) => `x_${basename(sx, '.mp4')}_${bx}_${basename(sy, '.mp4')}_${cy}_${n}_${e}.mp4`
  const out = join(dir, name(enc))
  if (existsSync(out)) return out
  const ax = await reencode(tools, dir, sx, bx - n, bx, fps, enc)
  const ay = await reencode(tools, dir, sy, cy, cy + n, fps, enc)
  let used: VideoEncoder
  try {
    used = await ffVideo(tools, e => ['-i', ax, '-i', ay, '-filter_complex', `[0:v][1:v]xfade=transition=fade:duration=${(n / fps).toFixed(6)}:offset=0,trim=end_frame=${n}`, ...encodeArgs(fps, e), '-an', join(dir, name(e) + '.tmp.mp4')], enc)
  } catch (e) {
    // a failed hardware attempt leaves no partial file behind under its own name
    for (const x of new Set<VideoEncoder>([enc, 'libx264'])) rmSync(join(dir, name(x) + '.tmp.mp4'), { force: true })
    throw e
  }
  // the hardware attempt that fell back left its partial file behind too
  if (used !== enc) rmSync(join(dir, name(enc) + '.tmp.mp4'), { force: true })
  const final = join(dir, name(used))
  renameSync(final + '.tmp.mp4', final)
  return final
}

export interface AssemblyItem {
  file: string
  /** First frame used, and the frame after the last one. */
  in: number
  out: number
  /** Frames this item crossfades over the one before it. */
  xfadeIn?: number
  /** The encoder its file was made with; absent means the Cut's own (a file Studio made in this run). */
  encoded?: VideoEncoder
}

/** Where each item starts in the Cut, and how long the Cut is, in frames. */
export function layout(items: Pick<AssemblyItem, 'in' | 'out' | 'xfadeIn'>[]): { starts: number[]; frames: number } {
  const starts: number[] = []
  let f = 0
  for (const it of items) {
    f -= it.xfadeIn || 0
    starts.push(f)
    f += it.out - it.in
  }
  return { starts, frames: f }
}

/** A sound under the Cut, placed: from `start` (the Cut's frame), its file's in to out seconds, its level and fades. */
export interface SoundClip {
  file: string
  start: number
  in?: number
  out?: number
  /** dB, a constant or keys from the sound's own start. */
  gain?: Param
  fadeIn?: number
  fadeOut?: number
}

/** The music's level and fades (seconds), and the sounds under the Cut. */
export interface Mix {
  /** dB, a constant or keys from the Cut's first frame. */
  musicGain?: Param
  musicFadeIn?: number
  musicFadeOut?: number
  clips?: SoundClip[]
}

const mixed = (m: Mix | undefined): boolean => !!m && (!!m.musicGain || !!m.musicFadeIn || !!m.musicFadeOut || !!m.clips?.length)

/** What a Cut is made of; the music by its file's size and time too, so a new mix at the same path is a new Cut. */
export function cutKey(items: AssemblyItem[], music: string | null, musicIn = 0, fps = 30, mix?: Mix, audio?: string, encoder: VideoEncoder = 'libx264'): string {
  return createHash('sha1')
    .update(
      JSON.stringify([
        items.map(i => [basename(i.file), i.in, i.out, i.xfadeIn || 0]),
        music || '',
        musicStamp(music),
        // A replacement can keep both the file size and modification time. Don't reuse its predecessor's preview.
        ...(audio ? [audio] : []),
        ...(music && musicIn > 0 ? [musicIn] : []),
        ...(fps !== 30 ? [rateArg(fps)] : []),
        // A Cut is one encoder's work: the same shots with another encoder are another Cut.
        { encoder },
        // a Cut without sounds or levels keeps the key it had before they could be set; the mix renderer's version
        // gives a cut made by an earlier renderer (millisecond-rounded delays) a new key so it is assembled again
        ...(mixed(mix) ? [{ render: 'adelay-samples-1' }, { ...mix, clips: mix!.clips?.map(c => ({ ...c, file: c.file, stamp: musicStamp(c.file) })) }] : [])
      ])
    )
    .digest('hex')
    .slice(0, 12)
}

/** An ease as an FFmpeg expression of u (0..1). */
function easeExpr(e: string | undefined, u: string): string {
  switch (e) {
    case 'hold':
      return '0'
    case 'easeIn':
      return `pow(${u},3)`
    case 'easeOut':
      return `(1-pow(1-${u},3))`
    case 'easeInOut':
      return `if(lt(${u},0.5),4*pow(${u},3),1-pow(2-2*${u},3)/2)`
    default:
      return u
  }
}

/** A level in dB as FFmpeg's volume filter: a constant, or its keys eased frame by frame over the sound's own time. */
export function volumeFilter(gain: Param | undefined): string {
  if (gain === undefined || gain === 0) return ''
  if (typeof gain === 'number') return `volume=${gain}dB`
  const k = gain
  const n = (x: number) => +x.toFixed(6)
  let expr = String(n(k[k.length - 1].v))
  for (let i = k.length - 1; i > 0; i--) {
    const a = k[i - 1]
    const b = k[i]
    const u = `((t-${n(a.t)})/${n(b.t - a.t)})`
    expr = `if(lt(t,${n(b.t)}),${n(a.v)}+${n(b.v - a.v)}*${easeExpr(a.ease, u)},${expr})`
  }
  expr = `if(lt(t,${n(k[0].t)}),${n(k[0].v)},${expr})`
  return `volume=volume='pow(10,(${expr})/20)':eval=frame`
}

/** The sample rate every sound under the Cut is mixed at; `aformat` brings each into it before its delay. */
export const MIX_RATE = 48000

/** The filter that mixes the music and the sounds under a Cut `len` seconds long; the inputs from 1 on. */
export function mixFilter(music: boolean, mix: Mix | undefined, len: number, fps: number): string {
  const chains: string[] = []
  const fmt = `aformat=sample_rates=${MIX_RATE}:channel_layouts=stereo`
  const fades = (fi: number | undefined, fo: number | undefined, d: number) =>
    [fi ? `afade=t=in:st=0:d=${fi.toFixed(3)}` : '', fo ? `afade=t=out:st=${Math.max(0, d - fo).toFixed(3)}:d=${fo.toFixed(3)}` : ''].filter(Boolean)
  let i = 1
  if (music) {
    chains.push(`[${i}:a]${[fmt, volumeFilter(mix?.musicGain), ...fades(mix?.musicFadeIn, mix?.musicFadeOut, len)].filter(Boolean).join(',')}[s${i}]`)
    i++
  }
  for (const c of mix?.clips ?? []) {
    const at = c.start / fps
    const d = c.out !== undefined ? c.out - (c.in ?? 0) : Math.max(0, len - at)
    chains.push(
      `[${i}:a]${[
        `atrim=start=${(c.in ?? 0).toFixed(6)}${c.out !== undefined ? `:end=${c.out.toFixed(6)}` : ''}`,
        'asetpts=PTS-STARTPTS',
        fmt,
        volumeFilter(c.gain),
        ...fades(c.fadeIn, c.fadeOut, d),
        // samples, not whole milliseconds: adelay's default unit rounds a 24 fps frame's 37.0833 s to 37.083 s (16 samples early)
        at > 0 ? `adelay=delays=${Math.round((c.start * MIX_RATE) / fps)}S:all=1` : ''
      ]
        .filter(Boolean)
        .join(',')}[s${i}]`
    )
    i++
  }
  const n = i - 1
  const ins = Array.from({ length: n }, (_, k) => `[s${k + 1}]`).join('')
  return `${chains.join(';')};${ins}amix=inputs=${n}:normalize=0:duration=longest:dropout_transition=0,atrim=end=${len.toFixed(6)}[mix]`
}

export function musicStamp(music: string | null): string {
  if (!music) return ''
  try {
    const st = statSync(music)
    return `${st.size}:${st.mtimeMs}`
  } catch {
    return 'missing'
  }
}

export interface Assembly {
  file: string
  frames: number
  starts: number[]
  key: string
  reused: boolean
  parts: number
  reencoded: number
}

/** A Cut from scene renders; the same items and music give the same file, made once. */
export async function assemble(tools: Tools, partsDir: string, outDir: string, items: AssemblyItem[], music: string | null, musicIn = 0, fps = 30, mix?: Mix, audio?: { identity: string; status: () => Promise<'same' | 'changed' | 'unavailable' | 'unstable'> }, pinned?: VideoEncoder): Promise<Assembly> {
  // one encoder for the whole Cut: a piece of another one can't be copied next to it
  const enc = pinned ?? videoEncoder(tools)
  const key = cutKey(items, music, musicIn, fps, mix, audio?.identity, enc)
  const out = join(outDir, `cut-${key}.mp4`)
  const { starts, frames } = layout(items)
  if (existsSync(out)) return { file: out, frames, starts, key, reused: true, parts: 0, reencoded: 0 }
  mkdirSync(partsDir, { recursive: true })
  mkdirSync(outDir, { recursive: true })
  const parts: string[] = []
  for (let i = 0; i < items.length; i++) {
    const s = items[i]
    const nIn = s.xfadeIn || 0
    const nOut = items[i + 1]?.xfadeIn || 0
    if (nIn) parts.push(await crossfade(tools, partsDir, items[i - 1].file, items[i - 1].out, s.file, s.in, nIn, fps, enc))
    parts.push(...(await pieces(tools, partsDir, s.file, s.in + nIn, s.out - nOut, fps, enc, s.encoded)))
  }
  // a hardware encoder that failed while the pieces were made switches the session to CPU: this Cut would mix the
  // two encoders, so it is not kept. The next build makes it again, with one encoder.
  if (videoEncoder(tools) !== enc) throw encoderChanged()
  const list = out + '.txt'
  writeFileSync(list, parts.map(p => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'\n`).join(''))
  const sound = !!music || !!mix?.clips?.length
  const video = sound ? out + '.v.mp4' : out + '.tmp.mp4'
  try {
    await ff(tools, ['-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', '-movflags', '+faststart', video])
    const len = frames / fps
    if (music && !mixed(mix)) {
      // the score starts on frame 0 (from `musicIn` seconds into the song) and stops at the last frame; the video's bytes are copied untouched
      await ff(tools, ['-i', video, ...(musicIn > 0 ? ['-ss', musicIn.toFixed(3)] : []), '-i', music, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', len.toFixed(6), '-movflags', '+faststart', out + '.tmp.mp4'])
    } else if (sound) {
      // the music and the sounds under it, each at its place and level, mixed as they are (never made quieter to fit)
      const ins = [...(music ? [...(musicIn > 0 ? ['-ss', musicIn.toFixed(3)] : []), '-i', music] : []), ...(mix?.clips ?? []).flatMap(c => ['-i', c.file])]
      await ff(tools, ['-i', video, ...ins, '-filter_complex', mixFilter(!!music, mix, len, fps), '-map', '0:v', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', len.toFixed(6), '-movflags', '+faststart', out + '.tmp.mp4'])
    }
    // Never cache a preview under the identity of the sources it started with if they changed or vanished mid-mix.
    const drift = audio ? await audio.status() : 'same'
    if (drift !== 'same') {
      rmSync(out + '.tmp.mp4', { force: true })
      // a source that is there but can't be read again is a lock, not a change: a retry can still read it
      throw new Error(drift === 'unavailable'
        ? 'Sound sources became unavailable during assembly'
        : drift === 'unstable'
          ? 'Sound sources could not be read again during assembly. Try again.'
          : 'Sound sources changed during assembly')
    }
    renameSync(out + '.tmp.mp4', out)
  } finally {
    rmSync(list, { force: true })
    if (sound) rmSync(video, { force: true })
  }
  return { file: out, frames, starts, key, reused: false, parts: parts.length, reencoded: parts.filter(p => !p.includes('.gops')).length }
}

/** One exact frame of a file, as a PNG. */
export async function frameOf(tools: Tools, file: string, frame: number, out: string, fps = 30): Promise<string> {
  const g0 = Math.floor(frame / GOP) * GOP
  await ff(tools, ['-ss', (g0 / fps).toFixed(6), '-i', file, '-vf', `select=eq(n\\,${frame - g0})`, '-frames:v', '1', out])
  return out
}

/** A still for Home's card: one frame of a file, 640 wide, as a JPEG (written beside, then moved in, so a reader never sees half of it). */
export async function poster(tools: Tools, file: string, frame: number, out: string, fps = 30): Promise<string> {
  const tmp = `${out}.${process.pid}.${Date.now()}.jpg`
  try {
    await ff(tools, ['-ss', (frame / fps).toFixed(6), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', tmp])
    renameSync(tmp, out)
  } finally {
    rmSync(tmp, { force: true })
  }
  return out
}

/** A frame with a picture laid over it at its own size (what the person drew on it, transparent elsewhere), as a PNG. */
export async function drawOver(tools: Tools, frame: string, over: string, out: string): Promise<string> {
  await ff(tools, ['-i', frame, '-i', over, '-filter_complex', '[1:v][0:v]scale2ref[o][f];[f][o]overlay=format=auto', '-frames:v', '1', out])
  return out
}

/**
 * Frames of a file (by number, at the file's own rate) tiled into one JPEG, `cols` across, each `width` pixels
 * wide: a contact sheet of a stretch of a Cut.
 */
export async function contactSheet(tools: Tools, file: string, frames: number[], o: { cols: number; width: number }): Promise<Buffer> {
  const cols = Math.max(1, Math.min(o.cols, frames.length))
  const rows = Math.ceil(frames.length / cols)
  const pick = frames.map(f => `eq(n\\,${Math.max(0, Math.round(f))})`).join('+')
  return capture(tools.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-i', file, '-an',
    '-vf', `select=${pick},scale=${o.width & ~1}:-2,tile=${cols}x${rows}:padding=4:color=0x111111`,
    '-frames:v', '1', '-fps_mode', 'vfr', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '3', '-'
  ])
}

/**
 * A render's filmstrip, for the shot strips: every `every`th frame (at most four a second, at most 240 tiles) letterboxed
 * into STRIP_W×STRIP_H tiles in one row of one JPEG. The strips draw from it instead of seeking the video, so an
 * 80-shot Cut scrolls and zooms without a decoder per still.
 */
export async function filmstrip(tools: Tools, file: string, out: string, frames: number, fps: number): Promise<{ every: number; count: number }> {
  const every = Math.max(1, Math.round(fps / 4), Math.ceil(frames / 240))
  const count = Math.max(1, Math.ceil(Math.max(1, frames) / every))
  const tmp = `${out}.part`
  // a stopped run leaves no half-written picture behind
  await ff(tools, [
    '-i', file, '-an',
    '-vf', `select=not(mod(n\\,${every})),scale=${STRIP_W}:${STRIP_H}:force_original_aspect_ratio=decrease,pad=${STRIP_W}:${STRIP_H}:(ow-iw)/2:(oh-ih)/2:color=black,tile=${count}x1`,
    '-frames:v', '1', '-fps_mode', 'vfr', '-q:v', '5', '-f', 'image2', '-c:v', 'mjpeg', tmp
  ]).catch(e => {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* a locked .part is left for next time: the FFmpeg error is the one to report */
    }
    throw e
  })
  renameSync(tmp, out)
  return { every, count }
}

/** Loudness per frame (0..1) of a file's audio, for the music lane. */
export async function peaks(tools: Tools, file: string, frames: number, fps = 30): Promise<number[]> {
  const SR = 3000
  const b = await capture(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vn', '-ac', '1', '-ar', String(SR), '-f', 's16le', '-'])
  const per = SR / fps
  const out = new Array<number>(frames).fill(0)
  for (let i = 0; i < b.length >> 1; i++) {
    const f = Math.floor(i / per)
    if (f >= frames) break
    const v = Math.abs(b.readInt16LE(i * 2)) / 32768
    if (v > out[f]) out[f] = v
  }
  return out.map(v => Math.round(v * 100) / 100)
}

/** What a small copy for the phone is made as: a clip, a still or a sound. */
export type ProxyKind = 'video' | 'image' | 'audio'
export const PROXY_EXT: Record<ProxyKind, string> = { video: '.mp4', image: '.jpg', audio: '.m4a' }
export const PROXY_MIME: Record<ProxyKind, string> = { video: 'video/mp4', image: 'image/jpeg', audio: 'audio/mp4' }

/** The FFmpeg arguments for a small copy: clips 960 wide (quality 28, AAC 96k, playable while it loads), stills a 1600-wide JPEG, sounds AAC 96k. */
export function proxyArgs(kind: ProxyKind, src: string, out: string, encoder: VideoEncoder = 'libx264'): string[] {
  if (kind === 'image') return ['-i', src, '-vf', "scale='min(1600,iw)':-2", '-frames:v', '1', '-q:v', '3', out]
  if (kind === 'audio') return ['-i', src, '-vn', '-c:a', 'aac', '-b:a', '96k', out]
  const video =
    encoder === HARDWARE_ENCODER
      ? ['-c:v', 'h264_nvenc', '-preset', 'p4', '-tune', 'hq', '-rc', 'vbr', '-cq', '28', '-b:v', '0', '-pix_fmt', 'yuv420p']
      : ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p']
  return ['-i', src, '-map', '0:v:0', '-map', '0:a:0?', '-vf', "scale='min(960,iw)':-2", ...video, '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out]
}

/** A small copy of a file for the phone (never the master), written beside and then moved in so a reader never sees half of it. */
export async function proxyOf(tools: Tools, src: string, out: string, kind: ProxyKind): Promise<string> {
  const tmp = `${out}.${process.pid}.${Date.now()}${PROXY_EXT[kind]}`
  try {
    if (kind === 'video') await ffVideo(tools, enc => proxyArgs(kind, src, tmp, enc))
    else await ff(tools, proxyArgs(kind, src, tmp))
    renameSync(tmp, out)
  } finally {
    rmSync(tmp, { force: true })
  }
  return out
}
