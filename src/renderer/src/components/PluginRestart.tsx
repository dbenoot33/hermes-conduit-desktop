import { useEffect, useRef, useState } from 'react'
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
  // A restart just answered it, and for now it says only that. Update Hermes, which can too, has a row of its own.
  const [answered, setAnswered] = useState(false)
  // As it's drawn, not after: the line that said how the restart goes is the one that says it's back, so it's read out.
  if (asked !== asks) {
    setAsked(asks)
    setAnswered(!asks && restart.kind === 'restarted')
  }
  const pressed = useRef(false)
  useEffect(() => {
    if (!answered) return
    // Its button had the keyboard, and has gone.
    if (pressed.current) focusIfNowhere(sectionStart)
    pressed.current = false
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
                pressed.current = true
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
