/**
 * The shared browser's pages (shared/sharedBrowser.ts has what it is). Each
 * tab is a WebContentsView owned here, in a session of its bot's own, with no
 * way into the app (its only preload, src/preload/googleSignIn.ts, gives the page
 * nothing and acts only on Google's sign-in). A tab isn't part of any window's page: a
 * window that shows a bot's browser says where its page area is, and the tab
 * on screen is laid over it. So a page stays as it is when the chat changes,
 * when the panel closes, and when the browser moves to a window of its own.
 *
 * A native page is drawn above the window's own page, so nothing of the app
 * can be drawn over it. When a menu, a sheet or a dialog would be (the panel
 * says so), the page gives way to a still picture of itself, which the panel
 * draws in its place, until it's clear again.
 */
import { BrowserWindow, Menu, WebContentsView, app, clipboard, session, shell, webContents, type MenuItemConstructorOptions, type Session, type WebContents } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../shared/i18n'
import {
  tabToMakeRoom,
  botAddress,
  emptyBrowser,
  fitZoom,
  isWebAddress,
  keptBrowser,
  marksNamed,
  parseBrowserKey,
  tabAfterClose,
  tabLoads,
  typedAddress,
  ZOOM_STEPS,
  zoomTo,
  type BrowserCommand,
  type BrowserNote,
  type BrowserPlace,
  type BrowserState,
  type BrowserTab,
  type BrowserZoom,
  type KeptBrowser
} from '../shared/sharedBrowser'
import { writeFileAtomic } from './atomicWrite'
import { botCloses, closedAddresses, drivenTabId, openTabs, sameAddress, tabBeneath, tabForBotOpen } from './sharedBrowserBot'
import { hasOwnMenu, pageMenuTemplate } from './editMenu'
import { firefoxHeaders, GoogleSignInPages, googleSignInUserAgent, nameAfterLoad, plainUserAgent } from './browserSignInRules'
import { CertificateTrust, untrustedPage, type UntrustedPage } from './certificateTrust'
import { windowLives } from './windowLives'
import { browserGoes, errorPage, namesThisComputer } from './hostPageRules'
import { openedPageServed, serveOpenedPages } from './pages'
import { realInput, type HandsPage, type HandsReload } from './sharedBrowserHands'
import { pageFiles } from './sharedBrowserFiles'
import { PASSKEY_WAITING_MESSAGE } from '../preload/passkeyPage'
import { Traffic } from './sharedBrowserTraffic'
import { markLabel, marksFrom, marksScript, type MarkCommand, type PageMark } from './sharedBrowserMarks'

const isMac = process.platform === 'darwin'

/**
 * The world the bot's hands run their scripts in, apart from the page's own (0) and the preload's (999): they see
 * the same page, and nothing the page's scripts changed in theirs. The page can't read what the hands keep there.
 */
const HANDS_WORLD = 1000

