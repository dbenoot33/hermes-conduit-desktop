/**
 * The app's own settings, in the data folder beside connection.json. For
 * now that's the language ("system" follows the computer's, or one of
 * Conduit's languages), the theme ("system", dark or light) and the lock.
 */
import { app, nativeTheme } from 'electron'
import { readFileSync } from 'node:fs'
import { writeFileAtomic } from './atomicWrite'
import { join } from 'node:path'
import { LANGUAGES, pickLanguage, setLanguage, type Language } from '../shared/i18n'
import { storedGraphicsChoice, type GraphicsChoice } from '../shared/graphics'
import { storedInterfaceSize } from '../shared/interfaceSize'
import type { EncoderPreference } from '../shared/studio'
import type { AppIconChoice, HotkeyName, LanguageChoice, LinksOpenIn, PcControlSettings, ThemeChoice, ThisComputerSettings } from '../shared/ipc'
import { storedHotkey } from '../shared/accelerator'

const path = () => join(app.getPath('userData'), 'settings.json')

interface StoredSettings {
  language?: unknown
  theme?: unknown
  lock?: unknown
  askHost?: unknown
  appIcon?: unknown
  quickAsk?: unknown
  liveCall?: unknown
  liveCallHere?: unknown
  voiceControl?: unknown
  hideDock?: unknown
  menuBarIcon?: unknown
  graphics?: unknown
  interfaceSize?: unknown
  pcControl?: unknown
  thisComputer?: unknown
  linksOpenIn?: unknown
  reopenChats?: unknown
  studio?: unknown
  studioEncoder?: unknown
  workbench?: unknown
}

function read(): StoredSettings {
  try {
    return JSON.parse(readFileSync(path(), 'utf8')) as StoredSettings
  } catch {
    return {}
  }
}

export function languageChoice(): LanguageChoice {
  const stored = read().language
  return typeof stored === 'string' && (LANGUAGES as readonly string[]).includes(stored) ? (stored as Language) : 'system'
}

/** The language Conduit speaks: the chosen one, else the computer's. */
export function resolvedLanguage(choice = languageChoice()): Language {
  return choice === 'system' ? pickLanguage(app.getPreferredSystemLanguages()[0] ?? app.getLocale()) : choice
}

/** Saves the choice and switches the main process (tray, menus, errors) to it. */
export function chooseLanguage(choice: LanguageChoice): Language {
  const valid: LanguageChoice = choice === 'system' || (LANGUAGES as readonly string[]).includes(choice) ? choice : 'system'
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), language: valid }, null, 2))
  } catch {
    // Not saved: it still applies until Conduit quits.
  }
  const language = resolvedLanguage(valid)
  setLanguage(language)
  return language
}

const THEMES: readonly ThemeChoice[] = ['system', 'dark', 'light']

/** Settings > Appearance > App icon, as on the phone: Conduit Mark (the default), dark or light. */
export function appIconChoice(): AppIconChoice {
  const stored = read().appIcon
  return stored === 'light' || stored === 'dark' ? stored : 'mark'
}

export function chooseAppIcon(choice: AppIconChoice): AppIconChoice {
  const valid: AppIconChoice = choice === 'light' || choice === 'dark' ? choice : 'mark'
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), appIcon: valid }, null, 2))
  } catch {
    // Not saved: it still applies until Conduit quits.
  }
  return valid
}

export function themeChoice(): ThemeChoice {
  const stored = read().theme
  return THEMES.includes(stored as ThemeChoice) ? (stored as ThemeChoice) : 'system'
}

/** Saves the choice and gives it to Chromium, so the window's `prefers-color-scheme` and Electron's own UI follow it. */
export function chooseTheme(choice: ThemeChoice = themeChoice(), save = true): ThemeChoice {
  const valid: ThemeChoice = THEMES.includes(choice) ? choice : 'system'
  if (save) {
    try {
      writeFileAtomic(path(), JSON.stringify({ ...read(), theme: valid }, null, 2))
    } catch {
      // Not saved: it still applies until Conduit quits.
    }
  }
  nativeTheme.themeSource = valid
  return valid
}

/** Whether Conduit asks for Touch ID or Windows Hello before it opens the saved hosts. */
export const lockOnLaunch = (): boolean => read().lock === true

export function chooseLock(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), lock: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** Ask Which Dashboard at Launch: with two or more hosts saved, a launch lists them instead of opening the last one. */
export const askHostAtLaunch = (): boolean => read().askHost === true

export function chooseAskHost(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), askHost: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** CollaborativeIA Studio (Eric 2026-12-10): a mode, on unless turned off; off, none of its services start. */
export const studioOn = (): boolean => read().studio !== false

/** Studio's video encoder choice (Settings › CollaborativeIA Studio): Auto (GPU when it can encode), GPU (NVENC) or CPU. */
export function studioEncoderChoice(): EncoderPreference {
  const stored = read().studioEncoder
  return stored === 'gpu' || stored === 'cpu' ? stored : 'auto'
}

