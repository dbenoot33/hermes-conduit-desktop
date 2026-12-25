/**
 * Show me where: the outline Control from Hermes draws on the screen when a bot
 * points at a control (pcExecutor's `point`), and the ask before a click it
 * was told to confirm. The outline lets every click through and is kept out of
 * screenshots on the Mac and Windows, as the bar is; on Linux, where Electron
 * has no content protection, the executor takes it away before the next
 * capture. It fades after its seconds, on Escape, on Stop, or at the bot's
 * next action.
 *
 * Its first version is stephenlthorn's local guidance overlay (desktop#2067):
 * a click-through outline that never clicks, gone on lock, suspend or Stop.
 *
 * The driver's frames are in its own screen coordinates: points on the Mac (as
 * Electron's), physical pixels on Windows and X11, which this maps to
 * Electron's.
 */
import { BrowserWindow, globalShortcut, powerMonitor, screen } from 'electron'
import type { Box, Outline } from './pcExecutor'
import { OWN_TITLES } from './pcExecutor'

/** The outline's colour, and how far it sits outside the control. */
const ACCENT = '#e0ab47'
const PAD = 4
const EDGE = 3
const LABEL_HEIGHT = 28
const LABEL_GAP = 6

type Area = { x: number; y: number; width: number; height: number }

/** The driver's rectangle in Electron's screen coordinates. */
export function toScreen(box: Box, platform: NodeJS.Platform = process.platform, scaleFactor = 1): Box {
  if (platform === 'darwin') return box
  if (platform === 'win32') return screen.screenToDipRect(null, box)
  const scale = scaleFactor > 0 ? scaleFactor : 1
  return { x: box.x / scale, y: box.y / scale, width: box.width / scale, height: box.height / scale }
}

/** X11 has one scale for the whole desktop, which Electron reads as the primary display's. */
const onScreen = (box: Box) => toScreen(box, process.platform, process.platform === 'linux' ? screen.getPrimaryDisplay().scaleFactor : 1)

const round = (box: Box): Box => ({ x: Math.round(box.x), y: Math.round(box.y), width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) })

/** The ring around `box` (Electron's coordinates), and the label below it, or above when there's no room under it. */
export function outlineLayout(box: Box, label: string, area: Area): { ring: Box; label: Box | null } {
  const ring = round({ x: box.x - PAD, y: box.y - PAD, width: box.width + PAD * 2, height: box.height + PAD * 2 })
  const labelWidth = Math.min(360, Math.max(80, Math.round(label.length * 7.5) + 28))
  const below = ring.y + ring.height + LABEL_GAP + LABEL_HEIGHT <= area.y + area.height
  return {
    ring,
    label: label
      ? {
          x: Math.max(area.x, Math.min(ring.x, area.x + area.width - labelWidth)),
          y: below ? ring.y + ring.height + LABEL_GAP : Math.max(area.y, ring.y - LABEL_GAP - LABEL_HEIGHT),
          width: labelWidth,
          height: LABEL_HEIGHT
        }
      : null
  }
}

/**
 * The windows an outline is drawn with. One see-through window on the Mac and Windows; on Linux, which draws
 * see-through windows unreliably (desktop issue 1394), four solid edges and the label on its own.
 */
