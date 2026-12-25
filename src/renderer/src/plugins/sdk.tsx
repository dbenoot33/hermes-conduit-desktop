/**
 * Conduit's `@hermes/plugin-sdk`: what a Hermes Desktop plugin imports, drawn
 * in Conduit's look and wired to Conduit's connection. The names and shapes
 * are Hermes Desktop's (apps/desktop/src/sdk/index.ts, MIT); a name Hermes has
 * and this file doesn't is stood in by the loader (`stubFor`), so the plugin
 * still loads and its row says what it misses.
 *
 * State is nanostores and data is React Query, as in Hermes Desktop: plugins
 * call both libraries' own methods, so stand-ins wouldn't do.
 */
import { QueryClient, useMutation as useMutationWith, useQuery as useQueryWith, type QueryKey, type UseMutationOptions, type UseQueryOptions } from '@tanstack/react-query'
import { atom, computed, type ReadableAtom } from 'nanostores'
import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import '@vscode/codicons/dist/codicon.css'
import { t } from '@shared/i18n'
import type { MenuAction, ThemeChoice } from '@shared/ipc'
import { gateway } from '../gateway'
import { ACCENT_CHANGED, applyAccent, isHex, readAccent } from '../state/appearance'
import { KEYBINDS_AREA, PALETTE_AREA } from './commands'
import { $contributions, ROUTES_AREA, SIDEBAR_NAV_AREA, type Contribution } from './contributions'
import { paneVisibility } from './panes'
import { composerFor, composerHost } from './composerBus'
import { COMPOSER_ATTACHMENTS_AREA, COMPOSER_MIDDLEWARE_AREA, COMPOSER_SLOTS, composerArea } from './composerPieces'
import { SETTINGS_PLUGINS_AREA, pluginSettingsHref } from './settingsPages'
import { TRANSCRIPT_DIRECTIVE_AREA } from './directives'
import { $pluginTheme, $themeChoice, chooseThemeMode, choosePluginTheme, clearThemePreview, isDarkColor, listedThemes, previewOwnLook, previewPluginTheme, THEMES_AREA, type PluginTheme } from './themes'

// --- areas ---------------------------------------------------------------------

export const PANES_AREA = 'panes'
export { ROUTES_AREA, SIDEBAR_NAV_AREA }
export const SIDEBAR_NAV_PREFS_AREA = 'sidebarNav.prefs'
export const STATUSBAR_AREAS = { left: 'statusBar.left', right: 'statusBar.right' } as const
export const TITLEBAR_AREAS = { center: 'titleBar.center', left: 'titleBar.left', right: 'titleBar.right' } as const
export const WORKSPACE_PAGE_HEADER_AREA = 'workspace.pageHeader'
export { PALETTE_AREA, KEYBINDS_AREA, THEMES_AREA, TRANSCRIPT_DIRECTIVE_AREA }
export const TOOL_MEDIA_RENDERER_AREA = 'transcript.toolMedia'
export { SETTINGS_PLUGINS_AREA, pluginSettingsHref }
export const MODEL_MENU_ROW_AREA = 'modelMenu.row'
export const APPEARANCE_AREAS = { extra: 'appearance.extra' } as const
/** Hermes Desktop's composer areas. Conduit draws the five spots, runs `middleware` and lists `attachments`; the rest are kept and not shown yet. */
export const COMPOSER_AREAS = {
  top: 'composer.top',
  bottom: 'composer.bottom',
  underside: 'composer.underside',
  leading: 'composer.leading',
  actions: 'composer.actions',
  middleware: COMPOSER_MIDDLEWARE_AREA,
  attachments: COMPOSER_ATTACHMENTS_AREA,
  microActions: 'composer.microActions',
  atCompletions: 'composer.atCompletions',
  modelPill: 'composer.modelPill',
  contextMenu: 'composer.contextMenu'
} as const
export const SESSION_ROW_AREAS = { leading: 'sessionRow.leading', trailing: 'sessionRow.trailing' } as const
export const KANBAN_CARD_AREAS = { badges: 'kanban.card.badges' } as const

