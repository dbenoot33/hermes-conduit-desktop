import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { browserKey, drawnPageName, shownUrl, tabTitle, type BrowserBot, type BrowserPlace, type BrowserState, type BrowserTab } from '@shared/sharedBrowser'
import { barLine, botAtWork, botElsewhere, zoomChip, coverPoints, drawnBox, OVER_PAGE, reachesOver, useBrowserNote, useBrowserState } from '../state/sharedBrowser'
import { Icon } from './icons'
import { Orb } from './Orb'

/**
 * The shared browser beside the chat (Eric, 2026-11-29): a browser the user
 * and the bot both use, with the bot's own tabs and sign-ins. This draws its
 * tabs, its address bar and the room its page takes; the page itself is a
 * native one the main process lays over that room (main/sharedBrowser.ts),
 * so it stays as it is when the chat changes or the browser moves to a
 * window of its own. Nothing of this page can be drawn over a native page:
 * when a menu or a sheet would be, the page gives way to a still picture of
 * itself, drawn here, until the room is clear again.
 */
export function SharedBrowserPanel({
  bot,
  tabs,
  ownWindow = false,
  onClose
}: {
  bot: BrowserBot
  /** The side panel's tabs, atop it. */
  tabs?: ReactNode
  /** This page is the browser's own window. */
  ownWindow?: boolean
  onClose?: () => void
}) {
  const key = browserKey(bot.host, bot.profile)
  const state = useBrowserState(key)
  const active = state?.tabs.find(tab => tab.id === state.activeId) ?? null
  const botName = bot.botName || 'Hermes'
  const area = useRef<HTMLDivElement>(null)
  const address = useRef<HTMLInputElement>(null)
  const [typed, setTyped] = useState('')
  const [editing, setEditing] = useState(false)
  const [note, setNote, noteKind] = useBrowserNote(active)
  const [still, setStill] = useState<string | null>(null)
  const [here, setHere] = useState(true)
  const elsewhere = !ownWindow && state?.inWindow === true

  // The address bar follows the page while it isn't being typed in.
  const shown = active?.url ? shownUrl(active.url) : ''
  useEffect(() => {
    if (!editing) setTyped(shown)
  }, [shown, editing, active?.id])
  // A new tab takes the keys before it is there, from the + button and from the keyboard alike: the bar is emptied
  // of the tab before it once the empty one comes.
  const blankTab = active !== null && !active.url
  useEffect(() => {
    if (editing && blankTab) setTyped('')
  }, [active?.id])
  // Taking the keys selects the whole address, once it's drawn, so typing replaces it; never after a key has landed.
  useLayoutEffect(() => {
    if (editing) address.current?.select()
  }, [editing])

  useEffect(() => {
    const offStill = window.conduit.browser.onStill(next => {
      if (next.key === key) setStill(next.picture)
    })
    const offHere = window.conduit.browser.onHere(next => {
      if (next.key === key) setHere(next.here)
    })
    const offNote = window.conduit.browser.onNote(next => {
      if (next.key === key) setNote(next.text, next.kind)
    })
    const offFocus = window.conduit.browser.onFocusAddress(focused => {
      if (focused !== key) return
      address.current?.focus()
      address.current?.select()
    })
    return () => {
      offStill()
      offHere()
      offFocus()
      offNote()
    }
  }, [key])

  // Where the page goes: the room's place in this window, told to the main process as it moves, and whether anything is drawn over it.
  useEffect(() => {
    if (elsewhere) {
      window.conduit.browser.present(key, null)
      return
    }
    let frame = 0
    let last = ''
    let checked = 0
    let covered = false
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick)
      const el = area.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (now - checked > 120) {
        checked = now
        covered =
          document.visibilityState === 'hidden' ||
          coverPoints(rect).some(([x, y]) => {
            const top = document.elementFromPoint(x, y)
            return !!top && top !== el && !el.contains(top)
          }) ||
          [...document.querySelectorAll(OVER_PAGE)].some(over => !el.contains(over) && !over.contains(el) && over.checkVisibility({ visibilityProperty: true }) && reachesOver(rect, drawnBox(over)))
      }
      const place: BrowserPlace = { x: rect.left, y: rect.top, width: rect.width, height: rect.height, covered }
      const said = `${Math.round(place.x)},${Math.round(place.y)},${Math.round(place.width)},${Math.round(place.height)},${covered}`
      if (said === last) return
      last = said
      window.conduit.browser.present(key, place, botName)
    }
    frame = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(frame)
      window.conduit.browser.present(key, null)
      setStill(null)
    }
  }, [key, botName, elsewhere])

  const command = window.conduit.browser.command
  const go = (e: React.FormEvent) => {
    e.preventDefault()
    const text = typed.trim()
    if (!text) return
    setEditing(false)
    address.current?.blur()
    // A page Hermes drew shows its file's name there, which is no address to go to: Enter on it loads the page again.
    if (active && text === shown && drawnPageName(active.url) !== null) command(key, { kind: 'reload', tabId: active.id })
    else if (active) command(key, { kind: 'go', tabId: active.id, address: text })
    else command(key, { kind: 'new', url: text })
  }
  const blank = !active || !active.url
  const chip = zoomChip(state)

  return (
    <aside className={ownWindow ? 'ws-panel sb-panel sb-window' : 'ws-panel sb-panel'} aria-label={t('Browser')}>
      {tabs}
      <BrowserTabs state={state} botName={botName} onPick={id => command(key, { kind: 'activate', tabId: id })} onClose={id => command(key, { kind: 'close', tabId: id })} onNew={() => {
        command(key, { kind: 'new' })
        address.current?.focus()
      }} />
      <form className="sb-bar" onSubmit={go}>
        <button type="button" className="staged-remove" aria-label={t('Back')} title={t('Back')} disabled={!active?.canGoBack} onClick={() => active && command(key, { kind: 'back', tabId: active.id })}>
          <Icon name="back" />
        </button>
        <button type="button" className="staged-remove" aria-label={t('Forward')} title={t('Forward')} disabled={!active?.canGoForward} onClick={() => active && command(key, { kind: 'forward', tabId: active.id })}>
          <Icon name="chevron" />
        </button>
        <button
          type="button"
          className="staged-remove"
          aria-label={active?.loading ? t('Stop') : t('Reload')}
          title={active?.loading ? t('Stop') : t('Reload')}
          disabled={blank}
          onClick={() => active && command(key, { kind: active.loading ? 'stop' : 'reload', tabId: active.id })}
        >
          <Icon name={active?.loading ? 'close' : 'refresh'} />
        </button>
        <input
          ref={address}
          className="sb-address"
          value={typed}
          spellCheck={false}
          aria-label={t('Address')}
          placeholder={t('Search or type an address')}
          onChange={e => setTyped(e.target.value)}
          onFocus={() => {
            setEditing(true)
            // The whole address, as it is, to change or copy. A page Hermes drew keeps its file's name: the
            // address the app made for it is no one to copy or go to, and Enter on the name loads it again.
            if (active?.url && drawnPageName(active.url) === null) setTyped(active.url)
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={e => {
            if (e.key !== 'Escape') return
            setEditing(false)
            setTyped(shown)
            e.currentTarget.blur()
          }}
        />
        {chip && (!blank || state?.zoom?.fit === false) ? (
          // The page's size (desktop issue 1154): shown while it isn't drawn at its own size, its menu Fit Width, 100% and a size up or down.
          // A size the user picked shows on a blank tab too, so the way back to Fit Width stays in the bar.
          <button type="button" className="staged-remove sb-zoom" aria-label={t('Page Size')} title={t('Page Size')} aria-haspopup="menu" onClick={() => window.conduit.browser.zoomMenu(key)}>
            {chip}
            <Icon name="chevronDown" />
          </button>
        ) : null}
        {state?.canMark && !(active && drawnPageName(active.url) !== null) ? (
          <button
            type="button"
            className={`staged-remove sb-mark${active?.marking ? ' on' : ''}`}
            aria-label={t('Mark Things for {agent}', { agent: botName })}
            title={t('Mark Things for {agent}', { agent: botName })}
            aria-pressed={!!active?.marking}
            disabled={blank}
            onClick={() => active && command(key, { kind: 'mark', tabId: active.id, on: !active.marking })}
          >
            <Icon name="pin" />
            {/* The pin alone said too little (Eric, 2026-11-30: "i can't even figure out how to mark something"); a narrow bar keeps only the pin. */}
            <span className="sb-mark-label">{t('Mark')}</span>
          </button>
        ) : null}
        <button type="button" className="staged-remove" aria-label={t('Fill a Saved Sign-In')} title={t('Fill a Saved Sign-In')} disabled={blank} onClick={() => window.conduit.browser.vaultMenu(key)}>
          <Icon name="key" />
        </button>
        {ownWindow ? (
          <button type="button" className="staged-remove" aria-label={t('Back Beside the Chat')} title={t('Back Beside the Chat')} onClick={() => window.close()}>
            <Icon name="mainWindow" />
          </button>
        ) : (
          <button type="button" className="staged-remove" aria-label={t('Open in Its Own Window')} title={t('Open in Its Own Window')} onClick={() => window.conduit.browser.openWindow(bot)}>
            <Icon name="window" />
          </button>
        )}
        {onClose ? (
          <button type="button" className="staged-remove" aria-label={t('Close')} title={t('Close')} onClick={onClose}>
            <Icon name="close" />
          </button>
        ) : null}
      </form>
      {state && barLine(state, active) === 'working' ? (
        <div className="sb-working" role="status">
          {botAtWork(state) ? <Orb state="searching" /> : <span className={state.paused ? 'sb-working-dot paused' : 'sb-working-dot'} />}
          <span className="sb-working-text">{state.paused ? (botElsewhere(state) ? t('{bot} is paused in another tab', { bot: botName }) : t('{bot} is paused here', { bot: botName })) : state.asking ? t('{bot} is waiting for your OK in the chat', { bot: botName }) : botElsewhere(state) ? t('{bot} is working in another tab', { bot: botName }) : t('{bot} is working here', { bot: botName })}</span>
          {botElsewhere(state) ? (
            <button type="button" className="link" onClick={() => command(key, { kind: 'activate', tabId: botElsewhere(state)! })}>
              {t('Show Tab')}
            </button>
          ) : null}
          <button type="button" className="link" onClick={() => command(key, { kind: 'pause', paused: !state.paused })}>
            {state.paused ? t('Resume') : t('Pause')}
          </button>
        </div>
      ) : null}
      {active && barLine(state, active) === 'marking' ? (
        <div className="sb-working" role="status">
          <span className="sb-working-dot marking" />
          <span className="sb-working-text marking">
            {t('Click what you want {agent} to look at. Your marks go with your next message.', { agent: botName })}
          </span>
          <button type="button" className="link" onClick={() => command(key, { kind: 'mark', tabId: active.id, on: false })}>
            {t('Done')}
          </button>
        </div>
      ) : null}
      {note && noteKind === 'passkey' && active ? (
        <div className="bench-note bench-note-action" role="status">
          <span>{note}</span>
          <button type="button" className="link" onClick={() => command(key, { kind: 'outside', tabId: active.id })}>
            {t('Open in Browser')}
          </button>
        </div>
      ) : !note && active?.untrusted ? (
        <div className="bench-note bench-note-action" role="status">
          <span>{active.error}</span>
          <button type="button" className="link" title={t('Until you quit CollaborativeIA')} onClick={() => command(key, { kind: 'trust', tabId: active.id, host: active.untrusted! })}>
            {t('Open Anyway')}
          </button>
        </div>
      ) : note || active?.error ? (
        <div className="bench-note">{note ?? active?.error}</div>
      ) : null}
      <div ref={area} className="sb-page" style={still && here && !elsewhere ? { backgroundImage: `url(${still})` } : undefined}>
        {elsewhere ? (
          <div className="sb-empty">
            <Icon name="window" />
            <p>{t('This browser is in its own window.')}</p>
            <div className="sb-empty-actions">
              <button className="link" onClick={() => window.conduit.browser.openWindow(bot)}>
                {t('Show Window')}
              </button>
              <button className="link" onClick={() => window.conduit.browser.closeWindow(key)}>
                {t('Bring It Back Here')}
              </button>
            </div>
          </div>
        ) : !here ? (
          <div className="sb-empty">
            <Icon name="window" />
            <p>{t('This browser is showing in another window.')}</p>
            <div className="sb-empty-actions">
              <button className="link" onClick={() => window.conduit.browser.claim(key)}>
                {t('Show It Here')}
              </button>
            </div>
          </div>
        ) : blank ? (
          <div className="sb-empty">
            <Icon name="globe" />
            <p>{t('Type an address above, or ask {agent} to open a page.', { agent: botName })}</p>
            <p className="sb-empty-more">{t('You and {agent} both use this browser. Its tabs and sign-ins are kept for {agent} alone.', { agent: botName })}</p>
          </div>
        ) : null}
      </div>
    </aside>
  )
}

function BrowserTabs({ state, botName, onPick, onClose, onNew }: { state: BrowserState | null; botName: string; onPick: (id: string) => void; onClose: (id: string) => void; onNew: () => void }) {
  const tabs = state?.tabs ?? []
  return (
    <div className="sb-tabs" role="tablist" aria-label={t('Tabs')}>
      {tabs.map(tab => (
        <BrowserTabButton key={tab.id} tab={tab} on={tab.id === state?.activeId} botName={botName} botHere={!!state?.botTabId && state.botTabId === tab.id} onPick={() => onPick(tab.id)} onClose={() => onClose(tab.id)} />
      ))}
      <button type="button" className="staged-remove sb-tab-new" aria-label={t('New Tab')} title={t('New Tab')} onClick={onNew}>
        <Icon name="plus" />
      </button>
    </div>
  )
}

function BrowserTabButton({ tab, on, botName, botHere, onPick, onClose }: { tab: BrowserTab; on: boolean; botName: string; botHere: boolean; onPick: () => void; onClose: () => void }) {
  const title = tabTitle(tab, t('New Tab'))
  return (
    <div
      className={`sb-tab${on ? ' on' : ''}`}
      role="tab"
      aria-selected={on}
      tabIndex={0}
      title={tab.url ? `${title}\n${tab.url}` : title}
      onClick={onPick}
      onAuxClick={e => {
        // A middle click closes the tab, as in a browser.
        if (e.button === 1) onClose()
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onPick()
        }
      }}
    >
      {tab.loading ? <span className="sb-tab-loading" aria-hidden="true" /> : null}
      <span className="sb-tab-title">{title}</span>
      {botHere ? (
        <span className="sb-tab-bot using" title={t('{bot} is using this tab', { bot: botName })} aria-label={t('{bot} is using this tab', { bot: botName })} />
      ) : tab.byBot ? (
        <span className="sb-tab-bot" title={t('Opened by the agent')} aria-label={t('Opened by the agent')} />
      ) : null}
      <button
        type="button"
        className="sb-tab-close"
        aria-label={t('Close Tab')}
        title={t('Close Tab')}
        onClick={e => {
          e.stopPropagation()
          onClose()
        }}
      >
        <Icon name="close" />
      </button>
    </div>
  )
}

/** The browser's own window: the same browser, alone. */
export function BrowserWindowPage({ bot }: { bot: BrowserBot }) {
  useEffect(() => {
    document.title = bot.botName ? t('{agent}’s Browser', { agent: bot.botName }) : t('Browser')
  }, [bot.botName])
  return (
    <div className="sb-window-page">
      <SharedBrowserPanel bot={bot} ownWindow />
    </div>
  )
}
