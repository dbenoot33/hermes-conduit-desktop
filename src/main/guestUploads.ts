/**
 * Files a guest sends to an owner: staged here under the app's data folder, then sent as
 * `guest.upload` chunks and checked with `guest.attach`, which answers what the owner still needs,
 * so a send after a quit or a lost chunk sends only that. A send goes only once every file it
 * names is stored whole. A file stays on its chat's draft until it's sent, removed or a day old,
 * so a chat closed and opened again, or a relaunch, still has it. Conduit on iPhone's twin is
 * GuestUploads.swift.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHUNK_BYTES, MAX_FILES_PER_SEND, MAX_FILE_BYTES, chunkCount, isOwnerInbox, isUploadId, kindOfName, newUploadId, safeName, type GuestFileKind, type GuestUploadRef } from '../shared/guestFiles'
import { GuestRequestError } from './guestSession'

/** Unfinished uploads are swept after a day, as the owner sweeps its half (guest_files.INCOMING_TTL_S). */
export const UPLOAD_TTL_MS = 24 * 3600 * 1000
/** Chunks in flight at once. */
const IN_FLIGHT = 4
/** Rounds of resending what attach says is missing before the send gives up. */
const ROUNDS = 3

export interface StagedUpload { upload: string; name: string; size: number; mime: string; kind: GuestFileKind; voice?: boolean }
/** The draft a file waits on: its chat (or a new chat with its bot), the sign-in it was picked under and which
 * sharing of the bot (GuestAccess.botShares). It's only ever shown under those. */
export interface UploadDraft { draft: string; bot: string; device: string; share?: string }
interface UploadState extends Partial<UploadDraft> { name: string; size: number; mime: string; sha256: string; at: number; sent: boolean; voice?: boolean }

/** A chat's draft, or a new chat's with one bot (GuestUploads.draftKey on iPhone). */
export const draftKey = (chat: string, bot: string) => (chat && chat !== 'new' ? `chat:${chat}` : `new:${bot}`)

export interface GuestUploading {
  uploadChunk(chunk: { upload: string; name: string; size: number; sha256: string; i: number; of: number; data: Buffer }): Promise<void>
  attach(upload: string): Promise<{ stored: true; size: number; name: string } | { stored: false; missing: number[] }>
}

export interface StoreOptions {
  /** Chunks sent so far of every chunk this send names, and the file they belong to. */
  onProgress?: (done: number, total: number, name: string) => void
  /** The person cancelled: stop between chunks. */
  cancelled?: () => boolean
}

export class GuestUploads {
  /** `root`: the uploads folder; each owner's files live in a folder of its own under it. */
  constructor(private readonly root: string, private readonly owner: string, private readonly now: () => number = Date.now) {
    // The owner's folder is root/<inbox>: nothing else may name it.
    if (!isOwnerInbox(owner)) throw new Error('not an owner inbox')
  }

  /** When the last file was kept, so ones picked together keep the order they were picked in. */
  private lastAt = 0

  private get folder() {
    return join(this.root, this.owner)
  }

  private dir(upload: string) {
    if (!isUploadId(upload)) throw new GuestRequestError('not_yours')
    return join(this.folder, upload)
  }

  private read(upload: string): UploadState | null {
    try {
      return JSON.parse(readFileSync(join(this.dir(upload), 'state.json'), 'utf8')) as UploadState
    } catch {
      return null
    }
  }

  /** Changes what's saved about an upload, over what's there now: another call may have changed the rest. */
  private update(upload: string, change: Partial<UploadState>): void {
    const state = this.read(upload)
    if (state) writeFileSync(join(this.dir(upload), 'state.json'), JSON.stringify({ ...state, ...change }), { mode: 0o600 })
  }

  private saved(): { upload: string; state: UploadState }[] {
    if (!existsSync(this.folder)) return []
    return readdirSync(this.folder).filter(isUploadId).flatMap((upload) => {
      const state = this.read(upload)
      return state && existsSync(join(this.dir(upload), 'data')) ? [{ upload, state }] : []
    })
  }

