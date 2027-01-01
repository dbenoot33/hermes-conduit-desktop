/**
 * What the main process and the window say to each other. The window never
 * holds a password, cookie or token: it asks the main process, which owns the
 * connection to Hermes, to sign in and to make gateway calls for it.
 */
import type { Language } from './i18n'
import type { EncoderPreference, StudioView, VideoEncoding } from './studio'
import type { DeviceReport } from './deviceReports'
import type { GraphicsState } from './graphics'
import type { UpdateState } from './updates'
import type { SharedBrowserApi } from './sharedBrowser'
import type { StorageBackup } from './storageBackup'
import type { DraftChange, StoredDraftEntry } from './composerDrafts'
import type { BackgroundPick } from './backgroundRules'
import type { PetOut, PetOutAction } from './petWindows'
import type { GuestApi } from './guestTypes'

/** How a dashboard lets us in, from its public sign-in discovery and status. */
/** `browser`: signed in on the dashboard's own page, or its login proxy's, in Conduit's sign-in window; its cookies are the sign-in. */
export type SignInMethod = 'password' | 'token' | 'open' | 'oidc' | 'browser'

export type HostProbe =
  | {
      ok: true
      /** The address as we'll save it: scheme, host, port and any path prefix, no trailing slash. */
      url: string
      /** Sign-in methods the dashboard offers, best first. */
      methods: SignInMethod[]
      version?: string
    }
  | {
      ok: false
      error: string
      /** This computer doesn't trust the server's certificate: the address, for Install this server's certificate. */
      untrusted?: string
      /** Which troubleshooting page fits the failure: Network & reachability, HTTPS & certificates or Cloudflare Access. */
      help?: TroubleshootingTopic
      /** A sign-in page answered in the dashboard's place (a login proxy in front of it): the address to sign in at, in Conduit's sign-in window. */
      browser?: string
    }

/** A language's offline speech model for the wake phrase, from Vosk's list. */
export interface WakeModelChoice {
  /** Vosk's language code: en-us, de, cn… */
  lang: string
  name: string
  /** Vosk's name for the language. */
  label: string
  bytes?: number
  md5?: string
}

/** The wake phrase's model: the languages offered, the one kept, and a download running. */
export interface WakeModelsState {
  /** Null until Vosk's list is read, or when it couldn't be. */
  choices: WakeModelChoice[] | null
  installed: { lang: string; name: string; label: string } | null
  /** The folder the listener's engine keeps the installed model in (IndexedDB), or null without one: every other folder there is deleted (issue 1462). */
  copy: string | null
  downloading: { lang: string; received: number; total?: number } | null
  error?: string
  /** The listener as it last reported. */
  listener?: WakeListenerState
}

/** The listener: off, starting (the model loading), listening, or stopped by a problem. */
export type WakeListenerState = { state: 'off' | 'starting' | 'listening' } | { state: 'failed'; error: string }

/** The phone's troubleshooting topics a sign-in failure can point to. */
export type TroubleshootingTopic = 'network' | 'tls' | 'cloudflare'

/** The root certificate a server sends, read for the person to check and install. */
export type CertificateCheck = { ok: true; fingerprint: string; name: string } | { ok: false; reason: 'noRoot' | 'unreachable' | 'notHttps' }

/** A Hermes Cloud agent, as the Nous portal lists it. */
export interface CloudAgentSummary {
  id: string
  name: string
  /** The portal's word for its state (RUNNING, STOPPED, …). */
  status: string
  /** Its dashboard address, or null while it has none to open. */
  url: string | null
  sleeping: boolean
}

export type CloudResult =
  | { ok: true; signedIn: boolean; team?: string; agents?: CloudAgentSummary[] }
  | { ok: false; error: string; signedIn: boolean }

export interface SignInRequest {
  /** The form's interactive attempt, so leaving it can't cancel a later sign-in. Never saved. */
  attemptId?: string
  url: string
  method: SignInMethod
  /** With `oidc`: the Hermes Cloud agent at `url`, signed in through the Hermes Cloud sign-in instead of its own page. */
  cloudAgent?: string
  username?: string
  password?: string
  token?: string
  /** Headers for a proxy in front of the dashboard, sent over HTTPS only. */
  headers?: Record<string, string>
  /**
   * The client certificate a proxy in front of the dashboard asks for (mTLS), presented to its host only, over HTTPS.
   * Edit Connection: undefined keeps the saved one, null removes it.
   */
  certificate?: ClientCertificate | null
}

/** A file the person chose for a client certificate: its name and its bytes as base64. */
export interface ClientCertificateFile {
  name: string
  data: string
}

/**
 * A client certificate (mTLS) for one dashboard: a PKCS #12 file, or a PEM certificate (with its chain) and its key,
 * with the password that opens it, and what it says for Settings.
 */
export interface ClientCertificate {
  /** PKCS #12 (.p12, .pfx), base64. */
  pfx?: string
  /** PEM: the certificate first, then its chain. */
  cert?: string
  key?: string
  passphrase?: string
  /** Who it names (its common name). */
  subject: string
  /** Who issued it. */
  issuer: string
  /** ISO date its validity ends. */
  expires: string
  /** SHA-256, colon-separated, as Node writes it. */
  fingerprint: string
}

/** A client certificate read from the files chosen, or why it couldn't be; null when nothing was chosen. */
export type ClientCertificateRead =
  | { ok: true; certificate: ClientCertificate }
  | { ok: false; reason: 'passphrase' | 'noKey' | 'noCertificate' | 'unreadable' | 'mismatch'; error: string; files: ClientCertificateFile[] }
  | null

/** A client certificate as the window shows it: without its key or password. */
export type ClientCertificateCard = Pick<ClientCertificate, 'subject' | 'issuer' | 'expires' | 'fingerprint'>

/** `locked`: the saved hosts wait for Touch ID or Windows Hello (Settings > Windows & startup > Lock). */
export type ConnectionPhase = 'signed-out' | 'locked' | 'connecting' | 'open' | 'reconnecting' | 'failed'

/** The computer's own lock Conduit can ask for. */
export type AppLockKind = 'touch-id' | 'windows-hello'

export interface AppLockState {
  /** What this computer offers; null when neither Touch ID nor Windows Hello is set up. */
  kind: AppLockKind | null
  /** Whether Conduit asks for it when it opens. */
  on: boolean
}

/** The reason main gives a call pinned to a host that's no longer shown (gateway.ts's shownHostRpc): final, never a blip. */
export const HOST_NOT_SHOWN = 'host_not_shown'
/** Main's message for that refusal: a renderer can tell it apart from a real failure of the call. */
export const HOST_NOT_SHOWN_MESSAGE = 'That Hermes is no longer shown.'

export interface ConnectionStatus {
  phase: ConnectionPhase
  /** The saved dashboard address, once signed in. */
  url?: string
  /** A short name for the host (its hostname). */
  hostLabel?: string
  /** The user name we signed in with, for Settings. */
  username?: string
  method?: SignInMethod
  /** Shown under the title bar while not open. */
  error?: string
  /** The gateway's session authority answers (`gateway.ready`), which changes some request shapes. */
  sessionAuthority?: boolean
  /** Seconds until the next reconnect attempt, while reconnecting. */
  retryInSeconds?: number
  /** Every Hermes host signed in on this computer. */
  hosts?: HostSummary[]
  /** Signed out at launch with the hosts listed for a pick (Ask Which Dashboard at Launch). */
  choosing?: boolean
}

/** A host the phone sent while pairing, shown before signing in. */
export interface PairHost {
  url: string
  method: SignInMethod
  username?: string
  /** What the phone calls it. */
  name?: string
}

/** How pairing from the phone is going. */
export interface PairEvent {
  phase: 'received' | 'signing-in' | 'done' | 'failed' | 'expired'
  /** The four words both screens show. */
  words?: string[]
  hosts?: PairHost[]
  error?: string
}

/** A host listed for signing Conduit on an iPhone in from here. */
export interface PhoneSignInHost {
  url: string
  name: string
  /** False only for a password or token sign-in missing the secret it would send. */
  sendable: boolean
  /** Signed in through a browser or single sign-on: only its address goes, and the phone signs in to it itself. */
  addressOnly: boolean
}

/** How signing a phone in from here is going. */
export interface PhoneSignInEvent {
  phase: 'received' | 'sending' | 'done' | 'failed' | 'expired'
  /** The four words both screens show. */
  words?: string[]
  hosts?: PhoneSignInHost[]
  error?: string
}

/** A signed-in Hermes host, without its secrets. */
export interface HostSummary {
  url: string
  method: SignInMethod
  username?: string
  /** In the combined group (Combine Dashboards). */
  combined?: boolean
  /** What it's called everywhere (shared/hostNames.ts). */
  name?: string
  /** The person named it, so Rename starts from that name. */
  named?: boolean
  /** The client certificate it presents (mTLS), for Connection Setup. */
  certificate?: ClientCertificateCard
}

/** How a combined host beside the open one is doing, in the phone's words. */
export type KeptHostState = 'live' | 'connecting' | 'down' | 'signIn'

export interface KeptHost {
  url: string
  state: KeptHostState
}

/** One gateway `event` notification, as the window receives it. */
export interface GatewayEventMessage {
  type: string
  session_id?: string
  payload?: unknown
  seq?: number
  replayed?: boolean
  /** On the Webapp's listener, the queued message a turn's `message.start` runs. */
  admission_id?: string
}

/** A value only the user may give, typed on the chat's card and sent straight to the tool that asked (never into the chat): a sudo password, a secret, a password manager's master password, a website's login or one-time code. */
export type InputPromptMethod = 'sudo' | 'secret' | 'vault.unlock_prompt' | 'vault.save_login' | 'vault.code'

