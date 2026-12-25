import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'

/**
 * Settings › Windows & startup › Reopen Chat Windows (issue 931, Eric 2026-11-30): on unless
 * turned off, the chats that had windows of their own when Conduit quit open
 * in them again at the next launch, where they were. As on the phone's iPad
 * and Mac.
 */
export function ReopenChatWindowsSetting() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void window.conduit.reopenChatWindows().then(next => live && setOn(next))
    return () => {
      live = false
    }
  }, [])
  if (on === null) return null
  return (
    <>
      <dt data-setting="windows.chatWindows">{t('Chat Windows')}</dt>
      <dd>
        <label className="toggle">
          <input
            type="checkbox"
            role="switch"
            checked={on}
            onChange={async e => {
              const next = e.target.checked
              if (await window.conduit.setReopenChatWindows(next)) setOn(next)
            }}
          />
          {t('Reopen Chat Windows')}
        </label>
        <p className="meta">{t('When CollaborativeIA opens again after you quit it, chats and Hermes that had a window of their own open in it again.')}</p>
      </dd>
    </>
  )
}
