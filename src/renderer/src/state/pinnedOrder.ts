/**
 * The Pinned section in the order the person sets, after the phone's
 * PinnedChatOrder (issue 1354): a pinned chat dragged in place, or moved up
 * or down from its menu. Hermes keeps whether a chat is pinned, not where it
 * sits, so the order is kept here per host and profile under each chat's
 * pin id (its lineage root, so a compacted chat keeps its place), and goes
 * to the host's synced preferences as `chats.pinned_order`, where a phone
 * with Sync across devices on reads it. Until a profile's pins are ordered
 * they follow recent activity; a chat pinned since goes on top, and an
 * unpinned one leaves the order. With every profile listed, the mixed
 * section also keeps which profile holds each place, on this computer only.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChatRow } from './chats'

export interface PinnedOrders {
  /** Each profile's pin ids, top first. */
  byProfile: Record<string, string[]>
  /** The mixed Pinned section, top first: `profile\u001fpin id`. */
  mixed: string[]
}

export const SYNC_KEY = 'chats.pinned_order'
export const PREFS_PATH = '/api/plugins/conduit_push/conduit-prefs'

export const pinIdOf = (row: ChatRow) => row.lineageRoot || row.id
export const profileOf = (row: ChatRow) => (row.profile || 'default').toLowerCase()
export const mixedKey = (row: ChatRow) => `${profileOf(row)}\u001f${pinIdOf(row)}`
export const rowHostOf = (row: ChatRow, activeHost: string): string => {
  const other = (row as ChatRow & { host?: unknown }).host
  return typeof other === 'string' && other ? other : activeHost
}
export const combinedMixedKey = (row: ChatRow, activeHost: string) => `${rowHostOf(row, activeHost)}\u001f${profileOf(row)}\u001f${pinIdOf(row)}`
const combinedSlotOf = (row: ChatRow, activeHost: string) => `${rowHostOf(row, activeHost)}\u001f${profileOf(row)}`

const EMPTY_ORDERS: PinnedOrders = { byProfile: {}, mixed: [] }

const sameIds = (a: readonly string[] | undefined, b: readonly string[] | undefined): boolean =>
  (a?.length ?? 0) === (b?.length ?? 0) && (a ?? []).every((id, i) => id === b?.[i])

/** `rows` (in activity order) with those `order` names after the ones it doesn't, in its order. */
function byOrder<T>(rows: T[], order: string[], id: (row: T) => string): T[] {
  if (!order.length) return rows
  const index = new Map(order.map((key, i) => [key, i]))
  const unnamed = rows.filter(r => !index.has(id(r)))
  const named = rows.filter(r => index.has(id(r))).sort((a, b) => index.get(id(a))! - index.get(id(b))!)
  return [...unnamed, ...named]
}

/**
 * The pinned rows, given in activity order, as the section shows them. One
 * profile's follow its order. Several profiles' take the places the mixed
 * order gives each profile, and each profile's chats fill its places in
 * that profile's own order.
 */
export function arrangePinned(rows: ChatRow[], orders: PinnedOrders): ChatRow[] {
  const profiles = [...new Set(rows.map(profileOf))]
  const own = new Map(
    profiles.map(p => [
      p,
      byOrder(
        rows.filter(r => profileOf(r) === p),
        orders.byProfile[p] ?? [],
        pinIdOf
      )
    ])
  )
  if (profiles.length < 2) return own.get(profiles[0]!) ?? rows
  const places = byOrder(rows, orders.mixed, mixedKey).map(profileOf)
  const next = new Map(profiles.map(p => [p, 0]))
  return places.map(p => {
    const at = next.get(p)!
    next.set(p, at + 1)
    return own.get(p)![at]!
  })
}

/**
 * The pinned rows across one or more combined dashboards (issue 1427), given
 * in activity order. When every row belongs to one host, follows that host's
 * own `arrangePinned` order; across several hosts, takes the places the local
 * combined mixed order gives each `(host, profile)` slot and fills each slot
 * in that `(host, profile)`'s own synced order.
 */
