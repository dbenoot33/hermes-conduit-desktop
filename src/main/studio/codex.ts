/**
 * Codex in CollaborativeIA Studio: Studio starts Codex itself, through its app server
 * (`codex app-server`, documented JSON-RPC over stdio), in the production's
 * folder, with Studio's MCP server in its config. So a change the person sends
 * reaches Codex at once: a steer of the turn it is in, else a turn of its own.
 *
 * - Found on this computer by its command (`codex`, or the npm shim's
 *   codex.js run by Conduit's own Node); its version is checked, and
 *   `initialize` and `thread/start` must answer, or Studio says why and
 *   Codex can still join over plain MCP from its own window (queued notes).
 * - One Codex per production; its thread id is kept in the production's
 *   data folder, so after Conduit restarts the next change resumes the same
 *   thread (`thread/resume`) instead of starting over.
 * - It runs sandboxed to the production's folder (workspace-write) and is
 *   never asked for approvals: anything it would ask about is declined.
 * - The poke only says which notes wait; studio_notes hands them over once,
 *   so a repeated poke never repeats a change.
 */
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import type { Agent } from '../../shared/studio'

/** The oldest Codex whose app server has turn/steer as Studio uses it. */
export const MIN_CODEX = [0, 160, 0] as const

export interface CodexCommand {
  command: string
  /** Arguments that come before Codex's own (the shim's script). */
  prefix: string[]
  env: Record<string, string>
}

export interface CodexFound extends CodexCommand {
  version: string
}

export type CodexAvailability = { ok: true; version: string } | { ok: false; why: string }

export function parseVersion(text: string): number[] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

export function atLeast(v: number[], min: readonly number[]): boolean {
  for (let i = 0; i < 3; i++) if (v[i] !== min[i]) return v[i] > min[i]
  return true
}

function searchDirs(): string[] {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const home = homedir()
  if (process.platform === 'win32') {
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, 'Programs', 'codex'))
  } else dirs.push(join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'))
  return [...new Set(dirs)]
}

