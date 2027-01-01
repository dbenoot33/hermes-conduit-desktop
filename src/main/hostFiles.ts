/**
 * Saving a file that lives on the Hermes host: its name for the save dialog,
 * the dashboard path it's read from, a data URL's bytes for a Hermes
 * without /api/fs/download, and the download written into place whole.
 */
import { createWriteStream } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { open, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream } from 'node:stream/web'

/** How long a download may go without a byte before the save gives up. */
export const DOWNLOAD_IDLE_MS = 60_000

/** The file's own name, safe as a save dialog's default: the last part of a host path, no folder or odd characters. */
export function hostFileName(path: string): string {
  const last = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? ''
  const clean = last.replace(/[<>:"|?*\u0000-\u001f]/g, '_').trim()
  return clean && clean !== '.' && clean !== '..' ? clean.slice(0, 200) : 'file'
}

/** The Kanban plugin's download route for an attachment, naming the board when one is picked. */
export function kanbanAttachmentPath(id: string, board: string | null): string {
  return `/api/plugins/kanban/attachments/${encodeURIComponent(id)}${board ? `?board=${encodeURIComponent(board)}` : ''}`
}

/**
 * Export Chat (desktop issue 1069): Hermes' own export of a chat, its row and
 * every message as JSON, the file Hermes Desktop's Export session saves and
 * the dashboard's Import reads back. In a profile's scope when it isn't the
 * default.
 */
export function chatExportPath(id: string, profile?: string): string {
  const path = `/api/sessions/${encodeURIComponent(id)}/export`
  return profile && profile !== 'default' ? `${path}?profile=${encodeURIComponent(profile)}` : path
}

/** Windows' device names, which can't start a file's name before its first dot, whatever follows. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i

/** The save dialog's name for a chat's export: its title, safe as a file name, or the start of its id. */
export function chatExportName(title: string, id: string): string {
  const clean = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').trim()
  const name = clean.slice(0, 120).trim() || `Chat ${id.replace(/[^\w-]/g, '').slice(0, 8) || 'export'}`
  return `${RESERVED_NAME.test(name) ? name.replace(/^[^.]+/, (device) => `${device} chat`) : name}.json`
}

/**
 * What `Connection.download` streams: files on the host, a Kanban task's
 * attachments (the board's own download link), and a chat's export.
 */
export function isDownloadPath(path: string): boolean {
  return path.startsWith('/api/fs/') || path.startsWith('/api/plugins/kanban/attachments/') || /^\/api\/sessions\/[^/?]+\/export(?:\?|$)/.test(path)
}

/**
 * Whether an attachment download answered with the dashboard's own page (a
 * route it doesn't know) rather than the file: HTML for a file that isn't a
 * page. An attachment named .html, .htm or .xhtml is the file.
 */
export function isDashboardPage(contentType: string | null, filename: string): boolean {
  return /text\/html/i.test(contentType ?? '') && !/\.x?html?$/i.test(filename.trim())
}

/**
 * Whether a refused download was the dashboard's page saying it has no such
 * route (an older Hermes): HTML with 404 or 405. A proxy's HTML error page
 * (502, 503, 403) is a failure to try again, not a missing route.
 */
export function isMissingRoutePage(status: number, contentType: string | null): boolean {
  return (status === 404 || status === 405) && /text\/html/i.test(contentType ?? '')
}

/**
 * `/api/fs/download`, `/api/fs/read-data-url` or `/api/fs/read-text` for `path`, in a profile's scope when it
 * isn't the default. With a chat's `sessionId`, Hermes reads the path as that chat's tools do: a relative one
 * in the chat's folder, a sandbox's in its sandbox.
 */
export function hostFilePath(route: 'download' | 'read-data-url' | 'read-text', path: string, profile?: string, sessionId?: string): string {
  const query = `path=${encodeURIComponent(path)}`
  const scoped = profile && profile !== 'default' ? `/api/fs/${route}?${query}&profile=${encodeURIComponent(profile)}` : `/api/fs/${route}?${query}`
  return sessionId ? `${scoped}&session_id=${encodeURIComponent(sessionId)}` : scoped
}

/** The bytes a window sent to be saved or copied: of a view on a larger buffer, only the view's own. */
export function sentBytes(data: ArrayBuffer | ArrayBufferView): Buffer {
  return data instanceof ArrayBuffer ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength)
}

/** A base64 data URL's bytes, or null when it isn't one. */
export function dataUrlBytes(value: unknown): Buffer | null {
  if (typeof value !== 'string') return null
  const match = /^data:[^,;]*(?:;[^,;]*)*;base64,(.*)$/s.exec(value)
  return match ? Buffer.from(match[1]!, 'base64') : null
}

/**
 * Streams a download to `destination` through a `.conduit-part` file beside
 * it, renamed into place only once every byte is in. A transfer cut short, or
 * one that sends nothing for `idleMs`, removes the part and throws, so the
 * chosen path never holds a truncated file and a file already there is left
 * as it was (desktop#206). Each save has its own part file (24 random bits),
 * so two saves to the same path practically never write into one (about one
 * in 16.7 million for two at once), and it's flushed to disk before the
 * rename, so a crash can't leave an empty file in its place (desktop#216).
 * Its name stays short (a Windows path near MAX_PATH), and part files of the
 * same destination a crash left over a day ago are swept as a save starts.
 * `abort` stops the request that feeds `body`.
 */
export async function streamToFile(body: ReadableStream, destination: string, abort?: () => void, idleMs = DOWNLOAD_IDLE_MS): Promise<void> {
  const part = `${destination}.${randomBytes(3).toString('hex')}.conduit-part`
  await sweepStaleParts(destination)
  let timer: ReturnType<typeof setTimeout> | undefined
  const stalled = new Transform({
    transform(chunk, _encoding, done) {
      arm()
      done(null, chunk)
    }
  })
  const arm = () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      abort?.()
      stalled.destroy(new Error('The download stopped sending.'))
    }, idleMs)
  }
  arm()
  try {
    await pipeline(Readable.fromWeb(body), stalled, createWriteStream(part))
    const written = await open(part, 'r+')
    try {
      await written.sync()
    } finally {
      await written.close()
    }
    await rename(part, destination)
  } catch (error) {
    await rm(part, { force: true }).catch(() => undefined)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export const STALE_PART_MS = 24 * 60 * 60 * 1000

/**
 * A part file's name after its destination's, as each build named it:
 * `.<6 hex>.conduit-part` now, `.<pid>-<8 hex>.conduit-part` and a bare
 * `.conduit-part` before (desktop#238, desktop#213). So `foo.txt`'s sweep
 * never takes `foo.txt.bak.<hex>.conduit-part`, another destination's.
 */
const PART_SUFFIX = /^(?:[0-9a-f]{6}\.|\d+-[0-9a-f]{8}\.)?conduit-part$/

/**
 * Whether `name` is one of `destination`'s part files. On Windows and the
 * Mac, whose folders ignore case, `Report.png`'s save takes `report.png`'s
 * leftovers too.
 */
export function isPartOf(name: string, destination: string, caseless = process.platform === 'win32' || process.platform === 'darwin'): boolean {
  const prefix = `${basename(destination)}.`
  const head = name.slice(0, prefix.length)
  return (caseless ? head.toLowerCase() === prefix.toLowerCase() : head === prefix) && PART_SUFFIX.test(name.slice(prefix.length))
}

/** Removes `destination`'s part files older than STALE_PART_MS, left by a save a crash cut off. */
export async function sweepStaleParts(destination: string, now = Date.now()): Promise<void> {
  const dir = dirname(destination)
  try {
    for (const name of await readdir(dir)) {
      if (!isPartOf(name, destination)) continue
      const path = join(dir, name)
      const info = await stat(path).catch(() => null)
      if (info && now - info.mtimeMs > STALE_PART_MS) await rm(path, { force: true }).catch(() => undefined)
    }
  } catch {
    // A folder that can't be listed has nothing to sweep here; the save says what's wrong.
  }
}

/** `range` (`bytes=0-1`) asks for a stretch of the file, for a player that streams it. */
export type Download = (signal: AbortSignal, range?: string) => Promise<Response>
export type DataUrl = (signal?: AbortSignal) => Promise<Buffer | null>
import type { PageRead } from '../shared/viewFileRules'

/** Hermes' read of a file as text (/api/fs/read-text): text, a page copy for a read cut short or binary, or nothing usable. */
export type ReadText = () => Promise<PageRead>

/**
 * Copies a host file to `file` (desktop#554's viewer and Open in Browser):
 * from `download`'s stream, or `dataUrl`'s bytes for a Hermes without the
 * download route, which `download` says by throwing a 404 or 405, or by
 * answering with the dashboard's own page (HTML). `page` is a page's copy,
 * whose own download answers as HTML, so that's taken as the file. `cancel`
 * stops it, and a stopped copy leaves no file.
 */
export async function copyDown(file: string, download: Download, dataUrl: DataUrl, cancel?: AbortSignal, page = false): Promise<void> {
  const stop = new AbortController()
  const onCancel = () => stop.abort()
  cancel?.addEventListener('abort', onCancel)
  const cancelled = () => Object.assign(new Error('cancelled'), { code: 'cancelled' })
  try {
    if (cancel?.aborted) throw cancelled()
    const response = await download(stop.signal)
    if (!page && /text\/html/i.test(response.headers.get('content-type') ?? '')) {
      void response.body?.cancel().catch(() => undefined)
      throw Object.assign(new Error('no download route'), { code: 404 })
    }
    if (!response.body) throw new Error('no body')
    await streamToFile(response.body as ReadableStream, file, () => stop.abort())
  } catch (error) {
    const code = (error as { code?: unknown }).code
    if ((code !== 404 && code !== 405) || stop.signal.aborted) throw error
    const bytes = await dataUrl(stop.signal)
    if (cancel?.aborted) throw cancelled()
    if (!bytes) throw Object.assign(new Error('unreadable'), { code: 415 })
    await writeFile(file, bytes)
  } finally {
    cancel?.removeEventListener('abort', onCancel)
  }
}
