/**
 * The Stage. Once there's footage it plays the whole film (Film.tsx); a scene written in code can still be watched
 * live, as the agent's page, with "Live page".
 *
 * The live page: the agent's scene page, live, in a frame. Following, it plays
 * and reloads with every save at the same moment; holding, it freezes the
 * exact frame and version (a picture Studio grabbed), where the person
 * points at an object the timeline moves, or drags a region, and says what
 * they want. Saying composes a change; nothing is edited here.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { fpsOf, studioFileUrl, type Anchor, type ChangeKind, type CutState, type StudioView } from '@shared/studio'
import { t } from '@shared/i18n'
import { Ic } from './icons'
import { Timecode } from './Timecode'
import { host } from './api'
import { KindSwitch } from './KindSwitch'
import { Film, type Here } from './Film'
import type { ReviewJump } from './reviewCut'

interface SceneObject {
  sel: string
  box: number[]
  moves: number[][]
}

type Selection = { object: string | null; box: number[] | null; moves?: number[][] | null; inside?: { object: string; moves: number[][] }[] } | null

/** Where a jump lands on the Stage: a change, a stretch of the Working Cut, or a moment of a scene (on the live page with `live`). */
export interface StageFocus {
  seq: number
  t?: number
  scene?: string
  frames?: [number, number]
  change?: Anchor
  review?: ReviewJump
  live?: boolean
}

const VIEW = 'conduit.studio.stageView'

export function Stage({ v, to, focus, onHere, onShown }: { v: StudioView; to: string | undefined; focus: StageFocus | null; onHere: (h: Here | null) => void; onShown?: (c: CutState | undefined) => void }) {
  const film = !!v.cuts.working?.file
  // a scene written in code has a live page worth watching; a production of clips only has the film
  // (a film on the Hermes host plays only from its cuts: its scene pages stay there)
  const hasLive = !v.home && !!v.stageScene && (!v.plan.scenes.length || v.plan.scenes.some(s => !s.file && !s.render))
  const [view, setView] = useState<'film' | 'live'>(() => (localStorage.getItem(VIEW) === 'live' ? 'live' : 'film'))
  const choose = (k: 'film' | 'live') => {
    localStorage.setItem(VIEW, k)
    setView(k)
  }
  useEffect(() => {
    if (focus) setView(focus.live ? 'live' : 'film')
  }, [focus])
  const showFilm = film && (view === 'film' || !hasLive)
  const toggle =
    film && hasLive ? (
      <div className="seg" role="tablist" aria-label={t('What the Stage shows')}>
        <button role="tab" aria-selected={showFilm} className={showFilm ? 'on' : ''} title={t('The whole film, as the Working Cut plays it')} onClick={() => choose('film')}>
          {t('Film')}
        </button>
        <button role="tab" aria-selected={!showFilm} className={!showFilm ? 'on' : ''} title={t('The scene page the agent is writing, live')} onClick={() => choose('live')}>
          {t('Live page')}
        </button>
      </div>
    ) : null
  if (!film && v.home)
    return (
      <section className="studio-view">
        <div className="dim empty">{t('This film plays here from its Working Cut, once Studio on your Hermes host has made one.')}</div>
      </section>
    )
  return showFilm ? <Film v={v} to={to} focus={focus} onHere={onHere} onShown={onShown} toggle={toggle} /> : <LivePage v={v} to={to} focus={focus?.live || !film ? focus : null} toggle={toggle} />
}

