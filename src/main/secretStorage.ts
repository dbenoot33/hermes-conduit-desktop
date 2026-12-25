import { safeStorage } from 'electron'

/** Linux basic_text uses a hardcoded key even though Electron reports encryption available. */
export function secretStorageAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable() &&
      (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text')
  } catch {
    return false
  }
}
