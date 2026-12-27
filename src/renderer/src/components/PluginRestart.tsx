import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { hostBusy, startRestart, useHostActions } from '../state/hostActions'
import { focusIfNowhere, sectionStart } from '../state/sectionFocus'
import { HeldButton } from './HeldButton'
import { RestartStatus } from './HostActions'

/** How long it says "Gateway restarted" before it goes, as on the phone. */
const OUTCOME_STAYS = 2000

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
  // Its own restart just answered it, and for now it says only that. The tab's and the sheet's can both be there, and
  // what's asked for elsewhere, Update Hermes included, says so where it was asked.
  const [pressed, setPressed] = useState(false)
  const [answered, setAnswered] = useState(false)
  // As it's drawn, not after: the line that said how the restart goes is the one that says it's back, so it's read out.
  if (asked !== asks) {
    setAsked(asks)
    setAnswered(!asks && pressed && restart.kind === 'restarted')
    setPressed(false)
  }
  useEffect(() => {
    if (!answered) return
    // Its button had the keyboard, and has gone.
    focusIfNowhere(sectionStart)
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
                setPressed(true)
                void startRestart(host, request)
              }}
            >
              {t('Restart Hermes')}
            </HeldButton>
          ) : null}
        </div>
      ) : null}
      {asks && restart.kind === 'restarted' ? null : <RestartStatus state={restart} />}
    </>
  )
}
