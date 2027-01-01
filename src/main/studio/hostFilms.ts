/**
 * The films that live on the person's Hermes host (CollaborativeIA Studio on iPhone, stage 3): a film a Hermes bot starts
 * there has its home there, where Studio's own engine (src/host) renders it with the PC off. Studio's window opens
 * them too, from Home's "On your Hermes host":
 *
 * - their record is the copy the phone reads (the plugin's /studio/films), drawn as Studio draws a film here, its
 *   files named under a folder of their own so the window's players ask Studio's server, which fetches them from
 *   the host at full quality (/studio/films/<film>/file) and keeps them in a cache;
 * - what the person does goes in the film's inbox as the phone's does, and the window waits a moment for the
 *   engine to apply it, so a refusal shows where it was made;
 * - only what the phone does is done there: the rest (exports, Sources, Codex and Claude Code, render commands)
 *   is Studio on a computer's, and says so.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { t } from '../../shared/i18n'
import { STUDIO_FPS, type ProductionCard, type ProductionGlance, type StudioView } from '../../shared/studio'
import { streamsType, viewedType } from '../../shared/viewFileRules'
import { streamToFile } from '../hostFiles'
import { capped, type HermesLink } from './hermes'
import { PHONE_OPS } from './mirror'

const BASE = '/api/plugins/conduit_push'
/** A plugin that runs Studio's engine on its host (hermes-conduit-notifier's capabilities). */
export const HOST_CAPABILITY = 'studio-host'
/** The computer the engine is to the plugin. */
export const HOST_COMPUTER = 'hermes-host'
/** The folders of a film's `.conduit-studio` its record names files in, and the plugin serves. */
const FILE_REL = /^(?:cuts|renders|shelf|frames|beats)\/[^\0]+$/
/** A film id as the plugin keeps them (studio_store.py's ID_RE); it names this computer's cache folder, so nothing else passes. */
const FILM_ID = /^[A-Za-z0-9_-]{8,64}$/
/** A host film's files the window's players stream rather than copy down: every video and sound the viewer streams. */
const streamed = (rel: string) => streamsType(viewedType(rel) ?? '')
/**
 * How long one streamed stretch may take: a whole film watched from the start is one request. One held open while
 * the film sits paused past it ends there, and the player asks again from where it was.
 */
const STREAM_MS = 6 * 3600_000
/** Fields of the record that name one of the film's files. */
const FILE_KEYS = new Set(['file', 'frame', 'music'])
/** Home's list is asked again this often, and the film the window shows this often (its record only when it changed). */
export const LIST_EVERY_MS = 30_000
export const SHOWN_EVERY_MS = 2_000
/** How long an act waits for the engine to apply it before the window goes on (it stays in the inbox). */
export const SETTLE_MS = 15_000
const SETTLE_POLL_MS = 600
/** The files kept from host films, oldest out first past this. */
export const CACHE_BYTES = 4 * 1024 ** 3
const MAX_FILE_BYTES = 4 * 1024 ** 3
const MAX_OWN_BYTES = 1024 ** 3
const OWN_AT_ONCE = 50
/** What the window asks of a film as it draws it: nothing to do on the host, so nothing is said. */
const QUIET_OPS = new Set(['showing', 'hold', 'confirm-said', 'peaks', 'rhythm', 'inbox', 'stage'])

/** Where a host film's files seem to be, so the window's players ask Studio's server for them. */
export const hostFolder = (id: string): string => `/hermes-host/${id}`

/** The record's files named under the film's folder, as the window reads a film's files (studioFileUrl). */
export function rooted(value: unknown, folder: string, key = ''): unknown {
  if (typeof value === 'string') return FILE_KEYS.has(key) && FILE_REL.test(value) && !value.split('/').includes('..') ? `${folder}/.conduit-studio/${value}` : value
  if (Array.isArray(value)) return value.map(x => rooted(x, folder, key))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, rooted(x, folder, k)]))
  return value
}

