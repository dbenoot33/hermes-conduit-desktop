/**
 * What the wandering pet can stand on right now (petRoam.ts): the window's floor, and the tops of the composer and
 * of the chat's bubbles, step rows and cards that show, measured from the page each time it's asked, so the pet
 * follows the chat scrolling, the composer growing and the window resizing.
 */
import { FEET_DROP_PX, STROLL_EDGE, type Ledge } from './petRoam'
import { TOP_BAND } from './pets'

/** The app's own furniture a pet climbs onto. */
const PERCHES = ['.composer']
/**
 * Pages drawn in a web view (another dashboard's chat docked here, a docked room or Pulse): their composer is out of
 * reach, so the whole page only blocks, and a pet on the floor in front of it stays put rather than walk across it.
 */
const WALLS = '.docked-chat, .docked-pulse'

/**
 * The chat's: only where the chat shows them (inside its scrolled box, not under its top bar or past its foot). Every
 * box the chat draws counts: bubbles, step rows, asks, cron reports, notices (Conduit's and Hermes'), command output,
 * teammate notes, boards, page previews and
 * its cards (work, delegation, call, brief, file, review and quoted cards); only the outermost box of a nest stands for
 * it, so the pet never stands inside a card. (Call screens, room invites and room approval asks are drawn outside it.)
 */
const CHAT_PERCHES = [
  '.bubble',
  '.step-run',
  '.ask',
  '.cron-report',
  '.notice',
  '.hermes-notice',
  '.command-output',
  '.teammate-note',
  '.card',
  '.work-link-card',
  '.delegation-card',
  '.call-card',
  '.brief-card',
  '.file-card',
  '.review-card',
  '.quoted-card',
  '.shown-card',
  '.page-preview',
  '.thinking'
].join(',')
/** The most surfaces read at once, nearest the floor first. */
const MOST = 40

