/**
 * CollaborativeIA Studio's engine on the person's own Hermes host (CollaborativeIA Studio on iPhone, stage 3): the films a bot makes
 * there live there, so the phone directs them, and new cuts get made, with the person's computer off. A film lives where
 * its footage is made, on the person's computer or their own host, never a service outside their machines (Eric,
 * 2026-12-14).
 *
 * It is the desktop's own engine (src/main/studio), run under Node by the Conduit plugin, with nothing of Electron:
 * the same films (films.ts), the same acts (acts.ts), the same relay for bots' calls (hermes.ts) and the same copy for
 * the phone (mirror.ts). To the plugin it is one more computer, `hermes-host`, reached over stdio (stdioLink.ts):
 *
 * - FFmpeg does every render; a scene page or a render command waits for a computer, saying so (Production.onHost);
 * - Codex and Claude Code are the computer's, and a docked chat is the window's: what only the window does is refused;
 * - the one Hermes it reaches is the one that started it, whatever address a film's bots were seen at elsewhere.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { platform } from 'node:os'
import { HermesRelay, reachWith, type HermesLink } from '../main/studio/hermes'
import { FILMS_CAPABILITY, FilmMirror, type MirrorFilm } from '../main/studio/mirror'
import { DATA_DIR, ON_A_COMPUTER, Production, type SceneRenderer } from '../main/studio/production'
import type { Tools } from '../main/studio/media'
import { FilmChats } from '../main/studio/filmChat'
import { Films } from '../main/studio/films'
import { actOn, NOT_HERE, type Act, type ActHooks } from '../main/studio/acts'
import { localReach } from '../main/studio/reach'
import { StudioServer } from '../main/studio/server'
import { freeFolder, settleMove, takeArrivals } from '../main/studio/move'
import { FOLDS_CASE, samePath } from '../main/studio/sources'

/** The engine as a computer to the plugin. */
export const HOST_COMPUTER = { id: 'hermes-host', name: 'Hermes host' } as const
/** The one Hermes the engine reaches, as its relay and mirror name it. */
export const HOST_KEY = 'hermes-host'
/** Passes in a row a film's folder must be missing before the engine lets the film go. */
const GONE_PASSES = 3

/** No browser here: a scene page renders on a computer. */
export const hostRenderer: SceneRenderer = {
  render: async () => {
    throw new Error(`a scene page ${ON_A_COMPUTER}`)
  },
  frames: async () => {
    throw new Error(`a scene page ${ON_A_COMPUTER}`)
  }
}

export interface HostEngineDeps {
  /** Studio's folder in the Hermes home ($HERMES_HOME/studio): films/, registry.json and the engine's own files. */
  root: string
  link: HermesLink
  /** FFmpeg and FFprobe, as the plugin found them. */
  tools: Tools | null
  /** Off in tests: no fs.watch on films. */
  watch?: boolean
  /** Fold source paths where the file system ignores case (tests on a case-sensitive host). */
  foldCase?: boolean
}

/** The plugin's words for a platform (studio_store.py's PLATFORMS), from Node's. */
export function platformWord(p: string): 'windows' | 'mac' | 'linux' {
  return p === 'win32' ? 'windows' : p === 'darwin' ? 'mac' : 'linux'
}

export class HostEngine {
  readonly films: Films
  private server: StudioServer
  private relay: HermesRelay
  private mirror: FilmMirror
  private chats: FilmChats
  private hooks: ActHooks
  private timer: ReturnType<typeof setInterval> | null = null
  private movesTimer: ReturnType<typeof setInterval> | null = null
  /** How many passes in a row each open film's folder has been missing. */
  private goneMisses = new Map<string, number>()
  /** How many passes in a row each listed (not open) film's folder has been missing. */
  private listedMisses = new Map<string, number>()

  /** Whether two paths name the same folder, folded where the file system ignores case. */
  private get folds(): boolean {
    return this.deps.foldCase ?? FOLDS_CASE
  }

