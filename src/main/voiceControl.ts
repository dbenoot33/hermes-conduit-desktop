/**
 * Voice Control's window: a small strip at the bottom of the screen that shows what was heard, over every app and
 * without ever taking the keyboard from it. Its page (VoiceControl.tsx) listens and decides; this holds the window and,
 * only while they mean something, two more global keys: Escape while it's busy, and a yes key while it asks.
 */
import { app, BrowserWindow, globalShortcut, nativeTheme, powerMonitor, screen, type WebContents } from 'electron'
import { IPC, type QuickAskWords, type VoiceControlNeeds } from '../shared/ipc'
import { voiceYesKey } from '../shared/accelerator'
import { inputMatchesAccelerator, type KeyPress } from './hotkey'
import { OWN_TITLES } from './pcExecutor'

const WIDTH = 460
const MOST = 340
const EDGE = 28

export interface VoiceControlDeps {
  preload: string
  load(window: BrowserWindow): void
  /** A call of Conduit's has the microphone. */
  calling(): boolean
  /** How big pages are drawn (interfaceSize.ts): its page's height is in the page's own pixels. */
  interfaceSize?(): number
  /** The talk key held now. */
  key(): string | null
  scroll(text: unknown, window: BrowserWindow): Promise<{ ok: boolean; message: string }>
  stopScroll(): void
  /** Quick Ask, shown without the keyboard, sends it. */
  ask(words: QuickAskWords): void
}

/** The window's place for a page `drawn` high, at Interface size `size`: centred at the bottom of the display the pointer is on, growing upward. */
export function voicePlace(area: { x: number; y: number; width: number; height: number }, drawn: number, size = 1) {
  const width = Math.max(1, Math.min(Math.round(WIDTH * size), area.width - 2 * EDGE))
  const height = Math.max(1, Math.min(Math.ceil(drawn * size), area.height - 2 * EDGE))
  return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + area.height - EDGE - height, width, height }
}

export function quickAskWords(value: unknown): QuickAskWords | null {
  if (!value || typeof value !== 'object') return null
  const { text, profile, folder } = value as Record<string, unknown>
  if (typeof text !== 'string' || !text.trim() || text.length > 8000) return null
  return { text: text.trim(), ...(typeof profile === 'string' && profile ? { profile } : {}), ...(typeof folder === 'string' && folder ? { folder } : {}) }
}

export class VoiceControl {
  private window: BrowserWindow | null = null
  /** The page listens; a press before that waits for it. */
  private ready = false
  private waiting = false
  private height = 0
  private escape = false
  private yes: string | null = null
  /** What the page is doing, whether or not the system let its keys be held. */
  private busy = false
  private asking = false
  /** A bot's screenshot is being taken: the strip stays away until it's done. */
  private aside = false
  private watching = false

  constructor(private readonly deps: VoiceControlDeps) {}

  /** The talk key: the page decides whether it starts, ends or stops something. */
  press(): void {
    this.watchPower()
    this.ensure()
    if (this.ready) this.tellPress()
    else this.waiting = true
  }

  owns(window: BrowserWindow): boolean {
    return window === this.window
  }

  contents(): WebContents | null {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null
  }

  pageReady(sender: WebContents): void {
    if (sender !== this.contents()) return
    this.ready = true
    if (!this.waiting) return
    this.waiting = false
    this.tellPress()
  }

  needs(sender: WebContents, needs: unknown): { yes: string | null; escape: boolean } {
    const window = this.window
    if (!window || sender !== this.contents() || !needs || typeof needs !== 'object') return { yes: null, escape: false }
    const { height, busy, asking } = needs as Partial<VoiceControlNeeds>
    this.size(window, typeof height === 'number' && Number.isFinite(height) ? Math.max(0, Math.min(MOST, Math.ceil(height))) : 0)
    this.busy = busy === true
    this.asking = asking === true
    this.holdEscape(this.busy)
    this.holdYes(this.asking)
    return { yes: this.yes, escape: this.escape }
  }

  async scroll(sender: WebContents, text: unknown): Promise<{ ok: boolean; message: string }> {
    if (!this.window || sender !== this.contents()) return { ok: false, message: '' }
    return this.deps.scroll(text, this.window)
  }

  stopScroll(sender: WebContents): void {
    if (sender === this.contents()) this.deps.stopScroll()
  }

  send(sender: WebContents, words: unknown): boolean {
    const question = sender === this.contents() ? quickAskWords(words) : null
    if (question) this.deps.ask(question)
    return !!question
  }