export function outlinePieces(box: Box, label: string, area: Area, platform: NodeJS.Platform): { bounds: Box; kind: 'whole' | 'edge' | 'label' }[] {
  const { ring, label: labelBox } = outlineLayout(box, label, area)
  if (platform !== 'linux') {
    const x = Math.min(ring.x, labelBox?.x ?? ring.x)
    const y = Math.min(ring.y, labelBox?.y ?? ring.y)
    const right = Math.max(ring.x + ring.width, labelBox ? labelBox.x + labelBox.width : 0)
    const bottom = Math.max(ring.y + ring.height, labelBox ? labelBox.y + labelBox.height : 0)
    return [{ bounds: { x, y, width: right - x, height: bottom - y }, kind: 'whole' }]
  }
  const edges: Box[] = [
    { x: ring.x, y: ring.y, width: ring.width, height: EDGE },
    { x: ring.x, y: ring.y + ring.height - EDGE, width: ring.width, height: EDGE },
    { x: ring.x, y: ring.y, width: EDGE, height: ring.height },
    { x: ring.x + ring.width - EDGE, y: ring.y, width: EDGE, height: ring.height }
  ]
  return [...edges.map(bounds => ({ bounds, kind: 'edge' as const })), ...(labelBox ? [{ bounds: labelBox, kind: 'label' as const }] : [])]
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The page of one piece: the ring and label placed inside a whole window, or a solid edge, or the label alone. */
export function piecePage(kind: 'whole' | 'edge' | 'label', label: string, ring?: Box, labelAt?: Box | null): string {
  const head = `<!doctype html><meta charset="utf-8"><title>${OWN_TITLES[0]}</title><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font:600 13px -apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif}
.ring{position:absolute;box-sizing:border-box;border:${EDGE}px solid ${ACCENT};border-radius:8px;box-shadow:0 0 0 1px rgba(0,0,0,.45),inset 0 0 0 1px rgba(0,0,0,.45)}
.label{position:absolute;box-sizing:border-box;height:${LABEL_HEIGHT}px;line-height:${LABEL_HEIGHT}px;padding:0 12px;border-radius:9px;background:${ACCENT};color:#1a1408;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style>`
  if (kind === 'edge') return `${head}<style>html,body{background:${ACCENT}}</style>`
  if (kind === 'label') return `${head}<style>html,body{background:${ACCENT}}</style><div class="label" style="inset:0">${esc(label)}</div>`
  const origin = { x: Math.min(ring!.x, labelAt?.x ?? ring!.x), y: Math.min(ring!.y, labelAt?.y ?? ring!.y) }
  const at = (b: Box) => `left:${b.x - origin.x}px;top:${b.y - origin.y}px;width:${b.width}px;height:${b.height}px`
  return `${head}<div class="ring" style="${at(ring!)}"></div>${labelAt ? `<div class="label" style="${at(labelAt)}">${esc(label)}</div>` : ''}`
}

let pieces: BrowserWindow[] = []
let fade: ReturnType<typeof setTimeout> | null = null
let ownEscape = false

function clearOutline() {
  if (fade) clearTimeout(fade)
  fade = null
  if (ownEscape) globalShortcut.unregister('Escape')
  ownEscape = false
  for (const win of pieces) if (!win.isDestroyed()) win.destroy()
  pieces = []
}

/**
 * Draws the outline on `box` (the driver's coordinates) for `seconds`, or until cleared when `seconds` is 0.
 * `escape`: Escape takes it away; not while a click's ask is up, whose own Esc must reach it as a no.
 */
function showOutline(box: Box, label: string, seconds: number, escape = true) {
  clearOutline()
  const at = onScreen(box)
  const area = screen.getDisplayMatching(round(at)).workArea
  const parts = outlinePieces(at, label, area, process.platform)
  const { ring, label: labelAt } = outlineLayout(at, label, area)
  for (const part of parts) {
    const win = new BrowserWindow({
      ...part.bounds,
      frame: false,
      transparent: part.kind === 'whole',
      backgroundColor: part.kind === 'whole' ? '#00000000' : ACCENT,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      // The bar's title, so the bot's captures and actions never pick it (pcExecutor).
      title: OWN_TITLES[0],
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    })
    win.setIgnoreMouseEvents(true)
    win.setContentProtection(true)
    win.setAlwaysOnTop(true, 'screen-saver')
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.showInactive()
    })
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(piecePage(part.kind, label, ring, labelAt))).catch(() => undefined)
    pieces.push(win)
  }
  // Escape takes it away while it shows, unless another shortcut holds Escape.
  if (escape && !globalShortcut.isRegistered('Escape')) ownEscape = globalShortcut.register('Escape', clearOutline)
  if (seconds > 0) fade = setTimeout(clearOutline, seconds * 1000)
}

let watching = false
/** The outline goes when the computer locks or sleeps, as Stephen's did. */
function watchPower() {
  if (watching) return
  watching = true
  powerMonitor.on('lock-screen', clearOutline)
  powerMonitor.on('suspend', clearOutline)
}

export const screenOutline: Outline = {
  show(box, label, seconds) {
    watchPower()
    showOutline(box, label, seconds)
  },
  clear: clearOutline
}

/** The click's ask: its target outlined (no timer) while it's up, gone with its answer. */
export function outlineWhileAsking(box: Box | null) {
  if (!box) return () => undefined
  watchPower()
  showOutline(box, '', 0, false)
  return clearOutline
}

/** Where the click's ask goes: just below the outlined target, or above it, kept on its screen. */
export function askPlace(box: Box | null, size: { width: number; height: number }): { x: number; y: number } {
  if (!box) {
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    return { x: Math.round(area.x + (area.width - size.width) / 2), y: Math.round(area.y + (area.height - size.height) / 3) }
  }
  const at = onScreen(box)
  return placeBeside(at, size, screen.getDisplayMatching(round(at)).workArea)
}

export function placeBeside(at: Box, size: { width: number; height: number }, area: Area): { x: number; y: number } {
  const gap = PAD + 10
  const x = Math.round(Math.max(area.x, Math.min(at.x + at.width / 2 - size.width / 2, area.x + area.width - size.width)))
  const under = at.y + at.height + gap
  const y = under + size.height <= area.y + area.height ? under : Math.max(area.y, at.y - gap - size.height)
  return { x, y: Math.round(y) }
}
