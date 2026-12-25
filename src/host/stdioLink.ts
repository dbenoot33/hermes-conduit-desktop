/**
 * How Studio's engine on a Hermes host reaches the Conduit plugin that started it (CollaborativeIA Studio on iPhone, stage 3):
 * over the engine's stdin and stdout, one JSON object a line, never over the network, so the plugin's routes need no
 * key and nothing listens on a port. The plugin (hermes-conduit-notifier's studio_engine.py) runs each ask in its own
 * process and answers it by id:
 *
 * - `http`: one of the plugin's own routes (`/api/plugins/conduit_push/...`), answered with what it returned;
 * - `rpc`: a call to Hermes' session API (prompt.submit, session.steer...), for a bot's film chat and its pokes;
 * - `get`: a file a route serves (a bot's publish, a phone's upload), written by the plugin to `file`;
 * - `send`: bytes for a route (a bot's fetch, a film's small copy), which the plugin reads from `file`.
 *
 * Files go through `exchange`, a folder only the engine and the plugin use, never through the lines.
 * The plugin may also say `{"t":"stop"}`; the engine stops when its stdin closes too.
 */
import { randomBytes } from 'node:crypto'
import { createReadStream, mkdirSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Readable, type Writable } from 'node:stream'
import type { HermesLink } from '../main/studio/hermes'

/** The wire's version, said in the engine's first line; the plugin refuses one it doesn't speak. */
export const WIRE_VERSION = 1

type Ask =
  | { t: 'http'; method: string; path: string; body?: unknown; timeout: number }
  | { t: 'rpc'; method: string; params: Record<string, unknown> }
  | { t: 'get'; path: string; file: string }
  | { t: 'send'; path: string; file: string; timeout: number }

/** The plugin's answer to an ask: `status` is the route's HTTP status when it refused. */
export interface Reply {
  id: number
  ok: boolean
  value?: unknown
  error?: string
  status?: number
  /** For a `get`: the file's type and size. */
  type?: string
  size?: number
}

export interface StdioLinkOptions {
  input: NodeJS.ReadableStream
  output: Writable
  exchange: string
  /** Whether Hermes' gateway owns its sessions (Hermes 1.0), as the plugin found it. */
  authority?: boolean
  /** The plugin said stop. */
  onStop?: () => void
  /** The plugin's end closed. */
  onClose?: () => void
}

/** Past this a route or a call that never answered is taken as failed, as a dashboard connection's own wait is. */
const RPC_MS = 120_000
const FILE_MS = 600_000

export class StdioLink implements HermesLink {
  private next = 1
  private waiting = new Map<number, { done: (r: Reply) => void; fail: (e: Error) => void }>()
  private open = true

  constructor(private o: StdioLinkOptions) {
    mkdirSync(o.exchange, { recursive: true })
    const lines = createInterface({ input: o.input, crlfDelay: Infinity })
    lines.on('line', line => this.heard(line))
    lines.on('close', () => this.closed())
  }

  /** The engine's first line: which wire it speaks and what it is. */
  hello(info: Record<string, unknown>): void {
    this.write({ t: 'hello', v: WIRE_VERSION, ...info })
  }

  isOpen(): boolean {
    return this.open
  }

  current(): { sessionAuthority?: boolean } {
    return { sessionAuthority: !!this.o.authority }
  }

  async http<T>(method: string, path: string, body?: unknown, timeoutMs = 60_000, signal?: AbortSignal): Promise<T> {
    return (await this.ask({ t: 'http', method, path, ...(body === undefined ? {} : { body }), timeout: timeoutMs }, timeoutMs + 5_000, signal)).value as T
  }

  async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    return (await this.ask({ t: 'rpc', method, params }, RPC_MS)).value as T
  }

  async studioFile(path: string, signal?: AbortSignal): Promise<Response> {
    const file = this.spare()
    let r: Reply
    try {
      r = await this.ask({ t: 'get', path, file }, FILE_MS, signal)
    } catch (e) {
      void rm(file, { force: true })
      throw e
    }
    const stream = createReadStream(file)
    // read once: the file goes when its reader is done with it, whichever way
    stream.on('close', () => void rm(file, { force: true }))
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: { 'content-type': r.type || 'application/octet-stream', ...(typeof r.size === 'number' ? { 'content-length': String(r.size) } : {}) }
    })
  }

  async upload(path: string, bytes: Uint8Array<ArrayBuffer>, timeoutMs = FILE_MS): Promise<unknown> {
    const file = this.spare()
    try {
      await writeFile(file, bytes)
      return (await this.ask({ t: 'send', path, file, timeout: timeoutMs }, timeoutMs + 5_000)).value
    } finally {
      void rm(file, { force: true })
    }
  }

  /** Ends the link: every ask still out fails. */
  close(): void {
    this.closed()
  }

  private spare(): string {
    return join(this.o.exchange, randomBytes(12).toString('hex'))
  }

  private ask(a: Ask, timeoutMs: number, signal?: AbortSignal): Promise<Reply> {
    if (!this.open) return Promise.reject(new Error('CollaborativeIA’s plugin stopped Studio’s engine'))
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    const id = this.next++
    return new Promise<Reply>((ok, no) => {
      const end = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', aborted)
        this.waiting.delete(id)
      }
      const aborted = () => {
        end()
        // the plugin may still be running it; its late answer finds nobody waiting and is dropped
        no(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }
      const timer = setTimeout(() => {
        end()
        no(new Error(`Conduit’s plugin didn’t answer within ${Math.round(timeoutMs / 1000)} s`))
      }, timeoutMs)
      timer.unref?.()
      signal?.addEventListener('abort', aborted, { once: true })
      this.waiting.set(id, {
        done: r => {
          end()
          if (r.ok) ok(r)
          else no(Object.assign(new Error(String(r.error || 'refused').slice(0, 500)), typeof r.status === 'number' ? { code: r.status } : {}))
        },
        fail: e => {
          end()
          no(e)
        }
      })
      this.write({ id, ...a })
    })
  }

  private write(msg: Record<string, unknown>): void {
    if (!this.open) return
    this.o.output.write(JSON.stringify(msg) + '\n')
  }

  private heard(line: string): void {
    let msg: unknown
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (!msg || typeof msg !== 'object') return
    const m = msg as Partial<Reply> & { t?: unknown }
    if (m.t === 'stop') {
      this.o.onStop?.()
      return
    }
    if (typeof m.id === 'number') this.waiting.get(m.id)?.done(m as Reply)
  }

  private closed(): void {
    if (!this.open) return
    this.open = false
    for (const w of [...this.waiting.values()]) w.fail(new Error('CollaborativeIA’s plugin stopped Studio’s engine'))
    this.waiting.clear()
    this.o.onClose?.()
  }
}
