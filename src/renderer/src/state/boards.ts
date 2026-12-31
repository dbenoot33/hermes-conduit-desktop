/**
 * Boards: the cards one `conduit_show` call showed in a chat, after the
 * phone's RichBoard. The plugin's answer keeps the normalized cards (so the
 * chat's history draws them again), their Markdown, the layout and the
 * follow-ups. This app draws every kind the host offers, a review card
 * among them (state/reviewCards.ts); a board with one it can't draw shows
 * its Markdown whole, never part of it. A board is drawn at its call's row,
 * or where the reply writes the board's line (`placeBoards`).
 */

import { splitReply } from './media'
import { parseReview } from './reviewCards'

export const SHOW_TOOL = 'conduit_show'

export type Card = Record<string, unknown> & { type: string; title?: string }

export interface Board {
  cards: Card[]
  /** One card at a time, each card's title its tab. */
  tabs: boolean
  /** Asked as the user's next message when tapped. */
  next: string[]
  /** The cards' Markdown, shown in the board's place when they can't all be drawn. */
  markdown?: string
  /** The id its answer's `::conduit-board{id="cb-…"}` line names: a reply that writes the line draws the board there. */
  line?: string
  /** Each shown card's live name, by its place among the cards shown (null for a card without one), when any has one. */
  live?: (string | null)[]
}

/** A board a reply draws where its line is, and the `conduit_show` row it came from. */
export interface PlacedBoard {
  id: string
  board: Board
  /** The row's key: its follow-ups show while it is the last turn's last board. */
  key: string
}

/** Where a chat's boards go: the rows that draw nothing, and each reply's boards by the reply's key. */
export interface BoardPlacement {
  hidden: ReadonlySet<string>
  placed: ReadonlyMap<string, PlacedBoard[]>
}

const NOWHERE: BoardPlacement = { hidden: new Set(), placed: new Map() }

/**
 * Where a chat's boards go, after the phone's LineBoards.placement (phone issue 3215): a reply that writes a
 * board's line takes the board from the `conduit_show` row above it in its own turn, the first reply to name it,
 * and that row draws nothing. A reply without the line leaves the board at its row, and so does a later turn's.
 */
type PlacementItem = {
  kind: string
  key: string
  text?: string
  board?: Board
  steer?: boolean
  pending?: boolean
}

export function placeBoards(items: readonly PlacementItem[]): BoardPlacement {
  let hidden: Set<string> | undefined
  let placed: Map<string, PlacedBoard[]> | undefined
  const turn = new Map<string, PlacedBoard>()
  for (const item of items) {
    if (item.kind === 'user') {
      // A steer is part of the turn it steers; a queued prompt is still waiting
      // on the gateway and doesn't begin its own turn yet (phone #3287).
      if (!item.steer && !item.pending) turn.clear()
    }
    else if (item.kind === 'tool' && item.board?.line && !turn.has(item.board.line)) turn.set(item.board.line, { id: item.board.line, board: item.board, key: item.key })
    else if (item.kind === 'assistant' && turn.size && item.text?.includes('::conduit-board{')) {
      const taken = splitReply(item.text, new Set(turn.keys())).flatMap(block => (block.kind === 'board' ? [turn.get(block.id)!] : []))
      if (!taken.length) continue
      for (const board of taken) {
        turn.delete(board.id)
        ;(hidden ??= new Set()).add(board.key)
      }
      ;(placed ??= new Map()).set(item.key, taken)
    }
  }
  return hidden && placed ? { hidden, placed } : NOWHERE
}

/** Whether two replies' placed boards draw the same. */
export const sameBoards = (a: readonly PlacedBoard[] | undefined, b: readonly PlacedBoard[] | undefined) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x.id === b[i]!.id && x.board === b[i]!.board && x.key === b[i]!.key))

/** The kinds drawn here; a review card when `parseReview` reads it, a composed card when all of it can be (`drawnCard`). */
const DRAWN = new Set([
  'stats',
  'table',
  'checklist',
  'list',
  'progress',
  'callout',
  'status',
  'steps',
  'timeline',
  'contact',
  // Drawn since desktop issue 1397 (components/RichCards.tsx): every kind the exchange says this app draws.
  'chart',
  'weather',
  'comparison',
  'media',
  'map',
  'place',
  'places',
  'diff'
])

