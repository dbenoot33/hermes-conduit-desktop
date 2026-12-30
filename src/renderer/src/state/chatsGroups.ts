import { isHostKey, STATUS_KEYS, type ChatFilterKey } from './chatMarks'
import type { Room } from './groups'
import type { OtherRoom } from './keptHosts'
import { copyRoom, type RoomCopy } from './roomCopies'
import { searchFold } from './searchFold'

/** The Group chats section's place among the folded sections the chat list remembers. */
export const GROUPS_KEY = 'groups'
/** The rows Group chats lists before Show more, so the chats under it stay in sight. */
export const GROUPS_SHOWN_FIRST = 3

/** A group chat as the Chats list's Group chats section lists it (desktop#2649). */
export interface ListedGroup {
  key: string
  /** The dashboard it's talked in from. */
  host: string
  from: { kind: 'room'; room: Room } | { kind: 'copy'; copy: RoomCopy } | { kind: 'other'; other: OtherRoom }
  /** Its name and members, a copy's as the room it is of. */
  room: Room
  unread: boolean
  /** An approval in it waits on the person. */
  waiting: boolean
}

/** One room's key, the same for its row and for the one open. */
export const groupKey = (host: string, kind: 'room' | 'copy', id: string) => `group:${host}\n${kind}\n${id}`

/** Every group chat, in the order the Bots list has them. */
export function listedGroups(
  here: string,
  groups: { rooms: readonly Room[]; copies: readonly RoomCopy[]; before: readonly OtherRoom[]; after: readonly OtherRoom[] },
  marks: { unread: (room: Room, host: string) => boolean; waiting: ReadonlySet<string> }
): ListedGroup[] {
  const other = (one: OtherRoom): ListedGroup => ({
    key: groupKey(one.host, one.kind, one.kind === 'room' ? one.room.roomId : one.copy.id),
    host: one.host,
    from: { kind: 'other', other: one },
    room: one.kind === 'room' ? one.room : copyRoom(one.copy),
    unread: one.kind === 'room' && marks.unread(one.room, one.host),
    waiting: false
  })
  return [
    ...groups.before.map(other),
    ...groups.copies.map(copy => ({
      key: groupKey(here, 'copy', copy.id),
      host: here,
      from: { kind: 'copy' as const, copy },
      room: copyRoom(copy),
      unread: false,
      waiting: marks.waiting.has(copy.id)
    })),
    ...groups.rooms.map(room => ({ key: groupKey(here, 'room', room.roomId), host: here, from: { kind: 'room' as const, room }, room, unread: marks.unread(room, here), waiting: false })),
    ...groups.after.map(other)
  ]
}

/**
 * The group chats the list as it stands is about. A room belongs to its dashboard, not to one profile, so every face
 * of this dashboard lists them; another dashboard's show in All, or on that dashboard's own faces. Unread and
 * Needs approval list any of theirs, as they do chats, and any other filter is about chats alone. A search finds them
 * by name. Hidden in Settings, only a search lists them, or Needs approval one that waits on the person.
 */
export function groupsInView(
  groups: readonly ListedGroup[],
  view: { here: string; profile: string | null; otherHost?: string; filters: readonly ChatFilterKey[]; query: string; openKey?: string | null; hidden?: boolean }
): ListedGroup[] {
  const hosts = new Set(view.filters.filter(isHostKey).map(key => key.slice(5)))
  const narrowing = view.filters.filter(key => !isHostKey(key))
  if (!narrowing.every(key => STATUS_KEYS.includes(key))) return []
  const words = searchFold(view.query.trim())
  return groups.filter(
    group =>
      (!view.hidden || !!words || (narrowing.includes('waiting') && group.waiting)) &&
      (view.otherHost ? group.host === view.otherHost : group.host === view.here || !view.profile) &&
      (!hosts.size || hosts.has(group.host)) &&
      (!narrowing.length || (narrowing.includes('unread') && group.unread && group.key !== view.openKey) || (narrowing.includes('waiting') && group.waiting)) &&
      (!words || searchFold(group.room.name).includes(words))
  )
}

/**
 * Where the section goes among the list's: under Pinned and Today, over the categories and older days (hermes-conduit
 * issue 5660); after them all when grouped by profile. The index of the section it follows, -1 for ahead of every one.
 */
export function groupsPlace(sections: readonly { key: string }[], grouped: boolean): number {
  return grouped ? sections.length - 1 : sections.reduce((last, section, at) => (section.key === 'date:pinned' || section.key === 'date:today' ? at : last), -1)
}

/** The rows drawn: the first few, with each one unread, waiting or open past them, until Show more. */
export function drawnGroups(groups: readonly ListedGroup[], showsAll: boolean, openKey: string | null): { rows: ListedGroup[]; hidden: number; extra: number } {
  const kept = groups.filter((group, index) => index < GROUPS_SHOWN_FIRST || group.unread || group.waiting || group.key === openKey)
  const past = groups.length - kept.length
  return showsAll ? { rows: [...groups], hidden: 0, extra: past } : { rows: kept, hidden: past, extra: 0 }
}
