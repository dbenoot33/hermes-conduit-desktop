import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import { inSelectMenu } from './Select'

/** Keep the editor outside Settings' layout and stacking context. Device invitations
 * nest over it; the shared confirmation dialog and Select have their own portals. */
export function OwnerGuestSheet({ title, working, done, onClose, children }: {
  title: string
  working: boolean
  done: boolean
  onClose: () => void
  children: ReactNode
}) {
  const panel = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement
    const sheet = panel.current!
    const first = sheet.querySelector<HTMLElement>('input.input-ask-field') ?? sheet.querySelector<HTMLElement>('header button:not([disabled])')
    ;(first ?? sheet).focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || inSelectMenu(event) || document.querySelector('.dialog-backdrop')) return
      const sheet = panel.current
      const stack = document.querySelectorAll('.guest-owner-sheet')
      if (!sheet || sheet !== stack[stack.length - 1]) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!working) onClose()
      } else if (event.key === 'Tab') {
        const controls = sheet.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], [tabindex="0"]')
        const first = controls[0], last = controls[controls.length - 1]
        if (!sheet.contains(document.activeElement) || document.activeElement === sheet || document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault()
          ;((event.shiftKey ? last : first) ?? sheet).focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, working])

  return createPortal(
    <div className="shortcuts-backdrop guest-owner-backdrop" onClick={event => {
      event.stopPropagation()
      if (event.target === event.currentTarget && !working) onClose()
    }}>
      <div ref={panel} className="shortcuts-sheet link-sheet guest-owner-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
        <header>
          <button type="button" className="link" onClick={onClose} disabled={working}>{done ? t('Done') : t('Cancel')}</button>
          <h2>{title}</h2>
        </header>
        <div className="guest-owner-body">{children}</div>
      </div>
    </div>, document.body
  )
}
