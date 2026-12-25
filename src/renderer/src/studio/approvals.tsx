/**
 * What the person approves in Studio (a version on the shelf, a shot's version, the whole cut), from the press to
 * the word on how it went. An approval counts only once Studio's own state says so: a call that comes back without
 * an error may still have found nothing to approve. How each one goes is kept here rather than in the button, so a
 * press on the Shelf shows in the Room too, isn't sent twice, and one that failed still says so when the person
 * comes back to it.
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import type { CutState, ShelfItem, StudioView } from '@shared/studio'
import { t } from '@shared/i18n'
import { host, type Act } from './api'
import { Ic } from './icons'

/** `waiting`: a Hermes host has it, and Studio there hasn't answered yet. */
type Going = ({ state: 'sending' } | { state: 'waiting' } | { state: 'failed'; why: string }) & { from: From }
/** Where it was pressed: how it went is told there, not in every place that shows it. */
type From = 'here' | 'room'

export interface Approvable {
  key: string
  act: Act
  approved: (v: StudioView) => boolean
  /** Why it isn't approved when Studio took the press and nothing (or not all of it) was. */
  changed: () => string
}

const going = new Map<string, Going>()
const listeners = new Set<() => void>()
/** The films this window shows now, by how many approvals of each are drawn. */
const open = new Map<string, number>()
const set = (key: string, next: Going | undefined) => {
  if (next) going.set(key, next)
  else if (!going.delete(key)) return
  for (const tell of listeners) tell()
}
const subscribe = (tell: () => void) => (listeners.add(tell), () => void listeners.delete(tell))

/** A press that did nothing visible for this long shows that it's under way: quicker ones go straight to Approved. */
const SHOW_BUSY_MS = 150
/** Studio said it's approved, and the window hears so at once; past this the button is the person's again. */
const HEAR_MS = 2000

async function send(film: string, a: Approvable, from: From): Promise<void> {
  const now = going.get(a.key)?.state
  if (now === 'sending') return
  set(a.key, { state: 'sending', from })
  const fail = (why: string) => set(a.key, { state: 'failed', why, from })
  try {
    const r = await host().act(film, a.act)
    if (r.error) return fail(r.error)
    if ((r.ok as { waiting?: boolean } | null)?.waiting) return set(a.key, { state: 'waiting', from })
    // the person went elsewhere: what they come back to says how it stands, and asking now would show this film again
    if (!open.get(film)) return set(a.key, undefined)
    const next = await host().view(film)
    if (!next || !a.approved(next)) return fail(a.changed())
    setTimeout(() => going.get(a.key)?.state === 'sending' && set(a.key, undefined), HEAR_MS)
  } catch {
    fail(t('Studio didn’t answer. Try again.'))
  }
}

export interface Approval {
  approved: boolean
  /** Sent and not known yet: the button takes no other press. */
  busy: boolean
  /** What the note under the button says, where it was pressed. */
  going: Going | undefined
  approve: () => void
  again: () => void
  hide: () => void
}

export function useApproval(v: StudioView, a: Approvable | null, from: From = 'here'): Approval {
  const key = a?.key ?? ''
  const now = useSyncExternalStore(subscribe, () => going.get(key))
  const approved = !!a && a.approved(v)
  useEffect(() => {
    open.set(v.id, (open.get(v.id) ?? 0) + 1)
    return () => void open.set(v.id, open.get(v.id)! - 1)
  }, [v.id])
  useEffect(() => {
    if (approved) set(key, undefined)
  }, [approved, key, now])
  const busy = !approved && (now?.state === 'sending' || now?.state === 'waiting')
  const go = () => void (a && send(v.id, a, from))
  return { approved, busy, going: approved || now?.from !== from ? undefined : now, approve: () => busy || approved || go(), again: go, hide: () => set(key, undefined) }
}

