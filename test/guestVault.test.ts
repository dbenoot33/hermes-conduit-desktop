import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GuestAccessStore, type GuestAccess } from '../src/main/guestAccess'

const state = vi.hoisted(() => ({ dir: '', encryption: true, backend: 'gnome_libsecret' }))

vi.mock('electron', () => ({
  app: { getPath: () => state.dir },
  safeStorage: {
    isEncryptionAvailable: () => state.encryption,
    getSelectedStorageBackend: () => state.backend,
    encryptString: (text: string) => Buffer.from(`enc:${text}`),
    decryptString: (data: Buffer) => {
      const text = data.toString()
      if (!state.encryption || !text.startsWith('enc:')) throw new Error('bad decrypt')
      return text.slice(4)
    }
  }
}))

const { fileGuestVault } = await import('../src/main/guestVault')

const record = (ownerInbox: string): GuestAccess => ({
  ownerInbox, ownerName: 'Eric', mailbox: 'https://rooms.milim.dev', ownerSign: 's', ownerSeal: 'e',
  keys: { signSecret: 'a', signPublic: 'b', sealSecret: 'c', sealPublic: 'd', inbox: 'g' } as never,
  deviceId: 'd1', laneToken: 'l', pendingJoin: null, sendToken: 't', guestId: 'g_mei', guestName: 'Mei',
  bots: [{ id: 'furina', name: 'Furina' }], cursor: 0, openTurns: [],
})

const realPlatform = process.platform
const stubPlatform = (platform: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value: platform, configurable: true })

describe('the guest file vault and safeStorage', () => {
  beforeEach(() => {
    state.dir = mkdtempSync(join(tmpdir(), 'guest-vault-'))
    state.encryption = true
    state.backend = 'gnome_libsecret'
    stubPlatform('linux')
  })

  afterEach(() => {
    stubPlatform(realPlatform)
    rmSync(state.dir, { recursive: true, force: true })
  })

  it('refuses Linux basic_text and leaves an existing saved file untouched (no save over it, no reset)', () => {
    const file = join(state.dir, 'guest-access.json')
    writeFileSync(file, 'saved-under-a-real-keyring')
    state.backend = 'basic_text'
    expect(fileGuestVault.available()).toBe(false)

    const store = new GuestAccessStore(fileGuestVault)
    expect(store.available).toBe(false)
    expect(store.list()).toEqual([])
    expect(store.unreadable).toBe(false)
    expect(store.save(record('i_ana'))).toBe(false)
    expect(store.remove('i_eric')).toBe(false)
    expect(store.resetUnreadable()).toBe(false)
    expect(readFileSync(file, 'utf8')).toBe('saved-under-a-real-keyring')
  })

  it('accepts only an available, non-basic_text backend on Linux', () => {
    for (const backend of ['gnome_libsecret', 'kwallet', 'kwallet5', 'kwallet6']) {
      state.backend = backend
      expect(fileGuestVault.available(), backend).toBe(true)
    }
    state.backend = 'basic_text'
    expect(fileGuestVault.available()).toBe(false)
    state.encryption = false
    state.backend = 'gnome_libsecret'
    expect(fileGuestVault.available()).toBe(false)
    // Other platforms have no basic_text fallback: isEncryptionAvailable is the whole check.
    state.encryption = true
    state.backend = 'basic_text'
    for (const platform of ['darwin', 'win32'] as const) {
      stubPlatform(platform)
      expect(fileGuestVault.available()).toBe(true)
    }
  })

  it('reads, writes and clears under a secure Linux backend', () => {
    const file = join(state.dir, 'guest-access.json')
    expect(fileGuestVault.read()).toBeNull()
    expect(fileGuestVault.write(JSON.stringify([record('i_eric')]))).toBe(true)
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(fileGuestVault.read()!)[0].ownerInbox).toBe('i_eric')
    expect(fileGuestVault.clear()).toBe(true)
    expect(existsSync(file)).toBe(false)
  })
})
