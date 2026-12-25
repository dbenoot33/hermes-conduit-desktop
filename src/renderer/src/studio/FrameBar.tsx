/**
 * The frame a clip shows, under a plain video player: "Frame 48 of 0–95 · 24 fps", counted from 0 at the clip's own
 * rate (as agents count it, and as a plan's { value, rate } does), with a frame back and forward and a box to go to a
 * frame, so the person can check the frames an agent names.
 */
import { useEffect, useState, type RefObject } from 'react'
import { clipFrame, frameTime, lastFrame } from '@shared/studio'
import { t } from '@shared/i18n'
import { nextBeat } from '../state/motionBeat'
import { Ic } from './icons'

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number
  cancelVideoFrameCallback?: (id: number) => void
}

export { lastFrame }

/** Clips paused by a move to a frame: their pause is the move's, never parked back on the frame that was showing. */
const moving = new WeakSet<HTMLVideoElement>()

/** Moves a clip to frame `f` (kept within it) and pauses it there. */
export function goToFrame(video: HTMLVideoElement, f: number, fps: number): void {
  const last = Number.isFinite(video.duration) ? lastFrame(video.duration, fps) : Infinity
  if (!video.paused) moving.add(video)
  video.pause()
  video.currentTime = frameTime(Math.min(Math.max(0, f), last), fps)
}

/** `,` and `.` step a frame back and forward, as in other players; true when the key was one of them. */
export function stepKey(key: string, video: HTMLVideoElement | null, fps: number | undefined): boolean {
  if (!video || !fps || (key !== ',' && key !== '.')) return false
  goToFrame(video, clipFrame(video.currentTime, fps, video.duration) + (key === '.' ? 1 : -1), fps)
  return true
}

/**
 * `marks`: a note's numbered marks by the frame each is on, drawn as ticks along the clip that go to their frame, so a
 * mark made far from where the player is now is found again.
 */
export function FrameBar({ video, fps, src, marks }: { video: RefObject<HTMLVideoElement | null>; fps: number | undefined; src: string; marks?: { n: number; f: number }[] }) {
  const [frame, setFrame] = useState(0)
  const [seconds, setSeconds] = useState(0)
  const [typed, setTyped] = useState<string | null>(null)

  useEffect(() => {
    const v = video.current as FrameVideo | null
    if (!v || !fps) return
    let id: number | null = null
    // the last frame presented while it played: on a pause the player's time can sit a frame short of the picture
    let shown: number | null = null
    let waiting: (() => void) | null = null
    // the frame on screen while it plays (where Chromium says which it presented), else at each move
    const read = (time = v.currentTime) => {
      waiting?.()
      waiting = null
      setFrame(clipFrame(time, fps, v.duration))
      // a clip not read yet (a source just swapped in) has no range, never the last one's
      setSeconds(Number.isFinite(v.duration) ? v.duration : 0)
    }
    const watch = () => {
      if (!v.requestVideoFrameCallback) return
      id = v.requestVideoFrameCallback((_now, meta) => {
        if (!v.paused) shown = meta.mediaTime
        // drawn with whatever else moves in the window, never in a frame of its own (motionBeat.ts)
        waiting?.()
        waiting = nextBeat(() => read(meta.mediaTime))
        watch()
      })
    }
    const now = () => read()
    // paused while playing: parked on the frame on screen, so the number, the picture and a note all say the same frame
    // a move to a frame (a tick, a mark, a step, the box) while it played goes where it was sent
    const paused = () => {
      if (moving.delete(v)) shown = null
      if (shown === null) return read()
      const f = clipFrame(shown, fps, v.duration)
      shown = null
      goToFrame(v, f, fps)
    }
    const played = () => (shown = null)
    const events = ['loadedmetadata', 'seeked', 'timeupdate', 'durationchange'] as const
    for (const e of events) v.addEventListener(e, now)
    v.addEventListener('pause', paused)
    v.addEventListener('play', played)
    read()
    watch()
    return () => {
      for (const e of events) v.removeEventListener(e, now)
      v.removeEventListener('pause', paused)
      v.removeEventListener('play', played)
      if (id !== null) v.cancelVideoFrameCallback?.(id)
      waiting?.()
    }
  }, [video, fps, src])

  if (!fps) return <div className="frame-bar dim small">{t('Frame numbers show once Studio has read the clip’s frame rate.')}</div>
  const last = seconds ? lastFrame(seconds, fps) : null
  const go = (f: number) => video.current && goToFrame(video.current, f, fps)
  // from where the player is now, not the frame drawn last: a quick second click steps again before it repaints
  const step = (by: number) => video.current && go(clipFrame(video.current.currentTime, fps, video.current.duration) + by)
  const rate = Math.round(fps * 1000) / 1000
  return (
    <div className="frame-bar" role="group" aria-label={t('Frames')}>
      <button className="ghost icon" title={t('Back one frame (,)')} aria-label={t('Back one frame')} onClick={() => step(-1)}>
        <Ic n="chevl" s={14} />
      </button>
      <label className="frame-at">
        {t('Frame')}
        <input
          className="tn"
          inputMode="numeric"
          aria-label={t('Go to frame')}
          value={typed ?? String(frame)}
          size={Math.max(3, String(last ?? frame).length)}
          onFocus={x => (setTyped(String(frame)), x.currentTarget.select())}
          onChange={x => setTyped(x.target.value.replace(/\D/g, ''))}
          onBlur={() => setTyped(null)}
          onKeyDown={x => {
            if (x.key === 'Enter') {
              if (typed) go(Number(typed))
              x.currentTarget.blur()
            }
            if (x.key === 'Escape') x.currentTarget.blur()
          }}
        />
      </label>
      <button className="ghost icon" title={t('Forward one frame (.)')} aria-label={t('Forward one frame')} onClick={() => step(1)}>
        <Ic n="chevr" s={14} />
      </button>
      <span className="dim small tn">
        {last !== null ? t('of 0–{last} · {fps} fps', { last, fps: rate }) : t('{fps} fps', { fps: rate })}
      </span>
      {marks?.length && last ? (
        <div className="frame-ticks" aria-label={t('Marks along the clip')}>
          {/* one tick a frame, naming every mark on it, so marks on one frame never hide each other */}
          {[...new Set(marks.map(m => m.f))].map(f => {
            const ns = marks.filter(m => m.f === f).map(m => m.n).sort((a, b) => a - b)
            const label = ns.length > 1 ? t('Marks {n} at frame {f}', { n: ns.join(', '), f }) : t('Mark {n} at frame {f}', { n: ns[0], f })
            return (
              <button key={f} className={'tick' + (f === frame ? ' on' : '')} style={{ left: `${(Math.min(f, last) / last) * 100}%` }} title={label} aria-label={label} onClick={() => go(f)}>
                {ns.join('·')}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
