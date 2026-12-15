import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { BrowserAsk, BrowserClosed, BrowserGoAhead, BrowserNote, BrowserState } from '../shared/sharedBrowser'
import {
  IPC,
  type AppIconChoice,
  type ConduitApi,
  type ConnectionStatus,
  type GatewayEventMessage,
  type KeptHost,
  type LiveSocketEvent,
  type MenuAction,
  type CallNoticeAction,
  type OpenChatRequest,
  type PairEvent,
  type PhoneSignInEvent,
  type PendingRequest,
  type Platform,
  type RpcOutcome
} from '../shared/ipc'
import { BACKUP_UNREADABLE, cleanBackup, markNonEmptyStorage, restoreStorage } from '../shared/storageBackup'

// Before the page's scripts read it: local storage that came up empty gets the copy back (shared/storageBackup.ts).
// A copy that's there but couldn't be read leaves the store alone, but a non-empty one is marked so a removed value isn't put back next launch.
try {
  const backup: unknown = ipcRenderer.sendSync(IPC.storageBackup)
  if (backup === BACKUP_UNREADABLE) markNonEmptyStorage(window.localStorage, () => crypto.randomUUID())
  else restoreStorage(window.localStorage, cleanBackup(backup), () => crypto.randomUUID())
} catch {
  // No storage in this frame: nothing to restore.
}

/**
 * One ipcRenderer listener per channel, fanned out to every subscriber: many
 * screens stay mounted and each listens for gateway events, which would pass
 * EventEmitter's limit of 10 listeners and warn of a leak that isn't one.
 */
const fanouts = new Map<string, Set<(value: unknown) => void>>()

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  let subscribers = fanouts.get(channel)
  if (!subscribers) {
    const set = new Set<(value: unknown) => void>()
    subscribers = set
    fanouts.set(channel, set)
    ipcRenderer.on(channel, (_event: IpcRendererEvent, value: unknown) => {
      // A subscriber that unsubscribes (or throws) mid-dispatch leaves the rest unaffected.
      for (const subscriber of [...set]) {
        try {
          subscriber(value)
        } catch (e) {
          console.error(e)
        }
      }
    })
  }
  // Its own wrapper, so the same function subscribed twice is called twice and unsubscribed once each.
  const subscriber = (value: unknown) => listener(value as T)
  subscribers.add(subscriber)
  return () => {
    subscribers.delete(subscriber)
  }
}

class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number
  ) {
    super(message)
    this.name = 'RpcError'
  }
}

