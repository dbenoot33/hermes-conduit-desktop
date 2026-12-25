/**
 * A card as a picture (hermes-conduit: Cards Hermes shows): the chat's window gives the card's HTML as it's drawn
 * there, and it's drawn again whole in a hidden window, however tall it is or little of it is on screen, and
 * captured at twice its size (a very tall one at less). That page is served once from the cards' own scheme (cardRuntime.ts), runs no script
 * and loads nothing but pictures.
 */
import { BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'

export const PICTURE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob: https: conduit-file:; font-src data:; base-uri 'none'; form-action 'none'"

const SCALE = 2
/** Chromium draws no surface past 16,384 pixels: a card taller than that is drawn smaller, whole. */
const MAX_PIXELS = 16_384
/** Any smaller and its words can't be read, so there's no picture. */
const MIN_SCALE = 0.5
const MAX_WIDTH = 2_000
const MAX_HTML = 32 * 1024 * 1024
/** A picture that doesn't come in this long leaves its place empty. */
const PICTURES_MS = 5_000
/** The whole of it: past this there's no picture. */
const DRAW_MS = 15_000

/** How large a card this tall is drawn, or null for one too tall to read once it fits. */
export function pictureScale(height: number): number | null {
  const scale = Math.min(SCALE, MAX_PIXELS / height)
  return height > 0 && scale >= MIN_SCALE ? scale : null
}

/** Once the card's pictures are in: how tall it is. */
const HEIGHT = `(async () => {
  const pictures = Promise.all([...document.images].map(image => image.decode().catch(() => undefined)))
  await Promise.race([pictures, new Promise(done => setTimeout(done, ${PICTURES_MS}))])
  return Math.ceil(document.body.getBoundingClientRect().height)
})()`

const waiting = new Map<string, string>()

/** The page of a picture being drawn, by its address's path; undefined for any other. */
export const picturePage = (path: string): string | undefined => waiting.get(path.slice(1))

/** The card's page at `width` CSS pixels as a PNG, or null when it couldn't be drawn. */
export async function cardPicture(address: string, html: unknown, width: unknown): Promise<Buffer | null> {
  if (typeof html !== 'string' || !html || html.length > MAX_HTML || typeof width !== 'number' || !(width > 0)) return null
  const wide = Math.min(MAX_WIDTH, Math.ceil(width))
  const id = randomUUID()
  waiting.set(id, html)
  const window = new BrowserWindow({
    show: false,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
  })
  const page = window.webContents
  page.setWindowOpenHandler(() => ({ action: 'deny' }))
  // Its rules are this page's alone: it goes nowhere else.
  page.on('will-navigate', event => event.preventDefault())
  const draw = async () => {
    await page.loadURL(`${address}/${id}`)
    // The page is given its size here, not the window: a window is held to the screen's.
    page.debugger.attach()
    const size = (height: number, scale = SCALE) => page.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: wide, height, deviceScaleFactor: scale, mobile: false })
    await size(600)
    const height = Number(await page.executeJavaScript(HEIGHT))
    const scale = pictureScale(height)
    if (scale === null) return null
    await size(height, scale)
    const shot = (await page.debugger.sendCommand('Page.captureScreenshot', { format: 'png' })) as { data: string }
    return Buffer.from(shot.data, 'base64')
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([draw(), new Promise<null>(done => (timer = setTimeout(() => done(null), DRAW_MS)))])
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    waiting.delete(id)
    if (!window.isDestroyed()) window.destroy()
  }
}
