/**
 * Settings > Appearance > Background (desktop#1053): what's behind the window
 * on this computer. Glow is the look Conduit has always had (the profile's
 * glow color); Picture, Solid and Gradient replace it. One key,
 * `conduit.background`, keeps the choice, the solid and gradient picks for
 * dark and for light mode, and the picture's dim and blur. It's read
 * synchronously before the first paint and followed across windows by the
 * `storage` event (main.tsx), as the accent is.
 *
 * A set background overrides --canvas, which is the only place the glow
 * enters (theme.css), so it replaces the glow rather than lying under it, and
 * makes the translucent surfaces (the rail, the chat list, the bar, the
 * composer, the glass cards) solid so text on them reads on any background.
 * A solid or gradient that fails the readability check (backgroundContrast.ts)
 * is only previewed until the person applies it anyway or picks a safer
 * shade; the pick itself is never changed for them.
 */
import { GROUND_BYTES, botWallpaperUrl, wallpaperUrl } from '../../../shared/backgroundRules'
import { isHex } from './appearance'
import {
  READABLE,
  gradientReadability,
  pictureReadability,
  saferGradient,
  saferShade,
  solidReadability,
  type Mode,
  type Readability
} from './backgroundContrast'

export const BACKGROUND_KEY = 'conduit.background'
/**
 * A bot's own background (desktop#1265): by dashboard, then by profile, each a
 * Background as `conduit.background` keeps it. A bot with no entry shows the
 * Everywhere one, so nothing changes until someone gives a bot its own.
 */
export const BOT_BACKGROUNDS_KEY = 'conduit.background.bots'
const STYLE_ID = 'conduit-background'

export type BackgroundKind = 'glow' | 'picture' | 'solid' | 'gradient'
export const BACKGROUND_KINDS: BackgroundKind[] = ['glow', 'picture', 'solid', 'gradient']

export const DIM_MIN = 30
export const DIM_MAX = 90
export const BLUR_MAX = 40

type Hex = `#${string}`

export interface SolidPick {
  color: Hex
  /** "Apply anyway" was used on a pick below 4.5:1. Cleared by any change to the pick, or when it reaches 4.5:1. */
  acceptedLowContrast: boolean
}
export interface GradientPick {
  from: Hex
  to: Hex
  /** CSS degrees, 0 to 360. */
  angle: number
  acceptedLowContrast: boolean
}
export interface PicturePick {
  /** How far the picture fades toward the window's own ground, in percent (30 to 90). */
  dim: number
  /** Blur in pixels (0 to 40). */
  blur: number
  /** Which stored copy: 0 for none, else the pick's time, so a new picture isn't served from the old one's cache. */
  v: number
  name: string
  width: number
  height: number
  /** The brightest and darkest areas of the stored copy (pictureAreas), for the readability check. */
  bright: Hex
  dark: Hex
}
export interface Background {
  kind: BackgroundKind
  solid: Record<Mode, SolidPick>
  gradient: Record<Mode, GradientPick>
  picture: PicturePick
}

export const DEFAULT_BACKGROUND: Background = {
  kind: 'glow',
  solid: {
    dark: { color: '#1D2540', acceptedLowContrast: false },
    light: { color: '#E9EDF7', acceptedLowContrast: false }
  },
  gradient: {
    dark: { from: '#2A1F4D', to: '#1C3D5A', angle: 135, acceptedLowContrast: false },
    light: { from: '#D7E6FF', to: '#FFE3EC', angle: 135, acceptedLowContrast: false }
  },
  picture: { dim: 70, blur: 8, v: 0, name: '', width: 0, height: 0, bright: '#808080', dark: '#808080' }
}

