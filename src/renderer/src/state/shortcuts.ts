/**
 * Conduit's keyboard shortcuts, after the phone's catalog: ⌘N New Chat, ⌘F
 * Search, ⌘⇧N New Window, ⌘. Stop, ⌘, Settings, ⌘1 to ⌘7 the sections, ⌘+ ⌘− ⌘0 (and Ctrl with the scroll wheel) the chat's
 * text size, ⌘\ the chat list, ⌘B the workbench, ⌘⇧B the side panel, ⌘⇧R Record (⌘↩ while recording sends the voice message),
 * ⌘K the command palette and ⌘/ this list. The Mac's menu bar holds them there; Windows
 * has no menu bar, so the window reads Ctrl and the same key.
 */
import { readEnterSends, sendKeyGlyphs } from './returnKey'
import { t } from '../../../shared/i18n'
import { drawChatScale } from './chatScale'
import { DEFAULT_RAIL_SECTIONS, type MenuAction, type RailSection } from '../../../shared/ipc'
import { acceleratorComboName } from '../plugins/commands'

export type GoTo = RailSection
/** ⌘1 to ⌘7, in the rail's default order. */
export const GO_TO: GoTo[] = [...DEFAULT_RAIL_SECTIONS]

/** The key a shortcut takes, as KeyboardEvent.key; the first is the one shown. */
const KEYS: Partial<Record<MenuAction, string[]>> = {
  'new-chat': ['n'],
  search: ['f'],
  stop: ['.'],
  settings: [','],
  'text-bigger': ['+', '='],
  'text-smaller': ['-', '_'],
  'text-normal': ['0'],
  shortcuts: ['/', '?'],
  palette: ['k'],
  'toggle-sidebar': ['\\'],
  'toggle-workbench': ['b'],
  'go-1': ['1'],
  'go-2': ['2'],
  'go-3': ['3'],
  'go-4': ['4'],
  'go-5': ['5'],
  'go-6': ['6'],
  'go-7': ['7']
}

/**
 * The shortcuts that take Shift as well (⌘⇧R, Ctrl+Shift+R): Shift held, they come first; without it, never.
 * KEYS' own keys don't look at Shift, as ? and + are shifted keys on many layouts.
 */
const SHIFT_KEYS: Partial<Record<MenuAction, string[]>> = {
  record: ['r'],
  // A saved Hermes in a window of its own, as browsers open a new window (a window per Hermes, stage 2b).
  'new-window': ['n'],
  // The side panel beside a chat, as ⌘B is the workbench.
  'toggle-side-panel': ['b']
}

/** Every key the catalog holds, as `shift+key` for a shifted one: no two actions may share one (shortcuts.test.ts). */
export function catalogKeys(): { action: MenuAction; key: string }[] {
  const plain = (Object.entries(KEYS) as [MenuAction, string[]][]).flatMap(([action, keys]) => keys.map(key => ({ action, key })))
  const shifted = (Object.entries(SHIFT_KEYS) as [MenuAction, string[]][]).flatMap(([action, keys]) => keys.map(key => ({ action, key: `shift+${key}` })))
  return [...plain, ...shifted]
}

/**
 * The key combinations a plugin's shortcut may not take (plugins/commands.ts
 * `comboName`): every key of the catalog, the keys the sheet lists outside
 * it, the ones editing and the window itself answer, and `hotkeys`, the
 * global shortcuts the user set in Settings (Quick Ask, Start Live Call, Call
 * in This Chat), so one press never runs two things.
 */
export function reservedCombos(mac: boolean, hotkeys: readonly (string | null | undefined)[] = []): Set<string> {
  const names = new Set(catalogKeys().map(({ key }) => `mod+${key}`))
  // `shortcutFor` doesn't look at Shift for the catalog's plain keys: Ctrl+Shift+F is Search too.
  for (const { key } of catalogKeys()) if (!key.startsWith('shift+')) names.add(`mod+shift+${key}`)
  // Typing and the window: copy, cut, paste, select all, undo, redo, close, quit, minimise, hide, reload, print.
  for (const key of ['c', 'x', 'v', 'a', 'z', 'shift+z', 'y', 'w', 'q', 'm', 'h', 'r', 'p', 'shift+i']) names.add(`mod+${key}`)
  // Terminals, the composer's send keys, and the chat column's tabs (Ctrl on a Mac too).
  for (const name of ['mod+`', 'mod+enter', 'mod+shift+enter', mac ? 'ctrl+tab' : 'mod+tab', mac ? 'ctrl+shift+tab' : 'mod+shift+tab']) names.add(name)
  // The composer's suggestion list sends its rows with Alt (Option) and a number.
  for (let digit = 1; digit <= 9; digit++) names.add(`alt+${digit}`)
  for (const accelerator of hotkeys) {
    const name = acceleratorComboName(accelerator, mac)
    if (name) names.add(name)
  }
  return names
}

