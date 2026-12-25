/**
 * A film's copy on the person's Hermes host, so Conduit on the phone can follow it while this computer is off (Conduit
 * Studio on iPhone, stage 1). A film lives where its footage is made, on the person's computer or their own Hermes
 * host, never on a service outside their machines (Eric, 2026-12-14); a film whose home is this computer keeps a copy
 * on the host of its bot, else the first connected Hermes whose plugin keeps films (hermes-conduit-notifier's
 * /studio/films routes):
 *
 * - its record as Studio shows it, without this computer's paths, logs or commands, a couple of seconds after a change;
 * - small copies the phone plays: the Working and Approved Cuts, a poster per shot and a small copy of each Shelf
 *   file, never the masters (made once and kept in the film's `.conduit-studio/proxies/`);
 * - what the person did on the phone comes back as the film's inbox: each entry is done here as Studio's own window
 *   does it, once (`.conduit-studio/mirror.json` keeps the ids done), and the host hears how it went.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fpsOf, type ProductionEntry, type StudioView } from '../../shared/studio'
import { streamToFile } from '../hostFiles'
import { capped, forRemote, remoteMessage, type HermesLink } from './hermes'
import { pageNameKey } from './pages'
import { PROXY_EXT, PROXY_MIME, poster, proxyOf, type ProxyKind, type Tools } from './media'

const BASE = '/api/plugins/conduit_push'
export const FILMS_CAPABILITY = 'studio-films'
/** A film's record goes up at most this often while it keeps changing (a render's progress). */
export const PUSH_EVERY_MS = 2_000
/** A film's record that found no Hermes to take it, or whose PUT failed, is sent again after this. */
export const RETRY_MS = 30_000
/** A host that refused films (a hosted Hermes) is asked again after this. */
const REFUSED_MS = 10 * 60_000
/**
 * A host's refusals of one film that the next try wouldn't change: another computer keeps it (until that one has been
 * gone a week), its record is too large, or the host can't read it.
 */
const REFUSES_FILM = new Set([400, 409, 413])
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024
/** The plugin's caps (studio_store.py): a preview larger than this is never sent. */
const MAX_PREVIEW_BYTES = 256 * 1024 * 1024
/** The inbox ids kept as done, newest last. */
const KEEP_DONE = 1000
/** What the phone may ask (the plugin refuses the rest too): what a person does in Watch, Your changes, Shelf, Plan, For you and Room. */
export const PHONE_OPS = new Set(['change', 'change-edit', 'change-remove', 'submit', 'approve-cut', 'approve-asset', 'decline-asset', 'answer', 'keep-suggestion', 'dismiss-suggestion', 'page-save', 'chat-say', 'add-own'])
/** Parts of the view only this computer's window uses: its log, the render commands it asks about, its server's addresses and its folder. */
const LOCAL_ONLY = ['log', 'commands', 'files', 'folder', 'page', 'sceneUrl'] as const

/** The films opened here lately whose copy is brought up to date when a host starts keeping films (index.ts catchUp). */
export const CATCH_UP_FILMS = 5
export const CATCH_UP_DAYS = 30

/** Of Home's list, the films a host that starts keeping films gets now: opened in the last CATCH_UP_DAYS, newest first, at most CATCH_UP_FILMS. */
export function catchUpFilms(list: ProductionEntry[], now: number): ProductionEntry[] {
  const since = now - CATCH_UP_DAYS * 24 * 60 * 60_000
  return list
    .filter(e => e.opened >= since)
    .sort((a, b) => b.opened - a.opened)
    .slice(0, CATCH_UP_FILMS)
}

const norm = (p: string) => p.replace(/\\/g, '/')

/** A file in the film's Studio folder by its path there ('cuts/working-3f.mp4'), else null. */
export function relOf(dataDir: string, file: string | null | undefined): string | null {
  if (!file) return null
  const root = norm(dataDir).replace(/\/$/, '') + '/'
  const f = norm(file)
  const same = process.platform === 'win32' ? f.toLowerCase().startsWith(root.toLowerCase()) : f.startsWith(root)
  if (!same) return null
  const rel = f.slice(root.length)
  return rel && !rel.split('/').some(x => x === '' || x === '.' || x === '..') ? rel : null
}

