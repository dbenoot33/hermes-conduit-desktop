import { useRef, useState } from 'react'
import type { Terminal } from '@xterm/xterm'
import { t } from '@shared/i18n'
import { findTerminalMatch } from '../state/terminalSearch'
import { Icon } from './icons'
import '../styles/terminalTabs.css'

// Find unmounts when a tab changes. Its highlight lives on the xterm instance
// until another selection (even the same words selected again) replaces it.
const highlights = new WeakMap<Terminal, {
  buffer: 'normal' | 'alternate'
  range: NonNullable<ReturnType<Terminal['getSelectionPosition']>>
  text: string
  release: () => void
}>()

/**
 * The inline scrollback search shared by the folder Code tab bar and the resume
 * screen (which draws no tab bar of its own). Search reads the terminal's
 * buffer only; it never sends input to the shell.
 */
export function TerminalSearchForm({ terminal, onClose, query: held, onQueryChange }: {
  terminal: Terminal | undefined
  onClose: () => void
  /** A tab bar may keep the query across closing and reopening search. */
  query?: string
  onQueryChange?: (query: string) => void
}) {
  const [own, setOwn] = useState('')
  const query = held ?? own
  const change = (value: string) => { if (held === undefined) setOwn(value); onQueryChange?.(value) }
  const [miss, setMiss] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  function find(backwards: boolean) {
    if (!terminal || !query) return
    const old = highlights.get(terminal)
    old?.release()
    const found = findTerminalMatch(terminal, query, backwards)
    const range = terminal.getSelectionPosition()
    const buffer = terminal.buffer.active.type
    if (found && range) {
      const release = () => {
        subscription.dispose()
        highlights.delete(terminal)
      }
      const subscription = terminal.onSelectionChange(release)
      highlights.set(terminal, { buffer, range, text: terminal.getSelection(), release })
    }
    // Scrollback or a buffer change can invalidate the original range.
    if (!found && old?.buffer === buffer && range &&
      range.start.x === old.range.start.x && range.start.y === old.range.start.y &&
      range.end.x === old.range.end.x && range.end.y === old.range.end.y &&
      terminal.getSelection() === old.text) terminal.clearSelection()
    setMiss(!found)
    input.current?.focus()
  }
  return (
    <form className="terminal-inline" onSubmit={event => { event.preventDefault(); find(false) }}>
      <input ref={input} onFocus={event => event.target.select()} type="search" aria-label={t('Search')} placeholder={t('Search')} autoFocus value={query}
        onChange={event => { change(event.target.value); setMiss(false) }}
        onKeyDown={event => { if (event.key === 'Enter' && event.shiftKey) { event.preventDefault(); find(true) } }} />
      {miss && <span role="status">{t('No matches')}</span>}
      <button className="terminal-action" type="button" aria-label={t('Previous match')} title={t('Previous match')} onClick={() => find(true)}><Icon name="chevronUp" /></button>
      <button className="terminal-action" aria-label={t('Next match')} title={t('Next match')}><Icon name="chevronDown" /></button>
      <button className="terminal-action" type="button" aria-label={t('Close')} onClick={onClose}>×</button>
    </form>
  )
}
