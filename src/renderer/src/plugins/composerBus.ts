/**
 * Hermes Desktop's `host.composer`: a plugin reads, writes or sends a chat's
 * draft by its address, and Conduit answers from the composer that shows that
 * chat. `null` is the composer the user last typed in (else the chat's own),
 * a session id (live or stored) the composer of that chat, `'new'` the chat's
 * composer while it holds a New Chat. Every verb fails closed: with no
 * composer on screen for the address, nothing is written or sent anywhere
 * else. Only the main window's chat, the chat beside it and a chat window
 * (of its own or docked) take part, as only they carry plugin pieces. No
 * React here.
 */
import { $chatsOnScreen } from './panes'

export type InsertMode = 'block' | 'inline' | 'prefix'

/** One composer on screen, as the bus reaches it. */
export interface ComposerSurface {
  /** The chat's ids it answers for: its live session and its stored one. */
  sessions: () => readonly string[]
  /** The chat's own composer (not the one beside it). */
  primary: boolean
  /** On screen now: mounted and not hidden. The chats being the section shown is checked here. */
  visible: () => boolean
  getDraft: () => string
  setDraft: (text: string) => void
  insertText: (text: string, mode: InsertMode) => void
  submit: (text: string) => boolean
  focus: () => void
}

const surfaces = new Set<ComposerSurface>()
let lastTyped: ComposerSurface | null = null

/** A composer joins the bus while it is mounted; the call returns its leave. */
export function joinComposerBus(surface: ComposerSurface): () => void {
  surfaces.add(surface)
  return () => {
    surfaces.delete(surface)
    if (lastTyped === surface) lastTyped = null
  }
}

/** The user put the caret in this composer: `null` addresses it from now on. */
export function noteComposerFocus(surface: ComposerSurface): void {
  if (surfaces.has(surface)) lastTyped = surface
}

const onScreen = (surface: ComposerSurface) => $chatsOnScreen.get() && surface.visible()

/** The one composer that answers `address`, or null. */
export function composerFor(address: string | null): ComposerSurface | null {
  const shown = [...surfaces].filter(onScreen)
  if (address === null) return (lastTyped && shown.includes(lastTyped) ? lastTyped : null) ?? shown.find(each => each.primary) ?? null
  if (typeof address !== 'string' || !address) return null
  if (address === 'new') return shown.find(each => each.primary && each.sessions().length === 0) ?? null
  const holding = shown.filter(each => each.sessions().includes(address))
  return holding.find(each => each.primary) ?? holding[0] ?? null
}

const words = (text: unknown): string | null => (typeof text === 'string' ? text : null)

/** `host.composer`, as Hermes Desktop's SDK names its verbs. */
export const composerHost = {
  async getDraft(sessionId: string | null): Promise<string | null> {
    return composerFor(sessionId)?.getDraft() ?? null
  },
  async setDraft(sessionId: string | null, text: string): Promise<boolean> {
    const surface = composerFor(sessionId)
    const draft = words(text)
    if (!surface || draft === null) return false
    surface.setDraft(draft)
    return true
  },
  async insertText(sessionId: string | null, text: string, opts?: { mode?: InsertMode }): Promise<boolean> {
    const surface = composerFor(sessionId)
    const inserted = words(text)
    if (!surface || !inserted?.trim()) return false
    const mode = opts?.mode === 'inline' || opts?.mode === 'prefix' ? opts.mode : 'block'
    surface.insertText(inserted, mode)
    return true
  },
  submit(sessionId: string | null, text: string): boolean {
    const surface = composerFor(sessionId)
    const sent = words(text)
    return !!surface && !!sent?.trim() && surface.submit(sent)
  },
  focus(sessionId: string | null): void {
    composerFor(sessionId)?.focus()
  }
}

/** Where words go into a draft: a block on its own line at the end, inline at the caret, or as a prefix at the start. */
export function insertedDraft(current: string, text: string, mode: InsertMode, caret = current.length): { text: string; caret: number } {
  if (mode === 'prefix') {
    const head = current && !/\s$/.test(text) ? `${text} ` : text
    return { text: `${head}${current.replace(/^\s+/, '')}`, caret: head.length }
  }
  if (mode === 'inline') {
    const at = Math.max(0, Math.min(caret, current.length))
    const before = current.slice(0, at)
    const pad = before && !/\s$/.test(before) ? ' ' : ''
    return { text: `${before}${pad}${text}${current.slice(at)}`, caret: at + pad.length + text.length }
  }
  const body = current.replace(/\s+$/, '')
  const next = body ? `${body}\n${text}` : text
  return { text: next, caret: next.length }
}
