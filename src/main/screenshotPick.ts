/**
 * The composer's Screenshot button (desktop#2635): Conduit's window steps
 * aside, the user takes part of the screen or one window, and the picture
 * comes back for the draft. Nothing is sent.
 *
 * On a Mac the system's own picker does it (`screencapture -i`: drag, or Space
 * for a window). On Windows and Linux every screen is captured first and shown
 * still in a window that covers it, to drag over; A Window lists the open
 * windows, and Whole Screen takes that screen. On Wayland the system asks what
 * may be captured first, and there is only the screen it hands over.
 */
import { BrowserWindow, desktopCapturer, screen, systemPreferences, type DesktopCapturerSource, type Display, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { t } from '../shared/i18n'
import type { ScreenshotPick } from '../shared/ipc'
import { OWN_TITLES } from './pcExecutor'

/** How long a window takes to be off the screen once hidden. */
const GONE_MS = 300
/** How long leaving full screen may take on a Mac before the capture goes ahead anyway. */
const FULL_SCREEN_MS = 2_000
const LIST_SIZE = { width: 320, height: 200 }
const ANSWER = 'conduit-shot://'

export interface DockHold {
  hold(): void
  release(): void
}

/** Runs `work` with `win` off the screen, then brings it back as it was. */
export async function withWindowAside<T>(win: BrowserWindow | null, dock: DockHold | null, work: () => Promise<T>): Promise<T> {
  if (!win || win.isDestroyed() || !win.isVisible() || win.isMinimized()) return work()
  // A Mac's full-screen window has a Space of its own, which hiding it would leave black.
  const full = process.platform === 'darwin' && win.isFullScreen()
  dock?.hold()
  try {
    if (full) {
      await new Promise<void>(resolve => {
        const late = setTimeout(resolve, FULL_SCREEN_MS)
        win.once('leave-full-screen', () => {
          clearTimeout(late)
          resolve()
        })
        win.setFullScreen(false)
      })
    }
    if (!win.isDestroyed()) win.hide()
    await new Promise(resolve => setTimeout(resolve, GONE_MS))
    return await work()
  } finally {
    // A chat or screen window closed during the capture is gone; the hold goes back either way.
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
      if (full) win.setFullScreen(true)
    }
    dock?.release()
  }
}

/** A display's size in its own pixels. */
export const pixelsOf = (display: Pick<Display, 'size' | 'scaleFactor'>) => ({
  width: Math.round(display.size.width * display.scaleFactor),
  height: Math.round(display.size.height * display.scaleFactor)
})

export type Answer =
  | { kind: 'area'; x: number; y: number; width: number; height: number }
  | { kind: 'window'; index: number }
  | { kind: 'whole' | 'windows' | 'cancel' }

/** What the covering page asked for, from the address it went to; null for anything else. An area is in fractions of the picture. */
export function readAnswer(address: string): Answer | null {
  if (!address.startsWith(ANSWER)) return null
  const [kind, query = ''] = address.slice(ANSWER.length).replace('/', '').split('?')
  const asked = new URLSearchParams(query)
  const number = (name: string) => (asked.get(name) ? Number(asked.get(name)) : NaN)
  if (kind === 'whole' || kind === 'windows' || kind === 'cancel') return { kind }
  if (kind === 'window') return Number.isInteger(number('n')) ? { kind, index: number('n') } : null
  if (kind !== 'area') return null
  const area = { x: number('x'), y: number('y'), width: number('w'), height: number('h') }
  return Object.values(area).every(Number.isFinite) && area.width > 0 && area.height > 0 ? { kind, ...area } : null
}

/** An area given in fractions of a picture, in the picture's own pixels and inside it. */
export function cropOf(area: { x: number; y: number; width: number; height: number }, size: { width: number; height: number }) {
  const within = (value: number, most: number) => Math.min(most, Math.max(0, Math.round(value)))
  const x = within(area.x * size.width, size.width - 1)
  const y = within(area.y * size.height, size.height - 1)
  return {
    x,
    y,
    width: Math.max(1, within((area.x + area.width) * size.width, size.width) - x),
    height: Math.max(1, within((area.y + area.height) * size.height, size.height) - y)
  }
}

const onWayland = () => process.platform === 'linux' && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY)

let picking = false

/** Steps `win` aside and lets the user take part of the screen or a window. One at a time: a second ask is a cancel. */
export async function pickScreenshot(win: BrowserWindow | null, dock: DockHold | null): Promise<ScreenshotPick> {
  if (picking) return { kind: 'cancelled' }
  picking = true
  try {
    if (process.platform === 'darwin') {
      if (systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
        // Asking for a capture is what makes macOS offer Screen Recording for Conduit.
        await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }).catch(() => [])
        return { kind: 'failed' }
      }
      return await withWindowAside(win, dock, macPick)
    }
    return await withWindowAside(win, dock, () => coveredPick(win))
  } catch {
    return { kind: 'failed' }
  } finally {
    picking = false
  }
}

