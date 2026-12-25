/**
 * The shelf, to review: everything agents made for the production (stills, clips, sounds), one card per slot,
 * newest version first. Opening one shows it large with its other versions beside it, where it's used in the film,
 * and what was said about it; the person approves it, asks for changes (marked on the picture, or at a moment of a
 * clip) or turns it down, and the agent that made it hears at once.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { MARK_TOOLS, MAX_MARKS, SEEN_ON_SHELF, clipFrame, isTechnicalRole, markBox, shelfState, studioFileUrl, studioStillUrl, type FrameMark, type MarkTool, type Need, type ShelfApproval, type ShelfItem, type StudioView, type Anchor } from '@shared/studio'
import { t } from '@shared/i18n'
import { host } from './api'
import { ApprovalNote, ApproveButton, canApprove, shelfApproval, useApproval } from './approvals'
import { Ic, type StudioIcon } from './icons'
import { markPng, marksPng, pinOf, Shape } from './Held'
import { Thread } from './Side'
import { NeedCard, PromptBox } from './prompts'
import { FrameBar, goToFrame, stepKey } from './FrameBar'

const PICTURE = /^(png|jpe?g|webp|gif)$/
const AUDIO = /^(mp3|wav|m4a|aac|ogg|flac)$/
const VIDEO = /^(mp4|mov|webm|m4v)$/

type Filter = 'all' | 'waiting' | 'approved' | 'declined'
/** A version to show: `t` the moment to park a clip on, `note` the note or change whose marks are drawn there. */
export type ShelfFocus = { seq: number; id: string; t?: number; note?: string }
/** Where "Go there" on a note or change made on the shelf goes: its version, at its moment, with its marks drawn. */
export function shelfJump(ch: Anchor & { id?: string }): Omit<ShelfFocus, 'seq'> | null {
  if (!ch.asset || ch.seenIn !== SEEN_ON_SHELF) return null
  const t0 = ch.t ?? ch.marks?.find(m => m.t !== undefined)?.t
  return { id: ch.asset.id, ...(t0 !== undefined ? { t: t0 } : {}), ...(ch.id ? { note: ch.id } : {}) }
}

/** What the person was writing on a version and hadn't sent, kept while they look at other versions and places. */
export type ShelfDraft = Draft
type Pending = { pending: true; restore?: (note: NoteDraft) => void }
type Draft = NoteDraft | Pending
type NoteDraft = { asking: 'changes' | 'decline' | null; text: string; marks: Drawn[]; seq: number; error?: string }
const toolIcon: Record<MarkTool, StudioIcon> = { point: 'pin', circle: 'circle', draw: 'pen', region: 'region' }
const toolWord = (k: MarkTool) => (k === 'point' ? t('Point') : k === 'circle' ? t('Circle') : k === 'draw' ? t('Draw') : t('Region'))

export function stateWord(e: ShelfItem): string {
  const s = shelfState(e)
  if (e.mine && s === 'approved') return t('Yours')
  return s === 'approved' ? t('Approved') : s === 'declined' ? t('Turned down') : s === 'said' ? t('Approved in chat') : t('Waiting for you')
}

/** The shot numbers in the Working Cut that use a slot, as the plan names it (a shelf clip's slot, or its file). */
function shotsUsing(v: StudioView, all: ShelfItem[]): { n: number; scene: string }[] {
  // the plan names a shelf clip by its file, relative with forward slashes; the shelf's are absolute, Windows' with backslashes
  const slash = (f: string) => '/' + f.replace(/\\/g, '/').replace(/^\/+/, '')
  const files = all.map(e => slash(e.file))
  const scenes = v.plan.scenes.filter(s => s.file && files.some(f => f.endsWith(slash(s.file!))))
  const items = v.cuts.working?.items ?? []
  return scenes.map(s => ({ n: items.findIndex(x => x.id === s.id) + 1, scene: s.id })).filter(x => x.n > 0)
}

