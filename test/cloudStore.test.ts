import { beforeEach, describe, expect, it, vi } from 'vitest'

const files = new Map<string, string>()
let encryption = true
let writable = true

vi.mock('electron', () => ({
  app: { getPath: () => '/conduit-test' },
  safeStorage: {
    getSelectedStorageBackend: () => 'gnome_libsecret',
    isEncryptionAvailable: () => encryption,
    encryptString: (text: string) => Buffer.from(text, 'utf8'),
    decryptString: (data: Buffer) => data.toString('utf8')
  }
}))
vi.mock('node:fs', () => ({
  readFileSync: (path: string) => {
    const text = files.get(path)
    if (text === undefined) throw new Error('ENOENT')
    return text
  },
  rmSync: (path: string) => void files.delete(path)
}))
vi.mock('../src/main/atomicWrite', () => ({
  writeFileAtomic: (path: string, text: string) => {
    if (!writable) throw new Error('ENOSPC')
    files.set(path, text)
  }
}))

const { createCloudFileStorage } = await import('../src/main/cloudStore')

const signedIn = { portal: 'https://portal.example', tokens: { access_token: 'a', refresh_token: 'r', expires_at: 1 } }

describe('the kept Hermes Cloud sign-in', () => {
  beforeEach(() => {
    files.clear()
    encryption = true
    writable = true
  })

  it('is read back at the next launch', () => {
    createCloudFileStorage().save(signedIn)
    expect(createCloudFileStorage().load()).toEqual(signedIn)
  })

  it('is deleted when a sign-out can’t be written, so the next launch is signed out (phone issue 4848)', () => {
    createCloudFileStorage().save(signedIn)
    writable = false
    const storage = createCloudFileStorage()
    storage.save({ portal: signedIn.portal })
    expect(storage.load()).toEqual({ portal: signedIn.portal })
    expect(createCloudFileStorage().load()).toBeNull()
  })

  it('is deleted by a sign-out while the keychain is unavailable', () => {
    createCloudFileStorage().save(signedIn)
    encryption = false
    createCloudFileStorage().save({ portal: signedIn.portal })
    encryption = true
    expect(createCloudFileStorage().load()).toBeNull()
  })

  it('stays when a sign-in’s rotated pair can’t be written', () => {
    createCloudFileStorage().save(signedIn)
    writable = false
    createCloudFileStorage().save({ ...signedIn, tokens: { ...signedIn.tokens, refresh_token: 'r2' } })
    expect(createCloudFileStorage().load()).toEqual(signedIn)
  })
})
