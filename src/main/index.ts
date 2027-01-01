// First: a run from source keeps its own data folder (devProfile.ts).
import './devProfile'
import {
  BrowserWindow,
  ClipboardItem,
  Menu,
  Notification,
  app,
  clipboard,
  dialog,
  desktopCapturer,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
  webContents,
  type MenuItemConstructorOptions
} from 'electron'
import { WAKE_MODEL_PRIVILEGES, registerWake } from './wake'
import { handleUncaught } from './uncaughtErrors'
import { voiceBodyAtSend } from './voiceHttp'
import { EventRouter } from './eventRouting'
import { basename, join, resolve } from 'node:path'
import type { SecureContextOptions } from 'node:tls'
import WebSocket from 'ws'
import { LINK_SCHEME, linkUrl, linkUrlFromArgs } from '../shared/linkUrls'
import { LinkInbox } from './linkInbox'
import {
  DEFAULT_RAIL_SECTIONS,
  IPC,
  type GatewayEventMessage,
  type LanguageChoice,
  type MenuAction,
  type RailSection,
  type ChatWindowRequest,
  type ConnectionStatus,
  type OpenChatRequest,
  type RpcOutcome,
  type SignInRequest,
  type ClientCertificate,
  type ClientCertificateFile,
  type ClientCertificateRead,
  type ThemeChoice,
  type AppIconChoice,
  type HotkeyName,
  type PcRequest,
  SPEAK_STREAM_SOCKET_PATH,
  TRANSCRIBE_SOCKET_PATH
} from '../shared/ipc'
import { probeHost, sameCertificateAddress } from './auth'
import { forgetSignInSession, openSignInWindow } from './browserSignIn'
import { openedPageUrl, pageServed, pageUrl, registerPageScheme, servePages } from './pages'
import { cardPicture } from './cardPicture'
import { prepareSlidePdf, previewSlidePdf, saveSlidePdf, cancelSlidePdf } from './slidePdf'
import { CARD_PICTURE_ADDRESS, CARD_SCHEME_PRIVILEGES, serveCardRuntime } from './cardRuntime'
import { BROWSER_CLOSED_PATH, browserKey, closedBody } from '../shared/sharedBrowser'
import type { CloudResult, KeptHost, LinksOpenIn } from '../shared/ipc'
import type { PetOut } from '../shared/petWindows'
import { passkeysCantOpen } from '../preload/passkeyPage'
import { HOST_PAGE_PRIVILEGES, attachedBrowserKind, browserFrameKind, confineBrowserPage, hostPageHost, hostPageKey, serveHostPages, type ShownDashboard } from './hostPages'
import { chooseWallpaper, copyWallpaper, hasWallpaper, pruneWallpapers, removeWallpaper } from './wallpaper'
import { FILE_SCHEME_PRIVILEGES, openPageInBrowser, pageTextForTab, releaseView, serveViewedFiles, viewGuestFile, viewHostFile, viewStagedFile } from './viewFiles'
import { MAX_FILES_PER_SEND, safeName, type GuestFileRow } from '../shared/guestFiles'
import { isPagePath, pageDownloadDecision, type PageRead } from '../shared/viewFileRules'
import { confineNavigation, openLinksInConduit } from './navigation'
import { endSocket, LiveOwners, PAGE_CLOSED, PAGE_RELOADED, replacesPage, type LiveClose } from './liveOwners'
import { pluginRelease } from './pluginRelease'
import { cleanHeaders } from './proxyHeaders'
import { KeptHosts, keptRpcWritable, keptTapDropWritable, MAX_KEPT, pinnedHostMatches } from './keptHosts'
import { hostToOpenInstead } from './downHostMove'
import { readServerCertificate } from './serverCertificate'
import { hostSpellings, isThisComputer, localSpelling, showOnComputerLabel } from './localFolders'
import { copyFile, readFile, stat, writeFile } from 'node:fs/promises'
import { checkClientCertificate, readClientCertificate } from './clientCertificates'
import { homedir, hostname } from 'node:os'
import { hostFileName, hostFilePath, dataUrlBytes, sentBytes, streamToFile, isDashboardPage, kanbanAttachmentPath, chatExportPath, chatExportName, copyDown } from './hostFiles'
import { Connection, DISPLAY_SOCKET_PATH } from './connection'
import { handlePairing, Pairing } from './pairing'
import { GuestAccessStore } from './guestAccess'
import { GuestMailbox } from './guestMailbox'
import { GuestService, outcome } from './guestService'
import { fileGuestVault } from './guestVault'
import { PhoneSignIn } from './phoneSignIn'
import { createFileStore } from './store'
import { createCloudFileStorage } from './cloudStore'
import { HermesCloud, type CloudStatus } from './hermesCloud'
import { QuickAsk } from './quickAsk'
import { VoiceControl } from './voiceControl'
import { PagesInCall } from './pagesInCall'
import { frontWindow as windowInFront } from './pcExecutor'
import { PetWindows, petPlacesPath } from './petWindows'
import { GlobalHotkey } from './hotkey'
import { CallWindowClose } from './callWindowClose'
import { validAccelerator } from '../shared/accelerator'
import { ChatWindowSet, chatWindowFor } from './chatWindowSet'
import { createChatWindow } from './chatWindows'
import { LIVE_CALL_WINDOW_ID, dockedChatRequest, dockedChatUrl, dockedFrameHost, onTopKey, openedChatWindow } from '../shared/chatWindows'
import { keepOnTop } from './chatWindowsOnTop'
import { ScreenWindowSet } from './screenWindowSet'
import { onStudioAsksSettings, onStudioBesideChanged, openStudioWindow, setStudioChats, setStudioEncoder, setStudioHermes, startStudio, stopStudio, studioBeside, studioBesideNote, studioEncoding, studioGatewayEvent } from './studio'
import { createScreenWindow } from './screenWindows'
import { installSharedBrowser } from './sharedBrowserApp'
import { keepWindowPlace, openingPlace, placeNow, saveWindowPlaces } from './windowPlaces'
import { answerWindowCallState, tellWindowsRunningTheShell } from './windowCallStatus'
import { readOpenChatWindows, writeOpenChatWindows } from './reopenChatWindows'
import { dueNow, forNextLaunch, keptChat, type ReopenEntry } from '../shared/reopenChatWindows'
import type { WindowPlace } from '../shared/windowPlaces'
import { parseScreenKey, releaseScreen } from '../shared/screenWindows'
import { pickScreenshot, pixelsOf, withWindowAside } from './screenshotPick'
import { ConduitTray } from './tray'
import { DockPresence } from './dockPresence'
import { CallNotices, callNoticeFrom } from './callNotice'
import { PageNotices, pageNoticeFrom } from './pageNotice'
import { Attention } from './attention'
import { applyAppIcon, watchNewWindows } from './appIcon'
import { rebuildMenu } from './menuGate'
import { browserChoiceTemplate, editMenuOpensLinks, watchEditMenu } from './editMenu'
import { launchedAtLogin, loginItemState, openStartupSettings, setLoginItem } from './loginItem'
import { answerDeviceRequest, deviceAuthority, initThisComputer, pluginPhoneAsks, setThisComputer, stopThisComputer, stopThisComputerScreen, thisComputerDeclaration, thisComputerState } from './thisComputer'
import { driverPath, stopDriver } from './pcDriver'
import { realDescriptorHost, runDeviceExec } from './thisComputerExec'
import { askPc, closePcAsk, deletePcDriver, initPcControl, installPcDriver, onScreenCapture, pcControlState, resumePcDriverInstall, runPcRequest, runTalkClick, runVoiceScroll, setPcControl, showScreenBar, endScreenBar, stopControl, stopVoiceScroll } from './pcControl'
import {
  appIconChoice,
  askHostAtLaunch,
  chooseAppIcon,
  chooseAskHost,
  chooseStudio,
  studioOn,
  chooseWorkbench,
  workbenchOn,
  chooseHideDock,
  chooseMenuBarIcon,
  chooseLinksOpenIn,
  chooseReopenChatWindows,
  linksOpenIn,
  reopenChatWindowsOn,
  hideDockWhenClosed,
  showsMenuBarIcon,
  chooseHotkeyAccelerator,
  hotkeyAccelerator,
  chooseLanguage,
  chooseLock,
  chooseTheme,
  languageChoice,
  lockOnLaunch,
  resolvedLanguage,
  themeChoice
} from './settings'
import { lockKind, promptUnlock } from './appLock'
import { followInterfaceSize, interfaceSize, setInterfaceSize } from './interfaceSize'
import { applyGraphicsChoice, currentGraphics, restartApp, setGraphics, watchGraphics } from './graphics'
import { declineDeviceReports, deviceReports, sendDeviceReports, watchDeviceReports, watchWindowFreezes } from './deviceReports'
import type { WebSocketLike } from '../vendor/hermes-shared/json-rpc-gateway'
import { jsonRpcErrorReason } from '../vendor/hermes-shared/json-rpc-channel'

/**
 * A failed request as the renderer gets it: the error, a status or JSON-RPC code, and the reason (a gateway
 * refusal's, or one of Conduit's own: `not_connected`, never sent). The same for the dashboard showing and a kept
 * one, so a kept dashboard's request that never left isn't read as one with no answer back (desktop#744 review).
 */
/** A call pinned to a host that's no longer shown, refused here: its reason says that's final, not a blip (desktop issue 1589). */
function hostNotShown(): Error {
  return Object.assign(new Error(HOST_NOT_SHOWN_MESSAGE), { data: { reason: HOST_NOT_SHOWN } })
}

function rpcFailure(error: unknown): RpcOutcome {
  const code = (error as { code?: unknown } | null)?.code
  const reason = jsonRpcErrorReason(error) ?? (error as { data?: { reason?: unknown } } | null)?.data?.reason
  // A refusal's `data.detail` (the MCP servers a reload couldn't connect, say).
  const detail = (error as { data?: { detail?: unknown } } | null)?.data?.detail
  return {
    ok: false,
    error: error instanceof Error ? error.message : String(error),
    ...(typeof code === 'number' ? { code } : {}),
    ...(typeof reason === 'string' ? { reason } : {}),
    ...(typeof detail === 'string' ? { detail } : {})
  }
}
import { HOST_NOT_SHOWN, HOST_NOT_SHOWN_MESSAGE, LIVE_TOKEN_PATHS, mintedSocket, type LiveSocketEvent } from '../shared/ipc'
import { setLanguage, t } from '../shared/i18n'
import { LiveUplink, liveSendDecision, STALLED_CLOSE_CODE, STALLED_REASON } from './liveBacklog'
import { keepAlive, type Keepalive, type Pingable } from './liveKeepalive'
import { trustSystemRoots } from './systemRoots'
import { naturalScroll, watchNavigateBack } from './navigateBack'
import { flushStorageBackup, saveStorageBackup, storageBackup } from './storageBackup'
import { changeComposerDrafts, composerDraftsForWindow, flushComposerDrafts } from './composerDrafts'
import { claimRestartAsk, releaseRestartAsk, releaseRestartAsks, releaseRestartAsksOnNavigation } from './restartAsk'
import { cleanChanges, type DraftChange } from '../shared/composerDrafts'
import { checkForUpdates, downloadUpdate, installUpdate, setAutoUpdate, startUpdates, updateState } from './updates'
import { applyOverlay, cleanCount, cleanImage, setAppBadge } from './appBadge'
import { createDashboardWindow, readOpenDashboardWindows, writeOpenDashboardWindows } from './dashboardWindows'
import { dashboardWindowFor, dashboardWindowsDue, keptWaitsCounted, dashboardWindowsForNextLaunch, windowsWaiting, type DashboardReopen } from '../shared/dashboardWindows'

const isMac = process.platform === 'darwin'
/** No input for this long and Conduit isn't in use here (state/computerInUse). */
const COMPUTER_IDLE_S = 120
let mainWindow: BrowserWindow | null = null
/** Set by Quit: until then, closing the window only hides it (Conduit stays in the tray). */
let quitting = false

/** Restart to Update, from Settings or the tray: the windows close for good rather than hide. */
function restartToUpdate(): void {
  installUpdate(() => {
    quitting = true
    // The update closes every window before it quits: they're kept to reopen first (issue 931).
    keepChatWindowsForNextLaunch()
  })
}

function showWindow(): void {
  if (!mainWindow) createWindow()
  const window = mainWindow
  if (!window) return
  if (window.isMinimized()) window.restore()
  reveal(window)
  window.focus()
}

/** The main window was maximized when Conduit last closed: it maximizes as it first shows (maximize() shows a hidden window). */
let maximizeOnShow = false

function reveal(window: BrowserWindow): void {
  if (maximizeOnShow) {
    maximizeOnShow = false
    window.maximize()
  } else window.show()
}

const linkInbox = new LinkInbox()
const launchLink = linkUrlFromArgs(process.argv)
if (launchLink) linkInbox.enqueue(launchLink)

function openLinkUrl(url: string): void {
  const channel = linkInbox.enqueue(url)
  showWindow()
  sendToMain(channel, undefined)
}

function sendCommand(action: MenuAction): void {
  const target = mainWindow ?? BrowserWindow.getAllWindows()[0]
  if (target && !target.isDestroyed()) target.webContents.send(IPC.menu, action)
}

/**
 * The Hermes window used last, the main window or a dashboard window (a window per Hermes, stage 2c): the Live Call
 * shortcuts and Quick Ask go to its Hermes, as the person was just there.
 */
let frontWindow: BrowserWindow | null = null
function noteFront(window: BrowserWindow): void {
  window.on('focus', () => (frontWindow = window))
  window.on('closed', () => {
    if (frontWindow === window) frontWindow = null
  })
}

/** The dashboard window used last, when it's the Hermes window used last; null for the main window. */
function frontDashboardWindow(): BrowserWindow | null {
  const front = frontWindow
  return front && !front.isDestroyed() && dashboardPages.has(front.webContents.id) ? front : null
}

/** The pages with a call running in them (the main window's or a dashboard window's, a docked chat's included), by webContents id. */
const callingPages = new Set<number>()
/** The Live call window has a call (told to every window that runs the Shell, each of which brings it forward rather than start another). */
let windowCallRunning = false

/**
 * A Live Call shortcut's command: to the window with a call running, which brings it forward rather than start a
 * second one; else to the dashboard window used last, else the main window.
 */
function sendToFront(action: MenuAction): void {
  for (const id of callingPages) {
    const page = webContents.fromId(id)
    if (!page || page.isDestroyed()) continue
    if (dashboardPages.has(id)) page.send(IPC.menu, action)
    else sendCommand(action)
    return
  }
  const front = windowCallRunning ? null : frontDashboardWindow()
  if (front) front.webContents.send(IPC.menu, action)
  else sendCommand(action)
}

/** Quick Ask asks the Hermes of the window used last: shown, it follows it, and hears that Hermes' status. */
function toggleQuickAsk(): void {
  quickAsk.toggle(contents => {
    const front = frontDashboardWindow()
    aimQuickAsk(contents, front ? (windowHosts.get(front.webContents.id) ?? null) : null)
  })
}

/** Quick Ask on `host` (a dashboard window's Hermes), or on the main window's for null. */
function aimQuickAsk(contents: Electron.WebContents, host: string | null): void {
  const was = windowHosts.get(contents.id) ?? null
  if (host === was) return
  if (host) windowHosts.set(contents.id, host)
  else windowHosts.delete(contents.id)
  eventRouter.forget(contents.id)
  contents.send(IPC.statusChanged, host ? (keptHosts.connection(host)?.current() ?? ({ phase: 'connecting', url: host } satisfies ConnectionStatus)) : connection.current())
}

const quickAsk = new QuickAsk(interfaceSize)
/**
 * Popped-out pets (pets stage 2): a click asks the pet's bot in Quick Ask, on the main window's Hermes, whose bots
 * they are; a double click shows or hides the main window.
 */
const petWindows = new PetWindows({
  preload: join(__dirname, '../preload/index.js'),
  load: (window, hash) => {
    if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}${hash}`)
    else void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: hash.slice(1) })
  },
  mainWindow: () => mainWindow,
  tell: action => {
    if (action.what === 'needs' || action.what === 'open') showWindow()
    // Where a pet was let go is in the window's pixels; its page counts in its own (Interface size).
    const size = interfaceSize()
    const said = action.what === 'dock' && action.at ? { ...action, at: { x: action.at.x / size, y: action.at.y / size } } : action
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.petAction, said)
  },
  ask: profile => quickAsk.toggle(contents => aimQuickAsk(contents, null), profile),
  toggleApp: () => {
    const window = mainWindow
    if (window && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && window.isFocused()) window.hide()
    else showWindow()
  },
  placesPath: petPlacesPath(),
  interfaceSize,
  stroll: {
    now: () => Date.now(),
    random: Math.random,
    later: (run, ms) => {
      const timer = setTimeout(run, ms)
      return () => clearTimeout(timer)
    }
  }
})
/**
 * The global shortcuts picked in Settings: Quick Ask's; the Live call's,
 * which the main window answers with a call in a small window of its own
 * (or by coming forward to the call it already has); and Call in This
 * Chat's, a call in the chat on screen, as its Call pill starts one, with
 * the small window when no chat is open (Eric, 2026-11-29).
 */
const hotkeys: Record<HotkeyName, GlobalHotkey> = {
  quickAsk: new GlobalHotkey(() => toggleQuickAsk()),
  liveCall: new GlobalHotkey(() => sendToFront('live-call')),
  liveCallHere: new GlobalHotkey(() => sendToFront('live-call-here')),
  voiceControl: new GlobalHotkey(() => voiceControl.press(), !isMac)
}
const guestCalls = new PagesInCall(() => voiceControl.cancel())
/** A call on this computer has the sound: Hermes' own, in any window, or a guest's. */
const callOn = (): boolean => windowCallRunning || callingPages.size > 0 || guestCalls.any
const voiceControl = new VoiceControl({
  preload: join(__dirname, '../preload/index.js'),
  load: window => {
    confineNavigation(window.webContents)
    if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#voice`)
    else void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'voice' })
  },
  calling: () => callOn(),
  interfaceSize,
  key: () => hotkeys.voiceControl.accelerator,
  scroll: (text, window) => runVoiceScroll(text, window, windowInFront(process.pid, BrowserWindow.getFocusedWindow()?.getTitle() ?? null)),
  stopScroll: () => stopVoiceScroll(),
  // On the dashboard on screen, whose bot its page named.
  ask: words => quickAsk.send(words, contents => aimQuickAsk(contents, null))
})
const HOTKEY_NAMES = Object.keys(hotkeys) as HotkeyName[]
const showHotkeys = () => tray.setHotkeys(hotkeys.quickAsk.held, hotkeys.liveCall.held)
/** The window Settings is listening in for new keys: the shortcuts stay aside while it picks. */
let recordingIn: Electron.WebContents | null = null