/** The record the host keeps: Studio's view with this computer's own parts left out, its files named by their path in the film's Studio folder, and no other path or loopback address of this computer. */
export function mirrorView(v: StudioView, dataDir: string, roots: string[] = [homedir()]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...v }
  for (const k of LOCAL_ONLY) delete out[k]
  // the plan names the scene page's address too
  if (v.plan && typeof v.plan === 'object') {
    const { page: _page, ...plan } = v.plan
    out.plan = plan
  }
  // a Plan page is the person's writing, not a value: only this computer's folders are hidden in it,
  // and a page that named one is marked `local` (the phone reads it but changes it only here,
  // since a save from the phone would be checked against, and would write, the hidden text)
  delete out.pages
  const named = (value: unknown): unknown => {
    if (typeof value === 'string') return relOf(dataDir, value) ?? value
    if (Array.isArray(value)) return value.map(named)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, x]) => [k, named(x)]))
    return value
  }
  const hide = [v.folder, ...roots].filter((root): root is string => typeof root === 'string' && root.length > 3)
  const remote = forRemote(named(out), [v.folder, ...roots]) as Record<string, unknown>
  remote.pages = (v.pages ?? []).map(page => {
    const text = hide.reduce((t, root) => t.split(root).join('…'), page.text)
    return text === page.text ? { ...page } : { ...page, text, local: true }
  })
  return remote
}

/** Whether a Plan page names one of this computer's folders, so the phone sees it `local` (read only). */
export function pageIsLocal(film: Pick<MirrorFilm, 'view' | 'folder'>, name: string, roots: string[] = [homedir()]): boolean {
  // named as the save will find it
  const wanted = pageNameKey(name)
  const page = film.view()?.pages?.find(p => p.name.toLowerCase() === wanted)
  if (!page) return false
  return [film.folder, ...roots].some(root => typeof root === 'string' && root.length > 3 && page.text.includes(root))
}

/** A small copy the phone wants: `key` is what the host keeps it under (the file's path in the film, or `posters/<path>.jpg` for a shot's poster). */
export interface Want {
  key: string
  src: string
  kind: ProxyKind | 'poster'
  /** For a poster: the frame and the rate. */
  frame?: number
  fps?: number
}

const SHELF_KIND = (kind: string, file: string): ProxyKind | null => {
  if (kind === 'video' || kind === 'image' || kind === 'audio') return kind
  const ext = file.split('.').pop()?.toLowerCase() ?? ''
  if (['mp4', 'mov', 'webm', 'm4v', 'mkv'].includes(ext)) return 'video'
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'heic', 'avif'].includes(ext)) return 'image'
  if (['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'].includes(ext)) return 'audio'
  return null
}

/** The small copies a film's phone view plays: both Cuts, a poster of each shot's shown render, and every Shelf file not turned down. */
export function previewWants(v: StudioView, dataDir: string): Want[] {
  const wants = new Map<string, Want>()
  const add = (w: Want) => wants.set(w.key, w)
  for (const cut of [v.cuts.working, v.cuts.approved]) {
    const rel = relOf(dataDir, cut?.file)
    if (rel && cut?.file) add({ key: rel, src: cut.file, kind: 'video' })
  }
  for (const sc of Object.values(v.scenes ?? {})) {
    const r = sc.renders.find(x => x.hash === sc.approved) ?? sc.renders.at(-1)
    const rel = relOf(dataDir, r?.file)
    if (r && rel) add({ key: `posters/${rel}.jpg`, src: r.file, kind: 'poster', frame: Math.floor((r.frames || 0) / 2), fps: r.fps || fpsOf(v.plan) })
  }
  for (const item of v.shelf ?? []) {
    if (item.declined) continue
    const rel = relOf(dataDir, item.file)
    const kind = SHELF_KIND(item.kind, item.file)
    if (rel && kind) add({ key: rel, src: item.file, kind })
  }
  return [...wants.values()]
}

/** Removes the small copies in `dir` no file of the film has now (a render tidied, a Shelf file replaced), as Studio tidies its cuts. */
export function pruneProxies(dir: string, current: Set<string>): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (current.has(name)) continue
    try {
      rmSync(join(dir, name), { force: true })
    } catch (e) {
      // still open elsewhere (Windows): the next sweep takes it; anything else is said
      const code = (e as NodeJS.ErrnoException).code
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') console.warn('CollaborativeIA Studio: a small copy could not be tidied:', (e as Error).message)
    }
  }
}

