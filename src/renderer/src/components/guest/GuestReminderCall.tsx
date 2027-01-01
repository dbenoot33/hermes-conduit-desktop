/**
 * A guest's reminder that calls: the banner a call from Hermes rings with, and the same notification with
 * Answer and Decline while Conduit isn't in front. It says "Reminder" throughout: nobody is on the other end.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { t } from '@shared/i18n'
import { guestState } from '../../state/guestApp'
import { ownerLabel } from '../../state/guestCopy'
import { guestRings, type GuestRingView } from '../../state/guestRing'
import { plainLine, showSpec } from '../../state/notifications'
import { focusIfNowhere, sectionStart } from '../../state/sectionFocus'
import { startTone, useCallNotice } from '../IncomingCall'
import { Icon } from '../icons'

export function GuestReminderCall() {
  const view = useSyncExternalStore(guestRings.subscribe, guestRings.snapshot, () => null)
  useEffect(() => {
    const stopOver = window.conduit?.guest?.onRingOver?.((over) => guestRings.over(over))
    const stopOwners = guestState.subscribe(() => { if (guestState.owners) guestRings.syncOwners(guestState.owners) })
    return () => { stopOver?.(); stopOwners() }
  }, [])
  // Rung out behind another app: its words are a notification, as a reminder that doesn't ring is.
  const missed = view?.missed ? view.ring : null
  useEffect(() => {
    if (!missed || (!document.hidden && document.hasFocus()) || typeof Notification === 'undefined') return
    const notice = showSpec({ title: missed.botName, body: plainLine(missed.text), tag: `guest-reminder:${missed.owner}:${missed.id}` })
    notice.onclick = () => {
      window.conduit.window.show()
      focusBanner()
    }
  }, [missed?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!view) return null
  return <Banner key={view.ring.id} view={view} />
}

/** The way in was the system's notification: the keyboard goes to the banner, or the page once that's gone, unless it's in use. */
const focusBanner = () => focusIfNowhere(() => document.querySelector<HTMLElement>('.guest-ring button') ?? sectionStart())

function Banner({ view: { ring, phase, why } }: { view: GuestRingView }) {
  const heading = t('Reminder from {bot}', { bot: ring.botName })
  const status = phase === 'answering' ? t('Connecting…') : phase === 'speaking' ? t('Speaking') : why
  const banner = useRef<HTMLDivElement>(null)
  // Its buttons change as it's answered, here or elsewhere, runs out or closes, and its words go when it's taken back: a keyboard that was on it stays on it, and
  // goes to the page once it's gone.
  const focused = useRef(false)
  useEffect(() => {
    const kept = banner
    return () => { if (focused.current) focusIfNowhere(() => kept.current?.querySelector('button') ?? sectionStart()) }
  }, [phase, ring.text])
  const press = (act: () => void) => () => {
    focused.current = true
    act()
  }
  return (
    <div ref={banner} className="incoming-call guest-ring" role="alertdialog" aria-label={heading}
      onFocus={() => { focused.current = true }} onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) focused.current = false }}>
      {phase === 'ringing' ? <Ringing id={ring.id} heading={heading} owner={ownerLabel(ring.ownerName)} text={ring.text} /> : null}
      <div className="incoming-call-text">
        <strong>{heading}</strong>
        <span className="incoming-call-chat">{ownerLabel(ring.ownerName)}</span>
        {ring.text ? <span className="guest-ring-words" role="group" aria-label={heading} tabIndex={0}>{ring.text}</span> : null}
        <span className="meta" role="status">{status}</span>
      </div>
      {phase === 'ringing' ? <>
        <button className="incoming-call-decline" type="button" aria-label={t('Decline')} title={t('Decline')} onClick={press(() => guestRings.decline())}>
          <Icon name="close" />
        </button>
        <button className="incoming-call-answer" type="button" onClick={press(() => void guestRings.answer())}>{t('Answer')}</button>
      </> : <button className="secondary" type="button" onClick={press(() => guestRings.close())}>{phase === 'said' || phase === 'over' ? t('Done') : t('Stop')}</button>}
    </div>
  )
}

/** The sound and the notification, while it rings. */
function Ringing({ id, heading, owner, text }: { id: string; heading: string; owner: string; text: string }) {
  useCallNotice({ id: `guest-ring:${id}`, heading, about: text }, owner, {
    answer: () => { window.conduit.window.show(); void guestRings.answer(); focusBanner() },
    decline: () => guestRings.decline(),
  })
  useEffect(() => startTone(), [id])
  return null
}
