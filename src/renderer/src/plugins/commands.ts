/**
 * The commands Hermes Desktop plugins bring: `palette` rows (Hermes' ⌘K list)
 * and `keybinds` (its shortcut settings). Conduit's place for both is the
 * Keyboard Shortcuts sheet (⌘/) and the command palette (⌘K): each is a row
 * there that a click runs, and a keybind's default key works while Conduit
 * and no earlier plugin already use it.
 *
 * No React here, so the tests read it directly.
 */
import { isLive, type Contribution } from './contributions'

export const PALETTE_AREA = 'palette'
export const KEYBINDS_AREA = 'keybinds'

export interface Combo {
  /** ⌘ on a Mac, Ctrl elsewhere. */
  mod: boolean
  /** Ctrl by name: on a Mac a key of its own, elsewhere the same key as `mod`. */
  ctrl: boolean
  alt: boolean
  shift: boolean
  /** `KeyboardEvent.key`, lower case. */
  key: string
}

const NAMED_KEYS: Record<string, string> = {
  enter: 'enter',
  return: 'enter',
  esc: 'escape',
  escape: 'escape',
  space: ' ',
  tab: 'tab',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  backspace: 'backspace',
  delete: 'delete',
  plus: '+',
  minus: '-'
}

/** Hermes' combo text (`mod+shift+r`, `ctrl+alt+k`) as a combo, or null when it has no key or names one twice. */
export function parseCombo(text: unknown): Combo | null {
  if (typeof text !== 'string') return null
  const combo: Combo = { mod: false, ctrl: false, alt: false, shift: false, key: '' }
  // A lone "+" is the plus key: "mod++" and "mod+plus" are the same.
  const tokens = text.trim().toLowerCase().replace(/\+\+$/, '+plus').split('+')
  for (const raw of tokens) {
    const token = raw.trim()
    if (!token) return null
    if (token === 'mod' || token === 'cmd' || token === 'command' || token === 'meta' || token === 'super') combo.mod = true
    else if (token === 'ctrl' || token === 'control') combo.ctrl = true
    else if (token === 'alt' || token === 'option' || token === 'opt') combo.alt = true
    else if (token === 'shift') combo.shift = true
    else if (combo.key) return null
    else combo.key = NAMED_KEYS[token] ?? token
  }
  if (!combo.key) return null
  if (combo.key.length > 1 && !/^(f\d{1,2}|enter|escape|tab|arrow(up|down|left|right)|backspace|delete)$/.test(combo.key)) return null
  return combo
}

/** Whether the combo holds the command key, as Conduit's own shortcuts do: off a Mac, Ctrl is that key. */
const commanded = (combo: Combo, mac: boolean) => combo.mod || (!mac && combo.ctrl)

/**
 * The character Shift types for a key of the number or punctuation row (a US
 * layout), as `KeyboardEvent.key` reports it: Ctrl+Shift+8 arrives as `*`.
 * `inputMatchesAccelerator` (main/hotkey.ts) reads those keys by their place,
 * so a stored shortcut always holds the base key and a plugin may spell
 * either one.
 */
const SHIFTED_SYMBOLS: Record<string, string> = {
  '1': '!',
  '2': '@',
  '3': '#',
  '4': '$',
  '5': '%',
  '6': '^',
  '7': '&',
  '8': '*',
  '9': '(',
  '0': ')',
  '-': '_',
  '=': '+',
  '[': '{',
  ']': '}',
  '\\': '|',
  ';': ':',
  "'": '"',
  ',': '<',
  '.': '>',
  '/': '?',
  '`': '~'
}
const BASE_OF_SHIFTED = new Map(Object.entries(SHIFTED_SYMBOLS).map(([base, symbol]) => [symbol, base]))

/**
 * The name a combo is taken under, the same for two combos one key press
 * would both answer: `ctrl+shift+r`, and `mod+shift+*` by the name of the key
 * Shift types it (`mod+shift+8`). Null for one Conduit won't bind: a key
 * with no Ctrl, ⌘ or Alt would be typed text.
 */