/** The session a bot's browser keeps: its sign-ins, apart from the app's and every other bot's. */
export function browserPartition(key: string): string {
  return `persist:conduit-browser-${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
}

/** How long after a click the page is asked for its marks: the click's own handler has run by then. */
const MARK_READ_MS = 60
/** How long turning Mark on waits for a page that is still loading. */
const MARK_READY_WAIT_MS = 3_000

interface Tab {
  id: string
  /** Made when the tab is first shown: a tab kept from the last run loads when it's picked. */
  view: WebContentsView | null
  url: string
  title: string
  loading: boolean
  error?: string
  /** The page that didn't open over its certificate, for the user's Open Anyway. */
  untrusted?: UntrustedPage
  byBot: boolean
  /** The tab whose page opened this one's window: a page that closes itself gives way to it. */
  openedBy?: string
  /** Where the bot's pointer was left on this tab's page. */
  pointer?: { x: number; y: number; placed: boolean }
  /** The bot's own input is going in now: it isn't the user's. */
  sending?: number
  /** When the bot last turned the wheel: the page sends one more wheel event of its own after it. */
  wheeledAt?: number
  /** Where the bot's last pointer event went, in the window's pixels: a move says how far it came from there. */
  sentAt?: { x: number; y: number }
  /** How many times the tab has started for another page. */
  loads?: number
  /** The app's page that had the keys before the bot's typing took them, to give them back. */
  keysFrom?: WebContents | null
  /** The document the tab shows, numbered across the app: another one the moment the tab starts for a new page, and again once that page's document is in. */
  document?: number
  /** That document is in (not between two pages). */
  ready?: boolean
  /** The user has Mark on in this tab's page: a click pins a mark instead of pressing. */
  marking?: boolean
  /** The user's marks on this tab's page, as the page last said them. */
  marks?: PageMark[]
  /** One guest-only recovery reload the bot's hands may request for this tab, once. */
  handsRecoveryUsed?: boolean
  /** The bot's explicit reload: only the navigation it started can confirm it. */
  handsReload?: ReloadWatch
}

/** The bot's explicit reload: the navigation it started (its load count) and the document that navigation committed. */
interface ReloadWatch {
  failed: boolean
  loads?: number
  document?: number
}

interface Presenter {
  contentsId: number
  place: BrowserPlace
  at: number
}

interface Workspace {
  key: string
  tabs: Tab[]
  activeId: string | null
  /** The windows showing this browser, by their page's id; the newest one has the page, unless the browser has a window of its own. */
  presenters: Map<number, Presenter>
  /** Its own window's page id, while it has one. */
  windowContents: number | null
  /** The window the tab on screen is laid over now, and that tab. */
  attached: { window: BrowserWindow; tabId: string } | null
  /**
   * The tab the bot is using this turn (desktop issue 1928): its actions stay there while the user looks at
   * another tab, until the turn ends.
   */
  botTabId?: string | null
  /** The bot's tab drawn under the one on screen in that window, while the user looks at another, or out of view there while its chat is away; shown says it's drawn (nothing of the app's over the page). */
  beneath?: { window: BrowserWindow; tabId: string; shown: boolean } | null
  /** Blank popups the bot's tab opened while the user looks away: each becomes the bot's tab as it gets a page, the latest kept (desktop issue 1928). */
  botTabsNext?: string[]
  /** The window the bot's chat left in the middle of its task (desktop issue 2007): with no panel showing this browser, its tab goes on there, out of view. */
  away?: BrowserWindow | null
  /** The page whose frames are taken while it goes on out of view (`goOnAway`). */
  framed?: WebContents | null
  /** The page area's size when it was last shown: a page out of view keeps it, so nothing in it moves. */
  size?: { width: number; height: number }
  working: boolean
  /** Its bot is held at a press, waiting for the user's OK. */
  asking?: boolean
  paused: boolean
  /** The tab whose page gave way to its still picture, while one has. */
  still: string | null
  /** The window that has the page, as its panels were last told. */
  holder: number | null
  /** A chat showing this browser can send the user's marks to its bot. */
  canMark?: boolean
  /** A size the user picked for its pages (desktop issue 1154); none is Fit Width. */
  zoom?: number
  /** The size that fits the page area it's shown in now, once it's been shown. */
  fit?: number
}

export interface SharedBrowserDeps {
  /** A browser changed: its panels draw it again. */
  onState(state: BrowserState): void
  /** Whether a window showing a browser has its page, or another window does. */
  onHere(contentsId: number, key: string, here: boolean): void
  /** The still picture of the page on screen, for the window showing it; null takes it down. */
  onStill(contentsId: number, key: string, picture: string | null): void
  /** The user did something in a page (a key, a click, a scroll): the bot's hands give way. */
  onHumanInput?(key: string, tabId: string, kind: HumanInput): void
  /** The user turned Mark on in the page on screen. */
  onMarking?(key: string): void
  /** The user paused the bot in a browser, or let it go on. */
  onPaused?(key: string, paused: boolean): void
  /** The page menu's Ask: what the user picked on a page goes to the chat beside it. */
  onAsk?(key: string, ask: { url: string; title: string; selection?: string; link?: string; image?: string }): void
  /** A tab's page moved to another address or another tab came on screen. */
  onPageChanged?(key: string): void
  /** A line for the browser's panels, under its bar: why something the user asked for didn't happen. */
  onNote?(key: string, text: string, kind?: BrowserNote['kind']): void
  /** A page out of view asked something of the user (an alert or a question, where to save a file), and it was turned down. */
  onTurnedDown?(key: string, what: TurnedDown): void
}

/** What a page out of view may not put in front of the user, who is in another chat (desktop issue 2007). */
export type TurnedDown = 'box' | 'download' | 'picker'

/** What the user did in a page. */
export type HumanInput = 'key' | 'mouse' | 'scroll'

/** How long after the user's last key in the app's own page the bot's typing leaves the keys with them. */
const TYPING_HOLDS_KEYS_MS = 5000
/** The size of a page that goes on out of view before any panel has shown its browser. */
const AWAY_SIZE = { width: 1024, height: 768 }
/** The page's rounded corners, in the panel's own pixels: `.sb-page`'s border-radius in app.css. */
const PAGE_CORNER = 12

/** The bar's line when a page asks for a passkey where none can open: the request ends, and the site offers its other ways in. */
export function passkeyNote(): string {
  return t('Passkeys can’t open in CollaborativeIA’s browser on this computer. Choose another way to sign in, open the page in your browser, or copy your browser’s sign-ins in Settings › Browser & this computer.')
}

/** Why a typed address wasn't opened. */
function addressNote(note: 'this-computer' | 'unsupported' | 'empty'): string | undefined {
  return note === 'this-computer' ? t('A page here can’t open an address on this computer.') : note === 'unsupported' ? t('That address isn’t one a browser opens.') : undefined
}

export class SharedBrowser {
  private readonly spaces = new Map<string, Workspace>()
  private readonly sessions = new Set<string>()
  /** The sites the user opened past their certificate (desktop issue 1967). */
  private readonly certificates = new CertificateTrust()
  /** What each tab's page is fetching, for the bot's look at a page that has just loaded. */
  private readonly traffic = new Traffic()
  /** Tabs on Google's sign-in, whose every request goes as Firefox's (browserSignInRules.ts). */
  private readonly googlePages = new GoogleSignInPages()

  /** Firefox's name for each session's browser, made once (session()). */
  private readonly firefoxNames = new Map<Session, string>()

  /** Firefox's name, from the session's own browser name. */
  private firefoxName(pages: Session): string {
    let name = this.firefoxNames.get(pages)
    if (!name) {
      name = googleSignInUserAgent(pages.getUserAgent(), process.platform)
      this.firefoxNames.set(pages, name)
    }
    return name
  }

  /**
   * The name a tab's page reads, as its requests send it: Firefox's while it is on Google's sign-in.
   * Set as each load starts; a page a redirect brought to the sign-in is seen to once it has loaded (nameAfterLoad).
   */
  private nameFor(contents: WebContents, url: string): void {
    const named = this.googlePages.went(contents.id, url) ? this.firefoxName(contents.session) : contents.session.getUserAgent()
    if (contents.getUserAgent() !== named) contents.setUserAgent(named)
  }

  private kept: Record<string, KeptBrowser> | null = null
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  /**
   * Every key a session has been made for, remembered between runs: a dashboard removed later
   * has its bots' partitions cleared, including those made in earlier runs (desktop#1202).
   */
  private known: Set<string> | null = null

  constructor(private readonly deps: SharedBrowserDeps) {}

  // --- State ----------------------------------------------------------------

  state(key: string): BrowserState {
    const space = this.spaces.get(key) ?? this.restore(key)
    if (!space) return emptyBrowser(key)
    return {
      key,
      tabs: space.tabs.map(tab => this.tabState(tab)),
      activeId: space.activeId,
      inWindow: space.windowContents !== null,
      working: space.working,
      // While the pin holds, through a pause between steps too: the tab keeps its dot until the turn lets go.
      ...(space.botTabId && this.drivenId(space) === space.botTabId ? { botTabId: space.botTabId } : {}),
      paused: space.paused,
      ...(space.asking ? { asking: true } : {}),
      ...(space.canMark ? { canMark: true } : {}),
      zoom: this.zoom(space)
    }
  }

  /** How big the browser's pages are drawn: the size the user picked, else the one that fits where it's shown. */
  private zoom(space: Workspace): BrowserZoom {
    return space.zoom !== undefined ? { fit: false, factor: space.zoom } : { fit: true, factor: space.fit ?? 1 }
  }

  /**
   * A tab's page takes its browser's size. Electron keeps a zoom per site in a session (each bot's browser has
   * its own), and a page that moves to another site takes that site's, so this is set again as each page
   * comes in and as a tab comes on screen.
   */
  private applyZoom(space: Workspace, tab: Tab): void {
    const contents = tab.view?.webContents
    if (!contents || contents.isDestroyed()) return
    const want = this.zoom(space).factor
    if (Math.abs((contents.getZoomFactor() || 1) - want) > 0.004) contents.setZoomFactor(want)
  }

  /** A chat showing this browser said whether its plugin takes the user's marks: the bar has Mark, or not. */
  setCanMark(key: string, canMark: boolean): void {
    const space = this.space(key)
    if (!!space.canMark === canMark) return
    space.canMark = canMark
    this.changed(space)
  }

  private tabState(tab: Tab): BrowserTab {
    const contents = tab.view?.webContents
    const live = contents && !contents.isDestroyed() ? contents : null
    return {
      id: tab.id,
      url: tab.url,
      title: tab.title,
      loading: tab.loading,
      canGoBack: live?.navigationHistory.canGoBack() ?? false,
      canGoForward: live?.navigationHistory.canGoForward() ?? false,
      ...(tab.error ? { error: tab.error } : {}),
      ...(tab.error && tab.untrusted ? { untrusted: tab.untrusted.host } : {}),
      ...(tab.byBot ? { byBot: true } : {}),
      ...(tab.marking ? { marking: true } : {}),
      ...(tab.marks?.length ? { marks: tab.marks.map(mark => ({ n: mark.n, label: markLabel(mark) })) } : {})
    }
  }

  /** Whether the user is marking the page on screen: the bot presses nothing there meanwhile. */
  marking(key: string): boolean {
    const space = this.spaces.get(key)
    return !!space && this.tab(space, space.activeId)?.marking === true
  }

  /** The user's marks on the page on screen, read from it now, for the message they go with. */
  async marks(key: string): Promise<PageMark[]> {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, space.activeId)
    if (!space || !tab || (!tab.marking && !tab.marks?.length)) return []
    await this.markPage(space, tab, 'read')
    return tab.marks ?? []
  }

  /**
   * Turns Mark on in a tab's page, once the page is in: one still coming is given a moment, and has nothing
   * to mark until then. With a point (the page menu's Mark This), what is there is its first mark.
   */
  private async markOn(space: Workspace, tab: Tab, at?: { x: number; y: number }): Promise<void> {
    for (let waited = 0; !tab.ready && waited < MARK_READY_WAIT_MS; waited += 100) await new Promise(resolve => setTimeout(resolve, 100))
    // Closed, or no longer the page on screen: the keys stay where they were.
    if (!space.tabs.includes(tab) || space.activeId !== tab.id) return
    // Still not in: the bar says so, rather than Mark doing nothing (#899). A page that stopped loading
    // without coming in (it failed, or its process went) isn't loading: its error line says what happened.
    // One stopped with no error (Stop, or a navigation cut short) asks for a reload; that load clears it. A tab
    // showing an error line (a refused address typed during a slow load too) gets no note over it.
    if (!tab.ready) {
      if (tab.error) return
      if (tab.loading) this.deps.onNote?.(space.key, t('This page is still loading. Try Mark again once it’s in.'), 'loading')
      else this.deps.onNote?.(space.key, t('This page didn’t finish loading. Reload it, then try Mark.'), 'loading')
      return
    }
    // The bot's action in flight stops first: its clicks would land on the marking and pin marks of its own.
    this.deps.onMarking?.(space.key)
    // The page has the keys while it's marked, so Escape there ends it.
    this.focusPage(space, tab)
    await this.markPage(space, tab, at ? 'at' : 'on', undefined, at)
  }

  /** Tells a tab's page about its marks and takes its answer: what the page says is what the tab shows. */
  private async markPage(space: Workspace, tab: Tab, command: MarkCommand, n?: number, at?: { x: number; y: number }): Promise<void> {
    const contents = tab.view?.webContents
    const document = tab.document
    let said: unknown = null
    if (contents && !contents.isDestroyed() && tab.ready) {
      try {
        said = await contents.executeJavaScript(marksScript(command, n, at), false)
      } catch {
        // The page went away under the question: it has no marks.
      }
    }
    // A page that moved on while it was asked took its marks with it.
    if (!space.tabs.includes(tab) || tab.document !== document) return
    const { on, marks } = marksFrom(said)
    const changed = tab.marking !== on || JSON.stringify(tab.marks ?? []) !== JSON.stringify(marks)
    tab.marking = on
    tab.marks = marks
    if (changed) this.changed(space)
  }

  private space(key: string): Workspace {
    const had = this.spaces.get(key) ?? this.restore(key)
    if (had) return had
    const space: Workspace = { key, tabs: [], activeId: null, presenters: new Map(), windowContents: null, attached: null, working: false, paused: false, still: null, holder: null }
    this.spaces.set(key, space)
    return space
  }

  /** The browser as it was left: its tabs come back unloaded, and each loads when it's picked. */
  private restore(key: string): Workspace | null {
    if (this.spaces.has(key) || !parseBrowserKey(key)) return null
    const kept = this.loadKept()[key]
    if (!kept) return null
    const tabs: Tab[] = kept.tabs.map(tab => ({ id: randomUUID(), view: null, url: tab.url, title: tab.title, loading: false, byBot: tab.byBot === true }))
    const space: Workspace = { key, tabs, activeId: tabs[kept.active]?.id ?? tabs[0]?.id ?? null, presenters: new Map(), windowContents: null, attached: null, working: false, paused: false, still: null, holder: null, ...(kept.zoom !== undefined ? { zoom: kept.zoom } : {}) }
    this.spaces.set(key, space)
    return space
  }

  private changed(space: Workspace): void {
    this.deps.onState(this.state(space.key))
    this.saveSoon()
  }

  // --- What's kept between runs ----------------------------------------------

  private keptPath(): string {
    return join(app.getPath('userData'), 'shared-browser.json')
  }

  private loadKept(): Record<string, KeptBrowser> {
    if (this.kept) return this.kept
    this.kept = {}
    try {
      const stored = JSON.parse(readFileSync(this.keptPath(), 'utf8')) as Record<string, unknown>
      for (const [key, value] of Object.entries(stored ?? {})) {
        const browser = keptBrowser(value)
        if (browser && parseBrowserKey(key)) this.kept[key] = browser
      }
    } catch {
      // None yet, or unreadable: browsers open empty.
    }
    return this.kept
  }

  // --- The keys whose partitions exist ---------------------------------------

  private keysPath(): string {
    return join(app.getPath('userData'), 'shared-browser-keys.json')
  }

  /** Every key a session was made for, this run's and earlier ones'. Browser storage outlives the app. */
  private knownKeys(): Set<string> {
    if (this.known) return this.known
    this.known = new Set<string>()
    try {
      const stored: unknown = JSON.parse(readFileSync(this.keysPath(), 'utf8'))
      if (Array.isArray(stored)) for (const key of stored) if (typeof key === 'string' && parseBrowserKey(key)) this.known.add(key)
    } catch {
      // None yet, or unreadable: only this run's keys are known.
    }
    return this.known
  }

  /** Remembers a key before its partition is used, so a later run can clear it when its dashboard is removed. */
  private noteKey(key: string): void {
    const known = this.knownKeys()
    if (known.has(key) || !parseBrowserKey(key)) return
    known.add(key)
    this.writeKeys()
  }

  private writeKeys(): void {
    try {
      writeFileAtomic(this.keysPath(), JSON.stringify([...this.knownKeys()]))
    } catch {
      // Not saved: the next key added or removed writes the list again.
    }
  }

  private saveSoon(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => this.save(), 800)
  }

  /** Writes the tabs now, as Conduit quits. */
  save(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    const kept = this.loadKept()
    for (const space of this.spaces.values()) {
      // A page Hermes drew is opened again from Conduit, not kept: its address is gone with this run.
      const tabs = space.tabs.filter(tab => isWebAddress(tab.url))
      if (!tabs.length && space.zoom === undefined) {
        delete kept[space.key]
        continue
      }
      kept[space.key] = {
        tabs: tabs.map(tab => ({ url: tab.url, title: tab.title, ...(tab.byBot ? { byBot: true } : {}) })),
        active: Math.max(0, tabs.findIndex(tab => tab.id === space.activeId)),
        ...(space.zoom !== undefined ? { zoom: space.zoom } : {})
      }
    }
    try {
      writeFileAtomic(this.keptPath(), JSON.stringify(kept))
    } catch {
      // Not saved: the next change tries again.
    }
  }

  // --- Sessions ---------------------------------------------------------------

  /** A bot's browser session, set up once: no permissions, no way to this computer's own addresses, a browser's own name. */
  session(key: string): Session {
    const partition = browserPartition(key)
    const pages = session.fromPartition(partition)
    this.noteKey(key)
    if (this.sessions.has(partition)) return pages
    this.sessions.add(partition)
    // A page may copy what the user picked to copy; nothing else is granted yet (camera, location and notifications ask in a later stage).
    pages.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'))
    pages.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')
    // A web page never reaches this computer by an address: no request of its, a fetch, an image or a socket, names one.
    pages.webRequest.onBeforeRequest((details, callback) => {
      const cancel = namesThisComputer(details.url)
      if (!cancel) this.traffic.began(details.id, details.webContentsId, details.resourceType)
      callback({ cancel })
    })
    pages.webRequest.onCompleted(details => this.traffic.ended(details.id, details.webContentsId))
    pages.webRequest.onErrorOccurred(details => this.traffic.ended(details.id, details.webContentsId))
    // Where to save a file is asked over the window: not for a page out of view (desktop issue 2007).
    pages.on('will-download', (event, _item, contents) => {
      if (!contents || this.spaces.get(key)?.framed !== contents) return
      event.preventDefault()
      this.deps.onTurnedDown?.(key, 'download')
    })
    // A page Hermes drew that the user opened here from Conduit (an artifact's Open in Browser).
    serveOpenedPages(pages, key, () => errorPage(t('This page is no longer open here. Open it again from CollaborativeIA.')))
    // Sites that turn away browsers inside apps read this (Google's sign-in does).
    pages.setUserAgent(plainUserAgent(pages.getUserAgent(), app.getName()))
    // Google's sign-in page turns that away too: it is sent Firefox's name instead (browserSignInRules.ts).
    const firefox = this.firefoxName(pages)
    pages.webRequest.onBeforeSendHeaders((details, callback) =>
      callback({ requestHeaders: this.googlePages.sendsAsFirefox(details.webContentsId, details.url) ? firefoxHeaders(details.requestHeaders, firefox) : details.requestHeaders })
    )
    return pages
  }

  // --- Tabs -------------------------------------------------------------------

  private tab(space: Workspace, tabId: string | null | undefined): Tab | null {
    return (tabId && space.tabs.find(tab => tab.id === tabId)) || null
  }

  /** The tab on screen and its page, for the bot's side. */
  active(key: string): { tabId: string; url: string; title: string; contents: WebContents } | null {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, space.activeId)
    if (!space || !tab) return null
    const view = this.ensureView(space, tab)
    return { tabId: tab.id, url: tab.url, title: tab.title, contents: view.webContents }
  }

  /** The id of the tab the bot's actions go to: its tab this turn, else the one on screen (`drivenTabId`). */
  private drivenId(space: Workspace): string | null {
    return drivenTabId(space.tabs, space.activeId, space.botTabId)
  }

  /** The tab the bot is using and its page, for the bot's side: its tab this turn while the user looks at another, else the one on screen. */
  botPage(key: string): { tabId: string; url: string; title: string; contents: WebContents } | null {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, this.drivenId(space))
    if (!space || !tab) return null
    const view = this.ensureView(space, tab)
    return { tabId: tab.id, url: tab.url, title: tab.title, contents: view.webContents }
  }

  /** Whether the user is looking at another tab than the one the bot is using this turn. */
  lookingAway(key: string): boolean {
    const space = this.spaces.get(key)
    return !!space && this.drivenId(space) !== space.activeId
  }

  /**
   * A step of the bot's: the tab it works in is its tab for the rest of the turn, so the user switching tabs after
   * it doesn't move the bot to theirs (desktop issue 1928). The turn's first step (the line isn't on yet) takes the
   * tab on screen; a later one keeps the tab the turn already has.
   */
  claims(key: string): void {
    const space = this.spaces.get(key)
    if (!space) return
    // The turn's tab, kept through a pause between its steps; a new turn has none (`release`).
    const kept = this.tab(space, space.botTabId ?? null)
    if (kept?.url) return
    const shown = this.tab(space, space.activeId)
    if (shown?.url) this.drives(key, shown.id)
  }

  /** The bot's turns in this browser are over: its next one starts from the tab on screen, and its tab drawn under it goes. */
  release(key: string): void {
    const space = this.spaces.get(key)
    if (!space || (!space.botTabId && !space.botTabsNext?.length)) return
    space.botTabId = null
    space.botTabsNext = []
    this.place(space)
    this.changed(space)
  }

  /** The tab the bot's action is going into is its tab for the rest of the turn (desktop issue 1928). */
  drives(key: string, tabId: string): void {
    const space = this.spaces.get(key)
    if (!space || !this.tab(space, tabId) || space.botTabId === tabId) return
    space.botTabId = tabId
    this.place(space)
    this.changed(space)
  }

  /**
   * The bot's tab, for its hands: null unless a window draws it now with
   * nothing of the app's over it, on screen or under the tab the user is
   * looking at (desktop issue 1928). A page that isn't drawn doesn't run its
   * frames; the bot's tab under another one is drawn, and its tab in the
   * strip says the bot is using it.
   */
  hands(key: string): { tabId: string; contents: WebContents; page: HandsPage } | null {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, this.drivenId(space))
    const view = tab?.view
    if (!space || !tab || !view || !tab.url) return null
    const onTop = space.attached?.tabId === tab.id && space.still !== tab.id
    const under = space.beneath?.tabId === tab.id && space.beneath.shown
    if (!onTop && !under) return null
    const contents = livePage(view)
    if (!contents) return null
    const window = (onTop ? space.attached : space.beneath)!.window
    const document = tab.document
    const loadsAtOpen = tab.loads ?? 0
    const page: HandsPage = {
      // Out of the page's reach: a page that replaced JSON.stringify or a DOM method could otherwise answer the guard's question for the hands.
      run: code => contents.executeJavaScriptInIsolatedWorld(HANDS_WORLD, [{ code }], false),
      send: event => {
        // Where the page is on the screen, so the pointer's events say where they are as a real mouse's do.
        let origin: { x: number; y: number } | null = null
        if (!window.isDestroyed()) {
          const content = window.getContentBounds()
          const place = view.getBounds()
          // A page out of view (`goOnAway`) has no place on the screen: it says the window's own edge.
          origin = { x: content.x + Math.max(0, place.x), y: content.y + place.y }
        }
        const real = realInput(event, contents.getZoomFactor() || 1, origin, tab.sentAt ?? null)
        if ('x' in real) tab.sentAt = { x: real.x, y: real.y }
        if (event.type === 'mouseWheel') tab.wheeledAt = Date.now()
        tab.sending = (tab.sending ?? 0) + 1
        try {
          contents.sendInputEvent(real as Parameters<WebContents['sendInputEvent']>[0])
        } finally {
          tab.sending -= 1
        }
      },
      focus: () => {
        // The bot's tab under the user's keeps the keys where the user is: its page takes the bot's keys unfocused.
        if (space.beneath?.tabId === tab.id) return
        if (window.isDestroyed() || contents.isFocused()) return
        // Someone typing in the chat keeps the keys: what the bot types still goes in, without them. A docked
        // chat's own page (its frame, desktop#1088) is where its typing happens, so it counts with the window's.
        const holder = this.presenter(space)
        const chat = (holder && this.screenOf(holder.contentsId)?.page) || window.webContents
        const pages = chat === window.webContents ? [chat] : [chat, window.webContents]
        const now = Date.now()
        if (pages.some(page => now - (this.typedAt.get(page.id) ?? 0) < TYPING_HOLDS_KEYS_MS)) return
        tab.keysFrom = pages.find(page => !page.isDestroyed() && page.isFocused()) ?? null
        contents.focus()
      },
      loads: () => tab.loads ?? 0,
      loading: () => !contents.isDestroyed() && contents.isLoadingMainFrame(),
      busy: () => (contents.isDestroyed() ? 0 : this.traffic.busy(contents.id)),
      get pointer() {
        return tab.pointer ?? { x: 0, y: 0, placed: false }
      },
      set pointer(at) {
        tab.pointer = at
      },
      mac: isMac,
      who: this.botNames.get(key) ?? '',
      // The bot's files go in through the tab's DevTools protocol, with no picker to answer (sharedBrowserFiles.ts).
      files: pageFiles(() => (contents.isDestroyed() ? null : contents)),
      recoverUnanswered: () => {
        if (tab.handsRecoveryUsed) return false
        if (contents.isDestroyed() || tab.view?.webContents !== contents || tab.document !== document || (tab.loads ?? 0) !== loadsAtOpen) return false
        if (typeof contents.reloadIgnoringCache !== 'function') return false
        try {
          contents.reloadIgnoringCache()
        } catch {
          return false
        }
        // Spent only by a reload that was asked for. The page is the user's too, so say it went: a tab beneath the
        // user's own is not the page they see, so its reload is not announced on the bar they are looking at.
        tab.handsRecoveryUsed = true
        if (space.attached?.tabId === tab.id && space.still !== tab.id) {
          this.deps.onNote?.(space.key, t('The page was reloaded because it stopped responding'), 'recovery')
        }
        return true
      },
      reload: () => this.hardReload(tab, contents),
      document: () => (contents.isDestroyed() || tab.view?.webContents !== contents ? undefined : tab.document),
      gone: () => contents.isDestroyed() || tab.view?.webContents !== contents,
      ready: () => !contents.isDestroyed() && tab.view?.webContents === contents && tab.ready === true && !contents.isLoadingMainFrame()
    }
    return { tabId: tab.id, contents, page }
  }

  /**
   * Reloads the tab through its own reload request: the page it has comes back as it was, a page that came from
   * a form POST included, with its cache bypassed. Its navigation is followed through the tab's own load events
   * (wire), the load count it reaches being the one this reload started.
   */
  private hardReload(tab: Tab, contents: WebContents): HandsReload {
    if (tab.handsReload) tab.handsReload.failed = true
    const reload: ReloadWatch = { failed: false }
    tab.handsReload = reload
    const failed = (): boolean =>
      reload.failed ||
      tab.handsReload !== reload ||
      contents.isDestroyed() ||
      tab.view?.webContents !== contents ||
      (reload.document !== undefined && (!tab.ready || tab.document !== reload.document))
    const refuse = (): HandsReload => {
      reload.failed = true
      return { document: () => reload.document, failed }
    }
    if (!tab.url || contents.isDestroyed() || tab.view?.webContents !== contents) return refuse()
    if (typeof contents.reloadIgnoringCache !== 'function') return refuse()
    try {
      contents.reloadIgnoringCache()
    } catch {
      return refuse()
    }
    return { document: () => reload.document, failed }
  }

  private documents = 0

  /**
   * The document on screen in a browser, for a vault fill pinned to it
   * (sharedBrowserVault.ts): null while the tab is between two pages. What
   * runs through it runs in that document or not at all.
   */
  pinned(key: string): { tabId: string; document: number; url: string; run(code: string): Promise<unknown> } | null {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, space.activeId)
    const contents = tab?.view?.webContents
    if (!space || !tab || !contents || contents.isDestroyed() || !tab.url || !tab.ready || tab.document === undefined) return null
    const { id: tabId, document } = tab
    return {
      tabId,
      document,
      url: tab.url,
      run: code => (this.showsDocument(key, tabId, document) ? contents.executeJavaScript(code, false) : Promise.reject(new Error('gone')))
    }
  }

  /** Whether a pinned document is still the one on screen in its browser. */
  showsDocument(key: string, tabId: string, document: number): boolean {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, space.activeId)
    const contents = tab?.view?.webContents
    return !!tab && tab.id === tabId && tab.ready === true && tab.document === document && !!contents && !contents.isDestroyed()
  }

  /** The bot's action is over: the keys go back to the app's page that had them. */
  handsDone(key: string, tabId: string): void {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, tabId)
    const from = tab?.keysFrom
    if (!tab || !from) return
    tab.keysFrom = null
    const contents = tab.view?.webContents
    if (contents && !contents.isDestroyed() && contents.isFocused() && !from.isDestroyed()) from.focus()
  }

  /** When the user last pressed a key in each window's own page (its chat, its address bar). */
  private readonly typedAt = new Map<number, number>()
  private readonly typingWatched = new WeakSet<WebContents>()

  /** Whether some window shows this browser's page now. */
  shown(key: string): boolean {
    const space = this.spaces.get(key)
    return !!space && this.presenter(space) !== null
  }

  /** A new tab, on screen. With no address it's blank, and the address bar takes the keys. */
  open(key: string, url: string | undefined, options: { byBot?: boolean; background?: boolean; label?: string } = {}): string | null {
    const space = this.space(key)
    this.makeRoom(space)
    // Its address is set as it loads, so one a tab doesn't load is never left on it to be loaded later.
    const tab: Tab = { id: randomUUID(), view: null, url: '', title: options.label ?? '', loading: false, byBot: options.byBot === true }
    space.tabs.push(tab)
    if (!options.background || !space.activeId) space.activeId = tab.id
    if (url) this.load(space, tab, url)
    this.place(space)
    this.changed(space)
    this.deps.onPageChanged?.(key)
    return tab.id
  }

  /** Before a tab is added past the most a browser keeps: the oldest tab the bot opened gives way, else the oldest one. A browser left open for weeks doesn't keep every page, and a page that opens windows without end doesn't either. */
  private makeRoom(space: Workspace, keep?: Tab): void {
    const victim = tabToMakeRoom(space.tabs, space.activeId, keep?.id)
    if (victim) this.close(space.key, victim)
  }

  /** The bot's open: an address it names shows in a tab already on it, else in a tab on its site (`tabForBotOpen`), else in a new one. */
  openForBot(key: string, raw: unknown, label?: string): { tabId: string; url: string } | null {
    const url = botAddress(raw)
    if (!url) return null
    const space = this.space(key)
    // The user looking at another tab than the bot's (desktop issue 1928): their tab keeps its page, and what the
    // bot opens loads in its own tab, under theirs, which stays on screen.
    const away = this.drivenId(space) !== space.activeId
    const userTab = away ? space.activeId : null
    const found = tabForBotOpen(space.tabs.filter(tab => tab.id !== userTab), away ? (space.botTabId ?? null) : space.activeId, url)
    const had = found ? this.tab(space, found.id) : null
    if (found && had) {
      if (!away) this.activate(key, had.id)
      this.drives(key, had.id)
      // Another page of the site loads in its tab, which is the bot's from then on (its close takes it, as it takes
      // the tabs the bot opened); one whose page didn't open is tried again: the bot asked for the page, not for what's left of it.
      // That retry leaves the tab whose it was: it's still the page the user had open there, not a page the bot brought.
      if (!found.same) had.byBot = true
      if (!found.same || had.error) this.load(space, had, url)
      return { tabId: had.id, url: had.url }
    }
    const tabId = this.open(key, url, { byBot: true, label, background: away })
    if (tabId) this.drives(key, tabId)
    return tabId ? { tabId, url } : null
  }

  /** A link the user opened from Conduit: the tab already on it, else a new one. False for an address no tab loads. */
  openForUser(key: string, url: string): boolean {
    if (!tabLoads(url)) return false
    const space = this.space(key)
    const had = space.tabs.find(tab => sameAddress(tab.url, url))
    if (!had) return this.open(key, url) !== null
    this.activate(key, had.id)
    if (had.error) this.load(space, had, url)
    return true
  }

  /**
   * The bot's close: the tab an address names (`botCloses`), or with none, every tab the bot opened. Answers
   * with what it did, the addresses it closed and the ones still open: Hermes sends a close with no answer
   * to wait for and tells the bot it is done, so what happened is told to the plugin, which tells the bot.
   */
  closeForBot(key: string, raw: unknown): { asked: string; closed: string[]; open: string[]; openTotal: number; matched: number } {
    const tabs = this.spaces.get(key)?.tabs ?? []
    const { asked, ids, matched } = botCloses(tabs, raw)
    const closed = tabs.filter(tab => ids.includes(tab.id)).map(tab => tab.url)
    for (const id of ids) this.close(key, id)
    const left = openTabs(this.spaces.get(key)?.tabs ?? [])
    return { asked, closed: closedAddresses(closed), open: left.open, openTotal: left.total, matched }
  }

  command(key: string, command: BrowserCommand): void {
    const space = this.space(key)
    if (command.kind === 'new') {
      const typed = command.url ? typedAddress(command.url) : null
      const tabId = this.open(key, typed && 'url' in typed ? typed.url : undefined)
      const opened = tabId ? this.tab(space, tabId) : null
      // An address a browser doesn't open says so in its new tab, as it does in one already open.
      if (opened && typed && !('url' in typed) && typed.note !== 'empty') {
        opened.error = addressNote(typed.note)
        this.changed(space)
      }
      return
    }
    if (command.kind === 'zoom') return this.setZoom(space, command.to)
    if (command.kind === 'pause') {
      space.paused = command.paused
      this.changed(space)
      this.deps.onPaused?.(key, command.paused)
      return
    }
    const tab = this.tab(space, command.tabId)
    if (!tab) return
    if (command.kind === 'marks-sent') {
      // The tab the message's page was in, whichever is on screen by now. Marks made or taken off since the
      // message read them are for the next one: they stay, and the ones that went go again with it.
      if ((tab.marking || tab.marks?.length) && marksNamed(tab.marks) === command.marks) void this.markPage(space, tab, 'end')
      return
    }
    if (command.kind === 'mark') {
      // Marks go with the page's address in a message, and a page Hermes drew has none to send.
      if (command.on && !isWebAddress(tab.url)) return
      void (command.on ? this.markOn(space, tab) : this.markPage(space, tab, 'off'))
      return
    }
    if (command.kind === 'unmark') {
      void this.markPage(space, tab, typeof command.n === 'number' ? 'remove' : 'end', command.n)
      return
    }
    if (command.kind === 'close') return this.close(key, tab.id)
    if (command.kind === 'activate') return this.activate(key, tab.id)
    if (command.kind === 'move') {
      const from = space.tabs.indexOf(tab)
      space.tabs.splice(from, 1)
      const to = command.before ? space.tabs.findIndex(other => other.id === command.before) : -1
      space.tabs.splice(to < 0 ? space.tabs.length : to, 0, tab)
      return this.changed(space)
    }
    if (command.kind === 'go') {
      const typed = typedAddress(command.address)
      if (!('url' in typed)) {
        tab.error = addressNote(typed.note)
        return this.changed(space)
      }
      this.load(space, tab, typed.url)
      this.focusPage(space, tab)
      return
    }
    if (command.kind === 'trust') {
      // The user's Open Anyway, for the site the panel named. The bot has no action that sends it.
      const page = tab.untrusted
      if (!page || page.host !== command.host) return
      this.certificates.trust(key, page)
      return this.load(space, tab, page.url)
    }
    if (command.kind === 'outside') {
      // The passkey note's Open in Browser: the user's own browser has the passkey prompt this one lacks.
      if (isWebAddress(tab.url)) void shell.openExternal(tab.url)
      return
    }
    const contents = tab.view?.webContents
    if (!contents || contents.isDestroyed()) {
      if (command.kind === 'reload' && tab.url) this.load(space, tab, tab.url)
      return
    }
    if (command.kind === 'back') contents.navigationHistory.goBack()
    else if (command.kind === 'forward') contents.navigationHistory.goForward()
    else if (command.kind === 'reload') {
      if (command.ignoreCache) this.hardReload(tab, contents)
      else contents.reload()
    } else contents.stop()
  }

  /** The page size chip's menu or a key: Fit Width, 100%, or a size up or down, for every page of this browser. */
  private setZoom(space: Workspace, to: 'fit' | 'actual' | 'in' | 'out'): void {
    const next = zoomTo(to, this.zoom(space))
    if (next === space.zoom) return
    space.zoom = next
    const tab = this.tab(space, space.activeId)
    if (tab) this.applyZoom(space, tab)
    this.changed(space)
  }

  /**
   * The Mac's View menu takes Cmd + = - 0 before a page sees them (for the chat's text size): while a browser's
   * page has the keys they size that browser's pages instead, as they do on Windows and Linux. True when one did.
   */
  zoomFocusedPage(to: 'fit' | 'in' | 'out'): boolean {
    for (const space of this.spaces.values()) {
      const tab = space.attached ? this.tab(space, space.attached.tabId) : null
      const contents = tab?.view?.webContents
      if (!tab || !contents || contents.isDestroyed() || !contents.isFocused()) continue
      this.setZoom(space, to)
      return true
    }
    return false
  }

  /** The page size chip's menu, where the user clicked it (desktop issue 1154). */
  zoomMenu(key: string): MenuItemConstructorOptions[] {
    const space = this.space(key)
    const now = this.zoom(space)
    const percent = (factor: number) => `${Math.round(factor * 100)}%`
    const accelerator = (key: string) => ({ accelerator: `CommandOrControl+${key}`, registerAccelerator: false })
    return [
      { label: t('Fit Width'), type: 'checkbox', checked: now.fit, sublabel: now.fit ? percent(now.factor) : undefined, ...accelerator('0'), click: () => this.setZoom(space, 'fit') },
      { label: percent(1), type: 'checkbox', checked: !now.fit && now.factor === 1, click: () => this.setZoom(space, 'actual') },
      { type: 'separator' },
      { label: t('Zoom In'), enabled: now.factor < ZOOM_STEPS[ZOOM_STEPS.length - 1]!, ...accelerator('='), click: () => this.setZoom(space, 'in') },
      { label: t('Zoom Out'), enabled: now.factor > ZOOM_STEPS[0]!, ...accelerator('-'), click: () => this.setZoom(space, 'out') },
      { type: 'separator' },
      { label: t('Fit Width scales a page wider than the panel down until it fits, to half its size at most.'), enabled: false }
    ]
  }

  activate(key: string, tabId: string): void {
    const space = this.space(key)
    const tab = this.tab(space, tabId)
    if (!tab || space.activeId === tab.id) return
    space.activeId = tab.id
    this.place(space)
    this.changed(space)
    this.deps.onPageChanged?.(key)
  }

  close(key: string, tabId: string): void {
    this.closeTab(key, tabId, false)
  }

  /**
   * `byPage`: the page closed itself (window.close), as a sign-in's popup does when it's done. The page that opened it
   * comes back, for the user if they were on it and for the bot if it was the bot's: never the tab the user is on.
   */
  private closeTab(key: string, tabId: string, byPage: boolean): void {
    const space = this.spaces.get(key)
    const tab = space && this.tab(space, tabId)
    if (!space || !tab) return
    const opener = byPage ? this.tab(space, tab.openedBy) : null
    const wasBots = space.botTabId === tab.id
    const next = opener && space.activeId === tab.id ? opener.id : tabAfterClose(space.tabs.map(other => other.id), tab.id, space.activeId)
    // Off its window while it's still a tab: the window's page is looked up by it.
    this.dropView(space, tab)
    space.tabs = space.tabs.filter(other => other !== tab)
    space.activeId = next
    if (opener && wasBots) space.botTabId = opener.id
    this.place(space)
    this.changed(space)
    this.deps.onPageChanged?.(key)
  }

  private dropView(space: Workspace, tab: Tab): void {
    if (space.attached?.tabId === tab.id) this.detachTop(space)
    if (space.beneath?.tabId === tab.id) this.detachBeneath(space)
    const view = tab.view
    tab.view = null
    if (!view) return
    if (space.botTabId === tab.id) space.botTabId = null
    if (space.botTabsNext?.includes(tab.id)) space.botTabsNext = space.botTabsNext.filter(id => id !== tab.id)
    livePage(view)?.close()
  }

  /**
   * A page Hermes drew, in a new tab: the user opened it here from Conduit.
   * `url` is one `openedPageUrl` gave; no other address of the app's loads.
   */
  openPage(key: string, url: string, label?: string): string | null {
    return openedPageServed(url, key) ? this.open(key, url, { label }) : null
  }

  private load(space: Workspace, tab: Tab, url: string): void {
    if (!tabLoads(url) && !openedPageServed(url, space.key)) {
      // A file, an app page, this computer: no way in leads here, and none that's added later will.
      tab.error = addressNote(namesThisComputer(url) ? 'this-computer' : 'unsupported')
      return this.changed(space)
    }
    tab.url = url
    tab.error = undefined
    tab.untrusted = undefined
    tab.loading = true
    const view = this.ensureView(space, tab)
    void view.webContents.loadURL(url).catch(() => undefined)
    // A blank tab has no page laid over the panel until it has an address.
    if (space.activeId === tab.id) this.place(space)
    this.changed(space)
  }

  private ensureView(space: Workspace, tab: Tab): WebContentsView {
    if (tab.view && livePage(tab.view)) return tab.view
    const view = new WebContentsView({
      webPreferences: {
        session: this.session(space.key),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: true,
        // Gives the page nothing: on Google's sign-in alone it hides what says Chromium, and where no passkey window
        // opens it ends a passkey request (src/preload/googleSignIn.ts). In frames too, where sign-ins often run.
        preload: join(__dirname, '../preload/googleSignIn.js'),
        nodeIntegrationInSubFrames: true,
        // A page takes the keys as it comes in only on screen (did-navigate below), never one out of view or under the user's.
        focusOnNavigation: false
      }
    })
    view.setBackgroundColor('#ffffff')
    tab.view = view
    this.wire(space, tab, view.webContents)
    if (tab.url && !tab.loading && tabLoads(tab.url)) {
      // A tab kept from the last run: its page loads now that it's wanted.
      tab.loading = true
      void view.webContents.loadURL(tab.url).catch(() => undefined)
    }
    return view
  }

  /** What a tab's page tells its tab, where it may go, and what it may open. */
  private wire(space: Workspace, tab: Tab, contents: WebContents): void {
    const view = tab.view
    const alive = () => space.tabs.includes(tab) && tab.view?.webContents === contents
    const go = (url: string, event: { preventDefault(): void }) => {
      // A page Hermes drew may load itself again (its own Refresh); it goes to no other page of the app's.
      if (url === contents.getURL() && openedPageServed(url, space.key)) return
      const where = browserGoes('web', url, contents.getURL(), isMac)
      if (where === 'stay') return
      event.preventDefault()
      if (where === 'external') void shell.openExternal(url)
    }
    contents.on('will-navigate', (event, url) => go(url, event))
    contents.on('will-redirect', (event, url) => go(url, event))
    contents.setWindowOpenHandler(({ url, disposition }) => {
      const where = browserGoes('web', url, contents.getURL(), isMac)
      if (where === 'external') void shell.openExternal(url)
      if (where !== 'stay' && url !== 'about:blank' && url !== '') return { action: 'deny' }
      // A page's new window is a new tab, made here so the page that opened it can still talk to it (a sign-in's popup).
      return {
        action: 'allow',
        outlivesOpener: true,
        overrideBrowserWindowOptions: { webPreferences: { focusOnNavigation: false } },
        createWindow: options => {
          const opened: Tab = { id: randomUUID(), view: null, url: url === 'about:blank' ? '' : url, title: '', loading: true, byBot: tab.byBot, openedBy: tab.id }
          // The page Chromium made for the popup (options.webContents) is the tab's: it keeps its opener.
          const view = new WebContentsView(options as Electron.WebContentsViewConstructorOptions)
          view.setBackgroundColor('#ffffff')
          opened.view = view
          this.wire(space, opened, view.webContents)
          // A page's windows count toward the most a browser keeps, as tabs opened any other way do; the page that opened this one stays.
          this.makeRoom(space, tab)
          const at = space.tabs.indexOf(tab)
          space.tabs.splice(at < 0 ? space.tabs.length : at + 1, 0, opened)
          // A page the bot's tab opens while the user looks at another (desktop issue 1928) is the bot's, under theirs.
          const fromBot = (space.working || !!space.botTabId) && this.drivenId(space) === tab.id
          if (fromBot && this.drivenId(space) !== space.activeId) {
            // A blank one (a script's popup) stays under the opener until it has a page: the bot keeps its tab meanwhile.
            if (opened.url) space.botTabId = opened.id
            else space.botTabsNext = [...(space.botTabsNext ?? []), opened.id]
          } else if (disposition !== 'background-tab') {
            space.activeId = opened.id
            if (fromBot) space.botTabId = opened.id
          }
          this.place(space)
          this.changed(space)
          return view.webContents
        }
      }
    })
    const moved = (url: string) => {
      if (!alive()) return
      const blank = !tab.url
      tab.url = url === 'about:blank' ? '' : url
      tab.error = undefined
      tab.untrusted = undefined
      // The bot's blank popup has a page now: it's the bot's tab from here (desktop issue 1928).
      if (tab.url && space.botTabsNext?.includes(tab.id)) {
        space.botTabsNext = space.botTabsNext.filter(id => id !== tab.id)
        space.botTabId = tab.id
        this.place(space)
      }
      this.changed(space)
      if (space.activeId !== tab.id) return
      // A popup that opened blank and then went somewhere has a page to lay over the panel now.
      if (blank !== !tab.url) this.place(space)
      this.deps.onPageChanged?.(space.key)
    }
    // A sign-in button that redirects to Google gets there by a redirect, not a navigation of its own:
    // its requests go as Firefox's from there. The page's name isn't changed here: setUserAgent during
    // a redirect takes Electron's main process down (seen on Windows after a passkey sign-in, 2026-12-01).
    contents.on('did-redirect-navigation', details => {
      if (details.isMainFrame) this.googlePages.went(contents.id, details.url)
    })
    // A passkey the page asked for, where no passkey window opens: the request ends soon, and the bar says why (desktop#1143).
    contents.ipc.on(PASSKEY_WAITING_MESSAGE, () => {
      // Only a web page: a page Hermes drew has no address for Open in Browser.
      if (alive() && space.activeId === tab.id && isWebAddress(tab.url)) this.deps.onNote?.(space.key, passkeyNote(), 'passkey')
    })
    contents.on('did-stop-loading', () => {
      if (!contents.isDestroyed()) void nameAfterLoad(contents, this.googlePages, this.firefoxName(contents.session), contents.session.getUserAgent())
    })
    contents.on('did-start-navigation', details => {
      if (!details.isMainFrame || details.isSameDocument) return
      this.nameFor(contents, details.url)
      tab.loads = (tab.loads ?? 0) + 1
      // What was pinned to the page before stops here, before the next page is in.
      tab.ready = false
      tab.document = ++this.documents
      // The bot's explicit reload is the navigation it started: the first one after it asked. Another one replaces it.
      if (tab.handsReload) {
        if (tab.handsReload.loads === undefined) tab.handsReload.loads = tab.loads
        else tab.handsReload.failed = true
      }
      // The user's marks were on that page's things: they go with it.
      if (tab.marking || tab.marks?.length) {
        tab.marking = false
        tab.marks = []
        if (alive()) this.changed(space)
      }
    })
    contents.on('dom-ready', () => {
      tab.ready = true
      tab.document = ++this.documents
    })
    contents.on('did-finish-load', () => {
      // The bot's reload committed: the ready document it started is the one on the tab now, and its load count is still its own.
      const reload = tab.handsReload
      if (!reload || reload.loads === undefined || reload.document !== undefined) return
      if ((tab.loads ?? 0) !== reload.loads || !tab.ready) {
        reload.failed = true
        return
      }
      reload.document = tab.document
    })
    contents.on('did-navigate', (_event, url) => {
      // A new document starts untitled: one with no <title> never sends page-title-updated, so the last page's title would stay on the tab.
      if (alive()) tab.title = ''
      // Another site comes in at its own zoom: it takes the browser's.
      if (alive()) this.applyZoom(space, tab)
      // Out of view, the new page is asked for its frames as the last one was.
      if (alive() && tab.view && space.framed === contents) this.drawAway(space, tab.view)
      else if (alive()) this.focusPage(space, tab)
      moved(url)
    })
    contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) moved(url)
    })
    contents.on('page-title-updated', (_event, title) => {
      if (!alive()) return
      tab.title = title
      this.changed(space)
    })
    contents.on('did-start-loading', () => {
      if (!alive()) return
      tab.loading = true
      this.changed(space)
    })
    contents.on('did-stop-loading', () => {
      if (!alive()) return
      tab.loading = false
      this.changed(space)
      // A page loaded again with the title it had sends no page-title-updated: the one it has is read here,
      // from the page itself. getTitle answers a page with none with its address, so a page titled "about"
      // at /about couldn't be told from one with no title (#899).
      if (tab.title) return
      const document = tab.document
      void contents.executeJavaScript('document.title', false).then(
        (title: unknown) => {
          if (!alive() || tab.title || tab.document !== document || typeof title !== 'string' || !title.trim()) return
          tab.title = title
          this.changed(space)
        },
        () => undefined
      )
    })
    contents.on('certificate-error', (event, url, error, certificate, callback, isMainFrame) => {
      if (this.certificates.allows(space.key, url, error, certificate.fingerprint)) {
        event.preventDefault()
        return callback(true)
      }
      // Refused, as Chromium does on its own. The load's failure, which follows, shows it.
      if (alive() && isMainFrame) tab.untrusted = untrustedPage(url, error, certificate.fingerprint) ?? undefined
    })
    contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
      // A load the bot's reload started that fails or is cut short stops being confirmable, even an abort (-3).
      if (isMainFrame && tab.handsReload?.loads !== undefined && tab.handsReload.document === undefined) tab.handsReload.failed = true
      // -3 is a load another one cut short (a redirect, a new address).
      if (!alive() || !isMainFrame || code === -3) return
      tab.loading = false
      // Another failure since, or another site's, has nothing to open anyway.
      if (tab.untrusted && untrustedPage(url, `net::${description}`, tab.untrusted.fingerprint)?.host !== tab.untrusted.host) tab.untrusted = undefined
      tab.error = tab.untrusted
        ? t('This computer doesn’t trust the certificate {host} sent, so someone else could be answering for it. Open it only if you know the site, such as a device on your own network.', { host: tab.untrusted.host })
        : `${t('This page couldn’t be opened.')}${description ? ` (${description})` : ''}`
      this.changed(space)
    })
    contents.on('render-process-gone', () => {
      tab.ready = false
      tab.document = ++this.documents
      if (!alive()) return
      tab.loading = false
      tab.error = t('This page stopped working. Reload it to try again.')
      this.changed(space)
    })
    this.turnDownBoxes(space, contents)
    // A link's new tab is given the keys as it opens, whatever is set for it: one out of view hands them back at once
    // (not in the event itself: Chromium is still giving them).
    contents.on('focus', () => {
      setImmediate(() => {
        const window = space.framed === contents ? space.beneath?.window : null
        if (window && !window.isDestroyed()) window.webContents.focus()
      })
    })
    const contentsId = contents.id
    contents.on('destroyed', () => {
      this.traffic.forget(contentsId)
      this.googlePages.gone(contentsId)
      // A page that closed itself (window.close) takes its tab with it. The view has let go of its page by now
      // (`livePage`), so it's the view that says the tab is still this page's, not `alive` (desktop issue 2651).
      if (view && tab.view === view) this.closeTab(space.key, tab.id, true)
    })
    contents.on('before-input-event', (event, input) => {
      // The bot's own keys aren't the user's, and aren't the browser's shortcuts.
      if (tab.sending) return
      // Out of view, no key of the user's is meant for the page.
      if (space.framed === contents) return event.preventDefault()
      if (input.type !== 'keyDown') return
      if (this.shortcut(space, tab, input)) event.preventDefault()
      else this.deps.onHumanInput?.(space.key, tab.id, 'key')
    })
    contents.on('input-event', (_event, input) => {
      if (tab.sending) return
      if (tab.marking) {
        // A click pinned a mark or took one off, or Escape ended the marking: the page says which, once it has handled it.
        if (input.type === 'mouseUp' || input.type === 'gestureTap' || input.type === 'keyUp') setTimeout(() => void this.markPage(space, tab, 'read'), MARK_READ_MS)
        // A click that marks presses nothing in the page: it isn't the user using it.
        if (input.type !== 'mouseWheel') return
      }
      if (input.type === 'mouseDown' || input.type === 'gestureTap' || input.type === 'touchStart') this.deps.onHumanInput?.(space.key, tab.id, 'mouse')
      else if (input.type === 'mouseWheel' && Date.now() - (tab.wheeledAt ?? 0) > 700) this.deps.onHumanInput?.(space.key, tab.id, 'scroll')
    })
    // The page's one right-click menu is this one: the app's text menu, which watches every page, stays out of it.
    hasOwnMenu(contents)
    contents.on('context-menu', (_event, params) => this.pageMenu(space, tab, contents, params))
  }

  /**
   * A page's alerts and questions open over the whole window, whatever chat is in it. From one out of view none does:
   * it gets the answer Cancel gives. Electron reads this setting as each box is asked for, through a method its types
   * leave out: one without it opens the box, as on screen.
   */
  private turnDownBoxes(space: Workspace, contents: WebContents): void {
    const page = contents as WebContents & { getLastWebPreferences?: () => Electron.WebPreferences | null }
    const settings = page.getLastWebPreferences?.bind(contents)
    if (!settings) return
    page.getLastWebPreferences = () => {
      const now = settings()
      if (!now || space.framed !== contents) return now
      return Object.defineProperty({ ...now }, 'disableDialogs', {
        get: () => {
          this.deps.onTurnedDown?.(space.key, 'box')
          return true
        }
      })
    }
  }

  /** A browser's own keys, pressed while a page has them. */
  private shortcut(space: Workspace, tab: Tab, input: Electron.Input): boolean {
    const mod = isMac ? input.meta : input.control
    const key = input.key.toLowerCase()
    const contents = tab.view?.webContents
    if (!contents) return false
    if (mod && !input.alt && key === 'r') return contents.reload(), true
    if (key === 'f5') return contents.reload(), true
    if (mod && !input.alt && !input.shift && key === 'w') return this.close(space.key, tab.id), true
    if (mod && !input.alt && !input.shift && key === 't') return this.open(space.key, undefined), this.focusAddress(space), true
    if (mod && !input.alt && !input.shift && key === 'l') return this.focusAddress(space), true
    // A browser's zoom keys (desktop issue 1154); 0 goes back to Fit Width, this browser's own size.
    if (mod && !input.alt && (key === '=' || key === '+')) return this.setZoom(space, 'in'), true
    if (mod && !input.alt && (key === '-' || key === '_')) return this.setZoom(space, 'out'), true
    if (mod && !input.alt && !input.shift && key === '0') return this.setZoom(space, 'fit'), true
    if ((isMac ? mod && key === '[' : input.alt && key === 'arrowleft') && contents.navigationHistory.canGoBack()) return contents.navigationHistory.goBack(), true
    if ((isMac ? mod && key === ']' : input.alt && key === 'arrowright') && contents.navigationHistory.canGoForward()) return contents.navigationHistory.goForward(), true
    if (input.control && key === 'tab') {
      const at = space.tabs.indexOf(tab)
      const next = space.tabs[(at + (input.shift ? space.tabs.length - 1 : 1)) % space.tabs.length]
      if (next) this.activate(space.key, next.id)
      return true
    }
    return false
  }

  /** The address bar takes the keys, in the window showing the browser. */
  private focusAddress(space: Workspace): void {
    const presenter = this.presenter(space)
    const screen = presenter && this.screenOf(presenter.contentsId)
    if (!presenter || !screen) return
    // A docked chat's page, not the window's own, has the panel and its address bar.
    screen.page.focus()
    this.focusRequests?.(presenter.contentsId, space.key)
  }

  /** Set by the app: tells a window's panel to put the keys in its address bar. */
  focusRequests: ((contentsId: number, key: string) => void) | null = null

  private focusPage(space: Workspace, tab: Tab): void {
    if (space.attached?.tabId === tab.id) livePage(tab.view)?.focus()
  }

  private pageMenu(space: Workspace, tab: Tab, contents: WebContents, params: Electron.ContextMenuParams): void {
    const picked = { url: tab.url, title: tab.title }
    // The page's own controls outlive it only by a moment: a tab the bot closed under an open menu does nothing.
    const live = (act: () => void) => () => {
      if (!contents.isDestroyed() && space.tabs.includes(tab)) act()
    }
    const items = pageMenuTemplate(
      params,
      {
        bot: this.deps.onAsk ? (this.botNames.get(space.key) ?? 'Hermes') : undefined,
        // Only a link the page itself could follow in place opens in a tab: a web page's link to a file or to the app's own pages doesn't.
        linkOpensHere: !!params.linkURL && browserGoes('web', params.linkURL, contents.getURL(), isMac) === 'stay',
        canGoBack: contents.navigationHistory.canGoBack(),
        canGoForward: contents.navigationHistory.canGoForward(),
        // A page Hermes drew has no address a browser outside Conduit opens.
        hasAddress: isWebAddress(tab.url),
        // Mark is where the bar has it: a web page on screen, beside a chat whose plugin takes marks.
        canMark: space.canMark === true && isWebAddress(tab.url) && space.activeId === tab.id
      },
      {
        openLink: url => live(() => this.open(space.key, url, { background: true }))(),
        ask: about => this.deps.onAsk?.(space.key, { ...picked, ...about }),
        // The menu's point is in the window's pixels; the page counts in its own, which a zoomed page's aren't.
        mark: live(() => {
          const zoom = contents.getZoomFactor() || 1
          void this.markOn(space, tab, { x: params.x / zoom, y: params.y / zoom })
        }),
        back: live(() => contents.navigationHistory.goBack()),
        forward: live(() => contents.navigationHistory.goForward()),
        reload: live(() => contents.reload()),
        openOutside: () => void shell.openExternal(tab.url),
        replaceMisspelling: word => live(() => contents.replaceMisspelling(word))(),
        addToDictionary: word => contents.session.addWordToSpellCheckerDictionary(word),
        copyText: text => clipboard.writeText(text),
        copyImage: live(() => contents.copyImageAt(params.x, params.y))
      }
    )
    const window = space.attached?.window
    Menu.buildFromTemplate(items).popup(window && !window.isDestroyed() ? { window } : {})
  }

  /** The bots' names, for the page menu's Ask, as the windows showing their browsers say them. */
  private readonly botNames = new Map<string, string>()

  /** The bot's name, once a window has shown its browser. */
  botName(key: string): string | undefined {
    return this.botNames.get(key)
  }

  // --- Where the page is drawn --------------------------------------------------

  /** A window shows this browser with its page area at `place`, or (null) no longer shows it. */
  present(contents: WebContents, key: string, place: BrowserPlace | null, botName?: string, ownWindow = false): void {
    const space = this.space(key)
    if (botName) this.botNames.set(key, botName)
    if (!place) {
      space.presenters.delete(contents.id)
      if (space.windowContents === contents.id) space.windowContents = null
    } else {
      const had = space.presenters.get(contents.id)
      if (!this.typingWatched.has(contents)) {
        this.typingWatched.add(contents)
        const id = contents.id
        contents.on('before-input-event', (_event, input) => {
          if (input.type === 'keyDown') this.typedAt.set(id, Date.now())
        })
        contents.once('destroyed', () => this.typedAt.delete(id))
      }
      space.presenters.set(contents.id, { contentsId: contents.id, place, at: had?.at ?? Date.now() })
      if (ownWindow && space.windowContents !== contents.id) {
        space.windowContents = contents.id
        this.changed(space)
      }
      // A window that starts showing a browser another one has hears so.
      if (!had) this.deps.onHere(contents.id, key, this.presenter(space)?.contentsId === contents.id)
    }
    this.place(space)
  }

  /** This window's panel takes the page from another window showing the same browser. */
  claim(contents: WebContents, key: string): void {
    const space = this.spaces.get(key)
    const presenter = space?.presenters.get(contents.id)
    if (!space || !presenter) return
    presenter.at = Date.now()
    this.place(space)
  }

  /** A window's page went away (closed, reloaded): it shows no browser. */
  forget(contentsId: number): void {
    for (const space of this.spaces.values()) {
      const was = space.presenters.delete(contentsId)
      const own = space.windowContents === contentsId
      if (own) space.windowContents = null
      if (was || own) {
        this.place(space)
        if (own) this.changed(space)
      }
    }
  }

  /** Which window has the page: the browser's own window, else the one that showed it last. */
  private presenter(space: Workspace): Presenter | null {
    const own = space.windowContents !== null ? space.presenters.get(space.windowContents) : null
    if (own) return own
    let newest: Presenter | null = null
    for (const presenter of space.presenters.values()) if (!newest || presenter.at > newest.at) newest = presenter
    return newest
  }

  /** Whether this window's panel has the page, or another window does. */
  presents(contentsId: number, key: string): boolean {
    const space = this.spaces.get(key)
    return !!space && this.presenter(space)?.contentsId === contentsId
  }

  /** Whether this window has the browser's panel open, whether or not its panel holds the page. */
  hasPanel(contentsId: number, key: string): boolean {
    return this.spaces.get(key)?.presenters.has(contentsId) === true
  }

  private detach(space: Workspace): void {
    this.detachBeneath(space)
    this.detachTop(space)
  }

  /** The page out of view is out of it no more: its frames are taken no longer. */
  private endFrames(space: Workspace): void {
    const page = space.framed
    space.framed = null
    if (page && !page.isDestroyed()) page.endFrameSubscription()
  }

  /** The bot's tab drawn under the user's, or gone on out of view, comes off its window. */
  private detachBeneath(space: Workspace): void {
    this.endFrames(space)
    const beneath = space.beneath
    space.beneath = null
    if (!beneath) return
    const view = this.tab(space, beneath.tabId)?.view
    // Back to a browser's own rule once it's no longer the bot's page under another.
    livePage(view)?.setBackgroundThrottling(true)
    if (view && !beneath.window.isDestroyed()) {
      try {
        beneath.window.contentView.removeChildView(view)
      } catch {
        // Already gone with its window.
      }
    }
  }

  private detachTop(space: Workspace): void {
    const attached = space.attached
    space.attached = null
    if (!attached) return
    const view = this.tab(space, attached.tabId)?.view
    if (view && !attached.window.isDestroyed()) {
      try {
        attached.window.contentView.removeChildView(view)
      } catch {
        // Already gone with its window.
      }
    }
  }

  /**
   * The bot's chat left the screen in the middle of its task (desktop issue 2007), or (null) it's back or the task is
   * over: until then its tab goes on in that window with no panel showing it.
   */
  setAway(key: string, window: BrowserWindow | null): void {
    const space = this.spaces.get(key)
    if (!space || (space.away ?? null) === window) return
    space.away = window
    this.place(space)
  }

  /**
   * The bot's tab, with no page area to be drawn in, goes on just past the window's left edge: it runs and takes the
   * bot's input as a page under the user's tab does, and is never over anything or given the keys. Chromium lets a
   * page nobody sees draw about once a second even unthrottled, and the bot's steps wait for a frame: with something
   * taking its frames, it draws them as it does on screen.
   */
  private goOnAway(space: Workspace): boolean {
    const window = space.away
    const tab = this.tab(space, this.drivenId(space))
    if (!window || window.isDestroyed() || !tab?.url) return false
    this.detachTop(space)
    if (space.beneath && (space.beneath.window !== window || space.beneath.tabId !== tab.id)) this.detachBeneath(space)
    const view = this.ensureView(space, tab)
    if (!space.beneath) window.contentView.addChildView(view)
    space.beneath = { window, tabId: tab.id, shown: true }
    if (space.framed !== view.webContents) this.drawAway(space, view)
    this.applyZoom(space, tab)
    return true
  }

  /**
   * Puts a page past its window's edge and has it draw there. A page first laid out where none of it shows is given no
   * size at all, so a pixel of it is put in the window's corner first, and gone before anything is painted. Done again
   * for each page the tab goes to: the frames asked for are the last page's.
   */
  private drawAway(space: Workspace, view: WebContentsView): void {
    this.endFrames(space)
    const { width, height } = space.size ?? AWAY_SIZE
    view.setBounds({ x: 1 - width, y: 1 - height, width, height })
    view.setVisible(true)
    view.setBounds({ x: -width - 1, y: 0, width, height })
    view.webContents.setBackgroundThrottling(false)
    view.webContents.beginFrameSubscription(true, () => undefined)
    space.framed = view.webContents
  }

  /** Lays the tab on screen over its window's page area, or takes it off. */
  private place(space: Workspace): void {
    const presenter = this.presenter(space)
    const holder = presenter?.contentsId ?? null
    if (holder !== space.holder) {
      space.holder = holder
      for (const id of space.presenters.keys()) this.deps.onHere(id, space.key, id === holder)
    }
    const screen = presenter ? this.screenOf(presenter.contentsId) : null
    const window = screen?.window ?? null
    const tab = this.tab(space, space.activeId)
    const bounds = presenter && screen ? pageBounds(presenter.place, screen) : null
    if (!presenter || !window || !tab || !tab.url || !bounds) {
      if (!this.goOnAway(space)) this.detach(space)
      this.endStill(space)
      return
    }
    space.size = { width: bounds.width, height: bounds.height }
    this.endFrames(space)
    const view = this.ensureView(space, tab)
    // The bot's tab while the user looks at another (desktop issue 1928): drawn under the one on screen, at its
    // place, so its page runs and takes the bot's input while the user sees their own.
    const underId = tabBeneath(space.tabs, space.activeId, space.botTabId)
    const under = this.tab(space, underId)
    if (space.beneath && (!under || space.beneath.window !== window || space.beneath.tabId !== under.id)) this.detachBeneath(space)
    if (space.attached && (space.attached.window !== window || space.attached.tabId !== tab.id)) this.detachTop(space)
    if (under && !space.beneath) {
      // Under the page on screen: it comes off and goes back on above the bot's.
      this.detachTop(space)
      window.contentView.addChildView(this.ensureView(space, under))
      space.beneath = { window, tabId: under.id, shown: false }
    }
    if (!space.attached) {
      window.contentView.addChildView(view)
      space.attached = { window, tabId: tab.id }
    }
    view.setBounds(bounds)
    const covered = presenter.place.covered || screen!.frame?.covered === true
    if (space.beneath && under?.view) {
      under.view.setBounds(bounds)
      under.view.setBorderRadius(Math.round(PAGE_CORNER * screen!.pageZoom))
      this.applyZoom(space, under)
      // Something of the app's over the page area: the bot's page hides with the user's, and waits for it to go.
      under.view.setVisible(!covered)
      // Windows counts a page wholly under another as hidden and stops its frames, and the bot's steps wait for one
      // (seen on the Windows check of desktop#1969): the bot's page keeps drawing while it's under the user's.
      under.view.webContents.setBackgroundThrottling(false)
      space.beneath.shown = !covered
    }
    // Fit Width: the size that fits this page area, which the panel's chip says while it's on (desktop issue 1154).
    const fit = fitZoom(bounds.width)
    if (fit !== space.fit) {
      space.fit = fit
      if (space.zoom === undefined) this.deps.onState(this.state(space.key))
    }
    this.applyZoom(space, tab)
    // The page sits in the panel with the corners its room has (.sb-page in app.css).
    view.setBorderRadius(Math.round(PAGE_CORNER * screen!.pageZoom))
    if (presenter.place.covered || screen!.frame?.covered) {
      if (space.still !== tab.id) void this.giveWay(space, presenter.contentsId, tab, view)
    } else {
      view.setVisible(true)
      this.endStill(space)
    }
  }

  /** Where each docked chat's frame sits in its window's page (the main window says so as it moves), by the frame page's id. */
  private readonly frames = new Map<number, DockedFrameAt>()

  /**
   * A docked chat's frame (another dashboard's chat in the main window, desktop#1088) sits at `at` in the
   * page of the window holding it, or (null) is gone or hidden: a panel in it lays its page there.
   */
  frameAt(frameId: number, at: DockedFrameAt | null): void {
    const said = this.frames.get(frameId)
    if (at && said && sameFrame(said, at)) return
    if (at) this.frames.set(frameId, at)
    else if (!this.frames.delete(frameId)) return
    for (const space of this.spaces.values()) if (this.presenter(space)?.contentsId === frameId) this.place(space)
  }

  /** The window a page of the app is drawn in, with what places a page over its panel: its own window, or the one its frame is docked in. */
  private screenOf(contentsId: number): PageScreen | null {
    const own = windowOf(contentsId)
    if (own) {
      const zoom = own.webContents.getZoomFactor() || 1
      return { window: own, page: own.webContents, pageZoom: zoom, windowZoom: zoom, frame: null }
    }
    const frame = this.frames.get(contentsId)
    const page = frame ? webContents.fromId(contentsId) : undefined
    const host = page && !page.isDestroyed() ? page.hostWebContents : null
    const window = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null
    if (!page || !host || !window || window.isDestroyed()) return null
    return { window, page, pageZoom: page.getZoomFactor() || 1, windowZoom: host.getZoomFactor() || 1, frame: frame! }
  }

  /** Something of the app's is over the page area: a picture of the page stands in, and the page itself hides. */
  private async giveWay(space: Workspace, contentsId: number, tab: Tab, view: WebContentsView): Promise<void> {
    space.still = tab.id
    let picture: string | null = null
    try {
      const image = await view.webContents.capturePage()
      picture = image.isEmpty() ? null : image.toDataURL()
    } catch {
      // No picture: the area shows the panel's own background.
    }
    // Uncovered meanwhile (endStill took the mark down): the page stays as it is.
    if (space.still !== tab.id) return
    const now = this.presenter(space)
    // Covered from either side: the panel's own page, or the window a docked chat's frame sits in (desktop#1088).
    const covered = !!now && (now.place.covered || !!this.screenOf(now.contentsId)?.frame?.covered)
    if (!now || now.contentsId !== contentsId || !covered || space.attached?.tabId !== tab.id || tab.view !== view) {
      // Another tab or window took over while the picture was taken: laid out again for what shows now.
      space.still = null
      this.place(space)
      return
    }
    this.stillFor.set(space.key, contentsId)
    this.deps.onStill(contentsId, space.key, picture ?? '')
    view.setVisible(false)
  }

  /** The window each browser's still picture was sent to, so it's taken down there even after another window took the page. */
  private readonly stillFor = new Map<string, number>()

  private endStill(space: Workspace): void {
    space.still = null
    const shownIn = this.stillFor.get(space.key)
    if (shownIn === undefined) return
    this.stillFor.delete(space.key)
    this.deps.onStill(shownIn, space.key, null)
  }

  /** The bot is acting in this browser (its working line), or stopped. */
  setWorking(key: string, working: boolean): void {
    const space = this.spaces.get(key)
    if (!space || space.working === working) return
    space.working = working
    this.deps.onState(this.state(key))
  }

  /** The bot is held at a press until the user answers (the working line says so), or was. */
  setAsking(key: string, asking: boolean): void {
    const space = this.spaces.get(key)
    if (!space || space.asking === asking) return
    space.asking = asking
    this.deps.onState(this.state(key))
  }

  paused(key: string): boolean {
    return this.spaces.get(key)?.paused === true
  }

  /** Every page closes, as Conduit quits. */
  closeAll(): void {
    this.save()
    for (const space of this.spaces.values()) {
      this.detach(space)
      for (const tab of space.tabs) {
        const contents = tab.view?.webContents
        tab.view = null
        if (contents && !contents.isDestroyed()) contents.close()
      }
    }
  }

  /** Signs a bot's browser out everywhere and closes its tabs. */
  async clear(key: string): Promise<void> {
    const space = this.spaces.get(key)
    if (space) for (const tab of [...space.tabs]) this.close(key, tab.id)
    delete this.loadKept()[key]
    this.saveSoon()
    this.certificates.forget(key)
    await session.fromPartition(browserPartition(key)).clearStorageData()
  }

  /**
   * A dashboard is removed from this computer: every bot's browser it had is signed out and its
   * storage emptied, so no sign-in it held — a copied one included (desktop#1143) — stays on disk
   * where no window of the app can reach it any more (desktop#1202). The keys come from the list
   * `noteKey` keeps (earlier runs included) and from the tabs kept for it, so a partition made
   * before this list existed is reached too. Returns the keys it cleared.
   */
  async forgetHost(host: string): Promise<string[]> {
    const keys = new Set([...this.knownKeys(), ...Object.keys(this.loadKept())])
    const ofHost = [...keys].filter(key => parseBrowserKey(key)?.host === host)
    const cleared: string[] = []
    for (const key of ofHost) {
      try {
        await this.clear(key)
        this.knownKeys().delete(key)
        cleared.push(key)
      } catch {
        // Its storage couldn't be emptied now: its key stays listed, so removing the host again tries it
        // once more. A key that came from the kept tabs alone is written down here, since clear() has
        // already dropped it from them.
        if (!this.knownKeys().has(key)) {
          this.knownKeys().add(key)
          this.writeKeys()
        }
      }
    }
    if (cleared.length) this.writeKeys()
    return cleared
  }
}

/** Where a docked chat's frame sits in its window's page, in that page's pixels, and whether anything of the window is over it. */
export interface DockedFrameAt {
  x: number
  y: number
  width: number
  height: number
  covered: boolean
}

const sameFrame = (a: DockedFrameAt, b: DockedFrameAt): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height && a.covered === b.covered

/** A page of the app that shows a browser's panel, and the window its browser's page is laid in. */
interface PageScreen {
  window: BrowserWindow
  page: WebContents
  /** The panel's page's zoom (the app's text size): its measures scale by it. */
  pageZoom: number
  /** The window's own page's zoom: a docked frame's place in it scales by this. */
  windowZoom: number
  /** Where the panel's page sits in the window's, when it is a docked chat's frame. */
  frame: DockedFrameAt | null
}

/**
 * The page's bounds in its window, from the panel's place in its page: scaled by that page's zoom and, for a docked
 * chat's frame, moved to where the frame sits and kept inside it. Null when nothing of it would show.
 */
export function pageBounds(
  place: BrowserPlace,
  screen: Pick<PageScreen, 'pageZoom' | 'windowZoom' | 'frame'>
): { x: number; y: number; width: number; height: number } | null {
  let left = place.x * screen.pageZoom
  let top = place.y * screen.pageZoom
  let right = left + place.width * screen.pageZoom
  let bottom = top + place.height * screen.pageZoom
  const frame = screen.frame
  if (frame) {
    const fx = frame.x * screen.windowZoom
    const fy = frame.y * screen.windowZoom
    left = Math.max(fx, fx + left)
    top = Math.max(fy, fy + top)
    right = Math.min(fx + frame.width * screen.windowZoom, fx + right)
    bottom = Math.min(fy + frame.height * screen.windowZoom, fy + bottom)
  }
  const width = Math.round(right) - Math.round(left)
  const height = Math.round(bottom) - Math.round(top)
  if (width < 1 || height < 1) return null
  return { x: Math.round(left), y: Math.round(top), width, height }
}

/** A view's page while it has one: Electron's types say it always does, but the view of a page that closed has none. */
function livePage(view: WebContentsView | null | undefined): WebContents | null {
  const contents = view?.webContents as WebContents | undefined
  return contents && !contents.isDestroyed() ? contents : null
}

function windowOf(contentsId: number): BrowserWindow | null {
  for (const window of BrowserWindow.getAllWindows()) if (windowLives(window) && window.webContents.id === contentsId) return window
  return null
}

