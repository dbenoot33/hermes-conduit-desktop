import { t } from '@shared/i18n'
import type { Divider } from '../state/terminalPanes'

export function TerminalDivider({ divider: { node, box }, change }: { divider: Divider; change: (ratio: number) => void }) {
  const vertical = node.axis === 'right'
  const left = box.x + (vertical ? node.ratio * box.width : 0)
  const top = box.y + (vertical ? 0 : node.ratio * box.height)
  const resize = (value: number) => change(Math.min(.8, Math.max(.2, value)))
  return <div className="terminal-divider" role="separator" tabIndex={0} aria-label={t('Resize panes')}
    aria-valuenow={Math.round(node.ratio * 100)} aria-valuemin={20} aria-valuemax={80}
    aria-orientation={vertical ? 'vertical' : 'horizontal'}
    style={{ left: left + '%', top: top + '%', width: vertical ? 8 : box.width + '%', height: vertical ? box.height + '%' : 8 }}
    onPointerDown={e => {
      if (e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
    }}
    onPointerMove={e => {
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
      const rect = e.currentTarget.parentElement!.getBoundingClientRect()
      const x = (e.clientX - rect.left) / rect.width * 100
      const y = (e.clientY - rect.top) / rect.height * 100
      resize(vertical ? (x - box.x) / box.width : (y - box.y) / box.height)
    }}
    onDoubleClick={() => change(.5)}
    onKeyDown={e => {
      if (e.key === (vertical ? 'ArrowRight' : 'ArrowDown')) resize(node.ratio + .05)
      else if (e.key === (vertical ? 'ArrowLeft' : 'ArrowUp')) resize(node.ratio - .05)
      else return
      e.preventDefault()
    }} />
}
