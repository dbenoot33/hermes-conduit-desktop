/**
 * Keeps the Hermes Cloud sign-in (hermesCloud.ts) between launches: the portal's
 * tokens, encrypted with the system keychain through Electron's safeStorage as the
 * hosts' secrets are (store.ts), and the addresses the portal last listed. Where
 * the keychain isn't available the sign-in lasts for this launch only.
 */
import { app, safeStorage } from 'electron'
import { secretStorageAvailable } from './secretStorage'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from './atomicWrite'
import type { CloudState, CloudStorage } from './hermesCloud'

const path = () => join(app.getPath('userData'), 'hermes-cloud.json')

export function createCloudFileStorage(): CloudStorage {
  let memory: CloudState | null = null
  return {
    load() {
      if (memory) return memory
      if (!secretStorageAvailable()) return null
      try {
        const stored = JSON.parse(readFileSync(path(), 'utf8')) as { secret?: unknown }
        if (typeof stored.secret !== 'string') return null
        const state = JSON.parse(safeStorage.decryptString(Buffer.from(stored.secret, 'base64'))) as CloudState
        memory = state && typeof state === 'object' && typeof state.portal === 'string' ? state : null
      } catch {
        // Nothing kept yet, or kept by another user or machine: sign in again.
        memory = null
      }
      return memory
    },
    save(state) {
      memory = state
      try {
        if (!secretStorageAvailable()) throw new Error('no keychain')
        writeFileAtomic(path(), JSON.stringify({ secret: safeStorage.encryptString(JSON.stringify(state)).toString('base64') }), 0o600)
      } catch {
        // Not written (a full disk, a keychain that went away): the sign-in
        // lasts for this launch. A sign-out (no tokens) must outlive it, so
        // the kept sign-in goes instead (phone issue 4848).
        if (!state.tokens) {
          try {
            rmSync(path(), { force: true })
          } catch {
            // Nothing more to do: the next launch reads what's left.
          }
        }
      }
    }
  }
}
