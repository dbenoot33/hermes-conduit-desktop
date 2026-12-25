/**
 * Claude Code in CollaborativeIA Studio: Studio starts it itself, headless (`claude -p`, stream-json), in the production's
 * folder with Studio's MCP server as its only one. So a change the person sends reaches it at once: a turn of its
 * own, or the next turn once the one it is in ends (headless Claude Code can't be steered mid-turn).
 *
 * - Found on this computer by its command (the native `claude`, or npm's shim run by Conduit's own Node); it must
 *   say its version, or Studio says why and Claude Code can still join over plain MCP from its own window.
 * - One Claude Code per production; its session id is kept in the production's data folder, so after Conduit
 *   restarts the next change resumes the same conversation (`--resume`).
 * - It runs on the person's own Claude sign-in: an outer session's CLAUDE_CODE_* and ANTHROPIC_* variables (Conduit
 *   started from inside Claude Code) are left out. File edits inside the folder are accepted and Studio's tools are
 *   allowed; anything else that would ask (a shell command) is refused, as nobody is there to answer.
 * - The poke only says which notes wait; studio_notes hands them over once, so a repeated poke never repeats a change.
 */
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, join } from 'node:path'
import { STUDIO_CLAUDE, type Agent } from '../../shared/studio'
import { atLeast, parseVersion, type CodexProduction, type McpEntry } from './codex'

export interface ClaudeCommand {
  command: string
  /** Arguments before Claude Code's own (npm's script). */
  prefix: string[]
  env: Record<string, string>
}
export interface ClaudeFound extends ClaudeCommand {
  version: string
}
export type ClaudeAvailability = { ok: true; version: string } | { ok: false; why: string }

function searchDirs(): string[] {
  const dirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  const home = homedir()
  dirs.push(join(home, '.local', 'bin'), join(home, '.claude', 'local'))
  if (process.platform === 'win32') {
    if (process.env.APPDATA) dirs.push(join(process.env.APPDATA, 'npm'))
  } else dirs.push('/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'))
  return [...new Set(dirs)]
}

/** How to run the Claude Code found at `path`: a native binary directly, npm's shim by its script under Conduit's own Node. */
export function claudeCommandFor(path: string, node = process.execPath): ClaudeCommand | null {
  let real = path
  try {
    real = realpathSync(path)
  } catch {
    return null
  }
  const viaNode = (script: string): ClaudeCommand => ({ command: node, prefix: [script], env: { ELECTRON_RUN_AS_NODE: '1' } })
  if (/\.(c|m)?js$/.test(real)) return viaNode(real)
  if (/\.(cmd|ps1|bat)$/i.test(real)) {
    const script = join(dirname(real), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
    return existsSync(script) ? viaNode(script) : null
  }
  return { command: real, prefix: [], env: {} }
}

export function locateClaude(): ClaudeCommand | null {
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd', 'claude'] : ['claude']
  for (const dir of searchDirs())
    for (const name of names) {
      const path = join(dir, name)
      if (!existsSync(path)) continue
      const c = claudeCommandFor(path)
      if (c) return c
    }
  return null
}

/**
 * The environment Claude Code runs with: the person's own. When Conduit itself was started from inside a Claude Code
 * session (CLAUDECODE is set), that session's variables stay out, all but the ones that pick a cloud backend.
 */
export function claudeEnv(env: NodeJS.ProcessEnv, extra: Record<string, string>): NodeJS.ProcessEnv {
  const outer = !!env.CLAUDECODE
  const out: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(env)) {
    const backend = /^(CLAUDE_CODE_(USE|SKIP)_|ANTHROPIC_(VERTEX|BEDROCK|FOUNDRY)_)/.test(k)
    if (!outer || backend || !/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) out[k] = v
  }
  return { ...out, ...extra }
}

/** The oldest Claude Code with every flag a turn uses (--input-format, --strict-mcp-config). */
export const MIN_CLAUDE = [1, 0, 0] as const

/**
 * A turn running longer than this is stopped and answered: a `claude -p` that prints its failure result and then
 * hangs would otherwise hold the session, and every turn the person sends after it would queue behind it forever.
 */
export const TURN_LIMIT_MS = 20 * 60_000

export function claudeVersion(c: ClaudeCommand): Promise<string | null> {
  return new Promise(done => {
    execFile(c.command, [...c.prefix, '--version'], { env: claudeEnv(process.env, c.env), timeout: 20_000, windowsHide: true }, (err, out) => done(err ? null : String(out).trim()))
  })
}

