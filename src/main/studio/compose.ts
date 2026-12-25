/**
 * Studio's own editing operations (the tool compatibility ruling, Eric 2026-12-11): the few every editor has
 * and no outside tool can do without a render of its own. A scene with operations (or a still) is made here,
 * frame by frame, from its picture: FFmpeg decodes, this file draws, FFmpeg encodes. Each frame is worked out
 * exactly (subpixel, never rounded to whole pixels), so a change of one number gives the same frames every time.
 *
 * Kept free of Electron so it is tested on its own.
 */
import { spawn } from 'node:child_process'
import { closeSync, openSync, readSync, renameSync, rmSync, writeSync } from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import { framesAt, STILL, type Blend, type Ease, type Param, type PlanScene } from '../../shared/studio'
import { encodeArgs, ffSlot, GOP, previewSize, probeFrames, rateArg, videoEncoder, type Tools } from './media'
import type { VideoEncoder } from '../../shared/studio'

// ---- values

/** How far along a move is at u (0..1). */
export function ease(e: Ease | undefined, u: number): number {
  const x = Math.min(1, Math.max(0, u))
  switch (e) {
    case 'hold':
      return x < 1 ? 0 : 1
    case 'easeIn':
      return x * x * x
    case 'easeOut':
      return 1 - (1 - x) ** 3
    case 'easeInOut':
      return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2
    default:
      return x
  }
}

/** A value at t seconds: a constant, or between its keys (eased by the earlier one), holding outside them. */
export function valueAt(p: Param | undefined, t: number, dflt: number): number {
  if (p === undefined) return dflt
  if (typeof p === 'number') return p
  if (!p.length) return dflt
  if (t <= p[0].t) return p[0].v
  for (let i = 1; i < p.length; i++) {
    const b = p[i]
    if (t <= b.t) {
      const a = p[i - 1]
      return a.v + (b.v - a.v) * ease(a.ease, (t - a.t) / (b.t - a.t))
    }
  }
  return p[p.length - 1].v
}

/** The last key's time of a value given as keys, else 0. */
const lastKey = (p: Param | undefined): number => (Array.isArray(p) && p.length ? p[p.length - 1].t : 0)

// ---- time

/** A still's length when its plan gives none. */
export const STILL_S = 3

/**
 * Which source frame each of the scene's frames shows, the source counted in frames at the Cut's rate (its
 * conformed picture): in to out, then the timing operations in their order (speed, reverse, freeze, remap). A
 * still is frame 0 throughout.
 */
export function frameMap(sc: PlanScene, fps: number, srcFrames: number): number[] {
  const last = Math.max(0, srcFrames - 1)
  const frameOf = (s: number) => Math.min(last, Math.max(0, Math.floor(s * fps + 1e-6)))
  const still = !!sc.file && STILL.test(sc.file)
  let map: number[]
  if (still) map = new Array<number>(Math.max(1, sc.out ? framesAt(sc.out, fps) : Math.round(STILL_S * fps))).fill(0)
  else {
    const a = sc.in ? framesAt(sc.in, fps) : 0
    const b = sc.out ? framesAt(sc.out, fps) : srcFrames
    map = Array.from({ length: Math.max(1, b - a) }, (_, i) => Math.min(last, a + i))
  }
  const MAX = 100_000
  for (const op of sc.ops ?? []) {
    if (op.op === 'speed') {
      // a frame each 1/fps of the scene, moving through what plays so far at the speed of that moment
      const out: number[] = []
      for (let pos = 0, i = 0; pos < map.length - 1e-6 && out.length < MAX; i++) {
        out.push(map[Math.floor(pos + 1e-6)])
        pos += valueAt(op.rate, i / fps, 1)
      }
      map = out.length ? out : [map[0]]
    } else if (op.op === 'reverse') map = map.reverse()
    else if (op.op === 'freeze') {
      // held where the source first reaches (or passes) that frame; the nearest, if it never does
      const f = still ? 0 : frameOf(op.at)
      let at = map.findIndex((v, i) => v === f || (i > 0 && (map[i - 1] - f) * (v - f) < 0))
      if (at < 0) at = map.reduce((best, v, i) => (Math.abs(v - f) < Math.abs(map[best] - f) ? i : best), 0)
      map.splice(at, 0, ...new Array<number>(Math.max(1, Math.round(op.for * fps))).fill(map[at]))
    } else if (op.op === 'remap') {
      const n = Math.max(1, Math.round(lastKey(op.src) * fps))
      map = Array.from({ length: n }, (_, i) => (still ? 0 : frameOf(valueAt(op.src, i / fps, 0))))
    }
    if (map.length > MAX) map = map.slice(0, MAX)
  }
  return map
}