  private onDraft(on: UploadDraft) {
    return this.saved().filter(({ state }) => state.draft === on.draft && state.bot === on.bot && state.device === on.device && state.share === on.share
      && this.now() - state.at <= UPLOAD_TTL_MS)
  }

  /** The files waiting on a draft, oldest first. `taken`: the ones a send has, which are on no draft. */
  waiting(on: UploadDraft, taken: ReadonlySet<string> = new Set()): StagedUpload[] {
    return this.onDraft(on)
      .filter(({ upload }) => !taken.has(upload))
      .sort((a, b) => a.state.at - b.state.at || (a.upload < b.upload ? -1 : 1))
      .map(({ upload, state }) => ({ upload, name: state.name, size: state.size, mime: state.mime, kind: kindOfName(state.name), ...(state.voice ? { voice: true } : {}) }))
  }

  /** A new chat got its id: the files picked for it move to it. */
  move(uploads: readonly string[], draft: string): void {
    for (const upload of uploads) if (isUploadId(upload)) this.update(upload, { draft })
  }

  /** The owner stopped sharing some bots: what was picked for them goes, so sharing one again starts with an empty draft. */
  dropBots(kept: ReadonlySet<string>): void {
    for (const { upload, state } of this.saved()) if (state.bot && !kept.has(state.bot)) this.finished([upload])
  }

