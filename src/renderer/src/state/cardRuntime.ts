/**
 * An interactive card's code (hermes-conduit: Cards Hermes shows, stage 1b): a composed card with state and code
 * runs in the notifier's card runtime, one worker per card, inside a sandboxed frame that reaches nothing
 * (main/cardRuntime.ts). Each change the user makes goes to the card's worker, which answers the card as it should
 * now show; a worker that takes too long is stopped, and the card shows as it came, with its code off. What it
 * answers is untrusted: only the values its binds may set are taken, at the places they were, checked as the host
 * checks a card. The card's state is saved on the host once the user stops (a second after the last change), so
 * every Conduit draws the card as they left it and Hermes hears it at the next turn; never a save per frame
 * (Eric, 2026-12-19).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { shownHostHttp } from '../gateway'
import { list, plainMessage, text, type Card } from './boards'
import { CARD_STATE_PATH, type CardChat } from './cardActions'

export const CARD_FRAME_URL = 'conduit-card://runtime/frame.html'
/** How long the frame itself may take to load, before any card's own time counts. */
export const FRAME_MS = 5000
/** How long a card's worker may take to start and draw it, and to answer one change. */
export const LOAD_MS = 2000
export const EVENT_MS = 500
/** How long after the last change a card's state is saved on the host. */
export const SAVE_AFTER_MS = 1000

/** A card with state or code runs in the runtime; any other is drawn as it came. */
export const runsCode = (card: Card): boolean => 'state' in card || 'code' in card

// --- The frame --------------------------------------------------------------------------------------------------

type Reply = { answer?: Record<string, unknown>; failed?: boolean }
let frame: { window: Promise<Window> } | null = null
const replies = new Map<string, (reply: Reply) => void>()

/** The frame's answers: each to its card's worker. The frame says once that it's ready. */
function listen(source: () => Window | null, ready: (target: Window) => void) {
  window.addEventListener('message', event => {
    const target = source()
    if (!target || event.source !== target) return
    const data = event.data as { conduitCardReady?: unknown; conduitCardAnswer?: { card?: unknown } & Reply } | null
    if (data?.conduitCardReady === true) ready(target)
    const answer = data?.conduitCardAnswer
    if (answer && typeof answer.card === 'string') replies.get(answer.card)?.(answer)
  })
}

function runtimeWindow(): Promise<Window> {
  if (frame) return frame.window
  const element = document.createElement('iframe')
  element.setAttribute('sandbox', 'allow-scripts')
  element.setAttribute('aria-hidden', 'true')
  element.tabIndex = -1
  element.style.display = 'none'
  element.src = CARD_FRAME_URL
  frame = { window: new Promise<Window>(resolve => listen(() => element.contentWindow, resolve)) }
  document.body.appendChild(element)
  return frame.window
}

/** Tests play the frame themselves: a page here can't load it. */
export function useCardFrameForTests(target: Window) {
  frame = { window: Promise.resolve(target) }
  listen(() => target, () => undefined)
}

class Stopped extends Error {}

/** One card's worker: asked one thing at a time, in order; stopped when it takes too long or fails. */
class CardWorker {
  private readonly card = crypto.randomUUID()
  private next = 0
  private queue: Promise<unknown> = Promise.resolve()
  stopped = false

  /** Asks the worker, after everything asked before; a message given as a promise holds the asks after it until it's ready. */
  ask(message: Record<string, unknown> | Promise<Record<string, unknown>>, ms: number): Promise<Record<string, unknown>> {
    const run = async () => {
      const ready = await message
      if (this.stopped) throw new Stopped()
      // The time counts once the message is ready (a load's saved state read has its own limit) and the frame is up:
      // the first card isn't charged for the frame's start, and a frame that never loads still stops the card.
      let waited = 0
      const target = await Promise.race([runtimeWindow(), new Promise<null>(resolve => (waited = window.setTimeout(() => resolve(null), FRAME_MS)))])
      window.clearTimeout(waited)
      if (!target || this.stopped) {
        this.stop()
        throw new Stopped()
      }
      const id = ++this.next
      return new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = window.setTimeout(() => {
          this.stop()
          reject(new Stopped())
        }, ms)
        replies.set(this.card, reply => {
          if (reply.failed) {
            window.clearTimeout(timer)
            this.stopped = true
            replies.delete(this.card)
            return reject(new Stopped())
          }
          if (reply.answer?.id !== id) return
          window.clearTimeout(timer)
          resolve(reply.answer)
        })
        target.postMessage({ conduitCard: { card: this.card, message: { ...ready, id } } }, '*')
      })
    }
    const answer = this.queue.then(run, run)
    this.queue = answer.catch(() => undefined)
    return answer
  }

  stop() {
    if (this.stopped) return
    this.stopped = true
    replies.delete(this.card)
    void frame?.window.then(target => target.postMessage({ conduitCard: { card: this.card, op: 'stop' } }, '*'))
  }
}

