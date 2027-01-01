import { t } from '../../../shared/i18n'
import { motionStill } from './panelMotion'

/**
 * The Workstreams guide's drawing on the desktop, as Eric picked it (Orbit,
 * 2026-12-25): the bot takes two messages sent at different times, keeps both
 * going, and each one's name leaves for the place the app really keeps it,
 * where it's opened and changed. Two answers come back, each by itself. It
 * must never read as one message split into parts.
 *
 * One clock: `draw(t)` sets everything for the moment `t`, in seconds. The
 * phone draws the same story its own way (WorkstreamsStory.swift).
 */
export const STORY_END = 10.6
/** Just before the names leave for their places: where the story takes up in the bot's own chat, after a session told the rest. */
export const STORY_LEAVES = 4.7
/** Under Reduce Motion: these moments as still pictures, changed in place. */
export const STORY_STILLS = [1, 2.55, 3.4, 4.7, 6.25, 7.2, 9.35, STORY_END]
const STILL_MS = 1500
const HEIGHT = 186
const OPEN = 4.75
const FLY = 1.05
const PRESS = 6.3
const WORD = [6.75, 7.6] as const
const TOLD = 7.75

type RGB = [number, number, number]
type Point = [number, number]
type Beat = readonly [at: number, words: string]

export interface StoryJob {
  name: string
  ask: string
  time: string
  back: string
  answer: string
  /** Seconds: its message, its thread, its name leaving, its answer. */
  on: number
  go: number
  fly: number
  at: number
  notes: Beat[]
  row: Beat[]
}

/** The two requests: nothing to do with each other, twelve minutes apart. */
export function storyJobs(): StoryJob[] {
  const step = (n: number, count: number) => t('Step {step} of {count}', { step: n, count })
  return [
    {
      name: t('Internet plans'), ask: t('Compare home internet plans'), time: '9:40', back: '9:58', answer: t('Internet plans: fiber costs least'),
      on: 0.2, go: 1.1, fly: 4.9, at: 8.3,
      notes: [[0, t('Looking…')], [3.3, t('{done} of {count} compared', { done: 2, count: 5 })], [7.2, t('{done} of {count} compared', { done: 4, count: 5 })], [8.3, t('Asked at {time}', { time: '9:40' })]],
      row: [[0, step(1, 5)], [3.3, step(2, 5)], [7.2, step(4, 5)], [8.3, t('Example')]]
    },
    {
      name: t('Wedding toast'), ask: t('Also, help me draft a toast'), time: '9:52', back: '10:04', answer: t('Wedding toast: ready, under a minute'),
      on: 2.7, go: 3.5, fly: 5.1, at: 9.5,
      notes: [[0, t('Drafting…')], [7.75, t('Shortening…')], [9.5, t('Asked at {time}', { time: '9:52' })]],
      row: [[0, step(1, 2)], [7.75, step(2, 2)], [9.5, t('Example')]]
    }
  ]
}

const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, p: number) => a + (b - a) * p
const inOut = (p: number) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2)
const out = (p: number) => 1 - (1 - p) ** 3
const seg = (now: number, a: number, b: number, ease = out) => ease(clamp((now - a) / (b - a)))
const mix = (a: RGB, b: RGB, p: number): RGB => [0, 1, 2].map(i => Math.round(lerp(a[i]!, b[i]!, p))) as RGB
const rgb = (c: RGB, a = 1) => `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${a})`
type Curve = [Point, Point, Point, Point]
const along = (p: Curve, s: number): Point => {
  const u = 1 - s
  const k = [u * u * u, 3 * u * u * s, 3 * u * s * s, s * s * s]
  return [0, 1].map(i => p.reduce((sum, point, n) => sum + point[i]! * k[n]!, 0)) as Point
}
/** The words said at `now`, and how clearly while they change. */
export function beatAt(beats: readonly Beat[], now: number): { words: string; clear: number } {
  let words = beats[0]![1]
  for (const [at, next] of beats) if (now >= at) words = next
  return { words, clear: Math.min(1, ...beats.slice(1).map(([at]) => clamp(Math.abs(now - at) / 0.16))) }
}

