/**
 * The picture behind the window (Settings > Appearance > Background,
 * desktop#1053). It's picked through the system's file dialog, never a path
 * the page names: the file is checked (kind, size, the dimensions in its header), decoded with nativeImage,
 * and its decoded pixels are written as a PNG into Conduit's own data folder.
 * The page only ever loads those copies, from conduit-file://background/
 * (viewFiles.ts): the Everywhere one and each bot's own (desktop#1265, named
 * by a version main checks), so no other path is served and a file that isn't
 * really a picture fails at the decode. The rules are in src/shared/backgroundRules.ts.
 */
import { app, dialog, nativeImage, type BrowserWindow } from 'electron'
import { copyFile, mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { writeFileAtomic } from './atomicWrite'
import { t } from '../shared/i18n'
import {
  WALLPAPER_EXTENSIONS,
  WALLPAPER_FILE,
  WALLPAPER_HEAD_BYTES,
  WALLPAPER_MAX_BYTES,
  botWallpaperFile,
  copyIsGone,
  isBotWallpaperVersion,
  fitWithin,
  pictureAreas,
  wallpaperRefusal,
  type BackgroundPick
} from '../shared/backgroundRules'

export const wallpaperFolder = () => join(app.getPath('userData'), 'background')
export const wallpaperPath = () => join(wallpaperFolder(), WALLPAPER_FILE)

/** The copy a page names: none for the Everywhere one, a bot's by its version; a version that can't name one throws. */
function copyPath(version: unknown): string {
  if (version === undefined || version === null) return wallpaperPath()
  if (!isBotWallpaperVersion(version)) throw new Error('Not a background copy')
  return join(wallpaperFolder(), botWallpaperFile(version))
}

/** A version no other copy has: the time, moved on past any copy already there. */
async function freshVersion(): Promise<number> {
  let version = Date.now()
  while (await stat(copyPath(version)).then(() => true, () => false)) version++
  return version
}

/** What reading a picked file turns up: its size and first bytes, then its whole contents when it passes the checks. */
async function readPicked(path: string): Promise<{ refusal: Extract<BackgroundPick, { ok: false }>['reason'] } | { bytes: Buffer }> {
  // One handle for the check and the read, so the file can't change in between, and a pipe or a device is turned away before anything waits on it.
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile()) return { refusal: 'type' }
    const head = Buffer.alloc(Math.min(WALLPAPER_HEAD_BYTES, info.size))
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    const refusal = wallpaperRefusal(basename(path), info.size, head.subarray(0, bytesRead))
    if (refusal) return { refusal }
    // Read no further than the cap, even if the file has grown since the stat.
    const bytes = Buffer.alloc(Math.min(info.size, WALLPAPER_MAX_BYTES) + 1)
    const { bytesRead: total } = await file.read(bytes, 0, bytes.length, 0)
    if (total > WALLPAPER_MAX_BYTES) return { refusal: 'size' }
    return { bytes: bytes.subarray(0, total) }
  } finally {
    await file.close()
  }
}

/** Asks for a picture and keeps a decoded copy of it as the Everywhere background's, or with `forBot` as a new bot copy; says why when it can't. */
export async function chooseWallpaper(owner: BrowserWindow | null, forBot = false): Promise<BackgroundPick> {
  const options: Electron.OpenDialogOptions = {
    properties: ['openFile'],
    filters: [{ name: t('Image'), extensions: [...WALLPAPER_EXTENSIONS] }]
  }
  const picked = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options)
  const path = picked.canceled ? undefined : picked.filePaths[0]
  if (!path) return { ok: false, reason: 'cancelled' }
  try {
    const read = await readPicked(path)
    if ('refusal' in read) return { ok: false, reason: read.refusal }
    // The header's size was checked against the cap above; the decoded size is the same picture's, so it's not checked again.
    const decoded = nativeImage.createFromBuffer(read.bytes)
    const whole = decoded.getSize()
    if (decoded.isEmpty()) return { ok: false, reason: 'decode' }
    const fit = fitWithin(whole.width, whole.height)
    const image = fit.width === whole.width && fit.height === whole.height ? decoded : decoded.resize({ ...fit, quality: 'best' })
    const { width, height } = image.getSize()
    const areas = pictureAreas(image.toBitmap(), width, height)
    const png = image.toPNG()
    await mkdir(wallpaperFolder(), { recursive: true })
    const version = forBot ? await freshVersion() : Date.now()
    writeFileAtomic(forBot ? copyPath(version) : wallpaperPath(), png)
    return { ok: true, name: basename(path), width: whole.width, height: whole.height, ...areas, version }
  } catch (error) {
    console.warn('CollaborativeIA: the background picture was not kept', error)
    return { ok: false, reason: 'write' }
  }
}

/**
 * Whether the stored copy is there as a regular file. Any failure other than a
 * missing file rejects, so the page leaves the stored background alone.
 */
export async function hasWallpaper(version?: unknown): Promise<boolean> {
  return stat(copyPath(version)).then(
    info => info.isFile(),
    error => {
      if (copyIsGone(error)) return false
      throw error
    }
  )
}

export async function removeWallpaper(version?: unknown): Promise<void> {
  await rm(copyPath(version), { force: true })
}

/** Deletes the bot copies not in `keep` that are over a minute old; the Everywhere copy is never touched. */
export async function pruneWallpapers(keep: unknown, now = Date.now()): Promise<void> {
  if (!Array.isArray(keep)) return
  const kept = new Set(keep.filter(isBotWallpaperVersion).map(botWallpaperFile))
  let names: string[]
  try {
    names = await readdir(wallpaperFolder())
  } catch {
    return
  }
  for (const name of names) {
    const match = /^bot-([1-9][0-9]{0,15})\.png$/.exec(name)
    if (!match || !isBotWallpaperVersion(Number(match[1])) || kept.has(name)) continue
    const path = join(wallpaperFolder(), name)
    try {
      if (now - (await stat(path)).mtimeMs < 60_000) continue
      await rm(path, { force: true })
    } catch {
      // In use or not allowed: the next sweep tries again.
    }
  }
}

/** Copies the Everywhere picture as a new bot copy, for a bot given its own background from it; null when there's no Everywhere copy. */
export async function copyWallpaper(): Promise<number | null> {
  if (!(await hasWallpaper())) return null
  const version = await freshVersion()
  await copyFile(wallpaperPath(), copyPath(version))
  return version
}
