import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { inSelectMenu } from './Select'
import { OverWindow } from './OverWindow'

/**
 * A long paste, opened from its chip in the composer to read and edit before
 * it's sent, as the phone's sheet does: Done (or Esc) keeps the edits as the
 * attachment, Paste as text puts the words back in the message, and a paste
 * with its words cleared is removed. `readOnly` shows it to read and select
 * only, while the composer takes no changes.
 */
export function PastedTextEditor({
  text,
  readOnly,
  onDone,
  onInsert
}: {
  text: string
  readOnly?: boolean
  /** Closed: the words as they now are. */
  onDone: (text: string) => void
  /** Paste as text: the words go in the message and the attachment goes. */
  onInsert: (text: string) => void
}) {
  const [draft, setDraft] = useState(text)
  const latest = useRef(draft)
  latest.current = draft
  const done = useRef(onDone)
  done.current = onDone
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    // The start of the paste, not its end, is what's read first.
    const el = area.current
    if (!el) return
    el.focus()
    el.setSelectionRange(0, 0)
    el.scrollTop = 0
  }, [])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        done.current(latest.current)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
  const name = t('Pasted text')
  return (
    <OverWindow>
      <div className="page-full file-viewer pasted-text-editor" role="dialog" aria-modal="true" aria-label={name}>
        <div className="page-full-head">
          <span className="page-preview-name">{name}</span>
          {readOnly ? null : (
            <button className="secondary" onClick={() => onInsert(draft)}>
              {t('Paste as text')}
            </button>
          )}
          <button className="secondary" onClick={() => onDone(draft)}>
            {t('Done')}
          </button>
        </div>
        <textarea
          ref={area}
          className="file-viewer-text pasted-text-area"
          aria-label={name}
          value={draft}
          readOnly={readOnly}
          spellCheck={false}
          onChange={event => setDraft(event.target.value)}
        />
      </div>
    </OverWindow>
  )
}
