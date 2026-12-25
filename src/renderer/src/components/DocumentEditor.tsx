import { useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { formatDocument, type DocumentFormat } from '../state/documentFormat'
import { insertTwoSpaces, isIndentTab } from '../state/editorTab'
import { Markdown } from './Markdown'

/** Live formatting and a safe preview; the original Markdown remains the source of truth. */
export function DocumentEditor({
  name,
  draft,
  onChange,
  onSave
}: {
  name: string
  draft: string
  onChange: (draft: string) => void
  onSave?: () => void
}) {
  const [preview, setPreview] = useState(true)
  const field = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<{ start: number; end: number } | null>(null)
  useLayoutEffect(() => {
    if (!selection.current || !field.current) return
    const { start, end } = selection.current
    selection.current = null
    field.current.focus()
    field.current.setSelectionRange(start, end)
  }, [draft])
  const formatting = (kind: DocumentFormat) => {
    const open = field.current
    if (!open) return
    const next = formatDocument(draft, open.selectionStart, open.selectionEnd, kind)
    // Nothing to change (a line already marked): the selection stays as it was.
    if (next.text === draft) {
      open.focus()
      return
    }
    selection.current = next
    onChange(next.text)
  }
  const buttons = [
    ['heading', t('Heading')],
    ['bold', t('Bold')],
    ['italic', t('Italic')],
    ['link', t('Link')],
    ['list', t('Bulleted list')],
    ['table', t('Table')]
  ] as const
  return (
    <section className="document-editor" aria-label={t('Markdown document editor')}>
      <div className="document-editor-format" role="group" aria-label={t('Formatting')}>
        {buttons.map(([kind, label]) => (
          <button type="button" key={kind} className="secondary" onMouseDown={e => e.preventDefault()} onClick={() => formatting(kind)}>{label}</button>
        ))}
        <button type="button" className="secondary" aria-pressed={preview} onClick={() => setPreview(on => !on)}>{t('Live preview')}</button>
      </div>
      <div className={preview ? 'document-editor-panes split' : 'document-editor-panes'}>
        <textarea
          className="ws-editor"
          ref={field}
          aria-label={name}
          value={draft}
          spellCheck={false}
          autoFocus
          onChange={e => onChange(e.currentTarget.value)}
          onKeyDown={e => {
            if (isIndentTab(e)) {
              // Two spaces, as the Folder's plain editor indents (a nested list item).
              e.preventDefault()
              const el = e.currentTarget
              const next = insertTwoSpaces(draft, el.selectionStart, el.selectionEnd)
              selection.current = { start: next.caret, end: next.caret }
              onChange(next.draft)
              return
            }
            if (!(e.metaKey || e.ctrlKey) || e.altKey || e.nativeEvent.isComposing) return
            switch (e.key.toLowerCase()) {
              case 's':
                e.preventDefault()
                onSave?.()
                break
              case 'b':
                e.preventDefault()
                formatting('bold')
                break
              case 'i':
                e.preventDefault()
                formatting('italic')
                break
            }
          }}
        />
        {preview ? (
          <div className="ws-markdown document-editor-preview" role="region" aria-label={t('Document preview')} tabIndex={0}>
            {/* No Conduit directives, context actions, or automatic remote image requests in a changing draft. */}
            <Markdown sent text={draft} />
          </div>
        ) : null}
      </div>
    </section>
  )
}
