import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { motionStill } from '../state/panelMotion'

export const UNFOLD_MS = 200
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/**
 * What a row opens to show under itself: it grows open and folds away rather
 * than appearing whole. Drawn while `open`, and, inert, until it has folded.
 * `gap`: the space its box puts beside it, which comes and goes with it.
 * What is open when first drawn is just there, as under Reduce Motion.
 */
export function Unfold({ open, gap = 0, children }: { open: boolean; gap?: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(open)
  const running = useRef<Animation | null>(null)
  const [folding, setFolding] = useState(false)
  const [drawn, setDrawn] = useState(open)
  if (drawn !== open) {
    setDrawn(open)
    setFolding(!open && !motionStill())
  }
  useLayoutEffect(() => {
    if (was.current === open) return
    was.current = open
    const el = box.current
    if (!el || motionStill() || typeof el.animate !== 'function') return setFolding(false)
    // Turned around partway: from the height it has now.
    const now = running.current ? el.getBoundingClientRect().height : null
    running.current?.cancel()
    const full = el.getBoundingClientRect().height
    const shut = { height: '0px', marginTop: `${-gap}px`, opacity: 0 }
    const whole = { height: `${full}px`, marginTop: '0px', opacity: 1 }
    const from = now === null ? (open ? shut : whole) : { height: `${now}px`, marginTop: `${full ? -gap * (1 - now / full) : 0}px`, opacity: full ? now / full : 1 }
    el.style.overflow = 'clip'
    const animation = el.animate([from, open ? whole : shut], { duration: UNFOLD_MS, easing: EASE, fill: open ? 'none' : 'forwards' })
    running.current = animation
    const done = () => {
      window.clearTimeout(late)
      if (running.current !== animation) return
      running.current = null
      el.style.overflow = ''
      if (!open) setFolding(false)
    }
    // A move that never finishes (a hidden window may not run it) still lets go.
    const late = window.setTimeout(done, UNFOLD_MS + 150)
    animation.onfinish = done
  }, [open, gap])
  if (!open && !folding) return null
  return (
    <div ref={box} inert={!open || undefined} aria-hidden={!open || undefined}>
      {children}
    </div>
  )
}
