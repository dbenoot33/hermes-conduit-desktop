/**
 * Files a guest is shown (a reply's pictures and files, a bot's picture): fetched from the owner
 * by offer in `guest.file` windows, checked against the owner's SHA-256, and kept under the app's
 * data folder for that owner. A file whose bytes don't match is never kept or shown. Conduit on
 * iPhone's twin is GuestDownloads.swift.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { FILE_WINDOW, MAX_FILE_BYTES, chunkCount, isFileName, isOfferId, isOwnerInbox, safeName, type GuestAvatar, type GuestFileRow } from '../shared/guestFiles'
import { GuestRequestError, type FileHead } from './guestSession'

export type DownloadOutcome =
  | { kind: 'ready'; path: string }
  /** The owner says it's gone or no longer this guest's. */
  | { kind: 'unavailable' }
  /** It couldn't be fetched whole, or its bytes didn't match: a later try starts again. */
  | { kind: 'failed' }

export interface GuestFetching {
  fileWindow(offer: string, from: number): Promise<{ head: FileHead; chunks: Map<number, Buffer> }>
}

/** A name for an arbitrary owner-supplied string (bot id, revision): plain hex, so distinct values
 * never share a name, even where names are compared case-folded, and nothing can leave the folder. */
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** Windows that bring nothing new before a fetch gives up. */
const EMPTY_WINDOWS = 2

export class GuestDownloads {
  private readonly running = new Map<string, Promise<DownloadOutcome>>()

  constructor(private readonly root: string, private readonly owner: string) {
    // The owner's folder is root/<inbox>: nothing else may name it.
    if (!isOwnerInbox(owner)) throw new Error('not an owner inbox')
  }

  private get folder() {
    return join(this.root, this.owner)
  }

  /** Where a file lives once fetched: inside this owner's folder, or null for a name that would leave it. */
  pathFor(offer: string, name: string): string | null {
    if (!isOfferId(offer)) return null
    const clean = isFileName(name) ? name : safeName(name)
    const path = resolve(this.folder, offer, clean)
    return path.startsWith(resolve(this.folder) + sep) ? path : null
  }

  /** A bot's pictures live in a folder of its own, so `work`'s cleanup can't reach `work-2`'s picture.
   * The folder is named by a digest of the id: ids that sanitize alike (`work_1`, `work*1`) or differ
   * only in case still get folders of their own on every filesystem. */
  private avatarDir(bot: string): string {
    return join(this.folder, 'avatars', digest(bot))
  }

  private avatarPath(bot: string, avatar: GuestAvatar): string {
    return join(this.avatarDir(bot), digest(avatar.revision))
  }

  /** The kept copy of a file, if it was fetched. */
  kept(file: GuestFileRow): string | null {
    const path = this.pathFor(file.file, file.name)
    return path && existsSync(path) ? path : null
  }

  fetch(session: GuestFetching, file: GuestFileRow): Promise<DownloadOutcome> {
    const path = this.pathFor(file.file, file.name)
    if (!path) return Promise.resolve({ kind: 'unavailable' })
    return this.once(file.file, path, session)
  }

  /** A bot's picture, kept by its revision: a new revision is fetched once and replaces the old. */
  fetchAvatar(session: GuestFetching, bot: string, avatar: GuestAvatar): Promise<DownloadOutcome> {
    const path = this.avatarPath(bot, avatar)
    return this.once(avatar.file, path, session, () => {
      const dir = this.avatarDir(bot)
      for (const name of existsSync(dir) ? readdirSync(dir) : []) {
        if (resolve(dir, name) !== path) rmSync(join(dir, name), { force: true })
      }
    })
  }

  private once(offer: string, path: string, session: GuestFetching, after?: () => void): Promise<DownloadOutcome> {
    if (existsSync(path)) return Promise.resolve({ kind: 'ready', path })
    const running = this.running.get(path)
    if (running) return running
    const work = this.download(offer, path, session).then((outcome) => {
      if (outcome.kind === 'ready') after?.()
      return outcome
    }).finally(() => this.running.delete(path))
    this.running.set(path, work)
    return work
  }

  /** Goes up on a wipe: a download that began before it writes nothing after. */
  private generation = 0

  private async download(offer: string, path: string, session: GuestFetching): Promise<DownloadOutcome> {
    const started = this.generation
    const chunks = new Map<number, Buffer>()
    let head: FileHead | null = null
    let from = 0
    let empty = 0
    try {
      while (head === null || from < head.of) {
        const window = await session.fileWindow(offer, from)
        if (head && (window.head.sha256 !== head.sha256 || window.head.of !== head.of)) return { kind: 'failed' } // it changed under the offer
        // Past 16 MB, or a chunk count that doesn't fit the size: refused before a byte is kept.
        if (window.head.size > MAX_FILE_BYTES || window.head.of !== chunkCount(window.head.size)) return { kind: 'failed' }
        head = window.head
        let added = 0
        for (const [i, data] of window.chunks) {
          if (i >= from && i < Math.min(head.of, from + FILE_WINDOW) && !chunks.has(i)) {
            chunks.set(i, data)
            added += 1
          }
        }
        empty = added ? 0 : empty + 1
        if (empty >= EMPTY_WINDOWS) return { kind: 'failed' }
        while (from < head.of && chunks.has(from)) from += 1
      }
    } catch (error) {
      if (error instanceof GuestRequestError && (error.code === 'gone' || error.code === 'not_yours')) return { kind: 'unavailable' }
      return { kind: 'failed' }
    }
    const bytes = Buffer.concat(Array.from({ length: head.of }, (_, i) => chunks.get(i)!))
    if (bytes.length !== head.size || createHash('sha256').update(bytes).digest('hex') !== head.sha256) return { kind: 'failed' }
    // Left or revoked meanwhile: nothing of this owner's is written back.
    if (started !== this.generation) return { kind: 'unavailable' }
    mkdirSync(join(path, '..'), { recursive: true, mode: 0o700 })
    const part = `${path}.part`
    writeFileSync(part, bytes, { mode: 0o600 })
    renameSync(part, path)
    return { kind: 'ready', path }
  }

  /** Leave or revoke: nothing of this owner's stays. */
  wipe(): void {
    this.generation += 1
    rmSync(this.folder, { recursive: true, force: true })
  }
}
