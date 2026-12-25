/** Pure helpers for the Studio window's layout and its Bring in an agent sheet. */
import { STUDIO_FPS, itemAt, stripTile, type Beat, type CutItem, type CutState } from '../../../shared/studio'

/** Where each item sits on the strip: from its start to the next one's (crossfades overlap, so lengths alone overrun the Cut). */
export function stripSpans(c: Pick<CutState, 'items'> & Partial<Pick<CutState, 'starts' | 'frames'>>): { from: number; to: number }[] {
  const starts = c.starts?.length === c.items.length ? c.starts : c.items.reduce<number[]>((acc, it, i) => [...acc, i ? acc[i - 1] + (c.items[i - 1].out - c.items[i - 1].in) - it.xfadeIn : 0], [])
  const end = c.frames || (c.items.length ? starts[starts.length - 1] + c.items[c.items.length - 1].out - c.items[c.items.length - 1].in : 0)
  return starts.map((from, i) => ({ from, to: i + 1 < starts.length ? starts[i + 1] : end }))
}

/** The picture strip's height, px: studio.css's .strip is this tall (test/studioTokens.test.ts holds them together). */
export const STRIP_PX_H = 64

/** Seconds between ruler ticks: about one every 90 px. */
export function tickStep(seconds: number, px: number): number {
  const want = (seconds * 90) / Math.max(1, px)
  return [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find(s => s >= want) ?? 600
}

/**
 * The stills a shot's span on a strip shows, from its render's filmstrip: one per tile-width of the span (at the
 * strip's height, 16:9), each the filmstrip tile nearest the middle of its part of the shot, and where in the
 * filmstrip image that tile sits. Never fewer than one, so a short shot keeps a picture.
 */
export function stripStills(o: { in: number; out: number; width: number; height: number; strip: { every: number; count: number } }): { tile: number; x: number; w: number }[] {
  const tw = (o.height * 16) / 9
  const n = Math.max(1, Math.round(o.width / tw))
  const w = o.width / n
  return Array.from({ length: n }, (_, k) => {
    const frame = o.in + ((k + 0.5) * (o.out - o.in)) / n
    return { tile: stripTile(o.strip, frame), x: k * w, w }
  })
}

/**
 * Which shots get a label on the timeline, left to right: a shot's number where it fits after the label before it,
 * with its title too when the shot is wide enough for both (about 6.5 px a character at 11 px), so 80 shots zoomed
 * out show every few numbers, and zoomed in show "7 Recognize me". Labels outside `from`..`to` px are left out.
 */
export function timelineLabels(shots: { i: number; x: number; w: number; title: string }[], view: { from: number; to: number }): { i: number; x: number; title: string }[] {
  const out: { i: number; x: number; title: string }[] = []
  let right = -Infinity
  const width = (s: string) => s.length * 6.5 + 10
  for (const s of shots) {
    if (s.x + s.w < view.from || s.x > view.to) continue
    const num = width(String(s.i + 1))
    if (s.x < right + 4 || num > Math.max(s.w, 0) + 18) continue
    const full = s.title ? num + width(s.title) : num
    const title = s.title && full <= s.w - 4 ? s.title : ''
    out.push({ i: s.i, x: s.x, title })
    right = s.x + (title ? full : num)
  }
  return out
}

/** Where a frame survives in another Cut: the same render frame, else the same offset in that shot or the same time. */
export function carry(from: { starts?: number[]; items: CutItem[]; fps?: number } | undefined, to: { starts?: number[]; items: CutItem[]; fps?: number; frames?: number } | undefined, frame: number): number {
  if (!to?.starts?.length) return 0
  const last = Math.max(0, (to.frames ?? 1) - 1)
  const p = from?.starts?.length ? itemAt(from, frame) : null
  if (p) {
    // the same shot again: the nth time it appears in the old Cut finds the nth in the new one, else the first
    const nth = from!.items.slice(0, p.i).filter(x => x.id === p.item.id).length
    const js = to.items.map((x: CutItem, j: number) => (x.id === p.item.id ? j : -1)).filter((j: number) => j >= 0)
    const j = js[nth] ?? js[0]
    if (j != null) {
      const next = to.items[j]
      const sameRender = next.hash === p.item.hash && next.version === p.item.version && (to.fps ?? STUDIO_FPS) === (from?.fps ?? STUDIO_FPS)
      // In-points can move without changing the render. Keep its original frame, or the nearest one that survived.
      const offset = sameRender ? p.item.in + p.offset - next.in : p.offset
      return Math.min(last, to.starts[j] + Math.max(0, Math.min(offset, next.out - next.in - 1)))
    }
  }
  const rate = (to.fps ?? STUDIO_FPS) / (from?.fps ?? STUDIO_FPS)
  return Math.max(0, Math.min(last, Math.round(frame * rate)))
}

/**
 * Where a change made on one Working Cut is in another: its own frames when it's the Cut it was made on, else the
 * same shot frames (its scene parts) wherever those shots are now, else its frames as they were, kept in the film.
 */
export function placeOf(ch: { cutKey?: string; cutFrames?: [number, number]; sceneParts?: { scene: string; from_frame: number; to_frame: number }[] }, c: Pick<CutState, 'key' | 'starts' | 'items' | 'frames'> | undefined): [number, number] | null {
  if (!ch.cutFrames || !c?.starts?.length) return null
  const last = Math.max(0, (c.frames ?? 1) - 1)
  const clamp = (f: number) => Math.max(0, Math.min(last, f))
  if (ch.cutKey && ch.cutKey === c.key) return [clamp(ch.cutFrames[0]), clamp(ch.cutFrames[1])]
  const at = (scene: string, f: number) => {
    const j = c.items.findIndex(x => x.id === scene)
    if (j < 0) return null
    const it = c.items[j]
    return clamp(c.starts![j] + Math.max(0, Math.min(it.out - it.in - 1, f - it.in)))
  }
  const parts = ch.sceneParts ?? []
  const a = parts.length ? at(parts[0].scene, parts[0].from_frame) : null
  const b = parts.length ? at(parts[parts.length - 1].scene, parts[parts.length - 1].to_frame) : null
  if (a != null) return [a, Math.max(a, b ?? a)]
  return [clamp(ch.cutFrames[0]), clamp(ch.cutFrames[1])]
}

/** The add-once config as Codex's ~/.codex/config.toml wants it (TOML; JSON strings are valid TOML basic strings). */
export function codexToml(json: string): string {
  try {
    const e = (JSON.parse(json) as { mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> }).mcpServers['conduit-studio']
    const q = (x: string) => JSON.stringify(x)
    const env = Object.entries(e.env ?? {}).map(([k, val]) => `${k} = ${q(val)}`)
    return ['[mcp_servers.conduit-studio]', `command = ${q(e.command)}`, `args = [${(e.args ?? []).map(q).join(', ')}]`, ...(env.length ? [`env = { ${env.join(', ')} }`] : [])].join('\n')
  } catch {
    return ''
  }
}

/** One way a Cut differs from another it's compared with, at the frame it happens in the first. */
export interface CutDifference {
  scene: string
  /** Where it is in the first Cut (for a shot only the other has: where it would have been). */
  frame: number
  kind: 'added' | 'removed' | 'version' | 'longer' | 'shorter'
  /** The versions, for 'version'; the change in seconds, for 'longer' and 'shorter'. */
  version?: [number, number]
  seconds?: number
}

/**
 * What's different in Cut `a` from Cut `b`, shot by shot in `a`'s order: shots only `a` has, shots only `b` has,
 * another version of a shot, and a shot held longer or shorter (by a tenth of a second or more). Shots match by
 * scene; a scene used twice matches in order.
 */
export function cutDifferences(a: Pick<CutState, 'items' | 'starts' | 'fps'>, b: Pick<CutState, 'items' | 'fps'>): CutDifference[] {
  const fa = a.fps ?? 30
  const fb = b.fps ?? 30
  const out: CutDifference[] = []
  const left = b.items.map((it, i) => ({ it, i }))
  const take = (id: string) => {
    const k = left.findIndex(x => x.it.id === id)
    return k < 0 ? null : left.splice(k, 1)[0]
  }
  a.items.forEach((it, i) => {
    const frame = a.starts?.[i] ?? 0
    const m = take(it.id)
    if (!m) return void out.push({ scene: it.id, frame, kind: 'added' })
    if (m.it.hash !== it.hash && m.it.version !== it.version) out.push({ scene: it.id, frame, kind: 'version', version: [it.version, m.it.version] })
    const d = Math.round(((it.out - it.in) / fa - (m.it.out - m.it.in) / fb) * 10) / 10
    if (Math.abs(d) >= 0.1) out.push({ scene: it.id, frame, kind: d > 0 ? 'longer' : 'shorter', seconds: Math.abs(d) })
  })
  // a shot only b has sits where the shot before it in b sits in a
  for (const { it, i } of left) {
    const before = b.items.slice(0, i).reverse().find(x => a.items.some(y => y.id === x.id))
    const j = before ? a.items.findIndex(y => y.id === before.id) : -1
    out.push({ scene: it.id, frame: j < 0 ? 0 : (a.starts?.[j + 1] ?? a.starts?.[j] ?? 0), kind: 'removed' })
  }
  return out.sort((x, y) => x.frame - y.frame)
}

/** A row of the Board: a beat and the Working Cut's shots that make it (indexes), or shots without a beat. */
export interface BoardRow {
  beat: Beat | null
  shots: number[]
}

/**
 * The shot list's rows: each beat is a shot, with its scene's run in the Working Cut (a scene two beats name is the
 * first one's; the second shows none). A shot of the film no beat names is a row of its own, after the beat whose
 * shot comes before it (before them all when none does), so a list that covers part of the film never stretches its
 * last shot over the rest. With no beats, the film in rows of `per` shots.
 */
export function boardRows(board: Beat[], c: Pick<CutState, 'items'> | undefined, per = 8): BoardRow[] {
  const items = c?.items ?? []
  if (!board.length) {
    const rows: BoardRow[] = []
    for (let i = 0; i < items.length; i += per) rows.push({ beat: null, shots: items.slice(i, i + per).map((_, k) => i + k) })
    return rows
  }
  const owner = new Map<number, number>()
  const own = board.map((b, k) => {
    const i = b.scene ? items.findIndex(x => x.id === b.scene) : -1
    if (i < 0 || owner.has(i)) return []
    const run: number[] = []
    for (let j = i; j < items.length && items[j].id === b.scene && !owner.has(j); j++) (run.push(j), owner.set(j, k))
    return run
  })
  // each shot no beat names goes after the beat that owns the nearest shot before it
  const after = new Map<number, number[]>()
  let last = -1
  items.forEach((_, j) => {
    if (owner.has(j)) last = owner.get(j)!
    else after.set(last, [...(after.get(last) ?? []), j])
  })
  const loose = (k: number) => (after.get(k) ?? []).map(j => ({ beat: null, shots: [j] }))
  return [...loose(-1), ...board.flatMap((b, k) => [{ beat: b, shots: own[k] }, ...loose(k)])]
}

/** Seconds as minutes and seconds, 4:04. */
export const mmss = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** How long ago, in the unit a person would say: [count, unit], 'now' under a minute. */
export function agoOf(ms: number, now: number): [number, 'now' | 'min' | 'h' | 'day'] {
  const m = Math.floor(Math.max(0, now - ms) / 60_000)
  if (m < 1) return [0, 'now']
  if (m < 60) return [m, 'min']
  if (m < 24 * 60) return [Math.floor(m / 60), 'h']
  return [Math.floor(m / (24 * 60)), 'day']
}

/**
 * Whether the cut shown came before the one beside it: passes in the order they were kept, the Working Cut after them
 * all. The Approved Cut has no place in that order.
 */
export function isOlder(v: { passes: { id: string }[] }, shown: string, beside: string): boolean {
  const at = (id: string) => (id === 'working' ? Infinity : v.passes.findIndex(p => p.id === id))
  const a = at(shown)
  const b = at(beside)
  return a >= 0 && b >= 0 && a < b
}
