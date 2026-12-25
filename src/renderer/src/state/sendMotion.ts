import { gliding } from './scrollEnd'
import { motionStill } from './panelMotion'

/**
 * A message sent from here drips out of the message box (Eric, 2026-12-24): the chat eases up by the new message, whose
 * bubble comes out from behind the box trailing a short liquid thread, which snaps almost at once and melts back into
 * both. The phone draws the same (hermes-conduit `Conduit/Views/SentBubbleDrip.swift`).
 *
 * The ease is of the scroll position, always toward where the end is now, so what arrives under the message meanwhile
 * (the working line) is taken in rather than jumped to. Where the chat has less to scroll than the message has to come
 * (a short chat, a box that just got shorter), the message's own row makes up the rest. Until it lands the reader counts as at the end (scrollEnd.ts's
 * atEnd). A wheel, a touch, the scrollbar or a paging key takes the chat back at once. Under Reduce Motion nothing
 * travels: the bubble fades in where it belongs.
 */
export const GLIDE_MS = 340
/** The furthest a message travels: a long one, or a reader far up the chat, starts this close to its place. */
export const GLIDE_FROM = 150
/** How far the bubble is from the box when the thread snaps. */
export const THREAD_SNAP = 40
/** How long the snapped ends take to melt back. */
export const THREAD_MELT_MS = 150
/** The box further than this under the rows has something between them (a dock): the thread would cross it, so there is none. */
export const THREAD_REACH = 28

/** How far along a glide is, from 0 to 1, `p` of the way through its time. */
export const glideEase = (p: number): number => (p <= 0 ? 0 : p >= 1 ? 1 : 1 - Math.pow(1 - p, 3) * (1 + 0.6 * p))

const n = (value: number) => value.toFixed(1)
const n2 = (value: number) => value.toFixed(2)

/** The bubble and the box it leaves, in the overlay's own coordinates. `floor` is where the rows are cut off. */
export type ThreadAt = { left: number; right: number; bottom: number; floor: number; box: number }

/**
 * The thread's outline: whole while `melted` is null, thinner the further the bubble is, and after it snapped the two
 * ends, `melted` (0 to 1) of the way back into the bubble and the box. Null once there's nothing left to draw.
 */
export function threadPath(at: ThreadAt, melted: number | null): string | null {
  const width = at.right - at.left
  const x = at.right - Math.min(width / 2, 64)
  const half = Math.min(width / 2 - 12, 34)
  const gap = at.box - at.bottom
  if (half <= 4 || gap < 0) return null
  if (melted === null) {
    const q = Math.min(1, gap / THREAD_SNAP)
    const waist = half * (0.92 - 0.86 * q * q * (3 - 2 * q))
    const top = half * (1 - 0.2 * q)
    const foot = half * (1.1 - 0.2 * q)
    const from = at.bottom - 0.5
    const mid = at.bottom + gap * 0.52
    const to = at.box + 2
    return (
      `M${n(x - top)} ${n(from)}C${n(x - top * 0.7)} ${n(at.bottom + gap * 0.12)} ${n(x - waist)} ${n(mid - gap * 0.24)} ${n(x - waist)} ${n(mid)}` +
      `S${n(x - foot * 0.75)} ${n(at.box - gap * 0.06)} ${n(x - foot)} ${n(to)}L${n(x + foot)} ${n(to)}` +
      `C${n(x + foot * 0.75)} ${n(at.box - gap * 0.06)} ${n(x + waist)} ${n(mid + gap * 0.24)} ${n(x + waist)} ${n(mid)}` +
      `S${n(x + top * 0.7)} ${n(at.bottom + gap * 0.12)} ${n(x + top)} ${n(from)}Z`
    )
  }
  const left = 1 - glideEase(melted)
  if (left < 0.02) return null
  const bead = (reach: number, y: number, tip: number) =>
    `M${n(x - reach)} ${n(y)}C${n(x - reach * 0.35)} ${n(y)} ${n(x - reach * 0.42)} ${n(tip)} ${n(x)} ${n(tip)}` +
    `S${n(x + reach * 0.35)} ${n(y)} ${n(x + reach)} ${n(y)}Z`
  return bead(half * 0.65, at.bottom - 0.5, at.bottom + THREAD_SNAP * 0.4 * left) + bead(half * 0.8, at.box + 2, at.box - THREAD_SNAP * 0.34 * left)
}

