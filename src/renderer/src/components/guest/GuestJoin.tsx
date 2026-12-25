/**
 * Join as guest (Welcome and Join mockups): paste the invite an owner sent, or
 * open its link, see who's sharing which bots, and join. No webcam scanner:
 * the invite comes by paste (its `https://hermesconduit.app/join#…` link, or
 * the older `conduit://guest#…`) or by the conduit:// link the join page opens. Conduit on
 * iPhone's twin is GuestJoinView.
 */
import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { GuestInvitePreview, GuestOwner } from '@shared/guestTypes'
import { joinErrorMessage, joinTrustNote, privacyNote, resetGuestFailed, resetGuestLabel, resetGuestNote, resetGuestTitle, sharingTitle } from '../../state/guestCopy'
import { ask } from '../../state/dialogs'
import { Icon } from '../icons'
import { GuestBotFaces } from './GuestBotFaces'
import '../../styles/guest.css'

export function GuestJoinCard({ preview }: { preview: GuestInvitePreview }) {
  return (
    <div className="guest-invite-card">
      <h2>{sharingTitle(preview.ownerName, preview.bots)}</h2>
      <GuestBotFaces bots={preview.bots} />
      <p className="hint guest-trust">{joinTrustNote()}</p>
      <p className="hint">{privacyNote()}</p>
    </div>
  )
}

/** Why the card's Join is off, before any call: expired, joined already, or nowhere safe to keep the sign-in. */
export function joinBlocked(preview: GuestInvitePreview | null, available: boolean): string | null {
  if (!available) return joinErrorMessage('no_safe_storage', null)
  if (!preview) return null
  if (preview.alreadyJoined) return joinErrorMessage('already_joined', preview.ownerName)
  if (preview.expired) return joinErrorMessage('expired', preview.ownerName)
  return null
}

export function GuestJoin({ initialText = '', onCancel, onJoined }: {
  initialText?: string
  onCancel?: () => void
  onJoined: (owner: GuestOwner) => void
}) {
  const [text, setText] = useState(initialText)
  const [preview, setPreview] = useState<GuestInvitePreview | null>(null)
  const [available, setAvailable] = useState(true)
  const [busy, setBusy] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  /** The saved guest sign-in can't be read: offer the explicit reset, which asks first. */
  const [unreadable, setUnreadable] = useState(false)
  /** Held across the click: a second click before the button redraws must not send a second join. */
  const joining = useRef(false)

  useEffect(() => setText(initialText), [initialText])
  useEffect(() => {
    void window.conduit.guest.available().then(setAvailable).catch(() => undefined)
  }, [])
  useEffect(() => {
    let current = true
    setError(null)
    setUnreadable(false)
    if (!text.trim()) {
      setPreview(null)
      return
    }
    void window.conduit.guest.readInvite(text).then((read) => {
      if (!current) return
      setPreview(read)
      if (!read) setError(t('That text has no guest invite.'))
    })
    return () => { current = false }
  }, [text])

  const blocked = joinBlocked(preview, available)
  async function join() {
    if (!preview || blocked || joining.current) return
    joining.current = true
    setBusy(true)
    setError(null)
    try {
      const outcome = await window.conduit.guest.join(text)
      if (outcome.ok) onJoined(outcome.value)
      else {
        setError(joinErrorMessage(outcome.code, preview.ownerName))
        setUnreadable(outcome.code === 'store_unreadable')
      }
    } catch {
      setError(joinErrorMessage('unavailable', preview.ownerName))
    } finally {
      joining.current = false
      setBusy(false)
    }
  }

  async function resetGuestAccess() {
    if (resetting || busy) return
    setResetting(true)
    try {
      if (!(await ask(`${resetGuestTitle()}\n\n${resetGuestNote()}`, { confirm: t('Reset'), destructive: true }))) return
      if (await window.conduit.guest.resetUnreadable()) {
        setError(null)
        setUnreadable(false)
      } else setError(resetGuestFailed())
    } catch {
      setError(resetGuestFailed())
    } finally {
      setResetting(false)
    }
  }

  return (
    <div className="signin">
      <div className="signin-card guest-join">
        {onCancel ? (
          <button className="signin-back" type="button" onClick={onCancel} disabled={busy}>
            <Icon name="back" />
            {t('Back')}
          </button>
        ) : null}
        <h1>{t('Join as guest')}</h1>
        {preview ? (
          <GuestJoinCard preview={preview} />
        ) : (
          <>
            <p>{t("Someone shared an agent with you? Paste the invite they sent you. You don't need a Hermes of your own.")}</p>
            <label className="field">
              {t('Invite')}
              <textarea
                autoFocus
                rows={3}
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="https://hermesconduit.app/join#…"
                spellCheck={false}
                autoCapitalize="off"
              />
            </label>
          </>
        )}
        {blocked || error ? <div className="error-text" role="alert">{blocked ?? error}</div> : null}
        {unreadable ? (
          <button className="secondary" type="button" disabled={busy || resetting} onClick={() => void resetGuestAccess()}>
            {resetGuestLabel()}
          </button>
        ) : null}
        {preview ? (
          <>
            <button className="primary" type="button" disabled={busy || !!blocked} onClick={() => void join()}>
              {busy ? t('Joining…') : t('Join')}
            </button>
            <button className="link-button" type="button" disabled={busy} onClick={() => setText('')}>
              {t('Paste another invite')}
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
