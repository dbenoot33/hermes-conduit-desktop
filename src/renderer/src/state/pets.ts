/**
 * Hermes' pets (petdex mascots, hermes-agent docs/user-guide/features/pets.md)
 * in Conduit: each bot's pet, read from its own profile, and how it moves.
 *
 * Hermes keeps a pet per profile (`<HERMES_HOME>/pets/<slug>/`, picked in
 * `display.pet`), and its gateway serves it: `pet.info` the sprite sheet and
 * its geometry (sent once per revision), `pet.info.meta` the cheap check,
 * `pet.gallery`, `pet.select`, `pet.disable` and `pet.thumb` for the picker.
 * Every call names the bot's profile, so each bot has its own pet, as a bot
 * is a profile. Conduit draws them: the main window's floating pet for the bot
 * on screen, and a small one by each bot's face.
 *
 * The pose comes from what Conduit already shows about a bot's work, in the
 * same order as Hermes' `derive_pet_state`: a failed turn, a finished one,
 * something waiting on you, a step running, thinking, idle.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react'
import { atom, type ReadableAtom } from 'nanostores'
import { t } from '../../../shared/i18n'
import { gateway, keptGateway, shownHostRpc } from '../gateway'
import { keptLarge, largeKeeper } from './keptLarge'
import { isMissingMethod } from './missingMethod'
import { keptPetsOut, petOutKey } from '../../../shared/petWindows'

export type PetState = 'idle' | 'run' | 'review' | 'wave' | 'jump' | 'failed' | 'waiting'

/** `pet.info` as Hermes answers it; every sprite field is absent while the bot has no pet. */
export interface PetInfo {
  enabled: boolean
  slug?: string
  displayName?: string
  mime?: string
  spritesheetBase64?: string
  spritesheetRevision?: string
  spritesheetUnchanged?: boolean
  frameW?: number
  frameH?: number
  framesPerState?: number
  framesByState?: Record<string, number>
  framesByRow?: Record<string, number>
  loopMs?: number
  scale?: number
  stateRows?: string[]
}

export interface PetGalleryEntry {
  slug: string
  displayName: string
  installed: boolean
  spritesheetUrl?: string
  curated?: boolean | null
  generated?: boolean
}

export interface PetGallery {
  enabled: boolean
  active: string
  pets: PetGalleryEntry[]
}

/** What a bot is doing, as the rest of Conduit already shows it. */
export interface PetActivity {
  /** An approval, a question or a workstream waits on you. */
  needsYou?: boolean
  /** A turn is running. */
  running?: boolean
  /** The running turn's step line (liveDoing.ts), when there is one. */
  doing?: string | null
  /** The turn just ended with an error. */
  failed?: boolean
  /** The turn just finished. */
  done?: boolean
}

/** The pose for a bot's activity, highest first as Hermes orders it: failed, done, waiting on you, a step, thinking, at work, idle. */
export function petStateFor(activity: PetActivity): PetState {
  if (activity.failed) return 'failed'
  if (activity.done) return 'wave'
  if (activity.needsYou) return 'waiting'
  if (activity.running) return activity.doing === t('Thinking…') ? 'review' : 'run'
  return 'idle'
}

export const DEFAULT_FRAME_W = 192
export const DEFAULT_FRAME_H = 208
/** Hermes' own default for `display.pet.scale`. */
export const DEFAULT_PET_SCALE = 0.33

