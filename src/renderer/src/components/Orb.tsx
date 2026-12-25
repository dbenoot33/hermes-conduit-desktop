import { useEffect, useRef } from 'react'
import { MODE_FRAMES, paintFrame, resolvePreset, type OrbSize, type OrbState, type OrbTint } from '../vendor/thinking-orbs/engine.js'
import { onBeat } from '../state/motionBeat'
import { hexTint } from '../state/orbTint'

export type { OrbState } from '../vendor/thinking-orbs/engine.js'

/**
 * What a bot is doing, as a small dotted orb (thinking-orbs, vendored in
 * vendor/thinking-orbs): its shape names the activity, in the working blue,
 * since gold is for buttons. The app waiting on a click is a Spinner instead
 * (docs/design/animation-libraries.md in hermes-conduit, Eric 2026-11-29).
 *
 * Always beside words that say the same, so it's hidden from screen readers.
 * Under Reduce Motion it draws one still frame. Every orb on screen draws on
 * the app's 30-a-second beat (state/motionBeat.ts), and one scrolled away or in
 * a hidden window stops.
 */
export function Orb({ state, size = 20, className }: { state: OrbState; size?: OrbSize; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context) return
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    element.width = Math.round(size * dpr)
    element.height = Math.round(size * dpr)
    const { mode, speed, opts } = resolvePreset(state, size)
    const frame = MODE_FRAMES[mode]
    let look = lookOf(element)
    const draw = (seconds: number) => {
      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, size, size)
      paintFrame(context, frame(size, seconds * speed, opts), look.dark, look.tint)
    }
    const still = () => draw(STILL_AT)
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    const scheme = window.matchMedia?.('(prefers-color-scheme: dark)')
    let visible = true
    let off: (() => void) | null = null
    const rest = () => (off?.(), (off = null))
    const sync = () => {
      look = lookOf(element)
      if (motion?.matches || !visible) {
        rest()
        still()
      } else off ??= onBeat(now => draw(now / 1000))
    }
    const io =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            visible = !!entry?.isIntersecting
            sync()
          })
    io?.observe(element)
    motion?.addEventListener?.('change', sync)
    scheme?.addEventListener?.('change', sync)
    sync()
    return () => {
      rest()
      io?.disconnect()
      motion?.removeEventListener?.('change', sync)
      scheme?.removeEventListener?.('change', sync)
    }
  }, [state, size])
  return (
    <canvas
      ref={canvas}
      className={className ? `orb ${className}` : 'orb'}
      data-state={state}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  )
}

/** The frame a still orb shows: one that reads as its state. */
const STILL_AT = 0.6

/** Light dots on the dark look, dark ones on the light, tinted the working blue. */
function lookOf(element: Element): { dark: boolean; tint?: OrbTint } {
  const style = getComputedStyle(element)
  return { dark: style.colorScheme !== 'light', tint: hexTint(style.getPropertyValue('--working')) }
}