export function arrangeCombinedPinned(
  rows: ChatRow[],
  activeHost: string,
  ordersByHost: Readonly<Record<string, PinnedOrders>>,
  combinedMixed: readonly string[]
): ChatRow[] {
  if (!rows.length) return []
  const hosts = [...new Set(rows.map(r => rowHostOf(r, activeHost)))]
  if (hosts.length < 2) return arrangePinned(rows, ordersByHost[hosts[0]!] ?? EMPTY_ORDERS)
  const slots = [...new Set(rows.map(r => combinedSlotOf(r, activeHost)))]
  const own = new Map(
    slots.map(slot => {
      const slotRows = rows.filter(r => combinedSlotOf(r, activeHost) === slot)
      const h = rowHostOf(slotRows[0]!, activeHost)
      const p = profileOf(slotRows[0]!)
      return [slot, byOrder(slotRows, ordersByHost[h]?.byProfile[p] ?? [], pinIdOf)]
    })
  )
  const places = byOrder(rows, [...combinedMixed], r => combinedMixedKey(r, activeHost)).map(r => combinedSlotOf(r, activeHost))
  const next = new Map(slots.map(s => [s, 0]))
  return places.map(slot => {
    const at = next.get(slot)!
    next.set(slot, at + 1)
    return own.get(slot)![at]!
  })
}

/** The section after moving the row at `from` to `to`; the same list when nothing moves. */
export function moved<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list
  const next = [...list]
  const [row] = next.splice(from, 1)
  next.splice(to, 0, row!)
  return next
}

/**
 * The combined order after the unified section became `section` (its
 * `combinedMixedKey`s, top first). A `(host, profile)` the section doesn't
 * show (a host offline or not read yet, a profile left out of All) keeps its
 * saved places: each of its keys stays after the shown key it followed, so it
 * lands back where it was when it returns (desktop#1438).
 */
export function mergedCombinedOrder(saved: readonly string[], section: readonly string[]): string[] {
  const slotOfKey = (key: string) => key.slice(0, key.lastIndexOf('\u001f'))
  const shownSlots = new Set(section.map(slotOfKey))
  const shownKeys = new Set(section)
  const leading: string[] = []
  const after = new Map<string, string[]>()
  let anchor: string | null = null
  for (const key of saved) {
    if (shownSlots.has(slotOfKey(key))) {
      if (shownKeys.has(key)) anchor = key
      continue
    }
    if (anchor === null) leading.push(key)
    else after.set(anchor, [...(after.get(anchor) ?? []), key])
  }
  return [...leading, ...section.flatMap(key => [key, ...(after.get(key) ?? [])])]
}

/** The orders after the section became `section`: each profile it shows takes its rows' order, and a mixed section its places too. */
export function ordered(orders: PinnedOrders, section: ChatRow[]): PinnedOrders {
  const byProfile = { ...orders.byProfile }
  const profiles = [...new Set(section.map(profileOf))]
  for (const p of profiles) byProfile[p] = section.filter(r => profileOf(r) === p).map(pinIdOf)
  return { byProfile, mixed: profiles.length > 1 ? section.map(mixedKey) : orders.mixed }
}

/** The order the host keeps for a profile, from its synced preferences; null when it has none. */
export function hostOrder(response: unknown): string[] | null {
  const values = (response as { values?: Record<string, { value?: unknown }> } | null)?.values
  const value = values?.[SYNC_KEY]?.value
  if (!Array.isArray(value)) return null
  const ids = value.filter((id): id is string => typeof id === 'string' && !!id.trim())
  return [...new Set(ids)]
}

