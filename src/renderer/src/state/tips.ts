/**
 * Conduit's one-time tips, the desktop's TipKit (the phone's
 * BotsHomeGesturesTip, AvatarShapeTip and HelperModelTip): a card beside what it teaches,
 * shown until it's closed or what it shows is used, then never again on this
 * computer. One shows at a time: the first in TIPS order whose place is on
 * screen, its rule holding, and not yet done. Done is kept in local storage,
 * so every window agrees and the storage backup keeps it.
 */
import { useEffect, useSyncExternalStore } from 'react'

/**
 * Every tip, in the order they take turns when two could show: the one in a panel the person opened first, then the
 * Workstreams guide's offer in the chat (discovery.ts), then the smaller ones in the Bots list.
 */
export const TIPS = ['helperModel', 'workstreams', 'botsGestures', 'avatarShape'] as const
export type TipId = (typeof TIPS)[number]

export const TIPS_DONE_KEY = 'conduit.tips.done'

/** The tips done on this computer: closed, or what they show was used. */
export function doneTips(storage?: Pick<Storage, 'getItem'>): Set<TipId> {
  try {
    // Inside the try: with storage turned off, reading localStorage itself throws.
    const value = JSON.parse((storage ?? localStorage).getItem(TIPS_DONE_KEY) ?? '[]') as unknown
    return new Set(Array.isArray(value) ? value.filter((id): id is TipId => (TIPS as readonly string[]).includes(id)) : [])
  } catch {
    return new Set()
  }
}

/** The tip that shows of those `wanted` (their place on screen, their rule holding), or null. */
export function shownTip(wanted: ReadonlySet<TipId>, done: ReadonlySet<TipId>): TipId | null {
  return TIPS.find(id => wanted.has(id) && !done.has(id)) ?? null
}

const listeners = new Set<() => void>()
/** How many mounted places want each tip now. */
const wanting = new Map<TipId, number>()
let done: Set<TipId> | null = null
let shown: TipId | null = null
/** Guides open in a chat now: no tip shows beside one. */
let held = 0

function recompute(): void {
  done ??= doneTips()
  const next = held ? null : shownTip(new Set([...wanting].filter(([, count]) => count > 0).map(([id]) => id)), done)
  if (next === shown) return
  shown = next
  for (const listener of listeners) listener()
}

/**
 * The tip is done for good: closed, or the person did what it shows. Kept
 * even when storage refuses, for the rest of this run.
 */
export function retireTip(id: TipId, storage?: Pick<Storage, 'getItem' | 'setItem'>): void {
  const kept = doneTips(storage)
  done = new Set([...(done ?? []), ...kept, id])
  // Written whenever the store lags this run, so an earlier refused retire
  // lands once the store takes writes again.
  if (TIPS.some(tip => done!.has(tip) && !kept.has(tip))) {
    try {
      ;(storage ?? localStorage).setItem(TIPS_DONE_KEY, JSON.stringify(TIPS.filter(tip => done!.has(tip))))
    } catch {
      // Done for this run.
    }
  }
  recompute()
}

/** The tips wait while a guide is open; the answer lets them go on. */
export function holdTips(): () => void {
  held += 1
  recompute()
  let over = false
  return () => {
    if (over) return
    over = true
    held -= 1
    recompute()
  }
}

/** The store's tips with this run's: a retire the store refused stays done until the run ends. */
const readAgain = () => new Set([...(done ?? []), ...doneTips()])

/** Another window retired one: read the store again. */
function storageChanged(event: StorageEvent): void {
  if (event.key !== TIPS_DONE_KEY && event.key !== null) return
  done = readAgain()
  recompute()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('storage', storageChanged)
    // Another window may have retired one while no tip here was listening.
    done = readAgain()
    queueMicrotask(recompute)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) window.removeEventListener('storage', storageChanged)
  }
}

/**
 * Whether `id`'s card shows here. `wanted` is its place being on screen with
 * its rule holding (Bots' gestures: two or more bots to arrange, no search);
 * the card shows only while no tip ahead of it in TIPS order shows.
 */
export function useTip(id: TipId, wanted: boolean): boolean {
  useEffect(() => {
    if (!wanted) return
    wanting.set(id, (wanting.get(id) ?? 0) + 1)
    recompute()
    return () => {
      wanting.set(id, (wanting.get(id) ?? 1) - 1)
      recompute()
    }
  }, [id, wanted])
  const snapshot = () => shown === id
  // A server render (the tests' static markup) shows no tip: one shows once mounted.
  return useSyncExternalStore(subscribe, snapshot, () => false) && wanted
}

/** For tests: forget what this run knows, so the next read takes the store. */
export function resetTipsForTests(): void {
  wanting.clear()
  held = 0
  done = null
  shown = null
}
