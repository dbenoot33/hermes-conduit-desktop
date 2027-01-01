/**
 * Popped-out pets (pets stage 2, shared/petWindows.ts): each bot's pet the
 * main window's page says is out gets a small frameless window of its own,
 * over every other app, where it was dropped. It's dragged by its page (the
 * pointer's screen point, sent here), dropped back over the main window to go
 * back in, and sized by its page as its bubble opens, the pet standing still.
 * Where each one stands is kept for the next launch. One on the floor of its
 * screen strolls along it (shared/petStroll.ts) while its page lets it: not
 * while its bubble is open, the pointer is on it or the system asks for less
 * motion. Dropped anywhere else it stays put, until its menu's Wander Along
 * the Bottom sends it down again.
 */
import { app, BrowserWindow, Menu, screen } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC } from '../shared/ipc'
import { t } from '../shared/i18n'
import {
  anchoredBounds,
  droppedBounds,
  inside,
  keptOn,
  petOutKey,
  petWindowHash,
  type PetOut,
  type PetOutAction,
  type Rect
} from '../shared/petWindows'
import { onFloor, restUntil, STROLL, strollStep, walkTarget, type Rng } from '../shared/petStroll'
import { writeFileAtomic } from './atomicWrite'
import { confineNavigation } from './navigation'

/** A pet window before its page says how big its pet is. */
const FIRST_SIZE = { width: 96, height: 104 }
/** The most a pet window grows to (its pet and an open bubble). */
const MOST = { width: 420, height: 640 }

interface Shown {
  window: BrowserWindow
  state: PetOut
  /** A drag under way: where the window and the pointer were when it started. */
  drag?: { from: Rect; pointer: { x: number; y: number } }
  /** The page has said how big its pet is, so the window shows (kept when a host switch hides it for a moment). */
  sized: boolean
  /** The size its page last said, in the page's own pixels (Interface size draws them bigger or smaller). */
  drawn?: { width: number; height: number }
  /** The window is up; hidden while its bot has no pet to show after a host switch, shown again with the next size. */
  visible: boolean
  /** Where it was dropped, for its first bounds. */
  at?: { x: number; y: number }
  /** It strolls along the floor (else it stays where it was put). */
  wanders: boolean
  /** Its page asks it to stand still: its bubble is open, the pointer is on it, or less motion is asked for. */
  still: boolean
  /** Resting until then, or walking to that x. */
  stroll: { rest: number } | { to: number }
  /** Which way its page was last told it walks. */
  dir: -1 | 0 | 1
}

export interface PetWindowsDeps {
  preload: string
  /** Loads a page of Conduit's (the renderer) at a hash. */
  load(window: BrowserWindow, hash: string): void
  mainWindow(): BrowserWindow | null
  /** What was done with a pet that the main window's page answers (back in, Needs you). */
  tell(action: PetOutAction): void
  /** Quick Ask, aimed at this bot. */
  ask(profile: string): void
  /** Shows the main window, or hides it when it's in front. */
  toggleApp(): void
  /** How big pages are drawn (interfaceSize.ts): a pet's page measures in its own pixels. */
  interfaceSize?(): number
  /** Where the pets stood, kept between launches; tests leave it out. */
  placesPath?: string
  /** The pets on the floor stroll; tests that don't look at it leave it out. */
  stroll?: { now(): number; random: Rng; later(run: () => void, ms: number): () => void }
}

/** Where each pet stood; `still`: it was put there, off the floor, so it doesn't stroll. */
type Places = Record<string, { x: number; y: number; still?: true }>

/**
 * A pet out stays over every other window. On Windows the screen-saver level keeps it over other apps' always-on-top
 * windows and the taskbar too ('floating' is only the lowest always-on-top band there); elsewhere, floating.
 */
export function keepOnTop(window: Pick<BrowserWindow, 'setAlwaysOnTop'>, platform: NodeJS.Platform = process.platform): void {
  window.setAlwaysOnTop(true, platform === 'win32' ? 'screen-saver' : 'floating')
}

