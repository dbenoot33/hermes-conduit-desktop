/**
 * Host files a chat's file card opens in Conduit's viewer (desktop#554), as
 * the phone's card opens them in its viewers: a picture, a sound, a video or
 * a PDF is copied down to a folder of Conduit's own in the system's temporary
 * folder and served from the file scheme, which answers byte ranges so a
 * player can seek. A video or a sound plays as it arrives instead, where
 * Hermes answers ranges: the scheme asks the host for each stretch the
 * player wants, and nothing is copied down (Eric 2026-12-16). The six copies used last are kept and the rest removed,
 * but for a copy a viewer still shows, which stays until that viewer closes (desktop#2546); the folder is emptied as
 * Conduit starts and as it quits. A page opened in the browser is copied there too. The rules are in
 * src/shared/viewFileRules.ts.
 */
import { app, protocol, shell } from 'electron'
import { createReadStream, rmSync } from 'node:fs'
import { mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { DOWNLOAD_IDLE_MS, copyDown, hostFileName, type DataUrl, type Download, type ReadText } from './hostFiles'
import { wallpaperRequestFile } from '../shared/backgroundRules'
import { wallpaperFolder } from './wallpaper'
import { FILE_SCHEME, KEPT_VIEWS, byteRange, isPagePath, pageReadResult, rangeTotal, stagedViewName, streamsType, viewedFileUrl, viewedType } from '../shared/viewFileRules'

interface View {
  /** The copy on disk; '' for a streamed view. */
  file: string
  type: string
  /** A video or sound streamed from the host: its size, and a stretch of it asked for there. */
  stream?: { size: number; fetch: Download }
}

const views = new Map<string, View>()
/** Files a guest fetched from an owner (guestDownloads.ts): kept in the app's data folder, never removed by this file's eviction. */
const guestViews = new Map<string, View>()

const folder = () => join(app.getPath('temp'), 'conduit-view')

/** Removes the copies; one another program holds open (a page the browser still shows) stays, and startup or quit carries on. */
function emptyFolder(): void {
  try {
    rmSync(folder(), { recursive: true, force: true })
  } catch (error) {
    console.warn('CollaborativeIA: viewed files left in place', error)
  }
}

/** The scheme's privileges, registered with the page scheme's before the app is ready. */
export const FILE_SCHEME_PRIVILEGES = { scheme: FILE_SCHEME, privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true } }

/** Once the app is ready: empties what an earlier run left and serves the copies. */
export function serveViewedFiles(): void {
  emptyFolder()
  app.on('will-quit', emptyFolder)
  protocol.handle(FILE_SCHEME, async request => {
    const url = new URL(request.url)
    // The background pictures' addresses (wallpaper.ts): the Everywhere copy and bots' own, apart from the temporary copies.
    const wallpaper = wallpaperRequestFile(url)
    const view: View | undefined = wallpaper ? { file: join(wallpaperFolder(), wallpaper), type: 'image/png' } : (servedView(url.hostname) ?? guestViews.get(url.hostname))
    if (view?.stream) return streamed(view.type, view.stream, request)
    const size = view ? await stat(view.file).then(s => s.size, () => null) : null
    if (!view || size === null) return new Response('Not found', { status: 404 })
    const headers: Record<string, string> = {
      'Content-Type': view.type,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
    const range = byteRange(request.headers.get('range'), size)
    if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
    const { start, end } = range ?? { start: 0, end: size - 1 }
    headers['Content-Length'] = String(Math.max(0, end - start + 1))
    if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`
    const body = size === 0 ? null : (Readable.toWeb(createReadStream(view.file, { start, end })) as unknown as globalThis.ReadableStream)
    return new Response(body, { status: range ? 206 : 200, headers })
  })
}

/** A stretch of a streamed video or sound, asked of the host as the player asks for it. */
async function streamed(type: string, stream: NonNullable<View['stream']>, request: Request): Promise<Response> {
  const { size } = stream
  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  }
  const range = byteRange(request.headers.get('range'), size)
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
  const { start, end } = range ?? { start: 0, end: size - 1 }
  const stop = new AbortController()
  request.signal?.addEventListener('abort', () => stop.abort(), { once: true })
  const upstream = await stream.fetch(stop.signal, `bytes=${start}-${end}`).catch(() => null)
  if (upstream?.status === 416) {
    void upstream.body?.cancel().catch(() => undefined)
    const total = /\/(\d+)$/.exec(upstream.headers.get('content-range') ?? '')?.[1] ?? String(size)
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${total}` } })
  }
  if (!upstream?.body || (upstream.status !== 206 && upstream.status !== 200)) {
    void upstream?.body?.cancel().catch(() => undefined)
    return new Response('The file is no longer on your Hermes host', { status: 502 })
  }
  const body = watched(upstream.body as unknown as ReadableStream<Uint8Array>, stop)
  const length = upstream.headers.get('content-length')
  if (upstream.status === 200) {
    // the host sent this stretch whole after all: the player gets the whole file, as from any server ignoring ranges
    if (length) headers['Content-Length'] = length
    return new Response(body as unknown as globalThis.ReadableStream, { status: 200, headers })
  }
  // the host's own word on the stretch it sent, so the headers match the body
  // with no length of its own, the stretch the host says it sent, never the one asked for
  const sent = /^bytes (\d+)-(\d+)\//.exec(upstream.headers.get('content-range') ?? '')
  headers['Content-Length'] = length ?? String(sent ? Number(sent[2]) - Number(sent[1]) + 1 : end - start + 1)
  if (!range) return new Response(body as unknown as globalThis.ReadableStream, { status: 200, headers })
  headers['Content-Range'] = upstream.headers.get('content-range') ?? `bytes ${start}-${end}/${size}`
  return new Response(body as unknown as globalThis.ReadableStream, { status: 206, headers })
}

