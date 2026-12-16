/**
 * Control from Hermes: a bot, wherever its Hermes runs, drives this computer
 * through the plugin's conduit_user_computer tool. The renderer asks each
 * allowed bot's plugin for work (state/pcControl.ts) and hands each action
 * here, after asking the user when the plugin says the chat isn't allowed
 * yet (askPc; the renderer also follows the same ask on the phone and closes
 * this one when the phone answers first), runs it with the driver
 * (pcExecutor.ts) and shows the control bar.
 *
 * The user stays in charge (Eric 2026-11-27): off until turned on, only the
 * bots picked in Settings, one ask per chat, and while a bot drives, a bar
 * on top of every window says who, with Stop and a hotkey. The bar is kept
 * out of screenshots (content protection on Windows and the Mac; on Linux,
 * where Electron has none, it steps aside while the bot captures the screen),
 * so the bot never sees it or clicks it.
 */
import { BrowserWindow, globalShortcut, nativeTheme, screen } from 'electron'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import { t } from '../shared/i18n'
import type { PcControlSettings, PcControlState, PcRequest } from '../shared/ipc'
import { artifactFor, deleteDriver, driver, driverPath, installDriver, stopDriver } from './pcDriver'
import { Executor, OWN_TITLES } from './pcExecutor'
import { choosePcControl, pcControlSettings } from './settings'
import { adoptBareBots, pcAllowKey, pcAllowed, SCREEN_RECENT_MS } from '../shared/pcControl'

import { STOP_KEYS, claimStopKeys, releaseStopKeys } from './pcControlKeys'
import { deviceFactsChanged } from './thisComputer'

export { STOP_KEYS }
/** The bar stays this long after the last action. */
const BAR_FOR_MS = 60_000
const STOP_URL = 'conduit-stop://stop'

type Notify = (state: PcControlState) => void

let notify: Notify = () => undefined
let onStopped: () => void = () => undefined
/** Screen commands Run on this computer has running now, and who hears a Stop that ends them. */
let screenUses = 0
let onScreenStopped: (controlBots: string[]) => void = () => undefined
/**
 * When each bot last acted through Control from Hermes (by its allow key), so a Stop also ends what the same
 * bot runs through Run on this computer: one Stop ends both routes for the bots on the screen.
 */
const controlUsed = new Map<string, number>()

let downloading: { progress: number } | null = null
let failed = false
let active: { bot: string; host: string; chat: string } | null = null
let executor: Executor | null = null
let bar: BrowserWindow | null = null
let barTimer: ReturnType<typeof setTimeout> | null = null
/** Whether the bar holds the Stop keys, so hiding it never drops another shortcut's. */
let ownKeys = false
/** Asks already on screen, by chat, so a burst of actions asks once, and how to take each away. */
const asking = new Map<string, { shown: Promise<'allowed' | 'denied' | 'closed'>; close: AbortController; allowKey: string; pos: number }>()
/** Bumped by Stop (and turning it off), so an action that waited through one doesn't run after it. */
let stops = 0
/** Actions running on the driver now, and who waits for none to be (an ask about to show). */
let running = 0
let idleWaiters: (() => void)[] = []
const whenIdle = () => (running ? new Promise<void>(resolve => idleWaiters.push(resolve)) : Promise.resolve())