/** The Mac's Hide from the Dock (desktop#586): the Dock icon only while a window of Conduit's own is open. */
const callNotices = new CallNotices(options => (Notification.isSupported() ? new Notification(options) : null))
/** Every other notification a page shows (pageNotice.ts). */
const pageNotices = new PageNotices(
  options => (Notification.isSupported() ? new Notification(options) : null),
  chat => (chat ? openChatIn(chat) : showWindow())
)
/** The pages already watched for their notifications: one pair of listeners per page. */
const noticePages = new Set<number>()
/** A notification shown while Conduit isn't in front bounces the Dock or flashes the taskbar button, until Conduit comes forward. */
const attention = new Attention<BrowserWindow>(() => BrowserWindow.getFocusedWindow() !== null, () => mainWindow)
/** The window a page's notification is from: a docked chat's page has none of its own, so the main window, which holds it, asks. */
const notifyingWindow = (sender: Electron.WebContents) => BrowserWindow.fromWebContents(sender) ?? mainWindow
/** The pages already watched for their call notifications: one pair of listeners per page, however many calls ring. */
const callNoticePages = new Set<number>()
const dockPresence = isMac && app.dock
  ? new DockPresence(
      { hide: () => app.dock!.hide(), show: () => app.dock!.show(), isVisible: () => app.dock!.isVisible() },
      () => BrowserWindow.getAllWindows().some(window => !window.isDestroyed() && !quickAsk.owns(window) && !voiceControl.owns(window) && !petWindows.owns(window) && (window.isVisible() || window.isMinimized()))
    )
  : null

const tray = new ConduitTray({
  quickAsk: () => toggleQuickAsk(),
  liveCall: () => sendToFront('live-call'),
  window: () => mainWindow,
  showWindow,
  command: sendCommand,
  quit: () => app.quit(),
  installUpdate: () => restartToUpdate()
})

function send(channel: string, payload: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}
/** To the main window alone: what the other windows have no business reading. */
function sendToMain(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}
/** To every window and the main window's docked frames, which getAllWindows leaves out (a far chat's header reads which screens are open). */
function sendWithDocked(channel: string, payload: unknown): void {
  send(channel, payload)
  for (const page of dockedPages()) page.send(channel, payload)
}

const eventRouter = new EventRouter()
/** The wake-phrase listener's window, which runs no app and reads no gateway events. */
let isWakeListener: (window: BrowserWindow) => boolean = () => false

/**
 * The dashboard each window's chat or bot's screen is on, by its webContents id, when it's another combined one. A
 * window on another combined dashboard reads through that host's kept
 * connection whole (its calls, events, requests and status); every other
 * window reads through the one on screen.
 */
const windowHosts = new Map<number, string>()
/**
 * The main window's docked frames (another combined dashboard's chat opened in
 * place, in its chat pane, or its Pulse feed on the Pulse page), by their
 * frames' webContents ids. Each reads
 * through its own dashboard's kept connection, as a chat window on it does,
 * and never through the one on screen.
 */
const dockedChats = new Set<number>()
/**
 * Each dashboard window (the whole app on another saved Hermes, main/dashboardWindows.ts) by its Hermes, and their
 * pages' webContents ids. A dashboard window reads through its Hermes' kept connection, as a chat window on it does,
 * and hears every event of it, as the main window hears the one on screen's.
 */
const dashboardBrowsers = new Map<string, BrowserWindow>()
const dashboardPages = new Set<number>()
/** Each dashboard window's own tray count and app badge, by its page's webContents id, and the main window's tray count. */
const dashboardCounts = new Map<number, { waiting: number; badge: number }>()
let mainWaiting = 0
/** The dashboard on screen. */
let shownHost: string | null = null
/** The other dashboard a window's chat is on; null for the one on screen. */
function farHost(contentsId: number): string | null {
  const host = dockedChats.has(contentsId) ? dockedHost(contentsId) : windowHosts.get(contentsId)
  return host && host !== shownHost ? host : null
}
/**
 * Opens a chat in the main window, or in the window its Hermes has of its own (Quick Ask's Open in Conduit on it, a
 * chat window's Open in Main Window, a notification whose page has gone). `from`: the asking page's Hermes.
 */
function openChatIn(chat: OpenChatRequest, from: string | null = null): void {
  const host = (typeof chat.host === 'string' && chat.host) || from
  const own = host ? dashboardBrowsers.get(host) : undefined
  if (own && !own.isDestroyed()) {
    if (own.isMinimized()) own.restore()
    own.show()
    own.focus()
    const { host: _host, ...here } = chat
    own.webContents.send(IPC.openChat, here)
    return
  }
  showWindow()
  mainWindow?.webContents.send(IPC.openChat, chat)
}
/**
 * A docked chat's dashboard, read from its address as it is now (its first
 * load starts before the main window hears it attach, and the main window
 * points it at another chat by its hash); '' for one that names none.
 */
function dockedHost(contentsId: number): string {
  const page = webContents.fromId(contentsId)
  if (!page || page.isDestroyed() || !mainWindow || mainWindow.isDestroyed()) return ''
  return dockedFrameHost(page.getURL(), mainWindow.webContents.getURL()) ?? ''
}
/** The docked chats' frames, which BrowserWindow.getAllWindows() leaves out. */
function dockedPages(): Electron.WebContents[] {
  return [...dockedChats].map(id => webContents.fromId(id)).filter((page): page is Electron.WebContents => !!page && !page.isDestroyed())
}
/**
 * The main window's frames: only a docked chat or Pulse feed, at the main window's own page,
 * on a combined dashboard kept beside the one on screen, with the preload and
 * the sandbox every window has. Its calls go to the dashboard its address names.
 */
function watchDockedChats(window: BrowserWindow): void {
  window.webContents.on('will-attach-webview', (event, preferences, params) => {
    // A workbench Browser tab (hostPages.ts): its own session, nothing of the app's. Where no passkey window can
    // open, a preload with no API ends a page's passkey request instead of letting it wait for good (desktop#1143).
    if (browserFrameKind(params.src, params.partition)) {
      delete (preferences as { preloadURL?: string }).preloadURL
      const passkeys = passkeysCantOpen(process.platform)
      if (passkeys) preferences.preload = join(__dirname, '../preload/benchPage.js')
      else delete preferences.preload
      preferences.contextIsolation = true
      preferences.sandbox = true
      preferences.nodeIntegration = false
      preferences.nodeIntegrationInSubFrames = passkeys
      preferences.webSecurity = true
      preferences.allowRunningInsecureContent = false
      return
    }
    if (params.partition) {
      event.preventDefault()
      return
    }
    const host = dockedFrameHost(params.src, window.webContents.getURL())
    if (!host || host === shownHost || !chatWindowDashboards().includes(host)) {
      event.preventDefault()
      return
    }
    delete (preferences as { preloadURL?: string }).preloadURL
    preferences.preload = join(__dirname, '../preload/index.js')
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.nodeIntegration = false
    preferences.nodeIntegrationInSubFrames = false
    preferences.webSecurity = true
  })
  window.webContents.on('did-attach-webview', (_event, page) => {
    const browser = attachedBrowserKind(page)
    if (browser) {
      confineBrowserPage(page, browser)
      return
    }
    adoptDockedChat(page)
  })
}

/** A docked chat's frame: its calls, events and requests go to the dashboard its address names (dockedHost). */
function adoptDockedChat(page: Electron.WebContents): void {
  const id = page.id
  dockedChats.add(id)
  confineNavigation(page)
  page.on('did-start-navigation', navigation => {
    if (replacesPage(navigation)) eventRouter.forget(id)
  })
  page.once('destroyed', () => {
    dockedChats.delete(id)
    eventRouter.forget(id)
  })
}

/**
 * Studio's Room docks a bot's chat for the film (studio/filmChat.ts): only the main window's own chat page, docked,
 * on a dashboard Conduit is connected to (the one on screen too), with the preload and the sandbox every window has.
 */
function watchStudioChats(window: BrowserWindow): void {
  window.webContents.on('will-attach-webview', (event, preferences, params) => {
    const base = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : ''
    const chat = base && !params.partition ? dockedChatRequest(params.src, base) : null
    if (!chat || !chatWindowDashboards().includes(chat.host)) {
      event.preventDefault()
      return
    }
    delete (preferences as { preloadURL?: string }).preloadURL
    preferences.preload = join(__dirname, '../preload/index.js')
    preferences.contextIsolation = true
    preferences.sandbox = true
    preferences.nodeIntegration = false
    preferences.nodeIntegrationInSubFrames = false
    preferences.webSecurity = true
  })
  window.webContents.on('did-attach-webview', (_event, page) => adoptDockedChat(page))
}

/** A gateway event (or the pending requests) to the windows that read it, each cloned once per window it goes to (desktop#200). */
function sendGatewayEvent(channel: string, payload: unknown, sessionId?: string): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || isWakeListener(window) || farHost(window.webContents.id)) continue
    if (channel === IPC.event && window !== mainWindow && !eventRouter.wants(window.webContents.id, sessionId)) continue
    window.webContents.send(channel, payload)
  }
  for (const page of shownDockedPages()) {
    if (channel === IPC.event && !eventRouter.wants(page.id, sessionId)) continue
    page.send(channel, payload)
  }
}
/** Docked chats on the dashboard on screen (Studio's Room docks one there); the main window docks only other ones. */
function shownDockedPages(): Electron.WebContents[] {
  return shownHost ? dockedPages().filter(page => dockedHost(page.id) === shownHost) : []
}
/** The status of the dashboard on screen, to every window but the chat windows on another one. */
function sendStatus(status: ConnectionStatus): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed() && !isWakeListener(window) && !farHost(window.webContents.id)) window.webContents.send(IPC.statusChanged, status)
  }
  for (const page of shownDockedPages()) page.send(IPC.statusChanged, status)
}
/** What a kept host says, to the chat windows open on it. */
function sendToFarWindows(url: string, channel: string, payload: unknown, sessionId?: string): void {
  const pages = [...BrowserWindow.getAllWindows().filter(window => !window.isDestroyed()).map(window => window.webContents), ...dockedPages()]
  for (const page of pages) {
    if (farHost(page.id) !== url) continue
    if (channel === IPC.event && !dashboardPages.has(page.id) && !eventRouter.wants(page.id, sessionId)) continue
    page.send(channel, payload)
  }
}
// A refused socket option is logged, not shown; anything else gets Electron's own dialog (uncaughtErrors.ts).
process.on('uncaughtException', error => {
  handleUncaught(error, { log: message => console.warn(message), showError: (title, body) => dialog.showErrorBox(title, body) })
})

app.on('browser-window-created', (_event, window) => {
  const id = window.webContents.id
  // A mouse's Back that arrives as a window command rather than a button press (desktop#755).
  watchNavigateBack(window)
  // A reloaded page (a language change) opens its sessions again: until it does, it hasn't, so a notification
  // for one isn't left to a page that can't tell it's its own yet.
  window.webContents.on('did-start-navigation', navigation => {
    if (replacesPage(navigation)) eventRouter.forget(id)
  })
  window.on('closed', () => {
    eventRouter.forget(id)
    windowHosts.delete(id)
  })
  if (dockPresence) {
    // A window shown while the Dock icon was hidden can open behind the app in front: it comes forward once the icon is back.
    window.on('show', () =>
      dockPresence.update(() => {
        if (!window.isDestroyed() && window.isVisible()) window.focus()
      })
    )
    const update = () => dockPresence.update()
    window.on('hide', update)
    window.on('minimize', update)
    window.on('restore', update)
    window.on('closed', update)
  }
})

/** The chat windows' own BrowserWindows, so a notification can find the one that has its chat. */
const chatBrowserWindows = new WeakSet<BrowserWindow>()
// Asking again for a chat's window brings it back, out of the dock or the taskbar too.
/** Each chat window by its chat's stored id, so it's found before its session opens. */
const chatBrowserById = new Map<string, BrowserWindow>()
/** The Live call window, and the id it's kept under now: its chat's once the call makes one (a reload's new chat too). */
let callBrowser: BrowserWindow | null = null
let callWindowId = LIVE_CALL_WINDOW_ID
/** The call window's close, waiting on its call to end when it's closed mid-call (main/callWindowClose.ts). */
let callClosing: CallWindowClose | null = null
/**
 * The call window brought forward while it closes (its chat's row, a notification, the shortcut) stays open, while
 * it's still the set's (its own close button). One a sign-out or a lock dropped from the set finishes closing.
 */
function keepClosingCallWindow(window: BrowserWindow): boolean {
  if (window !== callBrowser || !callClosing?.closing) return true
  if (!chatWindows.ids().includes(callWindowId)) return false
  callClosing.cancel()
  return true
}
/** What each chat window's pin is remembered by (issue 608). The call window's pin isn't remembered: it opens on top. */
const chatOnTopKeys = new WeakMap<BrowserWindow, string>()
/** Where each window being reopened at launch was at the last quit, by its chat's id, taken as it's made (issue 931). */
const reopenPlaces = new Map<string, WindowPlace>()
const chatWindows = new ChatWindowSet(
  (chat, onClosed) => {
    const reopen = reopenPlaces.get(chat.id)
    reopenPlaces.delete(chat.id)
    const window = createChatWindow(chat, onClosed, reopen)
    chatBrowserWindows.add(window)
    if (!chat.call) chatOnTopKeys.set(window, onTopKey(chat))
    chatBrowserById.set(chat.id, window)
    window.on('closed', () => {
      if (chatBrowserById.get(chat.id) === window) chatBrowserById.delete(chat.id)
    })
    if (chat.host) windowHosts.set(window.webContents.id, chat.host)
    return {
      focus: () => {
        if (window.isDestroyed()) return
        keepClosingCallWindow(window)
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
      },
      close: () => {
        if (!window.isDestroyed()) window.close()
      }
    }
  },
  ids => {
    send(IPC.chatWindowsChanged, ids)
    rememberChatWindowsSoon()
  }
)

/**
 * Reopen Chat Windows (issue 931, Eric 2026-11-30): the chat windows open
 * when Conduit quits open again at the next launch, where they were, once
 * the main window shows and their dashboard is on screen or kept beside it.
 * The list is kept as windows open and close, so a crash keeps it too; a
 * quit takes it a last time, with each window's place, before its windows
 * close. A chat that doesn't open closes its window and the main window says
 * so. Windows a launch hasn't reopened yet (their dashboard wasn't opened)
 * stay listed while that dashboard is saved.
 */
let reopenWaiting: ReopenEntry[] | null = null
/** The quit has taken the list: the windows closing now don't change it. */
let reopenListTaken = false
let rememberTimer: ReturnType<typeof setTimeout> | null = null
/** The main window has shown: a launch in the tray reopens nothing until it does. */
let mainWindowShown = false

function waitingToReopen(): ReopenEntry[] {
  reopenWaiting ??= reopenChatWindowsOn() ? readOpenChatWindows() : []
  return reopenWaiting
}

function chatWindowsForNextLaunch(): ReopenEntry[] {
  if (!reopenChatWindowsOn()) return []
  const open = chatWindows.requests().flatMap(request => {
    const chat = keptChat(request)
    if (!chat) return []
    const window = chatBrowserById.get(request.id)
    const place = window ? placeNow(window) : null
    return [{ chat, ...(place ? { place } : {}) }]
  })
  return forNextLaunch(open, waitingToReopen(), connection.hosts().map(host => host.url))
}

function rememberChatWindowsSoon(): void {
  if (reopenListTaken) return
  if (rememberTimer) clearTimeout(rememberTimer)
  rememberTimer = setTimeout(() => {
    rememberTimer = null
    if (!reopenListTaken) writeWindowsForNextLaunch()
  }, 400)
}

/** At a quit, before its windows close: the list a last time, with where each window is now. */
function keepChatWindowsForNextLaunch(): void {
  if (reopenListTaken) return
  if (rememberTimer) clearTimeout(rememberTimer)
  rememberTimer = null
  writeWindowsForNextLaunch()
  reopenListTaken = true
}

/** Both lists the next launch reopens: the chat windows' and the dashboard windows' (stage 2b), under the same switch. */
function writeWindowsForNextLaunch(): void {
  writeOpenChatWindows(chatWindowsForNextLaunch())
  writeOpenDashboardWindows(dashboardWindowsToKeep())
}

/**
 * Dashboard windows reopen too (stage 2b of a window per Hermes, Eric 2026-12-06): each Hermes that had a window at
 * the quit gets it back, where it was, once the main window shows a dashboard; their chat windows follow, as their
 * Hermes is then kept. A Hermes no longer saved, or the one the main window opens on, is left out.
 */
let dashboardReopenWaiting: DashboardReopen[] | null = null

function dashboardWindowsWaiting(): DashboardReopen[] {
  dashboardReopenWaiting ??= reopenChatWindowsOn() ? readOpenDashboardWindows(MAX_KEPT) : []
  return dashboardReopenWaiting
}

function dashboardWindowsToKeep(): DashboardReopen[] {
  if (!reopenChatWindowsOn()) return []
  const open = [...dashboardBrowsers].flatMap(([url, window]) => {
    const place = placeNow(window)
    return [{ url, ...(place ? { place } : {}) }]
  })
  return dashboardWindowsForNextLaunch(open, dashboardWindowsWaiting(), savedUrls(), MAX_KEPT)
}

function reopenWaitingDashboardWindows(): void {
  if (!mainWindowShown || !shownHost || reopenListTaken) return
  const waiting = dashboardWindowsWaiting()
  if (!waiting.length) return
  dashboardReopenWaiting = []
  for (const entry of dashboardWindowsDue(waiting, shownHost, savedUrls())) openDashboardWindow(entry.url, entry.place)
  rememberChatWindowsSoon()
}

/**
 * Windows signing out or shutting down: kept as a quit is, but a shutdown another app holds off can be cancelled
 * and Conduit then runs on, so the list follows the windows again once Conduit is still here a while later.
 */
function keepChatWindowsAtSessionEnd(): void {
  if (quitting || reopenListTaken) return
  keepChatWindowsForNextLaunch()
  setTimeout(() => {
    if (quitting) return
    reopenListTaken = false
    rememberChatWindowsSoon()
  }, 20_000)
}

/** Opens the waiting windows whose dashboard can have chat windows now. */
function reopenWaitingChatWindows(): void {
  if (!mainWindowShown || !shownHost || reopenListTaken) return
  const waiting = waitingToReopen()
  if (!waiting.length) return
  const { due, rest } = dueNow(waiting, chatWindowDashboards())
  reopenWaiting = rest
  for (const entry of due) {
    // A chat that already has a window only comes forward: its place is for a new window alone.
    const opens = entry.place && !chatWindows.ids().includes(entry.chat.id)
    if (opens && entry.place) reopenPlaces.set(entry.chat.id, entry.place)
    chatWindows.show({ ...entry.chat, reopened: true })
    reopenPlaces.delete(entry.chat.id)
  }
  rememberChatWindowsSoon()
}

/** The reopened windows whose chat didn't open, told to the main window together. */
let notReopened: { title: string; reason: string }[] = []
let notReopenedTimer: ReturnType<typeof setTimeout> | null = null
function noteNotReopened(title: string, reason: string): void {
  notReopened.push({ title, reason })
  if (notReopenedTimer) clearTimeout(notReopenedTimer)
  notReopenedTimer = setTimeout(() => {
    notReopenedTimer = null
    const failed = notReopened
    notReopened = []
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.chatWindowsNotReopened, failed)
  }, 1500)
}