/** Where the two names go, measured as the drawing starts: the rows under the bot, or the side panel's button. */
export type StoryPlace = { kind: 'rows'; box: HTMLElement; rows: HTMLElement[] } | { kind: 'spot'; el: HTMLElement; from: 'start' | 'end' } | null

export interface StoryParts {
  stage: HTMLElement
  canvas: HTMLCanvasElement
  hub: HTMLElement
  example: HTMLElement
  asks: HTMLElement[]
  times: HTMLElement[]
  lanes: HTMLElement[]
  answers: HTMLElement[]
  steer: HTMLElement
}

export class OrbitStory {
  t = 0
  private frame = 0
  private timer = 0
  private width = 0
  private ctx: CanvasRenderingContext2D | null = null
  private colors = { gold: [224, 171, 71] as RGB, live: [126, 166, 255] as RGB, done: [79, 201, 127] as RGB, ink: [255, 255, 255] as RGB }
  private widths = { asks: [0, 0], steer: 0 }
  private carry: HTMLElement[] = []
  private paths: { path: SVGPathElement; length: number; bare: boolean }[] = []
  /** The pointer was over the list as the rows were due: they wait until it has left. */
  private waits = false
  private was = 0
  private playing = false
  private readonly leave = () => {
    this.waits = false
    // Late, it opens by itself instead of by the clock.
    if (this.place?.kind === 'rows' && !motionStill()) this.place.box.style.transition = 'height 0.2s ease'
    this.draw(this.t)
  }

  constructor(
    private readonly parts: StoryParts,
    readonly jobs: StoryJob[],
    private readonly place: StoryPlace,
    private readonly chat: HTMLElement,
    private readonly onEnd: () => void
  ) {
    parts.stage.style.height = `${HEIGHT}px`
    this.layout()
  }

  /** Reads the sizes, the colors of the theme in force and where the names go. */
  layout(): void {
    const { stage, canvas } = this.parts
    this.width = stage.clientWidth
    const scale = Math.min(3, (window.devicePixelRatio || 1) * 1.5)
    canvas.width = this.width * scale
    canvas.height = (HEIGHT + 28) * scale
    canvas.style.width = `${this.width}px`
    canvas.style.height = `${HEIGHT + 28}px`
    this.ctx = canvas.getContext('2d')
    this.ctx?.setTransform(scale, 0, 0, scale, 0, 20 * scale)
    const probe = document.createElement('i')
    stage.append(probe)
    const read = (name: string, fallback: RGB): RGB => {
      probe.style.color = `var(${name})`
      const parts = getComputedStyle(probe).color.match(/[\d.]+/g)?.map(Number)
      return parts && parts.length >= 3 ? [parts[0]!, parts[1]!, parts[2]!] : fallback
    }
    this.colors = { gold: read('--accent', this.colors.gold), live: read('--working', this.colors.live), done: read('--success', this.colors.done), ink: read('--text', this.colors.ink) }
    probe.remove()
    this.widths = { asks: this.parts.asks.map(el => el.offsetWidth), steer: this.parts.steer.offsetWidth }
    this.route()
  }