/** The areas Conduit draws today; a contribution to any other is kept and listed as not shown yet. */
export const DRAWN_AREAS: ReadonlySet<string> = new Set([ROUTES_AREA, SIDEBAR_NAV_AREA, THEMES_AREA, PALETTE_AREA, KEYBINDS_AREA, SETTINGS_PLUGINS_AREA, APPEARANCE_AREAS.extra, ...Object.values(STATUSBAR_AREAS), ...Object.values(TITLEBAR_AREAS), PANES_AREA, ...COMPOSER_SLOTS.map(composerArea), COMPOSER_MIDDLEWARE_AREA, COMPOSER_ATTACHMENTS_AREA, ...Object.values(SESSION_ROW_AREAS), TOOL_MEDIA_RENDERER_AREA, TRANSCRIPT_DIRECTIVE_AREA])

// --- state -----------------------------------------------------------------------

export { atom, computed }

export function useValue<T>(store: ReadableAtom<T>): T {
  return useSyncExternalStore(
    change => store.listen(change),
    () => store.get(),
    () => store.get()
  )
}

export const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } })

/** Hermes Desktop mounts one client at its root; here every hook is handed it, so a plugin needs no provider. */
export function useQuery<TData = unknown, TError = Error>(options: UseQueryOptions<TData, TError, TData, QueryKey>) {
  return useQueryWith(options, queryClient)
}

export function useMutation<TData = unknown, TError = Error, TVariables = void, TContext = unknown>(
  options: UseMutationOptions<TData, TError, TVariables, TContext>
) {
  return useMutationWith(options, queryClient)
}

export function useQueryClient(): QueryClient {
  return queryClient
}

// --- the host ----------------------------------------------------------------------

export interface HostNotice {
  id: number
  kind: 'info' | 'success' | 'warning' | 'error'
  message: string
}

/** What `host.notify` said, newest last, for the page that shows a plugin to draw. */
export const $notices = atom<HostNotice[]>([])
let noticeId = 0

function notify(input: { kind?: string; message?: string; title?: string } | string): void {
  const message = typeof input === 'string' ? input : (input.message ?? input.title ?? '')
  if (!message) return
  const kind = typeof input === 'string' ? 'info' : ((['info', 'success', 'warning', 'error'] as const).find(k => k === input.kind) ?? 'info')
  const id = ++noticeId
  $notices.set([...$notices.get().slice(-3), { id, kind, message }])
  setTimeout(() => $notices.set($notices.get().filter(notice => notice.id !== id)), 6000)
}

type GatewayListener = (event: { type: string; session_id?: string; payload?: unknown }) => void
const listeners = new Map<string, Set<GatewayListener>>()
let listening: (() => void) | null = null

function onEvent(type: string, listener: GatewayListener): () => void {
  if (!listening) {
    listening = window.conduit.onEvent(event => {
      for (const key of [event.type, '*']) {
        for (const each of listeners.get(key) ?? []) {
          try {
            each(event)
          } catch (error) {
            console.error('[plugin] a gateway event listener threw', error)
          }
        }
      }
    })
  }
  const set = listeners.get(type) ?? new Set()
  listeners.set(type, set)
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) listeners.delete(type)
    // Nothing is listening any more: the window's own subscription goes with the last plugin's.
    if (!listeners.size) {
      listening?.()
      listening = null
    }
  }
}

/** Where `host.navigate` goes: the window sets it (App), so the kit knows nothing of its sections. */
let goTo: (path: string) => void = () => {}
export function setNavigator(go: (path: string) => void): void {
  goTo = go
}

const narrow = () => (typeof window === 'undefined' ? false : window.innerWidth < 640)
const $viewport = atom({ narrow: narrow() })
if (typeof window !== 'undefined') window.addEventListener('resize', () => $viewport.get().narrow !== narrow() && $viewport.set({ narrow: narrow() }))

/** The live state a plugin reads. The window writes these (`hostState`); a plugin sees them read-only by convention, as in Hermes. */
export const hostState = {
  activeSessionId: atom<string | null>(null),
  focusedSessionId: atom<string | null>(null),
  focusedStoredSessionId: atom<string | null>(null),
  focusedSessionProfile: atom<string | null>(null),
  focusedSessionOwner: atom<{ connectionId: string; profile: string } | null>(null),
  focusedUsage: atom<unknown>(null),
  busy: atom(false),
  awaitingResponse: atom(false),
  busyBySession: atom<Record<string, boolean>>({}),
  cwd: atom<string | null>(null),
  /** The gateway socket: 'open' while connected. */
  gateway: atom<string>('closed'),
  model: atom<string | null>(null),
  profile: atom<string>('default'),
  /** The dashboard on screen, by its address: what Hermes Desktop calls a connection. */
  connectionId: atom<string>(''),
  viewport: $viewport
}