const platform = (): PcControlState['platform'] => (process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux')

export function pcControlState(): PcControlState {
  let settings = pcControlSettings()
  if (!settings.id) {
    choosePcControl({ id: randomBytes(12).toString('base64url') })
    settings = pcControlSettings()
  }
  const driverState: PcControlState['driver'] = !artifactFor()
    ? 'unsupported'
    : downloading
      ? 'downloading'
      : driverPath()
        ? 'ready'
        : failed
          ? 'failed'
          : 'missing'
  return {
    ...settings,
    shownName: settings.name.trim() || hostname(),
    platform: platform(),
    driver: driverState,
    progress: downloading?.progress ?? 0,
    active,
    stopKeys: STOP_KEYS,
    stops
  }
}

const changed = () => notify(pcControlState())

export function initPcControl(listeners: { notify: Notify; stopped: () => void; screenStopped?: (controlBots: string[]) => void }) {
  notify = listeners.notify
  onStopped = listeners.stopped
  onScreenStopped = listeners.screenStopped ?? (() => undefined)
}

export function setPcControl(change: Partial<PcControlSettings> & { bot?: unknown; adopt?: unknown }): PcControlState {
  const clean: Partial<PcControlSettings> = {}
  if (typeof change.adopt === 'string' && change.adopt) clean.bots = adoptBareBots(pcControlSettings().bots, change.adopt).slice(0, 64)
  const bot = change.bot as { name?: unknown; host?: unknown; on?: unknown } | undefined
  if (bot && typeof bot.name === 'string' && bot.name && typeof bot.host === 'string' && bot.host && typeof bot.on === 'boolean') {
    const key = pcAllowKey(bot.host, bot.name)
    const now = clean.bots ?? pcControlSettings().bots
    clean.bots = (bot.on ? [...new Set([...now, key])] : now.filter(entry => entry !== key)).slice(0, 64)
  }
  if (typeof change.on === 'boolean') clean.on = change.on
  if (typeof change.name === 'string') clean.name = change.name.slice(0, 64)
  if (Array.isArray(change.bots)) clean.bots = change.bots.filter(b => typeof b === 'string').slice(0, 64)
  choosePcControl(clean)
  if (clean.bots) {
    const allowed = new Set(clean.bots)
    closeAsks(key => allowed.has(key))
  }
  if (clean.on === false) stopControl(false)
  if (clean.on === true && !driverPath()) void installPcDriver()
  changed()
  return pcControlState()
}

/** At launch: a download cut short by quitting picks up again, so an on toggle never sits without a driver. */
export function resumePcDriverInstall() {
  if (pcControlSettings().on && artifactFor() && !driverPath()) void installPcDriver()
}

export async function installPcDriver(): Promise<PcControlState> {
  if (!artifactFor() || driverPath()) return pcControlState()
  downloading = { progress: 0 }
  failed = false
  changed()
  try {
    await installDriver(progress => {
      if (downloading) downloading.progress = progress
      changed()
    })
  } catch {
    failed = true
  }
  downloading = null
  changed()
  // Run on this computer offers the screen too, now the driver is here.
  deviceFactsChanged()
  return pcControlState()
}

export function deletePcDriver(): PcControlState {
  executor = null
  deleteDriver()
  downloading = null
  failed = false
  changed()
  deviceFactsChanged()
  return pcControlState()
}

/**
 * Run on this computer: a bot on another computer's Hermes is using the screen (its computer_use
 * runs Conduit's driver through a command). The same bar shows who, and its Stop ends that too.
 */
export function showScreenBar(botName: string, host: string) {
  // Held while the command runs, with no timer, as during Control from Hermes' own actions. Counted
  // only once the bar exists: one that couldn't be drawn leaves nothing for a later Stop to end.
  showBar(botName, host, '')
  screenUses++
}

/**
 * A screen command ended: the bar lingers as after any action, once none is running. One the user
 * stopped (Run on this computer's Stop, turning it off, or unticking the bot) takes the bar away at once, unless a
 * Control from Hermes action still holds it.
 */
export function endScreenBar(stopped = false) {
  screenUses = Math.max(0, screenUses - 1)
  if (screenUses || !bar) return
  if (stopped && !running) {
    active = null
    hideBar()
    changed()
  } else holdBar()
}

const ASK_URL = 'conduit-ask://'
const ASK_WIDTH = 440
const ASK_HEIGHT = 250
/** Each ask open at once sits a step lower and to the right, so none hides another. */
const ASK_CASCADE = 24

/**
 * Asks the user whether this chat may drive the computer: Allow or Don't
 * Allow; 'closed' once closePcAsk took it away. Conduit's own small window,
 * on top of every other one and centered, since a system dialog with no
 * window of its own could open behind the app the user was in (Asuka,
 * 2026-11-27) and looked like any other prompt (Eric). Kept out of
 * screenshots, as the bar is. Don't Allow has the focus, so a stray Enter
 * never lets a bot in; Esc and closing it are a no.
 */
export function askPc(request: PcRequest): Promise<'allowed' | 'denied' | 'closed'> {
  const key = request?.session
  if (typeof key !== 'string' || !key) return Promise.resolve('denied')
  // Stop pressed since the renderer fetched it, even between its check and this ask: no card (desktop issue 735).
  if (typeof request.gen === 'number' && request.gen !== stops) return Promise.resolve('closed')
  const open = asking.get(key)
  if (open) return open.shown
  const close = new AbortController()
  const entry = { shown: Promise.resolve<'allowed' | 'denied' | 'closed'>('closed'), close, allowKey: pcAllowKey(request.host, request.profile), pos: -1 }
  const shown = new Promise<'allowed' | 'denied' | 'closed'>(resolve => {
    let answered = false
    let win: BrowserWindow | null = null
    const answer = (value: 'allowed' | 'denied' | 'closed') => {
      if (answered) return
      answered = true
      resolve(value)
      if (win && !win.isDestroyed()) win.destroy()
    }
    close.signal.addEventListener('abort', () => answer('closed'))
    // Shown once no action is mid-way: one already past its wait (runPcRequest) could
    // otherwise click where the ask just opened.
    void whenIdle()
      .then(() => {
        if (answered) return
        win = askWindow(request, entry, answer, close)
      })
      // A window that couldn't be made is a no, so the ask never hangs (nor the actions behind it).
      .catch(() => answer('denied'))
  }).finally(() => asking.delete(key))
  entry.shown = shown
  asking.set(key, entry)
  return shown
}

function askWindow(
  request: PcRequest,
  entry: { pos: number },
  answer: (value: 'allowed' | 'denied' | 'closed') => void,
  close: AbortController
): BrowserWindow {
  // The screen the user is on: the one under the cursor; the cascade wraps before it leaves it.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
  const left = Math.round(area.x + (area.width - ASK_WIDTH) / 2)
  const top = Math.round(area.y + (area.height - ASK_HEIGHT) / 3)
  const room = Math.max(1, Math.floor(Math.min(area.x + area.width - ASK_WIDTH - left, area.y + area.height - ASK_HEIGHT - top) / ASK_CASCADE) + 1)
  // The lowest step no open ask is drawn at, so a new ask never lands on an open one while there's room.
  const used = new Set([...asking.values()].map(open => open.pos))
  let pos = 0
  while (pos < room && used.has(pos)) pos++
  entry.pos = pos % room
  const cascade = entry.pos * ASK_CASCADE
  const win = new BrowserWindow({
    width: ASK_WIDTH,
    height: ASK_HEIGHT,
    x: left + cascade,
    y: top + cascade,
    frame: false,
    // Linux draws transparent windows unreliably (Quick Ask stays opaque there too), so
    // the window takes the card's own colour instead (desktop issue 1394). Elsewhere the
    // see-through margin needs a transparent background, as Quick Ask's does.
    transparent: process.platform !== 'linux',
    backgroundColor: process.platform === 'linux' ? (nativeTheme.shouldUseDarkColors ? '#16181f' : '#ffffff') : '#00000000',
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    show: false,
    // The bar's title, so the bot's actions never pick this window (pcExecutor).
    title: OWN_TITLES[0],
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
  })
  win.setAlwaysOnTop(true, 'screen-saver')
  win.setContentProtection(true)
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    if (url.startsWith(ASK_URL)) answer(url.startsWith(`${ASK_URL}allow`) ? 'allowed' : 'denied')
  })
  // Esc is Don't Allow, as closing is (the page runs no script).
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape') {
      event.preventDefault()
      answer('denied')
    }
  })
  win.on('closed', () => answer(close.signal.aborted ? 'closed' : 'denied'))
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    win.focus()
    win.flashFrame(true)
  })
  void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(askPage(request))).catch(() => answer('denied'))
  return win
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The ask's page, in Conduit's colors (theme.css) for the system's light or dark. */
export function askPage(request: PcRequest): string {
  const initial = esc((request.bot.trim()[0] ?? '?').toUpperCase())
  const lines = [
    request.hostName ? `<p class="chat">${esc(t('Hermes: {host}', { host: request.hostName }))}</p>` : '',
    request.chat ? `<p class="chat">${esc(t('Chat: {chat}', { chat: request.chat }))}</p>` : '',
    request.takes_over ? `<p>${esc(t('This takes over from “{chat}”.', { chat: request.takes_over }))}</p>` : '',
    `<p>${esc(t('It can see your screen, click and type until you press Stop ({keys}).', { keys: stopLabel() }))}</p>`
  ].join('')
  return `<!doctype html><meta charset="utf-8"><title>${OWN_TITLES[0]}</title><style>
:root{color-scheme:dark;--card:#16181f;--line:rgba(255,255,255,.12);--text:#fff;--text-3:rgba(235,235,245,.6);--soft:rgba(255,255,255,.07);--accent:#e0ab47;--ink:#1a1408}
@media (prefers-color-scheme: light){:root{color-scheme:light;--card:#fff;--line:rgba(0,0,0,.14);--text:#111318;--text-3:rgba(60,60,67,.65);--soft:rgba(0,0,0,.05)}}
html,body{margin:0;height:100%;background:transparent;font:13px -apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif;color:var(--text);-webkit-user-select:none;overflow:hidden}
.card{box-sizing:border-box;height:calc(100% - 16px);margin:8px;padding:18px 20px 16px;border-radius:18px;background:var(--card);border:1px solid var(--line);box-shadow:0 10px 28px rgba(0,0,0,.35);display:flex;flex-direction:column;-webkit-app-region:drag}
.top{display:flex;gap:12px;align-items:center}
.face{flex:none;width:40px;height:40px;border-radius:50%;background:var(--accent);color:var(--ink);display:grid;place-items:center;font-weight:700;font-size:17px}
.kicker{margin:0;font-size:12px;color:var(--text-3)}
h1{margin:2px 0 0;font-size:16px;font-weight:600;line-height:1.3}
.body{flex:1;min-height:0;overflow-y:auto;margin:10px 0 12px}
p{margin:4px 0 0;color:var(--text-3);line-height:1.4}
p.chat{color:var(--text)}
.chat,h1{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.actions{display:flex;justify-content:flex-end;gap:8px;-webkit-app-region:no-drag}
a{text-decoration:none;padding:7px 16px;border-radius:10px;font-weight:600}
a.no{color:var(--text);background:var(--soft);border:1px solid var(--line)}
a.yes{color:var(--ink);background:var(--accent)}
a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style><div class="card"><div class="top"><div class="face">${initial}</div><div><p class="kicker">${esc(t('Control from Hermes'))}</p><h1>${esc(t('Allow {agent} to control this computer?', { agent: request.bot }))}</h1></div></div><div class="body">${lines}</div><div class="actions"><a class="no" href="${ASK_URL}deny" autofocus>${esc(t('Don’t Allow'))}</a><a class="yes" href="${ASK_URL}allow">${esc(t('Allow'))}</a></div></div>`
}