/** What of the bubble the rows' edge cuts off, down to the box: drawn on, so it leaves the box and not the edge. */
export function cutOffPath(at: ThreadAt): string | null {
  if (at.bottom <= at.floor) return null
  const end = Math.min(at.bottom, at.box + 30)
  const r = Math.min(21, (at.right - at.left) / 2, end - at.floor + 21)
  const top = Math.min(at.floor, end - r)
  // Only below the edge: above it the bubble itself is drawn, words and all.
  return top < at.floor
    ? `M${n(at.left)} ${n(at.floor)}Q${n(at.left)} ${n(end)} ${n(at.left + r)} ${n(end)}H${n(at.right - r)}Q${n(at.right)} ${n(end)} ${n(at.right)} ${n(at.floor)}Z`
    : `M${n(at.left)} ${n(at.floor)}V${n(end - r)}Q${n(at.left)} ${n(end)} ${n(at.left + r)} ${n(end)}H${n(at.right - r)}Q${n(at.right)} ${n(end)} ${n(at.right)} ${n(end - r)}V${n(at.floor)}Z`
}

const SVG = 'http://www.w3.org/2000/svg'

/** The thread's layer over a chat's pane: out of the way of the pointer and of a screen reader. */
class Thread {
  private readonly svg = document.createElementNS(SVG, 'svg')
  private readonly path = document.createElementNS(SVG, 'path')
  private snappedAt: number | null = null
  private landed = false
  private readonly drawnFrom = performance.now()

  constructor(
    private readonly pane: HTMLElement,
    private readonly scroller: HTMLElement,
    private readonly box: HTMLElement,
    private readonly bubble: () => HTMLElement | null
  ) {
    this.svg.setAttribute('class', 'sent-thread')
    this.svg.setAttribute('aria-hidden', 'true')
    this.svg.append(this.path)
    pane.append(this.svg)
  }

  /** The message is where it stays: a thread that hasn't snapped by then lets go there, however near the box that is. */
  land(): void {
    this.landed = true
  }

  /** Draws this frame; false once it's over. */
  draw(now: number): boolean {
    const bubble = this.bubble()
    if (!bubble) return false
    const pane = this.pane.getBoundingClientRect()
    const from = bubble.getBoundingClientRect()
    const box = this.box.getBoundingClientRect().top - pane.top
    const at: ThreadAt = {
      left: from.left - pane.left,
      right: from.right - pane.left,
      bottom: from.bottom - pane.top,
      floor: this.scroller.getBoundingClientRect().bottom - pane.top,
      box
    }
    // A dock that opened between them meanwhile cuts it too, and nothing keeps it past the longest a message takes.
    const cut = this.landed || box - at.floor > THREAD_REACH || now - this.drawnFrom > GLIDE_MS * 2
    if (this.snappedAt === null && (cut || box - at.bottom >= THREAD_SNAP)) this.snappedAt = now
    const melted = this.snappedAt === null ? null : (now - this.snappedAt) / THREAD_MELT_MS
    if (melted !== null && melted >= 1) return false
    this.path.setAttribute('d', (cutOffPath(at) ?? '') + (threadPath(at, melted) ?? ''))
    // As faded as a bubble still on its way to Hermes, or a seam shows where they meet.
    this.svg.style.opacity = this.fade(bubble)
    // Nothing over the box itself.
    this.svg.style.clipPath = `inset(0 0 ${Math.max(0, pane.height - box - 1)}px 0)`
    return true
  }

  private fade(bubble: HTMLElement): string {
    const row = bubble.closest<HTMLElement>('.user')
    return n2(Number(getComputedStyle(bubble).opacity || 1) * (row && row !== bubble ? Number(getComputedStyle(row).opacity || 1) : 1))
  }

  remove(): void {
    this.svg.remove()
  }
}

/** A sent message's row on its way: how much further than the scroll it has to come, and since when. */
type Rising = { bubble: () => HTMLElement | null; row: HTMLElement | null; gap: number; from: number }

/** Keeps a chat's scroller at its end, eased for a message sent from here and what comes right under it. */
export class EndFollower {
  private glide: { gap: number; from: number } | null = null
  private end = 0
  private frame = 0
  private thread: Thread | null = null
  private rising: Rising[] = []
  /** The message just sent, until the follow that brings it in. */
  private arriving: (() => HTMLElement | null) | null = null

  constructor(
    private readonly el: HTMLElement,
    /** Whether the reader still follows the end: a jump elsewhere takes the chat from a glide. */
    private readonly following: () => boolean
  ) {}

  /** To the end: at once, or `eased` there. A glide under way goes on to where the end is now. */
  follow(eased = false): void {
    const { el } = this
    const now = performance.now()
    const arriving = this.arriving
    this.arriving = null
    if (this.glide) {
      this.retarget(now, eased)
      this.raise(arriving, now)
      return
    }
    const end = this.endNow()
    const gap = Math.min(end - el.scrollTop, GLIDE_FROM)
    if (!eased || (gap < 1 && !arriving) || motionStill() || typeof requestAnimationFrame !== 'function') {
      el.scrollTop = el.scrollHeight
      return
    }
    this.end = end
    this.glide = { gap, from: now }
    el.scrollTop = end - gap
    this.raise(arriving, now)
    gliding.add(el)
    el.addEventListener('wheel', this.taken, { passive: true })
    el.addEventListener('touchstart', this.taken, { passive: true })
    el.addEventListener('pointerdown', this.taken)
    el.addEventListener('keydown', this.taken)
    this.run()
  }