export const host = {
  state: hostState,
  notify,
  notifyError: (error: unknown, message?: string) =>
    notify({ kind: 'error', message: message ?? (error instanceof Error ? error.message : String(error)) }),
  navigate: (path: string) => goTo(path),
  onEvent,
  request: <T = unknown,>(method: string, params?: Record<string, unknown>) => gateway.rpc<T>(method, params),
  status: () => ({ gateway: hostState.gateway.get() }),
  /** True while that pane is the side panel's shown tab (plugins/panes.ts). */
  paneVisibility,
  /** A chat's draft by its address, from the composer that shows it (plugins/composerBus.ts). */
  composer: composerHost
}

export function haptic(): void {}

// --- app actions ---------------------------------------------------------------------

/** Hermes Desktop's app actions a plugin may run (`ctx.runAction`), and Conduit's own action for each one it has. */
const APP_ACTIONS: Record<string, { action: MenuAction | null; label: () => string }> = {
  'view.showBrowser': { action: null, label: () => '' },
  'view.showFiles': { action: null, label: () => '' },
  'view.toggleSidebar': { action: 'toggle-sidebar', label: () => t('Show or Hide Sidebar') },
  'view.toggleRightSidebar': { action: 'toggle-workbench', label: () => t('Show or Hide Workbench') },
  'view.toggleReview': { action: null, label: () => '' },
  'view.toggleStatusbar': { action: null, label: () => '' },
  'view.findInPage': { action: null, label: () => '' },
  'composer.focus': { action: null, label: () => t('Focus the Message Box') },
  'session.new': { action: 'new-chat', label: () => t('New Chat') },
  'session.focusSearch': { action: 'search', label: () => t('Search') },
  'conversation.scrollPageUp': { action: null, label: () => '' },
  'conversation.scrollPageDown': { action: null, label: () => '' },
  'nav.commandPalette': { action: 'shortcuts', label: () => t('Keyboard Shortcuts') },
  'nav.settings': { action: 'settings', label: () => t('Settings') },
  'nav.profiles': { action: null, label: () => '' },
  'nav.capabilities': { action: null, label: () => '' },
  'nav.messaging': { action: null, label: () => '' },
  'nav.artifacts': { action: null, label: () => '' },
  'nav.cron': { action: null, label: () => '' },
  'nav.agents': { action: null, label: () => '' },
  'keybinds.openPanel': { action: 'shortcuts', label: () => t('Keyboard Shortcuts') }
}
export const PLUGIN_APP_ACTIONS: readonly string[] = Object.keys(APP_ACTIONS)

/** How one of Conduit's own actions is run: the window sets it (App), as it sets the navigator. */
let runMenuAction: ((action: MenuAction) => void) | null = null
export function setActionRunner(run: ((action: MenuAction) => void) | null): void {
  runMenuAction = run
}

export type RunActionResult = { ok: true } | { ok: false; reason: 'unknown' | 'denied' | 'unavailable'; error: string }

/** Hermes' answers, as values: `unknown` for an id it doesn't list, `unavailable` for one Conduit has no action for. */
export function runAppAction(id: string): RunActionResult {
  const known = Object.hasOwn(APP_ACTIONS, id) ? APP_ACTIONS[id] : undefined
  if (!known) return { ok: false, reason: 'unknown', error: `"${id}" is not an app action` }
  // The message box is the composer bus's: the one the user typed in last, as `host.composer.focus(null)`.
  if (id === 'composer.focus') {
    if (!composerFor(null)) return { ok: false, reason: 'unavailable', error: 'No message box is on screen' }
    composerHost.focus(null)
    return { ok: true }
  }
  if (!known.action || !runMenuAction) return { ok: false, reason: 'unavailable', error: 'Not available in CollaborativeIA' }
  runMenuAction(known.action)
  return { ok: true }
}

export function listAppActions(): { id: string; label: string; category: string }[] {
  return Object.entries(APP_ACTIONS).flatMap(([id, { action, label }]) => (action || id === 'composer.focus' ? [{ id, label: label(), category: 'CollaborativeIA' }] : []))
}

// --- look ----------------------------------------------------------------------------