export const INPUT_PROMPT_METHODS: readonly InputPromptMethod[] = ['sudo', 'secret', 'vault.unlock_prompt', 'vault.save_login', 'vault.code']

export const isInputPrompt = (request: { method: string }): boolean => (INPUT_PROMPT_METHODS as readonly string[]).includes(request.method)

/** Server→client requests the window answers: Needs you's, and a bot's screen install asking for the host's sudo password. */
export type AnsweredRequestMethod = 'approval' | 'clarify' | 'display.install.sudo' | InputPromptMethod

export const ANSWERED_REQUEST_METHODS: readonly AnsweredRequestMethod[] = ['approval', 'clarify', 'display.install.sudo', ...INPUT_PROMPT_METHODS]

/** Needs you's: the rest are answered where they're asked (the screen's install). */
export const isNeedsYouRequest = (request: { method: string }) => request.method === 'approval' || request.method === 'clarify' || isInputPrompt(request)

/** A question Hermes is waiting on: a command to approve, or questions to answer. */
export interface PendingRequest {
  id: string
  method: AnsweredRequestMethod
  /** The live session blocked on the answer. */
  sessionId: string
  params: Record<string, unknown>
  receivedAt: number
  /**
   * The session authority's prompt (an `approval.request` or `clarify.request` event), not a server
   * request: a question is one per prompt and is answered whole through `answerRequest`, never `clarify.lock`.
   */
  authority?: boolean
  /**
   * A question the plugin relays (asked in another Hermes process), drawn from its Needs you row's `decision`
   * as the phone draws it: answered one question at a time through the plugin's `/waiting/answer`.
   */
  relay?: { requestId: string; profile?: string }
}

/** A failure carries Hermes' code and, for a gateway refusal, its machine-readable `data.reason` (SESSION_NOT_OWNED, say) and `data.detail`. */
export type RpcOutcome<T = unknown> = { ok: true; result: T } | { ok: false; error: string; code?: number; reason?: string; detail?: string }

/** What main of hermes-conduit-notifier holds: nulls when GitHub didn't answer. */
export interface PluginRelease {
  version: string | null
  /** channels.yaml's `stable`: the version everyone on Stable versions only goes up to, when it's newer than their build's. */
  stable: string | null
  changelog: string | null
}

export type Platform = 'win32' | 'darwin' | 'linux'

/** "system" follows the computer's language. */
export type LanguageChoice = 'system' | Language
/** "system" follows the computer's light or dark mode. */
export type ThemeChoice = 'system' | 'dark' | 'light'
/** Which browser a web link in a chat opens in when clicked: the computer's, or Conduit's own beside the chat. */
export type LinksOpenIn = 'computer' | 'conduit'
/** The app icon, as on the phone: Conduit Mark (the default), dark or light. */
export type AppIconChoice = 'dark' | 'light' | 'mark'

/** A global shortcut picked in Settings: Quick Ask's, or the one that starts a Live call. */
export type HotkeyName = 'quickAsk' | 'liveCall' | 'liveCallHere' | 'voiceControl'

/** A question handed to Quick Ask to send: the words, and the bot and project it goes to. */
export interface QuickAskWords {
  text: string
  profile?: string
  folder?: string
}

/** What Voice Control's window needs held for it: its height (0 hides it), Escape while it's busy, and a yes key while it asks. */
export interface VoiceControlNeeds {
  height: number
  busy: boolean
  asking: boolean
}

/** Voice Control's own small window (main/voiceControl.ts); every other page gets no answer. */
export interface VoiceControlApi {
  /** The page listens now: a press that opened its window is handed over. */
  ready(): void
  needs(needs: VoiceControlNeeds): Promise<{ yes: string | null; escape: boolean }>
  /** One scroll of the window in front. Anything but a scroll is refused. */
  scroll(text: string): Promise<{ ok: boolean; message: string }>
  stopScroll(): void
  /** Quick Ask opens without taking the keyboard, and sends it. */
  send(words: QuickAskWords): Promise<boolean>
  onPress(listener: (now: { calling: boolean; reader: boolean }) => void): () => void
  onCancel(listener: () => void): () => void
  onYes(listener: () => void): () => void
}

export interface HotkeyState {
  accelerator: string | null
  registered: boolean
}

/** What the composer's Screenshot came to: a PNG data URL, called off, or a screen that can't be captured (no permission). */
export type ScreenshotPick = { kind: 'taken'; url: string } | { kind: 'cancelled' } | { kind: 'failed' }