/** A film's path in its `.conduit-studio` from what the window names it by, else null. */
export function relOfHost(id: string, file: string): string | null {
  const root = `${hostFolder(id)}/.conduit-studio/`
  const rel = file.replace(/\\/g, '/').startsWith(root) ? file.replace(/\\/g, '/').slice(root.length) : file.replace(/\\/g, '/')
  return FILE_REL.test(rel) && !rel.split('/').some(x => x === '' || x === '.' || x === '..') ? rel : null
}

/** A film on the host, as the plugin lists it. */
export interface HostFilm {
  id: string
  title: string
  /** The dashboard it was read from. */
  host: string
  updated: number
  waiting: number
}

interface Record_ {
  title?: string
  updated?: number
  view?: Record<string, unknown>
  inbox?: { id: string; state: string; why?: string }[]
}

/** The film as Studio's window draws it, from its record on the host. */
export function hostView(film: HostFilm, record: Record_, files: string, hostName: string): StudioView | null {
  const raw = record.view
  if (!raw || typeof raw !== 'object') return null
  const folder = hostFolder(film.id)
  const v = rooted(raw, folder) as Partial<StudioView>
  return {
    scenes: {},
    plan: { shots: [] } as unknown as StudioView['plan'],
    cuts: {},
    passes: [],
    notes: [],
    changes: [],
    shelf: [],
    needs: [],
    board: [],
    idea: '',
    pages: [],
    facts: [],
    agents: [],
    queue: [],
    rendering: null,
    problem: null,
    stageScene: null,
    ...v,
    id: film.id,
    title: record.title || v.title || film.title || 'Film',
    folder,
    // the host has no scene page, log, render commands or server of the window's own, and its sources are files the
    // engine keeps beside the film, never sent here
    sources: [],
    sceneUrl: '',
    page: '',
    log: [],
    commands: [],
    files,
    home: { host: film.host, name: hostName }
  }
}

/** What Home shows of a host film, from its record (as glanceOf reads a film's saved state). */
export function hostGlance(v: StudioView, updated: number): ProductionGlance {
  const w = v.cuts.working
  const items = w?.items ?? []
  return {
    title: v.title,
    shots: items.length + (w?.missing?.length ?? 0),
    approved: items.filter(i => !!i.hash && v.scenes?.[i.id]?.approved === i.hash).length,
    seconds: w?.frames ? w.frames / (w.fps ?? STUDIO_FPS) : 0,
    drafts: v.changes.filter(c => c.status === 'draft').length,
    passes: v.passes.length,
    edited: updated * 1000,
    poster: posterKey(v) ? updated : null
  }
}

/** The phone's poster of the Working Cut's first shot (mirror.ts previewWants), by its key on the host. */
export function posterKey(v: StudioView): string | null {
  const first = v.cuts.working?.items?.[0]
  const sc = first && v.scenes?.[first.id]
  const r = sc && (sc.renders.find(x => x.hash === sc.approved) ?? sc.renders.at(-1))
  const rel = r?.file && relOfHost(v.id, r.file)
  return rel ? `posters/${rel}.jpg` : null
}

export interface HostFilmsDeps {
  hosts(): string[]
  link(host: string): HermesLink | null
  /** Whether a host's plugin runs Studio's engine (its capabilities, as the relay read them). */
  serves(host: string): boolean
  /** The name a host goes by in the window ("Hermes host" when it has none). */
  hostName(host: string): string
  /** Where files fetched from host films are kept. */
  cacheDir(): string
  /** A film's record changed (the window draws it again). */
  changed(id: string): void
  /** Home's list of host films changed. */
  listChanged(): void
  now?(): number
}

export class HostFilms {
  private films = new Map<string, HostFilm>()
  private records = new Map<string, { updated: number; record: Record_ }>()
  private fetching = new Map<string, Promise<string | null>>()
  private shown: string | null = null
  private listTimer: ReturnType<typeof setInterval> | null = null
  private shownTimer: ReturnType<typeof setInterval> | null = null
  private listing: Promise<void> | null = null

