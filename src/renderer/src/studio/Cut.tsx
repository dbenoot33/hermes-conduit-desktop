/**
 * The Cut: the whole film, assembled from the scenes' renders, for looking
 * at, picking and saying, never editing. The Working Cut is the newest
 * render of every shot (one striped when its files are newer than its
 * render), the Approved Cut only approved versions, and saved passes never
 * change; one can play beside another. Beside the film, where the shot under
 * the playhead comes from: the take, what the film uses of it and what it
 * leaves out. Under it, the picture, the music and the sounds, each a lane:
 * a press seeks, a Shift-drag (or I and O) selects a range of the picture, a
 * drag on the music or a press on a sound selects it, and a selection offers
 * Change…, Keep or Other takes.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { EXPORT_STOPPED, STUDIO_FPS, clipFrame, cutFileUrl, itemAt, type ChangeKind, type CutState, type Pass, type StudioView, type Track } from '@shared/studio'
import { t } from '@shared/i18n'
import { cutOf, host, versionAfter } from './api'
import { ApprovalNote, ApproveButton, sceneApproval, useApproval } from './approvals'
import { Compose } from './Compose'
import { carry, useReportShown, useShownCut } from './shownCut'
import { Ic } from './icons'
import { Origin, type SourcePick } from './Origin'
import { cutDifferences, isOlder } from './layout'
import { Timecode } from './Timecode'
import { Timeline, type Range } from './Timeline'
import { Sources } from './Sources'
import { useReviewSeek, type ReviewJump } from './reviewCut'

export interface CutFocus {
  seq: number
  cut: string
  frames: [number, number]
  track: Track
  review?: ReviewJump
  /** a cut to compare it with, side by side (a batch's "after" pass beside its "before"). */
  compare?: string
}

/** A pass by its name; one Studio kept around a batch says when, and which side of the changes it is. */
export const passName = (p: Pass): string => {
  const time = new Date(p.at ?? 0).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  // a suggestion tried in the Working Cut keeps the cut before it under the suggestion's note
  if (p.auto === 'before' && p.batch?.startsWith('N-')) return t('Before the suggestion · {time}', { time })
  return p.auto === 'before' ? t('Before your changes · {time}', { time }) : p.auto === 'after' ? t('After your changes · {time}', { time }) : p.name
}

/** A Cut's name; a Working Cut says its version, of the one on screen (`shown`) when a newer one waits behind it. */
const cutName = (v: StudioView, id: string, shown: CutState | undefined = v.cuts.working) => {
  const p = v.passes.find(x => x.id === id)
  return id === 'working' ? t('Working Cut') + versionAfter(shown) : id === 'approved' ? t('Approved Cut') : p ? passName(p) : id
}
const fileUrl = cutFileUrl

/** Empty Cuts must not leave the previously loaded movie behind the empty state. */
function unloadVideo(el: HTMLVideoElement) {
  if (!el.hasAttribute('src')) return
  el.pause()
  delete el.dataset.src
  el.removeAttribute('src')
  el.load()
}

