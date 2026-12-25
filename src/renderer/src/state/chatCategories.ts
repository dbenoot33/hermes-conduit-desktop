/**
 * Chat categories, after the phone's ChatCategories (issue 3658): folders the person makes for their chats, such
 * as Home and Work, across every profile on a host. With no chat filed the chat list is as before, newest first by
 * day; once one is, the list reads Pinned, then every chat active today, filed or not, then a heading per category
 * with its older chats, newest first, then the older chats in none by day (Eric, 2026-12-01; 2026-12-10 for
 * today's). A filed chat listed in a day section names its category before its preview.
 *
 * A category is its name, matched in any case, as bot categories are, and exists while a chat is in it. Hermes
 * keeps no field for it on a chat, so the filing is kept per host under each chat's profile and pin id (its lineage
 * root, so a compacted chat keeps it), with the headings' order, and synced as `chats.categories`, which the phone
 * reads and writes too: `{ order: ['Work'], chats: { default: { '<pin id>': 'Work' } } }`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { arrange, cleanOrder } from './botOrder'
import { categoryKey, cleanName, movingCategory, renamingCategory, sameCategory } from './botCategories'
import { installationId, PREFS_PATH } from './pinnedOrder'

export const CHAT_CATEGORIES_SYNC_KEY = 'chats.categories'
const STORAGE = 'conduit.chatCategories'

export interface ChatCategories {
  /** The headings' order, by name. */
  order: string[]
  /** Profile to pin id to category name. */
  chats: Record<string, Record<string, string>>
}

export const NO_CHAT_CATEGORIES: ChatCategories = { order: [], chats: {} }

export interface FileableRow {
  id: string
  profile?: string
  lineageRoot?: string
}

const profileOf = (row: { profile?: string }) => row.profile || 'default'
/** The id a chat is filed under: its lineage root, else its own. */
export const pinIdOf = (row: FileableRow) => row.lineageRoot || row.id
const idsOf = (row: FileableRow) => [...new Set([pinIdOf(row), row.id])]

/** From a synced or saved value: names cleaned, blank ones dropped. */
export function cleanChatCategories(value: unknown): ChatCategories {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return NO_CHAT_CATEGORIES
  const raw = value as { order?: unknown; chats?: unknown }
  const chats: Record<string, Record<string, string>> = {}
  if (raw.chats && typeof raw.chats === 'object' && !Array.isArray(raw.chats)) {
    for (const [profile, filed] of Object.entries(raw.chats as Record<string, unknown>)) {
      if (!profile || !filed || typeof filed !== 'object' || Array.isArray(filed)) continue
      const names: Record<string, string> = {}
      for (const [id, name] of Object.entries(filed as Record<string, unknown>)) {
        const clean = cleanName(name)
        if (id && clean) names[id] = clean
      }
      if (Object.keys(names).length) chats[profile] = names
    }
  }
  const order = cleanOrder(Array.isArray(raw.order) ? raw.order.map(cleanName).filter(Boolean) : [])
  return { order, chats }
}

export const isEmptyChatCategories = (c: ChatCategories) => !c.order.length && !Object.keys(c.chats).length

/** The profile key a row's filings are kept under: one already kept that names its profile in any case, else its own. */
function profileKey(categories: ChatCategories, profile: string): string {
  return Object.keys(categories.chats).find(p => p.toLowerCase() === profile.toLowerCase()) ?? profile
}

/** The category a row is filed under, found by its lineage root or its own id, in its own profile. */
export function chatCategoryOf(categories: ChatCategories, row: FileableRow): string | null {
  const filed = categories.chats[profileKey(categories, profileOf(row))]
  if (!filed) return null
  for (const id of idsOf(row)) if (filed[id]) return filed[id]!
  return null
}

/** A row filed under `name` (null: taken out), under its pin id, any other id it was kept under dropped. */
export function filingChat(categories: ChatCategories, row: FileableRow, name: string | null): ChatCategories {
  const profile = profileKey(categories, profileOf(row))
  const filed = { ...(categories.chats[profile] ?? {}) }
  for (const id of idsOf(row)) delete filed[id]
  const clean = cleanName(name)
  if (clean) filed[pinIdOf(row)] = clean
  const chats = { ...categories.chats }
  if (Object.keys(filed).length) chats[profile] = filed
  else delete chats[profile]
  return { order: categories.order, chats }
}

