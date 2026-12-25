/** A timed review note names a particular rendered Cut, not the current occupant of a selector. */
import { useEffect, useRef, type RefObject } from 'react'
import { cutFileUrl, type Anchor, type CutState, type StudioView, type Track } from '@shared/studio'
import { cutOf } from './api'

export interface ReviewJump {
  key: string
  frames: [number, number]
  track: Track
  complete: () => void
}

export function reviewCut(v: StudioView, note: Anchor, shown: CutState | undefined, place: string): { cut: string; place: 'stage' | 'cut' } | null {
  const key = note.cutKey
  if (!key || note.cutFrames?.length !== 2 || !note.cutFrames.every(Number.isFinite)) return null
  const exact = (c: CutState | undefined) => c?.key === key && Number.isSafeInteger(c.frames) && (c.frames ?? 0) > 0 && !!cutFileUrl(v, c)
  const held = (place === 'stage' || place === 'cut') && !!v.cuts.working?.file && exact(shown)
  const working = (): 'stage' | 'cut' => held
    ? (place === 'cut' ? 'cut' : 'stage')
    : (place === 'stage' && shown?.key && shown.key !== key ? 'cut' : 'stage')
  if (note.cut === 'working' && (held || exact(v.cuts.working))) return { cut: 'working', place: working() }
  if (note.cut && note.cut !== 'working' && exact(cutOf(v, note.cut))) return { cut: note.cut, place: 'cut' }
  if (held || exact(v.cuts.working)) return { cut: 'working', place: working() }
  if (exact(v.cuts.approved)) return { cut: 'approved', place: 'cut' }
  const saved = v.passes.find(exact)
  return saved ? { cut: saved.id, place: 'cut' } : null
}

/** Wait for the selected version's video, not a timer or a previous resource's load event. */
export function useReviewSeek(
  video: RefObject<HTMLVideoElement | null>,
  review: ReviewJump | undefined,
  key: string | undefined,
  src: string | null,
  total: number,
  fps: number,
  land: (a: number, b: number, track: Track) => void
) {
  const latest = useRef(land)
  latest.current = land
  useEffect(() => {
    const el = video.current
    if (!review || key !== review.key || !src || !el || !Number.isFinite(fps) || fps <= 0) return
    const clamp = (f: number) => Math.max(0, Math.min(total - 1, Math.round(f)))
    const ready = () => {
      if (el.dataset.src !== src || el.src !== src || (el.currentSrc && el.currentSrc !== src)) return
      el.removeEventListener('loadedmetadata', ready)
      const a = clamp(review.frames[0]), b = clamp(review.frames[1])
      el.pause()
      el.currentTime = a / fps + 0.001
      latest.current(a, b, review.track)
      review.complete()
    }
    el.addEventListener('loadedmetadata', ready)
    if (el.readyState >= 1) ready()
    return () => el.removeEventListener('loadedmetadata', ready)
  }, [video, review, key, src, total, fps])
}