export function Cut({
  v,
  to,
  detail,
  onDetail,
  focus,
  onStage,
  onShown
}: {
  v: StudioView
  to: string | undefined
  detail: boolean
  onDetail: (on: boolean) => void
  focus: CutFocus | null
  onStage: (scene: string, t: number) => void
  onShown?: (c: CutState | undefined) => void
}) {
  const [pick, setPick] = useState('working')
  const choose = (next: string) => {
    focus?.review?.complete()
    setPick(next)
    setRng(null)
  }
  const [cmp, setCmp] = useState('')
  const [frame, setFrame] = useState(0)
  const [paused, setPaused] = useState(true)
  const [rng, setRng] = useState<Range>(null)
  const [composing, setComposing] = useState(false)
  const [kind, setKind] = useState<ChangeKind>('change')
  const [text, setText] = useState('')
  const [hint, setHint] = useState('')
  // where a saved copy went (or why it wasn't saved), shown in the hint line for a while
  const [savedNote, setSavedNote] = useState<{ text: string; cut: string; exportKey: string; failed?: boolean } | null>(null)
  // a save dialog is open: a second click doesn't stack another
  const [asking, setAsking] = useState(false)
  const [saveMenu, setSaveMenu] = useState(false)
  // a full-quality export: how far it is while it runs, then where it went (until the person closes it)
  const ex = v.exporting
  const exportBusy = !!ex && !ex.done && !ex.error
  const exportKey = ex ? `${ex.attempt ?? 0} ${ex.cut} ${ex.file ?? ''} ${ex.error ?? ''} ${ex.done ? 1 : 0}` : ''
  const exportingCut = ex?.cut === 'approved' ? t('Approved Cut') : t('Working Cut')
  // A click's message can replace an older outcome, never a result that completed after it began.
  const ownSaveNote = savedNote?.exportKey === exportKey ? savedNote : null
  const [exportSeen, setExportSeen] = useState('')
  useEffect(() => {
    if (!savedNote) return
    const id = setTimeout(() => setSavedNote(null), 10_000)
    return () => clearTimeout(id)
  }, [savedNote])
  const [busy, setBusy] = useState(false)
  // a stretch of the take behind a shot, offered from "Where shot N comes from"
  const [srcPick, setSrcPick] = useState<SourcePick | null>(null)
  const a = useRef<HTMLVideoElement>(null)
  const b = useRef<HTMLVideoElement>(null)
  const goTo = useRef<number | null>(null)

  // a cut is never compared with itself: picking the one being compared with drops the comparison
  useEffect(() => setCmp(x => (x === pick ? '' : x)), [pick])
  const other = cmp ? cutOf(v, cmp) : undefined
  // a Working Cut that changed while the person watches never swaps under them; it offers itself
  const { c, live, newer, show } = useShownCut(v, pick, !paused || frame > 0)
  // Approve cut in the header approves the Working Cut the person is watching, not a newer one waiting
  useReportShown(pick === 'working' ? c : undefined, onShown)
  const total = c?.frames || 1
  // a Cut's frames count at the rate it was assembled at
  const fps = c?.fps ?? STUDIO_FPS
  const fpsB = other?.fps ?? STUDIO_FPS
  const src = fileUrl(v, c)

  useEffect(() => {
    const el = a.current
    if (!el) return
    if (!src) {
      unloadVideo(el)
      b.current?.pause()
      setFrame(0)
      setPaused(true)
      return
    }
    const keep = goTo.current
    goTo.current = null
    const keepT = el.currentTime
    // StrictMode replays setup after cleanup. Reattach the listener without reloading the video.
    if (el.dataset.src !== src) {
      el.dataset.src = src
      el.src = src
    }
    const loaded = () => {
      if (el.dataset.src !== src || (el.currentSrc && el.currentSrc !== src)) return
      el.removeEventListener('loadedmetadata', loaded)
      el.currentTime = keep != null ? keep / fps + 0.001 : Math.min(keepT, el.duration || 0)
    }
    el.addEventListener('loadedmetadata', loaded)
    return () => el.removeEventListener('loadedmetadata', loaded)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src])

  const otherSrc = fileUrl(v, other)
  useEffect(() => {
    const el = b.current
    if (!el) return
    if (!otherSrc) unloadVideo(el)
    else if (el.dataset.src !== otherSrc) {
      el.dataset.src = otherSrc
      el.src = otherSrc
    }
  }, [otherSrc])

  const fr = () => clipFrame(a.current?.currentTime ?? 0, fps, total / fps)
  const seekTo = (f: number) => {
    if (!a.current || !src) return
    a.current.currentTime = Math.max(0, Math.min(total - 1, f)) / fps + 0.001
    setFrame(Math.max(0, Math.min(total - 1, f)))
  }

  // Like carry, pair the nth appearance of a shot with the nth in the
  // other Cut. Comparing against an earlier appearance would show the
  // wrong trim when the matching shot has been removed.
  const comparisonAt = (f: number) => {
    if (!src || !otherSrc || !other?.starts || !c) return null
    const p = itemAt(c, f)
    if (!p) return null
    let occurrence = 0
    for (let i = 0; i < p.i; i++) if (c.items[i].id === p.item.id) occurrence++
    for (let j = 0; j < other.items.length; j++) {
      const shot = other.items[j]
      if (shot.id !== p.item.id || occurrence-- > 0) continue
      // At an overlap the incoming shot owns the frame, just as in itemAt.
      const start = other.starts[j]
      const end = Math.min(start + shot.out - shot.in, other.starts[j + 1] ?? Infinity, other.frames ?? Infinity)
      return end > start ? { start, end, offset: Math.round((p.offset / fps) * fpsB) } : null
    }
    return null
  }
  const unmatched = other && !comparisonAt(frame)
  const syncB = (hard: boolean) => {
    const vb = b.current
    if (!vb) return
    const match = comparisonAt(fr())
    if (!match) return vb.pause()
    const { start, end, offset } = match
    // Hold B's last matching frame until A reaches the next shot.
    const hold = start + offset >= end - 1
    const want = (hold ? end - 1 : start + offset) / fpsB + 0.001
    const pause = hold || !a.current || a.current.paused
    if (hard || pause !== vb.paused || Math.abs(vb.currentTime - want) > (hold ? 0.001 : 0.08)) vb.currentTime = want
    if (pause !== vb.paused) (pause ? vb.pause() : void vb.play().catch(() => {}))
  }

  useEffect(() => {
    if (!focus) return
    // A jump changes the target. Never offer an action on the new range
    // that would still send a change against a previously picked source.
    setSrcPick(null)
    setComposing(false)
    setRng(null)
  }, [focus])

  useReviewSeek(a, focus?.cut === pick ? focus.review : undefined, c?.key, src, total, fps, (a, b, track) => {
    setFrame(a)
    setRng(b > a ? { a, b, track } : null)
  })

  useEffect(() => {
    if (!focus) return
    if (focus.review) {
      goTo.current = null
      setPick(focus.cut)
      setCmp('')
      return
    }
    // a cut that has to load first lands on the frame too, not where the last one was; a cut that's gone (a pass
    // trimmed since) arms nothing, so the next cut that loads keeps the person's place
    const target = cutOf(v, focus.cut)
    goTo.current = target?.file && target.frames ? Math.max(0, Math.min(target.frames - 1, focus.frames[0])) : null
    setPick(focus.cut)
    const pair = focus.compare ? setTimeout(() => setCmp(focus.compare!), 0) : undefined
    const timer = setTimeout(() => {
      a.current?.pause()
      // clamp to the cut being jumped to: this render's total is the one shown before
      const n = cutOf(v, focus.cut)?.frames ?? total
      const f = Math.max(0, Math.min(n - 1, focus.frames[0]))
      if (a.current) a.current.currentTime = f / (cutOf(v, focus.cut)?.fps ?? fps) + 0.001
      // the cut was already loaded: nothing is left to land on later
      if (a.current?.dataset.src === fileUrl(v, cutOf(v, focus.cut))) goTo.current = null
      setFrame(f)
      setRng(focus.frames[1] > focus.frames[0] ? { a: focus.frames[0], b: focus.frames[1], track: focus.track } : null)
    }, 50)
    return () => (clearTimeout(timer), clearTimeout(pair))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus])

  const here = c ? itemAt(c, frame) : null
  const item = here?.item
  const sceneOk = useApproval(v, item ? sceneApproval(v, item) : null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/INPUT|SELECT|TEXTAREA/.test((e.target as HTMLElement).tagName)) return
      // a sheet over the Studio (Agents, Activity) has the keys: its Escape never drops the Cut's selection or note
      if (document.querySelector('.sheet-back')) return
      const el = a.current
      if (!el || !src) return
      if (e.key === ' ') {
        e.preventDefault()
        if (el.paused) void el.play()
        else el.pause()
      }
      if (e.key === 'ArrowLeft') (el.pause(), seekTo(fr() - (e.shiftKey ? Math.round(fps) : 1)))
      if (e.key === 'ArrowRight') (el.pause(), seekTo(fr() + (e.shiftKey ? Math.round(fps) : 1)))
      if (e.key === 'n') (el.pause(), setRng(null), setSrcPick(null), setComposing(true))
      if (e.key === 'i' || e.key === 'o') {
        const f = fr()
        const track = rng?.track ?? 'picture'
        setRng(e.key === 'i' ? { a: f, b: Math.max(f, rng?.b ?? f), track } : { a: Math.min(f, rng?.a ?? f), b: f, track })
      }
      if (e.key === 'Escape') (setComposing(false), setRng(null), setSrcPick(null))
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  })

  // an open Save video menu takes Escape for itself, before any box or the Cut's keys see it: the selection stays
  useEffect(() => {
    if (!saveMenu) return
    const onKey = (e: KeyboardEvent) => {
      // a sheet opened over it (Agents, Activity) is the top layer: its Escape is the sheet's
      if (e.key !== 'Escape' || document.querySelector('.sheet-back')) return
      e.stopPropagation()
      e.preventDefault()
      setSaveMenu(false)
    }
    addEventListener('keydown', onKey, true)
    return () => removeEventListener('keydown', onKey, true)
  }, [saveMenu])

  // Editing or moving away supersedes the submitted draft, even if the person
  // returns to the same frame and words before its reply arrives.
  const adding = useRef<{ frame: number | null; stale: boolean } | null>(null)
  useLayoutEffect(() => {
    if (adding.current) adding.current.stale = true
  }, [v.id, pick, c?.key, c?.file, rng, srcPick, composing, kind, text, to])
  useLayoutEffect(() => {
    // A delayed timeupdate can catch up to the frame already submitted.
    const sent = adding.current
    if (sent && sent.frame !== null && frame !== sent.frame) sent.stale = true
  }, [frame])

  const add = async (now: boolean, as: ChangeKind = kind) => {
    // Enter can follow Add before React disables the button.
    if (adding.current) return
    if (as === 'change' && !text.trim()) return setHint(t('Write what should change'))
    if (now && !to) return setHint(t('No agent to send it to yet'))
    const words = as === kind ? text : ''
    const at = fr()
    const sent = { frame: rng || srcPick ? null : at, stale: false }
    adding.current = sent
    setBusy(true)
    const r: { error?: string } = await (srcPick
      ? host().act(v.id, { op: 'change', where: 'source', source: srcPick.file, seconds: [srcPick.a, srcPick.b], scene: srcPick.scene, kind: as, text: words, now, to })
      : host().act(v.id, { op: 'change', where: 'cut', cut: pick, cutKey: c?.key, frame: at, range: rng ? [rng.a, rng.b] : null, track: rng?.track ?? 'picture', kind: as, text: words, now, to })
    ).catch(reason => ({ error: reason instanceof Error && reason.message ? reason.message : t('Couldn’t save that change. Try again.') })).finally(() => {
      adding.current = null
      setBusy(false)
    })
    // The playhead can move before the next timeupdate reaches React.
    // A note that wasn't sent says so, wherever the person is by now.
    if (r.error) return setHint(r.error)
    if (sent.stale || (sent.frame !== null && fr() !== sent.frame)) return
    setText('')
    setHint('')
    setComposing(false)
    setRng(null)
    setSrcPick(null)
  }
  const compose = (k: ChangeKind, words = '') => {
    a.current?.pause()
    setKind(k)
    setText(words)
    setHint('')
    setComposing(true)
  }

  const cuts: [string, string][] = [
    ['working', t('Working Cut')],
    ['approved', t('Approved Cut')],
    ...v.passes.map(p => [p.id, passName(p)] as [string, string])
  ]
  const pa = c && rng ? itemAt(c, rng.a) : here
  const pb = c && rng ? itemAt(c, rng.b) : null
  const what = srcPick
    ? `${srcPick.name} · ${srcPick.a.toFixed(2)}–${srcPick.b.toFixed(2)} s · ${t('for shot {n}', { n: (c?.items.findIndex(x => x.id === srcPick.scene) ?? -1) + 1 })}`
    : !c
    ? ''
    : rng
      ? `${rng.track === 'music' ? t('Music') + ' ' : ''}${(rng.a / fps).toFixed(2)}–${((rng.b + 1) / fps).toFixed(2)} s · ${pa?.item.id ?? ''}${pb && pb.item.id !== pa?.item.id ? ' → ' + pb.item.id : ''}`
      : `${cutName(v, pick, c)} · ${pa?.item.id ?? ''} v${pa?.item.version ?? ''} · ${t('frame {f}', { f: (pa?.item.in ?? 0) + (pa?.offset ?? 0) })}`
  const shots = v.cuts.working?.items ?? []
  const approvedN = shots.filter(x => v.scenes[x.id]?.approved).length
  const info =
    pick === 'working'
      ? `${t('Working shows the newest playable version of every shot, approved or not.')} ${
          v.rendering ? t('Rendering {scene} {pct}%', { scene: v.rendering.id, pct: Math.round(v.rendering.progress * 100) }) : v.queue.length ? t('{n} waiting to render', { n: v.queue.length }) : t('Up to date with the Stage')
        }`
      : pick === 'approved'
        ? t('Approved plays only the versions you approved: {n} of {m} shots.', { n: approvedN, m: shots.length })
        : t('Saved {when} · never changes', { when: new Date(c?.at ?? 0).toLocaleString() })
  const isPass = pick !== 'working' && pick !== 'approved'
  // the selection, in words, for the bar that offers what to do with it
  const selWords = (() => {
    if (!c || !rng || composing) return ''
    const secsSel = ((rng.b - rng.a + 1) / fps).toFixed(1)
    if (rng.track === 'music') return t('{s} s of the song selected', { s: secsSel })
    if (rng.track === 'sound') return t('{s} s of the sound selected', { s: secsSel })
    const i = itemAt(c, rng.a)?.i ?? 0
    const j = itemAt(c, rng.b)?.i ?? i
    return i === j ? t('{s} s selected in shot {n}', { s: secsSel, n: i + 1 }) : t('{s} s selected in shots {a} to {b}', { s: secsSel, a: i + 1, b: j + 1 })
  })()

  return (
    <section className="studio-view">
      <div className="bar cut-bar">
        <div className="seg cut-tabs" role="tablist" aria-label={t('Which Cut')}>
          <button role="tab" aria-selected={pick === 'working'} className={pick === 'working' ? 'on' : ''} onClick={() => choose('working')}>
            {t('Working')}
          </button>
          <button role="tab" aria-selected={pick === 'approved'} className={pick === 'approved' ? 'on' : ''} onClick={() => choose('approved')}>
            {t('Approved')}
            {shots.length ? <span className="n">{`${approvedN}/${shots.length}`}</span> : null}
          </button>
          <button
            role="tab"
            aria-selected={isPass}
            className={isPass ? 'on' : ''}
            disabled={!v.passes.length}
            title={v.passes.length ? undefined : t('Save a pass to keep the Working Cut exactly as it is now')}
            onClick={() => choose(v.passes[v.passes.length - 1].id)}
          >
            {t('Passes')}
            {v.passes.length ? <span className="n">{v.passes.length}</span> : null}
          </button>
        </div>
        {isPass ? (
          <select value={pick} aria-label={t('Which pass')} onChange={e => choose(e.target.value)}>
            {v.passes.map(p => (
              <option key={p.id} value={p.id}>
                {passName(p)}
              </option>
            ))}
          </select>
        ) : null}
        <span className="dim cut-info" title={info}>
          {info}
        </span>
        <span className="grow" />
        <span className="legend" aria-hidden="true">
          <span>
            <i className="dot gold" />
            {t('Approved')}
          </span>
          <span>
            <i className="dot aura" />
            {t('Agent working')}
          </span>
          <span>
            <Ic n="lock" s={11} />
            {t('Kept')}
          </span>
        </span>
        <label className="cmp">
          <Ic n="compare" s={14} />
          <select value={cmp} aria-label={t('Compare with')} title={t('Compare with')} onChange={e => setCmp(e.target.value)}>
            <option value="">{t('Compare with…')}</option>
            {cuts
              .filter(([id]) => id !== pick)
              .map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
        {/* a film on the Hermes host takes what the phone does; passes are kept where the film is */}
        {v.home ? null : (
          <button
            title={t('Keep the Working Cut exactly as it is now')}
            disabled={!v.cuts.working?.items.length}
            onClick={() => void host().act(v.id, { op: 'save-pass', name: t('Pass {n}', { n: v.passes.length + 1 }) })}
          >
            {t('Save pass')}
          </button>
        )}
        {/* one button for both ways out, so the bar still fits a narrow window with the side panel open */}
        <div className="menu-anchor">
          <button
            title={t('Save this Cut as a video file on your computer')}
            aria-haspopup="menu"
            aria-expanded={saveMenu}
            disabled={!c?.file || asking}
            onClick={() => setSaveMenu(!saveMenu)}
          >
            {t('Save video')}
            <Ic n="chev" s={12} />
          </button>
          {saveMenu ? (
            <>
              <div className="menu-back" onMouseDown={() => setSaveMenu(false)} />
              <div className="menu" role="menu" style={{ right: 0, top: 34 }}>
                <button
                  role="menuitem"
                  title={t('Save this Cut as a video file on your computer, as Studio plays it (preview size)')}
                  onClick={async () => {
                    setSaveMenu(false)
                    if (!c?.file || asking) return
                    const name = cuts.find(([id]) => id === pick)?.[1] ?? t('Working Cut')
                    setAsking(true)
                    const r = await host()
                      .act(v.id, { op: 'save-cut', file: c.file, name })
                      .finally(() => setAsking(false))
                    const saved = (r.ok as { saved?: string } | null)?.saved
                    if (r.error) setSavedNote({ text: r.error, cut: name, exportKey, failed: true })
                    else if (saved) setSavedNote({ text: t('Saved {file}', { file: saved }), cut: name, exportKey })
                  }}
                >
                  {t('Save a copy…')}
                </button>
                {pick === 'working' || pick === 'approved' ? (
                  <button
                    role="menuitem"
                    title={t('Make this Cut again at the film’s full size from the original clips, and save it as a video file')}
                    disabled={exportBusy || !c?.key}
                    onClick={async () => {
                      setSaveMenu(false)
                      if (asking || !c?.key) return
                      setAsking(true)
                      const r = await host()
                        .act(v.id, { op: 'export-cut', cut: pick as 'working' | 'approved', key: c.key })
                        .finally(() => setAsking(false))
                      if (r.error) setSavedNote({ text: r.error, cut: cutName(v, pick, c), exportKey, failed: true })
                    }}
                  >
                    {t('Export full quality…')}
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
        </div>
        <div className="seg minor" role="group" aria-label={t('How much to show')}>
          <button className={detail ? '' : 'on'} title={t('The film')} onClick={() => onDetail(false)}>
            {t('Overview')}
          </button>
          <button className={detail ? 'on' : ''} title={t('The film with its sources: what it uses and what it leaves out')} onClick={() => onDetail(true)}>
            {t('Detail')}
          </button>
        </div>
      </div>
      <div className="cut-wrap">
        <div className="player">
          <video
            ref={a}
            playsInline
            onTimeUpdate={() => src && (setFrame(fr()), syncB(false))}
            onPlay={() => src && (setPaused(false), syncB(true))}
            onPause={() => (setPaused(true), syncB(true))}
            onSeeked={() => src && (setFrame(fr()), syncB(true))}
          />
          <span className="lbl">
            {cutName(v, pick, c)}
            {c?.frames ? ` · ${(c.frames / fps).toFixed(2)} s` : ''}
          </span>
        </div>
        {other ? (
          <div className="player">
            <video ref={b} playsInline muted onLoadedMetadata={() => syncB(true)} style={unmatched ? { visibility: 'hidden' } : undefined} />
            {unmatched ? <span className="cut-empty" role="status">{t('No matching shot')}</span> : null}
            <span className="lbl">
              {cutName(v, cmp)}
              {other.frames ? ` · ${(other.frames / fpsB).toFixed(2)} s` : ''}
            </span>
          </div>
        ) : (
          <Origin
            v={v}
            c={c}
            at={here?.i ?? null}
            onSeek={f => (a.current?.pause(), seekTo(f))}
            onUse={p => (focus?.review?.complete(), setRng(null), setSrcPick(p), compose('change', t('Use this in shot {n}', { n: (c?.items.findIndex(x => x.id === p.scene) ?? -1) + 1 })))}
            onSource={() => onDetail(true)}
          />
        )}
        {newer ? (
          <button className="newer" onClick={() => ((goTo.current = carry(c, live, fr())), show())}>
            {t('Newer Working Cut ready · Load')}
          </button>
        ) : null}
        {!src ? <div className="cut-empty">{pick === 'approved' ? t('Nothing approved yet. Approve a scene version in the Working Cut.') : v.problem ? v.problem : t('Rendering the first versions…')}</div> : null}
      </div>
      {other && c ? <Differences v={v} a={c} b={other} aName={cutName(v, pick, c)} bName={cutName(v, cmp)} older={isOlder(v, pick, cmp)} onSeek={f => (a.current?.pause(), seekTo(f))} /> : null}
      <Timeline
        v={v}
        c={c}
        liveKey={live?.key}
        pick={pick}
        other={other}
        frame={frame}
        playing={!paused}
        rng={rng}
        join={null}
        music="lane"
        onSeek={f => (a.current?.pause(), seekTo(f))}
        onRange={(r, done) => {
          a.current?.pause()
          setSrcPick(null)
          setRng(r)
          if (done && r) seekTo(r.a)
        }}
        over={
          selWords ? (
            <SelectionBar words={selWords} onClear={() => setRng(null)}>
              <button className="gold" onClick={() => compose('change')}>
                {t('Change…')}
              </button>
              <button onClick={() => void add(false, 'keep')}>{t('Keep')}</button>
              {rng?.track === 'picture' ? <button onClick={() => compose('change', t('Show me other takes for this'))}>{t('Other takes')}</button> : null}
            </SelectionBar>
          ) : null
        }
      />
      <div className="bar three">
        <div className="bar-l">
          <Timecode frame={frame} fps={fps} of={total} />
          {here ? <span className="dim tn">{`${here.item.id} v${here.item.version} · ${t('frame {f}', { f: here.item.in + here.offset })}`}</span> : null}
        </div>
        <div className="transport">
          <button className="round ghost" title={t('Previous frame')} aria-label={t('Previous frame')} disabled={!src} onClick={() => (a.current?.pause(), seekTo(fr() - 1))}>
            <Ic n="back" s={15} />
          </button>
          <button className="round play" title={paused ? t('Play') : t('Pause')} aria-label={paused ? t('Play') : t('Pause')} disabled={!src} onClick={() => (a.current?.paused ? void a.current.play() : a.current?.pause())}>
            <Ic n={paused ? 'play' : 'pause'} s={17} />
          </button>
          <button className="round ghost" title={t('Next frame')} aria-label={t('Next frame')} disabled={!src} onClick={() => (a.current?.pause(), seekTo(fr() + 1))}>
            <Ic n="fwd" s={15} />
          </button>
        </div>
        <div className="bar-r">
        <button disabled={!item} onClick={() => item && here && onStage(item.id, (item.in + here.offset) / fps)}>
          {t('Open on Stage')}
        </button>
        {v.home ? null : (
          <ApproveButton a={sceneOk} disabled={!item} label={t('Approve this version')} done={item ? t('v{v} approved', { v: item.version }) : undefined} />
        )}
        <button title="n" disabled={!c?.file} onClick={() => (setRng(null), setSrcPick(null), compose('change'))}>
          {t('Note this frame')}
        </button>
        </div>
      </div>
      <ApprovalNote a={sceneOk} />
      {ex && exportBusy ? (
        <div className="hint export-note dim" role="status">
          {ex.stopping ? (
            // the step under way finishes first (a shot's conform, the final assemble), so say Stop was heard
            t('Stopping the export…')
          ) : (
            <>
              {t('Exporting the {cut} at full quality… {n}%', { cut: exportingCut, n: Math.round(ex.progress * 100) })}
              <button className="ghost" onClick={() => void host().act(v.id, { op: 'export-stop' })}>
                {t('Stop')}
              </button>
            </>
          )}
        </div>
      ) : ownSaveNote ? (
        // this click's own word (a refusal before the Save dialog, a saved copy) comes before an earlier outcome
        <div className={'hint saved-note' + (ownSaveNote.failed ? ' stale' : ' dim')} role="status">
          {ownSaveNote.cut} · {ownSaveNote.text}
        </div>
      ) : ex && exportSeen !== exportKey && ex.error !== EXPORT_STOPPED ? (
        <div className={'hint export-note' + (ex.error ? ' stale' : ' dim')} role="status">
          {exportingCut} · {ex.error
            ? t('The export didn’t finish: {why}', { why: ex.error })
            : ex.fromPreview?.length
              ? t('Exported to {file}. {shots} came from the preview: their files changed since this Cut was made.', { file: ex.file ?? '', shots: ex.fromPreview.join(', ') })
              : t('Exported to {file}', { file: ex.file ?? '' })}
          <button className="ghost" onClick={() => setExportSeen(exportKey)}>
            {t('Close')}
          </button>
        </div>
      ) : (
        <div className="dim hint">{t('Shift-drag on the picture, or press I and O, to select a range. Drag on the music, or press a sound, to select it.')}</div>
      )}
      {composing && c?.file ? (
        <Compose
          kind={kind}
          onKind={setKind}
          what={hint || what}
          text={text}
          onText={setText}
          onAdd={now => void add(now)}
          onCancel={() => (setComposing(false), setRng(null), setSrcPick(null))}
          placeholder={t('What should change here? Enter adds it to your changes')}
          busy={busy}
        >
          {rng ? (
            <button onClick={() => (setKind('change'), setText(rng.track === 'music' ? t('Take this part of the song out') : rng.track === 'sound' ? t('Take this sound out') : t('Take this out')))}>{t('Remove this')}</button>
          ) : null}
        </Compose>
      ) : null}
      {detail ? <Sources v={v} scene={item?.id ?? null} to={to} /> : null}
      {c?.missing.length ? <div className="missing">{t('Not in this Cut yet: {scenes}', { scenes: c.missing.join(', ') })}</div> : null}
    </section>
  )
}

/** What a selection on the timeline can become: a change in words, a pin, or a request for other takes. */
function SelectionBar({ words, onClear, children }: { words: string; onClear: () => void; children: ReactNode }) {
  return (
    <div className="sel-bar" role="toolbar" aria-label={words}>
      <b>{words}</b>
      {children}
      <button className="round ghost" title={t('Clear the selection')} aria-label={t('Clear the selection')} onClick={onClear}>
        <Ic n="x" s={12} />
      </button>
    </div>
  )
}

/**
 * What's different in the Cut shown from the one beside it: shots added or taken out, other versions, lengths. When
 * the one shown is the earlier (a batch's before, beside its after), it says what changed going to the later one.
 */
export function Differences({ v, a, b, aName, bName, older, onSeek }: { v: StudioView; a: CutState; b: CutState; aName: string; bName: string; older?: boolean; onSeek: (frame: number) => void }) {
  const diffs = cutDifferences(a, b)
  const fps = a.fps ?? STUDIO_FPS
  const shot = (id: string) => a.items.findIndex(x => x.id === id) + 1
  const words = (d: (typeof diffs)[number]) =>
    older
      ? d.kind === 'added'
        ? t('Shot {n} is taken out', { n: shot(d.scene) })
        : d.kind === 'removed'
          ? t('{scene} is new', { scene: d.scene })
          : d.kind === 'version'
            ? t('Shot {n}: v{a}, was v{b}', { n: shot(d.scene), a: d.version![1], b: d.version![0] })
            : d.kind === 'longer'
              ? t('Shot {n} is {s} s shorter', { n: shot(d.scene), s: d.seconds! })
              : t('Shot {n} held {s} s longer', { n: shot(d.scene), s: d.seconds! })
      : d.kind === 'added'
      ? t('Shot {n} is new here', { n: shot(d.scene) })
      : d.kind === 'removed'
        ? t('{scene} is taken out', { scene: d.scene })
        : d.kind === 'version'
          ? t('Shot {n}: v{a}, was v{b}', { n: shot(d.scene), a: d.version![0], b: d.version![1] })
          : d.kind === 'longer'
            ? t('Shot {n} held {s} s longer', { n: shot(d.scene), s: d.seconds! })
            : t('Shot {n} is {s} s shorter', { n: shot(d.scene), s: d.seconds! })
  const mmss = (f: number) => `${Math.floor(f / fps / 60)}:${String(Math.floor((f / fps) % 60)).padStart(2, '0')}`
  return (
    <div className="diffs">
      <b>{older ? t('What changed from {a} to {b}', { a: aName, b: bName }) : t('What’s different in {a} from {b}', { a: aName, b: bName })}</b>
      {diffs.length ? (
        diffs.slice(0, 40).map((d, k) => (
          <button key={k} className={`diff ${d.kind}`} title={v.scenes[d.scene] ? `${d.scene} v${v.scenes[d.scene].version}` : d.scene} onClick={() => onSeek(d.frame)}>
            <span className="tc">{mmss(d.frame)}</span>
            {words(d)}
          </button>
        ))
      ) : (
        <span className="dim">{t('Same shots, same versions, same lengths.')}</span>
      )}
      {diffs.length > 40 ? <span className="dim">{t('and {n} more', { n: diffs.length - 40 })}</span> : null}
    </div>
  )
}