/** Every category a chat is in, in the headings' order (the rest by name): a chat's Category menu. */
export function chatCategoryNames(categories: ChatCategories): string[] {
  const seen = new Set<string>()
  const names: string[] = []
  for (const name of Object.values(categories.chats).flatMap(Object.values).sort((a, b) => a.localeCompare(b))) {
    if (seen.has(categoryKey(name))) continue
    seen.add(categoryKey(name))
    names.push(name)
  }
  return arrange(names, categories.order, n => n)
}

export interface ChatCategoryHeading<T> {
  name: string
  key: string
  rows: T[]
}

/** The headings for `rows` (in list order) in the saved order, and the rows in none; no headings when nothing is filed. */
export function chatCategorySections<T extends FileableRow>(
  rows: readonly T[],
  categories: ChatCategories,
  categoryOf: (row: T) => string | null = row => chatCategoryOf(categories, row)
): { headings: ChatCategoryHeading<T>[]; unfiled: T[] } {
  if (!Object.keys(categories.chats).length) return { headings: [], unfiled: [...rows] }
  const names: string[] = []
  const buckets = new Map<string, T[]>()
  const unfiled: T[] = []
  for (const row of rows) {
    const name = categoryOf(row)
    if (!name) {
      unfiled.push(row)
      continue
    }
    const key = categoryKey(name)
    if (!buckets.has(key)) {
      names.push(name)
      buckets.set(key, [])
    }
    buckets.get(key)!.push(row)
  }
  const headings = arrange(names, categories.order, n => n).map(name => ({ name, key: categoryKey(name), rows: buckets.get(categoryKey(name)) ?? [] }))
  return { headings, unfiled }
}

/** After a rename (`to`) or delete (null) of `old`: every chat it holds, in every profile, refiled; a renamed heading keeps its place. */
export function refilingChats(categories: ChatCategories, old: string, to: string | null): ChatCategories {
  const clean = cleanName(to)
  const chats: Record<string, Record<string, string>> = {}
  for (const [profile, filed] of Object.entries(categories.chats)) {
    const next: Record<string, string> = {}
    for (const [id, name] of Object.entries(filed)) {
      if (!sameCategory(name, old)) next[id] = name
      else if (clean) next[id] = clean
    }
    if (Object.keys(next).length) chats[profile] = next
  }
  const order = clean ? renamingCategory(categories.order, old, clean) : categories.order.filter(n => !sameCategory(n, old))
  return { order, chats }
}

/** After `name` moves one place among the `shown` headings. */
export function movingChatCategory(categories: ChatCategories, name: string, step: -1 | 1, shown: readonly string[]): ChatCategories {
  return { ...categories, order: movingCategory(categories.order, name, step, shown) }
}

/**
 * In-memory fallback for hosts whose last `save()` threw (storage unavailable or quota full):
 * only populated when persistence fails, cleared once a write succeeds or another window writes `storage`.
 */
const unsaved = new Map<string, ChatCategories>()
/** In-memory fallback for hosts whose `markUnsent(host, true)` threw. */
const unsentHosts = new Set<string>()

function load(host: string): ChatCategories {
  if (!host) return NO_CHAT_CATEGORIES
  const kept = unsaved.get(host)
  if (kept) return kept
  try {
    return cleanChatCategories(JSON.parse(localStorage.getItem(`${STORAGE}.${host}`) ?? 'null'))
  } catch {
    return NO_CHAT_CATEGORIES
  }
}

function save(host: string, categories: ChatCategories): void {
  if (!host) return
  try {
    if (isEmptyChatCategories(categories)) localStorage.removeItem(`${STORAGE}.${host}`)
    else localStorage.setItem(`${STORAGE}.${host}`, JSON.stringify(categories))
    unsaved.delete(host)
  } catch {
    // Kept in memory for this window until storage accepts a write or another window writes.
    unsaved.set(host, categories)
  }
}

type Http = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

