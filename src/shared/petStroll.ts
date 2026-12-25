/**
 * A popped-out pet's stroll along the bottom of its screen (Eric, 2026-12-18): it rests a while, walks a stretch to
 * the left or right on the work area's floor (the taskbar's or the Dock's edge), and rests again; one let go above
 * the floor falls to it first. Dragged and dropped anywhere but the floor it stays where it was put. Main moves the
 * window (petWindows.ts); these are the steps, kept pure so they can be tested.
 */
import type { Rect } from './petWindows'

export const STROLL = {
  /** Walking pace, screen px a second. */
  walkPxPerS: 64,
  /** Falling pace, screen px a second. */
  fallPxPerS: 900,
  /** A rest between walks. */
  restMinMs: 5_000,
  restMaxMs: 16_000,
  /** A walk's length. */
  stepMinPx: 90,
  stepMaxPx: 480,
  /** A pet let go this near the floor (its feet, screen px) is on it, and strolls. */
  floorSnapPx: 56,
  /** How often a walking or falling pet moves, and how often a resting one is looked at. */
  tickMs: 33,
  restTickMs: 500
} as const

export type Rng = () => number

/** Where a pet window stands on the floor: its bottom on the work area's. */
export const floorY = (bounds: Rect, area: Rect) => area.y + area.height - bounds.height

/** Whether a pet let go here is on the floor (and so strolls). */
export function onFloor(bounds: Rect, area: Rect): boolean {
  return bounds.y + bounds.height >= area.y + area.height - STROLL.floorSnapPx
}

/** When the next walk starts after a rest begins at `now`. */
export function restUntil(now: number, random: Rng): number {
  return now + STROLL.restMinMs + random() * (STROLL.restMaxMs - STROLL.restMinMs)
}

/**
 * The window x the next walk goes to, from `x`: a stretch left or right, kept on the work area; null when there's no
 * room for one (a screen barely wider than the pet).
 */
export function walkTarget(x: number, width: number, area: Rect, random: Rng): number | null {
  const min = area.x
  const max = area.x + area.width - width
  if (max - min < STROLL.stepMinPx) return null
  const length = STROLL.stepMinPx + random() * (STROLL.stepMaxPx - STROLL.stepMinPx)
  const first = random() < 0.5 ? -1 : 1
  for (const dir of [first, -first]) {
    const to = Math.round(Math.min(max, Math.max(min, x + dir * length)))
    if (Math.abs(to - x) >= STROLL.stepMinPx) return to
  }
  return null
}

export interface StrollMove {
  x: number
  y: number
  /** Which way it walks now (0: it doesn't, falling or arrived). */
  dir: -1 | 0 | 1
  /** It got where it was walking to. */
  arrived: boolean
}

/** One tick's move, `ms` after the last: down to the floor first, then toward `to` (null: it stands). */
export function strollStep(bounds: Rect, to: number | null, area: Rect, ms: number): StrollMove {
  const floor = floorY(bounds, area)
  if (bounds.y < floor) {
    return { x: bounds.x, y: Math.min(floor, Math.round(bounds.y + (STROLL.fallPxPerS * ms) / 1000)), dir: 0, arrived: false }
  }
  if (to === null || to === bounds.x) return { x: bounds.x, y: floor, dir: 0, arrived: to !== null }
  const dir = to > bounds.x ? 1 : -1
  const stride = Math.max(1, Math.round((STROLL.walkPxPerS * ms) / 1000))
  const x = dir > 0 ? Math.min(to, bounds.x + stride) : Math.max(to, bounds.x - stride)
  return { x, y: floor, dir: x === to ? 0 : dir, arrived: x === to }
}
