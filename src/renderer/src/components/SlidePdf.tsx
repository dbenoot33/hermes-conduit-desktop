import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { SlidePdfPrepared } from '@shared/slidePdf'
import { usePageTheme } from '../state/pageTheme'
import { HeldButton } from './HeldButton'

/** A visual copy of this loaded version, without asking the host for another page. */
export function SlidePdfButton({ html, onCovered }: { html: string; onCovered: (open: boolean) => void }) {
  const theme = usePageTheme()
  const dialog = useRef<HTMLDialogElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const request = useRef<string | null>(null)
  const [result, setResult] = useState<SlidePdfPrepared | null>(null)
  const [index, setIndex] = useState(0)
  const [preview, setPreview] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [open, setOpen] = useState(false)

  function cancel() {
    const id = request.current
    request.current = null
    if (id) void window.conduit.cancelSlidePdf(id).catch(() => undefined)
  }
  useEffect(() => () => {
    cancel()
    onCovered(false)
  }, [onCovered])
  useEffect(() => {
    let alive = true
    const id = request.current
    if (!open || !id || result?.kind !== 'ready') return
    setPreview(null)
    void window.conduit.previewSlidePdf(id, index).then(picture => {
      if (alive && request.current === id) {
        setPreview(picture)
        if (!picture) setError(t('This preview is gone. Close it and export the PDF again.'))
      }
    }, () => alive && setError(t('This preview is gone. Close it and export the PDF again.')))
    return () => { alive = false }
  }, [index, open, result])

  function close() {
    cancel()
    setOpen(false)
    setSaving(false)
    setResult(null)
    setPreview(null)
    setError('')
    onCovered(false)
    button.current?.focus({ preventScroll: true })
  }
  async function prepare() {
    if (request.current) return
    const id = crypto.randomUUID()
    request.current = id
    setOpen(true)
    setIndex(0)
    setResult(null)
    setError('')
    setPreview(null)
    onCovered(true)
    dialog.current?.showModal()
    try {
      const next = await window.conduit.prepareSlidePdf({ id, html, theme })
      if (request.current !== id) return
      setResult(next)
      if (next.kind !== 'ready') request.current = null
    } catch {
      if (request.current === id) {
        request.current = null
        setResult({ kind: 'failed' })
      }
    }
  }
  async function save() {
    const id = request.current
    if (!id || saving || !preview || result?.kind !== 'ready') return
    setSaving(true)
    setError('')
    try {
      const saved = await window.conduit.saveSlidePdf(id)
      if (request.current !== id) return
      if (saved === 'saved') dialog.current?.close()
      else if (saved === 'expired') {
        setPreview(null)
        setError(t('This preview is gone. Close it and export the PDF again.'))
      }
      else if (saved === 'failed') setError(t("Couldn't save the file. Try again."))
    } catch {
      if (request.current === id) setError(t("Couldn't save the file. Try again."))
    } finally {
      if (request.current === id) setSaving(false)
    }
  }
  const failed = result && result.kind !== 'ready'
  const ready = result?.kind === 'ready'
  const note = failed && (result.kind === 'unsupported'
    ? t('Only self-contained static slides can be saved as a visual PDF.')
    : result.kind === 'too-large' ? t('This slide deck does not fit the PDF size limits.')
      : result.kind === 'busy' ? t('Another PDF is being exported. Try again when it finishes.')
      : t("Couldn't save the file. Try again."))
  return (
    <>
      <button ref={button} className="secondary" onClick={() => void prepare()}>{t('Export PDF…')}</button>
      <dialog ref={dialog} className="slide-pdf-preview" aria-label={t('Export PDF…')} onClose={close}
        onCancel={event => { if (saving) event.preventDefault() }}>
        <div className="slide-pdf-head">
          <strong>{t('Preview')} · PDF</strong>
          <button className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>{t('Cancel')}</button>
          {ready ? <HeldButton className="primary" held={saving || !preview} onClick={() => void save()}>{saving ? t('Saving…') : t('Save a copy…')}</HeldButton> : null}
        </div>
        <p className="meta">{t('16:9 visual PDF. Slide designs are kept as images, not editable text.')}</p>
        {!result && <p role="status">{t('Preparing slide preview…')}</p>}
        {note && <p role="alert">{failed && result.slide ? t('Slide') + ' ' + result.slide + ' · ' : ''}{note}</p>}
        {error && <p role="alert">{error}</p>}
        {ready && <>
          <div className="slide-pdf-image">{preview && <img src={preview} alt={t('Slide') + ' ' + (index + 1)} />}</div>
          <div className="slide-pdf-controls">
            <HeldButton className="secondary" held={saving || index <= 0} onClick={() => setIndex(n => n - 1)} aria-label={t('Previous slide')}>←</HeldButton>
            <span role="status">{index + 1} / {result.count}</span>
            <HeldButton className="secondary" held={saving || index + 1 >= result.count} onClick={() => setIndex(n => n + 1)} aria-label={t('Next slide')}>→</HeldButton>
          </div>
        </>}
      </dialog>
    </>
  )
}
