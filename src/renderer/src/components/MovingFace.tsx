import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { faceFrames, frameShowing, type FaceFrames } from '../state/movingPicture'
import { onBeat } from '../state/motionBeat'

/**
 * A bot's moving picture, drawn on the app's beat (state/motionBeat.ts): an <img> plays each one in frames of its own,
 * so a list of moving faces redrew the window more often than anything else in it. It stops scrolled away or in a
 * hidden window. The <img> plays it while it's read, and goes on doing so where it can't be taken apart.
 */
export function MovingFace({ url, size }: { url: string; size: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const edge = Math.round(size * Math.min(3, window.devicePixelRatio || 1))
  const [read, setRead] = useState<{ of: string; edge: number; frames: FaceFrames | null } | null>(null)
  useEffect(() => {
    let live = true
    void faceFrames(url, edge).then(frames => live && setRead({ of: url, edge, frames }))
    return () => {
      live = false
    }
  }, [url, edge])
  const frames = read?.of === url && read.edge === edge ? read.frames : null
  // Before the canvas is first painted, so the face is never blank between the two.
  useLayoutEffect(() => {
    const element = canvas.current
    const context = element?.getContext('2d')
    if (!element || !context || !frames) return
    // From its first frame, which the <img> has only just shown.
    const began = performance.now()
    let drawn = -1
    const draw = (now: number) => {
      const frame = frameShowing(frames.ends, Math.max(0, now - began))
      if (frame === drawn) return
      drawn = frame
      context.clearRect(0, 0, element.width, element.height)
      context.drawImage(frames.images[frame]!, 0, 0, element.width, element.height)
    }
    draw(began)
    let off: (() => void) | null = onBeat(draw)
    const io =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([entry]) => {
            if (entry?.isIntersecting) off ??= onBeat(draw)
            else (off?.(), (off = null))
          })
    io?.observe(element)
    return () => {
      off?.()
      io?.disconnect()
    }
  }, [frames])
  return frames ? <canvas ref={canvas} width={edge} height={edge} /> : <img src={url} alt="" draggable={false} />
}
