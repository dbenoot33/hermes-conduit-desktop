/**
 * Ticks on a checklist card, after the phone's RichChecklistMemory. In a chat they're kept on the host (the plugin's
 * /boards/checklists), so every one of the user's Conduits shows the same ones and Hermes hears what changed at the
 * chat's next turn. A tick shows at once and goes on its own, in the order made, and the host applies it to the
 * newest ticks any device saved; one that didn't go stays shown and goes when the card is drawn again, the window is
 * come back to or the next tick is made. Outside a chat (a Pulse card, a guest's, a kept page) ticks stay with the
 * card drawn.
 */
import { useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { shownHostHttp } from '../gateway'
import { list, text, type Card } from './boards'
import { CardChatContext, type CardChat } from './cardActions'
import { liveKey } from './cardRuntime'

export const CHECKLISTS_PATH = '/api/plugins/conduit_push/boards/checklists'

/** checklist_store.list_key: its live name, else its title, else "checklist", as the host keeps it. */
export const checklistKey = (card: Card): string => liveKey(card, 'checklist')

/** An item's name among the ticks: the host compares them without regard to case. */
export const tickKey = (item: string): string => item.toLowerCase()

type Ticks = ReadonlySet<string>
interface Kept {
  host: string
  profile: string
  /** The ids the chat was last known by: one in common is the same chat, whose ids grow while it's open. */
  sessionIds: string[]
  key: string
  ticked: Ticks
  /** Ticks made here, oldest first, still to reach the host. */
  changes: { item: string; ticked: boolean }[]
  sending: boolean
  /** Counts up with each change, so a read's answer from before one isn't put over it. */
  at: number
}

const NONE: Ticks = new Set()
const MAX_KEPT = 200
let kept: Kept[] = []
let count = 0
const listeners = new Set<() => void>()
const changed = () => listeners.forEach(listener => listener())
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const find = (chat: CardChat, key: string): Kept | undefined =>
  kept.find(entry => entry.key === key && entry.host === chat.host && entry.profile === chat.profile && entry.sessionIds.some(id => chat.sessionIds.includes(id)))

/** The chat's checklist as kept here, made when it isn't yet, under the ids the chat has now. */
function entryFor(chat: CardChat, key: string): Kept {
  const found = find(chat, key)
  if (found) {
    found.sessionIds = chat.sessionIds
    return found
  }
  const entry: Kept = { host: chat.host, profile: chat.profile, sessionIds: chat.sessionIds, key, ticked: NONE, changes: [], sending: false, at: 0 }
  kept = [...kept, entry].slice(-MAX_KEPT)
  return entry
}

/** The items ticked on a chat's checklist (tickKey), as last known here. */
export const ticksOf = (chat: CardChat, key: string): Ticks => find(chat, key)?.ticked ?? NONE

/** The route's answer: the items ticked on this checklist, none when the host keeps nothing for it; null when it can't be read. */
function answered(answer: unknown, key: string): Ticks | null {
  const ticks = (answer as { ticks?: unknown } | null)?.ticks
  if (!ticks || typeof ticks !== 'object') return null
  const items = (ticks as Record<string, unknown>)[key]
  return Array.isArray(items) ? new Set(items.filter((item): item is string => typeof item === 'string').map(tickKey)) : NONE
}

function show(entry: Kept, ticked: Ticks) {
  if (ticked.size === entry.ticked.size && [...ticked].every(item => entry.ticked.has(item))) return
  entry.ticked = ticked
  changed()
}

const query = (chat: CardChat, sessions: string[] = []) =>
  `${CHECKLISTS_PATH}?${new URLSearchParams([['profile', chat.profile], ...sessions.map(id => ['session', id])]).toString()}`

/** Sends the ticks made here one after another, so two quick ones arrive in order. */
async function send(chat: CardChat, card: Card, entry: Kept): Promise<void> {
  if (entry.sending) return
  entry.sending = true
  try {
    while (entry.changes.length) {
      const change = entry.changes[0]!
      const body = { sessions: chat.sessionIds.slice(0, 4), key: entry.key, title: text(card.title), items: list(card.checklist).map(item => text(item.text)), change }
      const answer = await shownHostHttp(chat.host)('POST', query(chat), body)
      entry.changes.shift()
      const ticked = entry.changes.length ? null : answered(answer, entry.key)
      if (ticked) show(entry, ticked)
    }
  } catch {
    // It stays, in its place, for the next time.
  } finally {
    entry.sending = false
  }
}

/** The host's ticks for a chat's checklist, unless one made here hasn't reached it yet: that one goes now. */
export async function refreshTicks(chat: CardChat, card: Card): Promise<void> {
  const entry = entryFor(chat, checklistKey(card))
  if (entry.changes.length) return send(chat, card, entry)
  const before = entry.at
  const answer = await shownHostHttp(chat.host)('GET', query(chat, chat.sessionIds.slice(0, 4))).catch(() => null)
  const ticked = answered(answer, entry.key)
  // A tick made while the read was on its way is newer than its answer.
  if (ticked && entry.at === before) show(entry, ticked)
}

/** Ticks an item on a chat's checklist, or takes its tick off: shown at once, then saved on the host. */
export function toggleTick(chat: CardChat, card: Card, item: string): Promise<void> {
  const entry = entryFor(chat, checklistKey(card))
  const ticked = !entry.ticked.has(tickKey(item))
  entry.at = ++count
  entry.changes.push({ item, ticked })
  show(entry, toggled(entry.ticked, item))
  return send(chat, card, entry)
}

function toggled(ticks: Ticks, item: string): Ticks {
  const next = new Set(ticks)
  if (!next.delete(tickKey(item))) next.add(tickKey(item))
  return next
}

/** A dashboard signed out or removed takes its chats' ticks with it. */
export function forgetChecklists(hosts: readonly string[]) {
  kept = kept.filter(entry => hosts.includes(entry.host))
  changed()
}

/**
 * A checklist card's ticks and what ticks an item, null where none can be: a chat whose plugin doesn't keep them (or
 * hasn't said yet), as they'd never reach the chat. Read again when the window is come back to, for what was ticked
 * on the phone or in another window.
 */
export function useChecklist(card: Card): { ticked: Ticks; toggle: ((item: string) => void) | null } {
  const context = useContext(CardChatContext)
  const chat = context?.page ? null : context
  const key = checklistKey(card)
  // Another checklist drawn in this one's place starts with none.
  const [own, setOwn] = useState<{ key: string; ticked: Ticks }>({ key, ticked: NONE })
  const ownTicked = own.key === key ? own.ticked : NONE
  const inChat = useSyncExternalStore(subscribe, () => (chat ? ticksOf(chat, key) : NONE), () => NONE)
  const latest = useRef({ chat, card })
  latest.current = { chat, card }
  const saves = !!chat?.checklists
  useEffect(() => {
    if (!saves) return
    const refresh = () => {
      const now = latest.current
      if (now.chat) void refreshTicks(now.chat, now.card)
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [saves, chat?.chat, key])
  if (!chat) return { ticked: ownTicked, toggle: item => setOwn(now => ({ key, ticked: toggled(now.key === key ? now.ticked : NONE, item) })) }
  return { ticked: inChat, toggle: saves ? item => void toggleTick(chat, card, item) : null }
}

/** A checklist's items under their group headings, in the order given: a group that comes back continues where it first was. */
export function checklistGroups(items: Record<string, unknown>[]): { name: string; items: string[] }[] {
  const groups = new Map<string, string[]>()
  for (const item of items) {
    const name = text(item.group)
    groups.set(name, [...(groups.get(name) ?? []), text(item.text)])
  }
  return [...groups].map(([name, texts]) => ({ name, items: texts }))
}
