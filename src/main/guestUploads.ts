/**
 * Files a guest sends to an owner: staged here under the app's data folder, then sent as
 * `guest.upload` chunks and checked with `guest.attach`, which answers what the owner still needs,
 * so a send after a quit or a lost chunk sends only that. A send goes only once every file it
 * names is stored whole. Conduit on iPhone's twin is GuestUploads.swift.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHUNK_BYTES, MAX_FILE_BYTES, chunkCount, isOwnerInbox, isUploadId, kindOfName, newUploadId, safeName, type GuestFileKind, type GuestUploadRef } from '../shared/guestFiles'
import { GuestRequestError } from './guestSession'

/** Unfinished uploads are swept after a day, as the owner sweeps its half (guest_files.INCOMING_TTL_S). */
export const UPLOAD_TTL_MS = 24 * 3600 * 1000
/** Chunks in flight at once. */
const IN_FLIGHT = 4
/** Rounds of resending what attach says is missing before the send gives up. */
const ROUNDS = 3

export interface StagedUpload { upload: string; name: string; size: number; mime: string; kind: GuestFileKind }
interface UploadState { name: string; size: number; mime: string; sha256: string; at: number; sent: boolean }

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

  /** Keeps a picked, pasted or recorded file for a send. Refused `too_large` past 16 MB. */
  stage(name: string, data: Buffer, mime: string): StagedUpload {
    if (data.length > MAX_FILE_BYTES) throw new GuestRequestError('too_large')
    const clean = safeName(name)
    const upload = newUploadId(new Date(this.now()), randomBytes(16).toString('hex'))
    const dir = this.dir(upload)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'data'), data, { mode: 0o600 })
    const state: UploadState = { name: clean, size: data.length, mime, sha256: createHash('sha256').update(data).digest('hex'), at: this.now(), sent: false }
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state), { mode: 0o600 })
    return { upload, name: clean, size: data.length, mime, kind: kindOfName(clean) }
  }

  remove(upload: string): void {
    if (isUploadId(upload)) rmSync(this.dir(upload), { recursive: true, force: true })
  }

  /** The send went: its files are the owner's now. */
  finished(uploads: string[]): void {
    for (const upload of uploads) this.remove(upload)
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
      state.sent = true
      writeFileSync(join(this.dir(upload), 'state.json'), JSON.stringify(state), { mode: 0o600 })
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