export async function findClaude(locate = locateClaude, version = claudeVersion): Promise<{ found: ClaudeFound | null; why: string }> {
  const c = locate()
  if (!c) return { found: null, why: 'Claude Code isn’t installed on this computer (claude.ai/code has the installer)' }
  const text = await version(c)
  const v = text ? parseVersion(text) : null
  if (!v) return { found: null, why: 'Claude Code didn’t say its version' }
  if (!atLeast(v, MIN_CLAUDE)) return { found: null, why: `Claude Code ${v.join('.')} is too old for Studio, which needs ${MIN_CLAUDE.join('.')} or newer; update it (claude update)` }
  return { found: { ...c, version: v.join('.') }, why: '' }
}

/** One turn's arguments: the prompt comes on stdin, so no shell quoting touches it. */
export function claudeArgs(mcpFile: string, sessionId: string | null): string[] {
  return [
    '-p',
    '--input-format', 'text',
    '--output-format', 'stream-json',
    '--verbose',
    '--mcp-config', mcpFile,
    '--strict-mcp-config',
    '--permission-mode', 'acceptEdits',
    '--allowedTools', 'mcp__conduit-studio',
    ...(sessionId ? ['--resume', sessionId] : [])
  ]
}

export interface ClaudeOptions {
  found: ClaudeFound
  cwd: string
  /** Where Studio's MCP config for it is written. */
  mcpFile: string
  key: string
  sessionId?: string
  events: { log(line: string): void; changed(): void; session(id: string | null): void; idle?(): void; said?(text: string): void }
  spawnFn?: (command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv }) => ChildProcessWithoutNullStreams
  /** How long one turn may run before it is stopped; TURN_LIMIT_MS unless a caller says otherwise. */
  turnLimitMs?: number
}

/** The text blocks of a stream-json assistant message, joined; '' for one that only calls tools. */
export function assistantText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type: 'text'; text: string } => !!b && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map(b => b.text.trim())
    .filter(Boolean)
    .join('\n\n')
}

/** One Claude Code conversation on one production: a process per turn, turns one after another. */
export class ClaudeSession {
  sessionId: string | null
  private proc: ChildProcessWithoutNullStreams | null = null
  private queued: string[] = []
  ended = false

  constructor(private o: ClaudeOptions) {
    this.sessionId = o.sessionId ?? null
  }

  get key(): string {
    return this.o.key
  }

  get busy(): boolean {
    return !!this.proc
  }

  /** Runs the text as a turn now, or right after the turn running; what waits goes as one turn. */
  say(text: string): Promise<{ ok: boolean; why?: string }> {
    if (this.proc) {
      this.queued.push(text)
      return Promise.resolve({ ok: true })
    }
    return this.turn(text)
  }