/** The copy this computer and a host last agreed on (issue 3899): a change made here is what differs from it. */
const baseKey = (host: string) => `${STORAGE}.${host}.base`
function loadBase(host: string): ChatCategories {
  try {
    return cleanChatCategories(JSON.parse(localStorage.getItem(baseKey(host)) ?? 'null'))
  } catch {
    return NO_CHAT_CATEGORIES
  }
}
function hasBase(host: string): boolean {
  try {
    return localStorage.getItem(baseKey(host)) !== null
  } catch {
    return false
  }
}
function saveBase(host: string, categories: ChatCategories): void {
  try {
    if (isEmptyChatCategories(categories)) localStorage.removeItem(baseKey(host))
    else localStorage.setItem(baseKey(host), JSON.stringify(categories))
  } catch {
    // Storage off: the next merge takes every filing here as a change, which keeps them.
  }
}

/**
 * This computer's changes since `base` laid over `host`'s copy: a chat whose filing differs from `base` takes this
 * computer's (filed, moved or taken out here), every other one the host's, and the order likewise (the phone's
 * ChatCategories.merging).
 */
export function mergingChatCategories(local: ChatCategories, base: ChatCategories, host: ChatCategories): ChatCategories {
  const chats: Record<string, Record<string, string>> = { ...host.chats }
  // One profile spelled two ways here and in `base` is merged once.
  const spelled = (from: ChatCategories, lower: string) =>
    Object.assign({}, ...Object.keys(from.chats).sort().filter(p => p.toLowerCase() === lower).map(p => from.chats[p]))
  const profiles = [...Object.keys(local.chats), ...Object.keys(base.chats)]
  for (const lower of new Set(profiles.map(p => p.toLowerCase()))) {
    const mine: Record<string, string> = spelled(local, lower)
    const was: Record<string, string> = spelled(base, lower)
    const named = profiles.find(p => p.toLowerCase() === lower)!
    const key = named in chats ? named : (Object.keys(chats).sort().find(p => p.toLowerCase() === lower) ?? named)
    const filed = { ...(chats[key] ?? {}) }
    for (const id of new Set([...Object.keys(mine), ...Object.keys(was)])) {
      if (mine[id] === was[id]) continue
      if (mine[id]) filed[id] = mine[id]!
      else delete filed[id]
    }
    if (Object.keys(filed).length) chats[key] = filed
    else delete chats[key]
  }
  const order = JSON.stringify(local.order) !== JSON.stringify(base.order) ? local.order : host.order
  return { order, chats }
}

/** Sent when another part of this window changed a host's filings; another window hears `storage`. */
const CHANGED = 'conduit:chat-categories-changed'

/** A change the host didn't take (no connection): sent on the next connection instead of being replaced by the synced copy. */
const unsentKey = (host: string) => `${STORAGE}.${host}.unsent`
function markUnsent(host: string, unsent: boolean): void {
  if (!host) return
  if (!unsent) unsentHosts.delete(host)
  try {
    if (unsent) {
      localStorage.setItem(unsentKey(host), '1')
      unsentHosts.delete(host)
    } else localStorage.removeItem(unsentKey(host))
  } catch {
    if (unsent) unsentHosts.add(host)
  }
}
function isUnsent(host: string): boolean {
  if (!host) return false
  if (unsentHosts.has(host)) return true
  try {
    return localStorage.getItem(unsentKey(host)) === '1'
  } catch {
    return false
  }
}

/** Each host's sends, one at a time: an older PUT landing after a newer one would leave the host a step behind. */
const lines = new Map<string, { chain: Promise<void>; waiting: boolean }>()

/** Sends this host's kept filings once the send before it is answered; changes made meanwhile go in that one send. */
/**
 * Sends a host's kept copy, behind any send still on its way there. `overHost` (another combined dashboard's, issue
 * 3899) reads the host's copy first and lays only what changed here since they last agreed over it, so filings made
 * elsewhere stay; that copy is then the agreed one (the phone's sendFarChatCategories). Not read, it stays unsent for
 * the next try.
 */
