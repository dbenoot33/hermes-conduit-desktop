import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import {
  CLOSE_GONE,
  Drawn,
  TERMINALS_SOCKET,
  closePath,
  createPath,
  inputFrame,
  listPath,
  parseFrame,
  parseList,
  parseRow,
  reconnectDelayMs,
  reconnects,
  resizeFrame,
  socketQuery,
  type TerminalRow
} from '../state/terminals'
import type { TimelineStep } from '../state/benchTimeline'
import { BotCommands } from './BenchTimeline'
import { PaneAway } from './KeptPane'
import { TabStrip } from './TabStrip'
import { Icon } from './icons'

/** The bot's command terminal's tab, first in the drawer and never closed. */
const BOT_TAB = 'bot'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

type Listed = { available: boolean; reason: string | null; terminals: TerminalRow[] } | { error: string; retry: boolean } | 'loading'

/** How soon a failed list read is tried again while the drawer is up (issue 681). */
export const TERMINALS_RETRY_MS = 10_000

/**
 * The workbench's terminals (issue 450), in a drawer under its views: shells
 * on the Hermes host in the chat's folder, a tab each. They keep running when
 * the drawer folds or Conduit closes, and come back with what they wrote
 * meanwhile. Closing a tab ends its shell. The first tab is the bot's
 * commands in this chat, read-only (issue 453).
 */
