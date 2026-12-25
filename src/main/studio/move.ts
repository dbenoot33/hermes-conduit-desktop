/**
 * Moving a film between the person's computer and their Hermes host (CollaborativeIA Studio on iPhone, stage 4): a copy of
 * its folder the person asks for, never automatic (hermes-conduit-notifier's studio_move.py has the routes). What both
 * ends share: which of the folder's files go, and the film's record made to fit its new place (its paths, and the
 * Hermes its bots are reached on), so it opens there as it was.
 */
import { createHash, randomBytes } from 'node:crypto'
import { type BigIntStats, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { t } from '../../shared/i18n'
import { streamToFile } from '../hostFiles'
import { capped } from './hermes'
import { STILLS_DIR } from './production'

/** Folders of a production that don't go: tools' own, Studio's small copies for the phone and its shelf stills (made again). */
const STAYS = /^(node_modules|\.git|\.vite|\.next|\.cache|dist|out)$/
const STAYS_IN_DATA = new Set(['proxies', 'export', STILLS_DIR])
/** Files of Studio's own that belong to where the film was: its copy on Hermes, and Codex's and Claude Code's sessions there. */
const LOCAL_FILES = new Set(['mirror.json', 'codex.json', 'claude.json', 'claude-mcp.json'])
/**
 * Files Studio is still writing in its own folder, gone before they'd be copied, so a send listing one would stop: a
 * render or cut before its rename (.part.mp4, .tmp.mp4, the picture before its sound .v.mp4), the frames it spills
 * while composing (.frames), a cut's list (.mp4.txt), a still before its rename (poster.jpg.<pid>.<ms>.jpg) and a
 * frame it looks at (frames/tmp-*.png). And a record a crash left before its rename (.tmp, .part, the mirror's
 * .mirror.<pid>.json), which isn't the film's.
 */
const BEING_WRITTEN = /\.(part|tmp|v)\.mp4$|\.mp4\.txt$|\.frames$|\.(part|tmp)$|^\.mirror\.\d+\.json$|\.\d+\.\d+\.jpg$|^tmp-.*\.png$/

export interface MoveFile {
  path: string
  size: number
  /** When the host last wrote it, in ms, where its plugin says: a same-size save made while the film came shows. */
  mtime?: number
}

// Local only. A same-size save or a replacement can leave the old path and size intact.
function fileStamp(s: BigIntStats): string {
  return `${s.dev}:${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`
}

/** The files of a film's folder that move, by their path in it (with /), and their sizes. */
export function filmFiles(folder: string, stamps?: Map<string, string>): MoveFile[] {
  const out: MoveFile[] = []
  const walk = (dir: string, depth: number) => {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch (e) {
      if (stamps) throw e
      return
    }
    for (const name of names) {
      const f = join(dir, name)
      let st
      try {
        // a link is never followed: what moves is the film's own files, as Studio's own walk sees them
        st = lstatSync(f, { bigint: true, throwIfNoEntry: false })
      } catch (e) {
        if (stamps) throw e
        continue
      }
      if (!st || st.isSymbolicLink()) continue
      const rel = relative(folder, f).split(sep).join('/')
      if (st.isDirectory()) {
        // tools' folders at the top of the film's folder; one deeper (footage in a dist folder) is the film's
        if ((depth === 0 && STAYS.test(name)) || name === 'node_modules' || name === '.git' || (rel.startsWith('.conduit-studio/') && depth === 1 && STAYS_IN_DATA.has(name))) continue
        walk(f, depth + 1)
      } else if (st.isFile() && !name.endsWith('.conduit-part') && !(rel.startsWith('.conduit-studio/') && ((depth === 1 && LOCAL_FILES.has(name)) || BEING_WRITTEN.test(name)))) {
        out.push({ path: rel, size: Number(st.size) })
        stamps?.set(rel, fileStamp(st))
      }
    }
  }
  walk(folder, 0)
  return out
}

export function sha256File(f: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256')
    createReadStream(f)
      .on('data', c => h.update(c))
      .on('error', reject)
      .on('end', () => resolve(h.digest('hex')))
  })
}

