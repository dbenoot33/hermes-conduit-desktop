/**
 * A composed card's fields and its send and tap buttons, after the phone's
 * RichComposedCard (hermes-conduit issue 1946). A send button sends its
 * text as the user's message. A tap goes to the plugin's /boards/taps on the
 * chat's own profile, then the user's message about it goes, and Hermes
 * hears the card as the user saw it and the fields as they left them. A tap
 * is the user's OK for exactly what the card showed (Eric, 2026-11-07).
 *
 * Both go only from the open chat while Hermes is free and the composer
 * holds no draft, as the board's follow-ups do: the message goes in the
 * draft's place. A tap whose message can't go any more (the chat changed, a
 * draft was typed while it was on its way) is forgotten on the host, so no
 * later message that starts with its label hears it.
 */
import { createContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { gateway, keptGateway, shownHostHttp } from '../gateway'
import { list, plainMessage, text, type Card } from './boards'
import { REPLY_CARDS_CAPABILITY } from './replyCards'
import { CARD_EXPORT_CAPABILITY } from './cardExport'
import { CARD_PAGES_CAPABILITY } from './livePages'
import { REVIEW_ACTION, forgetReviews, type ReviewTap } from './reviewCards'

export { plainMessage }
import { STATUS_PATH, askAgainMs, askPluginStatus, onPluginStatusRead } from './plugin'

export const TAPS_PATH = '/api/plugins/conduit_push/boards/taps'
/** POST /boards/taps (plugin 0.112+). */
export const TAPS_CAPABILITY = 'card-taps'
/** DELETE /boards/taps?id= (plugin 0.140.2+). */
export const TAP_DROP_CAPABILITY = 'card-tap-drop'
export const CARD_STATE_CAPABILITY = 'card-state'
/** GET and POST /boards/checklists (state/checklists.ts). */
export const CHECKLISTS_CAPABILITY = 'board-checklists'
export const CARD_STATE_PATH = '/api/plugins/conduit_push/boards/card-state'
/** What the host keeps of a text field's value (the plugin's MAX_VALUE_CHARS). */
export const MAX_FIELD_TEXT = 2000
/** The field inputs drawn here; the rest leave the card to its Markdown. */
export const FIELD_INPUTS = new Set(['text', 'choice', 'toggle', 'date', 'number', 'slider', 'stepper', 'segmented'])
/** The inputs that hold a number: a slider and a stepper keep theirs in range as they're moved. */
const NUMERIC = new Set(['number', 'slider', 'stepper'])
/** How long a sent tap shows Sent, unless Hermes shows the card again first. */
export const TAP_HOLD_MS = 120_000

/** The open chat as its cards know it. */
export interface CardChat {
  /** The chat's dashboard, profile and ids, as one string: a card's taps and field values are the chat's own. */
  chat: string
  /** The dashboard the chat is on: a tap posts there and only there. */
  host: string
  profile: string
  /** The ids Hermes knows the chat by, which hear the tap (the host keeps up to four). */
  sessionIds: string[]
  /** Whether a send or tap may go now: connected, Hermes free, the composer empty. */
  canSend: boolean
  /** The plugin takes taps (`card-taps`); without it a card's tap buttons aren't drawn. */
  taps: boolean
  /** The plugin forgets a tap whose message didn't go (`card-tap-drop`). */
  drops: boolean
  /** The plugin keeps an interactive card's state (`card-state`), so every Conduit draws it as the user left it. */
  states: boolean
  /** The plugin keeps a checklist's ticks (`board-checklists`); without it a chat's checklist can't be ticked. */
  checklists?: boolean
  /** The plugin compiles the cards a reply writes (`ui-cards`, replyCards.ts); null until it has said. */
  written: boolean | null
  /** The plugin keeps a reply's card as a Live Page (`card-pages`). */
  keeps?: boolean
  /** The plugin gives a card out as text and CSV (`card-export`). */
  exports?: boolean
  /** A kept card's page, in place of a chat: its state is the page's, and it sends and taps nowhere. */
  page?: PageState
  /** Sends a message as the user's own, as a board's follow-up does: false when it didn't go. */
  send: (text: string) => Promise<boolean>
  /** The chat as it is now, read when a tap's answer lands; null once the chat's window page is gone. */
  latest: () => { chat: string; canSend: boolean } | null
}

/** What the user set in a kept card, as its page keeps it (`{name, number|text|on|numbers|texts}`). */
export interface PageState {
  read: () => Promise<unknown>
  /** False when it didn't reach the host. An older version's saves go nowhere and say true. */
  save: (state: unknown) => Promise<boolean>
}

/** Where a card can send and tap from; left out (null) where only open and copy work. */
export const CardChatContext = createContext<CardChat | null>(null)

/** The open chat's CardChat, its `latest` reading the newest values given. */
export function useCardChat(given: Omit<CardChat, 'chat' | 'latest'> | null): CardChat | null {
  const chat = given ? [given.host, given.profile, ...given.sessionIds].join('\u001F') : ''
  const now = useRef<{ chat: string; canSend: boolean } | null>(null)
  const gone = useRef(false)
  now.current = given && !gone.current ? { chat, canSend: given.canSend } : null
  // A dashboard switch unmounts the page: a tap landing after it finds no chat to send from.
  useEffect(() => {
    gone.current = false
    return () => {
      gone.current = true
      now.current = null
    }
  }, [])
  const latest = useMemo(() => () => now.current, [])
  return useMemo(
    () => (given ? { ...given, chat, latest } : null),
    // `send` is read through the given object each time the chat or its gate changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat, given?.canSend, given?.taps, given?.drops, given?.states, given?.checklists, given?.written, given?.keeps, given?.exports, given?.send, latest]
  )
}

/** Whether this dashboard's plugin takes taps and forgets the ones whose message didn't go; asked again when it couldn't tell. */
export function useCardTapCapabilities(connected: boolean, host: string | undefined): { taps: boolean; drops: boolean; states: boolean; checklists: boolean; written: boolean | null; keeps: boolean; exports: boolean } {
  const [served, setServed] = useState<{ host: string | undefined; taps: boolean; drops: boolean; states: boolean; checklists: boolean; written: boolean; keeps: boolean; exports: boolean } | null>(null)
  useEffect(() => {
    if (!connected) return
    let live = true
    let timer: number | undefined
    // The version this host's plugin had when last asked: a read reporting another one asks again.
    let loaded: string | null = null
    // This hook's own read tells the listeners too, before its answer comes back here: that one asks nothing again.
    let asking = false
    // The versions reads reported while this hook's read was out: one its answer doesn't match asks again.
    const heard = new Set<string | null>()
    const read = (attempt: number) => {
      asking = true
      heard.clear()
      void askPluginStatus(() => gateway.http('GET', STATUS_PATH)).then(status => {
        asking = false
        if (!live) return
        if (!status) return void (timer = window.setTimeout(() => read(attempt + 1), askAgainMs(attempt)))
        loaded = status.state === 'reported' ? status.loadedVersion : null
        const has = (capability: string) => status.state === 'reported' && status.capabilities.includes(capability)
        setServed({ host, taps: has(TAPS_CAPABILITY), drops: has(TAP_DROP_CAPABILITY), states: has(CARD_STATE_CAPABILITY), checklists: has(CHECKLISTS_CAPABILITY), written: has(REPLY_CARDS_CAPABILITY), keeps: has(CARD_PAGES_CAPABILITY), exports: has(CARD_EXPORT_CAPABILITY) })
        if ([...heard].some(version => version !== loaded)) read(0)
      })
    }
    read(0)
    // A plugin updated on this host is asked about again once it loads (another dashboard's reads go elsewhere).
    const stop = onPluginStatusRead(status => {
      if (asking) return void heard.add(status.loadedVersion)
      if (!live || status.loadedVersion === loaded) return
      loaded = status.loadedVersion
      window.clearTimeout(timer)
      read(0)
    })
    return () => {
      live = false
      window.clearTimeout(timer)
      stop()
      // A dropped connection asks again when it's back.
      setServed(null)
    }
  }, [connected, host])
  return served && served.host === host ? { taps: served.taps, drops: served.drops, states: served.states, checklists: served.checklists, written: served.written, keeps: served.keeps, exports: served.exports } : { taps: false, drops: false, states: false, checklists: false, written: null, keeps: false, exports: false }
}

/** The message the user sends with a tap: what they tapped and on what, the title only while it stays a plain message. */
export function tapMessage(label: string, title: string | undefined): string {
  if (!title) return label
  const both = `${label} · ${title}`
  return plainMessage(both) ? both : label
}

export type Field = Record<string, unknown>

/**
 * What a field starts with: a toggle off; a slider or a stepper at its min, or 0 (within its max); a date with no day
 * holds none, so a tap never sends a day the user didn't pick.
 */
export function startingValue(field: Field): string {
  if (typeof field.value === 'string') return field.value
  if (field.input === 'toggle') return 'off'
  if (field.input === 'slider' || field.input === 'stepper') {
    const min = typeof field.min === 'number' ? field.min : 0
    return String(typeof field.max === 'number' ? Math.min(min, field.max) : min)
  }
  return ''
}

const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/

/**
 * A number field's text as the schema writes it (a comma, as some keyboards type it, read as the decimal point), or
 * null when it isn't a number within min and max, which the host would drop. Left empty, it's empty.
 */
export function numberText(field: Field, value: string): string | null {
  const written = value.trim().replace(/,/g, '.')
  if (!written) return ''
  if (!NUMBER.test(written)) return null
  const number = Number(written)
  if (typeof field.min === 'number' && number < field.min) return null
  if (typeof field.max === 'number' && number > field.max) return null
  return written
}

/** The range a number field takes, for the hint under one that's out of it. */
export function numberRange(field: Field): string {
  const min = typeof field.min === 'number' ? String(field.min) : null
  const max = typeof field.max === 'number' ? String(field.max) : null
  if (min && max) return `${min} – ${max}`
  if (min) return `≥ ${min}`
  if (max) return `≤ ${max}`
  return '123'
}

/** A card's fields, in their order. */
export const cardFields = (card: Card): Field[] =>
  list(card.sections)
    .flatMap(section => list(section.items))
    .filter(item => item.kind === 'field' && typeof item.id === 'string')

/** The card's fields as the user left them, each from its starting value; a number as the schema writes it. */
export function fieldValues(card: Card, values: Record<string, string>): Record<string, string> {
  const all: Record<string, string> = {}
  for (const field of cardFields(card)) {
    const id = text(field.id)
    const value = values[id] ?? startingValue(field)
    all[id] = NUMERIC.has(text(field.input)) ? (numberText(field, value) ?? value) : value
  }
  return all
}

/** Whether every number field holds a number in range: a tap sends the fields as shown, so it waits for one. */
export const numbersFit = (card: Card, values: Record<string, string>): boolean =>
  cardFields(card).every(field => !NUMERIC.has(text(field.input)) || numberText(field, values[text(field.id)] ?? startingValue(field)) !== null)

// --- What's kept while the window is open ------------------------------------------------

const cardKey = (card: Card) => JSON.stringify(card)
const MAX_KEPT_CARDS = 50
let keptFields: { card: string; chat: string; values: Record<string, string> }[] = []

/** A card's field values as the user left them in this chat, while the window is open: a changed card starts over. */
export function keptFieldValues(card: Card, chat: string | null): Record<string, string> | null {
  if (!chat) return null
  const key = cardKey(card)
  return keptFields.findLast(entry => entry.card === key && entry.chat === chat)?.values ?? null
}

export function keepFieldValues(card: Card, chat: string | null, values: Record<string, string>) {
  if (!chat) return
  const key = cardKey(card)
  keptFields = [...keptFields.filter(entry => !(entry.card === key && entry.chat === chat)), { card: key, chat, values }].slice(-MAX_KEPT_CARDS)
}

/** A dashboard signed out or removed takes its chats' kept field values, unsent review marks and taps with it. */
export function forgetCardState(hosts: readonly string[]) {
  const kept = (chat: string) => hosts.includes(chat.split('\u001F')[0]!)
  keptFields = keptFields.filter(entry => kept(entry.chat))
  forgetReviews(hosts)
  taps = Object.fromEntries(Object.entries(taps).filter(([key]) => kept(key.split('\u0000')[0]!)))
  tapListeners.forEach(listener => listener())
}

export type TapState = 'sending' | 'sent'
let taps: Record<string, { state: TapState; at: number }> = {}
const tapListeners = new Set<() => void>()

/** A button on a card in a chat: the same card in another chat wasn't tapped. */
export const tapKey = (card: Card, button: string, chat: string) => `${chat}\u0000${cardKey(card)}\u0000${button}`

/** A tap on its way keeps its spinner however slow; a sent one shows Sent for two minutes. */
export function tapState(key: string, now = Date.now()): TapState | null {
  const tap = taps[key]
  return tap && (tap.state === 'sending' || now - tap.at < TAP_HOLD_MS) ? tap.state : null
}

export function setTapState(key: string, state: TapState | null) {
  const now = Date.now()
  taps = Object.fromEntries(Object.entries(taps).filter(([, tap]) => tap.state === 'sending' || now - tap.at < TAP_HOLD_MS))
  if (state) {
    taps[key] = { state, at: now }
    // Nothing else may redraw the button when the hold passes.
    if (state === 'sent') setTimeout(() => tapListeners.forEach(listener => listener()), TAP_HOLD_MS + 500)
  } else delete taps[key]
  tapListeners.forEach(listener => listener())
}

const subscribeTaps = (listener: () => void) => {
  tapListeners.add(listener)
  return () => {
    tapListeners.delete(listener)
  }
}
let tapsVersion = 0
tapListeners.add(() => tapsVersion++)

/** Redraws when a tap's state changes. */
export function useTapStates(): number {
  return useSyncExternalStore(subscribeTaps, () => tapsVersion, () => tapsVersion)
}

const withProfile = (path: string, profile: string, more: Record<string, string> = {}) =>
  `${path}?${new URLSearchParams({ profile, ...more }).toString()}`

/** How long a tap's drop keeps trying the kept connection after a switch, while it's still opening. */
export const DROP_RETRY_MS = [500, 1000, 2000, 4000, 8000]

/**
 * Forgets a tap on the dashboard it went to: the shown one, or after a switch that one's kept connection (main lets
 * exactly this change through, keptTapDropWritable), tried again while that connection is still opening.
 */
async function dropTap(host: string, path: string, waits: readonly number[] = DROP_RETRY_MS): Promise<void> {
  for (const wait of [0, ...waits]) {
    if (wait) await new Promise(resolve => setTimeout(resolve, wait))
    // Shown again, or never switched away (a failure that passed): the pinned call; else the kept connection.
    for (const http of [shownHostHttp(host), keptGateway(host).http]) {
      try {
        return void (await http('DELETE', path))
      } catch {
        // Another dashboard is shown, or the kept connection is still opening.
      }
    }
  }
}

/** Why a tap's message didn't go: the tap never reached the host, or it did but its message couldn't go after it. */
export class TapNotSent extends Error {
  constructor(readonly reached: boolean) {
    super(reached ? 'The tap reached Hermes, but its message could not go.' : 'The tap did not reach Hermes.')
  }
}

/**
 * Posts a tap's body to the chat's own dashboard (refused once another is shown) and sends the
 * user's message about it. When the message can't go any more (the chat changed, a draft was typed,
 * the dashboard switched, the send failed), the tap is forgotten on the host where it can be, so no
 * later message hears it, and this throws.
 */
async function postTap(context: CardChat, body: Record<string, unknown>, message: string): Promise<void> {
  const post = shownHostHttp(context.host)
  let answer: { id?: unknown } | null
  try {
    answer = (await post('POST', withProfile(TAPS_PATH, context.profile), body)) as { id?: unknown } | null
  } catch {
    throw new TapNotSent(false)
  }
  const now = context.latest()
  const sent = !!now && now.chat === context.chat && now.canSend && (await context.send(message).catch(() => false))
  if (sent) return
  if (context.drops && typeof answer?.id === 'string') await dropTap(context.host, withProfile(TAPS_PATH, context.profile, { id: answer.id }))
  throw new TapNotSent(true)
}

/** A tap button on a composed card, after the phone's RichCardButtonRow: its id, the fields as the user left them, and the message. */
export async function sendTap(context: CardChat, card: Card, button: string, values: Record<string, string>, message: string): Promise<void> {
  await postTap(context, { card, action: button, values, sessions: context.sessionIds.slice(0, 4) }, message)
}

/**
 * A review card's marks: a tap with action "review" carrying the marks, then the user's message about
 * them, as a tap button does. The plugin checks the marks against the round it keeps and saves them;
 * the message's label is what it hears the tap by.
 */
export async function sendReviewTap(context: CardChat, card: Card, review: ReviewTap, message: string): Promise<void> {
  await postTap(context, { card, action: REVIEW_ACTION, review, sessions: context.sessionIds.slice(0, 4) }, message)
}