const api: ConduitApi = {
  platform: process.platform as Platform,
  systemVersion: process.getSystemVersion(),
  language: ipcRenderer.sendSync(IPC.language) as ConduitApi['language'],
  setLanguage: choice => ipcRenderer.send(IPC.setLanguage, choice),
  theme: ipcRenderer.sendSync(IPC.theme) as ConduitApi['theme'],
  setTheme: choice => ipcRenderer.send(IPC.setTheme, choice),
  saveStorage: backup => ipcRenderer.send(IPC.saveStorage, backup),
  composerDrafts: () => ipcRenderer.sendSync(IPC.composerDrafts) as ReturnType<NonNullable<ConduitApi['composerDrafts']>>,
  changeComposerDrafts: changes => ipcRenderer.sendSync(IPC.changeComposerDrafts, changes) as ReturnType<NonNullable<ConduitApi['changeComposerDrafts']>>,
  claimRestartAsk: host => ipcRenderer.sendSync(IPC.restartAsk, host) as boolean,
  releaseRestartAsk: host => ipcRenderer.send(IPC.releaseRestartAsk, host),
  appIcon: ipcRenderer.sendSync(IPC.appIcon) as ConduitApi['appIcon'],
  setAppIcon: choice => ipcRenderer.send(IPC.setAppIcon, choice),
  onAppIcon: listener => listen<AppIconChoice>(IPC.setAppIcon, listener),
  appLock: () => ipcRenderer.invoke(IPC.appLock),
  setAppLock: on => ipcRenderer.invoke(IPC.setAppLock, on),
  askHostAtLaunch: () => ipcRenderer.invoke(IPC.askHost),
  setAskHostAtLaunch: on => ipcRenderer.invoke(IPC.setAskHost, on),
  studioOn: () => ipcRenderer.invoke(IPC.studioOn),
  setStudioOn: on => ipcRenderer.invoke(IPC.setStudioOn, on),
  workbenchOn: () => ipcRenderer.invoke(IPC.workbenchOn),
  setWorkbenchOn: on => ipcRenderer.invoke(IPC.setWorkbenchOn, on),
  onWorkbenchChanged: listener => listen<boolean>(IPC.workbenchChanged, listener),
  hideDock: () => ipcRenderer.invoke(IPC.hideDock),
  setHideDock: on => ipcRenderer.invoke(IPC.setHideDock, on),
  graphics: () => ipcRenderer.invoke(IPC.graphics),
  setGraphics: on => ipcRenderer.invoke(IPC.setGraphics, on),
  restartApp: () => ipcRenderer.send(IPC.restartApp),
  wake: {
    models: () => ipcRenderer.invoke(IPC.wakeModels),
    download: lang => ipcRenderer.invoke(IPC.wakeDownload, lang),
    cancelDownload: () => ipcRenderer.send(IPC.wakeCancel),
    remove: () => ipcRenderer.invoke(IPC.wakeRemove),
    modelCopy: () => ipcRenderer.invoke(IPC.wakeModelCopy),
    onModels: listener => listen(IPC.wakeModelsChanged, listener),
    listen: phrases => ipcRenderer.send(IPC.wakeListen, phrases),
    onHeard: listener => listen(IPC.wakeHeard, listener),
    onListener: listener => listen(IPC.wakeListener, listener)
  },
  deviceReports: () => ipcRenderer.invoke(IPC.deviceReports),
  sendDeviceReports: ids => ipcRenderer.invoke(IPC.sendDeviceReports, ids),
  declineDeviceReports: ids => ipcRenderer.invoke(IPC.declineDeviceReports, ids),
  onDeviceReports: listener => listen<void>(IPC.deviceReportsChanged, () => listener()),
  onGraphics: listener => listen<void>(IPC.graphicsChanged, () => listener()),
  updates: {
    state: () => ipcRenderer.invoke(IPC.updateState),
    check: () => ipcRenderer.invoke(IPC.checkForUpdates),
    download: () => ipcRenderer.invoke(IPC.downloadUpdate),
    install: () => ipcRenderer.send(IPC.installUpdate),
    setAuto: on => ipcRenderer.invoke(IPC.setAutoUpdate, on),
    onState: listener => listen(IPC.updateStateChanged, listener)
  },
  loginItem: {
    state: () => ipcRenderer.invoke(IPC.loginItem),
    set: on => ipcRenderer.invoke(IPC.setLoginItem, on),
    openSystemSettings: () => ipcRenderer.send(IPC.openStartupSettings)
  },
  thisComputer: {
    state: () => ipcRenderer.invoke(IPC.thisComputerState),
    set: change => ipcRenderer.invoke(IPC.thisComputerSet, change),
    stop: () => ipcRenderer.send(IPC.thisComputerStop),
    onState: listener => listen(IPC.thisComputerChanged, listener)
  },
  pcControl: {
    state: () => ipcRenderer.invoke(IPC.pcControlState),
    set: change => ipcRenderer.invoke(IPC.pcControlSet, change),
    install: () => ipcRenderer.invoke(IPC.pcControlInstall),
    deleteDriver: () => ipcRenderer.invoke(IPC.pcControlDelete),
    ask: request => ipcRenderer.invoke(IPC.pcControlAsk, request),
    closeAsk: session => ipcRenderer.send(IPC.pcControlCloseAsk, session),
    run: request => ipcRenderer.invoke(IPC.pcControlRun, request),
    stoppedElsewhere: () => ipcRenderer.send(IPC.pcControlStoppedElsewhere),
    stop: () => ipcRenderer.send(IPC.pcControlStop),
    onState: listener => listen(IPC.pcControlChanged, listener),
    onStopped: listener => listen<void>(IPC.pcControlStopped, () => listener())
  },
  unlock: () => ipcRenderer.invoke(IPC.unlock),
  probe: (url, headers) => ipcRenderer.invoke(IPC.probe, url, headers),
  checkCertificate: url => ipcRenderer.invoke(IPC.checkCertificate, url),
  saveCertificate: url => ipcRenderer.invoke(IPC.saveCertificate, url),
  saveHostFile: (path, profile) => ipcRenderer.invoke(IPC.saveHostFile, path, profile),
  hostIsThisComputer: () => ipcRenderer.invoke(IPC.hostIsThisComputer),
  pickLocalFolder: () => ipcRenderer.invoke(IPC.pickLocalFolder),
  pickBackground: (forBot?: boolean) => ipcRenderer.invoke(IPC.pickBackground, forBot === true),
  removeBackground: (version?: number) => ipcRenderer.invoke(IPC.removeBackground, version),
  hasBackground: (version?: number) => ipcRenderer.invoke(IPC.hasBackground, version),
  copyBackground: () => ipcRenderer.invoke(IPC.copyBackground),
  pruneBackgrounds: (keep: number[]) => ipcRenderer.invoke(IPC.pruneBackgrounds, keep),
  pathLinkMenu: at => ipcRenderer.invoke(IPC.pathLinkMenu, at),
  showOnComputer: path => ipcRenderer.invoke(IPC.showOnComputer, path),
  viewHostFile: (path, profile, ticket) => ipcRenderer.invoke(IPC.viewHostFile, path, profile, ticket),
  cancelViewHostFile: ticket => ipcRenderer.send(IPC.cancelViewHostFile, ticket),
  viewStagedFile: (name, mime, base64) => ipcRenderer.invoke(IPC.viewStagedFile, name, mime, base64),
  openHostPageInBrowser: (path, profile, where) => ipcRenderer.invoke(IPC.openHostPageInBrowser, path, profile, where),
  linksOpenIn: () => ipcRenderer.invoke(IPC.linksOpenIn),
  setLinksOpenIn: where => ipcRenderer.invoke(IPC.setLinksOpenIn, where),
  saveBytes: (name, bytes) => ipcRenderer.invoke(IPC.saveBytes, name, bytes),
  copyImage: bytes => ipcRenderer.invoke(IPC.copyImage, bytes),
  saveKanbanAttachment: (id, board, filename) => ipcRenderer.invoke(IPC.saveKanbanAttachment, id, board, filename),
  saveChatExport: (id, profile, title) => ipcRenderer.invoke(IPC.saveChatExport, id, profile, title),
  signIn: request => ipcRenderer.invoke(IPC.signIn, request),
  cancelSignIn: () => ipcRenderer.invoke(IPC.cancelSignIn),
  editHost: (from, request) => ipcRenderer.invoke(IPC.editHost, from, request),
  signOut: () => ipcRenderer.invoke(IPC.signOut),
  switchHost: (url: string) => ipcRenderer.invoke(IPC.switchHost, url),
  removeHost: (url: string) => ipcRenderer.invoke(IPC.removeHost, url),
  status: () => ipcRenderer.invoke(IPC.status),
  keptHosts: () => ipcRenderer.invoke(IPC.keptHosts),
  onKeptHosts: listener => listen<KeptHost[]>(IPC.keptHostsChanged, listener),
  onKeptChatsChanged: listener => listen<string>(IPC.keptChatsChanged, listener),
  setCombined: (url, on) => ipcRenderer.invoke(IPC.setCombined, url, on),
  renameHost: (url, name) => ipcRenderer.invoke(IPC.renameHost, url, name),
  keptHttp: (url, path, method, body) => ipcRenderer.invoke(IPC.keptHttp, url, path, method, body),
  keptRpc: (url, method, params) => ipcRenderer.invoke(IPC.keptRpc, url, method, params),
  reconnect: () => ipcRenderer.invoke(IPC.reconnect),
  async rpc<T>(method: string, params?: Record<string, unknown>) {
    const outcome = (await ipcRenderer.invoke(IPC.rpc, method, params)) as RpcOutcome<T>
    if (!outcome.ok) throw new RpcError(outcome.error, outcome.code)
    return outcome.result
  },
  async http<T>(method: string, path: string, body?: unknown) {
    const outcome = (await ipcRenderer.invoke(IPC.http, method, path, body)) as RpcOutcome<T>
    if (!outcome.ok) throw new RpcError(outcome.error, outcome.code)
    return outcome.result
  },
  rpcOutcome: (method, params, host) => ipcRenderer.invoke(IPC.rpc, method, params, host),
  httpOutcome: (method, path, body, timeoutMs, host, ticket) => ipcRenderer.invoke(IPC.http, method, path, body, timeoutMs, host, ticket),
  httpCancel: ticket => ipcRenderer.send(IPC.httpCancel, ticket),
  pluginRelease: () => ipcRenderer.invoke(IPC.pluginRelease),
  liveOpen: (path, query) => ipcRenderer.invoke(IPC.liveOpen, path, query),
  liveOpenMinted: path => ipcRenderer.invoke(IPC.liveOpenMinted, path),
  pageUrl: (html, storage) => ipcRenderer.invoke(IPC.pageUrl, html, storage),
  hostPageKey: () => ipcRenderer.invoke(IPC.hostPageKey),
  pageServed: url => ipcRenderer.invoke(IPC.pageServed, url),
  screenshot: () => ipcRenderer.invoke(IPC.screenshot),
  liveSend: (id, data) => ipcRenderer.send(IPC.liveSend, id, data),
  screenOpen: (path, ticket) => ipcRenderer.invoke(IPC.screenOpen, path, ticket),
  liveClose: (id, code) => ipcRenderer.send(IPC.liveClose, id, code),
  onLive: listener => listen<LiveSocketEvent>(IPC.liveEvent, listener),
  pairStart: () => ipcRenderer.invoke(IPC.pairStart),
  pairConfirm: () => ipcRenderer.invoke(IPC.pairConfirm),
  pairCancel: () => ipcRenderer.invoke(IPC.pairCancel),
  onPair: listener => listen<PairEvent>(IPC.pairEvent, listener),
  phoneSignInStart: () => ipcRenderer.invoke(IPC.phoneSignInStart),
  phoneSignInSend: urls => ipcRenderer.invoke(IPC.phoneSignInSend, urls),
  phoneSignInCancel: () => ipcRenderer.invoke(IPC.phoneSignInCancel),
  onPhoneSignIn: listener => listen<PhoneSignInEvent>(IPC.phoneSignInEvent, listener),
  onStatus: listener => listen<ConnectionStatus>(IPC.statusChanged, listener),
  onEvent: listener => listen<GatewayEventMessage>(IPC.event, listener),
  requests: () => ipcRenderer.invoke(IPC.requests),
  onRequests: listener => listen<PendingRequest[]>(IPC.requestsChanged, listener),
  answerRequest: (id, result) => ipcRenderer.invoke(IPC.answerRequest, id, result),
  dismissRequest: id => ipcRenderer.invoke(IPC.dismissRequest, id),
  notified: () => ipcRenderer.send(IPC.notified),
  setWaiting: count => ipcRenderer.send(IPC.setWaiting, count),
  setBadge: (count, image) => ipcRenderer.send(IPC.setBadge, count, image),
  openChat: chat => ipcRenderer.send(IPC.openChat, chat),
  onOpenChat: listener => listen<OpenChatRequest>(IPC.openChat, listener),
  openChatWindow: chat => ipcRenderer.invoke(IPC.openChatWindow, chat),
  openDashboardWindow: url => ipcRenderer.invoke(IPC.openDashboardWindow, url),
  toMainWindow: action => ipcRenderer.send(IPC.toMainWindow, action),
  setCalling: calling => ipcRenderer.send(IPC.pageCalling, calling),
  onWindowsBadge: listener => listen<number>(IPC.windowsBadge, listener),
  pageWatched: () => ipcRenderer.invoke(IPC.pageWatched),
  computerInUse: () => ipcRenderer.invoke(IPC.computerInUse),
  dockedToPane: message => ipcRenderer.sendToHost(IPC.dockedToPane, message),
  onDockedShown: listener => listen<boolean>(IPC.dockedShown, listener),
  closeChatWindows: ids => ipcRenderer.send(IPC.closeChatWindows, ids),
  chatWindows: () => ipcRenderer.invoke(IPC.chatWindows),
  chatWindowOnTop: () => ipcRenderer.invoke(IPC.chatWindowOnTop),
  setChatWindowOnTop: on => ipcRenderer.invoke(IPC.setChatWindowOnTop, on),
  chatWindowOf: (sessionId, show, storedIds) => ipcRenderer.invoke(IPC.chatWindowOf, sessionId, show === true, storedIds ? [...storedIds] : []),
  onChatWindows: listener => listen<string[]>(IPC.chatWindowsChanged, listener),
  chatWindowNotReopened: (title, reason) => ipcRenderer.send(IPC.chatWindowNotReopened, title, reason),
  onChatWindowsNotReopened: listener => listen<{ title: string; reason: string }[]>(IPC.chatWindowsNotReopened, listener),
  chatWindowGone: (id, host) => ipcRenderer.send(IPC.chatWindowGone, id, host),
  onChatGone: listener => listen<{ id: string; host?: string }>(IPC.chatGone, listener),
  reopenChatWindows: () => ipcRenderer.invoke(IPC.reopenChatWindows),
  setReopenChatWindows: on => ipcRenderer.invoke(IPC.setReopenChatWindows, on),
  browser: {
    state: key => ipcRenderer.invoke(IPC.browserState, key),
    onState: listener => listen<BrowserState>(IPC.browserStateChanged, listener),
    command: (key, command) => ipcRenderer.send(IPC.browserCommand, key, command),
    present: (key, place, botName) => ipcRenderer.send(IPC.browserPresent, key, place, botName),
    claim: key => ipcRenderer.send(IPC.browserClaim, key),
    frameAt: (frameId, at) => ipcRenderer.send(IPC.browserFrameAt, frameId, at),
    onHere: listener => listen<{ key: string; here: boolean }>(IPC.browserHere, listener),
    onStill: listener => listen<{ key: string; picture: string | null }>(IPC.browserStill, listener),
    onFocusAddress: listener => listen<string>(IPC.browserFocusAddress, listener),
    openWindow: bot => ipcRenderer.send(IPC.browserOpenWindow, bot),
    closeWindow: key => ipcRenderer.send(IPC.browserCloseWindow, key),
    onAsk: listener => listen<BrowserAsk>(IPC.browserAsk, listener),
    onReveal: listener => listen<string>(IPC.browserReveal, listener),
    onClosed: listener => listen<BrowserClosed>(IPC.browserClosed, listener),
    noteChat: chat => ipcRenderer.send(IPC.browserChat, chat),
    viewing: key => ipcRenderer.invoke(IPC.browserViewing, key),
    voice: ask => ipcRenderer.invoke(IPC.browserVoice, ask),
    clear: key => ipcRenderer.invoke(IPC.browserClear, key),
    signinSources: () => ipcRenderer.invoke(IPC.browserSigninSources),
    copySignins: (key, from) => ipcRenderer.invoke(IPC.browserCopySignins, key, from),
    guard: key => ipcRenderer.invoke(IPC.browserGuard, key),
    setGuardLevel: (key, level) => ipcRenderer.invoke(IPC.browserGuardLevel, key, level),
    forgetAllowance: (key, site, kind) => ipcRenderer.invoke(IPC.browserGuardForget, key, site, kind),
    onGoAhead: listener => listen<BrowserGoAhead>(IPC.browserGoAhead, listener),
    vaultMenu: key => ipcRenderer.send(IPC.browserVaultMenu, key),
    zoomMenu: key => ipcRenderer.send(IPC.browserZoomMenu, key),
    onNote: listener => listen<BrowserNote>(IPC.browserNote, listener)
  },
  openScreenWindow: screen => ipcRenderer.send(IPC.openScreenWindow, screen),
  screenWindows: () => ipcRenderer.invoke(IPC.screenWindows),
  onScreenWindows: listener => listen<string[]>(IPC.screenWindowsChanged, listener),
  noteScreenViewer: (profile, viewerId, holds) => ipcRenderer.send(IPC.noteScreenViewer, profile, viewerId, holds),
  hideQuickAsk: () => ipcRenderer.send(IPC.hideQuickAsk),
  copyText: text => ipcRenderer.send(IPC.copyText, text),
  setQuickAskExpanded: expanded => ipcRenderer.send(IPC.quickAskExpanded, expanded),
  onQuickAskShown: listener => listen<void>(IPC.quickAskShown, () => listener()),
  hotkey: which => ipcRenderer.invoke(IPC.hotkey, which),
  setHotkey: (which, accelerator) => ipcRenderer.invoke(IPC.setHotkey, which, accelerator),
  setHotkeyRecording: on => ipcRenderer.send(IPC.hotkeyRecording, on),
  noteWindowCall: calling => ipcRenderer.send(IPC.windowCall, calling),
  onWindowCall: listener => listen<boolean>(IPC.windowCall, calling => listener(calling === true)),
  askWindowCall: () => ipcRenderer.send(IPC.windowCallState),
  endWindowCall: () => ipcRenderer.send(IPC.endWindowCall),
  noteCallWindowChat: storedId => ipcRenderer.send(IPC.callWindowChat, storedId),
  onMenu: listener => listen<MenuAction>(IPC.menu, listener),
  onNavigateBack: listener => listen<void>(IPC.navigateBack, () => listener()),
  naturalScroll: () => ipcRenderer.invoke(IPC.naturalScroll),
  setRailSections: sections => ipcRenderer.send(IPC.setRailSections, [...sections]),
  openStudio: productionId => ipcRenderer.send(IPC.openStudio, typeof productionId === 'string' ? productionId : undefined),
  studioBeside: (host, profile) => ipcRenderer.invoke(IPC.studioBeside, host, profile),
  studioBesideNote: (id, note) => ipcRenderer.invoke(IPC.studioBesideNote, id, note),
  onStudioBesideChanged: listener => listen<string>(IPC.studioBesideChanged, listener),
  takeLinkUrl: () => ipcRenderer.invoke(IPC.takeLinkUrl),
  onLinkUrl: listener => listen<string>(IPC.linkUrl, listener),
  callNotice: {
    show: notice => ipcRenderer.send(IPC.callNoticeShow, notice),
    close: id => ipcRenderer.send(IPC.callNoticeClose, id),
    onAction: listener => listen<CallNoticeAction>(IPC.callNoticeAction, listener)
  },
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    show: () => ipcRenderer.send(IPC.windowShow)
  }
}

contextBridge.exposeInMainWorld('conduit', api)