// --- What the runtime may change --------------------------------------------------------------------------------

const LIMITS: Record<string, number> = { text: 500, value: 2000, change: 40, label: 80, target: 1000 }
const TONES = new Set(['neutral', 'accent', 'good', 'warning', 'bad'])
const HIDDEN = /[\u202A-\u202E\u2066-\u2069\u200B\u2060\uFEFF]/g

/** card_schema.clean_text: control characters become spaces, the hidden ones go. */
// eslint-disable-next-line no-control-regex
export const cleanText = (words: string): string => words.replace(/[\u0000-\u001F\u007F-\u009F]/g, ' ').replace(HIDDEN, '')

/** What a text field shows: its line breaks and the spaces at its ends stay, as its user types them. */
// eslint-disable-next-line no-control-regex
const typedText = (words: string): string => words.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g, ' ').replace(HIDDEN, '')

/** The sizes card-schema.json gives a chart and a table. */
const DATA_LIMITS = { points: 60, label: 24, value: 1e12, rows: 50, cell: 80 }

/** The first `most` characters as the host counts them: an emoji is one, never half of one. */
const cut = (words: string, most: number): string => [...words].slice(0, most).join('')

const words = (value: unknown, most: number): string | null => (typeof value === 'string' ? cut(cleanText(value), most).trim() : null)

/** A chart's bound labels or values as the runtime worked them out, the rest as it came: one value for each label, or the whole chart as it came. */
function checkedChart(original: unknown, drawn: unknown, bound: Set<string>): unknown {
  const chart = (original ?? {}) as Record<string, unknown>
  const answer = (drawn && typeof drawn === 'object' ? drawn : {}) as Record<string, unknown>
  const series = list(chart.series)
  const lines = bound.has('values') ? list(answer.series) : series
  const given = bound.has('labels') ? answer.labels : chart.labels
  const labels = Array.isArray(given) ? given.map(label => words(label, DATA_LIMITS.label)) : []
  if (!labels.length || labels.length > DATA_LIMITS.points || labels.includes(null) || lines.length !== series.length) return original
  const values = lines.map(line => (Array.isArray(line.values) ? (line.values as unknown[]) : []))
  if (!values.every(line => line.length === labels.length && line.every(value => finite(value) && Math.abs(value) <= DATA_LIMITS.value))) return original
  return { ...chart, labels, series: series.map((line, at) => ({ ...line, values: values[at] })) }
}

/** A bound table's rows as the runtime worked them out, each as wide as the table, or the table as it came. */
function checkedTable(original: unknown, drawn: unknown): unknown {
  const table = (original ?? {}) as Record<string, unknown>
  const rows = (drawn && typeof drawn === 'object' ? (drawn as Record<string, unknown>) : {}).rows
  const width = Array.isArray(table.columns) ? table.columns.length : 0
  if (!Array.isArray(rows) || rows.length > DATA_LIMITS.rows) return original
  const kept = rows.map(row => (Array.isArray(row) ? row.map(cell => words(cell, DATA_LIMITS.cell)) : []))
  return kept.every(row => row.length === width && !row.includes(null)) ? { ...table, rows: kept } : original
}