  /** Escape or the yes key pressed in a window of Conduit's: Wayland's compositors don't pass on the global ones (hotkey.ts). */
  handleLocal(input: KeyPress): boolean {
    if (this.busy && inputMatchesAccelerator(input, 'Escape')) {
      this.cancel()
      return true
    }
    const talk = this.asking ? this.deps.key() : null
    if (!talk || !inputMatchesAccelerator(input, voiceYesKey(talk))) return false
    this.contents()?.send(IPC.voiceControlYes)
    return true
  }

  /**
   * Out of a bot's whole-screen capture (true), and back (false). Only Linux needs it: elsewhere the window's content
   * protection does it. Answers whether it was on screen.
   */
  stepAside(aside: boolean): boolean {
    this.aside = aside
    const window = this.window
    if (!window || window.isDestroyed() || !this.height) return false
    if (aside) window.hide()
    else this.show(window)
    return true
  }

  /** Escape, a locked or sleeping computer, or the key turned off: whatever runs ends, and nothing is sent. */
  cancel(): void {
    this.waiting = false
    this.deps.stopScroll()
    if (this.ready) this.contents()?.send(IPC.voiceControlCancel)
  }

  destroy(): void {
    this.deps.stopScroll()
    const window = this.window
    this.gone()
    if (window && !window.isDestroyed()) window.destroy()
  }

  private tellPress(): void {
    this.contents()?.send(IPC.voiceControlPress, { calling: this.deps.calling(), reader: app.accessibilitySupportEnabled })
  }

  private gone(): void {
    this.window = null
    this.ready = false
    this.waiting = false
    this.height = 0
    this.busy = false
    this.asking = false
    this.holdEscape(false)
    this.holdYes(false)
  }

  private size(window: BrowserWindow, height: number): void {
    if (!height) {
      this.height = 0
      window.hide()
      return
    }
    if (height === this.height) return
    const fresh = this.height === 0
    this.height = height
    // Where it came up is where it stays: a pointer moved to another display meanwhile doesn't take it along.
    const display = fresh ? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) : screen.getDisplayMatching(window.getBounds())
    window.setBounds(voicePlace(display.workArea, height, this.deps.interfaceSize?.() ?? 1))
    if (fresh && !this.aside) this.show(window)
  }

  /** Interface size changed while it's up. */
  resized(): void {
    const window = this.window
    if (!window || window.isDestroyed() || !this.height) return
    window.setBounds(voicePlace(screen.getDisplayMatching(window.getBounds()).workArea, this.height, this.deps.interfaceSize?.() ?? 1))
  }

  private show(window: BrowserWindow): void {
    window.showInactive()
    window.setAlwaysOnTop(true, 'screen-saver')
  }

  private holdEscape(on: boolean): void {
    if (on === this.escape) return
    if (!on) {
      globalShortcut.unregister('Escape')
      this.escape = false
    } else this.escape = this.take('Escape', () => this.cancel())
  }

  private holdYes(on: boolean): void {
    if (on === !!this.yes) return
    if (!on) {
      globalShortcut.unregister(this.yes!)
      this.yes = null
      return
    }
    const talk = this.deps.key()
    const keys = talk ? voiceYesKey(talk) : null
    if (keys && this.take(keys, () => this.contents()?.send(IPC.voiceControlYes))) this.yes = keys
  }

  /** Only keys nobody has, Conduit's other shortcuts included. */
  private take(keys: string, action: () => void): boolean {
    try {
      return !globalShortcut.isRegistered(keys) && globalShortcut.register(keys, action)
    } catch {
      return false
    }
  }

  private watchPower(): void {
    if (this.watching) return
    this.watching = true
    powerMonitor.on('lock-screen', () => this.cancel())
    powerMonitor.on('suspend', () => this.cancel())
  }

  private ensure(): void {
    if (this.window && !this.window.isDestroyed()) return
    const linux = process.platform === 'linux'
    const window = new BrowserWindow({
      width: WIDTH,
      height: 64,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      // The control bar's title, so neither a bot's captures nor a scroll by voice picks this window (pcExecutor).
      title: OWN_TITLES[0],
      transparent: !linux,
      backgroundColor: linux ? (nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f5f5f7') : '#00000000',
      webPreferences: { preload: this.deps.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
    })
    this.window = window
    window.setAlwaysOnTop(true, 'screen-saver')
    if (process.platform === 'darwin') window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    window.setContentProtection(true)
    window.on('page-title-updated', event => event.preventDefault())
    const gone = () => {
      if (this.window === window) this.gone()
    }
    window.on('closed', gone)
    window.webContents.on('render-process-gone', () => {
      if (this.window === window) this.destroy()
    })
    // A reload (a language change) starts the page over: what the old one held goes with it.
    window.webContents.on('did-start-loading', () => {
      if (this.window !== window) return
      this.ready = false
      this.deps.stopScroll()
      this.needs(window.webContents, { height: 0, busy: false, asking: false })
    })
    this.deps.load(window)
  }
}