  constructor(private deps: HostFilmsDeps) {}

  start(): void {
    void this.refresh()
    this.listTimer = setInterval(() => void this.refresh(), LIST_EVERY_MS)
    this.listTimer.unref?.()
    this.shownTimer = setInterval(() => this.shown && void this.refresh(), SHOWN_EVERY_MS)
    this.shownTimer.unref?.()
  }

  stop(): void {
    if (this.listTimer) clearInterval(this.listTimer)
    if (this.shownTimer) clearInterval(this.shownTimer)
    this.listTimer = this.shownTimer = null
    this.films.clear()
    this.records.clear()
  }

  has(id: string): boolean {
    return this.films.has(id)
  }

  /** The dashboard a host film was read from, and its bots' profiles there as its record last named them. */
  homeOf(id: string): { host: string; profiles: string[] } | null {
    const f = this.films.get(id)
    if (!f) return null
    const agents = this.records.get(id)?.record.view?.agents
    const bots = Array.isArray(agents) ? (agents as { kind?: string; profile?: string }[]).filter(a => a?.kind === 'hermes') : []
    return { host: f.host, profiles: bots.map(a => (typeof a.profile === 'string' ? a.profile : '')) }
  }

  list(): HostFilm[] {
    return [...this.films.values()].sort((a, b) => b.updated - a.updated)
  }

  /** The film the window shows now (null on Home): its changes are looked for every couple of seconds. */
  show(id: string | null): void {
    this.shown = id && this.films.has(id) ? id : null
  }

  /** Every host that runs the engine lists its films; a film whose `updated` moved is drawn again. */
  refresh(): Promise<void> {
    return (this.listing ??= this.list_().finally(() => (this.listing = null)))
  }

  private async list_(): Promise<void> {
    const found = new Map<string, HostFilm>()
    const heard = new Set<string>()
    await Promise.all(
      this.deps.hosts().map(async host => {
        const link = this.deps.link(host)
        if (!link?.isOpen() || !this.deps.serves(host)) return
        try {
          const r = await link.http<{ films?: { id: string; title?: string; computer?: string; updated?: number; waiting?: number }[] }>('GET', `${BASE}/studio/films`, undefined, 20_000)
          heard.add(host)
          for (const f of r.films ?? []) {
            if (f.computer !== HOST_COMPUTER || typeof f.id !== 'string' || !FILM_ID.test(f.id) || found.has(f.id)) continue
            found.set(f.id, { id: f.id, title: f.title || 'Film', host, updated: Number(f.updated) || 0, waiting: Number(f.waiting) || 0 })
          }
        } catch (e) {
          console.warn('CollaborativeIA Studio: the films on a Hermes host could not be read:', (e as Error).message)
        }
      })
    )
    // a host that didn't answer this time keeps its films listed: a blip doesn't empty Home
    for (const f of this.films.values()) if (!found.has(f.id) && !heard.has(f.host) && this.deps.hosts().includes(f.host) && this.deps.serves(f.host)) found.set(f.id, f)
    const before = this.films
    this.films = found
    let listChanged = before.size !== found.size
    for (const [id, f] of found) {
      const was = before.get(id)
      if (!was || was.title !== f.title || was.waiting !== f.waiting) listChanged = true
      if (was && was.updated !== f.updated) {
        listChanged = true
        this.deps.changed(id)
      }
    }
    for (const id of before.keys())
      if (!found.has(id)) {
        this.records.delete(id)
        this.dropCache(id)
      }
    if (this.shown && !found.has(this.shown)) this.shown = null
    if (listChanged) this.deps.listChanged()
  }

