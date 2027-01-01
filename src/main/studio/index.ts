/**
 * CollaborativeIA Studio in the main process: the productions the person opened
 * (registry.json in Conduit's data folder), FFmpeg, the local server agents
 * reach through the MCP bridge, and the Studio window.
 *
 * A production is any folder with a scene project in it; Studio keeps its own
 * files in the folder's `.conduit-studio`, so the production moves with the
 * folder and nothing is uploaded anywhere.
 */
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell, type IpcMainInvokeEvent } from 'electron'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statfsSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { t } from '../../shared/i18n'
import { NEED_FILE, cutCopyName, filmChatTitle, type EncoderPreference, type ProductionCard, type ProductionEntry, type StudioView, type VideoEncoding } from '../../shared/studio'
import { chooseStudioEncoder, resolvedLanguage, studioEncoderChoice } from '../settings'
import { keepWindowPlace, openingPlace } from '../windowPlaces'
import { pcControlState } from '../pcControl'
import { ChatTurns, HermesRelay, reachWith, type HermesLink } from './hermes'
import { FILMS_CAPABILITY, FilmMirror, readMirror, type MirrorFilm } from './mirror'
import { resolveVideoEncoding, toolVersion, type Tools } from './media'
import { DATA_DIR, POSTER, Production, forgetGlance, glanceOf, type CommandTrust } from './production'
import { fileTrust } from './trust'
import { CodexHost, savedThread, type CodexProduction } from './codex'
import { ClaudeHost, savedClaude } from './claude'
import { FilmChats } from './filmChat'
import { HOST_CAPABILITY, HostFilms, relOfHost } from './hostFilms'
import { bringHere, sendToHost, type MoveSizes } from './move'
import { sizeWords } from './hermes'
import { Films } from './films'
import { actOn, NOT_HERE, type Act, type ActHooks } from './acts'
import { requestCutExport } from './exportSelection'
import { saveCutCopy } from './saveCutCopy'
import { RoomsKept } from './roomKept'
import { LooksCache, type HostLooks } from './looks'
import { bridgeEntry, findNode } from './bridgeLaunch'
import { localReach } from './reach'
import { electronSceneRenderer } from './render'
import { StudioServer } from './server'

/** IPC channels of the Studio window, written out again in its sandboxed preload (src/preload/studio.ts). */
export const STUDIO_IPC = {
  list: 'conduit:studio-list',
  poster: 'conduit:studio-poster',
  openFolder: 'conduit:studio-open-folder',
  open: 'conduit:studio-open',
  forget: 'conduit:studio-forget',
  view: 'conduit:studio-view',
  act: 'conduit:studio-act',
  mcpConfig: 'conduit:studio-mcp-config',
  language: 'conduit:studio-language',
  changed: 'conduit:studio-changed',
  settings: 'conduit:studio-settings',
  /** Main asks the window to show a production (from a chat's side panel). */
  show: 'conduit:studio-show'
} as const

const dataDir = () => join(app.getPath('userData'), 'studio')
/** Videos, or home where the system names no Videos folder (Linux without xdg-user-dirs). */
const videosDir = () => {
  try {
    return app.getPath('videos')
  } catch {
    return app.getPath('home')
  }
}
/** Where bot-started productions go. */
export const studioHome = () => join(videosDir(), 'CollaborativeIA Studio')
const registryFile = () => join(dataDir(), 'registry.json')
const trustFile = () => join(dataDir(), 'commands.json')

/**
 * The person's answers to render commands, by production folder: in Conduit's own data folder, so a production
 * folder that arrives from someone else can't carry its own permission to run a command.
 */
const commandTrust: CommandTrust = fileTrust(trustFile)
export const endpointFile = () => join(dataDir(), 'endpoint.json')
/**
 * The same address in the home folder: a packaged app (Claude desktop on Windows) gives what it starts a
 * private copy of AppData, where an old endpoint.json from a Conduit started inside it can outlive that Conduit.
 * The bridge reads both and skips one whose Conduit has quit.
 */
export const homeEndpointFile = () => join(homedir(), '.conduit', 'studio-endpoint.json')

// ---- FFmpeg: Conduit doesn't ship it; it finds the one on this computer

let tools: Tools | null = null
// bumped by every Settings encoder choice: a probe that started earlier must not overwrite the newer choice
let encoderGeneration = 0
let toolsProblem: string | null = 'Looking for FFmpeg…'

function candidates(name: string): string[] {
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  const out = (process.env.PATH ?? '').split(delimiter).filter(Boolean).map(d => join(d, exe))
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local')
    out.push(join(local, 'Microsoft', 'WinGet', 'Links', exe))
    const pkgs = join(local, 'Microsoft', 'WinGet', 'Packages')
    try {
      for (const p of readdirSync(pkgs).filter(d => /ffmpeg/i.test(d)))
        for (const v of readdirSync(join(pkgs, p))) out.push(join(pkgs, p, v, 'bin', exe))
    } catch {
      /* no winget packages */
    }
    out.push(join('C:', 'ffmpeg', 'bin', exe), join(process.env.ProgramFiles ?? 'C:\\Program Files', 'ffmpeg', 'bin', exe))
  } else out.push(join('/opt/homebrew/bin', exe), join('/usr/local/bin', exe), join('/usr/bin', exe))
  return [...new Set(out)].filter(f => existsSync(f))
}

