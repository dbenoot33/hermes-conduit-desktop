import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { hostBusy, startRestart, useHostActions, type RestartState } from '../state/hostActions'
import { dialogStart, focusIfNowhere, sectionStart } from '../state/sectionFocus'
import { HeldButton } from './HeldButton'
import { RestartStatus } from './HostActions'

/** How long it says "Gateway restarted" before it goes, as on the phone. */
const OUTCOME_STAYS = 2000

/** A restart that ended without the gateway coming back. */
const endedBadly = (kind: RestartState['kind']) =>
  kind === 'failed' || kind === 'failedToStart' || kind === 'notBackYet' || kind === 'unsupported'

/**
 * Asks for the gateway restart a plugin change waits for: on the Plugins tab and on Check for Updates'
 * sheet. `changed` is when the last such change landed (`restartMark`), null for none. It goes once a
 * restart asked for after that is back, whoever asked, once it has said so, and stays when one failed (hermes-conduit issue 5482).
 */
export function PluginRestart({
  host,
  changed,
  held,
  request
}: {
  host?: string
  changed: number | null
  /** Changes still on their way, which a restart would cut off. */
  held: boolean
  request: (method: 'GET' | 'POST', path: string) => Promise<unknown>
}) {
  const { restart, restartedFrom } = useHostActions(host ?? '')
  const asks = changed !== null && changed >= restartedFrom
  const [asked, setAsked] = useState(asks)
  // How this place's own press goes: on its way, or ended without the gateway coming back. A restart asked for
  // elsewhere, Update Hermes included, is said where it was asked, so this place stays quiet about it.
  const [mine, setMine] = useState<'none' | 'onItsWay' | 'failed'>('none')
  const [answered, setAnswered] = useState(false)
  // As it's drawn, not after: the line that said how the restart goes is the one that says it's back, so it's read out.
  if (asked !== asks) {
    setAsked(asks)
    setAnswered(!asks && mine === 'onItsWay' && restart.kind === 'restarted')
    setMine('none')
  }
  // A press that failed is no claim on a later restart from another place, and its own failure is said until the next try.
  // Both blocks read this render's `mine`: a restart that came back and cleared `asks` sets the same `answered` in either.
  const [seen, setSeen] = useState<RestartState['kind']>(restart.kind)
  if (seen !== restart.kind) {
    setSeen(restart.kind)
    // Another restart starting, here or at the other place: what this one said about its own is done.
    if (restart.kind === 'requesting' || restart.kind === 'restarting') setAnswered(false)
    if (mine === 'onItsWay' && restart.kind === 'restarted') {
      // Back, though a newer change keeps the reminder up: said here for a moment, then only the reminder asks again.
      setAnswered(true)
      setMine('none')
    } else if (mine === 'onItsWay' && endedBadly(restart.kind)) setMine('failed')
    else if (mine === 'failed' && !endedBadly(restart.kind)) setMine('none')
  }
  // Its button had the keyboard and the reminder is gone: another place answered the change, Update Hermes included.
  const wasAsking = useRef(asks)
  useEffect(() => {
    if (wasAsking.current && !asks) focusIfNowhere(() => dialogStart() ?? sectionStart())
    wasAsking.current = asks
  }, [asks])
  useEffect(() => {
    if (!answered) return
    const timer = setTimeout(() => setAnswered(false), OUTCOME_STAYS)
    return () => clearTimeout(timer)
  }, [answered])
  if (!asks && !answered) return null
  return (
    <>
      {asks ? (
        <div className="cap-restart">
          <span role="status">{t('Restart the gateway to apply plugin changes.')}</span>
          {host ? (
            <HeldButton
              type="button"
              className="secondary"
              held={held || hostBusy(host)}
              onClick={() => {
                setAnswered(false)
                setMine('onItsWay')
                void startRestart(host, request)
              }}
            >
              {t('Restart Hermes')}
            </HeldButton>
          ) : null}
        </div>
      ) : null}
      {mine !== 'none' || answered ? <RestartStatus state={restart} /> : null}
    </>
  )
}
