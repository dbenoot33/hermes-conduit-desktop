import { useEffect, useRef, useState } from 'react'
import {
  chooseMove,
  coverOver,
  GRAVITY_PX_S2,
  GROUND_EPS,
  groundTop,
  hopMs,
  hopPoint,
  resolveLedge,
  restsOnCovered,
  standingOn,
  standsOn,
  stillThere,
  restMs,
  stepToward,
  strollTarget,
  walkSpeed,
  withinHop,
  type Ledge
} from '../state/petRoam'
import { nextBeat } from '../state/motionBeat'
import { snapshotLedges } from '../state/petLedges'

/** Where the wandering pet is and what it's doing: walking (which way), in the air (a hop or a fall), or standing. */
export interface Roam {
  x: number
  y: number
  dir: -1 | 0 | 1
  pose: 'walk' | 'air' | 'stand'
}

/** A dropped pet waits this long before it looks down, so it falls right after it's let go. */
const DROP_SETTLE_MS = 90
/** How often a standing or walking pet checks the surface under it is still there (the chat scrolls under it). */
const SUPPORT_MS = 300
/** The most a frame's step covers, so a throttled window can't teleport the pet. */
const MAX_DT_S = 0.05

/**
 * The floating pet's wander (petRoam.ts), Hermes Desktop's use-pet-roam as a hook: while `enabled`, from where it
 * stands (`from`), it loafs, walks the surface it's on, hops to another in reach and falls when nothing holds it,
 * returning where it is each frame (null while not wandering). `settle` gets each place it comes to rest at, to keep.
 */