const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i

/** The name a file from the phone keeps on the computer: its own (composed, so an accent typed as a separate mark stays), less what a folder can't hold (a Windows device name gets a word after it). */
export function phoneFileName(raw: unknown): string {
  const name = basename(String(raw ?? '').normalize('NFC').replace(/\\/g, '/')).replace(/[^\p{L}\p{M}\p{N}_. -]+/gu, '-').replace(/^\.+/, '').replace(/[. ]+$/, '')
  if (!name) return 'From the phone'
  return RESERVED_NAME.test(name) ? name.replace(/^[^.]+/, (device) => `${device} file`) : name
}

/** Why a phone act Studio answered without doing is not done, else null: `{ok: false, why}` (a Room message that couldn't go), nothing to act on (the note, change or file is gone), nothing to send or approve. */
export function actRefusal(op: string, answer: unknown): string | null {
  if (answer && typeof answer === 'object' && (answer as { ok?: unknown }).ok === false) {
    const why = (answer as { why?: unknown }).why
    return typeof why === 'string' && why ? why : 'Studio on the computer couldn’t do that.'
  }
  if (answer === null && (op === 'answer' || op === 'change-edit' || op === 'decline-asset')) return 'That’s no longer in the film.'
  if (answer === null && op === 'submit') return 'Nothing was waiting to be sent.'
  if (answer === false && op === 'approve-asset') return 'That’s no longer in the film.'
  if (answer === 0 && op === 'approve-cut') return 'Nothing in the Working Cut was left to approve.'
  return null
}

/** What this computer keeps about a film's copy, in its `.conduit-studio/mirror.json`. */
export interface MirrorState {
  /** The host the copy is on: it stays there. */
  host?: string
  /** Inbox entries done here, with how each went, newest last. */
  done: { id: string; ok: boolean; why?: string }[]
  /** Each preview on the host and the file it was made from (its size and time), so a changed file is sent again. */
  previews: Record<string, string>
}

export function readMirror(dataDir: string): MirrorState {
  try {
    const s = JSON.parse(readFileSync(join(dataDir, 'mirror.json'), 'utf8')) as Partial<MirrorState>
    return { ...(typeof s.host === 'string' ? { host: s.host } : {}), done: Array.isArray(s.done) ? s.done.filter(d => d && typeof d.id === 'string') : [], previews: s.previews && typeof s.previews === 'object' ? s.previews : {} }
  } catch {
    return { done: [], previews: {} }
  }
}

export function writeMirror(dataDir: string, s: MirrorState): void {
  // a film whose folder was removed outside Studio isn't made again here
  if (!existsSync(dirname(dataDir))) return
  mkdirSync(dataDir, { recursive: true })
  const tmp = join(dataDir, `.mirror.${process.pid}.json`)
  writeFileSync(tmp, JSON.stringify({ ...s, done: s.done.slice(-KEEP_DONE) }))
  renameSync(tmp, join(dataDir, 'mirror.json'))
}

/** An entry of a film's inbox, as the plugin lists it. */
export interface InboxEntry {
  id: string
  at: number
  by?: string
  act: Record<string, unknown> & { op: string }
  state: string
  seen?: number
  upload?: string
}

/** A film this computer keeps, as the mirror needs it (index.ts makes one from a Production). */
export interface MirrorFilm {
  id: string
  title: string
  folder: string
  /** Its `.conduit-studio` folder. */
  data: string
  view(): StudioView | null
  /** The hosts of its Hermes bots, the one that called last first. */
  botHosts(): string[]
  /** Does what the person did, as Studio's window does it. */
  act(a: Record<string, unknown> & { op: string }): Promise<unknown>
}

export interface MirrorDeps {
  hosts(): string[]
  link(host: string): HermesLink | null
  computer(): { id: string }
  /** Whether a host's plugin keeps films (its capabilities, as the relay read them). */
  serves(host: string): boolean
  /** A film by id, opened when it isn't (an inbox entry for a film not open now). */
  film(id: string): MirrorFilm | undefined
  tools(): Tools | null
  /** A folder for files on their way in. */
  incoming(): string
  /** Where the films forgotten here whose copy a host still has are kept until it hears (Studio's data folder). */
  forgottenFile?(): string
  now?(): number
}