/** `orders` without `row`'s place; the same orders when it had none. */
export function without(orders: PinnedOrders, row: ChatRow): PinnedOrders {
  const profile = profileOf(row)
  const id = pinIdOf(row)
  const mine = orders.byProfile[profile] ?? []
  const key = mixedKey(row)
  const inMine = mine.includes(id)
  const mixed = orders.mixed.filter(k => k !== key)
  if (!inMine && mixed.length === orders.mixed.length) return orders
  // A chat that only sat in `mixed` must not create an empty per-profile order.
  return {
    byProfile: inMine ? { ...orders.byProfile, [profile]: mine.filter(x => x !== id) } : orders.byProfile,
    mixed
  }
}

export const prefsPath = (profile: string) => (profile && profile !== 'default' ? `${PREFS_PATH}?profile=${encodeURIComponent(profile)}` : PREFS_PATH)

const storageKey = (host: string) => `conduit.pinnedChatOrder.${host}`
const COMBINED_ORDER_KEY = 'conduit.combinedPinnedChatOrder'

export function loadOrders(host: string): PinnedOrders {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(host)) ?? '{}') as Partial<PinnedOrders>
    const byProfile: Record<string, string[]> = {}
    for (const [profile, ids] of Object.entries(raw.byProfile ?? {}))
      if (Array.isArray(ids)) byProfile[profile.toLowerCase()] = ids.filter(id => typeof id === 'string')
    return { byProfile, mixed: Array.isArray(raw.mixed) ? raw.mixed.filter(k => typeof k === 'string') : [] }
  } catch {
    return { byProfile: {}, mixed: [] }
  }
}

export function saveOrders(host: string, orders: PinnedOrders): void {
  try {
    localStorage.setItem(storageKey(host), JSON.stringify(orders))
  } catch {
    // Kept for this window only.
  }
}

/** The combined group's mixed Pinned order (`host\u001fprofile\u001fpinId`), kept on this computer only. */
export function loadCombinedOrder(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(COMBINED_ORDER_KEY) ?? '[]') as unknown
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string' && k.includes('\u001f')) : []
  } catch {
    return []
  }
}

export function saveCombinedOrder(order: readonly string[]): void {
  try {
    if (order.length) localStorage.setItem(COMBINED_ORDER_KEY, JSON.stringify(order))
    else localStorage.removeItem(COMBINED_ORDER_KEY)
  } catch {
    // Kept for this window only.
  }
}

const INSTALLATION_KEY = 'conduit.installationId'

/** This computer's id for the host's synced preferences, made once. */
export function installationId(): string {
  try {
    const kept = localStorage.getItem(INSTALLATION_KEY)
    if (kept && /^[A-Za-z0-9_-]{8,64}$/.test(kept)) return kept
    const made = `desktop-${crypto.randomUUID().replace(/-/g, '')}`
    localStorage.setItem(INSTALLATION_KEY, made)
    return made
  } catch {
    return 'desktop-unsaved'
  }
}

