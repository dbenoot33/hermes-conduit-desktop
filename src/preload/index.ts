import { pendingInbox } from './listenPending'
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { BrowserAsk, BrowserAwayTask, BrowserClosed, BrowserGoAhead, BrowserNote, BrowserState } from '../shared/sharedBrowser'
import {
  IPC,
  type AppIconChoice,
  type ConduitApi,
  type ConnectionStatus,
  type DockedCallStart,
  type GatewayEventMessage,
  type KeptHost,
  type LiveSocketEvent,
  type MenuAction,
  type CallNoticeAction,
  type OpenChatRequest,
  type PageNoticeEvent,
  type PairEvent,
  type PhoneSignInEvent,
  type PendingRequest,
  type Platform,
  type RpcOutcome
} from '../shared/ipc'
import type { PetOut, PetOutAction } from '../shared/petWindows'
import type { GuestRevokedNotice } from '../shared/guestTypes'
import type { DraftChange } from '../shared/composerDrafts'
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

// The pending channels keep their state across subscriptions: a link taken for a host whose Shell unmounted
// meanwhile is held for that host's next Shell and never handed to the stale one (listenPending.ts).
const pendingInvites = pendingInbox<string>(() => ipcRenderer.invoke(IPC.guestTakeInvite))
const pendingRevoked = pendingInbox<GuestRevokedNotice>(() => ipcRenderer.invoke(IPC.guestTakeRevoked))
const pendingLinks = pendingInbox<string>(() => ipcRenderer.invoke(IPC.takeLinkUrl))
// A held link whose host is gone (removed, or saved at another address) can never mount again: drop it when the
// host list changes, instead of keeping it until the window closes.
listen<ConnectionStatus>(IPC.statusChanged, status => {
  if (!status.hosts) return
  const urls = new Set(status.hosts.map(h => h.url))
  pendingLinks.prune(scope => urls.has(scope))
})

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
  hasScreenPicker: process.platform === 'darwin' && Number(process.getSystemVersion?.().split('.')[0] ?? 0) >= 15,
  systemVersion: process.getSystemVersion(),
  language: ipcRenderer.sendSync(IPC.language) as ConduitApi['language'],
  setLanguage: choice => ipcRenderer.send(IPC.setLanguage, choice),
  theme: ipcRenderer.sendSync(IPC.theme) as ConduitApi['theme'],
  setTheme: choice => ipcRenderer.send(IPC.setTheme, choice),
  saveStorage: backup => ipcRenderer.send(IPC.saveStorage, backup),
  composerDrafts: () => ipcRenderer.sendSync(IPC.composerDrafts) as ReturnType<NonNullable<ConduitApi['composerDrafts']>>,
  changeComposerDrafts: changes => ipcRenderer.sendSync(IPC.changeComposerDrafts, changes) as ReturnType<NonNullable<ConduitApi['changeComposerDrafts']>>,
  onComposerDraftsChanged: listener => listen<DraftChange[]>(IPC.composerDraftsChanged, listener),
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
  studioEncoder: () => ipcRenderer.invoke(IPC.studioEncoder),
  setStudioEncoder: preference => ipcRenderer.invoke(IPC.setStudioEncoder, preference),
  workbenchOn: () => ipcRenderer.invoke(IPC.workbenchOn),
  setWorkbenchOn: on => ipcRenderer.invoke(IPC.setWorkbenchOn, on),
  onWorkbenchChanged: listener => listen<boolean>(IPC.workbenchChanged, listener),
  hideDock: () => ipcRenderer.invoke(IPC.hideDock),
  setHideDock: on => ipcRenderer.invoke(IPC.setHideDock, on),
  menuBarIcon: () => ipcRenderer.invoke(IPC.menuBarIcon),
  setMenuBarIcon: on => ipcRenderer.invoke(IPC.setMenuBarIcon, on),
  graphics: () => ipcRenderer.invoke(IPC.graphics),
  setGraphics: on => ipcRenderer.invoke(IPC.setGraphics, on),
  restartApp: () => ipcRenderer.send(IPC.restartApp),
  interfaceSize: () => ipcRenderer.invoke(IPC.interfaceSize),
  setInterfaceSize: size => ipcRenderer.invoke(IPC.setInterfaceSize, size),
  onInterfaceSize: listener => listen<number>(IPC.interfaceSizeChanged, listener),
  wake: {
    guestListen: (id, action) => ipcRenderer.send(IPC.guestListen, id, action),
    onGuestHeard: listener => listen(IPC.guestHeard, listener),
    models: installedOnly => ipcRenderer.invoke(IPC.wakeModels, installedOnly),
    download: (lang, callId) => ipcRenderer.invoke(IPC.wakeDownload, lang, callId),
    cancelDownload: callId => ipcRenderer.send(IPC.wakeCancel, callId),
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
    talk: request => ipcRenderer.invoke(IPC.pcControlTalk, request),
    stoppedElsewhere: () => ipcRenderer.send(IPC.pcControlStoppedElsewhere),
    stop: () => ipcRenderer.send(IPC.pcControlStop),
    onState: listener => listen(IPC.pcControlChanged, listener),
    onStopped: listener => listen<void>(IPC.pcControlStopped, () => listener())
  },
  unlock: () => ipcRenderer.invoke(IPC.unlock),
  probe: (url, headers, certificate, editing) => ipcRenderer.invoke(IPC.probe, url, headers, certificate, editing),
  readClientCertificate: (files, passphrase) => ipcRenderer.invoke(IPC.readClientCertificate, files, passphrase),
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
  viewStagedFile: (name, mime, base64, ticket) => ipcRenderer.invoke(IPC.viewStagedFile, name, mime, base64, ticket),
  openHostPageInBrowser: (path, profile, where) => ipcRenderer.invoke(IPC.openHostPageInBrowser, path, profile, where),
  linksOpenIn: () => ipcRenderer.invoke(IPC.linksOpenIn),
  setLinksOpenIn: where => ipcRenderer.invoke(IPC.setLinksOpenIn, where),
  saveBytes: (name, bytes) => ipcRenderer.invoke(IPC.saveBytes, name, bytes),
  cardPicture: (html, width) => ipcRenderer.invoke(IPC.cardPicture, html, width),
  prepareSlidePdf: source => ipcRenderer.invoke(IPC.prepareSlidePdf, source),
  previewSlidePdf: (id, index) => ipcRenderer.invoke(IPC.previewSlidePdf, id, index),
  saveSlidePdf: id => ipcRenderer.invoke(IPC.saveSlidePdf, id),
  cancelSlidePdf: id => ipcRenderer.invoke(IPC.cancelSlidePdf, id),
  copyImage: bytes => ipcRenderer.invoke(IPC.copyImage, bytes),
  saveKanbanAttachment: (id, board, filename) => ipcRenderer.invoke(IPC.saveKanbanAttachment, id, board, filename),
  saveChatExport: (id, profile, title) => ipcRenderer.invoke(IPC.saveChatExport, id, profile, title),
  signIn: request => ipcRenderer.invoke(IPC.signIn, request),
  cancelSignIn: (attemptId, waitingOnly) => ipcRenderer.invoke(IPC.cancelSignIn, attemptId, waitingOnly),
  cloudStatus: read => ipcRenderer.invoke(IPC.cloudStatus, read),
  cloudSignIn: () => ipcRenderer.invoke(IPC.cloudSignIn),
  cloudCancelSignIn: () => ipcRenderer.invoke(IPC.cloudCancelSignIn),
  cloudSignOut: () => ipcRenderer.invoke(IPC.cloudSignOut),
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
  keptHttp: (url, path, method, body, timeoutMs) => ipcRenderer.invoke(IPC.keptHttp, url, path, method, body, timeoutMs),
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
  httpOutcome: async (method, path, body, timeoutMs, host, ticket) => {
    if (typeof body !== 'function') return ipcRenderer.invoke(IPC.http, method, path, body, timeoutMs, host, ticket)
    // Keep the renderer callback in this frame, never serialize it or freeze
    // a memory-bearing body while main waits for a credential or retry.
    const id = crypto.randomUUID()
    const stop = listen<{ ticket: string; attempt: string }>(IPC.voiceHttpBody, request => {
      if (request.ticket !== id) return
      try {
        ipcRenderer.send(IPC.voiceHttpBody, request.attempt, body())
      } catch {
        ipcRenderer.send(IPC.voiceHttpBody, request.attempt, null)
      }
    })
    try {
      return await ipcRenderer.invoke(IPC.http, method, path, undefined, timeoutMs, host, ticket, id)
    } finally {
      stop()
    }
  },
  httpCancel: ticket => ipcRenderer.send(IPC.httpCancel, ticket),
  pluginRelease: () => ipcRenderer.invoke(IPC.pluginRelease),
  liveOpen: (path, query, host) => ipcRenderer.invoke(IPC.liveOpen, path, query, host),
  liveOpenMinted: path => ipcRenderer.invoke(IPC.liveOpenMinted, path),
  pageUrl: (html, storage) => ipcRenderer.invoke(IPC.pageUrl, html, storage),
  hostPageKey: () => ipcRenderer.invoke(IPC.hostPageKey),
  pageServed: url => ipcRenderer.invoke(IPC.pageServed, url),
  screenshot: () => ipcRenderer.invoke(IPC.screenshot),
  pickScreenshot: () => ipcRenderer.invoke(IPC.pickScreenshot),
  liveSend: (id, data) => ipcRenderer.send(IPC.liveSend, id, data),
  screenOpen: (path, ticket) => ipcRenderer.invoke(IPC.screenOpen, path, ticket),
  liveClose: (id, code) => ipcRenderer.send(IPC.liveClose, id, code),
  onLive: listener => listen<LiveSocketEvent>(IPC.liveEvent, listener),
  guest: {
    available: () => ipcRenderer.invoke(IPC.guestAvailable),
    owners: () => ipcRenderer.invoke(IPC.guestOwners),
    readInvite: text => ipcRenderer.invoke(IPC.guestReadInvite, text),
    join: text => ipcRenderer.invoke(IPC.guestJoin, text),
    resetUnreadable: () => ipcRenderer.invoke(IPC.guestResetUnreadable),
    turns: owner => ipcRenderer.invoke(IPC.guestTurns, owner),
    classicGrant: (owner, bot) => ipcRenderer.invoke(IPC.guestClassicGrant, owner, bot),
    classicSend: (owner, chat, bot, text, marker) => ipcRenderer.invoke(IPC.guestClassicSend, owner, chat, bot, text, marker),
    liveStart: (owner, call, bot, marker, offer) => ipcRenderer.invoke(IPC.guestLiveStart, owner, call, bot, marker, offer),
    liveOn: (owner, call) => ipcRenderer.invoke(IPC.guestLiveOn, owner, call),
    liveEnd: (owner, call) => ipcRenderer.invoke(IPC.guestLiveEnd, owner, call),
    liveSend: (owner, chat, bot, text, marker, call, delegation) =>
      ipcRenderer.invoke(IPC.guestLiveSend, owner, chat, bot, text, marker, call, delegation),
    onLiveOver: listener => listen(IPC.guestLiveOver, listener),
    bots: owner => ipcRenderer.invoke(IPC.guestBots, owner),
    chats: (owner, bot) => ipcRenderer.invoke(IPC.guestChats, owner, bot),
    page: (owner, chat, before) => ipcRenderer.invoke(IPC.guestPage, owner, chat, before),
    send: (owner, chat, bot, text, retryOf, uploads, voice, sendId) =>
      ipcRenderer.invoke(IPC.guestSend, owner, chat, bot, text, retryOf ?? null, uploads ?? [], voice ?? null, sendId ?? null),
    cancelSend: (owner, sendId) => ipcRenderer.invoke(IPC.guestCancelSend, owner, sendId),
    stage: (owner, name, mime, base64, to) => ipcRenderer.invoke(IPC.guestStage, owner, name, mime, base64, to ?? null),
    staged: (owner, chat, bot) => ipcRenderer.invoke(IPC.guestStaged, owner, chat, bot),
    moveStaged: (owner, uploads, chat, bot) => ipcRenderer.invoke(IPC.guestMoveStaged, owner, uploads, chat, bot),
    unstage: (owner, upload) => ipcRenderer.invoke(IPC.guestUnstage, owner, upload),
    file: (owner, file) => ipcRenderer.invoke(IPC.guestFile, owner, file),
    avatar: (owner, bot) => ipcRenderer.invoke(IPC.guestAvatar, owner, bot),
    saveFile: (owner, file) => ipcRenderer.invoke(IPC.guestSaveFile, owner, file),
    setNotify: (owner, on) => ipcRenderer.invoke(IPC.guestSetNotify, owner, on),
    reminders: (owner, action, id) => ipcRenderer.invoke(IPC.guestReminders, owner, action ?? 'list', id ?? null),
    dismissReminder: (owner, id) => ipcRenderer.invoke(IPC.guestDismissReminder, owner, id),
    stop: (owner, turn) => ipcRenderer.invoke(IPC.guestStop, owner, turn),
    answer: (owner, turn, prompt, choice) => ipcRenderer.invoke(IPC.guestAnswer, owner, turn, prompt, choice),
    sync: (owner, turn, after) => ipcRenderer.invoke(IPC.guestSync, owner, turn, after),
    leave: owner => ipcRenderer.invoke(IPC.guestLeave, owner),
    onTurn: listener => listen(IPC.guestTurn, listener),
    onReminder: listener => listen(IPC.guestReminder, listener),
    settleRing: (owner, id, did) => ipcRenderer.invoke(IPC.guestRing, owner, id, did),
    onRingOver: listener => listen(IPC.guestRingOver, listener),
    callOn: () => ipcRenderer.invoke(IPC.guestCallOn),
    onRevoked: listener => pendingRevoked(wake => listen(IPC.guestRevoked, wake), listener),
    onOwners: listener => listen<void>(IPC.guestOwnersChanged, () => listener()),
    onInvite: listener => pendingInvites(wake => listen(IPC.guestInvite, wake), listener),
    onSendProgress: listener => listen(IPC.guestSendProgress, listener),
    onStaged: listener => listen<string>(IPC.guestStagedChanged, listener),
  },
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
  setGuestCalling: calling => ipcRenderer.send(IPC.guestCalling, calling),
  onWindowsBadge: listener => listen<number>(IPC.windowsBadge, listener),
  pageWatched: () => ipcRenderer.invoke(IPC.pageWatched),
  computerInUse: () => ipcRenderer.invoke(IPC.computerInUse),
  dockedToPane: message => ipcRenderer.sendToHost(IPC.dockedToPane, message),
  onDockedCallStart: listener => listen<DockedCallStart>(IPC.dockedCallStart, listener),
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
    away: () => ipcRenderer.invoke(IPC.browserAway),
    onAway: listener => listen<BrowserAwayTask[]>(IPC.browserAway, listener),
    showAway: key => ipcRenderer.send(IPC.browserShowAway, key),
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
  quickAskAim: () => ipcRenderer.invoke(IPC.quickAskAim),
  quickAskWords: () => ipcRenderer.invoke(IPC.quickAskWords),
  voiceControl: {
    ready: () => ipcRenderer.send(IPC.voiceControlReady),
    needs: needs => ipcRenderer.invoke(IPC.voiceControlNeeds, needs),
    scroll: text => ipcRenderer.invoke(IPC.voiceControlScroll, text),
    stopScroll: () => ipcRenderer.send(IPC.voiceControlStopScroll),
    send: words => ipcRenderer.invoke(IPC.voiceControlSend, words),
    onPress: listener => listen(IPC.voiceControlPress, listener),
    onCancel: listener => listen<void>(IPC.voiceControlCancel, () => listener()),
    onYes: listener => listen<void>(IPC.voiceControlYes, () => listener())
  },
  setPetsOut: pets => ipcRenderer.send(IPC.petsOut, pets),
  onPetAction: listener => listen<PetOutAction>(IPC.petAction, listener),
  petWindowState: () => ipcRenderer.invoke(IPC.petWindowReady),
  onPetWindowState: listener => listen<PetOut>(IPC.petWindowState, listener),
  sizePetWindow: size => ipcRenderer.send(IPC.petWindowSize, size),
  dragPetWindow: (phase, point) => ipcRenderer.send(IPC.petWindowDrag, phase, point),
  actOnPetWindow: (what, host, line) => ipcRenderer.send(IPC.petWindowAct, what, host, line),
  holdPetWindow: still => ipcRenderer.send(IPC.petWindowHold, still),
  onPetWindowWalk: listener => listen<-1 | 0 | 1>(IPC.petWindowWalk, listener),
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
  onLinkUrl: (host, listener) => pendingLinks(wake => listen(IPC.linkUrl, wake), listener, host),
  callNotice: {
    show: notice => ipcRenderer.send(IPC.callNoticeShow, notice),
    close: id => ipcRenderer.send(IPC.callNoticeClose, id),
    onAction: listener => listen<CallNoticeAction>(IPC.callNoticeAction, listener)
  },
  notice: {
    show: notice => ipcRenderer.send(IPC.noticeShow, notice),
    close: id => ipcRenderer.send(IPC.noticeClose, id),
    onEvent: listener => listen<PageNoticeEvent>(IPC.noticeEvent, listener)
  },
  window: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    show: () => ipcRenderer.send(IPC.windowShow)
  }
}

contextBridge.exposeInMainWorld('conduit', api)