const isWindowsPath = (p: string) => /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')

/**
 * A film's record (state.json's text) fit for its new place: every path in the folder it left (`from`) names the
 * same file in `to`, with `to`'s separators; its Hermes bots are reached on `hermes` there. Takes the text or what it
 * parses to (left as it is).
 */
export function movedState(text: string | unknown, from: string, to: string, hermes?: string): string {
  const fold = isWindowsPath(from)
  const fromN = from.replace(/\\/g, '/').replace(/\/+$/, '')
  const toSep = isWindowsPath(to) ? '\\' : '/'
  const toRoot = to.replace(/[\\/]+$/, '')
  const moved = (s: string): string => {
    const n = s.replace(/\\/g, '/')
    const same = fold ? n.toLowerCase().startsWith(fromN.toLowerCase()) : n.startsWith(fromN)
    if (!same) return s
    const rest = n.slice(fromN.length)
    if (rest && !rest.startsWith('/')) return s
    return toRoot + rest.split('/').join(toSep)
  }
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === 'string') return moved(v)
    if (Array.isArray(v)) return v.map(x => walk(x, key))
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]))
    return v
  }
  const s = walk(typeof text === 'string' ? JSON.parse(text) : text, '') as { agents?: Record<string, { kind?: string; host?: string }> }
  if (hermes) for (const a of Object.values(s.agents ?? {})) if (a && a.kind === 'hermes') a.host = hermes
  return JSON.stringify(s, null, 1)
}

/**
 * `file` written whole or left as it was. No part file stays after a failure, and one a crash leaves is named as every
 * part file is (`.conduit-part`), so a film's files never list it.
 */
export function writeWhole(file: string, text: string): void {
  const part = `${file}.${randomBytes(3).toString('hex')}.conduit-part`
  try {
    writeFileSync(part, text)
    renameSync(part, file)
  } catch (e) {
    try {
      rmSync(part, { force: true })
    } catch {
      // not a file of ours
    }
    throw e
  }
}

/**
 * A moved film's records fit for its new place: state.json always (one that can't be read stops the move), and the
 * plan in cut.json when it names a path in the old folder (written only then, so its version stays the same otherwise).
 */
export function moveRecords(data: string, from: string, to: string, hermes?: string): void {
  const state = join(data, 'state.json')
  if (existsSync(state)) {
    let fitted: string
    try {
      fitted = movedState(readFileSync(state, 'utf8'), from, to, hermes)
    } catch (e) {
      // the words alone, so the computer that sent the film shows them in its own language
      console.warn('CollaborativeIA Studio: a moved film’s record couldn’t be read:', (e as Error).message)
      throw new Error(t('Studio couldn’t read the film’s record. Try again in a moment.'))
    }
    writeWhole(state, fitted)
  }
  const cut = join(data, 'cut.json')
  if (!existsSync(cut)) return
  // a plan the disk won't give fails the move, as the record does: adopted, it would point into the folder it left
  let text: string
  try {
    text = readFileSync(cut, 'utf8')
  } catch (e) {
    // the words alone, so the computer that sent the film shows them in its own language
    console.warn('CollaborativeIA Studio: a moved film’s plan couldn’t be read:', (e as Error).message)
    throw new Error(t('Studio couldn’t read the film’s plan. Try again in a moment.'))
  }
  let moved: string | null = null
  try {
    const plan: unknown = JSON.parse(text)
    const fitted = movedState(plan, from, to)
    if (fitted !== JSON.stringify(plan, null, 1)) moved = fitted
  } catch {
    // one that can't be parsed is the film's to fix, as before the move
  }
  // one that can't be written fails the move too
  if (moved !== null) writeWhole(cut, moved)
}

/** A free folder for a film in `home`, by its name ("Anime", "Anime 2", …). */
export function freeFolder(home: string, name: string): string {
  const clean = name.replace(/[^\p{L}\p{M}\p{N}_ .()-]+/gu, '-').replace(/^[. ]+|[. ]+$/g, '') || 'Film'
  for (let i = 1; ; i++) {
    const f = join(home, i === 1 ? clean : `${clean} ${i}`)
    if (!existsSync(f)) return f
  }
}

