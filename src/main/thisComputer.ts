/**
 * Run on this computer: a bot whose Hermes runs on another machine runs
 * commands and reads, writes and searches files on the computer Conduit for
 * desktop is open on, over the connection this app already holds, with no
 * SSH back to it. Hermes 1.0 built the other half ("Execution on this
 * computer"): this app declares the computer on its gateway socket
 * (`client.capabilities {device}`), Hermes gives that chat's `terminal`,
 * `read_file`, `write_file`, `patch` and `search_files` a `device="user"`
 * choice, and every such call comes back as `device.authorize`, then
 * `device.exec` (one bash script each), `device.cancel` and `device.release`,
 * to this socket alone.
 *
 * This process is the authority (Eric 2026-12-13, picked "Off by default, ask
 * once per chat"): off until turned on, only the bots ticked here (per
 * dashboard, as Control from Hermes keeps them), and each chat asks first
 * (Allow Once, Allow in This Chat, Don't Allow). A command runs only under a
 * grant this process minted for that chat and bot; unticking a bot takes its
 * grants back and ends what it runs, turning it off or Settings' Stop every
 * bot's, and the screen bar's Stop the bots that used the screen. Hermes' own
 * command approvals still judge each command before it's sent.
 */
import { BrowserWindow, nativeTheme, screen } from 'electron'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import os from 'node:os'
import { t } from '../shared/i18n'
import type { ThisComputerSettings, ThisComputerState } from '../shared/ipc'
import { pcAllowKey, pcAllowed, SCREEN_RECENT_MS } from '../shared/pcControl'
import {
  DEVICE_CANNOT_RUN,
  DEVICE_NOT_THIS,
  DEVICE_REFUSED,
  type DeviceAuthorizeRequestParams,
  type DeviceAuthorizeResult,
  type DeviceCancelRequestParams,
  type DeviceExecRequestParams,
  type DeviceReleaseRequestParams,
  type UserDeviceAnswer,
  type UserDeviceDeclaration
} from '../vendor/hermes-shared/user-device'
import { isThisComputer } from './localFolders'
import { chooseThisComputer, thisComputerSettings } from './settings'
import { detectDeviceFacts, deviceExecEnv, realDescriptorHost, type DescriptorHost, type DeviceExecSpec, type DeviceFacts, type RunningDeviceExec } from './thisComputerExec'

/** How long a grant lives: one chat's working day, as Hermes Desktop's. */
export const GRANT_TTL_S = 12 * 60 * 60
const DEFAULT_TIMEOUT_S = 180
const MAX_TIMEOUT_S = 24 * 60 * 60
/** No answer in this long is a no; Hermes itself gives up on an ask after ten minutes. */
const ASK_TIMEOUT_MS = 9 * 60 * 1000
/** What the phone's copy carries of the command or file: the plugin shows the start of it. */
const PHONE_DETAIL_MAX = 4_000

export type AskAnswer = 'once' | 'chat' | 'deny'

/** What one ask shows: the bot, its Hermes and the action, in full. */
export interface DeviceAsk {
  bot: string
  hermes: string
  summary: string
  detail: string
}

interface Grant {
  agent: string
  sessionId: string
  scope: 'once' | 'session'
  expiresAt: number
}

/** The socket a `cua-driver … --socket <path>` command names (Hermes' computer_use on this computer), if any. */
export function driverSocket(command: string): string | null {
  if (!/\bcua-driver\b/.test(command)) return null
  const found = /--socket\s+(?:'([^']+)'|"([^"]+)"|([^\s;&|'"]+))/.exec(command)
  return found ? (found[1] ?? found[2] ?? found[3] ?? null) : null
}