  /** Keeps a picked, pasted or recorded file for a send. Refused `too_large` past 16 MB. */
  stage(name: string, data: Buffer, mime: string, on?: UploadDraft, voice = false): StagedUpload {
    if (data.length > MAX_FILE_BYTES) throw new GuestRequestError('too_large')
    // Every window on the chat adds to the one draft, and a file being sent comes back if it's refused. A recording
    // is one message of its own, and takes the place of the last one refused.
    if (on && !voice && this.onDraft(on).length >= MAX_FILES_PER_SEND) throw new GuestRequestError('too_many_files')
    const clean = safeName(name)
    const upload = newUploadId(new Date(this.now()), randomBytes(16).toString('hex'))
    const dir = this.dir(upload)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'data'), data, { mode: 0o600 })
    this.lastAt = Math.max(this.now(), this.lastAt + 1)
    const state: UploadState = { name: clean, size: data.length, mime, sha256: createHash('sha256').update(data).digest('hex'), at: this.lastAt, sent: false,
      ...(on ? on : {}), ...(voice ? { voice } : {}) }
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state), { mode: 0o600 })
    return { upload, name: clean, size: data.length, mime, kind: kindOfName(clean), ...(voice ? { voice } : {}) }
  }

  remove(upload: string): void {
    if (isUploadId(upload)) rmSync(this.dir(upload), { recursive: true, force: true })
  }

  /**
   * The send went: its files are the owner's now. Off the draft first, then deleted: a copy that
   * can't be deleted yet (open in another program) is never offered again, and never fails a send
   * that went.
   */
  finished(uploads: readonly string[]): void {
    for (const upload of uploads) {
      try { this.update(upload, { draft: undefined }) } catch { /* deleted below, or swept */ }
      try { this.remove(upload) } catch { /* swept later */ }
    }
  }

  /** Stores every upload with the owner, resuming each from what it already holds. Throws the owner's code. */
  async store(session: GuestUploading, uploads: string[], options: StoreOptions = {}): Promise<GuestUploadRef[]> {
    const states = uploads.map((upload) => {
      const state = this.read(upload)
      if (!state) throw new GuestRequestError('upload_missing')
      return { upload, state }
    })
    const total = states.reduce((sum, { state }) => sum + chunkCount(state.size), 0)
    let done = 0
    options.onProgress?.(0, total, states[0]?.state.name ?? '')
    const progress = {
      /** `count` chunks are stored (sent, or the owner already held them): one for each chunk gone. */
      onChunk: (name: string, count = 1) => {
        // A worker finishing after the cancel isn't progress any more.
        if (options.cancelled?.()) return
        done = Math.min(total, done + count)
        options.onProgress?.(done, total, name)
      },
      cancelled: options.cancelled,
    }
    const refs: GuestUploadRef[] = []
    for (const { upload, state } of states) refs.push(await this.storeOne(session, upload, state, progress))
    // Everything this send names is stored now, even when chunks were resumed or retried.
    if (states.length && !options.cancelled?.()) options.onProgress?.(total, total, states.at(-1)!.state.name)
    return refs
  }

  private async storeOne(session: GuestUploading, upload: string, state: UploadState,
    progress: { onChunk: (name: string, count?: number) => void; cancelled?: () => boolean }): Promise<GuestUploadRef> {
    if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
    const of = chunkCount(state.size)
    // Marked sent before the first chunk goes, so a quit partway through asks the owner what it holds.
    let owed: number[] | null = null
    if (state.sent) {
      // Sent before (a quit, or a send that didn't take): ask the owner what it still needs first.
      const held = await this.attach(session, upload)
      if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
      if (held === 'stored') {
        progress.onChunk(state.name, of)
        return { upload, name: state.name }
      }
      if (held !== null) {
        owed = held.filter((i) => i < of)
        // The owner says not stored yet, but answers that nothing is missing: it holds the file whole.
        if (!owed.length) {
          progress.onChunk(state.name, of)
          return { upload, name: state.name }
        }
      }
      // The chunks the owner already holds are stored too (none when it holds none of it: `no_upload`).
      const heldChunks = of - (owed?.length ?? of)
      if (heldChunks > 0) progress.onChunk(state.name, heldChunks)
    } else {
      this.update(upload, { sent: true })
    }
    const data = readFileSync(join(this.dir(upload), 'data'))
    for (let round = 0; round < ROUNDS; round += 1) {
      if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
      await this.sendChunks(session, upload, state, data, owed?.length ? owed : Array.from({ length: of }, (_, i) => i), progress)
      // Cancel while the last chunks were in flight (or while attach waited) still cancels the send.
      if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
      const held = await this.attach(session, upload)
      if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
      if (held === 'stored') return { upload, name: state.name }
      if (held !== null) {
        owed = held.filter((i) => i < of)
        // Not stored yet but nothing missing: the owner holds the file whole, so don't resend every chunk.
        if (!owed.length) return { upload, name: state.name }
      }
    }
    throw new GuestRequestError('bad_upload')
  }

  /** What the owner still needs of an upload: 'stored', the missing chunks, or null when it has none of it (`no_upload`). */
  private async attach(session: GuestUploading, upload: string): Promise<'stored' | number[] | null> {
    try {
      const held = await session.attach(upload)
      return held.stored ? 'stored' : held.missing
    } catch (error) {
      if (error instanceof GuestRequestError && error.code === 'no_upload') return null
      throw error
    }
  }

  private async sendChunks(session: GuestUploading, upload: string, state: UploadState, data: Buffer, owed: number[],
    progress: { onChunk: (name: string, count?: number) => void; cancelled?: () => boolean }): Promise<void> {
    const queue = [...owed]
    const of = chunkCount(state.size)
    const worker = async () => {
      for (let i = queue.shift(); i !== undefined; i = queue.shift()) {
        if (progress.cancelled?.()) throw new GuestRequestError('cancelled')
        await session.uploadChunk({
          upload, name: state.name, size: state.size, sha256: state.sha256, i, of,
          data: data.subarray(i * CHUNK_BYTES, Math.min(state.size, (i + 1) * CHUNK_BYTES)),
        })
        progress.onChunk(state.name)
      }
    }
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, queue.length) }, worker))
  }

  /** At launch: what a quit left for more than a day is gone on the owner's side too. */
  sweep(): void {
    if (!existsSync(this.folder)) return
    for (const name of readdirSync(this.folder)) {
      const dir = join(this.folder, name)
      try {
        if (this.now() - statSync(dir).mtimeMs > UPLOAD_TTL_MS) rmSync(dir, { recursive: true, force: true })
      } catch { /* gone meanwhile */ }
    }
  }

  /** Leave or revoke: nothing of this owner's stays. */
  wipe(): void {
    rmSync(this.folder, { recursive: true, force: true })
  }
}