/** Takes away the asks of bots that may no longer ask (all of them once it's off or stopped). */
function closeAsks(keep: (allowKey: string) => boolean = () => false) {
  for (const entry of asking.values()) if (!keep(entry.allowKey)) entry.close.abort()
}

/** The phone answered a chat's ask first: its dialog goes. */
export function closePcAsk(session: string) {
  asking.get(session)?.close.abort()
}

const stopLabel = () => (process.platform === 'darwin' ? '⌘⌥⇧S' : 'Ctrl+Alt+Shift+S')

/** Refusal codes for an action that didn't act on the screen. */
const LOCAL_REFUSALS = new Set(['no_target', 'stale', 'unsupported_action'])

/** Runs one action the plugin handed over. The renderer asked first (askPc, and the phone) when it needed asking. */
export async function runPcRequest(request: PcRequest): Promise<Record<string, unknown>> {
  // Stop since the renderer fetched it (or since it got here) stops it, the rest of its batch too.
  const stopsAtStart = typeof request.gen === 'number' ? request.gen : stops
  if (stops !== stopsAtStart) return { ok: false, code: 'stopped' }
  // No action runs while an ask is up: the ask is out of the bot's screenshots, so a
  // click meant for what it saw could land on Allow (desktop#721 review).
  while (asking.size) await Promise.allSettled([...asking.values()].map(open => open.shown))
  // Stop pressed while it waited: it doesn't run after it.
  if (stops !== stopsAtStart) return { ok: false, code: 'stopped' }
  const settings = pcControlSettings()
  // Allowed on the dashboard that asked, not a bot of the same name on another one (desktop issue 729).
  if (!settings.on || !pcAllowed(settings.bots, request.host, request.profile)) return { ok: false, code: 'off' }
  if (!driverPath()) return { ok: false, code: 'unavailable', message: 'The driver isn’t downloaded on this computer yet.' }
  const grant: 'allowed' | undefined = request.needs_ok ? 'allowed' : undefined
  // Counted from here, with no wait since the asks were checked, so no ask shows mid-action.
  running++
  try {
    try {
      showBar(request.bot, request.hostName, request.chat)
    } catch {
      // The bar couldn't be drawn (the app is quitting): not a driver failure, so the driver stays.
      return { ok: false, ...(grant ? { grant } : {}), code: 'failed', message: 'Conduit couldn’t show its control bar.' }
    }
    executor ??= new Executor(await driver())
    // Stop pressed while the driver started: the action doesn't run after it.
    if (stops !== stopsAtStart) return { ok: false, ...(grant ? { grant } : {}), code: 'stopped' }
    // Linux can't keep the bar out of a whole-screen capture, so it steps aside for one (issue 1394).
    if (process.platform === 'linux') executor.aroundScreenCapture = barOutOfCapture
    // Counted as on the screen once it acts, or tries to, there: a bar or driver that failed first ran nothing.
    const key = pcAllowKey(request.host, request.profile)
    const before = controlUsed.get(key)
    const stamped = Date.now()
    controlUsed.set(key, stamped)
    const result = await executor.run(request.session, { action: request.action, args: request.args ?? {} })
    // Refused without acting on the screen (no capture yet, a stale element, an action this computer lacks): not
    // counted, unless another action for this bot marked it meanwhile.
    if (!result.ok && LOCAL_REFUSALS.has(String(result.code)) && controlUsed.get(key) === stamped) {
      if (before === undefined) controlUsed.delete(key)
      else controlUsed.set(key, before)
    }
    return { ...result, ...(grant ? { grant } : {}) }
  } catch (error) {
    // A driver that died starts again at the next action.
    executor = null
    stopDriver()
    return { ok: false, ...(grant ? { grant } : {}), code: 'driver', message: `The driver failed: ${(error as Error).message}` }
  } finally {
    running--
    holdBar()
    if (!running) {
      const waiting = idleWaiters
      idleWaiters = []
      for (const wake of waiting) wake()
    }
  }
}

