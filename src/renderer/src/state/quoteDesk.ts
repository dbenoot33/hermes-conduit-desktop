/**
 * The quotes waiting in a chat's composer, shared with its transcript (issue 1672): the transcript marks each quoted
 * passage with the number of its chip, and a click on a mark opens that chip's comment, as the composer's own click does.
 * One desk per chat pane that quotes (the main chat, a chat window, Quick ask), made where the pane draws both.
 */
import { useState, useSyncExternalStore } from 'react'
import type { ReplyReference } from './quote'

/** A quote's mark in the transcript: its chip's number, the row it came from ("" when not known), and the words to find there. */
export interface QuoteMark {
  n: number
  source: string
  text: string
  /** A passage, marked where it stands; a whole message gets its number alone. */
  passage: boolean
  /** Which showing of the passage in its row, from 0 (issue 4524). */
  at: number
}

/** Whether the composer can send right now and whether it already holds sendable content outside a new inline comment. */
export interface QuoteSendState {
  enabled: boolean
  hasContent: boolean
}

const NONE: QuoteMark[] = []
const DEFAULT_SEND: QuoteSendState = { enabled: true, hasContent: false }

export class QuoteDesk {
  private marks: QuoteMark[] = NONE
  private sendState: QuoteSendState = DEFAULT_SEND
  private listeners = new Set<() => void>()
  private sendListeners = new Set<() => void>()
  private editors = new Set<(n: number) => void>()

  readonly get = (): QuoteMark[] => this.marks
  readonly getSendState = (): QuoteSendState => this.sendState

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  readonly subscribeSendState = (listener: () => void): (() => void) => {
    this.sendListeners.add(listener)
    return () => this.sendListeners.delete(listener)
  }

  publishSendState(enabled: boolean, hasContent: boolean): void {
    if (this.sendState.enabled === enabled && this.sendState.hasContent === hasContent) return
    this.sendState = { enabled, hasContent }
    for (const listener of this.sendListeners) listener()
  }

  /**
   * The composer's quotes now. One given back with no row (Edit and resend, /undo) has source "": the transcript
   * marks it on the reply it finds it in (givenBackSource, issue 4524).
   */
  publish(quotes: readonly ReplyReference[]): void {
    const next = quotes.map((q, i): QuoteMark => ({ n: i + 1, source: q.source ?? '', text: q.text, passage: !!q.passage, at: q.passage ? (q.at ?? 0) : 0 }))
    const same = next.length === this.marks.length && next.every((m, i) => {
      const was = this.marks[i]!
      return m.n === was.n && m.source === was.source && m.text === was.text && m.passage === was.passage && m.at === was.at
    })
    if (same) return
    this.marks = next.length ? next : NONE
    for (const listener of this.listeners) listener()
  }

  /** A mark's click: the composer opens quote `n`'s comment. */
  edit(n: number): void {
    for (const editor of this.editors) editor(n)
  }

  onEdit(editor: (n: number) => void): () => void {
    this.editors.add(editor)
    return () => this.editors.delete(editor)
  }
}

/** A desk for a pane, made once. */
export function useQuoteDesk(): QuoteDesk {
  return useState(() => new QuoteDesk())[0]
}

const noSubscribe = () => () => {}
const noMarks = () => NONE
const defaultSendState = () => DEFAULT_SEND

/** The marks a transcript draws now; none without a desk. */
export function useQuoteMarks(desk: QuoteDesk | undefined): QuoteMark[] {
  const get = desk?.get ?? noMarks
  return useSyncExternalStore(desk?.subscribe ?? noSubscribe, get, get)
}

/** Whether the paired composer can send and whether it already holds sendable content. */
export function useQuoteSendState(desk: QuoteDesk | undefined): QuoteSendState {
  const get = desk?.getSendState ?? defaultSendState
  return useSyncExternalStore(desk?.subscribeSendState ?? noSubscribe, get, get)
}
