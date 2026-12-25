import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { EncoderPreference, VideoEncoding } from '@shared/studio'

/**
 * Settings › Browser & this computer › CollaborativeIA Studio: a mode, on unless
 * turned off here (Eric 2026-12-10; Studio's home has a tip pointing here).
 * Off, Studio's window, its local server for agents and its FFmpeg search
 * don't start, and it leaves the rail; the rail's menu and the Mac's File
 * menu still name it and bring you here.
 */
export function StudioSetting({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  const [encoding, setEncoding] = useState<VideoEncoding | null>(null)
  useEffect(() => {
    let live = true
    void window.conduit.studioEncoder?.().then(e => live && setEncoding(e), () => undefined)
    return () => {
      live = false
    }
  }, [])
  const set = async (next: boolean) => {
    setBusy(true)
    try {
      onChange(await window.conduit.setStudioOn(next))
    } finally {
      setBusy(false)
    }
  }
  const pickEncoder = async (preference: EncoderPreference) => {
    setBusy(true)
    try {
      // a failed save leaves the shown encoder as it was, instead of an unhandled rejection
      const next = await window.conduit.setStudioEncoder(preference).catch(() => null)
      if (next) setEncoding(next)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="settings-group">
      <h2>{t('CollaborativeIA Studio')}</h2>
      <dl className="settings-card">
        <dt data-setting="browser.studio">{t('Direct videos your agents make')}</dt>
        <dd>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={e => void set(e.target.checked)} />
            {t('Use CollaborativeIA Studio')}
          </label>
          <p className="meta">
            {t('Watch an agent’s scenes and clips live, point at a frame, and send changes together. Agents on this computer join it over MCP. Off, nothing of it runs.')}
          </p>
          {on ? (
            <p className="meta">
              <button className="link" onClick={() => window.conduit.openStudio()}>{t('Open Studio')}</button>
            </p>
          ) : null}
        </dd>
        <dt data-setting="browser.studio-encoder">{t('Video encoding')}</dt>
        <dd>
          <select
            aria-label={t('Video encoding')}
            value={encoding?.preference ?? 'auto'}
            disabled={busy || !encoding}
            onChange={e => void pickEncoder(e.target.value as EncoderPreference)}
          >
            <option value="auto">{t('Auto (GPU when available)')}</option>
            <option value="gpu">{t('GPU (NVENC)')}</option>
            <option value="cpu">{t('CPU (libx264)')}</option>
          </select>
          {encoding ? <p className="meta">{t('Encoding with {encoder}', { encoder: encoding.encoder })}</p> : null}
          {encoding?.reason ? <p className="meta">{t('Falling back to CPU encoding: {reason}', { reason: encoding.reason })}</p> : null}
        </dd>
      </dl>
    </section>
  )
}
