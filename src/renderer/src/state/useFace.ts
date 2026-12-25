/** A bot's face picture, stilled where it shouldn't move: no gateway, so Studio's window uses it too. */
import { useEffect, useMemo, useState } from 'react'
import { isMovingDataUrl, stillOf, stillReady } from './movingPicture'

const reducedMotion = () => {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Whether a face plays its picture: a moving one, where faces move, and not with Reduce Motion. */
export function useFacePlays(url: string | null, moving: boolean): boolean {
  const moves = useMemo(() => !!url && isMovingDataUrl(url), [url])
  return moving && moves && !reducedMotion()
}

/**
 * The picture a face shows: a moving one plays only where `moving` (and
 * not with Reduce Motion); elsewhere its first frame, as the phone's rows,
 * transcript and menus keep it.
 */
export function useFace(url: string | null, moving: boolean): string | null {
  const plays = moving && !reducedMotion()
  const moves = useMemo(() => !!url && isMovingDataUrl(url), [url])
  const animated = !!url && !plays && moves
  const [still, setStill] = useState<{ of: string; url: string } | null>(null)
  useEffect(() => {
    if (!animated || !url) return
    let live = true
    void stillOf(url).then(frame => {
      if (live) setStill({ of: url, url: frame })
    })
    return () => {
      live = false
    }
  }, [animated, url])
  if (!animated) return url
  // Nothing until the first frame is ready, so a row never flashes the moving picture.
  return still?.of === url ? still.url : (stillReady(url) ?? null)
}
