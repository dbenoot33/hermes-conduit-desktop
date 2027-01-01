/**
 * One CollaborativeIA Studio production: a folder with a scene project in it, and
 * Studio's own files in its `.conduit-studio` folder. Watches the scene
 * files and counts each distinct content as a version, renders every version
 * in the Cut's plan (one at a time, the Stage's scene first), assembles the
 * three Cuts (Working: the newest render of each scene; Approved: each
 * scene's approved render; saved passes: fixed snapshots), and keeps the
 * person's changes and the notes agents get from them.
 *
 * Kept free of Electron: rendering and grabbing frames come in as a
 * SceneRenderer, and reaching an agent as an AgentReach, so this is tested
 * on its own (test/studioProduction.test.ts).
 */
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  PAGE_STARTERS,
  START_HERE,
  STILL,
  STUDIO_FPS,
  TIMING_OPS,
  STUDIO_RATES,
  cleanMark,
  MAX_MARKS,
  SEEN_ON_SHELF,
  composes,
  cutRate,
  clipFrame,
  EXPORT_STOPPED,
  frameTime,
  lastFrame,
  describeAnchor,
  fpsOf,
  itemAt,
  framesAt,
  seconds as secondsOf,
  scenePartsOf,
  soundsIn,
  statusFor,
  stripOf,
  type Agent,
  type AgentKind,
  type AgentDid,
  type AgentStep,
  type AgentView,
  AUTO_PASSES,
  SUGGEST_PLAN_KEYS,
  type FrameMark,
  type ShelfMark,
  lastSaid,
  passBefore as beforePassOf,
  type Anchor,
  type Beat,
  type Change,
  type ChangeKind,
  type CommandAsk,
  type CutItem,
  type ExportState,
  type CutState,
  type Note,
  type Pass,
  type Plan,
  type Param,
  type PlanScene,
  type RationalTime,
  type RenderSpec,
  type ScenePart,
  type SceneState,
  type Segment,
  type Render,
  slotVersion,
  type ShelfApproval,
  type ShelfItem,
  type Need,
  EDITORIAL_ROLES,
  MATERIAL_ROLES,
  isTechnicalRole,
  type EditorialRole,
  SHELF_FILE,
  NEED_FILE,
  MAX_OWN_BYTES,
  type SourceInfo,
  type StudioView,
  type Track,
  type ProductionGlance,
  type VideoEncoder,
  filmChatTitle,
  roomTalk,
  shownState,
  CHAT_LINES,
  CHAT_LINE_CHARS,
  type ChatLine
} from '../../shared/studio'
import { compose, frameMap } from './compose'
import { t } from '../../shared/i18n'
import { EditError, applySet, planSound, sceneOps, type FileOf } from './edits'
import { BEAT_SR, findBeats, nearest, type Beats } from './beats'
import { FOLDER_GONE, PLAN_DIR, Pages } from './pages'
import { assemble, clipFrames, conform, conformVideo, contactSheet, decodeMono, drawOver, encoderChanged, fallBackToCpu, filmstrip, frameOf, layout, musicStamp, peaks, poster, probeFrames, probeRate, probeSeconds, sameFile, videoEncoder, type Mix, type SoundClip, type Tools } from './media'
import { cutDestination, saveCutCopy } from './saveCutCopy'
import { cleanRender, commandKey, commandLine, fill, logTail, renderHash, rendersRange, runCommand, type Run, type Vars } from './commands'
import { AUDIO_FILE as SOURCE_AUDIO, FOLDS_CASE, VIDEO_FILE, absOf, hasTranscript, listSources, planPath, readCopies, readTranscript, samePath, writeCopies, writeTranscript } from './sources'
/** The most of a file the beat finder reads at once (seconds): a song whole, a long clip in stretches. */
export const BEAT_SPAN_S = 600

export const DATA_DIR = '.conduit-studio'

export interface RenderResult {
  frames: number
  stale?: false
}
export interface SceneRenderer {
  /** Renders every frame of the scene at `url` into `out`; `stale` when isStale() turned true meanwhile. */
  render(url: string, out: string, opts: { tools: Tools; size: { w: number; h: number }; fps: number; isStale: () => boolean; onProgress: (p: number) => void; full?: boolean; encoder?: VideoEncoder }): Promise<RenderResult | { stale: true } | { size: { w: number; h: number } }>
  /** PNG (or JPEG when `jpeg`) frames of the live scene page at exact times, `box` outlined in red. */
  frames(url: string, times: number[], opts: { box?: number[] | null; scale?: number; jpeg?: boolean; size: { w: number; h: number } }): Promise<Buffer[]>
}

export interface AgentReach {
  /** Whether a poke reaches this agent at once, and why not. */
  capabilities(agent: Agent): { live: boolean; why: string; gone?: boolean; busy?: boolean }
  poke(agent: Agent, text: string): Promise<{ ok: boolean; why?: string }>
}

export interface Image {
  caption: string
  b64: string
  mime: string
}

interface State {
  v: 1
  id: string
  title: string
  sceneUrl: string
  stage: { w: number; h: number; dur: number; scene: string | null }
  scenes: Record<string, SceneState>
  passes: Pass[]
  cuts: { working?: CutState; approved?: CutState }
  notes: Note[]
  changes: Change[]
  shelf: ShelfItem[]
  needs?: Need[]
  agents: Record<string, Agent>
  /** `cut`: the last Working Cut's number (none until a film from before they were counted is opened). */
  seq: { note: number; change: number; batch: number; pass: number; cut?: number }
  /** The numbers Working Cuts were given, by the Cut's key, so one that comes back has its own again. */
  cutNumbers?: Record<string, number>
  log: { t: number; m: string }[]
  /** batches whose "after" pass waits for the agent to close them and the Working Cut to settle. */
  after?: string[]
  /** what the film was made of when each of those batches went out (or was opened again): unchanged, it gets no after. */
  afterFrom?: Record<string, string>
  /** The Room's conversation with each agent Studio runs (Claude Code, Codex), by agent id. */
  chats?: Record<string, ChatLine[]>
}

/** Home's picture of a production, in its `.conduit-studio`. */
export const POSTER = 'poster.jpg'

const glances = new Map<string, { m: number; g: Omit<ProductionGlance, 'poster'> }>()

/** Drops what Home remembered of a production taken off its list. */
export const forgetGlance = (folder: string): boolean => glances.delete(folder)

/**
 * What Home says about a production without opening it: read from its saved state (again only once the file
 * changes), so a list of 50 stays cheap. Null for a folder Studio hasn't saved in.
 */
export function glanceOf(folder: string): ProductionGlance | null {
  const data = join(folder, DATA_DIR)
  const at = (f: string) => {
    try {
      return statSync(join(data, f)).mtimeMs
    } catch {
      return null
    }
  }
  const m = at('state.json')
  if (m === null) return null
  const pic = at(POSTER)
  const had = glances.get(folder)
  if (had?.m === m) return { ...had.g, poster: pic }
  try {
    const s = JSON.parse(readFileSync(join(data, 'state.json'), 'utf8')) as Partial<State>
    const w = s.cuts?.working
    const items = w?.items ?? []
    const g = {
      title: typeof s.title === 'string' ? s.title : basename(folder),
      shots: items.length + (w?.missing?.length ?? 0),
      approved: items.filter(i => !!i.hash && s.scenes?.[i.id]?.approved === i.hash).length,
      seconds: w?.frames ? w.frames / (w.fps ?? STUDIO_FPS) : 0,
      drafts: (s.changes ?? []).filter(c => c.status === 'draft').length,
      passes: (s.passes ?? []).length,
      edited: m
    }
    glances.set(folder, { m, g })
    return { ...g, poster: pic }
  } catch {
    return null
  }
}

/** An agent counts as working this long after its last call. */
const WORKING_MS = 8000
/** An agent quiet this long that calls again starts afresh: the line it set before is cleared. */
export const STATUS_STALE_MS = 10 * 60_000
/** The longest line said on a note thread. */
const MAX_SAID = 2000
const IGNORED_DIR = /^(node_modules|dist|out|renders?|\.git|\.vite|\.conduit-studio|\.next|\.cache|Inbox|Plan)$/

/** A folder in the production the person drops files into: each goes on the shelf as theirs, then moves to Added. */
export const INBOX = 'Inbox'
const INBOX_DONE = 'Added'
const IGNORED_FILE = /\.(orig|log|jsonl|tmp|part\.mp4)$|\.bak|~$/
const AUDIO = /^(mp3|wav|m4a|aac|ogg|flac)$/
const PICTURE = /\.(png|jpe?g|webp|gif)$/i
/** What a clip scene may be: a video file. */
export const CLIP = /\.(mp4|mov|m4v|webm|mkv|avi)$/i
/** What a scene that is a file, or a layer over one, may be: a video or a still. */
const SHOT = /\.(mp4|mov|m4v|webm|mkv|avi|png|jpe?g|webp|bmp|tiff?)$/i
/** What a sound under the Cut may be: an audio file, or a video's sound. */
const SOUND = /\.(mp3|wav|m4a|aac|ogg|flac|mp4|mov|m4v|webm|mkv|avi)$/i
/** The most scenes a plan holds. */
export const MAX_SCENES = 400

/**
 * Why a scene's command can't be filled in and run, if it can't: a {to} with no out would reach the tool as an
 * empty argument, which it then reports as its own confusing failure. The one place the window and the agent read it.
 */
const cannotFill = (sc: PlanScene, r: Pick<RenderSpec, 'args'>): string | null =>
  !sc.out && (r.args ?? []).some(a => a.includes('{to}')) ? 'its command uses {to}, but the scene has no out' : null
/** The Board's idea: the film in a sentence or two. */
export const MAX_IDEA = 600
/** How soon after the production changes Studio brings Start here's part it keeps up to date. */
const FACTS_EVERY_MS = 5000
/** Most of Start here studio_join hands over; the rest is a page read away. */
const HANDOVER_CHARS = 20_000
/** The person's words in the Room between nudges to write the Plan down, counted since the agent last wrote a page. */
export const PLAN_NUDGE_EVERY = 3
const AUDIO_FILE = /\.(mp3|wav|m4a|aac|ogg|flac)$/i
/** Why a poke failed when it threw: an Error's message, or what was thrown if it wasn't one. */
const pokeReason = (e: unknown): string => (e as { message?: string } | null | undefined)?.message || String(e)

export interface ProductionDeps {
  folder: string
  tools: () => Tools | null
  renderer: SceneRenderer
  reach: AgentReach
  now?: () => number
  /** Off in tests: no fs.watch, scans run when asked. */
  watch?: boolean
  /** Who the person is in the words agents read. */
  person?: string
  /** The Stage's player page for a clip scene (served by Studio's local server). */
  clipPage?: (production: string, scene: string) => string
  /**
   * The person's answers to render commands, kept in Conduit's own data folder by the folder's path: never in the
   * production folder, which can come from someone else (synced, shared, committed) with answers already in it.
   * Left out (tests), the answers live in memory.
   */
  trust?: CommandTrust
  /** Whether the file system ignores case in paths (tests set it; else Windows and the Mac do). */
  foldCase?: boolean
  /**
   * The production lives on the person's Hermes host (Studio's engine there, src/host/engine.ts): its bots read that
   * it's there, and what only a computer does (a scene page, a render command) waits for one, saying so.
   */
  onHost?: boolean
}

/** What a scene page or a render command says on a Hermes host, where Studio runs no browser and no commands. */
export const ON_A_COMPUTER = 'renders only on a computer with CollaborativeIA Studio open'

export interface CommandTrust {
  get(folder: string, key: string): CommandAnswer | undefined
  set(folder: string, key: string, answer: CommandAnswer): void
}
export interface CommandAnswer {
  line: string
  allowed: boolean
  at: number
}

/** Answers kept in memory, for a production opened without Conduit's data folder (tests). */
export function memoryTrust(): CommandTrust {
  const m = new Map<string, CommandAnswer>()
  return { get: (f, k) => m.get(`${f}\n${k}`), set: (f, k, a) => void m.set(`${f}\n${k}`, a) }
}

/** What an export's shots share: each clip's last frame any of them uses (by its version), and those made at full size so far. */
interface ExportClips {
  until: Map<string, number>
  made: Map<string, { file: string; frames: number; stamp: string }>
}

/** How many Cuts' numbers a film remembers, the last given. */
const MAX_CUT_NUMBERS = 500

/**
 * A film from before its Cuts were counted: the cuts it kept are numbered in the order they were kept, then the Working
 * Cut, so the count goes on from there, and what was said on one of them says its number too.
 */
function numberCuts(s: State): State {
  if (s.seq.cut !== undefined && s.cutNumbers) return s
  const numbers = new Map<string, number>()
  const counted = s.seq.cut !== undefined
  for (const c of [...s.passes, s.cuts.working]) {
    if (!c?.key || numbers.has(c.key)) continue
    const n = counted ? c.version : numbers.size + 1
    if (n) numbers.set(c.key, n)
  }
  // an undo may have brought back a cut kept earlier: it keeps that number
  for (const c of [...s.passes, s.cuts.working, s.cuts.approved]) {
    const n = c?.key ? numbers.get(c.key) : undefined
    if (c && n) c.version = n
  }
  for (const n of [...s.notes, ...s.changes]) {
    const version = n.cutKey ? numbers.get(n.cutKey) : undefined
    if (version) n.cutVersion ??= version
  }
  if (!counted) s.seq = { ...s.seq, cut: numbers.size }
  s.cutNumbers = Object.fromEntries(numbers)
  return s
}

export class Production extends EventEmitter {
  readonly folder: string
  readonly data: string
  private s: State
  private deps: ProductionDeps
  private now: () => number
  private watcher: FSWatcher | null = null
  /** The Plan's pages, in the production's Plan folder. */
  readonly pages: Pages
  /** Start here's part Studio keeps, brought up to date a few seconds after the production last changed. */
  private factsTimer: ReturnType<typeof setTimeout> | null = null
  private fileHash = new Map<string, [number, number, string]>()
  private hashing = new Set<string>()
  /** Clip files whose read failed: how many times, when to try again, and which generation of the file failed. */
  private unreadable = new Map<string, { n: number; at: number; gen: string }>()
  /** Clip scenes whose plan names no video file there: the file last said to be missing, per scene id. */
  private missingClips = new Map<string, string>()
  private queue: string[] = []
  private job: { id: string; progress: number } | null = null
  private building: Record<string, { run: Promise<void> | null; again: boolean }> = {}
  private peakCache = new Map<string, Promise<number[]>>()
  private pushTimer: ReturnType<typeof setTimeout> | null = null
  /** Shows an agent no longer working once its last call is WORKING_MS old: nothing else would tell the window. */
  private settleTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  private musicSeen: string | null = null
  /** The last thing board.json broke, so it is logged once. */
  private boardProblem: string | null = null
  /** Whether the film already said its folder went and its saves are skipped. */
  private saidGone = false
  /** Sources' lengths by path, read again when a file's size or time changes. */
  private lengths = new Map<string, { stamp: string; s: number; rate?: number | null }>()
  /** For each scene Studio makes from its picture, that picture's version (the scene's version is it plus the edits). */
  private bases: Record<string, string> = {}
  /** Layer files the plan names that aren't there, said once each. */
  private missingLayers = new Set<string>()
  /** The folder's video and audio files, found at each rescan. */
  private media: string[] = []
  private probing: Promise<void> | null = null
  private probeAgain = false
  private probingRenders: Promise<void> | null = null
  /** The scenes the plan listed when it last changed (null until the production first reads it). */
  private planIds: Set<string> | null = null
  /** Every scene a plan has listed since the production opened: one dropped from it isn't a scene shown ahead of its plan. */
  private listed = new Set<string>()
  /** Render files whose rate FFprobe couldn't tell: not asked again while this production is open. */
  private rateUnknown = new Set<string>()
  private stripping: Promise<void> | null = null
  private stripAgain = false
  private stripFailed = new Set<string>()

  private trust: CommandTrust
  /** Render commands running now, stopped when the production closes. */
  private running = new Set<Run>()

  constructor(deps: ProductionDeps) {
    super()
    this.deps = deps
    this.trust = deps.trust ?? memoryTrust()
    this.now = deps.now ?? Date.now
    this.folder = resolve(deps.folder)
    this.data = join(this.folder, DATA_DIR)
    for (const d of ['renders', 'frames', 'parts', 'cuts', 'shelf']) mkdirSync(join(this.data, d), { recursive: true })
    this.s = this.load()
    this.pages = new Pages(this.folder, this.data, this.now)
    this.seedPlanWrote()
    if (deps.watch !== false) this.startWatch()
  }

  get id(): string {
    return this.s.id
  }
  get title(): string {
    return this.s.title
  }
  private get person(): string {
    return this.deps.person || 'the person directing'
  }
  /** Whether two paths name the same source, folded where the file system ignores case. */
  private get folds(): boolean {
    return this.deps.foldCase ?? FOLDS_CASE
  }

  // ---- state on disk

  private load(): State {
    const f = join(this.data, 'state.json')
    const fresh: State = {
      v: 1,
      id: createHash('sha1').update(this.folder + this.now()).digest('hex').slice(0, 10),
      title: basename(this.folder),
      sceneUrl: 'http://127.0.0.1:5173/',
      stage: { w: 1920, h: 1080, dur: 0, scene: null },
      scenes: {},
      passes: [],
      cuts: {},
      notes: [],
      changes: [],
      shelf: [],
      agents: {},
      seq: { note: 0, change: 0, batch: 0, pass: 0 },
      log: []
    }
    try {
      // answers to render commands are never read from the folder (a folder from someone else could carry them)
      const { commands: _c, ...kept } = JSON.parse(readFileSync(f, 'utf8')) as State & { commands?: unknown }
      // a page saved as the text "null" (an agent's null sent as a string, before plans refused it) is no page
      // a note from before threads: its agent's one line becomes the thread's first answer
      const notes = (kept.notes ?? []).map(n => (n.thread || !n.reply ? n : { ...n, thread: [{ by: n.to ?? '', text: n.reply, t: n.closed ?? n.opened ?? n.created, ...(n.status === 'done' ? { done: true } : {}) }] }))
      return numberCuts({ ...fresh, ...kept, notes, sceneUrl: pageAddressOf(kept.sceneUrl) ?? fresh.sceneUrl })
    } catch {
      return fresh
    }
  }

  /** The person's answer to a command line, from Conduit's own data folder. */
  private answer(key: string): CommandAnswer | undefined {
    const a = this.trust.get(this.folder, key)
    return a && typeof a.allowed === 'boolean' ? a : undefined
  }

