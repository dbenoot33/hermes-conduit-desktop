import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { t } from '@shared/i18n'
import type { LiveSocketEvent } from '@shared/ipc'
import { gateway, shownHostHttp } from '../gateway'
import {
  CLOSE_GONE,
  Drawn,
  TERMINALS_RETRY_MS,
  TERMINALS_SOCKET,
  closePath,
  createPath,
  inputFrame,
  listPath,
  parseFrame,
  parseList,
  parseRow,
  renamePath,
  reconnectDelayMs,
  reconnects,
  resizeFrame,
  socketQuery,
  type TerminalRow
} from '../state/terminals'
import type { TimelineStep } from '../state/benchTimeline'
import { BotCommands } from './BenchTimeline'
import { PaneAway } from './KeptPane'
import { joined, layout, leaves, prunePane, readOrder, replacePane, saveOrder, terminalScope, type Pane, type Axis, type Box } from '../state/terminalPanes'
import { endTerminal, isTerminalEnding, subscribeTerminalEnds, takeTerminalEndRefusal, terminalEndKey } from '../state/terminalEnds'
import { TerminalSessions } from './TerminalSessions'
import { readSessions, saveSessions, updateSession, removeSession, singleLine, type SessionAction, type Sessions } from '../state/terminalSessions'
import { TerminalTabs } from './TerminalTabs'
import { TerminalDivider } from './TerminalDivider'
import { TabStrip } from './TabStrip'
import { Icon } from './icons'

/** The bot's command terminal's tab, first in the drawer and never closed. */
const BOT_TAB = 'bot'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

type Listed = { available: boolean; reason: string | null; terminals: TerminalRow[] } | { error: string; retry: boolean } | 'loading'

/**
 * The workbench's terminals (issue 450), in a drawer under its views: shells
 * on the Hermes host in the chat's folder, a tab each. They keep running when
 * the drawer folds or Conduit closes, and come back with what they wrote
 * meanwhile. Closing a tab ends its shell. The first tab is the bot's
 * commands in this chat, read-only (issue 453).
 */
