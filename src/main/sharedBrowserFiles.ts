/**
 * The bot's files into a shared browser page (drive_preview action `upload`, which the plugin adds;
 * hermes-conduit FEATURE_MAP "Shared browser"). Eric, 2026-12-14: the bot "can't upload a copy of a
 * file they have ... because it opens a file picker", which nobody can answer for it.
 *
 * The bot names its files by their paths on the Hermes host. They are copied down to this computer
 * through the dashboard's own file route, in the chat's scope (Hermes resolves a relative path in the
 * chat's folder, and refuses its sensitive files), into a folder of Conduit's own. Then the page gets
 * them through Chromium's DevTools protocol on the tab, as an automated browser's file upload does:
 * `DOM.setFileInputFiles` on the file field, or on the field a picker the bot's click opened was for,
 * caught with `Page.setInterceptFileChooserDialog` so it never shows. The copies stay while the app
 * runs, since a page reads a file when it sends it, not when it's chosen; a day-old upload's are swept
 * when the next begins, and all of them when the app quits.
 */
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { TransformStream, type ReadableStream } from 'node:stream/web'
import type { WebContents } from 'electron'
import { hostFileName, streamToFile } from './hostFiles'
import type { HandsFiles } from './sharedBrowserHands'

/** The most files one upload takes. */
export const MAX_UPLOAD_FILES = 10
/** The largest file an upload copies down: past it the bot is told, before anything is fetched. */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024
/** The longest one DevTools step of an upload waits on the page, as the hands' own steps do. */
export const PROTOCOL_TIMEOUT_MS = 8_000
/** How long a copy is kept once its upload is over a day old. */
const KEEP_MS = 24 * 60 * 60 * 1000

/** The host paths an upload's `text` names, one per line; an error for none, or too many. */
export function uploadPaths(text: unknown): string[] | { error: string } {
  const paths = typeof text === 'string' ? text.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : []
  if (!paths.length) return { error: 'An upload needs the files: text is each file’s path on your host, one per line.' }
  if (paths.length > MAX_UPLOAD_FILES) return { error: `An upload takes up to ${MAX_UPLOAD_FILES} files at once.` }
  return paths
}

/** What a refused copy tells the bot: Hermes' own words for the file (not found, not readable, sensitive), with its path. */
export function copyFailure(path: string, error: unknown): string {
  const said = error instanceof Error && error.message ? error.message : String(error)
  const page = (error as { page?: unknown } | null)?.page === true
  if (page) return `Your Hermes has no file route to copy “${path}” from (/api/fs/download): updating Hermes is the fix. Nothing was uploaded.`
  return `Couldn’t copy “${path}” from your host to put it in the page: ${said.slice(0, 300)}. Nothing was uploaded.`
}

/**
 * Copies each host file down into a folder of its own under `root`, under its own name (what the site
 * sees), and answers their paths here. `download` answers the dashboard's response for a host path.
 * Throws the first refusal as copyFailure's words; what was copied of a failed upload is removed.
 */