/** A film forgotten here whose copy is still on a host: `host` when this computer knew where it went, else every host that keeps films is asked. */
interface Forgotten {
  id: string
  host?: string
}

interface FilmTimer {
  timer: ReturnType<typeof setTimeout> | null
  running: boolean
  dirty: boolean
  last: number
  /** The waiting timer is a retry after a failed push, which a new change replaces. */
  retry?: boolean
}

export class FilmMirror {
  private timers = new Map<string, FilmTimer>()
  private refused = new Map<string, number>()
  /** Films a host refused for themselves (another computer keeps it, its record too large), asked again after REFUSED_MS. */
  private filmRefused = new Map<string, { until: number; code: number }>()

  private refusedUntil(id: string): number {
    return this.filmRefused.get(id)?.until ?? 0
  }
  /** One small copy at a time, so FFmpeg never takes the computer from the person. */
  private previewQueue: Promise<void> = Promise.resolve()
  /** Films whose inbox is being done now. */
  private applying = new Set<string>()
  private stopped = false
  /** Films forgotten here: nothing of theirs goes up again, and their copy goes from the host. */
  private gone = new Set<string>()
  private forgetRetry: ReturnType<typeof setTimeout> | null = null

  constructor(private deps: MirrorDeps) {
    for (const f of this.readForgotten()) this.gone.add(f.id)
  }

  private readForgotten(): Forgotten[] {
    const file = this.deps.forgottenFile?.()
    if (!file) return []
    try {
      const list = JSON.parse(readFileSync(file, 'utf8')) as unknown
      return Array.isArray(list)
        ? list.filter((f): f is Forgotten => !!f && typeof (f as Forgotten).id === 'string' && ((f as Forgotten).host === undefined || typeof (f as Forgotten).host === 'string'))
        : []
    } catch {
      return []
    }
  }