  /** The names' ways: out beside the messages, never over them, and into their places. */
  private route(): void {
    for (const el of this.carry) el.remove()
    this.carry = []
    this.paths = []
    const { place } = this
    if (!place) return
    const stage = this.parts.stage.getBoundingClientRect()
    const chat = this.chat.getBoundingClientRect()
    const spread = this.spread
    const end = place.kind === 'spot' && place.from === 'end'
    const side = end ? 1 : -1
    const column = this.chat.querySelector('.transcript-inner')
    const edges = column ? column.getBoundingClientRect() : chat
    const pad = column ? parseFloat(getComputedStyle(column).paddingLeft) || 0 : 0
    this.paths = this.jobs.map((job, k) => {
      const name = document.createElement('span')
      name.className = `story-carry${end ? ' from-end' : ''}`
      name.setAttribute('aria-hidden', 'true')
      name.append(document.createElement('i'), document.createElement('span'))
      name.lastElementChild!.textContent = job.name
      document.body.append(name)
      this.carry.push(name)
      const x0 = stage.left + stage.width / 2 + (k ? spread : -spread)
      const y0 = stage.top + 78
      const X = end ? chat.right - 22 : chat.left - 13
      const target = (place.kind === 'rows' ? (place.rows[k]!.querySelector('.bot-side-kid-mark') ?? place.rows[k]!) : place.el).getBoundingClientRect()
      const x1 = target.left + target.width / 2
      const y1 = target.top + target.height / 2
      const over =
        end === (k === 0)
          ? `C ${x0 + side * 30} ${y0 - 66}, ${x0 + side * spread * 2 - side * 30} ${y0 - 66}, ${x0 + side * spread * 2} ${y0 - 34}`
          : `C ${x0 + side * 6} ${y0 - 22}, ${x0 + side * 14} ${y0 - 28}, ${x0 + side * 26} ${y0 - 34}`
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
      const inset = end ? 0 : Math.min(40, Math.abs(X - x1) / 2)
      path.setAttribute('d', `M ${x0} ${y0} ${over} S ${X} ${y0 - 26}, ${X} ${y0 - 78} L ${X} ${y1 + 46} Q ${X} ${y1}, ${x1 + inset} ${y1} L ${x1} ${y1}`)
      // Beside a narrow chat there's no room for words next to the messages: the light goes on alone.
      const room = end ? chat.right - (edges.right - pad) + 8 : edges.left + pad - X
      return { path, length: path.getTotalLength?.() ?? 0, bare: room < name.offsetWidth + 10 }
    })
  }

  private get spread(): number {
    return Math.min(128, this.width * 0.34)
  }

  play(still: boolean): void {
    this.stopClock()
    this.playing = true
    // From where the drawing stands: a guide that begins later in the story doesn't tell the rest again.
    if (still) return this.stills(Math.max(0, STORY_STILLS.findIndex(at => at >= this.t)))
    let last = 0
    const from = this.t
    let gone = 0
    const tick = (now: number) => {
      // A late frame doesn't skip a part of the story.
      if (last) gone += Math.min(0.05, (now - last) / 1000)
      last = now
      this.draw(Math.min(STORY_END, from + gone))
      if (this.t < STORY_END) this.frame = requestAnimationFrame(tick)
      else this.finished()
    }
    this.frame = requestAnimationFrame(tick)
  }

  private stills(n: number): void {
    this.draw(STORY_STILLS[n]!)
    this.parts.stage.animate?.([{ opacity: n ? 0.25 : 0 }, { opacity: 1 }], 180)
    if (n < STORY_STILLS.length - 1) this.timer = window.setTimeout(() => this.stills(n + 1), STILL_MS)
    else this.finished()
  }

  private finished(): void {
    this.playing = false
    this.onEnd()
  }

  /** A moment as it is, for the end shown again and for tests. */
  seek(now: number): void {
    this.stopClock()
    this.draw(now)
  }

  private stopClock(): void {
    cancelAnimationFrame(this.frame)
    window.clearTimeout(this.timer)
  }

  /** Ends the drawing and takes away everything it put outside its own box. */
  stop(): void {
    this.stopClock()
    this.playing = false
    for (const el of this.carry) el.remove()
    this.carry = []
    const { place } = this
    if (place?.kind === 'spot') place.el.classList.remove('story-lit', 'story-pulse')
    if (place?.kind === 'rows') place.box.closest('.bot-side')?.removeEventListener('mouseleave', this.leave)
  }

