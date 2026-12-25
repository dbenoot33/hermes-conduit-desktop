/**
 * Renders a scene page frame by frame in an offscreen Electron window, the
 * way the agents' own pipelines do (a browser page per frame into FFmpeg),
 * with no browser to install: the page is the scene's dev server URL, and it
 * is driven through the hook it calls (window.__studio.seek, from
 * studio-kit.ts). Also grabs single frames of the live page for notes, with
 * the person's region outlined in red.
 *
 * The scene page is code an agent wrote: it runs sandboxed, in its own
 * session, with no preload and nothing of Conduit's reachable from it.
 */
import { BrowserWindow, session } from 'electron'
import { rmSync, renameSync } from 'node:fs'
import { encoder, previewSize } from './media'
import type { SceneRenderer } from './production'

const PARTITION = 'studio-render'
const READY_MS = 15_000
const SEEK_MS = 10_000

interface Page {
  win: BrowserWindow
  errors: string[]
}

async function open(url: string, size: { w: number; h: number }): Promise<Page> {
  const ses = session.fromPartition(PARTITION)
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  const win = new BrowserWindow({
    show: false,
    width: size.w,
    height: size.h,
    useContentSize: true,
    frame: false,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      partition: PARTITION,
      spellcheck: false
    }
  })
  // rAF is what the hook waits on between a seek and the picture: run it as fast as offscreen allows
  win.webContents.setFrameRate(240)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setAudioMuted(true)
  const errors: string[] = []
  win.webContents.on('console-message', ({ level, message }) => {
    if (level === 'error' && /^Uncaught/.test(message) && errors.length < 5) errors.push(message)
  })
  win.webContents.on('render-process-gone', (_e, d) => errors.push(`the scene page stopped (${d.reason})`))
  await within(win.loadURL(url), READY_MS, `the scene page did not load: ${url}`).catch(e => {
    win.destroy()
    throw e
  })
  const t0 = Date.now()
  for (;;) {
    const ok = await win.webContents.executeJavaScript('!!(window.__studio && window.__studio.seek && window.__studio.dur)', true).catch(() => false)
    if (ok) break
    if (Date.now() - t0 > READY_MS) {
      win.destroy()
      throw new Error(errors[0] || 'the scene did not start: no Studio hook after 15 s (call attachStudio from studio_kit)')
    }
    await new Promise(r => setTimeout(r, 100))
  }
  return { win, errors }
}

/** A scene that stops answering must not hold the queue: each step gets a few seconds. */
function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  return Promise.race([work, new Promise<T>((_, fail) => (timer = setTimeout(() => fail(new Error(what)), ms)))]).finally(() => clearTimeout(timer))
}

const seek = (p: Page, t: number) =>
  within(p.win.webContents.executeJavaScript(`window.__studio.seek(${JSON.stringify(t)})`, true), SEEK_MS, `the scene did not draw ${t.toFixed(2)} s within ${SEEK_MS / 1000} s (its seek must draw that frame and return)`)

const mark = (p: Page, box: number[] | null | undefined) =>
  p.win.webContents.executeJavaScript(
    `(() => { let d = document.getElementById('__studio_mark'); const b = ${JSON.stringify(box ?? null)};
      if (!b) { d && d.remove(); return }
      if (!d) { d = document.createElement('div'); d.id = '__studio_mark'; document.documentElement.appendChild(d) }
      Object.assign(d.style, { position: 'fixed', left: b[0] + 'px', top: b[1] + 'px', width: b[2] + 'px', height: b[3] + 'px', outline: '4px solid #ff3b6b', boxShadow: '0 0 0 9999px rgba(0,0,0,.25)', zIndex: 2147483647, pointerEvents: 'none' }) })()`,
    true
  )

export function electronSceneRenderer(): SceneRenderer {
  return {
    async render(url, out, { tools, size, fps, isStale, onProgress, full, encoder: pinned }) {
      const p = await open(url, size)
      const tmp = out + '.part.mp4'
      let enc: ReturnType<typeof encoder> | null = null
      try {
        const own = (await p.win.webContents.executeJavaScript('({ w: window.__studio.w, h: window.__studio.h })', true)) as { w?: number; h?: number }
        if (own.w && own.h && (own.w !== size.w || own.h !== size.h)) return { size: { w: own.w, h: own.h } }
        const dur = Number(await p.win.webContents.executeJavaScript('window.__studio.dur', true))
        const frames = Math.round(dur * fps)
        if (!(frames > 0)) throw new Error('the scene reports no duration')
        enc = encoder(tools, tmp, previewSize(size, full), fps, pinned)
        for (let i = 0; i < frames; i++) {
          if (isStale() || p.win.isDestroyed()) {
            await enc.abort()
            rmSync(tmp, { force: true })
            return { stale: true }
          }
          await seek(p, i / fps)
          const img = await within(p.win.webContents.capturePage(), SEEK_MS, 'the scene page stopped drawing')
          await enc.frame(img.toJPEG(88))
          if (i % 30 === 0) onProgress(i / frames)
        }
        if (p.errors.length) {
          await enc.abort()
          throw new Error(p.errors[0])
        }
        await enc.finish()
        renameSync(tmp, out)
        return { frames }
      } catch (e) {
        // a page that stopped drawing leaves FFmpeg waiting on frames: stopped, so its slot is given back
        await enc?.abort()
        rmSync(tmp, { force: true })
        throw e
      } finally {
        if (!p.win.isDestroyed()) p.win.destroy()
      }
    },

    async frames(url, times, { box, scale = 1, jpeg, size }) {
      const p = await open(url, size)
      try {
        const out: Buffer[] = []
        for (const t of times) {
          await seek(p, t)
          await mark(p, box)
          let img = await within(p.win.webContents.capturePage(), SEEK_MS, 'the scene page stopped drawing')
          if (scale !== 1) img = img.resize({ width: Math.round(img.getSize().width * scale), quality: 'good' })
          out.push(jpeg ? img.toJPEG(80) : img.toPNG())
        }
        return out
      } finally {
        if (!p.win.isDestroyed()) p.win.destroy()
      }
    }
  }
}