// ---- pictures

export interface Picture {
  w: number
  h: number
  /** 3 (RGB) or 4 (RGBA, straight alpha) bytes a pixel. */
  ch: 3 | 4
  data: Uint8Array
}

/** Where a picture lands: x and y move it from the frame's centre; it scales and turns about its anchor; in the frame's pixels. */
export interface Place {
  x: number
  y: number
  scale: number
  rotate: number
  anchorX: number
  anchorY: number
  opacity: number
  blend?: Blend
}

export const STILL_PLACE: Place = { x: 0, y: 0, scale: 1, rotate: 0, anchorX: 0, anchorY: 0, opacity: 1 }

function mixInto(dst: Uint8Array, i: number, r: number, g: number, b: number, a: number, blend: Blend | undefined): void {
  if (blend === 'add') {
    r = Math.min(255, dst[i] + r)
    g = Math.min(255, dst[i + 1] + g)
    b = Math.min(255, dst[i + 2] + b)
  } else if (blend === 'screen') {
    r = 255 - ((255 - dst[i]) * (255 - r)) / 255
    g = 255 - ((255 - dst[i + 1]) * (255 - g)) / 255
    b = 255 - ((255 - dst[i + 2]) * (255 - b)) / 255
  } else if (blend === 'multiply') {
    r = (dst[i] * r) / 255
    g = (dst[i + 1] * g) / 255
    b = (dst[i + 2] * b) / 255
  }
  if (a >= 1) {
    dst[i] = r + 0.5
    dst[i + 1] = g + 0.5
    dst[i + 2] = b + 0.5
  } else {
    dst[i] = dst[i] + (r - dst[i]) * a + 0.5
    dst[i + 1] = dst[i + 1] + (g - dst[i + 1]) * a + 0.5
    dst[i + 2] = dst[i + 2] + (b - dst[i + 2]) * a + 0.5
  }
}

/**
 * Draws `src` onto the RGB frame `dst` (dw×dh): centred, moved by (x, y), scaled and turned about its anchor, sampled bilinearly at subpixel positions, its alpha (if any) times the opacity, blended.
 */