/** A composed card's elements drawn here; an icon names an SF Symbol, so it draws nothing. */
const DRAWN_ELEMENTS = new Set(['text', 'metric', 'badge', 'image', 'progress', 'divider', 'icon', 'field', 'button', 'chart', 'table'])

/** The field inputs drawn here (components/CardActions.tsx CardField). */
const DRAWN_INPUTS = new Set(['text', 'choice', 'toggle', 'date', 'number', 'slider', 'stepper', 'segmented'])

/** What an open button opens here: a web page, or Phone, Messages or Mail. The phone's other app links don't open on a computer. */
const OPENED = /^(https:\/\/|tel:|sms:|mailto:)/i

/** A button this app answers wherever it's drawn: open a link, or copy its text. */
export const drawnButton = (button: Record<string, unknown>): boolean =>
  typeof button.label === 'string' &&
  typeof button.target === 'string' &&
  (button.action === 'copy' || (button.action === 'open' && OPENED.test(button.target)))

/**
 * A button drawn on a composed card: open and copy; a send or a tap, which speak for the user and so are drawn only
 * in a chat that can send (components/CardActions.tsx), as on the phone; and a run button, which calls the card's
 * own code (state/cardRuntime.ts).
 */
export const composedButton = (button: Record<string, unknown>): boolean =>
  drawnButton(button) ||
  runButton(button) ||
  (typeof button.label === 'string' &&
    ((button.action === 'send' && typeof button.target === 'string') || (button.action === 'tap' && typeof button.id === 'string')))

/** A run button: it calls the function its `on` names in the card's code. */
export const runButton = (button: Record<string, unknown>): boolean => typeof button.label === 'string' && button.action === 'run' && typeof button.on === 'string'

const MENTION = /@[\p{L}\p{N}_/.~]/u

/** card_schema.plain_message: a message a card may send as the user's, never a command, a reference or a shell line. */
export const plainMessage = (words: string): boolean => !(words.startsWith('/') || words.startsWith('!') || MENTION.test(words) || words.includes('`'))

/** A send or a tap the phone keeps: its message, or the tap's label, is a plain message. */
const speaks = (button: Record<string, unknown>) =>
  (button.action === 'send' && plainMessage(text(button.target))) || (button.action === 'tap' && plainMessage(text(button.label)))

/** A field drawn here: one of the inputs this app draws. */
const drawnField = (item: Record<string, unknown>) => typeof item.id === 'string' && DRAWN_INPUTS.has(text(item.input))

/**
 * Whether a card is drawn here: a kind drawn here (with the buttons this app answers, as before the rest went
 * unshown), or a composed card all of whose elements and buttons are drawn here, since its buttons are often the point.
 */
export function drawnCard(card: Card): boolean {
  // A review card is drawn only when it carries a review this app can read (its id and decisions);
  // anything else keeps the board's Markdown, where its words still stand.
  if (card.type === 'review') return parseReview(card) !== null
  if (card.type !== 'composed') return DRAWN.has(card.type)
  const actions = list(card.actions)
  if (!actions.every(composedButton)) return false
  const sections = list(card.sections)
  const items = sections.flatMap(section => list(section.items))
  if (
    !items.every(
      item => DRAWN_ELEMENTS.has(text(item.kind)) && (item.kind !== 'button' || composedButton(item)) && (item.kind !== 'field' || drawnField(item))
    )
  )
    return false
  // A run button calls the card's code; with none, or only blanks, it could never work, so the card keeps its Markdown.
  if (!(typeof card.code === 'string' && card.code.trim()) && [...actions, ...items].some(runButton)) return false
  // Never blank: something on the card must show, or its Markdown, which had the words, stays.
  // A send of a command or a tap labeled as one is dropped, as on the phone, so it doesn't count.
  return actions.some(button => drawnButton(button) || runButton(button) || speaks(button)) || items.some(shows)
}

/** A composed card's section with the sections that sit inside it (`in`), after its own elements. */
export type SectionNode = { section: Record<string, unknown>; index: number; inside: SectionNode[] }

