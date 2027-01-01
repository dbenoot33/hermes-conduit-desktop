/**
 * A guest chat's words that aren't sent: what a refused send gave back, until the box takes it or
 * it's removed, and what's in the box, for a chat closed and opened again. Kept outside the chat's
 * component, which can be closed while its send is on its way. In this window's memory only (the
 * guest app is in one window), so neither outlives it. Each belongs to one sharing of the bot, so
 * one shared again starts with an empty box. Conduit on iPhone's twin is GuestSession.unsent and
 * boxWords.
 */
import { useSyncExternalStore } from 'react'

/** A chat's draft: its id, `new` for the bot's new chat, or a call's own until it has one. */
export interface GuestDraftPlace { owner: string; bot: string; share?: string; chat: string }

interface Kept { place: GuestDraftPlace; words: readonly string[] }
const NONE: readonly string[] = []
const unsent = new Map<string, Kept>()
const boxes = new Map<string, { place: GuestDraftPlace; words: string }>()
const listeners = new Set<() => void>()

export const placeKey = (place: GuestDraftPlace) => JSON.stringify([place.owner, place.bot, place.share ?? null, place.chat])
const changed = () => { for (const listener of listeners) listener() }

/** Returned words go after what's there, as everywhere in Conduit. */
export const joinWords = (words: string, returned: string) => (words ? `${words}\n\n${returned}` : returned)

/** Oldest first; the same array until it changes (a store's snapshot must be stable). */
export const unsentWords = (place: GuestDraftPlace): readonly string[] => unsent.get(placeKey(place))?.words ?? NONE

export function keepUnsentWords(place: GuestDraftPlace, text: string): void {
  if (!text.trim()) return
  unsent.set(placeKey(place), { place, words: [...unsentWords(place), text] })
  changed()
}

/** Takes refused words out, to go in the box or to be thrown away: all of them, or the newest. Null when there are none. */
export function takeUnsentWords(place: GuestDraftPlace, newest = false): string | null {
  const words = unsentWords(place)
  if (!words.length) return null
  if (newest && words.length > 1) unsent.set(placeKey(place), { place, words: words.slice(0, -1) })
  else unsent.delete(placeKey(place))
  changed()
  return newest ? words.at(-1)! : words.reduce(joinWords, '')
}

export const boxWords = (place: GuestDraftPlace): string => boxes.get(placeKey(place))?.words ?? ''

export function setBoxWords(place: GuestDraftPlace, words: string): void {
  if (words) boxes.set(placeKey(place), { place, words })
  else boxes.delete(placeKey(place))
}

/** A new chat got its id: its words follow it. */
export function moveWords(from: GuestDraftPlace, to: GuestDraftPlace): void {
  if (placeKey(from) === placeKey(to)) return
  const box = boxWords(from)
  setBoxWords(from, '')
  if (box) setBoxWords(to, joinWords(boxWords(to), box))
  const words = unsentWords(from)
  if (!words.length) return
  unsent.delete(placeKey(from))
  unsent.set(placeKey(to), { place: to, words: [...unsentWords(to), ...words] })
  changed()
}

/** An owner left or revoked, or a bot no longer shared (or shared anew), takes its words along. */
export function keepWordsOnlyFor(owners: readonly { inbox: string; joined: boolean; bots: readonly { id: string; share?: string }[] }[]): void {
  const stays = ({ place }: { place: GuestDraftPlace }) =>
    owners.some((o) => o.inbox === place.owner && o.joined && o.bots.some((b) => b.id === place.bot && b.share === place.share))
  for (const [key, box] of boxes) if (!stays(box)) boxes.delete(key)
  const before = unsent.size
  for (const [key, kept] of unsent) if (!stays(kept)) unsent.delete(key)
  if (unsent.size !== before) changed()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useUnsentWords = (place: GuestDraftPlace) => useSyncExternalStore(subscribe, () => unsentWords(place))