  /**
   * Keeps a record just read as the film's state, unless a newer one is kept already: a read that began before the
   * newer one answered must not put the older film back, and the answer handed on is the newer of the two.
   */
  private keepRecord(id: string, film: Record_, updated: number): Record_ {
    const kept = this.records.get(id)
    if (kept && kept.updated > updated) return kept.record
    this.records.set(id, { updated, record: film })
    return film
  }

  private async record(id: string, fresh = false): Promise<Record_ | null> {
    const f = this.films.get(id)
    if (!f) return null
    const had = this.records.get(id)
    if (had && had.updated === f.updated && !fresh) return had.record
    const link = this.deps.link(f.host)
    if (!link?.isOpen()) return had?.record ?? null
    const r = await link.http<{ film?: Record_ }>('GET', `${BASE}/studio/films/${encodeURIComponent(id)}`, undefined, 30_000)
    if (!r.film) return null
    return this.keepRecord(id, r.film, Number(r.film.updated) || f.updated)
  }

  async view(id: string, files: string): Promise<StudioView | null> {
    const f = this.films.get(id)
    if (!f) return null
    const record = await this.record(id).catch(() => this.records.get(id)?.record ?? null)
    return record ? hostView(f, record, files, this.deps.hostName(f.host)) : null
  }

  /** Home's card of a host film, read from its record the last time it was fetched. */
  async card(id: string, files: string): Promise<ProductionCard | null> {
    const f = this.films.get(id)
    if (!f) return null
    const v = await this.view(id, files).catch(() => null)
    return {
      id,
      title: f.title,
      folder: hostFolder(id),
      opened: f.updated * 1000,
      open: false,
      missing: false,
      glance: v ? hostGlance(v, f.updated) : null,
      home: { host: f.host, name: this.deps.hostName(f.host) },
      ...(v ? { rendering: v.rendering, working: v.agents.filter(a => a.state === 'working').map(a => ({ id: a.id, name: a.name, ...(a.status ? { doing: a.status } : {}) })) } : {})
    }
  }

  /** The poster Home shows of a host film (the phone's of its first shot), as a data address. */
  async poster(id: string, files: string): Promise<string | null> {
    const v = await this.view(id, files).catch(() => null)
    const key = v && posterKey(v)
    if (!key) return null
    const file = await this.fetch(id, key, 'preview').catch(() => null)
    return file ? `data:image/jpeg;base64,${(await readFile(file)).toString('base64')}` : null
  }

  /**
   * Something the person did in the window. What the phone does goes in the film's inbox, and the window waits a
   * moment for the engine to apply it, so a refusal shows here; what the window asks as it draws is nothing to do.
   */
  async act(id: string, a: Record<string, unknown> & { op: string }): Promise<unknown> {
    const f = this.films.get(id)
    if (!f) throw new Error(t('That film is no longer on your Hermes host.'))
    if (QUIET_OPS.has(a.op)) return null
    if (a.op === 'codex-check' || a.op === 'claude-check') return { ok: false, why: t('This film lives on your Hermes host. Codex and Claude Code join films on this computer.') }
    const link = this.deps.link(f.host)
    if (!link?.isOpen()) throw new Error(t('Your Hermes host isn’t connected in CollaborativeIA right now.'))
    if (a.op === 'add-own' && Array.isArray(a.paths)) return this.addOwn(f, link, a.paths.filter((x): x is string => typeof x === 'string'), a.need)
    if (a.op === 'add-own-bytes' && a.bytes instanceof Uint8Array) {
      const before = this.shelfIds(f.id)
      const entry = await this.upload(f, link, String(a.name || 'pasted.png'), new Uint8Array(a.bytes), a.need)
      const r = await this.settled(f, link, entry)
      // `landed`: taken by the engine, a file the shelf already had among them (it adds no new id)
      return { added: this.addedSince(f.id, before), landed: entry && !r ? 1 : 0, ...(r ? { waiting: true } : {}) }
    }
    if (!PHONE_OPS.has(a.op) || a.op === 'add-own') throw new Error(t('This film lives on your Hermes host, where Studio does what your phone does. The rest works on films on this computer.'))
    const seen = this.records.get(id)?.updated
    const r = await link.http<{ entry?: { id: string } }>('POST', `${BASE}/studio/films/${encodeURIComponent(id)}/act`, { act: a, ...(seen ? { seen } : {}) }, 30_000)
    return this.settled(f, link, r.entry?.id)
  }