  private turn(text: string, fresh = false): Promise<{ ok: boolean; why?: string }> {
    const { found, cwd } = this.o
    const resumed = !!this.sessionId
    const spawnFn = this.o.spawnFn ?? ((cmd, args, opts) => spawn(cmd, args, { ...opts, windowsHide: true, stdio: 'pipe' }))
    return new Promise(done => {
      let settled = false
      const answer = (r: { ok: boolean; why?: string }) => {
        if (!settled) (settled = true), done(r)
      }
      let proc: ChildProcessWithoutNullStreams
      try {
        proc = spawnFn(found.command, [...found.prefix, ...claudeArgs(this.o.mcpFile, this.sessionId)], { cwd, env: claudeEnv(process.env, found.env) })
      } catch (e) {
        return answer({ ok: false, why: `Claude Code didn’t start: ${(e as Error).message}` })
      }
      this.proc = proc
      this.ended = false
      this.o.events.changed()
      let buf = ''
      let err = ''
      let failed = ''
      let heard = false
      // a turn that prints its failure and then hangs never closes: killing it answers the person and frees the
      // session, so what they send next runs instead of queueing behind a process that will never finish
      const limitMs = this.o.turnLimitMs ?? TURN_LIMIT_MS
      let timedOut = false
      const limit = setTimeout(() => {
        timedOut = true
        if (proc.exitCode === null) proc.kill('SIGKILL')
        const ran = limitMs < 60_000 ? `${Math.max(1, Math.round(limitMs / 1000))} s` : `${Math.round(limitMs / 60_000)} min`
        const why = `Claude Code didn’t finish its turn (it ran for ${ran}); Studio stopped it`
        this.o.events.log(why)
        answer({ ok: false, why })
      }, limitMs)
      proc.stdout.setEncoding('utf8')
      proc.stdout.on('data', (d: string) => {
        buf += d
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim()
          buf = buf.slice(i + 1)
          if (!line) continue
          let m: { type?: string; subtype?: string; session_id?: unknown; is_error?: boolean; result?: unknown; message?: { content?: unknown } }
          try {
            m = JSON.parse(line)
          } catch {
            continue
          }
          if (typeof m.session_id === 'string' && m.session_id !== this.sessionId) {
            this.sessionId = m.session_id
            this.o.events.session(m.session_id)
          }
          if (m.type === 'result' && m.is_error) failed = typeof m.result === 'string' ? m.result.slice(0, 300) : m.subtype ?? 'error'
          // it's on it once the model answers; a turn that fails before that (signed out, no credits) says why
          // what it says in its own words shows in the Room's conversation (its tool calls don't)
          if (m.type === 'assistant') {
            const words = assistantText(m.message?.content)
            if (words) this.o.events.said?.(words)
          }
          if (m.type === 'assistant') (heard = true), answer({ ok: true })
          // (a resumed turn that fails waits for its exit, which may start a new conversation instead)
          else if (m.type === 'result' && !(failed && resumed && !fresh)) answer(failed ? { ok: false, why: failed } : { ok: true })
        }
      })
      proc.stderr.setEncoding('utf8')
      proc.stderr.on('data', (d: string) => (err = (err + d).slice(-600)))
      let errored = false
      proc.on('error', e => {
        errored = true
        clearTimeout(limit)
        this.proc = null
        this.o.events.log(`Claude Code didn’t start: ${e.message}`)
        answer({ ok: false, why: e.message })
        this.o.events.changed()
        this.o.events.idle?.()
      })
      // on close, not exit: by then stdout and stderr are drained, so the turn's last lines (why it failed) are in
      proc.on('close', code => {
        clearTimeout(limit)
        if (errored) return
        this.proc = null
        // only when the saved conversation itself is gone (history cleared, another computer): a turn that failed for
        // another reason (signed out, no credits) keeps it, to pick up again once that's fixed. A turn Studio stopped
        // itself is answered already, and starting a new conversation for it would lose what it was doing
        const gone = /no conversation found/i.test(`${failed}\n${err}`)
        if (!timedOut && (code !== 0 || failed) && resumed && gone && !heard && !fresh && !this.ended) {
          this.o.events.log(`Claude Code couldn’t pick up its conversation (${failed || `it stopped (${code})`}); starting a new one`)
          this.sessionId = null
          this.o.events.session(null)
          void this.turn(text, true).then(answer)
          return
        }
        if (!timedOut && (code !== 0 || failed)) {
          const why = failed || err.trim().split('\n').at(-1) || `it stopped (${code})`
          this.o.events.log(`Claude Code: ${why}`)
          answer({ ok: false, why })
        } else if (!timedOut) answer({ ok: true })
        this.o.events.changed()
        // what came in meanwhile goes as one turn
        if (!this.ended && this.queued.length) void this.turn(this.queued.splice(0).join('\n\n'))
        else this.o.events.idle?.()
      })
      // a child that dies before reading its prompt reports through exit; the pipe's own error mustn't throw
      proc.stdin.on('error', () => {})
      proc.stdin.end(text)
    })
  }

  stop(): void {
    this.ended = true
    this.queued = []
    const proc = this.proc
    this.proc = null
    if (proc && proc.exitCode === null) proc.kill()
  }
}

const savedFile = (dataDir: string) => join(dataDir, 'claude.json')

export function savedClaude(dataDir: string): { key: string; sessionId: string | null } | null {
  try {
    const j = JSON.parse(readFileSync(savedFile(dataDir), 'utf8')) as { key?: unknown; sessionId?: unknown }
    return typeof j.key === 'string' ? { key: j.key, sessionId: typeof j.sessionId === 'string' ? j.sessionId : null } : null
  } catch {
    return null
  }
}

function save(dataDir: string, key: string, sessionId: string | null): void {
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(savedFile(dataDir), JSON.stringify({ key, sessionId, at: Date.now() }))
}

/** The first words a Claude Code Studio starts gets. */
export function claudeFirstPrompt(p: { title: string }, ask: string): string {
  return [
    `You are working with the person in CollaborativeIA Studio on the production “${p.title}”, in this folder. They watch your work on Studio’s Stage and in the assembled Cut, and send you changes pinned to exact frames.`,
    'Call studio_join first: it gives you the brief and the rules. When told changes are waiting, call studio_notes, do them, and close each with studio_ack. The person reads this conversation in Studio’s Room and answers you here: talk to them in plain words. Answer a note’s thread with studio_reply, and suggest their calls with studio_suggest.',
    ask.trim() ? `The person asks: ${ask.trim()}` : 'Then say in one short line that you are ready, and stop until changes come.'
  ].join('\n\n')
}

