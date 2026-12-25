/**
 * The driver Control from Hermes runs actions with: trycua's cua-driver, the
 * one Hermes' own computer_use uses. It isn't shipped with Conduit (Eric
 * 2026-11-27: not everyone wants it): turning the feature on downloads the
 * pinned release from GitHub into Conduit's data folder, checked against the
 * SHA256 below, and turning it off can delete it. Conduit talks to it over
 * stdio MCP (`cua-driver mcp`), one process while the feature is on, with its
 * telemetry off.
 *
 * On a Mac that process only passes requests on: CuaDriver.app, which holds the
 * Accessibility and Screen Recording permissions, runs the actions as a service
 * behind a socket. Left to itself `mcp` starts the service from
 * /Applications/CuaDriver.app alone, a path the driver has fixed, so Conduit
 * starts its own copy's (desktop issue 2401), on a socket of its own: a
 * CuaDriver the user installed, maybe of another version, is never used or stopped.
 */
import { app, net } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const DRIVER_VERSION = '0.52.0'
const RELEASE = `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${DRIVER_VERSION}/`

interface Artifact {
  file: string
  sha256: string
  /** The executable inside the archive. */
  binary: string
}

/** The same pins Hermes' package manager uses (hermes-agent pm/lock.json). */
export const ARTIFACTS: Record<string, Artifact> = {
  'win32-x64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-windows-x86_64-binary.zip`,
    sha256: '788178cbdcce4de0121f6d04ef6cb5e9d512503371e60a70563aa6f69cdd50af',
    binary: 'cua-driver.exe'
  },
  'win32-arm64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-windows-arm64-binary.zip`,
    sha256: '73e0a7daae34b81a15aa16d3827cb44b975254130906f99dfcd49ea4c518d40c',
    binary: 'cua-driver.exe'
  },
  'darwin-arm64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-darwin-universal.tar.gz`,
    sha256: '19e5e652db83cc0324e7a3898ee875b87b265ad7e1c09fd862ef78869480f61d',
    // The Mac archive holds one top-level folder (desktop issue 725); the Windows zips don't.
    binary: `cua-driver-rs-${DRIVER_VERSION}-darwin-universal/CuaDriver.app/Contents/MacOS/cua-driver`
  },
  'darwin-x64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-darwin-universal.tar.gz`,
    sha256: '19e5e652db83cc0324e7a3898ee875b87b265ad7e1c09fd862ef78869480f61d',
    // The Mac archive holds one top-level folder (desktop issue 725); the Windows zips don't.
    binary: `cua-driver-rs-${DRIVER_VERSION}-darwin-universal/CuaDriver.app/Contents/MacOS/cua-driver`
  },
  // Linux builds drive X11 and XWayland windows with AT-SPI; native Wayland is the
  // driver's own opt-in backend (desktop issue 1394). The archive keeps the binary at
  // its top level, beside the SDK's libraries and helper folders, which unpack with it.
  'linux-x64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-linux-x86_64-binary.tar.gz`,
    sha256: '55c99ec4177170b1a440a5efd41e55bacae1e9fe257c96dcd9e5b81ef9085036',
    binary: 'cua-driver'
  },
  'linux-arm64': {
    file: `cua-driver-rs-${DRIVER_VERSION}-linux-arm64-binary.tar.gz`,
    sha256: '5c7d0a36c0e368fb2847f226ca1435c60bfb79ac3968d9b08a94d82c97da880a',
    binary: 'cua-driver'
  }
}

export const artifactFor = (platform = process.platform, arch = process.arch): Artifact | null => ARTIFACTS[`${platform}-${arch}`] ?? null

const folder = () => join(app.getPath('userData'), 'cua-driver', DRIVER_VERSION)

export function driverPath(): string | null {
  const artifact = artifactFor()
  if (!artifact) return null
  const path = join(folder(), artifact.binary)
  return existsSync(path) ? path : null
}

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

let installing: Promise<string> | null = null
const STALL_MS = 60_000
/** Bumped by Delete, so a download still running when the user deletes never unpacks. */
let deleted = 0