export class PetWindows {
  private shown = new Map<string, Shown>()
  private places: Places
  /** The stroll's next tick, while any pet strolls. */
  private ticking: (() => void) | null = null
  private lastTick = 0
  /** Whether the main window's page was last left to be slowed while hidden. */
  private throttled = true
  private throttledOn: BrowserWindow | null = null

  constructor(private deps: PetWindowsDeps) {
    this.places = readPlaces(deps.placesPath)
  }

  // A switched dashboard can take time to supply its roster. Keep the windows and their
  // positions, but retire the previous dashboard's bubbles and activity immediately.
  private dashboard: string | null | undefined
  showHost(host: string | null): void {
    this.dashboard = host
    for (const shown of this.shown.values()) {
      if (shown.state.host === host || shown.window.isDestroyed()) continue
      const { profile, botTitle, roams } = shown.state
      shown.state = { profile, botTitle, host: host ?? '', activity: {}, needs: 0, roams }
      shown.window.webContents.send(IPC.petWindowState, shown.state)
    }
  }

  /** The pets out now, as the main window's page says: new ones open, gone ones close, the rest hear what changed. */
  set(list: readonly PetOut[]): void {
    // A list queued in the old renderer must not put its replies back after a switch.
    if (this.dashboard !== undefined && list.some(pet => pet.host !== this.dashboard)) return
    // The main window's page keeps telling the pets out their bots' work while it's hidden: its timers aren't slowed
    // to a minute's then, as a hidden page's are, while any pet is out.
    const main = this.deps.mainWindow()
    const throttled = list.length === 0
    if (main && !main.isDestroyed() && (this.throttled !== throttled || this.throttledOn !== main)) {
      this.throttled = throttled
      this.throttledOn = main
      main.webContents.setBackgroundThrottling(throttled)
    }
    const wanted = new Map(list.map(pet => [petOutKey(pet.profile), pet]))
    for (const [key, shown] of this.shown) {
      if (wanted.has(key)) continue
      this.shown.delete(key)
      if (!shown.window.isDestroyed()) shown.window.destroy()
    }
    for (const [key, pet] of wanted) {
      const shown = this.shown.get(key)
      if (shown && !shown.window.isDestroyed()) {
        // The window's page is reused, so its OS title (Exposé, Alt-Tab, VoiceOver) follows the bot shown now.
        if (shown.state.botTitle !== pet.botTitle) shown.window.setTitle(t('{bot}’s pet', { bot: pet.botTitle }))
        const wasRoaming = shown.state.roams
        shown.state = pet
        // Movement turned off on this computer: it stops where it stands; turned on: it sets off again.
        if (wasRoaming !== pet.roams) {
          this.rest(shown, pet.roams)
          this.strollOn()
        }
        shown.window.webContents.send(IPC.petWindowState, pet)
        continue
      }
      this.open(key, pet)
    }
  }

  /** Whether this is a pet's window: it floats without the Dock icon and takes no menu commands. */
  owns(window: BrowserWindow): boolean {
    for (const shown of this.shown.values()) if (shown.window === window) return true
    return false
  }

  /** A pet window's page: what its pet's bot is doing now. */
  stateFor(contents: Electron.WebContents): PetOut | null {
    const shown = this.of(contents)
    // A page (re)loaded starts standing: it hears which way its pet walks at the next tick.
    if (shown) shown.dir = 0
    return shown?.state ?? null
  }