/** Every Claude Code Studio started, one per production. */
export class ClaudeHost {
  private sessions = new Map<string, ClaudeSession>()
  /** bumped by stop(): a session being made while Claude Code was found isn't made once its production stopped. */
  private stops = 0
  private stopsOf = new Map<string, number>()
  private finding: Promise<{ found: ClaudeFound | null; why: string }> | null = null

  constructor(
    private deps: {
      mcp: (productionId: string, key: string) => McpEntry
      find?: () => Promise<{ found: ClaudeFound | null; why: string }>
      spawnFn?: ClaudeOptions['spawnFn']
      /** How long one turn may run before Studio stops it; TURN_LIMIT_MS unless a caller says otherwise. */
      turnLimitMs?: number
    }
  ) {}

  async availability(): Promise<ClaudeAvailability> {
    this.finding ??= (this.deps.find ?? (() => findClaude()))()
    const r = await this.finding
    if (!r.found) this.finding = null
    return r.found ? { ok: true, version: r.found.version } : { ok: false, why: r.why }
  }

  private async session(p: CodexProduction, create: boolean): Promise<ClaudeSession | null> {
    const have = this.sessions.get(p.id)
    if (have) return have
    const saved = savedClaude(p.data)
    if (!saved && !create) return null
    const stopped = () => this.stops + (this.stopsOf.get(p.id) ?? 0)
    const before = stopped()
    const r = await (this.finding ??= (this.deps.find ?? (() => findClaude()))())
    if (!r.found) {
      this.finding = null
      throw new Error(r.why)
    }
    // a Start and a poke that came in together while Claude Code was being found share one session
    const meanwhile = this.sessions.get(p.id)
    if (meanwhile) return meanwhile
    if (stopped() !== before) throw new Error('Studio stopped Claude Code for this production')
    const key = saved?.key ?? `${STUDIO_CLAUDE}${randomBytes(6).toString('hex')}`
    // Studio's server, the only one it gets; written beside the production's data, never in a shared config
    const mcpFile = join(p.data, 'claude-mcp.json')
    mkdirSync(p.data, { recursive: true })
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { 'conduit-studio': this.deps.mcp(p.id, key) } }, null, 2))
    const s = new ClaudeSession({
      found: r.found,
      cwd: p.folder,
      mcpFile,
      key,
      sessionId: saved?.sessionId ?? undefined,
      events: { log: line => p.log(line), changed: () => p.changed(), session: id => save(p.data, key, id), idle: () => p.turnEnded?.(key), said: text => p.said?.(key, text) },
      spawnFn: this.deps.spawnFn,
      turnLimitMs: this.deps.turnLimitMs
    })
    this.sessions.set(p.id, s)
    return s
  }

  async start(p: CodexProduction, ask: string): Promise<{ ok: boolean; why?: string }> {
    let s: ClaudeSession | null
    try {
      s = await this.session(p, true)
    } catch (e) {
      return { ok: false, why: (e as Error).message }
    }
    const fresh = !s!.sessionId
    if (fresh) save(p.data, s!.key, null)
    const r = await s!.say(fresh ? claudeFirstPrompt(p, ask) : ask.trim() || 'The person opened Studio again: call studio_notes for anything waiting.')
    if (r.ok && fresh) p.log(`Claude Code started in ${basename(p.folder)}`)
    return r
  }

  private byKey(key: string | undefined): ClaudeSession | undefined {
    if (!key) return undefined
    for (const s of this.sessions.values()) if (s.key === key) return s
    return undefined
  }

  capabilities(a: Agent, p: CodexProduction | undefined): { live: boolean; why: string; busy?: boolean } {
    const s = this.byKey(a.sessionId)
    if (s) return { live: true, why: '', busy: s.busy }
    if (p && savedClaude(p.data)?.key === a.sessionId) return { live: true, why: '' }
    return { live: false, why: 'it gets changes when it next checks' }
  }

  async poke(a: Agent, p: CodexProduction | undefined, text: string): Promise<{ ok: boolean; why?: string }> {
    let s = this.byKey(a.sessionId)
    if (!s && p && savedClaude(p.data)?.key === a.sessionId) {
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
    if (productionId) this.stopsOf.set(productionId, (this.stopsOf.get(productionId) ?? 0) + 1)
    else this.stops++
    for (const [id, s] of this.sessions)
      if (!productionId || id === productionId) {
        s.stop()
        this.sessions.delete(id)
      }
  }
}