/**
 * `body` passed on as it comes, aborting `stop` when the host goes quiet for `idleMs` while the player waits on it,
 * as a copy down is bounded (hostFiles' DOWNLOAD_IDLE_MS). A player that stops asking (paused) isn't the host going
 * quiet: the clock runs only while a chunk is awaited.
 */
export function watched(body: ReadableStream<Uint8Array>, stop: AbortController, idleMs = DOWNLOAD_IDLE_MS): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      let quiet = false
      const timer = setTimeout(() => {
        quiet = true
        stop.abort()
        void reader.cancel().catch(() => undefined)
      }, idleMs)
      try {
        const { done, value } = await reader.read()
        // a stretch cut short must not read as one that ended
        if (quiet) controller.error(new Error('The Hermes host stopped sending this file'))
        else if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      } finally {
        clearTimeout(timer)
      }
    },
    cancel(reason) {
      stop.abort()
      return reader.cancel(reason)
    }
  })
}

/** The file's size when its host streams it (answers a range), else null: it's copied down instead. */
async function streamSize(download: Download, cancel?: AbortSignal): Promise<number | null> {
  if (cancel?.aborted) return null
  const stop = new AbortController()
  const onCancel = () => stop.abort()
  cancel?.addEventListener('abort', onCancel)
  try {
    const response = await download(stop.signal, 'bytes=0-1')
    const size = rangeTotal(response.status, response.headers.get('content-range'))
    // only the headers were wanted: a host that ignored the range would send the whole file
    stop.abort()
    void response.body?.cancel().catch(() => undefined)
    return size
  } catch {
    // the copy says why, or reads it as a data URL
    return null
  } finally {
    cancel?.removeEventListener('abort', onCancel)
  }
}

/** Copies `path` down for the viewer and gives its address; null when the viewer doesn't show this kind of file from a copy. `ticket`: the viewer showing it, which keeps the copy until it says it is done (desktop#2546). */
export async function viewHostFile(path: string, download: Download, dataUrl: DataUrl, cancel?: AbortSignal, ticket?: string): Promise<string | null> {
  const type = viewedType(path)
  if (!type) return null
  const id = randomUUID()
  if (ticket) making.add(ticket)
  try {
    // a video or a sound plays as it arrives, never copied down whole first
    const size = streamsType(type) ? await streamSize(download, cancel) : null
    if (size !== null) return keepView(id, { file: '', type, stream: { size, fetch: download } }, path, ticket)
    await mkdir(folder(), { recursive: true })
    const file = join(folder(), id)
    await copyDown(file, download, dataUrl, cancel)
    return keepView(id, { file, type }, path, ticket)
  } finally {
    if (ticket) {
      making.delete(ticket)
      letGo.delete(ticket)
    }
  }
}

/**
 * Writes a file staged in the composer (its bytes, base64) for the viewer and
 * gives its address, so it's checked before it's sent as a sent file is
 * (desktop#611); null when the viewer doesn't show it from a copy. The copy
 * is one of the six kept, as a file card's. `ticket`: the viewer showing it
 * keeps it until it says it is done (desktop#2546).
 */
