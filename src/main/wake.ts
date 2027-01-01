/**
 * The wake phrase on this computer (Wake phrase, #174): Vosk listens in a
 * hidden window, offline, with the model downloaded for the language the
 * person picked. The main window says which phrases to listen for, or null
 * to stop; the listener reports which one it heard. Nothing is recorded or
 * kept, and the window (with the microphone) closes whenever it stops.
 */
import { app, BrowserWindow, ipcMain, net, protocol, type WebContents } from 'electron'
import { join } from 'node:path'
import { IPC, type WakeListenerState, type WakeModelChoice, type WakeModelsState } from '../shared/ipc'
import { WAKE_MODEL_SCHEME, wakeModelFolder, wakeModelKeyOf, wakeModelUrl } from '../shared/wakeModel'
import { WakeModels } from './wakeModels'
import { listeningPhrases, wakeOwner, type WakeWant } from './wakeWants'

/** The model's scheme, registered with the page scheme's before the app is ready: the listener's worker fetches it from a page of another origin. */
export const WAKE_MODEL_PRIVILEGES: Electron.CustomScheme = {
  scheme: WAKE_MODEL_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}

type Report = { kind: 'words'; text: string } | { kind: 'heard'; index: number } | { kind: 'listening' } | { kind: 'failed'; error: string }

