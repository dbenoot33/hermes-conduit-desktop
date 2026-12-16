/**
 * Popped-out pets (pets stage 2, shared/petWindows.ts): each bot's pet the
 * main window's page says is out gets a small frameless window of its own,
 * over every other app, where it was dropped. It's dragged by its page (the
 * pointer's screen point, sent here), dropped back over the main window to go
 * back in, and sized by its page as its bubble opens, the pet standing still.
 * Where each one stands is kept for the next launch.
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
  /** The page has said how big its pet is, so the window shows. */
  sized: boolean
  /** Where it was dropped, for its first bounds. */
  at?: { x: number; y: number }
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
  /** Where the pets stood, kept between launches; tests leave it out. */
  placesPath?: string
}

type Places = Record<string, { x: number; y: number }>

export class PetWindows {
  private shown = new Map<string, Shown>()
  private places: Places

  constructor(private deps: PetWindowsDeps) {
    this.places = readPlaces(deps.placesPath)
  }

  /** The pets out now, as the main window's page says: new ones open, gone ones close, the rest hear what changed. */
  set(list: readonly PetOut[]): void {
    const wanted = new Map(list.map(pet => [petOutKey(pet.profile), pet]))
    for (const [key, shown] of this.shown) {
      if (wanted.has(key)) continue
      this.shown.delete(key)
      if (!shown.window.isDestroyed()) shown.window.destroy()
    }
    for (const [key, pet] of wanted) {
      const shown = this.shown.get(key)
      if (shown && !shown.window.isDestroyed()) {
        shown.state = pet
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
    return this.of(contents)?.state ?? null
  }

  /** A pet window's page measured its pet (and bubble): the window takes that size, the pet standing still; null: it has no pet to show. */
  size(contents: Electron.WebContents, size: { width: number; height: number } | null): void {
    const shown = this.of(contents)
    if (!shown) return
    const window = shown.window
    if (!size) {
      window.hide()
      shown.sized = false
      return
    }
    const wanted = { width: Math.min(MOST.width, Math.max(24, size.width)), height: Math.min(MOST.height, Math.max(24, size.height)) }
    const was = window.getBounds()
    const area = screen.getDisplayMatching(was).workArea
    const next = shown.sized ? anchoredBounds(was, wanted, area) : this.firstBounds(shown, wanted, was, area)
    if (next.x !== was.x || next.y !== was.y || next.width !== was.width || next.height !== was.height) window.setBounds(next)
    if (!shown.sized) {
      shown.sized = true
      window.showInactive()
    }
  }

  /** The pet's page drags it: `point` is the pointer on screen. */
  drag(contents: Electron.WebContents, phase: 'start' | 'move' | 'end', point: { x: number; y: number }): void {
    const shown = this.of(contents)
    if (!shown || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const window = shown.window
    if (phase === 'start') {
      shown.drag = { from: window.getBounds(), pointer: point }
      return
    }
    const drag = shown.drag
    if (!drag) return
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
    const kept = keptOn(moved, screen.getDisplayMatching(moved).workArea)
    if (kept.x === drag.from.x && kept.y === drag.from.y) return
    window.setBounds(kept)
    this.keep(petOutKey(shown.state.profile), kept)
  }

  /** A click, a double click or the menu on a pet. */
  act(contents: Electron.WebContents, what: 'ask' | 'toggle-app' | 'needs' | 'menu' | 'gone'): void {
    const shown = this.of(contents)
    if (!shown) return
    const { profile, botTitle } = shown.state
    // Its bot has no pet any more (turned off elsewhere): it goes back in, rather than stay out hidden.
    if (what === 'gone') this.deps.tell({ profile, what: 'dock' })
    else if (what === 'ask') this.deps.ask(profile)
    else if (what === 'toggle-app') this.deps.toggleApp()
    else if (what === 'needs') this.deps.tell({ profile, what: 'needs' })
    else {
      Menu.buildFromTemplate([
        { label: t('Ask {agent}…', { agent: botTitle }), click: () => this.deps.ask(profile) },
        { label: t('Show Conduit'), click: () => this.deps.toggleApp() },
        { type: 'separator' },
        { label: t('Back in the Window'), click: () => this.deps.tell({ profile, what: 'dock' }) }
      ]).popup({ window: shown.window })
    }
  }

  destroy(): void {
    for (const shown of this.shown.values()) if (!shown.window.isDestroyed()) shown.window.destroy()
    this.shown.clear()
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
      this.keep(petOutKey(shown.state.profile), bounds)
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
    window.setAlwaysOnTop(true, 'floating')
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    confineNavigation(window.webContents)
    // Closed by the system (a session end): forgotten here, and the next list from the main window's page opens it again.
    window.on('closed', () => {
      const shown = this.shown.get(key)
      if (shown?.window !== window) return
      this.shown.delete(key)
    })
    this.shown.set(key, { window, state: pet, sized: false, at: pet.at })
    this.deps.load(window, petWindowHash(pet.profile))
  }

  private keep(key: string, bounds: Rect): void {
    this.places = { ...this.places, [key]: { x: bounds.x, y: bounds.y } }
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
        places[key] = { x: Math.round(place.x), y: Math.round(place.y) }
      }
    }
    return places
  } catch {
    return {}
  }
}

/** Where the pets' places are kept. */
export const petPlacesPath = () => join(app.getPath('userData'), 'pet-windows.json')