export async function findTools(): Promise<void> {
  for (const ffmpeg of candidates('ffmpeg')) {
    const ffprobe = ffmpeg.replace(/ffmpeg(\.exe)?$/i, m => m.replace(/ffmpeg/i, 'ffprobe'))
    if ((await toolVersion(ffmpeg)) && (await toolVersion(ffprobe))) {
      tools = { ffmpeg, ffprobe }
      // NVENC only after a tiny actual encode proves it works; otherwise x264 with the reason Studio shows
      const gen = encoderGeneration
      const video = await resolveVideoEncoding(tools, studioEncoderChoice())
      // a Settings choice made while the probe ran is newer: it keeps the encoder it resolved
      if (gen === encoderGeneration) tools.video = video
      toolsProblem = null
      for (const p of productions.values()) p.start()
      return
    }
  }
  tools = null
  toolsProblem =
    process.platform === 'win32'
      ? 'Studio needs FFmpeg to render. Install it (winget install Gyan.FFmpeg), then reopen Studio.'
      : process.platform === 'darwin'
        ? 'Studio needs FFmpeg to render. Install it (brew install ffmpeg), then reopen Studio.'
        : 'Studio needs FFmpeg to render. Install it with your package manager, then reopen Studio.'
}

/** The encoder Studio encodes with now, and the fallback reason when it isn't the one asked for. */
export function studioEncoding(): VideoEncoding {
  const preference = studioEncoderChoice()
  return tools?.video ? { ...tools.video, preference } : { preference, encoder: 'libx264', reason: null }
}

/** Saves Settings' Auto / GPU / CPU choice and resolves the encoder again at once when FFmpeg is already found. */
export async function setStudioEncoder(preference: unknown): Promise<VideoEncoding> {
  const valid: EncoderPreference = preference === 'gpu' || preference === 'cpu' ? preference : 'auto'
  chooseStudioEncoder(valid)
  const gen = ++encoderGeneration
  if (tools) {
    const video = await resolveVideoEncoding(tools, valid)
    if (gen === encoderGeneration) tools.video = video
  }
  // an open Studio window shows the encoder in use and the fallback banner: tell it the choice changed
  for (const p of productions.values()) p.emit('change')
  return studioEncoding()
}

// ---- productions

/** The films Studio knows here and the ones open (films.ts): what opens one wires it to the window, the chats beside it and its copy on Hermes. */
const films = new Films({
  registryFile,
  home: studioHome,
  create: folder => {
    const p = new Production({ folder, tools: () => tools, renderer: electronSceneRenderer(), reach, trust: commandTrust, clipPage: (id, scene) => server?.clipPage(id, scene) ?? 'about:blank' })
    p.on('change', () => {
      studioWindow?.webContents.send(STUDIO_IPC.changed, p.id)
      besideChanged(p.id)
      mirror?.changed(p.id)
    })
    return p
  },
  opened: (p, keep) => {
    if (keep) mirror?.unforget(p.id)
    if (tools) p.start()
    mirror?.changed(p.id)
  },
  started: p => studioWindow?.webContents.send(STUDIO_IPC.changed, p.id)
})
const productions = films.open
let server: StudioServer | null = null
let relay: HermesRelay | null = null
let studioWindow: BrowserWindow | null = null
let codex: CodexHost | null = null
let claude: ClaudeHost | null = null
let filmChats: FilmChats | null = null
/** Each open film's copy on the person's Hermes host, for the phone (mirror.ts). */
let mirror: FilmMirror | null = null
/** The films whose home is the person's Hermes host, which the window opens through the plugin (hostFilms.ts). */
let hostFilms: HostFilms | null = null
/** The open production an agent object belongs to (a production pokes its own agents). */
const holderOf = (a: { id: string }) => [...productions.values()].find(p => p.agentById(a.id) === a)
const reach = reachWith(
  localReach,
  // a Hermes bot is reached in its chat for the film, made the first time Studio reaches it
  () =>
    relay && {
      capabilities: a => relay!.capabilities(a),
      poke: (a, text) => {
        const p = holderOf(a)
        return p && filmChats ? filmChats.poke(p, a, text, (b, t) => relay!.poke(b, t)) : relay!.poke(a, text)
      }
    },
  () => codex && { capabilities: a => codex!.capabilities(a, agentProductionOf(a)), poke: (a, text) => codex!.poke(a, agentProductionOf(a), text) },
  () => claude && { capabilities: a => claude!.capabilities(a, agentProductionOf(a)), poke: (a, text) => claude!.poke(a, agentProductionOf(a), text) }
)

function asCodexProduction(p: Production): CodexProduction {
  return { id: p.id, title: p.title, folder: p.folder, data: p.data, log: line => p.log(line), changed: () => p.changed(), turnEnded: key => p.turnEnded(key), said: (key, text) => p.said(key, text) }
}

/** The open production a Codex or Claude Code agent belongs to, by the thread or session Studio kept for it. */
function agentProductionOf(a: { sessionId?: string; id?: string }): CodexProduction | undefined {
  const open = [...productions.values()]
  const p = open.find(x => !!a.sessionId && (savedThread(x.data)?.key === a.sessionId || savedClaude(x.data)?.key === a.sessionId)) ?? open.find(x => !!a.id && !!x.agentById(a.id))
  return p && asCodexProduction(p)
}

/** The dashboards Conduit is connected to, for the Hermes bots' relay; main's index sets them once. */
let hermesHosts: { hosts: () => string[]; link: (host: string) => HermesLink | null } = { hosts: () => [], link: () => null }
/** The address of Conduit's own chat page for a chat, docked (main's index sets it): '' when the app page isn't loaded. */
let chatPage: (chat: { id: string; host: string; profile: string; title: string; author: string; studio: true }) => string = () => ''
/** Main's index says how a docked chat in Studio's window is let in and wired (its gateway calls and events). */
let watchChats: (win: BrowserWindow) => void = () => {}
export function setStudioChats(c: { page: typeof chatPage; watch: typeof watchChats }): void {
  chatPage = c.page
  watchChats = c.watch
}
export function setStudioHermes(h: typeof hermesHosts): void {
  hermesHosts = h
}

