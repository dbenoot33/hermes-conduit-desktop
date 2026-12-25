/**
 * One guest turn's reply as the owner's envelopes place it (design: "No reply
 * is ever silently incomplete"). The same cases as Conduit on iPhone's
 * GuestTranscript.swift.
 *
 * Every envelope of a turn carries `n`, counted from 0 with no gaps across
 * stream batches, prompts, done parts and the failed close. Batches are placed
 * by `n`; one already placed is dropped; text after a gap is held, never
 * stitched across it. The close reconciles: the done text, joined from all its
 * parts, replaces whatever streamed, so a reply reads as finished only once
 * its whole text is in. No clock or I/O: the main process keeps one per turn
 * (guestSession.ts) and every window draws its snapshot.
 */

/** Silence this long (seconds) on an open turn with no open prompt asks for a sync. */
export const GUEST_SILENCE_S = 20

/** Owner history and local sends are timed by different clocks. */
export const PAGE_CLOCK_GRACE_S = 5

/** A reply can cross another user's message in a shared chat. A known text
 * must agree; an empty answer is matched by its files, which the owner offers
 * under one id each, and otherwise (e.g. a card) needs uninterrupted ordering. */
export function guestReplyAfter(messages: readonly { id: number; role: string; text: string; returnedAt?: number; retiredBy?: string; files?: readonly { file: string }[] }[],
  after: number, text: string, used: ReadonlySet<number>, gaps?: ReadonlySet<number>, requireFreshSince?: number, turn?: string,
  files: readonly { file: string }[] = []): number | undefined {
  if (!text && files.length && requireFreshSince === undefined) {
    const offers = (rows: readonly { file: string }[] = []) => [...new Set(rows.map(row => row.file))].sort().join()
    const same = messages.find(m => m.id > after && m.role === 'assistant' && !m.text && offers(m.files) === offers(files)
      && (!m.retiredBy || m.retiredBy === turn) && !used.has(m.id))
    if (same) return same.id
  }
  let interleaved = false
  for (const message of messages) {
    if (message.id <= after) continue
    if (message.role === 'user' || gaps?.has(message.id)) interleaved = true
    // A known text is attributed by its exact words and first receipt even
    // across another message or a page gap; an empty answer has no words to
    // attribute it, so a spanning read needs uninterrupted ordering.
    if (requireFreshSince !== undefined && interleaved && !text) return undefined
    if (message.role !== 'assistant') continue
    // A single read can span the question AND its exact answer. Receipt,
    // not request time, rules out an answer already visible before the send.
    if (requireFreshSince !== undefined && (message.returnedAt ?? -Infinity) < requireFreshSince) return undefined
    if ((!message.retiredBy || message.retiredBy === turn) && !used.has(message.id) && (text ? message.text === text : !interleaved && !message.text)) return message.id
    interleaved = true
  }
  return undefined
}

export interface LostTool { name: string; state: string }
export interface ToolStep { name: string; state: string }
export interface GuestPrompt { id: string; kind: string; text: string; choices: string[]; answered: string | null }

export type GuestTurnState =
  | { kind: 'arriving' }
  /** Asked after three times with no answer: the reply is being checked, never Retry yet. */
  | { kind: 'checking' }
  | { kind: 'done'; usage: unknown }
  | { kind: 'failed'; code: string; tools: LostTool[] | null }
  /** The owner's Hermes or plugin restarted mid-turn; its tools are sorted done, failed or unknown. */
  | { kind: 'lost'; tools: LostTool[] }

/** What a window draws for a turn. */
export interface GuestTurnSnapshot {
  turn: string
  text: string
  tools: ToolStep[]
  prompts: GuestPrompt[]
  openPrompt: GuestPrompt | null
  state: GuestTurnState
  /** The highest `n` placed with none missing before it: Check again asks from there. */
  lastContiguous: number
  /** The reply's files and cards, from its done's last part. */
  files: GuestFileRow[]
  cards: GuestCardsRow | null
}

export const isClosed = (state: GuestTurnState) => state.kind === 'done' || state.kind === 'failed' || state.kind === 'lost'

import { cardsRow, fileRows, type GuestCardsRow, type GuestFileRow } from './guestFiles'

type Json = Record<string, unknown>
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null)

export class GuestTranscript {
  state: GuestTurnState = { kind: 'arriving' }
  prompts: GuestPrompt[] = []
  private stream = new Map<number, Json[]>()
  private placed = new Set<number>()
  private doneParts = new Map<number, string>()
  private doneCount: number | null = null
  private doneUsage: unknown = null
  private doneText: string | null = null
  private doneFiles: GuestFileRow[] = []
  private doneCards: GuestCardsRow | null = null

  constructor(readonly turn: string) {}

  /** The highest n with every n from 0 to it placed, or -1. A sync asks for what comes after it. */
  get lastContiguousN(): number {
    let n = -1
    while (this.placed.has(n + 1)) n += 1
    return n
  }

  /** Something after a missing n has arrived. */
  get hasGap(): boolean {
    return Math.max(-1, ...this.placed) > this.lastContiguousN
  }

