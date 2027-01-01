import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ReactNode } from 'react'
import type { Terminal } from '@xterm/xterm'
import { t } from '@shared/i18n'
import { shownHostHttp } from '../gateway'
import { parseList, resumeListPath, TERMINALS_RETRY_MS, type TerminalRow } from '../state/terminals'
import { TERMINAL_MENU_ACTIONS, terminalMenuChord } from '../state/terminalMenu'
import { isTerminalEnding, subscribeTerminalEnds, takeTerminalEndRefusal, terminalEndKey } from '../state/terminalEnds'
import { recentFolders, singleLine } from '../state/terminalSessions'
import { TerminalDrawer, TerminalView } from './TerminalDrawer'
import { TerminalScrollButtons } from './TerminalScrollButtons'
import { TerminalSearchForm } from './TerminalSearchForm'
import { TerminalZoomControls } from './TerminalZoomControls'
import { Icon } from './icons'

const clampFont = (value: number) => Math.max(9, Math.min(32, value))

type ResumeScreen =
  | { kind: 'loading' }
  | { kind: 'list'; rows: TerminalRow[] }
  | { kind: 'notice'; text: string }
  | { kind: 'terminal'; row: TerminalRow; status: 'active' | 'disconnected' | 'ended' }

/** A folder-independent view of the already running shells on the selected profile.
 * Keyed by dashboard and profile by Code; neither its selections nor its sockets
 * survive switching to another workspace.
 */
