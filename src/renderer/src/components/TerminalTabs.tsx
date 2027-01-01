import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { horizontalListSortingStrategy } from '@dnd-kit/sortable'
import type { Terminal } from '@xterm/xterm'
import { t } from '@shared/i18n'
import { reorder, type Axis } from '../state/terminalPanes'
import { SortableList, onlyHorizontal, reorderedIds, useSortableItem } from './Sortable'
import type { TerminalRow } from '../state/terminals'
import { PaneAway } from './KeptPane'
import '../styles/terminalTabs.css'
import { TerminalScrollButtons } from './TerminalScrollButtons'
import { TerminalSearchForm } from './TerminalSearchForm'
import { TerminalZoomControls } from './TerminalZoomControls'
import { Icon } from './icons'

type Props = {
  rows: TerminalRow[]
  active: string
  panes: string[]
  zoomed: boolean
  font: number
  busy: boolean
  available: boolean
  drawer: RefObject<HTMLElement | null>
  clients: Map<string, Terminal>
  connected: (id: string) => boolean
  pick: (id: string) => void
  order: (ids: string[]) => void
  rename: (row: TerminalRow, title: string) => Promise<boolean>
  local: (id: string, action: 'hide' | 'close') => void
  close: (row: TerminalRow) => void
  start: (axis?: Axis) => void
  detach: () => void
  zoom: () => void
  resize: (font: number) => void
}