export function Shelf({ v, focus, drafts, onStage }: { v: StudioView; focus: ShelfFocus | null; drafts: { current: Map<string, ShelfDraft> }; onStage: (scene: string) => void }) {
  // one card per slot, its newest version first; slots newest first
  const slots = useMemo(() => {
    const by = new Map<string, ShelfItem[]>()
    for (const e of v.shelf) by.set(e.slot, [...(by.get(e.slot) ?? []), e])
    return [...by.values()].map(all => all.sort((a, b) => b.version - a.version)).sort((a, b) => b[0].created - a[0].created)
  }, [v.shelf])
  // a draft for a version no longer on the shelf has nowhere to come back to
  useEffect(() => {
    for (const id of [...drafts.current.keys()]) if (!v.shelf.some(e => e.id === id)) drafts.current.delete(id)
  }, [v.shelf, drafts])
  const [filter, setFilter] = useState<Filter>('all')
  const [pick, setPick] = useState<ShelfApproval | 'missing' | null>(null)
  const [error, setError] = useState('')
  // the version shown and where: from the Room (focus), or a mark of a note on another version of this slot
  const [look, setLook] = useState<ShelfFocus | null>(null)
  useEffect(() => {
    if (!focus) return
    const matches = v.shelf.filter(e => e.id === focus.id)
    setPick(matches.length === 1 ? matches[0] : 'missing')
    setFilter('all')
    setLook(matches.length === 1 ? focus : null)
  }, [focus])
  const lead = (all: ShelfItem[]) => all.find(e => e.approved) ?? all[0]
  // technical inputs (sources, overlays, sounds) aren't review requests: they stay under All, not Waiting
  const needsReview = (all: ShelfItem[]) => ['new', 'said'].includes(shelfState(lead(all))) && !isTechnicalRole(lead(all).role)
  const shown = slots.filter(all => {
    const s = shelfState(lead(all))
    return filter === 'all' || (filter === 'waiting' ? needsReview(all) : filter === 'approved' ? s === 'approved' : s === 'declined')
  })
  // A refresh can take the picked slot out of this filter. Don't leave its actions
  // behind or put another version under the pointer until the person picks again.
  const current = pick === 'missing' ? undefined : pick
    ? shown.find(all => all[0].slot === pick.slot)?.find(e => e.id === pick.id && e.version === pick.version)
    : shown[0] && lead(shown[0])
  const said = shown.map(lead).filter(e => shelfState(e) === 'said' && e.bytes > 0 && studioFileUrl(v, e.file)
    && (current?.slot !== e.slot || current.id === e.id))
  const targets = said.map(({ id, slot, version }) => ({ id, slot, version })).sort((a, b) => a.slot.localeCompare(b.slot))
  // the version first shown counts as picked, so a clip playing there stays put when an agent puts something newer up
  useEffect(() => {
    // A Room jump may already have picked a version in the same commit.
    if (current && !pick) setPick(previous => previous ?? current)
  }, [current, pick])
  const counts = {
    all: slots.length,
    waiting: slots.filter(needsReview).length,
    approved: slots.filter(all => shelfState(lead(all)) === 'approved').length,
    declined: slots.filter(all => shelfState(lead(all)) === 'declined').length
  }

  const needs = (v.needs ?? []).filter(n => !n.filled && !n.dropped)
  const head = (
    <div className="shelf-head">
      <button onClick={() => void host().act(v.id, { op: 'add-own' }).then(r => r.error ? setError(r.error) : setError(((r.ok as { failed?: string[] } | null)?.failed ?? []).join('\n')))}>
        <Ic n="plus" s={14} />
        {t('Add your own…')}
      </button>
      {/* the Inbox folder is on the film's own machine */}
      {v.home ? null : (
        <button className="ghost" title={t('Files you put in this folder go on the shelf as yours')} onClick={() => void host().act(v.id, { op: 'inbox' })}>
          {t('Inbox folder')}
        </button>
      )}
      <span className="dim small grow">{t('Or drop or paste them anywhere in Studio.')}</span>
      {error ? <span className="stale small">{error}</span> : null}
    </div>
  )
  if (!v.shelf.length)
    return (
      <section className="studio-view shelf-view">
        {head}
        {needs.length ? <NeedList v={v} needs={needs} /> : null}
        <div className="dim empty shelf-empty">{t('Nothing on the shelf yet. Stills, clips and sounds an agent makes for this production show here for you to review, with what you add yourself.')}</div>
      </section>
    )

  return (
    <section className="studio-view shelf-view">
      {said.length && !v.home && pick !== 'missing' ? (
        <ConfirmSaid key={JSON.stringify([v.id, targets])} production={v.id} targets={targets} who={[...new Set(said.map(e => e.by))].join(', ')} />
      ) : null}
      {head}
      {needs.length ? <NeedList v={v} needs={needs} /> : null}
      <div className="shelf-body">
        <div className="shelf-list">
          <div className="seg shelf-filter" role="tablist" aria-label={t('Which to show')}>
            {(['all', 'waiting', 'approved', 'declined'] as const).map(k => (
              <button key={k} role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => (setFilter(k), setPick(null))}>
                {k === 'all' ? t('All') : k === 'waiting' ? t('Waiting') : k === 'approved' ? t('Approved') : t('Turned down')}
                {counts[k] ? <span className="n">{counts[k]}</span> : null}
              </button>
            ))}
          </div>
          <div className="shelf-cards">
            {shown.map(all => {
              const e = lead(all)
              const on = current?.slot === e.slot
              return (
                <button key={e.slot} className={'shelf-card' + (on ? ' on' : '')} aria-pressed={on} onClick={() => setPick(e)}>
                  <Thumb v={v} e={e} />
                  <span className="grow">
                    <b>{e.title}</b>
                    <span className="dim small">{[e.mine ? t('By you') : e.by, all.length > 1 ? t('{n} versions', { n: all.length }) : `v${e.version}`].join(' · ')}</span>
                    <span className={`chip st-${shelfState(e)}`}>{stateWord(e)}</span>
                  </span>
                </button>
              )
            })}
            {shown.length ? null : <div className="dim empty">{t('Nothing here.')}</div>}
          </div>
        </div>
        {current ? <Review
            key={JSON.stringify([v.id, current.slot, current.version, current.id])}
            v={v}
            e={current}
            all={slots.find(s => s[0].slot === current.slot) ?? [current]}
            start={look?.id === current.id ? look : null}
            getDraft={() => drafts.current.get(current.id)}
            onDraft={d => void (d ? drafts.current.set(current.id, d) : drafts.current.delete(current.id))}
            onPick={setPick}
            onLook={f => {
              const item = v.shelf.find(e => e.slot === current.slot && e.id === f.id)
              if (item) (setPick(item), setLook(f))
            }}
            onStage={onStage}
          /> : null}
      </div>
    </section>
  )
}