/**
 * A composed card's sections as the tree they nest in: each one whose `in` names an earlier section's `id` goes inside
 * it, the rest at the top, all in the card's order. The host checks the nesting (three deep, ids earlier and unique);
 * an `in` that names no earlier section puts it at the top, as the host does.
 */
export function sectionTree(card: Card): SectionNode[] {
  const top: SectionNode[] = []
  const named = new Map<string, SectionNode>()
  for (const [index, section] of list(card.sections).entries()) {
    const node: SectionNode = { section, index, inside: [] }
    const parent = typeof section.in === 'string' ? named.get(section.in) : undefined
    ;(parent ? parent.inside : top).push(node)
    if (typeof section.id === 'string' && !named.has(section.id)) named.set(section.id, node)
  }
  return top
}

/** The host's file a card's image is (`MEDIA:<path>`), read through the dashboard; null for one on the web. */
export const hostImage = (url: unknown): string | null => /^MEDIA:(.+)$/.exec(text(url))?.[1] ?? null

/** An image on the web drawn here: only one on https. */
export const drawnImage = (url: unknown): boolean => /^https:\/\//i.test(text(url))

/** Whether a composed card's element shows anything (an icon, a divider or an empty text draws nothing to read). */
function shows(item: Record<string, unknown>): boolean {
  switch (item.kind) {
    case 'text':
    case 'badge':
      return text(item.text).trim() !== ''
    case 'metric':
      return text(item.value).trim() !== ''
    case 'image':
      return drawnImage(item.url) || hostImage(item.url) !== null
    case 'button':
      return drawnButton(item) || runButton(item) || speaks(item)
    case 'progress':
    case 'field':
      return true
    case 'chart':
      return strings((item.chart as Record<string, unknown> | undefined)?.labels).length > 0
    case 'table':
      return strings((item.table as Record<string, unknown> | undefined)?.columns).length > 0
    default:
      return false
  }
}

const object = (value: unknown): Record<string, unknown> | null => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
    } catch {
      return null
    }
  }
  return null
}

/** A ::conduit-board line or a stray directive left in the Markdown. */
const cleanMarkdown = (text: string) => text.replace(/^::conduit-board\{[^}]*\}\s*$/gm, '').trim()

/**
 * The board a finished `conduit_show` call showed, or null when it showed
 * none: a Markdown-only show, or an answer whose Markdown Hermes was told to
 * put in its reply, which would show twice.
 */
export function boardFrom(name: string, result: unknown, args: unknown): Board | null {
  if (name.toLowerCase() !== SHOW_TOOL) return null
  const answer = object(result)
  if (!answer) return null
  const given = Array.isArray(answer.cards) ? answer.cards : answer.ok === true ? object(args)?.cards : undefined
  const raw = Array.isArray(given) ? given : []
  if (!raw.length) return null
  const cards = raw.filter((card): card is Card => !!card && typeof card === 'object' && typeof (card as { type?: unknown }).type === 'string')
  const markdown = typeof answer.markdown === 'string' && answer.markdown.trim() ? cleanMarkdown(answer.markdown) : undefined
  const next = (Array.isArray(answer.next) ? answer.next : [])
    .map(item => (typeof item === 'string' ? item : typeof (item as { text?: unknown })?.text === 'string' ? (item as { text: string }).text : ''))
    .filter(Boolean)
    .slice(0, 4)
  const drawable = cards.length === raw.length && cards.every(drawnCard)
  if (!drawable && !markdown) return null
  const line = typeof answer.directive === 'string' ? /^::conduit-board\{\s*id="(cb-[0-9a-f]{12})"\s*\}$/.exec(answer.directive.trim())?.[1] : undefined
  const live = cards.map(card => (typeof card.live === 'string' && card.live ? card.live : null))
  return {
    cards: drawable ? cards : [],
    tabs: answer.layout === 'tabs' && cards.length > 1,
    next,
    markdown,
    ...(line ? { line } : {}),
    ...(live.some(Boolean) ? { live } : {})
  }
}

