/**
 * A bot's shared browser in a window of its own (Eric, 2026-11-29: "this
 * browser can be in a side panel but can also pop out into a separate window
 * like chats"). The window loads the app's page with the bot in its hash;
 * the tabs themselves are the main process's (sharedBrowser.ts), so they
 * move here as they are, with no reload, and back when the window closes.
 */
import { BrowserWindow, nativeTheme } from 'electron'
import { join } from 'node:path'
import { t } from '../shared/i18n'
import { browserWindowHash, type BrowserBot } from '../shared/sharedBrowser'
import { confineNavigation } from './navigation'
import { keepWindowPlace, openingPlace } from './windowPlaces'

export function createBrowserWindow(bot: BrowserBot, onClosed: () => void): BrowserWindow {
  const place = openingPlace('browser', { width: 1100, height: 780 }, { width: 480, height: 360 })
  const window = new BrowserWindow({
    ...place.bounds,
    minWidth: 480,
    minHeight: 360,
    show: false,
    title: bot.botName ? t('{agent}’s Browser', { agent: bot.botName }) : t('Browser'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0d12' : '#f5f5f7',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  keepWindowPlace(window, 'browser', place)
  window.on('ready-to-show', () => (place.maximized ? window.maximize() : window.show()))
  window.on('closed', onClosed)
  confineNavigation(window.webContents)
  const hash = browserWindowHash(bot).slice(1)
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(`${process.env.ELECTRON_RENDERER_URL}#${hash}`)
  else void window.loadFile(join(__dirname, '../renderer/index.html'), { hash })
  return window
}