export function TerminalDrawer({
  root,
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
  const [active, setActive] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  // A list read that failed while the drawer had a list: the list stays, with this note and Try Again.
  const [readFailed, setReadFailed] = useState<string | null>(null)

  const read = useCallback(async () => {
    try {
      const list = parseList(await gateway.http('GET', listPath(root, profile)))
      setListed(list)
      setReadFailed(null)
      setActive(current => (current === BOT_TAB || (current && list.terminals.some(row => row.id === current)) ? current : (list.terminals.at(-1)?.id ?? null)))
    } catch (e) {
      // An older plugin has no terminals route: that stays until the plugin is updated.
      if ((e as { code?: unknown }).code === 404) {
        setReadFailed(null)
        setListed({ error: t('Update the Conduit plugin on this host to open terminals here.'), retry: false })
        return
      }
      // Anything else may pass (a dashboard restart, a dropped connection). The terminals the
      // drawer has keep their views and sockets; the shells are still running on the host.
      const why = message(e)
      setListed(current => (current !== 'loading' && !('error' in current) ? current : { error: why, retry: true }))
      setReadFailed(why)
    }
  }, [root, profile])
  useEffect(() => {
    if (!shells) return
    setListed('loading')
    void read()
  }, [read, shells])
  useEffect(() => {
    if (botTurn) setActive(BOT_TAB)
  }, [botTurn])
  // A failed read is tried again while the drawer is up, so it comes back by itself.
  const retrying = readFailed !== null || (listed !== 'loading' && 'error' in listed && listed.retry)
  useEffect(() => {
    if (!retrying || folded) return
    const timer = window.setInterval(() => void read(), TERMINALS_RETRY_MS)
    return () => window.clearInterval(timer)
  }, [retrying, folded, read])

  const start = async () => {
    setStarting(true)
    setFailed(null)
    try {
      const answer = (await gateway.http('POST', createPath(profile), { root, cols: 100, rows: 24 })) as { terminal?: unknown }
      const row = parseRow(answer?.terminal)
      if (!row) throw new Error(t("The terminal didn't start."))
      setListed(current => (current !== 'loading' && !('error' in current) ? { ...current, terminals: [...current.terminals, row] } : current))
      setActive(row.id)
      if (folded) onFold()
    } catch (e) {
      setFailed(message(e))
    } finally {
      setStarting(false)
    }
  }
  const close = async (row: TerminalRow) => {
    setListed(current => (current !== 'loading' && !('error' in current) ? { ...current, terminals: current.terminals.filter(r => r.id !== row.id) } : current))
    setActive(current => (current === row.id ? null : current))
    try {
      await gateway.http('DELETE', closePath(row.id, profile))
    } catch {
      // Already gone (its shell ended, or the dashboard restarted).
    }
    void read()
  }
  const ended = (id: string, code: number | null) =>
    setListed(current =>
      current !== 'loading' && !('error' in current) ? { ...current, terminals: current.terminals.map(r => (r.id === id ? { ...r, exited: true, exitCode: code } : r)) } : current
    )
  const gone = (id: string) =>
    setListed(current => (current !== 'loading' && !('error' in current) ? { ...current, terminals: current.terminals.filter(r => r.id !== id) } : current))

  const terminals = listed !== 'loading' && !('error' in listed) ? listed.terminals : []
  const shownId = (!code && active === BOT_TAB) || terminals.some(r => r.id === active) ? active : (terminals.at(-1)?.id ?? (code ? null : BOT_TAB))
  const available = listed !== 'loading' && !('error' in listed) && listed.available
  const onBot = shownId === BOT_TAB

  return (
    <section className={`bench-drawer${folded ? ' folded' : ''}`} aria-label={t('Terminals')}>
      {code && !terminals.length ? null : <TabStrip<typeof BOT_TAB | TerminalRow>
        tabs={code ? terminals : [BOT_TAB, ...terminals]}
        keyOf={row => (row === BOT_TAB ? BOT_TAB : row.id)}
        active={shownId}
        label={row =>
          row === BOT_TAB
            ? { title: t('Agent’s Commands'), icon: <Icon name="bots" />, fixed: true, hint: t('What the agent ran in this chat, read-only') }
            : { title: row.title, icon: <Icon name="terminal" />, ended: row.exited, hint: row.exited ? t('Ended') : undefined }
        }
        onPick={row => {
          setActive(row === BOT_TAB ? BOT_TAB : row.id)
          if (folded) onFold()
        }}
        onClose={row => {
          if (row !== BOT_TAB) void close(row)
        }}
        onNewTab={available && (!code || !starting) ? () => void start() : undefined}
        newTabLabel={t('New Terminal')}
        ariaLabel={t('Terminals')}
        className="bench-drawer-tabs"
        trailing={code ? null : (
          <button className="git-icon" title={folded ? t('Show Terminals') : t('Hide Terminals')} aria-label={folded ? t('Show Terminals') : t('Hide Terminals')} onClick={onFold}>
            <Icon name={folded ? 'chevronUp' : 'chevronDown'} />
          </button>
        )}
      />}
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
            <p className="meta">{t('A terminal here is a shell on the Hermes host, in this chat’s folder. It keeps running while Conduit is closed.')}</p>
            <button className="primary" disabled={starting} onClick={() => void start()}>
              {t('New Terminal')}
            </button>
          </div>
        ) : null}
        {failed && !onBot ? <div className="bench-note error-text">{failed}</div> : null}
        {readFailed && (!onBot || !terminals.length) && listed !== 'loading' && !('error' in listed) ? (
          <div className="bench-note error-text">
            {t('Couldn’t read the terminals: {reason}', { reason: readFailed })}
            <button className="secondary small" onClick={() => void read()}>
              {t('Try Again')}
            </button>
          </div>
        ) : null}
        {terminals.map(row => (
          <TerminalView code={code} key={row.id} row={row} profile={profile} shown={row.id === shownId && !folded} onEnded={exitCode => ended(row.id, exitCode)} onGone={() => gone(row.id)} />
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

function TerminalView({
  code,
  row,
  profile,
  shown,
  onEnded,
  onGone
}: {
  code: boolean
  row: TerminalRow
  profile?: string
  shown: boolean
  onEnded: (code: number | null) => void
  onGone: () => void
}) {
  const paneAway = useContext(PaneAway)
  const away = code && paneAway
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<{ term: Terminal; fit: FitAddon } | null>(null)
  const callbacks = useRef({ onEnded, onGone })
  callbacks.current = { onEnded, onGone }

  useEffect(() => {
    if (!host.current) return
    const term = new Terminal({
      allowTransparency: true,
      cursorBlink: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'Menlo, Consolas, monospace',
      fontSize: 12.5,
      scrollback: 5000,
      theme: theme()
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current)
    view.current = { term, fit }
    const drawn = new Drawn()
    let socket: string | null = null
    let exited = false
    let attempt = 0
    let retry = 0
    let disposed = false
    const send = (data: string) => {
      if (socket) window.conduit.liveSend(socket, data)
    }
    const open = async () => {
      const opened = await window.conduit.liveOpen(TERMINALS_SOCKET, socketQuery(row.id, drawn.end, profile))
      if (disposed) {
        if (opened.ok) window.conduit.liveClose(opened.id)
        return
      }
      if (!opened.ok) return later()
      socket = opened.id
    }
    const later = () => {
      window.clearTimeout(retry)
      retry = window.setTimeout(() => !disposed && void open(), reconnectDelayMs(attempt++))
    }
    const off = window.conduit.onLive(event => {
      if (event.id !== socket) return
      if (event.type === 'open') {
        attempt = 0
        send(resizeFrame(term.cols, term.rows))
      } else if (event.type === 'message') {
        const frame = parseFrame(event.data)
        if (!frame) return
        if (frame.type === 'output') {
          const fresh = drawn.fresh(frame.bytes, frame.end)
          if (fresh) term.write(fresh)
        } else if (frame.type === 'exit') {
          exited = true
          term.write(`\r\n\x1b[2m${t('[The shell ended with code {code}]', { code: frame.code ?? 0 })}\x1b[0m\r\n`)
          callbacks.current.onEnded(frame.code)
        }
      } else if (event.type === 'close') {
        socket = null
        if (event.code === CLOSE_GONE && !exited) return callbacks.current.onGone()
        if (reconnects(event.code, exited)) later()
      }
    })
    const typed = term.onData(data => send(inputFrame(data)))
    const resized = term.onResize(({ cols, rows }) => send(resizeFrame(cols, rows)))
    const observer = new ResizeObserver(() => {
      if (host.current?.offsetParent) {
        try {
          fit.fit()
        } catch {
          // Not laid out yet.
        }
      }
    })
    observer.observe(host.current)
    void open()
    return () => {
      disposed = true
      window.clearTimeout(retry)
      off()
      typed.dispose()
      resized.dispose()
      observer.disconnect()
      if (socket) window.conduit.liveClose(socket)
      term.dispose()
      view.current = null
    }
  }, [row.id, profile])

  useEffect(() => {
    if (!shown || away || !view.current) return
    const { term, fit } = view.current
    const frame = requestAnimationFrame(() => {
      try {
        fit.fit()
      } catch {
        // Not laid out yet.
      }
      term.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [shown, code, away])

  return <div className="bench-terminal" ref={host} hidden={!shown} />
}
