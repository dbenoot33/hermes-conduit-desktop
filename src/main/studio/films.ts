/**
 * The films Studio knows on one machine: Home's list (registry.json), the ones open now, and how an agent's call finds
 * its film. Conduit's main process (index.ts) and the engine on a Hermes host (CollaborativeIA Studio on iPhone, stage 3) keep
 * films the same way; only what makes a production and what follows an open differ, and they come in as deps.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProductionEntry } from '../../shared/studio'
import { catchUpFilms } from './mirror'
import { DATA_DIR, type Production } from './production'
import type { AgentInfo, StudioHub } from './server'

export interface FilmsDeps {
  /** Home's list of films, kept between runs. */
  registryFile(): string
  /** Where a film an agent starts with no folder of its own goes (a Hermes bot's). */
  home(): string
  /** Makes the production in a folder, wired to what follows its changes. */
  create(folder: string): Production
  /** A production was opened: `keep` when the person or an agent opened it (it moves to the top of Home). */
  opened?(p: Production, keep: boolean): void
  /** A production was started by an agent or the person. */
  started?(p: Production): void
  /**
   * Every film stays in the list until it is forgotten (Studio's engine on the Hermes host, where the list is the only
   * way to find a film), instead of the newest KEEP_FILMS; and every film catches up, not only the ones opened lately.
   */
  keepAll?: boolean
}

/** At most this many films in Home's list. */
export const KEEP_FILMS = 50

/** A folder name made from a film's title: what a folder can't hold left out, at most 80 letters. */
export function folderNameOf(title: string): string {
  return (
    title
      .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/, '')
      .slice(0, 80) || 'Production'
  )
}

export class Films implements StudioHub {
  /** The productions open now, by id. */
  readonly open = new Map<string, Production>()
  /** The production the person or an agent used last. */
  lastUsed: string | null = null

  constructor(private deps: FilmsDeps) {}

  list(): ProductionEntry[] {
    try {
      const r: unknown = JSON.parse(readFileSync(this.deps.registryFile(), 'utf8'))
      if (!Array.isArray(r)) return []
      // an entry edited by hand without its id or folder is left out, and one without a title or time gets an empty
      // one, so nothing breaks the callers that read them (a title search, Home's posters, catch-up)
      return r
        .filter(e => !!e && typeof e === 'object' && typeof e.id === 'string' && typeof e.folder === 'string')
        .map(e => ({ ...e, title: typeof e.title === 'string' ? e.title : '', opened: typeof e.opened === 'number' ? e.opened : 0 }))
    } catch {
      return []
    }
  }

  write(list: ProductionEntry[]): void {
    const file = this.deps.registryFile()
    mkdirSync(dirname(file), { recursive: true })
    // whole or not at all: the plugin on a Hermes host reads it to tell whether the engine holds films
    const part = `${file}.${process.pid}.part`
    writeFileSync(part, JSON.stringify(list, null, 1))
    renameSync(part, file)
  }

  /** The production goes to the top of Home's list. */
  remember(p: Production): void {
    const list = this.list().filter(e => e.id !== p.id && e.folder !== p.folder)
    const next = [{ id: p.id, title: p.title, folder: p.folder, opened: Date.now() }, ...list]
    this.write(this.deps.keepAll ? next : next.slice(0, KEEP_FILMS))
  }

  /** A renamed production keeps its place in the list, under its new name. */
  retitle(p: Production): void {
    const list = this.list()
    if (!list.some(e => e.id === p.id && e.title !== p.title)) return
    this.write(list.map(e => (e.id === p.id ? { ...e, title: p.title } : e)))
  }

  /** Opens a production; `keep` false leaves its place in Home's list alone (opened only to bring its copy on Hermes up to date). */
  openFolder(folder: string, keep = true): Production {
    for (const p of this.open.values()) if (p.folder === folder) return p
    const p = this.deps.create(folder)
    this.open.set(p.id, p)
    if (keep) this.remember(p)
    this.deps.opened?.(p, keep)
    return p
  }

  /** Whether Home's list has the film and its folder is still there. */
  known(id: string): ProductionEntry | undefined {
    const e = this.list().find(x => x.id === id)
    return e && existsSync(join(e.folder, DATA_DIR)) ? e : undefined
  }

