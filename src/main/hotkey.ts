/**
 * A global shortcut the user picks in Settings: Quick Ask's keys, the keys
 * that start a Live call in a window of its own, and Call in This Chat's. It
 * holds the keys while the system lets it, keeps the ones before when new
 * keys are refused, and lets go of them while Settings listens for a pick.
 */
import { globalShortcut } from 'electron'

/** A key press as Electron's before-input-event reports it: the fallback while a window has focus. */
export interface KeyPress {
  type: string
  key: string
  code: string
  control: boolean
  alt: boolean
  shift: boolean
  meta: boolean
  isAutoRepeat: boolean
  isComposing?: boolean
}

/** The keys of Settings' accelerators that aren't a letter, a digit or a function key, as KeyboardEvent.code spells them. */
const KEY_CODES: Record<string, string> = {
  Space: 'Space',
  Tab: 'Tab',
  Return: 'Enter',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  '\\': 'Backslash',
  ';': 'Semicolon',
  "'": 'Quote',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '`': 'Backquote'
}

/**
 * Whether a focused window's key press is the shortcut's keys. Wayland's
 * compositors don't deliver global grabs here (COSMIC's portal has no
 * GlobalShortcuts), so the window that has the keyboard answers the same
 * keys itself; a global registration that does work fires through the same
 * debounce, so one press never runs the action twice.
 */
export function inputMatchesAccelerator(input: KeyPress, accelerator: string): boolean {
  if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return false
  const parts = accelerator.split('+')
  const key = parts.pop()
  if (!key) return false
  const expected = { control: false, alt: false, shift: false, meta: false }
  for (const part of parts) {
    if (part === 'Ctrl') expected.control = true
    else if (part === 'Alt') expected.alt = true
    else if (part === 'Shift') expected.shift = true
    else if (part === 'Cmd' || part === 'Super') expected.meta = true
    else return false
  }
  if (input.control !== expected.control || input.alt !== expected.alt || input.shift !== expected.shift || input.meta !== expected.meta) return false
  if (/^[A-Z]$/i.test(key)) return input.code === `Key${key.toUpperCase()}` || input.key.toLowerCase() === key.toLowerCase()
  if (/^\d$/.test(key)) return input.code === `Digit${key}` || input.key === key
  if (/^F\d{1,2}$/.test(key)) return input.code === key || input.key === key
  const code = KEY_CODES[key]
  return code ? input.code === code : input.key === key
}

/** The longest wait before a held key starts repeating (Windows' slowest setting is a second), and a gap repeats never leave. */
const REPEAT_STARTS_MS = 1100
const REPEAT_GAP_MS = 130

/**
 * Tells one press held down from a second press. Windows and X11 report a held shortcut again and again and never say
 * it was let go, so a report soon after another waits a moment: more behind it means the key is being held.
 */
export class PressesOnly {
  private last = -Infinity
  private held = false
  private pending: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly action: () => void, private readonly now: () => number = () => performance.now()) {}

  report(): void {
    const at = this.now()
    const gap = at - this.last
    this.last = at
    if (this.pending) {
      clearTimeout(this.pending)
      this.pending = undefined
      this.held = true
      return
    }
    if (this.held && gap <= REPEAT_GAP_MS) return
    this.held = false
    if (gap > REPEAT_STARTS_MS) return this.action()
    this.pending = setTimeout(() => {
      this.pending = undefined
      this.action()
    }, REPEAT_GAP_MS)
  }
}

export class GlobalHotkey {
  /** The keys picked, null when the shortcut is off. */
  accelerator: string | null = null
  /** Whether the system let Conduit have them: another app may hold them. */
  registered = false
  /** The last press that ran the action, so the global and focused-window paths never run it twice for one press. */
  private firedAt = 0

  /** `onlyPresses`: for keys that start and stop something, where a held key's repeats mustn't count (Windows, X11). */
  constructor(private readonly action: () => void, onlyPresses = false) {
    this.presses = onlyPresses ? new PressesOnly(() => this.fire()) : null
  }
  private readonly presses: PressesOnly | null

  /** The action, once for a press even when both the system and the window report it. */
  private fire(): void {
    const now = Date.now()
    if (now - this.firedAt < 250) return
    this.firedAt = now
    this.action()
  }

  /** The window that has the keyboard pressed the shortcut's keys: Wayland's compositors don't pass on the global grab. */
  handleLocal(input: KeyPress): boolean {
    if (!this.accelerator || !inputMatchesAccelerator(input, this.accelerator)) return false
    this.fire()
    return true
  }

  register(accelerator: string | null): boolean {
    this.unregister()
    this.accelerator = accelerator
    if (!accelerator) return true
    try {
      this.registered = globalShortcut.register(accelerator, () => (this.presses ? this.presses.report() : this.fire()))
    } catch {
      this.registered = false
    }
    return this.registered
  }

  /** Other keys from Settings: when the system refuses them, the ones before stay. */
  change(accelerator: string | null): boolean {
    const before = this.accelerator
    if (accelerator === before && (this.registered || !accelerator)) return true
    if (this.register(accelerator)) return true
    this.register(before)
    return false
  }

  /** While Settings listens for new keys, the ones held now are let go, so pressing them picks them instead. */
  suspend(): void {
    this.unregister()
  }

  resume(): void {
    if (!this.registered) this.register(this.accelerator)
  }

  unregister(): void {
    if (this.registered && this.accelerator) globalShortcut.unregister(this.accelerator)
    this.registered = false
  }

  /** The keys shown beside a menu item: only those the system let Conduit have. */
  get held(): string | null {
    return this.registered ? this.accelerator : null
  }
}
