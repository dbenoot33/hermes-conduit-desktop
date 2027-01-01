/**
 * Conduit's own updates, from GitHub Releases (shared/updates.ts has the
 * rules). The state goes to every window as it changes; the tray offers
 * Restart to Update once one is downloaded. Install updates automatically
 * off still checks, and the download waits for Settings' Download button.
 * A downloaded update is still checked past: a newer release replaces it.
 */
import { app, autoUpdater as nativeUpdater } from 'electron'
import { autoUpdater } from 'electron-updater'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from './atomicWrite'
import { CHECK_EVERY_MS, FIRST_CHECK_MS, mayCheck, mayDownload, nextUpdateState, replacesWaiting, updatesByHand, updatesOff, type UpdateEvent, type UpdateState } from '../shared/updates'

const file = () => join(app.getPath('userData'), 'updates.json')

function readAuto(): boolean {
  try {
    return (JSON.parse(readFileSync(file(), 'utf8')) as { auto?: unknown }).auto !== false
  } catch {
    return true
  }
}

/** The drive a file is on, or null when it can't be read. */
function driveOf(path: string): number | null {
  try {
    return statSync(path).dev
  } catch {
    return null
  }
}

let state: UpdateState = { current: '', off: null, auto: true, phase: 'idle' }
let listener: ((state: UpdateState) => void) | null = null
let timer: NodeJS.Timeout | null = null
/** A check past a waiting download runs with autoDownload off, whatever the setting; the setting applies when it ends. */
let checkingPastWaiting = false
/**
 * On the Mac the download is only half of it: electron-updater says it has the
 * file, then hands it to the Mac's own updater (Squirrel), which fetches it
 * again before it can install. Restart to Update before that quit Conduit
 * and left it waiting with no window, and the update only went in on a
 * second try (desktop#930). So there the update is ready once Squirrel has
 * it: `staged` says Squirrel has this download, `waitingFor` is the version
 * electron-updater finished while Squirrel was still fetching.
 */
const squirrel = process.platform === 'darwin'
let staged = false
let waitingFor: string | null = null
/** Squirrel that never says it has the update (a stall, a silent failure) offers the restart anyway after this, as before #930, so a second try can still install. */
const STAGING_WAIT_MS = 3 * 60_000
let stagingTimer: NodeJS.Timeout | null = null

function offerWaiting(): void {
  if (stagingTimer) clearTimeout(stagingTimer)
  stagingTimer = null
  if (waitingFor === null) return
  const version = waitingFor
  waitingFor = null
  apply({ kind: 'downloaded', version })
}

function apply(event: UpdateEvent): void {
  state = nextUpdateState(state, event, Date.now())
  listener?.(state)
}

export function updateState(): UpdateState {
  return state
}

/** Starts the updater once the app is ready; `changed` hears every new state. */
export function startUpdates(changed: (state: UpdateState) => void): void {
  listener = changed
  const off = updatesOff({
    packaged: app.isPackaged,
    platform: process.platform,
    windowsStore: Boolean(process.windowsStore),
    appImage: Boolean(process.env.APPIMAGE)
  })
  // The Mac's updater works in the temporary folder, which stays on macOS's own drive even when the home folder doesn't.
  const byHand = updatesByHand(process.platform, driveOf(app.getPath('exe')), driveOf(app.getPath('temp')))
  state = { current: app.getVersion(), off, auto: readAuto(), ...(byHand ? { byHand } : {}), phase: 'idle' }
  if (off) return
  autoUpdater.autoDownload = state.auto && !byHand
  autoUpdater.autoInstallOnAppQuit = !byHand
  // electron-updater's own log goes to the console, where a packaged app keeps nothing.
  autoUpdater.logger = null
  autoUpdater.on('checking-for-update', () => apply({ kind: 'checking' }))
  autoUpdater.on('update-not-available', () => apply({ kind: 'none' }))
  autoUpdater.on('update-available', info => {
    // A newer release is a new download: Squirrel hasn't got it yet.
    staged = false
    waitingFor = null
    if (stagingTimer) clearTimeout(stagingTimer)
    stagingTimer = null
    const before = state
    apply({ kind: 'found', version: info.version })
    // A check past a waiting download doesn't fetch by itself (checkForUpdates), so the same version isn't handed to the installer again; a newer one is fetched here, Install updates automatically or not.
    if (replacesWaiting(before, state)) void fetchUpdate()
  })
  autoUpdater.on('download-progress', progress => apply({ kind: 'progress', percent: progress.percent }))
  autoUpdater.on('update-downloaded', info => {
    if (!squirrel || staged) return apply({ kind: 'downloaded', version: info.version })
    waitingFor = info.version
    if (stagingTimer) clearTimeout(stagingTimer)
    stagingTimer = setTimeout(offerWaiting, STAGING_WAIT_MS)
  })
  if (squirrel) {
    nativeUpdater.on('update-downloaded', () => {
      staged = true
      offerWaiting()
    })
  }
  // A failed check or download (offline, GitHub down) shows in Settings and is tried again at the next check or with Try Again.
  autoUpdater.on('error', () => {
    // A failure while waiting for Squirrel isn't a download to offer later.
    if (stagingTimer) clearTimeout(stagingTimer)
    stagingTimer = null
    waitingFor = null
    apply({ kind: 'failed' })
  })
  setTimeout(() => void checkForUpdates(), FIRST_CHECK_MS)
  timer = setInterval(() => void checkForUpdates(), CHECK_EVERY_MS)
}

export async function checkForUpdates(): Promise<UpdateState> {
  // A check under way isn't doubled; one past a downloaded update finds any newer release.
  if (!mayCheck(state)) return state
  checkingPastWaiting = state.phase === 'ready'
  if (checkingPastWaiting) autoUpdater.autoDownload = false
  try {
    await autoUpdater.checkForUpdates()
  } catch {
    // The updater's error event has usually said so already.
    if (state.phase === 'checking' || state.rechecking) apply({ kind: 'failed' })
  } finally {
    if (checkingPastWaiting) autoUpdater.autoDownload = state.auto && !state.byHand
    checkingPastWaiting = false
  }
  return state
}

/** Settings' Download button, when updates don't download by themselves, and Try Again after a failed download. */
export async function downloadUpdate(): Promise<void> {
  if (!mayDownload(state)) return
  apply({ kind: 'download' })
  await fetchUpdate()
}

async function fetchUpdate(): Promise<void> {
  try {
    await autoUpdater.downloadUpdate()
  } catch {
    if (state.phase === 'downloading') apply({ kind: 'failed' })
  }
}

/**
 * Restart to Update: Conduit quits, the update installs and Conduit opens again.
 * `beforeQuit` runs first: on the Mac the updater closes every window before
 * the app hears before-quit, so a window that only hides on close has to know
 * the app is quitting already, or Conduit stays open and nothing installs.
 */
export function installUpdate(beforeQuit: () => void): void {
  if (state.phase !== 'ready') return
  if (timer) clearInterval(timer)
  beforeQuit()
  autoUpdater.quitAndInstall(false, true)
}

export function setAutoUpdate(auto: boolean): UpdateState {
  try {
    writeFileAtomic(file(), JSON.stringify({ auto }))
  } catch {
    // Not saved: it still applies until Conduit quits.
  }
  if (!checkingPastWaiting) autoUpdater.autoDownload = auto && !state.byHand
  apply({ kind: 'auto', on: auto })
  if (auto && (state.phase === 'available' || state.phase === 'download-failed')) void downloadUpdate()
  return state
}