function LivePage({ v, to, focus, toggle }: { v: StudioView; to: string | undefined; focus: StageFocus | null; toggle: ReactNode }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 1920, h: 1080, dur: 0 })
  const [scale, setScale] = useState(0.5)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [mode, setMode] = useState<'follow' | 'hold'>('follow')
  const [held, setHeld] = useState<{ url: string | null; version: number | undefined } | null>(null)
  const [readyAt, setReadyAt] = useState(0)
  const [broken, setBroken] = useState<string | null>(null)
  // a page that hasn't answered in a few seconds is likely not being served
  const [slow, setSlow] = useState(false)
  const [objects, setObjects] = useState<SceneObject[]>([])
  const [sel, setSel] = useState<Selection>(null)
  const [drag, setDrag] = useState<{ x: number; y: number; x2: number; y2: number } | null>(null)
  const [kind, setKind] = useState<ChangeKind>('change')
  const [text, setText] = useState('')
  const [hint, setHint] = useState('')
  const [busy, setBusy] = useState(false)
  const timeRef = useRef(0)
  const modeRef = useRef(mode)
  const playingRef = useRef(false)
  modeRef.current = mode
  const version = v.scenes[v.stageScene ?? '']?.version ?? 0

  const cmd = useCallback((c: string, x: Record<string, unknown> = {}) => frame.current?.contentWindow?.postMessage({ studioCmd: c, ...x }, '*'), [])

  useLayoutEffect(() => {
    const fit = () => {
      const el = wrap.current
      if (!el) return
      setScale(Math.min(el.clientWidth / size.w, el.clientHeight / size.h) || 0.5)
    }
    fit()
    const ro = new ResizeObserver(fit)
    if (wrap.current) ro.observe(wrap.current)
    return () => ro.disconnect()
  }, [size.w, size.h])

  const hold = useCallback(
    async (at: number) => {
      cmd('pause')
      setPlaying(false)
      playingRef.current = false
      setMode('hold')
      setHeld(h => h ?? { url: null, version })
      const r = await host().act(v.id, { op: 'hold', t: at })
      const f = r.ok as { frame: string; version: number | undefined } | undefined
      if (modeRef.current !== 'hold') return
      setHeld({ url: studioFileUrl(v, f?.frame), version: f?.version ?? version })
      cmd('objects', { t: at })
    },
    [cmd, v, version]
  )

  // every new address is a new load: wait for its page to answer before showing it, whatever the last one did
  // (before paint, so a refused address never flashes Chromium's white error page)
  useLayoutEffect(() => {
    setReadyAt(0)
    setBroken(null)
    setSlow(false)
    const id = setTimeout(() => setSlow(true), 4000)
    return () => clearTimeout(id)
  }, [v.sceneUrl])

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return
      const m = (e.data || {}) as { studio?: string; t?: number; playing?: boolean; ended?: boolean; dur?: number; w?: number; h?: number; message?: string; list?: SceneObject[] }
      if (!m.studio) return
      if (m.studio === 'ready') {
        setSize(s => ({ w: m.w || s.w, h: m.h || s.h, dur: m.dur ?? s.dur }))
        setReadyAt(Date.now())
        setBroken(null)
        void host().act(v.id, { op: 'stage', w: m.w, h: m.h, dur: m.dur })
        // a save reloaded the page: same moment, and keep playing
        if (modeRef.current === 'follow') {
          cmd('seek', { t: timeRef.current })
          if (playingRef.current) cmd('play')
        }
      }
      if (m.studio === 'time' && modeRef.current === 'follow') {
        timeRef.current = m.t ?? 0
        setTime(m.t ?? 0)
        const p = !!m.playing && !m.ended
        playingRef.current = p
        setPlaying(p)
        if (m.ended) {
          timeRef.current = 0
          cmd('seek', { t: 0 })
          cmd('play')
          playingRef.current = true
          setPlaying(true)
        }
      }
      if (m.studio === 'error') setBroken(m.message || t('Scene broken'))
      if (m.studio === 'objects') setObjects(m.list ?? [])
    }
    addEventListener('message', onMessage)
    return () => removeEventListener('message', onMessage)
  }, [cmd, v.id])

  const follow = useCallback(() => {
    setMode('follow')
    setHeld(null)
    setSel(null)
    setObjects([])
    cmd('seek', { t: timeRef.current })
    cmd('play')
    playingRef.current = true
    setPlaying(true)
  }, [cmd])

  const holdRef = useRef(hold)
  holdRef.current = hold
  useEffect(() => {
    if (!focus) return
    const at = focus.t ?? 0
    timeRef.current = at
    setTime(at)
    void holdRef.current(at)
  }, [focus])

  const step = (d: number) => {
    const fps = fpsOf(v.plan)
    const at = Math.max(0, Math.min(size.dur, Math.round(timeRef.current * fps + d) / fps))
    timeRef.current = at
    setTime(at)
    if (mode === 'hold') void hold(at)
    else {
      cmd('pause')
      cmd('seek', { t: at })
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) return
      if (e.key === ' ') {
        e.preventDefault()
        if (mode === 'hold') follow()
        else {
          cmd(playing ? 'pause' : 'play')
          playingRef.current = !playing
          setPlaying(!playing)
        }
      }
      if (e.key === 'h') (mode === 'hold' ? follow() : void hold(timeRef.current))
      if (e.key === 'ArrowLeft') step(-1)
      if (e.key === 'ArrowRight') step(1)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  const box = drag ? [Math.min(drag.x, drag.x2), Math.min(drag.y, drag.y2), Math.abs(drag.x2 - drag.x), Math.abs(drag.y2 - drag.y)] : null
  const inside = (b: number[]) =>
    objects
      .filter(o => {
        const [x, y, w, h] = o.box
        const ix = Math.max(0, Math.min(x + w, b[0] + b[2]) - Math.max(x, b[0]))
        const iy = Math.max(0, Math.min(y + h, b[1] + b[3]) - Math.max(y, b[1]))
        return ix * iy > 0.5 * w * h && w * h < b[2] * b[3] * 6
      })
      .map(o => ({ object: o.sel, moves: o.moves }))

  const add = async (now: boolean) => {
    if (kind === 'change' && !text.trim()) return setHint(t('Write what should change'))
    if (now && !to) return setHint(t('No agent to send it to yet'))
    setBusy(true)
    const r = await host().act(v.id, { op: 'change', where: 'stage', kind, t: timeRef.current, text, object: sel?.object ?? null, box: sel?.box ?? null, moves: sel?.moves ?? null, inside: sel?.inside ?? null, now, to })
    setBusy(false)
    if (r.error) return setHint(r.error)
    setText('')
    setSel(null)
    setHint('')
    cmd('objects', { t: timeRef.current })
  }

  const codePage = !!v.page && v.sceneUrl.startsWith(v.page)
  const ago = readyAt ? Math.round((Date.now() - readyAt) / 1000) : null
  const sceneIds = [...new Set([v.stageScene, ...v.plan.scenes.map(s => s.id)].filter((x): x is string => !!x))]
  const what = sel?.object
    ? `${sel.object}${sel.moves?.length ? ' · ' + t('moves at {times}', { times: sel.moves.map(m => `${m[0]}–${m[1]} s`).join(', ') }) : ''}`
    : sel?.box
      ? `${t('Region {w}×{h}', { w: sel.box[2], h: sel.box[3] })}${sel.inside?.length ? ' · ' + sel.inside.map(i => i.object).join(', ') : ''}`
      : t('Point at something, or drag a box')

  return (
    <section className="studio-view">
      <div className="stage-wrap" ref={wrap}>
        <div className="stage" style={{ width: size.w * scale, height: size.h * scale }}>
          {/* hidden until the page says it's ready: a dev server that isn't running shows Chromium's white error page */}
          <iframe
            ref={frame}
            src={v.sceneUrl}
            title={t('Stage@@studio')}
            style={{ width: size.w, height: size.h, transform: `scale(${scale})`, visibility: readyAt || broken ? 'visible' : 'hidden' }}
          />
          {mode === 'hold' && held?.url ? <img className="held" src={held.url} alt="" /> : null}
          {mode === 'hold' ? (
            <div
              className="over"
              onPointerDown={e => {
                const r = e.currentTarget.getBoundingClientRect()
                e.currentTarget.setPointerCapture(e.pointerId)
                const x = (e.clientX - r.left) / scale
                const y = (e.clientY - r.top) / scale
                setDrag({ x, y, x2: x, y2: y })
              }}
              onPointerMove={e => {
                if (!drag) return
                const r = e.currentTarget.getBoundingClientRect()
                setDrag({ ...drag, x2: (e.clientX - r.left) / scale, y2: (e.clientY - r.top) / scale })
              }}
              onPointerUp={() => {
                if (box && box[2] > 6 && box[3] > 6) setSel({ object: null, box: box.map(Math.round), inside: inside(box) })
                setDrag(null)
              }}
            >
              {objects
                .filter(o => o.box[2] < size.w * 0.95 || o.box[3] < size.h * 0.95)
                .map(o => (
                  <div
                    key={o.sel}
                    className={'obj' + (sel?.object === o.sel ? ' sel' : '')}
                    style={{ left: o.box[0] * scale, top: o.box[1] * scale, width: o.box[2] * scale, height: o.box[3] * scale }}
                    onPointerDown={e => {
                      e.stopPropagation()
                      setSel({ object: o.sel, box: o.box, moves: o.moves })
                    }}
                  >
                    <span>{o.sel}</span>
                  </div>
                ))}
              {(drag && box) || (sel?.box && !sel.object) ? (
                <div className="region" style={{ left: (box ?? sel!.box!)[0] * scale, top: (box ?? sel!.box!)[1] * scale, width: (box ?? sel!.box!)[2] * scale, height: (box ?? sel!.box!)[3] * scale }} />
              ) : null}
            </div>
          ) : null}
          {broken ? <div className="banner">{t('{error} (the agent sees this too; the last good picture stays up)', { error: broken })}</div> : null}
          {mode === 'hold' && held && version > (held.version ?? 0) ? (
            <button className="newer" onClick={follow}>
              {t('Newer version on the Stage · Go live')}
            </button>
          ) : null}
          {!readyAt && !broken && !(mode === 'hold' && held?.url) ? (
            <div className="stage-wait">
              {/* a clip plays from Studio's own server, whose address carries its key: never shown, and no dev server to blame */}
              <strong>{!slow ? t('Connecting…') : codePage ? t('Waiting for the scene page at {url}', { url: v.page }) : t('Studio is still making this clip.')}</strong>
              {slow && codePage ? <span>{t('Nothing answers there yet. The agent writing the scenes starts its dev server; ask it to if this stays.')}</span> : null}
            </div>
          ) : null}
        </div>
      </div>
      <div className="bar">
        {toggle}
        {sceneIds.length > 1 ? (
          <select value={v.stageScene ?? ''} title={t('Scene on the Stage')} onChange={e => (follow(), (timeRef.current = 0), void host().act(v.id, { op: 'stage', scene: e.target.value }))}>
            {sceneIds.map(id => (
              <option key={id} value={id}>
                {id} v{v.scenes[id]?.version ?? '?'}
              </option>
            ))}
          </select>
        ) : null}
        <div className="seg">
          <button className={mode === 'follow' ? 'on' : ''} title={t('Watch the latest version as it changes')} onClick={follow}>
            {t('Follow')}
          </button>
          <button className={mode === 'hold' ? 'on' : ''} title={t('Freeze this exact frame and version')} onClick={() => void hold(timeRef.current)}>
            {t('Hold frame')}
          </button>
        </div>
        <div className="transport">
          <button className="round ghost" title={t('Previous frame')} aria-label={t('Previous frame')} onClick={() => step(-1)}>
            <Ic n="back" s={15} />
          </button>
          <button
            className="round play"
            title={playing ? t('Pause') : t('Play')}
            aria-label={playing ? t('Pause') : t('Play')}
            onClick={() => {
              if (mode === 'hold') return follow()
              cmd(playing ? 'pause' : 'play')
              playingRef.current = !playing
              setPlaying(!playing)
            }}
          >
            <Ic n={playing ? 'pause' : 'play'} s={17} />
          </button>
          <button className="round ghost" title={t('Next frame')} aria-label={t('Next frame')} onClick={() => step(1)}>
            <Ic n="fwd" s={15} />
          </button>
        </div>
        <input
          className="scrub"
          type="range"
          aria-label={t('Timeline')}
          min={0}
          max={1000}
          value={size.dur ? Math.round((time / size.dur) * 1000) : 0}
          onChange={e => {
            const at = (Number(e.target.value) / 1000) * size.dur
            timeRef.current = at
            setTime(at)
            if (mode === 'follow') {
              cmd('pause')
              cmd('seek', { t: at })
            }
          }}
          onPointerUp={() => mode === 'hold' && void hold(timeRef.current)}
        />
        <Timecode frame={time * fpsOf(v.plan)} fps={fpsOf(v.plan)} of={size.dur * fpsOf(v.plan)} />
        <span className={'chip' + (broken ? ' bad' : readyAt ? ' live' : '')}>
          {broken ? t('Scene broken') : readyAt ? t('Live · {scene} v{version} · updated {ago}', { scene: v.stageScene ?? '', version, ago: ago! < 3 ? t('just now') : t('{n} s ago', { n: ago! }) }) : t('Connecting…')}
        </span>
      </div>
      {mode === 'hold' ? (
        <div className="compose">
          <KindSwitch kind={kind} onKind={setKind} />
          <span className="what">{hint || what}</span>
          <input
            value={text}
            autoFocus
            placeholder={t('What should change? Enter adds it to your changes')}
            onChange={e => setText(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && void add(e.ctrlKey || e.metaKey)}
          />
          <button className="on" disabled={busy} onClick={() => void add(false)}>
            {t('Add')}
          </button>
          <button disabled={busy} title={t('Ctrl+Enter: the agent gets it right away')} onClick={() => void add(true)}>
            {t('Send now')}
          </button>
        </div>
      ) : null}
    </section>
  )
}