/** Ctrl (or ⌘ on a Mac, where the menu bar normally answers first) and a key, as the action it runs. */
export function shortcutFor(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'> & { shiftKey?: boolean }, mac: boolean): MenuAction | null {
  const command = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!command || event.altKey) return null
  const key = event.key.toLowerCase()
  if (event.shiftKey) {
    for (const [action, keys] of Object.entries(SHIFT_KEYS) as [MenuAction, string[]][]) {
      if (keys.includes(key)) return action
    }
  }
  for (const [action, keys] of Object.entries(KEYS) as [MenuAction, string[]][]) {
    if (keys.includes(key)) return action
  }
  return null
}

/** Send's and Stop's keys, as the sheet lists them and the composer's buttons' tooltips show them. */
/** Send's keys follow Settings › Keys & Quick Ask › Enter sends (state/returnKey.ts). */
export const sendKeys = (mac: boolean, enterSends = readEnterSends()): string[] => sendKeyGlyphs(enterSends, mac)
export const stopKeys = (mac: boolean): string[] => [glyphs('stop', mac), 'Esc']
/** The key that sends a running recording as a voice message, whatever Enter sends says (state/recordKey.ts). */
export const voiceSendKey = (mac: boolean): string => (mac ? '⌘↩' : 'Ctrl+Enter')

/** "⌘N" on a Mac, "Ctrl+N" elsewhere. */
export function glyphs(action: MenuAction, mac: boolean): string {
  const shifted = SHIFT_KEYS[action]?.[0]
  if (shifted) return mac ? `⌘⇧${shifted.toUpperCase()}` : `Ctrl+Shift+${shifted.toUpperCase()}`
  return keyGlyph(KEYS[action]?.[0] ?? '', mac)
}

/** One key of the catalog with the command key: "⌘K" on a Mac, "Ctrl+K" elsewhere. */
function keyGlyph(key: string, mac: boolean): string {
  if (mac) return `⌘${key === '-' ? '−' : key.toUpperCase()}`
  return `Ctrl+${key === '+' ? 'Plus' : key === '-' ? 'Minus' : key.toUpperCase()}`
}

export function sectionTitle(section: GoTo): string {
  switch (section) {
    case 'bots':
      return t('Agents')
    case 'chats':
      return t('Chats')
    case 'tasks':
      return t('Tasks')
    case 'pulse':
      return t('Pulse')
    case 'artifacts':
      return t('Artifacts')
    case 'inbox':
      return t('Inbox')
    case 'pages':
      return t('Live Pages')
    case 'code':
      return t('Code')
    case 'studio':
      return t('Studio')
    default:
      return t('Needs you')
  }
}

/** The shortcut glyph for `section` among `pinned` (⌘1–⌘7 or Ctrl+1–Ctrl+7), or null when unpinned. */
export function shortcutForSection(section: GoTo, pinned: readonly GoTo[], mac: boolean): string | null {
  const index = pinned.indexOf(section)
  if (index < 0 || index >= 7) return null
  return glyphs(`go-${index + 1}` as MenuAction, mac)
}

export interface ShortcutRow {
  title: string
  keys: string[]
}