export function TerminalTabs({ rows, active, panes, zoomed, font, busy, available, drawer, clients,
  connected, pick, order, rename, local, close, start, detach, zoom, resize }: Props) {
  const away = useContext(PaneAway)
  type Panel = 'rename' | 'search' | 'close'
  const [pending, setPending] = useState<{ id: string; kind: Panel; token?: number } | null>(null)
  // Each rename form has its own token, so a late answer only closes the form it came from.
  const formToken = useRef(0)
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  // A focus change must never redirect a destructive action or a rename.
  const panel = pending?.id === active ? pending.kind : null
  const setPanel = (kind: Panel | null, id = active) => setPending(kind ? { kind, id } : null)
  const [anchor, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const menu = anchor?.id === active ? anchor : null
  const [name, setName] = useState('')
  const [query, setQuery] = useState('')
  const [copied, setCopied] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const ids = rows.map(row => row.id)
  const index = ids.indexOf(active)
  const current = rows[index]!
  const mac = window.conduit.platform === 'darwin'
  const mod = mac ? '⌘' : 'Ctrl+Shift+'
  const split = panes.length > 1
  const zoomTitle = zoomed ? t('Restore panes') : t('Zoom pane')
  const focus = () => clients.get(active)?.focus()
  const activeRef = useRef(active)
  activeRef.current = active
  function dismiss() {
    setPanel(null)
    setMenu(null)
    setCopied(false)
  }
  function end() { dismiss(); focus() }
  // Chromium ignores focus while the destination xterm is still hidden.
  // Consume only this activation on the next commit. Arrow keys stay on the strip.
  const focusAfterPick = useRef<string | null>(null)
  useLayoutEffect(() => {
    const id = focusAfterPick.current
    focusAfterPick.current = null
    if (id === active && !away) clients.get(id)?.focus()
  })
  function select(id: string) {
    dismiss()
    focusAfterPick.current = id === active ? null : id
    pick(id)
    if (id === active) focus()
  }
  function step(items: string[], by: number) {
    select(items[(items.indexOf(active) + by + items.length) % items.length]!)
  }
  function move(to: number) {
    if (to >= 0 && to < ids.length) order(reorder(ids, active, to))
  }
  function edit(row: TerminalRow) {
    dismiss()
    pick(row.id)
    setName(row.title)
    setPending({ id: row.id, kind: 'rename', token: ++formToken.current })
  }
  function requestClose(row: TerminalRow) {
    if (busy) return
    dismiss()
    local(row.id, 'close')
  }
  function showMenu(id: string, x: number, y: number) {
    dismiss()
    pick(id)
    setMenu({ id, x, y })
  }
  function search() {
    dismiss()
    setPanel('search')
  }
  function copy() {
    const selection = clients.get(active)?.getSelection()
    if (selection) {
      window.conduit.copyText(selection)
      setCopied(true)
    }
  }
  useEffect(() => {
    strip.current?.querySelector<HTMLElement>('[aria-selected=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, index])
  useEffect(() => {
    if (away || (pending && !panel) || (anchor && !menu)) dismiss()
  }, [away, pending, panel, anchor, menu])
  useEffect(() => {
    if (!menu) return
    const element = menuRef.current!
    if (element.isConnected) element.showPopover?.()
    element.style.left = Math.max(6, Math.min(menu.x, window.innerWidth - element.offsetWidth - 8)) + 'px'
    element.style.top = Math.max(6, Math.min(menu.y, window.innerHeight - element.offsetHeight - 8)) + 'px'
    element.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const outside = (event: Event) => { if (!element.contains(event.target as Node)) setMenu(null) }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [menu])

  // Capture before xterm consumes a shortcut. Bare Ctrl chords always belong to the shell.
  useEffect(() => {
    const node = drawer.current
    if (!node || away) return
    const action = (event: Event) => {
      const key = (event as CustomEvent<string>).detail
      if (key === 'search') { if (panel !== 'rename') search() }
      else if (key === 'text-bigger') resize(font + 1)
      else if (key === 'text-smaller') resize(font - 1)
      else if (key === 'text-normal') resize(12.5)
      else return
      event.preventDefault()
    }
    const keys = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('.session-list')) return
      if (event.isComposing || event.defaultPrevented) return
      const key = event.key.toLowerCase()
      const modKey = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey && !event.metaKey
      if (key === 'escape' && (panel || menu)) end()
      else if (event.ctrlKey && key === 'tab' && panel !== 'rename') step(ids, event.shiftKey ? -1 : 1)
      else if (panel && panel !== 'search') return
      else if (modKey && key === 'd' && !(mac && event.altKey)) {
        if (available && !busy && !event.repeat && panes.length < 4) start((mac ? event.shiftKey : event.altKey) ? 'below' : 'right')
      } else if (!modKey || event.altKey) return
      else if (key === 't' && !(mac && event.shiftKey)) { if (available && !busy && !event.repeat) start() }
      else if (key === 'i') edit(current)
      else if (key === 'f') search()
      else if (key === 'enter' && event.shiftKey && split) zoom()
      else if (split && (event.code === 'BracketLeft' || event.code === 'BracketRight')) step(panes, event.code === 'BracketLeft' ? -1 : 1)
      else if (key === '+' || key === '=') resize(font + 1)
      else if (key === '-' || key === '_') resize(font - 1)
      else if (key === '0' || event.code === 'Digit0') resize(12.5)
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('terminal-menu', action)
    node.addEventListener('keydown', keys, true)
    return () => {
      node.removeEventListener('terminal-menu', action)
      node.removeEventListener('keydown', keys, true)
    }
  })

  function item(label: string, run: () => void, disabled = false, shortcut = '') {
    return <button className="terminal-action" type="button" disabled={disabled} onClick={() => { end(); run() }}>
      {label}{shortcut && <kbd>{shortcut}</kbd>}
    </button>
  }
  const cannotSplit = busy || !available || panes.length >= 4
  const splitRight = t('Split right')
  const splitBelow = t('Split below')
  const splitKey = mod + 'D'
  const belowKey = mac ? '⌘⇧D' : 'Ctrl+Shift+Alt+D'
  return <>
    <div className="terminal-bar">
      <div className="ws-tabs workspace-tabs bench-drawer-tabs" ref={strip}>
        <SortableList ids={ids} strategy={horizontalListSortingStrategy} modifiers={[onlyHorizontal]} onStart={dismiss}
          onMove={({ active: moved, over }) => { const next = reorderedIds(ids, moved.id, over?.id); if (next) order(next) }}>
        <div className="ws-tab-list" role={panel === 'rename' ? 'group' : 'tablist'} aria-label={t('Terminals')}>
          {rows.map((row, at) => {
            const on = active === row.id
            return <SortableTab key={row.id} id={row.id} disabled={panel === 'rename'}
              className={`ws-tab${on ? ' on' : ''}${row.exited ? ' ended' : ''}${split && panes.includes(row.id) ? ' grouped' : ''}`}
              onContextMenu={(x, y) => showMenu(row.id, x, y)}>
              {on && panel === 'rename' ? <form onSubmit={async e => {
                e.preventDefault()
                const token = pending?.token
                if (busy || !name.trim() || !await rename(row, name.trim())) return
                // Leave a panel or tab picked while the rename was out alone: only this form closes.
                const open = pendingRef.current
                if (open?.id !== row.id || open.kind !== 'rename' || open.token !== token) return
                setPending(null)
                if (activeRef.current === row.id) clients.get(row.id)?.focus()
              }}>
                <input aria-label={t('Rename')} autoFocus value={name} onFocus={e => e.target.select()}
                  onChange={e => setName(Array.from(e.target.value).slice(0, 80).join(''))} />
                <button className="terminal-action" disabled={busy || !name.trim()} title={t('Save')} aria-label={t('Save')}>✓</button>
                <button className="terminal-action" type="button" onClick={end} aria-label={t('Cancel')}>×</button>
              </form> : <>
                <button role={panel === 'rename' ? undefined : 'tab'} aria-selected={panel === 'rename' ? undefined : on} tabIndex={on ? 0 : -1} title={row.title + (row.exited ? ' · ' + t('Ended') : '')}
                  onClick={() => select(row.id)} onDoubleClick={() => edit(row)}
                  aria-keyshortcuts="F2 Delete Backspace"
                  onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
                  onAuxClick={e => { if (e.button === 1) { e.preventDefault(); requestClose(row) } }}
                  onKeyDown={e => {
                    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                      const by = e.key === 'ArrowLeft' ? -1 : 1
                      if (e.shiftKey) move(at + by)
                      else {
                        const next = (at + by + ids.length) % ids.length
                        pick(ids[next]!)
                        strip.current?.querySelectorAll<HTMLElement>('[role=tab]')[next]?.focus()
                      }
                    } else if (e.key === 'F2') edit(row)
                    else if (e.key === 'Delete' || e.key === 'Backspace') requestClose(row)
                    else return
                    e.preventDefault()
                  }}>
                  <Icon name="terminal" /><span className="ws-tab-title">{row.title}</span>
                </button>
                <button className="ws-tab-close" tabIndex={-1} aria-hidden="true" title={t('Close Tab')} onClick={() => requestClose(row)}
                  onMouseDown={e => { if (e.button === 1) e.preventDefault() }}
                  onAuxClick={e => { if (e.button === 1) { e.preventDefault(); requestClose(row) } }}>×</button>
              </>}
            </SortableTab>
          })}
        </div>
        </SortableList>
        <button className="ws-tab-new" disabled={!available || busy} aria-label={t('New Terminal')} title={t('New Terminal') + ' · ' + mod + 'T'} onClick={() => start()}>+</button>
      </div>
      <div className="terminal-tools">
        <button className="terminal-action" disabled={cannotSplit} aria-label={splitRight} title={splitRight + ' · ' + splitKey} onClick={() => start('right')}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M10 3v14"/></svg>
        </button>
        <button className="terminal-action" disabled={cannotSplit} aria-label={splitBelow} title={splitBelow + ' · ' + belowKey} onClick={() => start('below')}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M2 10h16"/></svg>
        </button>
        {split && <button className="terminal-action" aria-label={zoomTitle} title={zoomTitle} onClick={zoom}><Icon name={zoomed ? 'collapse' : 'maximize'} /></button>}
        <TerminalScrollButtons clients={clients} active={active} exited={current.exited} connected={connected} />
        <button className="terminal-action" aria-label={t('Search')} title={t('Search') + ' · ' + mod + 'F'} onClick={search}><Icon name="search" /></button>
        <button className="terminal-action" title={t('Terminal actions')} aria-label={t('Terminal actions')} aria-expanded={!!menu} onClick={e => {
          const r = e.currentTarget.getBoundingClientRect()
          showMenu(active, r.left, r.bottom)
        }}><Icon name="more" /></button>
      </div>
    </div>
    {menu && <div ref={menuRef} popover="manual" className="terminal-menu" role="group" aria-label={t('Terminal actions')}>
      {item(t('New Terminal'), () => start(), !available || busy, mod + 'T')}
      {item(t('Rename'), () => edit(current), busy, mod + 'I')}
      {item(t('Reset name'), () => void rename(current, current.root.split('/').filter(Boolean).at(-1) || current.root), busy || !current.root)}
      {item(t('Move left'), () => move(index - 1), index === 0)}
      {item(t('Move right'), () => move(index + 1), index === ids.length - 1)}
      <hr />
      {item(splitRight, () => start('right'), cannotSplit, splitKey)}
      {item(splitBelow, () => start('below'), cannotSplit, belowKey)}
      {split && <>
        {item(zoomTitle, zoom, false, mac ? '⌘⇧↩' : 'Ctrl+Shift+Enter')}
        {item(t('Previous pane'), () => step(panes, -1), false, mod + '[')}
        {item(t('Next pane'), () => step(panes, 1), false, mod + ']')}
        {item(t('Move to its own tab'), detach)}
      </>}
      <hr />
      {item(t('Search'), search, false, mod + 'F')}
      {item(t('Move to Bottom'), () => clients.get(active)?.scrollToBottom())}
      {item(t('Select All'), () => clients.get(active)?.selectAll())}
      {item(t('Copy'), copy, !clients.get(active)?.hasSelection())}
      <TerminalZoomControls font={font} onChange={resize} />
      <hr />
      {item(t('Hide terminal'), () => local(current.id, 'hide'), busy)}
      {item(t('End terminal'), () => setPanel('close', current.id), busy)}
      {item(t('Close Tab'), () => requestClose(current), busy)}
    </div>}
    {panel === 'search' && <TerminalSearchForm terminal={clients.get(active)} query={query} onQueryChange={setQuery} onClose={end} />}
    {panel === 'close' && <div className="terminal-inline" role="alertdialog" aria-label={t('End terminal')}>
      <span>{t('End “{name}”? This stops the shell and its running processes on the host.', { name: current.title })}</span>
      <button className="terminal-action" autoFocus onClick={end}>{t('Cancel')}</button>
      <button className="terminal-action danger" disabled={busy} onClick={() => { dismiss(); close(current) }}>{t('End terminal')}</button>
    </div>}
    {copied && <span role="status" className="terminal-inline">{t('Copied')}<button className="terminal-action" aria-label={t('Close')} onClick={end}>×</button></span>}
  </>
}

/** A terminal tab that drags with dnd kit, as every drag in the app does (Eric, 2026-11-30). */
function SortableTab({ id, disabled, className, onContextMenu, children }: {
  id: string; disabled: boolean; className: string; onContextMenu: (x: number, y: number) => void; children: ReactNode
}) {
  const { ref, listeners, style, isDragging } = useSortableItem(id, disabled)
  return <div ref={ref} style={style} className={isDragging ? className + ' dragging' : className} {...listeners}
    onContextMenu={e => { e.preventDefault(); onContextMenu(e.clientX, e.clientY) }}>
    {children}
  </div>
}
