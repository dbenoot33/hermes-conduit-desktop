import { useState } from 'react'
import { t } from '@shared/i18n'

/**
 * Settings › Browser & this computer › Workbench: the coding Workbench, on
 * unless turned off here, like CollaborativeIA Studio (Eric 2026-12-15). Off, a chat
 * with a folder has no Workbench button or ⌘B, and Code leaves the rail.
 * Terminals already running on the host keep running; Settings › Approvals &
 * safety › Terminals is the host's own switch.
 */
export function WorkbenchSetting({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const set = async (next: boolean) => {
    setBusy(true)
    try {
      onChange(await window.conduit.setWorkbenchOn(next))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="settings-group">
      <h2>{t('Workbench')}</h2>
      <dl className="settings-card">
        <dt data-setting="browser.workbench">{t('Code in a terminal beside your chats')}</dt>
        <dd>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={e => void set(e.target.checked)} />
            {t('Use the Workbench')}
          </label>
          <p className="meta">
            {t('A chat with a folder gets a Workbench with a shell in that folder, and the rail gets Code. Off, both are gone from this computer.')}
          </p>
        </dd>
      </dl>
    </section>
  )
}