/** How to run the Codex found at `path`: a native binary directly, npm's shim by its script under Conduit's own Node. */
export function commandFor(path: string, node = process.execPath): CodexCommand | null {
  let real = path
  try {
    real = realpathSync(path)
  } catch {
    return null
  }
  const viaNode = (script: string): CodexCommand => ({ command: node, prefix: [script], env: { ELECTRON_RUN_AS_NODE: '1' } })
  if (real.endsWith('.js') || real.endsWith('.mjs')) return viaNode(real)
  if (/\.(cmd|ps1|bat)$/i.test(real)) {
    const script = join(dirname(real), 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    return existsSync(script) ? viaNode(script) : null
  }
  return { command: real, prefix: [], env: {} }
}

export function locateCodex(): CodexCommand | null {
  const names = process.platform === 'win32' ? ['codex.exe', 'codex.cmd', 'codex'] : ['codex']
  for (const dir of searchDirs())
    for (const name of names) {
      const path = join(dir, name)
      if (!existsSync(path)) continue
      const c = commandFor(path)
      if (c) return c
    }
  return null
}

export function codexVersion(c: CodexCommand): Promise<string | null> {
  return new Promise(done => {
    execFile(c.command, [...c.prefix, '--version'], { env: { ...process.env, ...c.env }, timeout: 20_000, windowsHide: true }, (err, out) => {
      done(err ? null : String(out).trim())
    })
  })
}

/** Whether Studio can start Codex here, and which. */
export async function findCodex(locate = locateCodex, version = codexVersion): Promise<{ found: CodexFound | null; why: string }> {
  const c = locate()
  if (!c) return { found: null, why: 'Codex isn’t installed on this computer (npm install -g @openai/codex)' }
  const text = await version(c)
  const v = text ? parseVersion(text) : null
  if (!v) return { found: null, why: 'Codex didn’t say its version' }
  if (!atLeast(v, MIN_CODEX)) return { found: null, why: `Codex ${v.join('.')} is too old for Studio; update it to ${MIN_CODEX.join('.')} or later` }
  return { found: { ...c, version: v.join('.') }, why: '' }
}

/** TOML for a `-c key=value` override: JSON's strings and arrays are TOML's too. */
const toml = (v: unknown): string =>
  typeof v === 'object' && v && !Array.isArray(v)
    ? `{${Object.entries(v)
        .map(([k, x]) => `${k}=${toml(x)}`)
        .join(', ')}}`
    : JSON.stringify(v)

export interface McpEntry {
  command: string
  args: string[]
  env: Record<string, string>
}

export function appServerArgs(mcp: McpEntry): string[] {
  const at = 'mcp_servers.conduit_studio'
  // Codex asks before every MCP tool call unless the server says otherwise, and Studio answers no to every
  // ask (approvalPolicy 'never'), so Studio's own tools are approved here; its shell and edits stay sandboxed.
  return [
    'app-server',
    '-c', `${at}.command=${toml(mcp.command)}`,
    '-c', `${at}.args=${toml(mcp.args)}`,
    '-c', `${at}.env=${toml(mcp.env)}`,
    '-c', `${at}.default_tools_approval_mode="approve"`
  ]
}

type Pending = { done: (v: unknown) => void; fail: (e: Error) => void; timer: ReturnType<typeof setTimeout> }

export interface CodexEvents {
  /** A line for the production's activity. */
  log(line: string): void
  /** Something changed that the window shows (busy, gone). */
  changed(): void
  /** Its turn ended and none follows. */
  idle?(): void
  /** It said something in its own words. */
  said?(text: string): void
}

export interface CodexOptions {
  found: CodexFound
  cwd: string
  mcp: McpEntry
  /** The key the Studio bridge reports as the agent's session, so pokes find this Codex. */
  key: string
  threadId?: string
  events: CodexEvents
  /** Starts the process (a fake in tests). */
  spawnFn?: (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams
}

/** One Codex app server with one thread, working on one production. */
export class CodexSession {
  threadId: string | null
  turnId: string | null = null
  private proc: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private next = 1
  private pending = new Map<number, Pending>()
  private buf = ''
  private lastMessage = ''
  /** Text that arrived while the thread was starting: one turn, in order. */
  private queued: string[] = []
  ended = false

  constructor(private o: CodexOptions) {
    this.threadId = o.threadId ?? null
  }

  get key(): string {
    return this.o.key
  }

  get busy(): boolean {
    return !!this.turnId
  }

  get alive(): boolean {
    return !this.ended && !!this.proc && this.proc.exitCode === null
  }

  /** Starts the app server and the thread (or resumes it); safe to call again. */
  open(): Promise<void> {
    if (this.ready && this.alive) return this.ready
    this.ended = false
    this.ready = this.boot().catch(e => {
      this.stop()
      throw e
    })
    return this.ready
  }

  private async boot(): Promise<void> {
    const { found, cwd, mcp } = this.o
    const spawnFn = this.o.spawnFn ?? ((cmd, args, opts) => spawn(cmd, args, { ...opts, windowsHide: true, stdio: 'pipe' }))
    const proc = spawnFn(found.command, [...found.prefix, ...appServerArgs(mcp)], { cwd, env: { ...process.env, ...found.env } })
    this.proc = proc
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (d: string) => this.read(d))
    proc.stderr.on('data', () => {})
    proc.on('exit', () => this.gone('Codex stopped'))
    proc.on('error', e => this.gone(`Codex didn’t start: ${e.message}`))
    await this.request('initialize', { clientInfo: { name: 'conduit_studio', title: 'CollaborativeIA Studio', version: '1' } }, 30_000)
    this.notify('initialized', {})
    const params = { cwd, approvalPolicy: 'never', sandbox: 'workspace-write' }
    let thread: { id?: string } | undefined
    if (this.threadId) {
      try {
        thread = ((await this.request('thread/resume', { threadId: this.threadId, excludeTurns: true, ...params }, 60_000)) as { thread?: { id?: string } })?.thread
      } catch (e) {
        this.o.events.log(`Codex couldn’t pick up its earlier thread (${(e as Error).message}); it starts a new one`)
      }
    }
    if (!thread?.id) thread = ((await this.request('thread/start', params, 60_000)) as { thread?: { id?: string } })?.thread
    if (!thread?.id) throw new Error('Codex started no thread')
    this.threadId = thread.id
  }

  private gone(why: string): void {
    if (this.ended) return
    this.ended = true
    this.turnId = null
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.fail(new Error(why))
    }
    this.pending.clear()
    this.o.events.log(why)
    this.o.events.changed()
  }

  stop(): void {
    const proc = this.proc
    this.proc = null
    this.ready = null
    this.gone('Codex stopped')
    try {
      proc?.kill()
    } catch {
      /* already gone */
    }
  }

  private send(m: Record<string, unknown>): void {
    this.proc?.stdin.write(JSON.stringify(m) + '\n')
  }

  private notify(method: string, params: unknown): void {
    this.send({ method, params })
  }

  private request(method: string, params: unknown, timeoutMs = 30_000): Promise<unknown> {
    if (!this.proc || this.ended) return Promise.reject(new Error('Codex isn’t running'))
    const id = this.next++
    return new Promise((done, fail) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        fail(new Error(`Codex didn’t answer ${method}`))
      }, timeoutMs)
      this.pending.set(id, { done, fail, timer })
      this.send({ id, method, params })
    })
  }

  private read(d: string): void {
    this.buf += d
    let i: number
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim()
      this.buf = this.buf.slice(i + 1)
      if (!line) continue
      let m: { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } }
      try {
        m = JSON.parse(line)
      } catch {
        continue
      }
      if (m.method && m.id !== undefined) this.answerServer(m.id, m.method)
      else if (m.method) this.event(m.method, m.params ?? {})
      else if (typeof m.id === 'number') {
        const p = this.pending.get(m.id)
        if (!p) continue
        this.pending.delete(m.id)
        clearTimeout(p.timer)
        if (m.error) p.fail(new Error(m.error.message ?? 'Codex refused'))
        else p.done(m.result)
      }
    }
  }

  /** Codex asking the client something: it runs unattended, so approvals are declined. */
  private answerServer(id: number | string, method: string): void {
    if (method === 'mcpServer/elicitation/request') this.send({ id, result: { action: 'decline' } })
    else if (method.endsWith('/requestApproval')) this.send({ id, result: { decision: 'decline' } })
    else this.send({ id, error: { code: -32601, message: `CollaborativeIA Studio doesn’t answer ${method}` } })
  }

  private event(method: string, params: Record<string, unknown>): void {
    const turn = params.turn as { id?: string; status?: string; error?: { message?: string } } | undefined
    if (method === 'turn/started' && turn?.id) {
      this.turnId = turn.id
      this.o.events.changed()
    } else if (method === 'turn/completed') {
      if (!turn?.id || turn.id === this.turnId) this.turnId = null
      if (turn?.status === 'failed') this.o.events.log(`Codex’s turn failed: ${turn.error?.message ?? 'no reason given'}`)
      else if (this.lastMessage) this.o.events.log(`Codex: ${this.lastMessage.replace(/\s+/g, ' ').slice(0, 200)}`)
      this.lastMessage = ''
      this.o.events.changed()
      // (a queued turn just started has no turn id until turn/start answers: it isn't idle)
      if (!this.flush() && !this.busy) this.o.events.idle?.()
    } else if (method === 'item/completed') {
      const item = params.item as { type?: string; text?: string } | undefined
      if (item?.type === 'agentMessage' && typeof item.text === 'string') {
        this.lastMessage = item.text
        if (item.text.trim()) this.o.events.said?.(item.text)
      }
    }
  }

  /** Starts what waited as one turn; whether it started one. */
  private flush(): boolean {
    if (this.busy || !this.queued.length) return false
    const text = this.queued.splice(0).join('\n\n')
    void this.startTurn(text).catch(e => this.o.events.log(`Codex didn’t take the changes: ${(e as Error).message}`))
    return true
  }

  private async startTurn(text: string): Promise<void> {
    const r = (await this.request('turn/start', { threadId: this.threadId, input: [{ type: 'text', text }] })) as { turn?: { id?: string } }
    if (r?.turn?.id) this.turnId = r.turn.id
    this.o.events.changed()
  }

  /** A message for Codex: steers the turn it is in, else starts one. */
  async say(text: string): Promise<{ ok: boolean; why?: string }> {
    try {
      await this.open()
    } catch (e) {
      return { ok: false, why: (e as Error).message }
    }
    if (this.turnId) {
      try {
        await this.request('turn/steer', { threadId: this.threadId, input: [{ type: 'text', text }], expectedTurnId: this.turnId })
        return { ok: true }
      } catch {
        // the turn ended meanwhile: the text goes in the next turn
        if (this.turnId) {
          this.queued.push(text)
          return { ok: true }
        }
      }
    }
    try {
      await this.startTurn(text)
      return { ok: true }
    } catch (e) {
      return { ok: false, why: (e as Error).message }
    }
  }
}