// Keep a delayed receipt with the button for the exact set that was clicked.
function ConfirmSaid({ production, targets, who }: { production: string; targets: ShelfApproval[]; who: string }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState('')
  const confirm = async () => {
    if (busy) return
    setBusy(true)
    setFailed('')
    const r = await host().act(production, { op: 'confirm-said', targets }).catch(() => ({ ok: null, error: t('Studio didn’t answer. Try again.') }))
    setBusy(false)
    // all of them or none: one that changed since it was shown here keeps the rest from being confirmed unseen
    setFailed(r.ok === targets.length ? '' : t('Not approved: {why}', { why: r.error || t('It changed since it was shown here. Look at it again, then approve it.') }))
  }
  return (
    <div className="said-banner" role="status">
      <span className="grow">{t('{who} says you approved {n} of these in chat.', { who, n: targets.length })}</span>
      {failed ? <span className="stale" role="alert">{failed}</span> : null}
      <button className="on" disabled={busy} onClick={() => void confirm()}>
        {t('Confirm all {n}', { n: targets.length })}
      </button>
    </div>
  )
}

/** What agents asked the person to make elsewhere: the prompt to copy, and a place to drop what they made. */
function NeedList({ v, needs }: { v: StudioView; needs: Need[] }) {
  return (
    <div className="needs" role="list" aria-label={t('Needed')}>
      {needs.map(n => (
        <NeedCard key={n.id} v={v} n={n} />
      ))}
    </div>
  )
}

function Thumb({ v, e }: { v: StudioView; e: ShelfItem }) {
  const url = studioFileUrl(v, e.file) ?? ''
  if (PICTURE.test(e.kind)) return <img className="thumb" src={url} alt="" loading="lazy" />
  if (VIDEO.test(e.kind)) return <ClipStill v={v} e={e} className="thumb" />
  return (
    <span className="thumb icon">
      <Ic n={AUDIO.test(e.kind) ? 'wave' : 'shelf'} s={20} />
    </span>
  )
}

/**
 * A shelf clip's card picture: Studio's still of it, never a player of its own, so the clip the person plays isn't
 * left waiting behind every card's loading it. The film icon where there's no still (a film on the Hermes host, or a
 * clip Studio couldn't read).
 */
export function ClipStill({ v, e, className }: { v: StudioView; e: ShelfItem; className: string }) {
  const src = studioStillUrl(v, e.file)
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src)
    return (
      <span className={className + ' icon'}>
        <Ic n="film" s={20} />
      </span>
    )
  return <img className={className} src={src} alt="" loading="lazy" onError={() => setFailed(src)} />
}

/**
 * Use a shelf version in the film: as another take of a shot, after one, or as the music. It goes among Your changes
 * for an agent to make, like every other change; Studio doesn't cut it in itself.
 */