  constructor(private deps: HostEngineDeps) {
    const { root, link } = deps
    const engineDir = join(root, 'engine')
    this.chats = new FilmChats({ link: () => link })
    const holderOf = (a: { id: string }) => [...this.films.open.values()].find(p => p.agentById(a.id) === a)
    const reach = reachWith(localReach, () => ({
      capabilities: a => this.relay.capabilities(a),
      poke: (a, text) => {
        const p = holderOf(a)
        return p ? this.chats.poke(p, a, text, (b, t) => this.relay.poke(b, t)) : this.relay.poke(a, text)
      }
    }))
    this.films = new Films({
      registryFile: () => join(root, 'registry.json'),
      keepAll: true,
      home: () => join(root, 'films'),
      create: folder => {
        const p = new Production({ folder, tools: () => deps.tools, renderer: hostRenderer, reach, onHost: true, watch: deps.watch, clipPage: () => 'about:blank' })
        p.on('change', () => this.mirror.changed(p.id))
        return p
      },
      opened: (p, keep) => {
        // a film that comes back (moved here again) has a copy for the phone again
        if (keep) this.mirror.unforget(p.id)
        if (deps.tools) p.start()
        this.mirror.changed(p.id)
      }
    })
    this.hooks = {
      retitled: p => this.films.retitle(p),
      cutApproved: (p, key, n) => void this.chats.approved(p, key, n)
    }
    this.server = new StudioServer(this.films)
    const hosts = () => (link.isOpen() ? [HOST_KEY] : [])
    this.relay = new HermesRelay({
      hosts,
      // whatever address a film's bots were seen at, the Hermes here is the one that started the engine
      link: () => link,
      computer: () => ({ ...HOST_COMPUTER, platform: platformWord(platform()) }),
      call: (name, args, info) => this.server.callFor(name, args, info),
      incoming: () => join(engineDir, 'incoming'),
      films: (host, ids) => void this.mirror.inbox(host, ids),
      listed: (_host, caps, before) => {
        if (caps.includes(FILMS_CAPABILITY) && !before.includes(FILMS_CAPABILITY)) {
          this.catchUp()
          void this.mirror.tryForgotten()
        }
      }
    })
    this.mirror = new FilmMirror({
      hosts,
      link: () => link,
      computer: () => ({ id: HOST_COMPUTER.id }),
      serves: host => this.relay.has(host, FILMS_CAPABILITY),
      film: id => {
        const p = this.films.byId(id)
        return p && this.mirrorFilm(p)
      },
      tools: () => deps.tools,
      incoming: () => join(engineDir, 'incoming'),
      forgottenFile: () => join(engineDir, 'forgotten-films.json')
    })
  }

  start(): void {
    this.relay.start()
    // a note nobody opened in two minutes gets one more poke while its bot sits idle
    this.timer = setInterval(() => {
      for (const p of this.films.open.values()) void p.repoke().catch(() => {})
    }, 30_000)
    this.timer.unref?.()
    // films moved here or away, as the plugin hands them over (studio_move.py)
    this.movesTimer = setInterval(() => void this.moves(), 3_000)
    this.movesTimer.unref?.()
  }

  /** Lets an open film whose folder went close, with no copy for the phone left behind. */
  private letGo(p: { id: string; folder: string }): void {
    this.goneMisses.delete(p.id)
    this.listedMisses.delete(p.id)
    this.films.forget(p.id)
    void this.mirror.forget(p.id, join(p.folder, DATA_DIR)).catch(() => {})
  }

  /** The moves waiting in the engine's moves folder (ready, or taken by an engine that stopped before its answer):
   *  which film each is for and the folder it asks for. */
  private pendingArrivals(movesDir: string): { film: string; folder: string }[] {
    let names: string[] = []
    try {
      names = readdirSync(movesDir)
    } catch {
      return []
    }
    const out: { film: string; folder: string }[] = []
    for (const name of names) {
      const dir = join(movesDir, name)
      if (!(existsSync(join(dir, 'ready.json')) || existsSync(join(dir, 'taken.json'))) || existsSync(join(dir, 'adopted.json')) || existsSync(join(dir, 'failed.json'))) continue
      try {
        const m = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { film?: unknown; folder?: unknown }
        if (typeof m.film === 'string') out.push({ film: m.film, folder: typeof m.folder === 'string' && m.folder ? m.folder : 'Film' })
      } catch {
        // a move whose manifest can't be read is reported by takeArrivals
      }
    }
    return out
  }