export function TerminalDrawer({
  root,
  hostKey,
  account,
  windowChoices,
  profile,
  onFold,
  folded,
  code = false,
  shells,
  steps,
  at,
  botTurn
}: {
  root: string
  hostKey?: string | null
  /** The user name signed in with: the shells and commands kept for a folder are that account's. */
  account?: string
  windowChoices?: Map<string, string>
  profile?: string
  /** Folds the drawer to its tab row (its terminals keep running). */
  onFold: () => void
  folded: boolean
  /** Code shows just the shells, without the bot transcript or folding. */
  code?: boolean
  /** Whether the plugin serves terminals; without it the drawer has the bot's commands alone. */
  shells: boolean
  /** The chat's steps, and the timeline's command (null while it follows the chat, '' on a step before any command). */
  steps: TimelineStep[]
  at: string | null
  /** Changes when the timeline lands on a command: the bot's tab comes forward. */
  botTurn: number
}) {
  const [listed, setListed] = useState<Listed>(shells ? 'loading' : { available: false, reason: null, terminals: [] })
  // The Workbench transcript can cover the selected shell without replacing it in Code.
  const [botSelected, setBotSelected] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  // A list read that failed while the drawer had a list: the list stays, with this note and Try Again.
  const [readFailed, setReadFailed] = useState<string | null>(null)

  const drawer = useRef<HTMLElement>(null)
  const [clients] = useState(() => new Map<string, Terminal>())
  // Rows whose socket is open now; paging a fullscreen program needs one.
  const liveSockets = useRef(new Set<string>())
  const scope = terminalScope(hostKey, profile, root, account)
  const orderScope = terminalScope(hostKey, profile, root)
  const [sessions, setSessions] = useState(() => readSessions(scope))
  const [connected] = useState(() => new Map<string, (text: string) => boolean>())
  const saved = useRef({ sessions, windowChoices })
  saved.current = { sessions, windowChoices }
  const updateSessions = (update: (current: Sessions) => Sessions) => {
    if (!drawer.current) return
    // Keep this window's live views independent of other windows' visibility.
    setSessions(update)
    saveSessions(scope, update)
  }
  const selection = useRef(0)
  const rememberChoice = (id: string) => {
    if (!windowChoices || !scope || windowChoices.get(scope) === id) return
    windowChoices.delete(scope)
    windowChoices.set(scope, id)
    if (windowChoices.size > 30) windowChoices.delete(windowChoices.keys().next().value!)
  }
  const change = (id: string, action: SessionAction) => {
    if (action === 'visit') rememberChoice(id)
    else if ((action === 'hide' || action === 'close') && scope && windowChoices?.get(scope) === id) windowChoices.delete(scope)
    selection.current++
    updateSessions(current => updateSession(current, id, action))
  }
  const [order, setOrder] = useState(() => readOrder(orderScope))
  const [splits, setGroups] = useState<Pane[]>([])
  const [zoomed, setZoomed] = useState(false)
  const [font, setFont] = useState(12.5)
  const [changing, setChanging] = useState(false)
  const writing = useRef(false)
  const revision = useRef(0)
  // The row this drawer is ending now: it stays on screen until the host answers.
  const closing = useRef<string | null>(null)
  // Keys whose End just succeeded, kept out until a list read started after the
  // settle lands (value: the read sequence in flight when the End settled).
  const endedKeys = useRef(new Map<string, number>())
  const rowsRef = useRef<TerminalRow[]>([])
  const [, gateChanged] = useReducer((n: number) => n + 1, 0)
  const http = useMemo(() => hostKey ? shownHostHttp(hostKey) : gateway.http, [hostKey])
  const endKey = useCallback((id: string) => terminalEndKey(hostKey, profile, id), [hostKey, profile])

  const read = useCallback(async () => {
    if (writing.current) return
    const request = ++revision.current
    try {
      const list = parseList(await http('GET', listPath(root, profile)))
      if (request !== revision.current) return
      for (const [key, at] of endedKeys.current) if (at < request) endedKeys.current.delete(key)
      list.available = list.available && list.enabled
      if (!list.available) list.terminals = []
      const seen = new Set<string>()
      const ambiguous = new Set<string>()
      for (const { id } of list.terminals) {
        if (seen.has(id)) ambiguous.add(id)
        seen.add(id)
      }
      // The host lists one folder, by its real path: through a link, or with a
      // slash at its end, that isn't the path asked for.
      const folders = new Set(list.terminals.map(row => row.root))
      list.terminals = list.terminals.filter(row => (folders.size === 1 || row.root === root) && !ambiguous.has(row.id))
      setListed(list)
      setReadFailed(null)
      const ids = list.terminals.filter(row => !row.exited).map(row => row.id)
      const { recent, hidden, closed } = saved.current.sessions
      const choice = scope && saved.current.windowChoices?.get(scope)
      const visible = (id: string) => ids.includes(id) && !hidden.includes(id) && !closed.includes(id)
      const last = choice && visible(choice) ? choice : recent.find(visible)
      setActive(current => current ?? last ?? ids.at(-1) ?? null)
    } catch (e) {
      if (request !== revision.current) return
      // An older plugin has no terminals route: that stays until the plugin is updated.
      if ((e as { code?: unknown }).code === 404) {
        setReadFailed(null)
        setListed({ error: t('Update the CollaborativeIA plugin on this host to open terminals here.'), retry: false })
        return
      }
      // Anything else may pass (a dashboard restart, a dropped connection). The terminals the
      // drawer has keep their views and sockets; the shells are still running on the host.
      const why = message(e)
      setListed(current => (current !== 'loading' && !('error' in current) ? current : { error: why, retry: true }))
      setReadFailed(why)
    }
  }, [root, profile, http, scope])
  useEffect(() => {
    if (!shells) return
    setListed('loading')
    void read()
    // A late reply from this drawer must not change a later visit.
    return () => { revision.current++ }
  }, [read, shells])
  // A drawer mounted for another chat's folder starts on its shell, whatever the chat before it was showing.
  const seenBotTurn = useRef(botTurn)
  useEffect(() => {
    const changed = botTurn !== seenBotTurn.current
    seenBotTurn.current = botTurn
    if (changed && botTurn) setBotSelected(true)
  }, [botTurn])
  // A failed read is tried again while the drawer is up, so it comes back by itself.
  const retrying = readFailed !== null || (listed !== 'loading' && 'error' in listed && listed.retry)
  useEffect(() => {
    if (!retrying || folded) return
    const timer = window.setInterval(() => void read(), TERMINALS_RETRY_MS)
    return () => window.clearInterval(timer)
  }, [retrying, folded, read])
  // A confirmed End outlives this drawer: a shell the host is ending stays out
  // of the list (no live reattach), a settled End is kept out until a fresh
  // read lands and reads the list again, and a refusal is shown once here or on
  // the next drawer that shows the shell.
  useEffect(() => subscribeTerminalEnds(change => {
    gateChanged()
    if (!change) return
    if (change.state === 'ended') {
      endedKeys.current.set(change.key, revision.current)
      void read()
      return
    }
    if (change.state !== 'refused') return
    for (const row of rowsRef.current) {
      if (endKey(row.id) !== change.key) continue
      const refusal = takeTerminalEndRefusal(change.key)
      if (refusal) {
        endedKeys.current.delete(change.key)
        setFailed(refusal)
      }
    }
  }), [endKey, read])
  useEffect(() => {
    for (const row of rowsRef.current) {
      const key = endKey(row.id)
      if (isTerminalEnding(key)) continue
      const refusal = takeTerminalEndRefusal(key)
      if (refusal) {
        endedKeys.current.delete(key)
        setFailed(refusal)
      }
    }
  }, [listed, endKey])

  const start = async (axis?: Axis) => {
    if (writing.current || !available) return
    writing.current = true
    const request = ++revision.current
    const selectionAtStart = selection.current
    setStarting(true)
    setFailed(null)
    try {
      const answer = (await http('POST', createPath(profile), { root, cols: 100, rows: 24 })) as { terminal?: unknown }
      if (request !== revision.current) return
      const row = parseRow(answer?.terminal)
      if (!row) throw new Error(t("The terminal didn't start."))
      setListed(current => (current !== 'loading' && !('error' in current) ? { ...current, terminals: [...current.terminals, row] } : current))
      // Beside the pane shown when the shell came back, not the one shown at the click.
      const beside = shownRef.current
      if (axis && beside) setGroups(groups => joined(groups, beside, axis, row.id))
      // Keep the new tab or split, but don't redirect typing if the user
      // returned to a pane while the host was starting the shell.
      if (code && beside && selection.current !== selectionAtStart) return
      setZoomed(false)
      if (code) change(row.id, 'visit')
      setActive(row.id)
      setBotSelected(false)
      if (folded) onFold()
    } catch (e) {
      setFailed(message(e))
    } finally {
      writing.current = false
      setStarting(false)
    }
  }
  async function rename(row: TerminalRow, title: string) {
    if (writing.current) return false
    writing.current = true
    revision.current++
    setChanging(true)
    setFailed(null)
    try {
      const result = await http<{ terminal?: unknown }>('POST', renamePath(profile), { id: row.id, title })
      const updated = parseRow(result.terminal)
      if (!updated || updated.id !== row.id) throw new Error(t('Hermes didn’t rename it.'))
      setListed(list => list !== 'loading' && !('error' in list) ? {
        ...list, terminals: list.terminals.map(item => item.id === row.id ? { ...item, title: updated.title } : item)
      } : list)
      return true
    } catch (error) {
      setFailed(message(error))
      return false
    } finally {
      writing.current = false
      setChanging(false)
    }
  }
  const close = async (row: TerminalRow) => {
    const key = endKey(row.id)
    if (writing.current || isTerminalEnding(key)) return
    writing.current = true
    revision.current++
    closing.current = row.id
    setChanging(true)
    setFailed(null)
    let result: { ok: true } | { ok: false; error: string } = { ok: false, error: 'That terminal did not end.' }
    try {
      // The DELETE lives in the shared gate so its outcome outlives this drawer.
      result = await endTerminal(key, () => http('DELETE', closePath(row.id, profile)))
    } finally {
      writing.current = false
      closing.current = null
      setChanging(false)
    }
    if (!result.ok) return
    endedKeys.current.set(key, revision.current)
    updateSessions(current => removeSession(current, row.id))
    gone(row.id)
    void read()
  }
  const ended = (id: string, code: number | null) =>
    setListed(current =>
      current !== 'loading' && !('error' in current) ? { ...current, terminals: current.terminals.map(r => (r.id === id ? { ...r, exited: true, exitCode: code } : r)) } : current
    )
  const gone = (id: string) => {
    setListed(current => (current !== 'loading' && !('error' in current) ? { ...current, terminals: current.terminals.filter(r => r.id !== id) } : current))
  }

  const listedRows = listed !== 'loading' && !('error' in listed) ? listed.terminals : []
  rowsRef.current = listedRows
  const rows = listedRows.filter(row => closing.current === row.id ||
    (!isTerminalEnding(endKey(row.id)) && !endedKeys.current.has(endKey(row.id))))
  const all = code ? rows.filter(row =>
    !sessions.hidden.includes(row.id) && !sessions.closed.includes(row.id)) : rows
  // Collapse orphaned branches when a shell exits the list. Always resize
  // against this same normalized tree so divider identities remain valid.
  const groups = useMemo(() => {
    if (listed === 'loading' || 'error' in listed) return splits
    const ids = all.map(row => row.id)
    const live = splits.map(group => prunePane(group, ids)).filter((item): item is Pane => !!item && typeof item !== 'string')
    return live.length === splits.length && live.every((item, i) => item === splits[i]) ? splits : live
  }, [splits, listed, all])
  useEffect(() => {
    if (groups !== splits) setGroups(groups)
  }, [groups, splits])
  const terminals = code ? [...all].sort((a, b) =>
    (order.includes(a.id) ? order.indexOf(a.id) : Infinity) - (order.includes(b.id) ? order.indexOf(b.id) : Infinity)) : all
  const previous = active && splits.find(group => leaves(group).includes(active))
  const sibling = previous && leaves(previous).find(id => all.some(row => row.id === id))
  const shellId = terminals.some(r => r.id === active) ? active : (sibling || terminals.at(-1)?.id || null)
  const shownId = !code && (botSelected || !shellId) ? BOT_TAB : shellId
  useEffect(() => {
    if (active && shellId !== active && listed !== 'loading' && !('error' in listed)) {
      setActive(shellId)
      setZoomed(false)
    }
  }, [active, shellId, listed])
  const available = listed !== 'loading' && !('error' in listed) && listed.available
  const onBot = shownId === BOT_TAB
  const shownRef = useRef(shownId)
  shownRef.current = shownId
  // Count actual interaction with the default pane, never automatic fallback focus.
  const remember = (visit = true) => {
    if (!code || !shownId) return
    // Even an already-recent pane takes precedence over a pending resume.
    if (visit && sessions.recent[0] !== shownId) change(shownId, 'visit')
    else {
      if (visit) rememberChoice(shownId)
      selection.current++
    }
  }
  const visitPane = (event: { target: EventTarget }) => {
    if (event.target instanceof Element && event.target.closest('.bench-terminal.focused')) remember()
  }
  const group = code && shownId ? groups.find(item => leaves(item).includes(shownId)) : undefined
  const panes = group ? leaves(group) : shownId ? [shownId] : []
  const geometry = layout((!zoomed && group) || shownId || '')
  const pick = (id: string) => {
    if (code) change(id, 'visit')
    if (!panes.includes(id)) setZoomed(false)
    setActive(id)
    if (id !== shownId) setBotSelected(false)
  }
  const resume = async (id: string) => {
    if (writing.current) return
    // Resume validates one choice. Publishing this GET as a drawer refresh
    // could attach and focus an unrelated new shell even when the choice failed.
    const request = ++revision.current
    const token = ++selection.current
    const previous = shownRef.current
    const current = () => request === revision.current && token === selection.current &&
      previous === shownRef.current && saved.current.windowChoices === windowChoices
    try {
      const list = parseList(await http('GET', listPath(root, profile)))
      if (!current()) return
      if (!list.available || !list.enabled) {
        setFailed(list.reason ?? t('Terminals aren’t available on this Hermes.'))
        return
      }
      const matches = list.terminals.filter(row => row.id === id)
      const known = rowsRef.current.find(row => row.id === id && !row.exited)
      const key = endKey(id)
      if (matches.length !== 1 || !known || matches[0].root !== known.root || matches[0].exited || isTerminalEnding(key) || endedKeys.current.has(key)) {
        setFailed(t('This terminal is no longer running.'))
        return
      }
    } catch (e) {
      if (current()) setFailed(t('Couldn’t read the terminals: {reason}', { reason: message(e) }))
      return
    }
    setFailed(null)
    pick(id)
    if (previous === id) clients.get(id)?.focus()
  }
  const detach = (id: string) => {
    setGroups(existing => existing.map(item => prunePane(item, leaves(item).filter(leaf => leaf !== id)))
      .filter((item): item is Pane => !!item && typeof item !== 'string'))
    setZoomed(false)
  }

  return (
    <section onKeyDownCapture={e => {
      if (e.target instanceof Element && e.target.closest('.bench-terminal')) remember(!e.metaKey && !e.ctrlKey && !e.altKey)
    }} onPointerDownCapture={visitPane} onPasteCapture={visitPane} onWheelCapture={e => {
      // Reading scrollback supersedes Resume without changing the last-used pane.
      if (e.target instanceof Element && e.target.closest('.bench-terminal')) remember(false)
    }} ref={drawer} className={`bench-drawer${folded ? ' folded' : ''}`} aria-label={t('Terminals')}>
      {code && (available || readFailed !== null) && <TerminalSessions available={available} start={() => void start()} key={scope} rows={rows} scope={scope} sessions={sessions} change={change}
        resume={id => void resume(id)} refresh={() => void read()} busy={changing || starting}
        active={shownId} connection={windowChoices} connected={connected} onInserted={() => {
          // xterm.paste bypasses DOM paste events. Keep subsequent typing on the shortcut target.
          remember()
          if (shownId) clients.get(shownId)?.focus()
        }} />}
      {code ? shownId && <TerminalTabs rows={terminals} active={shownId} panes={panes} zoomed={zoomed}
        font={font} busy={changing || starting} available={available} drawer={drawer} clients={clients}
        connected={id => liveSockets.current.has(id)}
        local={(id, action) => {
          change(id, action)
          if (all.length === 1) drawer.current?.querySelector<HTMLButtonElement>('.terminal-sessions button')?.focus()
          else if (shownId && id !== shownId) clients.get(shownId)?.focus()
        }}
        pick={pick} order={next => { setOrder(next); saveOrder(orderScope, next) }}
        rename={rename} close={row => void close(row)} start={axis => void start(axis)}
        detach={() => detach(shownId)} zoom={() => setZoomed(value => !value)}
        resize={value => setFont(Math.max(9, Math.min(32, value)))} /> : <TabStrip<typeof BOT_TAB | TerminalRow>
        tabs={[BOT_TAB, ...terminals]}
        keyOf={row => (row === BOT_TAB ? BOT_TAB : row.id)}
        active={shownId}
        label={row =>
          row === BOT_TAB
            ? { title: t('Agent’s Commands'), icon: <Icon name="bots" />, fixed: true, hint: t('What the agent ran in this chat, read-only') }
            : { title: row.title, icon: <Icon name="terminal" />, ended: row.exited, hint: row.exited ? t('Ended') : undefined }
        }
        onPick={row => {
          setBotSelected(row === BOT_TAB)
          if (row !== BOT_TAB) setActive(row.id)
          if (folded) onFold()
        }}
        onClose={row => {
          if (row !== BOT_TAB) void close(row)
        }}
        onNewTab={available && !starting ? () => void start() : undefined}
        newTabLabel={t('New Terminal')}
        ariaLabel={t('Terminals')}
        className="bench-drawer-tabs"
        trailing={
          <button className="git-icon" title={folded ? t('Show Terminals') : t('Hide Terminals')} aria-label={folded ? t('Show Terminals') : t('Hide Terminals')} onClick={onFold}>
            <Icon name={folded ? 'chevronUp' : 'chevronDown'} />
          </button>
        }
      />}
      {failed && !onBot ? <div className="bench-note error-text" role="alert">{failed}</div> : null}
      {/* Outside the body, so split panes (absolutely placed there) never cover it. */}
      {!folded && readFailed && (!onBot || !terminals.length) && listed !== 'loading' && !('error' in listed) ? (
        <div className="bench-note error-text">
          {t('Couldn’t read the terminals: {reason}', { reason: readFailed })}
          <button className="secondary small" onClick={() => void read()}>
            {t('Try Again')}
          </button>
        </div>
      ) : null}
      {/* Folded, the views stay mounted, so their shells keep their sockets and screens. */}
      <div className="bench-drawer-body" hidden={folded}>
        {code ? null : <BotCommands steps={steps} at={at} shown={onBot && !folded} />}
        {/* A failed read with no terminals yet says so on the Bot's Commands tab too, the only one there is. */}
        {onBot && !(listed !== 'loading' && 'error' in listed && !terminals.length) ? null : listed === 'loading' ? (
          <div className="bench-note">{t('Loading…')}</div>
        ) : 'error' in listed ? (
          <div className="bench-note">
            {listed.error}
            {listed.retry ? (
              <button className="secondary small" onClick={() => void read()}>
                {t('Try Again')}
              </button>
            ) : null}
          </div>
        ) : !listed.available ? (
          <div className="bench-note">{listed.reason ?? t('Terminals aren’t available on this Hermes.')}</div>
        ) : !terminals.length ? (
          <div className="bench-empty small">
            <p className="meta">{t('A shell can outlive CollaborativeIA. A Hermes restart can end it.')}</p>
            <button className="primary" disabled={starting} onClick={() => void start()}>
              {t('New Terminal')}
            </button>
          </div>
        ) : null}

        {all.map(row => (
          <TerminalView shortcutOwner={windowChoices} connected={connected} code={code} key={row.id} row={row} profile={profile} dashboard={hostKey ?? undefined} clients={clients}
            shown={geometry.boxes.has(row.id) && !folded} focused={row.id === shownId}
            box={code && geometry.boxes.size > 1 ? geometry.boxes.get(row.id) : undefined}
            font={code ? font : 12.5} onFocus={() => { if (row.id !== shownId) pick(row.id) }}
            onEnded={exitCode => ended(row.id, exitCode)} onGone={() => gone(row.id)}
            onLive={value => { if (value) liveSockets.current.add(row.id); else liveSockets.current.delete(row.id) }} />
        ))}
        {group && geometry.dividers.map((divider, index) => (
          <TerminalDivider key={index} divider={divider} change={ratio =>
            setGroups(groups.map(item => item === group ? replacePane(item, divider.node, { ...divider.node, ratio }) : item))} />
        ))}
      </div>
    </section>
  )
}