/** An element as the runtime drew it, keeping only what the card's binds (and a field's value) may change, checked. */
function checkedElement(original: Record<string, unknown>, drawn: unknown): Record<string, unknown> {
  if (!drawn || typeof drawn !== 'object') return original
  const answer = drawn as Record<string, unknown>
  const out = { ...original }
  const bound = new Set(list(original.bind).map(bind => text(bind.to)))
  if (original.kind === 'field') bound.add('value')
  for (const key of bound) {
    const value = answer[key]
    if (key === 'labels' || key === 'values') {
      out.chart = checkedChart(original.chart, answer.chart, bound)
    } else if (key === 'rows') {
      out.table = checkedTable(original.table, answer.table)
    } else if (key === 'progress') {
      if (typeof value === 'number' && Number.isFinite(value)) out.progress = Math.min(1, Math.max(0, value))
    } else if (key === 'tone') {
      if (typeof value === 'string' && TONES.has(value)) out.tone = value
    } else if (key in LIMITS && typeof value === 'string') {
      const typing = key === 'value' && original.kind === 'field' && original.input === 'text'
      const words = typing ? cut(typedText(value), LIMITS[key]!) : cut(cleanText(value), LIMITS[key]!).trim()
      if (!words && key !== 'value') continue
      // A send's message and a tap's label are the user's own words: never a command, as the host checks.
      if (((key === 'target' && original.action === 'send') || (key === 'label' && original.action === 'tap')) && !plainMessage(words)) continue
      out[key] = words
    }
  }
  return out
}

/** The card as its code drew it: the card as it came, with each element's bound values from the runtime's answer. */
export function checkedCard(card: Card, drawn: unknown): Card {
  const answer = (drawn && typeof drawn === 'object' ? drawn : {}) as { sections?: unknown; actions?: unknown }
  const sections = Array.isArray(answer.sections) ? answer.sections : []
  const actions = Array.isArray(answer.actions) ? answer.actions : []
  const out: Card = { ...card }
  if (Array.isArray(card.sections)) {
    out.sections = list(card.sections).map((section, s) => {
      const items = list((sections[s] as { items?: unknown } | undefined)?.items)
      return { ...section, items: list(section.items).map((item, i) => checkedElement(item, items[i])) }
    })
  }
  if (Array.isArray(card.actions)) out.actions = list(card.actions).map((button, a) => checkedElement(button, actions[a]))
  return out
}

// --- The card's state on the host -------------------------------------------------------------------------------

const STATE_TYPES = ['number', 'text', 'on', 'numbers', 'texts'] as const
/** The runtime's caps on state values (runtime.js MAX_TEXT, MAX_NUMBERS, MAX_TEXTS, MAX_TEXTS_ITEM). */
const STATE_LIMITS = { text: 500, numbers: 200, texts: 100, textsItem: 200 }

/** The name the host keeps a card's state or ticks under: its live name, else its title, else `otherwise`. */
export function liveKey(card: Card, otherwise: string): string {
  for (const field of ['live', 'title'] as const) {
    const name = cut(cleanText(text(card[field])).trim(), 80).trimEnd()
    if (name) return name.toLowerCase()
  }
  return otherwise
}

/** card_state_store.card_key, as the host keeps it. */
export const cardStateKey = (card: Card): string => liveKey(card, 'card')

/** The card's declared state values and their types, in its order. */
const stateTypes = (card: Card): [string, string][] =>
  list(card.state).flatMap(entry => {
    const type = STATE_TYPES.find(name => name in entry)
    return typeof entry.name === 'string' && type ? [[entry.name, type] as [string, string]] : []
  })

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** The runtime's coerce: a value of its declared type, or nothing. The answer comes from the card's own worker, so it's checked. */
function coerced(type: string, value: unknown): unknown {
  switch (type) {
    case 'number':
      return finite(value) ? value : undefined
    case 'text':
      return typeof value === 'string' ? value.slice(0, STATE_LIMITS.text) : undefined
    case 'on':
      return typeof value === 'boolean' ? value : undefined
    case 'numbers':
      return Array.isArray(value) && value.slice(0, STATE_LIMITS.numbers).every(finite) ? value.slice(0, STATE_LIMITS.numbers) : undefined
    case 'texts': {
      if (!Array.isArray(value)) return undefined
      const texts = value.slice(0, STATE_LIMITS.texts)
      return texts.every(item => typeof item === 'string') ? texts.map(item => (item as string).slice(0, STATE_LIMITS.textsItem)) : undefined
    }
    default:
      return undefined
  }
}