/** Stop: the bar goes, and each allowed bot's plugin hears it (the renderer posts /pc/stop). */
export function stopControl(tell = true) {
  stops++
  // Stop takes away the asks too: a no, as the phone's answer closing one is.
  closeAsks()
  active = null
  executor?.forget()
  hideBar()
  // Any Stop, the phone's and turning it off included, ends a bot using the screen through Run on
  // this computer too: its bar is gone, so it mustn't keep going without one.
  // The bots that used the screen lately, through either route, stop there; another bot's work goes on
  // (desktop issue 1819). Run on this computer finds its own; these are Control from Hermes' ones.
  // screenUses isn't zeroed: each command Stop cancels ends and counts itself off, so a bot that starts
  // one meanwhile keeps its bar (Muse on #1821).
  const since = Date.now() - SCREEN_RECENT_MS
  const controlBots = [...controlUsed].filter(([, at]) => at >= since).map(([key]) => key)
  controlUsed.clear()
  onScreenStopped(controlBots)
  // Turned off: the driver process goes too, and starts again when it's next needed.
  if (!pcControlSettings().on) {
    executor = null
    stopDriver()
  }
  if (tell) onStopped()
  changed()
}

export function barPage(botName: string, host: string, chat: string, hotkey: boolean): string {
  const where = [host, chat].filter(Boolean).map(esc).join(' · ')
  const line = esc(t('{agent} is controlling this computer', { agent: botName }))
  return `<!doctype html><meta charset="utf-8"><title>${OWN_TITLES[0]}</title><style>
html,body{margin:0;height:100%;background:transparent;font:13px system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-user-select:none}
div{display:flex;align-items:center;gap:10px;height:100%;box-sizing:border-box;padding:0 6px 0 14px;border-radius:12px;background:#b3261e;color:#fff}
span{flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}small{opacity:.8}
a{color:#b3261e;background:#fff;border-radius:8px;padding:5px 12px;font-weight:600;text-decoration:none}
</style><div><span>${line}${where ? ` <small>· ${where}</small>` : ''}</span><a href="${STOP_URL}">${esc(t('Stop'))}${hotkey ? ` <small>${esc(stopLabel())}</small>` : ''}</a></div>`
}