export async function copyDown(
  paths: string[],
  download: (path: string, signal: AbortSignal) => Promise<Response>,
  root: string,
  signal: AbortSignal,
  most = MAX_UPLOAD_BYTES
): Promise<string[]> {
  await sweep(root)
  const folder = join(root, `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`)
  const copies: string[] = []
  try {
    for (const [index, path] of paths.entries()) {
      if (signal.aborted) throw new Error('stopped')
      let response: Response
      try {
        response = await download(path, signal)
      } catch (error) {
        throw new Error(copyFailure(path, error))
      }
      const tooBig = (mb: string) => `“${path}” is ${mb} MB, more than the ${Math.round(most / 1024 / 1024)} MB an upload copies down. Nothing was uploaded.`
      const size = Number(response.headers.get('content-length') ?? '')
      if (Number.isFinite(size) && size > most) {
        void response.body?.cancel().catch(() => undefined)
        throw new Error(tooBig(String(Math.round(size / 1024 / 1024))))
      }
      if (!response.body) throw new Error(copyFailure(path, 'the host sent no file'))
      // Each file in a folder of its own, so two of the same name both keep it.
      const into = join(folder, String(index))
      await mkdir(into, { recursive: true })
      const copy = join(into, hostFileName(path))
      // Counted as it comes, too: a host that sends no length is held to the same most.
      let total = 0
      let over = false
      const counted = (response.body as ReadableStream<Uint8Array>).pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, out) {
            total += chunk.byteLength
            if (total > most) {
              over = true
              out.error(new Error('too big'))
            } else out.enqueue(chunk)
          }
        })
      )
      try {
        await streamToFile(counted, copy)
      } catch (error) {
        throw new Error(over ? tooBig(`over ${Math.round(most / 1024 / 1024)}`) : copyFailure(path, error))
      }
      copies.push(copy)
    }
    return copies
  } catch (error) {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}

/** The uploads over a day old, gone: their pages have long since sent them, or never will. */
async function sweep(root: string): Promise<void> {
  const entries = await readdir(root).catch(() => [] as string[])
  const now = Date.now()
  for (const entry of entries) {
    const where = join(root, entry)
    const made = await stat(where).then(info => info.mtimeMs).catch(() => now)
    if (now - made > KEEP_MS) await rm(where, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** Every upload's copies, gone (the app quitting: no page is left to read them), before the app is. */
export function clearUploads(root: string): void {
  try {
    rmSync(root, { recursive: true, force: true })
  } catch {
    // Left for the next run's sweep.
  }
}

type Send = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/** The tab's DevTools protocol for `work`, attached for it alone unless something already holds it. */
async function withProtocol<T>(contents: WebContents, work: (send: Send, on: (listener: (method: string, params: Record<string, unknown>) => void) => () => void) => Promise<T>): Promise<T> {
  const protocol = contents.debugger
  const mine = !protocol.isAttached()
  if (mine) protocol.attach('1.3')
  // A page stuck in a loop answers nothing: each step gives up rather than hold the browser's next action.
  const send: Send = (method, params) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('The page didn’t answer.')), PROTOCOL_TIMEOUT_MS)
    })
    return Promise.race([protocol.sendCommand(method, params), late]).finally(() => clearTimeout(timer))
  }
  const listeners = new Set<(method: string, params: Record<string, unknown>) => void>()
  const relay = (_event: unknown, method: string, params: Record<string, unknown>) => {
    for (const listener of listeners) listener(method, params ?? {})
  }
  protocol.on('message', relay)
  try {
    return await work(send, listener => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })
  } finally {
    protocol.removeListener('message', relay)
    if (mine && protocol.isAttached() && !contents.isDestroyed()) protocol.detach()
  }
}

/** Does a step in a page out of view, whose file picker would open over whatever the user is at: one it asks for is held back, and `held` hears of it. */
export function withoutPicker<T>(contents: WebContents, step: () => Promise<T>, held: () => void): Promise<T> {
  let done: Promise<T> | null = null
  const once = () => (done ??= step())
  return withProtocol(contents, async (send, on) => {
    const off = on(method => method === 'Page.fileChooserOpened' && held())
    try {
      await send('Page.enable')
      await send('Page.setInterceptFileChooserDialog', { enabled: true })
      return await once()
    } finally {
      off()
      await send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined)
    }
    // The protocol didn't take it: the step goes in all the same, once.
  }).catch(() => once())
}

/** The file field the hands found (sharedBrowserHands.ts fileFieldScript), as the protocol names it. */
const FIELD = 'window.__conduitActHolder && window.__conduitActHolder.uploadField'

/**
 * That field as a handle for the protocol. The hands keep it in a world of their own (sharedBrowser.ts HANDS_WORLD),
 * which the protocol names only by the contexts it lists, so each one but the page's own is asked; one the page's
 * scripts set themselves is never read.
 */
