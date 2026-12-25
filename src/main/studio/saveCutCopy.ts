import { accessSync, chmodSync, constants, lstatSync, mkdtempSync, renameSync, rmdirSync, unlinkSync } from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { t } from '../../shared/i18n'

const target = (dest: string) => lstatSync(dest, { bigint: true, throwIfNoEntry: false })

/** Remember even an absent destination as soon as the Save dialog returns, before rendering. */
export function cutDestination(dest: string) {
  const before = target(dest)
  if (before) {
    if (!before.isFile()) throw new Error(t('Choose a regular file for the Cut.'))
    accessSync(dest, constants.W_OK)
  }
  return { dest, before }
}

/** Publish a complete Cut with a single rename on the destination filesystem. Never remove the chosen file on failure. */
export async function saveCutCopy(
  from: string,
  destination: string | ReturnType<typeof cutDestination>,
  checkSources?: () => Promise<void>,
  stopped?: () => boolean
): Promise<void> {
  const { dest, before } = typeof destination === 'string' ? cutDestination(destination) : destination
  const dir = mkdtempSync(join(dirname(dest), '.conduit-cut-'))
  const part = join(dir, 'cut.mp4')
  let saved = false
  try {
    await copyFile(from, part, constants.COPYFILE_EXCL)
    if (stopped?.()) throw new Error('stopped')
    await checkSources?.()
    if (before && process.platform !== 'win32') chmodSync(part, Number(before.mode & 0o777n))
    // Not the change time: only looking at the old copy in Finder or a player can move it, and would fail a long render.
    // A newer save or edit may have finished during rendering or staging. Leave its file alone.
    const current = target(dest)
    if (current?.dev !== before?.dev || current?.ino !== before?.ino || current?.size !== before?.size ||
        current?.mtimeNs !== before?.mtimeNs)
      throw new Error(t('The destination changed while saving the Cut. Try again.'))
    // No yield between the last Stop check and publication.
    if (stopped?.()) throw new Error('stopped')
    renameSync(part, dest)
    saved = true
  } finally {
    // Only our own staging file and empty directory. Cleanup cannot undo a save or obscure a failure.
    if (!saved) {
      try { unlinkSync(part) } catch { /* the copy may have failed before creating it */ }
    }
    try { rmdirSync(dir) } catch { /* best effort */ }
  }
}