export function draw(dst: Uint8Array, dw: number, dh: number, src: Picture, m: Place): void {
  const op = m.opacity
  if (op <= 0 || m.scale <= 0) return
  const { w: sw, h: sh, ch, data: s } = src
  // the fast way, for a full-frame picture that doesn't move: a copy
  if (ch === 3 && sw === dw && sh === dh && m.scale === 1 && m.x === 0 && m.y === 0 && m.rotate === 0 && !m.blend && op === 1) {
    dst.set(s.subarray(0, dw * dh * 3))
    return
  }
  const th = (m.rotate * Math.PI) / 180
  const cos = Math.cos(th)
  const sin = Math.sin(th)
  // x and y move the picture; the anchor (from its centre) is only what it scales and turns about
  const ax = dw / 2 + m.x + m.anchorX
  const ay = dh / 2 + m.y + m.anchorY
  const k = 1 / m.scale
  // the frame it covers: the picture's corners, about the anchor
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const [px, py] of [
    [-sw / 2, -sh / 2],
    [sw / 2, -sh / 2],
    [-sw / 2, sh / 2],
    [sw / 2, sh / 2]
  ]) {
    const u = (px - m.anchorX) * m.scale
    const v = (py - m.anchorY) * m.scale
    const fx = ax + u * cos - v * sin
    const fy = ay + u * sin + v * cos
    x0 = Math.min(x0, fx)
    x1 = Math.max(x1, fx)
    y0 = Math.min(y0, fy)
    y1 = Math.max(y1, fy)
  }
  const X0 = Math.max(0, Math.floor(x0))
  const X1 = Math.min(dw, Math.ceil(x1))
  const Y0 = Math.max(0, Math.floor(y0))
  const Y1 = Math.min(dh, Math.ceil(y1))
  // back from the frame to the picture, at pixel centres
  const pcx = sw / 2 - 0.5 + m.anchorX
  const pcy = sh / 2 - 0.5 + m.anchorY
  const a = cos * k
  const b = sin * k
  for (let y = Y0; y < Y1; y++) {
    const dy = y + 0.5 - ay
    let row = (y * dw + X0) * 3
    for (let x = X0; x < X1; x++, row += 3) {
      const dx = x + 0.5 - ax
      const u = pcx + a * dx + b * dy
      const v = pcy - b * dx + a * dy
      if (u <= -1 || v <= -1 || u >= sw || v >= sh) continue
      const iu = Math.floor(u)
      const iv = Math.floor(v)
      const fu = u - iu
      const fv = v - iv
      // the four pixels around it; one outside the picture counts as clear, so its edge is soft, not stepped
      const w00 = iu >= 0 && iv >= 0 ? (1 - fu) * (1 - fv) : 0
      const w10 = iu + 1 < sw && iv >= 0 ? fu * (1 - fv) : 0
      const w01 = iu >= 0 && iv + 1 < sh ? (1 - fu) * fv : 0
      const w11 = iu + 1 < sw && iv + 1 < sh ? fu * fv : 0
      const p00 = (iv * sw + iu) * ch
      const p10 = p00 + ch
      const p01 = p00 + sw * ch
      const p11 = p01 + ch
      let c00 = w00
      let c10 = w10
      let c01 = w01
      let c11 = w11
      let cover = w00 + w10 + w01 + w11
      if (ch === 4) {
        // colour weighted by alpha (straight alpha in, so a clear pixel's colour never bleeds)
        c00 = w00 && s[p00 + 3] * w00
        c10 = w10 && s[p10 + 3] * w10
        c01 = w01 && s[p01 + 3] * w01
        c11 = w11 && s[p11 + 3] * w11
        cover = (c00 + c10 + c01 + c11) / 255
      }
      const sum = c00 + c10 + c01 + c11
      if (sum <= 0) continue
      const r = ((c00 && s[p00] * c00) + (c10 && s[p10] * c10) + (c01 && s[p01] * c01) + (c11 && s[p11] * c11)) / sum
      const g = ((c00 && s[p00 + 1] * c00) + (c10 && s[p10 + 1] * c10) + (c01 && s[p01 + 1] * c01) + (c11 && s[p11 + 1] * c11)) / sum
      const bl = ((c00 && s[p00 + 2] * c00) + (c10 && s[p10 + 2] * c10) + (c01 && s[p01 + 2] * c01) + (c11 && s[p11 + 2] * c11)) / sum
      mixInto(dst, row, r, g, bl, Math.min(1, cover * op), m.blend)
    }
  }
}

/** Mirrors an RGB frame in place: left to right (h), upside down (v). */
export function flip(f: Uint8Array, w: number, h: number, hz: boolean, vt: boolean): void {
  if (hz) {
    for (let y = 0; y < h; y++) {
      for (let x = 0, r = y * w * 3, e = r + (w - 1) * 3; x < w >> 1; x++, r += 3, e -= 3) {
        for (let c = 0; c < 3; c++) {
          const t = f[r + c]
          f[r + c] = f[e + c]
          f[e + c] = t
        }
      }
    }
  }
  if (vt) {
    const row = w * 3
    const tmp = new Uint8Array(row)
    for (let y = 0; y < h >> 1; y++) {
      const a = y * row
      const b = (h - 1 - y) * row
      tmp.set(f.subarray(a, a + row))
      f.copyWithin(a, b, b + row)
      f.set(tmp, b)
    }
  }
}

