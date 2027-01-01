/**
 * A bot's pet popped out of the main window (pets stage 2): dragged past the
 * window's edge, it floats over everything in a small window of its own, one
 * per bot, as Hermes Desktop's pop-out pet does. The main window's page says
 * which pets are out and what each bot is doing; each pet's window draws it
 * and sends back what was done with it.
 */

/** What a popped-out pet's bot is doing, from the main window (the same words its floating pet's pose is made of). */
export interface PetOutActivity {
  running?: boolean
  doing?: string | null
  needsYou?: boolean
  failed?: boolean
}

/** A line the bot said through its pet (the plugin's `conduit_pet_say`), shown in the pet's bubble. */
export interface PetSaid {
  id: string
  text: string
  tone?: 'info' | 'wait' | 'error' | 'success'
  /** When it stops showing, on this computer's clock (ms since 1970). */
  until: number
  /** A bot's reply (petReplies.ts): the chat it's in, opened by a click on the line. */
  chat?: { id: string; profile: string }
}

/** One popped-out pet, as the main window tells it. */
export interface PetOut {
  /** The bot's profile on the dashboard on screen. */
  profile: string
  botTitle: string
  /** The dashboard on screen (its URL): a pet window knows another Hermes is shown and forgets the old pets. */
  host: string
  activity: PetOutActivity
  /** How many things of this bot's wait on you. */
  needs: number
  /** Whether this computer lets pets wander (Settings › Appearance › Pets): off, a pet out stays where it was dropped. */
  roams: boolean
  /** What the bot is saying through its pet now. */
  said?: PetSaid
  /** Where it was dropped (screen px, the pointer), for one just popped out. */
  at?: { x: number; y: number }
}

/** What was done with a popped-out pet, sent to the main window. */
export type PetOutAction =
  | { profile: string; what: 'ask' }
  | { profile: string; what: 'needs' }
  /** Dropped back over the main window: `at` is where in it (window px), to sit there again. */
  | { profile: string; what: 'dock'; at?: { x: number; y: number } }
  /** Its reply line was clicked: the chat the reply is in. */
  | { profile: string; what: 'open'; host: string; chat: string }

/** A pet window's key: one per bot, whatever the case of its profile's name. */
export const petOutKey = (profile: string) => (profile || 'default').toLowerCase()

/** The page hash a pet's window opens on. */
export function petWindowHash(profile: string): string {
  return `#pet=${encodeURIComponent(profile)}`
}

/** The bot a pet window's page draws, from its hash; null for any other page. */
export function petWindowProfile(hash: string): string | null {
  const match = /^#pet=(.+)$/.exec(hash)
  if (!match) return null
  try {
    const profile = decodeURIComponent(match[1]!)
    return profile ? profile : null
  } catch {
    return null
  }
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * A pet window's new bounds for a new size: the pet stays where it stands (the window's bottom middle), as its bubble
 * opens above it or closes, kept on the display's work area.
 */
export function anchoredBounds(was: Rect, size: { width: number; height: number }, area: Rect): Rect {
  const width = Math.max(1, Math.round(size.width))
  const height = Math.max(1, Math.round(size.height))
  const middle = was.x + was.width / 2
  const bottom = was.y + was.height
  return keptOn({ x: Math.round(middle - width / 2), y: Math.round(bottom - height), width, height }, area)
}

/** Bounds moved wholly onto a work area (a pet dragged past a screen's edge, or saved on a display since unplugged). One taller than it keeps its foot on it, where the pet stands. */
export function keptOn(bounds: Rect, area: Rect): Rect {
  const x = Math.min(Math.max(bounds.x, area.x), area.x + Math.max(0, area.width - bounds.width))
  const y = Math.min(Math.max(bounds.y, area.y), area.y + area.height - bounds.height)
  return { ...bounds, x: Math.round(x), y: Math.round(y) }
}

/** A pet window's first bounds: its middle at the drop point. */
export function droppedBounds(at: { x: number; y: number }, size: { width: number; height: number }, area: Rect): Rect {
  return keptOn({ x: Math.round(at.x - size.width / 2), y: Math.round(at.y - size.height / 2), width: size.width, height: size.height }, area)
}

/** Whether a screen point is inside a window's bounds (a pet dropped over the main window goes back into it). */
export function inside(point: { x: number; y: number }, bounds: Rect): boolean {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height
}

/** How far past the main window's edge a dragged pet must be let go to pop out (px), so a drop near the edge stays in. */
export const POP_OUT_MARGIN = 12

/** Whether a pet let go at this point of the main window's page (its client px) pops out. */
export function popsOut(point: { x: number; y: number }, view: { width: number; height: number }): boolean {
  return point.x < -POP_OUT_MARGIN || point.y < -POP_OUT_MARGIN || point.x > view.width + POP_OUT_MARGIN || point.y > view.height + POP_OUT_MARGIN
}

/** The popped-out pets' list as kept: profiles, once each, in order. */
export function keptPetsOut(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item) continue
    const key = petOutKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out.slice(0, 24)
}
