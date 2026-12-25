/**
 * The shared browser's panel state (shared/sharedBrowser.ts has what the
 * browser is): a bot's tabs as the main process holds them, and whether the
 * panel beside the chat was left open on this computer.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { browserKey, emptyBrowser, isWebAddress, siteOf, tabTitle, type BrowserAsk, type BrowserAwayTask, type BrowserBot, type BrowserChat, type BrowserChatRef, type BrowserNote, type BrowserState, type BrowserTab } from '../../../shared/sharedBrowser'
import { CHAT_LEAST, PANEL_COLUMN, type ColumnBounds } from './columnWidths'
import { addTurnBrowser, reportBrowserClosed, watchMarksServed } from './turnSurface'

export { clippedBox, coverPoints, drawnBox, OVER_PAGE, reachesOver } from './pageCover'

/** A bot's browser, read now and kept as it changes. */
export function useBrowserState(key: string | null): BrowserState | null {
  const [state, setState] = useState<BrowserState | null>(null)
  useEffect(() => {
    if (!key) {
      setState(null)
      return
    }
    let live = true
    setState(current => (current?.key === key ? current : emptyBrowser(key)))
    const off = window.conduit.browser.onState(next => {
      if (next.key === key) setState(next)
    })
    void window.conduit.browser.state(key).then(first => {
      if (live && first) setState(first)
    })
    return () => {
      live = false
      off()
    }
  }, [key])
  return state
}

/**
 * The note under the browser's bar (Mark's "still loading", a password manager's answer): it goes when the tab or its
 * address changes. Mark's loading notes also go once the page is in, marking starts or the tab takes an error line
 * (a refused address, a page that stopped working), which change neither, so the error shows instead; a recovery
 * note stays once the page is back but yields to an error line too, so a recovery reload that failed shows its
 * error; any other note stays then, a password manager's said while the page was loading included (#899).
 */
export function useBrowserNote(active: BrowserTab | null): [string | null, (note: string | null, kind?: BrowserNote['kind']) => void, BrowserNote['kind']] {
  const [note, setNote] = useState<{ text: string; kind?: BrowserNote['kind'] } | null>(null)
  useEffect(() => setNote(null), [active?.id, active?.url])
  const loaded = active !== null && !active.loading
  const marking = active?.marking === true
  const error = active?.error ?? null
  useEffect(() => {
    if (!(loaded || marking || error)) return
    setNote(current => {
      if (current?.kind === 'loading') return null
      if (error && current?.kind === 'recovery') return null
      return current
    })
  }, [loaded, marking, error])
  const set = useCallback((text: string | null, kind?: BrowserNote['kind']) => setNote(text === null ? null : { text, kind }), [])
  return [note?.text ?? null, set, note?.kind]
}

export const BROWSER_COLUMN: ColumnBounds = { key: 'conduit.browserWidth', min: 380, max: 1800 }
/** The browser beside the chat takes this share of the room beside the list until the user drags it (desktop issue 1155). */
export const BROWSER_STANDARD_SHARE = 0.5

/** The most the browser takes in a room: all but the chat's least width (CHAT_LEAST, as beside every other panel), and never under a panel's least. */
const browserMost = (room: number) => Math.max(PANEL_COLUMN.min, room - CHAT_LEAST)

/**
 * The browser panel's width in the room the chat and it share: the user's,
 * never so wide the chat has less than its least width beside it (desktop
 * issue 1155: a width dragged in a big window crushed the chat in a small
 * one). Undragged, it takes half the room, so a page and its chat sit side
 * by side; dragged, it takes as much of the room as leaves the chat that
 * least width (desktop issue 1393: half cramped a page the user was working
 * through with the bot). A room too small for both keeps the panel at a
 * panel's least width and the chat narrows, as beside any panel.
 */
export function shownBrowserWidth(stored: number | null, room: number): number {
  const most = browserMost(room)
  const standard = Math.max(PANEL_COLUMN.min, Math.min(Math.round(room * BROWSER_STANDARD_SHARE), most))
  return Math.min(stored ?? standard, most, BROWSER_COLUMN.max)
}

/** The browser divider's bounds in that room: dragging and its End key stop at the most it shows. */
export function browserBounds(room: number): ColumnBounds {
  const max = Math.min(BROWSER_COLUMN.max, browserMost(room))
  return { ...BROWSER_COLUMN, min: Math.min(BROWSER_COLUMN.min, max), max }
}

const OPEN_KEY = 'conduit.browserOpen'

/** Whether the browser was left open beside the chat, on this computer. */
export function readBrowserOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === '1'
  } catch {
    return false
  }
}