/** The list ⌘/ opens, grouped as the phone's sheet is, with Go to following the pinned rail order. */
export function shortcutGroups(
  mac: boolean,
  sections: readonly GoTo[] = GO_TO,
  quickAsk?: string | null,
  liveCall?: string | null,
  liveCallHere?: string | null,
  voiceControl?: string | null
): { title: string; rows: ShortcutRow[] }[] {
  const row = (title: string, action: MenuAction): ShortcutRow => ({ title, keys: [glyphs(action, mac)] })
  return [
    {
      title: t('Chats'),
      rows: [
        row(t('New Chat'), 'new-chat'),
        row(t('New Window'), 'new-window'),
        row(t('Search'), 'search'),
        { title: t('Send'), keys: sendKeys(mac) },
        { title: t('Stop'), keys: stopKeys(mac) },
        // Pressed again it ends the recording as Enter does, Dictate; ⌘Enter while it records sends it (issue 1173).
        row(t('Record'), 'record'),
        { title: t('Send voice message'), keys: [voiceSendKey(mac)] },
        // Predictive's list in the composer, by its place (Ctrl and a digit go to the sections).
        { title: t('Send a suggestion'), keys: [mac ? '⌥1–⌥9' : 'Alt+1–9'] },
        row(t('Show or Hide Sidebar'), 'toggle-sidebar'),
        // The workbench beside a chat with a folder, and its terminals, as an editor's keys.
        row(t('Show or Hide Workbench'), 'toggle-workbench'),
        row(t('Show or Hide Side Panel'), 'toggle-side-panel'),
        { title: t('Show or Hide Terminals'), keys: [mac ? '⌘`' : 'Ctrl+`'] },
        // The tabs over the chat column (issue 423): Ctrl on a Mac too, as its browsers take it.
        { title: t('Next Tab'), keys: [mac ? '⌃⇥' : 'Ctrl+Tab'] },
        { title: t('Previous Tab'), keys: [mac ? '⌃⇧⇥' : 'Ctrl+Shift+Tab'] },
        // From anywhere, with the keys Settings holds; each left out while it's off or another app has its keys.
        ...(quickAsk ? [{ title: t('Quick Ask'), keys: [quickAsk] }] : []),
        ...(liveCall ? [{ title: t('Start Live Call'), keys: [liveCall] }] : []),
        ...(liveCallHere ? [{ title: t('Call in This Chat'), keys: [liveCallHere] }] : []),
        ...(voiceControl ? [{ title: t('Voice Control'), keys: [voiceControl] }] : [])
      ]
    },
    {
      title: t('Go to'),
      rows: [...sections.slice(0, 7).map((section, i) => row(sectionTitle(section), `go-${i + 1}` as MenuAction)), row(t('Settings'), 'settings')]
    },
    {
      title: t('Chat text size'),
      rows: [
        row(t('Make Text Bigger'), 'text-bigger'),
        row(t('Make Text Smaller'), 'text-smaller'),
        row(t('Make Text Normal Size'), 'text-normal'),
        // Ctrl is the key on a Mac too (⌘+Scroll is a different gesture); a key's name
        // like Enter and Esc, so the glyph stays literal in every language.
        { title: t('Zoom the chat text with the wheel'), keys: ['Ctrl+Scroll'] }
      ]
    },
    { title: '', rows: [row(t('Command Palette'), 'palette'), row(t('Keyboard Shortcuts'), 'shortcuts')] }
  ]
}

const SCALE_KEY = 'conduit.chatTextScale'
/** The chat's text size steps, normal at 1. */
export const SCALES = [0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5, 1.7]

export function nextScale(current: number, by: -1 | 0 | 1): number {
  if (by === 0) return 1
  const i = SCALES.findIndex(s => s >= current - 0.001)
  const at = i < 0 ? SCALES.length - 1 : i
  return SCALES[Math.min(SCALES.length - 1, Math.max(0, at + by))]
}

export function readScale(): number {
  try {
    const value = Number(localStorage.getItem(SCALE_KEY))
    return SCALES.includes(value) ? value : 1
  } catch {
    return 1
  }
}

export function applyScale(scale: number): void {
  drawChatScale(scale)
  try {
    if (scale === 1) localStorage.removeItem(SCALE_KEY)
    else localStorage.setItem(SCALE_KEY, String(scale))
  } catch {
    // Normal size next time.
  }
}

/** The scale another window just saved, from its `storage` event; null for any other key. */
export function scaleFromStorage(event: Pick<StorageEvent, 'key' | 'newValue'>): number | null {
  if (event.key !== SCALE_KEY) return null
  const value = Number(event.newValue)
  return SCALES.includes(value) ? value : 1
}

/** A wheel event as `wheelSteps` reads it. */
export type WheelTurn = Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'timeStamp'>

/**
 * Ctrl with the scroll wheel changes the chat's text size, up for bigger, one step a notch. A pinch on a
 * trackpad arrives as Ctrl with many small turns, so turns add up to a notch's worth (100 px) before a
 * step, and a pause or a change of direction starts the count again. The reader answers null for a turn
 * that isn't a text-size one (the page scrolls), 0 for one that counts toward a step, and 1 or -1 for a step.
 */
export function wheelSteps(): (event: WheelTurn) => -1 | 0 | 1 | null {
  let sum = 0
  let last = 0
  return event => {
    // A sideways turn with Ctrl held still scrolls what's under the pointer. As in
    // boardScroll.ts, the larger axis decides: a mostly sideways swipe with a little
    // vertical drift must not add up to a text-size step.
    if (!event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return null
    // Lines and pages in pixels: a notch of three lines is a step, as a 100 px notch is.
    const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 100 : 1)
    if (event.timeStamp - last > 400 || Math.sign(delta) !== Math.sign(sum)) sum = 0
    last = event.timeStamp
    sum += delta
    if (Math.abs(sum) < 100) return 0
    const by = sum < 0 ? 1 : -1
    sum = 0
    return by
  }
}

/** The text-size step a shortcut asks for, or null when the action is another one. */
export function scaleStep(action: MenuAction | null): -1 | 0 | 1 | null {
  return action === 'text-bigger' ? 1 : action === 'text-smaller' ? -1 : action === 'text-normal' ? 0 : null
}