/** Blacks out the frame past each edge's crop, the pixel an edge falls in partly, so a moving crop is smooth. */
export function crop(f: Uint8Array, w: number, h: number, l: number, r: number, t: number, b: number): void {
  const along = (i: number, lo: number, hi: number) => Math.max(0, Math.min(1, i + 1 - lo)) * Math.max(0, Math.min(1, hi - i))
  for (let y = 0; y < h; y++) {
    const cy = along(y, t, h - b)
    for (let x = 0; x < w; x++) {
      const c = cy * along(x, l, w - r)
      if (c >= 1) continue
      const i = (y * w + x) * 3
      f[i] *= c
      f[i + 1] *= c
      f[i + 2] *= c
    }
  }
}

/** Mixes the frame toward a colour. */
export function dip(f: Uint8Array, rgb: [number, number, number], amount: number): void {
  if (amount <= 0) return
  const a = Math.min(1, amount)
  for (let i = 0; i < f.length; i += 3) {
    f[i] += (rgb[0] - f[i]) * a
    f[i + 1] += (rgb[1] - f[i + 1]) * a
    f[i + 2] += (rgb[2] - f[i + 2]) * a
  }
}

/** A shake's offset at t seconds for that moment's amount: the same every time for its seed. */
export function shakeAt(amount: number, freq: number, seed: number, t: number): { x: number; y: number; r: number } {
  if (amount <= 0) return { x: 0, y: 0, r: 0 }
  const w = 2 * Math.PI * freq * t
  const p = seed * 1.618
  return {
    x: amount * (0.6 * Math.sin(w + p) + 0.4 * Math.sin(2.31 * w + 1.3 + p)),
    y: amount * (0.6 * Math.sin(1.37 * w + 2.1 + p) + 0.4 * Math.sin(2.83 * w + 0.4 + p)),
    r: (amount / 40) * Math.sin(0.91 * w + 0.7 + p)
  }
}

type Placed = Partial<Record<'x' | 'y' | 'scale' | 'rotate' | 'anchorX' | 'anchorY' | 'opacity', Param>>

/** A placement's values at t seconds, its pixels scaled by k (the production's to the frame's). */
export const placeAt = (o: Placed, t: number, k: number): Place => ({
  x: valueAt(o.x, t, 0) * k,
  y: valueAt(o.y, t, 0) * k,
  scale: valueAt(o.scale, t, 1),
  rotate: valueAt(o.rotate, t, 0),
  anchorX: valueAt(o.anchorX, t, 0) * k,
  anchorY: valueAt(o.anchorY, t, 0) * k,
  opacity: Math.min(1, Math.max(0, valueAt(o.opacity, t, 1)))
})

// ---- FFmpeg in and out

/** Raw frames from FFmpeg, one at a time; null once it has no more. */
export class FrameReader {
  private bufs: Buffer[] = []
  private have = 0
  private ended = false
  private failed: Error | null = null
  private wake: (() => void) | null = null
  private err = ''
  private proc: ReturnType<typeof spawn>