async function handsField(send: Send, on: (listener: (method: string, params: Record<string, unknown>) => void) => () => void): Promise<string | null> {
  const contexts: number[] = []
  const off = on((method, params) => {
    if (method !== 'Runtime.executionContextCreated') return
    const context = params.context as { id?: unknown; auxData?: { isDefault?: unknown } } | undefined
    if (typeof context?.id === 'number' && context.auxData?.isDefault === false) contexts.push(context.id)
  })
  try {
    // Lists every context there is before it answers.
    await send('Runtime.enable')
    for (const contextId of contexts) {
      const found = (await send('Runtime.evaluate', { expression: FIELD, contextId, returnByValue: false }).catch(() => null)) as { result?: { objectId?: string; subtype?: string } } | null
      if (found?.result?.objectId && found.result.subtype === 'node') return found.result.objectId
    }
    return null
  } finally {
    off()
    await send('Runtime.disable').catch(() => undefined)
  }
}

/** A tab's way to take the bot's files: its fields and its pickers, through the DevTools protocol. */
export function pageFiles(contents: () => WebContents | null): HandsFiles {
  const tab = (): WebContents => {
    const page = contents()
    if (!page || page.isDestroyed()) throw new Error('The page is gone.')
    return page
  }
  return {
    toField: files =>
      withProtocol(tab(), async (send, on) => {
        const objectId = await handsField(send, on)
        if (!objectId) throw new Error('The file field is gone from the page.')
        try {
          await send('DOM.setFileInputFiles', { files, objectId })
        } finally {
          await send('Runtime.releaseObject', { objectId }).catch(() => undefined)
        }
      }),
    byPicker: (press, waitMs, files, signal) =>
      withProtocol(tab(), async (send, on) => {
        let opened: { backendNodeId: number; multiple: boolean } | null = null
        let armed = false
        // Set before the ask goes out: an ask that timed out can still land, and the picker it holds back would stay held.
        let asked = false
        let arrived: () => void = () => undefined
        const came = new Promise<void>(resolve => (arrived = resolve))
        const off = on((method, params) => {
          if (method !== 'Page.fileChooserOpened' || opened || !armed || signal?.aborted) return
          const node = params.backendNodeId
          if (typeof node !== 'number') return
          opened = { backendNodeId: node, multiple: params.mode === 'selectMultiple' }
          arrived()
        })
        const arm = async (): Promise<void> => {
          await send('Page.enable')
          asked = true
          await send('Page.setInterceptFileChooserDialog', { enabled: true })
          armed = true
        }
        try {
          const result = await press(arm)
          if (armed && !opened && !signal?.aborted) {
            let timer: ReturnType<typeof setTimeout> | undefined
            let stopped: () => void = () => undefined
            // The user acting ends the wait at once, so their own pickers show again rather than after it.
            const stop = new Promise<void>(resolve => (stopped = resolve))
            signal?.addEventListener('abort', stopped, { once: true })
            await Promise.race([came, stop, new Promise<void>(resolve => (timer = setTimeout(resolve, waitMs)))])
            clearTimeout(timer)
            signal?.removeEventListener('abort', stopped)
          }
          const caught = opened as { backendNodeId: number; multiple: boolean } | null
          // A press that didn't go in (held, refused, stopped) puts nothing in a picker however one opened.
          // Nor does a press the user stopped by acting: a picker opened since is theirs, so the files don't go in it.
          if (!caught || !result.success || signal?.aborted) return { result, picker: 'none' as const }
          if (files.length > 1 && !caught.multiple) return { result, picker: 'one-only' as const }
          await send('DOM.setFileInputFiles', { files, backendNodeId: caught.backendNodeId })
          return { result, picker: 'set' as const }
        } finally {
          off()
          // Pickers show again, for the user's own clicks.
          if (asked) await send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => undefined)
        }
      })
  }
}