/** The bar's place: a 40 px strip at the top of the primary display's work area, at most 560 wide. */
export function barBounds(area: { x: number; y: number; width: number; height: number }) {
  const width = Math.min(560, area.width - 40)
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + 8, width, height: 40 }
}

/**
 * Puts the bar back on its strip. macOS 27 drew it over the whole display, a solid red wall over
 * every window (desktop issue 1886), so its size is pinned (no full screen, a fixed minimum and
 * maximum) and set again at each show and whenever the system resizes it.
 */
function pinBar(win: BrowserWindow) {
  const place = barBounds(screen.getPrimaryDisplay().workArea)
  const now = win.getBounds()
  if (now.x === place.x && now.y === place.y && now.width === place.width && now.height === place.height) return
  win.setMinimumSize(place.width, place.height)
  win.setMaximumSize(place.width, place.height)
  win.setBounds(place)
}

function showBar(botName: string, host: string, chat: string) {
  active = { bot: botName, host, chat }
  if (barTimer) clearTimeout(barTimer)
  barTimer = null
  if (!bar || bar.isDestroyed()) {
    const place = barBounds(screen.getPrimaryDisplay().workArea)
    bar = new BrowserWindow({
      ...place,
      minWidth: place.width,
      maxWidth: place.width,
      minHeight: place.height,
      maxHeight: place.height,
      frame: false,
      // Opaque on Linux for the same reason as the ask: the bar's own red fills it.
      transparent: process.platform !== 'linux',
      backgroundColor: process.platform === 'linux' ? '#b3261e' : '#00000000',
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      show: false,
      title: OWN_TITLES[0],
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    })
    bar.setAlwaysOnTop(true, 'screen-saver')
    // Out of every screenshot, the bot's included.
    bar.setContentProtection(true)
    bar.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (url.startsWith(STOP_URL)) stopControl()
    })
    bar.on('closed', () => (bar = null))
    const own = bar
    own.on('resize', () => {
      if (!own.isDestroyed()) pinBar(own)
    })
  }
  // Tried at every action, since another app may hold the keys for a while; the bar
  // shows them only while they're ours.
  // Only keys the bar registered itself: the same keys set for Quick Ask or a call stay theirs.
  ownKeys = claimStopKeys(globalShortcut, ownKeys, () => stopControl())
  const hotkey = ownKeys
  void bar.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(barPage(botName, host, chat, hotkey))).catch(() => undefined)
  if (capturing) {
    // A capture is reading the screen: this bar stays down too, and the last capture
    // back brings up whichever bar waited (the old window may have gone with Stop).
    bar.hide()
    if (!hiddenForCaptures || hiddenForCaptures.isDestroyed()) hiddenForCaptures = bar
  } else {
    pinBar(bar)
    bar.showInactive()
    pinBar(bar)
  }
  changed()
}