export function CodeTerminalResume({ host, hostLabel, profile, account, connected, windowChoices, botPicker, onBack, backLabel }: {
  host: string
  hostLabel: string
  profile?: string
  account?: string
  connected: boolean
  windowChoices: Map<string, string> | undefined
  /** Picks whose terminals show, in place of the bot's name. */
  botPicker?: ReactNode
  onBack: () => void
  backLabel: string
}) {
  const [folder, setFolder] = useState<string | null>(null)
  const [path, setPath] = useState('')
  const [choosing, setChoosing] = useState(false)
  const [screen, setScreen] = useState<ResumeScreen>({ kind: 'loading' })
  const [clients] = useState(() => new Map<string, Terminal>())
  const [retrying, setRetrying] = useState(false)
  const [reopenKey, setReopenKey] = useState(0)
  const [font, setFont] = useState(12.5)
  const [searching, setSearching] = useState(false)
  const request = useRef(0)
  const page = useRef<HTMLElement>(null)
  const pane = useRef<HTMLDivElement>(null)
  // Rows whose socket is open now; paging a fullscreen program needs one.
  const liveSockets = useRef(new Set<string>())
  // Read on mount over a connection, and again after a reconnect while a list or
  // notice was on screen; a resumed terminal keeps its own Reconnect instead.
  const reread = useRef(true)
  const [failed, setFailed] = useState<string | null>(null)
  const [, gateChanged] = useReducer((n: number) => n + 1, 0)
  const listedRows = useRef<TerminalRow[] | null>(null)
  listedRows.current = screen.kind === 'list' ? screen.rows : null
  // Shells whose End started on another Code page and just succeeded, kept out
  // until a list read started after the settle lands (value: that read's sequence).
  const ended = useRef(new Map<string, number>())
  const endKey = useCallback((id: string) => terminalEndKey(host, profile, id), [host, profile])
  const screenKind = useRef(screen.kind)
  screenKind.current = screen.kind
  const screenNow = useRef(screen)
  screenNow.current = screen
  const wasConnected = useRef(connected)
  const http = useMemo(() => shownHostHttp(host), [host])
  // One GET for the selected profile without root: no need to know the chat or
  // directory. Do not offer stopped or ambiguous entries even on a bad response.
  const read = useCallback(async (resume?: TerminalRow, keep = false) => {
    const revision = ++request.current
    setRetrying(false)
    setScreen(current => keep && (current.kind === 'notice' || current.kind === 'list') ? current : { kind: 'loading' })
    try {
      const result = parseList(await http('GET', resumeListPath(profile), undefined, 8000))
      if (revision !== request.current) return
      if (!result.available) {
        setScreen({ kind: 'notice', text: result.reason ?? t('Terminals aren’t available on this Hermes.') })
        return
      }
      const counts = new Map<string, number>()
      for (const row of result.terminals) counts.set(row.id, (counts.get(row.id) ?? 0) + 1)
      const rows = result.terminals.filter(row => !row.exited && row.root.startsWith('/') && counts.get(row.id) === 1)
      if (!resume) {
        for (const [key, at] of ended.current) if (at < revision) ended.current.delete(key)
        setScreen({ kind: 'list', rows })
        return
      }
      const row = rows.find(candidate => candidate.id === resume.id && candidate.root === resume.root)
      setScreen(row ? { kind: 'terminal', row, status: 'active' } : { kind: 'notice', text: t('That terminal is no longer running.') })
    } catch (error) {
      if (revision !== request.current) return
      const missing = (error as { code?: unknown }).code === 404
      // A failed list read is tried again by itself while connected, as the folder drawer's is.
      if (!missing && !resume) setRetrying(true)
      setScreen({ kind: 'notice', text: missing
        ? t('Update the CollaborativeIA plugin on this host to open terminals here.')
        : t('Couldn’t read the terminals: {reason}', { reason: error instanceof Error ? error.message : String(error) }) })
    }
  }, [http, profile])
  useEffect(() => () => {
    reread.current = true
    request.current++
  }, [read])
  useEffect(() => {
    if (!connected) {
      if (screenKind.current !== 'terminal') reread.current = true
      return
    }
    if (!reread.current) return
    reread.current = false
    void read(undefined, true)
  }, [connected, read])
  // The dashboard connection returned while a resumed shell was disconnected:
  // open its socket again from the last drawn byte, in the same viewer (as
  // folder Code and the phone's resumed page do).
  useEffect(() => {
    const back = connected && !wasConnected.current
    wasConnected.current = connected
    if (!back) return
    const current = screenNow.current
    if (current.kind !== 'terminal' || current.status !== 'disconnected') return
    setScreen({ ...current, status: 'active' })
    setReopenKey(key => key + 1)
  }, [connected])
  useEffect(() => {
    if (!retrying || !connected) return
    // A retry reads quietly: a notice or list on screen stays until the answer lands.
    const timer = window.setInterval(() => void read(undefined, true), TERMINALS_RETRY_MS)
    return () => window.clearInterval(timer)
  }, [retrying, connected, read])
  // A shell whose End is out (started on another Code page) stays off the list
  // until the host answers; a success keeps it off until a fresh read lands and
  // reads again, and a refusal is shown once and the shell stays.
  useEffect(() => subscribeTerminalEnds(change => {
    gateChanged()
    if (!change) return
    if (change.state === 'ended') {
      ended.current.set(change.key, request.current)
      // A shown terminal keeps its view; the next list read after the settle clears it.
      if (screenKind.current === 'list') void read(undefined, true)
      return
    }
    if (change.state !== 'refused') return
    for (const row of listedRows.current ?? []) {
      if (endKey(row.id) !== change.key) continue
      const refusal = takeTerminalEndRefusal(change.key)
      if (refusal) {
        ended.current.delete(change.key)
        setFailed(refusal)
      }
    }
  }), [endKey, read])
  useEffect(() => {
    if (screen.kind !== 'list') return
    for (const row of screen.rows) {
      const key = endKey(row.id)
      if (isTerminalEnding(key)) continue
      const refusal = takeTerminalEndRefusal(key)
      if (refusal) {
        ended.current.delete(key)
        setFailed(refusal)
      }
    }
  }, [screen, endKey])
  const visibleRows = screen.kind === 'list'
    ? screen.rows.filter(row => !isTerminalEnding(endKey(row.id)) && !ended.current.has(endKey(row.id)))
    : []
  const terminal = screen.kind === 'terminal' ? screen : null
  const terminalID = terminal?.row.id ?? null
  useEffect(() => { setSearching(false); setReopenKey(0) }, [terminalID])
  // The resume screen draws TerminalView without TerminalTabs, so it takes the
  // terminal's own menu actions here: search, and text size, on its terminal.
  const takeAction = useCallback((action: string): boolean => {
    if (!TERMINAL_MENU_ACTIONS.has(action)) return false
    if (action === 'search') setSearching(true)
    else if (action === 'text-bigger') setFont(value => clampFont(value + 1))
    else if (action === 'text-smaller') setFont(value => clampFont(value - 1))
    else if (action === 'text-normal') setFont(12.5)
    return true
  }, [])
  useEffect(() => {
    const node = pane.current
    if (!node || !terminalID) return
    const action = (event: Event) => {
      if (takeAction((event as CustomEvent<string>).detail)) event.preventDefault()
    }
    node.addEventListener('terminal-menu', action)
    return () => node.removeEventListener('terminal-menu', action)
  }, [terminalID, takeAction])
  const mod = window.conduit.platform === 'darwin' ? '⌘' : 'Ctrl+Shift+'
  // Closing search returns focus to the terminal, as the folder tab bar's does.
  const closeSearch = () => {
    setSearching(false)
    if (terminal) clients.get(terminal.row.id)?.focus()
  }
  // Capture before xterm consumes a shortcut (as the folder tab bar does): search and
  // text size keys, and Escape while searching, never reach the shell as input.
  useEffect(() => {
    const node = page.current
    if (!node || !terminalID) return
    const mac = window.conduit.platform === 'darwin'
    const keys = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented) return
      const key = event.key.toLowerCase()
      if (key === 'escape' && searching) {
        event.preventDefault()
        event.stopPropagation()
        setSearching(false)
        clients.get(terminalID)?.focus()
        return
      }
      const action = terminalMenuChord(event, mac)
      if (!action || !takeAction(action)) return
      event.preventDefault()
      event.stopPropagation()
    }
    node.addEventListener('keydown', keys, true)
    return () => node.removeEventListener('keydown', keys, true)
  }, [searching, terminalID, clients, takeAction])
  const terminalStatus = (status: 'disconnected' | 'ended') => setScreen(current =>
    current.kind === 'terminal' && terminal?.row.id === current.row.id ? { ...current, status } : current)

  if (folder) return <main className="bench code-resume-page" aria-label={t('Code')}>
    <div className="bench-head">
      <button className="secondary small" onClick={() => {
        setFolder(null)
        setChoosing(false)
        if (connected) void read()
      }}>{t('Running terminals')}</button>
      <span className="meta">{botPicker ? hostLabel : `${hostLabel} · ${profile || 'default'}`}</span>
      {botPicker}
      <strong className="bench-title" title={folder}>{folder}</strong>
    </div>
    <TerminalDrawer key={folder} root={folder} hostKey={host} profile={profile} code shells
      account={account} windowChoices={windowChoices}
      folded={false} onFold={() => {}} steps={[]} at={null} botTurn={0} />
  </main>

  return (
    <main ref={page} className="bench code-resume-page" aria-label={t('Resume terminal')}>
      <div className="bench-head">
        <button className="secondary small" onClick={onBack}>{backLabel}</button>
        <span className="meta">{botPicker ? hostLabel : `${hostLabel} · ${profile || 'default'}`}</span>
        {botPicker}
        <span className="spacer" />
        <button className="secondary small" onClick={() => { setFailed(null); void read() }} disabled={!terminal && (!connected || screen.kind === 'loading')}>
          {terminal ? t('Running terminals') : t('Refresh')}
        </button>
      </div>
      {screen.kind === 'loading' ? <p className="bench-note" role="status">{t('Loading…')}</p> : null}
      {screen.kind === 'notice' ? <p className="bench-note" role="status">{screen.text}</p> : null}
      {failed ? <p className="bench-note" role="alert">{failed}</p> : null}
      {screen.kind === 'list' ? (
        <div className="code-resume-list">
          <h2>{t('Sessions')}</h2>
          <button className="secondary" disabled={!connected} aria-expanded={choosing}
            onClick={() => setChoosing(value => !value)}>+ {t('New Session')}</button>
          {choosing && <form onSubmit={e => {
            e.preventDefault()
            if (connected && path.startsWith('/') && singleLine(path, 4096)) setFolder(path)
          }}>
            <label>{t('Folder on the Hermes host')}
              <input autoFocus value={path} placeholder="/" list="code-folders" onChange={e => setPath(e.target.value)} />
            </label>
            <datalist id="code-folders">{[...new Set([...visibleRows.map(row => row.root), ...recentFolders(host, profile, account)])]
              .map(root => <option key={root} value={root} />)}</datalist>
            <button className="secondary" disabled={!connected || !path.startsWith('/') || !singleLine(path, 4096)}>{t('Use This Folder')}</button>
          </form>}
          <h3>{t('Running terminals')}</h3>
          {visibleRows.length ? <ul>{visibleRows.map(row => (
            <li key={row.id}>
              <button className="secondary" disabled={!connected} onClick={() => { setFailed(null); void read(row) }}>
                <Icon name="terminal" />
                <span><strong>{row.title}</strong><small>{row.root}</small></span>
              </button>
            </li>
          ))}</ul> : <p className="meta">{t('No running terminals on this profile.')}</p>}
        </div>
      ) : null}
      {terminal ? (
        <>
          <div className="bench-head">
            <Icon name="terminal" />
            <strong className="bench-title" title={terminal.row.root}>{terminal.row.title} · {terminal.row.root}</strong>
            <span className="spacer" />
            {searching ? (
              <TerminalSearchForm terminal={clients.get(terminal.row.id)} onClose={closeSearch} />
            ) : (
              <>
                <TerminalScrollButtons clients={clients} active={terminal.row.id}
                  exited={terminal.row.exited || terminal.status === 'ended'} connected={id => liveSockets.current.has(id)} />
                <TerminalZoomControls font={font} onChange={value => setFont(clampFont(value))} />
                <button className="terminal-action" aria-label={t('Search')} title={t('Search') + ' · ' + mod + 'F'} onClick={() => setSearching(true)}><Icon name="search" /></button>
              </>
            )}
            {terminal.status === 'disconnected' ? <button className="secondary small" disabled={!connected} onClick={() => {
              setScreen(current => current.kind === 'terminal' && current.status === 'disconnected' ? { ...current, status: 'active' } : current)
              setReopenKey(key => key + 1)
            }}>{t('Reconnect')}</button> : null}
          </div>
          {terminal.status === 'disconnected' ? <p className="bench-note" role="status">{t('Terminal disconnected.')}</p> : null}
          <div className="bench-drawer code-resume-terminal" ref={pane}>
            <TerminalView code row={terminal.row} profile={profile} dashboard={host} shown focused clients={clients} font={font}
              reopenKey={reopenKey}
              onFocus={() => {}}
              onDisconnected={() => terminalStatus('disconnected')}
              onEnded={() => terminalStatus('ended')}
              onGone={() => setScreen({ kind: 'notice', text: t('That terminal is no longer running.') })}
              onLive={value => { if (value) liveSockets.current.add(terminal.row.id); else liveSockets.current.delete(terminal.row.id) }} />
          </div>
        </>
      ) : null}
    </main>
  )
}