  /** A pet window's page measured its pet (and bubble): the window takes that size, the pet standing still; null: it has no pet to show. */
  size(contents: Electron.WebContents, size: { width: number; height: number } | null): void {
    const shown = this.of(contents)
    if (!shown) return
    const window = shown.window
    if (!size) {
      // No pet to show for now (a host switch cleared it): hide, but keep the bounds state, so the new dashboard's
      // pet anchors where the pet stood instead of jumping back to its saved place.
      window.hide()
      shown.visible = false
      this.rest(shown)
      return
    }
    shown.drawn = size
    const scale = this.deps.interfaceSize?.() ?? 1
    const wanted = {
      width: Math.ceil(Math.min(MOST.width, Math.max(24, size.width)) * scale),
      height: Math.ceil(Math.min(MOST.height, Math.max(24, size.height)) * scale)
    }
    const was = window.getBounds()
    const area = screen.getDisplayMatching(was).workArea
    const next = shown.sized ? anchoredBounds(was, wanted, area) : this.firstBounds(shown, wanted, was, area)
    if (next.x !== was.x || next.y !== was.y || next.width !== was.width || next.height !== was.height) window.setBounds(next)
    shown.sized = true
    if (!shown.visible) {
      shown.visible = true
      window.showInactive()
      // Shown without being made the active window: Windows can leave it under the window in front, so it's put on
      // top again once it shows.
      keepOnTop(window)
    }
    this.strollOn()
  }

  /** Interface size changed: each pet's window takes its pet's new size (its page measures the same in its own pixels, so it says nothing). */
  resized(): void {
    for (const shown of this.shown.values()) if (shown.drawn && shown.visible && !shown.window.isDestroyed()) this.size(shown.window.webContents, shown.drawn)
  }

