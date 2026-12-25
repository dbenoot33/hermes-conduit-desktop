/**
 * A production's sources: every footage and audio file it has (the plan's
 * clips and music, the shelf's, and the ones in its folder), how long each
 * is, which stretches the Cut uses and which it leaves out, and the
 * transcripts agents write for them. Studio shows them so the person can see
 * what was used and what wasn't, and point at a different stretch; it never
 * cuts anything itself.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fpsOf, seconds as secondsOf, type Plan, type Segment, type ShelfItem, type SourceInfo, type SourceUse } from '../../shared/studio'

export const VIDEO_FILE = /\.(mp4|mov|m4v|webm|mkv|avi)$/i
export const AUDIO_FILE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i
/** A stretch left out shorter than this isn't worth showing as unused. */
export const MIN_UNUSED_S = 1
const MAX_SEGMENTS = 20_000
const MAX_SEGMENT_CHARS = 2_000
/** A whole transcript's words: reading it back through a bot's plugin fits one answer. */
const MAX_TRANSCRIPT_CHARS = 2_000_000

/** A file as the plan writes it: relative to the folder when inside it, with forward slashes. */
export function planPath(folder: string, abs: string): string {
  const rel = relative(folder, abs)
  return rel.startsWith('..') || isAbsolute(rel) ? abs : rel.split(sep).join('/')
}

export function absOf(folder: string, f: string): string {
  return resolve(isAbsolute(f) ? f : join(folder, f))
}

/** The stretches of [0, seconds] no use covers, `min` seconds or longer. */
export function unusedRanges(seconds: number, uses: Pick<SourceUse, 'from_s' | 'to_s'>[], min = MIN_UNUSED_S): [number, number][] {
  const spans = uses.map(u => [Math.max(0, u.from_s), Math.min(seconds, u.to_s)] as [number, number]).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  let at = 0
  for (const [a, b] of spans) {
    if (a - at >= min) out.push([round(at), round(a)])
    at = Math.max(at, b)
  }
  if (seconds - at >= min) out.push([round(at), round(seconds)])
  return out
}

const round = (n: number) => Math.round(n * 1000) / 1000
/** Windows' and the Mac's file systems don't tell Clip.MP4 from clip.mp4. */
export const FOLDS_CASE = process.platform === 'win32' || process.platform === 'darwin'
/** Whether two paths name the same file: folded where the file system ignores case (tests set `fold`). */
export const samePath = (a: string, b: string, fold = FOLDS_CASE): boolean => (fold ? a.toLowerCase() === b.toLowerCase() : a === b)

export interface SourceInputs {
  folder: string
  plan: Plan
  shelf: ShelfItem[]
  /** Video and audio files found in the folder (absolute). */
  folderFiles: string[]
  /** Length in seconds by absolute path, where known. */
  seconds: (abs: string) => number | null
  /** Whether a source's length can't be read, so the window doesn't wait for it. */
  lengthUnknown?: (abs: string) => boolean
  /** Whether the file system ignores case (tests set it; else Windows and the Mac do). */
  foldCase?: boolean
  /** The Working Cut's length in frames, for the music's used stretch. */
  cutFrames: number
  /** The rate the Working Cut was assembled at (the plan's when none is given). */
  cutFps?: number
  hasTranscript: (abs: string) => boolean
  /** A video's own frame rate by absolute path, where known. */
  rate?: (abs: string) => number | null
  /** Files marked as copies of another (absolute path to the absolute path of the one kept). */
  copies?: Map<string, string>
}