/**
 * A host started keeping films (Conduit started, the link came back, its plugin was updated): the films opened here
 * lately go up now, not only when one next changes, so the phone isn't left with an old copy, or none, until the
 * person opens each one in Studio.
 */
function catchUp(): void {
  const owner = mirror
  if (owner) films.catchUp(id => owner.changed(id), () => mirror === owner)
}

/** A film as its copy on Hermes needs it: its view, its bots' hosts and the person's acts. */
function mirrorFilm(p: Production): MirrorFilm {
  return {
    id: p.id,
    title: p.title,
    folder: p.folder,
    data: p.data,
    view: () => (server ? p.view(server.filesBase(p.id), toolsProblem) : null),
    botHosts: () =>
      p
        .agentList()
        .filter(a => a.kind === 'hermes' && !!a.host)
        .sort((x, y) => (y.lastCall || 0) - (x.lastCall || 0))
        .map(a => a.host!),
    act: a => act(p.id, a as Act)
  }
}

/** The Hermes chats with a turn running, from main's gateway events (studioGatewayEvent). */
const chatTurns = new ChatTurns()

/**
 * A gateway event from a dashboard (main's index passes each one): a turn starting or ending in a bot's chat shows
 * that bot working or not in its productions, and an ended one clears what it last said it was doing.
 */
export function studioGatewayEvent(host: string, event: { type?: string; session_id?: string }): void {
  if (chatTurns.note(host, event)) turnChanged(host, event.session_id!, !chatTurns.has(host, event.session_id!))
}

function turnChanged(host: string, id: string, ended: boolean): void {
  for (const p of productions.values()) {
    const a = p.agentList().find(x => x.kind === 'hermes' && x.host === host && (x.chat === id || x.sessionId === id))
    if (!a) continue
    if (ended && a.sessionId) p.turnEnded(a.sessionId)
    p.changed()
  }
}

/**
 * Whether the config can leave the data file out: the installed app on the data folder it always uses (no
 * --user-data-dir, not a dev run, devProfile.ts), and the home folder's copy written and naming this Conduit (a
 * locked-down home may refuse it, and then the config names the data file as before).
 */
export function foundThroughHome(): boolean {
  if (!app.isPackaged || app.commandLine.hasSwitch('user-data-dir')) return false
  try {
    return (JSON.parse(readFileSync(homeEndpointFile(), 'utf8')) as { pid?: number }).pid === process.pid
  } catch {
    return false
  }
}

/** Node 18+ on a Windows PC, found each time Studio starts; the bridge runs under it there (bridgeLaunch.ts). */
let bridgeNode: string | null = null
let nodeProbe: Promise<void> = Promise.resolve()
let nodeProbeRun = 0

/** Forgets the Node found before and, when Studio starts or its config is copied, looks again; a look that a stop or a newer start overtook is dropped. */
function probeNode(look: boolean): void {
  bridgeNode = null
  const run = ++nodeProbeRun
  nodeProbe = Promise.resolve()
  if (!look || process.platform !== 'win32' || !app.isPackaged) return
  nodeProbe = findNode().then(n => {
    if (run === nodeProbeRun) bridgeNode = n
  }, () => {})
}

/** The MCP config an agent on this computer adds once to reach Studio; only Studio's own Codex names a production. */
export function mcpConfig(productionId?: string): object {
  // Main is bundled into out/main, so resources/ is two folders up however the app was started.
  const bridge = app.isPackaged ? join(process.resourcesPath, 'studio-mcp.js') : join(__dirname, '../../resources', 'studio-mcp.js')
  return {
    mcpServers: {
      'conduit-studio': bridgeEntry({
        platform: process.platform,
        packaged: app.isPackaged,
        execPath: process.execPath,
        bridge,
        node: bridgeNode,
        comspec: process.env.ComSpec,
        env: {
          // the installed app is found through the home folder's copy, so the config a person adds once names no
          // data file; a dev run, another data folder or an unwritable home names its own (and Studio's Codex)
          ...(productionId || !foundThroughHome() ? { STUDIO_ENDPOINT: endpointFile() } : {}),
          ...(productionId ? { STUDIO_PRODUCTION: productionId } : {})
        }
      })
    }
  }
}

// ---- beside a bot's chat: the production that bot works on, in the chat's side panel

let besideChanged: (id: string) => void = () => {}
/** Main's index says where a production's changes go (the main window and the chats' own windows). */
export function onStudioBesideChanged(fn: (id: string) => void): void {
  besideChanged = fn
}

/** The production a Hermes bot works on now (the open one it last called from), as the Studio window sees it. */
export function studioBeside(host: string, profile: string): StudioView | null {
  if (!server || typeof host !== 'string' || typeof profile !== 'string') return null
  let best: { p: Production; at: number } | null = null
  for (const p of productions.values()) {
    const a = p.hermesAgent(host, profile || 'default')
    if (a && (!best || a.lastCall > best.at)) best = { p, at: a.lastCall }
  }
  return best ? best.p.view(server.filesBase(best.p.id), toolsProblem) : null
}

/** What the side panel may do: a note on the Working Cut's frame, sent at once to the bot beside it. */
export async function studioBesideNote(id: string, note: { frame: number; text: string; host: string; profile: string }): Promise<{ ok: boolean; why?: string }> {
  const p = productions.get(id)
  if (!p || !server) return { ok: false, why: 'That production is no longer open.' }
  const text = String(note.text ?? '').trim().slice(0, 4000)
  if (!text) return { ok: false, why: 'Say what should change.' }
  const to = p.hermesAgent(String(note.host), String(note.profile || 'default'))?.id
  try {
    await act(id, { op: 'change', where: 'cut', cut: 'working', frame: Math.max(0, Math.floor(Number(note.frame) || 0)), text, now: true, to })
  } catch (e) {
    // the frame couldn't be read (FFmpeg gone, the Cut's file unreadable): say so where the note was typed
    return { ok: false, why: (e as Error).message }
  }
  return { ok: true }
}