type Mode = 'light' | 'dark'
const paintedMode = (): Mode => (typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark')
const $mode = atom<Mode>(paintedMode())
if (typeof window !== 'undefined') window.matchMedia?.('(prefers-color-scheme: light)').addEventListener('change', () => $mode.set(paintedMode()))

/** Conduit's own look under Hermes' name for an unchosen skin, so a plugin's picker has a way back. */
const OWN_LOOK = 'default'
const ownLook = (): PluginTheme => ({ name: OWN_LOOK, label: 'CollaborativeIA', description: '', colors: { background: '#f5f5f7', foreground: '#111318', primary: '#b9831f' }, darkColors: { background: '#0b0d12', foreground: '#ffffff', primary: '#e0ab47' } })

const offered = (): PluginTheme[] => [ownLook(), ...listedThemes($contributions.get(), $pluginTheme.get()).map(each => each.theme)]
const named = (name: string): PluginTheme | undefined => offered().find(each => each.name === name)

/**
 * Asks for a theme by name from outside a component. False for a name
 * nobody brings: the look is left alone, as Hermes Desktop leaves it.
 */
export function requestTheme(name: string): boolean {
  const theme = named(name)
  if (!theme) return false
  return choosePluginTheme(theme.name === OWN_LOOK ? null : theme)
}

const setMode = (mode: ThemeChoice): void => {
  if (mode === 'light' || mode === 'dark' || mode === 'system') chooseThemeMode(mode)
}
export const requestMode = setMode

/**
 * Paints the look a plugin asks to preview, without keeping it: Conduit's
 * own look for `default`, so previewing it doesn't paint the picked theme
 * (`clearThemePreview` does that).
 */
export function previewTheme(name: string): void {
  const wanted = named(name)
  if (!wanted) return
  if (wanted.name === OWN_LOOK) previewOwnLook()
  else previewPluginTheme(wanted)
}

/** Hermes Desktop's `useTheme`: the look painted now, the looks on offer, and the ways to change it. */
export function useTheme() {
  const kept = useValue($pluginTheme)
  useValue($contributions)
  const resolvedMode = useValue($mode)
  const mode = useValue($themeChoice)
  const theme = kept ?? ownLook()
  const colors = resolvedMode === 'dark' ? (theme.darkColors ?? theme.colors) : theme.colors
  return {
    theme,
    themeName: theme.name,
    defaultThemeName: OWN_LOOK,
    mode,
    resolvedMode,
    renderedMode: (isDarkColor(colors.background) ? 'dark' : 'light') as Mode,
    availableThemes: offered().map(({ name, label, description }) => ({ name, label, description: description ?? '' })),
    setTheme: (name: string) => void requestTheme(name),
    setMode,
    previewTheme,
    clearThemePreview
  }
}

/**
 * Hermes Desktop's accent override is Conduit's accent color (Settings >
 * Appearance): a plugin that sets one picks a color of your own there, and
 * null goes back to amber.
 */
const accentNow = (): string | null => {
  const accent = readAccent()
  return isHex(accent) ? accent : null
}
export const $accentOverride = atom<string | null>(typeof localStorage === 'undefined' ? null : accentNow())
if (typeof window !== 'undefined') window.addEventListener(ACCENT_CHANGED, () => $accentOverride.get() !== accentNow() && $accentOverride.set(accentNow()))
export function setAccentOverride(color: string | null): void {
  if (color === null) return applyAccent('amber')
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color.trim())
  const full = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : color.trim()
  if (isHex(full)) applyAccent(full.toUpperCase() as `#${string}`)
}

// --- strings -----------------------------------------------------------------------

type Bundle = { [key: string]: string | ((...args: unknown[]) => string) | Bundle }
const bundles = new Map<string, Record<string, Bundle>>()

export function registerPluginStrings(id: string, byLocale: Record<string, Bundle>): void {
  bundles.set(id, byLocale)
}

export function forgetPluginStrings(id: string): void {
  bundles.delete(id)
}

function lookUp(bundle: Bundle | undefined, key: string): Bundle[string] | undefined {
  let at: Bundle[string] | undefined = bundle
  for (const part of key.split('.')) {
    if (!at || typeof at !== 'object') return undefined
    at = (at as Bundle)[part]
  }
  return at
}