function send(host: string, http: Http, overHost = false): void {
  markUnsent(host, true)
  const line = lines.get(host) ?? { chain: Promise.resolve(), waiting: false }
  lines.set(host, line)
  // One already waiting reads the kept copy when it goes, so it carries this change too.
  if (line.waiting) return
  line.waiting = true
  line.chain = line.chain
    .then(async () => {
      line.waiting = false
      let categories = load(host)
      if (overHost) {
        const response = await http('GET', PREFS_PATH)
        const values = (response as { values?: Record<string, { value?: unknown }> } | null)?.values
        if (!values) return
        // The plugin drops a cleared key: a host without it holds nothing.
        const hostCopy = cleanChatCategories(values[CHAT_CATEGORIES_SYNC_KEY]?.value)
        const local = load(host)
        categories = mergingChatCategories(local, loadBase(host), hostCopy)
        saveBase(host, hostCopy)
        if (JSON.stringify(categories) !== JSON.stringify(local)) {
          save(host, categories)
          window.dispatchEvent(new CustomEvent(CHANGED, { detail: { host, categories } }))
        }
      }
      await http('PUT', PREFS_PATH, {
        installation_id: installationId(),
        device: 'CollaborativeIA for desktop',
        changes: { [CHAT_CATEGORIES_SYNC_KEY]: isEmptyChatCategories(categories) ? null : categories }
      })
      saveBase(host, categories)
      // Only once the host holds what's kept here: a change made since stays unsent until its own send.
      if (!line.waiting && JSON.stringify(load(host)) === JSON.stringify(categories)) markUnsent(host, false)
    })
    .catch(() => undefined)
}

/**
 * A deleted chat leaves its category, from wherever it was deleted: the list, the open chat's ⋯ menu, the Archived
 * sheet or a chat's own window, which keeps no copy of the filings (the main window reads them again).
 */
export function forgetChatCategory(host: string, row: FileableRow, http: Http): void {
  if (!host) return
  const before = load(host)
  if (!chatCategoryOf(before, row)) return
  const next = filingChat(before, row, null)
  save(host, next)
  send(host, http)
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: { host, categories: next } }))
}

/**
 * This host's chat categories: from this computer, then the host's synced copy once per connection, which wins
 * unless a change made here hasn't reached the host yet; that one is sent instead.
 */
export function useChatCategories(host: string, connected: boolean, http: Http) {
  const [categories, setCategories] = useState<ChatCategories>(() => load(host))
  const latest = useRef(categories)
  latest.current = categories
  const asked = useRef('')
  useEffect(() => {
    const apply = (fresh: ChatCategories) => {
      if (JSON.stringify(fresh) === JSON.stringify(latest.current)) return
      latest.current = fresh
      setCategories(fresh)
    }
    const reload = () => {
      const fresh = load(host)
      latest.current = fresh
      setCategories(fresh)
    }
    reload()
    asked.current = ''
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ host: string; categories: ChatCategories }>).detail
      if (detail?.host === host) apply(detail.categories)
    }
    const stored = (event: StorageEvent) => {
      if (event.key !== `${STORAGE}.${host}`) return
      // Another window persisted a newer copy: let storage take over again.
      unsaved.delete(host)
      reload()
    }
    window.addEventListener(CHANGED, changed)
    window.addEventListener('storage', stored)
    return () => {
      window.removeEventListener(CHANGED, changed)
      window.removeEventListener('storage', stored)
    }
  }, [host])
  useEffect(() => {
    // A lost connection reads the synced copy again on the next one: the phone may have filed chats meanwhile.
    if (!connected) asked.current = ''
    if (!host || !connected || asked.current === host) return
    asked.current = host
    // A change made while away goes out now rather than giving way to the synced copy.
    if (isUnsent(host)) {
      send(host, http)
      return
    }
    let live = true
    const before = JSON.stringify(load(host))
    http('GET', PREFS_PATH).then(
      response => {
        const values = (response as { values?: Record<string, { value?: unknown }> } | null)?.values
        // A change made here while the copy was on its way is newer than it, and has been sent.
        if (!live || JSON.stringify(load(host)) !== before || !values || !(CHAT_CATEGORIES_SYNC_KEY in values)) return
        const synced = cleanChatCategories(values[CHAT_CATEGORIES_SYNC_KEY]?.value)
        save(host, synced)
        setCategories(synced)
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [host, connected, http])
  const set = useCallback(
    (next: ChatCategories) => {
      if (JSON.stringify(next) === JSON.stringify(latest.current)) return
      latest.current = next
      setCategories(next)
      save(host, next)
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: { host, categories: next } }))
      send(host, http)
    },
    [host, http]
  )
  const file = useCallback((row: FileableRow, name: string | null) => set(filingChat(latest.current, row, name)), [set])
  const rename = useCallback((old: string, to: string) => set(refilingChats(latest.current, old, to)), [set])
  const remove = useCallback((name: string) => set(refilingChats(latest.current, name, null)), [set])
  const move = useCallback((name: string, step: -1 | 1, shown: readonly string[]) => set(movingChatCategory(latest.current, name, step, shown)), [set])
  return { categories, set, file, rename, remove, move }
}