  private writeForgotten(list: Forgotten[]): void {
    const file = this.deps.forgottenFile?.()
    if (!file) return
    try {
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(list.slice(-200)))
      renameSync(tmp, file)
    } catch (e) {
      console.warn('CollaborativeIA Studio: the films forgotten here were not kept:', (e as Error).message)
    }
  }

  /**
   * The person forgot the film in Studio: its copy goes from the host, so the phone stops showing it. A host that
   * can't be reached now is asked again (tryForgotten) when it next lists films, after a restart too.
   */
  forget(id: string, data: string): Promise<void> {
    const t = this.timers.get(id)
    if (t?.timer) clearTimeout(t.timer)
    this.timers.delete(id)
    this.gone.add(id)
    const host = readMirror(data).host
    this.writeForgotten([...this.readForgotten().filter(f => f.id !== id), host ? { id, host } : { id }])
    return this.tryForgotten()
  }

  /** The film is open in Studio again (the person opened its folder): its copy goes up as before. */
  unforget(id: string): void {
    if (!this.gone.delete(id)) return
    this.writeForgotten(this.readForgotten().filter(f => f.id !== id))
  }

  /** Asks each host that keeps films to drop the copies of films forgotten here; those it took leave the list. */
  async tryForgotten(): Promise<void> {
    const list = this.readForgotten()
    if (!list.length || this.stopped) return
    const computer = encodeURIComponent(this.deps.computer().id)
    const left: Forgotten[] = []
    for (const f of list) {
      // opened again meanwhile (sent back here, or its folder opened): its copy stays
      if (!this.gone.has(f.id)) continue
      const hosts = f.host ? [f.host] : this.deps.hosts()
      let done = false
      for (const host of hosts) {
        const link = this.deps.link(host)
        if (!this.deps.serves(host) || !link?.isOpen()) continue
        try {
          await link.http('DELETE', `${BASE}/studio/films/${encodeURIComponent(f.id)}?computer=${computer}`, undefined, 30_000)
          done = true
        } catch (e) {
          // a copy that isn't there (never went up, or another computer keeps it) is as good as gone
          const code = (e as { code?: number }).code
          if (code === 403 || code === 404) done = true
          else console.warn('CollaborativeIA Studio: a forgotten film’s copy on Hermes did not go:', (e as Error).message)
        }
        if (done && f.host) break
      }
      if (!done) left.push(f)
    }
    // read again: another film may have been forgotten meanwhile
    const tried = new Set(list.map(f => f.id))
    // and one opened again while its copy was being asked off isn't put back, nor asked about again
    const kept = left.filter(f => this.gone.has(f.id))
    this.writeForgotten([...kept, ...this.readForgotten().filter(f => !tried.has(f.id))])
    // a host that is there but didn't take it (a timeout, a 5xx) is asked again, as a failed push is
    if (kept.length && !this.stopped && !this.forgetRetry) {
      this.forgetRetry = setTimeout(() => {
        this.forgetRetry = null
        void this.tryForgotten()
      }, RETRY_MS)
      this.forgetRetry.unref?.()
    }
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  stop(): void {
    this.stopped = true
    for (const t of this.timers.values()) if (t.timer) clearTimeout(t.timer)
    this.timers.clear()
    if (this.forgetRetry) clearTimeout(this.forgetRetry)
    this.forgetRetry = null
  }

  /** The film changed here: its record goes up within PUSH_EVERY_MS, and at most that often while it keeps changing. */
  changed(id: string): void {
    if (this.stopped || this.gone.has(id)) return
    const t = this.timers.get(id) ?? { timer: null, running: false, dirty: false, last: 0 }
    this.timers.set(id, t)
    t.dirty = true
    if (t.running) return
    // a retry waiting after a failed push gives way to the change's own, a couple of seconds after it; one waiting
    // out a refusal of this film doesn't
    if (t.timer && (!t.retry || this.refusedUntil(id) > this.now())) return
    if (t.timer) clearTimeout(t.timer)
    t.retry = false
    const wait = Math.max(0, t.last + PUSH_EVERY_MS - this.now())
    t.timer = setTimeout(() => void this.flush(id), wait)
    t.timer.unref?.()
  }

  private async flush(id: string): Promise<void> {
    const t = this.timers.get(id)
    if (!t || this.stopped) return
    t.timer = null
    t.retry = false
    t.running = true
    t.dirty = false
    t.last = this.now()
    let placed = false
    let refusedNow = false
    try {
      placed = await this.push(id)
    } catch (e) {
      // a refusal that won't change in 30 s is said once while the host keeps giving it, and again when the reason
      // changes or after a try that ended any other way
      const code = (e as { code?: number }).code ?? 0
      refusedNow = REFUSES_FILM.has(code)
      if (!refusedNow || this.filmRefused.get(id)?.code !== code) console.warn('CollaborativeIA Studio: a film’s copy on Hermes did not update:', (e as Error).message)
      if (refusedNow) this.filmRefused.set(id, { until: this.now() + REFUSED_MS, code })
    } finally {
      t.running = false
      if (!refusedNow) this.filmRefused.delete(id)
      // a change while the PUT was out goes up a couple of seconds later, unless the host just refused this film
      const refused = this.refusedUntil(id) > this.now()
      if (t.dirty && !refused) this.changed(id)
      // no Hermes to take it yet (still connecting, its plugin not read, refused for a while) or the PUT failed: try
      // again, a film the host refused for itself after REFUSED_MS, with whatever changed meanwhile
      else if (!placed && !this.stopped && this.deps.film(id)) {
        t.dirty = true
        t.retry = true
        t.timer = setTimeout(() => void this.flush(id), Math.max(RETRY_MS, this.refusedUntil(id) - this.now()))
        t.timer.unref?.()
      }
    }
  }

  /** The host a film's copy goes to: where it already is, else its bot's host, else the first that keeps films. */
  hostFor(film: MirrorFilm, state: MirrorState): string | null {
    const ok = (h: string) => this.deps.serves(h) && (this.refused.get(h) ?? 0) <= this.now() && !!this.deps.link(h)?.isOpen()
    if (state.host) return ok(state.host) ? state.host : null
    const connected = this.deps.hosts()
    return [...film.botHosts().filter(h => connected.includes(h)), ...connected].find(ok) ?? null
  }

  /** Sends the film's record, then brings its previews on the host in line; false when no Hermes takes it now. */
  async push(id: string): Promise<boolean> {
    const film = this.deps.film(id)
    const v = film?.view()
    // a film no longer open, or forgotten, has nothing to send, and nothing to try again
    if (!film || !v || this.gone.has(id)) return true
    const state = readMirror(film.data)
    const host = this.hostFor(film, state)
    const link = host ? this.deps.link(host) : null
    if (!host || !link) return false
    const computer = encodeURIComponent(this.deps.computer().id)
    try {
      await link.http('PUT', `${BASE}/studio/films/${encodeURIComponent(film.id)}?computer=${computer}`, { title: film.title, view: mirrorView(v, film.data, [homedir()]) }, 60_000)
    } catch (e) {
      const code = (e as { code?: number }).code
      // a hosted Hermes keeps no film; another computer keeps this one there
      // a host whose plugin can't keep films at all (501) is asked again later too
      if (code === 403 || code === 404 || code === 501) this.refused.set(host, this.now() + REFUSED_MS)
      throw e
    }
    // forgotten during the PUT: the host may have taken the PUT after the forget's DELETE, so its copy goes now,
    // from the host that just took it (a DELETE sent after the PUT's answer lands after it)
    if (this.gone.has(id)) {
      await link.http('DELETE', `${BASE}/studio/films/${encodeURIComponent(film.id)}?computer=${computer}`, undefined, 30_000).catch(e => {
        console.warn('CollaborativeIA Studio: a forgotten film’s copy on Hermes did not go:', (e as Error).message)
        this.writeForgotten([...this.readForgotten().filter(f => f.id !== id), { id, host }])
        void this.tryForgotten()
      })
      return true
    }
    // Studio was turned off meanwhile: nothing more goes up
    if (this.stopped) return true
    // read again: an inbox entry done during the PUT wrote its done id
    if (state.host !== host) writeMirror(film.data, { ...readMirror(film.data), host })
    const tools = this.deps.tools()
    if (tools) this.previewQueue = this.previewQueue.then(() => this.previews(film, v, link, tools)).catch(e => console.warn('CollaborativeIA Studio: a preview for the phone did not go up:', (e as Error).message))
    return true
  }

  private async previews(film: MirrorFilm, v: StudioView, link: HermesLink, tools: Tools): Promise<void> {
    if (this.stopped) return
    const computer = encodeURIComponent(this.deps.computer().id)
    const at = `${BASE}/studio/films/${encodeURIComponent(film.id)}`
    const there = (await link.http<{ previews?: Record<string, unknown> }>('GET', `${at}/previews?computer=${computer}`, undefined, 30_000))?.previews ?? {}
    const wants = previewWants(v, film.data)
    const want = new Set(wants.map(w => w.key))
    let state = readMirror(film.data)
    for (const key of Object.keys(there))
      if (!want.has(key)) {
        await link.http('DELETE', `${at}/preview?computer=${computer}&f=${encodeURIComponent(key)}`, undefined, 30_000).catch(() => {})
        delete state.previews[key]
      }
    const dir = join(film.data, 'proxies')
    /** The small copies the film's files have now: the rest are of files changed or gone. */
    const current = new Set<string>()
    for (const w of wants) {
      if (this.stopped) return
      let stamp: string
      try {
        const st = statSync(w.src)
        stamp = `${st.size}:${Math.floor(st.mtimeMs)}`
      } catch {
        continue
      }
      const kind: ProxyKind = w.kind === 'poster' ? 'image' : w.kind
      const name = createHash('sha1').update(`${w.key}\n${stamp}`).digest('hex').slice(0, 20) + PROXY_EXT[kind]
      current.add(name)
      if (there[w.key] && state.previews[w.key] === stamp) continue
      mkdirSync(dir, { recursive: true })
      const out = join(dir, name)
      try {
        if (!existsSync(out)) {
          if (w.kind === 'poster') await poster(tools, w.src, w.frame ?? 0, out, w.fps ?? 30)
          else await proxyOf(tools, w.src, out, w.kind)
        }
        if (statSync(out).size > MAX_PREVIEW_BYTES) continue
        const bytes = await readFile(out)
        await link.upload(`${at}/preview?computer=${computer}&f=${encodeURIComponent(w.key)}&mime=${encodeURIComponent(PROXY_MIME[kind])}`, new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) as Uint8Array<ArrayBuffer>)
      } catch (e) {
        console.warn(`CollaborativeIA Studio: no phone copy of ${basename(w.src)}:`, (e as Error).message)
        continue
      }
      state = readMirror(film.data)
      state.previews[w.key] = stamp
      writeMirror(film.data, state)
    }
    state = readMirror(film.data)
    writeMirror(film.data, { ...state, previews: Object.fromEntries(Object.entries(state.previews).filter(([k]) => want.has(k))) })
    pruneProxies(dir, current)
  }

  /** The host says these films have something from the phone waiting (its /studio/next answer). */
  async inbox(host: string, films: string[]): Promise<void> {
    for (const id of films) {
      if (this.stopped || this.applying.has(id)) continue
      this.applying.add(id)
      try {
        await this.apply(host, id)
      } catch (e) {
        console.warn('CollaborativeIA Studio: what the phone sent did not arrive:', (e as Error).message)
      } finally {
        this.applying.delete(id)
      }
    }
  }

  private async apply(host: string, id: string): Promise<void> {
    const link = this.deps.link(host)
    if (!link?.isOpen()) return
    const computer = encodeURIComponent(this.deps.computer().id)
    const at = `${BASE}/studio/films/${encodeURIComponent(id)}`
    const entries = (await link.http<{ entries?: InboxEntry[] }>('GET', `${at}/inbox?computer=${computer}`, undefined, 30_000))?.entries ?? []
    const film = this.deps.film(id)
    for (const entry of entries) {
      if (this.stopped) return
      let result: { id: string; ok: boolean; why?: string } | undefined
      if (!film) result = { id: entry.id, ok: false, why: 'That film isn’t in Studio on the computer any more.' }
      else {
        // done here before and the host didn't hear: it hears the same answer, and nothing is done twice
        result = readMirror(film.data).done.find(d => d.id === entry.id)
        if (!result) {
          result = await this.run(film, link, at, computer, entry)
          const now = readMirror(film.data)
          writeMirror(film.data, { ...now, host: now.host ?? host, done: [...now.done, result] })
        }
      }
      await link.http('POST', `${at}/inbox/${encodeURIComponent(entry.id)}?computer=${computer}`, { ok: result.ok, ...(result.why ? { why: result.why } : {}) }, 30_000)
    }
    if (film && entries.length) this.changed(film.id)
  }

  /** One entry, done as Studio's window does it; whatever stops it is what the phone shows. */
  private async run(film: MirrorFilm, link: HermesLink, at: string, computer: string, entry: InboxEntry): Promise<{ id: string; ok: boolean; why?: string }> {
    const act = entry.act
    if (!act || typeof act.op !== 'string' || !PHONE_OPS.has(act.op)) return { id: entry.id, ok: false, why: 'Studio on the computer doesn’t take that from the phone.' }
    let dir: string | null = null
    try {
      if (act.op === 'add-own') {
        // the person's file from the phone, under its own name, for the Shelf (or the need it fills)
        dir = join(this.deps.incoming(), `phone-${entry.id.replace(/[^\w-]/g, '')}`)
        mkdirSync(dir, { recursive: true })
        const name = phoneFileName(act.name)
        const file = join(dir, name)
        const response = await link.studioFile(`${at}/upload/${encodeURIComponent(entry.id)}?computer=${computer}`)
        if (!response.body) throw new Error('The file did not arrive.')
        await streamToFile(capped(response.body as import('node:stream/web').ReadableStream<Uint8Array>, MAX_UPLOAD_BYTES), file)
        await film.act({ op: 'add-own', paths: [file], ...(typeof act.need === 'string' && act.need ? { need: act.need } : {}) })
      } else if (act.op === 'page-save' && pageIsLocal(film, String(act.name ?? ''))) {
        // the phone saw this page with the folders hidden: its save would write that version over the real one
        return { id: entry.id, ok: false, why: 'That page names folders on this computer, so it’s changed in Studio there.' }
      } else {
        // an act that refuses by its answer, as Studio's window shows it, is not done
        const why = actRefusal(act.op, await film.act(act))
        if (why) return { id: entry.id, ok: false, why: remoteMessage(why, [film.folder, homedir()]).slice(0, 500) }
      }
      return { id: entry.id, ok: true }
    } catch (e) {
      return { id: entry.id, ok: false, why: remoteMessage(String((e as Error)?.message ?? e), [film.folder, homedir()]).slice(0, 500) }
    } finally {
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  }
}