/**
 * The chat's rows with each live card drawn only at the last row that showed
 * its name, after the phone's RichCard.current (desktop#1405): a card shown
 * again under a `live` name brings the earlier one up to date, so the earlier
 * board leaves it out. A board left with nothing draws nothing; a board shown
 * as its Markdown is never cut, so it stays unless every card in it was
 * brought up to date. The same array when no live name was shown twice.
 */
export function withCurrentLiveCards<T extends { kind: string; key: string; board?: Board }>(items: readonly T[]): readonly T[] {
  const latest = new Map<string, string>()
  let repeated = false
  for (const item of items) {
    if (item.kind !== 'tool' || !item.board?.live) continue
    for (const name of item.board.live) {
      if (!name) continue
      if (latest.has(name) && latest.get(name) !== item.key) repeated = true
      latest.set(name, item.key)
    }
  }
  if (!repeated) return items
  const stale = (name: string | null, key: string) => !!name && latest.get(name) !== key
  return items.map(item => {
    const board = item.kind === 'tool' ? item.board : undefined
    if (!board?.live || !board.live.some(name => stale(name, item.key))) return item
    if (!board.cards.length) return board.live.every(name => stale(name, item.key)) ? { ...item, board: { ...board, markdown: undefined, next: [] } } : item
    const cards = board.cards.filter((_, index) => !stale(board.live![index] ?? null, item.key))
    const live = board.live.filter(name => !stale(name, item.key))
    return {
      ...item,
      // A board left with no cards draws nothing: its Markdown was the whole board's, the stale cards' too.
      board: {
        ...board,
        cards,
        tabs: board.tabs && cards.length > 1,
        next: cards.length ? board.next : [],
        markdown: cards.length ? board.markdown : undefined,
        ...(live.some(Boolean) ? { live } : { live: undefined })
      }
    }
  })
}

// Readers for a card's parts: the plugin normalized them, so these only keep the shape safe.

export const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')
export const list = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((v): v is Record<string, unknown> => !!v && typeof v === 'object') : []
export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(text) : [])
export const number = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

/** A progress row's share, 0 to 1. */
export function share(value: unknown, goal: unknown): number {
  const v = number(value) ?? 0
  const g = number(goal)
  if (!g || g <= 0) return Math.max(0, Math.min(1, v > 1 ? v / 100 : v))
  return Math.max(0, Math.min(1, v / g))
}

/** A contact card's person, after the phone's RichPerson. */
export interface Person {
  name: string
  detail?: string
  phone?: string
  email?: string
  url?: string
  address?: string
  note?: string
  /** A text Hermes wrote for the user to send them. */
  message?: string
  photo?: string
}

const trimmed = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

export function people(card: Card): Person[] {
  return list(card.people).flatMap(row => {
    const name = trimmed(row.name)
    if (!name) return []
    const photo = row.photo && typeof row.photo === 'object' ? trimmed((row.photo as Record<string, unknown>).url) : trimmed(row.photo)
    const web = (value: string | undefined) => (value && /^https?:\/\//i.test(value) ? value : undefined)
    return [
      {
        name,
        detail: trimmed(row.detail),
        phone: trimmed(row.phone),
        email: trimmed(row.email),
        url: web(trimmed(row.url)),
        address: trimmed(row.address),
        note: trimmed(row.note),
        message: trimmed(row.message),
        photo: web(photo)
      }
    ]
  })
}

/** The number to dial: its digits, with + when the number starts international. */
export function dialable(phone: string | undefined): string | undefined {
  if (!phone) return undefined
  const digits = phone.replace(/[^0-9]/g, '')
  if (!digits) return undefined
  const lead = phone.slice(0, phone.search(/[0-9]/))
  return lead.includes('+') ? `+${digits}` : digits
}

/** Where Send text sends: their number, or without one their email (iMessage). */
export const textRecipient = (person: Person) => dialable(person.phone) ?? person.email

/** Messages opened to a number or an email; nothing in the address can add a body. */
export const smsLink = (recipient: string) => `sms:${recipient.replace(/[^A-Za-z0-9@._+-]/g, c => encodeURIComponent(c))}`

/** The Email action's link, built so nothing in the address adds a header or a recipient. */
export const mailtoLink = (email: string) => `mailto:${email.replace(/[^A-Za-z0-9@._+-]/g, c => encodeURIComponent(c))}`