/** The Mac's own picker, as ⇧⌘4 is. Esc leaves no file behind. */
async function macPick(): Promise<ScreenshotPick> {
  const folder = await mkdtemp(join(tmpdir(), 'conduit-shot-'))
  const file = join(folder, 'screenshot.png')
  try {
    await new Promise<void>(resolve => execFile('/usr/sbin/screencapture', ['-i', '-x', '-o', '-t', 'png', file], () => resolve()))
    const picture = await readFile(file).catch(() => null)
    return picture?.length ? { kind: 'taken', url: `data:image/png;base64,${picture.toString('base64')}` } : { kind: 'cancelled' }
  } finally {
    await rm(folder, { recursive: true, force: true }).catch(() => undefined)
  }
}

const taken = (picture: NativeImage): ScreenshotPick => (picture.isEmpty() ? { kind: 'failed' } : { kind: 'taken', url: picture.toDataURL() })

/** Every display with its picture. On Wayland, only what the user let the system hand over, shown on the display Conduit is on. */
async function stills(win: BrowserWindow | null): Promise<{ display: Display; picture: NativeImage }[]> {
  const displays = screen.getAllDisplays()
  if (onWayland()) {
    const display = win && !win.isDestroyed() ? screen.getDisplayMatching(win.getBounds()) : screen.getPrimaryDisplay()
    const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: pixelsOf(display) })
    return source && !source.thumbnail.isEmpty() ? [{ display, picture: source.thumbnail }] : []
  }
  const found: { display: Display; picture: NativeImage }[] = []
  for (const [at, display] of displays.entries()) {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: pixelsOf(display) })
    const source = sources.find(s => s.display_id === String(display.id)) ?? (sources.length === displays.length ? sources[at] : undefined)
    if (source && !source.thumbnail.isEmpty()) found.push({ display, picture: source.thumbnail })
  }
  return found
}

async function coveredPick(asking: BrowserWindow | null): Promise<ScreenshotPick> {
  const wayland = onWayland()
  let shots: Awaited<ReturnType<typeof stills>>
  try {
    shots = await stills(asking)
  } catch (error) {
    // Wayland's own dialog called off reads as a capture that failed.
    if (wayland) return { kind: 'cancelled' }
    throw error
  }
  if (!shots.length) return { kind: wayland ? 'cancelled' : 'failed' }

  const covers: BrowserWindow[] = []
  let windows: DesktopCapturerSource[] = []
  try {
    const answer = await new Promise<{ answer: Answer; picture: NativeImage }>((resolve, reject) => {
      const cancel = () => resolve({ answer: { kind: 'cancel' }, picture: shots[0]!.picture })
      const under = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).id
      const first = shots.find(shot => shot.display.id === under) ?? shots[0]
      for (const shot of shots) {
        const cover = coverWindow(shot.display)
        covers.push(cover)
        cover.on('closed', cancel)
        cover.webContents.on('render-process-gone', cancel)
        cover.webContents.on('before-input-event', (event, input) => {
          if (input.type !== 'keyDown' || input.key !== 'Escape') return
          event.preventDefault()
          cancel()
        })
        cover.webContents.on('will-navigate', (event, address) => {
          event.preventDefault()
          const asked = readAnswer(address)
          if (!asked) return
          // Wayland lists its windows in the system's own dialog, once the cover is gone.
          if (asked.kind !== 'windows' || wayland) return resolve({ answer: asked, picture: shot.picture })
          void openWindows(covers).then(
            found => {
              windows = found
              if (cover.isDestroyed()) return
              const rows = found.map(source => ({ name: source.name, picture: source.thumbnail.toDataURL() }))
              void cover.webContents.executeJavaScript(`listWindows(${JSON.stringify(rows)})`).catch(cancel)
            },
            reject
          )
        })
        const picture = `data:image/jpeg;base64,${shot.picture.toJPEG(92).toString('base64')}`
        void cover
          .loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(coverPage()))
          .then(() => cover.webContents.executeJavaScript(`showPicture(${JSON.stringify(picture)})`))
          .then(() => {
            if (cover.isDestroyed()) return
            cover.show()
            if (shot === first) cover.focus()
          })
          .catch(reject)
      }
    })
    for (const cover of covers) cover.destroy()
    const { answer: asked, picture } = answer
    if (asked.kind === 'cancel') return { kind: 'cancelled' }
    if (asked.kind === 'whole') return taken(picture)
    if (asked.kind === 'area') return taken(picture.crop(cropOf(asked, picture.getSize())))
    return await windowPicture(asked.kind === 'window' ? windows[asked.index]?.id : undefined, wayland)
  } finally {
    for (const cover of covers) if (!cover.isDestroyed()) cover.destroy()
  }
}

