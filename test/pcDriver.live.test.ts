/**
 * The pinned Mac driver, downloaded and started as Control from Hermes does, on a Mac with no
 * /Applications/CuaDriver.app (desktop issue 2401). CI's Mac job runs it with MAC_DRIVER_E2E=1;
 * it's skipped elsewhere. The driver answers with the apps, or, on a Mac that hasn't allowed it
 * yet, with what to turn on: either way it started. Nothing is clicked or typed.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'

const data = vi.hoisted(() => ({ dir: '' }))
vi.mock('electron', () => ({ app: { getVersion: () => 'e2e', getPath: () => data.dir }, net: { fetch: (url: string, init?: RequestInit) => fetch(url, init) } }))
import { deleteDriver, driver, driverPath, installDriver, serviceSocket, stopDriver } from '../src/main/pcDriver'
import { Executor, NEEDS_PERMISSION } from '../src/main/pcExecutor'

describe.skipIf(process.platform !== 'darwin' || process.env.MAC_DRIVER_E2E !== '1')('the Mac driver, for real', () => {
  afterAll(() => stopDriver())

  it('starts from Conduit’s own copy, answers, starts again after a stop, and goes when deleted', async () => {
    expect(existsSync('/Applications/CuaDriver.app')).toBe(false)
    data.dir = mkdtempSync(join(tmpdir(), 'conduit-'))
    const path = await installDriver()

    for (let round = 0; round < 2; round++) {
      const result = await new Executor(await driver(), 'darwin').run('e2e', { action: 'list_apps', args: {} })
      console.log(`[mac-driver] ${JSON.stringify(result).slice(0, 300)}`)
      if (!result.ok) expect(result.code).toBe(NEEDS_PERMISSION)
      const running = execFileSync('ps', ['-axww', '-o', 'command=']).toString()
      expect(running).toContain(`${path} serve --socket ${serviceSocket()}`)
      stopDriver()
    }
    await driver()
    await deleteDriver()
    expect(driverPath()).toBeNull()
    expect(execFileSync('ps', ['-axww', '-o', 'command=']).toString()).not.toContain(serviceSocket())
  }, 120_000)
})
