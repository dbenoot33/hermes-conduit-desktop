/**
 * The link policy every window shares (main, chat, Quick ask and Bot's
 * Screen windows): links open in a browser, the computer's or Conduit's
 * own beside the chat, never in the window itself, and a page Hermes drew
 * stays in its frame. A link to another app opens it once the person says
 * so. The rules are in linkPolicy.ts and shared/appLinks.ts.
 */
import { app, BrowserWindow, dialog, shell, type MessageBoxOptions, type WebContents } from 'electron'
import { appTitle, isAppLink } from '../shared/appLinks'
import { t } from '../shared/i18n'
import { frameStays, navigatesToBrowser, opensExternally } from './linkPolicy'
import { isCardFrameUrl } from './cardRuntime'
import { isPageUrl } from './pages'
import { viewerFrame } from '../shared/viewFileRules'

const isMac = process.platform === 'darwin'

/**
 * Where a web link clicked in one of the app's pages opens: Conduit's
 * browser when the user chose that (Settings > Browser & this computer) and the page shows a
 * chat whose bot has one, else the computer's. `inConduit` answers whether
 * it took the link.
 */
let inConduit: ((contents: WebContents, url: string) => boolean) | null = null

/** Set once, as the app starts: the shared browser's way in for links. */
export function openLinksInConduit(open: (contents: WebContents, url: string) => boolean): void {
  inConduit = open
}

function openLink(contents: WebContents, url: string): void {
  if (navigatesToBrowser(url) && inConduit?.(contents, url)) return
  void shell.openExternal(url)
}

/** One question at a time, however many links a page follows. */
let asking = false

/** Opens another app's link (`obsidian://…`) once the person says so, naming the app; says so when no app here takes it. */
async function askToOpenApp(contents: WebContents, url: string): Promise<void> {
  if (asking) return
  asking = true
  try {
    const name = appTitle(app.getApplicationNameForProtocol(url))
    const detail = url.length > 300 ? `${url.slice(0, 300)}…` : url
    const options: MessageBoxOptions = name
      ? { type: 'question', message: t('Open this link in {app}?', { app: name }), detail, buttons: [t('Open'), t('Cancel')], defaultId: 0, cancelId: 1, noLink: true }
      : { type: 'info', message: t('No app on this computer opens this link.'), detail, buttons: [t('OK')] }
    const window = BrowserWindow.fromWebContents(contents)
    const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
    if (name && response === 0) await shell.openExternal(url)
  } catch (error) {
    console.warn('[links] another app’s link did not open:', (error as Error).message)
  } finally {
    asking = false
  }
}

export function confineNavigation(contents: WebContents): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (opensExternally(url, isMac)) openLink(contents, url)
    else if (isAppLink(url)) void askToOpenApp(contents, url)
    return { action: 'deny' }
  })
  // A page Hermes drew stays in its frame, as does a file the viewer shows (and a PDF's viewer) and the card runtime's
  // hidden frame: a link it follows opens in the browser, or in the app it names.
  contents.on('will-frame-navigate', event => {
    if (frameStays(event.isMainFrame, isPageUrl(event.url) || viewerFrame(event.url) || isCardFrameUrl(event.url))) return
    event.preventDefault()
    if (navigatesToBrowser(event.url)) openLink(contents, event.url)
    else if (!event.isMainFrame && isAppLink(event.url)) void askToOpenApp(contents, event.url)
  })
  contents.on('will-navigate', (event, url) => {
    if (url !== contents.getURL()) {
      event.preventDefault()
      if (navigatesToBrowser(url)) openLink(contents, url)
    }
  })
}