export function registerWake(): { isListener: (window: BrowserWindow) => boolean } {
  const models = new WakeModels(join(app.getPath('userData'), 'wake-model'), url => net.fetch(url, { cache: 'no-store' }))
  let choices: WakeModelChoice[] | null = null
  let downloading: WakeModelsState['downloading'] = null
  let error: string | undefined
  let activeDownload: { controller: AbortController; page: WebContents; callId: unknown } | null = null
  let listener: BrowserWindow | null = null
  // The isolated Vosk window belongs to exactly one requesting page during a
  // Classic call or a Voice Control request. Keep wake phrases suspended through playback and mute.
  let caller: { page: WebContents; id: string; cleanup: () => void } | null = null
  /** What each window asked to wake to, in the order they asked (issue #1480). */
  const wants = new Map<number, WakeWant<WebContents>>()
  const watched = new Set<number>()
  /** What the one listener hears: every window's phrases, each once. */
  let phrases: string[] | null = null
  let heardState: WakeListenerState = { state: 'off' }

  /**
   * The model's and the listener's state, to every window that can show it: a
   * dashboard window's Settings page shows the wake phrase too (issue #1480).
   * Never the listener's own page, which only reads phrases and reports back.
   */
  const send = (channel: string, value: unknown) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (window === listener || window.isDestroyed() || window.webContents.isDestroyed()) continue
      window.webContents.send(channel, value)
    }
  }
  /** The folder the listener's engine keeps the installed model in, or null without one. */
  const copy = async () => {
    const key = await models.copyKey()
    return key ? wakeModelFolder(wakeModelUrl(key)) : null
  }
  const state = async (): Promise<WakeModelsState> => ({ choices, installed: await models.installed(), copy: await copy(), downloading, error, listener: heardState })
  const changed = async () => send(IPC.wakeModelsChanged, await state())
  const listenerState = (value: WakeListenerState) => {
    heardState = value
    send(IPC.wakeListener, value)
  }

  ipcMain.handle(IPC.wakeModels, async (_event, installedOnly?: unknown) => {
    if (!choices && installedOnly !== true) {
      try {
        choices = await models.catalog()
        error = undefined
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
      }
    }
    return state()
  })

  ipcMain.handle(IPC.wakeDownload, async (event, lang: unknown, callId?: unknown) => {
    const choice = choices?.find(c => c.lang === lang)
    if (downloading || caller) return 'busy'
    if (!choice) return 'failed'
    const abort = new AbortController()
    activeDownload = { controller: abort, page: event.sender, callId }
    downloading = { lang: choice.lang, received: 0, total: choice.bytes }
    error = undefined
    stopListener()
    void changed()
    let last = 0
    try {
      await models.download(
        choice,
        (received, total) => {
          downloading = { lang: choice.lang, received, total }
          if (Date.now() - last > 250) {
            last = Date.now()
            void changed()
          }
        },
        abort.signal
      )
      return 'installed'
    } catch (e) {
      error = abort.signal.aborted ? undefined : e instanceof Error ? e.message : String(e)
      return 'failed'
    } finally {
      downloading = null
      activeDownload = null
      await changed()
      if (phrases) startListener()
    }
  })

  ipcMain.on(IPC.wakeCancel, (event, callId?: unknown) => {
    // Settings explicitly cancels the visible global download. A closing Classic
    // bar may still be awaiting a busy reply, so match its call before aborting.
    if (activeDownload && (callId === undefined ||
      (activeDownload.page === event.sender && activeDownload.callId === callId))) {
      activeDownload.controller.abort()
    }
  })

  ipcMain.handle(IPC.wakeRemove, async () => {
    stopListener()
    if (caller) releaseCaller(true)
    await models.remove()
    await changed()
  })

  /** What the one listener should hear now: started, re-sent, or stopped when no window asks (issue #1480). */
  const listen = () => {
    const asking = listeningPhrases([...wants.values()])
    phrases = asking.length ? asking : null
    if (caller) return
    if (!phrases) return stopListener()
    if (listener && !listener.isDestroyed()) listener.webContents.send(IPC.wakePhrases, phrases)
    else startListener()
  }

  ipcMain.on(IPC.wakeListen, (event, value: unknown) => {
    const page = event.sender
    if (page.isDestroyed()) return
    const next = Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : null
    if (next?.length) {
      wants.set(page.id, { page, phrases: next })
      // A window that goes away takes its phrases with it; the others keep listening.
      if (!watched.has(page.id)) {
        watched.add(page.id)
        page.once('destroyed', () => {
          watched.delete(page.id)
          if (wants.get(page.id)?.page === page) {
            wants.delete(page.id)
            listen()
          }
        })
      }
    } else wants.delete(page.id)
    listen()
  })

  const fromListener = (sender: WebContents) => !!listener && !listener.isDestroyed() && sender === listener.webContents

  ipcMain.handle(IPC.wakeModelCopy, copy)

  ipcMain.handle(IPC.wakeModelUrl, async event => {
    if (!fromListener(event.sender)) throw new Error('not the listener')
    const key = await models.copyKey()
    if (!key) throw new Error('no model')
    return wakeModelUrl(key)
  })

  // The model itself, at the one address its download has (issue 1462): the engine fetches it the first time and
  // finds its unpacked copy after that. Only the kept download answers, so an old address never unpacks again.
  protocol.handle(WAKE_MODEL_SCHEME, async request => {
    const key = wakeModelKeyOf(request.url)
    if (!key || key !== (await models.copyKey())) return new Response('Not found', { status: 404 })
    const bytes = await models.read()
    return new Response(new Uint8Array(bytes), {
      headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(bytes.byteLength), 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
    })
  })

  ipcMain.on(IPC.wakeReport, (event, report: Report) => {
    if (!fromListener(event.sender)) return
    if (caller) {
      const { page, id } = caller
      if (page.isDestroyed()) return releaseCaller(false)
      if (report.kind === 'listening') page.send(IPC.guestHeard, { id, ready: true })
      else if (report.kind === 'words' && typeof report.text === 'string' && report.text.length <= 32000) {
        stopListener(false)
        page.send(IPC.guestHeard, { id, text: report.text })
      } else releaseCaller(true)
      return
    }
    if (report.kind === 'heard' && Number.isInteger(report.index)) {
      // The phrase goes back to the window that asked for it, with its own index (issue #1480).
      const focused = BrowserWindow.getFocusedWindow()
      const focusedId = focused && !focused.isDestroyed() ? focused.webContents.id : null
      const heard = wakeOwner([...wants.values()], report.index, focusedId)
      if (heard && !heard.page.isDestroyed()) heard.page.send(IPC.wakeHeard, heard.index)
    } else if (report.kind === 'listening') listenerState({ state: 'listening' })
    else if (report.kind === 'failed') {
      listenerState({ state: 'failed', error: String(report.error) })
      stopListener(false)
    }
  })

  function releaseCaller(failed: boolean) {
    if (!caller) return
    const { page, id, cleanup } = caller
    caller = null
    cleanup()
    stopListener(false)
    if (failed && !page.isDestroyed()) page.send(IPC.guestHeard, { id })
    if (phrases) void startListener()
  }

  ipcMain.on(IPC.guestListen, ({ sender: page }, id: string, action: string) => {
    if (typeof id !== 'string' || !id || id.length > 100 || page.isDestroyed() || fromListener(page)) return
    if (caller && (caller.page !== page || caller.id !== id)) {
      if (action === 'listen' || action === 'command') page.send(IPC.guestHeard, { id })
      return
    }
    if (action === 'end') return releaseCaller(false)
    if (action === 'mute') {
      if (caller) stopListener(false)
      return
    }
    if (action === 'finish') {
      if (caller && listener && !listener.isDestroyed()) listener.webContents.send(IPC.wakeFinish)
      return
    }
    if (action !== 'listen' && action !== 'command') return
    if (downloading) return page.send(IPC.guestHeard, { id })
    if (!caller) {
      stopListener()
      const gone = () => releaseCaller(false)
      page.once('destroyed', gone)
      page.once('render-process-gone', gone)
      page.once('did-start-loading', gone)
      caller = { page, id, cleanup: () => {
        page.off('destroyed', gone)
        page.off('render-process-gone', gone)
        page.off('did-start-loading', gone)
      } }
    }
    stopListener(false)
    openListener(true, action)
  })

  async function startListener() {
    if (caller || listener || !phrases || downloading) return
    if (!(await models.installed())) return listenerState({ state: 'off' })
    if (caller || listener || !phrases || downloading) return
    openListener(false)
  }

  function openListener(classic: boolean, mode: 'listen' | 'command' = 'listen') {
    const window = new BrowserWindow({
      show: false,
      width: 200,
      height: 200,
      webPreferences: {
        preload: join(__dirname, '../preload/wake.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false
      }
    })
    listener = window
    if (!classic) listenerState({ state: 'starting' })
    window.on('closed', () => {
      if (listener !== window) return
      listener = null
      if (classic) releaseCaller(true)
    })
    window.webContents.on('render-process-gone', () => {
      if (listener !== window) return
      if (classic) return releaseCaller(true)
      listenerState({ state: 'failed', error: 'The listener stopped.' })
      stopListener(false)
    })
    window.webContents.once('did-finish-load', () => {
      if (!classic && phrases && !window.isDestroyed()) window.webContents.send(IPC.wakePhrases, phrases)
    })
    const hash = !classic ? '' : mode === 'command' ? 'command' : 'classic'
    const load = process.env.ELECTRON_RENDERER_URL
      ? window.loadURL(`${process.env.ELECTRON_RENDERER_URL}/wake.html#${hash}`)
      : window.loadFile(join(__dirname, '../renderer/wake.html'), { hash })
    void load.catch(() => { if (classic && listener === window) releaseCaller(true) })
  }

  function stopListener(announce = true) {
    const window = listener
    listener = null
    if (window && !window.isDestroyed()) window.destroy()
    if (announce) listenerState({ state: 'off' })
  }

  app.on('before-quit', () => stopListener(false))
  return { isListener: window => window === listener }
}
