/**
 * The floating pet wandering the window while its bot rests, as Hermes Desktop's does (its roam-behavior.ts and
 * roam-geometry.ts): a little platformer. It stands on surfaces (the window's floor, the composer, the chat's
 * bubbles, step rows and cards), mostly loafs, now and then walks along the one it's on with its walking frames,
 * and hops up or down to another it can reach; dropped in the air, or left with nothing under it as the chat
 * scrolls, it falls. Off until picked on this computer; never under Reduce Motion, while you drag it, while its
 * bubble is open or while the bot works. This file is the pure part; usePetRoam.ts measures and moves.
 */
import { atom } from 'nanostores'

export type Rng = () => number

const ROAM_KEY = 'conduit.pets.roam'

export const $petsRoam = atom<boolean>(
  (() => {
    try {
      return localStorage.getItem(ROAM_KEY) === 'on'
    } catch {
      return false
    }
  })()
)

export function letPetsRoam(on: boolean) {
  $petsRoam.set(on)
  try {
    if (on) localStorage.setItem(ROAM_KEY, 'on')
    else localStorage.removeItem(ROAM_KEY)
  } catch {
    // Kept for this run only.
  }
}

/** A rest between beats: mostly short, the occasional long loaf (an exponential draw, clamped), as Hermes Desktop's. */
export const REST = { meanMs: 4200, minMs: 1500, maxMs: 13000 }
/** Most beats the pet keeps resting. */
export const REST_CHANCE = 0.62
/** When it moves and another surface is in reach, how often it hops there rather than walking (Hermes Desktop: 0.2; more here, so it jumps around). */
export const HOP_CHANCE = 0.4
/** How far a walk goes each loop of its frames, in pet widths, so its feet keep up with the ground (Hermes Desktop's stride). */
export const STRIDE_PER_LOOP = 0.8
/** A fall's pull, pixels a second squared (Hermes Desktop's). */
export const GRAVITY_PX_S2 = 5200
/** How far below its cell's bottom edge a pet's feet are drawn, so it stands on a surface rather than hovering. */
export const FEET_DROP_PX = 4
/** How near its feet must be to a surface to stand on it. */
export const GROUND_EPS = 2
/** A surface's margin from the window's edges, a drag's (pets.ts petPoint). */
export const STROLL_EDGE = 8

export type RoamMove = 'rest' | 'walk' | 'hop'

/** A surface the pet can stand on: `y` is its top edge, `left`..`right` the pet's own left edge's range on it. */
export interface Ledge {
  y: number
  left: number
  right: number
  /** Wholly covered (the floor under a composer as wide as the room): kept to fall to, never stood on. */
  covered?: boolean
}

export function restMs(rng: Rng = Math.random): number {
  const u = 1 - rng()
  return Math.min(REST.maxMs, Math.max(REST.minMs, -Math.log(u) * REST.meanMs))
}

/** A beat's move: rest most of the time; otherwise hop to a surface in reach (when there is one and the draw says so), else walk. */
export function chooseMove(canHop: boolean, rng: Rng = Math.random): RoamMove {
  if (rng() < REST_CHANCE) return 'rest'
  return canHop && rng() < HOP_CHANCE ? 'hop' : 'walk'
}

/** Where the pet's top sits standing on a surface. */
export const groundTop = (ledge: Ledge, petHeight: number) => ledge.y - petHeight + FEET_DROP_PX

/** Whether two surfaces share enough width to hop from one to the other. */
export const overlapsX = (a: Ledge, b: Ledge) => Math.min(a.right, b.right) > Math.max(a.left, b.left) + 2

/** Whether a pet `reach` wide can hop between two surfaces: they overlap, or the gap between them is a hop across. */
export const withinHop = (a: Ledge, b: Ledge, reach: number) => Math.min(a.right, b.right) + reach > Math.max(a.left, b.left) + 2

/** Whether the pet at `x` stands on `ledge` (not off its end, in a stretch something solid covers). */
export const standsOn = (ledge: Ledge, x: number) => !ledge.covered && x >= ledge.left - 2 && x <= ledge.right + 2

/**
 * Whether a pet at `x` on a floor something covers end to end stays put there: only inside that floor's span (out of
 * its room, over a side panel, it walks back in).
 */