/** The rows of a petdex/Codex sheet, top to bottom, when Hermes doesn't name them. */
export const DEFAULT_STATE_ROWS = ['idle', 'running-right', 'running-left', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review']

const STATE_ROWS: Record<PetState, string[]> = {
  idle: ['idle'],
  wave: ['wave', 'waving'],
  jump: ['jump', 'jumping'],
  run: ['run', 'running'],
  failed: ['failed'],
  review: ['review'],
  waiting: ['waiting']
}

/**
 * Whether a sheet's frame is drawn smoothed: shrunk below its own size (a face's corner, a bot's picture), nearest-pixel
 * sampling skips whole rows of the art and leaves speckles, so it's averaged; drawn at its size or larger, the pixels
 * stay crisp.
 */
export function petSmoothed(drawnHeight: number, frameHeight: number): boolean {
  return drawnHeight < frameHeight
}

/**
 * The sheet row and how many frames it has for a pose. A pose the sheet has no frames for
 * (an older 8-row sheet has no `waiting`) plays idle, as Hermes does.
 */
export function petRow(info: PetInfo, state: PetState): { row: number; frames: number } {
  const rows = info.stateRows?.length ? info.stateRows : DEFAULT_STATE_ROWS
  const fallback = Math.max(1, info.framesPerState ?? 6)
  const indexOf = (pose: PetState) => {
    for (const name of STATE_ROWS[pose]) {
      const index = rows.indexOf(name)
      if (index >= 0) return index
    }
    return -1
  }
  const count = (pose: PetState) => info.framesByState?.[pose] ?? fallback
  const row = indexOf(state)
  if (row >= 0 && count(state) > 0) return { row, frames: count(state) }
  return { row: Math.max(0, indexOf('idle')), frames: Math.max(1, count('idle')) }
}

/**
 * The row a pet walks with, going `dir` (1 right, -1 left): a petdex sheet's own `running-right` / `running-left` rows
 * face their way already (Hermes Desktop's roamWalkRow); a sheet without them runs in place on its `running` row,
 * drawn facing left, so going right it's mirrored.
 */
export function petWalk(info: PetInfo, dir: 1 | -1): { row: number; frames: number; mirror: boolean } {
  const rows = info.stateRows?.length ? info.stateRows : DEFAULT_STATE_ROWS
  const fallback = Math.max(1, info.framesPerState ?? 6)
  const named = (name: string) => {
    const row = rows.indexOf(name)
    if (row < 0) return null
    return { row, frames: Math.max(1, info.framesByRow?.[name] ?? info.framesByState?.[name] ?? info.framesByState?.run ?? fallback) }
  }
  const right = named('running-right')
  const left = named('running-left')
  if (dir > 0) {
    if (right) return { ...right, mirror: false }
    if (left) return { ...left, mirror: true }
  } else {
    if (left) return { ...left, mirror: false }
    if (right) return { ...right, mirror: true }
  }
  return { ...petRow(info, 'run'), mirror: dir > 0 }
}

/** A bot's pet, by dashboard (empty: the one on screen) and profile. */
export const petKey = (host: string | undefined, profile: string | null | undefined) => `${host ?? ''}\n${(profile || 'default').toLowerCase()}`

const NO_PET: PetInfo = { enabled: false }

/** What's known of each pet so far; a key that isn't here hasn't been read. */
const pets = atom<Record<string, PetInfo>>({})
/** What's held for one pet now, for tests and non-React callers. */
export const heldPet = (key: string): PetInfo | undefined => pets.get()[key]
/** Dashboards whose Hermes has no pets (an older one): nothing more is asked of them. */
const unsupported = new Set<string>()
/** How many on screen ask for each pet, so only those are read again. */
const watchers = new Map<string, number>()
const reading = new Map<string, Promise<void>>()
/** The read each key's answer is taken from: one started before a forget isn't. */
const readTokens = new Map<string, object>()

const rpcFor = (host: string) => (host ? keptGateway(host).rpc : gateway.rpc)

function keyParts(key: string): { host: string; profile: string } {
  const at = key.indexOf('\n')
  return { host: key.slice(0, at), profile: key.slice(at + 1) }
}

function publishPet(key: string, info: PetInfo) {
  const current = pets.get()
  if (current[key] === info) return
  pets.set({ ...current, [key]: info })
}

/** Where a bot's pet is kept on disk between launches (keptLarge). */
const keptPetPath = (profile: string) => `pet.info?profile=${encodeURIComponent(profile)}`
const isPet = (kept: unknown): kept is PetInfo => Boolean(kept && typeof kept === 'object' && (kept as PetInfo).enabled && (kept as PetInfo).spritesheetBase64)

/**
 * Reads a bot's pet: the cheap `pet.info.meta` first, then the sheet only when its revision isn't the one already
 * held (`knownRevision`, so an unchanged sheet comes back without its bytes). A sheet is 2 to 3.5 MB and comes over
 * the socket a chat opens on, so the last one is kept on disk: it's drawn at once, and the next launch asks only
 * whether it changed.
 */
export function readPet(key: string): Promise<void> {
  const pending = reading.get(key)
  if (pending) return pending
  const { host, profile } = keyParts(key)
  if (unsupported.has(host)) return Promise.resolve()
  const rpc = rpcFor(host)
  // A read forgotten while it ran (a dashboard switch) publishes nothing: its answer is the old Hermes'.
  const token = {}
  readTokens.set(key, token)
  const publish = (key: string, info: PetInfo) => {
    if (readTokens.get(key) === token) publishPet(key, info)
  }
  const path = keptPetPath(profile)
  const keep = largeKeeper(path, host || undefined)
  const run = (async () => {
    try {
      let held = pets.get()[key]
      if (!held) {
        const kept = await keptLarge(path, host || undefined)
        if (isPet(kept)) {
          held = kept
          publish(key, kept)
        }
      }
      const meta = await rpc<PetInfo>('pet.info.meta', { profile })
      if (!meta?.enabled) {
        publish(key, NO_PET)
        return
      }
      if (held?.enabled && held.spritesheetBase64 && held.slug === meta.slug && held.spritesheetRevision === meta.spritesheetRevision) {
        if (held.scale !== meta.scale || held.displayName !== meta.displayName) publish(key, { ...held, scale: meta.scale, displayName: meta.displayName })
        return
      }
      const info = await rpc<PetInfo>('pet.info', { profile, knownRevision: held?.slug === meta.slug ? held?.spritesheetRevision : undefined })
      if (!info?.enabled) publish(key, NO_PET)
      else if (info.spritesheetUnchanged && held?.spritesheetBase64) publish(key, { ...held, ...info, spritesheetBase64: held.spritesheetBase64 })
      else if (info.spritesheetBase64) {
        publish(key, info)
        if (readTokens.get(key) === token) keep(info)
      } else publish(key, NO_PET)
    } catch (error) {
      if (isMissingMethod(error) && readTokens.get(key) === token) {
        unsupported.add(host)
        publish(key, NO_PET)
      }
      // Anything else keeps what was shown, and the next round asks again.
    } finally {
      if (readTokens.get(key) === token) {
        reading.delete(key)
        readTokens.delete(key)
      }
    }
  })()
  reading.set(key, run)
  return run
}

/** How often a pet on screen is checked for a change made elsewhere (the CLI, Hermes Desktop, the phone). */
export const PET_RECHECK_MS = 120_000
let recheck: ReturnType<typeof setInterval> | null = null

let listening = false
/** Hermes says when a pet changes (`pet.changed`): the pets on screen are read again then, not only on the round. */
function listenForChanges() {
  if (listening || typeof window === 'undefined' || !window.conduit?.onEvent) return
  listening = true
  window.conduit.onEvent(event => {
    if (event.type === 'pet.changed') rereadPets('')
  })
}

function watch(key: string): () => void {
  listenForChanges()
  watchers.set(key, (watchers.get(key) ?? 0) + 1)
  if (!(key in pets.get())) void readPet(key)
  if (!recheck) recheck = setInterval(() => {
    if (document.visibilityState === 'hidden') return
    for (const each of watchers.keys()) void readPet(each)
  }, PET_RECHECK_MS)
  return () => {
    const left = (watchers.get(key) ?? 1) - 1
    if (left > 0) watchers.set(key, left)
    else watchers.delete(key)
    if (!watchers.size && recheck) {
      clearInterval(recheck)
      recheck = null
    }
  }
}

/** Every pet read again now, as Hermes said one changed (`pet.changed`) or Conduit changed one itself. */
export function rereadPets(host?: string) {
  for (const key of watchers.keys()) if (host === undefined || keyParts(key).host === host) void readPet(key)
}

/**
 * A dashboard's pets forgotten, as its Hermes changed (a switch, a sign-in), or every dashboard's with no `host`:
 * the next look reads them fresh, and a Hermes once without pets is asked again.
 */
export function forgetPets(host?: string) {
  if (host === undefined) unsupported.clear()
  else unsupported.delete(host)
  for (const key of [...reading.keys()]) {
    if (host !== undefined && keyParts(key).host !== host) continue
    reading.delete(key)
    readTokens.delete(key)
  }
  const kept = Object.fromEntries(Object.entries(pets.get()).filter(([key]) => host !== undefined && keyParts(key).host !== host))
  pets.set(kept)
  rereadPets(host)
}

/**
 * The main window's pets kept to its dashboards: `url` is the one on screen, `hosts` every saved one's address. Another
 * one shown, or a saved one added or gone, forgets the pets that aren't this Hermes' any more. The first ones learned
 * at a launch change nothing: a sheet already on its way is that dashboard's, and dropping it downloaded it again.
 */
export function usePetHosts(url: string | undefined, hosts: string | undefined): void {
  const seen = useRef<{ url?: string; hosts?: string }>({})
  useEffect(() => {
    const last = seen.current
    seen.current = { url, hosts: hosts ?? last.hosts }
    if (last.hosts !== undefined && last.hosts !== seen.current.hosts) forgetPets()
    else if (last.url !== undefined && last.url !== url) forgetPets('')
    // A pet asked for before Hermes could be reached is asked for again.
    else if (last.url !== url) rereadPets('')
  }, [url, hosts])
}

/** A bot's pet, null until it's read or while the bot has none. `host`: another combined dashboard's bot. */
export function usePet(profile: string | null | undefined, host?: string, active = true): PetInfo | null {
  const key = petKey(host, profile)
  useEffect(() => (active ? watch(key) : undefined), [key, active])
  const all = useSyncExternalStore(listen(pets), () => pets.get(), () => pets.get())
  const info = active ? all[key] : undefined
  return info?.enabled && info.spritesheetBase64 ? info : null
}

/** Whether a bot's pet has been read yet (the picker waits for it before saying "None"). */
export function usePetRead(profile: string | null | undefined, host?: string): boolean {
  const key = petKey(host, profile)
  const all = useSyncExternalStore(listen(pets), () => pets.get(), () => pets.get())
  return key in all
}

const listen = (store: ReadableAtom<unknown>) => (callback: () => void) => store.listen(callback)

// —— The picker's calls ————————————————————————————————————————————————————————

/** The picker's calls go to the dashboard it was opened on (`host`, Edit Bot's), refused once that isn't shown. */
const pickerRpc = (host?: string) => (host ? shownHostRpc(host) : gateway.rpc)

/** Every pet the gallery has, and which this bot has installed and picked. Installed ones only when the gallery can't be reached. */
export async function petGallery(profile: string, host?: string): Promise<PetGallery> {
  const result = await pickerRpc(host)<Partial<PetGallery> | null>('pet.gallery', { profile })
  return { enabled: Boolean(result?.enabled), active: result?.active ?? '', pets: result?.pets ?? [] }
}

/** A pet's first idle frame as a picture, for the picker (Conduit's page can't load the gallery's own files). */
export async function petThumb(profile: string, slug: string, url?: string, host?: string): Promise<string | null> {
  const result = await pickerRpc(host)<{ ok?: boolean; dataUri?: string } | null>('pet.thumb', { profile, slug, url: url ?? '' })
  return result?.ok && result.dataUri ? result.dataUri : null
}

/** Gives the bot this pet: Hermes installs it if it has to and makes it the bot's own (`display.pet`). */
export async function choosePet(profile: string, slug: string, host?: string): Promise<void> {
  await pickerRpc(host)('pet.select', { profile, slug })
  rereadPets()
}

/** Puts the bot's pet away (`display.pet.enabled` off); it stays installed to pick again. */
export async function turnOffPet(profile: string, host?: string): Promise<void> {
  await pickerRpc(host)('pet.disable', { profile })
  rereadPets()
}

/**
 * Takes a pet off the bot's Hermes: a petdex pet is uninstalled (the gallery can install it again), a hatched one
 * is deleted for good. The bot's own pet goes with it.
 */
export async function removePet(profile: string, slug: string, host?: string): Promise<void> {
  await pickerRpc(host)('pet.remove', { profile, slug })
  rereadPets()
}

/** Gives a hatched pet another name; Hermes may move it to a new slug, which comes back. */
export async function renamePet(profile: string, slug: string, name: string, host?: string): Promise<{ slug: string; displayName: string }> {
  const result = await pickerRpc(host)<{ ok?: boolean; slug?: string; displayName?: string | null } | null>('pet.rename', { profile, slug, name: name.trim() })
  if (!result?.ok) throw new Error(t('Hermes didn’t rename it.'))
  rereadPets()
  return { slug: result.slug || slug, displayName: result.displayName || name.trim() }
}

/** A hatched pet as Hermes packs it (a zip of its spritesheet and manifest), saved where this computer's person picks. */
export async function exportPet(profile: string, slug: string, host?: string): Promise<boolean> {
  const result = await pickerRpc(host)<{ ok?: boolean; filename?: string; zipBase64?: string } | null>('pet.export', { profile, slug })
  if (!result?.ok || !result.zipBase64) throw new Error(t('Hermes didn’t pack it.'))
  const bytes = Uint8Array.from(atob(result.zipBase64), c => c.charCodeAt(0))
  return window.conduit.saveBytes(result.filename || `${slug}.zip`, bytes.buffer as ArrayBuffer)
}

/** What a gallery entry lets you do beyond picking it: Hermes renames and exports only the pets it hatched. */
export function petActions(entry: PetGalleryEntry): { rename: boolean; exports: boolean; remove: 'uninstall' | 'delete' | null } {
  const hatched = entry.generated === true
  return { rename: hatched, exports: hatched, remove: entry.installed ? (hatched ? 'delete' : 'uninstall') : null }
}

/** The gallery after a pet is taken off: a hatched one is gone, a petdex one only uninstalled. */
export function galleryWithout(gallery: PetGallery, slug: string): PetGallery {
  const gone = gallery.active === slug
  return {
    enabled: gone ? false : gallery.enabled,
    active: gone ? '' : gallery.active,
    pets: gallery.pets.flatMap(p => (p.slug !== slug ? [p] : p.generated ? [] : [{ ...p, installed: false }]))
  }
}

/** Whether this dashboard's Hermes has pets at all. */
export async function petsServed(profile = 'default', host?: string): Promise<boolean> {
  try {
    await pickerRpc(host)('pet.info.meta', { profile })
    return true
  } catch (error) {
    return !isMissingMethod(error)
  }
}

/** The gallery for a search: installed and Hermes' curated picks first, then by name; at most `cap` until a search narrows it. */
export function rankedPets(gallery: PetGallery, query: string, cap = 60): PetGalleryEntry[] {
  const words = query.trim().toLowerCase()
  const matches = words ? gallery.pets.filter(p => p.displayName.toLowerCase().includes(words) || p.slug.toLowerCase().includes(words)) : gallery.pets
  const rank = (p: PetGalleryEntry) => (p.slug === gallery.active ? 0 : p.installed ? 1 : p.curated ? 2 : 3)
  return [...matches].sort((a, b) => rank(a) - rank(b) || a.displayName.localeCompare(b.displayName)).slice(0, cap)
}

// —— This computer's choices ———————————————————————————————————————————————————

const SHOW_KEY = 'conduit.pets.show'
const PICTURES_KEY = 'conduit.pets.pictures'
const SIZE_KEY = 'conduit.pets.size'
const BUBBLE_KEY = 'conduit.pets.bubble'
const PLACE_KEY = 'conduit.pets.place'

export const PET_SIZE_MIN = 0.5
export const PET_SIZE_MAX = 2

function readNumber(key: string, fallback: number): number {
  try {
    const value = Number(localStorage.getItem(key))
    return localStorage.getItem(key) !== null && Number.isFinite(value) ? value : fallback
  } catch {
    return fallback
  }
}

function write(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Kept for this run only.
  }
}