const screenWindows: ScreenWindowSet<BrowserWindow> = new ScreenWindowSet(
  (screen, onClosed) => {
    const window = createScreenWindow(screen, onClosed)
    // Its bot's dashboard: once that's another combined one (from the start, or after a switch), the window's calls go
    // through its kept connection, as a far chat window's do.
    if (screen.host) windowHosts.set(window.webContents.id, screen.host)
    return window
  },
  profiles => sendWithDocked(IPC.screenWindowsChanged, profiles),
  (key, viewerId, owed) => {
    const { host, profile } = parseScreenKey(key)
    const through = host && host !== shownHost ? keptHosts.connection(host) : connection
    if (!through) return
    return releaseScreen((method, params) => through.rpc(method, params), profile, viewerId, owed)
  }
)
/** The dashboards a chat window can be on: the one on screen and the combined ones kept beside it. */
function chatWindowDashboards(): string[] {
  return shownHost ? [shownHost, ...keptHosts.wanted(shownHost)] : []
}
// Hermes bots reach CollaborativeIA Studio through their plugin on every dashboard Conduit is connected to (studio/hermes.ts).
setStudioHermes({
  hosts: () => chatWindowDashboards(),
  link: host => (host === shownHost ? connection : keptHosts.connection(host))
})
setStudioChats({
  page: chat => (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.getURL() ? dockedChatUrl(mainWindow.webContents.getURL(), chat) : ''),
  watch: watchStudioChats
})
/** Closes the chat windows on a dashboard no longer on screen or kept beside it. */
function closeStrandedChatWindows(): void {
  const open = chatWindowDashboards()
  chatWindows.closeWhere(chat => !open.includes(chat.host ?? ''))
  // Another combined dashboard's bot's screen goes with its dashboard too.
  screenWindows.closeWhere(key => {
    const { host } = parseScreenKey(key)
    return !!host && !open.includes(host)
  })
}
/**
 * The dashboard a host page's key names, among those a window shows: the one on screen, or a window's own Hermes
 * (a dashboard window's, a chat window's), through its kept connection (issue 1823).
 */
function hostPageDashboard(key: string): ShownDashboard | null {
  const url = hostPageHost(key, shownHost, new Set([...dashboardBrowsers.keys(), ...windowHosts.values()]))
  if (!url) return null
  const through = url === shownHost ? connection : keptHosts.connection(url)
  return through ? { url, pageRequest: (path, method, headers, body, signal) => through.pageRequest(path, method, headers, body, signal) } : null
}

/** The connection a window's calls go through: a kept host's for a chat window on it, else the one on screen. */
function connectionOf(contentsId: number): Connection | null {
  const far = farHost(contentsId)
  if (far) return keptHosts.connection(far)
  // A docked chat that names no dashboard reads through nothing; one whose dashboard came on screen, through it.
  if (dockedChats.has(contentsId) && dockedHost(contentsId) !== shownHost) return null
  return connection
}

/**
 * The kept hosts a window lists beside the one it shows: the combined group's (Combine Dashboards) for every window but
 * a dashboard window, which shows its own Hermes alone. A host kept only for its dashboard window is in no one's list.
 */
function keptShownTo(contentsId: number, hosts: KeptHost[]): KeptHost[] {
  if (dashboardPages.has(contentsId)) return []
  const combined = new Set((hostStore.list?.() ?? []).filter(h => h.combined).map(h => h.url))
  return hosts.filter(h => combined.has(h.url))
}

/**
 * Open in New Window on a saved Hermes (Eric, 2026-12-06): the whole app on it in a window of its own, kept connected
 * beside the one on screen while that window is open. The one on screen brings the main window forward, and one with
 * a window brings that one; false for a Hermes that isn't saved, or once the kept cap is full.
 */
function openDashboardWindow(url: string, reopen?: WindowPlace): boolean {
  const where = dashboardWindowFor(url, { shown: shownHost, open: [...dashboardBrowsers.keys()], saved: savedUrls() })
  if (where === 'main') {
    showWindow()
    return true
  }
  const had = dashboardBrowsers.get(url)
  if (where === 'existing' && had && !had.isDestroyed()) {
    if (had.isMinimized()) had.restore()
    had.show()
    had.focus()
    return true
  }
  // One whose window is already gone (closing) opens a new one.
  if (where === 'existing') dashboardBrowsers.delete(url)
  else if (where !== 'new') return false
  if (!shownHost) return false
  // Dashboard windows come before the combined group in what's kept, so only their own count is capped.
  if (dashboardBrowsers.size >= MAX_KEPT) return false
  const label = (hostStore.list?.() ?? []).find(h => h.url === url)?.name
  const window = createDashboardWindow(url, label, reopen)
  const id = window.webContents.id
  window.on('closed', () => {
    if (dashboardBrowsers.get(url) === window) dashboardBrowsers.delete(url)
    dashboardPages.delete(id)
    dashboardCounts.delete(id)
    showWindowsWaiting()
    // Quick Ask on this Hermes goes back to the main window's.
    const asking = quickAsk.contents()
    if (asking && windowHosts.get(asking.id) === url) aimQuickAsk(asking, null)
    keptHosts.sync(connection.current())
    rememberChatWindowsSoon()
  })
  dashboardBrowsers.set(url, window)
  dashboardPages.add(id)
  windowHosts.set(id, url)
  noteFront(window)
  watchDockedChats(window)
  keptHosts.sync(connection.current())
  rememberChatWindowsSoon()
  return true
}

/** The saved Hermes' addresses. */
function savedUrls(): string[] {
  return (hostStore.list?.() ?? []).map(h => h.url)
}

/**
 * The tray's count and the app badge sum every window's (stage 2b): the main window's, and each dashboard window's
 * own but for a Hermes the main window already counts. The main window adds the badge's share, as it draws the number.
 */
function showWindowsWaiting(): void {
  // The main window's Needs you counts a combined Hermes only while its kept connection is live.
  const live = new Set(keptHosts.list().filter(h => keptWaitsCounted(h.state)).map(h => h.url))
  const combined = (hostStore.list?.() ?? []).filter(h => h.combined && live.has(h.url)).map(h => h.url)
  const counts = [...dashboardCounts].flatMap(([id, count]) => {
    const host = windowHosts.get(id)
    return host ? [{ host, ...count }] : []
  })
  const extra = windowsWaiting(counts, combined)
  tray.setWaiting(mainWaiting + extra.waiting)
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.windowsBadge, extra.badge)
}

/**
 * The main window switches to a Hermes (its menu, Settings, a phone's pairing): one with a window of its own comes
 * forward there instead, so a Hermes is never in two windows.
 */
function switchMainWindow(url: string): boolean {
  if (dashboardBrowsers.has(url)) {
    openDashboardWindow(url)
    return false
  }
  return connection.switchHost(url, taken => keptHosts.take(taken))
}

/** Whether the Hermes on screen was open since it came on screen, and since when it's been down (downHostMove.ts). */
let shownOpenedThisVisit = false
let shownDownSince: number | null = null
let downHostTimer: ReturnType<typeof setTimeout> | null = null
function noteShownPhase(switched: boolean, phase: string): void {
  if (switched) {
    shownOpenedThisVisit = false
    shownDownSince = null
  }
  if (phase === 'open') {
    shownOpenedThisVisit = true
    shownDownSince = null
  } else if (phase === 'reconnecting') shownDownSince ??= Date.now()
}

/**
 * A combined Hermes on screen that's down opens one of the group that's open in its place, so one down never locks the
 * group out; the one left is kept beside it, down and tried again (hermes-conduit issue 3898).
 */
function moveOffDownHost(): void {
  if (downHostTimer) clearTimeout(downHostTimer)
  downHostTimer = null
  const next = hostToOpenInstead({
    shown: shownHost,
    phase: connection.current().phase,
    openedThisVisit: shownOpenedThisVisit,
    downSince: shownDownSince,
    now: Date.now(),
    combined: (hostStore.list?.() ?? []).filter(h => h.combined).map(h => h.url),
    windowed: [...dashboardBrowsers.keys()],
    keptOpen: url => keptHosts.connection(url)?.current().phase === 'open'
  })
  if (!next) return
  if ('waitMs' in next) {
    downHostTimer = setTimeout(moveOffDownHost, next.waitMs)
    return
  }
  console.info('[conduit] the Hermes on screen is down: opening one of the group that is open in its place')
  switchMainWindow(next.open)
}

/** The dashboard windows whose Hermes is no longer kept (the one on screen signed out or locked, or it was removed) close. */
function closeStrandedDashboardWindows(): void {
  const kept = shownHost ? keptHosts.wanted(shownHost) : []
  for (const [url, window] of dashboardBrowsers) if (!kept.includes(url) && !window.isDestroyed()) window.close()
}

/** The shared browser beside the chat: its pages, its windows' calls and the bot's side (sharedBrowserApp.ts). */
const sharedBrowser = installSharedBrowser({
  // The shared browser's guard asks through the dashboard's own connection, so its card is one of that chat's approvals.
  ask: (host, sessionId, params) => (host === shownHost ? connection : keptHosts.connection(host))?.ask(sessionId, params) ?? null,
  // A saved sign-in the user fills is asked of the Hermes that keeps it.
  rpc: (host, method, params) => {
    const to = host === shownHost ? connection : keptHosts.connection(host)
    return to ? to.rpc(method, params) : Promise.reject(new Error('not connected'))
  },
  // The bot's files for an upload into a page, from the Hermes that has them.
  download: (host, path, signal) => {
    const to = host === shownHost ? connection : keptHosts.connection(host)
    return to ? to.download(path, signal) : Promise.reject(new Error('that dashboard isn’t connected here'))
  },
  // A chat in a window of its own is let go as it closes; in the main window or a dashboard's own, another chat takes its place.
  runsShell: window => window === mainWindow || dashboardPages.has(window.webContents.id),
  openChat: chat => openChatIn(chat),
  closed: (host, closed) => {
    const to = host === shownHost ? connection : keptHosts.connection(host)
    void to?.http('POST', BROWSER_CLOSED_PATH, closedBody(closed), 5_000).catch(() => undefined)
  }
})

// A web link clicked beside a chat opens in that chat's browser where Settings > Browser & this computer says so, and its right-click offers it either way.
openLinksInConduit((contents, url) => linksOpenIn() === 'conduit' && sharedBrowser.openLink(contents.id, url))
editMenuOpensLinks(contents => (sharedBrowser.chatBrowser(contents.id) ? url => void (sharedBrowser.openLink(contents.id, url) || shell.openExternal(url)) : null))

const hostStore = createFileStore()
/** Hermes Cloud: the Nous portal sign-in and the agents it hosts (hermesCloud.ts). */
const hermesCloud = new HermesCloud({
  fetch: globalThis.fetch.bind(globalThis),
  storage: createCloudFileStorage(),
  openExternal: url => shell.openExternal(url)
})
const cloudGrant = (agent: string, url: string) => hermesCloud.agentGrant(agent, url)

/** A Hermes Cloud answer for the window: what failed in words, with whether the sign-in is still there. */
async function cloudResult(read: () => Promise<CloudStatus>): Promise<CloudResult> {
  try {
    return { ok: true, ...(await read()) }
  } catch (error) {
    return { ok: false, error: (error as Error).message, signedIn: hermesCloud.signedIn }
  }
}
// Browsers' WebSocket can't set headers; `ws` can, and has the same shape.
// `tls` presents the host's client certificate, when it has one (clientCertificates.ts).
const createSocket = (url: string, headers: Record<string, string>, tls: SecureContextOptions = {}) => new WebSocket(url, { headers, ...tls }) as unknown as WebSocketLike

/** Combine Dashboards: the group's other hosts, connected beside the one on screen. */
const keptHosts: KeptHosts = new KeptHosts({
  fetch: globalThis.fetch.bind(globalThis),
  store: hostStore,
  cloudGrant,
  createSocket,
  appVersion: app.getVersion(),
  windowed: () => [...dashboardBrowsers.keys()],
  onChange: hosts => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC.keptHostsChanged, keptShownTo(window.webContents.id, hosts))
    }
    closeStrandedChatWindows()
    // A combined Hermes' waits move between the main window's count and its own window's as its connection comes and goes.
    // Until the main window has read its own again, the sum can be off by that Hermes' waits for a moment.
    showWindowsWaiting()
  },
  onHermesName: (url, name) => noteHermesName(url, name),
  onStatus: (url, status) => {
    sharedBrowser.connected(url, status.phase === 'open')
    sendToFarWindows(url, IPC.statusChanged, status)
    // One of the group came up while the one on screen is down: it may open in its place (issue 3898).
    if (status.phase === 'open') moveOffDownHost()
  },
  onEvent: (url, event) => {
    sharedBrowser.event(url, event)
    // Its chats on the main window's Chats list are read again now, not on the minute's poll, as on the phone.
    if (event.type === 'sessions.changed' && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC.keptChatsChanged, url)
    sendToFarWindows(url, IPC.event, event, event.session_id)
    studioGatewayEvent(url, event)
  },
  onRequests: (url, requests) => sendToFarWindows(url, IPC.requestsChanged, requests),
  windowRequest: (url, method, params, id) => sharedBrowser.request(url, method, params, id),
  userDevice: thisComputerDeclaration,
  deviceRequest: answerDeviceRequest,
  deviceCancel: (url, id) => deviceAuthority()?.cancelRequest(url, id),
  deviceClosed: url => deviceAuthority()?.closeAsksOf(url),
  // Its bots' screens close and hand back their holds through its connection, before that closes (desktop#351).
  beforeStop: (url: string): Promise<void> => {
    // One kept no longer says nothing more: a browser task going on there is let go in time.
    if (url !== shownHost) sharedBrowser.connected(url, false)
    return screenWindows.closeWhere(key => parseScreenKey(key).host === url)
  }
})

const connection = new Connection({
  fetch: globalThis.fetch.bind(globalThis),
  store: hostStore,
  openExternal: url => shell.openExternal(url),
  cloudGrant,
  browserSignIn: (url, headers, signal, signedIn) => openSignInWindow({ url, headers, signal, signedIn, parent: mainWindow }),
  forgetBrowser: forgetSignInSession,
  // A dashboard removed from this computer takes its bots' browsers with it: signed out, storage emptied (desktop#1202).
  forgetBrowsers: url => sharedBrowser.browser.forgetHost(url).catch(() => undefined),
  createSocket,
  appVersion: app.getVersion(),
  onStatus: status => {
    const before = shownHost
    shownHost = status.phase === 'signed-out' || status.phase === 'locked' ? null : (status.url ?? null)
    noteShownPhase(shownHost !== before, status.phase)
    if (shownHost !== before) petWindows.showHost(shownHost)
    // The one left has a kept connection of its own from here, or none.
    if (before && shownHost !== before) sharedBrowser.connected(before, false)
    if (shownHost) sharedBrowser.connected(shownHost, status.phase === 'open')
    sendStatus(status)
    keptHosts.sync(status)
    moveOffDownHost()
    closeStrandedDashboardWindows()
    reopenWaitingDashboardWindows()
    reopenWaitingChatWindows()
    if (shownHost !== before) {
      // A switch keeps the chat and screen windows on the combined dashboards (the one left becomes a kept one); any other closes them.
      closeStrandedChatWindows()
      eventRouter.clear([...windowHosts.keys()])
      // The one left is dialed again beside the new one: its windows wait for it, and its kept connection tells them once it's open.
      if (before) sendToFarWindows(before, IPC.statusChanged, { phase: 'connecting', url: before } satisfies ConnectionStatus)
    }
  },
  onEvent: (event: GatewayEventMessage) => {
    if (shownHost) sharedBrowser.event(shownHost, event)
    sendGatewayEvent(IPC.event, event, event.session_id)
    if (shownHost) studioGatewayEvent(shownHost, event)
  },
  onRequests: requests => sendGatewayEvent(IPC.requestsChanged, requests),
  windowRequest: (method, params, id) => (shownHost ? sharedBrowser.request(shownHost, method, params, id) : null),
  userDevice: thisComputerDeclaration,
  deviceRequest: answerDeviceRequest,
  deviceCancel: (url, id) => deviceAuthority()?.cancelRequest(url, id),
  deviceClosed: url => deviceAuthority()?.closeAsksOf(url),
  onHermesName: (url, name) => noteHermesName(url, name)
})

/** A host's plugin named its Hermes: the window hears the new names when that changed one. */
function noteHermesName(url: string, name: string): void {
  if (hostStore.setHermesName?.(url, name)) connection.hostsChanged()
}

/** This computer as a guest of other people's Hermes: one reader per owner, keys kept here (guestService.ts). */
const guests = new GuestService({
  store: new GuestAccessStore(fileGuestVault),
  mailboxFor: url => new GuestMailbox(url),
  deviceName: () => hostname(),
  onTurn: event => send(IPC.guestTurn, event),
  // One that calls never rings over a call: it's an ordinary reminder then.
  onReminder: (owner, reminder, ring) => send(IPC.guestReminder, { owner, reminder, ...(ring !== null && !callOn() ? { ring } : {}) }),
  onRingOver: (owner, id, outcome) => send(IPC.guestRingOver, { owner, id, outcome }),
  onRevoked: () => sendToMain(IPC.guestRevoked, undefined),
  onOwners: () => send(IPC.guestOwnersChanged, null),
  onLiveOver: over => send(IPC.guestLiveOver, over),
  onSendProgress: (owner, progress) => send(IPC.guestSendProgress, { owner, ...progress }),
  onStaged: owner => send(IPC.guestStagedChanged, owner),
  uploadsRoot: join(app.getPath('userData'), 'guest-uploads'),
  filesRoot: join(app.getPath('userData'), 'guest-files'),
  fileUrl: (path, name) => viewGuestFile(path, name),
})

const pairing = new Pairing({
  fetch: globalThis.fetch.bind(globalThis),
  mailbox: process.env.CONDUIT_PAIR_MAILBOX || undefined,
  // Its words and hosts are for the window that pairs, the main one.
  onEvent: event => sendToMain(IPC.pairEvent, event),
  signIn: request => connection.signIn(request),
  switchHost: url => switchMainWindow(url),
  nameHost: (url, name) => {
    if (hostStore.get?.(url)?.name) return
    hostStore.rename?.(url, name)
    connection.hostsChanged()
  }
})

const phoneSignIn = new PhoneSignIn({
  fetch: globalThis.fetch.bind(globalThis),
  mailbox: process.env.CONDUIT_PAIR_MAILBOX || undefined,
  onEvent: event => sendToMain(IPC.phoneSignInEvent, event),
  hosts: () => connection.hosts().flatMap(h => hostStore.get?.(h.url) ?? [])
})

let unlocking: Promise<boolean> | null = null

/** Touch ID or Windows Hello, then the saved hosts open; one prompt at a time. */
function unlock(): Promise<boolean> {
  if (!connection.isLocked) return Promise.resolve(true)
  unlocking ??= promptUnlock(t('open your Hermes sign-ins'))
    .then(async given => {
      if (given) await connection.unlocked({ askWhich: askHostAtLaunch() })
      return given
    })
    .finally(() => (unlocking = null))
  return unlocking
}

/** At launch: the host open last time, after the lock when it's on and the computer still offers it. */
async function openSavedHosts(): Promise<void> {
  if (lockOnLaunch() && connection.hosts().length && (await lockKind())) {
    connection.lock()
    void unlock()
    return
  }
  await connection.restore({ askWhich: askHostAtLaunch() })
}

/** This launch came from the sign-in: its first window stays hidden. */
let startInTray: boolean | null = null