  private get contiguousItems(): Json[] {
    const items: Json[] = []
    for (let n = 0; n <= this.lastContiguousN; n += 1) items.push(...(this.stream.get(n) ?? []))
    return items
  }

  /** The reply's text: the done text once it's whole, else what streamed up to the first gap. */
  get text(): string {
    if (this.doneText !== null) return this.doneText
    return this.contiguousItems.map((item) => (item.t === 'delta' ? str(item.text) ?? '' : '')).join('')
  }

  /** Tool progress up to the first gap, one row per tool in the order each started. */
  get tools(): ToolStep[] {
    const steps: ToolStep[] = []
    for (const item of this.contiguousItems) {
      if (item.t !== 'tool') continue
      const name = str(item.name)
      const state = str(item.state)
      if (!name || !state) continue
      const open = state !== 'started' ? steps.findLastIndex((s) => s.name === name && s.state === 'started') : -1
      if (open >= 0) steps[open] = { name, state }
      else steps.push({ name, state })
    }
    return steps
  }

  /** The prompt still waiting for this computer's answer. */
  get openPrompt(): GuestPrompt | null {
    if (isClosed(this.state)) return null
    return [...this.prompts].reverse().find((p) => p.answered === null) ?? null
  }

  /** Whether to ask the owner where this turn stands (Recover or Reconnect). Times in seconds. */
  needsSync(now: number, lastHeard: number): boolean {
    if (isClosed(this.state)) return false
    if (this.hasGap || (this.doneCount !== null && this.doneText === null)) return true
    if (this.openPrompt) return false
    return now - lastHeard >= GUEST_SILENCE_S
  }

  /** Places one of the turn's envelopes. False when it was already placed, isn't this turn's, or doesn't read as its kind. */
  place(kind: string, body: Json): boolean {
    const n = int(body.n)
    if (body.turn !== this.turn || n === null || n < 0 || this.placed.has(n)) return false
    switch (kind) {
      case 'guest.stream': {
        if (!Array.isArray(body.items) || !body.items.length) return false
        this.stream.set(n, body.items.filter((i): i is Json => !!i && typeof i === 'object'))
        break
      }
      case 'guest.prompt': {
        const id = str(body.prompt)
        const promptKind = str(body.kind)
        const text = str(body.text)
        if (!id || !promptKind || text === null || !Array.isArray(body.choices)) return false
        const choices = body.choices.filter((c): c is string => typeof c === 'string')
        if (!this.prompts.some((p) => p.id === id)) this.prompts.push({ id, kind: promptKind, text, choices, answered: null })
        break
      }
      case 'guest.done': {
        const text = str(body.text)
        if (text === null) return false
        const part = int(body.part) ?? 0
        const parts = int(body.parts) ?? 1
        if (parts < 1 || part < 0 || part >= parts || (this.doneCount !== null && this.doneCount !== parts)) return false
        this.doneCount = parts
        this.doneParts.set(part, text)
        if (body.usage !== undefined) this.doneUsage = body.usage
        // The owner puts a close's files and cards on its last part only.
        if (part === parts - 1) {
          this.doneFiles = fileRows(body.files)
          this.doneCards = cardsRow(body.cards)
        }
        if (this.doneParts.size === parts && !isClosed(this.state)) {
          this.doneText = Array.from({ length: parts }, (_, i) => this.doneParts.get(i) ?? '').join('')
          this.state = { kind: 'done', usage: this.doneUsage }
        }
        break
      }
      case 'guest.failed': {
        const code = str(body.code)
        if (!code) return false
        const tools = Array.isArray(body.tools)
          ? body.tools.flatMap((t: unknown) => {
            const r = t as Json
            return r && str(r.name) && str(r.state) ? [{ name: r.name as string, state: r.state as string }] : []
          })
          : null
        if (!isClosed(this.state)) this.state = code === 'lost' ? { kind: 'lost', tools: tools ?? [] } : { kind: 'failed', code, tools }
        break
      }
      default:
        return false
    }
    this.placed.add(n)
    return true
  }

  /** This computer answered a prompt. */
  answered(prompt: string, choice: string): void {
    const found = this.prompts.find((p) => p.id === prompt)
    if (found) found.answered = choice
  }

  /** Syncs went unanswered: "Checking on this reply…". */
  markChecking(): void {
    if (this.state.kind === 'arriving') this.state = { kind: 'checking' }
  }

  /** The owner answered again: back to arriving. */
  heard(): void {
    if (this.state.kind === 'checking') this.state = { kind: 'arriving' }
  }

  /** The owner's ledger doesn't have this turn and sending it again didn't take. */
  fail(code: string): void {
    if (!isClosed(this.state)) this.state = { kind: 'failed', code, tools: null }
  }

  snapshot(): GuestTurnSnapshot {
    return {
      turn: this.turn, text: this.text, tools: this.tools, prompts: this.prompts.map((p) => ({ ...p })), openPrompt: this.openPrompt,
      state: structuredClone(this.state), lastContiguous: this.lastContiguousN,
      files: this.doneText !== null ? this.doneFiles.map((f) => ({ ...f })) : [],
      cards: this.doneText !== null && this.doneCards ? structuredClone(this.doneCards) : null,
    }
  }
}