const shellQuote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`

/** The name a dashboard's bot goes by (its profile's display name), for the ask and the bar. */
export type BotName = (profile: string) => string

interface Running {
  agent: string
  /** The dashboard whose socket it came over: when that socket closes, it ends (desktop issue 1815). */
  host: string
  sessionId: string
  exec: RunningDeviceExec
  /** A `cua-driver` command: its bot is on the screen while it runs. */
  screen: boolean
  /**
   * Ended by the user (Stop, turned off, the bot unticked), not by the command or Hermes. Its socket
   * closing cancels it too but leaves this false: the bar lingers as after any end, and the grant stays.
   */
  stopped: boolean
}

type ExecResult = { output: string; exit_code: number; truncated: boolean }

/** Results kept for a re-delivered exec (Hermes replays unanswered requests after a reconnect). */
const FINISHED_KEEP = 8
const FINISHED_TTL_MS = 15 * 60_000

export interface AuthorityDeps {
  /**
   * A command that drives the screen (Hermes' computer_use runs `cua-driver`) started: Control from
   * Hermes' bar shows who until `screenEnded` (then it lingers as after any action).
   */
  screen?: (bot: string, host: string) => void
  screenEnded?: (stopped: boolean) => void
  deviceId: () => string
  settings: () => ThisComputerSettings
  shell: () => string | null
  execHost: () => Pick<DeviceExecSpec, 'env' | 'isWindows' | 'spawnCwd'>
  run: (spec: DeviceExecSpec) => RunningDeviceExec
  ask: (ask: DeviceAsk, signal: AbortSignal) => Promise<AskAnswer>
  /** The same ask on the phone, through the asking bot's plugin: the first answer counts (Eric 2026-12-24). */
  phone?: PhoneAsks
  /** Waits between reads of the phone's copy (tests make it instant). */
  wait?: (ms: number) => Promise<void>
  changed: () => void
  now?: () => number
}

/** How the phone's copy of an ask stands: its answer, still waiting, taken back or run out, or no copy at all. */
export type PhoneStatus = AskAnswer | 'waiting' | 'closed' | 'gone'

/** What the phone's copy shows: the bot, the chat and the action, as the window here does. */
export interface PhoneAskBody {
  /** The copy's own, as the plugin knows it too: Hermes numbers its requests from one again after a restart. */
  request: string
  bot: string
  session: string
  call: string
  summary: string
  detail: string
}

/**
 * The phone's copy of this computer's ask, kept by the asking bot's plugin (notifier `run-asks`: `POST /pc/asks`,
 * `GET`/`POST`/`DELETE /pc/ask`), so the user answers wherever they are: the phone and this app are one user
 * (Eric 2026-12-24). Every call may throw: a dashboard that's down, or a plugin without the routes.
 */
export interface PhoneAsks {
  /**
   * Its id, or '' when no phone answers these there (an older plugin or phone, none connected lately). Throws when
   * the plugin may have kept it all the same: the copy then goes by its `request` (issue 2522).
   */
  keep: (host: string, profile: string, ask: PhoneAskBody) => Promise<string>
  read: (host: string, profile: string, id: string) => Promise<PhoneStatus>
  /** This computer's answer: the one that stands comes back (the phone may have answered first). */
  settle: (host: string, profile: string, id: string, answer: AskAnswer) => Promise<PhoneStatus>
  /** Hermes withdrew the ask, or its window went: the phone's copy goes too. */
  withdraw: (host: string, profile: string, id: string) => Promise<void>
}

const PHONE_POLL_MS = 1_000
const PHONE_POLL_MAX_MS = 8_000
/** How long to wait before the next read of the phone's copy: doubled for each failure in a row. */
export const phonePollDelay = (failures: number) => Math.min(PHONE_POLL_MAX_MS, PHONE_POLL_MS * 2 ** Math.max(0, failures))
const PC_BASE = '/api/plugins/conduit_push/pc'
const phonePath = (path: string, profile: string, query: Record<string, string> = {}) => {
  const params = new URLSearchParams(query)
  if (profile && profile !== 'default') params.set('profile', profile)
  const text = params.toString()
  return `${PC_BASE}${path}${text ? `?${text}` : ''}`
}
const statusOf = (body: unknown): PhoneStatus => {
  const { status, scope } = (body ?? {}) as { status?: unknown; scope?: unknown }
  if (status === 'allowed') return scope === 'once' ? 'once' : 'chat'
  if (status === 'denied') return 'deny'
  return status === 'waiting' || status === 'closed' ? status : 'gone'
}

/**
 * The phone's copy through a dashboard's plugin, as this computer (Control from Hermes' id and name, so the
 * computer's own dialog keeps it and another computer shows it). A plugin without the routes, or one that
 * forgot the copy, answers 404: read as no copy.
 */
export function pluginPhoneAsks(
  http: (host: string, method: string, path: string, body?: unknown) => Promise<unknown>,
  computer: () => { id: string; name: string }
): PhoneAsks {
  return {
    keep: async (host, profile, ask) => {
      const me = computer()
      try {
        const kept = (await http(host, 'POST', phonePath('/asks', profile), { computer: me.id, name: me.name, ...ask })) as { id?: unknown }
        return str(kept?.id)
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        // Refused, so nothing was kept; anything else can come after it was.
        if (typeof code === 'number' && code >= 400 && code < 500 && code !== 408) return ''
        throw error
      }
    },
    read: async (host, profile, id) => {
      try {
        return statusOf(await http(host, 'GET', phonePath('/ask', profile, { computer: computer().id, id })))
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === 404) return 'gone'
        throw error
      }
    },
    settle: async (host, profile, id, answer) =>
      statusOf(
        await http(host, 'POST', phonePath('/ask', profile), {
          computer: computer().id,
          id,
          answer: answer === 'deny' ? 'denied' : 'allowed',
          ...(answer === 'once' ? { scope: 'once' } : {})
        })
      ),
    withdraw: async (host, profile, id) => {
      try {
        await http(host, 'DELETE', phonePath('/ask', profile, { computer: computer().id, id }))
      } catch (error) {
        // The plugin forgot the copy, or has no such route: there is none left to take back.
        if ((error as { code?: unknown } | null)?.code !== 404) throw error
      }
    }
  }
}

const never = <T>() => new Promise<T>(() => undefined)
const answered = (status: PhoneStatus): status is AskAnswer => status === 'once' || status === 'chat' || status === 'deny'

/**
 * The ask here and on the phone at once (as Control from Hermes' askEverywhere): the window here, and the phone's
 * copy once the plugin kept one. The phone's answer closes the window; the window's goes to the plugin, which says
 * whether the phone got there first. A copy that ran out or was taken back leaves the window to decide. Hermes
 * withdrawing the ask (`signal`) takes the copy back too.
 *
 * Taking the copy back can land in the outage that also refused the answer (a dashboard restart closes the
 * socket and its HTTP routes): it is tried with the poll's backoff until the copy would have run out
 * (`ASK_TIMEOUT_MS` after the plugin kept it), so a longer outage doesn't leave the old ask on the phone
 * beside the new one Hermes asks once the dashboard is back (issue 2522).
 *
 * A copy whose id never came (the plugin kept it and its reply was lost) goes by the `request` it was sent with,
 * which the plugin takes in the id's place. A plugin that didn't keep it, or an older one, says it's gone.
 */
export async function askHereAndOnPhone(
  local: (signal: AbortSignal) => Promise<AskAnswer>,
  phone: PhoneAsks | undefined,
  where: { host: string; profile: string; body: PhoneAskBody },
  signal: AbortSignal,
  wait: (ms: number) => Promise<void> = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now: () => number = Date.now
): Promise<AskAnswer> {
  const here = new AbortController()
  const abort = () => here.abort()
  signal.addEventListener('abort', abort, { once: true })
  if (signal.aborted) here.abort()
  const mine = local(here.signal).catch((): AskAnswer => 'deny')
  if (!phone) return mine.finally(() => signal.removeEventListener('abort', abort))
  const { host, profile, body } = where
  let kept = ''
  /** When the plugin kept the copy: it runs out `ASK_TIMEOUT_MS` later, and the take-back retries end there. */
  let keptAt = 0
  let settled = false
  const takeCopyBack = (id: string | undefined) => {
    if (!id) return
    const deadline = (keptAt || now()) + ASK_TIMEOUT_MS
    const attempt = (failures: number): void => {
      void phone.withdraw(host, profile, id).catch(() => {
        const delay = phonePollDelay(failures)
        // No point retrying for a copy that will have run out before the next attempt.
        if (now() + delay >= deadline) return
        void wait(delay).then(() => attempt(failures + 1))
      })
    }
    attempt(0)
  }
  const keeping = phone
    .keep(host, profile, body)
    .catch(() => body.request)
    .then(id => {
      kept = id
      keptAt = now()
      return id
    })
  const fromPhone = (async (): Promise<AskAnswer> => {
    const id = await keeping
    if (!id) return never()
    let failures = 0
    while (!settled) {
      await wait(phonePollDelay(failures))
      if (settled) break
      let now: PhoneStatus
      try {
        now = await phone.read(host, profile, id)
        if (settled) break
        failures = 0
      } catch {
        // A dashboard that's down for a moment: read again, less often while it stays down.
        failures++
        continue
      }
      if (answered(now)) return now
      // Taken back, run out or forgotten: the window alone decides.
      if (now !== 'waiting') return never()
    }
    return never()
  })()
  try {
    const first = await Promise.race([mine.then(answer => ({ phone: false, answer })), fromPhone.then(answer => ({ phone: true, answer }))])
    settled = true
    if (first.phone) {
      here.abort()
      return first.answer
    }
    if (signal.aborted) {
      // Hermes withdrew it (answered elsewhere, timed out, the turn stopped): the phone's copy goes with it.
      void keeping.then(id => takeCopyBack(id))
      return first.answer
    }
    // Answered here, maybe before the copy was kept: it's settled once it is, and the phone's answer stands if it
    // came first.
    const id = kept || (await keeping)
    if (!id) return first.answer
    const stands = await phone.settle(host, profile, id, first.answer).catch((): PhoneStatus => {
      // The plugin never took this answer: take the copy back, so the phone doesn't keep offering the settled ask.
      takeCopyBack(id)
      return first.answer
    })
    return answered(stands) ? stands : first.answer
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

const refuse = (message: string) => ({ ok: false, code: DEVICE_REFUSED, message }) as const
const notThis = () => ({ ok: false, code: DEVICE_NOT_THIS, message: 'This window is a different computer.' }) as const
const str = (value: unknown) => (typeof value === 'string' ? value : '')

export const GIT_BASH_NEEDED = 'Git for Windows is needed to run commands on this computer. Install it from https://git-scm.com/download/win, then restart CollaborativeIA.'
export const BASH_NEEDED = 'Bash is needed to run commands on this computer. Install it, then restart CollaborativeIA.'
const NOT_ALLOWED = 'Run on this computer is turned off for this agent in CollaborativeIA.'
// Hermes words a refusal as "The user's computer did not allow this action (<message>)" and a 'no' as
// "The user declined to let you … on their computer (<reason>)": both say where the fix is, so the bot
// doesn't send the user to update the wrong app or to Hermes Desktop's settings (live test, 12-13).
const NO_OWNER = 'Hermes on the server is too old to say which agent is asking. Update Hermes on the server to 1.0.3 or newer; CollaborativeIA for desktop needs no update.'
export const OFF_REASON = 'Run on this computer is off for this agent in CollaborativeIA for desktop; the user turns it on in CollaborativeIA’s Settings, Browser page'

/**
 * Judges every `device.*` request, for the dashboard (`host`) it came over
 * and the bot (`profile`) Hermes names: only this mints a grant, and exec
 * refuses any grant it didn't mint for that bot's chat.
 */
export class DeviceAuthority {
  private grants = new Map<string, Grant>()
  private running = new Map<string, Running>()
  /**
   * The screen drivers bots started here, by socket: Hermes' computer_use leaves `cua-driver serve` running
   * between calls (nohup, with a watchdog that ends it only after 10 idle minutes), so Stop, turning it off
   * or unticking the bot ends it here rather than leave a driver nobody may use.
   */
  private drivers = new Map<string, Set<string>>()
  /**
   * When each bot last used the screen (Infinity while a `cua-driver` command of its runs): the bar's Stop
   * ends the bots on it now or within SCREEN_RECENT_MS, and only theirs (desktop issue 1819).
   */
  private screenAgents = new Map<string, number>()
  private finished = new Map<string, { agent: string; sessionId: string; result: ExecResult; at: number }>()
  /** One ask per bot and chat at a time; another action waits for its answer. */
  private asking = new Map<string, Promise<unknown>>()
  /** Socket closes per dashboard, so an action that waited behind another chat's card notices its socket went. */
  private closes = new Map<string, number>()
  /** Requests waiting behind a card that Hermes withdrew meanwhile. */
  private waiting = new Set<string>()
  private withdrawn = new Set<string>()
  /** Asks on screen, by the request that asked, so Hermes' cancel takes the card away. */
  private asks = new Map<string, { close: AbortController; agent: string; host: string }>()
  private readonly now: () => number

  constructor(private readonly deps: AuthorityDeps) {
    this.now = deps.now ?? Date.now
  }

  get runningCount(): number {
    return this.running.size
  }

  get askingCount(): number {
    return this.asks.size
  }

  private allowed(host: string, profile: string): boolean {
    const settings = this.deps.settings()
    return settings.on && pcAllowed(settings.bots, host, profile)
  }

  /** The bot a request is for, or why it isn't let in. */
  private agent(host: string, params: { device_id?: unknown; profile?: unknown }): { key: string; profile: string } | { refused: { ok: false; code: number; message: string }; off?: true } {
    if (str(params.device_id) !== this.deps.deviceId()) return { refused: notThis() }
    const profile = str(params.profile)
    if (!profile) return { refused: refuse(NO_OWNER) }
    if (!this.allowed(host, profile)) return { refused: refuse(NOT_ALLOWED), off: true }
    return { key: pcAllowKey(host, profile), profile }
  }

  private liveSessionGrant(agent: string, sessionId: string): { grant: string; expiresIn: number } | null {
    for (const [grant, entry] of this.grants) {
      if (entry.agent !== agent || entry.sessionId !== sessionId || entry.scope !== 'session') continue
      if (entry.expiresAt <= this.now()) {
        this.grants.delete(grant)
        continue
      }
      return { grant, expiresIn: Math.max(1, Math.round((entry.expiresAt - this.now()) / 1000)) }
    }
    return null
  }

  private mint(agent: string, sessionId: string, scope: 'once' | 'session'): DeviceAuthorizeResult {
    const grant = randomBytes(24).toString('base64url')
    this.grants.set(grant, { agent, sessionId, scope, expiresAt: this.now() + GRANT_TTL_S * 1000 })
    return { grant, scope, expires_in_s: GRANT_TTL_S }
  }

  /**
   * A chat's first action asks: Allow Once mints a grant for this call alone,
   * Allow in This Chat one the chat keeps (Hermes reuses it for later calls),
   * Don't Allow, Esc, closing it or no answer is a no.
   */
  async authorize(
    host: string,
    hermes: string,
    requestId: string,
    params: DeviceAuthorizeRequestParams & { session_id?: unknown },
    botName: BotName = profile => profile
  ): Promise<UserDeviceAnswer<DeviceAuthorizeResult>> {
    const who = this.agent(host, params)
    // Off for this bot is a no Hermes words with our reason, not an error.
    if ('refused' in who) return who.off ? { ok: true, result: { denied: true, reason: OFF_REASON } } : who.refused
    const sessionId = str(params.session_id)
    const key = `${who.key}\n${sessionId}`
    // Each Hermes numbers its own requests, so a request is known by its dashboard and its id.
    const request = `${host}\n${requestId}`
    const closes = this.closes.get(host) ?? 0
    if (this.asking.has(key)) {
      this.waiting.add(request)
      try {
        while (this.asking.has(key)) await this.asking.get(key)!.catch(() => undefined)
      } finally {
        this.waiting.delete(request)
      }
      // Its socket closed or Hermes withdrew it while it waited: a card for it would reach no one.
      const gone = this.withdrawn.delete(request) || (this.closes.get(host) ?? 0) !== closes
      if (gone) return { ok: true, result: { denied: true, reason: 'no answer' } }
    }
    // Answered while it waited: a chat that was let in, or a bot that was unticked.
    if (!this.allowed(host, who.profile)) return { ok: true, result: { denied: true, reason: OFF_REASON } }
    const kept = this.liveSessionGrant(who.key, sessionId)
    if (kept) return { ok: true, result: { grant: kept.grant, scope: 'session', expires_in_s: kept.expiresIn } }
    const close = new AbortController()
    const timer = setTimeout(() => close.abort(), ASK_TIMEOUT_MS)
    this.asks.set(request, { close, agent: who.key, host })
    this.deps.changed()
    const shown: DeviceAsk = { bot: botName(who.profile) || who.profile, hermes, summary: str(params.summary), detail: str(params.detail) }
    const copy: PhoneAskBody = {
      request: randomUUID(),
      bot: shown.bot,
      session: sessionId,
      call: str(params.tool_call_id),
      summary: scrubbed(shown.summary.slice(0, ASK_SUMMARY_MAX)),
      detail: scrubbed(shown.detail.slice(0, PHONE_DETAIL_MAX))
    }
    const asked = askHereAndOnPhone(signal => this.deps.ask(shown, signal), this.deps.phone, { host, profile: who.profile, body: copy }, close.signal, this.deps.wait, this.now)
      .catch((): AskAnswer => 'deny')
      .finally(() => {
        clearTimeout(timer)
        this.asks.delete(request)
        this.deps.changed()
      })
    this.asking.set(key, asked)
    try {
      const answer = await asked
      // Unticked or turned off while the card was up: its Allow no longer counts.
      if (answer === 'deny' || !this.allowed(host, who.profile)) return { ok: true, result: { denied: true, reason: close.signal.aborted ? 'no answer' : 'declined' } }
      return { ok: true, result: this.mint(who.key, sessionId, answer === 'chat' ? 'session' : 'once') }
    } finally {
      this.asking.delete(key)
    }
  }

  /** Hermes withdrew a request (answered elsewhere, timed out, the turn stopped): its card goes. */
  cancelRequest(host: string, requestId: string): void {
    const request = `${host}\n${requestId}`
    this.asks.get(request)?.close.abort()
    if (this.waiting.has(request)) this.withdrawn.add(request)
  }

  /**
   * A dashboard's socket closed: its asks go, since their requests went with it (a reconnect asks
   * again once this computer is declared on the new socket), and an answer would reach no one.
   */
  closeAsksOf(host: string): void {
    this.closes.set(host, (this.closes.get(host) ?? 0) + 1)
    for (const ask of this.asks.values()) if (ask.host === host) ask.close.abort()
    // Its commands end too: Hermes never sends a request again on the next socket, and tells the bot one
    // that was open when this one closed didn't run, so one left running would run again beside its retry
    // (desktop issue 1815). Its grants stay: the chat goes on once the dashboard is back.
    for (const entry of this.running.values()) if (entry.host === host) entry.exec.cancel()
  }

  private grantProblem(grant: string, agent: string, sessionId: string): string | null {
    const entry = this.grants.get(grant)
    if (!entry) return 'Unknown grant: the user hasn’t allowed this action.'
    if (entry.expiresAt <= this.now()) {
      this.grants.delete(grant)
      return 'The grant has expired.'
    }
    return entry.agent === agent && entry.sessionId === sessionId ? null : 'The grant belongs to another chat.'
  }

  async exec(
    host: string,
    params: DeviceExecRequestParams & { session_id?: unknown },
    hermes: string = host,
    botName: BotName = profile => profile
  ): Promise<UserDeviceAnswer<ExecResult>> {
    const who = this.agent(host, params)
    if ('refused' in who) return who.refused
    const sessionId = str(params.session_id)
    const problem = this.grantProblem(str(params.grant), who.key, sessionId)
    if (problem) return refuse(problem)
    const execId = str(params.exec_id)
    // Hermes names each exec; a live id used again would leave the first out of reach of cancel and Stop.
    if (!execId) return refuse('The command has no exec id.')
    // A request Hermes re-delivers after a reconnect (its answer was lost with the socket) gets the
    // first run's outcome: running a command twice could append, commit or install twice.
    const live = this.running.get(execId)
    if (live) {
      if (live.agent !== who.key || live.sessionId !== sessionId) return refuse('A command with this exec id is already running.')
      return { ok: true, result: await live.exec.done }
    }
    for (const [id, entry] of this.finished) if (entry.at + FINISHED_TTL_MS <= this.now()) this.finished.delete(id)
    const done = this.finished.get(execId)
    if (done && done.agent === who.key && done.sessionId === sessionId) return { ok: true, result: done.result }
    const shell = this.deps.shell()
    const host_ = this.deps.execHost()
    if (!shell) return { ok: false, code: DEVICE_CANNOT_RUN, message: host_.isWindows ? GIT_BASH_NEEDED : BASH_NEEDED }
    const timeoutS = Math.min(Math.max(Number(params.timeout_s) || DEFAULT_TIMEOUT_S, 1), MAX_TIMEOUT_S)
    const running = this.deps.run({
      ...host_,
      shell,
      command: str(params.command),
      cwd: typeof params.cwd === 'string' ? params.cwd : null,
      login: params.login === true,
      stdin: typeof params.stdin === 'string' ? params.stdin : null,
      timeoutMs: timeoutS * 1000
    })
    const entry: Running = { agent: who.key, host, sessionId, exec: running, stopped: false, screen: /\bcua-driver\b/.test(str(params.command)) }
    this.running.set(execId, entry)
    const socket = driverSocket(str(params.command))
    if (socket) this.drivers.set(socket, (this.drivers.get(socket) ?? new Set()).add(who.key))
    // The bar is a notice, never a reason not to answer: one that can't be drawn (the app quitting) leaves the command be.
    // On Linux this path doesn't hide the bar from the bot's screenshots (Control from Hermes wraps its own
    // captures in barOutOfCapture; here cua-driver captures inside the command), so the bot may see the bar.
    let screen = false
    if (entry.screen) {
      this.screenAgents.set(who.key, Infinity)
      try {
        this.deps.screen?.(botName(who.profile) || who.profile, hermes)
        screen = true
      } catch {
        screen = false
      }
    }
    this.deps.changed()
    try {
      const result = await running.done
      this.finished.delete(execId)
      this.finished.set(execId, { agent: who.key, sessionId, result, at: this.now() })
      while (this.finished.size > FINISHED_KEEP) this.finished.delete(this.finished.keys().next().value!)
      return { ok: true, result }
    } finally {
      if (entry.screen) {
        // Still on the screen while another of its screen commands runs.
        const more = [...this.running.entries()].some(([id, other]) => id !== execId && other.agent === who.key && other.screen)
        if (!more && this.screenAgents.has(who.key)) this.screenAgents.set(who.key, this.now())
      }
      if (screen) this.deps.screenEnded?.(entry.stopped)
      this.running.delete(execId)
      this.deps.changed()
    }
  }

  cancel(host: string, params: DeviceCancelRequestParams & { session_id?: unknown }): UserDeviceAnswer<{ cancelled: boolean }> {
    if (str(params.device_id) !== this.deps.deviceId()) return notThis()
    const entry = this.running.get(str(params.exec_id))
    // Cancelling is always safe, but only the chat that started a command may stop it.
    const owned = !!entry && entry.sessionId === str(params.session_id) && entry.agent === pcAllowKey(host, str(params.profile))
    if (owned) entry.exec.cancel()
    return { ok: true, result: { cancelled: owned } }
  }

  release(host: string, params: DeviceReleaseRequestParams & { session_id?: unknown }): UserDeviceAnswer<{ released: boolean }> {
    if (str(params.device_id) !== this.deps.deviceId()) return notThis()
    const entry = this.grants.get(str(params.grant))
    const released = !!entry && entry.sessionId === str(params.session_id) && entry.agent === pcAllowKey(host, str(params.profile))
    if (released) this.grants.delete(str(params.grant))
    return { ok: true, result: { released } }
  }

  /** Ends a screen driver a bot left running: `cua-driver stop` on its socket, quietly, whatever it answers. */
  private stopDriver(socket: string): void {
    const shell = this.deps.shell()
    if (!shell) return
    try {
      void this.deps
        .run({ ...this.deps.execHost(), shell, command: `cua-driver stop --socket ${shellQuote(socket)} >/dev/null 2>&1; true`, cwd: null, login: false, stdin: null, timeoutMs: 15_000 })
        .done.catch(() => undefined)
    } catch {
      // Nothing to stop it with: its own watchdog ends it.
    }
  }

  /**
   * Takes back the grants of bots no longer let in (every one, on Stop or
   * off), ends their running commands and takes their cards away.
   */
  revoke(keep: (agent: string) => boolean = () => false): void {
    for (const [grant, entry] of this.grants) if (!keep(entry.agent)) this.grants.delete(grant)
    for (const entry of this.running.values()) {
      if (keep(entry.agent)) continue
      entry.stopped = true
      entry.exec.cancel()
    }
    // A driver stays while any bot that used it is still let in.
    for (const [socket, agents] of this.drivers) {
      if ([...agents].some(keep)) continue
      this.drivers.delete(socket)
      this.stopDriver(socket)
    }
    for (const ask of this.asks.values()) if (!keep(ask.agent)) ask.close.abort()
    for (const agent of [...this.screenAgents.keys()]) if (!keep(agent)) this.screenAgents.delete(agent)
    this.deps.changed()
  }

  /**
   * The bar's Stop (the phone's Stop for Control from Hermes and turning Control off too): the bots that
   * are on the screen, or were in the last ten minutes, lose their grants, commands and drivers; another bot's commands and grants, which no bar
   * named, go on (desktop issue 1819). Settings' Stop is `revoke()`, every bot's.
   */
  stopScreen(also: readonly string[] = []): void {
    const since = this.now() - SCREEN_RECENT_MS
    const using = new Set([...this.screenAgents].filter(([, at]) => at >= since).map(([agent]) => agent))
    // Bots Control from Hermes drove the screen for: theirs stop here too.
    for (const agent of also) using.add(agent)
    if (using.size) this.revoke(agent => !using.has(agent))
  }
}

/**
 * What a dashboard on another computer is told (one on this computer is told
 * nothing: its bots already act here; thisComputerDeclaration checks): while it's
 * off, or no bot there is ticked, only this install's id and Off (a Hermes
 * learns "turned off", never the hostname, user or home); otherwise the
 * computer, with every bot there that isn't ticked named Off, so Hermes
 * offers them nothing.
 */
export function declarationFor(
  host: string,
  settings: ThisComputerSettings,
  deviceId: string,
  facts: DeviceFacts,
  profiles: readonly string[]
): UserDeviceDeclaration | null {
  if (!host) return null
  const ticked = settings.on && settings.bots.some(bot => bot.startsWith(`${host}\n`))
  if (!ticked) return { device_id: deviceId, mode: 'off' }
  const off = [...new Set(profiles.filter(profile => profile && !pcAllowed(settings.bots, host, profile)))].sort().slice(0, 512)
  return {
    ...facts.descriptor,
    device_id: deviceId,
    mode: 'ask',
    off_profiles: off,
    connection_id: createHash('sha256').update(host).digest('base64url').slice(0, 32)
  }
}

// ── The app's one authority, its state for Settings, and the ask's window ──

let notify: (state: ThisComputerState) => void = () => undefined
let redeclare: () => void = () => undefined
let facts: DeviceFacts | null = null
let authority: DeviceAuthority | null = null

export function deviceId(): string {
  let { id } = thisComputerSettings()
  if (!id) {
    id = randomBytes(12).toString('base64url')
    chooseThisComputer({ id })
  }
  return id
}

function deviceFacts(): DeviceFacts {
  facts ??= detectDeviceFacts(hostFacts(), deviceId())
  return facts
}

let hostFacts: () => DescriptorHost = () => realDescriptorHost('')

export function initThisComputer(deps: {
  host: () => DescriptorHost
  run: (spec: DeviceExecSpec) => RunningDeviceExec
  notify: (state: ThisComputerState) => void
  /** Every connection sends its declaration again (the setting changed). */
  redeclare: () => void
  /** Control from Hermes' bar, while a bot uses the screen. */
  screen?: (bot: string, host: string) => void
  screenEnded?: (stopped: boolean) => void
  /** The ask on the phone too, through the asking bot's plugin. */
  phone?: PhoneAsks
}): DeviceAuthority {
  hostFacts = deps.host
  notify = deps.notify
  redeclare = deps.redeclare
  authority = new DeviceAuthority({
    deviceId,
    settings: thisComputerSettings,
    shell: () => deviceFacts().shell,
    execHost: () => ({ env: deviceExecEnv(process.env, deviceFacts().cuaDriver), isWindows: process.platform === 'win32', spawnCwd: os.homedir() }),
    run: deps.run,
    screen: deps.screen,
    screenEnded: deps.screenEnded,
    ask: askDevice,
    phone: deps.phone,
    changed: () => notify(thisComputerState())
  })
  return authority
}

/** The driver was downloaded or deleted: what this computer offers changed, so every connection says so again. */
export function deviceFactsChanged(): void {
  facts = null
  notify(thisComputerState())
  redeclare()
}

export function deviceAuthority(): DeviceAuthority | null {
  return authority
}

/** The declaration for one dashboard's connection. */
export async function thisComputerDeclaration(host: string, profiles: () => Promise<string[]>): Promise<UserDeviceDeclaration | null> {
  const settings = thisComputerSettings()
  if (!host || (await isThisComputer(host))) return null
  const ticked = settings.on && settings.bots.some(bot => bot.startsWith(`${host}\n`))
  return declarationFor(host, settings, deviceId(), deviceFacts(), ticked ? await profiles().catch(() => []) : [])
}

export function thisComputerState(): ThisComputerState {
  const settings = thisComputerSettings()
  const shown = deviceFacts()
  return {
    on: settings.on,
    bots: settings.bots,
    shell: shown.descriptor.shell,
    shellReady: shown.shell !== null,
    screen: shown.cuaDriver !== null,
    platform: process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'windows' : 'linux',
    running: authority?.runningCount ?? 0,
    asking: authority?.askingCount ?? 0
  }
}

export function setThisComputer(change: { on?: unknown; bot?: unknown }): ThisComputerState {
  const now = thisComputerSettings()
  const clean: Partial<ThisComputerSettings> = {}
  const bot = change.bot as { name?: unknown; host?: unknown; on?: unknown } | undefined
  if (bot && typeof bot.name === 'string' && bot.name && typeof bot.host === 'string' && bot.host && typeof bot.on === 'boolean') {
    const key = pcAllowKey(bot.host, bot.name)
    clean.bots = (bot.on ? [...new Set([...now.bots, key])] : now.bots.filter(entry => entry !== key)).slice(0, 64)
  }
  if (typeof change.on === 'boolean') clean.on = change.on
  chooseThisComputer(clean)
  const after = thisComputerSettings()
  const allowed = new Set(after.on ? after.bots : [])
  authority?.revoke(agent => allowed.has(agent))
  redeclare()
  notify(thisComputerState())
  return thisComputerState()
}

/** Settings' Stop: every grant goes and every running command ends; the bots stay ticked, and their chats ask again. */
export function stopThisComputer(): void {
  authority?.revoke()
}

/** The bar's Stop, the phone's and Control turned off: only the bots that used the screen stop (DeviceAuthority.stopScreen). */
export function stopThisComputerScreen(controlBots: readonly string[] = []): void {
  authority?.stopScreen(controlBots)
}

const ASK_URL = 'conduit-device://'
const ASK_WIDTH = 480
const ASK_HEIGHT = 340
/** Each ask open at once sits a step lower and to the right, as Control from Hermes' asks do, so none hides another. */
const ASK_CASCADE = 24
const openAsks = new Set<number>()

/**
 * The ask, in a small window of Conduit's own on top of every other one, as
 * Control from Hermes asks: the user may be in another app when a bot's
 * command arrives. Don't Allow has the focus, so a stray Enter never lets a
 * bot in; Esc and closing it are a no.
 */
function askDevice(ask: DeviceAsk, signal: AbortSignal): Promise<AskAnswer> {
  return new Promise<AskAnswer>(resolve => {
    let answered = false
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const left = Math.round(area.x + (area.width - ASK_WIDTH) / 2)
    const top = Math.round(area.y + (area.height - ASK_HEIGHT) / 3)
    const room = Math.max(1, Math.floor(Math.min(area.x + area.width - ASK_WIDTH - left, area.y + area.height - ASK_HEIGHT - top) / ASK_CASCADE) + 1)
    let pos = 0
    while (pos < room && openAsks.has(pos)) pos++
    pos %= room
    openAsks.add(pos)
    const win = new BrowserWindow({
      width: ASK_WIDTH,
      height: ASK_HEIGHT,
      x: left + pos * ASK_CASCADE,
      y: top + pos * ASK_CASCADE,
      frame: false,
      transparent: process.platform !== 'linux',
      backgroundColor: process.platform === 'linux' ? (nativeTheme.shouldUseDarkColors ? '#16181f' : '#ffffff') : '#00000000',
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      show: false,
      title: 'CollaborativeIA',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false }
    })
    const answer = (value: AskAnswer) => {
      if (answered) return
      answered = true
      openAsks.delete(pos)
      resolve(value)
      if (!win.isDestroyed()) win.destroy()
    }
    signal.addEventListener('abort', () => answer('deny'))
    win.setAlwaysOnTop(true, 'screen-saver')
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault()
      if (url.startsWith(ASK_URL)) answer(url.startsWith(`${ASK_URL}chat`) ? 'chat' : url.startsWith(`${ASK_URL}once`) ? 'once' : 'deny')
    })
    win.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault()
        answer('deny')
      }
    })
    win.on('closed', () => answer('deny'))
    win.once('ready-to-show', () => {
      if (win.isDestroyed()) return
      win.show()
      win.focus()
      win.flashFrame(true)
    })
    loadAskPage(win, ask, answer)
  })
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** The card shows this much of an action's content, so its page stays well under Chromium's 2 MB URL cap. */
export const ASK_DETAIL_MAX = 200_000
const ASK_SUMMARY_MAX = 2_000
/**
 * The action line wraps to three lines. At the card's 13 px, a wide glyph leaves
 * room for 32 of them on a line, so a summary longer than that can't be sure to
 * fit and goes whole into the box below.
 */
const ASK_LINE_CHARS = 32
const ASK_LINE_MAX = ASK_LINE_CHARS * 3

/**
 * Half a character where a cut split a pair makes `encodeURIComponent` throw (`URIError`), so the
 * ask would be refused with no card and its hidden window left open. Text that was never whole
 * (a lone half already in it) is replaced the same way, rather than carried into the URL.
 */
const scrubbed = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD')

/**
 * Loads the ask's page. A page that won't build (an ask with no text, or text the URL can't carry)
 * is a no, so the window is taken away instead of staying hidden behind its open step.
 */
export function loadAskPage(win: Pick<BrowserWindow, 'loadURL'>, ask: DeviceAsk, answer: (value: AskAnswer) => void): void {
  try {
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(devicePage(ask))).catch(() => answer('deny'))
  } catch {
    answer('deny')
  }
}

/** The ask's page: who, which Hermes, the action and everything it runs or writes, in Conduit's colors. */
export function devicePage(ask: DeviceAsk): string {
  const initial = esc((ask.bot.trim()[0] ?? '?').toUpperCase())
  const note = (count: number) => `\n… ${t('{count} more characters not shown', { count })}`
  const atMost = (s: string, max: number) => (s.length > max ? s.slice(0, max) + note(s.length - max) : s)
  const shown = atMost(ask.detail, ASK_DETAIL_MAX)
  // A long summary shows its head on the line; the rest is in the box below (the detail, or the summary whole).
  const cut = ask.summary.length > ASK_SUMMARY_MAX
  const summary = cut ? `${ask.summary.slice(0, ASK_SUMMARY_MAX)}…` : ask.summary
  // The box carries a summary the line can't hold ahead of a detail of its own, both within the page's one budget.
  const spill = ask.summary.length > ASK_LINE_MAX
  const separate = ask.detail.length > 0 && ask.detail !== ask.summary
  const boxed = spill ? atMost(separate ? `${ask.summary}\n\n${ask.detail}` : ask.summary, ASK_DETAIL_MAX) : shown
  const detail = boxed && (spill || boxed !== ask.summary) ? `<pre>${esc(boxed)}</pre>` : ''
  return scrubbed(`<!doctype html><meta charset="utf-8"><title>CollaborativeIA</title><style>
