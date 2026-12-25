/**
 * All profiles in Chats, grouped by profile, after the phone's
 * AllProfilesChats (issue 1560, #1571): a section per profile, in the
 * profile strip's order, listing its pinned chats and its five newest
 * until "Show N more"; "Show fewer" puts it back. The open chat stays
 * listed past the five. A search or a status or Starred filter lists every
 * match; a source filter is still a browse and keeps the cap. Show more is
 * remembered per profile until the app closes; a closed section stays
 * closed across launches.
 */
import type { ChatRow } from './chats'

export const GROUP_PREVIEW_COUNT = 5

export interface ProfileGroup {
  profile: string
  rows: ChatRow[]
  /** What Show more brings. */
  hidden: number
  /** Shown past the cap by Show more, so Show fewer puts them back. */
  extra: number
}

const key = (profile?: string) => (profile || 'default').toLowerCase()

/** The rows split by profile, in `profiles` order, then any profile not listed, each its pinned rows first. */
export function profileGroups(
  rows: ChatRow[],
  profiles: string[],
  options: { showsAll: (profile: string) => boolean; capped: boolean; openId: string | null; pinnedOrder?: (pinned: ChatRow[]) => ChatRow[] }
): ProfileGroup[] {
  const byProfile = new Map<string, ChatRow[]>()
  for (const row of rows) {
    const k = key(row.profile)
    byProfile.set(k, [...(byProfile.get(k) ?? []), row])
  }
  const order = [...profiles.map(key), ...[...byProfile.keys()].filter(k => !profiles.map(key).includes(k))]
  const groups: ProfileGroup[] = []
  for (const profile of [...new Set(order)]) {
    const items = byProfile.get(profile)
    if (!items?.length) continue
    const pinned = items.filter(r => r.pinned)
    const others = items.filter(r => !r.pinned).sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0))
    const ordered = [...(options.pinnedOrder ? options.pinnedOrder(pinned) : pinned), ...others]
    if (!options.capped) {
      groups.push({ profile, rows: ordered, hidden: 0, extra: 0 })
      continue
    }
    const kept = new Set(others.slice(0, GROUP_PREVIEW_COUNT).map(r => r.id))
    const shown = ordered.filter(r => r.pinned || kept.has(r.id) || r.id === options.openId)
    const capHides = ordered.length - shown.length
    if (options.showsAll(profile)) groups.push({ profile, rows: ordered, hidden: 0, extra: capHides })
    else groups.push({ profile, rows: shown, hidden: capHides, extra: 0 })
  }
  return groups
}

const GROUP_KEY = 'conduit.allProfiles.groupByProfile'
const CLOSED_KEY = 'conduit.allProfiles.closedSections'

export function readGroupByProfile(): boolean {
  try {
    return localStorage.getItem(GROUP_KEY) === '1'
  } catch {
    return false
  }
}

export function writeGroupByProfile(on: boolean): void {
  try {
    localStorage.setItem(GROUP_KEY, on ? '1' : '0')
  } catch {
    // Kept for this window only.
  }
}

const DATE_DEFAULTS_KEY = 'conduit.chatList.dateSectionDefaults'
/** The date sections closed until they're opened, as on the phone: Previous 7 days and Older. */
export const DATE_SECTIONS_CLOSED_AT_FIRST = ['date:week', 'date:older']

/**
 * The closed sections: profiles by name, hosts as `host:<url>`, date
 * sections as `date:<bucket>`. The first read closes the two oldest date
 * sections, as the phone's first launch does; after that the list is the
 * user's own.
 */
export function readClosedSections(): string[] {
  let closed: string[] = []
  try {
    const list = JSON.parse(localStorage.getItem(CLOSED_KEY) ?? '[]')
    closed = Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []
  } catch {
    closed = []
  }
  try {
    if (localStorage.getItem(DATE_DEFAULTS_KEY) === '1') return closed
    closed = [...closed, ...DATE_SECTIONS_CLOSED_AT_FIRST.filter(key => !closed.includes(key))]
    localStorage.setItem(DATE_DEFAULTS_KEY, '1')
    localStorage.setItem(CLOSED_KEY, JSON.stringify(closed))
    return closed
  } catch {
    // Storage is off: the defaults, for this window only.
    return [...closed, ...DATE_SECTIONS_CLOSED_AT_FIRST.filter(key => !closed.includes(key))]
  }
}