  constructor(
    tools: Tools,
    args: string[],
    readonly size: number
  ) {
    this.proc = spawn(tools.ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    const out = this.proc.stdout as Readable
    out.on('data', (d: Buffer) => {
      this.bufs.push(d)
      this.have += d.length
      // FFmpeg waits while three frames are unread: memory stays a few frames, however long the clip
      if (this.have > size * 3) out.pause()
      this.poke()
    })
    out.on('end', () => {
      this.ended = true
      this.poke()
    })
    this.proc.stderr?.on('data', d => (this.err += String(d)))
    this.proc.on('error', e => {
      this.failed = e
      this.poke()
    })
    this.proc.on('close', code => {
      if (code && !this.have && !this.failed) this.failed = new Error(`FFmpeg stopped (${code}): ${this.err.slice(-300).trim()}`)
      this.ended = true
      this.poke()
    })
  }

  private poke(): void {
    const w = this.wake
    this.wake = null
    w?.()
  }

  async next(): Promise<Buffer | null> {
    for (;;) {
      if (this.have >= this.size) {
        const out = Buffer.allocUnsafe(this.size)
        let off = 0
        while (off < this.size) {
          const b = this.bufs[0]
          const n = Math.min(b.length, this.size - off)
          b.copy(out, off, 0, n)
          off += n
          if (n === b.length) this.bufs.shift()
          else this.bufs[0] = b.subarray(n)
        }
        this.have -= this.size
        if (this.have <= this.size * 3) (this.proc.stdout as Readable).resume()
        return out
      }
      if (this.failed) throw this.failed
      if (this.ended) return null
      await new Promise<void>(r => (this.wake = r))
    }
  }

  stop(): void {
    this.proc.kill()
  }
}

/** An encoder taking RGB frames of `size`, at the Cut's rate, encoded as every Studio render is. */
function rawEncoder(tools: Tools, out: string, size: { w: number; h: number }, fps: number, enc: VideoEncoder = videoEncoder(tools)) {
  const p = spawn(
    tools.ffmpeg,
    ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${size.w}x${size.h}`, '-framerate', rateArg(fps), '-i', '-', '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p', ...encodeArgs(fps, enc), '-an', '-movflags', '+faststart', out],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }
  )
  let err = ''
  p.stderr?.on('data', d => (err += String(d)))
  const done = new Promise<void>((resolve, reject) => {
    p.on('error', reject)
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`FFmpeg stopped (${code}): ${err.slice(-400).trim()}`))))
  }).catch(e => {
    // this run was encoding with `enc`: a failure here is the encoder's, not a decode's
    throw Object.assign(e as Error, { encoder: enc })
  })
  done.catch(() => {})
  const stdin = p.stdin as Writable
  stdin.on('error', () => {})
  return {
    async frame(b: Uint8Array) {
      // a dead FFmpeg never drains: its exit fails the frame, so the compose stops and gives its slot back
      if (!stdin.write(b)) await Promise.race([new Promise(r => stdin.once('drain', r)), done])
    },
    async finish() {
      stdin.end()
      await done
    },
    abort() {
      p.kill()
    }
  }
}

/** A picture's own size, and the decoder that keeps its alpha (FFmpeg's own VP8 and VP9 decoders drop it). */
export async function probePicture(tools: Tools, file: string): Promise<{ w: number; h: number; decoder: string[] }> {
  const out = await new Promise<string>((resolve, reject) => {
    const p = spawn(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,codec_name', '-of', 'json', file], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let s = ''
    let e = ''
    p.stdout.on('data', d => (s += String(d)))
    p.stderr.on('data', d => (e += String(d)))
    p.on('error', reject)
    p.on('close', code => (code === 0 ? resolve(s) : reject(new Error(e.slice(-300).trim() || `FFprobe stopped (${code})`))))
  })
  const st = (JSON.parse(out).streams ?? [])[0] as { width?: number; height?: number; codec_name?: string } | undefined
  if (!st?.width || !st.height) throw new Error('it has no picture FFprobe can read')
  const decoder = st.codec_name === 'vp9' ? ['-c:v', 'libvpx-vp9'] : st.codec_name === 'vp8' ? ['-c:v', 'libvpx'] : []
  return { w: st.width, h: st.height, decoder }
}

/** The most frames a scene that plays its picture out of order (a reverse, a remap going back) may span. */
export const MAX_BACKWARD = 1800

/**
 * The scene's picture, frame by frame in the order its map asks: read straight through while the map goes
 * forward; written to a file and read back from it where it goes back.
 */
class Source {
  private cur: Buffer | null = null
  private spill: { fd: number; file: string; from: number; n: number } | null = null

  private constructor(
    private reader: FrameReader,
    private at: number,
    readonly size: number
  ) {}

  static async open(tools: Tools, base: string, map: number[], fb: number, fps: number, still: boolean, fit: string, spillTo: string): Promise<Source> {
    const lo = map.reduce((m, v) => Math.min(m, v), Infinity)
    const hi = map.reduce((m, v) => Math.max(m, v), -Infinity)
    const forward = map.every((v, i) => i === 0 || v >= map[i - 1])
    // the picture from the GOP its first frame is in (a scene late in a long clip doesn't decode the start)
    const g0 = still ? 0 : Math.floor(lo / GOP) * GOP
    const reader = new FrameReader(
      tools,
      still
        ? ['-i', base, '-frames:v', '1', '-vf', `${fit},format=rgb24`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
        : [...(g0 ? ['-ss', ((g0 - 0.5) / fps).toFixed(6)] : []), '-i', base, '-map', '0:v:0', '-vf', 'scale=in_color_matrix=bt709:in_range=tv,format=rgb24', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      fb
    )
    const src = new Source(reader, g0 - 1, fb)
    if (!forward && !still) {
      if (hi - lo + 1 > MAX_BACKWARD) {
        reader.stop()
        throw new Error(`it plays ${((hi - lo + 1) / fps).toFixed(1)} s of its source out of order; ${(MAX_BACKWARD / fps).toFixed(0)} s is the most (render a reverse that long as a clip of its own)`)
      }
      await src.spillRange(lo, hi, spillTo)
    }
    return src
  }

  private async spillRange(lo: number, hi: number, file: string): Promise<void> {
    try {
      const fd = openSync(file, 'w+')
      this.spill = { fd, file, from: lo, n: 0 }
      while (this.at < hi) {
        const f = await this.reader.next()
        if (!f) break
        this.at++
        if (this.at >= lo) {
          writeSync(fd, f, 0, f.length, (this.at - lo) * this.size)
          this.spill.n = this.at - lo + 1
        }
      }
      if (!this.spill.n) throw new Error('its picture has no frames')
    } catch (e) {
      // open never returns this Source to close: its copy goes here
      this.close()
      throw e
    } finally {
      this.reader.stop()
    }
    this.at = -1
  }

  async frame(n: number): Promise<Buffer> {
    if (this.spill) {
      const i = Math.min(this.spill.n - 1, Math.max(0, n - this.spill.from))
      if (!this.cur || this.at !== i) {
        this.cur = Buffer.allocUnsafe(this.size)
        readSync(this.spill.fd, this.cur, 0, this.size, i * this.size)
        this.at = i
      }
      return this.cur
    }
    while (this.at < n) {
      const f = await this.reader.next()
      if (!f) break
      this.cur = f
      this.at++
    }
    if (!this.cur) throw new Error('its picture has no frames')
    return this.cur
  }

  close(): void {
    this.reader.stop()
    if (this.spill) {
      closeSync(this.spill.fd)
      rmSync(this.spill.file, { force: true })
    }
  }
}

export interface ComposeIn {
  /** The scene's picture: its conformed clip or render (preview size, the Cut's rate), or a still image. */
  base: string
  scene: PlanScene
  /** Each layer op's file on disk, by the op's id. */
  files: Record<string, string>
  stage: { w: number; h: number }
  /** At the stage's own size (an export), not the preview's. */
  full?: boolean
  fps: number
  /** The encoder this compose encodes with, pinned at the start of the run that asked for it. */
  encoder?: VideoEncoder
  isStale?: () => boolean
  onProgress?: (p: number) => void
}

const hex = (c: string): [number, number, number] => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]

/** Makes a scene's frames from its picture and its operations; 'stale' when the scene changed meanwhile, else its frame count. */
export async function compose(tools: Tools, out: string, o: ComposeIn): Promise<number | 'stale'> {
  // its length read first, so the slot is held only while this compose's own FFmpeg runs
  const srcFrames = STILL.test(o.base) ? 1 : await probeFrames(tools, o.base)
  return ffSlot(() => composeIn(tools, out, o, srcFrames))
}

/** In one FFmpeg slot: its source, layers and encoder spawn here directly, never through `ff` (which would wait on another). */
async function composeIn(tools: Tools, out: string, o: ComposeIn, srcFrames: number): Promise<number | 'stale'> {
  const size = previewSize(o.stage, o.full)
  const W = size.w
  const H = size.h
  // the plan's pixels are the production's; the preview is smaller
  const k = W / o.stage.w
  const fps = o.fps
  const still = STILL.test(o.base)
  const map = frameMap(o.scene, fps, srcFrames)
  const n = map.length
  const fb = W * H * 3
  const fit = `scale=${W}:${H}:force_original_aspect_ratio=decrease,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2,setsar=1`
  const ops = (o.scene.ops ?? []).filter(op => op.op !== 'speed' && op.op !== 'reverse' && op.op !== 'freeze' && op.op !== 'remap')
  const source = await Source.open(tools, o.base, map, fb, fps, still, fit, out + '.frames')
  // each layer: where it starts and how long it shows, in the scene's frames, read as it plays
  const layers = new Map<string, { w: number; h: number; from: number; to: number; still: boolean; args: string[]; reader: FrameReader | null; cur: Buffer | null; done: boolean }>()
  const tmp = out + '.part.mp4'
  let enc: ReturnType<typeof rawEncoder> | null = null
  try {
    for (const op of ops) {
      if (op.op !== 'layer') continue
      const abs = o.files[op.id!]
      if (!abs) throw new Error(`no picture for its layer ${op.id}`)
      const lstill = STILL.test(abs)
      const pic = await probePicture(tools, abs)
      let w = Math.max(2, Math.round(pic.w * k))
      let h = Math.max(2, Math.round(pic.h * k))
      if (op.fit === 'contain' || op.fit === 'cover') {
        const r = (op.fit === 'contain' ? Math.min : Math.max)(W / pic.w, H / pic.h)
        w = Math.max(2, Math.round(pic.w * r))
        h = Math.max(2, Math.round(pic.h * r))
      }
      const from = Math.round((op.at ?? 0) * fps)
      const len = op.for ? Math.round(op.for * fps) : lstill ? n - from : Infinity
      const vf = `${lstill ? '' : `fps=${rateArg(fps)},`}scale=${w}:${h},format=rgba`
      const args = [...pic.decoder, ...(!lstill && op.in ? ['-ss', op.in.toFixed(6)] : []), '-i', abs, ...(lstill ? ['-frames:v', '1'] : []), '-map', '0:v:0', '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']
      layers.set(op.id!, { w, h, from, to: from + len, still: lstill, args, reader: null, cur: null, done: false })
    }
    enc = rawEncoder(tools, tmp, size, fps, o.encoder)
    let frame = new Uint8Array(fb)
    let spare = new Uint8Array(fb)
    for (let i = 0; i < n; i++) {
      if (o.isStale?.()) {
        enc.abort()
        rmSync(tmp, { force: true })
        return 'stale'
      }
      frame.set(await source.frame(map[i]))
      const t = i / fps
      for (const op of ops) {
        switch (op.op) {
          case 'flip':
            flip(frame, W, H, !!op.h, !!op.v)
            break
          case 'crop':
            crop(frame, W, H, valueAt(op.left, t, 0) * k, valueAt(op.right, t, 0) * k, valueAt(op.top, t, 0) * k, valueAt(op.bottom, t, 0) * k)
            break
          case 'dip':
            dip(frame, hex(op.color), valueAt(op.amount, t, 0))
            break
          case 'transform':
          case 'shake': {
            let p: Place
            if (op.op === 'transform') p = placeAt(op, t, k)
            else {
              const s = shakeAt(valueAt(op.amount, t, 0) * k, valueAt(op.freq, t, 12), op.seed ?? 0, t)
              p = { ...STILL_PLACE, x: s.x, y: s.y, rotate: s.r }
            }
            if (p.scale === 1 && p.x === 0 && p.y === 0 && p.rotate === 0 && p.opacity === 1) break
            spare.fill(0)
            draw(spare, W, H, { w: W, h: H, ch: 3, data: frame }, p)
            ;[frame, spare] = [spare, frame]
            break
          }
          case 'layer': {
            const L = layers.get(op.id!)!
            if (i < L.from || i >= L.to || L.done) break
            if (!L.reader) L.reader = new FrameReader(tools, L.args, L.w * L.h * 4)
            if (!L.still || !L.cur) {
              const f = await L.reader.next()
              if (!f) {
                // a layer shorter than its stretch ends where its file does
                L.done = true
                break
              }
              L.cur = f
            }
            draw(frame, W, H, { w: L.w, h: L.h, ch: 4, data: L.cur }, { ...placeAt(op, (i - L.from) / fps, k), blend: op.blend })
            break
          }
        }
      }
      await enc.frame(frame)
      o.onProgress?.((i + 1) / n)
      // the main process stays free between frames
      await new Promise(r => setImmediate(r))
    }
    await enc.finish()
    renameSync(tmp, out)
    return n
  } catch (e) {
    enc?.abort()
    rmSync(tmp, { force: true })
    throw e
  } finally {
    source.close()
    for (const L of layers.values()) L.reader?.stop()
  }
}