/** The terminal's colors, from the app's own. */
function theme(): Record<string, string> {
  const css = getComputedStyle(document.documentElement)
  const value = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
  return {
    background: '#00000000',
    foreground: value('--text', '#e6e6ea'),
    cursor: value('--accent', '#e0ab47'),
    cursorAccent: value('--surface', '#16181e'),
    selectionBackground: value('--terminal-selection', 'rgba(224, 171, 71, 0.3)')
  }
}

/** Keep the line being read when xterm changes the viewport's size. Never pin live output or a fullscreen program. */
function fitTerminal(term: Terminal, fit: FitAddon) {
  const b = term.buffer.active
  if (!(b.type === 'normal' && b.viewportY < b.baseY)) {
    fit.fit()
    return
  }
  const cursor = b.baseY + b.cursorY
  const mark = term.registerMarker(b.viewportY - cursor)
  // Widening can merge away the physical row. Remember the start of its logical line as a fallback.
  let start = b.viewportY
  while (start > 0 && b.getLine(start)?.isWrapped) start--
  const logical = start < b.viewportY ? term.registerMarker(start - cursor) : undefined
  try {
    fit.fit()
    const anchor = mark && !mark.isDisposed ? mark : logical
    if (anchor && !anchor.isDisposed && term.buffer.active.type === 'normal') term.scrollToLine(anchor.line)
  } finally {
    mark?.dispose()
    logical?.dispose()
  }
}