/** Downloads, checks and unpacks the driver; the path to its executable. */
export function installDriver(onProgress?: (fraction: number) => void): Promise<string> {
  const existing = driverPath()
  if (existing) return Promise.resolve(existing)
  installing ??= (async () => {
    const generation = deleted
    const artifact = artifactFor()
    if (!artifact) throw new Error('unsupported')
    // A stalled download gives up after a minute without data, so Try Again works.
    const abort = new AbortController()
    let idle = setTimeout(() => abort.abort(), STALL_MS)
    const chunks: Uint8Array[] = []
    try {
      const response = await net.fetch(RELEASE + artifact.file, { signal: abort.signal })
      if (!response.ok || !response.body) throw new Error(`download ${response.status}`)
      const total = Number(response.headers.get('content-length')) || 0
      let received = 0
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        clearTimeout(idle)
        if (done) break
        idle = setTimeout(() => abort.abort(), STALL_MS)
        chunks.push(value)
        received += value.length
        if (total) onProgress?.(received / total)
      }
    } finally {
      clearTimeout(idle)
    }
    const bytes = Buffer.concat(chunks)
    if (sha256(bytes) !== artifact.sha256) throw new Error('checksum')
    if (generation !== deleted) throw new Error('deleted')
    const target = folder()
    rmSync(target, { recursive: true, force: true })
    mkdirSync(target, { recursive: true })
    const archive = join(target, artifact.file)
    writeFileSync(archive, bytes)
    // tar unpacks both: Windows 10 and later ship bsdtar, which reads zips.
    // Windows' own tar by its path: a PATH with Git first finds GNU tar, which can't read zips (Asuka).
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
    await run(tar, ['-xf', archive, '-C', target])
    rmSync(archive, { force: true })
    const path = driverPath()
    if (!path) throw new Error('unpack')
    // bsdtar keeps the archive's modes, but a tar repacked without the execute bit
    // would leave the Linux driver unrunnable; make sure it runs (issue 1394).
    if (process.platform === 'linux') chmodSync(path, 0o755)
    return path
  })().finally(() => {
    installing = null
  })
  return installing
}

export async function deleteDriver(): Promise<void> {
  deleted++
  stopDriver()
  // The Mac's service is told to stop through its socket, which the folder holds.
  await stopping
  rmSync(join(app.getPath('userData'), 'cua-driver'), { recursive: true, force: true })
  // The socket's files, when they had to be in the temporary folder.
  if (process.platform === 'darwin') for (const end of ['', '.pid', '.lock']) rmSync(serviceSocket() + end, { force: true })
}

/** One tool result, as cua-driver answers over MCP. */
export interface ToolResult {
  isError?: boolean
  content?: { type: string; text?: string; data?: string; mimeType?: string }[]
  structuredContent?: Record<string, unknown>
}

/** A JSON-RPC client over the driver's stdio, newline-delimited. */
export class McpClient {
  private next = 1
  private buffer = ''
  private waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private closed = false
  private exited = false
  /** The end of what the driver wrote to stderr: why it exited, when it says. */
  private errors = ''

  constructor(private readonly child: ChildProcessWithoutNullStreams) {
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => this.read(text))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (text: string) => (this.errors = (this.errors + text).slice(-4000)))
    // stderr's last words, why it exited, can still be on their way at 'exit'; a helper of the driver's
    // that keeps the pipe open mustn't hold up the answer, though.
    child.on('exit', (code, signal) => {
      this.exited = true
      const end = () => this.close(new Error(exitReason(code, signal, this.errors)))
      child.once('close', end)
      setTimeout(end, 300)
    })
    child.on('error', error => this.close(error))
    // A write after the driver died fails here, not as a main-process error; the next action restarts it.
    child.stdin.on('error', error => this.close(error))
  }

  get alive() {
    return !this.closed && !this.exited
  }

  private read(text: string) {
    this.buffer += text
    let index: number
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message: { id?: number; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      const pending = typeof message.id === 'number' ? this.waiting.get(message.id) : undefined
      if (!pending) continue
      this.waiting.delete(message.id!)
      if (message.error) pending.reject(new Error(message.error.message ?? 'driver error'))
      else pending.resolve(message.result)
    }
  }

  private close(error: Error) {
    if (this.closed) return
    this.closed = true
    for (const pending of this.waiting.values()) pending.reject(error)
    this.waiting.clear()
  }

  request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (!this.alive) return Promise.reject(new Error('driver exited'))
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        reject(new Error('driver timeout'))
      }, timeoutMs)
      this.waiting.set(id, {
        resolve: value => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: error => {
          clearTimeout(timer)
          reject(error)
        }
      })
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }

  notify(method: string, params: unknown) {
    if (this.alive) this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
  }

  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolResult> {
    return this.request('tools/call', { name, arguments: args }, timeoutMs) as Promise<ToolResult>
  }

  kill() {
    this.close(new Error('driver stopped'))
    this.child.kill()
  }
}

/** Why the driver exited, in one line for the bot and the user: the last thing it said, without the user's home folder. */
export function exitReason(code: number | null, signal: string | null, stderr: string): string {
  const last = plain(stderr).split('\n').map(line => line.trim()).filter(Boolean).pop() ?? ''
  const how = signal ? `driver exited (${signal})` : code === null ? 'driver exited' : `driver exited (code ${code})`
  return last ? `${how}: ${last.slice(0, 300)}` : how
}

/** Without terminal colours, and with the home folder (it names the user) as ~. */
const plain = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, '').split(homedir()).join('~')

/** How long the Mac's service gets to answer once opened; it listens before it asks for permissions. */
const SERVICE_START_MS = 15_000
/** The longest socket path macOS takes. */
const SOCKET_PATH_MAX = 103