  /**
   * A film that arrived whole opens as one of the engine's films, its record already fit for here (move.ts); one the
   * computer took has its copy for the phone dropped and its folder set aside, never deleted, so it has one home again.
   */
  moves(): void {
    const engineDir = join(this.deps.root, 'engine')
    const movesDir = join(engineDir, 'moves')
    // every open film whose folder was removed outside Studio closes, its copy for the phone with it, once its folder
    // has been missing on several passes in a row (a briefly unmounted or renamed folder comes back): the film sent
    // is the one served, nothing of the old one is written over it, and a send of the gone film opens as new rather
    // than fail for good
    for (const id of [...this.goneMisses.keys()]) if (!this.films.open.has(id)) this.goneMisses.delete(id)
    /** Open films whose folder was missing when this pass began (an arrival may make the folder again). */
    const goneOpen = new Set<string>()
    for (const p of [...this.films.open.values()]) {
      if (existsSync(join(p.folder, DATA_DIR))) {
        this.goneMisses.delete(p.id)
        continue
      }
      goneOpen.add(p.id)
      const misses = (this.goneMisses.get(p.id) ?? 0) + 1
      if (misses < GONE_PASSES) {
        this.goneMisses.set(p.id, misses)
        continue
      }
      this.letGo(p)
    }
    // listed films too: one whose folder went while the engine was stopped never opens again, and would otherwise
    // keep its copy for the phone, and keep the engine wanted, for good; it too is let go only after the folder
    // has been missing on several passes in a row, so a folder on a volume that mounts late keeps its film
    const listed = new Set(this.films.list().map(e => e.id))
    for (const id of [...this.listedMisses.keys()]) if (!listed.has(id) || this.films.open.has(id)) this.listedMisses.delete(id)
    for (const e of this.films.list()) {
      if (this.films.open.has(e.id) || existsSync(join(e.folder, DATA_DIR))) {
        this.listedMisses.delete(e.id)
        continue
      }
      const misses = (this.listedMisses.get(e.id) ?? 0) + 1
      if (misses < GONE_PASSES) {
        this.listedMisses.set(e.id, misses)
        continue
      }
      this.letGo(e)
    }
    // a send of a gone film, or into its folder name, steps the old open film aside before the arrival moves in: its
    // close would otherwise write its old record over the one just sent
    const filmsDir = join(this.deps.root, 'films')
    const waiting = this.pendingArrivals(movesDir)
    if (waiting.length) {
      for (const p of [...this.films.open.values()]) {
        if (!goneOpen.has(p.id)) continue
        if (waiting.some(a => a.film === p.id || samePath(freeFolder(filmsDir, a.folder), resolve(p.folder), this.folds))) this.letGo(p)
      }
      // a listed film whose folder is gone gets the same step-aside: otherwise the arrival drops its registry entry on
      // the folder match, but its copy for the phone is never asked off
      for (const e of [...this.films.list()]) {
        if (this.films.open.has(e.id) || !this.listedMisses.has(e.id)) continue
        if (waiting.some(a => a.film === e.id || samePath(freeFolder(filmsDir, a.folder), resolve(e.folder), this.folds))) this.letGo(e)
      }
    }
    // an open film whose own folder is gone doesn't hold the film id: a send of it opens here rather than be refused
    const here = (film: string) => {
      const open = this.films.open.get(film)
      if (open) return existsSync(join(open.folder, DATA_DIR))
      return this.films.known(film) !== undefined
    }
    for (const a of takeArrivals(movesDir, filmsDir, HOST_KEY, here)) {
      try {
        const p = this.films.openFolder(a.folder)
        settleMove(movesDir, a.move, { film: p.id })
      } catch (e) {
        settleMove(movesDir, a.move, { why: (e as Error).message })
      }
    }
    const releases = join(engineDir, 'releases')
    let names: string[] = []
    try {
      names = readdirSync(releases)
    } catch {
      return
    }
    for (const name of names.filter(n => n.endsWith('.json'))) {
      const id = basename(name, '.json')
      const file = join(releases, name)
      // a folder an earlier try couldn't set aside (a file in it still held open) is tried again, the film already gone
      let pending: string | undefined
      try {
        const r = JSON.parse(readFileSync(file, 'utf8')) as { folder?: unknown }
        if (typeof r.folder === 'string' && dirname(resolve(r.folder)) === resolve(filmsDir)) pending = r.folder
      } catch {
        // written by the plugin with only its time
      }
      const entry = this.films.known(id)
      const folders = pending
        ? [pending]
        : this.films.forget(id).map(r => {
            void this.mirror.forget(id, join(r.folder, '.conduit-studio')).catch(() => {})
            return r.folder
          })
      let left: string | undefined
      for (const folder of folders) {
        try {
          const aside = join(engineDir, 'released')
          mkdirSync(aside, { recursive: true })
          if (existsSync(folder)) renameSync(folder, join(aside, `${basename(folder)}-${Date.now()}`))
        } catch (e) {
          if (!pending) console.warn(`CollaborativeIA Studio engine: ${entry?.title ?? id} moved away, but its folder stayed for now:`, (e as Error).message)
          left = folder
        }
      }
      try {
        if (left) writeFileSync(file, JSON.stringify({ film: id, folder: left }))
        else rmSync(file, { force: true })
      } catch (e) {
        console.warn(`CollaborativeIA Studio engine: the release of ${entry?.title ?? id} couldn’t be noted:`, (e as Error).message)
      }
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.movesTimer) clearInterval(this.movesTimer)
    this.timer = this.movesTimer = null
    this.mirror.stop()
    this.relay.stop()
    this.films.closeAll()
  }

  /** What the person did to a film (from the phone), as Studio's window does it; what only the window does is refused. */
  async act(p: Production, a: Act): Promise<unknown> {
    this.films.lastUsed = p.id
    const done = await actOn(p, a, this.hooks)
    if (done === NOT_HERE) throw new Error(`Only Studio on a computer does that (${a.op}).`)
    return done
  }

  private catchUp(): void {
    const owner = this.mirror
    this.films.catchUp(id => owner.changed(id), () => this.mirror === owner && this.deps.link.isOpen())
  }

  private mirrorFilm(p: Production): MirrorFilm {
    return {
      id: p.id,
      title: p.title,
      folder: p.folder,
      data: p.data,
      view: () => p.view('', this.deps.tools ? null : 'Studio on the Hermes host needs FFmpeg to render.'),
      botHosts: () => [HOST_KEY],
      act: a => this.act(p, a as Act)
    }
  }
}