export function writeBrowserOpen(open: boolean): void {
  try {
    if (open) localStorage.setItem(OPEN_KEY, '1')
    else localStorage.removeItem(OPEN_KEY)
  } catch {
    // Kept for this window only.
  }
}

/** The page that goes with a message, as the composer's Viewing chip draws it. */
export interface ViewingChip {
  site: string
  title: string
  /** The bot is acting in the browser now: the chip's globe is the orb. */
  working: boolean
  onLeaveOut: () => void
  /** What the user marked on the page, each a chip beside this one. */
  marks: { n: number; label: string }[]
  onUnmark: (n: number) => void
}

/** The bot's hands are on the browser: acting, not paused and not held waiting for the user's OK. */
export const botAtWork = (state: Pick<BrowserState, 'working' | 'paused' | 'asking'> | null): boolean => !!state && state.working && !state.paused && !state.asking

/** What the main process hears of the chat a page shows: its session, its bot's browser, and whether its plugin takes marks once that's known. */
export function chatNote(sessionId: string | null, key: string | null, marks: boolean | null, open?: BrowserChatRef): BrowserChat {
  return { sessionId: key ? sessionId : null, key, ...(key && marks !== null ? { marks } : {}), ...(key && sessionId && open ? { open } : {}) }
}

/** The browser tasks that go on with their chat off screen, left in this window (desktop issue 2007). */
export function useAwayBrowsers(): BrowserAwayTask[] {
  const [tasks, setTasks] = useState<BrowserAwayTask[]>([])
  useEffect(() => {
    let live = true
    let told = false
    const off = window.conduit.browser.onAway(next => {
      told = true
      setTasks(next)
    })
    // What was said while this was asked is newer; the website demo, which has no browser, answers with nothing.
    void window.conduit.browser.away().then(first => live && !told && first && setTasks(first))
    return () => {
      live = false
      off()
    }
  }, [])
  return tasks
}

/** What such a task is doing, in words. */
export function awayLine({ botName: bot, state }: Pick<BrowserAwayTask, 'botName' | 'state'>): string {
  if (state === 'asking') return t('{bot} is waiting for your OK in its chat', { bot })
  if (state === 'paused') return t('{bot} is paused in its browser', { bot })
  if (state === 'waiting') return t('{bot} is waiting to use its browser', { bot })
  if (state === 'between') return t('{bot} is between steps in its browser', { bot })
  return t('{bot} is working in its browser', { bot })
}

/** Which page a chat's messages go with: the one on screen in its bot's browser, unless it was left out. */
export function viewedPage(state: BrowserState | null, shown: boolean, leftOut: string | null): { url: string; title: string } | null {
  if (!state || !(shown || state.inWindow)) return null
  const page = state.tabs.find(tab => tab.id === state.activeId)
  // Only a web page goes with a message: a page Hermes drew, opened here from Conduit, has no address to send.
  if (!page?.url || !isWebAddress(page.url) || page.url === leftOut) return null
  return { url: page.url, title: tabTitle(page, siteOf(page.url) || page.url) }
}

/**
 * A chat's side of its bot's browser: the main process hears which chat
 * this page shows (so the bot's requests for it reach that browser), a page
 * the bot opens shows the browser, the page menu's Ask lands in the draft,
 * and the page on screen goes with each message until it's left out.
 */