export async function viewStagedFile(name: string, mime: string, base64: string, ticket?: string): Promise<string | null> {
  const viewed = stagedViewName(name, mime)
  const type = viewed ? viewedType(viewed) : null
  if (!viewed || !type) return null
  if (ticket) making.add(ticket)
  try {
    await mkdir(folder(), { recursive: true })
    const id = randomUUID()
    const file = join(folder(), id)
    await writeFile(file, Buffer.from(base64, 'base64'))
    return keepView(id, { file, type }, viewed, ticket)
  } finally {
    if (ticket) {
      making.delete(ticket)
      letGo.delete(ticket)
    }
  }
}

/**
 * A guest's fetched file, served from where guestDownloads.ts keeps it: one address per file, the
 * same every time, so a chat's pictures load again without a second copy.
 */
export function viewGuestFile(file: string, name: string): string {
  const id = 'g' + createHash('sha256').update(file).digest('hex').slice(0, 40)
  guestViews.set(id, { file, type: viewedType(name) ?? 'application/octet-stream' })
  return viewedFileUrl(id, name)
}

/** The views a viewer is still showing, by the ticket each viewer gave its copy (desktop#2546). */
const shownIn = new Map<string, string>()
/** Tickets whose copy is still being made, and those a viewer let go of before it arrived (desktop#2546). */
const making = new Set<string>()
const letGo = new Set<string>()

/**
 * The viewer that gave `ticket` is done with its copy: it can be removed again when too many are kept. A copy a
 * viewer closed on goes back to the six, the one asked for longest ago first. A viewer that closes while its copy
 * is still being made is remembered, so the copy is not pinned when it arrives: no one would ever let it go again.
 */
export function releaseView(ticket: string): void {
  if (!shownIn.delete(ticket)) {
    if (making.has(ticket)) letGo.add(ticket)
    return
  }
  trimViews()
}

/**
 * Serves a copy (or a stream) under `id`, removing the copies asked for longest ago past the six kept, never one a
 * viewer still shows (desktop#2546). A stream has nothing on disk to remove, so it stays: a video left paused plays
 * on, however many files open meanwhile (desktop#2532). `ticket`: the viewer showing this copy, until `releaseView`.
 */
function keepView(id: string, view: View, path: string, ticket?: string): string {
  views.set(id, view)
  if (ticket && !letGo.has(ticket)) shownIn.set(ticket, id)
  trimViews()
  return viewedFileUrl(id, path)
}

/** Removes the copies no viewer shows, the ones asked for longest ago first, down to the six kept. */
function trimViews(): void {
  const shown = new Set(shownIn.values())
  const copies = [...views].filter(([, kept]) => kept.file)
  const spare = copies.filter(([id]) => !shown.has(id))
  for (const [oldest, gone] of spare.slice(0, Math.max(0, copies.length - KEPT_VIEWS))) {
    views.delete(oldest)
    void rm(gone.file, { force: true }).catch(() => undefined)
  }
}

/** The view a player asks for, now the last used, so opening others doesn't remove the one still playing (desktop#2532). */
function servedView(id: string): View | undefined {
  const view = views.get(id)
  if (view) {
    views.delete(id)
    views.set(id, view)
  }
  return view
}

/**
 * A page's text for a tab of Conduit's browser (desktop#882): read as the
 * in-app frame reads it. Null when it isn't a page, or is too long for that
 * read (it opens in the computer's browser instead, from a download).
 */
export async function pageTextForTab(path: string, readText: ReadText): Promise<string | null> {
  if (!isPagePath(path)) return null
  return pageReadResult(await readText())?.text ?? null
}

/**
 * Copies a page (.html, .htm, .xhtml) down and opens it in the default
 * browser, where it runs as any downloaded page does (Eric 2026-11-25,
 * desktop#554). It's read as text, as the in-app frame reads it, so a
 * dashboard answering an unknown route with its own page can't stand in for
 * it; one too long for that read is downloaded. Its copy stays until Conduit
 * quits, since the browser may read it again; false when it isn't a page or
 * the system couldn't open it.
 */
export async function openPageInBrowser(path: string, readText: ReadText, download: Download, dataUrl: DataUrl): Promise<boolean> {
  if (!isPagePath(path)) return false
  const read = pageReadResult(await readText())
  // A dashboard answering an unknown route with its own page is not a file to open.
  if (!read) return false
  const dir = join(folder(), 'pages', randomUUID())
  await mkdir(dir, { recursive: true })
  const file = join(dir, hostFileName(path))
  try {
    if (read.text !== undefined) await writeFile(file, read.text)
    // Read cut short or binary: a page's own download answers as a page, so it's taken as the file.
    else await copyDown(file, download, dataUrl, undefined, true)
  } catch (error) {
    void rm(dir, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
  return (await shell.openPath(file)) === ''
}
