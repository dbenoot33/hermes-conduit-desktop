import { t } from '@shared/i18n'
import '../styles/terminalTabs.css'

/** Terminal text size: smaller, reset and larger. Clamping stays with the owner (9–32 px). */
export function TerminalZoomControls({ font, onChange }: {
  font: number
  onChange: (font: number) => void
}) {
  return (
    <div className="terminal-tools">
      <button className="terminal-action" title={t('Zoom Out')} aria-label={t('Zoom Out')} onClick={() => onChange(font - 1)}>−</button>
      <button className="terminal-action" title={t('Reset')} aria-label={t('Reset')} onClick={() => onChange(12.5)}>{font}px</button>
      <button className="terminal-action" title={t('Zoom In')} aria-label={t('Zoom In')} onClick={() => onChange(font + 1)}>+</button>
    </div>
  )
}