  private async addOwn(f: HostFilm, link: HermesLink, paths: string[], need: unknown): Promise<unknown> {
    const before = this.shelfIds(f.id)
    let sent = 0
    let landed = 0
    let waiting = false
    const failed: string[] = []
    for (const file of paths.slice(0, need ? 1 : OWN_AT_ONCE)) {
      try {
        if (statSync(file).size > MAX_OWN_BYTES) throw new Error(t('That file is too large for the shelf.'))
        const entry = await this.upload(f, link, basename(file), new Uint8Array(await readFile(file)), need)
        if (await this.settled(f, link, entry)) waiting = true
        else if (entry) landed++
        if (entry) sent++
      } catch (e) {
        failed.push(`${basename(file)}: ${(e as Error).message}`)
      }
    }
    if (!sent && failed.length) throw new Error(failed.join('\n'))
    // the shelf's own ids, as the window opens them; a file the engine hasn't taken yet shows once it has
    return { added: this.addedSince(f.id, before), landed, ...(waiting ? { waiting: true } : {}), ...(failed.length ? { failed } : {}) }
  }

  private async upload(f: HostFilm, link: HermesLink, name: string, bytes: Uint8Array<ArrayBuffer>, need: unknown): Promise<string | undefined> {
    const q = new URLSearchParams({ name, ...(typeof need === 'string' && need ? { need } : {}) })
    const r = (await link.upload(`${BASE}/studio/films/${encodeURIComponent(f.id)}/upload?${q}`, bytes)) as { entry?: { id?: string } } | null
    return r?.entry?.id
  }

  /** The shelf's ids in a host film's record as last read. */
  private shelfIds(id: string): Set<string> | null {
    const kept = this.records.get(id)
    if (!kept) return null
    const shelf = kept.record.view?.shelf
    return new Set(Array.isArray(shelf) ? shelf.map(x => (x as { id?: unknown })?.id).filter((x): x is string => typeof x === 'string') : [])
  }

  /** The shelf entries the record gained since `before`: what an add put there. */
  private addedSince(id: string, before: Set<string> | null): string[] {
    // with no record read before, nothing tells the new from the old
    return before ? [...(this.shelfIds(id) ?? [])].filter(x => !before.has(x)) : []
  }

  /** Waits for the engine to apply an inbox entry: a refusal throws its words; still waiting after a while goes on. */
  private async settled(f: HostFilm, link: HermesLink, entry: string | undefined): Promise<unknown> {
    if (!entry) return null
    const now = this.deps.now ?? Date.now
    const until = now() + SETTLE_MS
    while (now() < until) {
      await new Promise(r => setTimeout(r, SETTLE_POLL_MS))
      const r = await link.http<{ film?: Record_ }>('GET', `${BASE}/studio/films/${encodeURIComponent(f.id)}`, undefined, 30_000).catch(() => null)
      const e = r?.film?.inbox?.find(x => x.id === entry)
      if (!r?.film || !e || e.state === 'waiting') continue
      this.keepRecord(f.id, r.film, Number(r.film.updated) || f.updated)
      this.deps.changed(f.id)
      if (e.state === 'refused') throw new Error(e.why || t('Studio on your Hermes host couldn’t do that.'))
      return null
    }
    return { waiting: true }
  }

  /** A host film's file the window plays, fetched once from the host and kept; null when the host has none. */
  file(id: string, rel: string): Promise<string | null> {
    return this.fetch(id, rel, 'file')
  }