/** A move that arrived whole on the host and the engine took (the plugin wrote ready.json; the engine renamed it taken.json). */
export interface Arrival {
  move: string
  film: string
  folder: string
}

/**
 * The moves the plugin finished for the engine: each one's folder put among the engine's films and its record made
 * to fit there; the engine opens it and says so (adopted.json), or why not (failed.json).
 */
export function takeArrivals(moves: string, films: string, hermes: string, here: (film: string) => boolean = () => false): Arrival[] {
  const out: Arrival[] = []
  // two sends of one film ready in the same pass: the first is the one
  const taken = new Set<string>()
  let names: string[]
  try {
    names = readdirSync(moves)
  } catch {
    return out
  }
  // a move whose folder already went among the films comes first, so a second send of that film waiting beside it
  // is the duplicate, never a second folder
  const placedFirst = new Map(names.map(m => [m, existsSync(join(moves, m, 'target.json')) && !existsSync(join(moves, m, 'staging')) ? 0 : 1]))
  names.sort((a, b) => placedFirst.get(a)! - placedFirst.get(b)!)
  for (const move of names) {
    const dir = join(moves, move)
    if (existsSync(join(dir, 'adopted.json')) || existsSync(join(dir, 'failed.json'))) continue
    const claim = join(dir, 'taken.json')
    if (existsSync(join(dir, 'ready.json'))) {
      // the move is the engine's once ready.json is renamed: the plugin stops a move by renaming the same file, so
      // exactly one of the two wins, and a move stopped meanwhile is never taken (nor a taken one stopped)
      try {
        renameSync(join(dir, 'ready.json'), claim)
      } catch {
        continue
      }
    } else if (!existsSync(claim)) continue // still coming (a taken one with no answer is the engine's, stopped midway)
    try {
      const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { film: string; folder: string }
      const { from } = JSON.parse(readFileSync(claim, 'utf8')) as { from: string }
      // taken by an engine that stopped after putting its folder among the films: that one is finished, never a
      // second copy made or the send said to fail
      const placed = join(dir, 'target.json')
      if (!existsSync(join(dir, 'staging')) && existsSync(placed)) {
        const folder = (JSON.parse(readFileSync(placed, 'utf8')) as { folder?: unknown } | null)?.folder
        if (taken.has(manifest.film)) {
          settleMove(moves, move, { why: t('Studio on your Hermes host has this film already, from an earlier send. Bring it here first, then send it again.') })
        } else if (here(manifest.film)) {
          taken.add(manifest.film)
          settleMove(moves, move, { film: manifest.film })
        } else if (typeof folder === 'string' && existsSync(folder)) {
          taken.add(manifest.film)
          out.push({ move, film: manifest.film, folder })
        } else settleMove(moves, move, { why: t('Studio on your Hermes host couldn’t take that film.') })
        continue
      }
      // sent twice (two sends ready in one pass, or the first taken while this one came): the film here stays the
      // only one, and the sender keeps its own copy, which may hold edits this one doesn't
      if (here(manifest.film) || taken.has(manifest.film)) {
        settleMove(moves, move, { why: t('Studio on your Hermes host has this film already, from an earlier send. Bring it here first, then send it again.') })
        continue
      }
      mkdirSync(films, { recursive: true })
      const target = freeFolder(films, manifest.folder || 'Film')
      // the record is fit for its new place while it's still the move's, so one that can't be read leaves no folder
      // among the films
      moveRecords(join(dir, 'staging', '.conduit-studio'), from, target, hermes)
      // where it goes, kept before it goes there, so a pass after a stop midway finds it
      writeWhole(placed, JSON.stringify({ folder: target }))
      renameSync(join(dir, 'staging'), target)
      taken.add(manifest.film)
      out.push({ move, film: manifest.film, folder: target })
    } catch (e) {
      settleMove(moves, move, { why: (e as Error).message })
    }
  }
  return out
}