  byId(id: string): Production | undefined {
    if (this.open.has(id)) return this.open.get(id)
    const e = this.known(id)
    return e ? this.openFolder(e.folder) : undefined
  }

  forAgent(info: AgentInfo): Production | undefined {
    const open = [...this.open.values()]
    // a bot: the production it last worked on here, else the one the person has open
    if (info.kind === 'hermes') {
      const filmOf = info.sessionId ? open.find(p => p.hermesAgent(info.host ?? '', info.profile ?? '')?.chat === info.sessionId) : undefined
      if (filmOf) return filmOf
      const mine = open
        .map(p => ({ p, a: p.hermesAgent(info.host ?? '', info.profile ?? '') }))
        .filter(x => x.a)
        .sort((x, y) => (y.a!.lastCall || 0) - (x.a!.lastCall || 0))[0]
      return mine?.p ?? (this.lastUsed ? this.open.get(this.lastUsed) : undefined)
    }
    const norm = (f: string) => (process.platform === 'win32' ? f.toLowerCase() : f).replace(/[\\/]+$/, '')
    const sep = process.platform === 'win32' ? '\\' : '/'
    const cwd = info.cwd ? norm(info.cwd) : null
    if (cwd) {
      const inside = (folder: string) => cwd === norm(folder) || cwd.startsWith(norm(folder) + sep)
      const here = open.find(p => inside(p.folder))
      if (here) return here
      const known = this.list().find(e => inside(e.folder))
      if (known) return this.byId(known.id)
    }
    return this.lastUsed ? this.open.get(this.lastUsed) : undefined
  }

  byTitle(title: string): Production | undefined {
    const want = title.trim().toLowerCase()
    for (const p of this.open.values()) if (p.title.trim().toLowerCase() === want) return p
    const e = this.list().find(x => x.title.trim().toLowerCase() === want && existsSync(join(x.folder, DATA_DIR)))
    return e ? this.byId(e.id) : undefined
  }

  start(folder: string, title?: string): Production {
    const p = this.openFolder(folder)
    if (title) p.configure({ title })
    this.remember(p)
    this.lastUsed = p.id
    this.deps.started?.(p)
    return p
  }

  /** A folder of its own in Studio's home, named after the production; numbered when the name is taken. */
  startRemote(title: string): Production {
    const base = folderNameOf(title)
    let folder = join(this.deps.home(), base)
    for (let i = 2; existsSync(folder); i++) folder = join(this.deps.home(), `${base} ${i}`)
    mkdirSync(folder, { recursive: true })
    return this.start(folder, title.slice(0, 120))
  }

  /** The film leaves Home's list and closes; what it was (its folder stays where it is). */
  forget(id: string): ProductionEntry[] {
    this.open.get(id)?.close()
    this.open.delete(id)
    const all = this.list()
    this.write(all.filter(x => x.id !== id))
    if (this.lastUsed === id) this.lastUsed = null
    return all.filter(x => x.id === id)
  }

  /**
   * A host started keeping films (Studio started, the link came back, its plugin was updated): the films opened lately
   * (catchUpFilms) go up now through `changed`, not only when one next changes, so the phone isn't left with an old copy,
   * or none. One film a tick, so a start with several never holds the process; it stops once `still` turns false, and a
   * film forgotten meanwhile stays closed.
   */
  catchUp(changed: (id: string) => void, still: () => boolean): void {
    const next = (left: ProductionEntry[]) => {
      const [e, ...rest] = left
      if (!e || !still()) return
      try {
        const kept = this.open.get(e.id) ?? (this.list().some(x => x.id === e.id) && existsSync(join(e.folder, DATA_DIR)) ? this.openFolder(e.folder, false) : undefined)
        if (kept) changed(kept.id)
      } catch (err) {
        console.warn('CollaborativeIA Studio: a film’s copy on Hermes was not brought up to date:', (err as Error).message)
      }
      setImmediate(() => next(rest))
    }
    // on the host a bot's film must be open for its next call to find it (forAgent looks among the open ones)
    next(this.deps.keepAll ? [...this.list()].sort((a, b) => b.opened - a.opened) : catchUpFilms(this.list(), Date.now()))
  }

  /** Every open production closes (Studio turned off). */
  closeAll(): void {
    for (const p of this.open.values()) p.close()
    this.open.clear()
  }
}