/** Whether this computer shows pets at all (on until turned off). */
export const $petsShown = atom<boolean>((() => {
  try {
    return localStorage.getItem(SHOW_KEY) !== 'off'
  } catch {
    return true
  }
})())
export function showPets(on: boolean) {
  $petsShown.set(on)
  write(SHOW_KEY, on ? null : 'off')
}

/**
 * Whether a bot's pet is its picture on this computer (pets stage 2, Eric 2026-12-14): its face shows its pet,
 * moving where the face moves (Bots home), in place of its photo, wherever a bot with a pet shows. Off until turned on.
 */
export const $petsAsPictures = atom<boolean>((() => {
  try {
    return localStorage.getItem(PICTURES_KEY) === 'on'
  } catch {
    return false
  }
})())
export function showPetsAsPictures(on: boolean) {
  $petsAsPictures.set(on)
  write(PICTURES_KEY, on ? 'on' : null)
}

/** Whether faces show their bots' pets as their pictures: pets as pictures and pets both on. */
export function usePetPicture(): boolean {
  return petPictureOn(useStore($petsAsPictures), useStore($petsShown))
}

/** Pets stand in for pictures only with both switches on, on every dashboard's bots: each pet is read from its own. */
export function petPictureOn(pictures: boolean, shown: boolean): boolean {
  return pictures && shown
}

