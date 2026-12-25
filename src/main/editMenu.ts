/**
 * The right-click menu on text, in every window: a text field gets spelling
 * suggestions for a misspelled word, Undo, Redo, Cut, Copy, Paste and Select
 * All, as the phone's fields get iOS's edit menu; selected text elsewhere gets
 * Copy, a link gets Copy Link, and a picture gets Copy Image, which puts the
 * picture itself on the clipboard, as the phone's long-press Copy does.
 * Electron shows no menu of its own, so without this a right-click on the
 * composer did nothing.
 *
 * A menu Conduit draws itself (a chat row's, a finished reply's selection
 * menu) cancels the page's contextmenu event, and then Electron never asks
 * for this one.
 */
import { BrowserWindow, Menu, clipboard, shell, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron'
import { t } from '../shared/i18n'

type Params = Pick<ContextMenuParams, 'isEditable' | 'selectionText' | 'misspelledWord' | 'dictionarySuggestions' | 'editFlags' | 'linkURL'> &
  Partial<Pick<ContextMenuParams, 'mediaType' | 'hasImageContents'>>

export interface EditMenuActions {
  replaceMisspelling: (word: string) => void
  addToDictionary: (word: string) => void
  copyText: (text: string) => void
  /** Copies the picture right-clicked. */
  copyImage: () => void
  /**
   * Opens a web link in Conduit's browser, where the page right-clicked
   * shows a chat whose bot has one: the link then offers both browsers.
   */
  openLinkInConduit?: (url: string) => void
  /** Opens a web link in the computer's browser. */
  openLinkOutside?: (url: string) => void
}

/** Copy Link only for the links Conduit opens itself: web pages, mail and phone links. */
const copyableLink = (url: string) => /^(https?:|mailto:|tel:|sms:)/i.test(url)

export function editMenuTemplate(params: Params, actions: EditMenuActions): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = []
  if (params.isEditable && params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, 5)
    for (const word of suggestions) items.push({ label: word, click: () => actions.replaceMisspelling(word) })
    if (!suggestions.length) items.push({ label: t('No Suggestions'), enabled: false })
    const word = params.misspelledWord
    items.push({ label: t('Add to Dictionary'), click: () => actions.addToDictionary(word) }, { type: 'separator' })
  }
  if (params.isEditable) {
    const flags = params.editFlags
    items.push(
      { label: t('Undo'), role: 'undo', enabled: flags.canUndo },
      { label: t('Redo'), role: 'redo', enabled: flags.canRedo },
      { type: 'separator' },
      { label: t('Cut'), role: 'cut', enabled: flags.canCut },
      { label: t('Copy'), role: 'copy', enabled: flags.canCopy },
      { label: t('Paste'), role: 'paste', enabled: flags.canPaste },
      { type: 'separator' },
      { label: t('Select All'), role: 'selectAll', enabled: flags.canSelectAll }
    )
  } else if (params.selectionText.trim()) {
    items.push({ label: t('Copy'), role: 'copy' })
  }
  if (params.mediaType === 'image' && params.hasImageContents) {
    if (items.length) items.push({ type: 'separator' })
    items.push({ label: t('Copy Image'), click: () => actions.copyImage() })
  }
  if (params.linkURL && copyableLink(params.linkURL)) {
    // A mail or phone link copies the address or number alone, without its ?subject= or body
    // (iOS's sms: links put &body= straight after the number). One with neither, such as
    // mailto:?subject=, has nothing to copy, so it gets no Copy Link.
    const text = /^https?:/i.test(params.linkURL) ? params.linkURL : params.linkURL.replace(/^(mailto|tel|sms):([^?#&]*).*$/i, '$2')
    if (text) {
      if (items.length) items.push({ type: 'separator' })
      // Beside a chat with a browser, a web link opens in either one, whichever a click opens it in.
      const link = params.linkURL
      if (/^https?:/i.test(link) && actions.openLinkInConduit && actions.openLinkOutside) {
        const { openLinkInConduit, openLinkOutside } = actions
        items.push({ label: t('Open in CollaborativeIA’s Browser'), click: () => openLinkInConduit(link) }, { label: t('Open in Default Browser'), click: () => openLinkOutside(link) })
      }
      items.push({ label: t('Copy Link'), click: () => actions.copyText(text) })
    }
  }
  return items
}

/**
 * The menu under Open in Browser for a page Hermes drew, where its bot has a
 * browser in Conduit: both browsers, the one links open in first.
 */
export function browserChoiceTemplate(first: 'computer' | 'conduit', pick: (where: 'computer' | 'conduit') => void): MenuItemConstructorOptions[] {
  const conduit: MenuItemConstructorOptions = { label: t('Open in CollaborativeIA’s Browser'), click: () => pick('conduit') }
  const computer: MenuItemConstructorOptions = { label: t('Open in Default Browser'), click: () => pick('computer') }
  return first === 'conduit' ? [conduit, computer] : [computer, conduit]
}

/** What a page of the shared browser is, to its right-click menu. */
export interface PageMenuPage {
  /** The bot the page's Ask goes to; none where nothing takes an Ask. */
  bot?: string
  /** Whether the link right-clicked is one the page could follow in a tab of this browser. */
  linkOpensHere: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Whether the tab has an address to open in the computer's own browser. */
  hasAddress: boolean
  /** Whether the user can mark this page for the bot (the bar's Mark is there). */
  canMark?: boolean
}

export interface PageMenuActions extends EditMenuActions {
  openLink: (url: string) => void
  ask: (about: { selection?: string; image?: string; link?: string }) => void
  /** Turns Mark on with what was right-clicked as its first mark. */
  mark?: () => void
  back: () => void
  forward: () => void
  reload: () => void
  openOutside: () => void
}

type PageParams = Params & Partial<Pick<ContextMenuParams, 'srcURL'>>

/**
 * The right-click menu in a page of the shared browser: the link, Ask the bot about what was clicked and
 * Mark This (the bar's Mark, starting with what was clicked), the text menu every window has (spelling, the edit commands, Copy, Copy Image, Copy Link), then the page's own
 * Back, Forward, Reload and Open in Browser.
 */
export function pageMenuTemplate(params: PageParams, page: PageMenuPage, actions: PageMenuActions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = []
  const selection = params.selectionText.trim()
  const picture = params.mediaType === 'image' && params.srcURL ? params.srcURL : ''
  const link = params.linkURL
  if (link && page.linkOpensHere) groups.push([{ label: t('Open Link in New Tab'), click: () => actions.openLink(link) }])
  if (page.bot) {
    const bot = page.bot
    const forBot: MenuItemConstructorOptions[] = []
    if (selection) forBot.push({ label: t('Ask {agent} About This', { agent: bot }), click: () => actions.ask({ selection }) })
    else if (picture) forBot.push({ label: t('Ask {agent} About This Picture', { agent: bot }), click: () => actions.ask({ image: picture }) })
    else if (link) forBot.push({ label: t('Ask {agent} About This Link', { agent: bot }), click: () => actions.ask({ link }) })
    else forBot.push({ label: t('Ask {agent} About This Page', { agent: bot }), click: () => actions.ask({}) })
    const mark = actions.mark
    if (page.canMark && mark) forBot.push({ label: t('Mark This for {agent}', { agent: bot }), click: () => mark() })
    groups.push(forBot)
  }
  const text = editMenuTemplate(params, actions)
  if (picture) {
    if (text.length && !params.hasImageContents) text.push({ type: 'separator' })
    text.push({ label: t('Copy Picture Address'), click: () => actions.copyText(picture) })
  }
  if (text.length) groups.push(text)
  groups.push([
    { label: t('Back'), enabled: page.canGoBack, click: () => actions.back() },
    { label: t('Forward'), enabled: page.canGoForward, click: () => actions.forward() },
    { label: t('Reload'), click: () => actions.reload() }
  ])
  if (page.hasAddress) groups.push([{ label: t('Open in Browser'), click: () => actions.openOutside() }])
  return groups.flatMap((group, at) => (at ? [{ type: 'separator' as const }, ...group] : group))
}

/**
 * Pages that show a right-click menu of their own (the shared browser's). Two menus asked for at one click
 * cancel each other on Windows and Linux, and neither shows: a right-click on a link, a picture, selected
 * text or a text field in the browser brought up nothing.
 */
const ownMenu = new WeakSet<WebContents>()

/** This page shows its own right-click menu: the text menu stays out of it. */
export function hasOwnMenu(contents: WebContents): void {
  ownMenu.add(contents)
}

/** A page's way to open a link in Conduit's browser, null where it shows no chat with one. */
let linkOpener: ((contents: WebContents) => ((url: string) => void) | null) | null = null

/** Set once, as the app starts: the shared browser's way in for a link's right-click. */
export function editMenuOpensLinks(opener: (contents: WebContents) => ((url: string) => void) | null): void {
  linkOpener = opener
}

/** Shows the menu for each right-click in this page, its frames included. */
export function watchEditMenu(contents: WebContents): void {
  contents.on('context-menu', (_event, params) => {
    if (ownMenu.has(contents)) return
    const openLinkInConduit = params.linkURL ? linkOpener?.(contents) : null
    const template = editMenuTemplate(params, {
      replaceMisspelling: word => contents.replaceMisspelling(word),
      addToDictionary: word => contents.session.addWordToSpellCheckerDictionary(word),
      copyText: text => clipboard.writeText(text),
      copyImage: () => contents.copyImageAt(params.x, params.y),
      ...(openLinkInConduit ? { openLinkInConduit, openLinkOutside: (url: string) => void shell.openExternal(url) } : {})
    })
    const window = BrowserWindow.fromWebContents(contents) ?? undefined
    if (template.length) Menu.buildFromTemplate(template).popup({ window })
  })
}