export function comboName(combo: Combo, mac: boolean): string | null {
  const command = commanded(combo, mac)
  const control = mac && combo.ctrl
  if (!command && !control && !combo.alt) return null
  // One press, one name: a plugin's `mod+shift+*` is the user's `mod+shift+8`.
  const key = combo.shift ? (BASE_OF_SHIFTED.get(combo.key) ?? combo.key) : combo.key
  return [command ? 'mod' : '', control ? 'ctrl' : '', combo.alt ? 'alt' : '', combo.shift ? 'shift' : '', key].filter(Boolean).join('+')
}

/** "⌘⇧R" on a Mac, "Ctrl+Shift+R" elsewhere. */
export function comboLabel(combo: Combo, mac: boolean): string {
  const key = combo.key === ' ' ? 'Space' : combo.key.length === 1 ? combo.key.toUpperCase() : combo.key.replace(/^arrow/, '').replace(/^./, c => c.toUpperCase())
  if (mac) return `${combo.ctrl ? '⌃' : ''}${combo.alt ? '⌥' : ''}${combo.shift ? '⇧' : ''}${combo.mod ? '⌘' : ''}${key}`
  return [commanded(combo, false) ? 'Ctrl' : '', combo.alt ? 'Alt' : '', combo.shift ? 'Shift' : '', key].filter(Boolean).join('+')
}

/** A Settings shortcut's key as the combo key `comboName` writes it. */
const ACCELERATOR_KEYS: Record<string, string> = {
  Space: ' ',
  Tab: 'tab',
  Return: 'enter',
  Enter: 'enter',
  Backspace: 'backspace',
  Delete: 'delete',
  Up: 'arrowup',
  Down: 'arrowdown',
  Left: 'arrowleft',
  Right: 'arrowright'
}

/** The punctuation keys an accelerator may name, as `KeyboardEvent.key` spells them. */
const PUNCTUATION = new Set(['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`'])

/**
 * The name a Settings shortcut (`Ctrl+Alt+Space`, `Cmd+Shift+8`) is taken
 * under, as `comboName` names a plugin's combo, so one press can't belong to
 * a global hotkey and a plugin's shortcut at once. Null for one Conduit
 * can't name as a combo: the Windows key off a Mac (no plugin combo has it),
 * or a key the catalog doesn't bind.
 */
export function acceleratorComboName(accelerator: unknown, mac: boolean): string | null {
  if (typeof accelerator !== 'string') return null
  const parts = accelerator.split('+')
  const raw = parts.pop()
  if (!raw) return null
  const combo: Combo = { mod: false, ctrl: false, alt: false, shift: false, key: '' }
  for (const part of parts) {
    if (part === 'Ctrl' || part === 'Control') {
      if (mac) combo.ctrl = true
      else combo.mod = true
    } else if (part === 'Alt' || part === 'Option') combo.alt = true
    else if (part === 'Shift') combo.shift = true
    else if (part === 'Cmd' || part === 'Command') combo.mod = true
    else if (part === 'Super' && mac) combo.mod = true
    else return null
  }
  const named = ACCELERATOR_KEYS[raw]
  const single = /^[A-Za-z0-9]$/.test(raw) || /^F\d{1,2}$/i.test(raw) || PUNCTUATION.has(raw)
  combo.key = named ?? (single ? raw.toLowerCase() : '')
  if (!combo.key) return null
  return comboName(combo, mac)
}

export type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string }

/**
 * The key a default names, by `KeyboardEvent.code`, for the keys Shift (or
 * Option on a Mac) turns into another character: Shift+8 types `*`, Shift+;
 * types `:`. Letters are left to `event.key`, which is already the typed one.
 */
const BASE_KEYS: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Space: ' '
}
for (const digit of '0123456789') BASE_KEYS[`Digit${digit}`] = digit

export function comboMatches(event: KeyPress, combo: Combo, mac: boolean): boolean {
  const command = commanded(combo, mac)
  const wantsCtrl = mac ? combo.ctrl : command
  const wantsMeta = mac ? combo.mod : false
  if (event.ctrlKey !== wantsCtrl || event.metaKey !== wantsMeta || event.altKey !== combo.alt || event.shiftKey !== combo.shift) return false
  if (event.key.toLowerCase() === combo.key) return true
  // A shifted default names the key, not the character the press reports: Ctrl+Shift+8 arrives as `*`.
  return typeof event.code === 'string' && BASE_KEYS[event.code] === combo.key
}