export interface Rect {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

/**
 * The surfaces a pet `pet` big has in its room (`view`: the chat column it's in, else the whole window), the floor
 * first, so it never walks behind the side panel or the sidebar: each perch's top edge where the pet
 * fits on it with headroom above (and below the title bar), inside `clip` when it has one (the chat's box), and not
 * flush with the floor or another surface already listed at the same height and span.
 */
export function ledgesFrom(
  perches: readonly { rect: Rect; clip?: Rect; solidOnly?: boolean }[],
  view: { width: number; height: number; left?: number },
  pet: { width: number; height: number }
): Ledge[] {
  const minX = (view.left ?? 0) + STROLL_EDGE
  const floorY = view.height - STROLL_EDGE - FEET_DROP_PX
  const maxX = Math.max(minX, (view.left ?? 0) + view.width - pet.width - STROLL_EDGE)
  const ledges: Ledge[] = [{ y: floorY, left: minX, right: maxX }]
  // Whether each surface is the chat's (else the floor's or the composer's).
  const inChat: boolean[] = [false]
  // What shows, so what blocks: a pet doesn't stand behind the composer or a bubble, it stands on top. The chat's
  // boxes block only the chat's surfaces: one hanging just over the composer (a tall step run scrolled half out of
  // sight) mustn't take the composer's top away, or the pet would be left on the floor in front of it.
  const solid: Rect[] = []
  const chatSolid: Rect[] = []
  for (const { rect, clip, solidOnly } of perches) {
    if (rect.width < 1 || rect.height < 1) continue
    if (clip && (rect.bottom < clip.top + 4 || rect.top > clip.bottom - 4)) continue
    ;(clip ? chatSolid : solid).push(rect)
    if (solidOnly) continue
    const y = Math.round(rect.top)
    // Under the title bar's band, with no room above for the pet, or about on the floor.
    if (y - pet.height + FEET_DROP_PX < TOP_BAND || y > floorY - 12) continue
    // Scrolled out of the chat's box (or under its foot).
    if (clip && (y < clip.top + 4 || y > clip.bottom - 4)) continue
    const left = Math.max(minX, Math.round(rect.left), clip ? Math.round(clip.left) : -Infinity)
    const right = Math.min(maxX, Math.round(rect.right - pet.width), clip ? Math.round(clip.right - pet.width) : Infinity)
    // Narrower than the pet.
    if (right <= left + 2) continue
    if (ledges.some(l => Math.abs(l.y - y) <= 2 && Math.abs(l.left - left) <= 2 && Math.abs(l.right - right) <= 2)) continue
    ledges.push({ y, left, right })
    inChat.push(!!clip)
  }
  const carved = ledges.map((l, i) => carve(l, inChat[i] ? [...solid, ...chatSolid] : solid, pet))
  // A floor wholly covered stays, marked, as something to fall to: a pet on it climbs out on top.
  const floor = carved[0]!.length ? carved[0]! : [{ ...ledges[0]!, covered: true }]
  const rest = carved.slice(1).flat()
  rest.sort((a, b) => b.y - a.y)
  // The floor's pieces first (resolveLedge falls back to the first), the rest nearest the floor first.
  return [...floor, ...rest].slice(0, MOST + floor.length)
}

/**
 * A surface less the stretches where something solid stands in the pet's way: a box that starts above the surface
 * and reaches into the pet's body standing there (the composer over the floor, a bubble over a card under it).
 */
export function carve(ledge: Ledge, solid: readonly Rect[], pet: { width: number; height: number }): Ledge[] {
  const head = ledge.y - pet.height + FEET_DROP_PX + 8
  let pieces: Ledge[] = [ledge]
  for (const r of solid) {
    if (r.top >= ledge.y - 2 || r.bottom <= head) continue
    const from = r.left - pet.width
    const to = r.right
    const next: Ledge[] = []
    for (const p of pieces) {
      if (to <= p.left || from >= p.right) {
        next.push(p)
        continue
      }
      if (from - 1 > p.left + 2) next.push({ ...p, right: Math.round(from - 1) })
      if (to + 1 < p.right - 2) next.push({ ...p, left: Math.round(to + 1) })
    }
    pieces = next
  }
  return pieces
}

/** Whether an element shows: not in a pane kept mounted behind another section (inert, hidden content). */
const shows = (el: Element) => !el.closest('[inert]') && (typeof el.checkVisibility !== 'function' || el.checkVisibility())

/** Whether `el` is the outermost chat box at its place: no box it sits inside, short of the transcript itself. */
export function outermost(el: Element, transcript: Element): boolean {
  const outer = el.parentElement?.closest(CHAT_PERCHES)
  return !outer || outer === transcript || !transcript.contains(outer)
}

const box = (el: Element): Rect => {
  const r = el.getBoundingClientRect()
  return { top: r.top, left: r.left, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
}

/** The columns a pet can roam: a chat (a room's too), or a docked page, where it can only stand still (it's all wall). */
const ROOMS = 'main.chat, main.docked-chat, main.docked-pulse'

/**
 * The pet's room: of the chat columns showing, the one under the pet at `x` (or nearest it), down to the window's
 * foot; the whole window where none shows (Settings, Pulse).
 */
export function roomFor(columns: readonly Rect[], x: number, pet: { width: number }, window: { width: number; height: number }) {
  const center = x + pet.width / 2
  let best: Rect | null = null
  let bestGap = Infinity
  for (const c of columns) {
    if (c.width < pet.width + 2 * STROLL_EDGE || c.height < 1) continue
    const gap = center < c.left ? c.left - center : center > c.right ? center - c.right : 0
    if (gap < bestGap) {
      best = c
      bestGap = gap
    }
  }
  if (!best) return { left: 0, width: window.width, height: window.height }
  return { left: Math.round(best.left), width: Math.round(best.width), height: Math.min(window.height, Math.round(best.bottom)) }
}

/** The surfaces on this page now, for a pet `pet` big standing at `x`. */
export function snapshotLedges(pet: { width: number; height: number }, x: number): Ledge[] {
  const perches: { rect: Rect; clip?: Rect; solidOnly?: boolean }[] = []
  for (const selector of PERCHES) for (const el of document.querySelectorAll(selector)) if (shows(el)) perches.push({ rect: box(el) })
  for (const el of document.querySelectorAll(WALLS)) if (shows(el)) perches.push({ rect: box(el), solidOnly: true })
  for (const transcript of document.querySelectorAll('.transcript')) {
    if (!shows(transcript)) continue
    const clip = box(transcript)
    if (clip.width < 1 || clip.height < 1) continue
    for (const el of transcript.querySelectorAll(CHAT_PERCHES)) if (outermost(el, transcript)) perches.push({ rect: box(el), clip })
  }
  const columns = [...document.querySelectorAll(ROOMS)].filter(shows).map(box)
  return ledgesFrom(perches, roomFor(columns, x, pet, { width: window.innerWidth, height: window.innerHeight }), pet)
}