/** Where a production keeps its Codex thread, so a restart resumes it. */
const savedFile = (dataDir: string) => join(dataDir, 'codex.json')

export function savedThread(dataDir: string): { key: string; threadId: string } | null {
  try {
    const j = JSON.parse(readFileSync(savedFile(dataDir), 'utf8')) as { key?: unknown; threadId?: unknown }
    return typeof j.key === 'string' && typeof j.threadId === 'string' ? { key: j.key, threadId: j.threadId } : null
  } catch {
    return null
  }
}

export interface CodexProduction {
  id: string
  title: string
  folder: string
  /** The production's own data folder (.conduit-studio). */
  data: string
  log(line: string): void
  changed(): void
  /** A turn of the agent Studio runs (by its key) ended with nothing after it: what it said it was doing is over. */
  turnEnded?(key: string): void
  /** What the agent Studio runs (by its key) said in its own words: the Room shows its conversation. */
  said?(key: string, text: string): void
}

/** The first words a Codex Studio starts gets. */
export function firstPrompt(p: { title: string }, ask: string): string {
  return [
    `You are working with the person in CollaborativeIA Studio on the production “${p.title}”, in this folder. They watch your work on Studio’s Stage and in the assembled Cut, and send you changes pinned to exact frames.`,
    'Call studio_join first: it gives you the brief and the rules. When told changes are waiting, call studio_notes, do them, and close each with studio_ack. The person reads this conversation in Studio’s Room and answers you here: talk to them in plain words, and answer a note’s thread with studio_reply.',
    ask.trim() ? `The person asks: ${ask.trim()}` : 'Then say in one short line that you are ready, and wait for changes.'
  ].join('\n\n')
}