export interface PluginCommand {
  /** `<plugin id>:<the command's own id>`: stable for a list key. */
  key: string
  pluginId: string
  label: string
  /** The heading a keybind asks for, as Hermes' shortcut settings group them. */
  category?: string
  keywords: string[]
  run: () => void
  /** The key that runs it here, when one of its defaults is free. */
  combo?: Combo
  /** A default key it asked for that Conduit or an earlier plugin already uses. */
  taken?: Combo
}

interface PaletteData {
  id?: unknown
  label?: unknown
  action?: unknown
  keywords?: unknown
  run?: unknown
}
interface KeybindData {
  id?: unknown
  label?: unknown
  category?: unknown
  defaults?: unknown
  run?: unknown
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

/**
 * Every command the loaded plugins bring, in the order they registered.
 * `taken`: the names (`comboName`) Conduit's own shortcuts answer. A keybind
 * gets the first of its defaults nobody holds; a palette row that names a
 * keybind (`action`) is that keybind's row, under the palette's label.
 */
export function pluginCommands(contributions: readonly Contribution[], taken: ReadonlySet<string>, mac: boolean): PluginCommand[] {
  const held = new Set(taken)
  const binds = new Map<string, { combo?: Combo; taken?: Combo; row: PluginCommand }>()
  for (const each of contributions) {
    if (each.area !== KEYBINDS_AREA || !isLive(each)) continue
    const data = (each.data ?? {}) as KeybindData
    const id = text(data.id)
    const label = text(data.label)
    if (!id || !label || typeof data.run !== 'function') continue
    const row: PluginCommand = { key: `${each.pluginId}:${id}`, pluginId: each.pluginId, label, keywords: [], run: data.run as () => void }
    const category = text(data.category)
    if (category) row.category = category
    for (const wanted of Array.isArray(data.defaults) ? data.defaults : []) {
      const combo = parseCombo(wanted)
      const name = combo && comboName(combo, mac)
      if (!combo || !name) continue
      if (held.has(name)) {
        row.taken ??= combo
        continue
      }
      held.add(name)
      row.combo = combo
      delete row.taken
      break
    }
    binds.set(`${each.pluginId}:${id}`, { row })
  }
  const rows: PluginCommand[] = []
  const shown = new Set<string>()
  for (const each of contributions) {
    if (each.area !== PALETTE_AREA || !isLive(each)) continue
    const data = (each.data ?? {}) as PaletteData
    const id = text(data.id)
    const label = text(data.label)
    if (!id || !label || typeof data.run !== 'function') continue
    const action = text(data.action)
    const bind = action ? binds.get(`${each.pluginId}:${action}`) : undefined
    if (bind) shown.add(`${each.pluginId}:${action}`)
    rows.push({
      key: `${each.pluginId}:${id}`,
      pluginId: each.pluginId,
      label,
      keywords: Array.isArray(data.keywords) ? data.keywords.filter((word): word is string => typeof word === 'string') : [],
      run: data.run as () => void,
      ...(bind?.row.category ? { category: bind.row.category } : {}),
      ...(bind?.row.combo ? { combo: bind.row.combo } : {}),
      ...(bind?.row.taken ? { taken: bind.row.taken } : {})
    })
  }
  for (const [key, { row }] of binds) if (!shown.has(key)) rows.push(row)
  return rows
}

/** The command a key press runs, if any. A keybind runs its own handler even when a palette row shows its key. */
export function commandFor(event: KeyPress, contributions: readonly Contribution[], taken: ReadonlySet<string>, mac: boolean): (() => void) | null {
  const held = new Set(taken)
  for (const each of contributions) {
    if (each.area !== KEYBINDS_AREA || !isLive(each)) continue
    const data = (each.data ?? {}) as KeybindData
    if (!text(data.id) || !text(data.label) || typeof data.run !== 'function') continue
    for (const wanted of Array.isArray(data.defaults) ? data.defaults : []) {
      const combo = parseCombo(wanted)
      const name = combo && comboName(combo, mac)
      if (!combo || !name || held.has(name)) continue
      held.add(name)
      if (comboMatches(event, combo, mac)) return data.run as () => void
      break
    }
  }
  return null
}