/** How a move went, for the plugin to tell the computer that sent it. */
export function settleMove(moves: string, move: string, r: { film: string } | { why: string }): void {
  try {
    // whole or not there: the plugin reads it as soon as it appears
    writeWhole(join(moves, move, 'film' in r ? 'adopted.json' : 'failed.json'), JSON.stringify(r))
  } catch (e) {
    // the move's folder went meanwhile, or the disk refused: the engine's next pass tries again
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('CollaborativeIA Studio engine: a move’s answer couldn’t be written:', (e as Error).message)
    return
  }
  try {
    // the copy is a film now; the move's own files go (the plugin's sweep takes the folder after a day)
    rmSync(join(moves, move, 'staging'), { recursive: true, force: true })
  } catch (e) {
    console.warn('CollaborativeIA Studio engine: a move’s copy couldn’t be removed:', (e as Error).message)
  }
}

// ---- the computer's side: sending a film to the host, and taking one back

const BASE = '/api/plugins/conduit_push'
const MOVE_WAIT_MS = 120_000
const MAX_MOVE_FILE = 4 * 1024 ** 3

/** What the person sees before a move: what goes, what the other side already has, and the room there. */
export interface MoveSizes {
  send: number
  reused: number
  free: number
  fits: boolean
}

export interface MoveLink {
  http<T>(method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T>
  studioFile(path: string, signal?: AbortSignal, timeoutMs?: number): Promise<Response>
  upload(path: string, bytes: Uint8Array<ArrayBuffer>, timeoutMs?: number): Promise<unknown>
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
/** How long a move waits out a host that says it's had too many requests (a film of thousands of files) before giving up. */
const BUSY_WAIT_MS = 300_000

/**
 * One of a move's requests, tried again while the host turns it away for coming too fast (429): a film's files go one
 * after another as fast as the link carries them, and the host holds Studio's requests to so many a minute.
 */
async function unhurried<T>(go: () => Promise<T>): Promise<T> {
  const until = Date.now() + BUSY_WAIT_MS
  for (let wait = 2000; ; wait = Math.min(wait * 2, 15_000)) {
    try {
      return await go()
    } catch (e) {
      if ((e as { code?: number }).code !== 429 || Date.now() + wait > until) throw e
      await sleep(wait)
    }
  }
}
/** One file's transfer, as long as a large clip needs over a slow link (a file is at most MAX_MOVE_FILE). */
const FILE_MS = 1_800_000

/** A path inside a film's folder as the other side names it ('cuts/a.mp4'): never absolute, never a way out. */
export function insideFilm(path: unknown): path is string {
  return typeof path === 'string' && path.length > 0 && path.length < 1024 && !/[\\\0:]/.test(path) && path.split('/').every(x => x !== '' && x !== '.' && x !== '..')
}

/**
 * Sends a film's folder to the Hermes host: its files' hashes first, so the host links what it already has, the
 * person's yes on the sizes, then the rest, then the engine takes it. 'moved' once the engine has it; the folder here
 * is left as it was.
 */
export async function sendToHost(o: { link: MoveLink; film: { id: string; title: string; folder: string }; confirm: (s: MoveSizes) => Promise<boolean>; progress?: (done: number, total: number) => void }): Promise<'moved' | 'cancelled'> {
  const { link, film } = o
  const stamps = new Map<string, string>()
  const listed = filmFiles(film.folder, stamps)
  if (!listed.length) throw new Error(t('That film’s folder is empty.'))
  const files: (MoveFile & { sha256: string })[] = []
  for (const f of listed) {
    if (f.size > MAX_MOVE_FILE) throw new Error(t('{file} is too large to move.', { file: f.path }))
    files.push({ ...f, sha256: await sha256File(join(film.folder, ...f.path.split('/'))) })
  }
  const r = await unhurried(() => link.http<{ move: string; need: string[]; need_bytes: number; reused_bytes: number; free_bytes: number; fits: boolean }>('POST', `${BASE}/studio/moves`, { film: film.id, title: film.title, folder: film.folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop(), files }, 300_000))
  // stopped (or it never got far), taken by the host's engine already (409), or not known (the host didn't answer)
  const drop = (): Promise<'stopped' | 'taken' | 'unknown'> =>
    link.http('DELETE', `${BASE}/studio/moves/${r.move}`).then(
      () => 'stopped' as const,
      (e: unknown) => {
        const code = (e as { code?: number }).code
        return code === 409 ? 'taken' : code ? 'stopped' : 'unknown'
      }
    )
  // the host asks only for files this side listed; anything else is never read
  if (!Array.isArray(r.need) || r.need.some(p => typeof p !== 'string' || !stamps.has(p))) {
    await drop()
    throw new Error(t('Your Hermes host asked for a file that isn’t in this film.'))
  }
  const sizes = { send: r.need_bytes, reused: r.reused_bytes, free: r.free_bytes, fits: r.fits }
  if (!(await o.confirm(sizes)) || !r.fits) {
    await drop()
    return 'cancelled'
  }
  const changed = new Error(t('The film changed on this computer during the move. Try again in a moment.'))
  const checkFile = (path: string, file: string) => {
    let st
    try {
      st = lstatSync(file, { bigint: true })
    } catch {
      throw changed
    }
    if (!st.isFile() || fileStamp(st) !== stamps.get(path)) throw changed
  }
  // the error of a done whose stop the host didn't answer, until where the move stands says which it was
  let lost: unknown = undefined
  try {
    let done = 0
    for (const path of r.need) {
      const file = join(film.folder, ...path.split('/'))
      checkFile(path, file)
      const bytes = new Uint8Array(await readFile(file).catch(e => {
        checkFile(path, file)
        throw e
      }))
      await unhurried(() => {
        checkFile(path, file)
        return link.upload(`${BASE}/studio/moves/${r.move}/file?${new URLSearchParams({ path })}`, bytes, FILE_MS)
      })
      done += bytes.byteLength
      o.progress?.(done, r.need_bytes)
    }
    // Check the whole list, including files the host reused, immediately before each
    // attempt. A save can land even in the wait after a rate-limited done.
    await unhurried(() => {
      const now = new Map<string, string>()
      try {
        filmFiles(film.folder, now)
      } catch {
        throw changed
      }
      if (now.size !== stamps.size || listed.some(f => now.get(f.path) !== stamps.get(f.path))) throw changed
      return link.http('POST', `${BASE}/studio/moves/${r.move}/done`, { from: film.folder })
    })
  } catch (e) {
    // a done whose answer was lost may have handed the film over: then it's the engine's, and its answer is waited
    // for; a stop the host didn't answer either is settled by asking where the move stands
    const stop = await drop()
    // A failed local check stopped this attempt before done. A lost stop reply cannot turn it into a move.
    if (e === changed || stop === 'stopped') throw e
    if (stop === 'unknown') lost = e
  }
  const until = Date.now() + MOVE_WAIT_MS
  while (Date.now() < until) {
    await sleep(1000)
    const s = await link
      .http<{ state: string; why?: string }>('GET', `${BASE}/studio/moves/${r.move}`)
      .catch((e: unknown) => ((e as { code?: number }).code === 404 ? { state: 'gone', why: undefined } : null))
    // the done never got there, or the stop did after all: the send failed as it said
    if (lost !== undefined && (s?.state === 'sending' || s?.state === 'gone')) {
      if (s.state === 'sending') await drop()
      throw lost
    }
    if (s?.state === 'adopted') return 'moved'
    if (s?.state === 'failed') throw new Error(s.why ? t(s.why) : t('Studio on your Hermes host couldn’t take that film.'))
  }
  // nothing ever said where it stands: the send's own error, rather than a wait it may never have reached
  if (lost !== undefined) throw lost
  throw new Error(t('Studio on your Hermes host hasn’t taken the film yet. It will once its engine is running; try again in a minute.'))
}

/**
 * Brings a film that lives on the Hermes host to this computer, into a folder of its own in `home`: its files, its
 * record fit for here (its bots reached on `hermes`, the dashboard it came from), then the engine lets it go.
 * The folder, or null when the person said no.
 */
export async function bringHere(o: { link: MoveLink; film: string; home: string; hermes: string; free: (dir: string) => number; confirm: (s: MoveSizes) => Promise<boolean>; progress?: (done: number, total: number) => void }): Promise<string | null> {
  const { link } = o
  const r = await unhurried(() => link.http<{ folder: string; from: string; files: MoveFile[]; bytes: number }>('GET', `${BASE}/studio/moves/out/${encodeURIComponent(o.film)}`))
  // every file lands inside the new folder, whatever the host names
  if (!Array.isArray(r.files) || r.files.some(f => !insideFilm(f?.path))) throw new Error(t('Your Hermes host named a file outside the film.'))
  if (r.files.some(f => !Number.isSafeInteger(f.size) || f.size < 0)) throw new Error(t('Your Hermes host sent a list of the film’s files CollaborativeIA can’t read.'))
  // what fits is judged on the files' own sizes, and each is held to its size as it lands
  const bytes = r.files.reduce((n, f) => n + f.size, 0)
  mkdirSync(o.home, { recursive: true })
  const free = o.free(o.home)
  const fits = bytes + 2 * 1024 ** 3 <= free
  if (!(await o.confirm({ send: bytes, reused: 0, free, fits })) || !fits) return null
  if (!r.files.some(f => f.path === '.conduit-studio/state.json')) throw new Error(t('Studio couldn’t read the film’s record. Try again in a moment.'))
  const target = freeFolder(o.home, r.folder)
  // Only clean up a directory this move actually created.
  mkdirSync(target)
  try {
    let done = 0
    for (const f of r.files) {
      const path = join(target, ...f.path.split('/'))
      mkdirSync(join(path, '..'), { recursive: true })
      const response = await unhurried(() => link.studioFile(`${BASE}/studio/moves/out/${encodeURIComponent(o.film)}/file?${new URLSearchParams({ path: f.path })}`, undefined, FILE_MS))
      if (!response.body) throw new Error(t('{file} didn’t arrive.', { file: f.path }))
      await streamToFile(capped(response.body as import('node:stream/web').ReadableStream<Uint8Array>, f.size, size => t('That file is larger than {size}.', { size })), path)
      if (statSync(path).size !== f.size) throw new Error(t('{file} didn’t arrive.', { file: f.path }))
      done += f.size
      o.progress?.(done, bytes)
    }
    // the engine may have rendered or saved meanwhile: a film that changed while it came is no copy of it
    const again = await unhurried(() => link.http<{ files: MoveFile[] }>('GET', `${BASE}/studio/moves/out/${encodeURIComponent(o.film)}`))
    const was = new Map(r.files.map(f => [f.path, f]))
    const changed = (f: MoveFile) => {
      const before = was.get(f?.path)
      return !before || before.size !== f.size || (before.mtime !== undefined && before.mtime !== f.mtime)
    }
    // the same files, each once: a listing that names one twice can't stand in for one that's gone
    if (!Array.isArray(again.files) || again.files.length !== was.size || new Set(again.files.map(f => f?.path)).size !== was.size || again.files.some(changed))
      throw new Error(t('The film changed on your Hermes host while it was coming here. Try again in a moment.'))
    const data = join(target, '.conduit-studio')
    moveRecords(data, r.from, target, o.hermes)
    // Check the fitted record Studio will open before asking the host to let this film go.
    const state = JSON.parse(readFileSync(join(data, 'state.json'), 'utf8')) as { id?: string } | null
    if (state?.id !== o.film) throw new Error(t('Studio couldn’t read the film’s record. Try again in a moment.'))
  } catch (e) {
    // nothing half-made stays here
    rmSync(target, { recursive: true, force: true })
    throw e
  }
  // The host can queue the release before its reply is lost. Keep the complete
  // copy in either case, but only let the caller open it on acknowledgment.
  const reply = await unhurried(() => link.http<{ ok: boolean }>('POST', `${BASE}/studio/moves/out/${encodeURIComponent(o.film)}/release`)).catch(() => null)
  if (reply?.ok !== true) throw new Error(t('The copy is in {folder}. Studio couldn’t confirm whether your Hermes host released the film. Check before trying again.', { folder: target }))
  return target
}