function UseIt({ v, e, audio }: { v: StudioView; e: ShelfItem; audio: boolean }) {
  const [open, setOpen] = useState(false)
  const [shot, setShot] = useState(1)
  const [as, setAs] = useState<'take' | 'after'>('take')
  const [said, setSaid] = useState('')
  const clear = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(clear.current), [])
  const shots = v.cuts.working?.items.length ?? v.plan.scenes.length
  const add = async (text: string) => {
    const r = await host().act(v.id, { op: 'change', where: 'shelf', asset: e.id, text })
    if (r.error) return setSaid(r.error)
    setOpen(false)
    setSaid(t('In Your changes, to send with the rest.'))
    clearTimeout(clear.current)
    clear.current = setTimeout(() => setSaid(''), 3000)
  }
  if (audio)
    return (
      <>
        {said ? <span className="dim small">{said}</span> : null}
        <button className="ghost" title={t('Add a change that uses this')} onClick={() => void add(t('Use this as the music instead'))}>
          {t('Use as the music')}
        </button>
      </>
    )
  return (
    <span className="use-it">
      {said ? <span className="dim small">{said}</span> : null}
      {open && shots ? (
        <>
          <select value={as} aria-label={t('How to use it')} onChange={x => setAs(x.target.value as 'take' | 'after')}>
            <option value="take">{t('as another take of')}</option>
            <option value="after">{t('after')}</option>
          </select>
          <select value={shot} aria-label={t('Which shot')} onChange={x => setShot(+x.target.value)}>
            {Array.from({ length: shots }, (_, i) => (
              <option key={i} value={i + 1}>
                {t('Shot {n}', { n: i + 1 })}
              </option>
            ))}
          </select>
          <button className="on" onClick={() => void add(as === 'take' ? t('Use this as another take of shot {n}', { n: shot }) : t('Put this in after shot {n}', { n: shot }))}>
            {t('Add to Your changes')}
          </button>
          <button className="ghost" onClick={() => setOpen(false)}>
            {t('Cancel')}
          </button>
        </>
      ) : (
        <button className="ghost" title={t('Add a change that uses this')} onClick={() => (shots ? setOpen(true) : void add(t('Use this')))}>
          {t('Use in the film…')}
        </button>
      )}
    </span>
  )
}

/** A mark drawn for a note on the shelf: its number, and on a clip the moment (and frame) it was drawn at. */
type Drawn = { n: number; mark: FrameMark; t?: number; f?: number }