/** Every source, the plan's first (in its order), then the shelf's, then the rest of the folder's. */
export function listSources(i: SourceInputs): SourceInfo[] {
  const order: string[] = []
  // one file is one source, however the plan, the shelf and the folder spell its case where case doesn't matter
  const fold = i.foldCase ?? FOLDS_CASE
  const same = (a: string, b: string) => samePath(a, b, fold)
  const add = (abs: string) => {
    if (!order.some(x => same(x, abs))) order.push(abs)
  }
  for (const sc of i.plan.scenes) if (sc.file && VIDEO_FILE.test(sc.file)) add(absOf(i.folder, sc.file))
  if (i.plan.music) add(absOf(i.folder, i.plan.music))
  for (const c of i.plan.audio ?? []) if (VIDEO_FILE.test(c.file) || AUDIO_FILE.test(c.file)) add(absOf(i.folder, c.file))
  for (const e of i.shelf) if (VIDEO_FILE.test(e.file) || AUDIO_FILE.test(e.file)) add(resolve(e.file))
  for (const f of [...i.folderFiles].sort()) if (VIDEO_FILE.test(f) || AUDIO_FILE.test(f)) add(resolve(f))
  const copyOf = (abs: string) => [...(i.copies ?? [])].find(([c]) => same(c, abs))?.[1]
  const inPlan = (abs: string) =>
    i.plan.scenes.some(sc => sc.file && same(absOf(i.folder, sc.file), abs)) || (!!i.plan.music && same(absOf(i.folder, i.plan.music), abs)) || !!i.plan.audio?.some(c => same(absOf(i.folder, c.file), abs))
  return order
    .filter(abs => existsSync(abs))
    // a copy is listed under the file it copies, unless the plan uses it (then its uses show where they are)
    .filter(abs => {
      const of = copyOf(abs)
      return !of || !existsSync(of) || inPlan(abs)
    })
    .map(abs => {
      const seconds = i.seconds(abs)
      const uses: SourceUse[] = []
      for (const sc of i.plan.scenes) {
        if (!sc.file || !same(absOf(i.folder, sc.file), abs)) continue
        // a remap reads where its keys say, whatever in and out are
        const remap = sc.ops?.find(o => o.op === 'remap')
        const src = remap && remap.op === 'remap' ? (typeof remap.src === 'number' ? [remap.src] : remap.src.map(k => k.v)) : null
        const from = src ? Math.min(...src) : sc.in ? secondsOf(sc.in) : 0
        const to = src ? Math.max(...src) : sc.out ? secondsOf(sc.out) : (seconds ?? from)
        uses.push({ scene: sc.id, from_s: round(from), to_s: round(to) })
      }
      // a sound under the Cut uses its stretch too
      for (const c of i.plan.audio ?? []) {
        if (!same(absOf(i.folder, c.file), abs)) continue
        const from = c.in ?? 0
        uses.push({ scene: c.scene ? `${c.scene} (${c.id ?? 'sound'})` : (c.id ?? 'sound'), from_s: round(from), to_s: round(c.out ?? seconds ?? from) })
      }
      if (i.plan.music && same(absOf(i.folder, i.plan.music), abs)) {
        const from = Math.max(0, i.plan.musicIn ?? 0)
        const to = from + i.cutFrames / (i.cutFps ?? fpsOf(i.plan))
        uses.push({ scene: 'music', from_s: round(from), to_s: round(seconds != null ? Math.min(seconds, to) : to) })
      }
      const shelf = i.shelf.find(e => same(resolve(e.file), abs))
      const rate = VIDEO_FILE.test(abs) ? i.rate?.(abs) : null
      const copies = [...(i.copies ?? [])].filter(([c, of]) => same(of, abs) && existsSync(c) && !inPlan(c)).map(([c]) => planPath(i.folder, c))
      return {
        file: planPath(i.folder, abs),
        name: shelf ? shelf.title : basename(abs),
        kind: VIDEO_FILE.test(abs) ? 'video' : 'audio',
        seconds,
        ...(seconds == null && i.lengthUnknown?.(abs) ? { lengthUnknown: true as const } : {}),
        ...(rate ? { rate } : {}),
        ...(copies.length ? { copies } : {}),
        asset: shelf ? { slot: shelf.slot, version: shelf.version, title: shelf.title } : undefined,
        uses,
        unused: seconds != null ? unusedRanges(seconds, uses) : [],
        transcript: i.hasTranscript(abs)
      }
    })
}