/** The version of a slot, named exactly as the Shelf shows it. */
export function shelfApproval(v: StudioView, e: ShelfItem): Approvable {
  return {
    key: JSON.stringify([v.id, 'shelf', e.slot, e.version, e.id]),
    // a film on the Hermes host takes what the phone does, which names only the file
    act: { op: 'approve-asset', id: e.id, ...(v.home ? {} : { slot: e.slot, version: e.version }) },
    approved: x => x.shelf.some(y => y.id === e.id && y.slot === e.slot && y.version === e.version && y.approved),
    changed: () => t('It changed since it was shown here. Look at it again, then approve it.')
  }
}

/** Whether a version can be approved at all: it has a file, and its name points at it alone. */
export const canApprove = (v: StudioView, e: ShelfItem) => e.bytes > 0 && !(v.home && v.shelf.some(x => x.id === e.id && x.slot !== e.slot))

/** One shot's version, from the Cut. */
export function sceneApproval(v: StudioView, item: { id: string; hash: string }): Approvable {
  return {
    key: JSON.stringify([v.id, 'scene', item.id, item.hash]),
    act: { op: 'approve-scene', id: item.id, hash: item.hash },
    approved: x => x.scenes[item.id]?.approved === item.hash,
    changed: () => t('It changed since it was shown here. Look at it again, then approve it.')
  }
}

/** Every shot of a cut as it plays; a broken one can't be approved, so it isn't waited for. Null with nothing to approve. */
export function cutApproval(v: StudioView, cut: CutState | undefined): Approvable | null {
  const items = (cut?.items ?? []).filter(it => !it.broken)
  if (!items.length) return null
  return {
    key: JSON.stringify([v.id, 'cut', cut?.key ?? '']),
    act: { op: 'approve-cut', key: cut?.key },
    approved: x => items.every(it => x.scenes[it.id]?.approved === it.hash),
    changed: () => t('Some shots changed since this cut was made, so not all of it is approved. Show the newer cut, then approve it.')
  }
}

/**
 * The button: it keeps the keyboard's place from the press until the person moves on, which `disabled` would drop.
 * `tight`: its size stays while an approval is under way, where a longer word would push what's beside it.
 */
export function ApproveButton({ a, label, done, disabled, icon, tight, className = '', title }: { a: Approval; label: string; done?: string; disabled?: boolean; icon?: boolean; tight?: boolean; className?: string; title?: string }) {
  const [held, setHeld] = useState(false)
  const [late, setLate] = useState(false)
  useEffect(() => {
    if (!a.busy) return setLate(false)
    const id = setTimeout(() => setLate(true), SHOW_BUSY_MS)
    return () => clearTimeout(id)
  }, [a.busy])
  const shows = a.busy && late
  return (
    <button
      className={`approve ${className}`}
      title={title}
      disabled={disabled || (a.approved && !held)}
      aria-disabled={a.busy || a.approved || undefined}
      aria-busy={a.busy || undefined}
      aria-label={shows && tight ? t('Approving…') : undefined}
      data-busy={shows || undefined}
      onBlur={() => setHeld(false)}
      onClick={() => (setHeld(true), a.approve())}
    >
      {shows ? <span className="approve-spin" aria-hidden="true" /> : icon ? <Ic n="check" s={14} /> : null}
      {shows && !tight ? t('Approving…') : a.approved ? (done ?? t('Approved')) : label}
    </button>
  )
}

/** What the button can't say: why it wasn't approved, or that a Hermes host still has it. Nothing while all is well. */
export function ApprovalNote({ a, className = '' }: { a: Approval; className?: string }) {
  if (a.going?.state === 'failed')
    return (
      <div className={`approval-note failed ${className}`} role="alert">
        <span className="grow">{t('Not approved: {why}', { why: a.going.why })}</span>
        <button className="x" title={t('Hide')} aria-label={t('Hide')} onClick={a.hide}>
          ×
        </button>
      </div>
    )
  if (a.going?.state === 'waiting')
    return (
      <div className={`approval-note ${className}`} role="status">
        <span className="grow">{t('Sent to your Hermes host. It shows as approved here once Studio there has done it.')}</span>
        <button className="ghost" onClick={a.again}>
          {t('Send again')}
        </button>
      </div>
    )
  return null
}