/** The open windows with a small picture each, the covers left out. */
async function openWindows(covers: BrowserWindow[]): Promise<DesktopCapturerSource[]> {
  const own = new Set(covers.filter(cover => !cover.isDestroyed()).map(cover => cover.getMediaSourceId()))
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: LIST_SIZE })
  // A window with no name is a helper of some app's, not one to pick.
  return sources.filter(source => !own.has(source.id) && !!source.name.trim() && source.name !== OWN_TITLES[0] && !source.thumbnail.isEmpty())
}

/** One window at full size: the one listed, or on Wayland the one picked in the system's dialog. */
async function windowPicture(id: string | undefined, wayland: boolean): Promise<ScreenshotPick> {
  const sizes = screen.getAllDisplays().map(pixelsOf)
  const thumbnailSize = { width: Math.max(...sizes.map(size => size.width)), height: Math.max(...sizes.map(size => size.height)) }
  const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize }).catch(error => {
    if (wayland) return []
    throw error
  })
  const source = wayland ? sources[0] : sources.find(found => found.id === id)
  if (!source) return { kind: wayland ? 'cancelled' : 'failed' }
  return taken(source.thumbnail)
}

/** A window over all of `display`, above everything else. */
function coverWindow(display: Display): BrowserWindow {
  const linux = process.platform === 'linux'
  const cover = new BrowserWindow({
    ...display.bounds,
    show: false,
    frame: false,
    // A Linux window manager keeps an ordinary window off its panels.
    fullscreen: linux,
    fullscreenable: linux,
    resizable: linux,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    enableLargerThanScreen: true,
    hasShadow: false,
    backgroundColor: '#000000',
    // The control bar's title, so a bot never picks this window (pcExecutor).
    title: OWN_TITLES[0],
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  })
  cover.setAlwaysOnTop(true, 'screen-saver')
  // Again once it's made: Windows sizes a new window by the scale of the display it starts on.
  if (!linux) cover.setBounds(display.bounds)
  cover.on('page-title-updated', event => event.preventDefault())
  return cover
}