:root{color-scheme:dark;--card:#16181f;--line:rgba(255,255,255,.12);--text:#fff;--text-3:rgba(235,235,245,.6);--soft:rgba(255,255,255,.07);--accent:#e0ab47;--ink:#1a1408}
@media (prefers-color-scheme: light){:root{color-scheme:light;--card:#fff;--line:rgba(0,0,0,.14);--text:#111318;--text-3:rgba(60,60,67,.65);--soft:rgba(0,0,0,.05)}}
html,body{margin:0;height:100%;background:transparent;font:13px -apple-system,BlinkMacSystemFont,'Segoe UI Variable','Segoe UI',system-ui,sans-serif;color:var(--text);overflow:hidden}
.card{box-sizing:border-box;height:calc(100% - 16px);margin:8px;padding:18px 20px 16px;border-radius:18px;background:var(--card);border:1px solid var(--line);box-shadow:0 10px 28px rgba(0,0,0,.35);display:flex;flex-direction:column}
.top{display:flex;gap:12px;align-items:center;-webkit-app-region:drag;-webkit-user-select:none}
.face{flex:none;width:40px;height:40px;border-radius:50%;background:var(--accent);color:var(--ink);display:grid;place-items:center;font-weight:700;font-size:17px}
.kicker{margin:0;font-size:12px;color:var(--text-3)}
h1{margin:2px 0 0;font-size:16px;font-weight:600;line-height:1.3}
.body{flex:1;min-height:0;display:flex;flex-direction:column;margin:10px 0 12px}
p{margin:4px 0 0;color:var(--text-3);line-height:1.4}
p.what{color:var(--text);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;overflow-wrap:anywhere}
pre{flex:1;min-height:0;overflow:auto;margin:8px 0 0;padding:8px 10px;border-radius:10px;background:var(--soft);border:1px solid var(--line);font:12px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
.actions{display:flex;justify-content:flex-end;gap:8px}
a{text-decoration:none;padding:7px 14px;border-radius:10px;font-weight:600;-webkit-user-select:none}
a.no,a.once{color:var(--text);background:var(--soft);border:1px solid var(--line)}
a.yes{color:var(--ink);background:var(--accent)}
a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
</style><div class="card"><div class="top"><div class="face">${initial}</div><div><p class="kicker">${esc(t('Run on this computer'))}</p><h1>${esc(t('Allow {agent} to work on this computer?', { agent: ask.bot }))}</h1></div></div><div class="body"><p>${esc(t('Hermes: {host}', { host: ask.hermes }))}</p><p class="what">${esc(summary)}</p>${detail}</div><div class="actions"><a class="no" href="${ASK_URL}deny" autofocus>${esc(t('Don’t Allow'))}</a><a class="once" href="${ASK_URL}once">${esc(t('Allow Once'))}</a><a class="yes" href="${ASK_URL}chat">${esc(t('Allow in This Chat'))}</a></div></div>`)
}

/** Hermes asked this app something on a dashboard's socket: a `device.*` request's answer, or null for any other. */
export function answerDeviceRequest(
  host: string,
  hermes: string,
  method: string,
  params: Record<string, unknown>,
  requestId: string,
  botName?: BotName
): Promise<UserDeviceAnswer<object>> | null {
  if (!method.startsWith('device.')) return null
  const judge = authority
  // The socket refuses a request on a connection this computer wasn't declared to (json-rpc-channel).
  if (!judge) return Promise.resolve(refuse(NOT_ALLOWED))
  const p = params as never
  switch (method) {
    case 'device.authorize':
      return judge.authorize(host, hermes, requestId, p, botName)
    case 'device.exec':
      return judge.exec(host, p, hermes, botName)
    case 'device.cancel':
      return Promise.resolve(judge.cancel(host, p))
    case 'device.release':
      return Promise.resolve(judge.release(host, p))
    default:
      return Promise.resolve({ ok: false, code: -32601, message: `Conduit doesn’t answer ${method}` })
  }
}