// What's read from storage is checked here, once: a bad hex, an out-of-range number or a wrong type falls back to the default for that field.
const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {})
const color = (value: unknown, fallback: Hex): Hex => (typeof value === 'string' && isHex(value) ? (value.toUpperCase() as Hex) : fallback)
const whole = (value: unknown, low: number, high: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(high, Math.max(low, Math.round(value))) : fallback

function solidPick(value: unknown, mode: Mode): SolidPick {
  const raw = record(value)
  const pick: SolidPick = { color: color(raw.color, DEFAULT_BACKGROUND.solid[mode].color), acceptedLowContrast: raw.acceptedLowContrast === true }
  return settled(pick, solidReadability(pick.color, mode))
}

function gradientPick(value: unknown, mode: Mode): GradientPick {
  const raw = record(value)
  const fallback = DEFAULT_BACKGROUND.gradient[mode]
  const pick: GradientPick = {
    from: color(raw.from, fallback.from),
    to: color(raw.to, fallback.to),
    angle: whole(raw.angle, 0, 360, fallback.angle),
    acceptedLowContrast: raw.acceptedLowContrast === true
  }
  return settled(pick, gradientReadability(pick.from, pick.to, mode))
}

/** A pick that reads needs no acceptance, so a flag left from a color that didn't is dropped. */
function settled<T extends { acceptedLowContrast: boolean }>(pick: T, read: Readability): T {
  return pick.acceptedLowContrast && read.worst >= READABLE ? { ...pick, acceptedLowContrast: false } : pick
}

function picturePick(value: unknown): PicturePick {
  const raw = record(value)
  const fallback = DEFAULT_BACKGROUND.picture
  return {
    dim: whole(raw.dim, DIM_MIN, DIM_MAX, fallback.dim),
    blur: whole(raw.blur, 0, BLUR_MAX, fallback.blur),
    v: whole(raw.v, 0, Number.MAX_SAFE_INTEGER, 0),
    name: typeof raw.name === 'string' ? raw.name.slice(0, 255) : '',
    width: whole(raw.width, 0, 1_000_000, 0),
    height: whole(raw.height, 0, 1_000_000, 0),
    bright: color(raw.bright, fallback.bright),
    dark: color(raw.dark, fallback.dark)
  }
}

/** Whatever was stored, as a Background: bad fields take their defaults, numbers are held to their ranges. */
export function normalizeBackground(value: unknown): Background {
  const raw = record(value)
  const solid = record(raw.solid)
  const gradient = record(raw.gradient)
  const kind = BACKGROUND_KINDS.find(k => k === raw.kind) ?? 'glow'
  return {
    kind,
    solid: { dark: solidPick(solid.dark, 'dark'), light: solidPick(solid.light, 'light') },
    gradient: { dark: gradientPick(gradient.dark, 'dark'), light: gradientPick(gradient.light, 'light') },
    picture: picturePick(raw.picture)
  }
}

export function readBackground(): Background {
  try {
    const text = localStorage.getItem(BACKGROUND_KEY)
    return normalizeBackground(text ? JSON.parse(text) : null)
  } catch {
    return DEFAULT_BACKGROUND
  }
}

/** Glow with nothing else changed is the default: nothing is kept. */
function writeBackground(background: Background): void {
  try {
    if (JSON.stringify(background) === JSON.stringify(DEFAULT_BACKGROUND)) localStorage.removeItem(BACKGROUND_KEY)
    else localStorage.setItem(BACKGROUND_KEY, JSON.stringify(background))
  } catch {
    // The default next time.
  }
}

/** How the pick reads in `mode`: null for glow, and for a picture that hasn't been chosen. */
export function backgroundReadability(background: Background, mode: Mode): Readability | null {
  switch (background.kind) {
    case 'solid':
      return solidReadability(background.solid[mode].color, mode)
    case 'gradient': {
      const pick = background.gradient[mode]
      return gradientReadability(pick.from, pick.to, mode)
    }
    case 'picture':
      return background.picture.v > 0 ? pictureReadability(background.picture, background.picture.dim, mode) : null
    default:
      return null
  }
}

/** Whether the solid or gradient pick is drawn in `mode`: it reads, or "Apply anyway" kept it. Otherwise it's only previewed. */
export function isApplied(background: Background, mode: Mode): boolean {
  const read = backgroundReadability(background, mode)
  if (!read) return false
  if (background.kind === 'picture') return true
  const pick = background.kind === 'solid' ? background.solid[mode] : background.gradient[mode]
  return read.level === 'ok' || pick.acceptedLowContrast
}

// Edits. Each returns a new Background; a change to a pick's colors or angle clears its "Apply anyway".

export const setKind = (background: Background, kind: BackgroundKind): Background => ({ ...background, kind })

export function setSolid(background: Background, mode: Mode, value: string): Background {
  if (!isHex(value)) return background
  const color = value.toUpperCase() as Hex
  // The same shade again is no change, so "Apply anyway" stays.
  if (color === background.solid[mode].color) return background
  return { ...background, solid: { ...background.solid, [mode]: { color, acceptedLowContrast: false } } }
}

export function setGradient(background: Background, mode: Mode, change: { from?: string; to?: string; angle?: number }): Background {
  const now = background.gradient[mode]
  const next: GradientPick = {
    from: change.from && isHex(change.from) ? (change.from.toUpperCase() as Hex) : now.from,
    to: change.to && isHex(change.to) ? (change.to.toUpperCase() as Hex) : now.to,
    angle: change.angle === undefined ? now.angle : whole(change.angle, 0, 360, now.angle),
    acceptedLowContrast: false
  }
  // The same stops and angle again (a preset already picked, the slider back where it was) is no change, so "Apply anyway" stays.
  if (next.from === now.from && next.to === now.to && next.angle === now.angle) return background
  return { ...background, gradient: { ...background.gradient, [mode]: next } }
}

export const swapGradient = (background: Background, mode: Mode): Background =>
  setGradient(background, mode, { from: background.gradient[mode].to, to: background.gradient[mode].from })

export function setPicture(background: Background, change: Partial<PicturePick>): Background {
  return { ...background, picture: picturePick({ ...background.picture, ...change }) }
}

/** "Apply anyway": keeps the pick as it is and stops it being only a preview. Nothing to do for a pick that reads. */
export function applyAnyway(background: Background, mode: Mode): Background {
  if (background.kind === 'solid') {
    const pick = background.solid[mode]
    return solidReadability(pick.color, mode).worst >= READABLE ? background : { ...background, solid: { ...background.solid, [mode]: { ...pick, acceptedLowContrast: true } } }
  }
  if (background.kind === 'gradient') {
    const pick = background.gradient[mode]
    return gradientReadability(pick.from, pick.to, mode).worst >= READABLE
      ? background
      : { ...background, gradient: { ...background.gradient, [mode]: { ...pick, acceptedLowContrast: true } } }
  }
  return background
}

/** What "Use a safer shade" would change the pick to, for the swatch and ratio beside the button; null for glow and picture. */
export function saferPick(background: Background, mode: Mode): { colors: Hex[]; read: Readability } | null {
  if (background.kind === 'solid') {
    const safe = saferShade(background.solid[mode].color, mode)
    return { colors: [safe], read: solidReadability(safe, mode) }
  }
  if (background.kind === 'gradient') {
    const pick = background.gradient[mode]
    const safe = saferGradient(pick.from, pick.to, mode)
    return { colors: [safe.from, safe.to], read: gradientReadability(safe.from, safe.to, mode) }
  }
  return null
}

export function applySaferShade(background: Background, mode: Mode): Background {
  const safe = saferPick(background, mode)
  if (!safe) return background
  return background.kind === 'solid' ? setSolid(background, mode, safe.colors[0]!) : setGradient(background, mode, { from: safe.colors[0], to: safe.colors[1] })
}

// Painting.

/**
 * The see-through fills cards, fields and code blocks are made of, as
 * styles/theme.css has them (test/background.test.ts fails when these drift
 * from it): a tint over whatever is behind, which on a set background would be
 * the picture or the color. Each is laid over the window's own ground
 * (--backdrop) to make its solid equivalent.
 */
export const TRANSLUCENT_FILLS: Record<Mode, Record<string, readonly [number, number, number, number]>> = {
  dark: { '--surface': [255, 255, 255, 0.05], '--surface-hover': [255, 255, 255, 0.08], '--field': [255, 255, 255, 0.07], '--code-bg': [255, 255, 255, 0.06] },
  light: { '--surface': [0, 0, 0, 0.04], '--surface-hover': [0, 0, 0, 0.07], '--field': [0, 0, 0, 0.05], '--code-bg': [0, 0, 0, 0.05] }
}

const flattened = (mode: Mode): Record<string, string> =>
  Object.fromEntries(
    Object.entries(TRANSLUCENT_FILLS[mode]).map(([name, [r, g, b, a]]) => {
      const ground = GROUND_BYTES[mode]
      const channel = (v: number, k: number) => Math.round(v * a + ground[k]! * (1 - a)).toString(16).padStart(2, '0')
      return [name, `#${channel(r, 0)}${channel(g, 1)}${channel(b, 2)}`]
    })
  )

/** The solid surfaces a set background gives the rail, the chat list, the bar, the composer, the glass cards and the translucent card fills (--surface and kin), in place of their see-through ones. */
const SOLID_SURFACES: Record<Mode, Record<string, string>> = {
  dark: {
    ...flattened('dark'),
    '--bar': '#0e1016',
    '--rail': '#0c0e13',
    '--list': '#13151c',
    '--composer': '#12141b',
    '--glass': '#161820',
    '--glass-strong': '#181a22'
  },
  light: {
    ...flattened('light'),
    '--bar': '#ffffff',
    '--rail': '#fafbfd',
    '--list': '#ffffff',
    '--composer': '#ffffff',
    '--glass': '#ffffff',
    '--glass-strong': '#ffffff'
  }
}

/** The pages that draw the picture: every window but the quick one and the docked frames. */
const PICTURE_WINDOWS = "html:not([data-window='quick']):not([data-window='docked'])"

/** The CSS value a solid or gradient puts behind the window; null for the others. */
export function canvasValue(background: Background, mode: Mode): string | null {
  if (background.kind === 'solid') return background.solid[mode].color
  if (background.kind === 'gradient') {
    const { from, to, angle } = background.gradient[mode]
    return `linear-gradient(${angle}deg, ${from}, ${to})`
  }
  return null
}

/** Where a pick's picture is served: the Everywhere copy, or a bot's own (desktop#1265). */
export const pictureUrl = (background: Background, own: boolean): string => (own ? botWallpaperUrl(background.picture.v) : wallpaperUrl(background.picture.v))

function modeBlock(background: Background, mode: Mode, own: boolean): string {
  if (!isApplied(background, mode)) return ''
  const vars = { ...SOLID_SURFACES[mode] }
  const canvas = canvasValue(background, mode)
  const rules = [`:root { ${Object.entries({ '--canvas': canvas ?? 'transparent', ...vars }).map(([k, v]) => `${k}: ${v};`).join(' ')} }`]
  // The body shows before the page is drawn, so it takes the color too and nothing flashes at startup.
  if (canvas) rules.push(`body { background: ${canvas}; }`)
  // The quick window paints --canvas as a background-image, which a plain color isn't, so a solid is set as its color; a gradient and the picture (not drawn there) go as they are.
  if (background.kind === 'solid') rules.push(`html[data-window='quick'] .quick.started { background-color: ${canvas}; }`)
  else {
    // A picture: a fixed layer behind the page (under everything, a sheet drawn into the body too), blurred, with the window's own ground laid over it by `dim`.
    const { blur, dim } = background.picture
    // Not in the quick window, which paints its own look, nor in a docked frame: that is a separate page (a <webview>) laid over the main window, so its own copy of the picture would sit misaligned and doubled inside the pane. A docked frame shows the window's ground (--backdrop) instead.
    rules.push(
      `${PICTURE_WINDOWS} body::before { content: ''; position: fixed; inset: ${-2 * blur}px; z-index: -1; pointer-events: none; background: url("${pictureUrl(background, own)}") center / cover no-repeat; filter: blur(${blur}px); }`,
      `${PICTURE_WINDOWS} body::after { content: ''; position: fixed; inset: 0; z-index: -1; pointer-events: none; background: var(--backdrop); opacity: ${dim / 100}; }`
    )
  }
  return rules.join(' ')
}

/** The stylesheet a background adds over theme.css; none for glow, which is theme.css's own look. Each mode's block stands alone, so a mode that isn't drawn keeps the glow. */
export function backgroundStyle(background: Background, own = false): string {
  const dark = modeBlock(background, 'dark', own)
  const light = modeBlock(background, 'light', own)
  return [dark && `@media (prefers-color-scheme: dark) { ${dark} }`, light && `@media (prefers-color-scheme: light) { ${light} }`].filter(Boolean).join('\n')
}

/** The picture this page would draw behind it, or null: the quick window and the docked frames draw none (PICTURE_WINDOWS). */
function drawnPicture(background: Background, own: boolean): string | null {
  const window = document.documentElement.dataset.window
  if (background.kind !== 'picture' || background.picture.v <= 0 || window === 'quick' || window === 'docked') return null
  return pictureUrl(background, own)
}

/** The picture being read before it's drawn. A pick shown meanwhile takes its place, and it's left out when it lands. */
let arriving: string | null = null

/**
 * Draws a background over the whole window. Another picture is read first,
 * with what the window shows left up until it can be drawn: named in the
 * stylesheet before that, it left the whole window blank for as long as the
 * read took, on every switch to or from a bot with its own.
 */
function applyBackground(background: Background, own: boolean): void {
  const picture = drawnPicture(background, own)
  const style = document.getElementById(STYLE_ID)
  // The first paint doesn't wait: there's nothing to leave up.
  if (style && picture && picture !== style.dataset.picture) {
    if (picture === arriving) return
    const image = new Image()
    if (typeof image.decode === 'function') {
      arriving = picture
      image.src = picture
      const land = () => {
        if (arriving !== picture) return
        // As it's stored now: its dim or blur may have changed. One that can't be read is drawn too, as its flat ground.
        const now = shownBackground(shown?.host ?? null, shown?.profile ?? null)
        drawBackground(now.background, now.own)
      }
      void image.decode().then(land, land)
      return
    }
  }
  drawBackground(background, own)
}

function drawBackground(background: Background, own: boolean): void {
  arriving = null
  const picture = drawnPicture(background, own)
  let style = document.getElementById(STYLE_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  if (picture) style.dataset.picture = picture
  else delete style.dataset.picture
  const css = backgroundStyle(background, own)
  // The same sheet written again restyles the whole page for nothing.
  if (style.textContent !== css) style.textContent = css
}

/** The stored background with no picture: back to glow if the picture was what showed, the solid and gradient picks as they were. */
export function withoutPicture(background: Background): Background {
  return { ...background, kind: background.kind === 'picture' ? 'glow' : background.kind, picture: DEFAULT_BACKGROUND.picture }
}

/**
 * The picture's copy is kept by the main process, and it's the one that knows
 * whether it's there: a `conduit.background` restored without the folder, or a
 * copy deleted by hand, leaves a picture that is set but isn't drawn (and,
 * set, takes the glow away). So this asks main, and if the copy is gone, the
 * stored picture is dropped: glow again if that was the kind, nothing left of
 * the picture's fields. Every bot's own picture is asked about the same way
 * (desktop#1265). The first paint doesn't wait for the answer (the usual
 * case, a copy that's there, would pay a round trip for nothing); a missing
 * copy shows the flat ground for that one round trip and then the glow.
 * Returns whether something was dropped. A page with no such question (the
 * website demo) or an answer that fails leaves the stored background alone.
 */
export async function dropMissingPicture(): Promise<boolean> {
  const bridge = window.conduit
  if (!bridge || !('hasBackground' in bridge)) return false
  const gone = async (v?: number): Promise<boolean> => {
    try {
      return !(await bridge.hasBackground(v))
    } catch {
      return false
    }
  }
  let dropped = false
  const asked = readBackground().picture.v
  if (asked > 0 && (await gone())) {
    // Another window may have chosen a picture while main was answering; that one is left alone.
    const now = readBackground()
    if (now.picture.v === asked) {
      saveBackground(withoutPicture(now))
      dropped = true
    }
  }
  for (const [host, bots] of Object.entries(readBotBackgrounds())) {
    for (const [profile, background] of Object.entries(bots)) {
      const v = background.picture.v
      if (v <= 0 || !(await gone(v))) continue
      const now = readBotBackground(host, profile)
      if (now?.picture.v !== v) continue
      // A bot whose whole pick was the picture shows the Everywhere one again, as a bot with none does.
      saveBotBackground(host, profile, now.kind === 'picture' ? null : withoutPicture(now))
      dropped = true
    }
  }
  // Bot copies nothing names any more (a removal that failed, a bot deleted while its copy was in use) are swept.
  if ('pruneBackgrounds' in bridge) {
    const keep = Object.values(readBotBackgrounds()).flatMap(bots => Object.values(bots).map(b => b.picture.v)).filter(v => v > 0)
    void bridge.pruneBackgrounds(keep).catch(() => undefined)
  }
  return dropped
}

/** Keeps a change made on this page to the Everywhere background, and draws what this window shows now. */
export function saveBackground(background: Background): void {
  writeBackground(background)
  applyStoredBackground()
}

// A bot's own background (desktop#1265).

export function readBotBackgrounds(): Record<string, Record<string, Background>> {
  try {
    const raw = record(JSON.parse(localStorage.getItem(BOT_BACKGROUNDS_KEY) ?? 'null'))
    const out: Record<string, Record<string, Background>> = {}
    for (const [host, bots] of Object.entries(raw)) {
      const kept = Object.fromEntries(Object.entries(record(bots)).map(([profile, value]) => [profile, normalizeBackground(value)]))
      if (Object.keys(kept).length) out[host] = kept
    }
    return out
  } catch {
    return {}
  }
}

/** The bot's own background on `host`, or null when it shows the Everywhere one. */
export function readBotBackground(host: string, profile: string): Background | null {
  const bots = readBotBackgrounds()[host] ?? {}
  const key = botBackgroundKey(bots, profile)
  return key ? bots[key] : null
}

/**
 * The key `profile`'s pick is kept under in `bots`: its own name, else one
 * that differs only in case. Profiles are compared without case elsewhere (a
 * default profile saved as 'Default' is read for a chat with no profile,
 * 'default'), so reading, saving and Reset all go through here and agree.
 */
export function botBackgroundKey(bots: Record<string, unknown>, profile: string): string | null {
  if (Object.hasOwn(bots, profile)) return profile
  const lower = profile.toLowerCase()
  return Object.keys(bots).find(k => k.toLowerCase() === lower) ?? null
}

/** Keeps a bot's own background, or with null drops it so the bot shows the Everywhere one again. Draws what this window shows now. */
export function saveBotBackground(host: string, profile: string, background: Background | null): void {
  const all = readBotBackgrounds()
  const bots = { ...(all[host] ?? {}) }
  // One entry per bot: a pick kept under another case is replaced, not shadowed.
  const lower = profile.toLowerCase()
  for (const key of Object.keys(bots)) if (key.toLowerCase() === lower) delete bots[key]
  if (background) bots[profile] = background
  if (Object.keys(bots).length) all[host] = bots
  else delete all[host]
  try {
    if (Object.keys(all).length) localStorage.setItem(BOT_BACKGROUNDS_KEY, JSON.stringify(all))
    else localStorage.removeItem(BOT_BACKGROUNDS_KEY)
  } catch {
    // Kept as it was.
  }
  applyStoredBackground()
}

/**
 * Drops a bot's own background and its stored picture: Reset, and a bot that
 * was deleted. The picture is removed first; if that fails the pick stays, so
 * nothing points at a copy that's left behind unowned.
 */
export async function forgetBotBackground(host: string, profile: string, { deleted = false } = {}): Promise<boolean> {
  const own = readBotBackground(host, profile)
  if (!own) return true
  const bridge = window.conduit
  if (own.picture.v > 0 && bridge && 'removeBackground' in bridge) {
    try {
      await bridge.removeBackground(own.picture.v)
    } catch {
      // A deleted bot's pick goes anyway: its copy, no longer named, is swept the next time Settings opens.
      if (!deleted) return false
    }
  }
  saveBotBackground(host, profile, null)
  return true
}

/** The bot whose background this window shows: the open chat's, else the profile in use; null shows the Everywhere one. */
let shown: { host: string; profile: string } | null = null

/** What a window shows for `profile` on `host`: the bot's own background if it has one, else the Everywhere one. */
export function shownBackground(host: string | null, profile: string | null): { background: Background; own: boolean } {
  const own = host && profile ? readBotBackground(host, profile) : null
  return own ? { background: own, own: true } : { background: readBackground(), own: false }
}

/** Points this window at a bot (or none, for the Everywhere background) and draws it. */
export function showBackgroundOf(host: string | null, profile: string | null): void {
  const next = host && profile ? { host, profile } : null
  if (next?.host === shown?.host && next?.profile === shown?.profile) return
  shown = next
  applyStoredBackground()
}

/** At startup, before the first paint, and again when another window changes it. */
export function applyStoredBackground(): void {
  const { background, own } = shownBackground(shown?.host ?? null, shown?.profile ?? null)
  applyBackground(background, own)
}
