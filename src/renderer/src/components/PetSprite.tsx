import { memo, useEffect, useMemo, useRef } from 'react'
import { onBeat } from '../state/motionBeat'
import { DEFAULT_FRAME_H, DEFAULT_FRAME_W, petRow, petSmoothed, type PetInfo, type PetState } from '../state/pets'

/**
 * A bot's pet, drawn from its petdex sheet: the row for its pose, stepping
 * through that row's frames once per loop. `height` is the size on screen in
 * CSS pixels; the width follows the sheet's cells.
 *
 * `still` draws the pose's first frame and stops, as does Reduce Motion, a
 * hidden window and a pet scrolled out of sight. Every pet on screen
 * moves on the app's beat, as the orbs do (state/motionBeat.ts).
 */
export const PetSprite = memo(function PetSprite({
  info,
  state,
  height,
  still = false,
  mirror = false,
  className,
  label,
  walk
}: {
  info: PetInfo
  state: PetState
  /** A walk's own row (pets.ts petWalk), drawn in place of the pose's. */
  walk?: { row: number; frames: number }
  height: number
  still?: boolean
  mirror?: boolean
  className?: string
  /** The pet's name for a screen reader; left out where words beside it say the same. */
  label?: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const frameW = info.frameW ?? DEFAULT_FRAME_W
  const frameH = info.frameH ?? DEFAULT_FRAME_H
  const width = Math.max(1, Math.round((height * frameW) / frameH))
  const image = useMemo(() => sheetImage(info), [info.spritesheetBase64, info.mime])
  const { row, frames } = walk ?? petRow(info, state)
  const loopMs = Math.max(200, info.loopMs ?? 1100)

  useEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context || !image) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    element.width = Math.round(width * dpr)
    element.height = Math.round(height * dpr)
    context.imageSmoothingEnabled = petSmoothed(element.height, frameH)
    context.imageSmoothingQuality = 'high'
    let drawn = -1
    const draw = (frame: number) => {
      if (frame === drawn || !image.complete || !image.naturalWidth) return
      drawn = frame
      context.clearRect(0, 0, element.width, element.height)
      context.drawImage(image, frame * frameW, row * frameH, frameW, frameH, 0, 0, element.width, element.height)
    }
    const tick = (now: number) => draw(Math.floor((now % loopMs) / (loopMs / frames)) % frames)
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    let visible = true
    let off: (() => void) | null = null
    const rest = () => (off?.(), (off = null))
    const sync = () => {
      drawn = -1
      if (still || frames <= 1 || motion?.matches || !visible) {
        rest()
        draw(0)
      } else off ??= onBeat(tick)
    }
    const loaded = () => sync()
    if (!image.complete) image.addEventListener('load', loaded)
    const io =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            visible = !!entry?.isIntersecting
            sync()
          })
    io?.observe(element)
    motion?.addEventListener?.('change', sync)
    sync()
    return () => {
      rest()
      image.removeEventListener('load', loaded)
      io?.disconnect()
      motion?.removeEventListener?.('change', sync)
    }
  }, [image, row, frames, loopMs, frameW, frameH, width, height, still])

  return (
    <canvas
      ref={canvas}
      className={className ? `pet-sprite ${className}` : 'pet-sprite'}
      style={{ width, height, transform: mirror ? 'scaleX(-1)' : undefined }}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  )
})

/** Each sheet decoded once, however many pets on screen draw it (a room's replies, the list and the floating pet). */
const sheets = new Map<string, HTMLImageElement>()
function sheetImage(info: PetInfo): HTMLImageElement | null {
  if (!info.spritesheetBase64) return null
  const src = `data:${info.mime ?? 'image/webp'};base64,${info.spritesheetBase64}`
  let img = sheets.get(src)
  if (!img) {
    img = new Image()
    img.src = src
    sheets.set(src, img)
    // A handful at most: one per bot's current pet.
    if (sheets.size > 32) sheets.delete(sheets.keys().next().value!)
  }
  return img
}