/** The floating pet's size on this computer, on top of the size its bot's Hermes keeps (`display.pet.scale`). */
export const $petSize = atom<number>(clampSize(readNumber(SIZE_KEY, 1)))
export function clampSize(size: number): number {
  return Math.min(PET_SIZE_MAX, Math.max(PET_SIZE_MIN, Number.isFinite(size) ? size : 1))
}
export function setPetSize(size: number) {
  const next = clampSize(size)
  $petSize.set(next)
  write(SIZE_KEY, next === 1 ? null : String(next))
}

/**
 * How a pet's speech bubble looks on this computer (Eric 2026-12-15: pets are meant to be fun): Plain is the app's
 * own card; Comic, Cloud, Pixel and Candy are drawn looks with a tail that points at the pet. The floating pet's
 * bubble and a popped-out pet's both wear it.
 */
export const PET_BUBBLES = ['plain', 'comic', 'cloud', 'pixel', 'candy'] as const
export type PetBubble = (typeof PET_BUBBLES)[number]
export const DEFAULT_PET_BUBBLE: PetBubble = 'comic'
export function petBubbleFrom(value: string | null | undefined): PetBubble {
  return (PET_BUBBLES as readonly string[]).includes(value ?? '') ? (value as PetBubble) : DEFAULT_PET_BUBBLE
}
export const $petBubble = atom<PetBubble>((() => {
  try {
    return petBubbleFrom(localStorage.getItem(BUBBLE_KEY))
  } catch {
    return DEFAULT_PET_BUBBLE
  }
})())
export function setPetBubble(bubble: PetBubble) {
  $petBubble.set(bubble)
  write(BUBBLE_KEY, bubble === DEFAULT_PET_BUBBLE ? null : bubble)
}
/**
 * Another window picked a look (`storage` event): a popped-out pet's page takes it as soon as it's picked. A
 * cleared storage (key null) is the default look again, as it reads after a reload.
 */