  /**
   * A message was just sent from here: `bubble` finds it once it's drawn. Call before following it to the end. `threads`
   * is false for one that only passes through on its way to the queue's dock.
   */
  sent(bubble: () => HTMLElement | null, threads = true): void {
    // The one before lets go at once: its message only settles.
    this.dropThread()
    if (motionStill()) {
      const at = bubble()
      if (typeof at?.animate === 'function') at.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
      return
    }
    this.arriving = bubble
    const pane = this.el.closest<HTMLElement>('.chat')
    const box = pane?.querySelector<HTMLElement>('.composer')
    if (!threads || !pane || !box) return
    if (box.getBoundingClientRect().top - this.el.getBoundingClientRect().bottom > THREAD_REACH) return
    this.thread = new Thread(pane, this.el, box, bubble)
  }

  /** Leaves the chat where it is: the reader, or a jump, has it now. */
  stop(): void {
    this.glide = null
    this.arriving = null
    for (const each of this.rising) each.row?.style.removeProperty('translate')
    this.rising = []
    gliding.delete(this.el)
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) this.el.removeEventListener(type, this.taken)
    this.dropThread()
  }

  destroy(): void {
    this.stop()
    if (this.frame) cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  private readonly taken = (event: Event) => {
    // On down toward the end is where the glide goes anyway, and a press on a message isn't a scroll; one on the scrollbar is.
    if (event.type === 'wheel' && (event as WheelEvent).deltaY >= 0) return
    if (event.type === 'pointerdown' && event.target !== this.el) return
    if (event.type === 'keydown' && !['ArrowUp', 'PageUp', 'Home'].includes((event as KeyboardEvent).key)) return
    this.stop()
  }

  /** Where the end is, whatever of a rising row hangs below it. */
  private endNow(): number {
    for (const each of this.rising) each.row?.style.removeProperty('translate')
    const end = this.el.scrollHeight - this.el.clientHeight
    this.place()
    return end
  }

  /** Starts a sent message out of sight behind the box: the glide brings the rows, and its own row comes the rest. */
  private raise(bubble: (() => HTMLElement | null) | null, now: number): void {
    const at = bubble?.()
    if (!bubble || !at || !this.glide) return
    const seen = at.getBoundingClientRect()
    const hidden = this.el.getBoundingClientRect().bottom - seen.top
    // Only up from under the edge it's cut off at, and no further than any message travels.
    const travels = this.glide.gap * (1 - glideEase((now - this.glide.from) / GLIDE_MS))
    const gap = Math.min(hidden, GLIDE_FROM - travels)
    if (gap < 1) return
    this.rising.push({ bubble, row: null, gap, from: now })
    this.place(now)
  }

  /** Puts each rising row where it is by now. */
  private place(now = performance.now()): void {
    this.rising = this.rising.filter(each => {
      const row = each.bubble()?.closest<HTMLElement>('.user') ?? null
      if (each.row !== row) each.row?.style.removeProperty('translate')
      each.row = row
      const left = each.gap * (1 - glideEase((now - each.from) / GLIDE_MS))
      if (left < 0.5) {
        row?.style.removeProperty('translate')
        return false
      }
      row?.style.setProperty('translate', `0 ${n(left)}px`)
      return true
    })
  }

  /** The end moved under a glide: the rows stay where they're seen, and it goes on from there. */
  private retarget(now: number, eased: boolean): void {
    const glide = this.glide!
    const end = this.endNow()
    const moved = end - this.end
    if (Math.abs(moved) < 0.5) return
    this.end = end
    const left = 1 - glideEase((now - glide.from) / GLIDE_MS)
    const gap = Math.max(0, Math.min(glide.gap * left + moved, GLIDE_FROM))
    // A reply being written can't put the landing off: only what's eased for starts the time again.
    if (eased || left < 0.01) this.glide = { gap, from: now }
    else glide.gap = gap / left
  }

  private run(): void {
    if (this.frame) return
    this.frame = requestAnimationFrame(now => {
      this.frame = 0
      if (this.glide) {
        if (!this.following()) this.stop()
        else {
          this.retarget(now, false)
          const p = (now - this.glide.from) / GLIDE_MS
          this.place(now)
          this.el.scrollTop = this.end - this.glide.gap * (1 - glideEase(p))
          if (p >= 1 && !this.rising.length) this.land()
        }
      }
      if (this.thread && !this.thread.draw(now)) this.dropThread()
      if (this.glide || this.thread) this.run()
    })
  }

  /** At the end: the thread, if it hasn't snapped yet, finishes by itself. */
  private land(): void {
    const { thread } = this
    this.thread = null
    this.stop()
    this.el.scrollTop = this.el.scrollHeight
    thread?.land()
    this.thread = thread
  }

  private dropThread(): void {
    this.thread?.remove()
    this.thread = null
  }
}