export type ChatCategoriesControl = ReturnType<typeof useChatCategories>

/** A chat list section, as ChatList draws it; a category's carries its name. */
export interface CategorizedSection<R> {
  title: string
  rows: R[]
  key: string
  profile?: string
  hidden?: number
  extra?: number
  category?: string
  /** A category's every chat, `rows` being the ones it lists: what a folded heading, or one past Show more, hides. */
  allRows?: R[]
}

/** The newest chats a category's heading lists before Show more, as All's profile sections do. */
export const CATEGORY_PREVIEW_COUNT = 5

/**
 * The list's sections with a heading per category between Pinned and the day sections, the filed chats taken out
 * of those; the sections as they were when nothing listed is filed. Every chat active today (`freshKey`), filed or
 * not, comes before the headings, so the list opens on what just happened (Eric, 2026-12-10, over today's unfiled
 * chats alone from 2026-12-05); the headings hold the older filed chats, and older days come after them. Each heading
 * lists its newest few, the open chat kept past them, until Show more (`showsAll`, by the section's `profile`, the
 * key Show more uses).
 */
export function withCategoryHeadings<R extends FileableRow>(
  sections: CategorizedSection<R>[],
  categories: ChatCategories,
  options: {
    fileable: (row: R) => boolean
    showsAll: (key: string) => boolean
    openId: string | null
    pinnedKey: string
    freshKey?: string
    /** The category a row is filed under: another combined host's on its own host (issue 3899). */
    categoryOf?: (row: R) => string | null
  }
): CategorizedSection<R>[] {
  const pinned = sections.filter(s => s.key === options.pinnedKey)
  const dated = sections.filter(s => s.key !== options.pinnedKey)
  const older = dated.filter(s => s.key !== options.freshKey)
  const { headings } = chatCategorySections(older.flatMap(s => s.rows).filter(options.fileable), categories, options.categoryOf)
  if (!headings.length) return sections
  const filed = new Set(headings.flatMap(h => h.rows))
  const categorized = headings.map(heading => {
    const key = `cat:${heading.key}`
    const all = heading.rows
    const over = all.length > CATEGORY_PREVIEW_COUNT
    const capped = over && !options.showsAll(key)
    const rows = capped ? all.filter((row, i) => i < CATEGORY_PREVIEW_COUNT || row.id === options.openId) : all
    return { title: heading.name, rows, key, profile: key, category: heading.name, hidden: capped ? all.length - rows.length : 0, extra: over && !capped ? all.length - CATEGORY_PREVIEW_COUNT : 0, allRows: all }
  })
  const rest = dated.map(s => ({ ...s, rows: s.rows.filter(r => !filed.has(r)) })).filter(s => s.rows.length)
  const fresh = rest.filter(s => s.key === options.freshKey)
  return [...pinned, ...fresh, ...categorized, ...rest.filter(s => s.key !== options.freshKey)]
}

/**
 * What a category's heading hides (all of it folded, else the chats past Show more): its unread chats and those
 * waiting on the person. A row `nested` under a listed parent shows on that parent, so open it isn't hidden.
 */