/**
 * The Mac service's socket: in Conduit's data folder, which only the user can open, and named by the
 * version, so a service of another version is never taken for this one. A data folder too deep for a
 * socket path uses the user's own temporary folder.
 */
export function serviceSocket(userData = app.getPath('userData'), temp = tmpdir()): string {
  const path = join(userData, 'cua-driver', `${DRIVER_VERSION}.sock`)
  return Buffer.byteLength(path) <= SOCKET_PATH_MAX ? path : join(temp, `conduit-cua-${sha256(Buffer.from(path)).slice(0, 12)}.sock`)
}

/** Whether a service answers on the socket. */
const answers = (socket: string) =>
  new Promise<boolean>(resolve => {
    const probe = connect(socket)
    const done = (yes: boolean) => {
      probe.destroy()
      resolve(yes)
    }
    probe.setTimeout(1000, () => done(false))
    probe.once('connect', () => done(true))
    probe.once('error', () => done(false))
  })

/** What opens the Mac's service: the CuaDriver.app around `path`, so macOS asks for, and keeps, its permissions as that app's. */
export function serviceOpenArgs(path: string, socket: string): string[] {
  const bundle = path.slice(0, path.lastIndexOf('.app/') + '.app'.length)
  // An opened app gets none of Conduit's environment, so telemetry is turned off here too.
  return ['-n', '-g', '--env', 'CUA_DRIVER_RS_TELEMETRY_ENABLED=0', bundle, '--args', 'serve', '--socket', socket, '--pid-file', `${socket}.pid`]
}

/** Starts Conduit's own CuaDriver.app as the service, unless it's already running, and waits until it answers. */
export async function startService(path: string, socket: string, open: (args: string[]) => Promise<unknown> = args => run('/usr/bin/open', args), waitMs = SERVICE_START_MS): Promise<void> {
  const until = Date.now() + waitMs
  while (!(await answers(socket))) {
    if (Date.now() >= until) throw new Error('CuaDriver.app opened but didn’t start. Look for a macOS message about it on this Mac, then try again.')
    try {
      await open(serviceOpenArgs(path, socket))
    } catch (error) {
      const said = plain(String((error as { stderr?: string }).stderr || (error as Error).message)).trim().split('\n').pop()!
      throw new Error(`macOS couldn’t open Conduit’s copy of CuaDriver.app (${said.slice(0, 300)}). In Conduit’s Settings, turn Control from Hermes off, choose Delete It, and turn it on again to download a new copy.`)
    }
    // Opened again after a while: one opened as the last service was still finishing gives up its turn. Two never run on one socket.
    const again = Math.min(until, Date.now() + waitMs / 3)
    while (Date.now() < again) {
      if (await answers(socket)) return
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

/** The Mac's service on its way out, which the next start and Delete wait for. */
let stopping: Promise<void> = Promise.resolve()

/** Ends the Mac's service, which outlives `mcp`, and Conduit too unless it's told. Only the one on Conduit's own socket. */
function stopService(): void {
  if (process.platform !== 'darwin') return
  const path = driverPath()
  const socket = serviceSocket()
  if (!path || !existsSync(socket)) return
  stopping = new Promise(resolve => {
    // On its own, so it still finishes when Conduit is quitting.
    const child = spawn(path, ['stop', '--socket', socket], { stdio: 'ignore', detached: true, env: { ...process.env, CUA_DRIVER_RS_TELEMETRY_ENABLED: '0' } })
    child.once('close', () => resolve())
    child.once('error', () => resolve())
    child.unref()
  })
}

let client: McpClient | null = null
let starting: Promise<McpClient> | null = null

/** The running driver, started (and the MCP handshake done) on first use. */
export function driver(): Promise<McpClient> {
  if (client?.alive) return Promise.resolve(client)
  starting ??= (async () => {
    await stopping
    const generation = stops
    const path = driverPath()
    if (!path) throw new Error('not installed')
    const socket = process.platform === 'darwin' ? serviceSocket() : null
    if (socket) await startService(path, socket)
    // Turned off or deleted while the service started: it goes again.
    if (generation !== stops) {
      stopService()
      throw new Error('driver stopped')
    }
    const child = spawn(path, ['mcp', ...(socket ? ['--socket', socket] : [])], {
      env: { ...process.env, CUA_DRIVER_RS_TELEMETRY_ENABLED: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    const started = new McpClient(child)
    try {
      await started.request('initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'conduit-desktop', version: app.getVersion() }
      })
      // Stopped mid-handshake, before stopDriver could see this one.
      if (generation !== stops) throw new Error('driver stopped')
    } catch (error) {
      started.kill()
      throw error
    }
    started.notify('notifications/initialized', {})
    client = started
    return started
  })().finally(() => {
    starting = null
  })
  return starting
}

/** Bumped by every stop, so a start still waiting for the Mac's service doesn't outlast one. */
let stops = 0

export function stopDriver(): void {
  stops++
  client?.kill()
  client = null
  stopService()
}