export function usePetRoam({
  enabled,
  from,
  width,
  height,
  loopMs,
  settle
}: {
  enabled: boolean
  from: () => { x: number; y: number } | null
  width: number
  height: number
  loopMs: number
  settle: (point: { x: number; y: number }) => void
}): Roam | null {
  const [roam, setRoam] = useState<Roam | null>(null)
  const keep = useRef(settle)
  keep.current = settle
  const start = useRef(from)
  start.current = from

  useEffect(() => {
    if (!enabled) return
    const origin = start.current()
    if (!origin) return
    const cur = { x: origin.x, y: origin.y }
    const speed = walkSpeed(width, loopMs)
    type Phase =
      | { kind: 'pause'; until: number }
      | { kind: 'walk'; to: number; hop: Ledge | null }
      | { kind: 'fall'; onto: Ledge; velocity: number }
      | { kind: 'hop'; from: { x: number; y: number }; to: { x: number; y: number }; onto: Ledge; elapsed: number; ms: number }
    let phase: Phase = { kind: 'pause', until: performance.now() + DROP_SETTLE_MS }
    let dir: -1 | 0 | 1 = 0
    let last = performance.now()
    let checked = 0
    let off = () => {}
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopped = false
    // Walking back into its room from over a side panel: off every surface until it's in, so the support check lets it walk.
    let rescuing = false
    const ledges = () => snapshotLedges({ width, height }, cur.x)
    const show = (pose: Roam['pose']) => {
      const x = Math.round(cur.x)
      const y = Math.round(cur.y)
      // Nothing new to draw: keep the state as it is (no re-render).
      setRoam(was => (was && was.x === x && was.y === y && was.dir === dir && was.pose === pose ? was : { x, y, dir, pose }))
    }

    let kept = ''
    const rest = (now: number) => {
      rescuing = false
      phase = { kind: 'pause', until: now + restMs() }
      dir = 0
      show('stand')
      // Kept once per place: a pet resting on where it rested saves nothing again.
      const place = { x: Math.round(cur.x), y: Math.round(cur.y) }
      if (`${place.x},${place.y}` === kept) return
      kept = `${place.x},${place.y}`
      keep.current(place)
    }
    const goTo = (onto: Ledge) => {
      rescuing = false
      // Up onto a higher surface or down to one it walked to: a jump in an arc, landing a little along it. (Falls,
      // when nothing holds it, are the support check's.)
      const to = groundTop(onto, height)
      const landX = Math.min(onto.right, Math.max(onto.left, cur.x + dir * Math.min(36, width / 2)))
      if (!dir) dir = landX > cur.x + 1 ? 1 : landX < cur.x - 1 ? -1 : 0
      phase = { kind: 'hop', from: { ...cur }, to: { x: landX, y: to }, onto, elapsed: 0, ms: hopMs(cur.y, to) }
      show('air')
    }
    // Still on something? Dropped in the air, or the chat scrolled its surface away: fall to what's under it now.
    const supported = (now: number): boolean => {
      if (now - checked < SUPPORT_MS) return true
      checked = now
      const all = ledges()
      const under = resolveLedge(all, cur.x, cur.y, height)
      if (Math.abs(cur.y - groundTop(under, height)) <= GROUND_EPS) {
        // On a floor something covers end to end, with nothing to climb onto (a docked page), it stays put.
        if (rescuing || standingOn(all, cur.x, cur.y, height)) return true
        if (restsOnCovered(under, cur.x) && !coverOver(all, cur.x, cur.y, width, height)) return true
        // At the right height but behind something or out of its room (the window narrowed): sort it out now.
        plan(now)
        return false
      }
      dir = 0
      phase = { kind: 'fall', onto: under, velocity: 0 }
      show('air')
      return false
    }
    const plan = (now: number) => {
      // It reads the page here, so the next support check can wait its turn (else a pet stuck behind a composer
      // with nothing to climb onto would read the page every frame).
      checked = now
      const all = ledges()
      const on = resolveLedge(all, cur.x, cur.y, height)
      if (Math.abs(cur.y - groundTop(on, height)) > GROUND_EPS) {
        phase = { kind: 'fall', onto: on, velocity: 0 }
        show('air')
        return
      }
      if (!standsOn(on, cur.x)) {
        // Behind something (kept there before the composer grew, or put down on the floor under it): climb out on top.
        const cover = coverOver(all, cur.x, cur.y, width, height)
        if (cover) return goTo(cover)
        // On a floor something covers end to end, with nothing to climb onto: stay put (never stroll in front of it).
        if (restsOnCovered(on, cur.x)) return rest(now)
        // Outside its room (over the side panel or the sidebar): walk back in now, not after a rest.
        const to = Math.min(on.right, Math.max(on.left, cur.x))
        dir = to > cur.x ? 1 : to < cur.x ? -1 : 0
        if (dir) {
          rescuing = true
          phase = { kind: 'walk', to, hop: null }
          show('walk')
          return
        }
      }
      const reach = all.filter(l => l !== on && !l.covered && withinHop(on, l, width * 1.5) && Math.abs(l.y - on.y) > 8 && Math.abs(l.y - on.y) < 420)
      const move = chooseMove(reach.length > 0)
      if (move === 'rest') return rest(now)
      let to = strollTarget(on, cur.x)
      let hop: Ledge | null = null
      if (move === 'hop') {
        hop = reach[Math.floor(Math.random() * reach.length)]!
        // Walk to where they overlap, or to the end nearest it to hop across.
        const lo = Math.min(on.right, Math.max(on.left, hop.left - width * 1.5))
        const hi = Math.max(lo, Math.min(on.right, hop.right + width * 1.5))
        to = Math.round(lo + Math.random() * (hi - lo))
      }
      dir = to > cur.x ? 1 : to < cur.x ? -1 : 0
      if (dir === 0 && hop) return goTo(hop)
      if (dir === 0) return rest(now)
      phase = { kind: 'walk', to, hop }
      show('walk')
    }

    const tick = (now: number) => {
      timer = undefined
      if (stopped) return
      const dt = Math.min(MAX_DT_S, (now - last) / 1000)
      last = now
      switch (phase.kind) {
        case 'pause':
          if (now >= phase.until) plan(now)
          else if (supported(now)) {
            // Nothing to draw while it loafs: look again after a while, not every frame.
            timer = setTimeout(() => (off = nextBeat(tick)), Math.min(SUPPORT_MS, phase.until - now))
            return
          }
          break
        case 'walk': {
          if (!supported(now)) break
          cur.x = stepToward(cur.x, phase.to, dt, speed)
          if (cur.x === phase.to) {
            if (!phase.hop) rest(now)
            else {
              // Where that surface is now: the chat may have scrolled or the composer grown on the way.
              const there = stillThere(ledges(), phase.hop)
              if (there) goTo(there)
              else plan(now)
            }
          } else show('walk')
          break
        }
        case 'fall': {
          phase.velocity += GRAVITY_PX_S2 * dt
          cur.y += phase.velocity * dt
          const floor = groundTop(phase.onto, height)
          if (cur.y >= floor) {
            cur.y = floor
            // Landed behind something: climb straight out rather than sit there.
            if (!standsOn(phase.onto, cur.x)) plan(now)
            else rest(now)
          } else show('air')
          break
        }
        case 'hop': {
          phase.elapsed += dt * 1000
          const t = phase.elapsed / phase.ms
          const at = hopPoint(phase.from, phase.to, t)
          cur.x = at.x
          cur.y = at.y
          if (t >= 1) {
            cur.x = phase.to.x
            cur.y = phase.to.y
            // Landed where a surface is? It may have moved mid-hop: else look again (and fall).
            if (standingOn(ledges(), cur.x, cur.y, height)) rest(now)
            else plan(now)
          } else show('air')
          break
        }
      }
      off = nextBeat(tick)
    }
    show('stand')
    // It moves in the frame everything else does: in one of its own it would hold up a video in another window.
    off = nextBeat(tick)
    return () => {
      stopped = true
      off()
      clearTimeout(timer)
      // Where it was when the wander stopped (a drag, the bot starting to work) is kept, as a drop is: where it was
      // landing if it was in the air, so it doesn't hang there while the bot works.
      const at = phase.kind === 'hop' ? phase.to : phase.kind === 'fall' ? { x: cur.x, y: groundTop(phase.onto, height) } : cur
      keep.current({ x: Math.round(at.x), y: Math.round(at.y) })
      setRoam(null)
    }
  }, [enabled, width, height, loopMs])

  return roam
}