export function writeClosedSections(profiles: string[]): void {
  try {
    localStorage.setItem(CLOSED_KEY, JSON.stringify(profiles))
  } catch {
    // Kept for this window only.
  }
}

/** Keeps a folded section folded when its key changes (a renamed chat category). */
export function renameClosedSection(oldKey: string, newKey: string): string[] | null {
  const closed = readClosedSections()
  if (!closed.includes(oldKey)) return null
  const next = [...new Set(closed.map(k => (k === oldKey ? newKey : k)))]
  writeClosedSections(next)
  return next
}

export const LEFT_OUT_KEY = 'conduit.allProfiles.leftOut'

/**
 * The profiles All lists, after the phone's Show in All: every profile but
 * the ones left out, kept by name so a profile added later is in. Leaving
 * every one out lists them all, so All never lists nothing.
 */
export function includedInAll(profiles: string[], leftOut: string[]): string[] {
  const out = new Set(leftOut.map(p => p.toLowerCase()))
  const kept = profiles.filter(p => !out.has(p.toLowerCase()))
  return kept.length ? kept : profiles
}

/** Whether a row of `profile` shows in All: only a profile left out (while another is still in) is hidden. */
export function shownInAll(profile: string | undefined, profiles: string[], leftOut: string[]): boolean {
  const name = (profile || 'default').toLowerCase()
  if (!leftOut.some(p => p.toLowerCase() === name)) return true
  return includedInAll(profiles, leftOut).some(p => p.toLowerCase() === name)
}

export function readLeftOut(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(LEFT_OUT_KEY) ?? '[]')
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : []
  } catch {
    return []
  }
}

export function writeLeftOut(profiles: string[]): void {
  try {
    if (profiles.length) localStorage.setItem(LEFT_OUT_KEY, JSON.stringify(profiles))
    else localStorage.removeItem(LEFT_OUT_KEY)
  } catch {
    // Kept for this window only.
  }
  window.dispatchEvent(new Event(LEFT_OUT_EVENT))
}

/** Sent in this window when Show in All changes, so what reads it (the Inbox's profiles) reads it again. */
export const LEFT_OUT_EVENT = 'conduit-left-out'

/** Calls `changed` when Show in All changes in this window or another (its storage key); returns the unsubscribe. */
export function onLeftOutChange(changed: () => void): () => void {
  const again = (e: Event) => {
    if (e instanceof StorageEvent && e.key !== null && e.key !== LEFT_OUT_KEY) return
    changed()
  }
  window.addEventListener(LEFT_OUT_EVENT, again)
  window.addEventListener('storage', again)
  return () => {
    window.removeEventListener(LEFT_OUT_EVENT, again)
    window.removeEventListener('storage', again)
  }
}

/**
 * The profiles New Chat offers under All, as the phone's "New chat in" menu
 * (issue 394): the ones All lists, the main profile first, then in the
 * column's order. Fewer than two means there's nothing to ask.
 */
export function newChatProfiles<B extends { name: string; isDefault?: boolean }>(bots: B[], leftOut: string[]): B[] {
  const included = new Set(includedInAll(bots.map(b => b.name), leftOut).map(p => p.toLowerCase()))
  const listed = bots.filter(b => included.has(b.name.toLowerCase()))
  return [...listed.filter(b => b.isDefault), ...listed.filter(b => !b.isDefault)]
}

/**
 * The bot a New Chat that asked for none goes to (issue 1041), by the phone's rule, "All with one profile in it: that
 * one": the one bot New Chat would offer under All (`newChatProfiles`, as the chat list's + button picks). Null when
 * All holds more than one, or when the one is the server's default, which takes such a chat anyway; null too while
 * the roster isn't read yet.
 */
export function soleBotInAll<B extends { name: string; isDefault?: boolean }>(bots: B[] | null | undefined, leftOut: string[]): string | null {
  const offered = newChatProfiles(bots ?? [], leftOut)
  return offered.length === 1 && !offered[0].isDefault ? offered[0].name : null
}
