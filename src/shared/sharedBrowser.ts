/**
 * The shared browser (Eric, 2026-11-29): a browser beside the chat that the
 * user and the bot both use. It looks and works as a desktop browser does
 * (native pages, tabs, an address bar, sign-ins that stay), the user browses
 * in it with or without the bot, and the bot opens, reads and uses the same
 * pages through Hermes' own in-app browser tools, which this app answers.
 *
 * Each bot has its own browser: its tabs and its sign-ins are kept per
 * dashboard and profile ("i do different things with each bot", Eric,
 * 2026-11-29), and every chat with that bot shows the same tabs. The pages
 * live in the main process (main/sharedBrowser.ts), so they stay as they are
 * when the chat changes, when the panel closes and when the browser moves to
 * a window of its own.
 *
 * Kept free of Electron so the rules are tested on their own.
 */
import { isLoopbackHost } from './browserAddress'

/** The bot a browser belongs to: its dashboard's address and its profile. */
export interface BrowserBot {
  host: string
  profile: string
  /** The bot's name, for the window's title and the page menu's Ask. */
  botName?: string
}

/** A browser's key: its dashboard and its profile. */
export function browserKey(host: string, profile: string | undefined): string {
  return `${host}\u001f${profile || 'default'}`
}

export function parseBrowserKey(key: string): { host: string; profile: string } | null {
  const at = key.lastIndexOf('\u001f')
  return at <= 0 || at === key.length - 1 ? null : { host: key.slice(0, at), profile: key.slice(at + 1) }
}

/** One tab, as the panel draws it. */
export interface BrowserTab {
  id: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Why the page didn't open, when it didn't. */
  error?: string
  /** The site whose certificate stopped it, when the user can open it anyway (desktop issue 1967). */
  untrusted?: string
  /** The bot opened this tab. */
  byBot?: boolean
  /** Mark is on in this tab's page: a click pins a mark for the bot instead of pressing. */
  marking?: boolean
  /** The user's marks on this tab's page, by number, each with a few words for its chip. */
  marks?: { n: number; label: string }[]
}

/** A bot's browser, as its panel or its window draws it. */
export interface BrowserState {
  key: string
  tabs: BrowserTab[]
  activeId: string | null
  /** It's in a window of its own: the panel points there. */
  inWindow: boolean
  /** The bot is acting in it now (its working line). */
  working: boolean
  /** The tab the bot is using this turn, while the turn holds it, pauses between steps included (desktop issue 1928): its tab in the strip says so, whichever is on screen. */
  botTabId?: string
  /** The bot's actions are paused by the user. */
  paused: boolean
  /** The bot is held at a press, waiting for the user's OK on the card in the chat. */
  asking?: boolean
  /** A chat showing this browser can send the user's marks to its bot (its plugin takes them): the bar has Mark. */
  canMark?: boolean
  /** How big its pages are drawn (desktop issue 1154). */
  zoom?: BrowserZoom
}

/**
 * How big a browser's pages are drawn (desktop issue 1154): fitted to the width they're shown at (the
 * default), or a size the user picked, which every page of that browser keeps until they pick Fit Width.
 */
export interface BrowserZoom {
  /** Fit Width is on: the size follows the page area's width. */
  fit: boolean
  /** The pages' zoom factor now: 1 draws a page at its own size. */
  factor: number
}

/** A page area narrower than this, in the window's pixels, shows its page scaled down to fit (desktop issue 1154). */
export const FIT_PAGE_WIDTH = 1024
/** Fit Width never scales a page below this: past it the page scrolls sideways, as it does at 100%. */
export const FIT_FLOOR = 0.5
/** Zoom In and Zoom Out go through these sizes, as a browser's do. */
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]

/** Room kept for a page's own vertical scrollbar, which Windows and Linux draw inside the page area. */
export const FIT_SCROLLBAR = 16

