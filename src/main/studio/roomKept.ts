/**
 * The person's Room choices for each film (src/shared/roomChoices.ts), kept in Conduit's data folder and shared with
 * their phone through the film's Hermes host, as the plugin's synced preferences keep them (`studio.rooms`: film id
 * to choices). It works with no Hermes: then they're this computer's.
 *
 * The host keeps a set per profile, and the phone syncs the one it's on, which the Room makes the film's bot's. So
 * the main profile's copy and the bots' are read, the newest change of each film wins, and a change goes to each.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { NO_CHOICES, readChoices, type RoomChoices } from '../../shared/roomChoices'
import type { HermesLink } from './hermes'

const PREFS = '/api/plugins/conduit_push/conduit-prefs'
export const ROOMS_KEY = 'studio.rooms'
/** The host refuses a value over 16 KB: the films changed longest ago stay on this computer only. */
const MAX_SYNCED_BYTES = 12 * 1024
const MAX_FILMS = 200
/** How often the host's copy of a film on screen is read again. */
export const READ_EVERY_MS = 60_000

type Rooms = Record<string, RoomChoices>

export interface RoomsDeps {
  file(): string
  /** The host a film's copy is on, and the profiles of its bots there; null with none. */
  where(film: string): { host: string; profiles: string[] } | null
  link(host: string): Pick<HermesLink, 'isOpen' | 'http'> | null
  /** This computer's id, as the host names who changed a value. */
  computer(): string
  changed(film: string): void
  now?(): number
}

const newestFirst = (rooms: Rooms) => Object.entries(rooms).sort(([a, x], [b, y]) => y.at - x.at || (a < b ? -1 : 1))

/** What a host's answer holds under `studio.rooms`. */
export function hostRooms(answer: unknown): Rooms {
  const value = (answer as { values?: Record<string, { value?: unknown }> } | null)?.values?.[ROOMS_KEY]?.value
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const rooms: Rooms = {}
  for (const [film, raw] of Object.entries(value)) {
    const c = readChoices(raw)
    if (c) rooms[film] = c
  }
  return rooms
}

/** The newest films' choices that fit in what the host takes. */
export function fitting(rooms: Rooms): Rooms {
  const out: Rooms = {}
  let bytes = 2
  for (const [film, c] of newestFirst(rooms)) {
    const size = Buffer.byteLength(JSON.stringify(film) + JSON.stringify(c)) + 2
    if (bytes + size > MAX_SYNCED_BYTES) continue
    bytes += size
    out[film] = c
  }
  return out
}

export class RoomsKept {
  private rooms: Rooms | null = null
  private readAt = new Map<string, number>()
  /** One exchange with a host at a time, so a change isn't overtaken by a read from before it. */
  private queue: Promise<void> = Promise.resolve()

  constructor(private deps: RoomsDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private all(): Rooms {
    if (!this.rooms) {
      this.rooms = {}
      try {
        for (const [film, raw] of Object.entries(JSON.parse(readFileSync(this.deps.file(), 'utf8')) as object)) {
          const c = readChoices(raw)
          if (c) this.rooms[film] = c
        }
      } catch {
        /* none kept yet */
      }
    }
    return this.rooms
  }

  private keep(film: string, c: RoomChoices): void {
    this.rooms = Object.fromEntries(newestFirst({ ...this.all(), [film]: c }).slice(0, MAX_FILMS))
    const file = this.deps.file()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp`, JSON.stringify(this.rooms))
    renameSync(`${file}.tmp`, file)
  }

  of(film: string): RoomChoices {
    return this.all()[film] ?? NO_CHOICES
  }

  /** The person changed a film's Room: kept here at once, then on its host. */
  set(film: string, raw: unknown): RoomChoices {
    const next = readChoices(raw)
    if (!next) throw new Error('Those aren’t choices for the Room.')
    // later than what it replaces even where another device's clock runs ahead
    const c = { ...next, at: Math.max(Math.floor(this.now() / 1000), this.of(film).at + 1) }
    this.keep(film, c)
    this.deps.changed(film)
    void this.sync(film)
    return c
  }

  /** The film is on screen: its host's copy is read, at most every READ_EVERY_MS. */
  seen(film: string): void {
    if (this.now() - (this.readAt.get(film) ?? -Infinity) < READ_EVERY_MS) return
    const at = this.deps.where(film)
    // not connected yet: asked again the next time the window draws the film
    if (!at || !this.deps.link(at.host)?.isOpen()) return
    this.readAt.set(film, this.now())
    void this.sync(film)
  }

  /** Brings this film's choices here and in the host's copies in line, the newest change winning. */
  sync(film: string): Promise<void> {
    this.queue = this.queue.then(() => this.exchange(film)).catch(e => console.warn('Conduit Studio: a film’s Room choices did not sync:', (e as Error).message))
    return this.queue
  }

  private async exchange(film: string): Promise<void> {
    const at = this.deps.where(film)
    const link = at && this.deps.link(at.host)
    if (!at || !link?.isOpen()) return
    const paths = [...new Set(at.profiles.map(p => p.trim()).filter(p => p && p !== 'default'))].map(p => `${PREFS}?profile=${encodeURIComponent(p)}`)
    const copies: { path: string; rooms: Rooms }[] = []
    for (const path of [PREFS, ...paths]) {
      try {
        copies.push({ path, rooms: hostRooms(await link.http('GET', path)) })
      } catch (e) {
        // a plugin without synced preferences, or a profile that's gone: the others still sync
        console.warn('Conduit Studio: a profile’s Room choices were not read:', (e as Error).message)
      }
    }
    const newest = copies.map(c => c.rooms[film]).reduce<RoomChoices | undefined>((a, b) => (b && b.at > (a?.at ?? 0) ? b : a), undefined)
    // two changes of the same second settle on the host's, as on the phone
    if (newest && newest.at >= this.of(film).at && JSON.stringify(newest) !== JSON.stringify(this.of(film))) {
      this.keep(film, newest)
      this.deps.changed(film)
    }
    const mine = this.of(film)
    if (!mine.at) return
    for (const c of copies) {
      if ((c.rooms[film]?.at ?? 0) >= mine.at) continue
      try {
        await link.http('PUT', c.path, { installation_id: this.deps.computer(), device: 'CollaborativeIA for desktop', changes: { [ROOMS_KEY]: fitting({ ...c.rooms, [film]: mine }) } })
      } catch (e) {
        // the other profiles' copies still get it; this one on the next read
        console.warn('Conduit Studio: a profile’s Room choices were not sent:', (e as Error).message)
      }
    }
  }
}
