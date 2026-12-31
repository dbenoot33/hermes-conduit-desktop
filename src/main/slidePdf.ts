import { BrowserWindow, dialog, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { pagePrelude, themedPageUrl, withPrelude } from '../shared/pageTheme'
import {
  SLIDE_HEIGHT, SLIDE_WIDTH, SLIDE_SCALE, SLIDE_HTML_LIMIT, slidePdfSource, validSlideId,
  type SlidePdfSource, type SlidePdfPrepared, type SlidePdfSaved
} from '../shared/slidePdf'
import { inspectSlideDeck, showSlide } from './slidePdfDocument'
import { MAX_PDF_BYTES, MAX_SLIDES, slidePdf } from './slidePdfRaster'

const POLICY = [
  "default-src 'none'", "script-src 'none'", "style-src 'unsafe-inline'",
  'img-src data:', 'font-src data:', "base-uri 'none'", "form-action 'none'", 'sandbox'
].join('; ')
const TIMEOUT_MS = 45000
const KEEP_MS = 5 * 60_000
const PARTITION = 'conduit-slide-export'
const SCHEME = 'conduit-card' // Registered as standard and secure before app ready. Different session handler.
type Capture = { kind: 'ready'; images: Buffer[]; pdf: Buffer } | Exclude<SlidePdfPrepared, { kind: 'ready' }>
let rendering = false

/** A separate, nonpersistent Chromium session; the ordinary page's runtime and credentials never enter it. */
export async function renderStaticSlides(source: SlidePdfSource, signal: AbortSignal): Promise<Capture> {
  if (rendering) return { kind: 'busy' }
  if (signal.aborted) return { kind: 'cancelled' }
  if (Buffer.byteLength(source.html, 'utf8') > SLIDE_HTML_LIMIT) return { kind: 'too-large' }
  rendering = true
  const address = SCHEME + '://slide-export/' + randomUUID()
  const preflight = address + '/preflight'
  let isolated: Electron.Session | undefined
  let window: BrowserWindow | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let installed = false
  let blocked = false
  let abort!: () => void
  const stop = new Promise<Capture>(resolve => {
    abort = () => resolve({ kind: 'cancelled' })
    signal.addEventListener('abort', abort, { once: true })
    timer = setTimeout(() => resolve({ kind: 'failed' }), TIMEOUT_MS)
  })
  try {
    const themed = themedPageUrl(address, source.theme, false)
    const html = withPrelude(source.html, pagePrelude(new URL(themed).searchParams))
    isolated = session.fromPartition(PARTITION, { cache: false })
    isolated.setPermissionRequestHandler((_contents, _permission, respond) => respond(false))
    isolated.setPermissionCheckHandler(() => false)
    isolated.webRequest.onBeforeRequest((details, answer) => {
      const allowed = (details.url === address || details.url === preflight) && details.resourceType === 'mainFrame' ||
        details.url.startsWith('data:') && (details.resourceType === 'image' || details.resourceType === 'font')
      if (!allowed) blocked = true
      answer({ cancel: !allowed })
    })
    isolated.protocol.handle(SCHEME, request => {
      if (request.url !== address && request.url !== preflight) { blocked = true; return new Response(null, { status: 404 }) }
      return new Response(request.url === preflight ? '<!doctype html><html><body></body></html>' : html, { headers: {
        'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': POLICY,
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-DNS-Prefetch-Control': 'off'
      } })
    })
    installed = true
    window = new BrowserWindow({
      show: false, backgroundColor: '#ffffff',
      webPreferences: { session: isolated, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, spellcheck: false }
    })
    const page = window.webContents
    page.setWindowOpenHandler(() => { blocked = true; return { action: 'deny' } })
    page.on('will-navigate', event => { blocked = true; event.preventDefault() })
    page.on('will-frame-navigate', event => { blocked = true; event.preventDefault() })
    page.on('will-redirect', event => { blocked = true; event.preventDefault() })
    page.on('will-attach-webview', event => { blocked = true; event.preventDefault() })
    page.on('console-message', details => {
      if (/Content Security Policy|Refused to (?:load|frame|execute|connect)/i.test(details.message)) blocked = true
    })
    const read = (code: string) => page.executeJavaScriptInIsolatedWorld(1001, [{ code }]) as Promise<SlidePdfPrepared>
    const draw = async (): Promise<Capture> => {
      // A real offscreen renderer must first mount its trusted blank page before CDP emulation.
      await page.loadURL(preflight)
      if (signal.aborted) return { kind: 'cancelled' }
      page.debugger.attach()
      await page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: SLIDE_WIDTH, height: SLIDE_HEIGHT, deviceScaleFactor: SLIDE_SCALE, mobile: false })
      await page.debugger.sendCommand('Emulation.setEmulatedMedia', { media: 'screen' })
      const prechecked = await read(inspectSlideDeck(MAX_SLIDES, source.html))
      if (prechecked.kind !== 'ready') return prechecked
      if (blocked) return { kind: 'unsupported' }
      await page.loadURL(address)
      if (signal.aborted) return { kind: 'cancelled' }
      const structure = await read(inspectSlideDeck(MAX_SLIDES))
      if (blocked) return { kind: 'unsupported' }
      if (structure.kind !== 'ready') return structure
      const images: Buffer[] = []
      let size = 0
      for (let at = 0; at < structure.count; at++) {
        if (signal.aborted) return { kind: 'cancelled' }
        const shown = await read(showSlide(at))
        if (blocked) return { kind: 'unsupported', slide: at + 1 }
        if (shown.kind !== 'ready') return { ...shown, slide: at + 1 }
        const shot = await page.debugger.sendCommand('Page.captureScreenshot', { format: 'png' }) as { data: string }
        const png = Buffer.from(shot.data, 'base64')
        size += png.length
        if (size > MAX_PDF_BYTES || blocked) return { kind: blocked ? 'unsupported' : 'too-large', slide: at + 1 }
        images.push(png)
      }
      if (signal.aborted) return { kind: 'cancelled' }
      return { kind: 'ready', images, pdf: slidePdf(images) }
    }
    // race handles both promises, so a draw that fails after `stop` won isn't an unhandled rejection.
    return await Promise.race([draw(), stop])
  } catch {
    return { kind: signal.aborted ? 'cancelled' : blocked ? 'unsupported' : 'failed' }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    try {
      if (window && !window.isDestroyed()) window.destroy()
    } finally {
      try {
        if (installed) isolated?.protocol.unhandle(SCHEME)
        // Remain deny-all even after the last renderer was destroyed; no late request gets a gap.
        isolated?.webRequest.onBeforeRequest((_details, answer) => answer({ cancel: true }))
      } finally { rendering = false }
    }
  }
}