/** The runtime's state in the card's own shape, as the host keeps it: `[{name, number|text|on|numbers|texts}]`. */
export function stateEntries(card: Card, state: unknown): Record<string, unknown>[] {
  const values = (state && typeof state === 'object' ? state : {}) as Record<string, unknown>
  return stateTypes(card).flatMap(([name, type]) => {
    const value = name in values ? coerced(type, values[name]) : undefined
    return value === undefined ? [] : [{ name, [type]: value }]
  })
}

/** A state the host kept, as the runtime takes it: by name. */
export function savedState(entries: unknown): Record<string, unknown> {
  const saved: Record<string, unknown> = {}
  for (const entry of list(entries)) {
    const type = STATE_TYPES.find(name => name in entry)
    if (typeof entry.name === 'string' && type) saved[entry.name] = entry[type]
  }
  return saved
}

const query = (chat: CardChat) => {
  const params = new URLSearchParams({ profile: chat.profile })
  for (const id of chat.sessionIds.slice(0, 4)) params.append('session', id)
  return `${CARD_STATE_PATH}?${params.toString()}`
}

/** What the host kept for a card: its saved state (none kept), or unread when the host didn't answer. */
type KeptRead = { saved?: Record<string, unknown>; unread: boolean }

async function readSaved(card: Card, chat: CardChat | null): Promise<KeptRead> {
  if (!chat?.states || stateTypes(card).length === 0) return { unread: false }
  try {
    if (chat.page) {
      const kept = await chat.page.read()
      return { saved: kept === undefined ? undefined : savedState(kept), unread: false }
    }
    const answer = (await shownHostHttp(chat.host)('GET', query(chat), undefined, 5000)) as { states?: unknown } | null
    const states = answer?.states
    if (!states || typeof states !== 'object') return { unread: true }
    const kept = (states as Record<string, unknown>)[cardStateKey(card)]
    return { saved: kept === undefined ? undefined : savedState(kept), unread: false }
  } catch {
    return { unread: true }
  }
}

/** Saves one card's state on the chat's dashboard; false when it didn't reach the host. */
async function save(card: Card, chat: CardChat, state: unknown): Promise<boolean> {
  if (chat.page) return chat.page.save(stateEntries(card, state)).catch(() => false)
  const body = { sessions: chat.sessionIds.slice(0, 4), key: cardStateKey(card), title: text(card.title), state: stateEntries(card, state) }
  try {
    await shownHostHttp(chat.host)('POST', `${CARD_STATE_PATH}?${new URLSearchParams({ profile: chat.profile }).toString()}`, body)
    return true
  } catch {
    return false
  }
}

/**
 * One card's saves, as the phone makes them (CardStateSaver): the newest state a second after the last change, one
 * save at a time, never what the host already keeps. A failed save goes again with the next change or when the card
 * goes, never in a loop.
 */
export class CardStateSaver {
  private waiting: { state: unknown; written: string } | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private due = false
  private inFlight = false

  constructor(
    private readonly post: (state: unknown) => Promise<boolean>,
    private kept: string | null,
    private readonly after = SAVE_AFTER_MS
  ) {}

  /** Nothing here waits to reach the host, or is on its way. */
  get isSettled(): boolean {
    return !this.waiting && !this.inFlight
  }

  /** The newest state to keep (`written` is its entries written out); saved a second from now. */
  want(state: unknown, written: string): void {
    this.clearTimer()
    this.due = false
    // Back to what's kept, with nothing on its way that would undo it.
    if (written === this.kept && !this.inFlight) {
      this.waiting = null
      return
    }
    this.waiting = { state, written }
    this.timer = setTimeout(() => {
      this.timer = null
      this.due = true
      this.send()
    }, this.after)
  }

  /** The card goes: what waits is sent now (after one on its way). */
  flush(): void {
    this.clearTimer()
    this.due = true
    this.send()
  }

