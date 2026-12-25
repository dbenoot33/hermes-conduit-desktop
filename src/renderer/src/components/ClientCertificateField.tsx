import { useState } from 'react'
import type { ClientCertificate, ClientCertificateCard, ClientCertificateFile } from '@shared/ipc'
import { t } from '@shared/i18n'

/** "Expires 12 March 2027", or that it has, in the person's own date format. */
export function certificateDates(card: Pick<ClientCertificateCard, 'expires'>, now = Date.now()): string {
  const at = new Date(card.expires)
  if (Number.isNaN(at.getTime())) return ''
  const date = at.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })
  return at.getTime() < now ? t('Expired {date}', { date }) : t('Expires {date}', { date })
}

/**
 * Proxy sign-in's client certificate (mTLS), after the phone's Client
 * certificate row: choose a .p12, .pfx or PEM file, give its password when
 * it has one, and see who it names and until when. `value` undefined keeps
 * `saved` (Connection Setup's), null takes it off.
 */
export function ClientCertificateField({
  value,
  saved,
  onChange,
  disabled
}: {
  value: ClientCertificate | null | undefined
  saved?: ClientCertificateCard
  onChange: (value: ClientCertificate | null | undefined) => void
  disabled?: boolean
}) {
  const [files, setFiles] = useState<ClientCertificateFile[] | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const shown: ClientCertificateCard | undefined = value ?? (value === undefined ? saved : undefined)

  async function read(chosen?: ClientCertificateFile[], secret?: string) {
    setReading(true)
    setError(null)
    let result: Awaited<ReturnType<typeof window.conduit.readClientCertificate>>
    try {
      result = await window.conduit.readClientCertificate(chosen, secret)
    } catch {
      setError(t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.'))
      setFiles(null)
      setPassphrase('')
      return
    } finally {
      setReading(false)
    }
    if (!result) return
    if (result.ok) {
      setFiles(null)
      setPassphrase('')
      onChange(result.certificate)
      return
    }
    setError(result.error)
    const retry = result.reason === 'passphrase' && result.files.length > 0
    setFiles(retry ? result.files : null)
    // A password typed for this file isn't offered to the next one.
    if (!retry) setPassphrase('')
  }

  return (
    <div className="client-certificate" role="group" aria-label={t('Client certificate')}>
      <div className="client-certificate-title">{t('Client certificate')}</div>
      <p className="hint">{t('For a proxy that asks for a client certificate (mTLS). CollaborativeIA presents it only to this address, over HTTPS.')}</p>
      {shown ? (
        <div className="client-certificate-card">
          <div className="client-certificate-name">{shown.subject}</div>
          <div className="hint">
            {[shown.issuer ? t('Issued by {name}', { name: shown.issuer }) : '', certificateDates(shown)].filter(Boolean).join(' · ')}
          </div>
        </div>
      ) : null}
      {files ? (
        <div className="client-certificate-password">
          <label className="field">
            {t('Certificate password')}
            <input
              type="password"
              autoFocus
              value={passphrase}
              onChange={e => setPassphrase(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void read(files, passphrase)
                }
              }}
            />
          </label>
          <div className="client-certificate-actions">
            <button className="secondary" type="button" disabled={disabled || reading || !passphrase} onClick={() => void read(files, passphrase)}>
              {t('Open')}
            </button>
            <button className="link-button" type="button" disabled={reading} onClick={() => { setFiles(null); setPassphrase(''); setError(null) }}>
              {t('Cancel')}
            </button>
          </div>
        </div>
      ) : null}
      {error ? <div className="error-text" role="alert">{error}</div> : null}
      {!files ? (
        <div className="client-certificate-actions">
          <button className="secondary" type="button" disabled={disabled || reading} onClick={() => void read()}>
            {shown ? t('Choose Another…') : t('Choose Certificate…')}
          </button>
          {shown ? (
            <button className="link-button" type="button" disabled={disabled || reading} onClick={() => onChange(saved ? null : undefined)}>
              {t('Remove')}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