export function useChatBrowser(options: {
  /** The chat's bot, null where this page shows no chat. */
  bot: BrowserBot | null
  /** The chat's live session id. */
  sessionId: string | null
  /** The same as it stands this instant: a new chat's is made by its first send, before this page draws it. */
  liveSession?: () => string | null
  /** How the chat is opened again, for its browser task once it's off screen; none for a chat not stored yet. */
  open?: BrowserChatRef
  /** The browser's panel is open beside this chat. */
  panelShown: boolean
  /** The bot opened a page: show the browser. */
  onReveal: () => void
  onAsk: (ask: BrowserAsk) => void
  /** The user allowed a press the bot had stopped waiting on: the chat sends the bot its go-ahead. */
  onGoAhead?: (text: string) => void
}): { key: string | null; state: BrowserState | null; viewing: ViewingChip | undefined } {
  const { bot, sessionId, panelShown } = options
  const key = bot ? browserKey(bot.host, bot.profile) : null
  const state = useBrowserState(key)
  const latest = useRef(options)
  latest.current = options
  const keyRef = useRef(key)
  keyRef.current = key
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId
  // Whether this chat's plugin takes the user's marks with a message: the browser's bar has Mark only then.
  // Null until the chat's dashboard has said: the browser keeps the Mark it has, which another window's chat may have given it.
  // Asked again when the dashboard comes back from a restart, which is how a plugin update that brings Mark takes hold.
  const [marksTaken, setMarksTaken] = useState<{ key: string; taken: boolean } | null>(null)
  useEffect(() => {
    if (!key) return
    return watchMarksServed(taken => setMarksTaken({ key, taken }))
  }, [key])
  const marks = key && marksTaken?.key === key ? marksTaken.taken : null
  const open = options.open
  useEffect(() => {
    window.conduit.browser.noteChat(chatNote(sessionId, key, marks, open))
  }, [sessionId, key, marks, open?.storedId, open?.title, open?.botChat])
  useEffect(() => {
    const offReveal = window.conduit.browser.onReveal(revealed => {
      if (revealed === keyRef.current) latest.current.onReveal()
    })
    const offAsk = window.conduit.browser.onAsk(ask => {
      if (ask.key !== keyRef.current) return
      // What was asked about is this page: it goes with the message even if it had been left out.
      setLeftOut(null)
      latest.current.onAsk(ask)
    })
    const offGoAhead = window.conduit.browser.onGoAhead(go => {
      if (go.key === keyRef.current && go.sessionId === sessionRef.current) latest.current.onGoAhead?.(go.text)
    })
    // Main tells the window whose chat asked; the chat it is about reports it, once.
    const offClosed = window.conduit.browser.onClosed(closed => {
      if (closed.key === keyRef.current && closed.sessionId === sessionRef.current) reportBrowserClosed(closed)
    })
    return () => {
      offReveal()
      offAsk()
      offGoAhead()
      offClosed()
      window.conduit.browser.noteChat({ sessionId: null, key: null })
    }
  }, [])
  const [leftOut, setLeftOut] = useState<string | null>(null)
  // A page left out of one bot's messages isn't left out of another's that happens to be on the same address.
  useEffect(() => setLeftOut(null), [key])
  const page = viewedPage(state, panelShown, leftOut)
  const sent = !!page
  // Page or no page, the chat's messages say its bot has this browser, so the bot knows it can open one.
  // A new chat's first message too: its session is asked for as it's sent.
  useEffect(() => {
    if (!key) return
    return addTurnBrowser({ session: () => (latest.current.liveSession ? latest.current.liveSession() : sessionRef.current), key, page: sent })
  }, [sent, key])
  const url = page?.url
  const shown = state?.tabs.find(tab => tab.id === state.activeId)
  return {
    key,
    state,
    viewing: page
      ? {
          site: siteOf(page.url),
          title: page.title,
          working: botAtWork(state),
          onLeaveOut: () => setLeftOut(url ?? null),
          marks: shown?.marks ?? [],
          onUnmark: n => {
            if (key && shown) window.conduit.browser.command(key, { kind: 'unmark', tabId: shown.id, n })
          }
        }
      : undefined
  }
}

/** What the page menu's Ask puts in the draft: the selected words as a quote, a link or a picture as its address. */
export function askedDraft(ask: BrowserAsk): { text: string } | { insert: string } | null {
  if (ask.selection) return { text: ask.selection }
  const picked = ask.link ?? ask.image
  return picked ? { insert: picked } : null
}

/**
 * The one line under the browser's bar: Mark's while the user marks (the bot presses nothing on a page being
 * marked, and its own line comes back with Done), otherwise the bot's while it works or is paused (#899).
 */
export function barLine(state: Pick<BrowserState, 'working' | 'paused'> | null | undefined, active: Pick<BrowserTab, 'marking'> | null | undefined): 'marking' | 'working' | null {
  if (active?.marking) return 'marking'
  return state?.working || state?.paused ? 'working' : null
}

/** The tab the bot is working in while the user looks at another one, or null when it works in the tab on screen (desktop#1928). */
export function botElsewhere(state: Pick<BrowserState, 'working' | 'botTabId' | 'activeId'> | null | undefined): string | null {
  if (!state?.working || !state.botTabId) return null
  return state.botTabId === state.activeId ? null : state.botTabId
}

/** What the page size chip says, or null while pages are drawn at their own size: "Fit 61%", or a size the user picked. */
export function zoomChip(state: Pick<BrowserState, 'zoom'> | null): string | null {
  const zoom = state?.zoom
  if (!zoom || (zoom.fit && zoom.factor >= 1)) return null
  const percent = `${Math.round(zoom.factor * 100)}%`
  return zoom.fit ? t('Fit {percent}', { percent }) : percent
}