// ---- transcripts: one file each in .conduit-studio/transcripts, named by the source's path

function transcriptFile(data: string, folder: string, abs: string): string {
  return join(data, 'transcripts', `${createHash('sha1').update(planPath(folder, abs)).digest('hex').slice(0, 16)}.json`)
}

export function hasTranscript(data: string, folder: string, abs: string): boolean {
  return existsSync(transcriptFile(data, folder, abs))
}

export function readTranscript(data: string, folder: string, abs: string): { segments: Segment[]; by?: string; at?: number } | null {
  try {
    const t = JSON.parse(readFileSync(transcriptFile(data, folder, abs), 'utf8')) as { segments?: unknown; by?: string; at?: number }
    if (!Array.isArray(t.segments)) return null
    // a file edited by hand keeps the lines that still make sense
    const segments = t.segments.filter(
      (g): g is Segment => !!g && typeof g === 'object' && Number.isFinite(g.start) && Number.isFinite(g.end) && g.start <= g.end && typeof g.text === 'string'
    )
    // nothing left to read is as good as unreadable: the window says so instead of waiting
    if (!segments.length) return null
    return { segments, by: t.by, at: t.at }
  } catch {
    return null
  }
}

/** Checks an agent's segments and keeps them, in order. */
export function writeTranscript(data: string, folder: string, abs: string, raw: unknown, by: string, now: number): Segment[] {
  if (!Array.isArray(raw) || raw.length > MAX_SEGMENTS) throw new Error(`segments is a list of at most ${MAX_SEGMENTS} { start, end, text } in the source's seconds`)
  if (!raw.length) throw new Error('A transcript needs at least one segment. The existing transcript was not changed.')
  const segments = raw.map((x, n) => {
    const s = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>
    const start = Number(s.start)
    const end = Number(s.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error(`segment ${n + 1}: start and end are seconds, end after start`)
    if (typeof s.text !== 'string') throw new Error(`segment ${n + 1}: text is the words`)
    const from = round(start)
    const to = round(end)
    // Test what will be written, not just the input: rounding can collapse a range or make a finite number overflow.
    if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error(`segment ${n + 1}: start and end must be finite and end after start at millisecond precision`)
    const seg: Segment = { start: from, end: to, text: s.text.slice(0, MAX_SEGMENT_CHARS) }
    if (typeof s.speaker === 'string' && s.speaker.trim()) seg.speaker = s.speaker.trim().slice(0, 60)
    return seg
  })
  if (segments.reduce((n, x) => n + x.text.length + (x.speaker?.length ?? 0), 0) > MAX_TRANSCRIPT_CHARS)
    throw new Error(`that transcript is longer than ${MAX_TRANSCRIPT_CHARS.toLocaleString('en')} characters in all; split the source or write the part being worked on`)
  segments.sort((a, b) => a.start - b.start)
  const f = transcriptFile(data, folder, abs)
  mkdirSync(join(data, 'transcripts'), { recursive: true })
  writeFileSync(f, JSON.stringify({ file: planPath(folder, abs), by, at: now, segments }))
  return segments
}

// ---- copies: files the person or an agent marked as the same clip as another (an upscale, a second export)

function copiesFile(data: string): string {
  return join(data, 'sources.json')
}

/** The marked copies, as the plan writes their paths: copy to the file kept. A pointer that folds to itself is dropped. */
export function readCopies(data: string, fold = FOLDS_CASE): Record<string, string> {
  try {
    const j = JSON.parse(readFileSync(copiesFile(data), 'utf8')) as { copies?: Record<string, unknown> }
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(j.copies ?? {})) if (typeof v === 'string' && v && !samePath(k, v, fold)) out[k] = v
    return out
  } catch {
    return {}
  }
}

export function writeCopies(data: string, copies: Record<string, string>): void {
  mkdirSync(data, { recursive: true })
  writeFileSync(copiesFile(data), JSON.stringify({ copies }, null, 1))
}
