/**
 * The film's timeline, shared by the Stage and the Cut: a ruler, numbered shots with their beat's title, the shots'
 * filmstrips, the joins between them and the music under them, on one clock. It zooms (Ctrl or Cmd and the wheel
 * around the pointer, or the slider) and draws only what's on screen, so a five-minute film of 80 shots stays as
 * quick as ten. A press seeks, a Shift-drag selects a range of the picture, a drag on the music selects part of the
 * song (snapping to its beats, Alt to place freely), and a press on a join picks the join. On the Cut each lane is
 * named (the picture, the music, the sounds under it), a press on a sound selects it, and each shot says where it
 * stands: approved, the agent rendering it, a version newer than the approved one, or kept.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { STUDIO_FPS, soundsIn, type CutState, type StudioView, type Track } from '@shared/studio'
import { t } from '@shared/i18n'
import { host } from './api'
import { Filmstrip } from './Filmstrip'
import { Ic } from './icons'
import { STRIP_PX_H, placeOf, stripSpans, tickStep, timelineLabels } from './layout'

export type Range = { a: number; b: number; track: Track } | null

/** The closest zoom: this many pixels a frame. */
const MAX_PX_PER_FRAME = 8

export interface TimelineProps {
  v: StudioView
  /** The Cut shown, and the key of the newest one (the music waits while a newer Working Cut is offered). */
  c: CutState | undefined
  liveKey: string | undefined
  pick: string
  /** A Cut compared with this one: shots that differ get a dot. */
  other?: CutState
  frame: number
  playing: boolean
  rng: Range
  join: number | null
  onSeek: (f: number) => void
  onRange: (r: Range, done: boolean) => void
  onJoin?: (i: number) => void
  /** 'line': the music as a thin line under the shots (the Stage); 'lane': a lane of its own (the Cut). */
  music: 'line' | 'lane'
  /** Floats over the timeline's top edge: the Cut's selection bar. */
  over?: ReactNode
}