export function pluginText(id: string, key: string, ...args: unknown[]): string {
  const byLocale = bundles.get(id.replace(/^plugin:/, '')) ?? {}
  const locale = (globalThis.navigator?.language ?? 'en').toLowerCase()
  const found = lookUp(byLocale[locale], key) ?? lookUp(byLocale[locale.split('-')[0]], key) ?? lookUp(byLocale.en, key)
  if (typeof found === 'function') return found(...args)
  return typeof found === 'string' ? found : key
}

type PluginT = ((key: string, ...args: unknown[]) => string) & { t: PluginT }

/** The plugin's own translate function, as Hermes' hook hands it. */
export function usePluginI18n(id: string): PluginT {
  const translate = ((key: string, ...args: unknown[]) => pluginText(id, key, ...args)) as PluginT
  translate.t = translate
  return translate
}

// --- the UI kit ----------------------------------------------------------------------
// Hermes Desktop's own controls (Button, Dialog, Select, …) come from plugins/controls.ts, which loads with the
// first plugin; here is only what Conduit draws itself.

function cn(...parts: unknown[]): string {
  const out: string[] = []
  const add = (part: unknown) => {
    if (!part) return
    if (typeof part === 'string') out.push(part)
    else if (Array.isArray(part)) part.forEach(add)
    else if (typeof part === 'object') for (const [key, on] of Object.entries(part as Record<string, unknown>)) if (on) out.push(key)
  }
  parts.forEach(add)
  return out.join(' ')
}

export function StatusDot({ tone = 'neutral', className }: { tone?: string; className?: string }) {
  return <span className={cn('hp-dot', `hp-dot-${tone}`, className)} aria-hidden="true" />
}

export function GlyphSpinner({ className }: { className?: string }) {
  return <span className={cn('hp-spinner', className)} role="status" aria-label={t('Loading…')} />
}

export const Loader = GlyphSpinner

/**
 * Hermes Desktop's `Contribute`: a contribution that lives as long as the
 * component drawing it (a page's own header control), not as long as its plugin.
 */
export function Contribute({ area, id, children, order }: { area: string; id: string; children?: ReactNode; order?: number }) {
  const latest = useRef(children)
  latest.current = children
  useEffect(() => {
    const contribution: Contribution = { id, pluginId: id.split(':')[0], source: 'mount', area, order, render: () => latest.current }
    $contributions.set([...$contributions.get().filter(each => each.id !== id), contribution])
    return () => $contributions.set($contributions.get().filter(each => each !== contribution))
  }, [area, id, order])
  return null
}

/** Conduit's plugin pages have no header row of their own, so a page's header control is drawn where the page put it. */
export function WorkspacePageHeaderControl({ children }: { id?: string; children?: ReactNode }) {
  return <>{children}</>
}

/** A component that draws nothing, named so a page's error output says which part stood in. */
function drawsNothing(name: string) {
  const blank = () => null
  Object.defineProperty(blank, 'name', { value: `Unsupported(${name})` })
  return blank
}

/**
 * A name Hermes' kit has and this one doesn't yet: a component that draws nothing, a hook that answers nothing.
 *
 * A lowercase name is also read as a namespace, as Hermes' `icons` is (its Tabler icon set): a plugin
 * draws `icons.Zap` as an element, and an undefined member is React's "element type is invalid" — the
 * plugin's page then shows its crash instead of opening. Each member of such a name is therefore a
 * component that draws nothing too, kept per name so a plugin that takes one in a render keeps one type.
 *
 * Only a direct read stands in (`icons.Zap`): `'Zap' in icons`, `Object.keys(icons)` and a spread still
 * see nothing, since this is a placeholder rather than the set Hermes hands out.
 */
export function stubFor(name: string): unknown {
  if (/^[A-Z][A-Z0-9_]*$/.test(name)) return `unsupported.${name}`
  const stub = (props?: { children?: ReactNode }) => (/^[A-Z]/.test(name) ? (props?.children ?? null) : undefined)
  Object.defineProperty(stub, 'name', { value: `Unsupported(${name})` })
  if (/^[A-Z]/.test(name)) return stub
  const members = new Map<PropertyKey, unknown>()
  return new Proxy(stub, {
    get(target, key, receiver) {
      if (typeof key === 'symbol' || key in target) return Reflect.get(target, key, receiver)
      // Never a thenable: a stand-in handed to a promise must not be taken for one.
      if (key === 'then') return undefined
      if (!members.has(key)) members.set(key, drawsNothing(`${name}.${String(key)}`))
      return members.get(key)
    }
  })
}
