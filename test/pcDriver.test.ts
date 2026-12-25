import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => 'test', getPath: () => '' }, net: {} }))
import { DRIVER_VERSION, exitReason, McpClient, serviceOpenArgs, serviceSocket, startService } from '../src/main/pcDriver'

// The driver's own `mcp` opens only /Applications/CuaDriver.app (desktop issue 2401), so Conduit opens its copy's service itself.
const APP = '/Users/ana/Library/Application Support/Conduit/cua-driver/x/CuaDriver.app'
const DRIVER = `${APP}/Contents/MacOS/cua-driver`

describe('the Mac driver’s service', () => {
  it('opens Conduit’s own copy on Conduit’s own socket, never /Applications', () => {
    const args = serviceOpenArgs(DRIVER, '/s.sock')
    expect(args).toContain(APP)
    expect(args.slice(args.indexOf('--args'))).toEqual(['--args', 'serve', '--socket', '/s.sock', '--pid-file', '/s.sock.pid'])
    expect(args).toContain('CUA_DRIVER_RS_TELEMETRY_ENABLED=0')
    // The innermost bundle, even with a folder above it named like one.
    expect(serviceOpenArgs(`/Users/ana/my.app/CuaDriver.app/Contents/MacOS/cua-driver`, '/s.sock')).toContain('/Users/ana/my.app/CuaDriver.app')
  })

  it('names its socket by version, within what macOS takes', () => {
    expect(serviceSocket('/Users/ana/Library/Application Support/Conduit', '/tmp')).toBe(`/Users/ana/Library/Application Support/Conduit/cua-driver/${DRIVER_VERSION}.sock`)
    const deep = serviceSocket('/Volumes/' + 'x'.repeat(120), '/tmp')
    expect(deep).toMatch(/^\/tmp\/conduit-cua-[0-9a-f]{12}\.sock$/)
  })
})

describe.skipIf(process.platform === 'win32')('starting the service', () => {
  let dir = ''
  let server: Server | null = null
  beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'cua-'))))
  afterEach(() => {
    server?.close()
    server = null
    rmSync(dir, { recursive: true, force: true })
  })
  const listen = (socket: string) => new Promise<void>(resolve => (server = createServer(c => c.on('error', () => undefined)).listen(socket, resolve)))

  it('opens it once and waits for it to answer; one already running is used', async () => {
    const socket = join(dir, 's.sock')
    const open = vi.fn(async () => void setTimeout(() => void listen(socket), 50))
    await startService(DRIVER, socket, open)
    expect(open).toHaveBeenCalledTimes(1)
    await startService(DRIVER, socket, open)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('opens it again when the first gave way to one still finishing', async () => {
    const socket = join(dir, 's.sock')
    const open = vi.fn(async () => {
      if (open.mock.calls.length === 2) await listen(socket)
    })
    await startService(DRIVER, socket, open, 900)
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('says why, and what to do, when it can’t be opened or never answers', async () => {
    const socket = join(dir, 's.sock')
    const refused = Object.assign(new Error('Command failed'), { stderr: `The file ${homedir()}/CuaDriver.app does not exist.\n` })
    await expect(startService(DRIVER, socket, async () => { throw refused })).rejects.toThrow(/\(The file ~\/CuaDriver\.app does not exist\.\).*Delete It/)
    await expect(startService(DRIVER, socket, async () => undefined, 300)).rejects.toThrow('didn’t start')
  })

  it('answers with the driver’s own last words when it exits', async () => {
    const child = spawn(process.execPath, ['-e', "process.stderr.write('starting\\nError: no app at that path\\n'); process.exitCode = 1"], { stdio: 'pipe' })
    const client = new McpClient(child)
    await expect(client.request('initialize', {})).rejects.toThrow('driver exited (code 1): Error: no app at that path')
    expect(client.alive).toBe(false)
  })
})

describe('exitReason', () => {
  it('keeps one line, without colours or the user’s home folder', () => {
    expect(exitReason(1, null, `a\n\u001b[31mError: ${homedir()}/x is missing\u001b[0m\n\n`)).toBe('driver exited (code 1): Error: ~/x is missing')
    expect(exitReason(null, 'SIGKILL', '')).toBe('driver exited (SIGKILL)')
  })
})
