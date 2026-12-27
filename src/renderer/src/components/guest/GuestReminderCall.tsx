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
    notice.onclick = () => window.conduit.window.show()
  }, [missed?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!view) return null
  return <Banner key={view.ring.id} view={view} />
}

function Banner({ view: { ring, phase, why } }: { view: GuestRingView }) {
  const heading = t('Reminder from {bot}', { bot: ring.botName })
  const status = phase === 'answering' ? t('Connecting…') : phase === 'speaking' ? t('Speaking') : why
  const banner = useRef<HTMLDivElement>(null)
  // The button pressed goes with the press: the keyboard stays on the banner, and leaves it for the page once it closes.
  const press = (act: () => void) => () => {
    act()
    focusIfNowhere(() => banner.current?.querySelector('button') ?? sectionStart())
  }
  return (
    <div ref={banner} className="incoming-call guest-ring" role="alertdialog" aria-label={heading}>
      {phase === 'ringing' ? <Ringing id={ring.id} heading={heading} owner={ownerLabel(ring.ownerName)} text={ring.text} /> : null}
      <div className="incoming-call-text">
        <strong>{heading}</strong>
        <span className="incoming-call-chat">{ownerLabel(ring.ownerName)}</span>
        {ring.text ? <span className="guest-ring-words">{ring.text}</span> : null}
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
    answer: () => { window.conduit.window.show(); void guestRings.answer() },
    decline: () => guestRings.decline(),
  })
  useEffect(() => startTone(), [id])
  return null
}