export function followPetBubble(event: { key: string | null; newValue: string | null }) {
  if (event.key === BUBBLE_KEY || event.key === null) $petBubble.set(petBubbleFrom(event.newValue))
}
if (typeof window !== 'undefined') window.addEventListener('storage', followPetBubble)

export function useStore<T>(store: ReadableAtom<T>): T {
  return useSyncExternalStore(listen(store), () => store.get(), () => store.get())
}

/**
 * Where the floating pet sits, as a share of the window from its top left (0 to 1 each way), so a resize keeps it in
 * the same corner. Null: never moved, so it sits at the bottom right, above the composer's send button.
 */
export interface PetPlace {
  x: number
  y: number
}

export function readPetPlace(): PetPlace | null {
  try {
    const value = JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null') as Partial<PetPlace> | null
    if (value && typeof value.x === 'number' && typeof value.y === 'number' && Number.isFinite(value.x) && Number.isFinite(value.y)) {
      return { x: Math.min(1, Math.max(0, value.x)), y: Math.min(1, Math.max(0, value.y)) }
    }
  } catch {
    // Never moved.
  }
  return null
}

/** The floating pet's place, as kept: a pet dropped back in from its own window sits where it was let go. */
export const $petPlace = atom<PetPlace | null>(readPetPlace())