  /**
   * A host film's video or sound as it arrives: the stretch `range` the window's player asks for (all of it when
   * ''), straight from the host, never copied down whole first (Eric 2026-12-16: videos stream everywhere). A copy
   * already kept here is served instead (`file`); null for any other file, or no such film.
   */
  async stream(id: string, rel: string, range: string, signal: AbortSignal): Promise<{ file: string } | { response: Response } | null> {
    const f = this.films.get(id)
    if (!f || !streamed(rel) || !FILE_REL.test(rel) || rel.split('/').some(x => x === '' || x === '.' || x === '..')) return null
    const kept = join(this.deps.cacheDir(), id, createHash('sha256').update(`file:${rel}`).digest('hex').slice(0, 32) + (/\.[A-Za-z0-9]{1,5}$/.exec(rel)?.[0] ?? ''))
    if (existsSync(kept)) return { file: kept }
    const link = this.deps.link(f.host)
    if (!link?.isOpen()) return null
    // a whole film may play for a long while: the request lasts as long as the player wants it
    const response = await link.studioFile(`${BASE}/studio/films/${encodeURIComponent(id)}/file?f=${encodeURIComponent(rel)}`, signal, STREAM_MS, /^bytes=\d*-\d*$/.test(range) ? range : undefined)
    return { response }
  }

  private fetch(id: string, rel: string, route: 'file' | 'preview'): Promise<string | null> {
    const f = this.films.get(id)
    if (!f || !(route === 'preview' ? /^posters\//.test(rel) : FILE_REL.test(rel)) || rel.split('/').some(x => x === '' || x === '.' || x === '..')) return Promise.resolve(null)
    const name = createHash('sha256').update(`${route}:${rel}`).digest('hex').slice(0, 32) + (/\.[A-Za-z0-9]{1,5}$/.exec(rel)?.[0] ?? '')
    const dir = join(this.deps.cacheDir(), id)
    const target = join(dir, name)
    if (existsSync(target)) {
      const at = new Date()
      try {
        utimesSync(target, at, at)
      } catch {
        // the cache's order only
      }
      return Promise.resolve(target)
    }
    const key = `${id}\n${route}\n${rel}`
    const running = this.fetching.get(key)
    if (running) return running
    const go = (async () => {
      const link = this.deps.link(f.host)
      if (!link?.isOpen()) return null
      let response: Response
      try {
        response = await link.studioFile(`${BASE}/studio/films/${encodeURIComponent(id)}/${route}?f=${encodeURIComponent(rel)}`)
      } catch (e) {
        if ((e as { code?: number }).code === 404) return null
        throw e
      }
      if (!response.body) return null
      mkdirSync(dir, { recursive: true })
      await streamToFile(capped(response.body as import('node:stream/web').ReadableStream<Uint8Array>, MAX_FILE_BYTES, size => t('That file is larger than {size}.', { size })), target)
      this.prune()
      return target
    })().finally(() => this.fetching.delete(key))
    this.fetching.set(key, go)
    return go
  }

  /** The cache kept under its size, the files used longest ago out first. */
  private prune(): void {
    const root = this.deps.cacheDir()
    const all: { f: string; size: number; at: number }[] = []
    try {
      for (const film of readdirSync(root))
        for (const name of readdirSync(join(root, film))) {
          const f = join(root, film, name)
          const st = statSync(f)
          if (st.isFile()) all.push({ f, size: st.size, at: st.mtimeMs })
        }
    } catch {
      return
    }
    let total = all.reduce((n, x) => n + x.size, 0)
    for (const x of all.sort((a, b) => a.at - b.at)) {
      if (total <= CACHE_BYTES) break
      try {
        rmSync(x.f, { force: true })
        total -= x.size
      } catch {
        // still playing (Windows): the next fetch tries again
      }
    }
  }

  private dropCache(id: string): void {
    try {
      rmSync(join(this.deps.cacheDir(), id), { recursive: true, force: true })
    } catch {
      // still playing: the next prune takes it
    }
  }
}
