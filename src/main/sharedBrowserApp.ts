/**
 * The shared browser in the app: its windows' calls, its own windows, and
 * the bot's side. Hermes' requests for a chat (`preview.read`,
 * `preview.act`) and its events (`preview.open`, `preview.close`) arrive on
 * the dashboard's connection, in this process; they're answered here, with
 * the browser of the bot whose chat a window shows.
 */
import { BrowserWindow, Menu, app, ipcMain, webContents, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { t } from '../shared/i18n'
import { IPC, type GatewayEventMessage } from '../shared/ipc'
import { askWindow, botAddress, browserKey, isWebAddress, parseBrowserKey, siteOf, type BrowserAsk, type BrowserBot, type BrowserChat, type BrowserClosed, type BrowserCommand, type BrowserGoAhead, type BrowserNote, type BrowserPlace, type BrowserViewing, type SigninsCopied } from '../shared/sharedBrowser'
import { writeFileAtomic } from './atomicWrite'
import { SharedBrowser, type HumanInput } from './sharedBrowser'
import { LaterOpens, MAX_SELECTION_CHARS, NOT_ON_SCREEN, NOT_READY, NO_PAGE, PAUSED, READ_PAGE_TEXT, READ_SELECTION, READ_WAIT_MS, STILL_LOADING_NOTE, USER_BUSY, WorkingLine, answer, failure, LOOK_ACTION, LOOK_CANCELLED, LOOK_NOT_ON_SCREEN, NO_PICTURE, pictureOf, userDid, windowText, withTabs } from './sharedBrowserBot'
import {
  GUARD_LEVELS,
  GuardBook,
  deniedNote,
  guardCard,
  guardChoice,
  guardGoAhead,
  heldKind,
  heldNote,
  pressProbe,
  pressSign,
  type GuardChoice,
  type GuardKind,
  type GuardLevel,
  type PressProbe
} from './sharedBrowserGuard'
import { HIDE_SECRETS, RELOADED, SHOW_SECRETS, actOnPage, actionFrom, landed, restScript, stopped, type HandsAction, type HandsGuard, type HandsResult, type StopReason } from './sharedBrowserHands'
import { clearUploads, copyDown, uploadPaths } from './sharedBrowserFiles'
import { hostFilePath } from './hostFiles'
import { MARKING_NOTE } from './sharedBrowserMarks'
import { VOICE_NO_BROWSER, VOICE_READS_OFF, VOICE_READ_CHARS, voiceAsk, voiceDid, voiceLook, voiceRead } from './sharedBrowserVoice'
import {
  BOT_PIN_MS,
  USER_PIN_MS,
  VAULT_INVALID,
  VAULT_NO_PAGE,
  VAULT_PAUSED,
  VAULT_CHANGED,
  VaultPins,
  fillOutcome,
  loginsFor,
  pageOrigin,
  vaultRequest,
  type VaultAnswer,
  type VaultLogin
} from './sharedBrowserVault'
import { createBrowserWindow } from './sharedBrowserWindows'
import { copySignins, foundBrowsers, thisComputer } from './browserSignins'

/** Hermes' requests the shared browser answers. */
export const BROWSER_REQUEST_METHODS: readonly string[] = ['preview.read', 'preview.act']

const BOT_METHODS = new Set(BROWSER_REQUEST_METHODS)

function place(raw: unknown): BrowserPlace | null {
  const value = raw as Partial<BrowserPlace> | null
  if (!value) return null
  const numbers = [value.x, value.y, value.width, value.height]
  if (!numbers.every(n => typeof n === 'number' && Number.isFinite(n))) return null
  return { x: value.x!, y: value.y!, width: Math.max(0, value.width!), height: Math.max(0, value.height!), covered: value.covered === true }
}

export interface SharedBrowserApp {
  browser: SharedBrowser
  /** A gateway event of the dashboard at `host`: the bot's opens and closes. */
  event(host: string, event: GatewayEventMessage): void
  /**
   * One of Hermes' requests for a chat on the dashboard at `host`: the
   * answer, or null when no window here shows that chat (the connection
   * declines it, so Hermes hears that at once).
   */
  request(host: string, method: string, params: Record<string, unknown>, id?: string): Promise<Record<string, unknown>> | null
  /** The browser of the chat a page of the app shows (a window's, or a docked chat's), null where it shows none. */
  chatBrowser(contentsId: number): string | null
  /**
   * A link the user opened from the chat `contentsId` shows, in that chat's
   * browser, which comes up beside it, or in its own window when popped out. False when that page shows no chat or
   * the address is one no tab loads: the link goes to the computer's browser.
   */
  openLink(contentsId: number, url: string): boolean
  /**
   * A page Hermes drew (`url` from pages.ts openedPageUrl) in the browser
   * `key`, opened from the page `contentsId`: beside its chat when that chat
   * is with the same bot, else in the browser's own window.
   */
  openPage(contentsId: number, key: string, url: string, label?: string): boolean
}

/** How long the bot waits for the panel (or, popped out, the Browser's window) to come up before it's told the browser isn't on screen. */
const REVEAL_WAIT_MS = 1500
/** How long the user must have left the page alone before the bot acts in it again, and how long it waits for that. */
const QUIET_MS = 1200
const QUIET_WAIT_MS = 5000

/**
 * How long the bot's request waits for the user's answer to a held press. Hermes
 * gives up on a chat's first request after 10 s and on the ones after it at
 * 45 s, so the bot is told the press is held before that, and asks again.
 */
const HOLD_WAIT_FIRST_MS = 4000
const HOLD_WAIT_MS = 25_000
/** How long a held press's card stays up unanswered; after it nothing is allowed. */
const ASK_LASTS_MS = 10 * 60_000
const MOST_ANSWERED = 500
const COULD_NOT_ASK = 'Conduit could not ask the user to allow this, so nothing was pressed. Tell the user what you were about to press and let them decide.'

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
/** How long each step of a look waits on the page (hide, picture, put back) before it gives up. */
const LOOK_CAPTURE_MS = 5000
/** `work`, or a rejection naming `step` once `ms` have gone by; the timer goes when either settles. */
const within = <T>(work: Promise<T>, ms: number, step: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${step} timed out`)), ms)
  })
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

/** An approval the app asks of the user for a chat (connection.ts `ask`). */
export interface UserAsk {
  id: string
  answer: Promise<Record<string, unknown> | null>
  withdraw(): void
}

export interface SharedBrowserAppDeps {
  /** Asks the user to approve something for a chat on the dashboard at `host`; null when that dashboard isn't open here. */
  ask?: (host: string, sessionId: string, params: Record<string, unknown>) => UserAsk | null
  /** One call to the Hermes of the dashboard at `host`; rejects when that dashboard isn't connected here. */
  rpc?: (host: string, method: string, params: Record<string, unknown>) => Promise<unknown>
  /** A file from the dashboard at `host` (a `/api/fs/download` path), to stream; rejects as Connection.download does, or when that dashboard isn't connected here. */
  download?: (host: string, path: string, signal: AbortSignal) => Promise<Response>
}

export function installSharedBrowser(deps: SharedBrowserAppDeps = {}): SharedBrowserApp {
  /** The chat each window shows, by its page's id. */
  const chats = new Map<number, BrowserChat>()
  const windows = new Map<string, BrowserWindow>()
  const pageOf = (contentsId: number): WebContents | null => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed() && window.webContents.id === contentsId) return window.webContents
    return null
  }
  /** To one of the app's pages: a window's own, or a chat docked in one (a frame of the app's page). */
  const sendTo = (contentsId: number, channel: string, payload: unknown) => {
    const page = pageOf(contentsId) ?? webContents.fromId(contentsId)
    if (page && !page.isDestroyed()) page.send(channel, payload)
  }
  /** Whether a page is a chat docked in one of the app's windows (a frame of its page). */
  const dockedIn = (page: WebContents): boolean => {
    const host = page.hostWebContents
    return !!host && !host.isDestroyed() && pageOf(host.id) !== null
  }
  /** The docked frames whose going is watched. */
  const framesWatched = new Set<number>()
  /** The pages whose chat entry goes with them; watched once, however often a page reloads. */
  const chatsWatched = new Set<number>()
  const broadcast = (channel: string, payload: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
  /** The windows whose chat is with this browser's bot. */
  const chatWindows = (key: string): number[] => [...chats].filter(([, chat]) => chat.key === key).map(([id]) => id)

  /** The bot's action in flight in each browser, to stop it. */
  const acting = new Map<string, { id: string | undefined; stop: AbortController }>()
  /** The bot's actions asked for and not yet over, by dashboard and request: one Hermes gave up on while it waited isn't started. */
  const waiting = new Map<string, { cancelled: boolean }>()
  /** One action at a time in a browser: the next waits for the one before. */
  const queue = new Map<string, Promise<unknown>>()
  /** What the user did in a browser's page since its bot last acted there, and when they last did anything. */
  const userSince = new Map<string, Set<HumanInput>>()
  const userAt = new Map<string, number>()
  /** The browsers a bot has acted in: only those are told what the user did since. */
  const botActed = new Set<string>()
  /** Which browsers a bot is using: the working line under the bar and the orb on the chat's Viewing chip. */
  const line = new WorkingLine((key, on) => browser.setWorking(key, on))
  /** Pages a bot opened for a chat no window showed, until one shows it. */
  const later = new LaterOpens()

  /** The browsers whose page may have the bot's pointer on it. */
  const pointing = new Set<string>()

  /** The pointer fades from the page on screen: the bot stopped, or the user took over. */
  const restPointer = (key: string) => {
    if (!pointing.delete(key)) return
    const hands = browser.hands(key)
    if (hands) void hands.page.run(restScript(hands.page.who)).catch(() => undefined)
  }
  const stopActing = (key: string, reason: StopReason) => {
    const action = acting.get(key)
    if (action && !action.stop.signal.aborted) action.stop.abort(reason)
    restPointer(key)
  }

  // --- The guard ---------------------------------------------------------------

  const guardPath = () => join(app.getPath('userData'), 'shared-browser-guard.json')
  const book = new GuardBook({
    read: () => {
      try {
        return JSON.parse(readFileSync(guardPath(), 'utf8')) as unknown
      } catch {
        return null
      }
    },
    write: all => {
      try {
        writeFileAtomic(guardPath(), JSON.stringify(all))
      } catch {
        // A full disk: what was allowed holds until Conduit quits.
      }
    }
  })
  /** A held press the user is being asked about, by its browser and its sign: the bot asking again waits on the same card. */
  interface Asking {
    ask: UserAsk
    choice: Promise<GuardChoice | null>
    /** The bot's requests waiting on the answer now; with none, an "allow" is told to the bot in the chat. */
    waiters: number
  }
  const asking = new Map<string, Asking>()
  /** The browsers whose bot is waiting for the user's say: the user looking the page over meanwhile doesn't call the press off. */
  const deciding = new Set<string>()
  /** The chats whose first request was answered: the ones after it may wait longer. */
  const answeredIn = new Set<string>()

  const askAbout = (host: string, key: string, sessionId: string, bot: string, probe: PressProbe, kind: GuardKind, level: GuardLevel, typed: string | undefined): Asking | null => {
    const sign = pressSign(probe, kind)
    const id = `${key}\u001f${sessionId}\u001f${sign}`
    const had = asking.get(id)
    if (had) return had
    const ask = deps.ask?.(host, sessionId, guardCard(bot, probe, kind, level, typed))
    if (!ask) return null
    const expires = setTimeout(() => ask.withdraw(), ASK_LASTS_MS)
    const entry: Asking = {
      ask,
      waiters: 0,
      choice: ask.answer.then(result => {
        clearTimeout(expires)
        asking.delete(id)
        const choice = guardChoice(result?.choice)
        if (choice === 'session' || choice === 'always') book.allow(key, sessionId, probe.site, kind, choice)
        // The bot stopped waiting before the answer came: it's told in the chat, and its next try at this press goes in.
        if (choice && choice !== 'deny' && entry.waiters === 0) {
          const chat = [...chats].find(([, shown]) => shown.sessionId === sessionId && shown.key === key)
          // Armed only for the chat it was asked in, and only when that chat is there to hear the go-ahead.
          if (choice === 'once' && chat) book.allowOnce(key, sessionId, sign)
          if (chat) sendTo(chat[0], IPC.browserGoAhead, { key, sessionId, text: guardGoAhead(probe) } satisfies BrowserGoAhead)
        }
        return choice
      })
    }
    asking.set(id, entry)
    return entry
  }

  /** The guard for one of the bot's actions: what's held waits for the user here, and what isn't allowed isn't pressed. */
  const guardFor = (host: string, key: string, sessionId: string, bot: string, stop: AbortSignal): HandsGuard => async (press, target, typed) => {
    const level = book.of(key).level
    if (level === 'never') return {}
    let probe = pressProbe(press)
    let kind: GuardKind | null
    if (probe) {
      kind = heldKind(level, probe)
    } else {
      // The page couldn't say what this lands on: it's asked about as any press, whatever the level.
      const url = browser.active(key)?.url ?? ''
      probe = { mode: 'click', label: target.slice(0, 80), control: 'other', submits: false, writes: false, pays: false, site: siteOf(url), url, title: browser.active(key)?.title ?? '' }
      kind = 'press'
    }
    if (!kind || book.allowed(key, sessionId, probe.site, kind) || book.takeOnce(key, sessionId, pressSign(probe, kind))) return {}
    const entry = askAbout(host, key, sessionId, bot, probe, kind, level, typed)
    if (!entry) return { refuse: { success: false, error: COULD_NOT_ASK } }
    entry.waiters++
    deciding.add(key)
    browser.setAsking(key, true)
    let stopped_: (() => void) | null = null
    const outcome = await Promise.race([
      entry.choice.then(choice => ({ choice })),
      sleep(answeredIn.has(sessionId) ? HOLD_WAIT_MS : HOLD_WAIT_FIRST_MS).then(() => 'late' as const),
      new Promise<'stopped'>(resolve => {
        stopped_ = () => resolve('stopped')
        if (stop.aborted) resolve('stopped')
        else stop.addEventListener('abort', stopped_, { once: true })
      })
    ])
    if (stopped_) stop.removeEventListener('abort', stopped_)
    entry.waiters--
    deciding.delete(key)
    browser.setAsking(key, false)
    if (outcome === 'stopped') {
      // Paused, or the turn stopped: the question goes with it.
      entry.ask.withdraw()
      return { refuse: stopped(stop.reason === 'paused' || stop.reason === 'user' || stop.reason === 'gone' ? stop.reason : 'cancelled') }
    }
    if (outcome === 'late') return { refuse: { success: false, error: heldNote(probe, kind) } }
    if (outcome.choice === 'once' || outcome.choice === 'session' || outcome.choice === 'always') return { waited: true }
    return { refuse: { success: false, error: deniedNote(probe) } }
  }

  const browser = new SharedBrowser({
    onState: state => broadcast(IPC.browserStateChanged, state),
    onHumanInput: (key, _tabId, kind) => {
      userAt.set(key, Date.now())
      if (!botActed.has(key)) return
      const did = userSince.get(key) ?? new Set<HumanInput>()
      did.add(kind)
      userSince.set(key, did)
      // The user's input comes first: what the bot was doing stops where it is. A bot waiting for their say on a held press isn't doing anything: they may look the page over before they answer.
      if (!deciding.has(key)) stopActing(key, 'user')
    },
    onPaused: (key, paused) => {
      if (paused) stopActing(key, 'paused')
    },
    // The user took the page to mark it: what the bot was doing in it stops there, before the page's clicks become marks.
    onMarking: key => stopActing(key, 'user'),
    onNote: (key, text, kind) => note(key, text, kind),
    onHere: (contentsId, key, here) => sendTo(contentsId, IPC.browserHere, { key, here }),
    onStill: (contentsId, key, picture) => sendTo(contentsId, IPC.browserStill, { key, picture }),
    onAsk: (key, ask) => {
      const payload: BrowserAsk = { key, ...ask }
      // To the chat beside the browser, and to that one only: the window whose panel has the page when it shows a chat with this bot, else the first window that does, else the app's first window.
      const beside = askWindow(chatWindows(key), id => browser.presents(id, key), BrowserWindow.getAllWindows().find(w => !w.isDestroyed())?.webContents.id)
      if (beside !== undefined) sendTo(beside, IPC.browserAsk, payload)
    }
  })
  browser.focusRequests = (contentsId, key) => sendTo(contentsId, IPC.browserFocusAddress, key)

  app.on('browser-window-created', (_event, window) => {
    const id = window.webContents.id
    window.webContents.on('did-start-navigation', navigation => {
      // A reloaded page shows nothing until it says so again.
      if (navigation.isMainFrame && !navigation.isSameDocument) {
        browser.forget(id)
        chats.delete(id)
      }
    })
    window.on('closed', () => {
      browser.forget(id)
      chats.delete(id)
    })
  })
  app.on('before-quit', () => browser.closeAll())

  ipcMain.handle(IPC.browserState, (_event, key: unknown) => (typeof key === 'string' && parseBrowserKey(key) ? browser.state(key) : null))
  ipcMain.on(IPC.browserCommand, (_event, key: unknown, command: unknown) => {
    if (typeof key !== 'string' || !parseBrowserKey(key) || !command || typeof (command as { kind?: unknown }).kind !== 'string') return
    browser.command(key, command as BrowserCommand)
  })
  ipcMain.on(IPC.browserPresent, (event, key: unknown, at: unknown, botName: unknown) => {
    if (typeof key !== 'string' || !parseBrowserKey(key)) return
    // A window's own page says where its page area is, and so does a chat docked in one: its window says where the frame sits (frameAt).
    if (!pageOf(event.sender.id) && !dockedIn(event.sender)) return
    browser.present(event.sender, key, place(at), typeof botName === 'string' && botName ? botName : undefined, windows.get(key)?.webContents.id === event.sender.id)
  })
  // Where a chat docked in a window sits in that window's page, from the window itself (desktop#1088).
  ipcMain.on(IPC.browserFrameAt, (event, frameId: unknown, at: unknown) => {
    if (typeof frameId !== 'number' || !Number.isInteger(frameId)) return
    const frame = webContents.fromId(frameId)
    // Only the page holding the frame says where it is.
    if (!frame || frame.isDestroyed() || frame.hostWebContents?.id !== event.sender.id || !pageOf(event.sender.id)) return
    const placed = place(at)
    browser.frameAt(frameId, placed)
    if (!framesWatched.has(frameId)) {
      framesWatched.add(frameId)
      // A reloaded chat shows nothing until it says so again, as a window's page (above).
      frame.on('did-start-navigation', navigation => {
        if (navigation.isMainFrame && !navigation.isSameDocument) {
          browser.forget(frameId)
          chats.delete(frameId)
        }
      })
      frame.once('destroyed', () => {
        framesWatched.delete(frameId)
        browser.frameAt(frameId, null)
        browser.forget(frameId)
      })
    }
  })
  ipcMain.on(IPC.browserClaim, (event, key: unknown) => {
    if (typeof key === 'string') browser.claim(event.sender, key)
  })
  /** A bot's browser in a window of its own: the one it has comes to the front, else a new one. */
  const showWindow = (bot: BrowserBot): void => {
    const key = browserKey(bot.host, bot.profile)
    const had = windows.get(key)
    if (had && !had.isDestroyed()) return had.focus()
    const window = createBrowserWindow(bot, () => {
      if (windows.get(key) === window) windows.delete(key)
    })
    windows.set(key, window)
  }
  ipcMain.on(IPC.browserOpenWindow, (_event, raw: unknown) => {
    const bot = raw as Partial<BrowserBot> | null
    if (!bot || typeof bot.host !== 'string' || !bot.host || typeof bot.profile !== 'string' || !bot.profile) return
    showWindow({ host: bot.host, profile: bot.profile, ...(typeof bot.botName === 'string' && bot.botName ? { botName: bot.botName } : {}) })
  })
  /**
   * A bot opened or used the browser `key` for the chat the page `contentsId` shows. A browser popped out into
   * its own window comes to the front there, without taking focus from what the user is doing, and the side
   * panel stays as it was; with no window of its own, that chat's page is told to bring its panel up.
   * Returns which happened: 'window' (raised), 'minimized' (left minimized) or 'panel'.
   *
   * A minimized window is brought back with showInactive() alone, never restore(): Electron's Restore() is
   * widget()->Restore() (SW_RESTORE on Windows, deminiaturize: on macOS), which activates. Windows shows it
   * with SW_SHOWNOACTIVATE and Linux/X11 maps it inactive (no focus). macOS has no call that deminiaturizes
   * without making it key (Chromium skips ordering a miniaturized window for an inactive show), so there a
   * minimized window stays in the Dock untouched rather than take focus.
   */
  const reveal = (contentsId: number, key: string): 'panel' | 'window' | 'minimized' => {
    const own = windows.get(key)
    if (!own || own.isDestroyed()) {
      sendTo(contentsId, IPC.browserReveal, key)
      return 'panel'
    }
    if (process.platform === 'darwin' && own.isMinimized()) return 'minimized'
    own.showInactive()
    own.moveTop()
    return 'window'
  }
  /**
   * Puts a browser in front of the user after they opened something in it
   * from the page `from`: its own window when it has one, the panel beside
   * the chat `from` shows when that chat is with this bot (a docked chat's
   * too), else a window of its own.
   */
  const bringUp = (from: number, key: string): void => {
    const own = windows.get(key)
    if (own && !own.isDestroyed()) return own.focus()
    if (chats.get(from)?.key === key) return sendTo(from, IPC.browserReveal, key)
    const bot = parseBrowserKey(key)
    const botName = browser.botName(key)
    if (bot) showWindow({ host: bot.host, profile: bot.profile, ...(botName ? { botName } : {}) })
  }
  ipcMain.on(IPC.browserCloseWindow, (_event, key: unknown) => {
    const window = typeof key === 'string' ? windows.get(key) : undefined
    if (window && !window.isDestroyed()) window.close()
  })
  ipcMain.on(IPC.browserChat, (event, raw: unknown) => {
    const chat = raw as Partial<BrowserChat> | null
    const sessionId = chat && typeof chat.sessionId === 'string' && chat.sessionId ? chat.sessionId : null
    const key = chat && typeof chat.key === 'string' && parseBrowserKey(chat.key) ? chat.key : null
    const id = event.sender.id
    if (!sessionId && !key) return void chats.delete(id)
    // A docked chat's frame goes without its window closing: its chat goes with it. One listener per page,
    // however often the reloaded chat says again where it is (desktop#1091).
    if (!chatsWatched.has(id)) {
      chatsWatched.add(id)
      event.sender.once('destroyed', () => {
        chatsWatched.delete(id)
        chats.delete(id)
      })
    }
    chats.set(id, { sessionId, key })
    // What the bot opened for this chat while it was off screen opens now, in front of the user.
    const host = key ? parseBrowserKey(key)?.host : undefined
    if (sessionId && key && host) {
      let opened = false
      for (const page of later.take(host, sessionId)) opened = browser.openForBot(key, page.url, page.label) !== null || opened
      if (opened) reveal(id, key)
    }
    // Mark shows in a browser's bar once a chat beside it can send the marks on.
    if (key && typeof chat?.marks === 'boolean') browser.setCanMark(key, chat.marks)
  })
  ipcMain.handle(IPC.browserViewing, async (_event, key: unknown): Promise<BrowserViewing | null> => {
    if (typeof key !== 'string') return null
    const page = browser.active(key)
    // A page Hermes drew has no web address to send: the turn hears of the browser, not of that page.
    if (!page || !isWebAddress(page.url)) return null
    let selection = ''
    try {
      const picked: unknown = await page.contents.executeJavaScript(READ_SELECTION, true)
      if (typeof picked === 'string') selection = picked.trim().slice(0, MAX_SELECTION_CHARS)
    } catch {
      // The page is still loading, or went away: the message goes with the page alone.
    }
    const marks = await browser.marks(key)
    return { tabId: page.tabId, url: page.url, title: page.title, selection, ...(marks.length ? { marks } : {}) }
  })
  ipcMain.handle(IPC.browserClear, async (_event, key: unknown) => {
    if (typeof key === 'string' && parseBrowserKey(key)) await browser.clear(key)
  })
  // The user's own browsers on this computer, and copying one's sign-ins into a bot's browser when they ask (desktop#1143).
  ipcMain.handle(IPC.browserSigninSources, () => foundBrowsers(thisComputer(app.getPath('home'))).map(({ id, name, locked }) => ({ id, name, ...(locked ? { locked } : {}) })))
  ipcMain.handle(IPC.browserCopySignins, async (_event, key: unknown, from: unknown): Promise<SigninsCopied> => {
    if (typeof key !== 'string' || !parseBrowserKey(key)) return { ok: false, failure: 'failed' }
    const found = foundBrowsers(thisComputer(app.getPath('home'))).find(each => each.id === from)
    if (!found) return { ok: false, failure: 'not-found' }
    const jar = browser.session(key).cookies
    const result = await copySignins(found, { set: details => jar.set(details) }, app.getPath('temp'))
    return result.ok ? result : { ok: false, failure: result.failure }
  })
  ipcMain.handle(IPC.browserGuard, (_event, key: unknown) => (typeof key === 'string' && parseBrowserKey(key) ? book.of(key) : { level: 'ask', always: [] }))
  ipcMain.handle(IPC.browserGuardLevel, (_event, key: unknown, level: unknown) => {
    if (typeof key !== 'string' || !parseBrowserKey(key)) return { level: 'ask', always: [] }
    if (GUARD_LEVELS.includes(level as GuardLevel)) book.setLevel(key, level as GuardLevel)
    return book.of(key)
  })
  ipcMain.handle(IPC.browserGuardForget, (_event, key: unknown, site: unknown, kind: unknown) => {
    if (typeof key !== 'string' || !parseBrowserKey(key)) return { level: 'ask', always: [] }
    if (typeof site === 'string' && typeof kind === 'string') book.forget(key, site, kind as GuardKind)
    return book.of(key)
  })

  // --- Saved sign-ins from Hermes' vault (sharedBrowserVault.ts) ---------------------

  const pins = new VaultPins({ shows: (key, page) => browser.showsDocument(key, page.tabId, page.document) })
  /** Hermes' vault scripts running now, by their dashboard and request, to stop one Hermes gave up on. */
  const filling = new Map<string, AbortController>()

  /**
   * One step of a vault fill Hermes asked for: null when it isn't this
   * app's to answer (no window here shows that chat, or the target is
   * another client's), so the request is declined and Hermes asks the others.
   */
  const vault = (host: string, params: Record<string, unknown>, id: string | undefined): Promise<Record<string, unknown>> | null => {
    const asked = vaultRequest(params)
    const sessionId = typeof params.session_id === 'string' ? params.session_id : ''
    const said = (result: VaultAnswer) => Promise.resolve(answer(result as unknown as Record<string, unknown>))
    if (!asked) return said({ success: false, error: VAULT_INVALID })
    const scope = { host, sessionId }
    if (asked.operation === 'open') {
      // Only a chat pins a page this way; the user's own fill pins before it asks.
      const found = browserFor(host, sessionId)
      if (!found) return null
      if (browser.paused(found.key)) return said({ success: false, error: VAULT_PAUSED })
      const page = browser.pinned(found.key)
      if (!page) return said({ success: false, error: VAULT_NO_PAGE })
      // The page the sign-in goes into is in front of the user, as with everything else the bot does in it.
      if (!browser.hands(found.key)) reveal(found.contentsId, found.key)
      return said({ success: true, target: pins.open(scope, found.key, page, BOT_PIN_MS) })
    }
    if (asked.operation === 'close') {
      const closed = pins.close(scope, asked.target)
      return closed ? said(closed) : null
    }
    const key = pins.keyOf(scope, asked.target)
    if (!key) return null
    const stop = new AbortController()
    const filled = id ? `${host}\u001f${id}` : null
    if (filled) filling.set(filled, stop)
    // The bot's fill is a step of its chat's turn; the user's own has no turn behind it.
    line.began(key, sessionId ? { host, sessionId } : undefined)
    return pins
      .evaluate(
        scope,
        asked.target,
        asked.expression,
        pinned => {
          // Pause holds the bot; the user's own fill (no chat) goes on.
          if (sessionId && browser.paused(pinned)) return VAULT_PAUSED
          // A bot's fill goes on only while a window still shows its chat with that bot.
          return sessionId && browserFor(host, sessionId)?.key !== pinned ? VAULT_CHANGED : null
        },
        stop.signal
      )
      .then(result => answer((result ?? { success: false, error: VAULT_CHANGED }) as unknown as Record<string, unknown>))
      .finally(() => {
        if (filled) filling.delete(filled)
        line.ended(key)
      })
  }

  /** The words under the browser's bar, in the windows showing that browser. */
  const note = (key: string, text: string, kind?: BrowserNote['kind']) => broadcast(IPC.browserNote, { key, text, ...(kind ? { kind } : {}) } satisfies BrowserNote)

  /** The user's own fill: the page is pinned here, and Hermes fills the sign-in it keeps; it never submits. */
  const fillFor = async (key: string, login: VaultLogin): Promise<void> => {
    const bot = parseBrowserKey(key)
    const page = browser.pinned(key)
    if (!bot || !page || !deps.rpc) return note(key, t('The sign-in couldn’t be filled in on this page.'))
    const target = pins.open({ host: bot.host, sessionId: '' }, key, page, USER_PIN_MS)
    try {
      const outcome = fillOutcome(await deps.rpc(bot.host, 'vault.preview.fill', { handle: login.id, target, ...(bot.profile && bot.profile !== 'default' ? { profile: bot.profile } : {}) }))
      if ('filled' in outcome) note(key, t('Filled in. Look it over, then sign in.'))
      else note(key, outcome.failed === 'locked' ? t('That password manager is locked. Unlock it in Settings › Passwords & logins.') : t('The sign-in couldn’t be filled in on this page.'))
    } catch {
      note(key, t('The sign-in couldn’t be filled in on this page.'))
    } finally {
      pins.forget(target)
    }
  }

  /** The window a menu of a panel pops up over: a docked chat's page is in its host's window, which owns no window of its own. */
  const menuWindow = (sender: WebContents): BrowserWindow | null => BrowserWindow.fromWebContents(sender.hostWebContents ?? sender)
  ipcMain.on(IPC.browserVaultMenu, (event, key: unknown) => {
    const bot = typeof key === 'string' ? parseBrowserKey(key) : null
    const window = menuWindow(event.sender)
    if (typeof key !== 'string' || !bot || !window) return
    const page = browser.active(key)
    const origin = page ? pageOrigin(page.url) : null
    if (!origin || !deps.rpc) return note(key, t('Saved sign-ins fill in on a web page. Open the site’s sign-in page first.'))
    const site = siteOf(origin)
    void deps
      .rpc(bot.host, 'vault.list', bot.profile && bot.profile !== 'default' ? { profile: bot.profile } : {})
      .then(
        listed => loginsFor(listed, origin),
        () => null
      )
      .then(logins => {
        if (window.isDestroyed()) return
        // The page moved on while Hermes answered: its sign-ins aren't this page's.
        if (pageOrigin(browser.active(key)?.url ?? '') !== origin) return note(key, t('The page changed while its sign-ins were read. Try again.'))
        if (!logins) return note(key, t('The saved sign-ins couldn’t be read from Hermes.'))
        if (!logins.length) return note(key, t('No sign-in is saved for {site}. Add one in Settings › Passwords & logins.', { site }))
        const template: MenuItemConstructorOptions[] = [
          { label: t('Fill a Sign-In Saved for {site}', { site }), enabled: false },
          ...logins.map(login => ({ label: login.identifier && login.label && login.label !== login.identifier ? `${login.identifier} (${login.label})` : login.identifier || login.label || site, click: () => void fillFor(key, login) }))
        ]
        Menu.buildFromTemplate(template).popup({ window })
      })
  })

  // The page size chip (desktop issue 1154): its menu, under the pointer.
  ipcMain.on(IPC.browserZoomMenu, (event, key: unknown) => {
    const window = menuWindow(event.sender)
    if (typeof key !== 'string' || !parseBrowserKey(key) || !window) return
    Menu.buildFromTemplate(browser.zoomMenu(key)).popup({ window })
  })

  /** The browser of the bot whose chat a window here shows, for one of Hermes' sessions on a dashboard. */
  const browserFor = (host: string, sessionId: unknown): { key: string; contentsId: number } | null => {
    if (typeof sessionId !== 'string' || !sessionId) return null
    for (const [contentsId, chat] of chats) {
      if (chat.sessionId !== sessionId || !chat.key) continue
      if (parseBrowserKey(chat.key)?.host === host) return { key: chat.key, contentsId }
    }
    return null
  }

  const read = async (key: string, params: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const page = browser.active(key)
    if (!page || !page.url) return failure(NO_PAGE)
    // A page still loading is waited for: read too early it's half a page that looks whole.
    const loading = () => browser.state(key).tabs.find(tab => tab.id === page.tabId)?.loading === true
    for (let waited = 0; waited < READ_WAIT_MS && loading(); waited += 100) await new Promise(resolve => setTimeout(resolve, 100))
    try {
      const got = (await page.contents.executeJavaScript(READ_PAGE_TEXT, true)) as { text?: unknown; title?: unknown; url?: unknown; ready?: unknown } | null
      // Still without its document after the wait: there's nothing to read yet. A page whose document is in but keeps bringing things in (a feed, an ad) is read, and says so.
      if (got?.ready === false) return failure(NOT_READY)
      const text = typeof got?.text === 'string' ? got.text : ''
      const state = browser.state(key)
      const read = withTabs(
        windowText({ url: typeof got?.url === 'string' && got.url ? got.url : page.url, title: typeof got?.title === 'string' && got.title ? got.title : page.title, text }, params.start, params.count),
        state.tabs,
        page.tabId
      )
      return answer(loading() ? { ...read, note: `${read.note ?? ''} ${STILL_LOADING_NOTE}`.trim() } : read)
    } catch {
      return failure(NOT_READY)
    }
  }

  /**
   * A picture of the page as the user sees it, when the bot asks to look (drive_preview action `look`).
   * Taken of the page on screen, bringing the panel up (or raising the popped-out Browser) as the bot's hands
   * do: a page nobody shows isn't drawn. The plugin hands the picture to the model as an image, or has Hermes' vision model describe it
   * to one that can't see images.
   */
  const look = async (found: { key: string; contentsId: number; host: string; sessionId: string }, cancelled: () => boolean = () => false): Promise<Record<string, unknown>> => {
    const { key } = found
    // Hermes gave up on it while it waited its turn: no panel brought up, no picture.
    if (cancelled()) return failure(LOOK_CANCELLED)
    const page = browser.active(key)
    if (!page?.url) return failure(NO_PAGE)
    const hands = await handsFor(found)
    if (!hands) return failure(LOOK_NOT_ON_SCREEN)
    if (cancelled()) return failure(LOOK_CANCELLED)
    line.began(key, { host: found.host, sessionId: found.sessionId })
    try {
      const loading = () => browser.state(key).tabs.find(tab => tab.id === hands.tabId)?.loading === true
      for (let waited = 0; waited < READ_WAIT_MS && loading(); waited += 100) await sleep(100)
      // Hermes gave up while the page loaded: nothing hidden, no picture.
      if (cancelled()) return failure(LOOK_CANCELLED)
      // A secret field's characters and a payment form's frame are out of the picture, as they are out of the page's words.
      // Whatever happens to the picture, they are put back: a hide that half ran included. Every step has a limit, so
      // a page that stops answering can't hold up the browser's next action.
      let screenshot: string | null = null
      try {
        await within(hands.contents.executeJavaScript(HIDE_SECRETS, true), LOOK_CAPTURE_MS, 'hiding secret fields')
        screenshot = await within(hands.contents.capturePage().then(image => pictureOf(image)), LOOK_CAPTURE_MS, 'the picture')
      } catch (err) {
        console.warn('[shared browser] a look took no picture:', err instanceof Error ? err.message : err)
      } finally {
        await within(hands.contents.executeJavaScript(SHOW_SECRETS, true), LOOK_CAPTURE_MS, 'showing secret fields again')
          .catch(err => console.warn('[shared browser] a look could not put secret fields back:', err instanceof Error ? err.message : err))
      }
      // Hermes gave up while the picture was taken: it isn't handed over.
      if (cancelled()) return failure(LOOK_CANCELLED)
      if (!screenshot) return failure(NO_PICTURE)
      // Named by the tab it was taken of, not whichever is in front now.
      const tab = browser.state(key).tabs.find(open => open.id === hands.tabId)
      return answer({
        success: true,
        url: tab?.url || page.url,
        title: tab?.title || page.title,
        screenshot,
        ...(loading() ? { note: STILL_LOADING_NOTE } : {})
      })
    } finally {
      line.ended(key)
    }
  }

  /**
   * A look in its turn among the browser's actions, one at a time like the hands' (`act`): two chats of one
   * bot share a browser, and two looks at once would put back each other's hidden fields wrong. Hermes'
   * cancel reaches one still waiting, as it does a press.
   */
  const lookInTurn = (found: { key: string; contentsId: number; host: string; sessionId: string }, id: string | undefined): Promise<Record<string, unknown>> => {
    const before = queue.get(found.key) ?? Promise.resolve()
    const ticket = { cancelled: false }
    const waits = id ? `${found.host}\u001f${id}` : null
    if (waits) waiting.set(waits, ticket)
    const mine = before.then(() => look(found, () => ticket.cancelled)).catch(err => {
      console.warn('[shared browser] a look failed:', err)
      return failure(NO_PICTURE)
    })
    queue.set(found.key, mine)
    void mine.finally(() => {
      if (queue.get(found.key) === mine) queue.delete(found.key)
      if (waits && waiting.get(waits) === ticket) waiting.delete(waits)
    })
    return mine
  }

  /** The page on screen for the bot's hands, bringing the panel up in the chat's window when it's closed, or raising the popped-out Browser. */
  const handsFor = async (found: { key: string; contentsId: number }) => {
    let hands = browser.hands(found.key)
    if (hands) return hands
    reveal(found.contentsId, found.key)
    for (let waited = 0; waited < REVEAL_WAIT_MS && !hands; waited += 100) {
      await sleep(100)
      hands = browser.hands(found.key)
    }
    return hands
  }

  const actNow = async (found: { key: string; contentsId: number; host: string; sessionId: string }, params: Record<string, unknown>, id: string | undefined, cancelled: () => boolean): Promise<HandsResult> => {
    const { key } = found
    if (cancelled()) return stopped('cancelled')
    if (browser.paused(key)) return { success: false, error: PAUSED }
    // The page is the user's while they mark it: a press would land on their shield, or move what they are marking.
    if (browser.marking(key)) return { success: false, error: MARKING_NOTE }
    const asked = actionFrom(params)
    if ('error' in asked) return { success: false, error: asked.error }
    if (!browser.active(key)?.url) return { success: false, error: NO_PAGE }
    const hands = await handsFor(found)
    if (!hands) return { success: false, error: NOT_ON_SCREEN }
    // The user in the middle of something in the page is left to finish it.
    for (let waited = 0; Date.now() - (userAt.get(key) ?? 0) < QUIET_MS; waited += 200) {
      if (waited >= QUIET_WAIT_MS) return { success: false, error: USER_BUSY }
      await sleep(200)
    }
    if (browser.paused(key)) return { success: false, error: PAUSED }
    // Hermes gave up on it while it waited its turn, for the panel or for the user: nothing is pressed.
    if (cancelled()) return stopped('cancelled')
    const did = userSince.get(key)
    userSince.delete(key)
    botActed.add(key)
    let result: HandsResult
    if ('nav' in asked) {
      const tab = browser.state(key).tabs.find(open => open.id === hands.tabId)
      if (asked.nav !== 'reload' && !(asked.nav === 'back' ? tab?.canGoBack : tab?.canGoForward)) {
        return { success: false, error: asked.nav === 'back' ? 'This tab has no page to go back to.' : 'This tab has no page to go forward to.' }
      }
      line.began(key, { host: found.host, sessionId: found.sessionId })
      try {
        browser.command(key, { kind: asked.nav, tabId: hands.tabId })
        result = asked.nav === 'reload' ? await landed(hands.page, 'reloaded the page', RELOADED) : await landed(hands.page, `went ${asked.nav}`)
      } finally {
        line.ended(key)
      }
    } else {
      const stop = new AbortController()
      acting.set(key, { id, stop })
      pointing.add(key)
      line.began(key, { host: found.host, sessionId: found.sessionId })
      try {
        // An upload's files are copied down from the host first: a refusal there presses nothing.
        const action = asked.action.kind === 'upload' ? await withFiles(found, asked.action, stop.signal) : asked.action
        result =
          'error' in action
            ? stop.signal.aborted
              ? stopped(stop.signal.reason === 'paused' || stop.signal.reason === 'user' ? stop.signal.reason : 'cancelled')
              : { success: false, error: action.error }
            : await actOnPage(hands.page, action, stop.signal, guardFor(found.host, key, found.sessionId, hands.page.who, stop.signal))
      } catch (error) {
        result = stop.signal.aborted ? stopped('gone') : { success: false, error: `The page rejected the action: ${error instanceof Error ? error.message : String(error)}` }
      } finally {
        acting.delete(key)
        line.ended(key)
        browser.handsDone(key, hands.tabId)
      }
    }
    const notes = [result.note ?? '']
    // A link that opened a tab of its own: the bot's next action is in that one.
    const now = browser.active(key)
    if (now && now.tabId !== hands.tabId) notes.push(`A new tab opened and is on screen now (${now.title || now.url}): what you do next happens there. Call elements to see it.`)
    if (did?.size) notes.push(userDid(did))
    const note = notes.filter(Boolean).join(' ')
    return note ? { ...result, note } : result
  }

  /** Where the bot's uploads are copied to on this computer, until the app quits (sharedBrowserFiles.ts). */
  const uploadsRoot = () => join(app.getPath('temp'), 'conduit-browser-uploads')
  app.on('will-quit', () => clearUploads(uploadsRoot()))

  /** An upload with its files copied down from the bot's host, read as the chat's tools read a path; or why not. */
  const withFiles = async (found: { key: string; host: string; sessionId: string }, action: HandsAction, signal: AbortSignal): Promise<HandsAction | { error: string }> => {
    const paths = uploadPaths(action.text)
    if (!Array.isArray(paths)) return paths
    const download = deps.download
    const profile = parseBrowserKey(found.key)?.profile
    if (!download) return { error: 'Conduit for desktop can’t copy files from your host here.' }
    try {
      const files = await copyDown(paths, (path, stop) => download(found.host, hostFilePath('download', path, profile, found.sessionId || undefined), stop), uploadsRoot(), signal)
      return { ...action, files }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  const act = (found: { key: string; contentsId: number; host: string; sessionId: string }, params: Record<string, unknown>, id: string | undefined): Promise<Record<string, unknown>> => {
    const before = queue.get(found.key) ?? Promise.resolve()
    // Known from the moment it's asked, so a cancel reaches it while it still waits behind another.
    const ticket = { cancelled: false }
    const waits = id ? `${found.host}\u001f${id}` : null
    if (waits) waiting.set(waits, ticket)
    const mine = before.then(() => actNow(found, params, id, () => ticket.cancelled)).then(
      result => {
        // A call's voice has no chat of its own to answer in.
        if (found.sessionId) answeredIn.add(found.sessionId)
        // Kept for the chats of this run, the oldest let go: a chat forgotten only waits the shorter time once more.
        if (answeredIn.size > MOST_ANSWERED) answeredIn.delete(answeredIn.values().next().value as string)
        return answer(result as unknown as Record<string, unknown>)
      },
      () => failure('Conduit’s shared browser couldn’t do that.')
    )
    queue.set(found.key, mine)
    void mine.finally(() => {
      if (queue.get(found.key) === mine) queue.delete(found.key)
      if (waits && waiting.get(waits) === ticket) waiting.delete(waits)
    })
    return mine
  }

  /**
   * A call's voice in the browser beside the chat a window shows (sharedBrowserVoice.ts). Its scrolls and
   * its moves through a tab's pages go the way the bot's hands do, in their turn and under the same Pause;
   * a page it opens comes up as one the bot opened does. The line above the page says the bot is at work
   * for as long as each takes, with no turn behind it to wait for.
   */
  const voice = async (contentsId: number, raw: unknown): Promise<Record<string, unknown>> => {
    const key = chats.get(contentsId)?.key
    const bot = key ? parseBrowserKey(key) : null
    if (!key || !bot) return { success: false, error: VOICE_NO_BROWSER }
    const asked = voiceAsk(raw)
    if ('error' in asked) return { success: false, error: asked.error }
    if (asked.kind === 'look') {
      // Showing as a message's Viewing chip has it: this window's panel is open, or the browser is in its own window.
      const state = browser.state(key)
      return voiceLook(state, browser.hasPanel(contentsId, key) || state.inWindow)
    }
    const found = { key, contentsId, host: bot.host, sessionId: '' }
    const answered = (reply: Record<string, unknown>): Record<string, unknown> => {
      try {
        return JSON.parse(String(reply.value)) as Record<string, unknown>
      } catch {
        return { success: false, error: 'The browser couldn’t do that.' }
      }
    }
    if (asked.kind === 'open') {
      const opened = browser.openForBot(key, asked.url)
      if (!opened) return { success: false, error: 'That page couldn’t be opened.' }
      line.stepped(key, { host: bot.host, sessionId: '' })
      const where = reveal(contentsId, key)
      const note =
        where === 'window'
          ? 'It is loading in the browser’s own window, which was raised in front of the user.'
          : where === 'minimized'
            ? 'It is loading in the browser’s own window, which is minimized; the user will see it once they open that window.'
            : 'It is loading in the browser beside the chat, in front of the user.'
      return { success: true, did: 'opened the page', address: opened.url.slice(0, 300), note }
    }
    if (asked.kind === 'read') {
      if ((raw as { reads?: unknown } | null)?.reads !== true) return { success: false, error: VOICE_READS_OFF }
      line.began(key)
      try {
        return voiceRead(answered(await read(key, { start: asked.start, count: VOICE_READ_CHARS })))
      } finally {
        line.ended(key)
      }
    }
    if (asked.kind === 'nav') return voiceDid(answered(await act(found, { action: asked.nav }, undefined)))
    if (asked.to === 'top' || asked.to === 'bottom') return voiceDid(answered(await act(found, { action: 'scroll', to: asked.to }, undefined)))
    // A screen at a time, a little less so the last lines read stay in view: down is the wheel's own screenful, up the same the other way.
    let amount: number | undefined
    if (asked.to === 'up') {
      const height = await browser.active(key)?.contents.executeJavaScript('window.innerHeight', true).catch(() => 0)
      amount = -Math.max(200, Math.round((typeof height === 'number' && height > 0 ? height : 700) * 0.9))
    }
    return voiceDid(answered(await act(found, { action: 'scroll', ...(amount === undefined ? {} : { amount }) }, undefined)))
  }
  ipcMain.handle(IPC.browserVoice, (event, raw: unknown) => voice(event.sender.id, raw).catch(() => ({ success: false, error: 'The browser couldn’t do that.' })))

  return {
    browser,
    event(host, event) {
      if (event.type === 'request.cancel') {
        // Hermes gave up on a request (its tool timed out, or the turn stopped): the action in flight stops, and one still waiting never starts.
        const id = (event.payload as { id?: unknown } | undefined)?.id
        // Each Hermes numbers its own requests: only this dashboard's is stopped.
        for (const [key, action] of acting) if (typeof id === 'string' && action.id === id && parseBrowserKey(key)?.host === host) stopActing(key, 'cancelled')
        if (typeof id !== 'string') return
        filling.get(`${host}\u001f${id}`)?.abort()
        const ticket = waiting.get(`${host}\u001f${id}`)
        if (ticket) ticket.cancelled = true
        return
      }
      line.event(host, event)
      if (event.type !== 'preview.open' && event.type !== 'preview.close') return
      const found = browserFor(host, event.session_id)
      const payload = (event.payload ?? {}) as { url?: unknown; label?: unknown }
      if (!found) {
        // No window shows the chat: the page waits for one that does. An open Conduit is only catching up
        // on after a reconnect is not kept, it may be from long ago.
        const sessionId = typeof event.session_id === 'string' ? event.session_id : ''
        const url = typeof payload.url === 'string' ? botAddress(payload.url) : null
        if (!sessionId) return
        // A close takes a waiting page as it takes a tab: none named drops them all, a part of an address its one page.
        if (event.type === 'preview.close') later.drop(host, sessionId, payload.url)
        else if (url && !event.replayed) later.hold(host, sessionId, url, typeof payload.label === 'string' ? payload.label.slice(0, 120) : undefined)
        return
      }
      // A page the bot opens or closes is the bot using the browser, as a read or a press is. Said once the
      // browser has its tabs (a bot's first page makes them), and not for an open Conduit is only catching up
      // on after a reconnect: that bot isn't in the browser now.
      const stepped = (): void => {
        if (!event.replayed) line.stepped(found.key, { host, sessionId: String(event.session_id) })
      }
      if (event.type === 'preview.close') {
        const done = browser.closeForBot(found.key, payload.url)
        stepped()
        // Told to the window whose chat asked, which tells the plugin: Hermes has already answered the bot "closed".
        if (!event.replayed) sendTo(found.contentsId, IPC.browserClosed, { key: found.key, sessionId: String(event.session_id), ...done } satisfies BrowserClosed)
        return
      }
      const opened = browser.openForBot(found.key, payload.url, typeof payload.label === 'string' ? payload.label.slice(0, 120) : undefined)
      stepped()
      // The page the bot opened is put in front of the user: the Browser's own window when it's popped out (raised without taking focus; on macOS a minimized one stays down), else the panel in the window whose chat asked.
      if (opened) reveal(found.contentsId, found.key)
    },
    chatBrowser: contentsId => chats.get(contentsId)?.key ?? null,
    openLink(contentsId, url) {
      const key = chats.get(contentsId)?.key
      if (!key || !browser.openForUser(key, url)) return false
      bringUp(contentsId, key)
      return true
    },
    openPage(contentsId, key, url, label) {
      if (!parseBrowserKey(key) || !browser.openPage(key, url, label)) return false
      bringUp(contentsId, key)
      return true
    },
    request(host, method, params, id) {
      if (!BOT_METHODS.has(method)) return null
      // A vault fill's steps: the bot's come with its chat, the user's own with none.
      if (method === 'preview.act' && params.action === 'vault') return vault(host, params, id)
      const found = browserFor(host, params.session_id)
      if (!found) return null
      if (method === 'preview.read') {
        line.began(found.key, { host, sessionId: String(params.session_id) })
        return read(found.key, params).finally(() => line.ended(found.key))
      }
      if (method === 'preview.act' && String(params.action ?? '').trim().toLowerCase() === LOOK_ACTION) return lookInTurn({ ...found, host, sessionId: String(params.session_id) }, id)
      return act({ ...found, host, sessionId: String(params.session_id) }, params, id)
    }
  }
}