  /** The pet's page drags it: `point` is the pointer on screen. */
  /** `cancel`: a click, or a press the system took: it's let go where it stands, nothing else changes. */
  drag(contents: Electron.WebContents, phase: 'start' | 'move' | 'end' | 'cancel', point: { x: number; y: number }): void {
    const shown = this.of(contents)
    if (!shown || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const window = shown.window
    if (phase === 'start') {
      shown.drag = { from: window.getBounds(), pointer: point }
      this.rest(shown)
      return
    }
    const drag = shown.drag
    if (!drag) return
    if (phase === 'cancel') {
      shown.drag = undefined
      this.strollOn()
      return
    }
    const moved = { ...drag.from, x: Math.round(drag.from.x + point.x - drag.pointer.x), y: Math.round(drag.from.y + point.y - drag.pointer.y) }
    if (phase === 'move') {
      window.setBounds(moved)
      return
    }
    shown.drag = undefined
    const main = this.deps.mainWindow()
    if (main && !main.isDestroyed() && main.isVisible() && !main.isMinimized() && inside(point, main.getBounds())) {
      const content = main.getContentBounds()
      this.deps.tell({ profile: shown.state.profile, what: 'dock', at: { x: point.x - content.x, y: point.y - content.y } })
      return
    }
    const area = screen.getDisplayMatching(moved).workArea
    const kept = keptOn(moved, area)
    // Let go on the floor it strolls there; anywhere else it stays where it was put.
    shown.wanders = onFloor(kept, area)
    this.rest(shown)
    if (kept.x !== drag.from.x || kept.y !== drag.from.y) window.setBounds(kept)
    this.keep(petOutKey(shown.state.profile), kept, !shown.wanders)
    this.strollOn()
  }

  /** Its page asks it to stand still (bubble open, pointer on it, less motion asked for), or lets it stroll again. */
  hold(contents: Electron.WebContents, still: boolean): void {
    const shown = this.of(contents)
    if (!shown || shown.still === still) return
    shown.still = still
    if (still) this.rest(shown)
    else this.strollOn()
  }

  /** Whether this bot's pet strolls (tests). */
  wandering(profile: string): boolean {
    return this.shown.get(petOutKey(profile))?.wanders ?? false
  }

  /** A click, a double click or the menu on a pet. */
  act(contents: Electron.WebContents, what: 'ask' | 'toggle-app' | 'needs' | 'menu' | 'gone' | 'open', host?: unknown, line?: unknown): void {
    const shown = this.of(contents)
    if (!shown) return
    const { profile, botTitle } = shown.state
    // Its bot has no pet any more (turned off elsewhere): it goes back in, rather than stay out hidden.
    if (what === 'gone') this.deps.tell({ profile, what: 'dock' })
    else if (what === 'ask') this.deps.ask(profile)
    else if (what === 'toggle-app') this.deps.toggleApp()
    else if (what === 'needs') this.deps.tell({ profile, what: 'needs' })
    else if (what === 'open') {
      // The window may still be drawing the previous line when a new one arrives.
      if (host !== shown.state.host || line !== shown.state.said?.id) return
      const chat = shown.state.said?.chat
      if (chat && typeof chat.id === 'string' && chat.id && typeof chat.profile === 'string') this.deps.tell({ profile: chat.profile, what: 'open', host: shown.state.host, chat: chat.id })
    } else {
      Menu.buildFromTemplate([
        { label: t('Ask {agent}…', { agent: botTitle }), click: () => this.deps.ask(profile) },
        { label: t('Show CollaborativeIA'), click: () => this.deps.toggleApp() },
        { type: 'separator' },
        {
          label: t('Wander Along the Bottom'),
          type: 'checkbox',
          checked: shown.wanders,
          enabled: shown.state.roams,
          click: () => this.wander(shown, !shown.wanders)
        },
        { label: t('Back in the Window'), click: () => this.deps.tell({ profile, what: 'dock' }) }
      ]).popup({ window: shown.window })
    }
  }

  destroy(): void {
    for (const shown of this.shown.values()) if (!shown.window.isDestroyed()) shown.window.destroy()
    this.shown.clear()
    this.ticking?.()
    this.ticking = null
  }

  /** Sends it strolling, down to the floor first, or keeps it where it stands. */
  private wander(shown: Shown, on: boolean): void {
    if (on && !shown.state.roams) return
    shown.wanders = on
    this.rest(shown, true)
    if (!shown.window.isDestroyed()) this.keep(petOutKey(shown.state.profile), shown.window.getBounds(), !on)
    this.strollOn()
  }

  /** It stops and rests (`soon`: a short one, so a pet just sent strolling falls and sets off). */
  private rest(shown: Shown, soon = false): void {
    const stroll = this.deps.stroll
    const now = stroll?.now() ?? 0
    shown.stroll = { rest: soon ? now : restUntil(now, stroll?.random ?? Math.random) }
    this.face(shown, 0)
  }

  /** Tells its page which way it walks, when that changes. */
  private face(shown: Shown, dir: -1 | 0 | 1): void {
    if (shown.dir === dir || shown.window.isDestroyed()) return
    shown.dir = dir
    shown.window.webContents.send(IPC.petWindowWalk, dir)
  }

  private strolls(shown: Shown): boolean {
    return shown.state.roams && shown.wanders && !shown.still && shown.visible && shown.sized && !shown.drag && !shown.window.isDestroyed()
  }

  /** Starts the stroll's ticks, if any pet strolls and they aren't running. */
  private strollOn(): void {
    const stroll = this.deps.stroll
    if (!stroll || this.ticking) return
    if (![...this.shown.values()].some(shown => this.strolls(shown))) return
    this.lastTick = stroll.now()
    this.ticking = stroll.later(() => this.tick(), STROLL.tickMs)
  }

  /** One tick: each strolling pet falls, sets off, walks or rests; the next comes soon while any moves. */
  private tick(): void {
    this.ticking = null
    const stroll = this.deps.stroll
    if (!stroll) return
    const now = stroll.now()
    const ms = Math.min(250, Math.max(1, now - this.lastTick))
    this.lastTick = now
    let moving = false
    let any = false
    for (const shown of this.shown.values()) {
      if (!this.strolls(shown)) continue
      any = true
      const bounds = shown.window.getBounds()
      const area = screen.getDisplayMatching(bounds).workArea
      if ('rest' in shown.stroll && now >= shown.stroll.rest && bounds.y + bounds.height >= area.y + area.height) {
        const to = walkTarget(bounds.x, bounds.width, area, stroll.random)
        shown.stroll = to === null ? { rest: restUntil(now, stroll.random) } : { to }
      }
      const move = strollStep(bounds, 'to' in shown.stroll ? shown.stroll.to : null, area, ms)
      if (move.x !== bounds.x || move.y !== bounds.y) {
        shown.window.setBounds({ ...bounds, x: move.x, y: move.y })
        moving = true
      }
      this.face(shown, move.dir)
      if (move.arrived) {
        shown.stroll = { rest: restUntil(now, stroll.random) }
        this.keep(petOutKey(shown.state.profile), { ...bounds, x: move.x, y: move.y }, false)
      }
      if ('to' in shown.stroll) moving = true
    }
    if (any) this.ticking = stroll.later(() => this.tick(), moving ? STROLL.tickMs : STROLL.restTickMs)
  }

  private of(contents: Electron.WebContents): Shown | null {
    for (const shown of this.shown.values()) if (!shown.window.isDestroyed() && shown.window.webContents === contents) return shown
    return null
  }

  /** Where a pet window first stands: at its drop point, else where it stood last, else by the main window's corner. */
  private firstBounds(shown: Shown, size: { width: number; height: number }, was: Rect, area: Rect): Rect {
    if (shown.at) {
      const at = shown.at
      shown.at = undefined
      const bounds = droppedBounds(at, size, screen.getDisplayNearestPoint(at).workArea)
      this.keep(petOutKey(shown.state.profile), bounds, !shown.wanders)
      return bounds
    }
    const kept = this.places[petOutKey(shown.state.profile)]
    if (kept) {
      const point = { x: kept.x, y: kept.y }
      return keptOn({ ...point, ...size }, screen.getDisplayNearestPoint(point).workArea)
    }
    const main = this.deps.mainWindow()
    const corner = main && !main.isDestroyed() ? main.getBounds() : was
    return keptOn({ x: corner.x + corner.width + 8, y: corner.y + corner.height - size.height, ...size }, area)
  }

  private open(key: string, pet: PetOut): void {
    const window = new BrowserWindow({
      ...FIRST_SIZE,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      acceptFirstMouse: true,
      title: t('{agent}’s pet', { agent: pet.botTitle }),
      backgroundColor: '#00000000',
      // As Quick Ask: Linux's compositors often can't draw a see-through window.
      transparent: process.platform !== 'linux',
      webPreferences: {
        preload: this.deps.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    keepOnTop(window)
    // Something else took it off the top (another app's own always-on-top window, a full-screen app): it goes back.
    window.on('always-on-top-changed', (_event, on) => {
      if (!on && !window.isDestroyed()) keepOnTop(window)
    })
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    confineNavigation(window.webContents)
    // Closed by the system (a session end): forgotten here, and the next list from the main window's page opens it again.
    window.on('closed', () => {
      const shown = this.shown.get(key)
      if (shown?.window !== window) return
      this.shown.delete(key)
    })
    // Just popped out, it strolls (when this computer lets pets wander); back from the last launch it does what it did then.
    const wanders = pet.at !== undefined || !this.places[key]?.still
    this.shown.set(key, { window, state: pet, sized: false, visible: false, at: pet.at, wanders, still: false, stroll: { rest: this.deps.stroll?.now() ?? 0 }, dir: 0 })
    this.deps.load(window, petWindowHash(pet.profile))
  }

  private keep(key: string, bounds: Rect, still: boolean): void {
    this.places = { ...this.places, [key]: still ? { x: bounds.x, y: bounds.y, still: true } : { x: bounds.x, y: bounds.y } }
    const path = this.deps.placesPath
    if (!path) return
    try {
      writeFileAtomic(path, JSON.stringify(this.places))
    } catch {
      // Kept for this run.
    }
  }
}

/** The kept places of the pets, read once at launch. */
function readPlaces(path: string | undefined): Places {
  if (!path) return {}
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const places: Places = {}
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      const place = value as { x?: unknown; y?: unknown } | null
      if (place && typeof place.x === 'number' && typeof place.y === 'number' && Number.isFinite(place.x) && Number.isFinite(place.y)) {
        places[key] = { x: Math.round(place.x), y: Math.round(place.y), ...((place as { still?: unknown }).still === true ? { still: true as const } : {}) }
      }
    }
    return places
  } catch {
    return {}
  }
}

/** Where the pets' places are kept. */
export const petPlacesPath = () => join(app.getPath('userData'), 'pet-windows.json')