export function Timeline({ v, c, liveKey, pick, other, frame, playing, rng, join, onSeek, onRange, onJoin, music, over }: TimelineProps) {
  const total = c?.frames || 1
  const fps = c?.fps ?? STUDIO_FPS
  const scroller = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [vw, setVw] = useState(800)
  const [sl, setSl] = useState(0)
  const [z, setZ] = useState(1)
  const userScroll = useRef(0)
  const dragFrom = useRef<number | null>(null)
  const scrubbing = useRef(false)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    // the film's width is the scroller's inside its padding, so at the whole-film zoom nothing scrolls
    const fit = () => {
      const cs = getComputedStyle(el)
      // a computed style without these (a test DOM that loads no stylesheet) would turn the width into NaN
      const pad = (v: string) => parseFloat(v) || 0
      setVw(Math.max(1, el.clientWidth - pad(cs.paddingLeft) - pad(cs.paddingRight)))
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    fit()
    return () => ro.disconnect()
  }, [])
  const zMax = Math.max(1, (total * MAX_PX_PER_FRAME) / Math.max(1, vw))
  const zoom = Math.min(z, zMax)
  const W = Math.max(1, Math.round(vw * zoom))
  const xOf = (f: number) => (f / total) * W

  // a new film (another Cut, a different length) keeps the zoom only while it still fits
  useEffect(() => setZ(x => Math.min(x, zMax)), [zMax])

  const zoomTo = (next: number, anchorX?: number) => {
    const el = scroller.current
    const nz = Math.max(1, Math.min(zMax, next))
    if (!el) return setZ(nz)
    // the frame under the pointer (or the playhead) stays where it is
    const ax = anchorX ?? Math.max(0, Math.min(vw, xOf(frame) - el.scrollLeft))
    const f = ((el.scrollLeft + ax) / W) * total
    setZ(nz)
    requestAnimationFrame(() => {
      el.scrollLeft = (f / total) * vw * nz - ax
      setSl(el.scrollLeft)
    })
  }
  const zoomRef = useRef(zoomTo)
  zoomRef.current = zoomTo

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault()
        const r = el.getBoundingClientRect()
        zoomRef.current(zoomFactor(e.deltaY), e.clientX - r.left)
        return
      }
      userScroll.current = Date.now()
      // a mouse wheel scrolls along the film when it's zoomed in
      if (el.scrollWidth > el.clientWidth && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault()
        el.scrollLeft += e.deltaY
      }
    }
    const zoomFactor = (dy: number) => (z => z * Math.exp(-dy * 0.002))(Math.min(z, zMax))
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [z, zMax])

  // the playhead stays in view while the film plays, or after a jump, unless the person just scrolled
  useEffect(() => {
    const el = scroller.current
    if (!el || zoom <= 1 || scrubbing.current || Date.now() - userScroll.current < 1500) return
    const x = xOf(frame)
    if (x < el.scrollLeft || x > el.scrollLeft + vw - 16) {
      el.scrollLeft = Math.max(0, x - vw * (playing ? 0.1 : 0.4))
      setSl(el.scrollLeft)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, zoom])

  // the music's loudness per Cut frame, and its beats and hits as Cut frames (what ranges snap to)
  const [peaks, setPeaks] = useState<{ key: string; data: number[] } | null>(null)
  const [rhythm, setRhythm] = useState<{ key: string; beats: number[]; hits: number[] } | null>(null)
  useEffect(() => {
    if (!c?.key || peaks?.key === c.key || c.key !== liveKey) return
    const key = c.key
    void host()
      .act(v.id, { op: 'peaks', cut: pick })
      .then(r => setPeaks({ key, data: (r.ok as number[]) ?? [] }))
  }, [c?.key, liveKey, pick, peaks?.key, v.id])
  useEffect(() => {
    if (!c?.key || rhythm?.key === c.key || c.key !== liveKey) return
    const key = c.key
    void host()
      .act(v.id, { op: 'rhythm', cut: pick })
      .then(r => {
        const got = r.ok as { beats?: number[]; hits?: number[] } | null
        setRhythm({ key, beats: got?.beats ?? [], hits: got?.hits ?? [] })
      })
  }, [c?.key, liveKey, pick, rhythm?.key, v.id])
  const beats = rhythm?.key === c?.key ? rhythm : null
  const data = peaks && peaks.key === c?.key ? peaks.data : null

  // only the part of the music on screen is drawn
  useEffect(() => {
    const cv = canvas.current
    if (!cv) return
    const H = cv.clientHeight
    cv.width = Math.max(1, Math.round(vw * devicePixelRatio))
    cv.height = Math.max(1, Math.round(H * devicePixelRatio))
    const g = cv.getContext('2d')
    if (!g) return
    g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0)
    g.clearRect(0, 0, vw, H)
    g.fillStyle = getComputedStyle(cv).color
    const n = data?.length ?? 0
    const fAt = (x: number) => ((sl + x) / W) * total
    if (music === 'line') {
      g.globalAlpha = 0.45
      g.fillRect(0, Math.floor(H / 2), vw, 1)
      g.globalAlpha = 1
    }
    for (let x = 0; n && x < vw; x++) {
      const i0 = Math.floor((fAt(x) / total) * n)
      const i1 = Math.max(i0 + 1, Math.floor((fAt(x + 1) / total) * n))
      let m = 0
      for (let i = i0; i < i1 && i < n; i++) m = Math.max(m, data![i] || 0)
      const h = Math.max(music === 'line' ? 0 : 1, m * (H - 4))
      if (h > 0) g.fillRect(x, (H - h) / 2, 1, h)
    }
    if (beats && music === 'lane') {
      g.globalAlpha = 0.35
      for (const f of beats.beats) if (f < total && xOf(f) >= sl && xOf(f) <= sl + vw) g.fillRect(Math.round(xOf(f) - sl), 0, 1, H)
      g.globalAlpha = 0.9
      for (const f of beats.hits) if (f < total && xOf(f) >= sl && xOf(f) <= sl + vw) g.fillRect(Math.round(xOf(f) - sl) - 1, 0, 3, 4)
      g.globalAlpha = 1
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, beats, sl, vw, W, total, music])

  const frameAt = (x: number) => {
    const r = inner.current?.getBoundingClientRect()
    if (!r) return 0
    return Math.max(0, Math.min(total - 1, Math.round(((x - r.left) / r.width) * total)))
  }
  // a range's ends snap to a beat or hit within a few pixels; Alt held leaves them where the pointer is
  const snapAt = (x: number, free: boolean) => {
    const f = frameAt(x)
    if (free || !beats) return f
    const reach = (6 / W) * total
    let best: number | null = null
    for (const m of [...beats.beats, ...beats.hits]) if (Math.abs(m - f) <= reach && (best === null || Math.abs(m - f) < Math.abs(best - f))) best = m
    return best === null ? f : Math.max(0, Math.min(total - 1, best))
  }

  const items = c?.items ?? []
  const spans = useMemo(() => (c ? stripSpans(c) : []), [c])
  // what's on screen, and half a screen either side
  const f0 = ((sl - vw / 2) / W) * total
  const f1 = ((sl + vw * 1.5) / W) * total
  const shown = items.map((it, i) => ({ it, i, span: spans[i] })).filter(x => x.span && x.span.to >= f0 && x.span.from <= f1)
  const titles = useMemo(() => new Map(v.board.filter(b => b.scene).map(b => [b.scene!, b.title])), [v.board])
  const labels = timelineLabels(
    // a shot's title is its beat's on the Board; without one, its number says enough (the tooltip has the scene)
    shown.map(({ it, i, span }) => ({ i, x: xOf(span.from), w: xOf(span.to) - xOf(span.from), title: titles.get(it.id) ?? '' })),
    { from: sl - vw / 2, to: sl + vw * 1.5 }
  )
  const step = tickStep(total / fps, W)
  const ticks: number[] = []
  for (let s = Math.max(0, Math.floor((f0 / fps) / step) * step); s * fps <= Math.min(total, f1); s += step) ticks.push(s)
  // each change where it falls in the Cut shown: by its shots when the film was re-cut since, as the side panel places it
  const marks = v.changes
    .filter(ch => ch.cutFrames && ch.cut === pick && ch.kind !== 'look' && ch.status !== 'sent' && !ch.film)
    .flatMap(ch => {
      const f = placeOf(ch, c)
      return f ? [{ ...ch, cutFrames: f }] : []
    })
  // the shots a pin in force keeps
  const kept = useMemo(() => {
    const k = new Set<string>()
    for (const ch of v.changes) if (ch.kind === 'keep' && ch.status === 'kept') for (const id of [ch.scene, ...(ch.sceneParts ?? []).map(p => p.scene)]) if (id) k.add(id)
    return k
  }, [v.changes])
  const lengths = useMemo(() => new Map(v.sources.map(x => [x.file, x.seconds])), [v.sources])
  const sounds = useMemo(
    () => (c && music === 'lane' ? soundsIn(v.plan, c, f => lengths.get(f) ?? null) : []),
    [c, v.plan, lengths, music]
  )
  const songName = v.plan.music ? (v.sources.find(x => x.file === v.plan.music)?.name ?? v.plan.music.split(/[\\/]/).pop() ?? '') : ''
  const pct = (f: number) => `${(f / total) * 100}%`

  const endRange = (min: number) => {
    if (dragFrom.current == null) return
    dragFrom.current = null
    if (!rng || rng.b - rng.a < min) return onRange(null, true)
    onRange(rng, true)
  }

  const lanes = music === 'lane'
  return (
    <div className={`tl ${music}`}>
      {over}
      <div className="tl-row">
      {lanes ? (
        <div className="lane-names" aria-hidden="true">
          <div className="ln ln-picture">
            <Ic n="film" s={14} />
            <span>
              <b>{t('Picture')}</b>
              {items.length === 1 ? t('1 shot') : t('{n} shots', { n: items.length })}
            </span>
          </div>
          <div className="ln ln-music">
            <Ic n="wave" s={14} />
            <span>
              <b>{t('Music')}</b>
              {songName || t('None yet')}
            </span>
          </div>
          <div className="ln ln-sound">
            <Ic n="layers" s={14} />
            <span>
              <b>{t('Sound')}</b>
              {sounds.length === 1 ? t('1 sound') : sounds.length ? t('{n} sounds', { n: sounds.length }) : t('None yet')}
            </span>
          </div>
        </div>
      ) : null}
      <div
        className="tl-scroll"
        ref={scroller}
        onScroll={e => setSl(e.currentTarget.scrollLeft)}
        onPointerDown={e => e.target === e.currentTarget && (userScroll.current = Date.now())}
      >
        <div className="tl-in" ref={inner} style={{ width: W }}>
          <div className="ruler" aria-hidden="true">
            {ticks.map(sec => (
              <span key={sec} className={sec === 0 ? 'first' : undefined} style={{ left: xOf(sec * fps) }}>
                {step < 1 ? sec.toFixed(1) : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}`}
              </span>
            ))}
          </div>
          <div className="labels" aria-hidden="true">
            {labels.map(l => {
              const it = items[l.i]
              const working = v.rendering?.id === it.id
              return (
                <span key={l.i} className={'shot-label' + (l.i === itemIndex(c, frame) ? ' on' : '')} style={{ left: l.x }}>
                  {working ? <i className="dot working" /> : null}
                  <b>{l.i + 1}</b>
                  {l.title ? <span>{l.title}</span> : null}
                </span>
              )
            })}
          </div>
          <div
            className="strip"
            onPointerDown={e => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              if (e.shiftKey) {
                const at = snapAt(e.clientX, e.altKey)
                dragFrom.current = at
                onRange({ a: at, b: at, track: 'picture' }, false)
                return
              }
              scrubbing.current = true
              onSeek(frameAt(e.clientX))
            }}
            onPointerMove={e => {
              if (scrubbing.current) onSeek(frameAt(e.clientX))
              else if (dragFrom.current != null) {
                const at = snapAt(e.clientX, e.altKey)
                onRange({ a: Math.min(dragFrom.current, at), b: Math.max(dragFrom.current, at), track: 'picture' }, false)
                onSeek(at)
              }
            }}
            onPointerUp={() => {
              scrubbing.current = false
              endRange(2)
            }}
          >
            {shown.map(({ it, i, span }) => {
              const w = xOf(span.to) - xOf(span.from)
              const s = v.scenes[it.id]
              const behind = pick === 'working' && !!s && s.hash !== it.hash
              const broken = behind && !!s?.error
              const changed = other && !other.items.some(x => x.id === it.id && x.hash === it.hash)
              const rendering = v.rendering?.id === it.id
              const state = broken
                ? t('behind the Stage · v{v} is broken', { v: s!.version })
                : behind
                  ? rendering
                    ? t('behind the Stage · rendering v{v} {pct}%', { v: s!.version, pct: Math.round((v.rendering?.progress ?? 0) * 100) })
                    : t('behind the Stage')
                  : s?.approved === it.hash
                    ? t('approved')
                    : t('not approved yet')
              return (
                <div
                  key={`${it.id}-${i}`}
                  className={'sc' + (behind ? (broken ? ' broken' : ' behind') : '') + (itemIndex(c, frame) === i ? ' sel' : '') + (changed ? ' changed' : '')}
                  style={{ left: xOf(span.from), width: w }}
                  title={`${i + 1} · ${titles.get(it.id) ?? it.id} · ${it.id} v${it.version} · ${((it.out - it.in) / fps).toFixed(2)} s · ${state}${broken ? '\n' + s!.error : ''}`}
                >
                  <Filmstrip v={v} item={it} width={w} height={STRIP_PX_H} />
                  <ShotBadge w={w} rendering={rendering ? (v.rendering?.progress ?? 0) : null} broken={broken ? s!.version : null} approved={s?.approved === it.hash} newer={!!s?.approved && s.approved !== it.hash} kept={kept.has(it.id)} version={it.version} />
                </div>
              )
            })}
            {onJoin
              ? shown
                  .filter(({ i, span }) => i > 0 && xOf(span.to) - xOf(span.from) >= 14 && xOf(spans[i - 1].to) - xOf(spans[i - 1].from) >= 14)
                  .map(({ i, span }) => (
                    <button
                      key={'j' + i}
                      className={'join' + (join === i ? ' on' : '')}
                      style={{ left: xOf(span.from) }}
                      title={t('The join from shot {a} into shot {b}', { a: i, b: i + 1 })}
                      aria-label={t('The join from shot {a} into shot {b}', { a: i, b: i + 1 })}
                      onPointerDown={e => {
                        e.stopPropagation()
                        onJoin(i)
                      }}
                    />
                  ))
              : null}
            {marks
              .filter(m => (m.track ?? 'picture') === 'picture' && m.cutFrames![1] >= f0 && m.cutFrames![0] <= f1)
              .map(m => (
                <div key={m.id} className={`mark ${m.kind}`} style={{ left: pct(m.cutFrames![0]), width: `max(3px, ${((m.cutFrames![1] - m.cutFrames![0] + 1) / total) * 100}%)` }} title={`${m.id}: ${m.text}`} />
              ))}
            {rng?.track === 'picture' ? <div className="rng" style={{ left: pct(rng.a), width: pct(rng.b - rng.a + 1) }} /> : null}
          </div>
          <div
            className="music"
            onPointerDown={e => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              const f = snapAt(e.clientX, e.altKey)
              dragFrom.current = f
              onRange({ a: f, b: f, track: 'music' }, false)
              onSeek(f)
            }}
            onPointerMove={e => {
              if (dragFrom.current == null) return
              const f = snapAt(e.clientX, e.altKey)
              onRange({ a: Math.min(dragFrom.current, f), b: Math.max(dragFrom.current, f), track: 'music' }, false)
            }}
            onPointerUp={() => endRange(3)}
          >
            <canvas ref={canvas} style={{ width: vw }} />
            {music === 'lane' ? (
              <span className="lab" style={{ left: sl + 8 }}>
                {v.plan.music ? t('Drag to select part of the song (snaps to beats; Alt to place freely)') : t('No music in the Cut yet')}
              </span>
            ) : null}
            {marks
              .filter(m => m.track === 'music')
              .map(m => (
                <div key={m.id} className={`mark ${m.kind}`} style={{ left: pct(m.cutFrames![0]), width: pct(m.cutFrames![1] - m.cutFrames![0] + 1) }} title={`${m.id}: ${m.text}`} />
              ))}
            {rng?.track === 'music' ? <div className="rng" style={{ left: pct(rng.a), width: pct(rng.b - rng.a + 1) }} /> : null}
          </div>
          {lanes ? (
            <div
              className="sound"
              onPointerDown={e => {
                if (e.button !== 0 || e.target !== e.currentTarget) return
                e.currentTarget.setPointerCapture(e.pointerId)
                const f = frameAt(e.clientX)
                dragFrom.current = f
                onRange({ a: f, b: f, track: 'sound' }, false)
                onSeek(f)
              }}
              onPointerMove={e => {
                if (dragFrom.current == null || rng?.track !== 'sound') return
                const f = frameAt(e.clientX)
                onRange({ a: Math.min(dragFrom.current, f), b: Math.max(dragFrom.current, f), track: 'sound' }, false)
              }}
              onPointerUp={() => endRange(3)}
            >
              {sounds
                .filter(x => x.to >= f0 && x.from <= f1)
                .map(x => {
                  const name = x.id ?? x.file.split(/[\\/]/).pop() ?? x.file
                  return (
                    <button
                      key={`${x.i}-${x.from}`}
                      className={'snd' + (rng?.track === 'sound' && rng.a === x.from && rng.b === x.to - 1 ? ' on' : '')}
                      style={{ left: xOf(x.from), width: Math.max(4, xOf(x.to) - xOf(x.from)) }}
                      title={`${name} · ${(x.from / fps).toFixed(2)}–${(x.to / fps).toFixed(2)} s`}
                      onPointerDown={e => {
                        e.stopPropagation()
                        onSeek(x.from)
                        onRange({ a: x.from, b: x.to - 1, track: 'sound' }, true)
                      }}
                    >
                      {name}
                    </button>
                  )
                })}
              {!sounds.length ? (
                <span className="lab" style={{ left: sl + 8 }}>
                  {t('No sounds under the Cut yet')}
                </span>
              ) : null}
              {marks
                .filter(m => m.track === 'sound')
                .map(m => (
                  <div key={m.id} className={`mark ${m.kind}`} style={{ left: pct(m.cutFrames![0]), width: pct(m.cutFrames![1] - m.cutFrames![0] + 1) }} title={`${m.id}: ${m.text}`} />
                ))}
              {rng?.track === 'sound' ? <div className="rng" style={{ left: pct(rng.a), width: pct(rng.b - rng.a + 1) }} /> : null}
            </div>
          ) : null}
          <div className="head" style={{ left: xOf(frame) }} />
        </div>
      </div>
      </div>
      <div className="tl-zoom">
        <button className="round ghost" title={t('Zoom out')} aria-label={t('Zoom out')} disabled={zoom <= 1} onClick={() => zoomTo(zoom / 1.6)}>
          −
        </button>
        <input
          type="range"
          min={0}
          max={1000}
          value={zMax > 1 ? Math.round((Math.log(zoom) / Math.log(zMax)) * 1000) : 0}
          disabled={zMax <= 1}
          aria-label={t('Zoom')}
          onChange={e => zoomTo(Math.pow(zMax, Number(e.target.value) / 1000))}
        />
        <button className="round ghost" title={t('Zoom in')} aria-label={t('Zoom in')} disabled={zoom >= zMax} onClick={() => zoomTo(zoom * 1.6)}>
          +
        </button>
        <button className="ghost" disabled={zoom <= 1} onClick={() => zoomTo(1)}>
          {t('Whole film')}
        </button>
      </div>
    </div>
  )
}

/**
 * Where a shot stands, on its tile when the tile has room: the agent rendering it (blue, with how far), broken,
 * approved (gold), a version newer than the approved one, kept; otherwise just its version.
 */
export function ShotBadge({ w, rendering, broken, approved, newer, kept, version }: { w: number; rendering: number | null; broken: number | null; approved: boolean; newer: boolean; kept: boolean; version: number }) {
  if (w < 30) return approved ? <span className="badge tiny ok" aria-hidden="true" /> : rendering != null ? <span className="badge tiny working" aria-hidden="true" /> : null
  const room = w >= 96
  if (rendering != null) return <span className="badge working">{room ? t('Rendering {pct}%', { pct: Math.round(rendering * 100) }) : `${Math.round(rendering * 100)}%`}</span>
  if (broken != null) return <span className="badge broken">{t('v{v} broken', { v: broken })}</span>
  if (kept && room) return (
    <span className="badge kept">
      <Ic n="lock" s={10} />
      {t('Kept')}
    </span>
  )
  if (approved) return (
    <span className="badge ok">
      <Ic n="check" s={10} />
      {`v${version}`}
    </span>
  )
  if (newer) return <span className="badge newer">{room ? t('New v{v}', { v: version }) : `v${version}`}</span>
  return <span className="badge">{`v${version}`}</span>
}

/** The index of the shot a frame is in. */
function itemIndex(c: CutState | undefined, frame: number): number {
  const s = c?.starts ?? []
  let i = s.length - 1
  while (i > 0 && s[i] > frame) i--
  return i
}