/** Every Codex Studio started, one per production. */
export class CodexHost {
  private sessions = new Map<string, CodexSession>()
  private finding: Promise<{ found: CodexFound | null; why: string }> | null = null

  constructor(
    private deps: {
      mcp: (productionId: string, key: string) => McpEntry
      find?: () => Promise<{ found: CodexFound | null; why: string }>
      spawnFn?: CodexOptions['spawnFn']
    }
  ) {}

  /** Asked once, and again after a failure (it may be installed meanwhile). */
  async availability(): Promise<CodexAvailability> {
    this.finding ??= (this.deps.find ?? (() => findCodex()))()
    const r = await this.finding
    if (!r.found) this.finding = null
    return r.found ? { ok: true, version: r.found.version } : { ok: false, why: r.why }
  }

  private async session(p: CodexProduction, create: boolean): Promise<CodexSession | null> {
    const have = this.sessions.get(p.id)
    if (have) return have
    const saved = savedThread(p.data)
    if (!saved && !create) return null
    const r = await (this.finding ??= (this.deps.find ?? (() => findCodex()))())
    if (!r.found) {
      this.finding = null
      throw new Error(r.why)
    }
    const key = saved?.key ?? `codex-${randomBytes(6).toString('hex')}`
    const s = new CodexSession({
      found: r.found,
      cwd: p.folder,
      mcp: this.deps.mcp(p.id, key),
      key,
      threadId: saved?.threadId,
      events: { log: line => p.log(line), changed: () => p.changed(), idle: () => p.turnEnded?.(key), said: text => p.said?.(key, text) },
      spawnFn: this.deps.spawnFn
    })
    this.sessions.set(p.id, s)
    return s
  }

  /** Starts Codex on a production (or tells the one there), with the person's first ask. */
  async start(p: CodexProduction, ask: string): Promise<{ ok: boolean; why?: string }> {
    let s: CodexSession | null
    try {
      s = await this.session(p, true)
    } catch (e) {
      return { ok: false, why: (e as Error).message }
    }
    const fresh = !s!.threadId
    const r = await s!.say(fresh ? firstPrompt(p, ask) : ask.trim() || 'The person opened Studio again: call studio_notes for anything waiting.')
    if (r.ok && s!.threadId) {
      mkdirSync(p.data, { recursive: true })
      writeFileSync(savedFile(p.data), JSON.stringify({ key: s!.key, threadId: s!.threadId, at: Date.now() }))
      if (fresh) p.log(`Codex started in ${basename(p.folder)}`)
    }
    return r
  }

  private byKey(key: string | undefined): CodexSession | undefined {
    if (!key) return undefined
    for (const s of this.sessions.values()) if (s.key === key) return s
    return undefined
  }

  /** A Codex agent Studio started (its session is the key), reachable at once; any other Codex gets its notes when it checks. */
  capabilities(a: Agent, p: CodexProduction | undefined): { live: boolean; why: string; busy?: boolean } {
    const s = this.byKey(a.sessionId)
    if (s) return s.ended && !s.threadId ? { live: false, why: 'Codex stopped' } : { live: true, why: '', busy: s.busy }
    if (a.sessionId?.startsWith('codex-') && p && savedThread(p.data)?.key === a.sessionId) return { live: true, why: '' }
    return { live: false, why: 'it gets changes when it next checks' }
  }

  async poke(a: Agent, p: CodexProduction | undefined, text: string): Promise<{ ok: boolean; why?: string }> {
    let s = this.byKey(a.sessionId)
    if (!s && p && savedThread(p.data)?.key === a.sessionId) {
      try {
        s = (await this.session(p, false)) ?? undefined
      } catch (e) {
        return { ok: false, why: (e as Error).message }
      }
    }
    if (!s) return { ok: false, why: 'it gets changes when it next checks' }
    return s.say(text)
  }

  stop(productionId?: string): void {
    for (const [id, s] of this.sessions)
      if (!productionId || id === productionId) {
        s.stop()
        this.sessions.delete(id)
      }
  }
}
