/**
 * A call from Hermes ringing on this computer, after the phone's ring: who
 * calls and why, with Decline and Answer. It rings with a soft tone while the
 * window is open, and as a system notification with Answer and Decline on
 * it while the window isn't in front. The banner is solid, with the bot's
 * picture, the chat's name and what the call is about (issue 1391).
 * Unanswered, it stops after a while and leaves a missed-call notification.
 */
import { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { RING_FOR_MS, type Ring } from '../state/rings'
import { Icon } from './icons'
import { BotAvatar } from './BotsHome'
import type { Bot } from '../state/bots'

/** Two soft beeps every three seconds, until stopped. */
export function startTone(): () => void {
  let context: AudioContext | null = null
  try {
    context = new AudioContext()
  } catch {
    return () => {}
  }
  const ctx = context
  const beep = (at: number) => {
    const gain = ctx.createGain()
    gain.gain.setValueAtTime(0, at)
    gain.gain.linearRampToValueAtTime(0.12, at + 0.02)
    gain.gain.linearRampToValueAtTime(0, at + 0.35)
    gain.connect(ctx.destination)
    for (const frequency of [440, 480]) {
      const tone = ctx.createOscillator()
      tone.frequency.value = frequency
      tone.connect(gain)
      tone.start(at)
      tone.stop(at + 0.4)
    }
  }
  const ring = () => {
    beep(ctx.currentTime + 0.05)
    beep(ctx.currentTime + 0.55)
  }
  ring()
  const timer = window.setInterval(ring, 3_000)
  return () => {
    window.clearInterval(timer)
    void ctx.close().catch(() => undefined)
  }
}

export const ringHeading = (ring: Ring) => (ring.name ? t('{name} wants to talk', { name: ring.name }) : t('Hermes wants to talk'))

/**
 * The ring as a system notification with Answer and Decline on it (issue 1391), while Conduit isn't in front:
 * shown when the ring starts behind another app, or once the window is left while it rings, and taken down
 * when the ring settles. The main process makes it (a page's own notification carries no buttons).
 */
export function useCallNotice(ring: { id: string; heading: string; about: string }, chat: string, act: { answer: () => void; decline: () => void }) {
  const acts = useRef(act)
  acts.current = act
  const words = useRef({ chat })
  words.current = { chat }
  /** Shown with these words for the chat, while one is up. */
  const shownWith = useRef<string | null>(null)
  const reshow = useRef(() => {})
  useEffect(() => {
    const away = () => document.hidden || !document.hasFocus()
    const show = () => {
      if (shownWith.current !== null || !away()) return
      shownWith.current = words.current.chat
      window.conduit.callNotice.show({
        id: ring.id,
        title: ring.heading,
        chat: words.current.chat,
        reason: ring.about,
        answer: t('Answer'),
        decline: t('Decline')
      })
    }
    const off = window.conduit.callNotice.onAction(action => {
      if (action.id !== ring.id) return
      // Its notification is gone with the press: one left behind later is a new one.
      shownWith.current = null
      if (action.what === 'answer') acts.current.answer()
      else if (action.what === 'decline') acts.current.decline()
      else if (action.what === 'open') window.conduit.window.show()
      // Gone unanswered: nothing to do now, and the next time the window is left it is asked for again.
    })
    // The chat's name came in after the notification went up (the chat list still loading): shown again with it.
    reshow.current = () => {
      if (shownWith.current === null || shownWith.current === words.current.chat) return
      window.conduit.callNotice.close(ring.id)
      shownWith.current = null
      show()
    }
    show()
    window.addEventListener('blur', show)
    document.addEventListener('visibilitychange', show)
    return () => {
      off()
      window.removeEventListener('blur', show)
      document.removeEventListener('visibilitychange', show)
      window.conduit.callNotice.close(ring.id)
      shownWith.current = null
    }
  }, [ring.id])
  useEffect(() => reshow.current(), [chat])
}

export function IncomingCall({
  ring,
  bot,
  chat = '',
  onAnswer,
  onDecline
}: {
  ring: Ring
  /** The bot calling, for its picture. */
  bot?: Bot
  /** The chat the call is about, by its name. */
  chat?: string
  onAnswer: () => void
  onDecline: (missed: boolean) => void
}) {
  const decline = useRef(onDecline)
  decline.current = onDecline
  useCallNotice({ id: ring.id, heading: ringHeading(ring), about: ring.body || ring.reason }, chat, { answer: onAnswer, decline: () => onDecline(false) })

  useEffect(() => {
    const stop = startTone()
    const missed = window.setTimeout(() => decline.current(true), RING_FOR_MS)
    return () => {
      stop()
      window.clearTimeout(missed)
    }
  }, [ring.id])

  const about = ring.body || ring.reason
  return (
    <div className="incoming-call" role="alertdialog" aria-label={ringHeading(ring)}>
      {bot ? <BotAvatar bot={bot} size={40} /> : null}
      <div className="incoming-call-text">
        <strong>{ringHeading(ring)}</strong>
        {chat ? <span className="incoming-call-chat">{chat}</span> : null}
        {about ? <span className="meta">{about}</span> : null}
      </div>
      <button className="incoming-call-decline" aria-label={t('Decline')} title={t('Decline')} onClick={() => onDecline(false)}>
        <Icon name="close" />
      </button>
      <button className="incoming-call-answer" onClick={onAnswer}>
        {t('Answer')}
      </button>
    </div>
  )
}
