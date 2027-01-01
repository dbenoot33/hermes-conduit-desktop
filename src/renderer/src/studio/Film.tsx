/**
 * The Stage once there's footage: the whole film (the Working Cut) playing, where the person can do everything a
 * production needs without opening the Cut. Pausing holds the exact frame to mark up; a range of the picture or the
 * music, a join between two shots, or the whole film can each take a change. An agent's newer Working Cut never
 * swaps in under the person: it waits behind "Show it", which keeps their place by shot.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { STUDIO_FPS, clipFrame, cutFileUrl, itemAt, liveAgent, type ChangeKind, type CutState, type StudioView } from '@shared/studio'
import { t } from '@shared/i18n'
import { host, versionAfter } from './api'
import { Compose } from './Compose'
import { carry, placeOf, useReportShown, useShownCut } from './shownCut'
import { Held } from './Held'
import { Ic } from './icons'
import { Timecode, timecode } from './Timecode'
import { Timeline, type Range } from './Timeline'
import type { StageFocus } from './Stage'
import { useReviewSeek } from './reviewCut'

/** Where the person is in the film while it's held: Your changes shows what's on this frame first. */
export interface Here {
  cutKey: string
  frame: number
  scene: string
  /** The frame in the scene's own render. */
  sceneFrame: number
}