export function chooseStudioEncoder(choice: EncoderPreference): EncoderPreference {
  const valid: EncoderPreference = choice === 'gpu' || choice === 'cpu' ? choice : 'auto'
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), studioEncoder: valid }, null, 2))
  } catch {
    // Not saved: it still applies until Conduit quits.
  }
  return valid
}

/** The coding Workbench and the rail's Code (Eric 2026-12-15): on unless turned off, like Studio. */
export const workbenchOn = (): boolean => read().workbench !== false

export function chooseWorkbench(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), workbench: on }, null, 2))
    return true
  } catch {
    return false
  }
}

export function chooseStudio(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), studio: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** Reopen Chat Windows (issue 931, Eric 2026-11-30): on unless turned off, a launch reopens the chat windows open at the last quit. */
export const reopenChatWindowsOn = (): boolean => read().reopenChats !== false

export function chooseReopenChatWindows(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), reopenChats: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** The Mac's Hide from the Dock (desktop#586): with every window closed, Conduit stays in the menu bar alone. */
/**
 * Where a web link clicked in a chat opens: the computer's browser (as it
 * always has, the default) or Conduit's own beside the chat. A link's
 * right-click offers both whichever this is.
 */
export const linksOpenIn = (): LinksOpenIn => (read().linksOpenIn === 'conduit' ? 'conduit' : 'computer')

export function chooseLinksOpenIn(where: LinksOpenIn): LinksOpenIn {
  const valid: LinksOpenIn = where === 'conduit' ? 'conduit' : 'computer'
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), linksOpenIn: valid }, null, 2))
  } catch {
    // Not saved: asked again next time.
  }
  return valid
}

export const hideDockWhenClosed = (): boolean => read().hideDock === true

export function chooseHideDock(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), hideDock: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** The Mac's icon in the menu bar (desktop issue 2135): shown unless the user turned it off. */
export const showsMenuBarIcon = (): boolean => read().menuBarIcon !== false

export function chooseMenuBarIcon(on: boolean): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), menuBarIcon: on }, null, 2))
    return true
  } catch {
    return false
  }
}

/** Settings › Graphics (desktop#816): acceleration on, turned off by the user, or by Conduit after the GPU process kept stopping. */
export const graphicsChoice = (): GraphicsChoice => storedGraphicsChoice(read().graphics)

export function chooseGraphics(choice: GraphicsChoice): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), graphics: choice }, null, 2))
    return true
  } catch {
    return false
  }
}

/** Settings › Appearance › Interface size (desktop issue 2664): 1 until one is picked. */
export const interfaceSizeChoice = (): number => storedInterfaceSize(read().interfaceSize)

export function chooseInterfaceSize(size: number): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), interfaceSize: size }, null, 2))
    return true
  } catch {
    return false
  }
}

/** A global shortcut: the keys picked in Settings, null when it's turned off, its default for this system until either (storedHotkey). */
export function hotkeyAccelerator(which: HotkeyName): string | null {
  const settings = read()
  const stored = { quickAsk: settings.quickAsk, liveCall: settings.liveCall, liveCallHere: settings.liveCallHere, voiceControl: settings.voiceControl }
  return storedHotkey(which, stored, process.platform)
}

export function chooseHotkeyAccelerator(which: HotkeyName, accelerator: string | null): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), [which]: accelerator ?? false }, null, 2))
    return true
  } catch {
    return false
  }
}

/**
 * Control from Hermes (main/pcControl.ts): off until turned on, the name the
 * bots see, the bots allowed (profile ids), and this computer's id, made once.
 */
export function pcControlSettings(): PcControlSettings & { id: string } {
  const stored = (read().pcControl ?? {}) as Record<string, unknown>
  const id = typeof stored.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(stored.id) ? stored.id : ''
  return {
    on: stored.on === true,
    name: typeof stored.name === 'string' ? stored.name.slice(0, 64) : '',
    bots: Array.isArray(stored.bots) ? stored.bots.filter((b): b is string => typeof b === 'string').slice(0, 64) : [],
    id
  }
}

/**
 * Run on this computer (main/thisComputer.ts): off until turned on, the bots
 * allowed (each a dashboard's address and a profile, shared/pcControl.ts
 * pcAllowKey), and this install's device id, made once.
 */
export function thisComputerSettings(): ThisComputerSettings & { id: string } {
  const stored = (read().thisComputer ?? {}) as Record<string, unknown>
  return {
    on: stored.on === true,
    bots: Array.isArray(stored.bots) ? stored.bots.filter((b): b is string => typeof b === 'string' && b.includes('\n')).slice(0, 64) : [],
    id: typeof stored.id === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(stored.id) ? stored.id : ''
  }
}

export function chooseThisComputer(change: Partial<ThisComputerSettings> & { id?: string }): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), thisComputer: { ...thisComputerSettings(), ...change } }, null, 2))
    return true
  } catch {
    return false
  }
}

export function choosePcControl(change: Partial<PcControlSettings> & { id?: string }): boolean {
  try {
    writeFileAtomic(path(), JSON.stringify({ ...read(), pcControl: { ...pcControlSettings(), ...change } }, null, 2))
    return true
  } catch {
    return false
  }
}