/** One version large, the others beside it, and what the person does about it. */
function Review({
  v,
  e,
  all,
  start,
  getDraft,
  onDraft,
  onPick,
  onLook,
  onStage
}: {
  v: StudioView
  e: ShelfItem
  all: ShelfItem[]
  start: ShelfFocus | null
  getDraft: () => Draft | undefined
  onDraft: (d: Draft | null) => void
  onPick: (item: ShelfApproval) => void
  onLook: (f: ShelfFocus) => void
  onStage: (scene: string) => void
}) {
  const approval = useApproval(v, shelfApproval(v, e))
  const [compare, setCompare] = useState<string | null>(null)
  // a note not sent yet comes back as it was left when the person looks at another version and returns
  const entry = getDraft()
  const draft = entry && !('pending' in entry) ? entry : undefined
  const [asking, setAsking] = useState<'changes' | 'decline' | null>(draft?.asking ?? null)
  const [text, setText] = useState(draft?.text ?? '')
  // a note takes several marks, each on the moment of the clip it was drawn at, numbered in the order drawn
  const [marks, setMarks] = useState<Drawn[]>(draft?.marks ?? [])
  const markSeq = useRef(draft?.seq ?? 0)
  const [error, setError] = useState(draft?.error ?? '')
  useEffect(() => {
    if (asking || text || marks.length) {
      onDraft({ asking, text, marks, seq: markSeq.current, ...(error ? { error } : {}) })
      return
    }
    // Back on this version before the reply. Leave the editor empty unless the
    // send fails. Starting a new draft replaces the pending entry immediately.
    const saved = getDraft()
    if (saved && 'pending' in saved) {
      saved.restore = note => {
        markSeq.current = note.seq
        setAsking(note.asking)
        setText(note.text)
        setMarks(note.marks)
        setError(note.error ?? '')
      }
      return () => { delete saved.restore }
    }
    onDraft(null)
  }, [asking, text, marks, error])
  // a sent note's marks, drawn where they were made while the person looks back at them
  const [sent, setSent] = useState<Drawn[]>([])
  const [drawing, setDrawing] = useState<FrameMark | null>(null)
  const [tool, setTool] = useState<MarkTool>('circle')
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [at, setAt] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const vid = useRef<HTMLVideoElement>(null)
  const vid2 = useRef<HTMLVideoElement>(null)
  const url = studioFileUrl(v, e.file) ?? ''
  const other = compare && compare !== e.id ? all.find(x => x.id === compare) : undefined
  const used = shotsUsing(v, all)
  const maker = v.agents.find(a => a.id === e.agent) ?? v.agents.find(a => a.name === e.by)
  const notes = v.notes.filter(n => n.asset && all.some(x => x.id === n.asset!.id))
  const picture = PICTURE.test(e.kind)
  const video = VIDEO.test(e.kind)
  const canMark = (picture || (video && at !== null)) && !!size && marks.length < MAX_MARKS
  const frameAt = (s: number) => (e.fps ? clipFrame(s, e.fps, vid.current?.duration) : undefined)
  const atFrame = at !== null ? frameAt(at) : undefined
  // each mark's frame from its time and the clip's rate as known now, so a mark drawn before the rate was probed gets one
  const framed: Drawn[] = marks.map(d => ({ ...d, f: d.t !== undefined ? frameAt(d.t) : undefined }))
  // the marks on the moment shown: every one on a picture, those of this frame on a clip
  const here = (d: Drawn) => picture || (at !== null && d.t !== undefined && (d.f !== undefined ? d.f === atFrame : Math.abs(d.t - at) < 0.001))
  const shown = framed.filter(here)
  const sentShown = asking ? [] : sent.map(d => ({ ...d, f: d.t !== undefined ? frameAt(d.t) : undefined })).filter(here)
  // while a note goes its marks stay as sent, so one that fails comes back exactly so
  const addMark = (m: FrameMark) => {
    if (busy || marks.length >= MAX_MARKS) return
    const t0 = video && at !== null ? at : undefined
    // numbers stay within 1–99 as the production keeps them: past 99, the lowest one free (at most 20 are taken)
    // (the count stays at 99 then, so every later one takes the lowest free too)
    const next = markSeq.current < 99 ? ++markSeq.current : null
    // the lowest free is read from the marks as they stand when this one is added, never from an older render
    setMarks(ms => [...ms, { n: next ?? [...Array(99).keys()].map(i => i + 1).find(i => !ms.some(x => x.n === i))!, mark: m, ...(t0 !== undefined ? { t: t0 } : {}) }])
  }
  const clearMarks = () => (setMarks([]), (markSeq.current = 0))
  // numbering goes on from the highest mark left, so removing the newest gives its number to the next one drawn
  const removeMark = (n: number) =>
    !busy &&
    setMarks(ms => {
      const left = ms.filter(x => x.n !== n)
      markSeq.current = Math.max(0, ...left.map(x => x.n))
      return left
    })
  // back to where a mark was drawn: its frame on a clip
  const showMark = (d: { t?: number; f?: number }) => {
    const el = vid.current
    if (!el || d.t === undefined) return
    if (e.fps && d.f !== undefined) goToFrame(el, d.f, e.fps)
    else (el.pause(), (el.currentTime = d.t))
  }
  // the marks of a note or change, one mark or several, as they were drawn
  const marksOf = (id: string | undefined): Drawn[] => {
    const a = id ? (v.notes.find(n => n.id === id) ?? v.changes.find(c => c.id === id)) : undefined
    if (!a) return []
    if (a.marks?.length) return a.marks.map(m => ({ n: m.n, mark: m.mark, ...(m.t !== undefined ? { t: m.t } : {}) }))
    return a.mark ? [{ n: 1, mark: a.mark, ...(a.t !== undefined ? { t: a.t } : {}) }] : []
  }
  // opened at a note (from the Room, a change, or a mark): its marks drawn, and a clip parked on the moment once it can seek
  useEffect(() => {
    if (!start) return
    setSent(marksOf(start.note))
    const el = vid.current
    if (start.t === undefined || !el) return
    const at0 = start.t
    const go = () => showMark({ t: at0, f: frameAt(at0) })
    if (el.readyState >= 1) return go()
    el.addEventListener('loadedmetadata', go, { once: true })
    return () => el.removeEventListener('loadedmetadata', go)
  }, [start?.seq])

  const point = (ev: { clientX: number; clientY: number }): [number, number] => {
    const r = box.current!.getBoundingClientRect()
    return [Math.round(((ev.clientX - r.left) / r.width) * size!.w), Math.round(((ev.clientY - r.top) / r.height) * size!.h)]
  }
  const send = async () => {
    if (busy) return
    if (asking === 'changes' && !text.trim()) return setError(t('Write what should change'))
    setBusy(true)
    // Only this send can settle its entry, even across a switch away and back.
    const kept = { asking, text, marks, seq: markSeq.current }
    const pending: Pending = { pending: true }
    onDraft(pending)
    const r: { error?: string } = await (
      asking === 'decline'
        ? host().act(v.id, { op: 'decline-asset', id: e.id, why: text })
        : host().act(v.id, {
            op: 'change',
            where: 'shelf',
            asset: e.id,
            kind: 'change',
            text,
            now: true,
            to: maker?.id,
            ...(marks.length > 1
              ? {
                  // each moment's marks drawn together and numbered, sent with the first mark of that moment
                  marks: marks.map((d, i) => {
                    // by frame where the clip's rate is known now, as the production groups them, even for marks drawn before it was
                    const moment = (x: Drawn) => (x.t === undefined ? 'still' : e.fps ? String(frameAt(x.t)) : x.t.toFixed(3))
                    const same = marks.filter(x => moment(x) === moment(d))
                    const first = marks.findIndex(x => moment(x) === moment(d)) === i
                    return { n: d.n, mark: d.mark, t: d.t, ...(first ? { overlay: marksPng(same.map(x => ({ m: x.mark, n: x.n }))) } : {}) }
                  })
                }
              : marks.length === 1
                ? { mark: marks[0].mark, overlay: markPng(marks[0].mark), ...(marks[0].t !== undefined ? { t: marks[0].t } : {}) }
                : video && at !== null
                  ? { t: at }
                  : {})
          })
      // A send that never got an answer is one that wasn't sent: the words come back and can go again.
    ).catch(reason => ({ error: reason instanceof Error && reason.message ? reason.message : t('Couldn’t save that change. Try again.') }))
    setBusy(false)
    // Another note was started meanwhile: it stays, and the one that wasn't sent still says so.
    if (getDraft() !== pending) return r.error ? setError(r.error) : undefined
    if (r.error) {
      const failed = { ...kept, error: r.error }
      onDraft(failed)
      pending.restore?.(failed)
      setError(r.error)
      return
    }
    onDraft(null)
    setAsking(null)
    setText('')
    clearMarks()
    setError('')
  }

  return (
    <div className="review">
      <div className="bar review-bar">
        <div className="title">
          <b>{e.title}</b>
          <span className="dim">{[`v${e.version}`, e.mine ? t('By you') : e.by, e.note].filter(Boolean).join(' · ')}</span>
        </div>
        <span className="grow" />
        {all.length > 1 ? (
          <label className="cmp">
            <Ic n="compare" s={14} />
            <select value={compare ?? ''} aria-label={t('Compare with')} onChange={x => setCompare(x.target.value || null)}>
              <option value="">{t('Compare with…')}</option>
              {all
                .filter(x => x.id !== e.id)
                .map(x => (
                  <option key={x.id} value={x.id}>
                    {`v${x.version} · ${stateWord(x)}`}
                  </option>
                ))}
            </select>
          </label>
        ) : null}
      </div>
      <div className={'review-media' + (other ? ' two' : '')}>
        <figure>
          {canMark && asking === 'changes' ? (
            <div className="tools" role="toolbar" aria-label={t('Mark the picture')}>
              {MARK_TOOLS.map(k => (
                <button key={k} className={tool === k ? 'on' : ''} aria-pressed={tool === k} onClick={() => setTool(k)}>
                  <Ic n={toolIcon[k]} s={14} />
                  {toolWord(k)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="media-box" ref={box}>
            {picture ? (
              <img src={url} alt={e.title} onLoad={x => setSize({ w: x.currentTarget.naturalWidth, h: x.currentTarget.naturalHeight })} />
            ) : video ? (
              <video
                ref={vid}
                src={url}
                controls
                onLoadedMetadata={x => setSize({ w: x.currentTarget.videoWidth, h: x.currentTarget.videoHeight })}
                onPause={x => setAt(x.currentTarget.currentTime)}
                // a seek while paused moves the moment; marks stay on the frames they were drawn on
                onSeeked={x => x.currentTarget.paused && setAt(x.currentTarget.currentTime)}
                onPlay={() => setAt(null)}
                onKeyDown={x => stepKey(x.key, x.currentTarget, e.fps) && x.preventDefault()}
              />
            ) : (
              <div className="audio-box">
                <Ic n="wave" s={28} />
                <audio src={url} controls />
              </div>
            )}
            {size && (shown.length || sentShown.length || drawing || (canMark && asking === 'changes')) ? (
              <div
                // only looking (a sent note's marks): the player's controls stay under the pointer
                className={`marks t-${tool}` + (video ? ' on-video' : '') + (asking === 'changes' ? '' : ' looking')}
                onPointerDown={x => {
                  if (!canMark || busy || asking !== 'changes' || x.button !== 0) return
                  const p = point(x)
                  if (tool === 'point') return addMark({ tool, pts: [p], w: size.w, h: size.h })
                  x.currentTarget.setPointerCapture(x.pointerId)
                  setDrawing({ tool, pts: [p, p], w: size.w, h: size.h })
                }}
                onPointerMove={x => {
                  if (!drawing) return
                  const p = point(x)
                  setDrawing(drawing.tool === 'draw' ? { ...drawing, pts: drawing.pts.length < 400 ? [...drawing.pts, p] : drawing.pts } : { ...drawing, pts: [drawing.pts[0], p] })
                }}
                onPointerUp={() => {
                  if (!drawing) return
                  const [, , w, h] = markBox(drawing)
                  setDrawing(null)
                  if (Math.max(w, h) > 4) addMark(drawing)
                }}
              >
                <svg viewBox={`0 0 ${size.w} ${size.h}`} preserveAspectRatio="none" aria-hidden="true">
                  {shown.map(d => (
                    <Shape key={d.n} m={d.mark} />
                  ))}
                  {marks.length > 1
                    ? shown.map(d => {
                        const [px, py] = pinOf(d.mark)
                        const r = Math.max(11, size.w / 90)
                        return (
                          <g key={'n' + d.n} className="mark-n">
                            <circle cx={px} cy={py} r={r} />
                            <text x={px} y={py} fontSize={r * 1.25} textAnchor="middle" dominantBaseline="central">
                              {d.n}
                            </text>
                          </g>
                        )
                      })
                    : null}
                  {/* a sent note's marks, looked back at: faint, numbered when there are several */}
                  {sentShown.map(d => (
                    <Shape key={'s' + d.n} m={d.mark} faint />
                  ))}
                  {sent.length > 1
                    ? sentShown.map(d => {
                        const [px, py] = pinOf(d.mark)
                        const r = Math.max(11, size.w / 90)
                        return (
                          <g key={'sn' + d.n} className="mark-n faint">
                            <circle cx={px} cy={py} r={r} />
                            <text x={px} y={py} fontSize={r * 1.25} textAnchor="middle" dominantBaseline="central">
                              {d.n}
                            </text>
                          </g>
                        )
                      })
                    : null}
                  {drawing ? <Shape m={drawing} /> : null}
                </svg>
              </div>
            ) : null}
          </div>
          {video ? <FrameBar video={vid} fps={e.fps} src={url} marks={framed.flatMap(d => (d.f !== undefined ? [{ n: d.n, f: d.f }] : []))} /> : null}
          <figcaption className={`chip st-${shelfState(e)}`}>{`v${e.version} · ${stateWord(e)}`}</figcaption>
        </figure>
        {other ? (
          <figure>
            <div className="media-box">
              {PICTURE.test(other.kind) ? (
                <img src={studioFileUrl(v, other.file) ?? ''} alt={other.title} />
              ) : VIDEO.test(other.kind) ? (
                <video ref={vid2} src={studioFileUrl(v, other.file) ?? ''} controls onKeyDown={x => stepKey(x.key, x.currentTarget, other.fps) && x.preventDefault()} />
              ) : (
                <audio src={studioFileUrl(v, other.file) ?? ''} controls />
              )}
            </div>
            {VIDEO.test(other.kind) ? <FrameBar video={vid2} fps={other.fps} src={studioFileUrl(v, other.file) ?? ''} /> : null}
            <figcaption className={`chip st-${shelfState(other)}`}>{`v${other.version} · ${stateWord(other)}`}</figcaption>
          </figure>
        ) : null}
      </div>
      {all.length > 1 ? (
        <div className="versions" role="group" aria-label={t('Versions')}>
          {all.map(x => (
            <button key={x.id} aria-pressed={x.id === e.id} className={'version' + (x.id === e.id ? ' on' : '')} onClick={() => onPick(x)} title={`v${x.version} · ${stateWord(x)}`}>
              <Thumb v={v} e={x} />
              <span className={`dot st-${shelfState(x)}`} />
              <span className="small">{`v${x.version}`}</span>
            </button>
          ))}
        </div>
      ) : null}
      {e.prompt ? <PromptBox prompt={e.prompt} tool={e.tool} label={e.mine ? t('Made from the prompt asked for') : undefined} /> : null}
      {used.length ? (
        <div className="used dim small">
          {t('Used in the film:')}
          {used.map(u => (
            <button key={u.scene} className="anchor" onClick={() => onStage(u.scene)}>
              <Ic n="film" s={11} />
              {t('Shot {n}', { n: u.n })}
            </button>
          ))}
        </div>
      ) : null}
      {asking ? (
        <div className="ask card">
          <div className="where">
            {asking === 'decline'
              ? t('Turn down v{v}', { v: e.version })
              : marks.length > 1
                ? t('Change v{v}, at {n} marks', { v: e.version, n: marks.length })
                : marks.length
                ? t('Change v{v}, at what you marked', { v: e.version })
                : video && at !== null
                  ? e.fps
                    ? t('Change v{v} at frame {f} ({s} s)', { v: e.version, f: clipFrame(at, e.fps, vid.current?.duration), s: at.toFixed(2) })
                    : t('Change v{v} at {s} s', { v: e.version, s: at.toFixed(1) })
                  : t('Change v{v}', { v: e.version })}
          </div>
          {asking === 'changes' && canMark && !marks.length ? <div className="dim small">{t('Mark the picture to point at something (optional).')}</div> : null}
          {asking === 'changes' && marks.length ? (
            // every mark, so one drawn on a frame the clip has moved away from is found again
            <ol className="mark-list" aria-label={t('Marks')}>
              {framed.map(d => (
                <li key={d.n}>
                  <button className="anchor" disabled={d.t === undefined} onClick={() => showMark(d)} title={d.t !== undefined ? t('Show this frame') : undefined}>
                    <span className="mark-num">{d.n}</span>
                    {toolWord(d.mark.tool)}
                    {d.f !== undefined ? <span className="dim">{t('frame {f}', { f: d.f })}</span> : d.t !== undefined ? <span className="dim">{`${d.t.toFixed(2)} s`}</span> : null}
                  </button>
                  <button className="ghost icon" title={t('Remove this mark')} aria-label={t('Remove this mark')} onClick={() => removeMark(d.n)}>
                    <Ic n="x" s={12} />
                  </button>
                </li>
              ))}
            </ol>
          ) : null}
          {asking === 'changes' && video && marks.length && marks.length < MAX_MARKS ? <div className="dim small">{t('Pause anywhere in the clip to mark another moment.')}</div> : null}
          {asking === 'changes' && video && at === null ? <div className="dim small">{t('Pause the clip to point at a moment (optional).')}</div> : null}
          <textarea
            autoFocus
            rows={2}
            value={text}
            // what is being sent stays as sent: a failed send brings back exactly that draft
            readOnly={busy}
            placeholder={asking === 'decline' ? t('Why (optional)') : t('What should change?')}
            onChange={x => (setText(x.target.value), setError(''))}
            onKeyDown={x => {
              if (x.key === 'Enter' && !x.shiftKey) (x.preventDefault(), void send())
              // while a note goes it stays open, so one that fails comes back with why
              if (x.key === 'Escape' && !busy) (setAsking(null), clearMarks())
            }}
          />
          {error ? <div className="stale">{error}</div> : null}
          {!maker ? <div className="dim small">{t('{name} isn’t in this production now; it gets this when it joins again.', { name: e.by })}</div> : maker.live ? null : <div className="dim small">{t('{name} only sees this when it next checks Studio.', { name: maker.name })}</div>}
          <div className="row">
            <button className="ghost" disabled={busy} onClick={() => (setAsking(null), clearMarks())}>
              {t('Cancel')}
            </button>
            <span className="grow" />
            <button className={asking === 'decline' ? 'danger' : 'on'} disabled={busy} onClick={() => void send()}>
              {asking === 'decline' ? t('Turn it down') : t('Send to {name}', { name: maker?.name ?? e.by })}
            </button>
          </div>
        </div>
      ) : (
        <div className="review-actions">
          <ApproveButton a={approval} icon className="on gold" disabled={!url || !canApprove(v, e)} label={shelfState(e) === 'said' ? t('Confirm approval') : t('Approve')} />
          {e.mine ? null : (
            <>
              <button onClick={() => setAsking('changes')}>{t('Ask for changes')}</button>
              <button className="ghost" disabled={e.declined} onClick={() => setAsking('decline')}>
                {e.declined ? t('Turned down') : t('Turn down')}
              </button>
            </>
          )}
          <span className="grow" />
          <UseIt v={v} e={e} audio={AUDIO.test(e.kind)} />
          <ApprovalNote a={approval} />
        </div>
      )}
      {notes.length ? (
        <div className="feed review-talk">
          {notes.map(n => (
            <Thread
              key={n.id}
              v={v}
              n={n}
              live={v.agents.filter(a => a.state !== 'gone')}
              nameOf={id => v.agents.find(a => a.id === id)?.name ?? t('An agent')}
              // a mark on the version shown goes to its frame; one on another version shows that version first
              onMark={m => onLook({ seq: Date.now(), id: n.asset!.id, ...(m.t !== undefined ? { t: m.t } : {}), note: n.id })}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