export function Film({ v, to, focus, onHere, onShown, toggle }: { v: StudioView; to: string | undefined; focus: StageFocus | null; onHere: (h: Here | null) => void; onShown?: (c: CutState | undefined) => void; toggle: ReactNode }) {
  const video = useRef<HTMLVideoElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState(0)
  const [paused, setPaused] = useState(true)
  const [size, setSize] = useState({ w: 1920, h: 1080 })
  const [box, setBox] = useState({ w: 640, h: 360 })
  const [rng, setRng] = useState<Range>(null)
  const [join, setJoin] = useState<number | null>(null)
  const [composing, setComposing] = useState(false)
  const [kind, setKind] = useState<ChangeKind>('change')
  const [text, setText] = useState('')
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const [scrub, setScrub] = useState(false)
  const scrubTimer = useRef(0)
  const goTo = useRef<number | null>(null)

  const watching = !paused || frame > 0
  const { c, live, newer, show } = useShownCut(v, 'working', watching)
  useReportShown(c, onShown)
  const total = c?.frames || 1
  const fps = c?.fps ?? STUDIO_FPS
  const here = c ? itemAt(c, frame) : null
  const held = paused && !!c?.file && !scrub

  // the film fills the space it has at its own shape
  useLayoutEffect(() => {
    const el = wrap.current
    if (!el) return
    const fit = () => {
      const k = Math.min(el.clientWidth / size.w, el.clientHeight / size.h) || 0.3
      setBox({ w: Math.floor(size.w * k), h: Math.floor(size.h * k) })
    }
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [size.w, size.h])

  const src = cutFileUrl(v, c)
  useEffect(() => {
    const el = video.current
    if (!el || !src) return
    const keep = goTo.current ?? clipFrame(el.currentTime, fps)
    const playOn = !el.paused
    goTo.current = null
    // StrictMode replays setup after cleanup. Reattach the listener without reloading the video.
    if (el.dataset.src !== src) {
      el.dataset.src = src
      el.src = src
    }
    const loaded = () => {
      if (el.dataset.src !== src || (el.currentSrc && el.currentSrc !== src)) return
      el.removeEventListener('loadedmetadata', loaded)
      if (el.videoWidth && el.videoHeight) setSize({ w: el.videoWidth, h: el.videoHeight })
      el.currentTime = Math.min(keep, Math.max(0, total - 1)) / fps + 0.001
      setFrame(Math.min(keep, Math.max(0, total - 1)))
      if (playOn) void el.play().catch(() => {})
    }
    el.addEventListener('loadedmetadata', loaded)
    return () => el.removeEventListener('loadedmetadata', loaded)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src])

  const fr = () => clipFrame(video.current?.currentTime ?? 0, fps, total / fps)
  const seekTo = (f: number) => {
    const n = Math.max(0, Math.min(total - 1, f))
    if (video.current) video.current.currentTime = n / fps + 0.001
    setFrame(n)
  }
  const pause = () => video.current?.pause()
  const showNewer = () => {
    goTo.current = carry(c, live, fr())
    show()
  }
  const follow = () => {
    if (newer) showNewer()
    void video.current?.play().catch(() => {})
  }

  // Your changes reads where the film is held
  const hereKey = held && c?.key && here ? `${c.key}:${frame}` : ''
  useEffect(() => {
    onHere(held && c?.key && here ? { cutKey: c.key, frame, scene: here.item.id, sceneFrame: here.item.in + here.offset } : null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hereKey])
  useEffect(() => () => onHere(null), [onHere])

  useReviewSeek(video, focus?.review, c?.key, src, total, fps, (a, b, track) => {
    setFrame(a)
    setJoin(null)
    setRng(b > a ? { a, b, track } : null)
    setComposing(false)
  })

  // a jump from Your changes, the Board or the Cut: the frame (and range) on the film shown now
  useEffect(() => {
    if (!focus || focus.review || !c?.starts) return
    pause()
    let at: [number, number] | null = null
    if (focus.change) at = placeOf(focus.change, c)
    else if (focus.frames) at = [focus.frames[0], focus.frames[1]]
    else if (focus.scene) {
      const j = c.items.findIndex(x => x.id === focus.scene)
      if (j >= 0) {
        const f = c.starts[j] + Math.max(0, Math.min(c.items[j].out - c.items[j].in - 1, Math.round((focus.t ?? 0) * fps)))
        at = [f, f]
      }
    }
    if (!at) return
    setJoin(null)
    if (at[1] > at[0]) {
      setRng({ a: at[0], b: at[1], track: focus.change?.track ?? 'picture' })
      setComposing(false)
    } else setRng(null)
    const jump = setTimeout(() => seekTo(at![0]), 30)
    // a newer focus (or leaving) cancels a jump not made yet
    return () => clearTimeout(jump)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])
  useEffect(() => () => clearTimeout(scrubTimer.current), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) return
      const el = video.current
      if (!el) return
      if (e.key === ' ') {
        e.preventDefault()
        if (el.paused) follow()
        else el.pause()
      }
      if (e.key === 'ArrowLeft') (el.pause(), seekTo(fr() - (e.shiftKey ? Math.round(fps) : 1)))
      if (e.key === 'ArrowRight') (el.pause(), seekTo(fr() + (e.shiftKey ? Math.round(fps) : 1)))
      if (e.key === 'h') el.pause()
      if (e.key === 'f') follow()
      if (e.key === 'i' || e.key === 'o') {
        const f = fr()
        const track = rng?.track ?? 'picture'
        const next = e.key === 'i' ? { a: f, b: Math.max(f, rng?.b ?? f), track } : { a: Math.min(f, rng?.a ?? f), b: f, track }
        setJoin(null)
        setRng(next)
        if (next.b > next.a) setComposing(true)
      }
      if (e.key === 'Escape') (setComposing(false), setRng(null), setJoin(null))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const add = async (now: boolean) => {
    if (kind === 'change' && !text.trim()) return setHint(t('Write what should change'))
    if (now && !to) return setHint(t('No agent to send it to yet'))
    setBusy(true)
    const r = await host().act(v.id, {
      op: 'change',
      where: 'cut',
      cut: 'working',
      cutKey: c?.key,
      frame: rng?.a ?? frame,
      range: join == null && rng ? [rng.a, rng.b] : null,
      join: join ?? undefined,
      track: join == null ? (rng?.track ?? 'picture') : 'picture',
      kind,
      text,
      now,
      to
    })
    setBusy(false)
    if (r.error) return setHint(r.error)
    setText('')
    setHint('')
    setComposing(false)
    setRng(null)
    setJoin(null)
  }

  const shotNo = (i: number) => {
    const title = v.board.find(b => b.scene === c?.items[i]?.id)?.title
    return title ? t('Shot {n}, {title}', { n: i + 1, title }) : t('Shot {n}', { n: i + 1 })
  }
  const span = (a: number, b: number) => `${timecode(a, fps).clock}:${timecode(a, fps).frames}–${timecode(b + 1, fps).clock}:${timecode(b + 1, fps).frames}`
  const what =
    join != null && c
      ? t('The join from shot {a} into shot {b}', { a: join, b: join + 1 })
      : rng && c
        ? `${rng.track === 'music' ? t('Music') + ' · ' : ''}${span(rng.a, rng.b)} · ${shotNo(itemAt(c, rng.a)?.i ?? 0)}${(itemAt(c, rng.b)?.i ?? 0) !== (itemAt(c, rng.a)?.i ?? 0) ? ' → ' + ((itemAt(c, rng.b)?.i ?? 0) + 1) : ''}`
        : ''
  // an agent at work, as it last said: the person sees it live while they watch, and that it carries on while they hold
  const working = liveAgent(v.agents)
  const status = !c?.file
    ? ''
    : held && here
      ? t('Holding shot {n} v{v} at {time}', { n: here.i + 1, v: here.item.version, time: `${timecode(frame, fps).clock}:${timecode(frame, fps).frames}` }) + versionAfter(c)
      : working
        ? t('Live · {name}: {status}', { name: working.name, status: working.status! }) + versionAfter(c)
        : t('Playing the Working Cut') + versionAfter(c)

  return (
    <section className="studio-view film-view">
      <div className="stage-wrap" ref={wrap}>
        <div className={paused ? 'film-box' : 'film-box playing'} style={{ width: box.w, height: box.h }}>
          <video
            ref={video}
            playsInline
            onTimeUpdate={() => setFrame(fr())}
            onPlay={() => (setPaused(false), setRng(null), setJoin(null), setComposing(false))}
            onPause={() => (setPaused(true), setFrame(fr()))}
            onSeeked={() => setFrame(fr())}
            onEnded={() => setPaused(true)}
            onClick={() => !paused && pause()}
          />
          {held && c && here ? <Held v={v} c={c} frame={frame} size={size} to={to} label={shotNo(here.i)} /> : null}
          {status ? (
            <span className={'film-chip' + (held ? ' gold' : '')}>
              <i className="dot" />
              {status}
            </span>
          ) : null}
          <div className="film-right">
            {v.rendering ? <span className="film-chip">{t('Rendering {scene} {pct}%', { scene: v.rendering.id, pct: Math.round(v.rendering.progress * 100) })}</span> : null}
            {newer ? (
              <button className="newer-pill" onClick={showNewer}>
                <i className="dot" />
                {t('A newer cut is ready · Show it')}
              </button>
            ) : null}
          </div>
          {!c?.file ? <div className="cut-empty">{v.problem ? v.problem : t('Rendering the first versions…')}</div> : null}
          <div className="film-progress" style={{ width: `${(frame / Math.max(1, total - 1)) * 100}%` }} />
        </div>
      </div>
      <div className="bar three">
        <div className="bar-l">
          <Timecode frame={frame} fps={fps} of={total} />
        </div>
        <div className="transport">
          <button className="round ghost" title={t('Previous frame')} aria-label={t('Previous frame')} onClick={() => (pause(), seekTo(fr() - 1))}>
            <Ic n="back" s={15} />
          </button>
          <button className="round play" title={paused ? t('Play') : t('Pause')} aria-label={paused ? t('Play') : t('Pause')} disabled={!c?.file} onClick={() => (paused ? follow() : pause())}>
            <Ic n={paused ? 'play' : 'pause'} s={17} />
          </button>
          <button className="round ghost" title={t('Next frame')} aria-label={t('Next frame')} onClick={() => (pause(), seekTo(fr() + 1))}>
            <Ic n="fwd" s={15} />
          </button>
        </div>
        <div className="bar-r">
        {toggle}
        {held && working ? <span className="film-chip gold small">{t('Holding · {name} keeps working', { name: working.name })}</span> : null}
        {paused ? (
          <button className="pill" title={t('Play on from here, with the newest cut')} onClick={follow}>
            {t('Follow again')} <span className="kbd">F</span>
          </button>
        ) : (
          <button className="pill" title={t('Freeze this exact frame to mark it up')} onClick={pause}>
            <Ic n="hold" s={13} /> {t('Hold frame')} <span className="kbd">H</span>
          </button>
        )}
        </div>
      </div>
      <Timeline
        v={v}
        c={c}
        liveKey={live?.key}
        pick="working"
        frame={frame}
        playing={!paused}
        rng={rng}
        join={join}
        music="line"
        onSeek={f => {
          pause()
          setScrub(true)
          seekTo(f)
          // the frame is held (and can be marked) once the pointer rests
          clearTimeout(scrubTimer.current)
          scrubTimer.current = window.setTimeout(() => (setScrub(false), setFrame(fr())), 160)
        }}
        onRange={(r, done) => {
          pause()
          setJoin(null)
          setRng(r)
          if (done && r) (seekTo(r.a), setComposing(true))
        }}
        onJoin={i => {
          pause()
          setRng(null)
          setJoin(i)
          if (c?.starts) seekTo(c.starts[i])
          setComposing(true)
        }}
      />
      {composing && (rng || join != null) ? (
        <Compose
          kind={kind}
          onKind={setKind}
          what={hint || what}
          text={text}
          onText={s => (setText(s), setHint(''))}
          onAdd={now => void add(now)}
          onCancel={() => (setComposing(false), setRng(null), setJoin(null))}
          placeholder={join != null ? t('How should this join play? Enter adds it to your changes') : t('What should change here? Enter adds it to your changes')}
          busy={busy}
        >
          {rng && join == null ? (
            <button onClick={() => (setKind('change'), setText(rng.track === 'music' ? t('Take this part of the song out') : t('Take this out')))}>{t('Remove this')}</button>
          ) : null}
        </Compose>
      ) : null}
    </section>
  )
}