export function savePetPlace(place: PetPlace | null) {
  $petPlace.set(place)
  write(PLACE_KEY, place ? JSON.stringify(place) : null)
}

// —— Pets popped out of the window (pets stage 2, shared/petWindows.ts) ——————————

const OUT_KEY = 'conduit.pets.out'

/** The bots whose pets float in windows of their own, kept on this computer; their pet isn't in the main window then. */
export const $petsOut = atom<string[]>((() => {
  try {
    return keptPetsOut(JSON.parse(localStorage.getItem(OUT_KEY) ?? '[]'))
  } catch {
    return []
  }
})())

/** A just popped-out pet's drop point on screen, sent once with its window's first state. */
const dropPoints = new Map<string, { x: number; y: number }>()

function keepOut(next: string[]) {
  $petsOut.set(next)
  write(OUT_KEY, next.length ? JSON.stringify(next) : null)
}

/** Whether this bot's pet is popped out. */
export const isOut = (out: readonly string[], profile: string | null | undefined) => out.some(p => petOutKey(p) === petOutKey(profile || 'default'))

/** The bot's pet goes into a window of its own, its middle at `at` (the pointer, on screen). */
export function popOutPet(profile: string, at: { x: number; y: number }) {
  const name = profile || 'default'
  dropPoints.set(petOutKey(name), at)
  const out = $petsOut.get()
  if (!isOut(out, name)) keepOut([...out, name])
}