// ---- the window

export function openStudioWindow(productionId?: string): void {
  if (!server) return
  if (productionId) films.lastUsed = productionId
  if (studioWindow && !studioWindow.isDestroyed()) {
    if (productionId) studioWindow.webContents.send(STUDIO_IPC.show, productionId)
    if (studioWindow.isMinimized()) studioWindow.restore()
    studioWindow.show()
    studioWindow.focus()
    return
  }
  const place = openingPlace('studio', { width: 1440, height: 900 }, { width: 960, height: 600 })
  const win = new BrowserWindow({
    ...place.bounds,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'CollaborativeIA Studio',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f5f5f7',
    autoHideMenuBar: true,
    // the Room docks a bot's film chat as Conduit's own chat page; main's index lets in only that (watchChats)
    webPreferences: { preload: join(__dirname, '../preload/studio.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: true }
  })
  studioWindow = win
  watchChats(win)
  keepWindowPlace(win, 'studio', place)
  win.on('ready-to-show', () => (place.maximized ? win.maximize() : win.show()))
  win.on('closed', () => {
    studioWindow = null
    // nobody is watching a Cut once the window is gone, so tidying may take the file it held
    for (const p of productions.values()) p.showing(null)
  })
  // the window stays on its own page; the Stage's frame shows the scene's page; links open in the browser
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (ev, url) => {
    if (url !== win.webContents.getURL()) ev.preventDefault()
  })
  win.webContents.on('will-frame-navigate', ev => {
    if (!ev.isMainFrame && !/^https?:/i.test(ev.url)) ev.preventDefault()
  })
  const query = productionId ? `?p=${encodeURIComponent(productionId)}` : ''
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(`${process.env.ELECTRON_RENDERER_URL}/studio.html${query}`)
  else void win.loadFile(join(__dirname, '../renderer/studio.html'), productionId ? { query: { p: productionId } } : undefined)
}

const fromStudio = (e: IpcMainInvokeEvent) => !!studioWindow && e.sender === studioWindow.webContents

/** A production as Home shows it: what its saved state holds, and while it is open, its render and the agents working. */
function card(r: ProductionEntry): ProductionCard {
  const missing = !existsSync(r.folder)
  const p = productions.get(r.id)
  // a card draws its render and who is at work, never the whole view (Home asks again on every change)
  return {
    ...r,
    open: !!p,
    missing,
    glance: missing ? null : glanceOf(r.folder),
    ...(p ? p.glance() : {})
  }
}

function view(id: string): StudioView | null {
  const p = films.byId(id)
  if (!p || !server) return null
  films.lastUsed = id
  return p.view(server.filesBase(id), toolsProblem)
}

/** What the window's acts need from Conduit around the film (acts.ts). */
const hooks: ActHooks = {
  retitled: p => films.retitle(p),
  cutApproved: (p, key, n) => void filmChats?.approved(p, key, n),
  agentForgotten: (p, id) => {
    // forgetting the Codex or Claude Code Studio started stops it too
    const agent = p.agentById(id)
    if (agent?.kind === 'codex' && agent.sessionId && savedThread(p.data)?.key === agent.sessionId) codex?.stop(p.id)
    if (agent?.kind === 'claude-code' && agent.sessionId && savedClaude(p.data)?.key === agent.sessionId) claude?.stop(p.id)
  }
}

/** How the person keeps each film's Room, here and on the film's Hermes host with their phone's. */
const rooms = new RoomsKept({
  file: () => join(dataDir(), 'rooms.json'),
  where: id => {
    const home = hostFilms?.homeOf(id)
    // a host film's bots are its own host's, and the main profile's copy is there whichever they are
    if (home) return { host: home.host, profiles: home.profiles }
    const p = films.byId(id)
    const host = p && readMirror(p.data).host
    return p && host ? { host, profiles: p.agentList().filter(a => a.kind === 'hermes' && a.host === host).map(a => a.profile ?? '') } : null
  },
  link: host => hermesHosts.link(host),
  computer: () => pcControlState().id,
  changed: id => studioWindow?.webContents.send(STUDIO_IPC.changed, id)
})

async function act(id: string, a: Act): Promise<unknown> {
  if (a.op === 'room') return rooms.set(id, a.room)
  if (hostFilms?.has(id)) return hostAct(hostFilms, id, a)
  const p = films.byId(id)
  if (!p) throw new Error('That production is no longer open.')
  films.lastUsed = id
  const done = await actOn(p, a, hooks)
  if (done !== NOT_HERE) return done
  // what only the window does: a dialog, the folder, Codex and Claude Code, the Room's docked chat
  switch (a.op) {
    case 'codex-check':
      return codex ? codex.availability() : { ok: false, why: 'CollaborativeIA Studio is off' }
    case 'codex-start': {
      if (!codex) return { ok: false, why: 'CollaborativeIA Studio is off' }
      const r = await codex.start(asCodexProduction(p), String(a.text ?? '').slice(0, 4000))
      p.changed()
      return r
    }
    case 'claude-check':
      return claude ? claude.availability() : { ok: false, why: 'CollaborativeIA Studio is off' }
    case 'claude-start': {
      if (!claude) return { ok: false, why: 'CollaborativeIA Studio is off' }
      const r = await claude.start(asCodexProduction(p), String(a.text ?? '').slice(0, 4000))
      p.changed()
      return r
    }
    case 'chat-open': {
      // the Room opens on a bot: its chat for this film (made the first time; on a gateway that owns its sessions the handoff goes in as a hidden first turn), as Conduit's own chat page
      const agent = p.agentById(String(a.agent))
      if (!agent) throw new Error('That agent left this production.')
      if (!filmChats) throw new Error('CollaborativeIA Studio is off')
      // a dashboard Conduit has left can't show the chat: say so (with Try again) instead of a blank page
      if (agent.kind === 'hermes' && agent.host && !hermesHosts.hosts().includes(agent.host))
        throw new Error(`${agent.name}’s Hermes isn’t connected in Conduit right now. Open its dashboard, then try again.`)
      const { chat } = await filmChats.ensure(p, agent)
      const url = chatPage({ id: chat, host: agent.host!, profile: agent.profile || 'default', title: agent.chatName ?? filmChatTitle(p.title), author: agent.name, studio: true })
      if (!url) throw new Error('CollaborativeIA’s chats aren’t open on this computer right now.')
      return { url }
    }
    case 'page-folder': {
      mkdirSync(p.pages.folder, { recursive: true })
      return shell.openPath(p.pages.folder)
    }
    case 'agent-looks':
      return agentLooks(p, a.fresh === true)
    case 'move-to-host':
      return moveToHost(p)
    case 'codex-stop':
      codex?.stop(p.id)
      p.changed()
      return { ok: true }
    case 'reveal':
      return shell.openPath(p.folder)
    case 'export-cut': {
      const kind = a.cut === 'approved' ? 'approved' : 'working'
      const exportJob = await requestCutExport(p, kind, a.key, async () => {
        if (!studioWindow) return undefined
        const r = await dialog.showSaveDialog(studioWindow, {
          defaultPath: join(videosDir(), cutCopyName(p.title, kind === 'approved' ? t('Approved Cut') : t('Working Cut'), new Date())),
          filters: [{ name: t('Video'), extensions: ['mp4'] }]
        })
        return r.canceled ? undefined : r.filePath
      })
      if (!exportJob) return null
      void exportJob.completion.catch(e => p.log(`Export failed: ${(e as Error).message}`))
      return { started: exportJob.path }
    }
    case 'save-cut': {
      // a copy of the Cut the person is watching, as Studio plays it, wherever they pick
      const from = p.cutFileFor(String(a.file))
      if (!from) throw new Error(t('That Cut was made again since. Save the one showing now.'))
      if (!studioWindow) return null
      const r = await dialog.showSaveDialog(studioWindow, {
        defaultPath: join(videosDir(), cutCopyName(p.title, String(a.name ?? ''), new Date())),
        filters: [{ name: t('Video'), extensions: ['mp4'] }]
      })
      if (r.canceled || !r.filePath) return null
      await saveCutCopy(from, r.filePath)
      return { saved: r.filePath }
    }
    case 'add-clips': {
      if (!studioWindow) return null
      const r = await dialog.showOpenDialog(studioWindow, { defaultPath: p.folder, properties: ['openFile', 'multiSelections'], filters: [{ name: t('Video clips'), extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }] })
      return r.canceled ? null : p.addClips(r.filePaths)
    }
    case 'add-own': {
      // picked here (dropped paths are actOn's): one file of the kind asked for fills a need
      if (!studioWindow) return null
      const need = typeof a.need === 'string' ? p.needs().find(n => n.id === a.need && !n.filled && !n.dropped) : undefined
      const r = await dialog.showOpenDialog(studioWindow, {
        properties: need ? ['openFile'] : ['openFile', 'multiSelections'],
        filters: [need ? { name: need.kind === 'video' ? t('Clips') : need.kind === 'audio' ? t('Sounds') : t('Stills'), extensions: NEED_FILE[need.kind] } : { name: t('Stills, clips and sounds'), extensions: Object.values(NEED_FILE).flat() }]
      })
      if (r.canceled) return null
      return actOn(p, { ...a, paths: r.filePaths }, hooks)
    }
    case 'inbox':
      return shell.openPath(p.inbox())
    case 'music': {
      if (!studioWindow) return null
      const r = await dialog.showOpenDialog(studioWindow, { defaultPath: p.folder, properties: ['openFile'], filters: [{ name: t('Music'), extensions: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'] }] })
      return r.canceled ? null : p.setMusic(r.filePaths[0])
    }
  }
  return null
}

/** What the window does in a film whose home is the Hermes host: what needs this computer (a dialog, a chat page, the bots' faces) here, the rest there (hostFilms.ts). */
async function hostAct(hosted: HostFilms, id: string, a: Act): Promise<unknown> {
  const v = server ? await hosted.view(id, server.hostFilesBase(id)) : null
  if (!v?.home) throw new Error(t('That film is no longer on your Hermes host.'))
  const home = v.home
  switch (a.op) {
    case 'chat-open': {
      const agent = v.agents.find(x => x.id === String(a.agent))
      if (!agent) throw new Error('That agent left this production.')
      if (agent.kind !== 'hermes' || !agent.chat) throw new Error(t('Its chat for this film starts with the first note it gets.'))
      const url = chatPage({ id: agent.chat, host: home.host, profile: agent.profile || 'default', title: agent.chatName ?? filmChatTitle(v.title), author: agent.name, studio: true })
      if (!url) throw new Error('CollaborativeIA’s chats aren’t open on this computer right now.')
      return { url }
    }
    case 'agent-looks': {
      // the engine's bots are on the dashboard the film is read from
      const agents: Record<string, { host: string; profile: string }> = {}
      for (const x of v.agents) if (x.kind === 'hermes') agents[x.id] = { host: home.host, profile: x.profile || 'default' }
      const look = Object.keys(agents).length ? await looks.forHost(home.host, hermesHosts.link(home.host), a.fresh === true) : null
      return { agents, hosts: look ? { [home.host]: look } : {} }
    }
    case 'move-here':
      return moveHere(hosted, id, v.title, home.host)
    case 'save-cut': {
      const rel = relOfHost(id, String(a.file))
      const from = rel ? await hosted.file(id, rel) : null
      if (!from) throw new Error(t('That Cut was made again since. Save the one showing now.'))
      if (!studioWindow) return null
      const r = await dialog.showSaveDialog(studioWindow, {
        defaultPath: join(videosDir(), cutCopyName(v.title, String(a.name ?? ''), new Date())),
        filters: [{ name: t('Video'), extensions: ['mp4'] }]
      })
      if (r.canceled || !r.filePath) return null
      await saveCutCopy(from, r.filePath)
      return { saved: r.filePath }
    }
    case 'add-own': {
      if (Array.isArray(a.paths)) return hosted.act(id, a)
      if (!studioWindow) return null
      const need = typeof a.need === 'string' ? v.needs.find(n => n.id === a.need && !n.filled && !n.dropped) : undefined
      const r = await dialog.showOpenDialog(studioWindow, {
        properties: need ? ['openFile'] : ['openFile', 'multiSelections'],
        filters: [need ? { name: need.kind === 'video' ? t('Clips') : need.kind === 'audio' ? t('Sounds') : t('Stills'), extensions: NEED_FILE[need.kind] } : { name: t('Stills, clips and sounds'), extensions: Object.values(NEED_FILE).flat() }]
      })
      if (r.canceled) return null
      return hosted.act(id, { ...a, paths: r.filePaths })
    }
    default:
      return hosted.act(id, a)
  }
}

/** Asks the person, with the sizes, before a film moves (a copy they asked for, never automatic). */
async function confirmMove(title: string, to: 'host' | 'here', s: MoveSizes): Promise<boolean> {
  if (!studioWindow) return false
  const room = t('{free} free there.', { free: sizeWords(s.free) })
  if (!s.fits) {
    await dialog.showMessageBox(studioWindow, { type: 'warning', message: t('There isn’t room for “{title}”.', { title }), detail: `${t('It needs {n}.', { n: sizeWords(s.send) })} ${room}`, buttons: [t('OK')] })
    return false
  }
  const what =
    to === 'host'
      ? `${t('It sends {n} to your Hermes host; {m} it already has.', { n: sizeWords(s.send), m: sizeWords(s.reused) })} ${room} ${t('The folder on this computer stays as it is, and Studio here opens the film from the host from then on.')}`
      : `${t('It copies {n} to this computer.', { n: sizeWords(s.send) })} ${room} ${t('Studio on your Hermes host lets the film go, and it opens from this computer from then on.')}`
  const r = await dialog.showMessageBox(studioWindow, {
    type: 'question',
    message: to === 'host' ? t('Move “{title}” to your Hermes host?', { title }) : t('Move “{title}” to this computer?', { title }),
    detail: what,
    buttons: [t('Move'), t('Cancel')],
    defaultId: 0,
    cancelId: 1
  })
  return r.response === 0
}

/** The films moving now, either way: one move at a time for a film, whatever its window shows meanwhile. */
const moving = new Set<string>()
async function oneMove<T>(id: string, run: () => Promise<T>): Promise<T> {
  if (moving.has(id)) throw new Error(t('That film is moving already.'))
  moving.add(id)
  try {
    return await run()
  } finally {
    moving.delete(id)
  }
}

/** A film of this computer goes to the Hermes host its bot is on (else the first that takes films), and opens from there. */
async function moveToHost(p: Production): Promise<unknown> {
  return oneMove(p.id, () => sendFilm(p))
}

async function sendFilm(p: Production): Promise<unknown> {
  const owner = relay
  const hosts = hermesHosts.hosts().filter(h => owner?.has(h, 'studio-move') && hermesHosts.link(h)?.isOpen())
  const bots = p.agentList().filter(a => a.kind === 'hermes' && !!a.host).map(a => a.host!)
  const host = hosts.find(h => bots.includes(h)) ?? hosts[0]
  const link = host ? hermesHosts.link(host) : null
  if (!host || !link) throw new Error(t('No Hermes host connected in CollaborativeIA runs Studio’s engine. Update the CollaborativeIA plugin there, then try again.'))
  const r = await sendToHost({ link, film: { id: p.id, title: p.title, folder: p.folder }, confirm: s => confirmMove(p.title, 'host', s) })
  if (r === 'cancelled') return null
  // the film's home is the host now: this computer stops opening it, and its copy for the phone gives way to the host's
  const data = p.data
  codex?.stop(p.id)
  claude?.stop(p.id)
  for (const e of films.forget(p.id)) forgetGlance(e.folder)
  await mirror?.forget(p.id, data).catch(() => {})
  for (let i = 0; i < 15 && !hostFilms?.has(p.id); i++) {
    await new Promise(r => setTimeout(r, 2000))
    await hostFilms?.refresh()
  }
  // Home's list, and the window showing it, draw it from its new home
  studioWindow?.webContents.send(STUDIO_IPC.changed, '')
  studioWindow?.webContents.send(STUDIO_IPC.changed, p.id)
  return { moved: p.id }
}

/** A film that lives on the Hermes host comes to Studio's home folder here, and opens from this computer. */
async function moveHere(hosted: HostFilms, id: string, title: string, host: string): Promise<unknown> {
  return oneMove(id, () => bringFilm(hosted, id, title, host))
}

async function bringFilm(hosted: HostFilms, id: string, title: string, host: string): Promise<unknown> {
  const link = hermesHosts.link(host)
  if (!link?.isOpen()) throw new Error(t('Your Hermes host isn’t connected in CollaborativeIA right now.'))
  const folder = await bringHere({
    link,
    film: id,
    home: studioHome(),
    hermes: host,
    free: dir => {
      const s = statfsSync(dir)
      return Number(s.bavail) * Number(s.bsize)
    },
    confirm: s => confirmMove(title, 'here', s)
  })
  if (!folder) return null
  // an older copy of the film this computer still lists (left here when it went to the host) gives way to the one
  // just brought
  for (const e of films.forget(id)) forgetGlance(e.folder)
  // the engine lets it go within a few seconds; until then the film is still the host's
  for (let i = 0; i < 15 && hosted.has(id); i++) {
    await new Promise(r => setTimeout(r, 2000))
    await hosted.refresh()
  }
  films.openFolder(folder)
  studioWindow?.webContents.send(STUDIO_IPC.changed, '')
  studioWindow?.webContents.send(STUDIO_IPC.changed, id)
  return { moved: id }
}

const looks = new LooksCache()

/**
 * What the window needs to draw each Hermes bot in this production as Conduit draws it everywhere else: its
 * dashboard's roster and the pictures of the bots there, read once in a while per dashboard, every dashboard at once
 * so one that doesn't answer never holds up another's faces.
 */
async function agentLooks(p: Production, fresh: boolean): Promise<{ agents: Record<string, { host: string; profile: string }>; hosts: Record<string, HostLooks> }> {
  const agents: Record<string, { host: string; profile: string }> = {}
  for (const a of p.agentList()) if (a.kind === 'hermes' && a.host) agents[a.id] = { host: a.host, profile: a.profile || 'default' }
  const hosts: Record<string, HostLooks> = {}
  await Promise.all([...new Set(Object.values(agents).map(x => x.host))].map(async host => {
    const look = await looks.forHost(host, hermesHosts.link(host), fresh)
    if (look) hosts[host] = look
  }))
  return { agents, hosts }
}

let starting: Promise<void> | null = null
let repokeTimer: ReturnType<typeof setInterval> | null = null
let ipcReady = false

/** Starts Studio's server and services; only while the opt-in is on (Settings › Browser & this computer). */
export function startStudio(): Promise<void> {
  return (starting ??= (async () => {
    const s = new StudioServer(films)
    await s.start([endpointFile(), homeEndpointFile()])
    server = s
    relay = new HermesRelay({
      hosts: () => hermesHosts.hosts(),
      link: host => hermesHosts.link(host),
      computer: () => {
        const me = pcControlState()
        return { id: me.id, name: me.shownName, platform: me.platform }
      },
      // a call that was already running when Studio went off is refused, not run against a reopened production
      call: (name, args, info) => {
        if (server !== s) return Promise.reject(new Error('CollaborativeIA Studio is off on this computer'))
        return s.callFor(name, args, info)
      },
      incoming: () => join(dataDir(), 'incoming'),
      running: (host, id) => chatTurns.has(host, id),
      films: (host, ids) => void mirror?.inbox(host, ids),
      listed: (_host, caps, before) => {
        if (caps.includes(FILMS_CAPABILITY) && !before.includes(FILMS_CAPABILITY)) {
          catchUp()
          void mirror?.tryForgotten()
        }
        if (caps.includes(HOST_CAPABILITY) && !before.includes(HOST_CAPABILITY)) void hostFilms?.refresh()
      }
    })
    const filmsRelay = relay
    mirror = new FilmMirror({
      hosts: () => hermesHosts.hosts(),
      link: host => hermesHosts.link(host),
      computer: () => ({ id: pcControlState().id }),
      serves: host => filmsRelay.has(host, FILMS_CAPABILITY),
      film: id => {
        const p = films.byId(id)
        return p && mirrorFilm(p)
      },
      tools: () => tools,
      incoming: () => join(dataDir(), 'incoming'),
      forgottenFile: () => join(dataDir(), 'forgotten-films.json')
    })
    relay.start()
    hostFilms = new HostFilms({
      hosts: () => hermesHosts.hosts(),
      link: host => hermesHosts.link(host),
      serves: host => filmsRelay.has(host, HOST_CAPABILITY),
      hostName: () => t('Hermes host'),
      cacheDir: () => join(dataDir(), 'host-films'),
      changed: id => studioWindow?.webContents.send(STUDIO_IPC.changed, id),
      listChanged: () => studioWindow?.webContents.send(STUDIO_IPC.changed, '')
    })
    const hosted = hostFilms
    s.hostFile = (id, rel) => hosted.file(id, rel)
    s.hostStream = (id, rel, range, signal) => hosted.stream(id, rel, range, signal)
    hosted.start()
    filmChats = new FilmChats({ link: host => hermesHosts.link(host) })
    codex = new CodexHost({
      mcp: (productionId, key) => {
        const entry = (mcpConfig(productionId) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }).mcpServers['conduit-studio']
        return { ...entry, env: { ...entry.env, STUDIO_AGENT_KIND: 'codex', STUDIO_AGENT_NAME: 'Codex', STUDIO_SESSION_ID: key } }
      }
    })
    claude = new ClaudeHost({
      mcp: (productionId, key) => {
        const entry = (mcpConfig(productionId) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> }).mcpServers['conduit-studio']
        return { ...entry, env: { ...entry.env, STUDIO_AGENT_KIND: 'claude-code', STUDIO_AGENT_NAME: 'Claude', STUDIO_SESSION_ID: key } }
      }
    })
    void findTools()
    probeNode(true)
    // a note nobody opened in two minutes gets one more poke while its agent sits idle
    repokeTimer = setInterval(() => {
      for (const p of productions.values()) void p.repoke().catch(() => {})
      // a turn whose end never came is over now: its bot shows idle again without waiting for another change
      for (const t of chatTurns.sweep()) turnChanged(t.host, t.sessionId, true)
    }, 30_000)
    repokeTimer.unref()
    registerStudioIpc()
  })().catch(e => {
    starting = null
    throw e
  }))
}

/** Turns Studio off: its window closes, productions save, the server stops and agents' bridges find Conduit away. */
export async function stopStudio(): Promise<void> {
  await starting?.catch(() => {})
  starting = null
  if (studioWindow && !studioWindow.isDestroyed()) studioWindow.close()
  films.closeAll()
  if (repokeTimer) clearInterval(repokeTimer)
  repokeTimer = null
  probeNode(false)
  mirror?.stop()
  mirror = null
  hostFilms?.stop()
  hostFilms = null
  relay?.stop()
  relay = null
  filmChats = null
  codex?.stop()
  codex = null
  claude?.stop()
  claude = null
  server?.stop()
  server = null
  rmSync(endpointFile(), { force: true })
  // another Conduit (another user data folder) may have written the home copy since
  try {
    if ((JSON.parse(readFileSync(homeEndpointFile(), 'utf8')) as { pid?: number }).pid === process.pid) rmSync(homeEndpointFile(), { force: true })
  } catch {
    // gone already, or not ours to read
  }
}

/** The Studio window's tip asks for Settings, on the switch that turns Studio off. */
export function onStudioAsksSettings(go: () => void): void {
  ipcMain.on(STUDIO_IPC.settings, e => {
    if (studioWindow && e.sender === studioWindow.webContents) go()
  })
}

function registerStudioIpc(): void {
  if (ipcReady) return
  ipcReady = true
  // registered once; while Studio is off there is no window to ask, and each answers nothing
  const live = (e: IpcMainInvokeEvent) => !!server && fromStudio(e)
  ipcMain.handle(STUDIO_IPC.list, async e => {
    if (!live(e)) return []
    const here = films.list().map(card)
    // the films whose home is the Hermes host follow, each as its record on the host last said
    const hosted = hostFilms && server ? await Promise.all(hostFilms.list().map(f => hostFilms!.card(f.id, server!.hostFilesBase(f.id)))) : []
    // a film whose move landed while this computer still lists it shows once, from the host
    const onHost = new Set(hosted.filter(c => !!c).map(c => c!.id))
    return [...here.filter(c => !onHost.has(c.id)), ...hosted.filter(c => !!c)]
  })
  // a poster as a data address: Home shows productions that aren't open, which have no address on Studio's server
  ipcMain.handle(STUDIO_IPC.poster, (e, id: string) => {
    if (live(e) && server && hostFilms?.has(id)) return hostFilms.poster(id, server.hostFilesBase(id)).catch(() => null)
    const r = live(e) ? films.list().find(x => x.id === id) : undefined
    if (!r) return null
    try {
      return `data:image/jpeg;base64,${readFileSync(join(r.folder, DATA_DIR, POSTER)).toString('base64')}`
    } catch {
      return null
    }
  })
  ipcMain.handle(STUDIO_IPC.openFolder, async e => {
    if (!live(e) || !studioWindow) return null
    const r = await dialog.showOpenDialog(studioWindow, { properties: ['openDirectory', 'createDirectory'] })
    if (r.canceled || !r.filePaths[0]) return null
    return films.openFolder(r.filePaths[0]).id
  })
  ipcMain.handle(STUDIO_IPC.open, (e, id: string) => {
    if (live(e) && hostFilms?.has(id)) return id
    const p = live(e) ? films.byId(id) : undefined
    // opened from Home: it moves to the top, so Home leads with what the person last worked on
    if (p) films.remember(p)
    return p?.id ?? null
  })
  ipcMain.handle(STUDIO_IPC.forget, (e, id: string) => {
    // a film whose home is the Hermes host isn't this computer's to forget
    if (!live(e) || hostFilms?.has(id)) return
    // a Codex Studio started for it stops too; its thread stays in the folder for a later resume
    codex?.stop(id)
    claude?.stop(id)
    for (const r of films.forget(id)) {
      forgetGlance(r.folder)
      // its copy on Hermes goes too, so the phone stops showing it
      void mirror?.forget(id, join(r.folder, DATA_DIR)).catch(() => {})
    }
  })
  const withRoom = (id: string, v: StudioView | null) => {
    if (!v) return v
    rooms.seen(id)
    return { ...v, room: rooms.of(id) }
  }
  ipcMain.handle(STUDIO_IPC.view, async (e, id: string) => {
    if (!live(e)) return null
    if (hostFilms?.has(id) && server) {
      hostFilms.show(id)
      return withRoom(id, await hostFilms.view(id, server.hostFilesBase(id)))
    }
    hostFilms?.show(null)
    return withRoom(id, view(id))
  })
  ipcMain.handle(STUDIO_IPC.act, async (e, id: string, a: Act) => {
    if (!live(e)) return { error: 'no' }
    try {
      return { ok: (await act(id, a)) ?? null }
    } catch (err) {
      return { error: String((err as Error).message) }
    }
  })
  ipcMain.handle(STUDIO_IPC.language, e => (live(e) ? resolvedLanguage() : 'en'))
  // one config for every production, added once: the agent picks the production when it joins
  // each copy looks for Node again, so a Node removed or switched since Studio started isn't handed out
  ipcMain.handle(STUDIO_IPC.mcpConfig, async e => {
    if (!live(e)) return null
    probeNode(true)
    await nodeProbe
    return JSON.stringify(mcpConfig(), null, 2)
  })
  app.on('before-quit', () => {
    for (const p of productions.values()) p.close()
    server?.stop()
  })
}
