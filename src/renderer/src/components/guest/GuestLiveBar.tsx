import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { GuestLiveCall, type LivePhase } from '../../state/guestLive'
import { useGuestCalling } from '../../state/guestCalling'

/** Why a Live call ended or didn't start, in the guest's words. `sent`: something they asked went into the chat. */
export function liveOverText(reason: string | null, sent: boolean): string {
  switch (reason) {
    case 'no_microphone': return t("CollaborativeIA can't use the microphone. Allow it for CollaborativeIA in your computer's privacy settings, then try again.")
    case 'live_off': return t('Live calls are off for this agent.')
    case 'live_limit': return t("This agent has no more Live calls today. Its host's settings limit them.")
    case 'not_yours': case 'revoked': case 'stale_bot': case 'access_changed': return t('The call ended because your access to this agent changed.')
    case 'live_failed': case 'unreachable': case 'unavailable': return t("The call couldn't start. Try again in a moment.")
    default: return sent ? t('The call ended. What you asked is in the chat.') : t('The call ended.')
  }
}

/** A Live call in a new guest chat: consent first, then the call's own controls. Approvals and replies show in the chat. */
export function GuestLiveBar({ owner, bot, botName, request, stop, close }: {
  owner: string
  bot: string
  botName: string
  request: (words: string, marker: string, call: string, delegation: string) => Promise<boolean>
  /** Stops the request running now; absent while none is. */
  stop?: () => Promise<void>
  close: () => void
}) {
  const [{ phase, reason, sent }, setState] = useState<{ phase: LivePhase; reason: string | null; sent: boolean }>({ phase: 'ready', reason: null, sent: false })
  const [muted, setMuted] = useState(false)
  useGuestCalling(phase !== 'ready' && phase !== 'over')
  const call = useRef<GuestLiveCall | null>(null)
  const next = useRef(request)
  next.current = request
  // Closing the chat or the window hangs up.
  useEffect(() => {
    const leave = () => call.current?.end()
    window.addEventListener('pagehide', leave)
    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [])

  const start = () => {
    setMuted(false)
    const made = call.current = new GuestLiveCall({
      api: window.conduit.guest, owner, bot,
      request: (...args) => next.current(...args),
      onPhase: (now, why, asked) => { if (call.current === made) setState({ phase: now, reason: why, sent: asked }) }
    })
    void made.start()
  }

  return <div className="guest-classic guest-live">
    {/* Before every call, Call again too. */}
    {phase === 'ready' || phase === 'over' ? <div className="hint">
      {t("Live call: OpenAI hears you and speaks, on your host's OpenAI account. What you ask {bot} goes into this chat, which your host can read. Choose Call if you agree.", { bot: botName })}
    </div> : null}
    <div role="status" className="hint">
      {phase === 'ready' ? null
        : phase === 'over' ? liveOverText(reason, sent)
        : [phase === 'connecting' ? t('Connecting…') : phase === 'standby' ? t('On standby. Say something to go on.') : t('On a Live call'),
          muted ? t('Muted') : null].filter(Boolean).join(' · ')}
    </div>
    {phase === 'ready' || phase === 'over' ? <button className="primary" type="button" onClick={start}>{phase === 'over' ? t('Call again') : t('Call')}</button> : null}
    {phase !== 'ready' && phase !== 'over' ? <button className="secondary" type="button" aria-pressed={muted}
      onClick={() => { call.current?.mute(!muted); setMuted(!muted) }}>{muted ? t('Unmute microphone') : t('Mute microphone')}</button> : null}
    {stop ? <button className="secondary" type="button" onClick={() => void stop()}>{t('Stop')}</button> : null}
    <button className="secondary danger" type="button" onClick={() => { call.current?.end(); close() }}>
      {phase === 'ready' ? t('Cancel') : phase === 'over' ? t('Close') : t('End call')}
    </button>
  </div>
}
