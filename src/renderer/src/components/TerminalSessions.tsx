import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import {
  readShortcuts, saveShortcut, singleLine, tmuxAttachCommand, tmuxCommand, terminalCommands, validShortcut,
  type Sessions, type SessionAction, type Shortcut
} from '../state/terminalSessions'
import type { TerminalRow } from '../state/terminals'
import { useListMotion } from '../state/listMotion'
import { PaneAway } from './KeptPane'
import { Icon } from './icons'

type Props = {
  start: () => void
  available: boolean
  rows: TerminalRow[]
  scope: string | null
  sessions: Sessions
  change: (id: string, action: SessionAction) => void
  resume: (id: string) => void
  refresh: () => void
  busy: boolean
  active: string | null
  connection?: object
  connected: Map<string, (text: string) => boolean>
  onInserted: () => void
}

export function TerminalSessions({ start, available: ready, rows, scope, sessions, change, resume, refresh, busy, active, connection, connected, onInserted }: Props) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('main')
  const tmux = tmuxCommand(name)
  const [existing, setExisting] = useState('')
  const attach = tmuxAttachCommand(existing)
  const attachLabel = t('Attach to an existing tmux session')
  const [query, setQuery] = useState('')
  const [custom, setCustom] = useState<Shortcut[]>([])
  const [draft, setDraft] = useState<(Shortcut & { index: number; original: Shortcut[] }) | null>(null)
  const [note, setNote] = useState('')
  const away = useContext(PaneAway)
  const bar = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLElement>(null)
  // A pinned or hidden terminal glides to its new group.
  useListMotion(panel)
  const target = useRef<((text: string) => boolean) | undefined>(undefined)
  const ids = rows.map(row => row.id)
  const { recent, pinned, hidden } = sessions
  const available = recent.filter(id => ids.includes(id) && !hidden.includes(id))
  const last = available.find(id => !rows.find(row => row.id === id)?.exited)
  const missing = [...new Set([...pinned, ...recent])].filter(id => !ids.includes(id) && !hidden.includes(id))
  const mac = window.conduit.platform === 'darwin'
  const shortcut = mac ? '⌘⇧T' : 'Ctrl+Alt+T'
  const pickerKey = mac ? '⌘⇧O' : 'Ctrl+Shift+O'
  const select = (id: string) => { setOpen(false); resume(id) }
  const groups: [string, string[]][] = [
    [t('Pinned'), pinned.filter(id => !hidden.includes(id))],
    [t('Recent'), available.filter(id => !pinned.includes(id))],
    [t('Other'), ids.filter(id => !recent.includes(id) && !pinned.includes(id) && !hidden.includes(id))],
    [t('Hidden'), hidden]
  ]
  const matches = (text: string) => text.toLowerCase().includes(query.trim().toLowerCase())
  const show = () => {
    // Bind insert to the specific open socket, not whichever tab is selected later.
    target.current = active ? connected.get(active) : undefined
    setQuery('')
    setExisting('')
    // Reopening refreshes the list, but only Save or Cancel finishes an edit.
    setCustom(readShortcuts(scope))
    if (!draft) setNote('')
    setOpen(true)
  }
  function cancelEdit() {
    setCustom(readShortcuts(scope))
    setDraft(null)
    setNote('')
  }
  function save(index: number, next?: Shortcut) {
    // Compare against the row at edit time, even after another window changed it.
    const items = saveShortcut(scope, draft?.original ?? custom, index, next)
    if (items === 'changed') {
      // Retain an edit and its original target even if Save is pressed twice.
      if (!draft) setCustom(readShortcuts(scope))
      setNote(t('Shortcuts changed in another window. Your change wasn’t saved.'))
      return
    }
    if (!items) { setNote(t('Couldn’t save that. Try again.')); return }
    setCustom(items)
    setDraft(null)
    setNote('')
    setQuery('')
  }
  // A fresh sign-in at the same host can keep this drawer mounted.
  useLayoutEffect(() => { setDraft(null) }, [connection, scope])

  // Invalidate even a round trip back to the original pane while Sessions is open.
  useEffect(() => { target.current = undefined }, [active, scope, connection, away])

  const selected = ready && !busy && !away && rows.some(row => row.id === active && !row.exited)
  function canInsert() {
    return selected && active && target.current && target.current === connected.get(active)
  }
  function insert(command: string) {
    if (!canInsert() || !singleLine(command) || !target.current?.(command)) {
      setNote(t('This terminal is no longer running.'))
      return
    }
    setOpen(false)
    onInserted()
  }

  useEffect(() => {
    if (away) { setOpen(false); return }
    const drawer = bar.current?.closest<HTMLElement>('.bench-drawer')
    if (!drawer) return
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || !(event.target instanceof Node) || !drawer.contains(event.target)) return
      if (open && event.key === 'Escape') {
        if (draft) cancelEdit()
        else { setOpen(false); toggle.current?.focus() }
      } else if (event.key.toLowerCase() === 'o' && event.shiftKey && !event.altKey && (mac
        ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
        if (!event.repeat && !open) show()
      } else if (event.key.toLowerCase() === 't' && (mac
        ? event.metaKey && event.shiftKey && !event.ctrlKey && !event.altKey
        : event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey && !event.getModifierState('AltGraph'))) {
        if (last && !busy && !event.repeat && (!open || !draft)) select(last)
      } else return
      event.preventDefault()
      event.stopImmediatePropagation()
    }
    const outside = (event: Event) => {
      if (!bar.current?.contains(event.target as Node)) setOpen(false)
    }
    // Run ahead of the tab strip's new-terminal shortcut even with no open tabs.
    drawer.addEventListener('keydown', keys, true)
    document.addEventListener('pointerdown', outside, true)
    return () => {
      drawer.removeEventListener('keydown', keys, true)
      document.removeEventListener('pointerdown', outside, true)
    }
  })

  const controls = (command: string, copyOnly = false) => <>
    <button className="terminal-action" data-result onClick={() => { window.conduit.copyText(command); setNote(t('Copied')) }}>{t('Copy')}</button>
    <button className="terminal-action" disabled={copyOnly || !canInsert()} onClick={() => insert(command)}>{t('Insert')}</button>
  </>
  return <div ref={bar} className="terminal-sessions">
    <div className="terminal-tools">
      <button className="terminal-action" ref={toggle} aria-expanded={open} title={t('Sessions') + ' · ' + pickerKey}
        onClick={() => open ? setOpen(false) : show()}>
        {t('Sessions')} <Icon name={open ? 'chevronUp' : 'chevronDown'} />
      </button>
      <button className="terminal-action" disabled={!ready || busy} onClick={() => { setOpen(false); start() }}>
        + {t('New Session')}
      </button>
      <button className="terminal-action" title={t('Resume last terminal') + ' · ' + shortcut} disabled={!last || busy}
        onClick={() => last && select(last)}>{t('Resume last terminal')}</button>
    </div>
    {open && <section ref={panel} className="session-list" aria-label={t('Sessions')}>
      <div className="session-line">
        <input type="search" autoFocus placeholder={t('Search')} aria-label={t('Search')} value={query} onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing || !query.trim() || draft || e.repeat) return
            e.preventDefault()
            bar.current?.querySelector<HTMLButtonElement>('[data-result]:not(:disabled)')?.click()
          }} />
        <button className="terminal-action" disabled={busy} onClick={refresh}>{t('Refresh')}</button>
        <button className="terminal-action" aria-label={t('Close')} onClick={() => { setOpen(false); toggle.current?.focus() }}>×</button>
      </div>
      {note && <span role="status">{note}</span>}
      {groups.map(([title, group]) => {
        const items = group.map(id => rows.find(row => row.id === id)).filter((row): row is TerminalRow => !!row && matches(row.title))
        return items.length ? <div key={title}>
          <h4>{title}</h4>
          {items.map(row => {
            const id = row.id
            const isPinned = pinned.includes(id)
            const isHidden = hidden.includes(id)
            const label = isHidden ? t('Restore terminal') : sessions.closed.includes(id) ? t('Reopen') : t('Open')
            return <div className="session-line" data-motion-key={id} key={id} role="group" aria-label={row.title}>
              <button className="terminal-action session-title" data-result disabled={busy || row.exited} onClick={() => select(id)} title={row.title}>
                <span>{row.title}</span><small>{row.exited ? t('Ended') : label}</small>
              </button>
              {!isHidden && <button className="terminal-action" onClick={() => change(id, isPinned ? 'unpin' : 'pin')}>{isPinned ? t('Unpin') : t('Pin')}</button>}
              {!isHidden && <button className="terminal-action" disabled={busy} onClick={() => change(id, 'hide')}>{t('Hide terminal')}</button>}
              {(isPinned || recent.includes(id)) && <button className="terminal-action" onClick={() => change(id, 'forget')}>{t('Forget shortcut')}</button>}
            </div>
          })}
        </div> : null
      })}
      {missing.some(matches) && <div>
        <h4>{t('Not connected')}</h4>
        <p>{t('A shell can outlive CollaborativeIA. A Hermes restart can end it.')}</p>
        {missing.filter(matches).map(id => <div key={id} className="session-line">
          <code>{id}</code>
          <button className="terminal-action" onClick={() => change(id, 'forget')}>{t('Forget shortcut')}</button>
        </div>)}
      </div>}
      <div className="session-line">
        <h4>{t('Shortcuts')}</h4>
        <button className="terminal-action" disabled={!!draft || !scope || custom.length >= 32}
          onClick={() => setDraft({ original: custom, index: custom.length, label: '', command: '' })}>+ {t('Add')}</button>
      </div>
      {draft && <form onSubmit={e => {
        e.preventDefault()
        if (!validShortcut(draft)) return
        save(draft.index, { label: draft.label.trim(), command: draft.command })
      }}>
        <p>{t('Saved as plain text on this device. Never enter secrets.')}</p>
        <input autoFocus aria-label={t('Name')} placeholder={t('Name')} maxLength={80} value={draft.label} onChange={e => setDraft({ ...draft, label: e.target.value })} />
        <textarea aria-label={t('Command')} placeholder={t('Command')} spellCheck={false} autoComplete="off" rows={2} value={draft.command}
          onChange={e => setDraft({ ...draft, command: e.target.value })} />
        {draft.command && !singleLine(draft.command) && <p role="alert">{t('Use a single line without control characters.')}</p>}
        <button className="terminal-action" disabled={!validShortcut(draft)}>{t('Save')}</button>
        <button className="terminal-action" type="button" onClick={cancelEdit}>{t('Cancel')}</button>
      </form>}
      {custom.map(({ label, command }, index) => matches(label + ' ' + command) && <div className="session-line" key={index}>
        <span className="session-custom">{label}<code>{command}</code></span>
        {controls(command)}
        <button className="terminal-action" disabled={!!draft} onClick={() => setDraft({ original: custom, index, label, command })}>{t('Edit')}</button>
        <button className="terminal-action" disabled={!!draft} onClick={() => save(index)}>{t('Delete')}</button>
      </div>)}
      {matches(attachLabel + ' tmux attach-session') && <div role="group" aria-label={attachLabel}>
        <h4>{attachLabel}</h4>
        <textarea rows={1} aria-label={attachLabel} value={existing} placeholder={t('Name')}
          autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="off"
          aria-invalid={!!existing && !attach} onChange={e => setExisting(e.target.value)} />
        {existing && !attach && <p role="alert">{t('Enter a plain session name (1–64 letters A–Z, digits, _ or -). Avoid device names.')}</p>}
        {attach && <div className="session-line">
          <code>{attach}</code>
          {controls(attach, !scope || !connection)}
        </div>}
      </div>}
      <h4>{t('Copy Command')}</h4>
      {terminalCommands.filter(matches).map(command => <div key={command} className="session-line">
        <code>{command}{command.endsWith(' ') ? '‹' + t('Name') + '›' : ''}</code>
        {controls(command)}
      </div>)}
      {matches('tmux new-session -A -s ' + name) && <>
        <p>{t('Start or rejoin a named session if tmux is installed on the host.')}</p>
        <div className="session-line">
          <code>tmux new-session -A -s</code>
          <input aria-label={'tmux · ' + t('Name')} maxLength={64} value={name} aria-invalid={!tmux}
            onChange={e => setName(e.target.value)} />
          {tmux && controls(tmux)}
        </div>
      </>}
    </section>}
  </div>
}
