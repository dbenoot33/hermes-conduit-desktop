import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  dir: '', backend: vi.fn(() => 'gnome_libsecret'),
  encrypt: vi.fn((text: string) => Buffer.from(text)),
  decrypt: vi.fn((data: Buffer) => data.toString())
}))
vi.mock('electron', () => ({
  app: { getPath: () => mock.dir },
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: mock.backend,
    encryptString: mock.encrypt, decryptString: mock.decrypt
  }
}))
const { createFileStore } = await import('../src/main/store')
const { createCloudFileStorage } = await import('../src/main/cloudStore')
const { Connection } = await import('../src/main/connection')
const platform = process.platform
const host = { url: 'https://one.example', method: 'token' as const, token: 'fixture',
  certificate: { pfx: 'ZmFrZQ==', passphrase: 'fixture', subject: 'a', issuer: 'b', expires: '2030', fingerprint: 'aa' } }
const pending = { url: host.url, refreshToken: 'fixture', expiresAt: 123, headers: { proxy: 'fixture' } }
const cloud = { portal: host.url, tokens: { access_token: 'a', refresh_token: 'r', expires_at: 1 } }
const open = { url: 'https://two.example', method: 'open' as const }

beforeEach(() => {
  mock.dir = mkdtempSync(join(tmpdir(), 'linux-storage-'))
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  mock.backend.mockReturnValue('gnome_libsecret')
  vi.clearAllMocks()
})
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  rmSync(mock.dir, { recursive: true, force: true })
})

it.each(['basic_text', 'throws'])('keeps secrets in memory only on %s', backend => {
  if (backend === 'throws') mock.backend.mockImplementation(() => { throw new Error('backend') })
  else mock.backend.mockReturnValue(backend)
  const store = createFileStore()
  store.save(host)
  store.savePendingSignOut!(pending)
  const portal = createCloudFileStorage()
  portal.save(cloud)
  expect(portal.load()).toEqual(cloud)
  expect(store.load()).toEqual(host)
  expect(mock.encrypt).not.toHaveBeenCalled()
  expect(readdirSync(mock.dir)).toEqual([])
  store.save(open)
  expect(createFileStore().list!().map(h => h.url)).toEqual([open.url])
  expect(createCloudFileStorage().load()).toBeNull()
  expect(createFileStore().pendingSignOuts!()).toEqual([])
})

it('does not dial a host without its certificate when the keyring is unavailable', async () => {
  createFileStore().save({ ...open, certificate: host.certificate })
  mock.backend.mockReturnValue('basic_text')
  const fetch = vi.fn(async () => new Response(null, { status: 401 }))
  const createSocket = vi.fn(() => { throw new Error('unexpected socket') })
  const connection = new Connection({ store: createFileStore(), fetch, createSocket, onStatus: vi.fn(), onEvent: vi.fn() })
  await connection.restore()
  expect(fetch).not.toHaveBeenCalled()
  expect(createSocket).not.toHaveBeenCalled()
  expect(connection.current().phase).toBe('signed-out')
})

it('never downgrades an open host or loses inaccessible records on unrelated edits', () => {
  const first = createFileStore()
  first.save(host)
  first.save({ ...open, headers: pending.headers })
  first.savePendingSignOut!(pending)
  createCloudFileStorage().save(cloud)
  mock.backend.mockReturnValue('basic_text')
  const weak = createFileStore()
  expect(weak.list!()).toEqual([])
  expect(weak.pendingSignOuts!()).toEqual([])
  expect(createCloudFileStorage().load()).toBeNull()
  expect(mock.decrypt).not.toHaveBeenCalled()
  weak.save({ ...host, url: 'https://other.example' })
  weak.clear()
  weak.savePendingSignOut!({ ...pending, refreshToken: 'other' })
  createCloudFileStorage().save({ ...cloud, portal: 'https://other.example' })
  mock.backend.mockReturnValue('unknown')
  const recovered = createFileStore()
  expect(recovered.get!(host.url)).toMatchObject(host)
  expect(recovered.get!(open.url)?.headers).toEqual(pending.headers)
  expect(recovered.pendingSignOuts!()).toEqual([pending])
  expect(createCloudFileStorage().load()).toEqual(cloud)
})

it.each([host.url, 'http://one.example'])('refuses an edit onto a locked host at %s before dialing', async url => {
  const first = createFileStore()
  first.save(host)
  first.save(open)
  mock.backend.mockReturnValue('basic_text')
  const fetch = vi.fn(async () => new Response(null, { status: 401 }))
  const createSocket = vi.fn(() => { throw new Error('unexpected socket') })
  const connection = new Connection({ store: createFileStore(), fetch, createSocket, onStatus: vi.fn(), onEvent: vi.fn() })
  const result = await connection.editHost(open.url, { url, method: 'open' })
  expect(result).toEqual({ ok: false, error: expect.stringContaining('keyring') })
  expect(result.ok ? '' : result.error).toContain('sign in again at its exact saved address')
  if (url !== host.url) {
    const refused = await connection.signIn({ url, method: 'open' })
    expect(refused).toMatchObject({ ok: false })
    expect(refused.ok ? '' : refused.error).toContain('sign in again at its exact saved address')
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(createSocket).not.toHaveBeenCalled()
})

it('lets an exact-address re-login of a locked host dial, keep the token in memory, and leave the old ciphertext for the keyring’s return', async () => {
  const first = createFileStore()
  first.save(host)
  mock.backend.mockReturnValue('basic_text')
  const store = createFileStore()
  expect(store.list!()).toEqual([])
  expect(store.lockedUrls!()).toEqual([host.url])
  mock.encrypt.mockClear()
  const fetch = vi.fn(async () => new Response(null, { status: 401 }))
  const socketUrls: string[] = []
  const createSocket = vi.fn((url: string) => {
    socketUrls.push(url)
    const socket = Object.assign(new EventTarget(), { readyState: 0, send: () => {}, close: () => {} })
    setTimeout(() => {
      socket.readyState = 1
      socket.dispatchEvent(new Event('open'))
    }, 0)
    return socket as never
  })
  const connection = new Connection({ store, fetch, createSocket, onStatus: vi.fn(), onEvent: vi.fn() })
  expect(await connection.signIn({ url: host.url, method: 'token', token: 'fresh' })).toEqual({ ok: true })
  expect(socketUrls).toEqual(['wss://one.example/api/ws?token=fresh'])
  expect(fetch).not.toHaveBeenCalled()
  expect(mock.encrypt).not.toHaveBeenCalled()
  expect(store.get!(host.url)).toMatchObject({ url: host.url, token: 'fresh' })
  mock.backend.mockReturnValue('unknown')
  const recovered = createFileStore()
  expect(recovered.get!(host.url)).toMatchObject(host)
  expect(recovered.get!(host.url)?.token).toBe('fixture')
})

it('honors sign-out after backend loss without discarding another host', () => {
  const store = createFileStore()
  store.save(host)
  store.save({ ...host, url: open.url })
  createCloudFileStorage().save(cloud)
  mock.backend.mockReturnValue('basic_text')
  store.clear()
  createCloudFileStorage().save({ portal: cloud.portal })
  mock.backend.mockReturnValue('kwallet6')
  const again = createFileStore()
  expect(again.get!(open.url)).toBeNull()
  expect(again.get!(host.url)).toMatchObject(host)
  expect(createCloudFileStorage().load()).toBeNull()
})