export interface ConduitApi {
  platform: Platform
  /** True when Electron's native OS screen/window picker (`useSystemPicker`) is available (macOS 15+). */
  hasScreenPicker?: boolean
  /** The OS's own version ("27.0.0" on macOS 27): its window buttons' size follows it. */
  systemVersion?: string
  /** What the user picked in Settings, and the language that gives. */
  language: { choice: LanguageChoice; resolved: Language }
  /** Saves a new choice; every window reloads in it. */
  setLanguage(choice: LanguageChoice): void
  /** Sends the whole local storage to the copy the main process keeps (shared/storageBackup.ts). */
  saveStorage(backup: StorageBackup): void
  /** The composer's drafts kept across a quit, as the main process holds them now (shared/composerDrafts.ts). */
  composerDrafts?(): StoredDraftEntry[]
  /** Sends this window's draft changes to that list; the ids of files whose bytes it couldn't keep come back. */
  changeComposerDrafts?(changes: DraftChange[]): string[]
  /** Another window changed the drafts the main process keeps (shared/composerDrafts.ts). */
  onComposerDraftsChanged?(listener: (changes: DraftChange[]) => void): () => void
  /**
   * The one gateway-restart question at a time (main/restartAsk.ts): true while this window claimed `host`, false
   * while another window is asking for it. A window lets go with releaseRestartAsk when its question is answered.
   */
  claimRestartAsk?(host: string): boolean
  releaseRestartAsk?(host: string): void
  /** Light or dark, as picked in Settings > Appearance when the window opened. */
  theme: ThemeChoice
  /** Saves a new choice; the window follows it at once. */
  setTheme(choice: ThemeChoice): void
  /** Settings > Appearance > App icon, as picked when the window opened. */
  appIcon: AppIconChoice
  /** Saves a new choice: the windows, taskbar or Dock, tray and title bar show it at once. */
  setAppIcon(choice: AppIconChoice): void
  /** Another window changed the app icon. */
  onAppIcon(listener: (choice: AppIconChoice) => void): () => void
  /** Settings > Windows & startup > Lock: whether this computer can lock the saved sign-ins, and whether it does. */
  appLock(): Promise<AppLockState>
  /** Turns the lock on or off, after Touch ID or Windows Hello; false when that was cancelled. */
  setAppLock(on: boolean): Promise<boolean>
  askHostAtLaunch(): Promise<boolean>
  setAskHostAtLaunch(on: boolean): Promise<boolean>
  /** CollaborativeIA Studio's opt-in (Settings › Browser & this computer): off, its window, server and FFmpeg search don't start. */
  studioOn(): Promise<boolean>
  setStudioOn(on: boolean): Promise<boolean>
  /** Studio's video encoder now (GPU NVENC or CPU), and the reason when it fell back to CPU. */
  studioEncoder(): Promise<VideoEncoding>
  /** Settings › CollaborativeIA Studio: Auto (GPU when it can encode), GPU (NVENC) or CPU. */
  setStudioEncoder(preference: EncoderPreference): Promise<VideoEncoding>
  /** The coding Workbench's opt-in (Settings › Browser & this computer): off, the Workbench and the rail's Code are gone. */
  workbenchOn(): Promise<boolean>
  setWorkbenchOn(on: boolean): Promise<boolean>
  /** The switch turned in another window's Settings. */
  onWorkbenchChanged(listener: (on: boolean) => void): () => void
  /** The Mac's Hide from the Dock while every window is closed (main/dockPresence.ts); null off the Mac. */
  hideDock(): Promise<boolean | null>
  setHideDock(on: boolean): Promise<boolean | null>
  /** The Mac's icon in the menu bar (desktop issue 2135); null off the Mac. */
  menuBarIcon(): Promise<boolean | null>
  setMenuBarIcon(on: boolean): Promise<boolean | null>
  /** Settings › Graphics (desktop#816): whether Conduit draws with the graphics card, and Restart Now. */
  graphics(): Promise<GraphicsState>
  setGraphics(on: boolean): Promise<GraphicsState>
  restartApp(): void
  /** Settings › Appearance › Interface size (desktop issue 2664): one of INTERFACE_SIZES, for every window; null where there's no window to size (the website's demo). */
  interfaceSize(): Promise<number | null>
  setInterfaceSize(size: number): Promise<number | null>
  /** The size picked in another window's Settings. */
  onInterfaceSize(listener: (size: number) => void): () => void
  /** Asks for Touch ID or Windows Hello and, once given, opens the saved hosts. */
  unlock(): Promise<boolean>
  /** Crash and freeze reports kept on this computer, and those Conduit still asks about. */
  /** The wake phrase: its offline model and the listener (hidden window, on this computer only). */
  wake: {
    /** `command`: listens past pauses until `finish`, which answers with everything heard (Voice Control). */
    guestListen(id: string, action: 'listen' | 'command' | 'finish' | 'mute' | 'end'): void
    onGuestHeard(listener: (event: { id: string; text?: string; ready?: boolean }) => void): () => void
    /** `installedOnly`: what's on this computer, without reading Vosk's list. */
    models(installedOnly?: boolean): Promise<WakeModelsState>
    /** WakeModelsState's `copy`, without reading Vosk's list: asked when Conduit opens, to delete the copies an earlier version left. */
    modelCopy(): Promise<string | null>
    download(lang: string, callId?: string): Promise<'installed' | 'failed' | 'busy'>
    cancelDownload(callId?: string): void
    remove(): Promise<void>
    onModels(listener: (state: WakeModelsState) => void): () => void
    /** The phrases to listen for, or null to stop (the microphone closes). */
    listen(phrases: string[] | null): void
    onHeard(listener: (index: number) => void): () => void
    onListener(listener: (state: WakeListenerState) => void): () => void
  }
  deviceReports(): Promise<{ reports: DeviceReport[]; offered: DeviceReport[] }>
  /** Posts the reports to Conduit's relay; true when it kept every one. */
  sendDeviceReports(ids: string[]): Promise<boolean>
  /** Not now: Conduit doesn't ask about them again. */
  declineDeviceReports(ids: string[]): Promise<void>
  onDeviceReports(listener: () => void): () => void
  /** Conduit turned graphics acceleration off after the GPU process kept stopping. */
  onGraphics(listener: () => void): () => void
  /** Conduit's own updates (shared/updates.ts). */
  updates: {
    state(): Promise<UpdateState>
    check(): Promise<UpdateState>
    download(): Promise<void>
    /** Restart to Update: quits, installs and opens Conduit again. */
    install(): void
    setAuto(on: boolean): Promise<UpdateState>
    onState(listener: (state: UpdateState) => void): () => void
  }
  /** Open at sign-in (main/loginItem.ts). */
  loginItem: {
    state(): Promise<LoginItemState>
    set(on: boolean): Promise<LoginItemState>
    /** Windows' Startup apps page, for the Microsoft Store's copy. */
    openSystemSettings(): void
  }
  /** Run on this computer (main/thisComputer.ts): bots on another Hermes run commands and edit files here. */
  thisComputer: {
    state(): Promise<ThisComputerState>
    /** `bot` ticks or unticks one dashboard's bot against the list main holds. */
    set(change: { on?: boolean; bot?: { name: string; host: string; on: boolean } }): Promise<ThisComputerState>
    /** Takes back every chat's permission and ends what's running. */
    stop(): void
    onState(listener: (state: ThisComputerState) => void): () => void
  }
  /** Control from Hermes (main/pcControl.ts): bots drive this computer. */
  pcControl: {
    state(): Promise<PcControlState>
    /**
     * `bot` ticks or unticks one dashboard's bot against the list main holds, so two quick ticks
     * both count; `adopt` gives a list saved before it was kept per dashboard to that dashboard.
     */
    set(change: Partial<PcControlSettings> & { bot?: { name: string; host: string; on: boolean }; adopt?: string }): Promise<PcControlState>
    /** Downloads the driver; resolves with the state once it's there (or failed). */
    install(): Promise<PcControlState>
    /** Deletes the downloaded driver. */
    deleteDriver(): Promise<PcControlState>
    /** Asks whether the request's chat may drive this computer: 'closed' when closeAsk took the dialog away. */
    ask(request: PcRequest): Promise<'allowed' | 'denied' | 'closed'>
    /** Takes a chat's dialog away: the phone answered it first. */
    closeAsk(session: string): void
    /** Runs one action the plugin handed over, once its chat is allowed. */
    run(request: PcRequest): Promise<Record<string, unknown>>
    /**
     * Talk, it clicks (main/talkClick.ts): the user's own short request. An instant command runs
     * (or, in dry-run, is only planned); anything else comes back with route 'hermes' and a prompt.
     */
    talk(request: { text: string; mode?: 'dry-run' | 'live'; app?: string }): Promise<Record<string, unknown>>
    /** Stop was pressed elsewhere (the phone): the bar goes, and no plugin needs telling. */
    stoppedElsewhere(): void
    /** Stop, from Settings or the control bar. */
    stop(): void
    onState(listener: (state: PcControlState) => void): () => void
    /** Stop was pressed (the bar, the hotkey): tell each allowed bot's plugin. */
    onStopped(listener: () => void): () => void
  }
  /**
   * `headers` are for a proxy in front of the dashboard (Cloudflare Access and the like), `certificate` for one that
   * asks for a client certificate. `editing`: Connection Setup's dashboard, whose saved certificate an undefined one keeps.
   */
  probe(url: string, headers?: Record<string, string>, certificate?: ClientCertificate | null, editing?: string): Promise<HostProbe>
  /**
   * A client certificate for a dashboard: `files` undefined asks the person to choose them (PKCS #12, or PEM
   * certificate and key); the files come back with an answer that needs their password, to try again with it.
   */
  readClientCertificate(files?: ClientCertificateFile[], passphrase?: string): Promise<ClientCertificateRead>
  /** Reads the root certificate the server at `url` sends, trusting it for nothing. */
  checkCertificate(url: string): Promise<CertificateCheck>
  /** Saves the root certificate last read for `url` where the person picks; false when they didn't. */
  saveCertificate(url: string): Promise<boolean>
  /**
   * Saves a file on the Hermes host where the person picks: streamed from the
   * dashboard's /api/fs/download, else read as a data URL. 'saved', 'cancelled',
   * or what went wrong.
   */
  saveHostFile(path: string, profile?: string): Promise<string>
  /** Whether this window's dashboard runs on this computer, so a folder picked here is one Hermes can open (desktop#605). */
  hostIsThisComputer(): Promise<boolean>
  /**
   * Finder's or Explorer's folder picker, only while this window's dashboard
   * runs on this computer: the spellings Hermes may know the folder by (a
   * Windows path's /mnt/<drive> form too, for WSL), or null when cancelled
   * or the dashboard is elsewhere (desktop#605).
   */
  pickLocalFolder(): Promise<string[] | null>
  /**
   * Settings > Appearance > Background: the system's file dialog for a picture (PNG or JPEG, up to 20 MB). Main
   * checks and decodes it and keeps its own copy, which the page loads from `conduit-file://background/`; the answer
   * is that copy's facts, or why there isn't one. With `forBot`, the copy is a bot's own (desktop#1265), named by the
   * answer's version, and the Everywhere copy is left as it is.
   */
  pickBackground(forBot?: boolean): Promise<BackgroundPick>
  /** Deletes the Everywhere picture's copy, or with a version that bot copy. */
  removeBackground(version?: number): Promise<void>
  /** Whether the Everywhere picture's copy is there, or with a version that bot copy. The page keeps a picture as set only while it is. */
  hasBackground(version?: number): Promise<boolean>
  /** Copies the Everywhere picture as a new bot copy (Give a bot its own background); its version, or null when there's no copy. */
  copyBackground(): Promise<number | null>
  /** Deletes the bot copies not in `keep` that are over a minute old (a pick still being saved is left alone). */
  pruneBackgrounds(keep: number[]): Promise<void>
  /**
   * A path link's right-click menu (desktop issue 686): Show in Folder, Show in Finder or Explorer while this
   * window's dashboard runs on this computer, and Copy Path; `at` places it for the keyboard. The choice, or null when none was picked.
   */
  pathLinkMenu(at?: { x: number; y: number }): Promise<'folder' | 'computer' | 'copy' | null>
  /** Shows a host path in Finder or Explorer, while the dashboard runs on this computer and the path is here; false otherwise. */
  showOnComputer(path: string): Promise<boolean>
  /**
   * Copies a picture, sound, video or PDF on the Hermes host down for the
   * viewer a chat's file card opens, and gives the copy's address on the
   * file scheme, or what went wrong (desktop#554). `ticket` names the copy
   * for cancelViewHostFile.
   */
  viewHostFile(path: string, profile?: string, ticket?: string): Promise<{ url: string } | { error: string }>
  /**
   * Stops a viewer's copy still downloading, by its ticket: the viewer closed or moved to another file. The copy it
   * was showing goes back to the six kept (desktop#2546).
   */
  cancelViewHostFile(ticket: string): void
  /**
   * Writes a picture, sound, video or PDF staged in the composer (its bytes,
   * base64) for the viewer its chip opens, and gives the copy's address on
   * the file scheme, or what went wrong (desktop#611). `ticket` names the copy
   * for cancelViewHostFile, as viewHostFile's does.
   */
  viewStagedFile(name: string, mime: string, base64: string, ticket?: string): Promise<{ url: string } | { error: string }>
  /**
   * Opens a page (.html, .htm, .xhtml) on the Hermes host in a browser: null,
   * or what went wrong (desktop#554). With no `where` the person picks from a
   * menu, Conduit's browser or the computer's, where the bot has a browser
   * here (desktop#882); in the computer's it is copied down and runs as any
   * downloaded page does. One picked for Conduit's browser that's too long
   * for it opens in the computer's, and the answer says why (#899).
   */
  openHostPageInBrowser(path: string, profile?: string, where?: LinksOpenIn): Promise<string | null>
  /** Settings > Browser & this computer > Browser: where a web link in a chat opens when clicked. */
  linksOpenIn(): Promise<LinksOpenIn>
  setLinksOpenIn(where: LinksOpenIn): Promise<LinksOpenIn>
  /** Saves bytes already on hand (a picture's data) where the person picks; false when they didn't. */
  saveBytes(name: string, bytes: ArrayBuffer): Promise<boolean>
  /** Puts a picture's bytes (PNG or JPEG) on the system clipboard as a picture; false when they aren't one the system reads. */
  copyImage(bytes: ArrayBuffer): Promise<boolean>
  /** A card's page as a PNG at twice its size, drawn whole at `width` CSS pixels; null when it couldn't be. */
  cardPicture(html: string, width: number): Promise<Uint8Array | null>
  prepareSlidePdf(source: import('./slidePdf').SlidePdfSource): Promise<import('./slidePdf').SlidePdfPrepared>
  previewSlidePdf(id: string, index: number): Promise<string | null>
  saveSlidePdf(id: string): Promise<import('./slidePdf').SlidePdfSaved>
  cancelSlidePdf(id: string): Promise<void>
  /**
   * Saves a Kanban task's attachment where the person picks, streamed from
   * the board's /attachments/{id}. 'saved', 'cancelled', or what went wrong.
   */
  saveKanbanAttachment(id: string, board: string | null, filename: string): Promise<string>
  /**
   * Export Chat (desktop issue 1069): saves the chat's Hermes export (JSON)
   * where the person picks, streamed from /api/sessions/{id}/export.
   * 'saved', 'cancelled', or what went wrong.
   */
  saveChatExport(id: string, profile: string | undefined, title: string): Promise<string>
  /** `movedFrom`: the saved host that signed in again in its place, its address on the other scheme before (shared/hostAddress.ts). */
  signIn(request: SignInRequest): Promise<{ ok: true; movedFrom?: string } | { ok: false; error: string }>
  cancelSignIn(attemptId: string, waitingOnly: boolean): Promise<void>
  /** Hermes Cloud: whether this computer is signed in to it, and the agents it reaches (none read when `read` is false). */
  cloudStatus(read?: boolean): Promise<CloudResult>
  /** Signs in to Hermes Cloud in the browser, then lists its agents. */
  cloudSignIn(): Promise<CloudResult>
  cloudCancelSignIn(): Promise<void>
  /** Forgets the Hermes Cloud sign-in on this computer; dashboards already connected stay until their sign-ins run out. */
  cloudSignOut(): Promise<void>
  /** Edit Connection: the open host signs in again at a new address or with a new sign-in, in its place. */
  editHost(from: string, request: SignInRequest): Promise<{ ok: true; url: string } | { ok: false; error: string; savedAs?: string }>
  signOut(): Promise<void>
  /** Opens another signed-in host in place of this one. */
  switchHost(url: string): Promise<boolean>
  /** Forgets a signed-in host (the open one signs out). */
  removeHost(url: string): Promise<void>
  status(): Promise<ConnectionStatus>
  /** Combine Dashboards: the group's hosts kept beside the open one, and how each is doing. */
  keptHosts(): Promise<KeptHost[]>
  onKeptHosts(listener: (hosts: KeptHost[]) => void): () => void
  /** A kept host's own `sessions.changed`: a chat made, renamed or deleted there. */
  onKeptChatsChanged(listener: (url: string) => void): () => void
  setCombined(url: string, on: boolean): Promise<void>
  /** Settings' Rename for a saved host: '' goes back to the automatic name. */
  renameHost(url: string, name: string): Promise<void>
  /** A GET through a kept host's connection, or a change to its scheduled jobs, task board, plugin update or a new bot's plugin turn-on (KEPT_WRITE_PATHS). */
  keptHttp<T = unknown>(url: string, path: string, method?: string, body?: unknown, timeoutMs?: number): Promise<RpcOutcome<T>>
  /** A read over a kept host's socket (its bots: `profiles.list`; whether a bot reaches a model), or New Bot made there and a bot's look (keptRpcWritable). */
  keptRpc<T = unknown>(url: string, method: string, params?: Record<string, unknown>): Promise<RpcOutcome<T>>
  /** Pairing from the phone: the QR code's link, then events as the phone answers. */
  /** Guest access: this computer as a guest of other people's Hermes (guestService.ts). */
  guest: GuestApi
  pairStart(): Promise<{ ok: true; link: string; expires: number } | { ok: false; error: string }>
  pairConfirm(): Promise<void>
  pairCancel(): Promise<void>
  onPair(listener: (event: PairEvent) => void): () => void
  /** Signing Conduit on an iPhone in from here: the code's link, then events as the phone answers. */
  phoneSignInStart(): Promise<{ ok: true; link: string; expires: number } | { ok: false; error: string }>
  phoneSignInSend(urls: string[]): Promise<void>
  phoneSignInCancel(): Promise<void>
  onPhoneSignIn(listener: (event: PhoneSignInEvent) => void): () => void
  /** Retry now, while reconnecting or failed. */
  reconnect(): Promise<void>
  rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>
  /**
   * The same calls, answering with the outcome rather than throwing: an error
   * thrown across the context bridge keeps only its message, and the window
   * needs the code too (a 404, a revision conflict). Use the renderer's
   * `gateway`, which throws with both. `host` pins the call to that dashboard:
   * refused, not sent elsewhere, once another is shown (issue 1312).
   */
  rpcOutcome<T = unknown>(method: string, params?: Record<string, unknown>, host?: string): Promise<RpcOutcome<T>>
  /** `host` pins the call to that dashboard: refused, not sent elsewhere, once another is shown (issue 1024).
   * `ticket` names the call so `httpCancel` can end it before its own timeout. For the pinned GPT-Live
   * offer and memory recall POSTs only, a function body stays in the renderer. Main requests the current
   * JSON object after authentication on every send; a null reply cancels that attempt. */
  httpOutcome<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number, host?: string, ticket?: string): Promise<RpcOutcome<T>>
  /** Ends the call `ticket` named, as if its own timeout had run out: a gap's transcription once the call stops waiting. */
  httpCancel(ticket: string): void
  /** A dashboard REST call; `path` starts with `/api/`. */
  http<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T>
  /** The Conduit plugin's newest version and changelog on its main branch, read by the main process (the window can't reach GitHub). */
  pluginRelease(): Promise<PluginRelease>
  /**
   * A live call's socket to a plugin route (`/api/plugins/...`), opened by the
   * main process with this sign-in's credential; its events come on `onLive`.
   */
  liveOpen(path: string, query?: Record<string, string>, host?: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>
  /** A live call's socket opened with a single-use token the host mints at `path` (Gemini Live); the token stays in the main process. */
  /** A page Hermes drew, served on its own scheme for a sandboxed frame; null when it's too large. */
  pageUrl(html: string, storage?: boolean): Promise<string | null>
  /** The key a workbench Browser tab's host page names the dashboard on screen by (hostPageUrl); null while signed out. */
  hostPageKey(): Promise<string | null>
  /** Whether the main process still serves a page address it gave (it keeps the newest 40). */
  pageServed(url: string): Promise<boolean>
  /** The screen Conduit's window is on, as a PNG data URL, with the window out of the way; null when it can't be captured (no permission). */
  screenshot(): Promise<string | null>
  /** The composer's Screenshot: Conduit's window steps aside while the user takes part of the screen or a window. */
  pickScreenshot(): Promise<ScreenshotPick>
  liveOpenMinted(path: string): Promise<{ ok: true; id: string; model: string | null; voice: string | null; tokenPlan?: boolean } | { ok: false; error: string; code?: number }>
  liveSend(id: string, data: string | Uint8Array): void
  /** A bot's screen stream (`/api/display/ws`) on this sign-in, admitted by its `display.observe` ticket; its frames come binary on `onLive`. */
  screenOpen(path: string, ticket: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>
  liveClose(id: string, code?: number): void
  onLive(listener: (event: LiveSocketEvent) => void): () => void
  onStatus(listener: (status: ConnectionStatus) => void): () => void
  onEvent(listener: (event: GatewayEventMessage) => void): () => void
  /** The questions Hermes is waiting on, now and whenever they change. */
  requests(): Promise<PendingRequest[]>
  onRequests(listener: (requests: PendingRequest[]) => void): () => void
  /** Answers a request with its result; false when it's already gone. */
  answerRequest(id: string, result: Record<string, unknown>): Promise<boolean>
  /** Drops a request the gateway settled some other way (a batch's last `clarify.lock`). */
  dismissRequest(id: string): Promise<void>
  /** Shows a chat in the main window (quick ask's Open in Conduit). */
  openChat(chat: OpenChatRequest): void
  onOpenChat(listener: (chat: OpenChatRequest) => void): () => void
  /** Moves a chat to a window of its own, or brings its window to the front; false when the limit is open. */
  openChatWindow(chat: ChatWindowRequest): Promise<boolean>
  /**
   * The whole app on a saved Hermes in a window of its own (shared/dashboardWindows.ts), or its window to the front:
   * the main window for the one on screen there; false for one that isn't saved or past the kept cap.
   */
  openDashboardWindow?(url: string): Promise<boolean>
  /** From a dashboard window: the main window comes forward and opens New Window's list of Hermes, or Settings. */
  toMainWindow?(action: 'new-window' | 'settings'): void
  /** A call runs in this page (its own chat's or a docked chat's), so the Live Call shortcuts come here. */
  setCalling?(calling: boolean): void
  /** A guest call in this page has the microphone (true) or ended. Its own report: the Live Call shortcuts don't go to it. */
  setGuestCalling?(calling: boolean): void
  /** What the dashboard windows add to the app badge the main window draws (their own Hermes' waits). */
  onWindowsBadge?(listener: (count: number) => void): () => void
  /**
   * The chat window that opened this session: 'watching' when it's in front
   * (a notification would only repeat it), 'open' when it's behind; with
   * `show`, it comes to the front. null when no chat window has it.
   * `storedIds` (the ids the chat goes by) find a window that hasn't opened its session yet: 'opening', which
   * doesn't notify for it yet, so the asking window does.
   */
  chatWindowOf(sessionId: string, show?: boolean, storedIds?: readonly string[]): Promise<'watching' | 'open' | 'opening' | null>
  /** Whether the window this page is drawn in is in front: a docked chat's main window, else its own. */
  pageWatched(): Promise<boolean>
  /** One of Conduit's windows is in front and the computer had input in the last two minutes (state/computerInUse). */
  computerInUse(): Promise<boolean>
  /**
   * A docked page tells the main window's pane, straight through its frame: 'moved' when its chat opened in
   * a window of its own, 'closed' when its room copy was deleted (either closes the pane), 'ask' for whether
   * Chats is on screen, 'calling' and 'call-ended' as a call starts and ends in its chat, 'gone' when Hermes says its chat isn't there,
   * 'palette' when Ctrl+K is pressed in it.
   */
  dockedToPane(message: 'moved' | 'closed' | 'ask' | 'calling' | 'call-ended' | 'gone' | 'palette'): void
  /** The main window asks a docked chat to start a call (answering a ring on its dashboard), with the ring's opening. */
  onDockedCallStart?(listener: (call: DockedCallStart) => void): () => void
  /** Whether this chat window is kept on top of every other window (issue 608); null outside a chat window. */
  chatWindowOnTop(): Promise<boolean | null>
  /** Keeps this chat window on top or not, remembered for its chat; what it is now, null outside a chat window. */
  setChatWindowOnTop(on: boolean): Promise<boolean | null>
  /** Closes these chats' windows, or every chat window. */
  closeChatWindows(ids?: string[]): void
  /** The chats that have a window of their own, now and whenever that changes. */
  chatWindows(): Promise<string[]>
  onChatWindows(listener: (ids: string[]) => void): () => void
  /** A window reopened at launch whose chat didn't open tells the main window, then closes (issue 931). */
  chatWindowNotReopened(title: string, reason: string): void
  /** The main window hears which reopened windows closed that way, a launch's at once. */
  onChatWindowsNotReopened(listener: (failed: { title: string; reason: string }[]) => void): () => void
  /**
   * A chat in a window of its own found its chat gone (Hermes' `session not found`): the main process passes it to
   * the main window, whose Needs you drops that chat's approval (issue 1300). `host` is the dashboard the window is on.
   */
  chatWindowGone(id: string, host?: string): void
  /** The main window hears a chat window's gone chat, keyed to the dashboard it was on. */
  onChatGone(listener: (gone: { id: string; host?: string }) => void): () => void
  /** Settings' Reopen Chat Windows (issue 931): whether a launch reopens the chat windows open at the last quit. */
  reopenChatWindows(): Promise<boolean>
  setReopenChatWindows(on: boolean): Promise<boolean>
  /** A docked chat's page hears whether its pane is on screen (the main window's Chats), from the main window's frame. */
  onDockedShown(listener: (shown: boolean) => void): () => void
  /** Opens a bot's screen in a window of its own, or focuses the one it has; `host` is its dashboard, the one on screen when left out. */
  /** The shared browser beside the chat (shared/sharedBrowser.ts). */
  browser: SharedBrowserApi
  openScreenWindow(screen: { profile: string; botName: string; host?: string }): void
  /** The bots whose screen has a window open (their screen keys, shared/screenWindows.ts), now and whenever that changes. */
  screenWindows(): Promise<string[]>
  onScreenWindows(listener: (profiles: string[]) => void): () => void
  /** A screen window's viewer id and whether it holds the screen, so closing the window hands back for it. */
  noteScreenViewer(key: string, viewerId: string, holds: boolean): void
  /** The quick ask window was just shown: focus its field. */
  onQuickAskShown(listener: () => void): () => void
  /** The popped-out pet's bot Quick Ask was opened to ask, taken once (pets stage 2); null when it wasn't. */
  quickAskAim?(): Promise<string | null>
  /** A question Voice Control handed over to send, taken once. */
  quickAskWords?(): Promise<QuickAskWords | null>
  voiceControl?: VoiceControlApi
  /** The main window's page: which bots' pets are popped out, and what each bot is doing (shared/petWindows.ts). */
  setPetsOut?(pets: PetOut[]): void
  /** The main window's page hears what was done with a popped-out pet. */
  onPetAction?(listener: (action: PetOutAction) => void): () => void
  /** A pet window's page: its pet's bot and what it's doing, now and as it changes. */
  petWindowState?(): Promise<PetOut | null>
  onPetWindowState?(listener: (pet: PetOut) => void): () => void
  /** A pet window's page measured its pet and bubble (null: no pet to show). */
  sizePetWindow?(size: { width: number; height: number } | null): void
  /** A pet window's page drags it: the pointer's point on screen. */
  dragPetWindow?(phase: 'start' | 'move' | 'end' | 'cancel', point: { x: number; y: number }): void
  /** A click (ask), a double click (show or hide Conduit), Needs you, its reply's chat (open) or the menu on a popped-out pet. */
  actOnPetWindow?(what: 'ask' | 'toggle-app' | 'needs' | 'menu' | 'gone' | 'open', host?: string, line?: string): void
  /** A pet window's page asks its pet to stand still (bubble open, pointer on it, less motion asked for), or lets it stroll. */
  holdPetWindow?(still: boolean): void
  /** A pet window's page hears which way its pet walks along the screen's bottom (0: it stands). */
  onPetWindowWalk?(listener: (dir: -1 | 0 | 1) => void): () => void
  /** Sizes the quick ask window: true for a reply, false for the field alone, or the px the field and its staged files need. */
  setQuickAskExpanded(expanded: boolean | number): void
  /** Puts text on the system clipboard (a message's Copy). */
  copyText(text: string): void
  /** Hides the quick ask window. */
  hideQuickAsk(): void
  /** A global shortcut (null when it's off), and whether the system let Conduit have it. */
  hotkey(which: HotkeyName): Promise<HotkeyState>
  /** Other keys for a global shortcut, or null for none. `changed` is false when the system refused them (another app has them, or `takenBy` names Conduit's other shortcut that does): the ones before stay. */
  setHotkey(which: HotkeyName, accelerator: string | null): Promise<HotkeyState & { changed: boolean; takenBy?: HotkeyName }>
  /** Settings is listening for a global shortcut's new keys (true) or stopped: meanwhile the Mac's menu bar and every global shortcut stand aside, so any keys can be picked. */
  setHotkeyRecording(on: boolean): void
  /** A call window's call started (true) or ended: the main window keeps wake phrases quiet and asks before a switch meanwhile. */
  noteWindowCall(calling: boolean): void
  /** Whether a call runs in its own window (the Live call shortcut's). */
  onWindowCall(listener: (calling: boolean) => void): () => void
  /** A window that opened or reloaded while that call runs asks for the status it missed: it comes on `onWindowCall` at once. */
  askWindowCall?(): void
  /** The Live call window's chat was made (the call's first request): the window is now that chat's. */
  noteCallWindowChat(storedId: string): void
  /** Ends the call running in its own window: a call started in the main window takes the microphone. */
  endWindowCall(): void
  /**
   * This page showed a notification: while no Conduit window is in front, the Mac's Dock icon bounces and the
   * taskbar button flashes, until one comes forward (main/attention.ts).
   */
  notified(): void
  /** How many things wait on the user, for the tray. */
  setWaiting(count: number): void
  /**
   * The app icon's number (state/appBadge): the Mac's Dock and Linux
   * launchers show `count`, Windows `image` (a PNG data URL) over the
   * taskbar button; 0 shows none.
   */
  setBadge(count: number, image: string | null): void
  /** A menu bar command (the Mac's File > New Chat). */
  onMenu(listener: (action: MenuAction) => void): () => void
  /** The window's Back from outside the page: Windows' browser-backward command, a Mac's swipe back (navigateBack.ts). */
  onNavigateBack(listener: () => void): () => void
  /**
   * Whether a Mac scrolls the content the way the fingers move (Trackpad > Scroll direction: Natural, the
   * default), which decides the sign of a two-finger swipe's wheel deltas (mouseBack.ts). True off a Mac.
   */
  naturalScroll(): Promise<boolean>
  /** Updates the sections the Mac's View menu binds to ⌘1–⌘7, in rail order. */
  setRailSections(sections: readonly RailSection[]): void
  /** Opens CollaborativeIA Studio's window (Studio in the rail; src/main/studio), on a production when named. */
  openStudio(productionId?: string): void
  /** The Studio production a Hermes bot works on now, for the Studio tab beside its chat; null when none. */
  studioBeside(host: string, profile: string): Promise<StudioView | null>
  /** A note on the Working Cut's frame from that tab, sent at once to the bot. */
  studioBesideNote(id: string, note: { frame: number; text: string; host: string; profile: string }): Promise<{ ok: boolean; why?: string }>
  /** A production changed (renders, agents, notes): the tab reads it again. */
  onStudioBesideChanged(listener: (id: string) => void): () => void
  /** Pending and incoming Link invites and new chats, taken only by the main window. `host` is the dashboard the
   * subscription belongs to: a link taken for one host is not handed to another host's Shell (listenPending.ts). */
  onLinkUrl(host: string, listener: (url: string) => void): () => void
  /** A ringing call as a system notification with Answer and Decline on it (issue 1391; main/callNotice.ts). */
  callNotice: {
    show(notice: CallNotice): void
    /** Takes it down once the ring settles. */
    close(id: string): void
    /** A button on it, or a click: only the page that showed it hears. */
    onAction(listener: (action: CallNoticeAction) => void): () => void
  }
  /** Every other system notification a page shows, made by the main process so a click in Windows' Notification Center is heard (main/pageNotice.ts). */
  notice: {
    show(notice: PageNotice): void
    close(id: string): void
    /** A click on one, or its going away: only the page that showed it hears. */
    onEvent(listener: (event: PageNoticeEvent) => void): () => void
  }
  window: {
    minimize(): void
    toggleMaximize(): void
    close(): void
    /** Brings the window back from the tray and focuses it (a notification's click). */
    show(): void
  }
}

/** The sections in the window's leading rail. */
export type RailSection = 'bots' | 'chats' | 'tasks' | 'pulse' | 'artifacts' | 'inbox' | 'pages' | 'needs' | 'studio' | 'code'

export const DEFAULT_RAIL_SECTIONS: readonly RailSection[] = ['bots', 'chats', 'tasks', 'pulse', 'artifacts', 'inbox', 'needs', 'pages', 'studio', 'code']

/** Commands the menu bar sends the window. */
export type MenuAction =
  | 'new-chat'
  /** ⌘⇧N: the list of saved Hermes to open one in a window of its own (a window per Hermes, stage 2b). */
  | 'new-window'
  | 'needs-you'
  | 'search'
  | 'stop'
  | 'settings'
  | 'text-bigger'
  | 'text-smaller'
  | 'text-normal'
  | 'shortcuts'
  /** ⌘K: the command palette (the shortcut sheet stays on ⌘/). */
  | 'palette'
  /** ⌘⇧R: a recording in the composer on screen, or the running one ended as Dictate (issue 1173). */
  | 'record'
  | 'toggle-sidebar'
  | 'toggle-workbench'
  /** ⌘⇧B: the side panel beside the chat. */
  | 'toggle-side-panel'
  | 'go-1'
  | 'go-2'
  | 'go-3'
  | 'go-4'
  | 'go-5'
  | 'go-6'
  | 'go-7'
  /** The Live call shortcut or the tray's Start Live Call: a call in a small window of its own. */
  | 'live-call'
  /** The Call in This Chat shortcut: a call in the chat on screen, as its Call pill starts one, else in the small window. */
  | 'live-call-here'
  /** To a call window: the main window started a call, which takes the microphone. */
  | 'end-call'
  /** CollaborativeIA Studio asked for while it is off: Settings, on its switch. */
  | 'studio-settings'

export interface OpenChatRequest {
  storedId: string
  profile?: string
  title?: string
  /** A bot's Bot Chat, coming back from a window of its own. */
  botChat?: boolean
  /** Another combined dashboard's chat, coming back from a window of its own (or a docked chat's notification): it docks in the chat pane, with no switch. */
  host?: string
  /** Words the message box starts with (a docked Pulse card's Do it). */
  draft?: string
  /** A new chat in its profile, for a docked Pulse card from no chat; `storedId` is left empty. */
  fresh?: boolean
  /** From the chat's own window (its Open in Main Window), which closes once the main window has it; any other open focuses a chat's window when it has one. */
  fromWindow?: boolean
  /**
   * The chat is a bot's workstream, as the window that asked read it from the
   * bot's own work: the main window shows it beside the bots without waiting
   * for its own cross-bot read to list it.
   */
  workstream?: boolean
}

/** A bot's screen for a window of its own; the viewer id it had before, if it did. */
export interface ScreenWindowRequest {
  profile: string
  botName: string
  viewerId?: string
  /** The bot's dashboard: the one on screen, or another combined one, whose screen is watched through its kept connection. */
  host?: string
}

/** How long an answered far ring waits for its docked page to start the call. */
export const DOCKED_CALL_TTL_MS = 15_000

/** What a docked chat's call starts with when answered from a ring on its dashboard. */
export interface DockedCallStart {
  ringId?: string
  scheduled?: boolean
  brief?: { kind: string | null; title: string; reason: string; name: string } | null
  /** Absolute deadline (ms): a retry or late page never starts the call after it. */
  expiresAt: number
}

/** A chat for a window of its own. */
export interface ChatWindowRequest {
  id: string
  profile?: string
  title?: string
  /** The bot's name for the message box, until the window reads the roster. */
  author?: string
  /** The bot's one Bot Chat, which never resets: `/new` compacts it. */
  botChat?: boolean
  /** The chat's lineage root, where it differs from `id` (a compacted chat): what its category is filed under (issue 3658). */
  lineageRoot?: string
  /** The dashboard the chat is on: the one on screen, or another combined one. */
  host?: string
  /** Shown in the main window's chat pane rather than a window of its own: another combined dashboard's chat, opened in place. */
  docked?: boolean
  /** Docked in CollaborativeIA Studio's Room, a bot's chat for a film: shown with no header, since the Room names the bot and the film. */
  studio?: boolean
  /** Words the message box starts with (a Pulse card's Do it). */
  draft?: string
  /** Words sent once as a Bot Chat opens: a new bot's hello, made on another combined dashboard in place. */
  ask?: string
  /** A new chat in its profile (a Pulse card from no chat): `id` only names the pane. */
  fresh?: boolean
  /** Its bot's Work list opens with it, asked for at this time, so asking again is a new address: the Bots list's last row under another combined dashboard's bot. */
  work?: number
  /** A small window that starts a Live call as it opens: the Live call shortcut's (Eric, 2026-11-27). */
  call?: boolean
  /** Opened again at launch because it was open at the last quit (issue 931): it closes if its chat doesn't open. */
  reopened?: boolean
}

export const IPC = {
  menu: 'conduit:menu',
  dockedCallStart: 'conduit:docked-call-start',
  navigateBack: 'conduit:navigate-back',
  naturalScroll: 'conduit:natural-scroll',
  setRailSections: 'conduit:set-rail-sections',
  openStudio: 'conduit:open-studio',
  studioBeside: 'conduit:studio-beside',
  studioBesideNote: 'conduit:studio-beside-note',
  studioBesideChanged: 'conduit:studio-beside-changed',
  takeLinkUrl: 'conduit:take-link-url',
  linkUrl: 'conduit:link-url',
  callNoticeShow: 'conduit:call-notice-show',
  callNoticeClose: 'conduit:call-notice-close',
  callNoticeAction: 'conduit:call-notice-action',
  noticeShow: 'conduit:notice-show',
  noticeClose: 'conduit:notice-close',
  noticeEvent: 'conduit:notice-event',
  requests: 'conduit:requests',
  requestsChanged: 'conduit:requests-changed',
  answerRequest: 'conduit:answer-request',
  dismissRequest: 'conduit:dismiss-request',
  notified: 'conduit:notified',
  setWaiting: 'conduit:set-waiting',
  setBadge: 'conduit:set-badge',
  openChat: 'conduit:open-chat',
  openChatWindow: 'conduit:open-chat-window',
  openDashboardWindow: 'conduit:open-dashboard-window',
  toMainWindow: 'conduit:to-main-window',
  pageCalling: 'conduit:page-calling',
  guestCalling: 'conduit:guest-calling',
  windowsBadge: 'conduit:windows-badge',
  closeChatWindows: 'conduit:close-chat-windows',
  chatWindows: 'conduit:chat-windows',
  chatWindowOnTop: 'conduit:chat-window-on-top',
  setChatWindowOnTop: 'conduit:set-chat-window-on-top',
  chatWindowOf: 'conduit:chat-window-of',
  pageWatched: 'conduit:page-watched',
  computerInUse: 'conduit:computer-in-use',
  dockedShown: 'conduit:docked-shown',
  dockedToPane: 'conduit:docked-to-pane',
  chatWindowsChanged: 'conduit:chat-windows-changed',
  chatWindowNotReopened: 'conduit:chat-window-not-reopened',
  chatWindowsNotReopened: 'conduit:chat-windows-not-reopened',
  chatWindowGone: 'conduit:chat-window-gone',
  chatGone: 'conduit:chat-gone',
  reopenChatWindows: 'conduit:reopen-chat-windows',
  setReopenChatWindows: 'conduit:set-reopen-chat-windows',
  openScreenWindow: 'conduit:open-screen-window',
  browserState: 'conduit:browser-state',
  browserStateChanged: 'conduit:browser-state-changed',
  browserCommand: 'conduit:browser-command',
  browserPresent: 'conduit:browser-present',
  browserClaim: 'conduit:browser-claim',
  browserFrameAt: 'conduit:browser-frame-at',
  browserHere: 'conduit:browser-here',
  browserStill: 'conduit:browser-still',
  browserFocusAddress: 'conduit:browser-focus-address',
  browserOpenWindow: 'conduit:browser-open-window',
  browserCloseWindow: 'conduit:browser-close-window',
  browserAsk: 'conduit:browser-ask',
  browserReveal: 'conduit:browser-reveal',
  browserClosed: 'conduit:browser-closed',
  browserChat: 'conduit:browser-chat',
  browserViewing: 'conduit:browser-viewing',
  browserVoice: 'conduit:browser-voice',
  browserClear: 'conduit:browser-clear',
  browserSigninSources: 'conduit:browser-signin-sources',
  browserCopySignins: 'conduit:browser-copy-signins',
  browserGuard: 'conduit:browser-guard',
  browserGuardLevel: 'conduit:browser-guard-level',
  browserGuardForget: 'conduit:browser-guard-forget',
  browserGoAhead: 'conduit:browser-go-ahead',
  browserVaultMenu: 'conduit:browser-vault-menu',
  browserZoomMenu: 'conduit:browser-zoom-menu',
  browserNote: 'conduit:browser-note',
  browserAway: 'conduit:browser-away',
  browserShowAway: 'conduit:browser-show-away',
  screenWindows: 'conduit:screen-windows',
  screenWindowsChanged: 'conduit:screen-windows-changed',
  noteScreenViewer: 'conduit:note-screen-viewer',
  hideQuickAsk: 'conduit:hide-quick-ask',
  copyText: 'conduit:copy-text',
  quickAskShown: 'conduit:quick-ask-shown',
  quickAskExpanded: 'conduit:quick-ask-expanded',
  quickAskAim: 'conduit:quick-ask-aim',
  quickAskWords: 'conduit:quick-ask-words',
  voiceControlReady: 'conduit:voice-control-ready',
  voiceControlNeeds: 'conduit:voice-control-needs',
  voiceControlScroll: 'conduit:voice-control-scroll',
  voiceControlStopScroll: 'conduit:voice-control-stop-scroll',
  voiceControlSend: 'conduit:voice-control-send',
  voiceControlPress: 'conduit:voice-control-press',
  voiceControlCancel: 'conduit:voice-control-cancel',
  voiceControlYes: 'conduit:voice-control-yes',
  petsOut: 'conduit:pets-out',
  petAction: 'conduit:pet-action',
  petWindowState: 'conduit:pet-window-state',
  petWindowReady: 'conduit:pet-window-ready',
  petWindowSize: 'conduit:pet-window-size',
  petWindowDrag: 'conduit:pet-window-drag',
  petWindowAct: 'conduit:pet-window-act',
  petWindowHold: 'conduit:pet-window-hold',
  petWindowWalk: 'conduit:pet-window-walk',
  hotkey: 'conduit:hotkey',
  setHotkey: 'conduit:set-hotkey',
  hotkeyRecording: 'conduit:hotkey-recording',
  windowCall: 'conduit:window-call',
  windowCallState: 'conduit:window-call-state',
  endWindowCall: 'conduit:end-window-call',
  callWindowChat: 'conduit:call-window-chat',
  windowShow: 'conduit:window-show',
  probe: 'conduit:probe',
  readClientCertificate: 'conduit:read-client-certificate',
  signIn: 'conduit:sign-in',
  cancelSignIn: 'conduit:cancel-sign-in',
  cloudStatus: 'conduit:cloud-status',
  cloudSignIn: 'conduit:cloud-sign-in',
  cloudCancelSignIn: 'conduit:cloud-cancel-sign-in',
  cloudSignOut: 'conduit:cloud-sign-out',
  editHost: 'conduit:edit-host',
  signOut: 'conduit:sign-out',
  switchHost: 'conduit:switch-host',
  guestAvailable: 'conduit:guest-available',
  guestOwners: 'conduit:guest-owners',
  guestReadInvite: 'conduit:guest-read-invite',
  guestJoin: 'conduit:guest-join',
  guestResetUnreadable: 'conduit:guest-reset-unreadable',
  guestTurns: 'conduit:guest-turns',
  guestClassicGrant: 'conduit:guest-classic-grant',
  guestClassicSend: 'conduit:guest-classic-send',
  guestLiveStart: 'conduit:guest-live-start',
  guestLiveOn: 'conduit:guest-live-on',
  guestLiveEnd: 'conduit:guest-live-end',
  guestLiveSend: 'conduit:guest-live-send',
  guestLiveOver: 'conduit:guest-live-over',
  guestListen: 'conduit:guest-listen',
  guestHeard: 'conduit:guest-heard',
  guestBots: 'conduit:guest-bots',
  guestChats: 'conduit:guest-chats',
  guestPage: 'conduit:guest-page',
  guestSend: 'conduit:guest-send',
  guestCancelSend: 'conduit:guest-cancel-send',
  guestSendProgress: 'conduit:guest-send-progress',
  guestStop: 'conduit:guest-stop',
  guestAnswer: 'conduit:guest-answer',
  guestSync: 'conduit:guest-sync',
  guestLeave: 'conduit:guest-leave',
  guestTakeInvite: 'conduit:guest-take-invite',
  guestTakeRevoked: 'conduit:guest-take-revoked',
  guestTurn: 'conduit:guest-turn',
  guestRevoked: 'conduit:guest-revoked',
  guestOwnersChanged: 'conduit:guest-owners-changed',
  guestInvite: 'conduit:guest-invite',
  guestStage: 'conduit:guest-stage',
  guestUnstage: 'conduit:guest-unstage',
  guestStaged: 'conduit:guest-staged',
  guestMoveStaged: 'conduit:guest-move-staged',
  guestStagedChanged: 'conduit:guest-staged-changed',
  guestFile: 'conduit:guest-file',
  guestAvatar: 'conduit:guest-avatar',
  guestSaveFile: 'conduit:guest-save-file',
  guestSetNotify: 'conduit:guest-set-notify',
  guestReminders: 'conduit:guest-reminders',
  guestDismissReminder: 'conduit:guest-dismiss-reminder',
  guestReminder: 'conduit:guest-reminder',
  guestRing: 'conduit:guest-ring',
  guestRingOver: 'conduit:guest-ring-over',
  guestCallOn: 'conduit:guest-call-on',
  pairStart: 'conduit:pair-start',
  pairConfirm: 'conduit:pair-confirm',
  pairCancel: 'conduit:pair-cancel',
  pairEvent: 'conduit:pair-event',
  phoneSignInStart: 'conduit:phone-sign-in-start',
  phoneSignInSend: 'conduit:phone-sign-in-send',
  phoneSignInCancel: 'conduit:phone-sign-in-cancel',
  phoneSignInEvent: 'conduit:phone-sign-in-event',
  removeHost: 'conduit:remove-host',
  status: 'conduit:status',
  keptHosts: 'conduit:kept-hosts',
  keptHostsChanged: 'conduit:kept-hosts-changed',
  keptChatsChanged: 'conduit:kept-chats-changed',
  setCombined: 'conduit:set-combined',
  renameHost: 'conduit:rename-host',
  keptHttp: 'conduit:kept-http',
  checkCertificate: 'conduit:check-certificate',
  saveCertificate: 'conduit:save-certificate',
  saveHostFile: 'conduit:save-host-file',
  hostIsThisComputer: 'conduit:host-is-this-computer',
  pickLocalFolder: 'conduit:pick-local-folder',
  pickBackground: 'conduit:pick-background',
  removeBackground: 'conduit:remove-background',
  hasBackground: 'conduit:has-background',
  copyBackground: 'conduit:copy-background',
  pruneBackgrounds: 'conduit:prune-backgrounds',
  pathLinkMenu: 'conduit:path-link-menu',
  showOnComputer: 'conduit:show-on-computer',
  viewHostFile: 'conduit:view-host-file',
  cancelViewHostFile: 'conduit:cancel-view-host-file',
  viewStagedFile: 'conduit:view-staged-file',
  openHostPageInBrowser: 'conduit:open-host-page-in-browser',
  saveBytes: 'conduit:save-bytes',
  copyImage: 'conduit:copy-image',
  cardPicture: 'conduit:card-picture',
  prepareSlidePdf: 'conduit:prepare-slide-pdf',
  previewSlidePdf: 'conduit:preview-slide-pdf',
  saveSlidePdf: 'conduit:save-slide-pdf',
  cancelSlidePdf: 'conduit:cancel-slide-pdf',
  saveKanbanAttachment: 'conduit:save-kanban-attachment',
  saveChatExport: 'conduit:save-chat-export',
  keptRpc: 'conduit:kept-rpc',
  reconnect: 'conduit:reconnect',
  rpc: 'conduit:rpc',
  http: 'conduit:http',
  httpCancel: 'conduit:http-cancel',
  voiceHttpBody: 'conduit:voice-http-body',
  statusChanged: 'conduit:status-changed',
  event: 'conduit:event',
  windowMinimize: 'conduit:window-minimize',
  windowToggleMaximize: 'conduit:window-toggle-maximize',
  windowClose: 'conduit:window-close',
  language: 'conduit:language',
  setLanguage: 'conduit:set-language',
  theme: 'conduit:theme',
  storageBackup: 'conduit:storage-backup',
  saveStorage: 'conduit:save-storage',
  composerDrafts: 'conduit:composer-drafts',
  composerDraftsChanged: 'conduit:composer-drafts-changed',
  changeComposerDrafts: 'conduit:change-composer-drafts',
  restartAsk: 'conduit:restart-ask',
  releaseRestartAsk: 'conduit:release-restart-ask',
  setTheme: 'conduit:set-theme',
  appIcon: 'conduit:app-icon',
  setAppIcon: 'conduit:set-app-icon',
  appLock: 'conduit:app-lock',
  setAppLock: 'conduit:set-app-lock',
  askHost: 'conduit:ask-host',
  setAskHost: 'conduit:set-ask-host',
  studioOn: 'conduit:studio-on',
  setStudioOn: 'conduit:set-studio-on',
  studioEncoder: 'conduit:studio-encoder',
  setStudioEncoder: 'conduit:set-studio-encoder',
  workbenchOn: 'conduit:workbench-on',
  setWorkbenchOn: 'conduit:set-workbench-on',
  workbenchChanged: 'conduit:workbench-changed',
  linksOpenIn: 'conduit:links-open-in',
  setLinksOpenIn: 'conduit:set-links-open-in',
  hideDock: 'conduit:hide-dock',
  setHideDock: 'conduit:set-hide-dock',
  menuBarIcon: 'conduit:menu-bar-icon',
  setMenuBarIcon: 'conduit:set-menu-bar-icon',
  graphics: 'conduit:graphics',
  setGraphics: 'conduit:set-graphics',
  restartApp: 'conduit:restart-app',
  interfaceSize: 'conduit:interface-size',
  setInterfaceSize: 'conduit:set-interface-size',
  interfaceSizeChanged: 'conduit:interface-size-changed',
  unlock: 'conduit:unlock',
  wakeModels: 'conduit:wake-models',
  wakeDownload: 'conduit:wake-download',
  wakeCancel: 'conduit:wake-cancel',
  wakeRemove: 'conduit:wake-remove',
  wakeModelsChanged: 'conduit:wake-models-changed',
  wakeListen: 'conduit:wake-listen',
  wakeHeard: 'conduit:wake-heard',
  wakeListener: 'conduit:wake-listener',
  /** The listener window's own: its model, its phrases, and what it hears. */
  wakeModelCopy: 'conduit:wake-model-copy',
  wakeModelUrl: 'conduit:wake-model-url',
  wakePhrases: 'conduit:wake-phrases',
  wakeReport: 'conduit:wake-report',
  wakeFinish: 'conduit:wake-finish',
  deviceReports: 'conduit:device-reports',
  sendDeviceReports: 'conduit:send-device-reports',
  declineDeviceReports: 'conduit:decline-device-reports',
  deviceReportsChanged: 'conduit:device-reports-changed',
  graphicsChanged: 'conduit:graphics-changed',
  updateState: 'conduit:update-state',
  loginItem: 'conduit:login-item',
  thisComputerState: 'conduit:this-computer-state',
  thisComputerSet: 'conduit:this-computer-set',
  thisComputerStop: 'conduit:this-computer-stop',
  thisComputerChanged: 'conduit:this-computer-changed',
  pcControlState: 'conduit:pc-control-state',
  pcControlSet: 'conduit:pc-control-set',
  pcControlInstall: 'conduit:pc-control-install',
  pcControlDelete: 'conduit:pc-control-delete',
  pcControlRun: 'conduit:pc-control-run',
  pcControlTalk: 'conduit:pc-control-talk',
  pcControlAsk: 'conduit:pc-control-ask',
  pcControlCloseAsk: 'conduit:pc-control-close-ask',
  pcControlStoppedElsewhere: 'conduit:pc-control-stopped-elsewhere',
  pcControlStop: 'conduit:pc-control-stop',
  pcControlChanged: 'conduit:pc-control-changed',
  pcControlStopped: 'conduit:pc-control-stopped',
  setLoginItem: 'conduit:set-login-item',
  openStartupSettings: 'conduit:open-startup-settings',
  checkForUpdates: 'conduit:check-for-updates',
  downloadUpdate: 'conduit:download-update',
  installUpdate: 'conduit:install-update',
  setAutoUpdate: 'conduit:set-auto-update',
  updateStateChanged: 'conduit:update-state-changed',
  pluginRelease: 'conduit:plugin-release',
  liveOpen: 'conduit:live-open',
  liveOpenMinted: 'conduit:live-open-minted',
  pageUrl: 'conduit:page-url',
  hostPageKey: 'conduit:host-page-key',
  pageServed: 'conduit:page-served',
  screenshot: 'conduit:screenshot',
  pickScreenshot: 'conduit:pickScreenshot',
  liveSend: 'conduit:live-send',
  screenOpen: 'conduit:screen-open',
  liveClose: 'conduit:live-close',
  liveEvent: 'conduit:live-event'
} as const

/** What a live call's socket (opened by the main process) reports. */
export type LiveSocketEvent =
  | { id: string; type: 'open' }
  | { id: string; type: 'message'; data: string }
  /** A binary socket's frame (a bot's screen stream, Hermes' speech). */
  | { id: string; type: 'binary'; data: Uint8Array }
  | { id: string; type: 'close'; code: number; reason: string }
  | { id: string; type: 'error'; message: string }

/** Hermes' live speech to text, which every dictation streams to while it records (liveDictation.ts). */
export const TRANSCRIBE_SOCKET_PATH = '/api/audio/transcribe-stream'

/** Hermes' streamed speech, text in and PCM out, which speaks a Classic call's reply as it's written (hermesSpeechStream.ts). */
export const SPEAK_STREAM_SOCKET_PATH = '/api/audio/speak-stream'

/** The token routes whose minted socket the main process opens (Gemini Live's). */
export const LIVE_TOKEN_PATHS = ['/api/plugins/conduit_push/gemini-live/token', '/api/plugins/conduit_push/qwen-live/token']

/** Alibaba Cloud's realtime hosts, the only ones a Qwen Live credential is sent to (the phone's QwenLiveSocket.request). */
const QWEN_HOSTS = ['.cn-beijing.maas.aliyuncs.com', '.ap-southeast-1.maas.aliyuncs.com']
/** The Bailian (百炼) Token Plan's realtime host: the only one its plan key is sent to. */
export const QWEN_TOKEN_PLAN_HOST = 'token-plan.cn-beijing.maas.aliyuncs.com'
/** How a plan key starts: a personal plan's, and a team's (hermes-conduit issue 5664). */
const QWEN_PLAN_KEYS = ['sk-sp-', 'sk-spd-']

export type MintedSocket =
  | { ok: true; url: string; headers?: Record<string, string>; model: string | null; voice: string | null; tokenPlan?: boolean }
  | { ok: false; error: string }

/**
 * A minted credential's socket, after the phone's GeminiLiveToken: Gemini's
 * `websocket_url` (wss only) with the single-use token as `access_token`;
 * Qwen's on Alibaba Cloud's realtime path, with the temporary key (`st-…`)
 * in the upgrade's Authorization header. On the Bailian Token Plan's host,
 * when the plan mints no temporary key, the plan key itself (`sk-sp-…`, a team's `sk-spd-…`), for
 * that host alone (Eric's ruling, 2026-12-16).
 */
export function mintedSocket(response: unknown): MintedSocket {
  const r = (response ?? {}) as Record<string, unknown>
  const text = (v: unknown) => (typeof v === 'string' && v ? v : null)
  if (r.ok !== true) return { ok: false, error: text(r.reason) ?? text(r.error) ?? 'unavailable' }
  const token = text(r.token)
  let url: URL | null = null
  try {
    url = new URL(text(r.websocket_url) ?? '')
  } catch {
    url = null
  }
  if (!token || !url || url.protocol !== 'wss:') return { ok: false, error: 'malformed' }
  if (r.provider === 'qwen') {
    const host = url.hostname.toLowerCase()
    const tokenPlan = host === QWEN_TOKEN_PLAN_HOST
    const credential = token.startsWith('st-') || (tokenPlan && QWEN_PLAN_KEYS.some(prefix => token.startsWith(prefix)))
    if (!credential || !QWEN_HOSTS.some(suffix => host.endsWith(suffix)) || url.pathname !== '/api-ws/v1/realtime')
      return { ok: false, error: 'Invalid Qwen Live credential.' }
    return { ok: true, url: url.toString(), headers: { Authorization: `Bearer ${token}` }, model: text(r.model), voice: text(r.voice), tokenPlan }
  }
  if (!url.searchParams.has('access_token')) url.searchParams.set('access_token', token)
  return { ok: true, url: url.toString(), model: text(r.model), voice: text(r.voice) }
}

/** Run on this computer (main/thisComputer.ts), as Settings keeps it. */
export interface ThisComputerSettings {
  on: boolean
  /** The bots allowed, each a dashboard's address and a profile id (shared/pcControl.ts pcAllowKey). */
  bots: string[]
}

export interface ThisComputerState extends ThisComputerSettings {
  /** The shell commands run with ("Git Bash (not installed)" when there's none). */
  shell: string
  shellReady: boolean
  /** Hermes may also see and use the screen: Control from Hermes' driver is downloaded. */
  screen: boolean
  platform: 'windows' | 'mac' | 'linux'
  /** Commands running here now, and asks on screen. */
  running: number
  asking: number
}

/** Control from Hermes, as Settings keeps it. */
export interface PcControlSettings {
  on: boolean
  /** The name bots know this computer by. Empty: the computer's own. */
  name: string
  /** The bots allowed to ask, each a dashboard's address and a profile id (shared/pcControl.ts pcAllowKey). */
  bots: string[]
}

export interface PcControlState extends PcControlSettings {
  /** This computer's id for the plugin. */
  id: string
  /** The name in use (the computer's own when `name` is empty). */
  shownName: string
  platform: 'windows' | 'mac' | 'linux'
  /** `missing` until downloaded; `unsupported` where cua-driver has no build. */
  driver: 'ready' | 'missing' | 'downloading' | 'failed' | 'unsupported'
  progress: number
  /** A bot is driving now: its name, its dashboard's name and its chat. */
  active: { bot: string; host: string; chat: string } | null
  stopKeys: string
  /** How many times Stop was pressed since launch: an action fetched before the latest Stop doesn't run. */
  stops: number
}

/** One action from GET /pc/next, with the bot's name for the ask and the bar. */
export interface PcRequest {
  id: string
  session: string
  chat: string
  action: string
  args: Record<string, unknown>
  needs_ok: boolean
  takes_over?: string
  /** The phone's copy of the ask (plugin 0.204+): the dialog follows it, and the first answer counts. */
  ask?: string
  bot: string
  profile: string
  /** The dashboard asked for the work (its address), which the allow list is kept by. */
  host: string
  /** That dashboard's name, for the ask and the bar. */
  hostName: string
  /** `stops` when the renderer fetched it, so Stop pressed after that stops it too. */
  gen?: number
}

/**
 * Open at sign-in: `switch` where Conduit turns it on and off itself (the
 * Windows installer, the Mac), `system` where Windows' Startup apps does (the
 * Microsoft Store's copy), `none` where it isn't offered (a run from source, Linux).
 */
export interface LoginItemState {
  kind: 'switch' | 'system' | 'none'
  on: boolean
}

/** A ringing call's system notification: the ring's id, and its words as the page's language has them. */
export interface CallNotice {
  id: string
  /** "Atlas wants to talk". */
  title: string
  /** The chat it is about, when it has a name. */
  chat: string
  /** What the call is about. */
  reason: string
  /** The buttons' words. */
  answer: string
  decline: string
}

/** A page's system notification (main/pageNotice.ts). */
export interface PageNotice {
  id: string
  /** A newer one with the same tag takes its place. */
  tag: string
  title: string
  body: string
  silent: boolean
  /** The chat a click opens once the page that showed it has gone. */
  chat?: OpenChatRequest
}

/** A click on a page's notification, or its going away. */
export interface PageNoticeEvent {
  id: string
  what: 'click' | 'close'
}

/** What was done on a call's notification: a button, a click on it (which opens the window on the banner), or it went away unanswered. */
export interface CallNoticeAction {
  id: string
  what: 'answer' | 'decline' | 'open' | 'gone'
}