function createWindow(): void {
  if (startInTray === null) startInTray = launchedAtLogin()
  // Where it was last time (Eric, 2026-11-27), on a screen that's still there.
  const place = openingPlace('main', { width: 1280, height: 820 }, { width: 760, height: 520 })
  maximizeOnShow = place.maximized
  const window = new BrowserWindow({
    ...place.bounds,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: 'CollaborativeIA',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f5f5f7',
    // Our own title bar: traffic lights stay on the Mac, Windows gets drawn caption buttons.
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    // Centred in the rail island's 72 px and level with the chat header's pills, which sit centred at y = 30 (desktop issue 1155).
    trafficLightPosition: isMac ? { x: 20, y: 24 } : undefined,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Only for a docked chat or Pulse feed: watchDockedChats lets no other frame in.
      webviewTag: true
    }
  })
  mainWindow = window
  noteFront(window)
  keepWindowPlace(window, 'main', place)
  watchWindowFreezes(window)
  watchDockedChats(window)
  // The sign-in's start stays in the tray (issue 442): the window is made, and shows when asked for.
  window.once('show', () => {
    mainWindowShown = true
    // The dashboard and chat windows open at the last quit come back once the main window shows (issue 931).
    reopenWaitingDashboardWindows()
    reopenWaitingChatWindows()
  })
  // Windows shutting down closes every window with no Quit first: the chat windows are kept before they close,
  // and the storage copy is flushed while the process can still write it.
  window.on('session-end', () => {
    flushStorageBackup(true)
    flushComposerDrafts(true)
    keepChatWindowsAtSessionEnd()
  })
  window.on('ready-to-show', () => {
    if (!startInTray) reveal(window)
    startInTray = false
    // The app icon's number on Windows rides on the taskbar button, which a new window starts without.
    applyOverlay(window)
    // Hide from the Dock takes over once the window has shown, or stayed in the tray, so a launch doesn't flicker the icon.
    dockPresence?.setEnabled(hideDockWhenClosed())
  })
  window.on('close', event => {
    if (quitting) return
    event.preventDefault()
    window.hide()
  })
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null
  })
  // Links open in the browser, never inside the app.
  confineNavigation(window.webContents)

  if (process.env.ELECTRON_RENDERER_URL) {
    void window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/** A popped-out pet as the main window's page sent it, checked. */
function isPetOut(value: unknown): value is PetOut {
  const pet = value as Partial<PetOut> | null
  return !!pet && typeof pet === 'object' && typeof pet.profile === 'string' && !!pet.profile && typeof pet.botTitle === 'string' &&
    typeof pet.host === 'string' && typeof pet.needs === 'number' && typeof pet.roams === 'boolean' && !!pet.activity && typeof pet.activity === 'object' && (pet.at === undefined || !!pointOf(pet.at))
}

function pointOf(value: unknown): { x: number; y: number } | null {
  const point = value as { x?: unknown; y?: unknown } | null
  return point && typeof point.x === 'number' && typeof point.y === 'number' && Number.isFinite(point.x) && Number.isFinite(point.y)
    ? { x: point.x, y: point.y }
    : null
}

function sizeOf(value: unknown): { width: number; height: number } | null {
  const size = value as { width?: unknown; height?: unknown } | null
  return size && typeof size.width === 'number' && typeof size.height === 'number' && Number.isFinite(size.width) && Number.isFinite(size.height)
    ? { width: size.width, height: size.height }
    : null
}

/** What a host file's save says when it fails: the file gone from Hermes, or try again. */
function saveFailure(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code
  return code === 404 || code === 410 ? t('This file is no longer on your Hermes host.') : t("Couldn't save the file. Try again.")
}

function registerIpc(): void {
  // Elsewhere Electron's default menu would take Ctrl+0 and Ctrl+Plus for zoom: the window reads them for the chat's text size.
  Menu.setApplicationMenu(process.platform === 'darwin' ? macMenu() : null)
  ipcMain.on(IPC.openStudio, (_event, productionId: unknown) => openStudio(typeof productionId === 'string' ? productionId : undefined))
  // The Studio tab beside a bot's chat (main window only): the production that bot works on, and a note on its Cut.
  ipcMain.handle(IPC.studioBeside, (_event, host: unknown, profile: unknown) => (studioOn() && typeof host === 'string' && typeof profile === 'string' ? studioBeside(host, profile) : null))
  ipcMain.handle(IPC.studioBesideNote, (_event, id: unknown, note: unknown) =>
    typeof id === 'string' && note && typeof note === 'object' ? studioBesideNote(id, note as { frame: number; text: string; host: string; profile: string }) : { ok: false, why: 'bad note' }
  )
  onStudioBesideChanged(id => {
    // every window running the Shell has the side panel (the main window and the dashboard windows)
    send(IPC.studioBesideChanged, id)
  })
  onStudioAsksSettings(() => {
    showWindow()
    sendCommand('studio-settings')
  })
  ipcMain.handle(IPC.studioOn, () => studioOn())
  ipcMain.handle(IPC.studioEncoder, () => studioEncoding())
  ipcMain.handle(IPC.setStudioEncoder, (_event, preference: unknown) => setStudioEncoder(preference))
  ipcMain.handle(IPC.workbenchOn, () => workbenchOn())
  ipcMain.handle(IPC.setWorkbenchOn, (event, on: unknown) => {
    const was = workbenchOn()
    const now = typeof on === 'boolean' && chooseWorkbench(on) ? on : was
    // Every window's rail and Workbench follow, not only the one whose Settings changed it.
    if (now !== was) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed() && window.webContents !== event.sender) window.webContents.send(IPC.workbenchChanged, now)
      }
    }
    return now
  })
  ipcMain.handle(IPC.setStudioOn, async (_event, on: unknown) => {
    if (typeof on !== 'boolean' || !chooseStudio(on)) return studioOn()
    if (on) await startStudio().catch(e => console.error('CollaborativeIA Studio did not start:', e))
    else await stopStudio()
    return on
  })
  ipcMain.on(IPC.setRailSections, (_event, value: unknown) => {
    if (!Array.isArray(value)) return
    const valid = value.filter((s): s is RailSection => typeof s === 'string' && (DEFAULT_RAIL_SECTIONS as readonly string[]).includes(s))
    const next: RailSection[] = [...new Set<RailSection>(valid.includes('chats') ? valid : [...valid, 'chats'])].slice(0, DEFAULT_RAIL_SECTIONS.length)
    if (next.length === currentRailSections.length && next.every((s, i) => s === currentRailSections[i])) return
    currentRailSections = next
    // Not while Settings listens for Quick Ask's keys: the menu stays aside, and comes back in this order when that ends.
    if (rebuildMenu(isMac, recordingIn !== null)) Menu.setApplicationMenu(macMenu())
  })
  ipcMain.handle(IPC.requests, event => connectionOf(event.sender.id)?.requests() ?? [])
  // The tray's count and the app's number sum every window's: a dashboard window's join the main window's (showWindowsWaiting).
  ipcMain.on(IPC.setWaiting, (event, count: number) => {
    const clean = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
    const id = event.sender.id
    if (dashboardPages.has(id)) dashboardCounts.set(id, { waiting: clean, badge: dashboardCounts.get(id)?.badge ?? 0 })
    else mainWaiting = clean
    showWindowsWaiting()
  })
  ipcMain.on(IPC.notified, event => attention.ask(notifyingWindow(event.sender)))
  app.on('browser-window-focus', () => attention.clear())
  ipcMain.on(IPC.setBadge, (event, count: unknown, image: unknown) => {
    const id = event.sender.id
    if (!dashboardPages.has(id)) {
      setAppBadge(cleanCount(count), cleanImage(image), mainWindow)
      return
    }
    dashboardCounts.set(id, { waiting: dashboardCounts.get(id)?.waiting ?? 0, badge: cleanCount(count) })
    showWindowsWaiting()
  })
  // A call running in the main window's page or a dashboard window's: the Live Call shortcuts go there (sendToFront).
  ipcMain.on(IPC.pageCalling, (event, calling: unknown) => {
    const id = event.sender.id
    if (calling !== true) {
      callingPages.delete(id)
      return
    }
    if (callingPages.has(id)) return
    callingPages.add(id)
    // The call has the microphone now.
    voiceControl.cancel()
    event.sender.once('destroyed', () => callingPages.delete(id))
  })
  ipcMain.on(IPC.guestCalling, (event, calling: unknown) => guestCalls.note(event.sender, calling === true))
  // New Window and Settings from a dashboard window are the main window's: it comes forward and does them there.
  ipcMain.on(IPC.toMainWindow, (_event, action: unknown) => {
    if (action !== 'new-window' && action !== 'settings') return
    showWindow()
    sendCommand(action)
  })
  // A dashboard window shows itself (its Live Call in This Chat); any other page, the main window.
  ipcMain.on(IPC.windowShow, event => {
    const own = dashboardPages.has(event.sender.id) ? BrowserWindow.fromWebContents(event.sender) : null
    if (!own || own.isDestroyed()) {
      showWindow()
      return
    }
    if (own.isMinimized()) own.restore()
    own.show()
    own.focus()
  })
  // A ringing call's system notification (issue 1391): its buttons answer the page that showed it.
  ipcMain.on(IPC.callNoticeShow, (event, raw: unknown) => {
    const notice = callNoticeFrom(raw)
    const sender = event.sender
    if (!notice) return
    const made = callNotices.show(
      notice,
      action => {
        if (!sender.isDestroyed()) sender.send(IPC.callNoticeAction, action)
      },
      sender.id
    )
    // A ring's notification asks for attention like any other: once, by the ask that showed it.
    if (made) attention.ask(notifyingWindow(sender))
    // A window closed or reloaded while its call rings runs no cleanup: its notifications go with the page, never
    // left with dead buttons (a reloaded page whose call still rings asks again). Only the page whose ask made
    // them: another window ringing the same call leaves them alone. Watched once per page, so listeners don't stack up.
    if (!made || callNoticePages.has(sender.id)) return
    const owner = sender.id
    callNoticePages.add(owner)
    sender.on('did-start-navigation', navigation => {
      if (replacesPage(navigation)) callNotices.closeOwned(owner)
    })
    sender.once('destroyed', () => {
      callNoticePages.delete(owner)
      callNotices.closeOwned(owner)
    })
  })
  ipcMain.on(IPC.callNoticeClose, (event, id: unknown) => {
    if (typeof id === 'string') callNotices.close(id, event.sender.id)
  })
  ipcMain.on(IPC.noticeShow, (event, raw: unknown) => {
    const notice = pageNoticeFrom(raw)
    const sender = event.sender
    if (!notice) return
    const owner = sender.id
    const made = pageNotices.show(notice, owner, told => {
      if (!sender.isDestroyed()) sender.send(IPC.noticeEvent, told)
    })
    if (!made || noticePages.has(owner)) return
    noticePages.add(owner)
    sender.on('did-start-navigation', navigation => {
      if (replacesPage(navigation)) pageNotices.leave(owner)
    })
    sender.once('destroyed', () => {
      noticePages.delete(owner)
      pageNotices.leave(owner)
    })
  })
  ipcMain.on(IPC.noticeClose, (event, id: unknown) => {
    if (typeof id === 'string') pageNotices.close(id, event.sender.id)
  })
  ipcMain.on(IPC.language, event => {
    const choice = languageChoice()
    event.returnValue = { choice, resolved: resolvedLanguage(choice) }
  })
  ipcMain.on(IPC.setLanguage, (_event, choice: LanguageChoice) => {
    chooseLanguage(choice)
    // Not while Settings listens for Quick Ask's keys: the reload below ends the pick, which puts the menu back in the new language.
    if (rebuildMenu(isMac, recordingIn !== null)) Menu.setApplicationMenu(macMenu())
    tray.refresh()
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.reload()
    }
  })
  ipcMain.on(IPC.storageBackup, event => {
    event.returnValue = storageBackup()
  })
  ipcMain.on(IPC.saveStorage, (_event, backup: unknown) => saveStorageBackup(backup))
  ipcMain.on(IPC.composerDrafts, event => {
    try {
      event.returnValue = composerDraftsForWindow()
    } catch {
      event.returnValue = []
    }
  })
  ipcMain.on(IPC.changeComposerDrafts, (event, changes: unknown) => {
    // The ids whose bytes couldn't be kept go back, so the window sends them again with its next change (desktop#1588).
    const applied: DraftChange[] = []
    const corrections: DraftChange[] = []
    try {
      event.returnValue = changeComposerDrafts(cleanChanges(changes), applied, corrections)
    } catch {
      event.returnValue = []
      return
    }
    // Every other window keeps the same list, so a pop-out composer's draft isn't stale or lost to a later write.
    if (applied.length) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.isDestroyed() || window.webContents.id === event.sender.id) continue
        window.webContents.send(IPC.composerDraftsChanged, applied)
      }
    }
    // A stale write is refused and the writing window is told what newer words are kept.
    if (corrections.length && !event.sender.isDestroyed()) {
      event.sender.send(IPC.composerDraftsChanged, corrections)
    }
  })
  // One Restart Gateway question at a time per host, whichever window asks it (desktop#1588); a window that goes
  // lets go of the questions it was showing.
  const watchingRestartAsks = new Set<number>()
  ipcMain.on(IPC.restartAsk, (event, host: unknown) => {
    const id = event.sender.id
    if (!watchingRestartAsks.has(id)) {
      watchingRestartAsks.add(id)
      event.sender.once('destroyed', () => {
        watchingRestartAsks.delete(id)
        releaseRestartAsks(id)
      })
      // A navigation that replaces the page (a reload, another page of the app) takes the question with it, since its
      // dialog dies with the page: the reloaded page names the host again and asks anew, instead of waiting out the
      // claim's expiry. A hash or history change within the page leaves the dialog up, so the claim stays.
      event.sender.on('did-start-navigation', details => releaseRestartAsksOnNavigation(id, details))
    }
    event.returnValue = typeof host === 'string' && claimRestartAsk(id, host)
  })
  ipcMain.on(IPC.releaseRestartAsk, (event, host: unknown) => {
    // Holder-aware: a late answer from a window whose claim expired doesn't take the newer window's question away.
    if (typeof host === 'string') releaseRestartAsk(event.sender.id, host)
  })
  ipcMain.on(IPC.theme, event => {
    event.returnValue = themeChoice()
  })
  ipcMain.on(IPC.appIcon, event => {
    event.returnValue = appIconChoice()
  })
  ipcMain.on(IPC.setAppIcon, (event, choice: AppIconChoice) => {
    const valid = chooseAppIcon(choice)
    applyAppIcon(valid)
    tray.setAppIcon(valid)
    // Every window's title bar follows, not only the one that changed it.
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && window.webContents !== event.sender) window.webContents.send(IPC.setAppIcon, valid)
    }
  })
  ipcMain.on(IPC.setTheme, (_event, choice: ThemeChoice) => {
    chooseTheme(choice)
    for (const window of BrowserWindow.getAllWindows()) {
      // Voice Control's strip keeps its see-through one, where it has one.
      if (!window.isDestroyed() && (process.platform === 'linux' || !voiceControl.owns(window))) window.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f5f5f7')
    }
  })
  ipcMain.handle(IPC.appLock, async () => ({ kind: await lockKind(), on: lockOnLaunch() }))
  const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [])
  isWakeListener = registerWake().isListener
  ipcMain.handle(IPC.deviceReports, () => deviceReports())
  ipcMain.handle(IPC.updateState, () => updateState())
  ipcMain.handle(IPC.loginItem, () => loginItemState())
  initPcControl({
    notify: state => mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.send(IPC.pcControlChanged, state),
    stopped: () => {
      mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.send(IPC.pcControlStopped)
    },
    // One bar, one Stop: it also ends what the bots that used the screen run here through Run on this computer.
    screenStopped: controlBots => stopThisComputerScreen(controlBots)
  })
  // Only the main window runs the poll loop and Settings. A docked chat shows another
  // dashboard's pages, so it must never hand over an action or change the setting.
  const fromMain = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) => !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
  const refused = { ok: false, code: 'refused', message: 'Only CollaborativeIA’s main window can do that.' }
  ipcMain.handle(IPC.pcControlState, event => (fromMain(event) ? pcControlState() : null))
  ipcMain.handle(IPC.pcControlSet, (event, change: unknown) => (fromMain(event) ? setPcControl(change && typeof change === 'object' ? change : {}) : null))
  ipcMain.handle(IPC.pcControlInstall, event => (fromMain(event) ? installPcDriver() : null))
  ipcMain.handle(IPC.pcControlDelete, event => (fromMain(event) ? deletePcDriver() : null))
  ipcMain.handle(IPC.pcControlRun, (event, request: PcRequest) => (fromMain(event) ? runPcRequest(request) : refused))
  ipcMain.handle(IPC.pcControlTalk, (event, request: unknown) =>
    fromMain(event) && mainWindow ? runTalkClick(request && typeof request === 'object' ? (request as Record<string, unknown>) : {}, mainWindow) : refused
  )
  ipcMain.handle(IPC.pcControlAsk, (event, request: PcRequest) => (fromMain(event) ? askPc(request) : 'denied'))
  ipcMain.on(IPC.pcControlCloseAsk, (event, session: unknown) => {
    if (fromMain(event) && typeof session === 'string') closePcAsk(session)
  })
  ipcMain.on(IPC.pcControlStoppedElsewhere, event => {
    if (fromMain(event)) stopControl(false)
  })
  // Stop stays open to every window: stopping is always safe.
  ipcMain.on(IPC.pcControlStop, () => stopControl())
  onScreenCapture(aside => voiceControl.stepAside(aside))
  resumePcDriverInstall()
  initThisComputer({
    host: () => realDescriptorHost(app.getVersion(), driverPath()),
    screen: showScreenBar,
    screenEnded: endScreenBar,
    run: runDeviceExec,
    notify: state => mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents.send(IPC.thisComputerChanged, state),
    redeclare: () => {
      connection.redeclareDevice()
      keptHosts.redeclareDevice()
    },
    // The ask on the phone too, through the dashboard that asked: the one showing or a kept one (Eric 2026-12-24).
    phone: pluginPhoneAsks(
      (host, method, path, body) => (host === shownHost ? connection.http(method, path, body, 10_000) : keptHosts.http(host, path, method, body, 10_000)),
      () => {
        const pc = pcControlState()
        return { id: pc.id, name: pc.shownName }
      }
    )
  })
  ipcMain.handle(IPC.thisComputerState, event => (fromMain(event) ? thisComputerState() : null))
  ipcMain.handle(IPC.thisComputerSet, (event, change: unknown) => (fromMain(event) ? setThisComputer(change && typeof change === 'object' ? change : {}) : null))
  // Stop stays open to every window: stopping is always safe.
  ipcMain.on(IPC.thisComputerStop, () => stopThisComputer())
  ipcMain.handle(IPC.setLoginItem, (_event, on: unknown) => setLoginItem(on === true))
  ipcMain.on(IPC.openStartupSettings, () => openStartupSettings())
  ipcMain.handle(IPC.checkForUpdates, () => checkForUpdates())
  ipcMain.handle(IPC.downloadUpdate, () => downloadUpdate())
  ipcMain.on(IPC.installUpdate, () => restartToUpdate())
  ipcMain.handle(IPC.setAutoUpdate, (_event, on: unknown) => setAutoUpdate(on !== false))
  ipcMain.handle(IPC.sendDeviceReports, (_event, value: unknown) => sendDeviceReports(ids(value)))
  ipcMain.handle(IPC.declineDeviceReports, (_event, value: unknown) => declineDeviceReports(ids(value)))
  ipcMain.handle(IPC.setAppLock, async (_event, on: unknown) => {
    if (typeof on !== 'boolean' || !(await lockKind())) return false
    if (!(await promptUnlock(on ? t('turn on the lock for your Hermes sign-ins') : t('turn off the lock for your Hermes sign-ins')))) return false
    return chooseLock(on)
  })
  ipcMain.handle(IPC.unlock, () => unlock())
  ipcMain.handle(IPC.askHost, () => askHostAtLaunch())
  ipcMain.handle(IPC.setAskHost, (_event, on: unknown) => typeof on === 'boolean' && chooseAskHost(on))
  ipcMain.handle(IPC.hideDock, () => (dockPresence ? hideDockWhenClosed() : null))
  ipcMain.handle(IPC.setHideDock, (_event, on: unknown) => {
    if (!dockPresence) return null
    if (typeof on !== 'boolean') return hideDockWhenClosed()
    // As the other settings do, an unsaved choice still applies until Conduit quits.
    chooseHideDock(on)
    dockPresence.setEnabled(on)
    return on
  })
  ipcMain.handle(IPC.menuBarIcon, () => (isMac ? showsMenuBarIcon() : null))
  ipcMain.handle(IPC.setMenuBarIcon, (_event, on: unknown) => {
    if (!isMac) return null
    if (typeof on !== 'boolean') return showsMenuBarIcon()
    chooseMenuBarIcon(on)
    if (on) tray.create(appIconChoice())
    else tray.destroy()
    return on
  })
  ipcMain.handle(IPC.graphics, () => currentGraphics())
  ipcMain.handle(IPC.setGraphics, (_event, on: unknown) => (typeof on === 'boolean' ? setGraphics(on) : currentGraphics()))
  ipcMain.on(IPC.restartApp, () => restartApp())
  ipcMain.handle(IPC.interfaceSize, () => interfaceSize())
  ipcMain.handle(IPC.setInterfaceSize, (_event, value: unknown) => {
    if (typeof value !== 'number') return interfaceSize()
    const size = setInterfaceSize(value)
    // The windows that are as big as what they show take the new size too.
    quickAsk.resized()
    voiceControl.resized()
    petWindows.resized()
    send(IPC.interfaceSizeChanged, size)
    return size
  })
  ipcMain.on(IPC.openChat, (event, chat: OpenChatRequest) => {
    if (!chat || typeof chat !== 'object') return
    quickAsk.hide()
    openChatIn(chat, farHost(event.sender.id))
  })
  ipcMain.handle(IPC.openChatWindow, (_event, chat: unknown) => {
    const request = chat as ChatWindowRequest | null
    if (!request || typeof request.id !== 'string' || !request.id) return false
    // The dashboard on screen, or a combined one kept beside it; a dashboard window's own Hermes for one it opens.
    const host = typeof request.host === 'string' && request.host ? request.host : (farHost(_event.sender.id) ?? shownHost)
    if (!host || !chatWindowDashboards().includes(host)) return false
    // The Live call shortcut's window: a new chat that starts a call as it opens. Asked for again, the window
    // it already is comes forward and starts another call if it has none.
    const call = request.call === true && request.id === LIVE_CALL_WINDOW_ID
    // By the window, as its id becomes its chat's once the call's first request makes one.
    // One closing mid-call that's still the set's (its own close button) is kept after all; one a sign-out or a
    // switch dropped from the set finishes closing, and a new window opens.
    const kept = callBrowser && !callBrowser.isDestroyed() && (!callClosing?.closing || chatWindows.ids().includes(callWindowId))
    const had = call && kept ? callBrowser : undefined
    if (had) {
      keepClosingCallWindow(had)
      if (had.isMinimized()) had.restore()
      had.show()
      had.focus()
      had.webContents.send(IPC.menu, 'live-call')
      return true
    }
    const shown = chatWindows.show(openedChatWindow(request, host, call))
    const opened = shown && call ? chatBrowserById.get(LIVE_CALL_WINDOW_ID) : undefined
    if (opened) {
      callBrowser = opened
      callWindowId = LIVE_CALL_WINDOW_ID
      // Under whichever id its chat gave it by then.
      opened.once('closed', () => {
        // By the window: a newer call window may have the module's id by then.
        for (const [id, window] of chatBrowserById) if (window === opened) chatBrowserById.delete(id)
      })
      // Closed mid-call (its close button, a sign-out, a switch): the page ends the call first, so it saves the
      // call, files a Classic call's chat and lets go of its presence, as the call's End does; closing at once
      // would drop the page before any of that ran. Hidden meanwhile, it closes once the call has ended, or
      // after a few seconds.
      const closing = new CallWindowClose(() => {
        if (!opened.isDestroyed()) opened.destroy()
      })
      callClosing = closing
      opened.on('close', event => {
        if (quitting || opened.isDestroyed() || windowCallIn !== opened.webContents) return
        event.preventDefault()
        // Asked again while it closes (a sign-out after its own close button): one close is under way.
        if (!closing.start()) return
        opened.hide()
        afterWindowCall = () => closing.callEnded()
        opened.webContents.send(IPC.menu, 'end-call')
      })
    }
    return shown
  })
  ipcMain.handle(IPC.pageWatched, event => {
    const owner = BrowserWindow.fromWebContents(event.sender.hostWebContents ?? event.sender)
    return !!owner && !owner.isDestroyed() && owner.isVisible() && !owner.isMinimized() && owner.isFocused()
  })
  // Someone is using Conduit here (state/computerInUse): one of its windows in front, input in the last two minutes.
  ipcMain.handle(IPC.computerInUse, () => {
    const focused = BrowserWindow.getFocusedWindow()
    if (!focused || focused.isDestroyed() || !focused.isVisible() || focused.isMinimized()) return false
    try {
      return powerMonitor.getSystemIdleTime() < COMPUTER_IDLE_S
    } catch {
      return false
    }
  })
  // A chat window's pin (issue 608): kept in front of every other window, other apps' too, and remembered for its chat.
  const ownChatWindow = (sender: Electron.WebContents) => {
    const window = BrowserWindow.fromWebContents(sender)
    return window && !window.isDestroyed() && chatBrowserWindows.has(window) ? window : null
  }
  ipcMain.handle(IPC.chatWindowOnTop, event => ownChatWindow(event.sender)?.isAlwaysOnTop() ?? null)
  ipcMain.handle(IPC.setChatWindowOnTop, (event, on: unknown) => {
    const window = ownChatWindow(event.sender)
    if (!window || typeof on !== 'boolean') return null
    window.setAlwaysOnTop(on)
    // What the window took, not what was asked, so the remembered choice never disagrees with it.
    const now = window.isAlwaysOnTop()
    const key = chatOnTopKeys.get(window)
    if (key) keepOnTop(key, now)
    return now
  })
  ipcMain.on(IPC.closeChatWindows, (_event, ids: unknown) => chatWindows.close(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined))
  ipcMain.handle(IPC.chatWindows, () => chatWindows.ids())
  ipcMain.on(IPC.chatWindowNotReopened, (event, title: unknown, reason: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || !chatBrowserWindows.has(window)) return
    noteNotReopened(typeof title === 'string' ? title : '', typeof reason === 'string' ? reason : '')
  })
  // A chat in a window of its own found its chat gone (Hermes' `session not found`): the main window's Needs you drops
  // that chat's approval at once, as a docked chat's does (issue 1300).
  ipcMain.on(IPC.chatWindowGone, (event, id: unknown, dashboard: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window || window.isDestroyed() || !chatBrowserWindows.has(window)) return
    if (typeof id !== 'string' || !id || !mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send(IPC.chatGone, { id, ...(typeof dashboard === 'string' && dashboard ? { host: dashboard } : {}) })
  })
  ipcMain.handle(IPC.reopenChatWindows, () => reopenChatWindowsOn())
  ipcMain.handle(IPC.setReopenChatWindows, (_event, on: unknown) => {
    if (typeof on !== 'boolean' || !chooseReopenChatWindows(on)) return false
    // Off forgets the list; on starts it from the windows open now.
    if (!on) {
      reopenWaiting = []
      dashboardReopenWaiting = []
    }
    writeWindowsForNextLaunch()
    return true
  })
  ipcMain.handle(IPC.chatWindowOf, (_event, sessionId: unknown, show: unknown, storedIds: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId) return null
    const live = (window: BrowserWindow | undefined) => (window && !window.isDestroyed() ? window : undefined)
    const windows = BrowserWindow.getAllWindows()
      .filter(w => !w.isDestroyed() && w !== mainWindow && chatBrowserWindows.has(w))
      .map(w => ({ contentsId: w.webContents.id, window: w }))
    const found = chatWindowFor(
      sessionId,
      Array.isArray(storedIds) ? storedIds.filter((id): id is string => typeof id === 'string' && !!id) : [],
      eventRouter.openers(sessionId),
      windows,
      id => {
        const window = live(chatBrowserById.get(id))
        return window ? { contentsId: window.webContents.id, window } : undefined
      }
    )
    const window = found?.window.window
    if (!found || !window) return null
    const watching = window.isVisible() && !window.isMinimized() && window.isFocused()
    if (show === true && keepClosingCallWindow(window)) {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    }
    // A window still opening its session doesn't notify for it yet: the main window does, unless it's in front.
    if (!found.opened) return watching ? 'watching' : 'opening'
    return watching ? 'watching' : 'open'
  })
  ipcMain.on(IPC.openScreenWindow, (_event, screen: unknown) => {
    const request = screen as { profile?: unknown; botName?: unknown; host?: unknown } | null
    if (!request || typeof request.profile !== 'string' || !request.profile) return
    // The dashboard on screen's bot, or another combined dashboard's while it's kept beside it; a dashboard window's own.
    const host = typeof request.host === 'string' && request.host ? request.host : (farHost(_event.sender.id) ?? shownHost)
    if (!host || !chatWindowDashboards().includes(host)) return
    screenWindows.show({ profile: request.profile, botName: typeof request.botName === 'string' && request.botName ? request.botName : request.profile, host })
  })
  ipcMain.handle(IPC.screenWindows, () => screenWindows.profiles())
  ipcMain.on(IPC.noteScreenViewer, (_event, profile: unknown, viewerId: unknown, holds: unknown) => {
    if (typeof profile === 'string' && profile && typeof viewerId === 'string' && viewerId) screenWindows.note(profile, viewerId, holds === true)
  })
  ipcMain.handle(IPC.naturalScroll, () => naturalScroll())
  ipcMain.on(IPC.hideQuickAsk, () => quickAsk.hide())
  // Popped-out pets: the main window's page says which are out; each pet's page is drawn, sized and dragged by its own.
  ipcMain.on(IPC.petsOut, (event, pets: unknown) => {
    if (event.sender !== mainWindow?.webContents || !Array.isArray(pets)) return
    petWindows.set(pets.filter(isPetOut))
  })
  ipcMain.handle(IPC.petWindowReady, event => petWindows.stateFor(event.sender))
  ipcMain.on(IPC.petWindowSize, (event, size: unknown) => petWindows.size(event.sender, sizeOf(size)))
  ipcMain.on(IPC.petWindowDrag, (event, phase: unknown, point: unknown) => {
    if ((phase === 'start' || phase === 'move' || phase === 'end' || phase === 'cancel') && pointOf(point)) petWindows.drag(event.sender, phase, pointOf(point)!)
  })
  ipcMain.on(IPC.petWindowAct, (event, what: unknown, host: unknown, line: unknown) => {
    if (what === 'ask' || what === 'toggle-app' || what === 'needs' || what === 'menu' || what === 'gone' || what === 'open') petWindows.act(event.sender, what, host, line)
  })
  ipcMain.on(IPC.petWindowHold, (event, still: unknown) => petWindows.hold(event.sender, still === true))
  ipcMain.handle(IPC.quickAskWords, event => (event.sender === quickAsk.contents() ? quickAsk.takeWords() : null))
  ipcMain.on(IPC.voiceControlReady, event => voiceControl.pageReady(event.sender))
  ipcMain.handle(IPC.voiceControlNeeds, (event, needs: unknown) => voiceControl.needs(event.sender, needs))
  ipcMain.handle(IPC.voiceControlScroll, (event, text: unknown) => voiceControl.scroll(event.sender, text))
  ipcMain.on(IPC.voiceControlStopScroll, event => voiceControl.stopScroll(event.sender))
  ipcMain.handle(IPC.voiceControlSend, (event, words: unknown) => voiceControl.send(event.sender, words))
  ipcMain.handle(IPC.quickAskAim, event => (event.sender === quickAsk.contents() ? quickAsk.takeAim() : null))
  // A picture's Copy (the viewer's button): the picture itself, as a PNG every app pastes.
  ipcMain.handle(IPC.copyImage, async (_event, bytes: unknown) => {
    if (!(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes))) return false
    const image = nativeImage.createFromBuffer(sentBytes(bytes))
    if (image.isEmpty()) return false
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(image.toPNG())], { type: 'image/png' }) })])
    return true
  })
  // A card as a PNG, drawn again whole from what the chat's window has of it.
  ipcMain.handle(IPC.cardPicture, (_event, html: unknown, width: unknown) => cardPicture(CARD_PICTURE_ADDRESS, html, width))
  // Export actions belong to the renderer's own main frame, never a page's sandbox frame.
  const slideOwner = (event: Electron.IpcMainInvokeEvent) => event.senderFrame === event.sender.mainFrame ? BrowserWindow.fromWebContents(event.sender) : null
  ipcMain.handle(IPC.prepareSlidePdf, (event, value: unknown) => {
    const owner = slideOwner(event)
    return owner ? prepareSlidePdf(owner, value) : { kind: 'failed' }
  })
  ipcMain.handle(IPC.previewSlidePdf, (event, id: unknown, index: unknown) => {
    const owner = slideOwner(event)
    return owner ? previewSlidePdf(owner, id, index) : null
  })
  ipcMain.handle(IPC.saveSlidePdf, (event, id: unknown) => {
    const owner = slideOwner(event)
    return owner ? saveSlidePdf(owner, id) : 'failed'
  })
  ipcMain.handle(IPC.cancelSlidePdf, (event, id: unknown) => {
    const owner = slideOwner(event)
    if (owner) cancelSlidePdf(owner, id)
  })
  ipcMain.on(IPC.copyText, (_event, text: unknown) => {
    if (typeof text === 'string') clipboard.writeText(text)
  })
  ipcMain.on(IPC.quickAskExpanded, (_event, expanded: unknown) => quickAsk.setExpanded(typeof expanded === 'number' ? expanded : expanded === true))
  const hotkeyName = (which: unknown): HotkeyName | null =>
    which === 'quickAsk' || which === 'liveCall' || which === 'liveCallHere' || which === 'voiceControl' ? which : null
  const hotkeyState = (keys: GlobalHotkey) => ({ accelerator: keys.accelerator, registered: keys.registered })
  ipcMain.handle(IPC.hotkey, (_event, which: unknown) => {
    const name = hotkeyName(which)
    if (!name) return { accelerator: null, registered: false }
    const keys = hotkeys[name]
    // Saved keys another app held are asked for again: it may have let go of them since (desktop#520).
    // Never mid-pick, when they are let go on purpose.
    if (!recordingIn && keys.accelerator && !keys.registered) {
      keys.resume()
      showHotkeys()
    }
    return hotkeyState(keys)
  })
  ipcMain.handle(IPC.setHotkey, (_event, which: unknown, accelerator: unknown) => {
    const name = hotkeyName(which)
    if (!name) return { accelerator: null, registered: false, changed: false }
    const keys = hotkeys[name]
    const next = accelerator === null ? null : validAccelerator(accelerator) ? accelerator : undefined
    // Another shortcut's keys are Conduit's own: the system would let them be held twice.
    const takenBy = next ? HOTKEY_NAMES.find(other => other !== name && hotkeys[other].accelerator === next) : undefined
    const clash = !!takenBy
    const changed = next !== undefined && !clash && keys.change(next)
    if (changed) chooseHotkeyAccelerator(name, next)
    // Other keys, or none: what it was doing ends, and with none its window goes too.
    if (changed && name === 'voiceControl') next ? voiceControl.cancel() : voiceControl.destroy()
    // Also after a refusal: taking the keys before back may have just worked where it hadn't at launch.
    showHotkeys()
    return { ...hotkeyState(keys), changed, ...(takenBy ? { takenBy } : {}) }
  })
  // Settings is listening for new keys: the Mac's menu bar would take ⌘N and the rest first, and the keys held now would open Quick Ask or a call.
  const endRecording = () => {
    if (!recordingIn) return
    if (!recordingIn.isDestroyed()) {
      recordingIn.off('destroyed', endRecording)
      recordingIn.off('did-navigate', endRecording)
    }
    recordingIn = null
    if (isMac) Menu.setApplicationMenu(macMenu())
    for (const keys of Object.values(hotkeys)) keys.resume()
    showHotkeys()
  }
  ipcMain.on(IPC.hotkeyRecording, (event, on: unknown) => {
    if (on !== true) {
      if (recordingIn === event.sender) endRecording()
      return
    }
    endRecording()
    recordingIn = event.sender
    // A window closed or reloaded mid-pick gives the menu and the keys back.
    recordingIn.once('destroyed', endRecording)
    recordingIn.once('did-navigate', endRecording)
    if (isMac) Menu.setApplicationMenu(null)
    for (const keys of Object.values(hotkeys)) keys.suspend()
  })
  // The Live call window's call, told to every window that runs the Shell (the main window and each dashboard
  // window, issue #1385): each keeps wake phrases quiet and asks before a switch meanwhile, and a call it starts
  // itself ends this one (it takes the microphone).
  let windowCallIn: Electron.WebContents | null = null
  /** A call window closed mid-call waits on its call ending (see openChatWindow). */
  let afterWindowCall: (() => void) | null = null
  const tellWindowCall = (calling: boolean) => {
    windowCallRunning = calling
    tellWindowsRunningTheShell(BrowserWindow.getAllWindows(), dashboardPages, mainWindow, IPC.windowCall, calling)
  }
  const windowCallGone = () => {
    if (windowCallIn && !windowCallIn.isDestroyed()) {
      windowCallIn.off('destroyed', windowCallGone)
      windowCallIn.off('did-start-navigation', reloaded)
    }
    windowCallIn = null
    tellWindowCall(false)
    const after = afterWindowCall
    afterWindowCall = null
    after?.()
  }
  // A reload keeps the webContents, so `destroyed` doesn't fire: the old page's call ended with it.
  const reloaded = (navigation: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (replacesPage(navigation)) windowCallGone()
  }
  ipcMain.on(IPC.windowCall, (event, calling: unknown) => {
    if (calling === true) {
      if (windowCallIn !== event.sender) {
        if (windowCallIn && !windowCallIn.isDestroyed()) {
          windowCallIn.off('destroyed', windowCallGone)
          windowCallIn.off('did-start-navigation', reloaded)
        }
        windowCallIn = event.sender
        windowCallIn.once('destroyed', windowCallGone)
        windowCallIn.on('did-start-navigation', reloaded)
      }
      voiceControl.cancel()
      tellWindowCall(true)
    } else if (windowCallIn === event.sender) windowCallGone()
  })
  // A window opened or reloaded while the call runs missed the status: asked, it's sent again on the same channel the
  // changes come on, after every earlier one, so a newer start or end still wins (issue #1385).
  ipcMain.on(IPC.windowCallState, event => {
    answerWindowCallState(event.sender, IPC.windowCall, windowCallRunning)
  })
  ipcMain.on(IPC.callWindowChat, (event, storedId: unknown) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (typeof storedId !== 'string' || !storedId || !window || window !== callBrowser) return
    const was = callWindowId
    if (!chatWindows.rename(was, storedId)) return
    callWindowId = storedId
    if (chatBrowserById.get(was) === window) chatBrowserById.delete(was)
    chatBrowserById.set(storedId, window)
  })
  ipcMain.on(IPC.endWindowCall, () => {
    if (windowCallIn && !windowCallIn.isDestroyed()) windowCallIn.send(IPC.menu, 'end-call')
  })
  ipcMain.handle(IPC.answerRequest, (event, id: string, result: Record<string, unknown>) => connectionOf(event.sender.id)?.answerRequest(id, result) ?? false)
  ipcMain.handle(IPC.dismissRequest, (event, id: string) => connectionOf(event.sender.id)?.dropRequest(id))
  ipcMain.handle(IPC.probe, (_event, url: string, headers?: Record<string, string>, certificate?: ClientCertificate | null, editing?: unknown) => {
    const cleaned = cleanHeaders(headers)
    if (!cleaned.ok) return { ok: false, error: cleaned.error }
    // Connection Setup's saved certificate, when the window didn't choose another (or take it off),
    // and only for the same host and port: editHost keeps it on no other, and it is never presented elsewhere.
    const saved = certificate === undefined && typeof editing === 'string' && sameCertificateAddress(url, editing) ? connection.savedCertificate(editing) : undefined
    const chosen = certificate ? checkClientCertificate(certificate) : saved
    if (certificate && !chosen) return { ok: false, error: t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.') }
    return probeHost(url, globalThis.fetch.bind(globalThis), cleaned.headers, chosen)
  })
  ipcMain.handle(IPC.readClientCertificate, async (event, files: unknown, passphrase: unknown): Promise<ClientCertificateRead> => {
    let chosen: ClientCertificateFile[]
    if (files === undefined || files === null) {
      const owner = BrowserWindow.fromWebContents(event.sender)
      const options: Electron.OpenDialogOptions = {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: t('Client certificate'), extensions: ['p12', 'pfx', 'pem', 'crt', 'cer', 'key'] }]
      }
      const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
      if (picked.canceled || !picked.filePaths.length) return null
      // Certificates are small: anything past 1 MB isn't one.
      const read = await Promise.all(picked.filePaths.slice(0, 4).map(async path => ({ path, bytes: await readFile(path) })))
      if (read.some(file => file.bytes.length > 1_000_000)) return { ok: false, reason: 'unreadable', error: t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.'), files: [] }
      chosen = read.map(file => ({ name: basename(file.path), data: file.bytes.toString('base64') }))
    } else if (Array.isArray(files) && files.every(f => f && typeof f.name === 'string' && typeof f.data === 'string')) {
      chosen = (files as ClientCertificateFile[]).slice(0, 4)
      // The same 1 MB cap as a picked file: 1,000,000 bytes is 1,333,336 base64 characters.
      if (chosen.some(file => file.data.length > 1_333_336)) return { ok: false, reason: 'unreadable', error: t('CollaborativeIA couldn’t read this certificate. Choose a .p12 or .pfx file, or a PEM certificate and its key.'), files: [] }
    } else return null
    const result = readClientCertificate(chosen, typeof passphrase === 'string' ? passphrase : undefined)
    return result.ok ? result : { ...result, files: chosen }
  })
  // Signing in, out and switching are the main window's: a dashboard window stays on its own Hermes.
  const mainOnly = { ok: false, error: t('Only CollaborativeIA’s main window can do that.') }
  ipcMain.handle(IPC.signIn, (event, request: SignInRequest) => (dashboardPages.has(event.sender.id) ? mainOnly : connection.signIn(request)))
  ipcMain.handle(IPC.cancelSignIn, (event, attemptId: unknown, waitingOnly: unknown) => {
    if (!dashboardPages.has(event.sender.id) && typeof attemptId === 'string' && attemptId && typeof waitingOnly === 'boolean') {
      connection.cancelSignIn(attemptId, waitingOnly)
    }
  })
  ipcMain.handle(IPC.cloudStatus, (event, read?: boolean) => (dashboardPages.has(event.sender.id) ? mainOnly : cloudResult(() => (read === false ? Promise.resolve({ signedIn: hermesCloud.signedIn }) : hermesCloud.status()))))
  ipcMain.handle(IPC.cloudSignIn, event => (dashboardPages.has(event.sender.id) ? mainOnly : cloudResult(() => hermesCloud.signIn())))
  ipcMain.handle(IPC.cloudCancelSignIn, event => (dashboardPages.has(event.sender.id) ? undefined : hermesCloud.cancelSignIn()))
  ipcMain.handle(IPC.cloudSignOut, event => (dashboardPages.has(event.sender.id) ? undefined : hermesCloud.signOut()))
  ipcMain.handle(IPC.editHost, (event, from: unknown, request: SignInRequest) =>
    dashboardPages.has(event.sender.id)
      ? mainOnly
      : typeof from === 'string' && request && typeof request.url === 'string'
        ? connection.editHost(from, request)
        : { ok: false, error: t('Bad request.') }
  )
  ipcMain.handle(IPC.signOut, event => (dashboardPages.has(event.sender.id) ? undefined : connection.signOut()))
  // Asked for from the main window's dashboard menu only.
  ipcMain.handle(IPC.openDashboardWindow, (event, url: unknown) => fromMain(event) && typeof url === 'string' && openDashboardWindow(url))
  ipcMain.handle(IPC.guestAvailable, () => guests.available)
  ipcMain.handle(IPC.guestOwners, () => guests.owners())
  ipcMain.handle(IPC.guestReadInvite, (_event, text: string) => guests.readInvite(String(text ?? '')))
  ipcMain.handle(IPC.guestJoin, (_event, text: string) => outcome(() => guests.join(String(text ?? ''))))
  ipcMain.handle(IPC.guestResetUnreadable, () => guests.resetUnreadable())
  ipcMain.handle(IPC.guestTurns, (_event, owner: string) => guests.turns(owner))
  ipcMain.handle(IPC.guestClassicGrant, (_event, owner: string, bot: string) => outcome(() => guests.classicGrant(owner, bot)))
  ipcMain.handle(IPC.guestClassicSend, (_event, owner: string, chat: string, bot: string, text: string, marker: string) =>
    outcome(() => guests.classicSend(owner, chat, bot, text, marker)))
  ipcMain.handle(IPC.guestLiveStart, (_event, owner: string, call: string, bot: string, marker: string, offer: string) =>
    outcome(() => guests.liveStart(owner, call, bot, marker, offer)))
  ipcMain.handle(IPC.guestLiveOn, (_event, owner: string, call: string) => outcome(() => guests.liveOn(owner, call)))
  ipcMain.handle(IPC.guestLiveEnd, (_event, owner: string, call: string) => outcome(() => guests.liveEnd(owner, call)))
  ipcMain.handle(IPC.guestLiveSend, (_event, owner: string, chat: string, bot: string, text: string, marker: string, call: string, delegation: string) =>
    outcome(() => guests.liveSend(owner, chat, bot, String(text ?? ''), marker, call, delegation)))
  ipcMain.handle(IPC.guestBots, (_event, owner: string) => outcome(() => guests.bots(owner)))
  ipcMain.handle(IPC.guestChats, (_event, owner: string, bot: string) => outcome(() => guests.chats(owner, bot)))
  ipcMain.handle(IPC.guestPage, (_event, owner: string, chat: string, before?: number) =>
    outcome(() => guests.page(owner, chat, typeof before === 'number' ? before : undefined)))
  ipcMain.handle(IPC.guestSend, (_event, owner: string, chat: string, bot: string | null, text: string, retryOf: string | null,
    uploads: unknown, voice: unknown, sendId: unknown) => outcome(() => guests.send(owner, chat, bot, String(text ?? ''), retryOf,
    Array.isArray(uploads) ? uploads.filter((u): u is string => typeof u === 'string').slice(0, MAX_FILES_PER_SEND) : [],
    voice && typeof voice === 'object' && typeof (voice as { upload?: unknown }).upload === 'string'
      ? { upload: (voice as { upload: string }).upload, ...(typeof (voice as { words?: unknown }).words === 'string' ? { words: (voice as { words: string }).words } : {}) }
      : null,
    typeof sendId === 'string' && sendId ? sendId.slice(0, 64) : null)))
  ipcMain.handle(IPC.guestCancelSend, (_event, owner: string, sendId: string) => { guests.cancelSend(String(owner ?? ''), String(sendId ?? '')) })
  ipcMain.handle(IPC.guestStage, (_event, owner: string, name: string, mime: string, base64: string, to: unknown) => {
    const place = to && typeof to === 'object' ? (to as { chat?: unknown; bot?: unknown; share?: unknown; voice?: unknown }) : null
    return outcome(() => guests.stage(owner, String(name ?? ''), String(mime ?? ''), String(base64 ?? ''),
      typeof place?.chat === 'string' && typeof place.bot === 'string' ? { chat: place.chat, bot: place.bot, voice: place.voice === true, ...(typeof place.share === 'string' ? { share: place.share } : {}) } : undefined))
  })
  ipcMain.handle(IPC.guestStaged, (_event, owner: string, chat: string, bot: string) => {
    try { return guests.staged(owner, String(chat ?? 'new'), String(bot ?? '')) } catch { return [] }
  })
  ipcMain.handle(IPC.guestMoveStaged, (_event, owner: string, uploads: unknown, chat: string, bot: string) => {
    try {
      guests.moveStaged(owner, Array.isArray(uploads) ? uploads.filter((u): u is string => typeof u === 'string') : [], String(chat ?? 'new'), String(bot ?? ''))
    } catch { /* left or revoked: gone with it */ }
  })
  ipcMain.handle(IPC.guestUnstage, (_event, owner: string, upload: string) => { try { guests.unstage(owner, String(upload ?? '')) } catch { /* gone */ } })
  ipcMain.handle(IPC.guestFile, async (_event, owner: string, file: GuestFileRow) => {
    try { return await guests.file(owner, file) } catch { return { kind: 'failed' } }
  })
  ipcMain.handle(IPC.guestAvatar, async (_event, owner: string, bot: string) => {
    try { return await guests.avatar(owner, String(bot ?? '')) } catch { return null }
  })
  // A bot's file is someone else's: it opens in Conduit's viewer, and Download copies it where the person picks. Never the system's open, which would run a program.
  ipcMain.handle(IPC.guestSaveFile, async (event, owner: string, file: GuestFileRow): Promise<'saved' | 'cancelled' | 'failed'> => {
    try {
      const fetched = await guests.fetchFile(owner, file)
      if (fetched.kind !== 'ready') return 'failed'
      const window = BrowserWindow.fromWebContents(event.sender)
      const name = safeName(String(file?.name ?? ''))
      const picked = window ? await dialog.showSaveDialog(window, { defaultPath: name }) : await dialog.showSaveDialog({ defaultPath: name })
      if (picked.canceled || !picked.filePath) return 'cancelled'
      await copyFile(fetched.path, picked.filePath)
      return 'saved'
    } catch { return 'failed' }
  })
  ipcMain.handle(IPC.guestSetNotify, (_event, owner: string, on: boolean) => guests.setNotify(owner, on === true))
  ipcMain.handle(IPC.guestReminders, (_event, owner: string, action: unknown, id: unknown) =>
    outcome(() => guests.reminders(String(owner ?? ''), typeof action === 'string' ? action as 'list' | 'pause' | 'resume' | 'delete' : 'list',
      typeof id === 'string' ? id : undefined)))
  ipcMain.handle(IPC.guestRing, (_event, owner: string, id: string, did: unknown) =>
    outcome(async () => {
      const text = await guests.settleRing(String(owner ?? ''), String(id ?? ''), did === 'answer' ? 'answer' : 'decline')
      return { text, busy: callOn() }
    }))
  ipcMain.handle(IPC.guestCallOn, () => callOn())
  ipcMain.handle(IPC.guestDismissReminder, (_event, owner: string, id: string) => {
    try { guests.dismissReminder(String(owner ?? ''), String(id ?? '')) } catch { /* gone */ }
  })
  ipcMain.handle(IPC.guestStop, (_event, owner: string, turn: string) => outcome(() => guests.stopTurn(owner, turn)))
  ipcMain.handle(IPC.guestAnswer, (_event, owner: string, turn: string, prompt: string, choice: string) =>
    outcome(() => guests.answer(owner, turn, prompt, choice)))
  ipcMain.handle(IPC.guestSync, (_event, owner: string, turn: string, after: number) => outcome(() => guests.sync(owner, turn, after)))
  ipcMain.handle(IPC.guestLeave, (_event, owner: string) => outcome(() => guests.leave(owner)))
  linkInbox.register(ipcMain, fromMain, () => guests.takeRevoked())
  handlePairing(ipcMain, pairing, fromMain)
  // Sign-ins leave this computer only from its own window, and only once they're unlocked.
  ipcMain.handle(IPC.phoneSignInStart, async event => {
    if (!fromMain(event)) return { ok: false, error: t('Only CollaborativeIA’s main window can do that.') }
    if (!(await unlock())) return { ok: false, error: t('Unlock your Hermes sign-ins first.') }
    return phoneSignIn.start()
  })
  ipcMain.handle(IPC.phoneSignInSend, async (event, urls: unknown) => {
    if (!fromMain(event) || !(await unlock())) return
    return phoneSignIn.send(Array.isArray(urls) ? urls.filter((u): u is string => typeof u === 'string') : [])
  })
  ipcMain.handle(IPC.phoneSignInCancel, event => (fromMain(event) ? phoneSignIn.cancel() : undefined))
  ipcMain.handle(IPC.switchHost, (event, url: unknown) => {
    if (typeof url !== 'string' || dashboardPages.has(event.sender.id)) return false
    return switchMainWindow(url)
  })
  ipcMain.handle(IPC.removeHost, (event, url: unknown) => {
    if (typeof url !== 'string' || dashboardPages.has(event.sender.id)) return
    dashboardBrowsers.get(url)?.close()
    connection.removeHost(url)
  })
  ipcMain.handle(IPC.status, event => {
    const far = farHost(event.sender.id)
    if (!far) return connection.current()
    return keptHosts.connection(far)?.current() ?? ({ phase: 'connecting', url: far } satisfies ConnectionStatus)
  })
  // Install this server's certificate: read its root, then save it where the person picks.
  const checkedCertificates = new Map<string, { pem: string; name: string }>()
  ipcMain.handle(IPC.checkCertificate, async (_e, url: unknown) => {
    if (typeof url !== 'string') return { ok: false, reason: 'notHttps' }
    const check = await readServerCertificate(url)
    if (!check.ok) return check
    checkedCertificates.set(url, { pem: check.pem, name: check.name })
    return { ok: true, fingerprint: check.fingerprint, name: check.name }
  })
  ipcMain.handle(IPC.saveCertificate, async (event, url: unknown) => {
    const checked = typeof url === 'string' ? checkedCertificates.get(url) : undefined
    if (!checked) return false
    const owner = BrowserWindow.fromWebContents(event.sender)
    const file = `${checked.name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'hermes'}.crt`
    const picked = owner ? await dialog.showSaveDialog(owner, { defaultPath: file }) : await dialog.showSaveDialog({ defaultPath: file })
    if (picked.canceled || !picked.filePath) return false
    await writeFile(picked.filePath, checked.pem)
    shell.showItemInFolder(picked.filePath)
    return true
  })
  // A project's folder from Finder or Explorer, only while the dashboard runs on this computer (desktop#605).
  ipcMain.handle(IPC.hostIsThisComputer, event => isThisComputer(connectionOf(event.sender.id)?.current().url))
  ipcMain.handle(IPC.pickLocalFolder, async (event): Promise<string[] | null> => {
    if (!(await isThisComputer(connectionOf(event.sender.id)?.current().url))) return null
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
    const path = picked.canceled ? undefined : picked.filePaths[0]
    return path ? hostSpellings(path) : null
  })
  // Settings > Appearance > Background (desktop#1053): a picture from the system's file dialog, kept as a copy of Conduit's own.
  // A bot's own picture (desktop#1265) is a copy of its own, named by a version main checks; the page never names a path.
  ipcMain.handle(IPC.pickBackground, (event, forBot: unknown) => chooseWallpaper(BrowserWindow.fromWebContents(event.sender), forBot === true))
  ipcMain.handle(IPC.removeBackground, (_event, version: unknown) => removeWallpaper(version))
  ipcMain.handle(IPC.hasBackground, (_event, version: unknown) => hasWallpaper(version))
  ipcMain.handle(IPC.copyBackground, () => copyWallpaper())
  ipcMain.handle(IPC.pruneBackgrounds, (_e, keep: unknown) => pruneWallpapers(keep))
  // A path link's right-click (desktop issue 686): open it in the Folder, show it in Finder or Explorer while the
  // dashboard runs on this computer (Eric, 2026-11-27), or copy it. The choice goes back to the page, which looks the
  // path up; null when the menu closed without one.
  ipcMain.handle(IPC.pathLinkMenu, async (event, at: unknown): Promise<'folder' | 'computer' | 'copy' | null> => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) return null
    const here = await isThisComputer(connectionOf(event.sender.id)?.current().url)
    const onComputer = showOnComputerLabel(process.platform, t)
    return new Promise(resolve => {
      let chosen: 'folder' | 'computer' | 'copy' | null = null
      const menu = Menu.buildFromTemplate([
        { label: t('Show in Folder'), click: () => (chosen = 'folder') },
        ...(here ? [{ label: onComputer, click: () => (chosen = 'computer') }] : []),
        { type: 'separator' },
        { label: t('Copy Path'), click: () => (chosen = 'copy') }
      ])
      // The callback comes once the menu closes, after a click's handler ran.
      // From the keyboard, at the link rather than wherever the pointer is.
      const point = at as { x?: unknown; y?: unknown } | null
      // The page's point, in the window's pixels (Interface size).
      const size = event.sender.getZoomFactor() || 1
      const place = point && typeof point.x === 'number' && typeof point.y === 'number' ? { x: Math.round(point.x * size), y: Math.round(point.y * size) } : {}
      menu.popup({ window: owner, ...place, callback: () => resolve(chosen) })
    })
  })
  // Shows a path the Hermes host named in Finder or Explorer: only while the dashboard runs on this computer, and
  // only a path that's here. False otherwise, for the page to say so.
  ipcMain.handle(IPC.showOnComputer, async (event, path: unknown): Promise<boolean> => {
    if (typeof path !== 'string' || !path.trim() || !(await isThisComputer(connectionOf(event.sender.id)?.current().url))) return false
    const local = localSpelling(path, { home: homedir(), windows: process.platform === 'win32' })
    if (!local || !(await stat(local).then(() => true, () => false))) return false
    shell.showItemInFolder(local)
    return true
  })
  // Save a file on the Hermes host (a reply's picture, audio or file, a workspace file) where the person picks.
  ipcMain.handle(IPC.saveHostFile, async (event, path: unknown, profile: unknown): Promise<string> => {
    if (typeof path !== 'string' || !path) return t("Couldn't open this file")
    const owner = BrowserWindow.fromWebContents(event.sender)
    const name = hostFileName(path)
    const picked = owner ? await dialog.showSaveDialog(owner, { defaultPath: name }) : await dialog.showSaveDialog({ defaultPath: name })
    if (picked.canceled || !picked.filePath) return 'cancelled'
    const shownProfile = typeof profile === 'string' ? profile : undefined
    try {
      const stop = new AbortController()
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error(t("Couldn't open this file"))
      const response = await through.download(hostFilePath('download', path, shownProfile), stop.signal)
      const html = /text\/html/i.test(response.headers.get('content-type') ?? '')
      // A dashboard answering an unknown route with its own page is not the file, even
      // when the path is a page: ask read-text first (issue 564 review).
      let read: PageRead = null
      if (html && isPagePath(path)) {
        const routes = copyRoutes(event.sender.id, path, profile)
        try {
          read = routes ? await routes.readText() : null
        } catch {
          read = null
        }
      }
      const decision = pageDownloadDecision(path, html, read)
      if (decision === 'data-url') throw Object.assign(new Error('no download route'), { code: 404 })
      if (decision === 'page') {
        const routes = copyRoutes(event.sender.id, path, profile)
        // The save dialog has no viewer ticket, so there is no cancel signal to pass.
        await copyDown(picked.filePath, async () => response, routes?.dataUrl ?? (async () => null), undefined, true)
        return 'saved'
      }
      if (!response.body) throw new Error(t("Couldn't open this file"))
      await streamToFile(response.body as import('node:stream/web').ReadableStream, picked.filePath, () => stop.abort())
      return 'saved'
    } catch (error) {
      // A Hermes without /api/fs/download: the data URL its files are read as, up to 16 MB.
      if ((error as { code?: unknown }).code !== 404 && (error as { code?: unknown }).code !== 405) return saveFailure(error)
    }
    try {
      const through = connectionOf(event.sender.id)
      if (!through) return t("Couldn't open this file")
      const answer = await through.http<{ dataUrl?: unknown; data_url?: unknown }>('GET', hostFilePath('read-data-url', path, shownProfile))
      const bytes = dataUrlBytes(answer?.dataUrl ?? answer?.data_url)
      if (!bytes) return t("Couldn't open this file")
      await writeFile(picked.filePath, bytes)
      return 'saved'
    } catch (error) {
      return saveFailure(error)
    }
  })
  // A chat's file card (desktop#554): a host file copied down for its viewer (its address), or a page opened in the browser.
  const copyRoutes = (sender: number, path: string, profile: unknown) => {
    const through = connectionOf(sender)
    if (!through) return null
    const shownProfile = typeof profile === 'string' ? profile : undefined
    return {
      download: (signal: AbortSignal, range?: string) => through.download(hostFilePath('download', path, shownProfile), signal, range),
      dataUrl: async (signal?: AbortSignal) => {
        const answer = await through.http<{ dataUrl?: unknown; data_url?: unknown }>('GET', hostFilePath('read-data-url', path, shownProfile), undefined, 30_000, signal)
        return dataUrlBytes(answer?.dataUrl ?? answer?.data_url)
      },
      readText: async () => {
        const answer: unknown = await through.http('GET', hostFilePath('read-text', path, shownProfile))
        // A dashboard answering an unknown route with its own HTML page is not a file read as text.
        if (typeof answer === 'string') throw Object.assign(new Error('no readable page'), { code: 415 })
        const row = answer && typeof answer === 'object' ? answer as { text?: unknown; binary?: unknown; truncated?: unknown } : null
        if (row?.truncated === true || row?.binary === true) return { page: true as const }
        return typeof row?.text === 'string' ? row.text : null
      }
    }
  }
  // A viewer's copy still downloading, by the ticket its viewer passed: closing the viewer stops it. Once it is shown,
  // the ticket keeps the copy from being removed while the viewer is open (desktop#2546): the copy goes back to the six
  // kept when the viewer closes, or when its window or page goes, as the live sockets do.
  const viewCopies = new Map<string, AbortController>()
  const viewOwners = new LiveOwners()
  /** A copy a viewer is showing: kept while its ticket lives, and let go with the page that shows it. */
  const holdView = (sender: Electron.WebContents, ticket: string) => {
    // A window that closed while the copy was still on its way: no page will ever let this ticket go again.
    if (sender.isDestroyed()) {
      releaseView(ticket)
      return
    }
    viewOwners.add(sender.id, ticket)
    watchPage(sender)
  }
  /** The copies the pages of a window showed, once that window or its page goes. */
  const dropViews = (owner: number) => {
    for (const ticket of viewOwners.take(owner)) releaseView(ticket)
  }
  ipcMain.on(IPC.cancelViewHostFile, (_event, ticket: unknown) => {
    if (typeof ticket !== 'string') return
    viewCopies.get(ticket)?.abort()
    viewOwners.remove(ticket)
    releaseView(ticket)
  })
  const openFailure = (error: unknown) => {
    const code = (error as { code?: unknown } | null)?.code
    return code === 404 || code === 410 ? t('This file is no longer on your Hermes host.') : t("Couldn't open this file")
  }
  ipcMain.handle(IPC.viewHostFile, async (event, path: unknown, profile: unknown, ticket: unknown): Promise<{ url: string } | { error: string }> => {
    const routes = typeof path === 'string' && path ? copyRoutes(event.sender.id, path, profile) : null
    if (!routes) return { error: t("Couldn't open this file") }
    const cancel = new AbortController()
    const key = typeof ticket === 'string' ? ticket : null
    if (key) viewCopies.set(key, cancel)
    try {
      const url = await viewHostFile(path as string, routes.download, routes.dataUrl, cancel.signal, key ?? undefined)
      if (url && key) holdView(event.sender, key)
      return url ? { url } : { error: t("Couldn't open this file") }
    } catch (error) {
      return { error: openFailure(error) }
    } finally {
      if (key) viewCopies.delete(key)
    }
  })
  ipcMain.handle(IPC.viewStagedFile, async (event, name: unknown, mime: unknown, base64: unknown, ticket: unknown): Promise<{ url: string } | { error: string }> => {
    if (typeof name !== 'string' || typeof mime !== 'string' || typeof base64 !== 'string') return { error: t("Couldn't open this file") }
    const key = typeof ticket === 'string' ? ticket : null
    try {
      const url = await viewStagedFile(name, mime, base64, key ?? undefined)
      if (url && key) holdView(event.sender, key)
      return url ? { url } : { error: t("Couldn't open this file") }
    } catch (error) {
      console.warn('CollaborativeIA: staged file preview failed', error)
      return { error: t("Couldn't open this file") }
    }
  })
  /** The menu under Open in Browser: which of the two, or null when it was closed with neither picked. */
  const pickBrowser = (sender: Electron.WebContents): Promise<LinksOpenIn | null> =>
    new Promise(resolve => {
      let picked: LinksOpenIn | null = null
      const window = BrowserWindow.fromWebContents(sender) ?? undefined
      Menu.buildFromTemplate(browserChoiceTemplate(linksOpenIn(), where => (picked = where))).popup({
        window,
        // A click's handler runs as the menu closes, on some systems just after it.
        callback: () => setTimeout(() => resolve(picked), 0)
      })
    })
  ipcMain.handle(IPC.openHostPageInBrowser, async (event, path: unknown, profile: unknown, where: unknown): Promise<string | null> => {
    const routes = typeof path === 'string' && path ? copyRoutes(event.sender.id, path, profile) : null
    if (!routes) return t("Couldn't open this file")
    // The browser the page would open in: the chat's, where this page shows one, else its bot's on this dashboard.
    const host = farHost(event.sender.id) ?? shownHost
    const key = sharedBrowser.chatBrowser(event.sender.id) ?? (host ? browserKey(host, typeof profile === 'string' && profile ? profile : 'default') : null)
    const choice = !key ? 'computer' : where === 'conduit' || where === 'computer' ? where : await pickBrowser(event.sender)
    if (!choice) return null
    try {
      let elsewhere: string | null = null
      if (choice === 'conduit' && key) {
        const text = await pageTextForTab(path as string, routes.readText)
        const url = text === null ? null : openedPageUrl(text, hostFileName(path as string), key)
        if (url && sharedBrowser.openPage(event.sender.id, key, url, hostFileName(path as string))) return null
        // Too long to read as text: it opens from a download, in the computer's browser, and says why (#899).
        elsewhere = `${t('Opened in your computer’s browser')}\n\n${t('This page is too large for CollaborativeIA’s browser, so it opened from a download in your computer’s browser instead.')}`
      }
      return (await openPageInBrowser(path as string, routes.readText, routes.download, routes.dataUrl)) ? elsewhere : t("Couldn't open this file")
    } catch (error) {
      return openFailure(error)
    }
  })
  ipcMain.handle(IPC.linksOpenIn, () => linksOpenIn())
  ipcMain.handle(IPC.setLinksOpenIn, (_event, where: unknown) => chooseLinksOpenIn(where === 'conduit' ? 'conduit' : 'computer'))
  ipcMain.handle(IPC.saveBytes, async (event, name: unknown, bytes: unknown) => {
    if (typeof name !== 'string' || !(bytes instanceof ArrayBuffer || ArrayBuffer.isView(bytes))) return false
    const owner = BrowserWindow.fromWebContents(event.sender)
    const file = hostFileName(name)
    const picked = owner ? await dialog.showSaveDialog(owner, { defaultPath: file }) : await dialog.showSaveDialog({ defaultPath: file })
    if (picked.canceled || !picked.filePath) return false
    await writeFile(picked.filePath, sentBytes(bytes))
    return true
  })
  // Save a Kanban task's attachment (the board's own download link) where the person picks.
  ipcMain.handle(IPC.saveKanbanAttachment, async (event, id: unknown, board: unknown, filename: unknown): Promise<string> => {
    if (typeof id !== 'string' || !id) return t("Couldn't open this file")
    const owner = BrowserWindow.fromWebContents(event.sender)
    const original = typeof filename === 'string' && filename ? filename : id
    const name = hostFileName(original)
    const picked = owner ? await dialog.showSaveDialog(owner, { defaultPath: name }) : await dialog.showSaveDialog({ defaultPath: name })
    if (picked.canceled || !picked.filePath) return 'cancelled'
    try {
      const stop = new AbortController()
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error(t("Couldn't open this file"))
      const response = await through.download(kanbanAttachmentPath(id, typeof board === 'string' && board ? board : null), stop.signal)
      // A dashboard that serves its page for a route it doesn't know has no attachment route: never save that page as the file.
      if (isDashboardPage(response.headers.get('content-type'), original)) throw Object.assign(new Error('no attachment route'), { code: 404 })
      if (!response.body) throw new Error(t("Couldn't open this file"))
      await streamToFile(response.body as import('node:stream/web').ReadableStream, picked.filePath, () => stop.abort())
      return 'saved'
    } catch (error) {
      return saveFailure(error)
    }
  })
  // Export Chat (desktop issue 1069): Hermes' export of the chat, saved where the person picks.
  ipcMain.handle(IPC.saveChatExport, async (event, id: unknown, profile: unknown, title: unknown): Promise<string> => {
    if (typeof id !== 'string' || !id) return t("Couldn't export this chat. Try again.")
    const owner = BrowserWindow.fromWebContents(event.sender)
    const options: Electron.SaveDialogOptions = {
      defaultPath: chatExportName(typeof title === 'string' ? title : '', id),
      filters: [{ name: 'JSON', extensions: ['json'] }]
    }
    const picked = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options)
    if (picked.canceled || !picked.filePath) return 'cancelled'
    try {
      const stop = new AbortController()
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error(t('Not connected to Hermes.'))
      const response = await through.download(chatExportPath(id, typeof profile === 'string' ? profile : undefined), stop.signal)
      // A dashboard that answers a route it doesn't know with its own page has no export: never save that page.
      if (isDashboardPage(response.headers.get('content-type'), 'export.json')) {
        void response.body?.cancel().catch(() => undefined)
        return t('This Hermes can’t export chats. Update Hermes and try again.')
      }
      if (!response.body) throw new Error('no body')
      await streamToFile(response.body as import('node:stream/web').ReadableStream, picked.filePath, () => stop.abort())
      return 'saved'
    } catch (error) {
      const { code, page } = (error ?? {}) as { code?: unknown; page?: unknown }
      // A Hermes without the route may answer with its page and a 404: that's no export, not a gone chat.
      if (page === true) return t('This Hermes can’t export chats. Update Hermes and try again.')
      return code === 404 || code === 410 ? t('This chat is no longer on your Hermes host.') : t("Couldn't export this chat. Try again.")
    }
  })
  ipcMain.handle(IPC.keptHosts, event => keptShownTo(event.sender.id, keptHosts.list()))
  ipcMain.handle(IPC.renameHost, (_e, url: unknown, name: unknown) => {
    if (typeof url !== 'string' || typeof name !== 'string') return
    // A dashboard window renames only its own Hermes.
    if (dashboardPages.has(_e.sender.id) && windowHosts.get(_e.sender.id) !== url) return
    hostStore.rename?.(url, name)
    connection.hostsChanged()
  })
  ipcMain.handle(IPC.setCombined, (_e, url: unknown, on: unknown) => {
    if (typeof url !== 'string' || typeof on !== 'boolean' || dashboardPages.has(_e.sender.id)) return
    hostStore.setCombined?.(url, on)
    connection.hostsChanged()
  })
  ipcMain.handle(IPC.keptRpc, async (_e, url: unknown, method: unknown, params: unknown): Promise<RpcOutcome> => {
    if (typeof url !== 'string' || typeof method !== 'string') return { ok: false, error: 'Bad request.' }
    try {
      const given = params && typeof params === 'object' && !Array.isArray(params) ? (params as Record<string, unknown>) : {}
      // A change comes only from the main window, as with keptHttp.
      if (keptRpcWritable(method, given) && _e.sender !== mainWindow?.webContents) return { ok: false, error: 'Only reads can go to another dashboard.' }
      return { ok: true, result: await keptHosts.rpc(url, method, given) }
    } catch (error) {
      return rpcFailure(error)
    }
  })
  ipcMain.handle(IPC.keptHttp, async (event, url: unknown, path: unknown, method: unknown, body: unknown, timeoutMs?: unknown): Promise<RpcOutcome> => {
    if (typeof url !== 'string' || typeof path !== 'string' || !path.startsWith('/api/')) return { ok: false, error: 'Only dashboard API paths can be read.' }
    if (method !== undefined && typeof method !== 'string') return { ok: false, error: 'Bad request.' }
    // Only the main window's Tasks changes another dashboard; a docked chat or a chat window only reads.
    // A card tap's drop goes from any window (keptTapDropWritable).
    if (method !== undefined && method !== 'GET' && event.sender !== mainWindow?.webContents && !keptTapDropWritable(method, path))
      return { ok: false, error: 'Only reads can go to another dashboard.' }
    try {
      // A longer wait only for what asks for it (New Bot turning its plugin on there), never past ten minutes.
      const timeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.min(600_000, Math.max(1_000, timeoutMs)) : undefined
      return { ok: true, result: await keptHosts.http(url, path, method ?? 'GET', body, timeout) }
    } catch (error) {
      return rpcFailure(error)
    }
  })
  ipcMain.handle(IPC.reconnect, event => connectionOf(event.sender.id)?.reconnectNow())
  ipcMain.handle(IPC.rpc, async (event, method: string, params?: Record<string, unknown>, host?: unknown): Promise<RpcOutcome> => {
    try {
      // A request pinned to a host goes only to it, checked here where the switch happens (issue 1312).
      if (!pinnedHostMatches(host, farHost(event.sender.id) ?? shownHost)) throw hostNotShown()
      const through = connectionOf(event.sender.id)
      if (!through) throw Object.assign(new Error('Not connected to that Hermes.'), { data: { reason: 'not_connected' } })
      const result = await through.rpc(method, params ?? {})
      eventRouter.noteOpened(event.sender.id, method, params, result)
      return { ok: true, result }
    } catch (error) {
      return rpcFailure(error)
    }
  })
  // A window's http call it may end before its own timeout, by the ticket it named: a gap's transcription once the
  // reconnected call stops waiting for its words (desktop#1230).
  const httpStops = new Map<string, AbortController>()
  ipcMain.on(IPC.httpCancel, (_event, ticket: unknown) => {
    if (typeof ticket === 'string') httpStops.get(ticket)?.abort()
  })
  ipcMain.handle(IPC.http, async (event, method: string, path: string, body?: unknown, timeoutMs?: unknown, host?: unknown, ticket?: unknown, voiceTicket?: unknown): Promise<RpcOutcome> => {
    const key = typeof ticket === 'string' && ticket ? ticket : null
    const stop = key ? new AbortController() : null
    if (key && stop) httpStops.set(key, stop)
    try {
      // A longer wait only for what asks for it (a recording's transcription), never past ten minutes.
      const timeout = typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) ? Math.min(600_000, Math.max(1_000, timeoutMs)) : undefined
      // A request pinned to a host goes only to it, checked here where the switch happens (issue 1024).
      if (!pinnedHostMatches(host, farHost(event.sender.id) ?? shownHost)) throw hostNotShown()
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error('Not connected to that Hermes.')
      if (voiceTicket !== undefined) {
        if (typeof voiceTicket !== 'string' || !voiceTicket || typeof host !== 'string' || !host || method !== 'POST' ||
            !/^\/api\/plugins\/conduit_push\/(?:gpt-live\/session|memory\/recall)(?:\?|$)/.test(path)) throw new Error('Invalid voice request.')
        body = voiceBodyAtSend(ipcMain, event, voiceTicket, () =>
          connectionOf(event.sender.id) === through && pinnedHostMatches(host, farHost(event.sender.id) ?? shownHost))
      }
      return { ok: true, result: await through.http(method, path, body, timeout, stop?.signal) }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      const reason = (error as { data?: { reason?: unknown } }).data?.reason
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: typeof code === 'number' ? code : undefined, ...(typeof reason === 'string' ? { reason } : {}) }
    } finally {
      if (key) httpStops.delete(key)
    }
  })
  ipcMain.handle(IPC.pluginRelease, () => pluginRelease())
  // Live calls' sockets: opened here, where the sign-in and a proxy's headers are (Grok Live's relay),
  // or with a single-use token the host minted that never reaches the window (Gemini Live).
  const liveSockets = new Map<string, WebSocketLike>()
  /** Each live socket's way to end itself when it stops taking frames. */
  const liveStalls = new Map<string, () => void>()
  const liveUplinks = new Map<string, LiveUplink>()
  /** The live dictation and streamed speech sockets' keepalive pings (liveKeepalive.ts). */
  const liveKeepalives = new Map<string, Keepalive>()
  // The ws library hands over a Buffer, an ArrayBuffer or a list of Buffers.
  const binaryFrame = (data: unknown): Uint8Array =>
    Array.isArray(data)
      ? new Uint8Array(Buffer.concat(data as Buffer[]))
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : new Uint8Array((data as Buffer).buffer, (data as Buffer).byteOffset, (data as Buffer).byteLength)
  let liveCount = 0
  /** Each live socket's page, so a page that goes (a closed window, a reload) ends the sockets it opened (desktop#254). */
  const liveOwners = new LiveOwners()
  const watchedPages = new Set<number>()
  const forgetLive = (id: string) => {
    liveSockets.delete(id)
    liveStalls.delete(id)
    liveUplinks.delete(id)
    liveKeepalives.get(id)?.stop()
    liveKeepalives.delete(id)
    liveOwners.remove(id)
  }
  /** Ends a socket whose page went: nothing more reaches that window from it. */
  const endLive = (id: string, close: LiveClose) => {
    const socket = liveSockets.get(id)
    forgetLive(id)
    if (socket) endSocket(socket, close)
  }
  /** Watches a page once for its webContents' life, however many sockets it opens, so listeners don't stack up. */
  const watchPage = (sender: Electron.WebContents) => {
    const owner = sender.id
    // A page already gone has nothing to watch, and listening on its webContents throws.
    if (sender.isDestroyed() || watchedPages.has(owner)) return
    watchedPages.add(owner)
    // A reload keeps the webContents, so `destroyed` doesn't fire: the old page's sockets end as the new page starts loading.
    sender.on('did-start-navigation', navigation => {
      if (!replacesPage(navigation)) return
      for (const id of liveOwners.take(owner)) endLive(id, PAGE_RELOADED)
      dropViews(owner)
    })
    // A window that goes away takes its call with it, and the copies its viewers showed.
    sender.once('destroyed', () => {
      watchedPages.delete(owner)
      for (const id of liveOwners.take(owner)) endLive(id, PAGE_CLOSED)
      dropViews(owner)
    })
  }
  const keepLive = (sender: Electron.WebContents, socket: WebSocketLike, binary = false, pinged = false): string => {
    const id = `live-${++liveCount}`
    liveSockets.set(id, socket)
    liveOwners.add(sender.id, id)
    watchPage(sender)
    const report = (payload: LiveSocketEvent) => {
      if (!sender.isDestroyed()) sender.send(IPC.liveEvent, payload)
    }
    socket.onopen = () => report({ id, type: 'open' })
    socket.onmessage = message => {
      liveKeepalives.get(id)?.heard()
      report(
        binary && typeof message.data !== 'string'
          ? { id, type: 'binary', data: binaryFrame(message.data) }
          : { id, type: 'message', data: typeof message.data === 'string' ? message.data : String(message.data) }
      )
    }
    socket.onerror = error => report({ id, type: 'error', message: (error as { message?: string }).message ?? 'Socket error' })
    socket.onclose = close => {
      forgetLive(id)
      report({ id, type: 'close', code: close.code, reason: close.reason })
    }
    // A socket that stopped taking frames: the call hears it closed now, not when a closing handshake gives up.
    liveUplinks.set(id, new LiveUplink())
    liveStalls.set(id, () => {
      socket.onclose = null
      forgetLive(id)
      socket.close(STALLED_CLOSE_CODE, STALLED_REASON)
      report({ id, type: 'close', code: STALLED_CLOSE_CODE, reason: STALLED_REASON })
    })
    // A path that died without a close: the dictation hears it closed and uploads its recording, a spoken reply ends.
    if (pinged) liveKeepalives.set(id, keepAlive(socket as unknown as Pingable, () => liveStalls.get(id)?.()))
    return id
  }
  ipcMain.handle(IPC.liveOpen, async (event, path: unknown, query: unknown, host: unknown) => {
    if (typeof path !== 'string') return { ok: false, error: 'No socket path.' }
    const params: Record<string, string> = {}
    if (query && typeof query === 'object') for (const [name, value] of Object.entries(query)) if (typeof value === 'string') params[name] = value
    try {
      // A docked far chat's call opens its sockets on its own dashboard.
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error('Not connected to that Hermes.')
      const matches = () => pinnedHostMatches(host, farHost(event.sender.id) ?? shownHost)
      if (!matches()) throw hostNotShown()
      const socket = await through.openSocket(path, params)
      if (typeof host === 'string' && (!matches() || through !== connectionOf(event.sender.id))) {
        // The connecting WS emits an error when its handshake is cancelled.
        endSocket(socket, PAGE_RELOADED)
        throw hostNotShown()
      }
      // Hermes' speech comes back as binary PCM. Both of its voice sockets can go quiet for a while, so they're pinged.
      const speech = path === SPEAK_STREAM_SOCKET_PATH
      return { ok: true, id: keepLive(event.sender, socket, speech, speech || path === TRANSCRIBE_SOCKET_PATH) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.handle(IPC.pageUrl, (_event, html: unknown, storage: unknown) => pageUrl(html, storage))
  // The asking window's own Hermes: a dashboard window's or a far chat window's, else the one on screen (issue 1823).
  ipcMain.handle(IPC.hostPageKey, event => {
    const host = farHost(event.sender.id) ?? shownHost
    return host ? hostPageKey(host) : null
  })
  ipcMain.handle(IPC.pageServed, (_event, url: unknown) => pageServed(url))
  // From the window that asks: a call's screenshot steps the main window aside, Quick ask's steps itself aside.
  ipcMain.handle(IPC.screenshot, event => captureScreen(BrowserWindow.fromWebContents(event.sender) ?? mainWindow))
  ipcMain.handle(IPC.pickScreenshot, event => pickScreenshot(BrowserWindow.fromWebContents(event.sender) ?? mainWindow, dockPresence))
  ipcMain.handle(IPC.liveOpenMinted, async (event, path: unknown) => {
    if (typeof path !== 'string' || !LIVE_TOKEN_PATHS.some(allowed => path === allowed || path.startsWith(`${allowed}?`)))
      return { ok: false, error: 'Not a live token route.' }
    try {
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error('Not connected to that Hermes.')
      const minted = mintedSocket(await through.http('POST', path, {}, 20_000))
      if (!minted.ok) return minted
      const socket = new WebSocket(minted.url, { maxPayload: 16 * 1024 * 1024, headers: minted.headers, ...through.socketCertificate(minted.url) }) as unknown as WebSocketLike
      return { ok: true, id: keepLive(event.sender, socket), model: minted.model, voice: minted.voice, tokenPlan: minted.tokenPlan === true }
    } catch (error) {
      const code = (error as { code?: unknown }).code
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: typeof code === 'number' ? code : undefined }
    }
  })
  ipcMain.on(IPC.liveSend, (_event, id: unknown, data: unknown) => {
    const socket = typeof id === 'string' ? liveSockets.get(id) : undefined
    if (!socket || socket.readyState !== 1) return
    if (typeof data !== 'string' && !(data instanceof Uint8Array)) return
    // A socket that stopped taking frames: late audio is dropped, and anything else, or dropping for long, closes it (liveBacklog.ts).
    const decision = liveUplinks.get(id as string)?.decide(socket.bufferedAmount, data, performance.now()) ?? liveSendDecision(socket.bufferedAmount, data)
    if (decision === 'drop') return
    if (decision === 'stalled') return liveStalls.get(id as string)?.()
    if (typeof data === 'string') socket.send(data)
    else socket.send(Uint8Array.from(data))
  })
  // A bot's screen: its RFB stream, binary both ways.
  ipcMain.handle(IPC.screenOpen, async (event, path: unknown, ticket: unknown) => {
    if (path !== DISPLAY_SOCKET_PATH || typeof ticket !== 'string' || !ticket) return { ok: false, error: 'Not a screen stream.' }
    try {
      // A far bot's screen window streams from its own dashboard.
      const through = connectionOf(event.sender.id)
      if (!through) throw new Error('Not connected to that Hermes.')
      const socket = await through.openSocket(path, { display_ticket: ticket })
      socket.binaryType = 'arraybuffer'
      return { ok: true, id: keepLive(event.sender, socket, true) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  ipcMain.on(IPC.liveClose, (_event, id: unknown, code: unknown) => {
    const socket = typeof id === 'string' ? liveSockets.get(id) : undefined
    if (!socket) return
    forgetLive(id as string)
    try {
      socket.close(typeof code === 'number' ? code : 1000)
    } catch {
      socket.close()
    }
  })
  ipcMain.on(IPC.windowMinimize, event => BrowserWindow.fromWebContents(event.sender)?.minimize())
  ipcMain.on(IPC.windowToggleMaximize, event => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (!window) return
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  ipcMain.on(IPC.windowClose, event => BrowserWindow.fromWebContents(event.sender)?.close())
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    const url = linkUrlFromArgs(argv)
    if (url) openLinkUrl(url)
    else showWindow()
  })
  // The Mac hands a conduit:// link to the running app, before it's ready too.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const link = linkUrl(url)
    if (!link) return
    if (app.isReady()) openLinkUrl(link)
    else linkInbox.enqueue(link)
  })
  // Conduit opens conduit://link/ invites and conduit://new chats; a run from source names its script too.
  if (process.defaultApp && process.argv.length >= 2) app.setAsDefaultProtocolClient(LINK_SCHEME, process.execPath, [resolve(process.argv[1]!)])
  else app.setAsDefaultProtocolClient(LINK_SCHEME)
  // After every window has closed, so a move or maximize just before Quit is kept too.
  app.on('will-quit', () => {
    saveWindowPlaces()
    flushStorageBackup(true)
    flushComposerDrafts(true)
  })
  app.on('before-quit', () => {
    quitting = true
    callNotices.closeAll()
    flushStorageBackup()
    flushComposerDrafts()
    // Before the windows close, so each chat window is kept with its place (issue 931).
    keepChatWindowsForNextLaunch()
    saveWindowPlaces()
    quickAsk.destroy()
    voiceControl.destroy()
    petWindows.destroy()
    guests.stopAll()
  })
  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
    // On a Mac the driver's service would stay running without Conduit (desktop issue 2401).
    stopDriver()
  })
  app.setAppUserModelId('dev.conduit.desktop')
  registerPageScheme(FILE_SCHEME_PRIVILEGES, HOST_PAGE_PRIVILEGES, WAKE_MODEL_PRIVILEGES, CARD_SCHEME_PRIVILEGES)
  // Before ready, as Chromium needs: acceleration off draws the window in software from the start (desktop#816).
  applyGraphicsChoice()
  watchGraphics(() => send(IPC.graphicsChanged, null))
  // A root installed on this computer covers the dashboard's calls and sockets, as on the phone.
  trustSystemRoots()
  void app.whenReady().then(() => {
    servePages()
    serveCardRuntime()
    serveViewedFiles()
    session.defaultSession.setDisplayMediaRequestHandler(
      (_request, callback) => {
        // Never silently auto-grant a screen where Electron's native picker is unavailable.
        callback({})
      },
      { useSystemPicker: true }
    )
    // The workbench's host pages go to the Hermes their tab was opened on: the one on screen, or a window's own.
    serveHostPages(key => hostPageDashboard(key))
    setLanguage(resolvedLanguage())
    chooseTheme(themeChoice(), false)
    watchNewWindows()
    followInterfaceSize()
    // Every window's text gets the right-click menu: the main window, chat windows, Quick Ask, Bot's Screen.
    app.on('web-contents-created', (_event, contents) => {
      watchEditMenu(contents)
      // Wayland's compositors don't pass global grabs to apps: the window with the keyboard answers the same keys,
      // through the same debounce as a global registration that does work (hotkey.ts).
      contents.on('before-input-event', (event, input) => {
        if (recordingIn) return
        if (voiceControl.handleLocal(input)) return event.preventDefault()
        for (const name of HOTKEY_NAMES) {
          if (hotkeys[name].handleLocal(input)) {
            event.preventDefault()
            break
          }
        }
      })
    })
    registerIpc()
    // CollaborativeIA Studio is opt-in (Eric 2026-12-10): off, none of its services start
    if (studioOn()) void startStudio().catch(e => console.error('CollaborativeIA Studio did not start:', e))
    watchDeviceReports(() => send(IPC.deviceReportsChanged, null))
    createWindow()
    applyAppIcon(appIconChoice())
    if (!isMac || showsMenuBarIcon()) tray.create(appIconChoice())
    for (const name of HOTKEY_NAMES) hotkeys[name].register(hotkeyAccelerator(name))
    showHotkeys()
    startUpdates(state => {
      send(IPC.updateStateChanged, state)
      tray.setUpdate(state.phase === 'ready' ? (state.version ?? null) : null)
    })
    void openSavedHosts()
    // Every owner this computer is a guest of reads on; the long polls rest while the computer sleeps.
    guests.start()
    powerMonitor.on('suspend', () => guests.pause())
    powerMonitor.on('resume', () => guests.resume())
    // The Dock icon brings the hidden window back.
    app.on('activate', () => showWindow())
  })
  // The window only hides, so this comes with Quit; Conduit otherwise lives on in the tray.
  app.on('window-all-closed', () => {
    if (quitting) app.quit()
  })
}

/**
 * The Mac's menu bar, after the phone's: Settings on ⌘,, File > New Chat
 * and Search, View with the chat's text size and ⌘1 to ⌘7 in the rail's order, Chat > Stop, and
 * Help > Keyboard Shortcuts on ⌘/. Windows has no menu bar (the title bar
 * is ours), so the window takes Ctrl and the same keys itself there.
 */
let currentRailSections: RailSection[] = [...DEFAULT_RAIL_SECTIONS]

/** Studio's window when the mode is on; otherwise Settings, on the switch that turns it on. */
function openStudio(productionId?: string): void {
  if (studioOn()) {
    void startStudio()
      .then(() => openStudioWindow(productionId))
      .catch(e => console.error('CollaborativeIA Studio did not start:', e))
    return
  }
  showWindow()
  sendCommand('studio-settings')
}

function railSectionLabel(section: RailSection): string {
  switch (section) {
    case 'bots':
      return t('Agents')
    case 'chats':
      return t('Chats')
    case 'tasks':
      return t('Tasks')
    case 'pulse':
      return t('Pulse')
    case 'artifacts':
      return t('Artifacts')
    case 'inbox':
      return t('Inbox')
    case 'pages':
      return t('Live Pages')
    case 'code':
      return t('Code')
    case 'studio':
      return t('Studio')
    default:
      return t('Needs you')
  }
}

function macMenu(): Menu {
  const command = (action: MenuAction) => () => {
    // A dashboard window in front takes its own commands (New Chat, Search, the sections…); New Window is the main window's.
    const front = BrowserWindow.getFocusedWindow()
    if (action !== 'new-window' && front && !front.isDestroyed() && dashboardPages.has(front.webContents.id)) {
      front.webContents.send(IPC.menu, action)
      return
    }
    showWindow()
    sendCommand(action)
  }
  // The chat's text size goes to the window in front when that is a chat's own window, which sets it for
  // every window; raising the main window over it would take the reader away from the chat (desktop#449).
  const textSize = (action: MenuAction) => () => {
    // A browser page with the keys takes them for its own size, as Cmd + = - 0 do in a browser (desktop issue 1154).
    if (sharedBrowser.browser.zoomFocusedPage(action === 'text-bigger' ? 'in' : action === 'text-smaller' ? 'out' : 'fit')) return
    const front = BrowserWindow.getFocusedWindow()
    // Only a chat's window listens for it: Quick Ask and a Bot's Screen leave it to the main window.
    if (front && chatBrowserWindows.has(front) && !front.isDestroyed()) front.webContents.send(IPC.menu, action)
    else command(action)()
  }
  // Record goes to the composer in front: a chat window's, Quick Ask's, or else the main window's (issue 1173).
  const frontChat = (action: MenuAction) => () => {
    const front = BrowserWindow.getFocusedWindow()
    if (front && !front.isDestroyed() && (chatBrowserWindows.has(front) || quickAsk.owns(front))) front.webContents.send(IPC.menu, action)
    else command(action)()
  }
  // The command palette opens in the window in front: a chat window's own, else the main window's.
  const palette = () => {
    const front = BrowserWindow.getFocusedWindow()
    if (front && !front.isDestroyed() && chatBrowserWindows.has(front)) front.webContents.send(IPC.menu, 'palette')
    else command('palette')()
  }
  // The side panel toggle goes to a chat window in front, whose own header has its panel; else the dashboard or main window's.
  const toggleSidePanel = () => {
    const front = BrowserWindow.getFocusedWindow()
    if (front && !front.isDestroyed() && chatBrowserWindows.has(front)) front.webContents.send(IPC.menu, 'toggle-side-panel')
    else command('toggle-side-panel')()
  }
  const go = currentRailSections.slice(0, DEFAULT_RAIL_SECTIONS.length).map((section, i) => ({
    label: railSectionLabel(section),
    accelerator: i < 9 ? `Cmd+${i + 1}` : undefined,
    click: command(`go-${i + 1}` as MenuAction)
  }))
  const template: MenuItemConstructorOptions[] = [
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: t('Settings'), accelerator: 'Cmd+,', click: command('settings') },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: t('File'),
      submenu: [
        { label: t('New Chat'), accelerator: 'Cmd+N', click: command('new-chat') },
        { label: t('New Window'), accelerator: 'Cmd+Shift+N', click: command('new-window') },
        { label: t('Search'), accelerator: 'Cmd+F', click: command('search') },
        { type: 'separator' },
        { label: t('CollaborativeIA Studio'), click: () => openStudio() },
        { type: 'separator' },
        { role: 'close' }
      ]
    },
    { role: 'editMenu' },
    {
      label: t('View'),
      submenu: [
        { label: t('Command Palette'), accelerator: 'Cmd+K', click: palette },
        { type: 'separator' },
        { label: t('Make Text Bigger'), accelerator: 'Cmd+Plus', click: textSize('text-bigger') },
        { label: t('Make Text Smaller'), accelerator: 'Cmd+-', click: textSize('text-smaller') },
        { label: t('Make Text Normal Size'), accelerator: 'Cmd+0', click: textSize('text-normal') },
        { type: 'separator' },
        { label: t('Show or Hide Sidebar'), accelerator: 'Cmd+\\', click: command('toggle-sidebar') },
        { label: t('Show or Hide Workbench'), accelerator: 'Cmd+B', click: command('toggle-workbench') },
        { label: t('Show or Hide Side Panel'), accelerator: 'Cmd+Shift+B', click: toggleSidePanel },
        { type: 'separator' },
        ...go,
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: t('Chat'),
      submenu: [
        { label: t('Stop'), accelerator: 'Cmd+.', click: command('stop') },
        // The chat in front records: a chat's own window, else the main window's chat (issue 1173).
        { label: t('Record'), accelerator: 'Cmd+Shift+R', click: frontChat('record') }
      ]
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: t('Keyboard Shortcuts'), accelerator: 'Cmd+/', click: command('shortcuts') }]
    }
  ]
  return Menu.buildFromTemplate(template)
}

/**
 * The screen the asking window is on, for a call's screenshot or Quick ask's
 * (the phone's Ask Hermes About Screen): the window steps aside for the
 * capture, then comes back. Null when the system gives no picture (on a Mac,
 * until Screen Recording is allowed for Conduit).
 */
async function captureScreen(win: BrowserWindow | null): Promise<string | null> {
  const display = win ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
  try {
    return await withWindowAside(win, dockPresence, async () => {
      const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: pixelsOf(display) })
      const source = sources.find(s => s.display_id === String(display.id)) ?? sources[0]
      return !source || source.thumbnail.isEmpty() ? null : source.thumbnail.toDataURL()
    })
  } catch {
    return null
  }
}