export function hiddenCategoryMarks<R>(
  section: CategorizedSection<R>,
  closed: boolean,
  unread: (row: R) => boolean,
  waiting: (row: R) => boolean,
  nested: (row: R) => boolean = () => false
): { unread: number; waiting: number } {
  const all = section.allRows ?? section.rows
  const listed = new Set(section.rows)
  const hidden = closed ? all : all.filter(row => !listed.has(row) && !nested(row))
  return { unread: hidden.filter(unread).length, waiting: hidden.filter(waiting).length }
}

/** Another host's calls, through its kept connection. */
type OtherHttp = (host: string, method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

/** A row the list files: this host's, or (`host`) another combined host's. */
export type ListedRow = FileableRow & { host?: string }

/** The chat list's categories across this host and other combined hosts (issue 3899). */
export interface ListedChatCategories extends Pick<ChatCategoriesControl, 'file' | 'rename' | 'remove' | 'move'> {
  /** The headings' order and every host's filings, each host's under keys of its own: for the order and names only. */
  categories: ChatCategories
  /** The category a row is filed under, on its own host, in the headings' spelling. */
  categoryOf: (row: ListedRow) => string | null
}

/** This host's categories with other hosts', each host's filings under keys of their own: the headings' order and names. */
export function mergedChatCategories(own: ChatCategories, others: Readonly<Record<string, ChatCategories>>): ChatCategories {
  const hosts = Object.keys(others)
  if (!hosts.length) return own
  const order: string[] = []
  const chats: Record<string, Record<string, string>> = {}
  const add = (categories: ChatCategories, key: string) => {
    for (const name of [...categories.order, ...chatCategoryNames(categories)]) if (!order.some(n => sameCategory(n, name))) order.push(name)
    // A name two hosts spell differently reads as the first host's spelling, as its heading does.
    for (const [profile, filed] of Object.entries(categories.chats))
      chats[`${key}\u001f${profile}`] = Object.fromEntries(Object.entries(filed).map(([id, name]) => [id, order.find(n => sameCategory(n, name)) ?? name]))
  }
  add(own, '')
  for (const host of hosts) add(others[host]!, host)
  return { order, chats }
}

/**
 * The screen's categories with, in All, every other combined host's (issue 3899): the list shows their chats, so its
 * headings gather each name's chats from every host, in this host's order and then the names only another host
 * orders or has. Another host's chat is filed on that host: in its copy kept on this computer (the one its own list
 * shows) and in its synced `chats.categories`, sent through its kept connection; its synced copy is read once while
 * it's listed, unless a change made here hasn't reached it, which is sent instead; a change made before that copy
 * comes is laid over it, so filings made elsewhere stay. Rename, Move and Delete reach every host listed.
 */
export function useListedChatCategories(own: ChatCategoriesControl, hosts: readonly string[], otherHttp: OtherHttp): ListedChatCategories {
  const key = [...new Set(hosts)].sort().join('\n')
  const [others, setOthers] = useState<Record<string, ChatCategories>>({})
  const latest = useRef(others)
  latest.current = others
  const asked = useRef(new Set<string>())
  useEffect(() => {
    const list = key ? key.split('\n') : []
    const loaded: Record<string, ChatCategories> = {}
    for (const host of list) loaded[host] = load(host)
    latest.current = loaded
    setOthers(loaded)
    // A host that left the list reads its synced copy again when it's back: the phone may have filed chats meanwhile.
    for (const host of [...asked.current]) if (!list.includes(host)) asked.current.delete(host)
    if (!list.length) return
    const apply = (host: string, fresh: ChatCategories) => {
      if (!(host in latest.current) || JSON.stringify(latest.current[host]) === JSON.stringify(fresh)) return
      latest.current = { ...latest.current, [host]: fresh }
      setOthers(latest.current)
    }
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<{ host: string; categories: ChatCategories }>).detail
      if (detail) apply(detail.host, detail.categories)
    }
    const stored = (event: StorageEvent) => {
      const host = list.find(h => event.key === `${STORAGE}.${h}`)
      if (!host) return
      unsaved.delete(host)
      apply(host, load(host))
    }
    window.addEventListener(CHANGED, changed)
    window.addEventListener('storage', stored)
    let live = true
    const answering = new Set<string>()
    for (const host of list) {
      if (asked.current.has(host)) continue
      asked.current.add(host)
      answering.add(host)
      const http: Http = (method, path, body) => otherHttp(host, method, path, body)
      // A change the host hasn't taken (made while its copy was on its way, or before a relaunch) goes over its copy:
      // what changed here since they last agreed, the rest the host's (send reads it first).
      const unread = () => {
        asked.current.delete(host)
        if (isUnsent(host)) send(host, http, true)
      }
      http('GET', PREFS_PATH).then(
        response => {
          if (!live) return
          answering.delete(host)
          const values = (response as { values?: Record<string, { value?: unknown }> } | null)?.values
          if (!values) return unread()
          if (isUnsent(host)) return send(host, http, true)
          // The plugin drops a cleared key, so a host without it holds nothing once a copy was agreed; before that it
          // never kept one, and this computer's copy stays as it is.
          const agreed = hasBase(host)
          if (!agreed && !(CHAT_CATEGORIES_SYNC_KEY in values)) return
          const synced = cleanChatCategories(values[CHAT_CATEGORIES_SYNC_KEY]?.value)
          const local = load(host)
          const taken = agreed ? mergingChatCategories(local, loadBase(host), synced) : synced
          saveBase(host, synced)
          save(host, taken)
          apply(host, taken)
          window.dispatchEvent(new CustomEvent(CHANGED, { detail: { host, categories: taken } }))
          // A change made here while it was out goes to the host too.
          if (JSON.stringify(taken) !== JSON.stringify(synced)) send(host, http, true)
        },
        () => {
          if (!live) return
          answering.delete(host)
          unread()
        }
      )
    }
    return () => {
      live = false
      // A copy still on its way is dropped with the listing: the next one asks again.
      for (const host of answering) asked.current.delete(host)
      window.removeEventListener(CHANGED, changed)
      window.removeEventListener('storage', stored)
    }
  }, [key, otherHttp])
  const setFor = useCallback(
    (host: string, change: (categories: ChatCategories) => ChatCategories) => {
      const before = latest.current[host] ?? load(host)
      const next = change(before)
      if (JSON.stringify(next) === JSON.stringify(before)) return
      latest.current = { ...latest.current, [host]: next }
      setOthers(latest.current)
      save(host, next)
      window.dispatchEvent(new CustomEvent(CHANGED, { detail: { host, categories: next } }))
      // The send reads the host's copy first, read here already or not.
      send(host, (method, path, body) => otherHttp(host, method, path, body), true)
    },
    [otherHttp]
  )
  const everyHost = useCallback(
    (change: (categories: ChatCategories) => ChatCategories, ownChange: () => void) => {
      ownChange()
      for (const host of Object.keys(latest.current)) setFor(host, change)
    },
    [setFor]
  )
  const { categories: ownCategories, file: ownFile, rename: ownRename, remove: ownRemove, move: ownMove } = own
  const categories = useMemo(() => mergedChatCategories(ownCategories, others), [ownCategories, others])
  return useMemo(
    () => ({
      categories,
      categoryOf: (row: ListedRow) => {
        const name = chatCategoryOf(row.host ? (others[row.host] ?? load(row.host)) : ownCategories, row)
        // A name two hosts spell differently reads as the headings' (this host's) spelling.
        return name && row.host ? (categories.order.find(n => sameCategory(n, name)) ?? name) : name
      },
      file: (row: ListedRow, name: string | null) => {
        if (row.host) setFor(row.host, c => filingChat(c, row, name))
        else ownFile(row, name)
      },
      rename: (old: string, to: string) => everyHost(c => refilingChats(c, old, to), () => ownRename(old, to)),
      remove: (name: string) => everyHost(c => refilingChats(c, name, null), () => ownRemove(name)),
      move: (name: string, step: -1 | 1, shown: readonly string[]) => everyHost(c => movingChatCategory(c, name, step, shown), () => ownMove(name, step, shown))
    }),
    [categories, others, ownCategories, ownFile, ownRename, ownRemove, ownMove, setFor, everyHost]
  )
}