/** The zoom that fits a page FIT_PAGE_WIDTH wide, and its scrollbar, into a page area `width` wide: never above 1 or below FIT_FLOOR, rounded down so it fits. */
export function fitZoom(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1
  return Math.min(1, Math.max(FIT_FLOOR, Math.floor((width / (FIT_PAGE_WIDTH + FIT_SCROLLBAR)) * 100) / 100))
}

/** The next size up or down from `from`, held at the first and last of ZOOM_STEPS. */
export function zoomStep(from: number, toward: 'in' | 'out'): number {
  if (toward === 'in') return ZOOM_STEPS.find(step => step > from + 0.004) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]!
  return [...ZOOM_STEPS].reverse().find(step => step < from - 0.004) ?? ZOOM_STEPS[0]!
}

/** A size the user picked, as kept: one of ZOOM_STEPS, else none (Fit Width). */
export function keptZoom(raw: unknown): number | undefined {
  return typeof raw === 'number' && ZOOM_STEPS.includes(raw) ? raw : undefined
}

/** What the zoom does to a browser's size after `to`: undefined is Fit Width, a number the size picked. */
export function zoomTo(to: 'fit' | 'actual' | 'in' | 'out', now: BrowserZoom): number | undefined {
  if (to === 'fit') return undefined
  if (to === 'actual') return 1
  return zoomStep(now.factor, to)
}

export const emptyBrowser = (key: string): BrowserState => ({ key, tabs: [], activeId: null, inWindow: false, working: false, paused: false })

/** Where the panel's page area is in its window, in CSS pixels, and whether something of the app's covers it. */
export interface BrowserPlace {
  x: number
  y: number
  width: number
  height: number
  /** A menu, a sheet or a dialog is drawn over the page area: the page gives way to a still picture of itself. */
  covered: boolean
}

export type BrowserCommand =
  | { kind: 'new'; url?: string }
  | { kind: 'close'; tabId: string }
  | { kind: 'activate'; tabId: string }
  | { kind: 'go'; tabId: string; address: string }
  | { kind: 'back' | 'forward' | 'stop'; tabId: string }
  | { kind: 'reload'; tabId: string; ignoreCache?: boolean }
  | { kind: 'move'; tabId: string; before: string | null }
  | { kind: 'pause'; paused: boolean }
  /** Mark on or off in a tab's page. */
  | { kind: 'mark'; tabId: string; on: boolean }
  /** One of the user's marks comes off, or with no number all of them, and Mark ends. */
  | { kind: 'unmark'; tabId: string; n?: number }
  /** A message went with the page of this tab and these marks on it (marksNamed): they come down and Mark ends there, unless the user has marked since. */
  | { kind: 'marks-sent'; tabId: string; marks: string }
  /** The tab's page opens in the user's own browser (the passkey note's Open in Browser). */
  | { kind: 'outside'; tabId: string }
  /** The user's Open Anyway past the certificate of this site, the one the tab says. */
  | { kind: 'trust'; tabId: string; host: string }
  /** The browser's pages fit the width again, go back to their own size, or one size up or down (desktop issue 1154). */
  | { kind: 'zoom'; to: 'fit' | 'actual' | 'in' | 'out' }

/** The most tabs one bot's browser keeps open; the bot's oldest unpinned tab gives way past it. */
export const MAX_TABS = 40

export const SEARCH_URL = 'https://www.google.com/search?q='

const SCHEME = /^[a-z][a-z0-9+.-]*:/i
/** A typed word that reads as a site: a dotted name, an IP address, with an optional port and path. */
const SITE = /^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#].*)?$|^(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:[/?#].*)?$|^\[[0-9a-f:]+\](?::\d{1,5})?(?:[/?#].*)?$/i

