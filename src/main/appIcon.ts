/**
 * Settings > Appearance > App icon, as on the phone: the dark icon, the light
 * one or the black and gold Conduit Mark. The installer, the exe and the Start
 * menu keep the Mark icon they were built with; what a running app can change
 * follows the choice: each window's icon (the taskbar button on Windows and
 * Linux), the Mac's Dock icon, and the tray icon (ConduitTray).
 *
 * On the Mac Conduit Mark is the bundle's own (build/Conduit.icon), which
 * macOS 26 draws in the Dock's dark, tinted and clear styles. A Dock icon set
 * at run time is a flat picture macOS shows as it is, so only light and
 * dark are set; choosing Mark again hands the Dock back to the bundle
 * (issue 855).
 */
import { BrowserWindow, app, nativeImage, type NativeImage } from 'electron'
import type { AppIconChoice } from '../shared/ipc'
import { trayIconPath } from './tray'

const mac = process.platform === 'darwin'
let current: AppIconChoice = 'mark'
let image: NativeImage | null = null
/** The Mac's Dock wears a picture set at run time, not the bundle's icon. */
let dockSet = false

/**
 * The packaged icon for a choice: the Mac's has the inset its Dock expects. The Mac ships the light and
 * dark inset versions (Mark is the bundle's own), so its Dock asks macDockIcon, never this.
 */
export function appIconFile(choice: AppIconChoice, platform: string = process.platform): string {
  return platform === 'darwin' ? `app-icon-${choice}-mac.png` : `app-icon-${choice}.png`
}

function iconImage(): NativeImage {
  image ??= nativeImage.createFromPath(trayIconPath(appIconFile(current)))
  return image
}

/** The picture the Mac's Dock is given for a choice, or null for the bundle's own icon. */
export function macDockIcon(choice: AppIconChoice): string | null {
  return choice === 'mark' ? null : `app-icon-${choice}-mac.png`
}

/** Shows the choice wherever a running app can. */
export function applyAppIcon(choice: AppIconChoice): void {
  current = choice
  image = null
  if (mac) {
    const file = macDockIcon(choice)
    if (file !== null) {
      if (!app.dock) return
      app.dock.setIcon(nativeImage.createFromPath(trayIconPath(file)))
      dockSet = true
    } else if (dockSet) {
      // Electron takes null (its types leave it out) and puts the bundle's icon back; an Electron that
      // refuses it keeps the alternate until the next launch, which starts on the bundle's.
      try {
        app.dock?.setIcon(null as unknown as NativeImage)
        dockSet = false
      } catch {
        // as above
      }
    }
    return
  }
  for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.setIcon(iconImage())
}

/**
 * Every window opened later (chats in their own window, Bot's Screen, quick ask) wears the choice too, the
 * dark one included: a window with a title bar shows it there, and one left without falls back to the
 * running exe's, Electron's own in a development build.
 */
export function watchNewWindows(): void {
  if (mac) return
  app.on('browser-window-created', (_event, window) => window.setIcon(iconImage()))
}
