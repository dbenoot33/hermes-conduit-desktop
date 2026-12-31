/**
 * Agents in Room: the film's agents in the person's order, the one the Room opens on, and the hidden ones to bring
 * back (src/shared/roomChoices.ts; the phone's sheet of the same name). Nothing here is sent to the film.
 */
import { useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { NO_CHOICES, hide, isHidden, listed, openOn, opener, step, unhide, type RoomChoices } from '../../../shared/roomChoices'
import type { AgentView, StudioView } from '../../../shared/studio'
import { shownState } from '../../../shared/studio'
import { AgentFace, useLookOf } from './looks'

export const stateWord = (s: string) => (s === 'working' ? t('working') : s === 'waiting' ? t('has open changes') : s === 'idle' ? t('idle') : t('session ended'))

export function RoomAgentsSheet({ v, onRoom, onClose }: { v: StudioView; onRoom: (c: RoomChoices) => Promise<string | undefined>; onClose: () => void }) {
  const lookOf = useLookOf(v.agents)
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onClose])
  // the presses still on their way, so one right after another builds on it rather than on what the film said before
  const sending = useRef(0)
  const [mine, setMine] = useState<RoomChoices | null>(null)
  const c = mine ?? v.room ?? NO_CHOICES
  // what the film says next has them all, and a change from the phone after them
  useEffect(() => {
    if (!sending.current) setMine(null)
  }, [v.room])
  // the ones that ended are chips under the Room's list, in no order: they come last, to hide or to stop opening on
  const present = v.agents.filter(a => a.state !== 'gone')
  const shown = listed(c, present)
  const ended = v.agents.filter(a => a.state === 'gone' && !isHidden(c, a))
  const hidden = v.agents.filter(a => isHidden(c, a))
  const first = opener(c, v.agents)?.id
  const change = (next: RoomChoices) => {
    sending.current++
    setMine(next)
    const done = (e?: string) => {
      setError(e ?? '')
      if (!--sending.current && e) setMine(null)
    }
    // a refusal can throw too (the film closed meanwhile): the sheet goes back to what's saved
    onRoom(next).then(done, (e: unknown) => done(e instanceof Error && e.message ? e.message : String(e)))
  }
  const who = (a: AgentView) => (
    <>
      <AgentFace name={a.name} look={lookOf(a.id)} />
      <div className="grow">
        <b>{a.name}</b>
        <div className="dim small">{stateWord(shownState(a))}</div>
      </div>
    </>
  )
  // two buttons that say the same name the agent they act on
  const button = (a: AgentView, label: string, act: () => void, more: { pressed?: boolean; off?: boolean } = {}) => (
    <button
      className={more.pressed ? 'on' : ''}
      aria-label={`${label}: ${a.name}`}
      aria-pressed={more.pressed}
      aria-disabled={more.off || undefined}
      onClick={() => !more.off && act()}
    >
      {label}
    </button>
  )
  return (
    <div className="sheet-back" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="sheet room-sheet" role="dialog" aria-modal="true" aria-label={t('Agents in Room')} tabIndex={-1}>
        <header>
          <b className="grow">{t('Agents in Room')}</b>
          <button className="x" title={t('Close')} aria-label={t('Close')} onClick={onClose}>
            ×
          </button>
        </header>
        {error ? <div className="stale" role="alert">{error}</div> : null}
        <ul>
          {shown.map((a, i) => (
            <li className="row" key={a.id}>
              {who(a)}
              {button(a, t('Opens first@@studio'), () => change(openOn(c, a.id === first ? null : a)), { pressed: a.id === first })}
              {button(a, t('Move up'), () => change(step(c, a, -1, present)), { off: i === 0 })}
              {button(a, t('Move down'), () => change(step(c, a, 1, present)), { off: i === shown.length - 1 })}
              {button(a, t('Hide'), () => change(hide(c, a, v.agents)))}
            </li>
          ))}
          {ended.map(a => (
            <li className="row" key={a.id}>
              {who(a)}
              {a.id === first ? button(a, t('Opens first@@studio'), () => change(openOn(c, null)), { pressed: true }) : null}
              {button(a, t('Hide'), () => change(hide(c, a, v.agents)))}
            </li>
          ))}
        </ul>
        <p className="dim small">{t('This production opens on the agent marked Opens first, whichever you talked to last. Your changes go to that agent too, until you pick another.')}</p>
        {hidden.length ? (
          <>
            <div className="group">{t('Hidden')}</div>
            <ul>
              {hidden.map(a => (
                <li className="row" key={a.id}>
                  {who(a)}
                  {button(a, t('Unhide'), () => change(unhide(c, a)))}
                </li>
              ))}
            </ul>
            <p className="dim small">{t('Hiding an agent only takes it off this list. Its conversation and its work stay.')}</p>
          </>
        ) : null}
      </div>
    </div>
  )
}
