/**
 * Interface size (Settings › Appearance, desktop issue 2664): draws every
 * window of Conduit's at the size picked, by Chromium's page zoom, so menus,
 * text and pictures grow together and stay sharp.
 *
 * Chromium keeps one zoom per page address for the whole session, whatever
 * its hash, so every window on index.html (Quick Ask, Voice Control and the
 * popped-out pets too) has the same one, and a docked chat follows the window
 * it's in. The bots' browser pages have sessions and a size of their own.
 */
import { app, BrowserWindow, screen } from 'electron'
import { interfaceSizeChoice, chooseInterfaceSize } from './settings'
import { sizedButtons, sizedMinimum, storedInterfaceSize } from '../shared/interfaceSize'
import { placeOnScreen } from '../shared/windowPlaces'

let current: number | null = null

/** The size windows are drawn at now, 1 for normal. A length in a page times this is one in the window's pixels. */
export const interfaceSize = (): number => (current ??= interfaceSizeChoice())

/** What each window was made with, before any size changed it. */
const made = new WeakMap<BrowserWindow, { min: { width: number; height: number }; buttons: { x: number; y: number } | null }>()

/** Whether a window shows a page of the app: a website, a sign-in or an ask's own page keeps its size. */
export function isAppPage(url: string, devUrl = process.env.ELECTRON_RENDERER_URL): boolean {
  // The dev server draws index.html at its root. The wake phrase's listener (wake.html) is never seen.
  if (devUrl) return url.startsWith(devUrl) && /^\/?(?:(?:index|studio)\.html)?(?:[?#]|$)/.test(url.slice(devUrl.length))
  return /^file:[^?#]*\/renderer\/(index|studio)\.html(?:[?#]|$)/.test(url)
}

/** Gives a window the smallest size it has at the size drawn, on the display it's on. */
function hold(window: BrowserWindow, made: { width: number; height: number }) {
  const bounds = window.getBounds()
  const area = screen.getDisplayMatching(bounds).workArea
  const min = sizedMinimum(made, interfaceSize(), area)
  const [width, height] = window.getMinimumSize()
  if (width !== min.width || height !== min.height) window.setMinimumSize(min.width, min.height)
  return { bounds, area, min }
}

function draw(window: BrowserWindow): void {
  if (window.isDestroyed() || !isAppPage(window.webContents.getURL())) return
  const size = interfaceSize()
  window.webContents.setZoomFactor(size)
  let was = made.get(window)
  if (!was) {
    const [width, height] = window.getMinimumSize()
    was = { min: { width, height }, buttons: process.platform === 'darwin' ? window.getWindowButtonPosition() : null }
    made.set(window, was)
  }
  if (was.buttons) window.setWindowButtonPosition(sizedButtons(was.buttons, size))
  // Quick Ask, Voice Control and the pets size their own windows (their `resized`), and Linux calls such a window's size now its smallest.
  if (!window.isResizable() || !was.min.width || !was.min.height) return
  const { bounds, area, min } = hold(window, was.min)
  if (window.isMaximized() || window.isFullScreen() || window.isMinimized()) return
  // A new smallest size doesn't grow a window already under it.
  if (bounds.width < min.width || bounds.height < min.height) window.setBounds(placeOnScreen(bounds, [area], min))
}

/** Every window opens at the size picked: set as its page comes in, before anything of it is drawn. */
export function followInterfaceSize(): void {
  app.on('browser-window-created', (_event, window) => {
    window.webContents.on('did-navigate', () => draw(window))
    // Taken to another display: a smaller one still holds the whole window, and a bigger one gives the layout its room.
    window.on('move', () => {
      const was = made.get(window)
      if (was && interfaceSize() > 1 && window.isResizable() && was.min.width && was.min.height) hold(window, was.min)
    })
  })
}

/** The size picked in Settings, drawn in every open window at once. Not saved, it still applies until Conduit quits. */
export function setInterfaceSize(value: unknown): number {
  const size = storedInterfaceSize(value)
  chooseInterfaceSize(size)
  current = size
  for (const window of BrowserWindow.getAllWindows()) draw(window)
  return size
}