type Job = {
  id: string; owner: BrowserWindow; signal: AbortController; capture?: Extract<Capture, { kind: 'ready' }>;
  timer?: ReturnType<typeof setTimeout>; saving: boolean; cleanup: () => void
}
let job: Job | undefined

function discard(mine: Job): void {
  if (job !== mine) return
  job = undefined
  mine.signal.abort()
  mine.capture = undefined
  clearTimeout(mine.timer)
  mine.cleanup()
}

/** Drops the capture after a while, so a preview left open doesn't hold it for good. */
function keep(mine: Job): void {
  clearTimeout(mine.timer)
  mine.timer = setTimeout(() => discard(mine), KEEP_MS)
}

function own(owner: BrowserWindow, value: unknown): Job | undefined {
  return validSlideId(value) && job?.id === value && job.owner === owner && !owner.isDestroyed() ? job : undefined
}

/** One private bounded capture at a time, held by the requesting window until its modal closes. */
export async function prepareSlidePdf(owner: BrowserWindow, value: unknown): Promise<SlidePdfPrepared> {
  const source = slidePdfSource(value)
  if (!source || owner.isDestroyed()) return { kind: 'failed' }
  if (job || rendering) return { kind: 'busy' }
  const contents = owner.webContents
  const mine: Job = {
    id: source.id, owner, signal: new AbortController(), saving: false,
    cleanup: () => { contents.removeListener('destroyed', gone); contents.removeListener('did-start-navigation', navigate) }
  }
  const gone = () => discard(mine)
  const navigate = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => { if (details.isMainFrame) gone() }
  contents.once('destroyed', gone)
  contents.on('did-start-navigation', navigate)
  job = mine
  const capture = await renderStaticSlides(source, mine.signal.signal).catch(() => ({ kind: 'failed' } as const))
  if (job !== mine) return { kind: 'cancelled' }
  if (capture.kind !== 'ready') { discard(mine); return capture }
  mine.capture = capture
  keep(mine)
  return { kind: 'ready', count: capture.images.length }
}

/** Preview is the exact held PNG, not a new render or a reread from the host. */
export function previewSlidePdf(owner: BrowserWindow, id: unknown, index: unknown): string | null {
  const mine = own(owner, id)
  if (!mine?.capture || typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) return null
  const png = mine.capture.images[index]
  return png ? 'data:image/png;base64,' + png.toString('base64') : null
}

export function cancelSlidePdf(owner: BrowserWindow, id: unknown): void {
  const mine = own(owner, id)
  if (mine) discard(mine)
}

export async function writeSlidePdf(path: string, bytes: Buffer, stillOwned: () => boolean): Promise<SlidePdfSaved> {
  const dir = await mkdtemp(join(dirname(path), '.conduit-slides-'))
  try {
    const staged = join(dir, 'slides.pdf')
    await writeFile(staged, bytes)
    if (!stillOwned()) return 'cancelled'
    // Whole or not at all; the picker already asked before an existing file is replaced.
    await rename(staged, path)
    return 'saved'
  } catch {
    return 'failed'
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export async function saveSlidePdf(owner: BrowserWindow, id: unknown): Promise<SlidePdfSaved> {
  const mine = own(owner, id)
  if (!mine?.capture) return 'expired'
  if (mine.saving) return 'failed'
  mine.saving = true
  // The time it takes to pick a place doesn't count: the file picked is saved.
  clearTimeout(mine.timer)
  try {
    const result = await dialog.showSaveDialog(owner, { defaultPath: 'Slides.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }], properties: ['showOverwriteConfirmation'] })
    if (result.canceled || !result.filePath || job !== mine || owner.isDestroyed()) return 'cancelled'
    if (extname(result.filePath).toLowerCase() !== '.pdf') return 'failed'
    const saved = await writeSlidePdf(result.filePath, mine.capture.pdf, () => job === mine && !owner.isDestroyed())
    if (saved === 'saved') discard(mine)
    return saved
  } catch {
    return 'failed'
  } finally {
    mine.saving = false
    if (job === mine) keep(mine)
  }
}