/**
 * The bot's pet back in the main window, where it was let go when `at` (window px) is given: its middle there, at
 * the size a pet of Hermes' default sheet and scale is drawn (the place is a share of the window, so near enough).
 */
export function dockPet(profile: string, at?: { x: number; y: number }) {
  keepOut($petsOut.get().filter(p => petOutKey(p) !== petOutKey(profile)))
  dropPoints.delete(petOutKey(profile))
  if (!at) return
  const height = DEFAULT_FRAME_H * DEFAULT_PET_SCALE * $petSize.get()
  const pet = { width: (height * DEFAULT_FRAME_W) / DEFAULT_FRAME_H, height }
  const view = { width: window.innerWidth, height: window.innerHeight }
  savePetPlace(placeOf({ x: at.x - pet.width / 2, y: at.y - pet.height / 2 }, view, pet))
}

/** The drop point of a pet just popped out, once: a window opened later stands where it stood last. */
export function takeDropPoint(profile: string): { x: number; y: number } | undefined {
  const key = petOutKey(profile)
  const at = dropPoints.get(key)
  dropPoints.delete(key)
  return at
}

/** Room the title bar takes at the top: the pet never sits under it, where it couldn't be grabbed. */
export const TOP_BAND = 44
const EDGE = 8

/**
 * The pet's top left in pixels for a place in a window: kept wholly inside the window and below the title bar, so a
 * smaller window or a place saved on a bigger one can't hide it. A window too short for both keeps it below the bar.
 */
export function petPoint(place: PetPlace | null, window: { width: number; height: number }, pet: { width: number; height: number }) {
  const maxX = Math.max(EDGE, window.width - pet.width - EDGE)
  const maxY = Math.max(TOP_BAND, window.height - pet.height - EDGE)
  const at = place ?? { x: 1, y: 0.82 }
  const x = EDGE + at.x * (maxX - EDGE)
  const y = TOP_BAND + at.y * (maxY - TOP_BAND)
  return { x: Math.round(Math.min(maxX, Math.max(EDGE, x))), y: Math.round(Math.min(maxY, Math.max(TOP_BAND, y))) }
}

/** The place a pet dropped at this top left is kept as. */
export function placeOf(point: { x: number; y: number }, window: { width: number; height: number }, pet: { width: number; height: number }): PetPlace {
  const spanX = Math.max(1, window.width - pet.width - 2 * EDGE)
  const spanY = Math.max(1, window.height - pet.height - EDGE - TOP_BAND)
  return { x: Math.min(1, Math.max(0, (point.x - EDGE) / spanX)), y: Math.min(1, Math.max(0, (point.y - TOP_BAND) / spanY)) }
}

// —— Plugins' lines in the bubble (Hermes Desktop's `ctx.pet`) ———————————————

export interface PetLine {
  pluginId: string
  pluginName: string
  id: string
  text: string
  tone?: 'info' | 'wait' | 'error' | 'success'
  until?: number
}

export const $petLines = atom<PetLine[]>([])
/** Whether a pet is on screen, for a plugin that shows its own chip when there isn't. */
export const $petVisible = atom<boolean>(false)

export function sayOnPet(line: PetLine): () => void {
  const others = $petLines.get().filter(l => !(l.pluginId === line.pluginId && l.id === line.id))
  $petLines.set([...others, line])
  if (line.until) {
    const wait = Math.max(0, line.until - Date.now())
    setTimeout(() => {
      if ($petLines.get().includes(line)) $petLines.set($petLines.get().filter(l => l !== line))
    }, wait)
  }
  return () => $petLines.set($petLines.get().filter(l => l !== line))
}

export function clearPetLines(pluginId: string, id?: string) {
  $petLines.set($petLines.get().filter(l => l.pluginId !== pluginId || (id !== undefined && l.id !== id)))
}