  private clearTimer() {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private send() {
    const next = this.waiting
    if (!this.due || this.inFlight || !next) return
    this.waiting = null
    this.due = false
    this.inFlight = true
    void this.post(next.state).catch(() => false).then(saved => {
      this.inFlight = false
      let requeued = false
      if (saved) this.kept = next.written
      else if (!this.waiting) {
        this.waiting = next
        requeued = true
      }
      if (this.waiting?.written === this.kept) this.waiting = null
      // A newer state whose second is already up goes now.
      if (!requeued && this.timer === null && this.waiting) this.due = true
      this.send()
    })
  }
}

// --- A card on screen -------------------------------------------------------------------------------------------

/** An answer the runtime drew: a card and its state. One with only errors (nothing loaded yet) changes nothing. */
const drawnBy = (answer: Record<string, unknown>): boolean =>
  !!answer.card && typeof answer.card === 'object' && !!answer.state && typeof answer.state === 'object'

export interface CardProgram {
  /** The card as its code draws it now; null while it starts. */
  drawn: Card | null
  /** The code stopped (it took too long, or failed): the card shows as it came, its run buttons off. */
  stopped: boolean
  /** A field's new value, at its place in the card ("sections.0.items.1"); done once the card answered it. */
  change: (path: string, value: string) => Promise<void>
  /** A run button tapped, at its place ("actions.0"). */
  run: (path: string) => Promise<void>
}

/** A field moved or a button tapped, until the card's code has answered it. */
interface PendingEvent {
  event: Record<string, unknown>
  done: () => void
}

/** These state values as the card starts them, written out: a tool's answers, for telling a new one. */
const startsOf = (card: Card, names: string[]): Record<string, string> =>
  Object.fromEntries(list(card.state).flatMap(entry => (names.includes(text(entry.name)) ? [[text(entry.name), JSON.stringify(entry)]] : [])))

/** A state without the values of these names. */
const without = (state: Record<string, unknown>, names: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(state).filter(([name]) => !names.includes(name)))

/** A card with what its user put in the fields no state value holds, taken from the card drawn before it, by the field's id. */
function withFieldsFrom(card: Card, before: Card): Card {
  const values = new Map(
    list(before.sections)
      .flatMap(section => list(section.items))
      .filter(item => item.kind === 'field' && typeof item.value === 'string')
      .map(item => [item.id, item.value])
  )
  return {
    ...card,
    sections: list(card.sections).map(section => ({
      ...section,
      items: list(section.items).map(item =>
        item.kind === 'field' && values.has(item.id) && !list(item.bind).some(bind => bind.to === 'value') ? { ...item, value: values.get(item.id) } : item
      )
    }))
  }
}

/**
 * Runs a card's code while it's on screen, in this chat, saving its state on the chat's dashboard. A `growing` card
 * (one a reply is still writing) that changes goes on from the values it holds, shows as it was until the new one is
 * drawn, and hears again what its old code hadn't answered: a place in it never moves as more is written. Any other
 * changed card starts over. `filled` names the values a tool's answer gives the card (replyCards.ts): what was saved
 * or held for one never sets it back.
 */
export function useCardProgram(card: Card, chat: CardChat | null, growing = false, filled: string[] = []): CardProgram {
  const [drawn, setDrawn] = useState<Card | null>(null)
  const [stopped, setStopped] = useState(false)
  const worker = useRef<CardWorker | null>(null)
  const saver = useRef<CardStateSaver | null>(null)
  // What the card last drew, for the card it grows into.
  const held = useRef<{ chatKey: string | null; names: string; unread: boolean; drawn: Card; state: Record<string, unknown>; gives: Record<string, string> } | null>(null)
  const chatKey = chat ? `${chat.chat}\u0000${chat.states}` : null
  const pending = useRef<{ chatKey: string | null; events: PendingEvent[] }>({ chatKey, events: [] })
  const drawing = useRef(card)
  // Asks the card's code about an event, on the worker it runs in now.
  const post = useRef<(entry: PendingEvent) => void>(() => undefined)

  useEffect(() => {
    let live = true
    const running = new CardWorker()
    worker.current = running
    const sameKey = cardStateKey(drawing.current) === cardStateKey(card)
    drawing.current = card
    const names = stateTypes(card).join('\n')
    const before = growing && held.current?.chatKey === chatKey ? held.current : null
    if (!before) {
      held.current = null
      setDrawn(null)
    }
    setStopped(false)
    const failed = () => {
      if (!live) return
      setStopped(true)
      setDrawn(card)
    }
    // A growing card's change on its way to the host still goes a second after the last one, and again if it fails.
    if (!before || !sameKey || saver.current?.isSettled) {
      saver.current?.flush()
      saver.current = null
    }
    let unread = false
    // A tool's answer wins over what the card held when it came, and over what the host kept; not over what the user set since.
    const gives = startsOf(card, filled)
    const given = filled.filter(name => !before || before.gives[name] === undefined || before.gives[name] !== gives[name])
    // The load is asked first, so a change made while the saved state is read waits for it.
    // A card that grew with the same values has what the host kept already.
    const read = before && before.names === names ? Promise.resolve<KeptRead>({ unread: before.unread }) : readSaved(card, chat)
    const loading = read.then(kept => {
      unread = kept.unread
      if (!before) return { op: 'load', card, saved: kept.saved && without(kept.saved, filled) }
      return { op: 'load', card: withFieldsFrom(card, before.drawn), saved: { ...without(kept.saved ?? {}, filled), ...without(before.state, given) } }
    })
    running.ask(loading, LOAD_MS).then(answer => {
      if (!live) return
      if (!drawnBy(answer)) {
        running.stop()
        return failed()
      }
      const shown = checkedCard(card, answer.card)
      held.current = { chatKey, names, unread, drawn: shown, state: answer.state as Record<string, unknown>, gives }
      setDrawn(shown)
      // The values it starts with are kept already, or the card's own: only the user's changes are saved. A save
      // replaces the card's whole state on the host, so a card whose kept state couldn't be read saves nothing:
      // its first change would put every untouched field back to its default.
      if (unread) saver.current = null
      // A change still on its way to the host goes with this card's values, so one a tool has since given isn't set back.
      else if (saver.current) saver.current.want(answer.state, JSON.stringify(stateEntries(card, answer.state)))
      else if (chat?.states) {
        saver.current = new CardStateSaver(state => save(drawing.current, chat, state), JSON.stringify(stateEntries(card, answer.state)))
      }
    }, failed)
    // The card's code hears of an event; its answer counts only while this is still the card on screen.
    post.current = entry => {
      const settled = () => {
        pending.current.events = pending.current.events.filter(other => other !== entry)
        entry.done()
      }
      if (running.stopped) return settled()
      running.ask({ op: 'event', event: entry.event }, EVENT_MS).then(
        answer => {
          if (worker.current !== running) return
          if (drawnBy(answer)) {
            const shown = checkedCard(card, answer.card)
            if (held.current) held.current = { ...held.current, drawn: shown, state: answer.state as Record<string, unknown> }
            setDrawn(shown)
            saver.current?.want(answer.state, JSON.stringify(stateEntries(card, answer.state)))
          }
          settled()
        },
        () => {
          if (worker.current !== running) return
          setStopped(true)
          setDrawn(card)
          settled()
        }
      )
    }
    const { chatKey: heardIn, events } = pending.current
    const again = growing && heardIn === chatKey
    pending.current = { chatKey, events: again ? events : [] }
    for (const entry of events) {
      if (again) post.current(entry)
      else entry.done()
    }
    return () => {
      live = false
      running.stop()
      if (growing) return
      saver.current?.flush()
      saver.current = null
    }
    // The chat's context changes as Hermes works; the card starts again only when it or the chat does.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card, chatKey])

  useEffect(() => () => saver.current?.flush(), [])

  return useMemo(() => {
    const send = (event: Record<string, unknown>) =>
      new Promise<void>(done => {
        const entry = { event, done }
        pending.current.events.push(entry)
        post.current(entry)
      })
    return {
      drawn,
      stopped,
      change: (path, value) => send({ path, value }),
      run: path => send({ path })
    }
  }, [drawn, stopped])
}