  private put(el: HTMLElement, x: number, y: number, opacity = 1, scale = 1): void {
    el.style.transform = `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px)${scale === 1 ? '' : ` scale(${scale.toFixed(3)})`}`
    el.style.opacity = opacity.toFixed(3)
  }

  private dot(at: Point, r: number, c: RGB, a = 1): void {
    const { ctx } = this
    if (!ctx) return
    ctx.fillStyle = rgb(c, a * 0.18)
    ctx.beginPath()
    ctx.arc(at[0], at[1], r * 2.4, 0, 7)
    ctx.fill()
    ctx.fillStyle = rgb(c, a)
    ctx.beginPath()
    ctx.arc(at[0], at[1], r, 0, 7)
    ctx.fill()
  }

  /** A liquid strand: thick where it leaves, thin on the way, a bead at its head while it grows. */
  private strand(p: Curve, grown: number, thick: number, from: RGB, to: RGB, a: number): void {
    const { ctx } = this
    if (!ctx || grown <= 0 || a <= 0) return
    const left: Point[] = []
    const right: Point[] = []
    for (let i = 0; i <= 30; i++) {
      const s = (grown * i) / 30
      const [x, y] = along(p, s)
      const [x2, y2] = along(p, Math.min(1, s + 0.01))
      const [x1, y1] = along(p, Math.max(0, s - 0.01))
      const l = Math.hypot(x2 - x1, y2 - y1) || 1
      const w = 0.85 + (thick * clamp(0.25 + grown * 1.1) - 0.85) * (1 - (s / Math.max(grown, 0.4)) * 0.8) ** 3 + (grown < 1 ? 1.6 * clamp((i / 30 - 0.8) / 0.2) : 0)
      left.push([x - ((y2 - y1) / l) * w, y + ((x2 - x1) / l) * w])
      right.unshift([x + ((y2 - y1) / l) * w, y - ((x2 - x1) / l) * w])
    }
    const fill = ctx.createLinearGradient(p[0][0], p[0][1], p[3][0], p[3][1])
    fill.addColorStop(0, rgb(from, a))
    fill.addColorStop(1, rgb(to, a))
    ctx.fillStyle = fill
    ctx.beginPath()
    ;[...left, ...right].forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)))
    ctx.closePath()
    ctx.fill()
    if (grown < 1) this.dot(along(p, grown), 3.6, to, a)
  }

  draw(now: number): void {
    this.t = now
    this.ctx?.clearRect(0, -20, this.width, HEIGHT + 60)
    const pulse = seg(now, PRESS, PRESS + 0.25) * (1 - seg(now, TOLD, TOLD + 0.7))
    this.drawOrbit(now, pulse)
    this.drawPlace(now, pulse)
    this.was = now
  }

  private drawOrbit(now: number, pulse: number): void {
    const { ctx, width, jobs, parts, colors } = this
    const cx = width / 2
    const cy = 92
    const spread = this.spread
    const sy = cy - 14
    this.put(parts.example, 2, -8, seg(now, 0, 0.5))
    const drops = jobs.map(job => seg(now, job.go - 0.1, job.go + 0.4, x => x * x))
    const gulp = Math.max(...jobs.map(job => seg(now, job.go + 0.35, job.go + 0.5) * (1 - seg(now, job.go + 0.5, job.go + 0.95))))
    this.put(parts.hub, cx - 25, cy - 25, seg(now, 0.1, 0.6), 1 + gulp * 0.09)
    if (gulp) this.dot([cx, cy], 14, colors.gold, gulp * 0.6)
    if (ctx) {
      ctx.lineCap = 'round'
      ctx.lineWidth = 2.6
    }
    jobs.forEach((job, k) => {
      const side = k ? 1 : -1
      const x = cx + side * spread
      const shown = seg(now, job.on, job.on + 0.45)
      const done = seg(now, job.at, job.at + 0.35)
      const color = mix(colors.live, colors.done, done)
      const px = (width - this.widths.asks[k]!) / 2
      const drop = drops[k]!
      this.put(parts.asks[k]!, px, lerp(lerp(16, 4, seg(now, job.on, job.on + 0.5)), cy - 17, drop), shown * (1 - seg(now, job.go + 0.28, job.go + 0.44)), lerp(1, 0.12, drop))
      this.put(parts.times[k]!, px + this.widths.asks[k]! + 7, 13, shown * (1 - seg(now, job.go - 0.1, job.go + 0.15)))
      // Each has its own half of the ring, which closes as it reports.
      const start = k ? -Math.PI / 2 + 0.13 : Math.PI / 2 + 0.13
      const half = Math.PI - 0.26
      const back = seg(now, job.at + 0.5, job.at + 0.95)
      const arc = (part: number, style: string) => {
        if (!ctx) return
        ctx.strokeStyle = style
        ctx.beginPath()
        ctx.arc(cx, cy, 32, start, start + half * part)
        ctx.stroke()
      }
      arc(1, rgb(colors.ink, 0.15 * seg(now, 0.4, 0.9)))
      if (back) arc(back, rgb(colors.done, 0.95))
      const go = job.go + 0.45
      const grown = seg(now, go, go + 0.7, inOut)
      const from: Point = [cx + side * 34, cy - 4]
      const tip: Point = [x - side * 11, sy]
      const way: Curve = [from, [lerp(from[0], tip[0], 0.35), from[1] - 24], [lerp(from[0], tip[0], 0.7), tip[1] - 18], tip]
      this.strand(way, grown, lerp(7, 1.3, seg(now, go + 0.3, go + 1.1)), colors.gold, color, lerp(1, 0.6, seg(now, go + 0.9, go + 1.7)))
      if (grown >= 1 && now < job.at) {
        const u = (now * 0.6 + k * 0.4) % 1
        this.dot(along(way, u), 1.8, mix(colors.gold, colors.live, u), Math.sin(u * Math.PI) * 0.9)
      }
      const home = seg(now, job.at + 0.1, job.at + 0.6, inOut)
      if (home > 0 && home < 1) this.dot(along(way, 1 - home), 3, colors.done)
      const lane = parts.lanes[k]!
      const there = seg(now, go + 0.55, go + 0.85)
      this.put(lane, x - 58, sy - 7, there, lerp(0.85, 1, there))
      lane.tabIndex = there > 0.5 ? 0 : -1
      const said = beatAt(job.notes, now)
      const small = lane.querySelector<HTMLElement>('small')!
      if (small.textContent !== said.words) small.textContent = said.words
      small.style.opacity = said.clear.toFixed(3)
      const mark = lane.querySelector<HTMLElement>('.story-mark')!
      mark.style.background = rgb(color)
      mark.style.boxShadow = k && pulse ? `0 0 0 ${(pulse * 5).toFixed(1)}px ${rgb(colors.gold, 0.34)}` : 'none'
      ;(mark.firstElementChild as HTMLElement | SVGElement | null)?.style.setProperty('opacity', done.toFixed(3))
      const answer = seg(now, job.at + 0.6, job.at + 1)
      this.put(parts.answers[k]!, 0, 139 + k * 22 + lerp(5, 0, answer), answer)
    })
    const said = seg(now, WORD[0], WORD[1], inOut)
    const [x, y] = along([[cx, HEIGHT + 14], [cx + spread * 0.9, HEIGHT + 4], [cx + spread * 1.1, sy + 74], [cx + spread, sy + 4]], said)
    this.put(parts.steer, clamp(x - this.widths.steer / 2, 0, Math.max(0, width - this.widths.steer)), y - 13, seg(now, WORD[0], WORD[0] + 0.2) * (1 - seg(now, TOLD - 0.08, TOLD + 0.04)), lerp(1, 0.3, seg(now, WORD[1] - 0.1, TOLD)))
  }

  /** The names on their way to where they live, and what stands there. */
  private drawPlace(now: number, pulse: number): void {
    const { place, colors } = this
    if (!place) return
    // The list may have moved since the drawing began: where it is as the names leave.
    if (now >= OPEN && this.was < OPEN) this.route()
    if (place.kind === 'rows') {
      // The list is never moved under someone's pointer: the rows wait until it has left.
      if (now >= OPEN && this.was < OPEN && this.playing) {
        const list = place.box.closest('.bot-side')
        if (list?.matches(':hover')) {
          this.waits = true
          list.addEventListener('mouseleave', this.leave, { once: true })
        }
      }
      const open = this.waits ? 0 : seg(now, OPEN, OPEN + 0.4, inOut)
      place.box.style.height = `${(place.box.scrollHeight * open).toFixed(1)}px`
      place.box.style.setProperty('--story-line', String(seg(now, this.jobs[0]!.fly + FLY - 0.2, this.jobs[0]!.fly + FLY + 0.3)))
    }
    this.jobs.forEach((job, k) => {
      const way = this.paths[k]
      const name = this.carry[k]
      if (!way || !name) return
      const gone = seg(now, job.fly, job.fly + FLY, x => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2))
      const landed = seg(now, job.fly + FLY - 0.1, job.fly + FLY + 0.15)
      if (way.length) {
        const at = way.path.getPointAtLength(way.length * gone)
        const back = place.kind === 'spot' && place.from === 'end' ? name.offsetWidth - 4 : 4
        name.style.transform = `translate(${(at.x - back).toFixed(1)}px, ${(at.y - 10).toFixed(1)}px) scale(${lerp(1, 0.92, seg(gone, 0, 0.25)).toFixed(3)})`
      }
      name.style.opacity = this.waits || now < job.fly || now > job.fly + FLY + 0.2 ? '0' : (Math.min(1, (now - job.fly) / 0.12) * (1 - landed)).toFixed(3)
      // Only its light goes in among the header's buttons.
      const words = way.bare ? 1 - seg(gone, 0.12, 0.3) : place.kind === 'spot' && place.from === 'end' ? 1 - seg(gone, 0.62, 0.78) : 1
      ;(name.lastElementChild as HTMLElement).style.opacity = words.toFixed(3)
      if (place.kind !== 'rows') return
      const row = place.rows[k]!
      const there = landed > 0.5 && !this.waits
      row.style.opacity = landed.toFixed(3)
      row.style.pointerEvents = there ? '' : 'none'
      row.tabIndex = there ? 0 : -1
      const note = row.querySelector<HTMLElement>('.bot-side-kid-note')!
      const said = beatAt(job.row, now)
      if (note.textContent !== said.words) note.textContent = said.words
      note.style.opacity = said.clear.toFixed(3)
      row.classList.toggle('tone-working', now < job.at)
      row.classList.toggle('tone-done', now >= job.at)
      const lit = Math.max(k ? pulse : 0, seg(now, job.fly + FLY - 0.1, job.fly + FLY) * (1 - seg(now, job.fly + FLY + 0.2, job.fly + FLY + 0.9)) * 0.55)
      row.style.boxShadow = lit ? `inset 0 0 0 1.5px ${rgb(colors.gold, Number((lit * 0.9).toFixed(2)))}` : ''
      row.style.background = k && now >= PRESS && now < TOLD + 0.7 ? rgb(colors.gold, Number((0.2 * (1 - seg(now, PRESS, PRESS + 0.5)) + 0.09 * pulse).toFixed(3))) : ''
    })
    if (place.kind === 'spot') {
      place.el.classList.toggle('story-lit', now >= this.jobs[0]!.fly + FLY - 0.1)
      place.el.classList.toggle('story-pulse', now >= PRESS && now < TOLD)
    }
  }
}