/** A typed address by its number (a device on the user's network): those answer plain http far more often than https. */
const NUMBERED = /^(?:(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\])(?::\d{1,5})?(?:[/?#].*)?$/i

export type TypedAddress = { url: string } | { note: 'this-computer' | 'unsupported' | 'empty' }

/**
 * What a typed address opens: an http or https address as it is, a site's
 * name with https before it (a numbered address with http), anything else
 * as a search. An address on this
 * computer (localhost) isn't opened: a web page here never reaches it.
 */
export function typedAddress(typed: string): TypedAddress {
  const text = typed.trim()
  if (!text) return { note: 'empty' }
  let url: string
  if (/^https?:\/\//i.test(text)) url = text
  else if (/^localhost(?::\d{1,5})?(?:[/?#].*)?$/i.test(text)) return { note: 'this-computer' }
  else if (SCHEME.test(text) && !/^[^/]+:\d{1,5}(?:[/?#].*)?$/.test(text)) return { note: 'unsupported' }
  else if (!/\s/.test(text) && SITE.test(text)) url = `${NUMBERED.test(text) ? 'http' : 'https'}://${text}`
  else return { url: `${SEARCH_URL}${encodeURIComponent(text)}` }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { url: `${SEARCH_URL}${encodeURIComponent(text)}` }
  }
  if (isLoopbackHost(parsed.hostname)) return { note: 'this-computer' }
  return { url: parsed.toString() }
}

/** An address the bot asked to open: http or https only, never this computer. */
export function botAddress(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const typed = typedAddress(raw)
  if (!('url' in typed)) return null
  // A bot's words are an address, never a search.
  return typed.url.startsWith(SEARCH_URL) && !raw.trim().startsWith(SEARCH_URL) ? null : typed.url
}

/** Whether a tab may load an address at all: a web page, never a file, an app page or this computer. Every way in is checked before it; this is the last word. */
export function tabLoads(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false
  try {
    return !isLoopbackHost(new URL(url).hostname)
  } catch {
    return false
  }
}

/** A web page's address: what a tab keeps between runs, sends with a message and opens in the computer's browser. */
export const isWebAddress = (url: string): boolean => /^https?:\/\//i.test(url)

/**
 * The address of a page Hermes drew, opened in a tab from Conduit (an HTML
 * artifact's Open in Browser): `conduit-page://<id>/<file name>`. The app
 * alone opens one; no address typed, no link and no bot leads to it.
 */
const DRAWN_PAGE = /^conduit-page:\/\/[^/?#]+\/([^?#]*)/i

/** The file name of a page Hermes drew, from its tab's address; null for any other address. */
export function drawnPageName(url: string): string | null {
  const found = DRAWN_PAGE.exec(url)
  if (!found) return null
  try {
    return decodeURIComponent(found[1]!) || 'page.html'
  } catch {
    return found[1] || 'page.html'
  }
}

/** The address a page Hermes drew gets in a tab: the id it's served under, then its file's name. */
export function drawnPageAddress(id: string, name: string): string {
  return `conduit-page://${id}/${encodeURIComponent(name.replace(/[\\/]/g, ' ').trim() || 'page.html')}`
}

/** What the address bar shows for a page: its address without the scheme's clutter, or the file's name for a page Hermes drew. */
export function shownUrl(url: string): string {
  const drawn = drawnPageName(url)
  if (drawn !== null) return drawn
  const bare = url.replace(/^https:\/\//i, '')
  return /^[^/?#]+\/$/.test(bare) ? bare.slice(0, -1) : bare
}

/** A tab's name: its page's title, else its site. */
export function tabTitle(tab: Pick<BrowserTab, 'title' | 'url'>, blank: string): string {
  if (tab.title.trim()) return tab.title.trim()
  if (!tab.url) return blank
  const drawn = drawnPageName(tab.url)
  if (drawn !== null) return drawn
  try {
    return new URL(tab.url).hostname.replace(/^www\./, '') || blank
  } catch {
    return blank
  }
}

/** The site a page is on, for the lines that name it. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** The tab shown after `closing` goes: the one after it, else the one before. */
export function tabAfterClose(ids: readonly string[], closing: string, active: string | null): string | null {
  if (active !== closing) return active
  const at = ids.indexOf(closing)
  if (at < 0) return active
  return ids[at + 1] ?? ids[at - 1] ?? null
}

/**
 * The tab that gives way before another is added to a browser already at
 * its most (`MAX_TABS`): the oldest one the bot opened, else the oldest
 * one, never the tab on screen nor `keep` (the page whose window the new
 * tab is). Null while there's room, or when nothing can go.
 */
export function tabToMakeRoom(tabs: readonly { id: string; byBot: boolean }[], active: string | null, keep?: string, most = MAX_TABS): string | null {
  if (tabs.length < most) return null
  const spare = (tab: { id: string }) => tab.id !== active && tab.id !== keep
  return (tabs.find(tab => tab.byBot && spare(tab)) ?? tabs.find(spare))?.id ?? null
}

/**
 * The one window the page menu's Ask goes to: the window whose panel has
 * the page when it shows a chat with this bot, else the first window that
 * does, else the app's first window.
 */
export function askWindow(chatWindows: readonly number[], presents: (id: number) => boolean, first?: number): number | undefined {
  return chatWindows.find(presents) ?? chatWindows[0] ?? first
}

/** The page hash a browser's own window opens on. */
export function browserWindowHash(bot: BrowserBot): string {
  return `#browser=${encodeURIComponent(JSON.stringify(bot))}`
}

/** The bot whose browser a window of its own shows, from its page's hash; null for any other page. */
export function browserWindowRequest(hash: string): BrowserBot | null {
  const match = /^#browser=(.+)$/.exec(hash)
  if (!match) return null
  try {
    const raw = JSON.parse(decodeURIComponent(match[1]!)) as Partial<BrowserBot> | null
    if (!raw || typeof raw.host !== 'string' || !raw.host || typeof raw.profile !== 'string' || !raw.profile) return null
    return { host: raw.host, profile: raw.profile, ...(typeof raw.botName === 'string' && raw.botName ? { botName: raw.botName } : {}) }
  } catch {
    return null
  }
}

/** What's kept of a browser between runs: its tabs' addresses and the one shown. */
export interface KeptBrowser {
  tabs: { url: string; title: string; byBot?: boolean }[]
  active: number
  /** A size the user picked for its pages; none is Fit Width. */
  zoom?: number
}

export function keptBrowser(raw: unknown): KeptBrowser | null {
  const value = raw as Partial<KeptBrowser> | null
  if (!value || !Array.isArray(value.tabs)) return null
  const tabs = value.tabs
    .filter((tab): tab is { url: string; title: string; byBot?: boolean } => !!tab && typeof tab.url === 'string' && /^https?:\/\//i.test(tab.url))
    .slice(0, MAX_TABS)
    .map(tab => ({ url: tab.url, title: typeof tab.title === 'string' ? tab.title.slice(0, 300) : '', ...(tab.byBot === true ? { byBot: true } : {}) }))
  const zoom = keptZoom(value.zoom)
  // A browser with no tab to keep still keeps a size the user picked.
  if (!tabs.length && zoom === undefined) return null
  const active = typeof value.active === 'number' && Number.isInteger(value.active) && value.active >= 0 && value.active < tabs.length ? value.active : 0
  return { tabs, active, ...(zoom !== undefined ? { zoom } : {}) }
}

/**
 * What a bot's close did in the browser of `key`, for the chat `sessionId`: `asked` is what the close named
 * (nothing: the tabs the bot opened), `closed` the addresses of the tabs that went, `open` those still
 * there, and `matched` how many tabs what it named fits. Tabs on the very address named all close, however
 * many; a part of an address more than one tab has closes none. So whether anything closed is `closed`,
 * never `matched`.
 */
export interface BrowserClosed {
  key: string
  sessionId: string
  asked: string
  closed: string[]
  open: string[]
  /** How many tabs were still open, named or not. */
  openTotal: number
  matched: number
}

export const BROWSER_CLOSED_PATH = '/api/plugins/conduit_push/browser/closed'

/** The plugin's body for what a bot's close did (`BrowserClosed`). */
export function closedBody(closed: BrowserClosed): Record<string, unknown> {
  return { session_id: closed.sessionId, url: closed.asked, closed: closed.closed, open: closed.open, open_total: closed.openTotal, matched: closed.matched }
}

/** What the user picked on a page to ask the bot about (the page menu's Ask). */
export interface BrowserAsk {
  key: string
  url: string
  title: string
  selection?: string
  link?: string
  image?: string
}

/** The page on screen in a bot's browser, as a message sent with it tells the bot. */
export interface BrowserViewing {
  /** The tab the page is in, for what follows the send (its marks come down); not sent with the message. */
  tabId?: string
  url: string
  title: string
  selection: string
  /** What the user marked on the page, by number. */
  marks?: BrowserMark[]
}

/** Which marks a page has, to tell the ones a message took from ones made since: each one's number and the thing it's on. */
export function marksNamed(marks: readonly { n: number; selector: string }[] | undefined): string {
  return (marks ?? [])
    .map(mark => `${mark.n} ${mark.selector}`)
    .sort()
    .join('\n')
}

/** One of the user's marks on a page, as a message sent with it tells the bot. */
export interface BrowserMark {
  n: number
  /** What it is, in a few words. */
  what: string
  /** Its words on the page. */
  text: string
  /** A CSS selector that finds it, for the bot's own actions on it. */
  selector: string
  link?: string
  image?: string
}

/** What a press the guard holds would do. `press` is any press, for a bot set to ask before every one. */
export type GuardKind = 'spend' | 'send' | 'delete' | 'press'
/** A bot's guard: ask before a press that buys, sends or deletes; before every press; or never. */
export type GuardLevel = 'ask' | 'every' | 'never'

/** A kind of press a bot may always make on a site without asking. */
export interface Allowance {
  site: string
  kind: GuardKind
  at: number
}

/** A bot's guard, as it's kept between runs and as Settings shows it. */
export interface BotGuard {
  level: GuardLevel
  always: Allowance[]
}

/** Words the app has for the line under a browser's bar. */
export interface BrowserNote {
  key: string
  text: string
  /**
   * Mark's "still loading": over once the page is in or marking starts, where other notes stay (#899).
   * A passkey the page asked for where none can open: the note offers Open in Browser (desktop#1143).
   * The recovery reload before a locate: stays once the page is back, but gives way to an error line.
   */
  kind?: 'loading' | 'passkey' | 'recovery'
}

/** A browser on this computer whose sign-ins can be copied into a bot's: Firefox, Chrome, Edge, Brave or Chromium. */
export interface SigninSource {
  id: string
  name: string
  /** It locks its sign-ins to itself (Chrome and Edge on Windows), so it's named but not offered. */
  locked?: boolean
}

/** What copying a browser's sign-ins did: how many came in, or why none could. */
export type SigninsCopied = { ok: true; copied: number; skipped: number } | { ok: false; failure: 'not-found' | 'in-use' | 'locked' | 'no-start' | 'timeout' | 'failed' }

/** The user allowed a held press after the bot stopped waiting: the chat tells the bot to go ahead. */
export interface BrowserGoAhead {
  key: string
  sessionId: string
  text: string
}

/** Which chat a window shows, so the bot's requests for that chat reach the browser beside it. */
export interface BrowserChat {
  /** The chat's live session id; null when the window shows no chat. */
  sessionId: string | null
  /** Its bot's browser. */
  key: string | null
  /** The chat's plugin takes the user's marks with a message. */
  marks?: boolean
  /** How the chat is opened again: its stored id, its title and whether it's the bot's Bot Chat. */
  open?: BrowserChatRef
}

/** A chat as it's opened again: where a browser task whose chat is off screen leads back to. */
export interface BrowserChatRef {
  storedId: string
  title?: string
  botChat?: boolean
}

/**
 * A bot's browser task that goes on while its chat is off screen (desktop issue 2007), as the window it was left in
 * says so: at work, between two steps of it, paused by the user, held for their OK, or waiting for another bot that is
 * using its browser.
 */
export interface BrowserAwayTask {
  key: string
  botName: string
  state: 'working' | 'between' | 'paused' | 'asking' | 'waiting'
}

/** The shared browser, as a window's page reaches it. */
export interface SharedBrowserApi {
  state(key: string): Promise<BrowserState>
  onState(listener: (state: BrowserState) => void): () => void
  command(key: string, command: BrowserCommand): void
  /** This window shows the browser with its page area at `place`; null when it stops. */
  present(key: string, place: BrowserPlace | null, botName?: string): void
  /** From the main window: where the docked chat in frame `frameId` sits in its page (null: gone or hidden), so a browser beside that chat lays its page there. */
  frameAt(frameId: number, at: BrowserPlace | null): void
  /** Another window has this browser's page: take it here. */
  claim(key: string): void
  /** Whether this window has the page, now and as it changes (another window showing the same browser may take it). */
  onHere(listener: (here: { key: string; here: boolean }) => void): () => void
  /** The still picture that stands in while something covers the page area; null takes it down. */
  onStill(listener: (still: { key: string; picture: string | null }) => void): () => void
  /** A page's Ctrl+L or a new tab: the address bar takes the keys. */
  onFocusAddress(listener: (key: string) => void): () => void
  openWindow(bot: BrowserBot): void
  closeWindow(key: string): void
  /** The page menu's Ask, for the chat beside the browser. */
  onAsk(listener: (ask: BrowserAsk) => void): () => void
  /** The bot opened a page: the panel shows. */
  onReveal(listener: (key: string) => void): () => void
  /** The bot closed tabs, or named some and none closed: what happened, for the plugin to tell it. */
  onClosed(listener: (closed: BrowserClosed) => void): () => void
  noteChat(chat: BrowserChat): void
  /** The browser tasks that go on with their chat off screen, left in this window, now and as they change (desktop issue 2007). */
  away(): Promise<BrowserAwayTask[]>
  onAway(listener: (tasks: BrowserAwayTask[]) => void): () => void
  /** Opens the chat such a task is in, with the page the bot is using beside it. */
  showAway(key: string): void
  /** The page on screen, with what's selected on it, for a message sent with it. */
  viewing(key: string): Promise<BrowserViewing | null>
  /**
   * A call's voice works the browser beside the chat this window shows: `action` look, open (`url`), scroll
   * (`to`), back, forward, reload or read (`start`). The answer is for the voice model (main/sharedBrowserVoice.ts).
   */
  voice(ask: Record<string, unknown>): Promise<Record<string, unknown>>
  /** Closes a bot's tabs and signs its browser out of every site. */
  clear(key: string): Promise<void>
  /** The user's own browsers on this computer whose sign-ins can be copied into a bot's (main/browserSignins.ts). */
  signinSources(): Promise<SigninSource[]>
  /** Copies the sign-ins of the user's browser `from` into a bot's browser, when the user asks (desktop#1143). */
  copySignins(key: string, from: string): Promise<SigninsCopied>
  /** A bot's guard: its level and the sites where a kind of press is always allowed. */
  guard(key: string): Promise<BotGuard>
  setGuardLevel(key: string, level: GuardLevel): Promise<BotGuard>
  /** Takes back an "always allow". */
  forgetAllowance(key: string, site: string, kind: GuardKind): Promise<BotGuard>
  /** The user allowed a held press late: this chat's window sends the bot its go-ahead. */
  onGoAhead(listener: (go: BrowserGoAhead) => void): () => void
  /** The key button: the sign-ins Hermes' vault keeps for the page's site, as a menu; picking one fills it in (never submits). */
  vaultMenu(key: string): void
  /** The page size chip: Fit Width, 100%, Zoom In and Zoom Out, as a menu (desktop issue 1154). */
  zoomMenu(key: string): void
  /** Words for the line under a browser's bar (a fill's outcome). */
  onNote(listener: (note: BrowserNote) => void): () => void
}

/** What a page's preload sends when its passkey request starts where no passkey window can open (preload/passkeyPage.ts). */
export const PASSKEY_WAITING_MESSAGE = 'conduit:passkey-waiting'