export function TerminalView({
  code,
  row,
  profile,
  dashboard,
  shown,
  focused,
  clients,
  shortcutOwner,
  connected,
  box,
  font,
  onFocus,
  onEnded,
  onGone,
  onDisconnected,
  reopenKey,
  onLive
}: {
  code: boolean
  row: TerminalRow
  profile?: string
  dashboard?: string
  shown: boolean
  focused: boolean
  shortcutOwner?: object
  connected?: Map<string, (text: string) => boolean>
  clients: Map<string, Terminal>
  box?: Box
  font: number
  onFocus: () => void
  onEnded: (code: number | null) => void
  onGone: () => void
  /** A resumed shell waits for the person to reconnect rather than retrying. */
  onDisconnected?: () => void
  /** Bumped to open a stopped view's socket again from the last drawn byte (the connection returned). */
  reopenKey?: number
  /** The row's socket is open now (or stopped): paging a fullscreen program needs one. */
  onLive: (live: boolean) => void
}) {
  /** Which refused paste the notice is about, 0 for none. As its key, a second one in a row is announced too. */
  const [pasteRefused, setPasteRefused] = useState(0)
  const [connection, setConnection] = useState<'connecting' | 'live' | 'disconnected' | 'ended'>('connecting')
  const paneAway = useContext(PaneAway)
  // A background tab keeps reading, but must not resize the host to xterm's
  // default grid or to the layout it had before another viewer took over.
  const grid = useRef<{ size: string | null } | null>(null)
  useLayoutEffect(() => {
    if (shown && !paneAway) grid.current = { size: null }
    return () => { grid.current = null }
  }, [shown, paneAway, row.id, profile, dashboard, clients])
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<{ term: Terminal; fitVisible: () => void } | null>(null)
  const callbacks = useRef({ onEnded, onGone, onDisconnected, onLive })
  callbacks.current = { onEnded, onGone, onDisconnected, onLive }
  /** Opens the socket again in this same terminal, keeping what it drew. */
  const reopen = useRef<(() => void) | null>(null)
  const owner = useRef(shortcutOwner)
  owner.current = shortcutOwner

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      allowTransparency: true,
      cursorBlink: true,
      disableStdin: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'Menlo, Consolas, monospace',
      fontSize: 12.5,
      scrollback: 5000,
      theme: theme()
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    // FitAddon measures the full parent box. Give it just the space inside the pane's padding.
    const surface = document.createElement('div')
    surface.style.height = '100%'
    host.current.append(surface)
    term.open(surface)
    clients.set(row.id, term)
    const drawn = new Drawn()
    let socket: string | null = null
    let resizeReady = false
    // Main can deliver the initial replay before the Electron invoke resolves.
    // Buffer only during that small interval and only within bounded memory.
    // The host retains a 256 KiB replay, under 512 KiB encoded.
    let early: Map<string, { events: LiveSocketEvent[]; size: number; lost: boolean }> | null = null
    // Socket ids the per-window cap turned away: only this view's own id means
    // its replay was dropped; other views' sockets never fail this connection.
    let dropped: Set<string> | null = null
    let exited = false
    let attempt = 0
    let retry = 0
    let disposed = false
    /** A liveOpen is awaited now: one open at a time. */
    let socketOwner: object | undefined
    let opening = false
    // liveOpen returns a socket ID before the WebSocket is writable. Main drops
    // earlier frames, so keep xterm read-only and never queue input for a retry.
    let writable = false
    let refusalTimer: number | undefined
    let refusals = 0
    const clearRefusal = () => {
      window.clearTimeout(refusalTimer)
      refusalTimer = undefined
      setPasteRefused(0)
    }
    const status = (next: typeof connection) => {
      clearRefusal()
      writable = next === 'live'
      if (term.options) term.options.disableStdin = !writable
      if (term.textarea) term.textarea.readOnly = !writable
      setConnection(next)
    }
    const send = (data: string) => {
      if (!disposed && writable && socket) window.conduit.liveSend(socket, data)
    }
    const open = async () => {
      if (opening || disposed || socket || exited) return
      status('connecting')
      await attach()
      if (!disposed && !socket && !exited) status('disconnected')
    }
    const attach = async () => {
      opening = true
      socketOwner = owner.current
      early = new Map()
      dropped = new Set()
      const opened = await window.conduit.liveOpen(TERMINALS_SOCKET, socketQuery(row.id, drawn.end, profile), dashboard)
        .catch(() => ({ ok: false } as const))
      opening = false
      if (disposed) {
        if (opened.ok) window.conduit.liveClose(opened.id)
        return
      }
      const pending = opened.ok ? early?.get(opened.id) : undefined
      const ownDropped = opened.ok && dropped?.has(opened.id) === true
      early = null
      dropped = null
      if (!opened.ok) return later()
      if (pending?.lost || ownDropped) {
        window.conduit.liveClose(opened.id)
        return later()
      }
      socket = opened.id
      resizeReady = false
      for (const event of pending?.events ?? []) handle(event)
    }
    const later = () => {
      if (callbacks.current.onDisconnected) return callbacks.current.onDisconnected()
      window.clearTimeout(retry)
      retry = window.setTimeout(() => !disposed && void open(), reconnectDelayMs(attempt++))
    }
    reopen.current = () => {
      if (disposed || opening || socket || exited) return
      window.clearTimeout(retry)
      attempt = 0
      void open()
    }
    const measured = () => {
      if (!grid.current || exited || disposed) return
      const size = resizeFrame(term.cols, term.rows)
      if (size === grid.current.size) return
      grid.current.size = size
      if (socket && resizeReady) send(size)
    }
    const fitVisible = () => {
      if (!grid.current || disposed) return
      fitTerminal(term, fit)
      // An unchanged grid and an unmeasurable pane both skip onResize.
      // Only the former can reassert its size on return to this tab.
      if (!grid.current.size) {
        const dims = fit.proposeDimensions?.()
        if (dims?.cols === term.cols && dims.rows === term.rows) measured()
      }
    }
    view.current = { term, fitVisible }
    const handle = (event: LiveSocketEvent) => {
      if (disposed || event.id !== socket || (exited && event.type === 'open')) return
      if (event.type === 'open') {
        connected?.set(row.id, text => {
          // A new sign-in at the same URL can leave this pane mounted.
          if (socketOwner !== owner.current || disposed || !socket || exited || !singleLine(text)) return false
          term.paste(text)
          return true
        })
        attempt = 0
        status('live')
        callbacks.current.onLive(true)
        resizeReady = true
        if (grid.current?.size && !exited) send(grid.current.size)
      } else if (event.type === 'message') {
        const frame = parseFrame(event.data)
        if (!frame) return
        if (frame.type === 'output') {
          const fresh = drawn.fresh(frame.bytes, frame.end)
          if (fresh) term.write(fresh)
        } else if (frame.type === 'exit') {
          connected?.delete(row.id)
          exited = true
          status('ended')
          callbacks.current.onLive(false)
          term.write(`\r\n\x1b[2m${t('[The shell ended with code {code}]', { code: frame.code ?? 0 })}\x1b[0m\r\n`)
          callbacks.current.onEnded(frame.code)
        }
      } else if (event.type === 'close') {
        connected?.delete(row.id)
        socket = null
        if (!exited) status('disconnected')
        callbacks.current.onLive(false)
        if (event.code === CLOSE_GONE && !exited) return callbacks.current.onGone()
        if (!exited && callbacks.current.onDisconnected) return callbacks.current.onDisconnected()
        if (reconnects(event.code, exited)) later()
      }
    }
    const off = window.conduit.onLive(event => {
      if (early !== null && (event.type === 'open' || event.type === 'message' || event.type === 'close')) {
        // Every pending view receives every socket's IPC events. One reader's
        // large replay must not make another reader discard its own frames.
        let frames = early.get(event.id)
        if (!frames) {
          if (early.size >= 12) {
            dropped?.add(event.id)
            return
          }
          frames = { events: [], size: 0, lost: false }
          early.set(event.id, frames)
        }
        if (!frames.lost) {
          frames.size += event.type === 'message' ? event.data.length : 0
          if (frames.events.length < 512 && frames.size <= 1024 * 1024) frames.events.push(event)
          else frames.lost = true
        }
        return
      }
      handle(event)
    })
    const typed = term.onData(data => {
      if (exited || disposed || !writable || !socket) return
      const frame = inputFrame(data)
      // A program's own reports (cursor, focus, mouse) come through here too, and
      // must not take the notice away. Keys that start with Escape leave it to its timer.
      const report = data.startsWith('\x1b') && !data.startsWith('\x1b[200~')
      if (refusalTimer !== undefined && (frame === null || !report)) clearRefusal()
      if (frame === null) {
        setPasteRefused(++refusals)
        refusalTimer = window.setTimeout(clearRefusal, 5000)
        return
      }
      send(frame)
    })
    const resized = term.onResize(measured)
    const observer = new ResizeObserver(() => {
      if (host.current?.offsetParent) {
        try {
          fitVisible()
        } catch {
          // Not laid out yet.
        }
      }
    })
    observer.observe(host.current)
    void open()
    return () => {
      disposed = true
      reopen.current = null
      window.clearTimeout(retry)
      off()
      window.clearTimeout(refusalTimer)
      typed.dispose()
      resized.dispose()
      observer.disconnect()
      if (socket) window.conduit.liveClose(socket)
      callbacks.current.onLive(false)
      connected?.delete(row.id)
      clients.delete(row.id)
      term.dispose()
      surface.remove()
      view.current = null
    }
  }, [row.id, profile, dashboard, clients, connected])

  // Only a change of reopenKey reopens: a fresh view mounts with whatever
  // value the screen last used and opens once from its own effect.
  const seenReopen = useRef(reopenKey)
  useEffect(() => {
    const changed = reopenKey !== seenReopen.current
    seenReopen.current = reopenKey
    if (changed && reopenKey) reopen.current?.()
  }, [reopenKey])

  useEffect(() => {
    const current = view.current
    if (!current || !current.term.options || current.term.options.fontSize === font) return
    current.term.options.fontSize = font
    if (shown && !paneAway) current.fitVisible()
  }, [font, shown, paneAway])

  useEffect(() => {
    if (!shown || paneAway || !view.current) return
    const { term, fitVisible } = view.current
    const frame = requestAnimationFrame(() => {
      if (!grid.current || view.current?.term !== term) return
      try {
        fitVisible()
      } catch {
        // Not laid out yet.
      }
      const drawer = host.current?.closest('.bench-drawer')
      if (focused && !drawer?.querySelector('.session-list, .terminal-bar input:focus, .terminal-inline :focus, .terminal-menu :focus, [role=tab]:focus')) term.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [shown, focused, code, paneAway, row.id, profile, dashboard, clients])

  return <div className={`bench-terminal${box ? ' terminal-pane' : ''}${focused ? ' focused' : ''}`}
    style={box && { left: box.x + '%', top: box.y + '%', width: box.width + '%', height: box.height + '%' }}
    ref={host} hidden={!shown} onFocus={onFocus} onPointerDown={onFocus}>
    {pasteRefused > 0 && <div key={pasteRefused} className="terminal-connection" role="alert">{t('Paste too large. Try a smaller selection.')}</div>}
    {!row.exited && (connection === 'connecting' || (connection === 'disconnected' && !onDisconnected)) && (
      <div className="terminal-connection">
        <span role="status">{connection === 'connecting' ? t('Connecting…') : t('Terminal disconnected.')}</span>
        {connection === 'disconnected' && (
          <button className="secondary small" onClick={() => {
            reopen.current?.()
            view.current?.term.focus()
          }}>{t('Reconnect')}</button>
        )}
      </div>
    )}
  </div>
}
