import { useState } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { setGroupChatsShown, useGroupChatsShown } from '../state/groupChatsShown'
import { ScopeNote } from './SettingsScope'

/** Settings › Appearance › Group chats: the chat list with or without them (hermes-conduit issue 5660). */
export function GroupChatsSetting({ host }: { host: string }) {
  const shown = useGroupChatsShown(host)
  const [failed, setFailed] = useState(false)
  return (
    <section className="pset-section">
      <h2 data-setting="appearance.groupChats">{t('Group chats')}</h2>
      {failed ? null : <ScopeNote setting="appearance.groupChats" />}
      <p className="meta">{t('Lists your group chats in Chats, under Pinned and Today. Hiding them leaves no group: they stay in Agents, and searching Chats by name still finds them.')}</p>
      <label className="toggle">
        <input
          type="checkbox"
          role="switch"
          aria-label={`${t('Show in Chats')}, ${t('Group chats')}`}
          checked={shown}
          onChange={event => {
            setFailed(false)
            setGroupChatsShown(host, event.target.checked, (method, path, body) => gateway.http(method, path, body)).catch(() => setFailed(true))
          }}
        />
        {t('Show in Chats')}
      </label>
      {failed ? <p className="meta warns" role="alert">{t('Kept on this computer. Hermes didn’t take it, so your other devices keep what they had.')}</p> : null}
    </section>
  )
}