export const restsOnCovered = (ledge: Ledge, x: number) => !!ledge.covered && x >= ledge.left - 2 && x <= ledge.right + 2

/** The surface a pet at `x`, `y` stands on right now, or null (in the air, behind something, off its end). */
export function standingOn(ledges: readonly Ledge[], x: number, y: number, petHeight: number): Ledge | null {
  const under = resolveLedge(ledges, x, y, petHeight)
  return Math.abs(y - groundTop(under, petHeight)) <= GROUND_EPS && standsOn(under, x) ? under : null
}

/** A surface picked earlier, as it is now (the chat scrolled or the composer grew): one at about its height sharing its span. */
export function stillThere(ledges: readonly Ledge[], picked: Ledge): Ledge | null {
  return ledges.find(l => !l.covered && Math.abs(l.y - picked.y) <= 2 && overlapsX(l, picked)) ?? null
}

/**
 * What covers a pet `petWidth` wide at `x` standing at `y` (the composer over the floor behind it): the nearest surface
 * above it that it overlaps, even only partly (in a corner past the surface's last standing place).
 */
export function coverOver(ledges: readonly Ledge[], x: number, y: number, petWidth: number, petHeight: number): Ledge | null {
  const feet = y + petHeight - FEET_DROP_PX
  let best: Ledge | null = null
  for (const ledge of ledges) {
    const over = x > ledge.left - petWidth && x < ledge.right + petWidth
    if (over && ledge.y < feet - GROUND_EPS && (!best || ledge.y > best.y)) best = ledge
  }
  return best
}

/** What the pet stands on, or would fall onto: the highest surface at or below its feet under it (the floor, `ledges[0]`, else). */
export function resolveLedge(ledges: readonly Ledge[], x: number, y: number, petHeight: number): Ledge {
  const feet = y + petHeight - FEET_DROP_PX
  let best: Ledge | null = null
  for (const ledge of ledges) {
    if (x < ledge.left - 2 || x > ledge.right + 2) continue
    if (ledge.y >= feet - GROUND_EPS && (!best || ledge.y < best.y)) best = ledge
  }
  return best ?? ledges[0]!
}

/**
 * Where a walk goes on its surface: toward the side with more room most of the time, and far enough to cross some of
 * it (a good share, at least 110 px where there's that much).
 */
export function strollTarget(ledge: Ledge, x: number, rng: Rng = Math.random): number {
  const span = ledge.right - ledge.left
  if (span <= 4) return Math.round(ledge.left)
  const left = x - ledge.left
  const right = ledge.right - x
  const goRight = rng() < 0.85 === right >= left
  const room = Math.max(0, goRight ? right : left)
  const least = Math.min(room, Math.max(span * 0.45, 110))
  const distance = least + rng() * Math.max(0, room - least)
  return Math.round(Math.min(ledge.right, Math.max(ledge.left, goRight ? x + distance : x - distance)))
}

/** How fast it walks, pixels a second: a stride a loop of its frames, kept between a dawdle and a dash. */
export function walkSpeed(petWidth: number, loopMs: number): number {
  return Math.min(180, Math.max(30, (petWidth * STRIDE_PER_LOOP) / (Math.max(200, loopMs) / 1000)))
}

/** One frame's step toward the target: never past it. */
export function stepToward(x: number, target: number, seconds: number, speed: number): number {
  const step = speed * Math.max(0, seconds)
  return Math.abs(target - x) <= step ? target : x + Math.sign(target - x) * step
}

/** A hop's length, ms: longer for a bigger climb or drop. */
export const hopMs = (fromY: number, toY: number) => Math.round(Math.min(720, Math.max(380, 320 + Math.abs(toY - fromY) * 1.2)))

/**
 * A hop's place at `t` (0..1): x glides from where it took off to where it lands, y follows the straight line between
 * them lifted by a parabola, higher the farther it goes, so it springs up first whichever way it goes.
 */
export function hopPoint(from: { x: number; y: number }, to: { x: number; y: number }, t: number): { x: number; y: number } {
  const k = Math.min(1, Math.max(0, t))
  const lift = 28 + Math.abs(from.y - to.y) * 0.6
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k - lift * 4 * k * (1 - k) }
}