type Http = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>
type OtherHttp = (host: string, method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

export const DEVICE_NAME = 'CollaborativeIA for desktop'

/** Sent on the window when a host's saved orders changed outside the list, with the host: the list reads them again. */
export const ORDERS_CHANGED = 'conduit:pinned-order'

const sendOrder = (http: Http, name: string, ids: string[] | undefined) =>
  void http('PUT', prefsPath(name), {
    installation_id: installationId(),
    device: DEVICE_NAME,
    changes: { [SYNC_KEY]: ids?.length ? ids : null }
  }).catch(() => undefined)

/**
 * Drops seen per `(host, profile)`, kept in this computer's storage so a drop in
 * another window (a pop-out's unpin, `useWindowChatMenu`) is seen by the window
 * holding the launch read. A drop of a chat the saved order does not hold yet
 * writes nothing (`without` hands the same orders back), so the launch read
 * compares this count as well as the order: an unpin made while the read is in
 * flight is kept even then (issue 1444).
 */
const dropCounts = new Map<string, number>()
// One separator that a host or a profile name cannot hold, so two `(host, profile)` pairs never share a key.
const dropSlot = (targetHost: string, profile: string) => `${targetHost}|${profile}`
const dropEpochKey = (targetHost: string, profile: string) => `conduit.pinnedDropEpoch.${dropSlot(targetHost, profile)}`
function dropsOf(targetHost: string, profile: string): number {
  const seen = dropCounts.get(dropSlot(targetHost, profile)) ?? 0
  try {
    const stored = Number(localStorage.getItem(dropEpochKey(targetHost, profile)))
    // Never lower than a bump this window saw: a failed write leaves storage behind.
    if (Number.isFinite(stored)) return Math.max(stored, seen)
  } catch {
    // Kept in this window only.
  }
  return seen
}
function noteDrop(targetHost: string, profile: string): void {
  const next = dropsOf(targetHost, profile) + 1
  dropCounts.set(dropSlot(targetHost, profile), next)
  try {
    localStorage.setItem(dropEpochKey(targetHost, profile), String(next))
  } catch {
    // Kept in this window only.
  }
}

/**
 * A chat unpinned or archived from outside the list (the open chat's header
 * menu) leaves the saved order as one unpinned from its row does, so pinning
 * it again puts it on top (desktop#503): saved here, sent to the host when
 * its profile's order changed, and the list is told to read it again.
 */
export function dropFromSavedOrder(host: string, row: ChatRow, http: Http): void {
  const orders = loadOrders(host)
  const profile = profileOf(row)
  noteDrop(host, profile)
  const next = without(orders, row)
  const combined = loadCombinedOrder()
  const cKey = combinedMixedKey(row, host)
  const nextCombined = combined.filter(k => k !== cKey)
  const combinedChanged = nextCombined.length !== combined.length
  if (next === orders && !combinedChanged) return
  if (next !== orders) saveOrders(host, next)
  if (combinedChanged) saveCombinedOrder(nextCombined)
  if ((orders.byProfile[profile] ?? []).length !== (next.byProfile[profile] ?? []).length) sendOrder(http, row.profile || profile, next.byProfile[profile])
  window.dispatchEvent(new CustomEvent(ORDERS_CHANGED, { detail: host }))
}

/**
 * Where one `(host, profile)` slot's launch read stands. `done` keeps that
 * answer and never asks again this launch; `failed` asks again after a
 * backoff, so a read that failed does not leave the local order in charge
 * until the next launch; `dropped` asks again at once, when the profile left
 * the pinned set while its read was still out and came back (issue 1454).
 */
interface LaunchRead {
  state: 'asked' | 'done' | 'failed' | 'dropped'
  /** Reads of this slot that failed, counted against `LAUNCH_READ_ATTEMPTS`. */
  failures: number
  /** The local order when the slot's first read went out: a retry keeps this snapshot, so a write
   *  made during a failed read's wait is still newer than the answer that finally lands (issue 1444). */
  askedAt: string[] | undefined
  /** The `(host, profile)` drop count at that first read, beside `askedAt`. */
  askedDrops: number
}

/** How many failed launch reads a slot asks again before the local order stands in. */
export const LAUNCH_READ_ATTEMPTS = 3
/** The wait before a slot's next launch read; it grows with each failure. */
export const LAUNCH_RETRY_MS = 1500

/**
 * The host's orders for the list — plus each live kept host's when combined
 * dashboards are on (issue 1427): read from this computer, then each
 * `(host, profile)` with pinned chats takes its host's synced copy once per
 * launch, where it has one, asked again after a failed read (with a backoff) or
 * after the profile left the pinned set and came back while its read was out
 * (issue 1454). A move or an unpin saves
 * here and sends the profiles it changed to each owning host. A host without
 * the route keeps the order here.
 */
export function usePinnedOrder(
  host: string,
  rows: ChatRow[] | null,
  http: Http,
  otherRows?: readonly (ChatRow & { host: string })[],
  otherHttp?: OtherHttp,
  combinedGroup?: boolean | null
) {
  const [orders, setOrders] = useState<PinnedOrders>(() => loadOrders(host))
  const [otherOrders, setOtherOrders] = useState<Record<string, PinnedOrders>>({})
  const [combinedOrder, setCombinedOrder] = useState<string[]>(loadCombinedOrder)
  // Each `(host, profile)` slot's launch read, keyed by profile here and by `host\u001fprofile`
  // for a kept host; and the wait before a slot's next read, so a failed one is asked again.
  const reads = useRef(new Map<string, LaunchRead>())
  const retryTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  // A read that answers after the list changed is kept or dropped by the list as it is now, not as
  // it was when the read went out. A kept host's slot carries `host\u001fprofile` as its key, a
  // profile of this host is the bare name.
  const keptSlot = (key: string) => key.includes('\u001f')
  // Slots whose backoff has elapsed. Only such a slot is asked again when the effect re-runs, so
  // one slot's wake-up does not re-ask every other failing profile in the same list.
  const dueReads = useRef(new Set<string>())
  const [retryTick, setRetryTick] = useState(0)
  /** Asks a slot again after its backoff: the next render runs the effect that reads it. */
  const retryLaunchRead = useCallback((key: string, failures: number) => {
    if (failures >= LAUNCH_READ_ATTEMPTS) return
    // A later failure's longer wait replaces an earlier one, so the pacing holds even when an
    // unrelated re-render asked the slot again in between.
    const kept = retryTimers.current.get(key)
    if (kept !== undefined) clearTimeout(kept)
    const id = setTimeout(() => {
      retryTimers.current.delete(key)
      dueReads.current.add(key)
      setRetryTick(tick => tick + 1)
    }, LAUNCH_RETRY_MS * failures)
    retryTimers.current.set(key, id)
  }, [])
  /** A slot's answer arrived, or it is asked again now: no wait of its own is needed any more. */
  const settleLaunchRead = useCallback((key: string) => {
    dueReads.current.delete(key)
    const kept = retryTimers.current.get(key)
    if (kept === undefined) return
    clearTimeout(kept)
    retryTimers.current.delete(key)
  }, [])
  // Forget the combined interleaving when the combined group falls below two dashboards.
  useEffect(() => {
    if (combinedGroup !== false || !combinedOrder.length) return
    setCombinedOrder([])
    saveCombinedOrder([])
  }, [combinedGroup, combinedOrder.length])
  useEffect(() => {
    setOrders(loadOrders(host))
    setCombinedOrder(loadCombinedOrder())
    reads.current = new Map()
    dueReads.current.clear()
    // The open chat's header menu changed what's saved (dropFromSavedOrder).
    const changed = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail
      if (detail === host) setOrders(loadOrders(host))
      else if (typeof detail === 'string')
        setOtherOrders(current => (detail in current ? { ...current, [detail]: loadOrders(detail) } : current))
      setCombinedOrder(loadCombinedOrder())
    }
    // Another window saved them (a pop-out filing its chat): its event doesn't reach this window.
    const stored = (event: StorageEvent) => {
      if (event.key === storageKey(host)) setOrders(loadOrders(host))
      else if (event.key === COMBINED_ORDER_KEY) setCombinedOrder(loadCombinedOrder())
      else if (event.key?.startsWith('conduit.pinnedChatOrder.')) {
        const storedHost = event.key.slice('conduit.pinnedChatOrder.'.length)
        setOtherOrders(current => (storedHost in current ? { ...current, [storedHost]: loadOrders(storedHost) } : current))
      }
    }
    window.addEventListener(ORDERS_CHANGED, changed)
    window.addEventListener('storage', stored)
    return () => {
      window.removeEventListener(ORDERS_CHANGED, changed)
      window.removeEventListener('storage', stored)
      // A new host reads its own slots; a wait left from the old one would wake for nothing.
      for (const id of retryTimers.current.values()) clearTimeout(id)
      retryTimers.current.clear()
    }
  }, [host])
  // Each profile's name as Hermes lists it, for its synced copy's address; orders are kept by its lowercase.
  const names = useRef(new Map<string, string>())
  for (const r of rows ?? []) if (r.profile) names.current.set(`${host}\u001f${profileOf(r)}`, r.profile)
  for (const r of otherRows ?? []) if (r.profile) names.current.set(`${r.host}\u001f${profileOf(r)}`, r.profile)
  const nameOf = (targetHost: string, profile: string) => names.current.get(`${targetHost}\u001f${profile}`) ?? profile
  const profiles = [...new Set((rows ?? []).filter(r => r.pinned).map(profileOf))].sort().join('\n')
  useEffect(() => {
    // A read whose profile left the pinned set is dropped here, where the new set is known; pinning
    // it again asks it once more instead of leaving it unread (issue 1454). Every read that is still
    // out is looked at, not only those of the previous run, so one that left a run later is caught.
    const pinned = new Set(profiles ? profiles.split('\n') : [])
    for (const [key, read] of reads.current) {
      if (read.state === 'asked' && !keptSlot(key) && !pinned.has(key))
        reads.current.set(key, { ...read, state: 'dropped' })
    }
    if (!host || !profiles) return
    for (const profile of profiles.split('\n')) {
      const seen = reads.current.get(profile)
      if (seen?.state === 'done' || (seen?.failures ?? 0) >= LAUNCH_READ_ATTEMPTS) continue
      // Still out: its own answer is taken below, or the next run drops it when the profile left the
      // pinned set. Asking again while it is out would spend a read and throw the answer away.
      if (seen?.state === 'asked') continue
      // A failed read waits out its own backoff; another slot's wake-up must not ask it early.
      if (seen?.state === 'failed' && !dueReads.current.has(profile)) continue
      // The copy this computer holds as the slot's first read goes out, kept for a retry too. A drag,
      // a menu move or an unpin while it is in flight, or while a failed read waits, makes the answer
      // older than that copy, so it is dropped rather than reverted to (issue 1444, issue 1454).
      const read: LaunchRead = {
        state: 'asked',
        failures: seen?.failures ?? 0,
        askedAt: seen ? seen.askedAt : loadOrders(host).byProfile[profile],
        askedDrops: seen ? seen.askedDrops : dropsOf(host, profile)
      }
      settleLaunchRead(profile)
      reads.current.set(profile, read)
      const { askedAt, askedDrops, failures } = read
      http('GET', prefsPath(nameOf(host, profile))).then(
        response => {
          // Superseded: the profile left the pinned set, or the host changed.
          if (reads.current.get(profile) !== read) return
          const ids = hostOrder(response)
          // Taken or not, this slot is answered: a newer local copy is never asked again.
          reads.current.set(profile, { ...read, state: 'done' })
          settleLaunchRead(profile)
          if (!ids) return
          if (askedDrops !== dropsOf(host, profile)) return
          if (!sameIds(askedAt, loadOrders(host).byProfile[profile])) return
          setOrders(current => {
            const mine = current.byProfile[profile] ?? []
            if (sameIds(mine, ids)) return current
            const next = { ...current, byProfile: { ...current.byProfile, [profile]: ids } }
            saveOrders(host, next)
            return next
          })
        },
        () => {
          if (reads.current.get(profile) !== read) return
          // A transient failure is asked again after a backoff, so the local order does not
          // silently stand in for the rest of the launch and go out in the next PUT (issue 1454).
          const failed = failures + 1
          reads.current.set(profile, { ...read, state: 'failed', failures: failed })
          retryLaunchRead(profile, failed)
        }
      )
    }
  }, [host, profiles, http, retryTick, retryLaunchRead, settleLaunchRead])
  // Kept hosts with pinned chats: load their saved local orders and read each `(host, profile)`'s synced copy once.
  const otherSlots = [...new Set((otherRows ?? []).filter(r => r.pinned).map(r => `${r.host}\u001f${profileOf(r)}`))].sort().join('\n')
  useEffect(() => {
    // Same sweep as the active host: a kept host's read whose slot left the pinned set is dropped.
    const keptSlots = new Set(otherSlots ? otherSlots.split('\n') : [])
    for (const [key, read] of reads.current) {
      if (read.state === 'asked' && keptSlot(key) && !keptSlots.has(key))
        reads.current.set(key, { ...read, state: 'dropped' })
    }
    if (!otherSlots) return
    const entries = otherSlots.split('\n').map(slot => {
      const sep = slot.indexOf('\u001f')
      return { host: slot.slice(0, sep), profile: slot.slice(sep + 1), slot }
    })
    const otherHostList = [...new Set(entries.map(e => e.host))]
    setOtherOrders(current => {
      let changed = false
      const next = { ...current }
      for (const h of otherHostList) {
        if (!(h in next)) {
          next[h] = loadOrders(h)
          changed = true
        }
      }
      return changed ? next : current
    })
    if (!otherHttp) return
    for (const { host: otherHost, profile, slot } of entries) {
      const seen = reads.current.get(slot)
      if (seen?.state === 'done' || (seen?.failures ?? 0) >= LAUNCH_READ_ATTEMPTS) continue
      // Same as the active host: a read that is still out keeps its answer instead of being asked
      // again, and a failed one waits its own backoff.
      if (seen?.state === 'asked') continue
      if (seen?.state === 'failed' && !dueReads.current.has(slot)) continue
      // Same fence and the same once-per-launch snapshot as the active host: an answer that
      // predates a local write, before the first read or while a retry waits, is dropped (issue 1444).
      const read: LaunchRead = {
        state: 'asked',
        failures: seen?.failures ?? 0,
        askedAt: seen ? seen.askedAt : loadOrders(otherHost).byProfile[profile],
        askedDrops: seen ? seen.askedDrops : dropsOf(otherHost, profile)
      }
      settleLaunchRead(slot)
      reads.current.set(slot, read)
      const { askedAt, askedDrops, failures } = read
      otherHttp(otherHost, 'GET', prefsPath(nameOf(otherHost, profile))).then(
        response => {
          if (reads.current.get(slot) !== read) return
          const ids = hostOrder(response)
          reads.current.set(slot, { ...read, state: 'done' })
          settleLaunchRead(slot)
          if (!ids) return
          if (askedDrops !== dropsOf(otherHost, profile)) return
          if (!sameIds(askedAt, loadOrders(otherHost).byProfile[profile])) return
          setOtherOrders(current => {
            const existing = current[otherHost] ?? loadOrders(otherHost)
            const mine = existing.byProfile[profile] ?? []
            if (sameIds(mine, ids)) return current
            const nextHost = { ...existing, byProfile: { ...existing.byProfile, [profile]: ids } }
            saveOrders(otherHost, nextHost)
            return { ...current, [otherHost]: nextHost }
          })
        },
        () => {
          if (reads.current.get(slot) !== read) return
          // The kept host's read is asked again after a backoff too, so one dropped answer
          // does not leave this host's local order in charge (issue 1454).
          const failed = failures + 1
          reads.current.set(slot, { ...read, state: 'failed', failures: failed })
          retryLaunchRead(slot, failed)
        }
      )
    }
  }, [otherSlots, otherHttp, retryTick, retryLaunchRead, settleLaunchRead])
  const httpFor = useCallback(
    (targetHost: string): Http | null => {
      if (targetHost === host) return http
      if (!otherHttp) return null
      return (method, path, body) => otherHttp(targetHost, method, path, body)
    },
    [host, http, otherHttp]
  )
  const ordersByHost = { ...otherOrders, [host]: orders }
  /** Arranges pinned rows across one or more hosts using each host's synced order and the local combined order. */
  const arrange = useCallback(
    (pinnedRows: ChatRow[]) => arrangeCombinedPinned(pinnedRows, host, ordersByHost, combinedOrder),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [host, orders, otherOrders, combinedOrder]
  )
  /** The Pinned section after a move, top first. `combinedSection` is true only for the unified All Pinned section. */
  const reorder = useCallback(
    (section: ChatRow[], combinedSection = false) => {
      const hostsInSection = [...new Set(section.map(r => rowHostOf(r, host)))]
      for (const targetHost of hostsInSection) {
        const hostRows = section.filter(r => rowHostOf(r, host) === targetHost)
        const prev = targetHost === host ? orders : (otherOrders[targetHost] ?? loadOrders(targetHost))
        const next = ordered(prev, hostRows)
        if (targetHost === host) setOrders(next)
        else setOtherOrders(current => ({ ...current, [targetHost]: next }))
        saveOrders(targetHost, next)
        const targetHttp = httpFor(targetHost)
        if (!targetHttp) continue
        const changedProfiles = [...new Set(hostRows.map(profileOf))].filter(p => !sameIds(prev.byProfile[p], next.byProfile[p]))
        // When reordering a single host's own section (e.g. first reorder of an unordered profile), always sync its listed profiles.
        // A profile that already has a saved order and didn't change isn't sent again (desktop#1438).
        const toSend =
          hostsInSection.length === 1
            ? [...new Set(hostRows.map(profileOf))].filter(p => changedProfiles.includes(p) || !(prev.byProfile[p] ?? []).length)
            : changedProfiles
        for (const profile of toSend) sendOrder(targetHttp, nameOf(targetHost, profile), next.byProfile[profile])
      }
      if (combinedSection && (hostsInSection.length > 1 || combinedOrder.length > 0)) {
        const nextCombined = mergedCombinedOrder(combinedOrder, section.map(r => combinedMixedKey(r, host)))
        setCombinedOrder(nextCombined)
        saveCombinedOrder(nextCombined)
      }
    },
    [orders, otherOrders, combinedOrder, host, httpFor]
  )
  /** An unpinned chat leaves the order, so pinning it again puts it on top. */
  const drop = useCallback(
    (row: ChatRow) => {
      const targetHost = rowHostOf(row, host)
      // Counted even when the order does not hold the chat: a launch read in flight
      // must not put it back (issue 1444).
      noteDrop(targetHost, profileOf(row))
      const prev = targetHost === host ? orders : (otherOrders[targetHost] ?? loadOrders(targetHost))
      const next = without(prev, row)
      if (next !== prev) {
        const profile = profileOf(row)
        if (targetHost === host) setOrders(next)
        else setOtherOrders(current => ({ ...current, [targetHost]: next }))
        saveOrders(targetHost, next)
        const targetHttp = httpFor(targetHost)
        if (targetHttp && (prev.byProfile[profile] ?? []).includes(pinIdOf(row))) sendOrder(targetHttp, nameOf(targetHost, profile), next.byProfile[profile])
      }
      const cKey = combinedMixedKey(row, host)
      if (combinedOrder.includes(cKey)) {
        const nextCombined = combinedOrder.filter(k => k !== cKey)
        setCombinedOrder(nextCombined)
        saveCombinedOrder(nextCombined)
      }
    },
    [orders, otherOrders, combinedOrder, host, httpFor]
  )
  return { orders, arrange, reorder, drop }
}

/** How close to the list's top or bottom edge (px) a dragged row starts scrolling it. */
export const EDGE_ZONE = 56
/** The fastest the list scrolls while dragging (px per frame). */
export const EDGE_MAX_STEP = 18

/**
 * Pixels to scroll the list this frame for a drag at `y`, within a list whose
 * visible box runs `top` to `bottom`: negative scrolls up, positive down, 0 when
 * the pointer is away from both edges. Speed grows toward the edge, and holds
 * at the maximum beyond it (issue 396).
 */
export function edgeScrollStep(y: number, top: number, bottom: number): number {
  const zone = Math.min(EDGE_ZONE, (bottom - top) / 2)
  if (zone <= 0) return 0
  const speed = (depth: number) => Math.max(1, Math.round(Math.min(1, depth / zone) * EDGE_MAX_STEP))
  if (y < top + zone) return -speed(top + zone - y)
  if (y > bottom - zone) return speed(y - (bottom - zone))
  return 0
}