/** Whole-screen captures in flight, and the bar the first of them hid. */
let capturing = 0
let hiddenForCaptures: BrowserWindow | null = null

/**
 * Hides the bar for a whole-screen capture. Linux can't keep it out of one (Electron's
 * setContentProtection is Windows and Mac only), so it goes while the driver reads the
 * screen and comes back after (desktop issue 1394). Stop or the bar's timer may take it
 * meanwhile, so only a bar still alive comes back; and a capture that starts while another
 * is in flight finds the bar already down, so the last one back brings it up.
 */
export function barOutOfCapture<T>(capture: () => Promise<T>): Promise<T> {
  const shown = capturing === 0 && bar && !bar.isDestroyed() && bar.isVisible() ? bar : null
  if (shown) {
    shown.hide()
    hiddenForCaptures = shown
  }
  capturing++
  // A moment for the screen to be drawn without it before the capture reads it.
  return new Promise<void>(resolve => setTimeout(resolve, hiddenForCaptures ? 100 : 0))
    .then(capture)
    .finally(() => {
      capturing--
      if (capturing) return
      // The bar may have gone for good meanwhile (Stop, the timer): then nothing comes back.
      const back = hiddenForCaptures
      hiddenForCaptures = null
      if (back && !back.isDestroyed()) {
        pinBar(back)
        back.showInactive()
      }
    })
}

function holdBar() {
  if (barTimer) clearTimeout(barTimer)
  barTimer = null
  // A screen command or another action still running keeps the bar with no timer; the last to end arms this.
  if (screenUses || running) return
  barTimer = setTimeout(() => {
    active = null
    hideBar()
    changed()
  }, BAR_FOR_MS)
}

function hideBar() {
  if (barTimer) clearTimeout(barTimer)
  barTimer = null
  releaseStopKeys(globalShortcut, ownKeys)
  ownKeys = false
  if (bar && !bar.isDestroyed()) bar.destroy()
  bar = null
}
