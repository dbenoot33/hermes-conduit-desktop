import type { BrowserWindow } from 'electron'

/**
 * Whether a window can still be asked about its page or sent to. A closing window's page goes first: while the page's
 * `destroyed` is heard, the window is still listed and says it isn't destroyed, and anything asked of its page throws.
 * Nothing catches that, so Quit stopped at Electron's error dialog (desktop issue 2545).
 */
export function windowLives(window: Pick<BrowserWindow, 'isDestroyed'> & { webContents: { isDestroyed(): boolean } }): boolean {
  return !window.isDestroyed() && !window.webContents.isDestroyed()
}