const esc = (words: string) => words.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The covering page: the still picture, the box dragged over it, and the bar with the other ways. */
export function coverPage(): string {
  return `<!doctype html><meta charset="utf-8"><title>${OWN_TITLES[0]}</title><style>
*{box-sizing:border-box}
html,body{margin:0;height:100%;overflow:hidden;background:#000;color:#fff;font:500 13px -apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif;user-select:none}
#still{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;-webkit-user-drag:none}
#stage{position:absolute;inset:0;cursor:crosshair;outline:none;overflow:hidden}
#stage.empty{background:rgba(0,0,0,.35)}
#box{position:absolute;border:2px solid #e0ab47;box-shadow:0 0 0 99999px rgba(0,0,0,.45)}
#bar{position:absolute;top:24px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:8px;max-width:calc(100% - 32px);padding:8px 8px 8px 16px;border-radius:14px;background:#16181f;border:1px solid #3a3d47;box-shadow:0 8px 30px rgba(0,0,0,.5)}
#bar.away{visibility:hidden}
button{font:inherit;color:#fff;background:#2a2d36;border:1px solid #3a3d47;border-radius:9px;padding:7px 12px;cursor:pointer;white-space:nowrap}
button:hover:not(:disabled){background:#383c48}
button:focus-visible{outline:2px solid #e0ab47;outline-offset:2px}
button:disabled{opacity:.6;cursor:default}
#windows{position:absolute;inset:0;padding:32px;background:#0c0d12;overflow:auto}
#windows header{display:flex;align-items:center;gap:12px;margin-bottom:20px}
#windows h1{font-size:17px;margin:0 auto 0 0}
#list{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:16px}
#list button{display:flex;flex-direction:column;gap:8px;padding:10px;min-width:0}
#list img{width:100%;height:150px;object-fit:contain}
#list span{width:100%;overflow:hidden;text-overflow:ellipsis}
[hidden]{display:none!important}
</style>
<img id="still" alt="">
<div id="stage" class="empty" tabindex="0" role="application" aria-label="${esc(t('Drag over the part you want.'))}" aria-describedby="keys"><div id="box" hidden></div></div>
<span id="keys" hidden>${esc(t('Arrow keys move the box, Shift with them resizes it, and Enter takes the picture.'))}</span>
<div id="bar"><span>${esc(t('Drag over the part you want.'))}</span><button id="window">${esc(t('A Window'))}</button><button id="whole">${esc(t('Whole Screen'))}</button><button class="cancel">${esc(t('Cancel'))}</button></div>
<div id="windows" role="dialog" aria-modal="true" aria-labelledby="choose" hidden><header><h1 id="choose">${esc(t('Choose a window'))}</h1><button id="back">${esc(t('Back'))}</button><button class="cancel">${esc(t('Cancel'))}</button></header><p id="none" hidden>${esc(t('There are no other windows to choose.'))}</p><div id="list"></div></div>
<script>
const $ = id => document.getElementById(id)
const say = what => { location.href = '${ANSWER}' + what }
const stage = $('stage'), box = $('box'), bar = $('bar'), still = $('still')
let area = null, from = null
async function showPicture(url) { still.src = url; await still.decode(); stage.focus() }
// Where the picture is drawn: all of the window, unless its shape differs (Wayland can hand over another screen).
function drawn() {
  const scale = Math.min(innerWidth / still.naturalWidth, innerHeight / still.naturalHeight)
  const width = still.naturalWidth * scale, height = still.naturalHeight * scale
  return { x: (innerWidth - width) / 2, y: (innerHeight - height) / 2, width, height }
}
const between = (value, least, most) => Math.min(most, Math.max(least, value))
function draw() {
  box.hidden = !area
  stage.classList.toggle('empty', !area)
  if (area) Object.assign(box.style, { left: area.x + 'px', top: area.y + 'px', width: area.width + 'px', height: area.height + 'px' })
}
function take() {
  if (!area || area.width < 4 || area.height < 4) return
  const p = drawn()
  say('area?' + new URLSearchParams({ x: (area.x - p.x) / p.width, y: (area.y - p.y) / p.height, w: area.width / p.width, h: area.height / p.height }))
}
stage.onpointerdown = e => {
  if (e.button === 2) return say('cancel')
  if (e.button !== 0) return
  const p = drawn()
  from = { x: between(e.clientX, p.x, p.x + p.width), y: between(e.clientY, p.y, p.y + p.height) }
  stage.setPointerCapture(e.pointerId)
  bar.classList.add('away')
}
stage.onpointermove = e => {
  if (!from) return
  const p = drawn()
  const x = between(e.clientX, p.x, p.x + p.width), y = between(e.clientY, p.y, p.y + p.height)
  area = { x: Math.min(x, from.x), y: Math.min(y, from.y), width: Math.abs(x - from.x), height: Math.abs(y - from.y) }
  draw()
}
stage.onpointerup = () => {
  if (!from) return
  from = null
  take()
  // A click, not a drag: nothing was marked.
  if (!area || area.width < 4 || area.height < 4) { area = null; draw(); bar.classList.remove('away') }
}
stage.onpointercancel = () => { from = null; area = null; draw(); bar.classList.remove('away') }
stage.onkeydown = e => {
  if (e.key === 'Enter') return take()
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]
  if (!step) return
  e.preventDefault()
  const p = drawn()
  if (!area) area = { x: p.x + p.width / 4, y: p.y + p.height / 4, width: p.width / 2, height: p.height / 2 }
  else if (e.shiftKey) {
    area.width = between(area.width + step[0] * 20, 20, p.x + p.width - area.x)
    area.height = between(area.height + step[1] * 20, 20, p.y + p.height - area.y)
  } else {
    area.x = between(area.x + step[0] * 20, p.x, p.x + p.width - area.width)
    area.y = between(area.y + step[1] * 20, p.y, p.y + p.height - area.height)
  }
  draw()
}
oncontextmenu = e => e.preventDefault()
$('whole').onclick = () => say('whole')
$('window').onclick = () => { $('window').setAttribute('aria-busy', 'true'); say('windows') }
for (const button of document.querySelectorAll('.cancel')) button.onclick = () => say('cancel')
$('back').onclick = () => { $('windows').hidden = true; stage.inert = bar.inert = false; $('window').focus() }
function listWindows(rows) {
  $('window').removeAttribute('aria-busy')
  $('list').replaceChildren(...rows.map((row, n) => {
    const button = document.createElement('button'), picture = new Image(), name = document.createElement('span')
    picture.src = row.picture
    picture.alt = ''
    name.textContent = row.name
    button.append(picture, name)
    button.onclick = () => say('window?n=' + n)
    return button
  }))
  $('none').hidden = rows.length > 0
  $('windows').hidden = false
  stage.inert = bar.inert = true
  ;($('list').querySelector('button') ?? $('back')).focus()
}
</script>`
}