  /** Whether the record was written: a folder removed outside Studio has none left to keep. */
  private save(): boolean {
    // never made again here (a save into it, from a timer, would also take the whole process down)
    if (!existsSync(this.data)) {
      if (!this.saidGone) {
        this.saidGone = true
        this.log('The film’s folder is gone; changes aren’t being saved.')
      }
      return false
    }
    const f = join(this.data, 'state.json')
    // an agent's inbox key stays in memory: the production folder may be synced or committed (the agent gives it again when it rejoins)
    const agents = Object.fromEntries(Object.entries(this.s.agents).map(([k, { token: _t, ...a }]) => [k, a]))
    try {
      writeFileSync(f + '.tmp', JSON.stringify({ ...this.s, agents }, null, 1))
      renameSync(f + '.tmp', f)
    } catch (e) {
      // removed between the check and the write
      if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !existsSync(this.data)) return false
      throw e
    }
    // a folder that came back (or a fresh one that holds the same data) can be reported gone again later
    this.saidGone = false
    return true
  }

  /** Saves and tells the window, at most every 30 ms. */
  private push(): void {
    if (this.closed) return
    if (this.pushTimer) clearTimeout(this.pushTimer)
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null
      // a film whose folder went changes nothing anyone keeps: no copy for the phone goes up (its write would make
      // the folder again)
      if (this.save()) this.emit('change')
    }, 30)
    if (this.deps.watch !== false && !this.factsTimer)
      this.factsTimer = setTimeout(() => {
        this.factsTimer = null
        if (!this.closed) this.syncFacts()
      }, FACTS_EVERY_MS)
  }

  /** Tells the window something changed (an agent's work, from outside a tool call). */
  changed(): void {
    this.push()
  }

  log(m: string): void {
    this.s.log.unshift({ t: this.now(), m })
    // kept for Activity, which the person opens to inspect what happened; the view carries the newest part
    this.s.log = this.s.log.slice(0, 600)
  }

  plan(): Plan {
    try {
      const p = JSON.parse(this.cutText()) as Plan
      const rate = cutRate(p.rate)
      // a plain number (cut.json before times had rates, or one written by hand) is frames at the Cut's rate
      const time = (v: unknown): RationalTime | undefined => timeOf(v, rate ?? STUDIO_FPS)
      const plan: Plan = {
        page: pageAddressOf(p.page) ?? null,
        scenes: Array.isArray(p.scenes)
          ? p.scenes
              .filter(x => x && typeof x.id === 'string')
              .map(x => {
                const sc: PlanScene = { id: x.id }
                if (typeof x.file === 'string' && x.file) sc.file = x.file
                else if (x.render) {
                  // a render block that doesn't hold up (edited by hand) is left out, never half-run
                  try {
                    sc.render = cleanRender(x.render, this.folder)
                  } catch {
                    /* left out */
                  }
                }
                for (const k of ['in', 'out', 'xfadeIn'] as const) {
                  const t = time(x[k])
                  if (t) sc[k] = t
                }
                // speed, freezes, moves, shake and layers; any that doesn't hold up (edited by hand) is left out
                return sceneOps(sc, x as unknown as Record<string, unknown>, { strict: false })
              })
          : [],
        music: p.music ?? null,
        ...(typeof p.musicIn === 'number' && p.musicIn > 0 ? { musicIn: p.musicIn } : {}),
        ...(rate ? { rate } : {})
      }
      return planSound(plan, p as unknown as Record<string, unknown>, { strict: false })
    } catch {
      return { page: null, scenes: [], music: null }
    }
  }

  /** The Cut's frame rate: every render and Cut is made at it. */
  fps(plan: Plan = this.plan()): number {
    return fpsOf(plan)
  }

  /** The plan's version: its content's hash, so a change can say which plan it was made against. */
  planVersion(): string {
    try {
      const text = this.cutText()
      if (this.cutRead?.version) return this.cutRead.version
      const version = createHash('sha1').update(text).digest('hex').slice(0, 10)
      if (this.cutRead) this.cutRead.version = version
      return version
    } catch {
      return 'none'
    }
  }

  /**
   * cut.json as it is on disk, read again only when the file changed (a view reads it several times): its time, size,
   * inode and change time, and always after the watcher saw it written, so a same-size rewrite inside a coarse disk's
   * time tick is still read.
   */
  private cutRead: { key: string; text: string; version?: string } | null = null
  private cutText(): string {
    const file = join(this.data, 'cut.json')
    const st = statSync(file)
    const key = `${st.mtimeMs}:${st.size}:${st.ino}:${st.ctimeMs}`
    if (this.cutRead?.key !== key) this.cutRead = { key, text: readFileSync(file, 'utf8') }
    return this.cutRead.text
  }

  setPlan(plan: Plan): void {
    // a folder removed outside Studio is refused, not written into (an ENOENT here would leak the path, no word of it)
    if (!existsSync(this.data)) throw new Error(FOLDER_GONE)
    writeFileSync(join(this.data, 'cut.json'), JSON.stringify(plan, null, 1))
    this.cutRead = null
    this.planChanged()
  }

  /** The plan changed (here, or an agent edited cut.json): follow its page, render what it lists, reassemble. */
  private planChanged(): void {
    const plan = this.plan()
    const ids = new Set(plan.scenes.map(x => x.id))
    // the Stage leaves a scene the plan dropped (an agent renaming its scenes, say) for the plan's first: left there it
    // reads as a scene written in code, renders against the scene page at every save and shows a page nothing serves.
    // A scene shown before it's added to the plan stays until the production is opened again
    const st = this.s.stage.scene
    if (st && plan.scenes[0] && !ids.has(st) && (!this.planIds || this.listed.has(st))) {
      this.s.stage.scene = plan.scenes[0].id
      if (!this.isClip(plan.scenes[0].id)) this.s.sceneUrl = this.sceneUrl(plan.scenes[0].id)
      this.log(`the Stage moved to ${plan.scenes[0].id}: ${st} isn't in the plan`)
    }
    this.planIds = ids
    for (const id of ids) this.listed.add(id)
    if (plan.page && plan.page !== this.pageOf(this.s.sceneUrl)) {
      const first = this.s.stage.scene ?? plan.scenes[0]?.id ?? null
      this.s.sceneUrl = plan.page
      // a clip plays on its own player page; the scene page stays the plan's
      if (first && !this.isClip(first)) this.s.sceneUrl = this.sceneUrl(first)
      this.s.stage.scene = first
    } else if (!this.s.stage.scene && plan.scenes[0]) {
      this.s.stage.scene = plan.scenes[0].id
      if (!this.isClip(plan.scenes[0].id)) this.s.sceneUrl = this.sceneUrl(plan.scenes[0].id)
    }
    this.rescan()
    for (const p of plan.scenes) this.enqueue(p.id)
    void this.rebuild('working').catch(e => this.log('Working Cut failed: ' + e.message))
    this.push()
  }

  private pageOf(url: string): string {
    try {
      const u = new URL(url)
      u.searchParams.delete('s')
      u.searchParams.delete('scene')
      return u.toString()
    } catch {
      return url
    }
  }

  private musicFile(plan: Plan = this.plan()): string | null {
    const m = plan.music
    if (!m) return null
    const f = isAbsolute(m) ? m : join(this.folder, m)
    return existsSync(f) ? f : null
  }

  /** The video (or still) file a scene that is a file shows, or null for a scene written in code. */
  clipFile(id: string, plan: Plan = this.plan()): string | null {
    const f = plan.scenes.find(x => x.id === id)?.file
    if (!f || !SHOT.test(f)) return null
    const abs = isAbsolute(f) ? f : join(this.folder, f)
    return existsSync(abs) ? abs : null
  }

  private isClip(id: string | null | undefined, plan: Plan = this.plan()): boolean {
    return !!id && !!plan.scenes.find(x => x.id === id)?.file
  }

  /** The command that renders a scene from another tool, if it is one. */
  private renderOf(id: string | null | undefined, plan: Plan = this.plan()): RenderSpec | null {
    const sc = id ? plan.scenes.find(x => x.id === id) : undefined
    return sc && !sc.file && sc.render ? sc.render : null
  }

  /** The file the Stage plays for a scene that is a file: a clip, or the newest file a scene's command wrote. */
  mediaFile(id: string, plan: Plan = this.plan()): string | null {
    const p = plan.scenes.find(x => x.id === id)
    // a scene Studio makes (retimed, moved, layered, a still) plays as it was made: its newest render
    if (p && composes(p)) {
      const r = this.s.scenes[id]?.renders.at(-1)
      return r && existsSync(r.file) ? r.file : null
    }
    if (this.isClip(id, plan)) return this.clipFile(id, plan)
    const spec = this.renderOf(id, plan)
    if (!spec) return null
    const r = this.s.scenes[id]?.renders.at(-1)
    if (!r) return null
    // the command's own file, at the production's full size, else Studio's preview of it
    const raw = this.rawFile(id, r.hash, spec)
    return existsSync(raw) ? raw : existsSync(r.file) ? r.file : null
  }

  /** The placeholders' values for a scene's command (all but {out}): the production's full size and the Cut's rate. */
  private varsFor(sc: PlanScene, plan: Plan): Omit<Vars, 'out'> {
    const range = sc.render && rendersRange(sc.render)
    const fps = this.fps(plan)
    return {
      fps: String(+fps.toFixed(3)),
      w: String(this.s.stage.w),
      h: String(this.s.stage.h),
      scene: sc.id,
      from: range && sc.in ? String(+secondsOf(sc.in).toFixed(6)) : range ? '0' : '',
      to: range && sc.out ? String(+secondsOf(sc.out).toFixed(6)) : ''
    }
  }

  /** How a scene's command stands, as an agent reads it. */
  private renderState(scene: PlanScene, spec: RenderSpec): string {
    const id = scene.id
    const sc = this.s.scenes[id]
    // a plan that can't run says so before the person is asked: allowing the command would not help either
    const unrun = cannotFill(scene, spec)
    if (unrun) return unrun
    const said = this.answer(commandKey(spec))
    const missing = this.missingClips.get(id)
    // a render that is running is what the scene is doing, whatever has happened to its inputs meanwhile
    if (said?.allowed === true && this.job?.id === id) return `rendering (${Math.round(this.job.progress * 100)}%)`
    // an input that isn't there stops the scene rendering at all: saying so is more use than an approval it would not
    // spare, than the last run's failure, or than a last render that would read as the current one
    if (missing) return `waiting for ${missing}, which isn't there`
    // on the Hermes host nobody can allow a command: the scene waits for a computer, not for an answer
    if (this.deps.onHost) return `waiting: its command ${ON_A_COMPUTER}`
    if (!said) return `waiting for ${this.person} to allow the command`
    if (!said.allowed) return `${this.person} didn't allow the command`
    if (sc?.error) return `failed: ${sc.error}`
    if (sc?.renders.some(r => r.hash === sc.hash)) return `rendered (v${sc.version})`
    return this.queue.includes(id) ? 'queued' : 'not rendered yet'
  }

  /** The render commands the plan names, each with the person's answer, for the window. */
  commandAsks(plan: Plan = this.plan()): CommandAsk[] {
    const out = new Map<string, CommandAsk>()
    for (const sc of plan.scenes) {
      const r = this.renderOf(sc.id, plan)
      if (!r) continue
      const key = commandKey(r)
      const a = out.get(key) ?? { key, line: commandLine(r), allowed: this.answer(key)?.allowed ?? null, scenes: [] }
      a.scenes.push(sc.id)
      out.set(key, a)
    }
    return [...out.values()]
  }

  /** The person runs a command line (or doesn't), for this production only; its scenes render, or say why not. */
  answerCommand(key: string, allowed: boolean): boolean {
    const ask = this.commandAsks().find(a => a.key === key)
    if (!ask) return false
    this.trust.set(this.folder, key, { line: ask.line, allowed, at: this.now() })
    this.log(`${allowed ? 'allowed' : "didn't allow"}: ${ask.line}`)
    for (const id of ask.scenes) {
      const sc = this.s.scenes[id]
      if (sc) sc.error = allowed ? null : `${this.person} didn't allow its command`
      if (allowed) this.enqueue(id)
    }
    this.push()
    return true
  }

  /** What the Stage loads for a scene: its player page for a clip, the agent's page for code. */
  stageUrl(id = this.s.stage.scene): string {
    // the file's hash in the address: a regenerated clip reloads the Stage as a save reloads a scene page
    if (id && (this.isClip(id) || this.renderOf(id)) && this.deps.clipPage) return `${this.deps.clipPage(this.s.id, id)}&v=${this.s.scenes[id]?.hash ?? ''}`
    return id ? this.sceneUrl(id) : this.s.sceneUrl
  }

  stageSize(): { w: number; h: number } {
    return { w: this.s.stage.w, h: this.s.stage.h }
  }

  /**
   * What the Stage has selected, as Studio keeps it on disk (read-only): the scene, its version and URL, the frame
   * size and duration. The Stage's playhead is not persisted, so a moment is located with scene-local frames.
   */
  stageState(): {
    read_only: true
    scene: string | null
    version: number
    url: string
    page: string
    fps: number
    size: { w: number; h: number }
    dur: number
    scenes: { id: string; version: number; on_stage?: true }[]
    note: string
  } {
    const plan = this.plan()
    const scene = this.s.stage.scene
    const sc = scene ? this.s.scenes[scene] : undefined
    return {
      read_only: true,
      scene: scene ?? null,
      version: sc?.version ?? 0,
      url: this.stageUrl(),
      page: this.s.sceneUrl,
      fps: this.fps(plan),
      size: this.stageSize(),
      dur: this.s.stage.dur,
      scenes: plan.scenes.map(x => ({ id: x.id, version: this.s.scenes[x.id]?.version ?? 0, ...(x.id === scene ? { on_stage: true as const } : {}) })),
      note: 'Read-only: the Stage\'s selected scene, size and duration as Studio keeps them. The playhead is not kept; look at scene-local frames with studio_frames scene=<id> at_s or frame.'
    }
  }

  /** Pictures of a scene at exact times: from the clip itself, or from the live scene page. */
  private async shots(id: string | null | undefined, times: number[], o: { box?: number[] | null; scale?: number; jpeg?: boolean }): Promise<Buffer[]> {
    const made = id ? this.plan().scenes.find(x => x.id === id) : undefined
    if (this.isClip(id) || this.renderOf(id) || (made && composes(made))) {
      const tools = this.deps.tools()
      const f = this.mediaFile(id!)
      if (!tools || !f) throw new Error(tools ? (this.isClip(id) ? 'the clip file is missing' : 'its command has made no file yet') : 'Studio needs FFmpeg for that')
      return clipFrames(tools, f, times, { ...o, size: this.s.stage })
    }
    return this.deps.renderer.frames(id ? this.sceneUrl(id) : this.s.sceneUrl, times, { ...o, size: this.s.stage })
  }

  /** The plan as an agent reads it: each clip from the shelf named by its slot and version, others by their file. */
  planView(): { page: string | null; rate: number; musicIn: number; scenes: object[]; music: object | null; version: string; musicGain?: Param; musicFadeIn?: number; musicFadeOut?: number; audio?: object[] } {
    const plan = this.plan()
    const s4 = (t: RationalTime | undefined) => (t ? Math.round(secondsOf(t) * 1e4) / 1e4 : undefined)
    const shelfOf = (f: string | null | undefined) => {
      if (!f) return null
      const abs = resolve(isAbsolute(f) ? f : join(this.folder, f))
      return this.s.shelf.find(e => resolve(e.file) === abs) ?? null
    }
    const named = (f: string) => {
      const e = shelfOf(f)
      return e ? { asset: e.slot, version: e.version, approved: e.approved, title: e.title } : { file: f }
    }
    return {
      page: plan.page ?? null,
      rate: this.fps(plan),
      musicIn: plan.musicIn ?? 0,
      // each time as it was given (a clip's own frames, or seconds), and in seconds
      scenes: plan.scenes.map(x => ({
        id: x.id,
        ...(x.file ? named(x.file) : {}),
        ...(x.render ? { render: x.render, render_state: this.renderState(x, x.render) } : {}),
        in: x.in,
        out: x.out,
        xfadeIn: x.xfadeIn,
        in_s: s4(x.in),
        out_s: s4(x.out),
        xfade_s: s4(x.xfadeIn),
        // what Studio does to it, in order, as given; a layer's picture named as the shelf names it
        ...(x.ops ? { ops: x.ops.map(op => (op.op === 'layer' ? (({ file, ...l }) => ({ ...l, ...named(file) }))(op) : op)) } : {}),
        ...(composes(x) ? { made_by_studio: true } : {})
      })),
      music: plan.music ? named(plan.music) : null,
      version: this.planVersion(),
      ...(plan.musicGain ? { musicGain: plan.musicGain } : {}),
      ...(plan.musicFadeIn ? { musicFadeIn: plan.musicFadeIn } : {}),
      ...(plan.musicFadeOut ? { musicFadeOut: plan.musicFadeOut } : {}),
      ...(plan.audio ? { audio: plan.audio.map(({ file, ...c }) => ({ ...c, ...named(file) })) } : {})
    }
  }

  // ---- sources

  private stampOf(abs: string): string {
    try {
      const st = statSync(abs)
      return `${st.size}:${st.mtimeMs}`
    } catch {
      return ''
    }
  }

  /** Reads the length of every source not known yet (one FFprobe at a time), then shows them. */
  probeSources(): Promise<void> {
    // asked while a pass runs (a clip just published to the Shelf): that pass read the list before it, so one more
    if (this.probing) return ((this.probeAgain = true), this.probing)
    this.probing = (async () => {
      // cleared first, so a pass that can't run (no FFmpeg) doesn't ask for another one forever
      this.probeAgain = false
      const tools = this.deps.tools()
      if (!tools) return
      let found = false
      for (let again = true; again; ) {
        this.probeAgain = false
        for (const src of this.sources()) {
          const abs = absOf(this.folder, src.file)
          const stamp = this.stampOf(abs)
          if (!stamp || this.lengths.get(abs)?.stamp === stamp) continue
          try {
            const len = await probeSeconds(tools, abs)
            this.lengths.set(abs, { stamp, s: len, rate: VIDEO_FILE.test(abs) ? await probeRate(tools, abs).catch(() => null) : null })
            found = true
          } catch {
            this.lengths.set(abs, { stamp, s: 0 })
          }
        }
        again = this.probeAgain
      }
      if (found) this.push()
    })().finally(() => {
      this.probing = null
      // asked after the pass's last look at the list: one more
      if (this.probeAgain && !this.closed) void this.probeSources()
    })
    return this.probing
  }

  /**
   * Reads the rate of every render that records none (made before renders recorded theirs, at whatever rate the plan
   * had then) from its file, once, so a Cut never takes it at a rate it wasn't made at; then makes the Cuts again.
   */
  probeRenders(): Promise<void> {
    if (this.probingRenders) return this.probingRenders
    this.probingRenders = (async () => {
      const tools = this.deps.tools()
      if (!tools) return
      let found = false
      for (const sc of Object.values(this.s.scenes))
        for (const r of sc.renders) {
          if (r.fps !== undefined || this.rateUnknown.has(r.file)) continue
          const rate = await probeRate(tools, r.file).catch(() => null)
          // Studio renders only at its own rates: the nearest one, so a rounded rate reads as the rate it was made at
          const near = rate ? STUDIO_RATES.find(x => Math.abs(x - rate) < 0.01) : undefined
          if (near === undefined) {
            this.rateUnknown.add(r.file)
            continue
          }
          // the record may have been replaced while FFprobe read the file
          const now = this.s.scenes[sc.id]?.renders
          const i = now?.findIndex(x => x.file === r.file && x.fps === undefined) ?? -1
          if (!now || i < 0) continue
          now[i] = { ...now[i], fps: near }
          found = true
        }
      if (!found || this.closed) return
      this.save()
      void this.rebuild('working').catch(e => this.log('Working Cut failed: ' + (e as Error).message))
      void this.rebuild('approved').catch(e => this.log('Approved Cut failed: ' + (e as Error).message))
    })().finally(() => (this.probingRenders = null))
    return this.probingRenders
  }

  /**
   * Makes the filmstrip of every render that has none, one at a time beside the renders (renders from before
   * filmstrips existed, and each new one): the shot strips draw their stills from it.
   */
  /** A file's length as read, while the file is still the one read (null while unread or replaced since). */
  private secondsOf(abs: string): number | null {
    const l = this.lengths.get(abs)
    return l && l.s > 0 && l.stamp === this.stampOf(abs) ? l.s : null
  }

  stripRenders(): Promise<void> {
    if (this.stripping) {
      this.stripAgain = true
      return this.stripping
    }
    this.stripping = (async () => {
      this.stripAgain = false
      const tools = this.deps.tools()
      if (!tools) return
      // a file is tried once a pass: renders that share a file share its filmstrip
      const tried = new Set<string>()
      for (;;) {
        this.stripAgain = false
        const next = Object.values(this.s.scenes)
          .flatMap(sc => sc.renders.map(r => ({ id: sc.id, r })))
          .find(({ r }) => !r.strip && !tried.has(r.file) && !this.stripFailed.has(r.file) && existsSync(r.file))
        if (!next || this.closed) return
        const { id, r } = next
        tried.add(r.file)
        const out = stripOf(r.file)
        try {
          const strip = await filmstrip(tools, r.file, out, r.frames, r.fps ?? STUDIO_FPS)
          if (this.closed) return
          // the render may have been pruned or replaced while FFmpeg made it
          let used = false
          for (const sc of Object.values(this.s.scenes))
            sc.renders = sc.renders.map(x => (x.file === r.file ? ((used = true), { ...x, strip }) : x))
          if (!used) rmSync(out, { force: true })
          else this.push()
        } catch (e) {
          this.stripFailed.add(r.file)
          this.log(`no filmstrip for ${id} v${r.version}: ${(e as Error).message.slice(0, 160)}`)
        }
      }
    })().finally(() => {
      this.stripping = null
      if (this.stripAgain && !this.closed) void this.stripRenders()
    })
    return this.stripping
  }

  /** A video's own frame rate, once FFprobe has read it (probeSources reads every source, the shelf's clips too). */
  private rateOf(abs: string): number | null {
    return this.probed(abs)?.rate ?? null
  }

  /** What FFprobe read of a file still as it is (its length, a video's rate), or null. */
  private probed(abs: string): { s: number; rate?: number | null } | null {
    // read under the spelling the sources list took (the plan's, where case doesn't matter and it spells it otherwise)
    const key = this.lengths.has(abs) ? abs : ([...this.lengths.keys()].find(k => samePath(k, abs, this.folds)) ?? abs)
    const l = this.lengths.get(key)
    return l && l.stamp === this.stampOf(key) ? l : null
  }

  /** The shelf as Studio and the agents see it: each clip with its own frame rate, once known; each slot's role resolved. */
  shelfView(): ShelfItem[] {
    const plan = this.plan()
    const board = this.board()
    return this.s.shelf.map(e => {
      const fps = VIDEO_FILE.test(e.file) ? this.rateOf(absOf(this.folder, e.file)) : null
      const role = this.roleOfSlot(e.slot, plan, board)
      return { ...e, ...(fps ? { fps } : {}), ...(role ? { role } : {}) }
    })
  }

  /** The role of a shelf slot: its explicit role, else how the plan uses it, else a beat ref or its kind. */
  private roleOfSlot(slot: string, plan: Plan = this.plan(), board: Beat[] = this.board()): EditorialRole | undefined {
    const all = this.s.shelf.filter(e => e.slot === slot)
    if (!all.length) return undefined
    const explicit = [...all].sort((a, b) => b.version - a.version).find(e => e.role)?.role
    if (explicit) return explicit
    const used = (f: string | null | undefined) => {
      if (!f) return false
      const abs = resolve(isAbsolute(f) ? f : join(this.folder, f))
      const e = this.s.shelf.find(x => samePath(resolve(x.file), abs, this.folds))
      return e?.slot === slot
    }
    for (const sc of plan.scenes) {
      if (used(sc.file)) return 'source'
      for (const op of sc.ops ?? []) {
        const file = op.op === 'layer' ? op.file : undefined
        if (used(file)) return 'overlay'
      }
    }
    if (used(plan.music)) return 'audio'
    for (const a of plan.audio ?? []) if (used(a.file)) return 'audio'
    if (board.some(b => b.refs?.includes(slot))) return 'reference'
    const e = [...all].sort((a, b) => b.version - a.version)[0]
    if (NEED_FILE.audio.includes(e.kind)) return 'audio'
    if (NEED_FILE.image.includes(e.kind)) return 'reference'
    return undefined
  }

  /** An explicit editorial role, checked. */
  private cleanRole(raw: unknown): EditorialRole {
    if (typeof raw !== 'string' || !(EDITORIAL_ROLES as readonly string[]).includes(raw)) {
      throw new Error(`role is one of ${EDITORIAL_ROLES.join(', ')} (reference, source, overlay, audio, review or master)`)
    }
    return raw as EditorialRole
  }

  private cleanSourceCut(raw: unknown): string {
    if (typeof raw !== 'string' || !raw.trim() || raw.length > 64) throw new Error('source_cut is the Working Cut key a master was exported from, at most 64 characters')
    return raw.trim()
  }

  /** Gives a slot its editorial role (and a master version the Cut key it was exported from). */
  classify(slot: string, role: unknown, o: { sourceCut?: unknown; version?: unknown } = {}): { slot: string; role: EditorialRole; sourceCut?: string; versions: number[] } {
    const all = this.s.shelf.filter(e => e.slot === slot)
    if (!all.length) throw new Error(`nothing on the shelf called “${slot}”`)
    const r = this.cleanRole(role)
    const cut = o.sourceCut !== undefined && o.sourceCut !== null && o.sourceCut !== '' ? this.cleanSourceCut(o.sourceCut) : undefined
    if (cut !== undefined && r !== 'master') throw new Error('source_cut belongs to a master: classify it as master')
    const v = typeof o.version === 'number' && Number.isFinite(o.version) ? o.version : undefined
    if (v !== undefined && !all.some(e => e.version === v)) throw new Error(`“${slot}” has no version ${v}`)
    for (const e of all) {
      e.role = r
      // a slot that is no longer a master keeps no source Cut
      if (r !== 'master') delete e.sourceCut
    }
    if (cut !== undefined) {
      const target = v !== undefined ? all.find(e => e.version === v)! : (all.find(e => e.approved) ?? [...all].sort((a, b) => b.version - a.version)[0])
      target.sourceCut = cut
    }
    this.push()
    return { slot, role: r, ...(cut !== undefined ? { sourceCut: cut } : {}), versions: all.map(e => e.version).sort((a, b) => a - b) }
  }

  sources(): SourceInfo[] {
    return listSources({
      folder: this.folder,
      plan: this.plan(),
      shelf: this.s.shelf,
      folderFiles: this.media,
      seconds: abs => this.secondsOf(abs),
      lengthUnknown: abs => {
        if (!this.deps.tools()) return true
        const l = this.lengths.get(abs)
        return !!l && l.s === 0 && l.stamp === this.stampOf(abs)
      },
      cutFrames: this.s.cuts.working?.frames ?? 0,
      cutFps: this.s.cuts.working?.frames ? (this.s.cuts.working.fps ?? STUDIO_FPS) : undefined,
      hasTranscript: abs => hasTranscript(this.data, this.folder, abs),
      rate: abs => this.rateOf(abs),
      copies: new Map(Object.entries(readCopies(this.data, this.folds)).map(([c, of]) => [absOf(this.folder, c), absOf(this.folder, of)])),
      foldCase: this.folds
    })
  }

  /**
   * Marks files as copies of another (an upscale, a second export of the same clip): the sources list shows the
   * one kept, with its copies under it. `of` null unmarks a file.
   */
  markCopies(marks: unknown, o: { files: boolean; by: string }): void {
    if (!Array.isArray(marks) || !marks.length || marks.length > 500) throw new Error('copies is a list of { file, of } (at most 500): file is a copy of of; of null unmarks it')
    if (!existsSync(this.data)) throw new Error(FOLDER_GONE)
    const fold = this.folds
    const copies = readCopies(this.data, fold)
    /** The key a path is kept under, however its case is spelled. */
    const keyOf = (p: string) => Object.keys(copies).find(k => samePath(k, p, fold))
    const name = (v: unknown, what: string) => {
      if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} names a source as sources lists it`)
      return planPath(this.folder, this.sourceFile(v, o.files))
    }
    for (const [n, raw] of marks.entries()) {
      const m = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
      const file = name(m.file, `copy ${n + 1}: file`)
      if (m.of === null) {
        const k = keyOf(file)
        if (k !== undefined) delete copies[k]
        continue
      }
      let of = name(m.of, `copy ${n + 1}: of`)
      // a copy of a copy is a copy of the file kept
      for (let i = 0; i < 20; i++) {
        const k = keyOf(of)
        if (k === undefined) break
        of = copies[k]
      }
      if (samePath(of, file, fold)) throw new Error(`copy ${n + 1}: ${file} can't be a copy of itself`)
      const old = keyOf(file)
      if (old !== undefined) delete copies[old]
      copies[file] = of
      // what pointed at this file as the one kept now points at the one it copies
      for (const [k, v] of Object.entries(copies)) if (samePath(v, file, fold)) copies[k] = of
    }
    writeCopies(this.data, copies)
    this.log(`${o.by} marked ${marks.length} source${marks.length === 1 ? '' : 's'} as copies`)
    this.push()
  }

  /**
   * The source an agent or the window names: a shelf slot or title, a path as the sources list writes it, or
   * (with `files`, an agent on this computer) any video or audio file it can name.
   */
  sourceFile(name: string, files: boolean): string {
    const want = name.trim()
    const shelf = this.pickAsset(want)
    if (shelf && (VIDEO_FILE.test(shelf.file) || SOURCE_AUDIO.test(shelf.file))) return resolve(shelf.file)
    const listed = this.sources().find(x => x.file === want || x.name === want)
    if (listed) return absOf(this.folder, listed.file)
    if (files) {
      const abs = absOf(this.folder, want)
      if (existsSync(abs) && (VIDEO_FILE.test(abs) || SOURCE_AUDIO.test(abs))) return abs
    }
    throw new Error(`no source called "${want}"; sources lists them`)
  }

  // ---- the song's beats and hits, and where the Cut's cuts fall against them

  private beatCache = new Map<string, Promise<Beats>>()

  /**
   * A song's beats from `from` seconds on, at most BEAT_SPAN_S of it, found once per file version and kept in the
   * beats folder of `.conduit-studio`; times are seconds into the file. The span keeps a long clip from holding the
   * main process.
   */
  async beatsIn(file: string, from = 0): Promise<Beats> {
    const st = statSync(file)
    const key = createHash('sha1').update(`${resolve(file)}|${st.size}|${st.mtimeMs}|${from}|${BEAT_SPAN_S}`).digest('hex').slice(0, 16)
    let found = this.beatCache.get(key)
    if (!found) {
      found = (async () => {
        const kept = join(this.data, 'beats', key + '.json')
        try {
          return JSON.parse(readFileSync(kept, 'utf8')) as Beats
        } catch {
          // not found yet
        }
        const tools = this.deps.tools()
        if (!tools) throw new Error('finding beats needs FFmpeg')
        const found = findBeats(await decodeMono(tools, file, BEAT_SR, { from, seconds: BEAT_SPAN_S }))
        const at = (ts: number[]) => ts.map(t => +(t + from).toFixed(4))
        const b: Beats = { ...found, beats: at(found.beats), hits: at(found.hits) }
        mkdirSync(join(this.data, 'beats'), { recursive: true })
        writeFileSync(kept, JSON.stringify(b))
        return b
      })()
      found.catch(() => this.beatCache.delete(key))
      this.beatCache.set(key, found)
    }
    return found
  }

  /**
   * Beats and hits of the Cut's music (or of a source an agent names, in its own seconds), and for the Cut each
   * cut between scenes with the beat nearest it, so a cut can be put on the beat by moving a scene's out.
   */
  async rhythmView(a: { source?: unknown; from_s?: unknown; to_s?: unknown }, o: { files: boolean }): Promise<Record<string, unknown>> {
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined)
    const plan = this.plan()
    const named = typeof a.source === 'string' && a.source.trim() ? a.source.trim() : null
    const file = named ? this.sourceFile(named, o.files) : this.musicFile(plan)
    if (!file) throw new Error('the Cut has no music; name a source to find the beats of a song or clip')
    const round = (x: number) => +x.toFixed(3)
    const pulseOf = (b: Beats) => (b.steadiness < 0.2 ? 'no steady pulse: cut on its hits rather than its beats' : undefined)
    if (named) {
      const from = Math.max(0, num(a.from_s) ?? 0)
      const asked = num(a.to_s) ?? Infinity
      const to = Math.min(asked, from + BEAT_SPAN_S)
      const b = await this.beatsIn(file, from)
      const inside = (t: number) => t >= from && t <= to
      const empty = b.bpm === 0 && b.beats.length === 0 && b.hits.length === 0
      const notes = empty
        ? [`nothing to read from ${from} s: the file may end before that`]
        : [pulseOf(b), asked > to ? `only ${BEAT_SPAN_S / 60} minutes at a time: ask again with from_s ${to}` : undefined].filter(Boolean)
      return { source: named, bpm: b.bpm, ...(b.alsoBpm ? { also_bpm: b.alsoBpm } : {}), steadiness: b.steadiness, ...(notes.length ? { note: notes.join('; ') } : {}), beats_s: b.beats.filter(inside), hits_s: b.hits.filter(inside) }
    }
    const b = await this.beatsIn(file)
    const fps = this.fps()
    const cut = this.s.cuts.working
    const len = cut?.frames ? cut.frames / (cut.fps ?? fps) : Infinity
    const offset = plan.musicIn ?? 0
    const from = Math.max(0, num(a.from_s) ?? 0)
    const to = Math.min(len, num(a.to_s) ?? len)
    const inCut = (song: number[]) => song.map(t => round(t - offset)).filter(t => t >= from && t <= to)
    const read = BEAT_SPAN_S - offset
    const pulse = [pulseOf(b), to > read ? `beats are found in the song's first ${BEAT_SPAN_S / 60} minutes, so none after ${round(read)} s of the Cut` : undefined].filter(Boolean).join('; ') || undefined
    const beats = inCut(b.beats)
    const cuts =
      cut?.items && cut.starts
        ? cut.items.slice(1).flatMap((it, k) => {
            const at = cut.starts![k + 1] / (cut.fps ?? fps)
            if (at < from || at > to) return []
            const beat = nearest(beats, at)
            const off = beat === undefined ? undefined : round(beat - at)
            return [{ before: cut.items[k].id, after: it.id, at_s: round(at), ...(beat !== undefined ? { beat_s: beat, off_s: off, off_frames: Math.round(off! * fps) } : {}) }]
          })
        : []
    return {
      music: plan.music,
      musicIn: offset,
      bpm: b.bpm,
      ...(b.alsoBpm ? { also_bpm: b.alsoBpm } : {}),
      steadiness: b.steadiness,
      ...(pulse ? { note: pulse } : {}),
      rate: fps,
      beats_s: beats,
      hits_s: inCut(b.hits),
      cuts
    }
  }

  /**
   * The music's beats and hits as frames of one Cut (the Working Cut, the Approved Cut or a pass), counted at the
   * rate it was assembled at and from the song and cut-in point it was assembled with, for the window's music lane;
   * none while it has no music or there is no FFmpeg.
   */
  async rhythmFrames(cutId?: string): Promise<{ music: string | null; beats: number[]; hits: number[] }> {
    const plan = this.plan()
    const c = this.cutById(cutId ?? 'working')
    // a Cut assembled before it recorded its music was assembled with the plan's
    const music = c?.music ?? plan.music ?? null
    const musicIn = c?.musicIn ?? plan.musicIn ?? 0
    const file = music ? this.musicFile({ ...plan, music }) : null
    if (!file) return { music, beats: [], hits: [] }
    try {
      const b = await this.beatsIn(file)
      const fps = c?.fps ?? (c?.key ? STUDIO_FPS : this.fps())
      const at = (song: number[]) => song.map(t => Math.round((t - musicIn) * fps)).filter(f => f >= 0)
      return { music, beats: at(b.beats), hits: at(b.hits) }
    } catch {
      return { music, beats: [], hits: [] }
    }
  }

  // ---- the Board: beats, the shelf pictures they lean on, the scenes that make them

  board(): Beat[] {
    try {
      const j = JSON.parse(readFileSync(join(this.data, 'board.json'), 'utf8')) as { beats?: unknown }
      const { beats, problem } = cleanBeats(j.beats, null)
      // said once in the log, not at every read
      if (problem && problem !== this.boardProblem) this.log(`board.json: part of it was left out (${problem})`)
      this.boardProblem = problem ?? null
      return beats
    } catch {
      return []
    }
  }

  /** The Board as an agent reads it: each beat with how far its scene got. */
  /** The film in a sentence or two, as an agent put it on the Board: what happens, its look, its length. */
  idea(): string {
    try {
      const j = JSON.parse(readFileSync(join(this.data, 'board.json'), 'utf8')) as { idea?: unknown }
      return typeof j.idea === 'string' ? j.idea.trim().slice(0, MAX_IDEA) : ''
    } catch {
      return ''
    }
  }

  boardView(): { idea?: string; beats: object[] } {
    const plan = this.plan()
    const idea = this.idea()
    return {
      ...(idea ? { idea } : {}),
      beats: this.board().map(b => {
        const sc = b.scene ? this.s.scenes[b.scene] : undefined
        const inPlan = !!b.scene && plan.scenes.some(x => x.id === b.scene)
        const made = sc ? { version: sc.version, rendered: sc.renders.some(r => r.hash === sc.hash), approved: !!sc.approved && sc.approved === sc.hash } : null
        return { ...b, ...(b.scene ? { in_cut: inPlan, scene_state: made ?? 'not made yet' } : {}) }
      })
    }
  }

  /**
   * An agent lays out the Board (the whole list, in order), or says the idea, or both; what it leaves out stays.
   * Refs name shelf slots; a beat's scene names a plan scene.
   */
  setBoardFrom(beats: unknown, by: string, idea?: unknown): { idea?: string; beats: object[] } {
    if (idea !== undefined && idea !== null && typeof idea !== 'string') throw new Error('idea is the film in a sentence or two, as text')
    const said = typeof idea === 'string' ? idea.trim() : idea === null ? '' : this.idea()
    if (said.length > MAX_IDEA) throw new Error(`idea is at most ${MAX_IDEA} characters`)
    const { beats: next, problem } = beats === undefined ? { beats: this.board(), problem: null } : cleanBeats(beats, by)
    if (problem) throw new Error(problem)
    const slots = new Set(this.s.shelf.map(x => x.slot))
    const unknown = [...new Set(next.flatMap(b => b.refs ?? []).filter(r => !slots.has(r)))]
    if (unknown.length) throw new Error(`no shelf slot named ${unknown.map(x => `“${x}”`).join(', ')}: publish it first, or leave it out of refs`)
    if (!existsSync(this.data)) throw new Error(FOLDER_GONE)
    mkdirSync(this.data, { recursive: true })
    writeFileSync(join(this.data, 'board.json'), JSON.stringify({ ...(said ? { idea: said } : {}), beats: next }, null, 1))
    this.log(beats === undefined ? `${by} said the idea on the Board` : `${by} laid out the Board (${next.length} beat${next.length === 1 ? '' : 's'})`)
    this.push()
    return this.boardView()
  }

  // ---- the Plan's pages: the film written down, so any agent that joins knows what's going on

  /**
   * Where the film stands, in plain lines, from what Studio holds: the top of Start here, and what every agent is
   * handed when it joins. Nothing in it depends on the clock, so it only changes when the production does.
   */
  facts(): string[] {
    const out: string[] = []
    const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
    // rounded whole first, so 59.6 s reads 1:00, never 0:60
    const mmss = (sec: number) => ((all: number) => `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`)(Math.round(sec))
    const plan = this.plan()
    const c = this.s.cuts.working
    const items = c?.items ?? []
    const fps = c?.fps ?? STUDIO_FPS
    if (items.length) {
      const approved = items.filter(x => this.s.scenes[x.id]?.approved === x.hash).length
      const len = c?.frames ? `, ${mmss(c.frames / fps)} long at ${fps} fps` : ''
      out.push(`The Working Cut${c?.version ? ` is version ${c.version}: it` : ''} has ${plural(items.length, 'shot')}${len}; ${approved} approved by ${this.person}, ${items.length - approved} not yet.`)
    } else if (plan.scenes.length) out.push(`The plan lists ${plural(plan.scenes.length, 'scene')}; none is in the Working Cut yet.`)
    // with approved work waiting, the lag lines say there's no Cut yet instead
    else if (!this.s.shelf.some(e => e.approved && !e.declined)) out.push('Nothing is made yet: the plan has no scenes.')
    const ap = this.s.cuts.approved
    if (ap?.items.length) out.push(`${cap(this.person)} approved a Cut of ${plural(ap.items.length, 'shot')} on ${new Date(ap.at).toISOString().slice(0, 10)}.`)
    const musicItem = (() => {
      if (!plan.music) return undefined
      const abs = resolve(isAbsolute(plan.music) ? plan.music : join(this.folder, plan.music))
      return this.s.shelf.find(e => samePath(resolve(e.file), abs, this.folds))
    })()
    out.push(plan.music ? `Music: ${musicItem ? `“${musicItem.slot}” v${musicItem.version}` : basename(plan.music)}.` : 'No music yet.')
    const beats = this.board()
    if (beats.length) {
      const planned = beats.filter(b => !b.scene || !plan.scenes.some(x => x.id === b.scene)).length
      out.push(`The shot list has ${plural(beats.length, 'shot')}${planned ? `, ${planned} not made yet` : ''}.`)
    }
    const name = (id: string | null) => (id && this.s.agents[id]?.name) || 'nobody yet'
    const open = this.s.notes.filter(n => n.status !== 'done' && !n.by && !n.suggest)
    if (open.length) {
      const by = new Map<string, number>()
      for (const n of open) by.set(name(n.to), (by.get(name(n.to)) ?? 0) + 1)
      out.push(`Open notes from ${this.person}: ${[...by].map(([who, n]) => `${n} for ${who}`).join(', ')}.`)
    }
    const suggested = this.s.notes.filter(n => n.suggest && (n.suggest.state === 'open' || n.suggest.state === 'trying')).length
    if (suggested) out.push(`${plural(suggested, 'suggestion')} waiting for ${this.person} to try, keep or dismiss.`)
    const needs = this.needs().filter(n => !n.filled && !n.dropped)
    if (needs.length) out.push(`Waiting for ${this.person} to make: ${needs.slice(0, 8).map(n => n.slot).join(', ')}${needs.length > 8 ? ` and ${needs.length - 8} more` : ''}.`)
    const slots = new Map<string, ShelfItem[]>()
    for (const e of this.s.shelf) slots.set(e.slot, [...(slots.get(e.slot) ?? []), e])
    const pendingSlots = [...slots.values()].filter(all => {
      const e = slotVersion(all)
      return e && !e.approved && !e.declined
    })
    // technical inputs (sources, overlays, sounds) are dependencies of the assembly, not review requests: count them apart
    const reviewPending = pendingSlots.filter(all => !isTechnicalRole(this.roleOfSlot(all[0].slot, plan, beats)))
    const technicalPending = pendingSlots.length - reviewPending.length
    if (reviewPending.length) out.push(`${plural(reviewPending.length, 'shelf asset')} waiting for ${this.person}’s review.`)
    if (technicalPending) out.push(`${plural(technicalPending, 'technical input')} not approved yet (sources, overlays and sounds); they can be planned without a review.`)
    out.push(...this.outOfStep(beats))
    const agents = Object.values(this.s.agents).map(a => a.name)
    if (agents.length) out.push(`Agents on this film: ${[...new Set(agents)].join(', ')}.`)
    const others = this.pages.names().filter(n => n.toLowerCase() !== START_HERE.toLowerCase())
    if (others.length) out.push(`Other pages in the Plan: ${others.join(', ')}.`)
    return out
  }

  /**
   * Where the Cut lags behind what was approved (Eric, 2026-12-16: nothing told the agent to keep the Stage and the Cut
   * up to date): a shot or sound that plays an older version of a slot than one approved, and approved footage, sound
   * or a still given for a shot that nothing in the plan plays; or no Cut at all while something is approved. Each a
   * plain line; none when the Cut is in step. A still nobody asked for on a shot, or one a beat leans on, is a
   * reference, not a shot, so it's never counted as unplayed (but it does count as approved work with no Cut).
   */
  outOfStep(beats: Beat[] = this.board()): string[] {
    const plan = this.plan()
    const shelfOf = (f: string | null | undefined) => {
      if (!f) return undefined
      const abs = resolve(isAbsolute(f) ? f : join(this.folder, f))
      return this.s.shelf.find(e => samePath(resolve(e.file), abs, this.folds))
    }
    const uses: { what: string; e: ShelfItem }[] = []
    for (const sc of plan.scenes) {
      const e = shelfOf(sc.file)
      if (e) uses.push({ what: `Shot ${sc.id}`, e })
      // a clip layered over the shot plays too
      for (const op of sc.ops ?? []) {
        const l = op.op === 'layer' ? shelfOf(op.file) : undefined
        if (l) uses.push({ what: `The layer on shot ${sc.id}`, e: l })
      }
    }
    const music = shelfOf(plan.music)
    if (music) uses.push({ what: 'The music', e: music })
    for (const a of plan.audio ?? []) {
      const e = shelfOf(a.file)
      if (e) uses.push({ what: `The sound ${a.id ?? basename(a.file)}`, e })
    }
    const out: string[] = []
    const newest = (slot: string) =>
      this.s.shelf.filter(e => e.slot === slot && e.approved && !e.declined).sort((a, b) => b.version - a.version)[0]
    for (const u of uses) {
      const n = newest(u.e.slot)
      if (n && n.version > u.e.version) out.push(`${u.what} plays version ${u.e.version} of “${u.e.slot}”; ${this.person} approved version ${n.version}.`)
    }
    const used = new Set(uses.map(u => u.e.slot))
    const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`
    const named = (slots: string[]) => `${slots.slice(0, 8).map(x => `“${x}”`).join(', ')}${slots.length > 8 ? ` and ${slots.length - 8} more` : ''}`
    const approvedSlots = [...new Set(this.s.shelf.filter(e => e.approved && !e.declined).map(e => e.slot))]
    const idle: string[] = []
    const masters: ShelfItem[] = []
    const unknown: string[] = []
    for (const slot of approvedSlots) {
      if (used.has(slot)) continue
      const e = newest(slot)!
      const role = this.roleOfSlot(slot, plan, beats)
      // a reference or a review export is never footage to insert (and never idle in the Cut)
      if (role === 'reference' || role === 'review') continue
      if (role === 'master') {
        // a master is compared with the Cut it came from, never appended; its source Cut is tracked apart from approval
        const key = this.s.cuts.working?.key
        if (e.sourceCut && key && e.sourceCut === key) continue
        masters.push(e)
        continue
      }
      if ((MATERIAL_ROLES as readonly string[]).includes(role ?? '')) idle.push(slot)
      // intent is missing: ask to classify the slot, never treat it as footage to insert
      else unknown.push(slot)
    }
    // nothing in the plan at all: offer the two ways to start, and never a timeline built from every approved file
    if (!plan.scenes.length) {
      const sources = idle.filter(slot => this.roleOfSlot(slot, plan, beats) === 'source')
      if (sources.length) {
        out.push(
          `There's no Cut yet: the plan has no shots, though ${this.person} approved source ${named(sources)}${beats.length ? ` and the shot list has ${plural(beats.length, 'shot')}` : ''}. Offer ${this.person} “Build editable draft” from chosen beats and source ranges, or “Shelf comparison only”; don't add every approved file to a timeline.`
        )
        for (const s of sources) idle.splice(idle.indexOf(s), 1)
      }
    }
    if (idle.length) out.push(`Approved and not in the Cut: ${named(idle)}.`)
    for (const e of masters) {
      const key = this.s.cuts.working?.key
      const where = e.sourceCut ? (key && key !== e.sourceCut ? ` (exported from Cut ${e.sourceCut}; the Working Cut is ${key} now)` : ` (exported from Cut ${e.sourceCut})`) : ''
      out.push(`Approved master “${e.slot}” v${e.version}${where} is a finished cut, not footage to insert. Compare it with the Working Cut, or reconstruct the Cut from its inputs; don't append the master.`)
    }
    if (unknown.length) out.push(`Approved, not classified: ${named(unknown)}. Ask ${this.person} to classify each slot (reference, source, overlay, audio, review or master) before anything is put in the Cut.`)
    return out
  }

  /** At the first review with footage and no Cut: the two ways to start, never a timeline made of every approved file. */
  noCutOffer(): { choices: string[]; note: string } | undefined {
    const plan = this.plan()
    if (plan.scenes.length) return undefined
    const board = this.board()
    const footage =
      this.media.some(f => VIDEO_FILE.test(f)) ||
      this.s.shelf.some(e => VIDEO_FILE.test(e.file) && ['source', 'overlay', undefined].includes(this.roleOfSlot(e.slot, plan, board)))
    if (!footage) return undefined
    return {
      choices: ['Build editable draft', 'Shelf comparison only'],
      note: `There's footage and no Cut yet. Ask ${this.person} to choose “Build editable draft” from chosen beats and their source ranges, or “Shelf comparison only”. Never derive a timeline by adding every approved file; once they authorize a draft, work by scene edits and Stage review, and offer suggest for changes that are their call.`
    }
  }

  /** Start here's part Studio keeps, brought up to date when it changed (written only when there's a Start here). */
  syncFacts(): void {
    try {
      this.pages.refreshFacts(this.facts())
    } catch (e) {
      this.log(`Couldn't bring Start here up to date: ${(e as Error).message}`)
    }
  }

  /** A page changed in the Plan folder: kept as a version, and the window shows it. */
  pagesChanged(): void {
    try {
      const kept = this.pages.notice()
      for (const name of kept) this.log(`${name} was changed in the Plan folder`)
    } catch {
      // a folder being moved or synced: the next change tries again
    }
    this.push()
  }

  /** The Plan as an agent reads it: one page whole (an earlier version by its number, 1 the newest), or the list of pages. */
  pageFor(name?: string, version?: number): object {
    // the person's versions say 'you' in the window; to an agent, 'you' would read as itself
    const who = (by: string | undefined) => (by === 'you' ? this.person : by)
    if (!name) {
      const start = this.pages.find(START_HERE)
      return {
        pages: this.pages.names().map(n => ({ name: n, edited: new Date(this.pages.edited(n)).toISOString(), by: who(this.pages.versions(n)[0]?.by), chars: (this.pages.read(n) ?? '').length })),
        where_it_stands: this.facts(),
        ...(start ? {} : { no_start_here: `There's no ${START_HERE} page yet. Write one when you know the film: what it is, where it stands, what's next, and the rules a newcomer must keep.` }),
        folder: this.pages.folder
      }
    }
    const found = this.pages.find(name)
    if (!found) throw new Error(`no page called “${name}”; the Plan has ${this.pages.names().map(n => `“${n}”`).join(', ') || 'no pages yet'}. Writing text makes it.`)
    const versions = this.pages.versions(found)
    if (version !== undefined) {
      const v = versions[version - 1]
      if (!v) throw new Error(`${found} has ${versions.length} version${versions.length === 1 ? '' : 's'}; 1 is the newest`)
      return { page: found, version, of: versions.length, at: new Date(v.at).toISOString(), by: who(v.by), text: v.text }
    }
    return {
      page: found,
      text: this.pages.read(found) ?? '',
      ...(found.toLowerCase() === START_HERE.toLowerCase() ? { where_it_stands: this.facts() } : {}),
      edited: new Date(this.pages.edited(found)).toISOString(),
      versions: versions.slice(0, 10).map((v, i) => ({ version: i + 1, at: new Date(v.at).toISOString(), by: who(v.by) }))
    }
  }

  /**
   * What studio_join hands every agent: Start here whole (the film, where it stands, what's next, its rules), where it
   * stands as Studio knows it, and the other pages to read when it needs them.
   */
  handover(remote = false): { start_here?: string; where_it_stands: string[]; plan_pages: string[]; no_start_here?: string } {
    const tool = remote ? 'page' : 'studio_page'
    const facts = this.facts()
    const start = this.pages.find(START_HERE)
    const plan_pages = this.pages.names().filter(n => n !== start)
    if (!start) return { where_it_stands: facts, plan_pages, no_start_here: `This film has no ${START_HERE} page yet. Once you know the film, write one with ${tool} (what it is, where it stands, what's next, the rules a newcomer must keep), so the next agent knows it too.` }
    const text = this.pages.read(start) ?? ''
    const cut = text.length > HANDOVER_CHARS
    return { start_here: cut ? `${text.slice(0, HANDOVER_CHARS)}\n\n[…the rest of ${START_HERE}: read it with ${tool}]` : text, where_it_stands: facts, plan_pages }
  }

  /** Someone writes a page: an agent (by its name) or the person ('you', with the text they started from). */
  writePage(by: string, name: string, text: string, o: { append?: boolean; base?: string; agent?: string } = {}): { page: string; created: boolean } {
    const facts = this.facts()
    const r = o.append ? this.pages.append(name, text, by, { facts }) : this.pages.write(name, text, by, { facts, base: o.base })
    // the agent that wrote it starts its count toward the next nudge again (another of the same name doesn't)
    const writer = o.agent ? this.s.agents[o.agent] : undefined
    if (writer) {
      writer.planSaid = 0
      writer.planWrote = true
      this.planDeliveredAt(writer.id, this.planTurn(writer.id))
    }
    this.log(`${by === 'you' ? cap(this.person) : by} ${r.created ? 'started' : o.append ? 'added to' : 'changed'} ${r.name}`)
    this.push()
    return { page: r.name, created: r.created }
  }

  /** The person brings an earlier version of a page back (as a new version, so going back is never lost). */
  restorePage(name: string, at: number): { page: string } {
    const found = this.pages.find(name)
    const v = found ? this.pages.versions(found).find(x => x.at === at) : undefined
    if (!found || !v) throw new Error('That version is no longer kept.')
    return { page: this.writePage('you', found, v.text).page }
  }

  /** An earlier version's text, for the window to show. */
  pageVersion(name: string, at: number): string | null {
    const found = this.pages.find(name)
    return (found && this.pages.versions(found).find(x => x.at === at)?.text) ?? null
  }

  /** A source's transcript, or with `segments` a new one. */
  transcript(name: string, segments: unknown, o: { files: boolean; by: string }): { source: string; segments: Segment[]; by?: string } {
    const abs = this.sourceFile(name, o.files)
    const source = planPath(this.folder, abs)
    if (segments !== undefined) {
      const kept = writeTranscript(this.data, this.folder, abs, segments, o.by, this.now())
      this.log(`${o.by} wrote the transcript of ${basename(abs)}`)
      this.push()
      return { source, segments: kept, by: o.by }
    }
    const t = readTranscript(this.data, this.folder, abs)
    if (!t) throw new Error(hasTranscript(this.data, this.folder, abs) ? `the transcript of ${basename(abs)} isn’t readable; write it again` : `${basename(abs)} has no transcript yet`)
    return { source, segments: t.segments, by: t.by }
  }

  /** The window may play a source the production lists, and nothing else of the person's disk. */
  sourceForWindow(file: string): string | null {
    const src = this.sources().find(x => x.file === file)
    return src ? absOf(this.folder, src.file) : null
  }

  /**
   * An agent's new plan: scenes (shelf clips by slot and version, code scenes by id, and with `files` a clip in
   * this folder) and music. A shelf name is turned into the file of the exact version it picks, so a newer
   * version never replaces it behind the person's back.
   */
  setPlanFrom(a: Record<string, unknown>, o: { files: boolean; by: string }): { linked?: { beat: string; scene: string }[] } {
    const info: { links?: { beat: string; scene: string }[] } = {}
    const before = this.plan()
    const beforeBeats = this.board()
    const plan = this.planFrom(a, o, info)
    if (!existsSync(this.data)) throw new Error(FOLDER_GONE)
    const links = info.links ?? []
    // one transaction: the plan and its beat links are checked whole before either is written; the plan goes first so
    // a write that fails between them can only leave scenes waiting for their beat links, never links to no scene
    const planChanged = JSON.stringify(plan) !== JSON.stringify(before)
    if (planChanged) this.setPlan(plan)
    if (links.length) {
      const linked = links.filter(l => beforeBeats.find(b => b.id === l.beat)?.scene !== l.scene)
      if (linked.length) {
        const idea = this.idea()
        writeFileSync(join(this.data, 'board.json'), JSON.stringify({ ...(idea ? { idea } : {}), beats: this.linkedBeats(beforeBeats, links) }, null, 1))
        this.log(`linked ${linked.length} beat${linked.length === 1 ? '' : 's'} to scene${linked.length === 1 ? '' : 's'}: ${linked.map(l => `${l.beat}→${l.scene}`).join(', ')}`)
      }
    }
    if (!planChanged) this.push()
    this.log(`${o.by} changed the Cut's plan`)
    return links.length ? { linked: links } : {}
  }

  private linkedBeats(beats: Beat[], links: { beat: string; scene: string }[]): Beat[] {
    const last = new Map<string, string>()
    for (const l of links) last.set(l.beat, l.scene)
    return beats.map(b => (last.has(b.id) ? { ...b, scene: last.get(b.id)! } : b))
  }

  /** What a plan change would do, scene by scene and beat by beat, without writing anything (dry_run). */
  dryRunPlan(a: Record<string, unknown>, o: { files: boolean }): Record<string, unknown> {
    const info: { links?: { beat: string; scene: string }[] } = {}
    const before = this.plan()
    const beforeBeats = this.board()
    const after = this.planFrom(a, o, info)
    const afterBeats = info.links?.length ? this.linkedBeats(beforeBeats, info.links) : beforeBeats
    return { dry_run: true, ...this.planDiff(before, after, beforeBeats, afterBeats), ...(info.links?.length ? { links: info.links } : {}) }
  }

  private planDiff(before: Plan, after: Plan, beforeBeats: Beat[], afterBeats: Beat[]): Record<string, unknown> {
    const was = new Map(before.scenes.map(sc => [sc.id, sc]))
    const now = new Map(after.scenes.map(sc => [sc.id, sc]))
    const added = after.scenes.filter(sc => !was.has(sc.id)).map(sc => sc.id)
    const removed = before.scenes.filter(sc => !now.has(sc.id)).map(sc => sc.id)
    const changed = after.scenes.filter(sc => was.has(sc.id) && JSON.stringify(was.get(sc.id)) !== JSON.stringify(sc)).map(sc => sc.id)
    // the maps above keep only the last of a repeated id, so a hand-edited plan that lists a scene twice would diff as
    // unchanged while the real call rewrites it: name the repeated ids instead of hiding them
    const repeated = (p: Plan) => {
      const seen = new Set<string>()
      const dup = new Set<string>()
      for (const sc of p.scenes) {
        if (seen.has(sc.id)) dup.add(sc.id)
        seen.add(sc.id)
      }
      return dup
    }
    const duplicate_ids = [...new Set([...repeated(before), ...repeated(after)])]
    const beats = afterBeats.flatMap(b => {
      const old = beforeBeats.find(x => x.id === b.id)
      const from = old?.scene ?? null
      const to = b.scene ?? null
      return from !== to ? [{ beat: b.id, before: from, after: to }] : []
    })
    const rest = (p: Plan) => JSON.stringify({ ...p, scenes: undefined })
    const reordered = before.scenes.length === after.scenes.length && before.scenes.some((sc, i) => after.scenes[i]?.id !== sc.id) && !added.length && !removed.length
    return {
      scenes: {
        added,
        removed,
        changed,
        ...(reordered ? { reordered: true } : {}),
        ...(duplicate_ids.length ? { duplicate_ids } : {})
      },
      ...(beats.length ? { beats } : {}),
      ...(rest(before) !== rest(after) ? { settings_changed: true } : {})
    }
  }

  /** The plan an agent's change makes, checked whole, without writing it (a suggestion is checked so before it waits). */
  planFrom(a: Record<string, unknown>, o: { files: boolean }, info?: { links?: { beat: string; scene: string }[] }): Plan {
    // a change made against an older plan (another agent, or the person, changed it since) is refused, not merged
    if (a.base_version !== undefined && a.base_version !== null && a.base_version !== this.planVersion()) {
      throw new EditError(`the plan changed since version ${String(a.base_version)} (it is ${this.planVersion()} now); read it again and make the change on that`)
    }
    let plan = this.plan()
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined)
    const relOf = (abs: string) => {
      const rel = relative(this.folder, abs)
      return rel.startsWith('..') || isAbsolute(rel) ? abs : rel.split(sep).join('/')
    }
    const asset = (slot: string, version: unknown, kinds: RegExp, what: string) => {
      const e = this.pickAsset(slot, num(version))
      if (!e) throw new Error(`nothing on the shelf called "${slot}"${num(version) ? ` in version ${num(version)}` : ''}; find lists what is there`)
      if (!kinds.test(e.file)) throw new Error(`"${slot}" is ${e.kind}, not ${what}`)
      return relOf(e.file)
    }
    const local = (f: string, kinds: RegExp, what: string) => {
      if (!o.files) throw new Error('name shelf assets by slot; files on your host are not on this computer: publish them first')
      const abs = isAbsolute(f) ? f : join(this.folder, f)
      if (!existsSync(abs) || !kinds.test(abs)) throw new Error(`${f} is not ${what} in this folder`)
      return relOf(abs)
    }
    /** A picture or a sound a layer or a sound under the Cut names: a shelf slot, or (here) a file. */
    const fileOf: FileOf = (x, what, label) => {
      const kinds = what === 'picture' ? SHOT : SOUND
      const word = what === 'picture' ? 'a video or a still' : 'a sound (or a video with one)'
      if (typeof x.asset === 'string' && x.asset) return asset(x.asset, x.version, kinds, word)
      if (typeof x.file === 'string' && x.file) return local(x.file, kinds, word)
      throw new EditError(`${label}: name the ${what} with ${o.files ? 'file or ' : ''}asset (a shelf slot)`)
    }
    if (a.rate !== undefined) {
      const r = cutRate(a.rate)
      if (!r) throw new Error('rate is the Cut’s frames a second: 23.976, 24, 25, 29.97, 30, 48, 50, 59.94 or 60')
      if (r === STUDIO_FPS) delete plan.rate
      else plan.rate = r
    }
    const fps = this.fps(plan)
    /** One scene from an agent's fields, over `base` (the scene as it is, for an edit). */
    const sceneFrom = (x: Record<string, unknown>, label: string, base?: PlanScene): PlanScene => {
      const id = base?.id ?? (typeof x.id === 'string' ? x.id.trim() : '')
      if (!/^[\w-]{1,64}$/.test(id)) throw new Error(`${label}: id is 1 to 64 letters, digits, - or _`)
      const sc: PlanScene = { ...base, id }
      if ((typeof x.asset === 'string' && x.asset) || (typeof x.file === 'string' && x.file)) {
        sc.file = typeof x.asset === 'string' && x.asset ? asset(x.asset, x.version, SHOT, 'a clip or a still') : local(x.file as string, SHOT, 'a clip or a still')
      } else if (x.file === null || x.asset === null) delete sc.file
      if (x.render !== undefined) {
        // a command runs on the person's computer: only an agent there names one, and the person allows it first
        if (!o.files) throw new Error(`scene ${id}: a render command runs on ${this.person}'s computer; publish the clip instead`)
        if (x.render === null) delete sc.render
        else sc.render = cleanRender(x.render, this.folder)
      }
      if (sc.file && sc.render) {
        if (x.render !== undefined && x.render !== null && x.file === undefined && x.asset === undefined) delete sc.file
        else if (x.render === undefined) delete sc.render
        else throw new Error(`scene ${id}: a scene is a clip (file or asset) or rendered by a command (render), not both`)
      }
      if (!sc.file && !o.files) throw new Error(`scene ${id}: name its clip with asset (a shelf slot)`)
      for (const [k, ks] of [['in', 'in_s'], ['out', 'out_s'], ['xfadeIn', 'xfade_s']] as const) {
        if (x[k] !== undefined && x[ks] !== undefined) throw new Error(`scene ${id}: give ${k} or ${ks}, not both`)
        const v = x[ks] !== undefined ? x[ks] : x[k]
        if (v === undefined) continue
        if (v === null) {
          delete sc[k]
          continue
        }
        // seconds stay seconds; a plain number is frames at the Cut's rate; { value, rate } is kept as given (a clip's own frames)
        const t = x[ks] !== undefined ? (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? { value: Math.round(v * 1e6) / 1e6, rate: 1 } : undefined) : timeOf(v, fps)
        if (!t) throw new Error(`scene ${id}: ${x[ks] !== undefined ? `${ks} is seconds, 0 or more` : `${k} is frames at the Cut’s ${fps} fps, or { value, rate } (a clip’s own frames, e.g. { "value": 37, "rate": 24 })`}`)
        if (k === 'xfadeIn' && t.value === 0) delete sc.xfadeIn
        else sc[k] = t
      }
      if (sc.in && sc.out && secondsOf(sc.out) <= secondsOf(sc.in)) throw new Error(`scene ${id}: out must come after in`)
      const made = sceneOps(sc, x, { strict: true, fileOf })
      if (made.file && STILL.test(made.file) && !made.out) throw new Error(`scene ${id}: a still shows for as long as its out says (out_s: seconds)`)
      return made
    }
    const fields = (raw: unknown) => (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
    if (a.scenes !== undefined && (a.edit !== undefined || a.remove !== undefined)) throw new Error('send the whole plan in scenes, or change it with edit and remove, not both')
    // a client with an older copy of this tool can send a list it doesn't know as text: say that, not what's wrong inside it
    for (const k of ['scenes', 'edit'] as const) {
      if (typeof a[k] === 'string') throw new EditError(`${k} came as text; send it as a list of scene objects like [{ "id": "c2", "out_s": 4.8 }], not a string of JSON`)
    }
    if (a.scenes !== undefined) {
      if (!Array.isArray(a.scenes) || a.scenes.length > MAX_SCENES) throw new Error(`scenes is a list of at most ${MAX_SCENES} scenes`)
      const seen = new Set<string>()
      plan.scenes = a.scenes.map((raw, i) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EditError(`scene ${i + 1} is ${typeof raw === 'string' ? 'text' : 'not an object'}; each scene is an object like { "id": "c2", "file": "Clips/c2.mp4" }`)
        const sc = sceneFrom(fields(raw), `scene ${i + 1}`)
        if (seen.has(sc.id)) throw new Error(`scene ${sc.id} is in the plan twice`)
        seen.add(sc.id)
        return sc
      })
    }
    if (a.remove !== undefined) {
      const ids = Array.isArray(a.remove) ? a.remove : [a.remove]
      for (const id of ids) {
        if (typeof id !== 'string' || !plan.scenes.some(x => x.id === id)) throw new Error(`there is no scene ${String(id)} to remove; plan lists them`)
        plan.scenes = plan.scenes.filter(x => x.id !== id)
      }
    }
    if (a.edit !== undefined) {
      const edits = Array.isArray(a.edit) ? a.edit : [a.edit]
      if (edits.length > MAX_SCENES) throw new Error(`edit is at most ${MAX_SCENES} scenes`)
      for (const [n, raw] of edits.entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EditError(`edit ${n + 1} is ${typeof raw === 'string' ? 'text' : 'not an object'}; each edit is an object like { "id": "c2", "out_s": 4.8 }`)
        const x = fields(raw)
        const id = typeof x.id === 'string' ? x.id.trim() : ''
        const at = plan.scenes.findIndex(sc => sc.id === id)
        const sc = sceneFrom(x, `edit ${n + 1}`, at >= 0 ? plan.scenes[at] : undefined)
        if (at >= 0 && x.after === undefined) {
          plan.scenes[at] = sc
          continue
        }
        if (at >= 0) plan.scenes.splice(at, 1)
        // after: a scene's id puts it just after that scene, null or "" first; a new scene with none goes at the end
        if (x.after === undefined) plan.scenes.push(sc)
        else if (x.after === null || x.after === '') plan.scenes.unshift(sc)
        else {
          const i = plan.scenes.findIndex(y => y.id === x.after)
          if (i < 0) throw new Error(`edit ${n + 1}: there is no scene ${String(x.after)} to put ${id} after`)
          plan.scenes.splice(i + 1, 0, sc)
        }
      }
      if (plan.scenes.length > MAX_SCENES) throw new Error(`the plan holds at most ${MAX_SCENES} scenes`)
    }
    if (a.music !== undefined) {
      const m = a.music
      if (m === null || m === '') plan.music = null
      else if (typeof m !== 'string') throw new Error('music is a shelf slot, a file, or null')
      else {
        const byShelf = this.s.shelf.some(e => e.slot === m || e.title === m)
        plan.music = byShelf || !o.files ? asset(m, undefined, AUDIO_FILE, 'audio') : local(m, AUDIO_FILE, 'audio')
      }
    }
    if (a.musicIn !== undefined) {
      const n = Number(a.musicIn)
      if (!Number.isFinite(n) || n < 0) throw new Error('musicIn is seconds into the song, 0 or more')
      if (n > 0) plan.musicIn = Math.round(n * 1000) / 1000
      else delete plan.musicIn
    }
    // values changed alone, by scene and operation (or sound) id
    if (a.set !== undefined) plan = applySet(plan, a.set, { fileOf })
    if (a.page !== undefined && o.files) {
      // null clears it; a client whose older schema only took text sends "null" for that
      if (a.page !== null && typeof a.page !== 'string') throw new Error('page is the scene page’s address, or null for none')
      plan.page = pageAddressOf(a.page) ?? null
    }
    // beats linked to scenes they make or change, in the same transaction as the plan
    if (a.link !== undefined) {
      if (!Array.isArray(a.link) || a.link.length > MAX_SCENES) throw new Error(`link is a list of at most ${MAX_SCENES} beats, each { beat, scene, ...like a plan scene }`)
      const board = this.board()
      const links: { beat: string; scene: string }[] = []
      for (const [n, raw] of a.link.entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new EditError(`link ${n + 1} is an object like { "beat": "b3", "scene": "s3", "asset": "Shoreline", "in_s": 2, "out_s": 5 }`)
        const x = fields(raw)
        const beat = typeof x.beat === 'string' ? x.beat.trim() : ''
        if (!beat) throw new Error(`link ${n + 1}: beat is a Board beat's id`)
        if (!board.some(b => b.id === beat)) throw new Error(`link ${n + 1}: there is no beat ${beat} on the Board; read it with studio_board`)
        const sceneId = typeof x.scene === 'string' ? x.scene.trim() : ''
        if (!sceneId) throw new Error(`link ${n + 1}: scene is the scene it makes or links to`)
        if (!/^[\w-]{1,64}$/.test(sceneId)) throw new Error(`link ${n + 1}: scene id is 1 to 64 letters, digits, - or _`)
        const { beat: _b, scene: _s, ...rest } = x
        const at = plan.scenes.findIndex(sc => sc.id === sceneId)
        const sc = sceneFrom({ ...rest, id: sceneId }, `link ${n + 1}`, at >= 0 ? plan.scenes[at] : undefined)
        if (at >= 0) plan.scenes[at] = sc
        else plan.scenes.push(sc)
        links.push({ beat, scene: sceneId })
      }
      if (plan.scenes.length > MAX_SCENES) throw new Error(`the plan holds at most ${MAX_SCENES} scenes`)
      if (info) info.links = links
    }
    // the music's level and fades, and the sounds under the Cut
    return planSound(plan, a, { strict: true, fileOf })
  }

  private sourceAnchor(abs: string, from: number, to: number, scene?: string): NonNullable<Anchor['source']> {
    const file = planPath(this.folder, abs)
    const src = this.sources().find(x => x.file === file)
    const r = (n: number) => Math.round(Math.max(0, n) * 1000) / 1000
    const uses = (src?.uses ?? []).filter(u => u.from_s < Math.max(to, from + 0.001) && u.to_s > from)
    // where the Working Cut plays that moment: a clip plays its source at its own pace from the scene's start, so the
    // moment lands that far in (at the rate the Cut was assembled at); a retimed scene (speed, reverse, freeze, remap)
    // has no such place, so it's left out rather than guessed
    const w = this.s.cuts.working
    const fps = w?.fps ?? STUDIO_FPS
    const plan = this.plan()
    const inCut = uses.flatMap(u => {
      const i = w?.items.findIndex(it => it.id === u.scene) ?? -1
      if (!w?.starts || i < 0 || from < u.from_s || from > u.to_s) return []
      if (plan.scenes.find(x => x.id === u.scene)?.ops?.some(o => TIMING_OPS.includes(o.op))) return []
      const len = w.items[i].out - w.items[i].in
      const f = Math.min(Math.max(0, len - 1), Math.round((from - u.from_s) * fps))
      return [{ scene: u.scene, cut_s: r((w.starts[i] + f) / fps) }]
    })
    return { file, name: src?.name ?? basename(abs), ...(src?.asset ? { asset: { slot: src.asset.slot, version: src.asset.version } } : {}), from_s: r(from), to_s: r(to), used_by: uses.map(u => u.scene), ...(inCut.length ? { in_cut: inCut } : {}), ...(scene ? { scene } : {}) }
  }

  /** Puts clips at the end of the Cut's plan, in the order given, one scene each. */
  addClips(files: string[]): string[] {
    const plan = this.plan()
    const taken = new Set(plan.scenes.map(x => x.id))
    const added: string[] = []
    for (const f of files.filter(x => CLIP.test(x))) {
      const base = basename(f).replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'clip'
      let id = base
      for (let i = 2; taken.has(id); i++) id = `${base}-${i}`
      taken.add(id)
      const rel = relative(this.folder, f)
      plan.scenes.push({ id, file: rel.startsWith('..') || isAbsolute(rel) ? f : rel.split(sep).join('/') })
      added.push(id)
    }
    if (added.length) {
      this.setPlan(plan)
      this.log(`added ${added.length} clip${added.length > 1 ? 's' : ''} to the Cut`)
    }
    return added
  }

  setMusic(file: string | null): void {
    const plan = this.plan()
    const rel = file ? relative(this.folder, file) : null
    plan.music = file && rel ? (rel.startsWith('..') || isAbsolute(rel) ? file : rel.split(sep).join('/')) : null
    this.setPlan(plan)
    this.log(plan.music ? `music: ${basename(file!)}` : 'no music')
  }

  configure(o: { title?: string; sceneUrl?: string }): void {
    if (o.title) this.s.title = o.title
    const page = pageAddressOf(o.sceneUrl)
    if (page) {
      this.s.sceneUrl = page
      this.s.stage.scene = sceneOf(page) ?? this.s.stage.scene
    }
    this.rescan()
    this.push()
  }

  /**
   * Resolves once the background work under way has ended (a render, a Cut build, a probe, a strip, a still, the poster, an export), at most `ms`
   * later: after close() nothing new starts, so then the production's folder can go without FFmpeg still writing in it.
   */
  async settled(ms = 15_000): Promise<void> {
    const end = Date.now() + ms
    const busy = () => this.job || this.probing || this.probingRenders || this.stripping || this.stills.size || this.posterRun || this.exportBusy() || Object.values(this.building).some(b => b.run)
    while (busy() && Date.now() < end) await new Promise(r => setTimeout(r, 20))
  }

  close(): void {
    this.closed = true
    // a render command's process tree outlives the app unless it's stopped now: on quit the 500 ms check never comes
    for (const run of this.running) run.stop()
    this.watcher?.close()
    if (this.settleTimer) clearTimeout(this.settleTimer)
    if (this.factsTimer) clearTimeout(this.factsTimer)
    if (this.pushTimer) {
      clearTimeout(this.pushTimer)
      this.save()
    }
  }

  // ---- scene versions: a version is a distinct content of the scene's own file plus every file the scenes share

  sceneUrl(id: string): string {
    try {
      const u = new URL(this.s.sceneUrl)
      if (u.searchParams.has('scene') && !u.searchParams.has('s')) u.searchParams.set('scene', id)
      else u.searchParams.set('s', id)
      return u.toString()
    } catch {
      return this.s.sceneUrl
    }
  }

  private walk(dir: string, out: string[] = []): string[] {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return out
    }
    for (const e of entries) {
      if (e.isDirectory() ? IGNORED_DIR.test(e.name) : IGNORED_FILE.test(e.name)) continue
      const p = join(dir, e.name)
      if (e.isDirectory()) this.walk(p, out)
      else if (e.isFile()) out.push(p)
    }
    return out
  }

  /** A file's content hash, read again only when its time or size changed. */
  private sum(f: string): string | null {
    try {
      const st = statSync(f)
      const c = this.fileHash.get(f)
      if (c && c[0] === st.mtimeMs && c[1] === st.size) return c[2]
      const h = createHash('sha1').update(readFileSync(f)).digest('hex')
      this.fileHash.set(f, [st.mtimeMs, st.size, h])
      return h
    } catch {
      return null // gone while scanning
    }
  }

  /**
   * A clip's content hash, read in chunks off the main thread's way: a generated shot or footage file can be
   * hundreds of MB. Null until it's read; the read finishing scans again, and that gives the clip its version.
   */
  private clipSum(f: string): string | null {
    let st
    try {
      st = statSync(f)
    } catch {
      return null
    }
    const c = this.fileHash.get(f)
    if (c && c[0] === st.mtimeMs && c[1] === st.size) return c[2]
    if (this.hashing.has(f)) return null
    // the file's generation: a replacement keeps neither its inode nor, on a preserved or coarse mtime, a new time
    const gen = `${st.mtimeMs}:${st.size}:${st.ino}`
    const u = this.unreadable.get(f)
    if (u && u.gen === gen && Date.now() < u.at) return null
    this.hashing.add(f)
    const h = createHash('sha1')
    createReadStream(f)
      .on('data', b => h.update(b))
      .on('error', e => {
        // a clip still being written (busy on Windows) or briefly unreadable: say so once and read it again,
        // 3 s later, then less and less often (up to a minute) for a file that stays unreadable; at once if it changes
        this.hashing.delete(f)
        if (this.closed) return
        const prev = this.unreadable.get(f)
        const n = prev && prev.gen === gen ? prev.n + 1 : 1 // a new generation of the file starts over
        if (n === 1) this.log(`can't read ${basename(f)} yet: ${e.message}`)
        const wait = Math.min(60_000, 3000 * 2 ** (n - 1))
        const next = { n, at: Date.now() + wait, gen }
        this.unreadable.set(f, next)
        setTimeout(() => {
          if (this.closed) return
          // the timer can come a moment before the clock says so, and nothing else would read the clip again
          next.at = Date.now()
          this.rescan()
        }, wait).unref?.()
      })
      .on('end', () => {
        this.hashing.delete(f)
        this.unreadable.delete(f)
        if (this.closed) return
        this.fileHash.set(f, [st.mtimeMs, st.size, h.digest('hex')])
        this.rescan()
      })
    return null
  }

  /** A clip's version: its content at the production's frame size. */
  private clipVersion(sum: string): string {
    return createHash('sha1').update(`${this.s.stage.w}x${this.s.stage.h}${this.rateTag()} clip ${sum}`).digest('hex').slice(0, 12)
  }

  /** The Cut's rate as part of what a render shows; nothing at 30 fps, so renders from before rates were a setting stay. */
  private rateTag(plan: Plan = this.plan()): string {
    const fps = this.fps(plan)
    return fps === STUDIO_FPS ? '' : ` @${fps}`
  }

  /** The version of the file a clip scene names now, if it has been read; null while it's read or missing. */
  private clipNow(id: string): string | null {
    const f = this.clipFile(id)
    const c = f ? this.fileHash.get(f) : undefined
    if (!f || !c) return null
    try {
      const st = statSync(f)
      return c[0] === st.mtimeMs && c[1] === st.size ? this.clipVersion(c[2]) : null
    } catch {
      return null
    }
  }

  private hashes(plan: Plan = this.plan()): Record<string, string> {
    const all = [...new Set([...plan.scenes.map(s => s.id), this.s.stage.scene].filter((x): x is string => !!x))]
    const out: Record<string, string> = {}
    // a clip scene is its file at the production's frame size; its picture is the whole of it
    // a scene taken out of the plan says so again if it comes back still missing
    for (const id of [...this.missingClips.keys()]) {
      if (!all.includes(id) || (!this.isClip(id, plan) && !this.renderOf(id, plan))) this.missingClips.delete(id)
    }
    for (const id of all.filter(x => this.isClip(x, plan))) {
      const f = this.clipFile(id, plan)
      // a plan naming a file that isn't there (or isn't a video) says so once per file, rather than the scene just never appearing
      const named = plan.scenes.find(x => x.id === id)?.file ?? ''
      if (!f) {
        if (this.missingClips.get(id) !== named) {
          this.log(`${id}: no video file at ${named}`)
          this.missingClips.set(id, named)
        }
      } else this.missingClips.delete(id)
      const h = f && this.clipSum(f)
      if (h) out[id] = this.clipVersion(h)
    }
    // a scene a command renders is its command, the placeholders' values and what its inputs hold
    for (const id of all.filter(x => this.renderOf(x, plan))) {
      const sc = plan.scenes.find(x => x.id === id)!
      const r = renderHash(sc.render!, this.folder, this.varsFor(sc, plan), f => this.sum(f))
      if ('missing' in r) {
        if (this.missingClips.get(id) !== r.missing) {
          this.log(`${id}: its command reads ${r.missing}, which isn't there`)
          this.missingClips.set(id, r.missing)
        }
        continue
      }
      this.missingClips.delete(id)
      out[id] = createHash('sha1').update(`${this.s.stage.w}x${this.s.stage.h}${this.rateTag(plan)} cmd ${r.hash}`).digest('hex').slice(0, 12)
    }
    const ids = all.filter(x => !this.isClip(x, plan) && !this.renderOf(x, plan))
    if (!ids.length) return this.madeHashes(out, plan)
    // video and sound files are no part of a scene written in code: clips, takes, the music (a folder of generated takes would make every save hash gigabytes)
    const files = this.walk(this.folder)
      .filter(f => !CLIP.test(f) && !AUDIO.test(extname(f).slice(1).toLowerCase()))
      .sort()
    const sums: Record<string, string> = {}
    for (const f of files) {
      const h = this.sum(f)
      if (h) sums[f] = h
    }
    const own = (id: string) => files.find(f => (f.includes(`${sep}scenes${sep}`) || f.includes('/scenes/')) && basename(f).replace(/\.[jt]sx?$/, '') === id)
    const owned = new Set(ids.map(own).filter(Boolean))
    for (const id of ids) {
      // the frame size is part of what a render shows
      const h = createHash('sha1').update(`${this.s.stage.w}x${this.s.stage.h}${this.rateTag(plan)}`)
      for (const f of files) if (sums[f] && (!owned.has(f) || f === own(id))) h.update(relative(this.folder, f) + sums[f])
      out[id] = h.digest('hex').slice(0, 12)
    }
    return this.madeHashes(out, plan)
  }

  /**
   * A scene Studio makes from its picture is a version of its own: the picture's version and what is done to it
   * (its stretch, timing, moves and the layers' contents), so changing one number makes a version, and an
   * approval keeps the version it was given.
   */
  private madeHashes(out: Record<string, string>, plan: Plan): Record<string, string> {
    this.bases = {}
    for (const p of plan.scenes) {
      if (!composes(p) || !out[p.id]) continue
      const layers: object[] = []
      let ready = true
      for (const l of p.ops ?? []) {
        if (l.op !== 'layer') continue
        const abs = absOf(this.folder, l.file)
        if (!existsSync(abs)) {
          if (!this.missingLayers.has(`${p.id} ${l.file}`)) this.log(`${p.id}: no picture at ${l.file} for its layer`)
          this.missingLayers.add(`${p.id} ${l.file}`)
          ready = false
          continue
        }
        this.missingLayers.delete(`${p.id} ${l.file}`)
        // a video is read in chunks (it may be large), a still at once; null while it's read
        const sum = STILL.test(abs) ? this.sum(abs) : this.clipSum(abs)
        if (!sum) ready = false
        layers.push({ ...l, file: sum })
      }
      if (!ready) {
        delete out[p.id]
        continue
      }
      this.bases[p.id] = out[p.id]
      out[p.id] = this.madeHash(out[p.id], p, layers)
    }
    return out
  }

  private madeHash(base: string, p: PlanScene, layers: object[]): string {
    const what = JSON.stringify([p.in, p.out, (p.ops ?? []).map(op => (op.op === 'layer' ? layers.shift() : op))])
    return createHash('sha1').update(`${base} made ${what}`).digest('hex').slice(0, 12)
  }

  /** The version of a scene's picture: what a render command or a scene page renders (the scene's own, unless Studio makes it). */
  private baseOf(id: string): string | undefined {
    return this.bases[id] ?? this.s.scenes[id]?.hash
  }

  rescan(): void {
    this.importInbox()
    let changed = false
    // a filmstrip that failed (a file briefly locked, a full disk) gets another try with each look at the folder
    this.stripFailed.clear()
    this.media = this.walk(this.folder).filter(f => VIDEO_FILE.test(f) || SOURCE_AUDIO.test(f))
    void this.probeSources()
    void this.probeRenders().catch(e => this.log("can't read a render's rate: " + (e as Error).message))
    void this.stripRenders()
    const plan = this.plan()
    // a new mix saved over the music file is a new Working Cut
    // so does a new take of a sound under it
    const music = this.musicStamps(plan)
    if (this.musicSeen !== null && music !== this.musicSeen) {
      this.log('the music changed')
      void this.rebuild('working').catch(e => this.log('Working Cut failed: ' + (e as Error).message))
    }
    this.musicSeen = music
    for (const [id, h] of Object.entries(this.hashes(plan))) {
      const sc = (this.s.scenes[id] ||= { id, hash: '', version: 0, renders: [], approved: null, error: null, versionAt: 0 })
      if (sc.hash !== h) {
        // a first version nobody has seen rendered yet just takes the newer files
        const unseen = sc.version === 1 && !sc.renders.length
        sc.hash = h
        if (!unseen) sc.version++
        sc.error = null
        sc.versionAt = this.now()
        changed = true
        if (sc.version > 1 && !unseen) this.log(`${id}: version ${sc.version}`)
        this.enqueue(id)
      }
    }
    // a clip dropped from the queue while its new file was read, whose bytes turned out the same, has a version but no
    // render and nothing changed to queue it again
    for (const p of plan.scenes) {
      const sc = this.s.scenes[p.id]
      if (this.isClip(p.id, plan) && sc?.hash && !sc.error && !sc.renders.some(r => r.hash === sc.hash) && this.job?.id !== p.id && !this.queue.includes(p.id)) {
        this.enqueue(p.id)
        // the window draws the queue: a clip put back in it is news even when no version changed
        changed = true
      }
    }
    if (changed) this.push()
  }

  private startWatch(): void {
    let t: ReturnType<typeof setTimeout> | null = null
    try {
      let p: ReturnType<typeof setTimeout> | null = null
      let b: ReturnType<typeof setTimeout> | null = null
      let g: ReturnType<typeof setTimeout> | null = null
      this.watcher = watch(this.folder, { recursive: true }, (_ev, f) => {
        const name = String(f ?? '')
        if (name.replace(/\\/g, '/') === `${DATA_DIR}/cut.json`) {
          if (p) clearTimeout(p)
          p = setTimeout(() => {
            this.cutRead = null
            this.planChanged()
          }, 150)
          return
        }
        // an agent on this computer may write the Board's file itself: the window shows it
        if (name.replace(/\\/g, '/') === `${DATA_DIR}/board.json`) {
          if (b) clearTimeout(b)
          b = setTimeout(() => this.push(), 150)
          return
        }
        // a Plan page written outside Studio (an agent here, an editor) becomes a version and shows
        if (name.replace(/\\/g, '/').startsWith(`${PLAN_DIR}/`) || name === PLAN_DIR) {
          if (g) clearTimeout(g)
          g = setTimeout(() => this.pagesChanged(), 300)
          return
        }
        if (/node_modules|[\\/]\.git|\.vite|\.conduit-studio|\.(log|jsonl|tmp)$/.test(name) || name.startsWith(DATA_DIR)) return
        if (t) clearTimeout(t)
        t = setTimeout(() => this.rescan(), 150)
      })
    } catch (e) {
      this.log(`can't watch the folder: ${(e as Error).message}`)
    }
  }

  // ---- renders: one at a time, the Stage's scene first; a render made stale by a newer save is dropped and redone

  enqueue(id: string): void {
    if (!this.plan().scenes.some(s => s.id === id)) return
    // a clip still being read has no version yet, and a clip whose file changed keeps its old one until the
    // new file is read: rendering then would put the new footage under the old version. The scan that gives it one queues it.
    if (!this.s.scenes[id]?.hash) return
    if (this.isClip(id) && this.clipNow(id) !== this.baseOf(id)) return
    if (!this.queue.includes(id)) this.queue.push(id)
    const st = this.s.stage.scene
    this.queue.sort((a, b) => Number(b === st) - Number(a === st))
    void this.kick()
  }

  /** Starts rendering everything in the plan that has no render of its current files. */
  start(): void {
    this.planChanged()
    void this.rebuild('approved').catch(() => {})
  }

  private async kick(): Promise<void> {
    if (this.job || !this.queue.length || this.closed) return
    const tools = this.deps.tools()
    if (!tools) return
    const id = this.queue.shift()!
    // checked again here: a clip queued before its file was swapped would otherwise render the new footage under
    // the old version; the read of the new file queues it again with its own version
    if (!this.s.scenes[id]?.hash || (this.isClip(id) && this.clipNow(id) !== this.baseOf(id))) return void this.kick()
    const job = (this.job = { id, progress: 0 })
    const sc = this.s.scenes[id]
    const hash = sc.hash
    // the hash carries the rate, so the file this job makes or finds is at the rate read now, whatever the plan says later
    const fps = this.fps()
    const t0 = this.now()
    const out = join(this.data, 'renders', `${id}-${hash}.mp4`)
    const url = this.sceneUrl(id)
    // the encoder this render's bytes are made with, pinned now: another film's fallback or a change in Settings
    // while it runs must not make the record name an encoder that did not make the file
    const enc = videoEncoder(tools)
    let used = enc
    let baseEncoder: VideoEncoder | undefined
    let strip: Render['strip']
    this.push()
    try {
      const had = sc.renders.find(r => r.hash === hash)
      // a reused render keeps the rate it records (one that records none is read from its file by probeRenders)
      const atFps = (r: Render): Render => ({ ...r, version: sc.version })
      if (had && had === sc.renders.at(-1)) sc.renders = [...sc.renders.slice(0, -1), atFps(had)]
      else if (had) {
        sc.renders = [...sc.renders.filter(r => r !== had), atFps(had)]
        sc.error = null
        this.log(`${id} v${sc.version} is the same as an earlier render, reused`)
      } else {
        const plan = this.plan()
        const p = plan.scenes.find(x => x.id === id)
        // a scene Studio makes is its picture (rendered, or prepared, as any scene is) and then its edits
        const made = !!p && composes(p)
        const base = made ? this.bases[id] : hash
        if (!base) throw new Error('its picture has no version yet')
        const baseOut = made ? join(this.data, 'renders', `base-${id}-${base}.mp4`) : out
        const clip = this.isClip(id) ? this.clipFile(id) : null
        if (this.isClip(id) && !clip) throw new Error(`no clip file at ${p?.file}`)
        const still = !!clip && STILL.test(clip)
        const spec = this.renderOf(id)
        // an out file with no record (a pruned render whose file was locked, a crash before the record was saved) is
        // not adopted: its encoder can't be proven, so it is removed first and made again with this job's encoder.
        // A file still held by a reader (Windows) can't be replaced: the scene says so until the lock clears.
        if (existsSync(out) && !this.remove(out)) throw new Error('its earlier render file is still in use and could not be replaced')
        if (spec && !existsSync(out) && !existsSync(baseOut)) {
          const ran = await this.runRender(id, spec, base, job)
          if (ran === 'stale') {
            this.log(`${id}: its inputs changed while rendering, starting again`)
            this.enqueue(id)
          }
          if (ran !== 'made') {
            this.job = null
            this.push()
            return void this.kick()
          }
        }
        const raw = spec ? this.rawFile(id, base, spec) : null
        let shared: Awaited<ReturnType<Production['sharedClip']>> = null
        let r: { frames: number } | { size: { w: number; h: number } } | { stale: true }
        if (still) r = { frames: 1 }
        else if (existsSync(baseOut)) {
          r = { frames: await probeFrames(tools, baseOut) }
          baseEncoder = sc.renders.find(x => x.base === base)?.baseEncoder
        } else if (clip && (shared = await this.sharedClip(base, baseOut, fps, made ? null : enc))) {
          r = { frames: shared.frames }
          baseEncoder = shared.encoder
          strip = shared.strip
        } else if (clip || raw) {
          // the base is conformed with this render's encoder; a hardware run that fell back says it is on x264 now
          const base0 = await conformVideo(tools, (clip ?? raw)!, baseOut, this.s.stage, fps, false, enc)
          used = baseEncoder = base0.encoder
          r = { frames: base0.frames }
        } else {
          r = await this.deps.renderer.render(url, baseOut, {
            tools,
            size: this.s.stage,
            fps,
            encoder: enc,
            isStale: () => this.baseOf(id) !== base || this.sceneUrl(id) !== url || this.closed,
            onProgress: p => {
              job.progress = p
              this.push()
            }
          })
        }
        if ('size' in r) {
          // the scene says its frame is another size: that changes every render, this one included
          this.setStage(r.size)
          this.enqueue(id)
        } else if ('stale' in r && r.stale) {
          this.log(`${id}: newer save while rendering, starting again`)
          this.enqueue(id)
        } else {
          const baseFrames = (r as { frames: number }).frames
          let frames: number | 'stale' = baseFrames
          if (made) {
            frames = await compose(tools, out, {
              base: still ? clip! : baseOut,
              scene: rangeOf(p, spec),
              files: Object.fromEntries((p.ops ?? []).flatMap(op => (op.op === 'layer' ? [[op.id!, absOf(this.folder, op.file)]] : []))),
              stage: this.s.stage,
              fps,
              encoder: used,
              isStale: () => this.s.scenes[id]?.hash !== hash || this.closed,
              onProgress: x => {
                job.progress = x
                this.push()
              }
            })
          }
          if (frames === 'stale') {
            this.log(`${id}: changed while Studio made it, starting again`)
            this.enqueue(id)
          } else {
            // the render this replaces is the same content in another encoder: one file, one record
            sc.renders = [...sc.renders.filter(r => r.hash !== hash), { hash, version: sc.version, file: out, frames, fps, at: this.now(), encoder: used, ...(made ? { base, baseFrames, ...(baseEncoder ? { baseEncoder } : {}) } : strip ? { strip } : {}) }]
            sc.error = null
            this.log(`${id} v${sc.version} ${made ? 'made' : shared ? 'shares a clip already prepared' : clip ? 'prepared' : spec ? 'rendered by its command' : 'rendered'} in ${((this.now() - t0) / 1000).toFixed(1)} s`)
            this.prune(sc)
            void this.stripRenders()
          }
        }
      }
    } catch (e) {
      if (this.sceneUrl(id) !== url) this.enqueue(id)
      else if (this.s.scenes[id].hash === hash) {
        const why = String((e as Error).message || e)
        // only a run that used the hardware encoder is the hardware encoder's fault: a CPU run that failed says so,
        // and an error that named no encoder (a source, layer or concat FFmpeg could not read) is not blamed on it
        const usedEnc = (e as { encoder?: VideoEncoder }).encoder
        if (usedEnc === 'h264_nvenc' && /FFmpeg/.test(why) && !this.closed) {
          // the hardware encoder failed mid-render: switch to CPU once and render the same version again
          fallBackToCpu(tools, e)
          this.log(`${id} v${sc.version}: hardware encoding failed, retrying with CPU (${tools.video?.reason})`)
          this.enqueue(id)
        } else {
          sc.error = why.slice(0, 300)
          this.log(`${id} v${sc.version} did not render: ${sc.error}`)
        }
      }
    }
    this.job = null
    this.push()
    // the next render starts at once; Cut rebuilds run beside it and fold together (one at a time, the newest wins),
    // so a production of many clips isn't held up by a growing Cut being assembled after each one
    void this.kick()
    void this.rebuild('working').catch(e => this.log('Working Cut failed: ' + (e as Error).message))
  }

  /**
   * A clip conformed once serves every scene that shows it: `version` is its content at this frame size and rate, so
   * another scene's file of it is this one's too, put at `out` (#2680). A plain shot takes only a file made with
   * `enc`, since a Cut copies its bytes; a picture Studio makes a scene from (`enc` null) is decoded, so any does.
   * Null when no scene has it, or its file can't be read.
   */
  private async sharedClip(version: string, out: string, fps: number, enc: VideoEncoder | null): Promise<{ frames: number; encoder?: VideoEncoder; strip?: Render['strip'] } | null> {
    for (const sc of Object.values(this.s.scenes)) {
      for (const r of sc.renders) {
        if (r.fps !== fps) continue
        const plain = !r.base && r.hash === version
        if (!plain && r.base !== version) continue
        const file = plain ? r.file : join(this.data, 'renders', `base-${sc.id}-${version}.mp4`)
        const frames = plain ? r.frames : r.baseFrames
        const encoder = plain ? (r.encoder ?? 'libx264') : r.baseEncoder
        if (!frames || (enc && encoder !== enc) || !existsSync(file)) continue
        try {
          await sameFile(file, out)
        } catch {
          continue
        }
        // its filmstrip too, for a plain shot; one that can't be shared is drawn again
        let strip: Render['strip']
        if (enc && plain && r.strip) {
          try {
            this.remove(stripOf(out))
            await sameFile(stripOf(file), stripOf(out))
            strip = r.strip
          } catch {
            /* drawn again */
          }
        }
        return { frames, encoder, strip }
      }
    }
    return null
  }

  /** Keeps the last four renders of a scene, its approved one and any a saved pass uses. */
  private unremoved = new Set<string>()

  private remove(f: string): boolean {
    try {
      // no wait before it gives up on an open file (as tidy)
      rmSync(f, { force: true, retryDelay: 0 })
      return true
    } catch {
      return false
    }
  }

  private prune(sc: SceneState): void {
    // a window may still show the Working Cut, or one a newer one replaced: its shots stay as it shows them
    const cuts = [this.s.cuts.working, ...this.earlier, ...this.s.passes]
    const keep = new Set([sc.approved, ...cuts.flatMap(c => (c?.items ?? []).filter(i => i.id === sc.id).map(i => i.hash))])
    const drop = sc.renders.slice(0, -4).filter(r => !keep.has(r.hash))
    sc.renders = sc.renders.filter(r => !drop.includes(r))
    // a file another FFmpeg still reads (a filmstrip of an old render) can't be removed on Windows yet: it's tried
    // again at the next prune, and a render that worked never reads as failed because of it
    const inUse = new Set(Object.values(this.s.scenes).flatMap(x => x.renders.flatMap(r => [r.file, stripOf(r.file)])))
    for (const f of [...this.unremoved]) {
      // a render made again with the same content took that file back: it isn't left over any more
      if (inUse.has(f) || this.remove(f)) this.unremoved.delete(f)
    }
    for (const r of drop) {
      for (const f of [r.file, stripOf(r.file)]) if (!this.remove(f)) this.unremoved.add(f)
      // what a command wrote for that version, and its log
      for (const f of safeList(join(this.data, 'renders'))) if (f.startsWith(`cmd-${sc.id}-${r.hash}.`)) this.remove(join(this.data, 'renders', f))
    }
    // the pictures Studio made scenes from, once no version kept is made from them
    const bases = new Set([...sc.renders.map(r => r.base), this.bases[sc.id]].filter(Boolean))
    for (const r of drop) {
      if (!r.base || bases.has(r.base)) continue
      this.remove(join(this.data, 'renders', `base-${sc.id}-${r.base}.mp4`))
      for (const f of safeList(join(this.data, 'renders'))) if (f.startsWith(`cmd-${sc.id}-${r.base}.`)) this.remove(join(this.data, 'renders', f))
    }
  }

  /** The file a scene's command writes for a version (kept: Studio's full-size copy of it), and its log beside it. */
  private rawFile(id: string, hash: string, spec: RenderSpec): string {
    return join(this.data, 'renders', `cmd-${id}-${hash}.${spec.ext ?? 'mp4'}`)
  }

  /**
   * Runs a scene's command, once the person has allowed it: 'made' when it wrote its file, 'stale' when the
   * scene changed meanwhile, 'held' when it waits for the person or failed (the scene's error says which).
   */
  private async runRender(id: string, spec: RenderSpec, hash: string, job: { id: string; progress: number }): Promise<'made' | 'stale' | 'held'> {
    const sc = this.s.scenes[id]
    const plan = this.plan()
    const scene = plan.scenes.find(x => x.id === id)
    if (!scene) return 'held'
    // {to} with no out in the scene would fill as an empty argument, which the tool then reports as its own failure
    const unrun = cannotFill(scene, spec)
    if (unrun) {
      if (sc.error !== unrun) this.log(`${id}: ${unrun}`)
      sc.error = unrun
      return 'held'
    }
    if (this.deps.onHost) {
      const why = `its command ${ON_A_COMPUTER}`
      if (sc.error !== why) this.log(`${id}: ${why}`)
      sc.error = why
      return 'held'
    }
    const key = commandKey(spec)
    const said = this.answer(key)
    if (said?.allowed !== true) {
      const first = !said && sc.error === null
      sc.error = said?.allowed === false ? `${this.person} didn't allow its command` : `waiting for ${this.person} to allow its command: ${commandLine(spec)}`
      if (first) this.log(`${id} waits for ${this.person} to allow ${commandLine(spec)}`)
      return 'held'
    }
    const raw = this.rawFile(id, hash, spec)
    if (existsSync(raw)) return 'made'
    const ext = spec.ext ?? 'mp4'
    const part = raw.slice(0, -ext.length) + 'part.' + ext
    rmSync(part, { force: true })
    const log = raw.slice(0, -ext.length) + 'log'
    const run = runCommand(spec.cmd, fill(spec.args, { ...this.varsFor(scene, plan), out: part }), {
      cwd: this.folder,
      log,
      onProgress: p => {
        job.progress = p
        this.push()
      }
    })
    this.running.add(run)
    // a newer save of an input, the scene leaving the plan or the production closing stops it
    const watch = setInterval(() => {
      if (this.closed || this.baseOf(id) !== hash || !this.renderOf(id)) run.stop()
    }, 500)
    const res = await run.done.finally(() => {
      clearInterval(watch)
      this.running.delete(run)
    })
    if (this.closed) return 'held'
    if (this.baseOf(id) !== hash) {
      rmSync(part, { force: true })
      return 'stale'
    }
    if (!res.ok || !existsSync(part)) {
      rmSync(part, { force: true })
      sc.error = (res.ok ? `its command finished without writing ${ext.toUpperCase()} file at {out}` + (logTail(log, 6) ? `:\n${logTail(log, 6)}` : '') : res.why).slice(0, 1200)
      this.log(`${id} v${sc.version}: its command failed`)
      return 'held'
    }
    renameSync(part, raw)
    return 'made'
  }

  // ---- the three Cuts

  private items(kind: 'working' | 'approved'): { out: (CutItem & { file: string; encoded?: VideoEncoder })[]; missing: string[]; otherRate: string[] } {
    const out: (CutItem & { file: string; encoded?: VideoEncoder })[] = []
    const missing: string[] = []
    // scenes whose only renders were made at another rate: a Cut at this rate waits for them
    const otherRate: string[] = []
    const plan = this.plan()
    const fps = this.fps(plan)
    // a render that records no rate (made before renders recorded theirs) waits for probeRenders to read it from its
    // file: the scene's hash can't vouch for it, since a clip's is read again only some time after the rate changes
    const atRate = (r: Render) => r.fps === fps
    for (const p of plan.scenes) {
      const sc = this.s.scenes[p.id]
      const mine = kind === 'working' ? sc?.renders : sc?.renders.filter(x => x.hash === sc.approved)
      const r = mine?.filter(atRate).at(-1)
      if (!r) {
        missing.push(p.id)
        if (mine?.length) otherRate.push(p.id)
        continue
      }
      // a command that rendered only the scene's stretch wrote a file that starts at its in and stops at its out
      // so did Studio, for a scene it made: its render is the scene, start to end
      const whole = wholeScene(p)
      const a = whole ? 0 : Math.min(Math.max(0, p.in ? framesAt(p.in, fps) : 0), Math.max(0, r.frames - 1))
      const b = whole ? r.frames : Math.max(a + 1, Math.min(r.frames, p.out ? framesAt(p.out, fps) : r.frames))
      const behind = kind === 'working' && sc.hash !== r.hash
      const x = out.length && p.xfadeIn ? framesAt(p.xfadeIn, fps) : 0
      out.push({ id: p.id, hash: r.hash, version: r.version, file: r.file, in: a, out: b, xfadeIn: x, behind, broken: behind && !!sc.error, encoded: r.encoder ?? 'libx264' })
    }
    return { out, missing, otherRate }
  }

  /** The music's level and fades and the sounds under a Cut, each placed on its frames (one on a scene moves with it). */
  private mixOf(plan: Plan, items: CutItem[]): Mix {
    const fps = this.fps(plan)
    const { starts } = layout(items)
    const clips: SoundClip[] = []
    for (const c of plan.audio ?? []) {
      const abs = absOf(this.folder, c.file)
      if (!existsSync(abs)) continue
      const i = c.scene ? items.findIndex(x => x.id === c.scene) : -1
      if (c.scene && i < 0) continue // its scene isn't in this Cut yet
      const start = (i >= 0 ? starts[i] : 0) + Math.round((c.at ?? 0) * fps)
      clips.push({
        file: abs,
        start,
        ...(c.in !== undefined ? { in: c.in } : {}),
        ...(c.out !== undefined ? { out: c.out } : {}),
        ...(c.gain !== undefined ? { gain: c.gain } : {}),
        ...(c.fadeIn ? { fadeIn: c.fadeIn } : {}),
        ...(c.fadeOut ? { fadeOut: c.fadeOut } : {})
      })
    }
    return { ...(plan.musicGain ? { musicGain: plan.musicGain } : {}), ...(plan.musicFadeIn ? { musicFadeIn: plan.musicFadeIn } : {}), ...(plan.musicFadeOut ? { musicFadeOut: plan.musicFadeOut } : {}), ...(clips.length ? { clips } : {}) }
  }

  /** One rebuild per Cut at a time; a request while one runs reruns it after, so the newest state always wins. */
  rebuild(kind: 'working' | 'approved'): Promise<void> {
    const b = (this.building[kind] ||= { run: null, again: false })
    if (b.run) {
      b.again = true
      return b.run
    }
    b.run = (async () => {
      try {
        let retried = false
        do {
          b.again = false
          try {
            await this.rebuildOnce(kind)
            retried = false
          } catch (e) {
            // a hardware encoder that failed while the Cut was built switched the session to CPU: build it once
            // more with the one encoder it uses now, instead of leaving the old Cut standing
            if (!retried && !this.closed && (e as { code?: string }).code === 'encoder_changed') {
              retried = true
              b.again = true
              this.log(`${kind === 'working' ? 'Working' : 'Approved'} Cut retrying with the new encoder`)
            } else if (b.again && !this.closed) {
              // what it was made from changed under it, and that change asked for this next build: it is the one that counts
              this.log(`${kind === 'working' ? 'Working' : 'Approved'} Cut started again: ${(e as Error).message.slice(0, 160)}`)
            } else throw e
          }
        } while (b.again)
      } finally {
        b.run = null
        // the Working Cut has settled once no other build is asked for: a batch closed meanwhile keeps it as its "after" pass
        if (kind === 'working') this.passAfter()
      }
    })()
    return b.run
  }

  private async rebuildOnce(kind: 'working' | 'approved'): Promise<void> {
    const tools = this.deps.tools()
    const { out, missing, otherRate } = this.items(kind)
    // after the rate changes, the Cut there is stays, at its own rate, until its scenes exist at the new one
    if (otherRate.length && this.s.cuts[kind]?.key) return this.push()
    if (!out.length || !tools) {
      const was = this.s.cuts[kind]
      if (kind === 'working' && was?.key && was.file) this.remember(was)
      this.s.cuts[kind] = { items: [], missing, at: this.now() }
      return this.push()
    }
    const t0 = this.now()
    const plan = this.plan()
    const fps = this.fps(plan)
    const mix = this.mixOf(plan, out)
    const music = this.musicFile(plan)
    const audio = music || mix.clips?.length ? await this.audioIdentity(music, plan.musicIn ?? 0, mix, fps) : undefined
    if (audio === 'unstable') throw new Error('Sound sources changed while they were read. Try again.')
    if (audio === null) throw new Error('Could not verify sound sources')
    const a = await assemble(tools, join(this.data, 'parts'), join(this.data, 'cuts'), out, music, plan.musicIn ?? 0, fps, mix, audio)
    const prev = this.s.cuts[kind]
    if (kind === 'working' && prev?.key && prev.file && prev.key !== a.key) this.remember(prev)
    const cutVersion = this.versionOf(kind, a.key)
    this.s.cuts[kind] = {
      key: a.key,
      ...(cutVersion ? { version: cutVersion } : {}),
      file: a.file,
      frames: a.frames,
      ...(fps !== STUDIO_FPS ? { fps } : {}),
      ...(plan.music && music ? { music: plan.music, musicIn: plan.musicIn ?? 0 } : {}),
      // what an export mixes again at full quality, as this Cut was
      // kept even when empty, so only a Cut made before Cuts kept their mix ever takes the plan's
      mix,
      ...(audio ? { audio: audio.identity } : {}),
      starts: a.starts,
      items: out.map(({ file: _f, encoded: _e, ...i }) => i),
      missing,
      at: prev?.key === a.key ? prev.at : this.now()
    }
    if (!a.reused) this.log(`${kind === 'working' ? 'Working' : 'Approved'} Cut assembled in ${((this.now() - t0) / 1000).toFixed(1)} s (${a.reencoded} of ${a.parts} pieces re-encoded)`)
    if (kind === 'working' && (prev?.key !== a.key || !existsSync(join(this.data, POSTER)))) this.writePoster(tools, a.file, a.starts, a.frames, fps)
    this.tidy()
    this.push()
  }

  /** Home's picture of the film: the middle of its first shot, made after the Working Cut changes (one at a time; the newest asked wins). */
  private posterRun: Promise<void> | null = null
  private posterNext: (() => Promise<void>) | null = null
  private writePoster(tools: Tools, file: string, starts: number[], frames: number, fps: number): void {
    const end = starts.length > 1 ? starts[1] : frames
    const frame = Math.max(0, Math.min(frames - 1, Math.floor(((starts[0] ?? 0) + end) / 2)))
    this.posterNext = () => poster(tools, file, frame, join(this.data, POSTER), fps).then(
      () => void this.emit('change'),
      () => undefined
    )
    if (this.posterRun) return
    // cleared once the run has ended, never inside it: a run that ends at once (closed meanwhile) would otherwise clear
    // it before it is set, and stay set for good
    this.posterRun = (async () => {
      while (this.posterNext && !this.closed) {
        const next = this.posterNext
        this.posterNext = null
        await next()
      }
    })().finally(() => (this.posterRun = null))
  }

  /** The Cut file the Studio window plays, which tidy leaves while it is held there (a newer one only offers itself). */
  private watched: string | null = null

  showing(file: string | null): true {
    this.watched = file ? basename(file) : null
    return true
  }

  /** The full-quality export under way, or the last one's outcome (until the next starts). */
  private exporting: ExportState | null = null
  private exportStop = false
  private exportTries = 0

  /** Stops the export under way, if any; its files are taken away. */
  cancelExport(): void {
    if (this.exporting && !this.exporting.done && !this.exporting.error) {
      this.exportStop = true
      this.exporting.stopping = true
      this.push()
    }
  }

  /**
   * The Working or Approved Cut at full quality, saved to `dest`: each shot made again at the stage's own size from
   * its source (its clip, its command's full-size file, its scene page, then its edits), cut and mixed exactly as the
   * Cut is. A shot whose files changed since the Cut was made can't be made again as it was: it comes from its
   * preview, scaled, and the outcome names it. Its files go once it's saved, or stopped.
   */
  exportCut(kind: 'working' | 'approved', dest: string, key?: string): Promise<ExportState> {
    return this.exportAttempt(kind, dest, key)
  }

  private async exportAttempt(kind: 'working' | 'approved', dest: string, key?: string, destination?: ReturnType<typeof cutDestination>): Promise<ExportState> {
    // one at a time: a second never takes the place of the one under way
    if (this.exportBusy()) throw new Error(t('An export is already under way.'))
    const failed = (error: string) => {
      this.exporting = { cut: kind, attempt: ++this.exportTries, progress: 0, error }
      this.push()
      return this.exporting
    }
    // asked again after the Save dialog (a render or a sound may have gone meanwhile): the Cut bar says why
    const refused = this.exportRefusal(kind, key)
    if (refused) return failed(refused)
    const tools = this.deps.tools()!
    // one encoder for the whole export: a shot made with another one can't be copied next to it
    const enc = videoEncoder(tools)
    // Keep the exact selected cut; a new Working/Approved Cut cannot take over during the destination picker.
    const cut = this.exportSelection(kind, key)!
    const fps = cut.fps ?? STUDIO_FPS
    const out = this.cutShots(cut, key !== undefined)!
    const root = join(this.data, 'export')
    let dir: string | undefined
    // the export's own folder goes when it ends, so the copy is never saved inside it (folded where the disk folds case)
    const fold = (x: string) => (this.folds ? x.toLowerCase() : x)
    const rel = relative(fold(root), fold(resolve(dest)))
    if (!rel || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel))) return failed(t('Pick a place outside Studio’s own folder.'))
    const state: ExportState = (this.exporting = { cut: kind, attempt: ++this.exportTries, progress: 0 })
    this.exportStop = false
    const stopped = () => this.exportStop || this.closed || this.exporting !== state
    const fromPreview: string[] = []
    let retryEncoding = false
    this.push()
    try {
      // An automatic encoder retry still belongs to the original Save dialog.
      destination ??= cutDestination(dest)
      // A film can reopen while the previous export winds down. Each attempt owns only its own files.
      mkdirSync(root, { recursive: true })
      if (!lstatSync(root).isDirectory()) throw new Error('Studio needs an export folder.')
      dir = mkdtempSync(join(root, 'run-'))
      mkdirSync(join(dir, 'renders'))
      // Verify before spending time on full-size shots. Keep watching the same source generations through the mix.
      const music = cut.music ? this.musicFile({ music: cut.music } as Plan) : null
      const mix = cut.mix ?? this.mixOf(this.plan(), out)
      const changed = () => new Error(t('The audio in that Cut changed. Show the new Cut, or save a copy of the one on screen.'))
      const unstable = () => new Error(t('The sound in that Cut changed while it was being read. Try again.'))
      const unavailable = () => new Error(t('That Cut is no longer available. Save a copy of the Cut instead.'))
      if (key !== undefined && cut.music && !music) throw unavailable()
      const audio = key !== undefined && (music || mix.clips?.length) ? await this.audioIdentity(music, cut.musicIn ?? 0, mix, fps) : undefined
      if (audio === 'unstable') throw unstable()
      if (audio === null) throw unavailable()
      if (audio && audio.identity !== cut.audio) throw changed()
      const checkSources = async () => {
        const status = audio ? await audio.status() : undefined
        if (status === 'unavailable') throw unavailable()
        if (status === 'unstable') throw unstable()
        if (status === 'changed') throw changed()
      }
      const full: (CutItem & { file: string; encoded?: VideoEncoder; render: Render })[] = []
      const clips: ExportClips = { until: new Map(), made: new Map() }
      for (const { hash, out: end, render } of out) {
        // a picture Studio makes a shot from is needed whole: its operations may reach any of its frames
        const v = render.base ?? hash
        clips.until.set(v, render.base ? Infinity : Math.max(end, clips.until.get(v) ?? 0))
      }
      for (let i = 0; i < out.length; i++) {
        if (stopped()) throw new Error('stopped')
        const item = out[i]
        const step = (x: number) => {
          state.progress = Math.min(0.95, (i + Math.max(0, Math.min(1, x))) / out.length) * 0.95
          this.push()
        }
        const file = join(dir, 'renders', `${item.id}-${item.hash}.mp4`)
        step(0)
        const make = () => this.fullShot(tools, item, item.render, file, fps, step, stopped, enc, clips).catch(() => false as const)
        let made = await make()
        // one more go, its files read and checked anew; a file still changing after that leaves the shot to its preview
        if (made === 'touched' && !stopped()) made = await make()
        if (stopped()) throw new Error('stopped')
        if (made !== true) {
          // made from its preview, at the Cut's frames: the timing stays exact, only the picture is softer
          await conform(tools, item.file, file, this.s.stage, fps, true, enc)
          fromPreview.push(item.id)
        }
        step(1)
        full.push({ ...item, file, encoded: enc })
      }
      // a Stop during the last shot's conform: never assembled for nothing
      if (stopped()) throw new Error('stopped')
      // a hardware encoder that failed while the shots were made switches the session to CPU: the export goes again
      // with it, so every shot of it is in one encoder
      if (videoEncoder(tools) !== enc) throw encoderChanged()
      state.progress = 0.96
      this.push()
      await checkSources()
      const a = await assemble(tools, join(dir, 'parts'), join(dir, 'cuts'), full.map(({ render: _r, ...x }) => x), music, cut.musicIn ?? 0, fps, mix, undefined, enc)
      if (stopped()) throw new Error('stopped')
      await saveCutCopy(a.file, destination, async () => {
        await checkSources()
        if (key !== undefined && (!cut.file || !existsSync(cut.file))) throw unavailable()
      }, stopped)
      Object.assign(state, { progress: 1, done: true, file: dest, ...(fromPreview.length ? { fromPreview } : {}) })
      this.log(`${kind === 'working' ? 'Working' : 'Approved'} Cut exported at ${this.s.stage.w}×${this.s.stage.h} to ${dest}${fromPreview.length ? ` (${fromPreview.join(', ')} from ${fromPreview.length > 1 ? 'their previews' : 'its preview'})` : ''}`)
    } catch (e) {
      const why = stopped() ? EXPORT_STOPPED : String((e as Error).message || e).slice(0, 300)
      Object.assign(state, { error: why })
      if (this.exporting === state && !this.exportStop) this.log(`Export failed: ${why}`)
      // a hardware encode that failed gets one more run on CPU, with Studio's status line saying why
      // only a run that used the hardware encoder is the hardware encoder's fault: a CPU run that failed says so,
      // and an error that named no encoder (a source, layer or concat FFmpeg could not read) is not blamed on it
      const used = (e as { encoder?: VideoEncoder }).encoder
      if (!stopped() && used === 'h264_nvenc' && /FFmpeg/.test(why)) {
        fallBackToCpu(tools, e)
        this.log(`Export retrying with CPU encoding (${tools.video?.reason})`)
        retryEncoding = true
      } else if (!stopped() && (e as { code?: string }).code === 'encoder_changed') {
        // the encoder changed while the export ran: it goes again, with the new one
        this.log('Export retrying with the new encoder')
        retryEncoding = true
      }
    } finally {
      // whichever way it ended, it isn't stopping any more
      delete state.stopping
      if (dir) {
        // A busy scratch file cannot turn a completed save into a failure or prevent an encoder retry.
        try { rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ }
        try { rmdirSync(root) } catch { /* another attempt may still be using it */ }
      }
      if (this.exporting === state) {
        this.exportStop = false
        this.push()
      }
    }
    return retryEncoding ? this.exportAttempt(kind, dest, key, destination) : state
  }

  private exportBusy(): boolean {
    return !!this.exporting && !this.exporting.done && !this.exporting.error
  }

  private exportSelection(kind: 'working' | 'approved', key?: string): CutState | undefined {
    if (key === undefined) return this.s.cuts[kind]
    const cut = this.cutSeen(kind, key)
    // cutSeen only searches past Working Cuts, and otherwise returns the current is-kind Cut.
    // Check the identity for both kinds; never accept a different Approved or Working Cut.
    return cut?.key === key && cut.file && existsSync(cut.file) ? cut : undefined
  }

  /** Why the exact Cut can't be exported now (checked before and after the destination picker), or null. */
  exportRefusal(kind: 'working' | 'approved', key?: string): string | null {
    if (this.exportBusy()) return t('An export is already under way.')
    if (!this.deps.tools()) return t('Exporting needs FFmpeg.')
    const cut = this.exportSelection(kind, key)
    if (!cut && key !== undefined) return t('That Cut is no longer available. Save a copy of the Cut instead.')
    if (!cut?.file || !cut.items.length) return t('That Cut has no shots yet.')
    const exact = key !== undefined
    if (exact && !cut.mix) return t('This older Cut has no saved audio mix. Save a copy of the Cut instead.')
    if (exact && (cut.music || cut.mix?.clips?.length) && !cut.audio) return t('That Cut is no longer available. Save a copy of the Cut instead.')
    const shots = this.cutShots(cut, exact)
    if (!shots) return t('Some shots aren’t made yet: {shots}', { shots: cut.items.filter(i => !this.renderFor(cut, i, exact)).map(i => i.id).join(', ') })
    // the song and the sounds it was mixed with, still there
    const gone = [...(cut.music && !this.musicFile({ music: cut.music } as Plan) ? [cut.music] : []), ...(cut.mix?.clips ?? []).map(c => c.file).filter(f => !existsSync(f))]
    if (gone.length) return t('A sound in that Cut is gone: {files}', { files: [...new Set(gone.map(f => basename(f)))].join(', ') })
    return null
  }

  /** The render a Cut used for a shot (by its hash, version and the Cut's rate), while its file is there. */
  private renderFor(cut: CutState, item: CutItem, exact = false): Render | undefined {
    const fps = cut.fps ?? STUDIO_FPS
    const rs = (this.s.scenes[item.id]?.renders ?? []).filter(r => r.hash === item.hash && (r.fps ?? STUDIO_FPS) === fps && existsSync(r.file))
    return rs.find(r => r.version === item.version) ?? (exact ? undefined : rs.at(-1))
  }

  /** A Cut's shots as it was assembled, each with its render; null when one's render is gone. */
  private cutShots(cut: CutState, exact = false): (CutItem & { file: string; render: Render })[] | null {
    const out: (CutItem & { file: string; render: Render })[] = []
    for (const { behind: _b, broken: _x, ...i } of cut.items) {
      const r = this.renderFor(cut, i, exact)
      if (!r) return null
      out.push({ ...i, file: r.file, render: r })
    }
    return out
  }

  /**
   * One shot made again at full size, as its render was: false when it can't be (its files changed since that
   * render, or it has no source Studio can read at full size), so the export takes its preview instead. 'touched'
   * when a file it read was changed meanwhile: the picture can't be trusted, though the file may hold the same bytes
   * (a chmod, a backup's hard link), so it's worth making once more. Comparing the bytes afterwards isn't enough:
   * a file swapped and put back would pass, with the other picture already in the shot.
   */
  private async fullShot(tools: Tools, item: CutItem, r: Render, out: string, fps: number, step: (x: number) => void, stopped: () => boolean, enc: VideoEncoder, clips: ExportClips): Promise<boolean | 'touched'> {
    const sc = this.s.scenes[item.id]
    const plan = this.plan()
    const p = plan.scenes.find(x => x.id === item.id)
    if (!sc || !p || sc.hash !== item.hash) return false
    // a clip replaced since, whose new hash hasn't landed yet, isn't the footage in the Cut
    if (this.isClip(item.id) && this.clipNow(item.id) !== this.baseOf(item.id)) return false
    const made = composes(p)
    const base = made ? this.bases[item.id] : item.hash
    // a render records its base only when Studio made it from one: a scene page whose last edit was taken out since
    // has no source file to give that away
    if (!base || r.base !== (made ? base : undefined)) return false
    const clip = this.isClip(item.id) ? this.clipFile(item.id) : null
    // The scan cache can miss a same-size replacement with a preserved mtime. Check the
    // original clip (including a still) against the reviewed base, even for a composed shot.
    const clipStamp = clip && this.sourceVersion(clip)?.stamp
    if (p.file && !clipStamp) return false
    if (clip) {
      const sum = await this.sourceDigest(clip, stopped)
      if (stopped()) return false
      if (this.sourceVersion(clip)?.stamp !== clipStamp) return 'touched'
      if (this.clipVersion(sum) !== base) return false
    }
    const still = !!clip && STILL.test(clip)
    const spec = this.renderOf(item.id)
    const raw = spec ? this.rawFile(item.id, base, spec) : null
    if (spec && (!raw || !existsSync(raw))) return false
    let baseOut = made ? out.replace(/\.mp4$/, '.base.mp4') : out
    // the last frame of it any shot of the Cut uses, when that isn't its last: nothing after it is encoded
    const end = clips.until.get(base) ?? Infinity
    const until = !made && end < r.frames ? end : undefined
    let frames: number
    let fresh: number | undefined
    const ready = clip ? clips.made.get(base) : undefined
    if (still) frames = 1
    else if (ready && ready.stamp === clipStamp) {
      // made for an earlier shot of this export, from the same untouched file
      if (made) baseOut = ready.file
      else await sameFile(ready.file, out)
      frames = ready.frames
    } else if (clip || raw) {
      frames = await conform(tools, (clip ?? raw)!, baseOut, this.s.stage, fps, true, enc, until)
      fresh = frames
    } else {
      const res = await this.deps.renderer.render(this.sceneUrl(item.id), baseOut, {
        tools,
        size: this.s.stage,
        fps,
        full: true,
        encoder: enc,
        isStale: () => stopped() || this.s.scenes[item.id]?.hash !== item.hash,
        onProgress: x => step(made ? x / 2 : x)
      })
      if (!('frames' in res)) return false
      frames = res.frames
    }
    if (made) {
      // A replacement can keep a layer's size and time. Check its bytes against the displayed render,
      // and don't keep the shot if the file changes while the compositor reads it.
      const files: Record<string, string> = {}
      const inputs = new Map<string, { stamp: string; sum: string }>()
      const layers: object[] = []
      for (const op of p.ops ?? []) {
        if (op.op !== 'layer') continue
        const file = absOf(this.folder, op.file)
        files[op.id!] = file
        let input = inputs.get(file)
        if (!input) {
          const before = this.sourceVersion(file)
          if (!before) return false
          input = { stamp: before.stamp, sum: await this.sourceDigest(file, stopped) }
          inputs.set(file, input)
        }
        layers.push({ ...op, file: input.sum })
      }
      const changed = () => [...inputs].some(([file, input]) => this.sourceVersion(file)?.stamp !== input.stamp)
      // The plan can lose its last layer before the watcher updates the scene hash.
      if (changed()) return 'touched'
      if (this.madeHash(base, p, layers) !== item.hash) return false
      const n = await compose(tools, out, {
        base: still ? clip! : baseOut,
        scene: rangeOf(p, spec),
        files,
        stage: this.s.stage,
        fps,
        full: true,
        encoder: enc,
        isStale: () => stopped() || this.s.scenes[item.id]?.hash !== item.hash,
        onProgress: x => step(0.5 + x / 2)
      })
      if (n === 'stale') return false
      if (changed()) return 'touched'
      frames = n
    }
    // The source may have changed while FFmpeg was reading it.
    if (clip && this.sourceVersion(clip)?.stamp !== clipStamp) return 'touched'
    // the export's next shot of this clip takes the file made here, now that its source is known to have stayed put
    if (clip && clipStamp && fresh !== undefined) clips.made.set(base, { file: baseOut, frames: fresh, stamp: clipStamp })
    // the Cut's timing is the render's: a shot that came out another length can't stand in for it
    return frames === (until ?? r.frames)
  }

  /**
   * A Cut's file, for a copy the person saves: one in this production's cuts folder (a Working Cut held on screen
   * while a newer one waits too, for as long as it's there). Null for anything else.
   */
  cutFileFor(file: string): string | null {
    const name = basename(String(file))
    if (!/^cut-\w+\.mp4$/.test(name)) return null
    const f = join(this.data, 'cuts', name)
    return existsSync(f) ? f : null
  }

  /**
   * Takes away Cuts nothing shows any more (a plan's every change made one: a production of 62 clips had about
   * 1 GB of them after one plan) and the pieces of renders that are gone. A file a minute old or newer is left,
   * since a rebuild of the other Cut may have just made it, and so is the one the window is still playing.
   */
  private tidy(): void {
    const old = (f: string) => {
      try {
        // the file system's clock, not the production's
        return Date.now() - statSync(f).mtimeMs > 60_000
      } catch {
        return false
      }
    }
    const shown = new Set([this.s.cuts.working?.file, this.s.cuts.approved?.file, ...this.s.passes.map(p => p.file)].filter((x): x is string => !!x).map(f => basename(f)))
    if (this.watched) shown.add(this.watched)
    const cuts = join(this.data, 'cuts')
    // a file something still has open (Windows refuses to delete it) stays until a later tidy: never fail the Cut over it
    const remove = (f: string, recursive = false) => {
      try {
        // no wait before it gives up on an open file: the whole app, the players' files with it, would wait too
        rmSync(f, { force: true, recursive, retryDelay: 0 })
      } catch {
        /* next time */
      }
    }
    for (const f of safeList(cuts)) if (/^cut-\w+\.mp4$/.test(f) && !shown.has(f) && old(join(cuts, f))) remove(join(cuts, f))
    const renders = new Set(Object.values(this.s.scenes).flatMap(sc => sc.renders.map(r => basename(r.file, '.mp4'))))
    for (const p of this.s.passes) for (const i of p.items) renders.add(`${i.id}-${i.hash}`)
    const parts = join(this.data, 'parts')
    for (const f of safeList(parts)) {
      // a piece is named by the render (or for a crossfade, both renders) it was cut from
      const live = [...renders].some(r => f.startsWith(r + '_') || f.startsWith(r + '.') || f.startsWith(`x_${r}_`) || f.includes(`_${r}_`))
      if (!live && old(join(parts, f))) remove(join(parts, f), true)
    }
  }

  /**
   * The Working Cuts made before this one, newest last (a few, in memory): a window may still be showing one while
   * a newer one waits, and what the person does there applies to what they saw, not to the newer Cut.
   */
  private earlier: CutState[] = []

  private remember(c: CutState): void {
    const kept = [...this.earlier.filter(x => x.key !== c.key), c]
    // the Cut a window still shows stays, its export and marks name it however many newer edits arrive; it goes
    // once the window shows another
    const shown = (x: CutState) => !!this.watched && !!x.file && basename(x.file) === this.watched
    while (kept.length > 6) {
      const i = kept.findIndex(x => !shown(x))
      if (i < 0) break
      kept.splice(i, 1)
    }
    this.earlier = kept
  }

  private sourceVersion(file: string) {
    try {
      const s = statSync(file, { bigint: true })
      // same file = dev:ino:size; a metadata-only touch (chmod, xattr) moves the stamp without changing the content
      return s.isFile() ? { same: `${s.dev}:${s.ino}:${s.size}`, stamp: `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` } : null
    } catch {
      return null
    }
  }

  private async sourceDigest(file: string, stopped?: () => boolean) {
    const hash = createHash('sha1')
    for await (const chunk of createReadStream(file)) {
      if (stopped?.()) throw new Error('stopped')
      hash.update(chunk)
    }
    return hash.digest('hex')
  }

  /**
   * What a Cut's sound is, by the content of every file it mixes and every mix setting, never their paths nor the
   * packets an FFmpeg build encoded them into: a moved folder or an upgraded FFmpeg keeps it, a changed or missing
   * sound file does not. Null when a source file is gone; 'unstable' when a source was being replaced while it
   * was read, or is there but can no longer be read (both retryable, unlike a missing file).
   */
  private async audioIdentity(music: string | null, musicIn: number, mix: Mix, fps: number) {
    // A video can supply a sound. Stream each distinct file once, without the size/mtime-only scene cache.
    const sums = new Map<string, string>()
    const versions = new Map<string, { same: string; stamp: string }>()
    for (const file of new Set([music, ...(mix.clips ?? []).map(c => c.file)])) {
      if (file === null) continue
      const before = this.sourceVersion(file)
      if (!before) return null
      versions.set(file, before)
      let sum: string
      try {
        sum = await this.sourceDigest(file)
      } catch {
        // The stat read the file a moment ago, so it is there: a failed read is a lock or a file being written,
        // which a retry can still read. That is not a missing source.
        return 'unstable'
      }
      sums.set(file, sum)
    }
    const status = async (): Promise<'same' | 'changed' | 'unavailable' | 'unstable'> => {
      for (const [file, before] of versions) {
        const current = this.sourceVersion(file)
        if (!current) return 'unavailable'
        if (current.stamp === before.stamp) continue
        // A same-size replacement can keep the inode and timestamps: compare the bytes before calling it changed, so
        // a metadata-only touch (chmod, xattr) is not a changed soundtrack while a replaced file still is.
        if (current.same !== before.same) return 'changed'
        let sum: string
        try {
          sum = await this.sourceDigest(file)
        } catch {
          // The stat read the file a moment ago, so it is there: a failed read is a lock or a file being written,
          // which a retry can still read. That is not a missing source.
          return 'unstable'
        }
        if (sum !== sums.get(file)) return 'changed'
        versions.set(file, current)
      }
      return 'same'
    }
    const drift = await status()
    if (drift === 'unavailable') return null
    if (drift === 'changed' || drift === 'unstable') return 'unstable'
    const clips = (mix.clips ?? []).map(c => [sums.get(c.file), c.start, c.in ?? null, c.out ?? null, c.gain ?? null, c.fadeIn ?? null, c.fadeOut ?? null])
    const identity = createHash('sha1')
      // without music the start offset is ignored by assemble and never stored on the Cut; it must not change the identity
      .update(JSON.stringify([!!music, music ? sums.get(music) : '', music ? musicIn : 0, fps, mix.musicGain ?? null, mix.musicFadeIn ?? null, mix.musicFadeOut ?? null, clips]))
      .digest('hex')
    return { identity, status }
  }

  /**
   * The number of the Cut `key`: the one it was given before (an undo brings the same cut back under its own number),
   * else the next for a Working Cut. An Approved Cut no Working Cut was has none.
   */
  private versionOf(kind: 'working' | 'approved', key: string): number | undefined {
    const known = this.s.cutNumbers?.[key]
    if (known || kind === 'approved') return known
    const next = (this.s.seq.cut = (this.s.seq.cut ?? 0) + 1)
    this.s.cutNumbers = Object.fromEntries([...Object.entries(this.s.cutNumbers ?? {}), [key, next]].slice(-MAX_CUT_NUMBERS))
    const { approved } = this.s.cuts
    if (approved?.key === key) approved.version = next
    return next
  }

  /** The Cut a window shows: by id, or a Working Cut that was replaced while the window kept showing it (by its key). */
  private cutSeen(id: string | undefined, key: string | undefined): CutState | Pass | undefined {
    const c = this.cutById(id)
    if (id !== 'working' || !key || c?.key === key) return c
    // one no longer kept is gone: never the newer one in its place
    const old = this.earlier.find(x => x.key === key)
    return old?.file && existsSync(old.file) ? old : undefined
  }

  cutById(id: string | undefined): CutState | Pass | undefined {
    return id === 'working' || id === 'approved' ? this.s.cuts[id] : this.s.passes.find(p => p.id === id)
  }

  private cutName(id: string): string {
    return id === 'working' ? 'the Working Cut' : id === 'approved' ? 'the Approved Cut' : (this.s.passes.find(p => p.id === id)?.name ?? id)
  }

  approveScene(id: string, hash: string): boolean {
    const sc = this.s.scenes[id]
    const r = sc?.renders.find(x => x.hash === hash)
    if (!r) return false
    sc.approved = hash
    this.log(`approved ${id} v${r.version}`)
    this.push()
    void this.rebuild('approved').catch(e => this.log('Approved Cut failed: ' + (e as Error).message))
    return true
  }

  /**
   * Approves the Working Cut as it plays now: every shot's render in it becomes that shot's approved one, so the
   * Approved Cut is this cut. Shots the cut shows from an older render (their files moved on) are approved as shown.
   */
  /**
   * Approves every shot as the window shows the Working Cut: `key` names the one the person watched, which may be one
   * a newer Working Cut replaced while it played (that one waits behind Load), never the unseen newer one.
   */
  approveCut(key?: string): number {
    const seen = this.cutSeen('working', key)
    // the cut the person watched is no longer kept: never approve the newer one in its place
    if (!seen) throw new EditError(t('That cut is gone now. Show the newer cut, then approve it.'))
    const items = seen.items ?? []
    let n = 0
    for (const it of items) {
      const sc = this.s.scenes[it.id]
      if (!sc || it.broken || !sc.renders.some(r => r.hash === it.hash) || sc.approved === it.hash) continue
      sc.approved = it.hash
      n++
    }
    if (!n) return 0
    this.log(n === 1 ? 'approved the Working Cut (1 shot changed)' : `approved the Working Cut (${n} shots changed)`)
    this.push()
    void this.rebuild('approved').catch(e => this.log('Approved Cut failed: ' + (e as Error).message))
    return n
  }

  savePass(name: string, auto?: { when: 'before' | 'after'; batch: string }, cut?: CutState): Pass | null {
    const w = cut ?? this.s.cuts.working
    if (!w?.items?.length || !w.key) return null
    const id = `P-${++this.s.seq.pass}`
    const p: Pass = { ...w, id, name: name || `Pass ${this.s.seq.pass}`, at: this.now(), ...(auto ? { auto: auto.when, batch: auto.batch } : {}) }
    this.s.passes.push(p)
    if (auto) {
      // only Studio's own passes are cleared, oldest first; a pass the person saved stays
      const autos = this.s.passes.filter(x => x.auto)
      const drop = new Set(autos.slice(0, Math.max(0, autos.length - AUTO_PASSES)).map(x => x.id))
      if (drop.size) this.s.passes = this.s.passes.filter(x => !drop.has(x.id))
    }
    this.log(auto ? `kept the cut ${auto.when} ${auto.batch} as a pass` : `saved ${p.name}`)
    this.push()
    return p
  }

  /**
   * The cut the person was watching when a batch went out (the one its changes were made on, which a newer Working
   * Cut may have replaced since), kept to compare with what comes back; once per cut: two batches sent on one cut
   * share it. One no longer kept is never stood in for by the newest.
   */
  private passBefore(batch: string, seenKey: string | undefined): void {
    const w = seenKey ? this.cutSeen('working', seenKey) : this.s.cuts.working
    // a cut gone from memory may still be kept as a pass: that exact cut, never a newer stand-in
    const key = w?.key ?? (seenKey && this.s.passes.some(x => x.key === seenKey) ? seenKey : undefined)
    // a batch sent on no cut at all has no before to compare an after with: queueing it would give it an orphan
    // "after" pass once a cut is kept, and take one of the twenty auto-pass slots for nothing
    if (!key) return
    this.awaitAfter(batch)
    const last = [...this.s.passes].reverse().find(x => x.key === key)
    if (last) (last.beforeFor ??= []).push(batch)
    else if (w) this.savePass(`Before ${batch}`, { when: 'before', batch }, w)
  }

  /**
   * A batch now waits for its "after", from what the film is made of now: the plan and every scene's source, not the
   * cut on screen, which may still be rendering an earlier change.
   */
  private awaitAfter(batch: string): void {
    if (!this.s.after?.includes(batch)) (this.s.after ??= []).push(batch)
    ;(this.s.afterFrom ??= {})[batch] = this.madeOf()
  }

  private madeOf(): string {
    const scenes = Object.values(this.s.scenes)
      .map(sc => `${sc.id}:${sc.hash}`)
      .sort()
      .join(',')
    return createHash('sha1').update(`${this.planVersion()}|${scenes}|${this.musicStamps(this.plan())}`).digest('hex').slice(0, 12)
  }

  /** The music's and every sound's file as it is now: a new mix saved over one is a new Working Cut. */
  private musicStamps(plan: Plan): string {
    return [musicStamp(this.musicFile(plan)), ...(plan.audio ?? []).map(c => musicStamp(absOf(this.folder, c.file)))].join(' ')
  }

  /**
   * Once every note of a batch is closed and the Working Cut has settled (nothing rendering, nothing waiting), that
   * cut is kept as the batch's "after" pass, unless the agent changed nothing on the picture.
   */
  private passAfter(): void {
    if (!this.s.after?.length || this.job || this.queue.length || this.building.working?.run) return
    const w = this.s.cuts.working
    let changed = false
    for (const batch of [...this.s.after]) {
      const notes = this.s.notes.filter(n => n.batch === batch)
      if (notes.some(n => n.status !== 'done')) continue
      this.s.after = this.s.after.filter(x => x !== batch)
      const from = this.s.afterFrom?.[batch]
      if (this.s.afterFrom) delete this.s.afterFrom[batch]
      changed = true
      if (!w?.key) continue
      // the agent changed nothing on the picture: no after (nor one that only shows a change made before it went out
      // and still rendering then)
      if (beforePassOf(this.s.passes, batch)?.key === w.key || from === this.madeOf()) continue
      // a cut already kept (another batch closed on it too) is this batch's after as well
      const kept = [...this.s.passes].reverse().find(x => x.key === w.key)
      if (kept) {
        if (!kept.afterFor?.includes(batch)) (kept.afterFor ??= []).push(batch)
      } else this.savePass(`After ${batch}`, { when: 'after', batch })
    }
    if (!this.s.after.length) delete this.s.afterFrom
    // saved here, whoever called: a failed rebuild runs this with no push of its own
    if (changed) this.push()
  }

  async peaksOf(cutId: string): Promise<number[]> {
    const c = this.cutById(cutId)
    const tools = this.deps.tools()
    if (!c?.file || !c.key || !tools) return []
    if (!this.peakCache.has(c.key)) this.peakCache.set(c.key, peaks(tools, c.file, c.frames ?? 0, c.fps ?? STUDIO_FPS).catch(() => []))
    return this.peakCache.get(c.key)!
  }

  // ---- frames

  private keepFrame(buf: Buffer, ext = '.png'): string {
    const sha = createHash('sha1').update(buf).digest('hex').slice(0, 12)
    const f = join(this.data, 'frames', sha + ext)
    if (!existsSync(f)) writeFileSync(f, buf)
    return f
  }

  async holdFrame(t: number): Promise<{ frame: string; version: number | undefined }> {
    const [buf] = await this.shots(this.s.stage.scene, [t], {})
    return { frame: this.keepFrame(buf), version: this.s.scenes[this.s.stage.scene ?? '']?.version }
  }

  /** A shelf picture, or a clip's frame at `t` seconds, kept in the production with what the person drew laid over it. */
  private async assetFrame(e: ShelfItem, t: number | undefined, tag: string, overlay?: string, size?: { w: number; h: number }): Promise<string | null> {
    const tools = this.deps.tools()
    if (!tools) return null
    const tmp = join(this.data, 'frames', `tmp-${tag}.png`)
    try {
      if (t !== undefined) {
        const [buf] = await clipFrames(tools, e.file, [t], { size: size ?? this.s.stage })
        if (!buf) return null
        writeFileSync(tmp, buf)
      } else copyFileSync(e.file, tmp)
      return await this.withOverlay(tools, tmp, tag, overlay)
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  /** A frame on disk kept in the production, with a drawing (a PNG, base64) laid over it when there's one. */
  private async withOverlay(tools: Tools, frame: string, tag: string, overlay?: string): Promise<string> {
    const over = typeof overlay === 'string' && overlay.length < 12_000_000 ? Buffer.from(overlay, 'base64') : null
    const png = over && over.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    const tmpOver = join(this.data, 'frames', `tmp-${tag}-over.png`)
    const tmpOut = join(this.data, 'frames', `tmp-${tag}-marked.png`)
    try {
      if (png) {
        writeFileSync(tmpOver, over)
        // the frame stays as it is when the drawing can't be laid on it: the mark's words still say where
        const marked = await drawOver(tools, frame, tmpOver, tmpOut).catch(() => null)
        if (marked) return this.keepFrame(readFileSync(marked))
      }
      return this.keepFrame(readFileSync(frame))
    } finally {
      for (const x of [tmpOver, tmpOut]) rmSync(x, { force: true })
    }
  }

  /** A Cut's frame kept in the production, with what the person drew laid over it when there's a drawing (a PNG, base64). */
  private async cutFrame(c: CutState, f: number, tag: string, overlay?: string): Promise<string> {
    const tools = this.deps.tools()
    if (!tools || !c.file) throw new Error('that Cut is not ready')
    const tmp = join(this.data, 'frames', `tmp-${tag}.png`)
    await frameOf(tools, c.file, f, tmp, c.fps ?? STUDIO_FPS)
    try {
      return await this.withOverlay(tools, tmp, tag, overlay)
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  /**
   * Scene-local frames for an agent to look at: a scene's own frames at scene-local seconds (`at_s`) or 0-based frames
   * (`frame`) at the Cut's rate, from its own clip or page at the production's full size. Read-only: never moves the Stage.
   */
  private async sceneFrames(a: Record<string, unknown>): Promise<{ scene: string; version: number; fps: number; seconds?: number; frames: object[]; images: Image[] }> {
    const id = typeof a.scene === 'string' ? a.scene.trim() : ''
    if (!id) throw new Error('scene is a scene id from the plan')
    const plan = this.plan()
    const sc = plan.scenes.find(x => x.id === id)
    if (!sc) throw new Error(`no scene ${id} in the plan; studio_plan lists the scenes`)
    if (a.frame !== undefined && a.at_s !== undefined) throw new Error('give at_s or frame, not both')
    const nums = (v: unknown, what: string, whole = false) => {
      const list = Array.isArray(v) ? v : [v]
      if (!list.length || list.length > 12 || list.some(x => typeof x !== 'number' || !Number.isFinite(x) || x < 0 || (whole && !Number.isInteger(x)))) {
        throw new Error(`${what} is ${whole ? 'a whole frame number' : 'seconds into the scene'}, 0 or more${Array.isArray(v) ? ', up to 12' : ''}`)
      }
      return list as number[]
    }
    const fps = this.fps(plan)
    let reqs: { frame: number; t: number }[]
    if (a.frame !== undefined) reqs = nums(a.frame, 'frame', true).map(f => ({ frame: f, t: +((f / fps).toFixed(6)) }))
    else if (a.at_s !== undefined) reqs = nums(a.at_s, 'at_s').map(t => ({ frame: Math.floor(t * fps + 1e-6), t }))
    else throw new Error('scene frames: give at_s (seconds into the scene) or frame (0-based frame in the scene)')
    const version = this.s.scenes[id]?.version ?? 0
    const whole = wholeScene(sc)
    const offset = whole ? 0 : secondsOf(sc.in ?? { value: 0, rate: 1 })
    const cur = this.s.scenes[id]
    const r = cur?.renders.at(-1)
    // only a render of the scene as it is now tells its length; a stale one (the scene was edited, its render not
    // redone yet) would refuse frames the Cut already plays
    const renderDur = r && r.frames && r.hash === cur?.hash ? r.frames / (r.fps ?? fps) : undefined
    const length = (() => {
      if (whole) return renderDur ?? (sc.out ? secondsOf(sc.out) - secondsOf(sc.in ?? { value: 0, rate: 1 }) : undefined)
      const sourceDur = renderDur ?? (this.isClip(id, plan) ? (this.secondsOf(this.clipFile(id, plan) ?? '') ?? undefined) : undefined)
      const out = sc.out ? secondsOf(sc.out) : undefined
      const inS = secondsOf(sc.in ?? { value: 0, rate: 1 })
      return sourceDur !== undefined ? Math.min(sourceDur, out ?? sourceDur) - inS : out !== undefined ? out - inS : undefined
    })()
    // only a positive length bounds the scene: a hand-edited in >= out or a shorter clip must not refuse every frame
    if (length !== undefined && length > 0 && reqs.some(x => x.t > length - 1e-6)) {
      throw new Error(`scene ${id} is ${+length.toFixed(2)} s long; at_s and frame must be inside it`)
    }
    const shots = await this.shots(id, reqs.map(x => offset + x.t), { jpeg: true })
    return {
      scene: id,
      version,
      fps,
      // the scene's own length, which at_s and frame are held to: a trimmed scene is shorter than its render
      ...(renderDur !== undefined ? { seconds: +(length !== undefined && length > 0 ? length : renderDur).toFixed(4) } : {}),
      frames: reqs.map(x => ({ scene: id, version, frame: x.frame, time_s: +x.t.toFixed(4) })),
      images: shots.map((buf, i) => ({
        caption: `scene ${id} v${version} at ${reqs[i].t.toFixed(2)} s (frame ${reqs[i].frame} at ${+fps.toFixed(3)} fps)`,
        b64: buf.toString('base64'),
        mime: 'image/jpeg'
      }))
    }
  }

  /**
   * Frames of a Cut for an agent to look at: at given seconds, each from its scene's own files at the
   * production's full size where those are what the Cut shows (else the Cut's own frame), or a contact sheet of
   * a stretch, from the Cut itself.
   */
  async framesFor(a: Record<string, unknown>): Promise<{ cut?: string; cut_version?: number; scene?: string; version?: number; fps: number; seconds?: number; frames: object[]; images: Image[] }> {
    if (a.scene !== undefined) return this.sceneFrames(a)
    if (a.frame !== undefined) throw new Error('frame needs scene: give scene with frame, or at_s/from_s for the Cut')
    const id = typeof a.cut === 'string' && a.cut.trim() ? a.cut.trim() : 'working'
    const pass = this.s.passes.find(p => p.id === id || p.name === id)
    const c = pass ?? this.cutById(id)
    const name = this.cutName(pass ? pass.id : id)
    // a Working or Approved Cut that isn't made yet isn't an unknown name: it just isn't assembled
    if (!c && (id === 'working' || id === 'approved')) {
      // without FFmpeg it could never assemble, so the tool is the blocker, not the waiting
      if (!this.deps.tools()) throw new Error('Studio needs FFmpeg for that')
      throw new Error(`${name} isn't assembled yet`)
    }
    if (!c) throw new Error(`no Cut called ${id}: working, approved, or a saved pass by its name`)
    const tools = this.deps.tools()
    if (!tools) throw new Error('Studio needs FFmpeg for that')
    if (!c.file || !c.frames || !c.starts) throw new Error(`${name} isn't assembled yet`)
    const fps = c.fps ?? STUDIO_FPS
    const len = c.frames / fps
    const frameAt = (t: number) => Math.max(0, Math.min(c.frames! - 1, Math.floor(t * fps + 1e-6)))
    const where = (f: number) => {
      const at = itemAt(c, f)
      if (!at) return { frame: f, time_s: +(f / fps).toFixed(4) }
      const { item, offset } = at
      return { frame: f, time_s: +(f / fps).toFixed(4), scene: item.id, version: item.version, scene_s: +((item.in + offset) / fps).toFixed(4), ...(offset < item.xfadeIn ? { crossfade: true } : {}) }
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    if (a.at_s !== undefined) {
      const times = (Array.isArray(a.at_s) ? a.at_s : [a.at_s]).map(num)
      if (!times.length || times.length > 12 || times.some(t => t === undefined || t < 0)) throw new Error('at_s is a time in the Cut in seconds, or a list of at most 12')
      const frames: object[] = []
      const images: Image[] = []
      for (const t of times as number[]) {
        const f = frameAt(t)
        const w = where(f)
        const at = itemAt(c, f)
        const sc = at ? this.s.scenes[at.item.id] : undefined
        // the scene's own files are the Cut's only while they're the render it shows; a crossfade's frame is the Cut's
        // (a scene Studio made has no file bigger than the Cut's)
        const planned = at ? this.plan().scenes.find(x => x.id === at.item.id) : undefined
        const own = a.full !== false && at && !('crossfade' in w) && sc?.hash === at.item.hash && !(planned && composes(planned))
        let buf: Buffer | undefined
        if (own) buf = (await this.shots(at.item.id, [(at.item.in + at.offset) / fps], { jpeg: true }).catch(() => []))[0]
        const shot = !!buf
        const from = shot ? `from ${at!.item.id}'s own ${this.isClip(at!.item.id) ? 'clip' : 'scene'} at ${this.s.stage.w}×${this.s.stage.h}` : `from the Cut at its preview size`
        if (!buf) {
          const tmp = join(this.data, 'frames', `tmp-look-${f}.png`)
          buf = readFileSync(await frameOf(tools, c.file, f, tmp, fps))
          rmSync(tmp, { force: true })
        }
        frames.push({ ...w, picture: from })
        images.push({ caption: `${name} at ${w.time_s.toFixed(2)} s (frame ${f} at ${+fps.toFixed(3)} fps)${'scene' in w ? `: ${w.scene} v${w.version}, ${w.scene_s.toFixed(2)} s into it${'crossfade' in w ? ', in the crossfade' : ''}` : ''}, ${from}`, b64: buf.toString('base64'), mime: shot ? 'image/jpeg' : 'image/png' })
      }
      return { cut: name, cut_version: c.version, fps, seconds: +len.toFixed(4), frames, images }
    }
    const from = Math.max(0, num(a.from_s) ?? 0)
    const to = Math.min(len, num(a.to_s) ?? len)
    if (!(to > from)) throw new Error(`from_s and to_s are a stretch of ${name} in seconds (it is ${len.toFixed(2)} s long)`)
    const count = Math.round(num(a.count) ?? 12)
    if (count < 1 || count > 48) throw new Error('count is how many frames the contact sheet holds, 1 to 48')
    const fs = [...new Set(Array.from({ length: count }, (_, k) => frameAt(from + ((k + 0.5) * (to - from)) / count)))]
    const cols = fs.length <= 4 ? fs.length : fs.length <= 16 ? 4 : 6
    const sheet = await contactSheet(tools, c.file, fs, { cols, width: 320 })
    const frames = fs.map(where)
    return {
      cut: name,
      cut_version: c.version,
      fps,
      seconds: +len.toFixed(4),
      frames,
      images: [{ caption: `${name}, ${from.toFixed(2)}–${to.toFixed(2)} s: ${fs.length} frames, ${cols} across, left to right then down, at ${frames.map(x => x.time_s.toFixed(2)).join(', ')} s`, b64: sheet.toString('base64'), mime: 'image/jpeg' }]
    }
  }

  /** After a fix: the note's moment, the edges of the tweens near it and a few frames either side, as they look now. */
  private async checkFrames(n: Note): Promise<Image[]> {
    if (n.t == null || !n.scene) return []
    // the length of the note's own scene as it renders now (the Stage may be showing another, shorter one)
    const r = this.s.scenes[n.scene]?.renders.at(-1)
    const fps = r?.fps ?? this.fps()
    const dur = r?.frames ? r.frames / fps : this.s.stage.scene === n.scene && this.s.stage.dur ? this.s.stage.dur : 1e9
    const snap = (x: number) => Math.max(0, Math.min(dur - 1 / fps, Math.round(x * fps) / fps))
    const ts = [n.t]
    for (const [a, b] of n.moves || n.inside?.flatMap(i => i.moves) || []) if (b >= n.t - 1.5 && a <= n.t + 1.5) ts.push(a, b)
    ts.push(n.t - 10 / fps, n.t + 10 / fps)
    const uniq = [...new Set(ts.map(snap))].sort((x, y) => x - y).slice(0, 5)
    const shots = await this.shots(n.scene, uniq, { box: n.box, scale: 0.5, jpeg: true })
    return uniq.map((t, i) => ({
      caption: `now, ${n.scene} at ${t.toFixed(2)} s (frame ${Math.round(t * fps)})${t === snap(n.t!) ? ' = the frame of the note' : ''}`,
      b64: shots[i].toString('base64'),
      mime: 'image/jpeg'
    }))
  }

  private image(file: string | null | undefined, caption: string): Image[] {
    if (!file) return []
    try {
      return [{ caption, b64: readFileSync(file).toString('base64'), mime: /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png' }]
    } catch {
      return []
    }
  }

  private noteImages(n: Note): Image[] {
    if (n.marks && n.marks.length > 1) {
      // one picture per frame marked, each with the marks drawn on it, numbered as the note numbers them
      const seen = new Map<string, number[]>()
      for (const m of n.marks) if (m.frame) seen.set(m.frame, [...(seen.get(m.frame) ?? []), m.n])
      return [...seen].flatMap(([file, ns]) => {
        const m = n.marks!.find(x => x.n === ns[0])!
        const at = typeof m.t === 'number' ? ` at ${m.t.toFixed(2)} s${n.fps ? ` (frame ${clipFrame(m.t, n.fps)}, from 0)` : ''}` : ''
        return this.image(file, `${n.id}: the frame ${this.person} saw${at}, with mark${ns.length > 1 ? 's' : ''} ${ns.join(', ')} drawn in gold and numbered`)
      })
    }
    return [
      ...this.image(n.frame, `${n.id}: the frame ${this.person} saw (${describeAnchor(n)})${n.frame2 ? ', first frame of the range' : ''}${n.box ? ', the region outlined in red' : ''}${n.mark ? `, what ${this.person} marked drawn in gold` : ''}`),
      ...this.image(n.frame2, `${n.id}: last frame of the range`)
    ]
  }

  // ---- changes: decisions collected anywhere in the production and sent together, or at once

  pins(): Change[] {
    return this.s.changes.filter(c => c.kind === 'keep' && c.status === 'kept')
  }

  async addChange(b: {
    where: 'stage' | 'cut' | 'shelf' | 'source' | 'board' | 'film'
    kind?: ChangeKind
    /** where 'board': the beat's id. */
    beat?: string
    /** where 'source': the source's file as the sources list writes it, the seconds picked, and the scene it is for. */
    source?: string
    seconds?: [number, number]
    scene?: string
    text?: string
    t?: number
    box?: number[] | null
    object?: string | null
    moves?: number[][] | null
    inside?: Anchor['inside']
    cut?: string
    frame?: number
    range?: [number, number] | null
    track?: Track
    asset?: string
    /** where 'cut' or 'film': the key of the Cut the window shows, which may be one a newer Working Cut replaced. */
    cutKey?: string
    /** where 'cut': what the person marked on the held frame, and the same drawn as a transparent PNG (base64) at the frame's size. */
    mark?: unknown
    overlay?: string
    /** where 'shelf': several numbered marks, each at the moment of a clip it was drawn at, the first of each moment with the drawing of every mark there (a PNG, base64). */
    marks?: unknown
    /** where 'cut': the join picked, as the index of the shot after it. */
    join?: number
    now?: boolean
    to?: string
  }): Promise<Change> {
    const ch = await this.anchorFor(b)
    this.s.changes.unshift(ch)
    this.log(ch.kind === 'keep' ? `pinned ${describeAnchor(ch)}` : ch.kind === 'look' ? `parked ${describeAnchor(ch)}` : `change ${ch.id} added: ${describeAnchor(ch)}`)
    if (b.now && ch.kind === 'change' && ch.text) await this.submit([ch.id], b.to ?? null)
    this.push()
    return ch
  }

  /** A change anchored where it points (its frame drawn as it was seen), not yet among Your changes. */
  private async anchorFor(b: Parameters<Production['addChange']>[0]): Promise<Change> {
    const kind = b.kind ?? 'change'
    const ch: Change = { id: `C-${++this.s.seq.change}`, kind, text: (b.text ?? '').trim(), created: this.now(), status: statusFor(kind), track: b.track ?? 'picture' }
    if (b.where === 'film') {
      // the Working Cut the person had on screen (a newer one may wait behind it), else the newest; one the window
      // named that is gone keeps its key, so the before pass is that cut's kept pass or none, never a newer stand-in
      const c = b.cutKey ? this.cutSeen('working', b.cutKey) : this.cutById('working')
      Object.assign(ch, { seenIn: this.cutName('working'), cut: 'working', cutKey: c?.key ?? b.cutKey, ...(c?.version ? { cutVersion: c.version } : {}), film: true })
    } else if (b.where === 'cut') {
      const c = this.cutSeen(b.cut, b.cutKey)
      if (!c?.starts || !c.file) throw new Error('that Cut is not ready')
      let f0 = b.range?.[0] ?? b.frame ?? 0
      let f1 = b.range?.[1] ?? f0
      if (f1 < f0) [f0, f1] = [f1, f0]
      // a join: a few frames either side of where the shot after it starts (its crossfade when it has one)
      const j = b.join != null && b.join > 0 && b.join < c.items.length ? b.join : null
      if (j != null) {
        const at = c.starts[j]
        const reach = Math.max(3, c.items[j].xfadeIn)
        f0 = Math.max(0, at - reach)
        f1 = Math.min((c.frames ?? at + reach + 1) - 1, at + reach)
        ch.join = [c.items[j - 1].id, c.items[j].id]
      }
      const mark = j == null && f1 === f0 ? cleanMark(b.mark) : null
      if (mark) ch.mark = mark
      const parts = scenePartsOf(c, f0, f1)
      // the scene the range is mostly in names the change: a crossfade's few frames of the shot before shouldn't
      const first = parts.reduce<(typeof parts)[number] | undefined>((m, p) => (!m || p.to_frame - p.from_frame > m.to_frame - m.from_frame ? p : m), undefined)
      const fps = c.fps ?? STUDIO_FPS
      Object.assign(ch, {
        seenIn: this.cutName(b.cut!),
        cut: b.cut,
        cutKey: c.key,
        ...(c.version ? { cutVersion: c.version } : {}),
        cutFrames: [f0, f1],
        ...(fps !== STUDIO_FPS ? { fps } : {}),
        sceneParts: parts,
        scene: first?.scene,
        sceneVersion: first?.version,
        t: (first?.from_frame ?? 0) / fps
      })
      ch.frame = await this.cutFrame(c, f0, ch.id + 'a', mark ? b.overlay : undefined)
      if (f1 > f0) ch.frame2 = await this.cutFrame(c, f1, ch.id + 'b')
      if (ch.track === 'sound') {
        // the sounds the range covers, placed as this Cut plays them
        const hit = soundsIn(this.plan(), c, file => this.secondsOf(absOf(this.folder, file))).filter(x => x.to > f0 && x.from <= f1)
        if (hit.length) ch.sounds = hit.map(x => ({ ...(x.id ? { id: x.id } : {}), file: x.file, from_s: +(x.from / fps).toFixed(3), to_s: +(x.to / fps).toFixed(3) }))
      }
      if (ch.track === 'music') {
        ch.musicRange = [+(f0 / fps).toFixed(3), +((f1 + 1) / fps).toFixed(3)]
        ch.musicFile = this.musicFile()
        // and where that is in the song itself, which may be cut in later than its start
        const plan = this.plan()
        if (plan.music) {
          const at = plan.musicIn ?? 0
          ch.source = this.sourceAnchor(absOf(this.folder, plan.music), at + ch.musicRange[0], at + ch.musicRange[1])
        }
      }
    } else if (b.where === 'source') {
      const abs = b.source ? this.sourceForWindow(b.source) : null
      if (!abs) throw new Error('that source is no longer in the production')
      let [s0, s1] = b.seconds ?? [b.t ?? 0, b.t ?? 0]
      if (s1 < s0) [s0, s1] = [s1, s0]
      const scene = b.scene && this.plan().scenes.some(x => x.id === b.scene) ? b.scene : undefined
      Object.assign(ch, { seenIn: 'the sources', track: VIDEO_FILE.test(abs) ? 'picture' : 'music', source: this.sourceAnchor(abs, s0, s1, scene), scene })
      const tools = this.deps.tools()
      if (tools && VIDEO_FILE.test(abs)) {
        const shots = await clipFrames(tools, abs, s1 > s0 ? [s0, s1] : [s0], { size: this.s.stage, jpeg: true }).catch(() => [])
        ch.frame = shots[0] ? this.keepFrame(shots[0], '.jpg') : null
        if (shots[1]) ch.frame2 = this.keepFrame(shots[1], '.jpg')
      }
    } else if (b.where === 'board') {
      const beat = this.board().find(x => x.id === b.beat)
      if (!beat) throw new Error('that beat is no longer on the Board')
      const sc = beat.scene ? this.s.scenes[beat.scene] : undefined
      Object.assign(ch, { seenIn: 'the Board', beat: { id: beat.id, title: beat.title }, scene: sc ? beat.scene : undefined, sceneVersion: sc?.version })
      // what the beat looks like now: the middle of its scene's newest render, else its first picture from the shelf
      const r = sc?.renders.at(-1)
      const tools = this.deps.tools()
      if (r && tools) {
        const [shot] = await clipFrames(tools, r.file, [r.frames / this.fps() / 2], { size: this.s.stage, jpeg: true }).catch(() => [])
        if (shot) ch.frame = this.keepFrame(shot, '.jpg')
      }
      if (!ch.frame) {
        const ref = beat.refs?.map(slot => slotVersion(this.s.shelf.filter(x => x.slot === slot))).find(x => x && PICTURE.test(x.file))
        if (ref) ch.frame = ref.file
      }
    } else if (b.where === 'shelf') {
      const e = this.s.shelf.find(x => x.id === b.asset)
      if (!e) throw new Error('no such asset on the shelf')
      const timed = !PICTURE.test(e.file) && !AUDIO.test(e.kind)
      // the clip's own rate, so the frame the agent hears is the one the person saw (never the Cut's rate)
      const read = timed && VIDEO_FILE.test(e.file) ? this.probed(absOf(this.folder, e.file)) : null
      const rate = read?.rate ?? null
      // paused at the very end, the player sits past the last frame: the note is at the last frame they saw
      const moment = (t: unknown) => {
        if (!timed || typeof t !== 'number' || !(t >= 0)) return undefined
        return rate && read && read.s > 0 ? Math.min(t, frameTime(lastFrame(read.s, rate), rate)) : t
      }
      // FFmpeg's -ss drops every frame that starts before it, and the player parks mid-frame: the picture is taken a
      // quarter frame before the start of the frame the person saw, so it is that frame and never the next
      const grab = (t: number | undefined) => (t === undefined || !rate ? t : Math.max(0, (clipFrame(t, rate) - 0.25) / rate))
      // several marks: each on the moment it was drawn at, numbered in the order drawn
      const many = (Array.isArray(b.marks) ? b.marks : [])
        .slice(0, MAX_MARKS)
        .map(x => ({ n: (x as { n?: unknown })?.n, mark: cleanMark((x as { mark?: unknown })?.mark), t: moment((x as { t?: unknown })?.t), overlay: (x as { overlay?: unknown })?.overlay }))
        .filter((x): x is { n: unknown; mark: FrameMark; t: number | undefined; overlay: unknown } => !!x.mark)
      if (many.length > 1) {
        const frameOfMark = (t: number | undefined) => (t === undefined ? 'still' : rate ? String(clipFrame(t, rate)) : t.toFixed(3))
        const pictures = new Map<string, string | null>()
        const marks: ShelfMark[] = []
        for (const [i, m] of many.entries()) {
          const key = frameOfMark(m.t)
          if (!pictures.has(key)) {
            // the drawing of every mark at this moment comes with the first of them
            const overlay = typeof m.overlay === 'string' ? m.overlay : undefined
            const pic = await this.assetFrame(e, grab(m.t), `${ch.id}-${pictures.size + 1}`, overlay, { w: m.mark.w, h: m.mark.h }).catch(() => null)
            pictures.set(key, pic ?? (PICTURE.test(e.file) ? e.file : null))
          }
          // the numbers the person saw on the picture (a removed mark leaves its number unused), else the order drawn
          const n = Number.isInteger(m.n) && (m.n as number) >= 1 && (m.n as number) <= 99 && !marks.some(x => x.n === m.n) ? (m.n as number) : i + 1
          marks.push({ n: marks.some(x => x.n === n) ? Math.max(...marks.map(x => x.n)) + 1 : n, mark: m.mark, ...(m.t !== undefined ? { t: m.t } : {}), frame: pictures.get(key) ?? null })
        }
        Object.assign(ch, {
          seenIn: SEEN_ON_SHELF,
          track: b.track ?? 'picture',
          asset: { id: e.id, slot: e.slot, title: e.title, version: e.version, kind: e.kind, by: e.by },
          frame: marks[0].frame ?? null,
          mark: marks[0].mark,
          marks,
          ...(marks[0].t !== undefined ? { t: marks[0].t } : {}),
          ...(rate ? { fps: rate } : {})
        })
        return ch
      }
      const one = many[0]
      const mark = one ? one.mark : cleanMark(b.mark)
      if (one && typeof one.overlay === 'string') b = { ...b, overlay: one.overlay }
      const at = one ? one.t : moment(b.t)
      Object.assign(ch, {
        seenIn: SEEN_ON_SHELF,
        track: b.track ?? (AUDIO.test(e.kind) ? 'music' : 'picture'),
        asset: { id: e.id, slot: e.slot, title: e.title, version: e.version, kind: e.kind, by: e.by },
        frame: PICTURE.test(e.file) ? e.file : null,
        ...(at !== undefined ? { t: at } : {}),
        ...(rate ? { fps: rate } : {}),
        ...(mark ? { mark } : {})
      })
      // what the person marked on the picture, or the frame of a clip they stopped at, drawn as they saw it
      // a clip's frame is taken at the size the person marked it at (its own), so the drawing lands where they drew it
      if (mark || at !== undefined) ch.frame = (await this.assetFrame(e, grab(at), ch.id, mark ? b.overlay : undefined, mark ? { w: mark.w, h: mark.h } : undefined).catch(() => null)) ?? ch.frame
    } else {
      const sc = this.s.stage.scene ?? undefined
      const [buf] = await this.shots(sc, [b.t ?? 0], { box: b.box })
      Object.assign(ch, {
        seenIn: 'the live Stage',
        scene: sc,
        sceneVersion: sc ? this.s.scenes[sc]?.version : undefined,
        sceneHash: sc ? this.s.scenes[sc]?.hash : undefined,
        t: b.t ?? 0,
        box: b.box ?? null,
        object: b.object ?? null,
        moves: b.moves ?? null,
        inside: b.inside ?? null,
        frame: this.keepFrame(buf)
      })
    }
    return ch
  }

  editChange(id: string, o: { text?: string; kind?: ChangeKind }): Change | null {
    const c = this.s.changes.find(x => x.id === id)
    if (!c || c.status === 'sent') return null
    if (o.text !== undefined) c.text = o.text
    if (o.kind) {
      c.kind = o.kind
      c.status = statusFor(o.kind)
    }
    this.push()
    return c
  }

  removeChange(id: string): void {
    const c = this.s.changes.find(x => x.id === id)
    if (!c || c.status === 'sent') return
    this.s.changes = this.s.changes.filter(x => x !== c)
    if (c.kind === 'keep') this.log(`unpinned ${describeAnchor(c)}`)
    this.push()
  }

  /**
   * Who a batch that names nobody can go to (a phone's Send all), the best first: the agents Studio can wake, else the
   * ones still here, the one heard from last before the others (a bot that joined again under a new id, say).
   */
  private agentsToSendTo(): string[] {
    const here = Object.values(this.s.agents)
      .sort((a, b) => b.lastCall - a.lastCall)
      .map(a => ({ id: a.id, c: this.deps.reach.capabilities(a) }))
      .filter(x => !x.c.gone)
    const live = here.filter(x => x.c.live)
    return (live.length ? live : here.slice(0, 1)).map(x => x.id)
  }

  /** Sends the given drafts (default: all with words) as one batch: one note each, one poke for all. */
  async submit(ids: string[] | null, named: string | null): Promise<string | null> {
    const [to = null, ...others] = named ? [named] : this.agentsToSendTo()
    const list = this.s.changes.filter(c => (!ids || ids.includes(c.id)) && c.kind === 'change' && c.status === 'draft' && c.text.trim())
    if (!list.length) return null
    const batch = `B-${++this.s.seq.batch}`
    const notes: Note[] = []
    for (const ch of [...list].reverse()) {
      const { id, kind: _k, status: _s, created: _c, text, note: _n, batch: _b, ...anchor } = ch
      const n: Note = { ...anchor, id: `N-${++this.s.seq.note}`, batch, change: id, text, to, created: this.now(), status: 'sent' }
      this.s.notes.unshift(n)
      ch.status = 'sent'
      ch.note = n.id
      ch.batch = batch
      notes.push(n)
    }
    this.log(`${batch} sent: ${notes.length} change${notes.length > 1 ? 's' : ''}`)
    // the cut those changes were made on, as the window showed it
    this.passBefore(batch, notes.find(n => n.cut === 'working' && n.cutKey)?.cutKey)
    // kept before it goes out: an agent never hears of notes a stop here would lose
    this.push()
    let reached = await this.deliver(notes)
    // nobody was named, so one that couldn't be woken (its chat was deleted, say) doesn't hold it up
    for (const other of others) {
      if (reached) break
      for (const n of notes) Object.assign(n, { to: other, pokes: 0 })
      reached = await this.deliver(notes)
    }
    // none could be: it waits for the first, who gets it on its next check
    if (!reached && others.length) for (const n of notes) Object.assign(n, { to, delivery: `queued: ${this.s.agents[to!]?.name ?? 'the agent'} gets it when it next checks` })
    this.push()
    return batch
  }

  /** Tells the notes' agent about them; true when it was woken. */
  private async deliver(ns: Note[], answer?: string): Promise<boolean> {
    const n = ns[0]
    if (!n) return false
    const set = (d: string) => (ns.forEach(x => (x.delivery = d)), false)
    let reached = false
    const a = n.to ? this.s.agents[n.to] : undefined
    if (!a) return set('waiting for an agent to be picked')
    const caps = this.deps.reach.capabilities(a)
    if (caps.gone) return set(`waiting: ${a.name}'s session ended; it goes to the next ${a.name} that joins`)
    const [notes, ack, reply] = a.kind === 'hermes' ? ['conduit_studio with action notes', 'action ack', 'action reply'] : ['studio_notes', 'studio_ack', 'studio_reply']
    const text =
      answer !== undefined
        ? `CollaborativeIA Studio: ${this.person} answered on ${n.id} in "${this.s.title}": "${answer.slice(0, 200)}". Call ${notes} to read the whole thread with its frame, then answer with ${reply} or make the change and close it with ${ack}.${this.stillOpen(a.id, ns)}`
        : `CollaborativeIA Studio: ${this.person} sent ${ns.length} change${ns.length > 1 ? 's' : ''} together on "${this.s.title}" (${n.batch ?? n.id}): ${ns
            .map(x => `${x.id} "${x.text.slice(0, 90)}"`)
            .join('; ')}. Call ${notes} to get them with their frames, exact ranges and what is pinned. Treat them as one set: work out how they affect each other first, then make them, keep everything pinned, and close each with ${ack}. ${roomTalk(a) ? `Ask or answer about a note on its thread with ${reply}, and don't repeat it here (${ack} already shows what you did); anything about the whole film, just say here: ${this.person} reads this ${a.chat ? 'chat' : 'conversation'} in Studio.` : `${cap(this.person)} reads Studio, not your chat: ask or answer there with ${reply}.`}${this.stillOpen(a.id, ns)}`
    if (caps.live) {
      // the Room's conversation with an agent Studio runs shows what Studio sent it, in a line: each answer, a batch once (not again on a re-poke),
      // before the poke: Claude's poke resolves on its first words, which belong under this line
      const shown = roomTalk(a) === 'stream' && (answer !== undefined || ns.some(x => !x.pokes))
      if (shown) this.chatLine(a.id, 'studio', answer !== undefined ? `You answered on ${n.id}` : `Sent ${n.batch ?? n.id}: ${ns.length} change${ns.length > 1 ? 's' : ''}`)
      let r: { ok: boolean; why?: string }
      try {
        r = await this.deps.reach.poke(a, text)
      } catch (e) {
        r = { ok: false, why: pokeReason(e) }
      }
      ns.forEach(x => (x.pokes = (x.pokes || 0) + 1))
      reached = r.ok
      set(r.ok ? 'sent to the session' : `queued (${r.why}); the agent gets it when it next checks`)
      if (shown && !r.ok) this.chatLine(a.id, 'studio', `Not delivered yet: ${r.why}. ${a.name} gets it when it next checks.`)
    } else set(`queued: ${caps.why || `${a.name} gets it when it next checks`}`)
    this.log(`${n.batch ?? n.id} to ${a.name}: ${n.delivery}`)
    return reached
  }

  /** Notes sent to this agent earlier and never closed (a poke that didn't reach it, say): named too, so none is left open. */
  private stillOpen(agentId: string, ns: Note[]): string {
    const sent = new Set(ns.map(x => x.id))
    const older = this.s.notes.filter(x => x.to === agentId && x.status !== 'done' && !sent.has(x.id)).reverse()
    if (!older.length) return ''
    return ` Still open from before: ${older.map(x => `${x.id} "${x.text.slice(0, 60)}"`).join('; ')}. The same call returns them; close each once it is handled.`
  }

  /** One more poke for a batch nobody opened in two minutes while its agent sat idle. */
  async repoke(): Promise<void> {
    const seen = new Set<string>()
    for (const n of this.s.notes) {
      if (n.status !== 'sent' || n.opened || (n.pokes || 0) >= 2 || this.now() - n.created < 120_000 || !n.batch || seen.has(n.batch)) continue
      seen.add(n.batch)
      const a = n.to ? this.s.agents[n.to] : undefined
      // an agent no poke reaches (a chat that only checks when told) is never tried again: it would only say "queued" every pass
      if (!a || this.agentState(a) !== 'waiting' || !this.deps.reach.capabilities(a).live) continue
      await this.deliver(this.s.notes.filter(x => x.batch === n.batch && !x.opened))
      this.push()
    }
  }

  reassign(noteId: string, to: string): void {
    const n = this.s.notes.find(x => x.id === noteId)
    if (!n || n.status === 'done' || !this.s.agents[to] || n.to === to) return
    const group = n.batch ? this.s.notes.filter(x => x.batch === n.batch && x.status !== 'done') : [n]
    // a note moves as it was first sent: the new agent opens it afresh
    for (const x of group) Object.assign(x, { to, status: 'sent', opened: undefined, pokes: 0 })
    this.log(`${n.batch ?? n.id} moved to ${this.s.agents[to].name}`)
    void this.deliver(group).then(() => this.push())
  }

  /** The person answers on a note's thread: a closed note opens again, and its agent is told at once. */
  async answerNote(noteId: string, text: string): Promise<Note | null> {
    const n = this.s.notes.find(x => x.id === noteId)
    const line = text.trim().slice(0, MAX_SAID)
    if (!n || !line) return null
    ;(n.thread ??= []).push({ by: 'you', text: line, t: this.now() })
    if (n.status === 'done') {
      Object.assign(n, { status: 'sent', opened: undefined, closed: undefined, pokes: 0 })
      // its batch gets a new after once the agent closes it again, but only when it has a before to compare with:
      // a batch sent on a cut that's gone and was never kept has none, and an after for it would compare nothing
      if (n.batch && beforePassOf(this.s.passes, n.batch)) this.awaitAfter(n.batch)
    }
    this.log(`you answered on ${n.id}`)
    await this.deliver([n], line)
    this.push()
    return n
  }

  /**
   * An agent says something in Studio: on a note it has (the thread under it), or with no note, a new thread of its
   * own on the whole film, done until the person answers. The person reads Studio, so this is where an agent asks.
   */
  say(agentId: string, noteId: string | undefined, text: string): Note | null {
    const a = this.s.agents[agentId]
    const line = text.trim().slice(0, MAX_SAID)
    if (!a || !line) return null
    if (noteId) {
      const n = this.s.notes.find(x => x.id === noteId && x.to === agentId)
      if (!n) return null
      ;(n.thread ??= []).push({ by: agentId, text: line, t: this.now() })
      n.reply = line
      if (n.status === 'sent') Object.assign(n, { status: 'opened', opened: n.opened ?? this.now() })
      this.log(`${a.name} answered on ${n.id}`)
      this.push()
      return n
    }
    const c = this.cutById('working')
    const n: Note = { id: `N-${++this.s.seq.note}`, by: agentId, to: agentId, text: line, created: this.now(), status: 'done', seenIn: this.cutName('working'), cut: 'working', cutKey: c?.key, ...(c?.version ? { cutVersion: c.version } : {}), film: true, thread: [] }
    this.s.notes.unshift(n)
    this.log(`${a.name} said: ${line.slice(0, 120)}`)
    this.push()
    return n
  }

  // ---- suggestions

  /**
   * An agent's suggestion, shown on the picture in blue: where it points on the Working Cut (a moment, or a stretch,
   * with a point or a box on the frame) or the whole film, and what it would change in the plan. It waits for the
   * person: nothing changes until they try it or keep it, and the playhead is never moved for it.
   */
  async suggest(agentId: string, a: { text?: unknown; at_s?: unknown; to_s?: unknown; point?: unknown; box?: unknown; plan?: unknown }, o: { files: boolean }): Promise<Note> {
    const ag = this.s.agents[agentId]
    if (!ag) throw new Error('join the production first')
    const text = typeof a.text === 'string' ? a.text.trim().slice(0, MAX_SAID) : ''
    if (!text) throw new Error('text is what you suggest, in a line or two')
    let plan: Record<string, unknown> | undefined
    if (a.plan !== undefined && a.plan !== null) {
      if (typeof a.plan !== 'object' || Array.isArray(a.plan)) throw new Error(`plan is what the suggestion changes, as a plan action's fields: ${SUGGEST_PLAN_KEYS.join(', ')}`)
      const given = a.plan as Record<string, unknown>
      const other = Object.keys(given).filter(k => given[k] !== undefined && !(SUGGEST_PLAN_KEYS as readonly string[]).includes(k))
      if (other.length) throw new Error(`a suggestion changes the plan with ${SUGGEST_PLAN_KEYS.join(', ')} only, not ${other.join(', ')}`)
      plan = Object.fromEntries(SUGGEST_PLAN_KEYS.filter(k => given[k] !== undefined).map(k => [k, given[k]]))
      if (!Object.keys(plan).length) throw new Error(`plan changes nothing: give ${SUGGEST_PLAN_KEYS.join(', ')} (a whole new plan isn't a suggestion)`)
      // checked whole now, so the person never tries one that can't be made
      this.planFrom(plan, o)
    }
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined)
    const c = this.cutById('working')
    const at = num(a.at_s)
    let where: Partial<Change>
    if (at !== undefined) {
      if (!c?.file || !c.frames || !c.starts) throw new Error('the Working Cut isn\'t ready; suggest about the whole film (no at_s), or wait for it')
      const fps = c.fps ?? STUDIO_FPS
      const f0 = Math.min(c.frames - 1, Math.round(at * fps))
      const to = num(a.to_s)
      if (to !== undefined && to <= at) throw new Error('to_s ends the stretch, so it comes after at_s')
      const f1 = to !== undefined ? Math.min(c.frames - 1, Math.round(to * fps)) : f0
      const pointed = a.point !== undefined || a.box !== undefined
      if (pointed && to !== undefined) throw new Error('point and box mark one frame: give at_s alone with them, or a stretch (at_s and to_s) without them')
      const mark = this.markFrom(a.point, a.box)
      if (pointed && !mark) throw new Error('point is [x, y] and box is [x, y, w, h], each a fraction of the frame from 0 to 1')
      where = await this.anchorFor({ where: 'cut', cut: 'working', cutKey: c.key, frame: f0, range: f1 > f0 ? [f0, f1] : null, mark, kind: 'change', text })
    } else where = { seenIn: this.cutName('working'), cut: 'working', cutKey: c?.key, ...(c?.version ? { cutVersion: c.version } : {}), film: true }
    const { id: _id, kind: _kind, status: _status, created: _created, text: _text, ...anchorOnly } = where as Change
    const n: Note = {
      ...anchorOnly,
      id: `N-${++this.s.seq.note}`,
      by: agentId,
      to: agentId,
      text,
      created: this.now(),
      status: 'done',
      thread: [],
      // a local agent's plan may name files on this computer: trying it later is checked the same way
      suggest: { ...(plan ? { plan, base: this.planVersion(), ...(o.files ? { files: true } : {}) } : {}), state: 'open' }
    }
    this.s.notes.unshift(n)
    this.log(`${ag.name} suggested on ${n.id}: ${text.slice(0, 120)}`)
    this.push()
    return n
  }

  /** A point or a box an agent gave as fractions of the frame, in the Cut's pixels. */
  private markFrom(point: unknown, box: unknown): FrameMark | undefined {
    const { w, h } = this.s.stage
    const frac = (v: unknown, n: number) => Array.isArray(v) && v.length === n && v.every(x => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 1) ? (v as number[]) : null
    const p = frac(point, 2)
    if (p) return cleanMark({ tool: 'point', pts: [[p[0] * w, p[1] * h]], w, h }) ?? undefined
    const b = frac(box, 4)
    if (b && b[2] > 0 && b[3] > 0) return cleanMark({ tool: 'region', pts: [[b[0] * w, b[1] * h], [Math.min(1, b[0] + b[2]) * w, Math.min(1, b[1] + b[3]) * h]], w, h }) ?? undefined
    return undefined
  }

  private suggestion(id: string): Note & { suggest: NonNullable<Note['suggest']> } {
    const n = this.s.notes.find(x => x.id === id)
    if (!n?.suggest) throw new Error('no such suggestion')
    return n as Note & { suggest: NonNullable<Note['suggest']> }
  }

  /**
   * The person tries a suggestion in the Working Cut: the cut they were watching is kept as a pass first, so they
   * compare before and after, then keep it or undo it. One made against a plan that changed since is refused.
   */
  trySuggestion(id: string): Note {
    const n = this.suggestion(id)
    if (n.suggest.state !== 'open' || !n.suggest.plan) throw new Error('this suggestion is not waiting to be tried')
    // a folder removed outside Studio is refused before anything is kept, so a refused try leaves no pass behind
    if (!existsSync(this.data)) throw new Error(FOLDER_GONE)
    if (n.suggest.base !== this.planVersion()) throw new Error('The plan changed since this was suggested. Reply to ask for it on the plan as it is now.')
    const by = this.s.agents[n.by ?? '']?.name ?? 'an agent'
    const plan = this.planFrom({ ...n.suggest.plan, base_version: n.suggest.base }, { files: !!n.suggest.files })
    this.savePass(`Before ${n.id}`, { when: 'before', batch: n.id })
    const file = join(this.data, 'cut.json')
    const was = existsSync(file) ? readFileSync(file, 'utf8') : ''
    this.log(`trying ${by}'s suggestion ${n.id}`)
    this.setPlan(plan)
    Object.assign(n.suggest, { state: 'trying', was, tried: this.planVersion() })
    this.push()
    return n
  }

  /** The person keeps a suggestion: one not tried yet is made now. */
  keepSuggestion(id: string): Note {
    const n = this.suggestion(id)
    if (n.suggest.state === 'open' && n.suggest.plan) this.trySuggestion(id)
    else if (n.suggest.state !== 'open' && n.suggest.state !== 'trying') throw new Error('this suggestion was already decided')
    // as with Undo: once something else changed the plan, the agent can't be told its change is what stands
    else if (n.suggest.state === 'trying' && n.suggest.tried !== this.planVersion()) throw new Error('The plan changed since you tried this, so it may not be in the Cut as suggested. Dismiss it, or reply to ask the agent to check it.')
    Object.assign(n.suggest, { state: 'kept', decided: this.now() })
    delete n.suggest.was
    this.log(`kept ${n.id}`)
    this.push()
    return n
  }

  /**
   * The person dismisses a suggestion; one being tried is undone first, while nothing else changed the plan since.
   * What they say about it goes back to the agent on its thread.
   */
  async dismissSuggestion(id: string, why?: string): Promise<Note> {
    const n = this.suggestion(id)
    if (n.suggest.state !== 'open' && n.suggest.state !== 'trying') throw new Error('this suggestion was already decided')
    // putting the old plan back needs the folder: refused (not taken as "the plan changed"), so the undo can still
    // happen once the folder is back and the suggestion stays trying meanwhile
    if (n.suggest.state === 'trying' && !existsSync(this.data)) throw new Error(FOLDER_GONE)
    // undone while nothing else changed the plan since; after that, putting the old plan back would undo the rest too,
    // so the plan stands and the agent hears its change may still be in it
    const stayed = n.suggest.state === 'trying' && n.suggest.tried !== this.planVersion()
    if (n.suggest.state === 'trying' && !stayed) {
      writeFileSync(join(this.data, 'cut.json'), n.suggest.was ?? '')
      this.cutRead = null
      this.planChanged()
    }
    Object.assign(n.suggest, { state: 'dismissed', decided: this.now(), ...(stayed ? { stayed: true } : {}) })
    delete n.suggest.was
    this.log(stayed ? `dismissed ${n.id}; the plan changed after it was tried, so it stays as it is` : `dismissed ${n.id}`)
    if (why?.trim()) await this.answerNote(n.id, why)
    this.push()
    return n
  }

  // ---- shelf

  /** Whether it was approved: false when that version isn't on the shelf (any more), or has no file. */
  approveAsset(id: string, slot?: string, version?: number): boolean {
    // Older callers name only the file ID. The Shelf names the exact version, even
    // when the same file also appears in another slot.
    const byId = slot === undefined && version === undefined
    const e = this.s.shelf.find(x => x.id === id && (byId || (x.slot === slot && x.version === version && x.bytes > 0)))
    if (e) this.approveVersion(e)
    return !!e
  }

  private approveVersion(e: ShelfItem): void {
    // one approved version a slot: what an agent said about another one no longer stands either
    for (const x of this.s.shelf) if (x.slot === e.slot) Object.assign(x, { approved: false, saidApproved: false })
    Object.assign(e, { approved: true, declined: false, saidApproved: false, decided: this.now() })
    this.log(`approved ${e.title} v${e.version}`)
    this.push()
  }

  /** Confirm only the version on each submitted card. Check the whole batch before changing any slot. */
  confirmSaid(targets: ShelfApproval[]): number {
    if (!Array.isArray(targets) || !targets.length) return 0
    const slots = new Map<string, ShelfItem[]>()
    for (const e of this.s.shelf) {
      if (!slots.has(e.slot)) slots.set(e.slot, [])
      slots.get(e.slot)!.push(e)
    }
    const batch: ShelfItem[] = []
    for (const target of targets) {
      const e = slotVersion(slots.get(target?.slot) ?? [])
      if (!e || e.id !== target.id || e.version !== target.version || !e.saidApproved || e.approved || e.declined || !e.bytes) return 0
      batch.push(e)
      slots.delete(e.slot)
    }
    // IDs derive from file content. The same bytes can appear in more than one slot.
    for (const e of batch) this.approveVersion(e)
    return batch.length
  }

  /**
   * The person turns a version down: it is never the slot's approved one, and the agent that made it gets a note
   * saying so (with why, when they said), on that version.
   */
  async declineAsset(id: string, why?: string): Promise<ShelfItem | null> {
    const e = this.s.shelf.find(x => x.id === id)
    if (!e) return null
    Object.assign(e, { approved: false, declined: true, saidApproved: false, decided: this.now() })
    this.log(`turned down ${e.title} v${e.version}`)
    const reason = (why ?? '').trim()
    await this.addChange({ where: 'shelf', asset: e.id, kind: 'change', text: reason ? `Turned down: ${reason}` : 'Turned down: not this one.', now: true, to: this.makerOf(e) ?? undefined })
    this.push()
    return e
  }

  /** The agent that made a shelf version, while it's in the production: by the id it published with, else by its name. */
  makerOf(e: ShelfItem): string | null {
    if (e.agent && this.s.agents[e.agent]) return e.agent
    return Object.values(this.s.agents).find(a => a.name === e.by)?.id ?? null
  }

  /** Puts a file on the shelf; the same bytes again in a slot are no new version. */
  publish(
    by: string,
    file: string,
    o: { title: string; slot?: string; note?: string; agent?: string; saidApproved?: boolean; mine?: boolean; prompt?: string; tool?: string; role?: string; sourceCut?: string }
  ): ShelfItem & { unchanged?: boolean } {
    if ((o.prompt?.trim().length ?? 0) > MAX_PROMPT) throw new Error(`prompt is at most ${MAX_PROMPT} characters`)
    if ((o.tool?.trim().length ?? 0) > MAX_TOOL) throw new Error(`tool is at most ${MAX_TOOL} characters`)
    // the Activity sheet is the person's: their own files read as theirs, not as the name agents know them by
    const who = o.mine ? 'You' : by
    const buf = readFileSync(file)
    const sha = createHash('sha1').update(buf).digest('hex').slice(0, 12)
    const ext = extname(file).toLowerCase() || '.bin'
    const slot = o.slot || o.title
    const same = this.s.shelf.filter(x => x.slot === slot)
    const slotRole = o.role !== undefined ? this.cleanRole(o.role) : [...same].sort((a, b) => b.version - a.version).find(x => x.role)?.role
    const sourceCut = o.sourceCut !== undefined && o.sourceCut !== '' ? this.cleanSourceCut(o.sourceCut) : undefined
    if (sourceCut !== undefined && slotRole !== 'master') throw new Error('source_cut belongs to a master: publish with role "master"')
    const dup = same.find(x => x.sha === sha)
    if (dup) {
      // the same file again, now said approved in the agent's chat: marked so, for the person to confirm
      let changed = false
      if (o.saidApproved && !dup.approved && !dup.declined && !dup.saidApproved) changed = dup.saidApproved = true
      // and a prompt it didn't have, given now (a retry that names what it was made from), is kept on it
      if (o.prompt?.trim() && !dup.prompt) {
        dup.prompt = o.prompt.trim()
        changed = true
      }
      if (o.tool?.trim() && !dup.tool) {
        dup.tool = o.tool.trim()
        changed = true
      }
      // a role declared now, or a master's source Cut, is kept on the slot
      if (slotRole && o.role !== undefined && same.some(x => x.role !== slotRole)) {
        for (const x of same) x.role = slotRole
        changed = true
      }
      if (sourceCut && dup.sourceCut !== sourceCut) {
        dup.sourceCut = sourceCut
        changed = true
      }
      if (changed) this.push()
      this.log(`${who} ${o.mine ? 'added' : 'published'} ${o.title} again: same file as v${dup.version}`)
      return { ...dup, unchanged: true }
    }
    const dest = join(this.data, 'shelf', sha + ext)
    if (!existsSync(dest)) copyFileSync(file, dest)
    const e: ShelfItem = {
      id: `A-${sha}`,
      sha,
      slot,
      title: o.title,
      kind: ext.slice(1),
      note: o.note ?? '',
      by,
      version: same.length + 1,
      approved: false,
      created: this.now(),
      file: dest,
      bytes: buf.length,
      ...(slotRole ? { role: slotRole } : {}),
      ...(sourceCut ? { sourceCut } : {}),
      ...(o.agent ? { agent: o.agent } : {}),
      ...(o.saidApproved ? { saidApproved: true } : {}),
      ...(o.mine ? { mine: true } : {}),
      ...(o.prompt?.trim() ? { prompt: o.prompt.trim() } : {}),
      ...(o.tool?.trim() ? { tool: o.tool.trim() } : {})
    }
    // the role belongs to the slot: every version shares it
    if (slotRole && o.role !== undefined) for (const x of same) x.role = slotRole
    this.s.shelf.unshift(e)
    this.log(`${who} ${o.mine ? 'added' : 'published'} ${o.title} v${e.version}`)
    this.push()
    // a clip's length and own frame rate, for the Shelf's frame numbers
    if (VIDEO_FILE.test(dest)) void this.probeSources()
    return e
  }

  shelfItems(): ShelfItem[] {
    return this.s.shelf
  }

  pickAsset(slot: string, version?: number): ShelfItem | undefined {
    const all = this.s.shelf.filter(e => e.slot === slot || e.title === slot)
    return version ? all.find(e => e.version === version) : slotVersion(all)
  }

  /**
   * A file the person made elsewhere, put on the shelf as theirs: copied into the production and approved (they chose
   * it). Given for a need, it fills that slot and the agent that asked is told at once.
   */
  async addOwn(file: string, o: { slot?: string; need?: string } = {}): Promise<ShelfItem> {
    if (!SHELF_FILE.test(file)) throw new Error('Only stills, clips and sounds go on the shelf.')
    const st = statSync(file)
    if (!st.isFile()) throw new Error('That is not a file.')
    if (st.size > MAX_OWN_BYTES) throw new Error('That file is too large for the shelf.')
    // (on another drive, relative() is absolute: that file is outside too)
    const rel = relative(this.data, file)
    if (!isAbsolute(rel) && !rel.startsWith('..')) throw new Error('That file is already Studio’s own.')
    const need = o.need ? this.needs().find(n => n.id === o.need && !n.filled && !n.dropped) : undefined
    if (o.need && !need) throw new Error('That is no longer needed.')
    if (need && !NEED_FILE[need.kind].includes(extname(file).slice(1).toLowerCase())) throw new Error(`This needs ${need.kind === 'video' ? 'a clip' : need.kind === 'audio' ? 'a sound' : 'a still'} (${NEED_FILE[need.kind].join(', ')}).`)
    const title = basename(file, extname(file)).replace(/[_-]+/g, ' ').trim() || basename(file)
    const slot = need?.slot ?? o.slot ?? title
    const e = this.publish(this.person, file, { title: need ? slot : title, slot, mine: true, ...(need ? { prompt: need.prompt, tool: need.tool } : {}) })
    const own = this.s.shelf.find(x => x.id === e.id)!
    own.mine = true
    this.approveAsset(own.id)
    if (need) {
      Object.assign(need, { filled: own.id, decided: this.now() })
      this.log(`You gave ${slot}, which ${this.s.agents[need.by]?.name ?? 'an agent'} needed`)
      // every agent that asked hears now, on a thread of its own about that version
      // made from the prompt as the person changed it: the agent hears which, so it doesn't expect its own
      const text = need.promptBy === 'you' ? `Here is ${slot}, the one you needed, made from the prompt as ${this.person} changed it: “${need.prompt}”. Use it.` : `Here is ${slot}, the one you needed. Use it.`
      for (const to of [need.by, ...(need.also ?? [])])
        await this.addChange({ where: 'shelf', asset: own.id, kind: 'change', text, now: true, to }).catch(err => this.log(`couldn't tell ${this.s.agents[to]?.name ?? 'an agent'} about ${slot}: ${(err as Error).message}`))
    }
    this.push()
    return own
  }

  /** A picture the person pasted: written to a file first, then added as theirs. */
  async addOwnBytes(name: string, bytes: Uint8Array, o: { need?: string } = {}): Promise<ShelfItem> {
    if (bytes.byteLength > 200 * 1024 ** 2) throw new Error('That is too large to paste; drop the file instead.')
    const safe = basename(name).replace(/[^\w. -]+/g, '-') || 'pasted.png'
    const dir = mkdtempSync(join(tmpdir(), 'conduit-studio-'))
    const f = join(dir, safe)
    writeFileSync(f, bytes)
    try {
      return await this.addOwn(f, o)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  /** Files dropped in the production's Inbox folder go on the shelf as the person's, then move to Inbox/Added. */
  importInbox(): void {
    const dir = join(this.folder, INBOX)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    let later = false
    for (const name of names) {
      const f = join(dir, name)
      if (!SHELF_FILE.test(name) || name.startsWith('.')) continue
      let st
      try {
        st = statSync(f)
      } catch {
        continue
      }
      if (!st.isFile()) continue
      // a file still being written (a download, a copy) waits until it stops growing
      if (Date.now() - st.mtimeMs < 2000) {
        later = true
        continue
      }
      // a file the shelf refused, or one added that couldn't be moved out, stays put and isn't tried (or logged) again
      // until it changes; a file another app held for a moment (an I/O error) is tried on the next scan
      const seen = `${st.size}:${st.mtimeMs}`
      if (this.inboxRefused.get(f) === seen) continue
      void this.addOwn(f).then(
        () => {
          try {
            const done = join(dir, INBOX_DONE)
            mkdirSync(done, { recursive: true })
            let to = join(done, name)
            for (let i = 2; existsSync(to); i++) to = join(done, `${basename(name, extname(name))} ${i}${extname(name)}`)
            renameSync(f, to)
          } catch (e) {
            this.inboxRefused.set(f, seen)
            this.log(`added ${name} from the Inbox, but couldn't move it to ${INBOX}/${INBOX_DONE}: ${(e as Error).message}`)
          }
        },
        e => {
          if (!(e as NodeJS.ErrnoException).code) this.inboxRefused.set(f, seen)
          this.log(`couldn't add ${name} from the Inbox: ${(e as Error).message}`)
        }
      )
    }
    if (later && !this.inboxLater) {
      this.inboxLater = setTimeout(() => ((this.inboxLater = null), !this.closed && this.importInbox()), 2500)
      this.inboxLater.unref?.()
    }
  }
  private inboxLater: ReturnType<typeof setTimeout> | null = null
  private inboxRefused = new Map<string, string>()

  /** The Inbox folder, made when the person first asks for it. */
  inbox(): string {
    const dir = join(this.folder, INBOX)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  needs(): Need[] {
    return (this.s.needs ||= [])
  }

  /** An agent asks for an asset the person makes elsewhere; asking again for the same slot updates the open ask. */
  need(agentId: string, a: { slot?: unknown; prompt?: unknown; kind?: unknown; shape?: unknown; seconds?: unknown; note?: unknown; beat?: unknown; tool?: unknown }): Need {
    const ag = this.s.agents[agentId]
    if (!ag) throw new Error('join the production first')
    const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '')
    const slot = str(a.slot, 120)
    const prompt = str(a.prompt, MAX_PROMPT)
    const beat = str(a.beat, 64)
    if (beat && !this.board().some(b => b.id === beat)) throw new Error(`no shot called ${beat} on the Board: lay it out with studio_board first, or leave beat out`)
    if (!slot) throw new Error('slot is what it is for, e.g. "Lantern sky"; the file the person gives becomes that slot\'s version')
    if (!prompt) throw new Error('prompt is what to make, as you would prompt a generator, for the person to copy')
    const open = this.needs().find(n => n.slot === slot && !n.filled && !n.dropped)
    // asking again without a kind keeps the one asked for
    const kind = a.kind === 'video' || a.kind === 'audio' || a.kind === 'image' ? a.kind : a.kind === undefined ? (open?.kind ?? 'image') : null
    if (!kind) throw new Error('kind is image, video or audio')
    const seconds = typeof a.seconds === 'number' && Number.isFinite(a.seconds) && a.seconds > 0 ? +a.seconds.toFixed(2) : undefined
    const fields = {
      prompt,
      kind,
      ...(str(a.shape, 40) ? { shape: str(a.shape, 40) } : {}),
      ...(seconds ? { seconds } : {}),
      ...(str(a.note, 600) ? { note: str(a.note, 600) } : {}),
      ...(str(a.tool, MAX_TOOL) ? { tool: str(a.tool, MAX_TOOL) } : {}),
      ...(beat ? { beat } : {})
    } as const
    // another prompt for the same ask keeps the one it replaces, for the person to look back on
    if (open && open.prompt !== prompt) open.earlier = [{ prompt: open.prompt, by: open.promptBy ?? open.by, at: this.now() }, ...(open.earlier ?? [])].slice(0, MAX_EARLIER)
    // asking again changes what it gives and keeps the rest (its shape, length, note, tool and shot)
    const n: Need = open ? Object.assign(open, { promptBy: undefined }, fields) : { id: `W-${this.now().toString(36)}${this.needs().length}`, slot, by: agentId, created: this.now(), ...fields }
    // another agent asking for the same slot shares the ask, and hears its answer too
    if (open && open.by !== agentId && !open.also?.includes(agentId)) open.also = [...(open.also ?? []), agentId]
    if (!open) this.needs().unshift(n)
    this.log(`${ag.name} needs ${slot}`)
    this.push()
    return n
  }

  /** The person rewrites the prompt of an open ask before making it; the one it replaces is kept. */
  editNeed(id: string, prompt: string): Need {
    const n = this.needs().find(x => x.id === id && !x.filled && !x.dropped)
    if (!n) throw new Error('That is no longer needed.')
    const next = prompt.trim()
    if (!next) throw new Error('Write the prompt, or press Cancel.')
    if (next.length > MAX_PROMPT) throw new Error(`A prompt is at most ${MAX_PROMPT} characters.`)
    if (next === n.prompt) return n
    n.earlier = [{ prompt: n.prompt, by: n.promptBy ?? n.by, at: this.now() }, ...(n.earlier ?? [])].slice(0, MAX_EARLIER)
    Object.assign(n, { prompt: next, promptBy: 'you' })
    this.log(`You changed the prompt for ${n.slot}`)
    this.push()
    return n
  }

  /** The person says an asset an agent asked for isn't needed; the agent hears it with its notes. */
  dropNeed(id: string): void {
    const n = this.needs().find(x => x.id === id && !x.filled && !x.dropped)
    if (!n) return
    Object.assign(n, { dropped: true, decided: this.now() })
    this.log(`${n.slot} isn't needed`)
    this.push()
  }

  // ---- agents

  agentState(a: Agent): AgentView['state'] {
    const c = this.deps.reach.capabilities(a)
    if (c.gone) return 'gone'
    if (c.busy || this.now() - (a.lastCall || 0) < WORKING_MS) return 'working'
    return this.s.notes.some(n => n.to === a.id && n.status !== 'done') ? 'waiting' : 'idle'
  }

  join(b: { kind: AgentKind; name?: string; sessionId?: string; pid?: number; socket?: string; token?: string; version?: string; cwd?: string; machine?: string; host?: string; profile?: string; chatTitle?: string }): Agent {
    const name = b.name || 'Claude'
    const slug = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, '-')
    // a bot is one agent by its profile on its Hermes, whichever chat calls
    const id =
      b.kind === 'claude-code' && b.sessionId
        ? `cc-${b.sessionId.slice(0, 8)}`
        : b.kind === 'codex' && b.sessionId?.startsWith('codex-')
          ? b.sessionId.slice(0, 18)
          : b.kind === 'hermes' && b.profile
          ? `hermes-${slug(b.profile === 'default' ? name : b.profile)}-${createHash('sha1').update(b.host ?? '').digest('hex').slice(0, 4)}`
          : `${b.kind}-${slug(name)}`
    const prev = this.s.agents[id]
    // joining again after a long quiet is coming back too
    if (prev) this.clearIfStale(prev)
    // a bot with a chat for this film stays on it whichever chat calls; Hermes compacting that chat into a new one
    // keeps its title, so a call from a chat of that title moves the pin there
    let chat = prev?.chat
    if (chat && b.sessionId && b.sessionId !== chat && prev?.chatName && b.chatTitle?.startsWith(prev.chatName)) chat = b.sessionId
    const a: Agent = {
      ...prev,
      id,
      name,
      kind: b.kind,
      ...(chat ? { chat } : {}),
      sessionId: chat ?? b.sessionId ?? prev?.sessionId,
      pid: b.pid,
      socket: b.socket,
      token: b.token,
      version: b.version,
      cwd: b.cwd,
      machine: b.machine ?? prev?.machine,
      host: b.host ?? prev?.host,
      profile: b.profile ?? prev?.profile,
      joined: prev?.joined ?? this.now(),
      lastCall: this.now(),
      seen: this.now()
    }
    this.s.agents[id] = a
    this.settleLater()
    // open notes of an ended session of the same agent move to this one; nothing else is reassigned
    const moved: Note[] = []
    for (const [oid, o] of Object.entries(this.s.agents)) {
      if (oid === id || o.name !== name || o.kind !== b.kind || !this.deps.reach.capabilities(o).gone) continue
      for (const n of this.s.notes) {
        if (n.to === oid && n.status !== 'done') (n.to = id), moved.push(n)
        // what it posted too (suggestions, and its own threads on the whole film, a reopened one included), so it
        // still hears what the person decided or answered there
        if (n.by === oid) {
          n.by = id
          if (n.to === oid) n.to = id
        }
        // and what it said in threads still reads as it
        for (const x of n.thread ?? []) if (x.by === oid) x.by = id
      }
      // what it asked for: it's told when the person gives it
      for (const w of this.needs()) {
        if (w.by === oid) w.by = id
        if (w.also?.includes(oid)) w.also = [...new Set(w.also.map(x => (x === oid ? id : x)))].filter(x => x !== w.by)
      }
      // what it already read of the person's decisions isn't told again
      if (!prev && o.decisionsRead) a.decisionsRead = Math.max(a.decisionsRead ?? 0, o.decisionsRead)
      // and that it wrote on the Plan before, so its nudge doesn't say "yet"
      if (o.planWrote) a.planWrote = true
      // the Bot Chat notes it's owed still go. Not the ones it was left: a new id is another Hermes (or profile),
      // whose Bot Chat never got them, the moved note above all
      if (o.owed || a.owed) {
        const owed = Object.entries({ ...o.owed, ...a.owed }).filter(([k]) => !a.noted?.includes(k)).slice(-20)
        a.owed = owed.length ? Object.fromEntries(owed) : undefined
      }
      delete this.s.agents[oid]
    }
    if (!prev) this.log(`${name} joined (${b.kind}${b.version ? ' ' + b.version : ''}; ${this.deps.reach.capabilities(a).live ? 'changes reach it at once' : 'changes wait until it checks'})`)
    const batches = new Map<string, Note[]>()
    for (const n of moved) batches.set(n.batch ?? n.id, [...(batches.get(n.batch ?? n.id) ?? []), n])
    for (const g of batches.values()) void this.deliver(g)
    this.push()
    return a
  }

  forget(agentId: string): void {
    delete this.s.agents[agentId]
    delete this.s.chats?.[agentId]
    this.push()
  }

  /** A note Studio left in the bot's Bot Chat (filmChat.ts), so it is left once. */
  noteLeft(agentId: string, key: string): void {
    const a = this.s.agents[agentId]
    if (!a) return
    const owed = !!a.owed && key in a.owed
    if (owed) {
      const { [key]: _left, ...rest } = a.owed!
      a.owed = Object.keys(rest).length ? rest : undefined
    }
    if (a.noted?.includes(key)) return void (owed && this.push())
    // the last 50 notes, and the moved note always: Studio checks that one on every reach
    const kept = [...(a.noted ?? []), key]
    const others = kept.filter((k) => k !== 'moved').slice(-50)
    a.noted = kept.includes('moved') ? ['moved', ...others] : others
    this.push()
  }

  /** A Bot Chat note Studio couldn't leave yet, kept with the production (the newest 20) so a restart doesn't lose it. */
  noteOwed(agentId: string, key: string, text: string): void {
    const a = this.s.agents[agentId]
    if (!a || a.noted?.includes(key) || a.owed?.[key] === text) return
    const { [key]: _old, ...rest } = a.owed ?? {}
    a.owed = Object.fromEntries([...Object.entries(rest), [key, text]].slice(-20))
    this.push()
  }

  /** The bots with a chat for this film. */
  filmChatAgents(): Agent[] {
    return Object.values(this.s.agents).filter(a => a.kind === 'hermes' && !!a.chat)
  }

  /** A bot's chat for this film: Studio reaches it only there from now on (filmChat.ts). */
  pinChat(agentId: string, chat: string, home?: string, name?: string): void {
    const a = this.s.agents[agentId]
    if (!a) return
    Object.assign(a, { chat, sessionId: chat, ...(home && home !== chat ? { home } : {}), ...(name !== undefined ? { chatName: name } : {}) })
    this.push()
  }

  /** Every agent that has joined, as kept (the window's look for each comes from its profile). */
  agentList(): Agent[] {
    return Object.values(this.s.agents)
  }

  agentById(agentId: string): Agent | undefined {
    return this.s.agents[agentId]
  }

  /** The agent a Hermes bot is here, by its dashboard and profile, if it joined. */
  hermesAgent(host: string, profile: string): Agent | undefined {
    return Object.values(this.s.agents).find(a => a.kind === 'hermes' && a.host === host && a.profile === profile)
  }

  touch(agentId: string): Agent | undefined {
    const a = this.s.agents[agentId]
    if (a) {
      this.clearIfStale(a)
      a.lastCall = a.seen = this.now()
      this.settleLater()
    }
    return a
  }

  /** Back after a long quiet: what it last said it was doing belongs to work before, not to what comes now. */
  private clearIfStale(a: Agent): void {
    // a state from before seen was kept, closed (lastCall 0): its quiet counts from its join
    const seen = a.seen ?? (a.lastCall || a.joined)
    if ((a.status || a.steps?.length) && seen && this.now() - seen > STATUS_STALE_MS) {
      a.status = null
      delete a.steps
      delete a.since
    }
  }

  private settleLater(): void {
    if (this.closed) return
    if (this.settleTimer) clearTimeout(this.settleTimer)
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null
      this.push()
    }, WORKING_MS + 100)
  }

  /** How to start a film that has footage but no Cut yet, and the default once a draft is authorized. */
  private startRule(): string {
    return `When ${this.person} authorizes a draft and the plan still has no shots, offer “Build editable draft” from chosen beats and their source ranges, or “Shelf comparison only”; never derive a timeline by adding every approved file. Once they authorize a draft, default to scene edits and review on the Stage, and offer suggest for changes that are their call (taste, timing, what to cut).`
  }

  brief(remote = false, o: { agent?: string; from?: string } = {}): string {
    const pins = this.pins()
    const chatOf = o.agent ? this.s.agents[o.agent] : undefined
    const chat = chatOf?.chat
    const chatName = chatOf?.chatName ?? filmChatTitle(this.s.title)
    // an agent Studio runs: the person reads its conversation in the Room
    const talks = !!chatOf && roomTalk(chatOf) === 'stream'
    if (remote)
      return [
        `You are working on "${this.s.title}" in CollaborativeIA Studio, on ${this.person}'s ${this.deps.onHost ? 'Hermes host' : 'computer'}, with conduit_studio. The production and its files stay there; a file reaches it only when you publish it.`,
        `${cap(this.person)} watches each scene on the Stage and the assembled film in the Cut: the Working Cut shows the newest version of every scene, the Approved Cut what they approved.`,
        `The Cut is a plan of scenes in order, at ${this.fps()} fps (rate changes it; sources gives each clip's own rate, and a Cut at the footage's rate cuts on its exact frames): read it with action=plan. Change one scene with edit=[{ "id", what changes, "after": the scene it follows }] and take scenes out with remove=[ids]; scenes=[...] replaces the whole plan. A scene is { "id", "asset": a shelf clip's slot, "version" (optional), "in_s", "out_s": where it starts and stops in its clip, in seconds (or "in", "out" as the clip's own frames, counted from 0 as the person sees them in the Shelf: { "value": 37, "rate": 24 }), "xfade_s": a crossfade from the scene before }; music=a shelf audio slot or null. Studio itself flips, crops, moves (push-ins, drifts, rotation), retimes (speed and ramps, reverse, freeze frames, remaps), shakes, dips to a colour and lays pictures over a scene: a scene's "ops", in order, each number a constant or keys [{ "t": seconds, "v", "ease" }]; change one value with set=[{ "scene", "op": its id, "param", "value" }] and send base_version (the plan's version) so a change made against an older plan is refused. Sounds under the Cut are audio=[{ "asset", "at", "scene", "gain" }]. Change those numbers rather than make a new take. To add a generated shot or footage, publish the file (action=publish, a slot saying what it is for), then put its slot in the plan. A new take is a new version: publish it to the same slot, then point the scene at it. The plan keeps the version it names, so nothing ${this.person} approved is replaced behind their back, and nothing they approve reaches the Cut by itself: when they approve a version, put it in the plan in that same turn (notes and the plan's answer list what is out_of_step), so the Stage and the Cut show the film as it stands.`,
        `${cap(this.person)} sends changes on exact frames, often several at once (a batch): call notes when told changes are waiting, or after finishing a task. The answer has pictures of the frames they mean. Treat a batch as one set of decisions, resolve how they interact yourself, never undo anything under "keep", and close each with ack and one line on what you changed; ack answers with the frames as they look now: check them. ${
          chat
            ? `Ask a question about a note, or answer one they wrote on its thread, with reply (id, text). Anything about the whole film goes in your chat for this film${chatName ? ` ("${chatName}")` : ''}, in plain words: ${this.person} reads it in Studio's Room.${o.from && o.from !== chat ? ` You're calling from another chat: finish what you're doing here, and leave the rest of the film's work to that chat, where Studio sends its notes.` : ''}`
            : `${cap(this.person)} stays in Studio and doesn't read your chat while working there: ask a question about a note, or answer one they wrote on its thread, with reply (id, text), and say something about the whole film with reply and no id.`
        } Each note's thread comes with it in notes. When a call is ${this.person}'s (taste, timing, what to cut), suggest it with suggest instead of changing the plan: it shows on the picture in blue, pointing where you mean, and they try it, keep it or dismiss it there.`,
        `When a generator made what you publish (an image, video or music model), give publish its prompt and tool, every time: ${this.person} sees it beside that version. When you need an asset you can't make (a still, a shot, a sound), ask ${this.person} with need (slot, prompt, kind, shape, seconds, note, beat: the shot it is for, tool: the generator): it shows on that shot in the Plan's shot list, they make it elsewhere and drop it on that slot in Studio, and you're told with your notes. Find other agents' work with find and copy it here with fetch. sources lists the footage and audio, which stretches the Cut uses and which it leaves out; rhythm gives the music's beats and hits and how far each cut is from a beat; transcript reads or writes a source's transcript, so ${this.person} can point at lines. board reads or lays out the beats (the Plan's shot list, each with camera and seconds), when ${this.person} wants to plan first. Say what you are doing with status.`,
        `The film's Plan is pages anyone joining reads, and ${this.person} reads them in the Plan tab: start_here (in this answer) and the others with page. When you and ${this.person} settle something, in your film's chat or anywhere, write it on its page in that same turn, not at the end: what the film is, where it stands, what's next and its rules on Start here; dialogue, narration, lyrics and on-screen text on Script; who is in it and how it looks on Characters and look; what was chosen or turned down and why on Decisions. So the next agent knows the film without asking ${this.person}.`,
        this.startRule(),
        pins.length ? `Pinned now: ${pins.map(describeAnchor).join('; ')}.` : ''
      ]
        .filter(Boolean)
        .join(' ')
    return [
      `You are working on "${this.s.title}" in CollaborativeIA Studio, in the folder ${this.folder}.`,
      `${cap(this.person)} watches your scene live on the Stage (${this.s.sceneUrl}); every save shows within a second, and Studio renders each saved version into the Working Cut by itself. The Cut's plan is ${join(DATA_DIR, 'cut.json')}: { "page": the scene page's address (your dev server; Studio adds ?s=<scene id>), "scenes": [{ "id", "file" (a video clip, for a scene that is footage or a generated shot rather than code), "in", "out", "xfadeIn" }] in order, "music": a file in this folder or null, "rate": the Cut's frames a second (${this.fps()} now) }. A time is { "value", "rate" }: a clip's own frames, counted from 0 as ${this.person} sees them in the Shelf ({ "value": 37, "rate": 24 }), or seconds ({ "value": 1.5, "rate": 1 }); a plain number is frames at the Cut's rate. Edit it to change the Cut, or use studio_plan, which also changes one scene at a time (edit, remove) and one value alone (set). Studio itself flips, crops, moves, retimes, shakes, dips and lays pictures over a scene (a scene's "ops"; plan_reference in studio_join's answer says how, whatever your copy of studio_plan shows), so change those numbers rather than render the shot again. A new or regenerated clip is a new file: point the scene's "file" at it and Studio shows it as the scene's next version. Nothing ${this.person} approves on the shelf reaches the Cut by itself: when they approve a version, put it in the plan in that same turn (studio_notes and studio_plan's answer list what is out_of_step), so the Stage and the Cut show the film as it stands.`,
      `A scene shows on the Stage once its page calls the Studio hook: copy it into the project with studio_kit and call attachStudio({ tl, dur, seek }) after the timeline is built.`,
      `A scene made by another tool (Remotion, HyperFrames, Blender, an FFmpeg script, ComfyUI) can name the command that renders it: "render": { "cmd", "args" with {out} where the file goes, and any of {fps} {w} {h} {from} {to} {scene}, "inputs": the files it reads }. Studio runs it in this folder once ${this.person} allows that command line, renders again when an input changes, and shows its log when it fails; use the tool's own renderer this way rather than baking files by hand.`,
      `${cap(this.person)} sends changes, often several at once (a batch): call studio_notes when told changes are waiting, or after finishing a task. Treat a batch as one set of decisions, resolve how they interact yourself, never undo anything under "keep", and close each note with studio_ack and one line on what you changed. ${
        talks
          ? `${cap(this.person)} reads this conversation in Studio's Room and answers you here: say anything about the whole film in plain words, and ask a question about a note, or answer one they wrote on its thread, with studio_reply (id, text).`
          : `${cap(this.person)} stays in Studio and doesn't read your chat while working there: ask a question about a note, or answer one they wrote on its thread, with studio_reply (id, text), and say something about the whole film with studio_reply and no id.`
      } Each note's thread comes with it in studio_notes. When a call is ${this.person}'s (taste, timing, what to cut), suggest it with studio_suggest instead of changing the plan: it shows on the picture in blue, pointing where you mean, and they try it, keep it or dismiss it there.`,
      `Put finished assets on the shelf with studio_publish, and when a generator made one (an image, video or music model), give its prompt and tool, every time: ${this.person} sees it beside that version. When you need an asset you can't make (a still, a shot, a sound), ask ${this.person} with studio_need (slot, prompt, kind, shape, seconds, note, beat: the shot it is for, tool: the generator): it shows on that shot in the Plan's shot list, they make it elsewhere and drop it on that slot, and you're told. Find other agents' work with studio_find and copy it into your project with studio_fetch. studio_sources lists the footage and audio and what the Cut leaves out; studio_rhythm gives the music's beats and hits and how far each cut is from a beat; studio_transcript reads or writes a source's transcript; studio_board reads or lays out the beats (the Plan's shot list, each with camera and seconds), when ${this.person} wants to plan first.`,
      `The film's Plan is pages anyone joining reads, and ${this.person} reads them in the Plan tab: start_here (in this answer) and the others with studio_page. When you and ${this.person} settle something, write it on its page in that same turn, not at the end: what the film is, where it stands, what's next and its rules on Start here; dialogue, narration, lyrics and on-screen text on Script; who is in it and how it looks on Characters and look; what was chosen or turned down and why on Decisions. So the next agent knows the film without asking ${this.person}.`,
      this.startRule(),
      pins.length ? `Pinned now: ${pins.map(describeAnchor).join('; ')}.` : ''
    ]
      .filter(Boolean)
      .join(' ')
  }

  /** A Cut range's scene parts, each clip's with the file and the seconds of it the range uses (the Cut's frames, at `fps`, may not be the clip's own). */
  private withClips(parts: ScenePart[] | undefined, fps: number = STUDIO_FPS): (ScenePart & { clip_file?: string; clip_from_s?: number; clip_to_s?: number })[] | undefined {
    if (!parts) return undefined
    const scenes = this.plan().scenes
    return parts.map(p => {
      const sc = scenes.find(x => x.id === p.scene)
      const file = sc?.file
      if (!file) return p
      const abs = isAbsolute(file) ? file : join(this.folder, file)
      if (STILL.test(file)) return { ...p, clip_file: existsSync(abs) ? abs : file }
      // a scene Studio made counts its own frames: the clip's are where its timing put them
      const r = composes(sc) ? this.s.scenes[p.scene]?.renders.find(x => x.version === p.version && x.baseFrames) : undefined
      const map = r ? frameMap(sc, fps, r.baseFrames!) : null
      const src = (f: number) => (map ? map[Math.min(map.length - 1, Math.max(0, f))] : f)
      return { ...p, clip_file: existsSync(abs) ? abs : file, clip_from_s: +(src(p.from_frame) / fps).toFixed(3), clip_to_s: +((src(p.to_frame) + 1) / fps).toFixed(3) }
    })
  }

  /** The notes an agent has open, oldest first, with what is pinned and the pictures of both. */

  openNotes(agentId: string) {
    const mine = this.s.notes.filter(n => n.to === agentId && n.status !== 'done').reverse()
    for (const n of mine)
      if (!n.opened) {
        n.opened = this.now()
        n.status = 'opened'
      }
    this.push()
    const pins = this.pins()
    // what the person decided about this agent's shelf versions since it last looked
    const a = this.s.agents[agentId]
    // (by the maker as makerOf finds it: an agent that joined again under a new id still hears of its versions)
    const decided = this.s.shelf.filter(e => this.makerOf(e) === agentId && (e.decided ?? 0) > (a?.decisionsRead ?? 0))
    // and about its suggestions
    const suggested = this.s.notes.filter(n => n.by === agentId && n.suggest && (n.suggest.decided ?? 0) > (a?.decisionsRead ?? 0))
    // and about what it asked the person to make
    const answered = this.needs().filter(n => (n.by === agentId || n.also?.includes(agentId)) && (n.decided ?? 0) > (a?.decisionsRead ?? 0))
    if (a) a.decisionsRead = this.now()
    return {
      ...(answered.length ? { needs_answered: answered.map(n => ({ slot: n.slot, answer: n.filled ? `${this.person} gave it: shelf version ${this.s.shelf.find(e => e.id === n.filled)?.version ?? 1}, approved${n.promptBy === 'you' ? `, made from the prompt as ${this.person} changed it: “${n.prompt}”` : ''}` : 'not needed' })) } : {}),
      ...(suggested.length ? { suggestion_decisions: suggested.map(n => ({ id: n.id, text: n.text, decision: n.suggest!.state === 'kept' ? 'kept' : 'dismissed', ...(n.suggest!.stayed ? { still_in_plan: 'the plan changed after the person tried it, so its change was not taken back out; check the plan' } : {}) })) } : {}),
      ...(decided.length ? { shelf_decisions: decided.map(e => ({ slot: e.slot, version: e.version, title: e.title, decision: e.approved ? 'approved' : e.declined ? 'turned down' : 'undecided' })) } : {}),
      // what the Cut still lacks of what was approved: approving a version doesn't put it in the plan
      ...((lag => (lag.length ? { out_of_step: { lines: lag, what_to_do: `Nothing is added to the Cut automatically. Update a scene that plays an older approved version with ${a?.kind === 'hermes' ? 'conduit_studio, action plan' : 'studio_plan'}; for approved material, a master or an unclassified slot, ask ${this.person} where it belongs (classify a slot first when its role is unknown), or tell them why it stays out.` } } : {}))(this.outOfStep())),
      ...((offer => (offer ? { no_cut: offer } : {}))(this.noCutOffer())),
      read_first: mine.some(n => n.batch)
        ? `Notes that share a batch were sent together: ${this.person} decided them as one set. Work out how they affect each other (new music can change where cuts belong; taking out a range moves everything after it) before you change anything, then make them all. Never undo anything under keep.`
        : undefined,
      // beside a note's cut_version: whether the person was watching this cut or one before it
      working_cut_version: this.s.cuts.working?.version,
      notes: mine.map(n => ({
        id: n.id,
        batch: n.batch,
        what: describeAnchor(n),
        ...(n.by ? { started_by: 'you' } : {}),
        ...(n.suggest ? { your_suggestion: { changes_plan: !!n.suggest.plan, state: n.suggest.state } } : {}),
        text: n.text,
        ...(n.thread?.length ? { thread: n.thread.map(x => ({ by: x.by === 'you' ? this.person : x.by === agentId ? 'you' : (this.s.agents[x.by]?.name ?? 'an agent'), text: x.text, ...(x.done ? { closed_it: true } : {}) })) } : {}),
        seen_in: n.seenIn ?? 'the live Stage',
        scene: n.scene,
        scene_version_seen: n.sceneVersion,
        time_s: n.t,
        // a shelf clip's frame is the one showing at its own rate (none when that rate isn't known, never the Cut's);
        // a Cut note with no `fps` was assembled at 30; a stage note's seconds are the production's, as it renders
        frame: n.t == null ? undefined : n.asset ? (n.fps ? clipFrame(n.t, n.fps) : undefined) : Math.round(n.t * (n.fps ?? (n.cutFrames ? STUDIO_FPS : this.fps()))),
        ...(n.asset && n.fps && n.t != null ? { clip_fps: n.fps } : {}),
        track: n.track,
        cut_version: n.cutVersion,
        cut_frames: n.cutFrames,
        ...(n.cutFrames ? { cut_fps: n.fps ?? STUDIO_FPS } : {}),
        scene_ranges: this.withClips(n.sceneParts, n.fps),
        music_range_s: n.musicRange,
        sounds: n.sounds,
        music_file: n.musicFile ?? undefined,
        source: n.source ?? undefined,
        asset: n.asset ? { ...n.asset, file: this.s.shelf.find(e => e.id === n.asset!.id)?.file } : undefined,
        object: n.object ?? undefined,
        object_moves_at_s: n.moves ?? undefined,
        region_px: n.box ?? undefined,
        objects_in_region: n.inside ?? undefined,
        marked_px: n.mark && !(n.marks && n.marks.length > 1) ? { tool: n.mark.tool, points: n.mark.pts, frame_size: [n.mark.w, n.mark.h] } : undefined,
        marks:
          n.marks && n.marks.length > 1
            ? n.marks.map(m => ({ n: m.n, tool: m.mark.tool, points: m.mark.pts, frame_size: [m.mark.w, m.mark.h], at_s: m.t, frame: typeof m.t === 'number' && n.fps ? clipFrame(m.t, n.fps) : undefined }))
            : undefined,
        join: n.join ? { from: n.join[0], into: n.join[1] } : undefined,
        whole_film: n.film || undefined,
        ...(this.isClip(n.scene)
          ? { clip_file: this.clipFile(n.scene!) ?? this.plan().scenes.find(x => x.id === n.scene)?.file, clip_time_s: n.t }
          : { scene_url: n.scene ? this.sceneUrl(n.scene) : this.s.sceneUrl })
      })),
      keep: pins.map(c => ({ id: c.id, what: describeAnchor(c), why: c.text || undefined, scene_ranges: this.withClips(c.sceneParts, c.fps), track: c.track, sounds: c.sounds, object: c.object ?? undefined, region_px: c.box ?? undefined, marked_px: c.mark ? { tool: c.mark.tool, points: c.mark.pts, frame_size: [c.mark.w, c.mark.h] } : undefined, asset: c.asset, source: c.source ?? undefined })),
      images: [
        ...mine.flatMap(n => this.noteImages(n)),
        ...pins.flatMap(c => this.image(c.frame, `${c.id} (keep, do not change): ${describeAnchor(c)}${c.box ? ', the part to keep outlined in red' : ''}${c.mark ? ', the part to keep marked in gold' : ''}`))
      ]
    }
  }

  /** Closes (or with done=false keeps open) a note, and answers with the frames around the change as they look now. */
  async ack(agentId: string, id: string, summary: string, done = true): Promise<{ ok: boolean; already?: boolean; look?: string; images: Image[] } | null> {
    const n = this.s.notes.find(x => x.id === id && x.to === agentId)
    if (!n) return null
    if (n.status === 'done' && done) return { ok: true, already: true, images: [] }
    n.status = done ? 'done' : 'opened'
    n.reply = summary
    n.closed = this.now()
    ;(n.thread ??= []).push({ by: agentId, text: summary.slice(0, MAX_SAID), t: n.closed, ...(done ? { done: true } : {}) })
    const a = this.s.agents[agentId]
    if (a && done) a.lastCall = 0
    this.log(`${a?.name ?? 'agent'} answered ${n.id}: ${summary}`)
    if (done) this.passAfter()
    this.push()
    let images: Image[] = []
    try {
      images = [...this.noteImages(n).map(i => ({ ...i, caption: 'before: ' + i.caption })), ...(await this.checkFrames(n))]
    } catch (e) {
      this.log(`could not grab check frames for ${n.id}: ${(e as Error).message}`)
    }
    return {
      ok: true,
      look: images.length ? `Compare the frames below with the note. If they don't show the change asked for, say so with studio_ack done=false and fix it; the note reopens.` : undefined,
      images
    }
  }

  /**
   * What an agent says it's doing: a line, and its steps for this piece of work when it gives them (left as they
   * were when it doesn't; an empty list clears them). A piece of work starts when steps arrive after none or all
   * were done, or arrive with none done as a new list (no step in common with the last, or after some were done).
   */
  setStatus(agentId: string, text: string, steps?: AgentStep[]): void {
    const a = this.s.agents[agentId]
    if (!a) return
    const changed = a.status !== text
    a.status = text
    if (steps) {
      const before = a.steps ?? []
      // a revised list that shares a step with the last one is the same work (a step reworded or put in front)
      const restart = !steps.some(x => x.state === 'done') && (before.some(x => x.state === 'done') || !steps.some(x => before.some(y => y.text === x.text)))
      const fresh = !before.length || before.every(x => x.state === 'done') || restart
      if (!steps.length) delete a.steps
      else a.steps = steps
      if (steps.length && (fresh || !a.since)) a.since = this.now()
      if (!steps.length) delete a.since
    } else if (!a.steps?.length && (changed || !a.since)) a.since = this.now()
    this.push()
  }

  /** What an agent just did that the person would see: the Room shows it, with its time, while the agent is idle. */
  did(agentId: string, d: Omit<AgentDid, 'at'>): void {
    const a = this.s.agents[agentId]
    if (!a) return
    a.did = { kind: d.kind, ...(d.what?.trim() ? { what: d.what.trim().slice(0, 80) } : {}), at: this.now() }
    this.push()
  }

  /** A line of the Room's conversation with an agent Studio runs. */
  private chatLine(agentId: string, by: ChatLine['by'], text: string): void {
    const words = text.trim()
    if (!words) return
    const chats = (this.s.chats ??= {})
    const lines = (chats[agentId] ??= [])
    lines.push({ by, text: words.length > CHAT_LINE_CHARS ? `${words.slice(0, CHAT_LINE_CHARS - 1)}…` : words, t: this.now() })
    if (lines.length > CHAT_LINES) lines.splice(0, lines.length - CHAT_LINES)
    this.push()
  }

  /** What an agent Studio runs (by the key it gave it) said in its conversation: it shows in the Room. */
  said(key: string, text: string): void {
    const a = Object.values(this.s.agents).find(x => x.sessionId === key)
    if (a) this.chatLine(a.id, 'agent', text)
  }

  /** The person's words to an agent in the Room's conversation; the agent gets them as its next turn. */
  async chatSay(agentId: string, text: string): Promise<{ ok: boolean; why?: string }> {
    const a = this.s.agents[agentId]
    if (!a || roomTalk(a) !== 'stream') return { ok: false, why: 'That agent has no conversation in the Room.' }
    const words = text.trim().slice(0, CHAT_LINE_CHARS)
    if (!words) return { ok: false, why: 'Nothing to send.' }
    this.chatLine(a.id, 'you', words)
    // counted before the poke, so words sent while an earlier poke is still out count on from it; words that
    // weren't delivered are taken back, so a nudge that went with them comes with the next ones
    const said = (a.planSaid ?? 0) + 1
    a.planSaid = said
    const turn = this.planTurn(a.id)
    const lag = this.outOfStep()
    const told = lag.join(' ')
    // what the Cut lacks of what was approved, each time that changes (not every turn while it stands)
    const before = a.stepTold
    const behind = told && told !== before ? this.stepNote(lag) : null
    // marked told before the poke, so words sent while it's still out don't carry the same note again
    a.stepTold = told || undefined
    const nudge = [this.planNudge(a, said), behind].filter(Boolean).join('\n\n')
    let r: { ok: boolean; why?: string }
    try {
      r = await this.deps.reach.poke(a, nudge ? `${words}\n\n${nudge}` : words)
    } catch (e) {
      r = { ok: false, why: pokeReason(e) }
    }
    if (!r.ok) {
      // only while no delivered send or page write came since: one that did counted on from this one already
      const now = this.s.agents[agentId]
      if (now && (this.planDelivered.get(agentId) ?? 0) < turn && (now.planSaid ?? 0) > 0) now.planSaid = (now.planSaid ?? 0) - 1
      // what didn't go out (a note, or that the lag cleared) is told with the next words
      if (now && now.stepTold === (told || undefined)) now.stepTold = before
      this.chatLine(agentId, 'studio', `Not delivered: ${r.why ?? 'the agent didn’t take it'}`)
    } else {
      this.planDeliveredAt(a.id, turn)
      this.push()
    }
    return r
  }

  /** Each agent's sends and Plan writes, numbered in order, so a failed send can tell whether anything came after it. */
  private planTurns = new Map<string, number>()
  private planTurn(agentId: string): number {
    const n = (this.planTurns.get(agentId) ?? 0) + 1
    this.planTurns.set(agentId, n)
    return n
  }

  /** The turn of each agent's latest delivered send or written page: a failed send before it was counted on from. */
  private planDelivered = new Map<string, number>()
  private planDeliveredAt(agentId: string, turn: number): void {
    this.planDelivered.set(agentId, Math.max(this.planDelivered.get(agentId) ?? 0, turn))
  }

  /** An agent kept from before Studio noted who wrote the Plan learns whether it did, from the pages' versions by its name. */
  private seedPlanWrote(): void {
    const unknown = Object.values(this.s.agents).filter(a => a.planWrote === undefined)
    if (!unknown.length) return
    try {
      const writers = new Set(this.pages.names().flatMap(n => this.pages.versions(n).map(v => v.by)))
      // a name two agents share (Studio's Claude Code sessions are all "Claude") can't say which one wrote
      const named = new Map<string, number>()
      for (const a of Object.values(this.s.agents)) named.set(a.name, (named.get(a.name) ?? 0) + 1)
      for (const a of unknown) a.planWrote = named.get(a.name) === 1 && writers.has(a.name)
    } catch {
      // a Plan folder that can't be read now: the wording says "yet" until the agent writes
    }
  }

  /** What the Room tells an agent Studio runs when the Cut lags behind what the person approved (outOfStep). */
  stepNote(lag: string[]): string {
    const stale = lag.some(l => / plays version \d+ of “/.test(l) && /; .* approved version \d+\.$/.test(l))
    const update = stale ? ' Update a scene that plays an older approved version with studio_plan.' : ''
    const ask = `For approved material, a master or an unclassified slot, ask ${this.person} where it belongs (classify it first when its role is unknown), or tell them why it stays out.`
    return `[Studio: the Cut is behind what ${this.person} approved. ${lag.join(' ')} Nothing is added to the Cut automatically.${update} ${ask}]`
  }

  /**
   * What the Room adds to the person's words every PLAN_NUDGE_EVERY of them since the agent last wrote a page of the
   * Plan, so what they settle in the conversation lands on the Plan as they go (Eric, 2026-12-16: nothing reminded the
   * agent to fill in the pages); null on the words between. The person's line in the Room shows their words alone.
   */
  planNudge(a: Pick<Agent, 'planWrote'>, since: number): string | null {
    if (since < PLAN_NUDGE_EVERY || since % PLAN_NUDGE_EVERY) return null
    const unwritten = PAGE_STARTERS.filter(n => {
      const found = this.pages.find(n)
      return !found || !(this.pages.read(found) ?? '').trim()
    })
    const names = unwritten.length > 1 ? `${unwritten.slice(0, -1).join(', ')} and ${unwritten.at(-1)}` : (unwritten[0] ?? '')
    const when = a.planWrote ? 'since you last wrote a page of the Plan' : 'and you haven’t written a page of the Plan yet'
    return `[Studio: ${this.person} has said ${since} things in this conversation ${when}.${names ? ` ${names} ${unwritten.length === 1 ? 'is' : 'are'} not written yet.` : ''} If anything was settled (a line of the script, a look, a decision), write it on its page with studio_page now; if nothing was, carry on.]`
  }

  /**
   * A turn of an agent Studio runs ended with nothing after it: the process is idle, so what it last said it was doing
   * (and steps it left unfinished) is over, not still underway.
   */
  turnEnded(key: string): void {
    const a = Object.values(this.s.agents).find(x => x.sessionId === key)
    if (!a || (!a.status && !a.steps?.length)) return
    a.status = null
    delete a.steps
    delete a.since
    this.push()
  }

  // ---- the Stage

  setStage(o: { scene?: string; w?: number; h?: number; dur?: number }): void {
    if (o.scene && o.scene !== this.s.stage.scene) {
      this.s.stage.scene = o.scene
      if (!this.isClip(o.scene)) this.s.sceneUrl = this.sceneUrl(o.scene)
      this.rescan()
    }
    const resized = (!!o.w && o.w !== this.s.stage.w) || (!!o.h && o.h !== this.s.stage.h)
    if (o.w) this.s.stage.w = o.w
    if (o.h) this.s.stage.h = o.h
    if (o.dur) this.s.stage.dur = o.dur
    if (resized) {
      this.log(`frame size ${this.s.stage.w}×${this.s.stage.h}`)
      this.rescan()
    }
    this.push()
  }

  // ---- what the window draws

  /** What Home's card shows of an open production: its render and the agents at work, without building its view. */
  glance(): { rendering: StudioView['rendering']; working: { id: string; name: string; doing?: string }[] } {
    return {
      rendering: this.job ? { ...this.job } : null,
      working: Object.values(this.s.agents)
        .filter(a => shownState({ state: this.agentState(a), steps: a.steps }) === 'working')
        .map(a => ({ id: a.id, name: a.name, ...(a.status ? { doing: a.status } : {}) }))
    }
  }

  view(files: string, problem: string | null): StudioView {
    const version = this.planVersion()
    const encoding = this.deps.tools()?.video
    return {
      id: this.s.id,
      title: this.s.title,
      folder: this.folder,
      sceneUrl: this.stageUrl(),
      page: this.s.sceneUrl,
      stageScene: this.s.stage.scene,
      scenes: this.s.scenes,
      plan: this.plan(),
      cuts: this.s.cuts,
      passes: this.s.passes,
      // the Room orders threads by their last line: an old note answered just now stays in it
      notes: [...this.s.notes]
        .sort((a, b) => lastSaid(b) - lastSaid(a))
        .slice(0, 60)
        // a try the plan moved past: the Room's Undo would no longer put the plan back, so it says so
        .map(n => (n.suggest?.state === 'trying' && n.suggest.tried !== version ? { ...n, suggest: { ...n.suggest, stale: true } } : n)),
      changes: this.s.changes,
      shelf: this.shelfView(),
      // open asks first, then the newest answered, a few kept to show what was given
      needs: [...this.needs().filter(n => !n.filled && !n.dropped), ...this.needs().filter(n => n.filled || n.dropped).slice(0, 10)],
      sources: this.sources(),
      board: this.board(),
      idea: this.idea(),
      pages: this.pages.view(),
      facts: this.facts(),
      outOfStep: this.outOfStep(),
      agents: Object.values(this.s.agents).map(full => {
        // reachability needs the inbox key; the view never carries it
        const c = this.deps.reach.capabilities(full)
        const { token: _t, ...a } = full
        return { ...a, state: this.agentState(full), live: c.live, why: c.why }
      }),
      chats: Object.fromEntries(Object.entries(this.s.chats ?? {}).filter(([id]) => this.s.agents[id]).map(([id, lines]) => [id, lines.slice(-100)])),
      log: this.s.log.slice(0, 200),
      queue: [...this.queue],
      rendering: this.job ? { ...this.job } : null,
      exporting: this.exporting ? { ...this.exporting } : null,
      files,
      problem,
      ...(encoding ? { encoding } : {}),
      commands: this.commandAsks()
    }
  }

  /** A file of this production the window may load: only under `.conduit-studio`. */
  fileFor(rel: string): string | null {
    const f = resolve(this.data, rel)
    return f.startsWith(this.data + sep) && existsSync(f) ? f : null
  }

  private stills = new Map<string, Promise<string | null>>()
  private stillRun: Promise<unknown> = Promise.resolve()
  /**
   * A still of a shelf clip for its card (half a second in, or its first frame when it's shorter), made once and kept
   * in stills/ by the file's size and time: the Shelf and the Room draw these rather than a player for every clip, so
   * the clip the person plays never waits behind a dozen others loading. One at a time; null when there's none.
   */
  shelfStill(rel: string): Promise<string | null> {
    const f = this.fileFor(rel)
    const tools = this.deps.tools()
    if (!f || !VIDEO_FILE.test(f) || !this.s.shelf.some(e => samePath(e.file, f)) || !tools) return Promise.resolve(null)
    let stamp: string
    try {
      const st = statSync(f)
      stamp = `${st.size}:${Math.floor(st.mtimeMs)}`
    } catch {
      return Promise.resolve(null)
    }
    const out = join(this.data, STILLS_DIR, createHash('sha1').update(`${rel}\n${stamp}`).digest('hex').slice(0, 20) + '.jpg')
    if (existsSync(out)) return Promise.resolve(out)
    const running = this.stills.get(out)
    if (running) return running
    const made = this.stillRun
      .then(async () => {
        if (this.closed) return null
        mkdirSync(join(this.data, STILLS_DIR), { recursive: true })
        await poster(tools, f, 15, out, 30).catch(() => poster(tools, f, 0, out, 30))
        return out
      })
      .catch(e => (this.log(`no still of ${rel}: ${(e as Error).message.slice(0, 160)}`), null))
      .finally(() => this.stills.delete(out))
    this.stills.set(out, made)
    this.stillRun = made
    return made
  }
}

/** Where a production keeps its shelf clips' stills (Production.shelfStill): made again from the clips, so they never move with the film. */
export const STILLS_DIR = 'stills'

/** A plan's page address: none for null, blank or the text "null" (what a client sends for null when its copy of the tool only takes text). */
const pageAddressOf = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() && v.trim() !== 'null' ? v.trim() : undefined)

export const sceneOf = (url: string): string | null => {
  try {
    const u = new URL(url)
    return u.searchParams.get('s') || u.searchParams.get('scene')
  } catch {
    return null
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** A time as the plan keeps it: { value, rate } as given, or a plain number of frames at `fps`; undefined for anything else. */
/**
 * A scene as its picture's frames count it: a command that rendered just the scene's stretch wrote a file that
 * starts at its in, so in, out and the freezes move back by in.
 */
export function rangeOf(p: PlanScene, spec: RenderSpec | null): PlanScene {
  if (!spec || !rendersRange(spec) || p.file) return p
  const by = p.in ? secondsOf(p.in) : 0
  const back = (s: number) => Math.max(0, s - by)
  const ops = p.ops?.map(op =>
    op.op === 'freeze' ? { ...op, at: back(op.at) } : op.op === 'remap' ? { ...op, src: typeof op.src === 'number' ? back(op.src) : op.src.map(k => ({ ...k, v: back(k.v) })) } : op
  )
  return { ...p, in: undefined, out: p.out ? { value: back(secondsOf(p.out)), rate: 1 } : undefined, ...(ops ? { ops } : {}) }
}

/**
 * Whether a scene's source already starts at its first used frame: a scene Studio composes, or a range render
 * command over a file-less scene. Everything else (a clip, a code page, a whole-timeline command) starts at 0,
 * so its in, out and frame times move back by in.
 */
export function wholeScene(p: PlanScene, spec: RenderSpec | null = p.file ? null : p.render ?? null): boolean {
  return composes(p) || (!p.file && !!spec && rendersRange(spec))
}

export function timeOf(v: unknown, fps: number): RationalTime | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? { value: v, rate: fps } : undefined
  if (!v || typeof v !== 'object') return undefined
  const t = v as Record<string, unknown>
  const value = Number(t.value)
  const rate = Number(t.rate)
  return Number.isFinite(value) && value >= 0 && Number.isFinite(rate) && rate > 0 && rate < 1e6 ? { value, rate } : undefined
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

const MAX_BEATS = 200
/** A generator prompt, an agent's or the person's. */
const MAX_PROMPT = 4000
/** A generator's name. */
const MAX_TOOL = 60
/** Earlier prompts kept with an ask. */
const MAX_EARLIER = 10
const BEAT_REFS = 12
const BEAT_ID_CHARS = 64
const BEAT_TITLE_CHARS = 120
const BEAT_WHAT_CHARS = 2000
const BEAT_CAMERA_CHARS = 120
/** Longest a planned shot may run: an hour. */
const BEAT_SECONDS = 3600

/**
 * Beats as an agent or the file gives them: ids unique, text bounded, refs as slot names. An agent's
 * beats that break a limit are refused, saying which; the file's (by === null) keep every beat that
 * is still good, so one bad beat written by hand doesn't empty the Board.
 */
export function cleanBeats(raw: unknown, by: string | null): { beats: Beat[]; problem?: string } {
  if (!Array.isArray(raw)) return { beats: [], problem: 'beats is a list of { id, title, what?, camera?, seconds?, refs?, scene? }' }
  if (raw.length > MAX_BEATS && by !== null) return { beats: [], problem: `at most ${MAX_BEATS} beats` }
  const seen = new Set<string>()
  const beats: Beat[] = []
  // only a file read by hand gets here with more than MAX_BEATS: its first beats are kept, and that's said
  let skipped: string | undefined
  for (const x of (raw as Record<string, unknown>[]).slice(0, MAX_BEATS)) {
    const id = typeof x?.id === 'string' ? x.id.trim() : ''
    const title = typeof x?.title === 'string' ? x.title.trim() : ''
    const scene = typeof x?.scene === 'string' ? x.scene.trim() : ''
    const what = typeof x?.what === 'string' ? x.what.trim() : ''
    const camera = typeof x?.camera === 'string' ? x.camera.trim() : ''
    const secs = x?.seconds
    const named = Array.isArray(x?.refs) ? x.refs.filter((r): r is string => typeof r === 'string' && !!r.trim()).map(r => r.trim()) : []
    // too long is refused, never cut short behind the agent's back
    const problem =
      !id || !title ? 'each beat needs an id and a title'
      : id.length > BEAT_ID_CHARS ? `${id.slice(0, BEAT_ID_CHARS)}: a beat's id at most ${BEAT_ID_CHARS} characters`
      : title.length > BEAT_TITLE_CHARS ? `${id}: a beat's title at most ${BEAT_TITLE_CHARS} characters`
      : scene.length > BEAT_ID_CHARS ? `${id}: a beat's scene at most ${BEAT_ID_CHARS} characters`
      : what.length > BEAT_WHAT_CHARS ? `${id}: a beat's what at most ${BEAT_WHAT_CHARS} characters`
      : camera.length > BEAT_CAMERA_CHARS ? `${id}: a beat's camera at most ${BEAT_CAMERA_CHARS} characters`
      : secs !== undefined && secs !== null && !(typeof secs === 'number' && Number.isFinite(secs) && secs > 0 && secs <= BEAT_SECONDS) ? `${id}: a beat's seconds is how long it runs, more than 0 and at most ${BEAT_SECONDS}`
      : named.length > BEAT_REFS || named.some(r => r.length > BEAT_TITLE_CHARS) ? `${id}: a beat follows at most ${BEAT_REFS} shelf slots, each named in at most ${BEAT_TITLE_CHARS} characters`
      : seen.has(id) ? `two beats are called ${id}`
      : ''
    if (problem) {
      if (by !== null) return { beats: [], problem }
      skipped ??= problem
      continue
    }
    seen.add(id)
    const refs = Array.isArray(x.refs) ? named : undefined
    const prev = by === null && typeof x.by === 'string' ? x.by.slice(0, 64) : undefined
    beats.push({
      id,
      title,
      ...(what ? { what } : {}),
      ...(camera ? { camera } : {}),
      ...(typeof secs === 'number' ? { seconds: +secs.toFixed(2) } : {}),
      ...(refs?.length ? { refs } : {}),
      ...(scene ? { scene } : {}),
      ...(by ? { by } : prev ? { by: prev } : {})
    })
  }
  const cut = raw.length > MAX_BEATS ? `kept the first ${MAX_BEATS} of ${raw.length} beats` : undefined
  const problem = [cut, skipped].filter(Boolean).join('; ')
  return problem ? { beats, problem } : { beats }
}
