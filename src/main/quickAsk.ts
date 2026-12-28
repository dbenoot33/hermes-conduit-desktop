/**
 * Quick ask: Ctrl+Alt+Space (Option+Space on the Mac) from anywhere opens a small
 * window over everything to ask Hermes one thing. It hides again on Esc or
 * when it loses focus; the chat it started opens in the main window, or a
 * window of its own, on request. Settings > Keys & Quick Ask picks other keys, or none (main/hotkey.ts).
 */
import { BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { IPC, type QuickAskWords } from '../shared/ipc'
import { t } from '../shared/i18n'
import { QUICK_ASK_FIELD_HEIGHT, QUICK_ASK_HEIGHT } from '../shared/quickAsk'
import { confineNavigation } from './navigation'

const WIDTH = 680

/** The window height for a reply (true), the field (false), or the field and its staged files (px). */
export function quickAskHeight(expanded: boolean | number): number {
  if (typeof expanded === 'boolean') return expanded ? QUICK_ASK_HEIGHT : QUICK_ASK_FIELD_HEIGHT
  if (!Number.isFinite(expanded)) return QUICK_ASK_FIELD_HEIGHT
  return Math.min(QUICK_ASK_HEIGHT, Math.max(QUICK_ASK_FIELD_HEIGHT, Math.ceil(expanded)))
}

/** Where it goes on a display: a third of the way down (higher where a big Interface size needs the room), its foot where the full height's would be. */
export function quickAskBounds(area: { x: number; y: number; width: number; height: number }, height: number, size: number): { x: number; y: number; width: number; height: number } {
  const width = Math.min(area.width, Math.round(WIDTH * size))
  const full = Math.min(area.height, Math.ceil(QUICK_ASK_HEIGHT * size))
  const tall = Math.min(full, Math.ceil(height * size))
  const top = Math.min(area.y + area.height / 4, area.y + area.height - full)
  return { x: Math.round(area.x + (area.width - width) / 2), y: Math.round(top + full - tall), width, height: tall }
}

export class QuickAsk {
  /** `interfaceSize`: how big its page is drawn (interfaceSize.ts); its heights are in the page's own pixels. */
  constructor(private readonly interfaceSize: () => number = () => 1) {}

  private window: BrowserWindow | null = null
  private height = QUICK_ASK_FIELD_HEIGHT
  /** A popped-out pet's bot to ask, until the page takes it (a window just made hasn't a page listening yet). */
  private aim: string | null = null
  /** A question said to Voice Control, until the page takes it to send. */
  private words: QuickAskWords | null = null

  /**
   * Shows it, or hides it when it's in front; `aim` runs just before it shows (the Hermes it asks, stage 2c).
   * `profile`: a popped-out pet's bot (pets stage 2), which it always shows to ask.
   */
  toggle(aim?: (contents: Electron.WebContents) => void, profile?: string): void {
    const window = this.ensure()
    if (!profile && window.isVisible() && window.isFocused()) {
      window.hide()
      return
    }
    this.aim = profile ?? null
    aim?.(window.webContents)
    this.place(window)
    window.show()
    window.focus()
    window.webContents.send(IPC.quickAskShown)
  }

  /** Sends a question said to Voice Control and shows its answer, the keyboard staying where it is. */
  send(words: QuickAskWords, aim?: (contents: Electron.WebContents) => void): void {
    const window = this.ensure()
    this.words = words
    aim?.(window.webContents)
    if (!window.isVisible()) {
      this.place(window)
      window.showInactive()
    }
    window.webContents.send(IPC.quickAskShown)
  }

  takeWords(): QuickAskWords | null {
    const words = this.words
    this.words = null
    return words
  }

  /** The pet's bot it was opened to ask, once: the page takes it as it shows and as it first mounts. */
  takeAim(): string | null {
    const aim = this.aim
    this.aim = null
    return aim
  }

  /**
   * The full height for a reply, the field's alone, or (a number) what the
   * field needs with its staged files, so no empty space sits above them.
   */
  setExpanded(expanded: boolean | number): void {
    const window = this.window
    const height = quickAskHeight(expanded)
    if (!window || window.isDestroyed() || height === this.height) return
    this.height = height
    const bounds = window.getBounds()
    const tall = quickAskBounds(screen.getDisplayMatching(bounds).workArea, height, this.interfaceSize()).height
    // Grow upward from where the field sits, so the field doesn't jump.
    window.setBounds({ ...bounds, y: bounds.y + bounds.height - tall, height: tall })
  }

  /** Interface size changed while it's up; hidden, it takes its place again as it shows. */
  resized(): void {
    const window = this.window
    if (window && !window.isDestroyed() && window.isVisible()) window.setBounds(quickAskBounds(screen.getDisplayMatching(window.getBounds()).workArea, this.height, this.interfaceSize()))
  }

  hide(): void {
    this.window?.hide()
  }

  /** Its page, while it has a window. */
  contents(): Electron.WebContents | null {
    return this.window && !this.window.isDestroyed() ? this.window.webContents : null
  }

  /** Whether this is Quick Ask's own window, which floats without the Dock icon (dockPresence.ts). */
  owns(window: BrowserWindow): boolean {
    return window === this.window
  }

  destroy(): void {
    this.window?.destroy()
    this.window = null
  }

  /** On the display the pointer is on, a third of the way down. */
  private place(window: BrowserWindow): void {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    window.setBounds(quickAskBounds(display.workArea, this.height, this.interfaceSize()))
  }

  private ensure(): BrowserWindow {
    if (this.window && !this.window.isDestroyed()) return this.window
    const window = new BrowserWindow({
      width: WIDTH,
      height: QUICK_ASK_FIELD_HEIGHT,
      show: false,
      frame: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      roundedCorners: true,
      title: t('Quick ask'),
      backgroundColor: '#00000000',
      transparent: process.platform !== 'linux',
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    window.setAlwaysOnTop(true, 'floating')
    window.on('blur', () => {
      if (!window.webContents.isDevToolsOpened()) window.hide()
    })
    // The same link rules as every window: a reply's mail and phone links open too.
    confineNavigation(window.webContents)
    if (process.env.ELECTRON_RENDERER_URL) {
      void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#quick`)
    } else {
      void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: 'quick' })
    }
    this.window = window
    return window
  }
}
