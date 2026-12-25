import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Where the app's data is, every partition whose storage was emptied, and one that refuses it. */
const mock = vi.hoisted(() => ({ dir: '', cleared: [] as string[], failing: '' }))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => mock.dir, getName: () => 'Conduit' },
  clipboard: {},
  session: {
    fromPartition: (partition: string) => ({
      clearStorageData: async () => {
        if (partition === mock.failing) throw new Error('The partition is busy.')
        mock.cleared.push(partition)
      },
      setPermissionRequestHandler: () => undefined,
      on: () => undefined,
      setPermissionCheckHandler: () => undefined,
      protocol: { handle: () => undefined },
      webRequest: { onBeforeRequest: () => undefined, onCompleted: () => undefined, onErrorOccurred: () => undefined, onBeforeSendHeaders: () => undefined },
      setUserAgent: () => undefined,
      getUserAgent: () => 'Mozilla/5.0 Conduit',
      cookies: { set: async () => undefined }
    })
  },
  shell: {}
}))

import { SharedBrowser, browserPartition } from '../src/main/sharedBrowser'
import { browserKey } from '../src/shared/sharedBrowser'

const HOST = 'https://hermes.example.com'
const OTHER = 'https://other.example.com'
const work = browserKey(HOST, 'work')
const home = browserKey(HOST, 'home')
const other = browserKey(OTHER, 'work')

/** A browser as the main process makes it, with nothing kept from a run before. */
const browser = () => new SharedBrowser({ onState: vi.fn(), onHere: vi.fn(), onStill: vi.fn() })
const keysFile = () => join(mock.dir, 'shared-browser-keys.json')
const keptFile = () => join(mock.dir, 'shared-browser.json')
const readKeys = (): string[] => JSON.parse(readFileSync(keysFile(), 'utf8')) as string[]

beforeEach(() => {
  mock.dir = mkdtempSync(join(tmpdir(), 'conduit-1202-'))
  mock.cleared.length = 0
  mock.failing = ''
})

afterEach(() => {
  rmSync(mock.dir, { recursive: true, force: true })
})

describe('a dashboard removed from this computer (desktop#1202)', () => {
  it("clears every bot's browser of that dashboard, and no other's", async () => {
    const shared = browser()
    shared.session(work)
    shared.session(home)
    shared.session(other)
    const cleared = await shared.forgetHost(HOST)
    expect(cleared.sort()).toEqual([work, home].sort())
    expect(mock.cleared.sort()).toEqual([browserPartition(work), browserPartition(home)].sort())
    // The other dashboard's browser keeps its sign-ins.
    expect(mock.cleared).not.toContain(browserPartition(other))
  })

  it('reaches a partition made in an earlier run, from the keys it wrote down', async () => {
    // A run that browsed in one bot's browser, then quit: only the list on disk is left.
    const before = browser()
    before.session(work)
    expect(readKeys()).toEqual([work])

    const later = browser()
    const cleared = await later.forgetHost(HOST)
    expect(cleared).toEqual([work])
    expect(mock.cleared).toEqual([browserPartition(work)])
    // Nothing of that dashboard is left to clear a second time.
    expect(readKeys()).toEqual([])
    expect(await later.forgetHost(HOST)).toEqual([])
  })

  it("reaches a partition made before the list existed, from the tabs kept for it", async () => {
    writeFileSync(keptFile(), JSON.stringify({ [home]: { tabs: [{ url: 'https://example.com/', title: 'Example' }], active: 0 } }))
    const shared = browser()
    const cleared = await shared.forgetHost(HOST)
    expect(cleared).toEqual([home])
    expect(mock.cleared).toEqual([browserPartition(home)])
    // Its kept tabs go with its sign-ins.
    shared.save()
    expect(JSON.parse(readFileSync(keptFile(), 'utf8'))).toEqual({})
  })

  it('tries again on a later removal when a partition refuses to clear, and clears the rest', async () => {
    const shared = browser()
    shared.session(work)
    shared.session(home)
    mock.failing = browserPartition(work)
    const cleared = await shared.forgetHost(HOST)
    expect(cleared).toEqual([home])
    expect(readKeys()).toEqual([work])
    // The one that stayed can be cleared once the partition is free.
    mock.failing = ''
    expect(await shared.forgetHost(HOST)).toEqual([work])
    expect(readKeys()).toEqual([])
    expect(mock.cleared.sort()).toEqual([browserPartition(home), browserPartition(work)].sort())
  })

  it('keeps a kept-only key whose clear fails, so a later removal tries it again', async () => {
    writeFileSync(keptFile(), JSON.stringify({ [home]: { tabs: [{ url: 'https://example.com/', title: 'Example' }], active: 0 } }))
    const shared = browser()
    mock.failing = browserPartition(home)
    expect(await shared.forgetHost(HOST)).toEqual([])
    // The failure is written down: `clear` has already dropped its kept tabs, so nothing else names it.
    expect(readKeys()).toEqual([home])
    mock.failing = ''
    expect(await shared.forgetHost(HOST)).toEqual([home])
    expect(mock.cleared).toEqual([browserPartition(home)])
    expect(readKeys()).toEqual([])
  })

  it('keeps the other dashboard’s keys, and clears nothing for a dashboard that never had a browser', async () => {
    const shared = browser()
    shared.session(work)
    shared.session(other)
    await shared.forgetHost(HOST)
    expect(readKeys()).toEqual([other])

    const again = browser()
    expect(await again.forgetHost('https://never.example.com')).toEqual([])
    expect(mock.cleared).toEqual([browserPartition(work)])
    expect(readKeys()).toEqual([other])
  })
})
