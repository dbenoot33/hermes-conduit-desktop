/**
 * The demo's pretend Hermes: the gateway calls and dashboard routes the app
 * makes, answered from the canned world in data.ts, and a typed message
 * answered by a scripted turn (scripts.ts) streamed as the gateway's own
 * events. No model runs and nothing leaves the page.
 *
 * A call the demo doesn't know answers as a dashboard without that route
 * (404), which the app already handles: the feature just doesn't show.
 */
import tideTable from './plugins/tide-table.js?raw'
import { demoPetRpc, demoPets } from './pets'
import type { GatewayEventMessage } from '../../shared/ipc'
import { BOTS_META_KEY } from '../../shared/botsMeta'
import { BOTS, CHATS, JOBS, LINKS, PULSE_CARDS, TASKS, WORKSTREAMS, type DemoChat, type DemoRow, now } from './data'
import { CALL_LINES, scriptFor, type TurnStep } from './scripts'

/**
 * Which updates the demo pretends to have: nothing new (the default),
 * `?update=available` (Conduit and Hermes each have a newer version), or
 * `?update=ready` (Conduit's is downloaded, so the rail's Settings button
 * shows its dot).
 */
export function demoUpdate(): 'current' | 'available' | 'ready' {
  const which = new URLSearchParams(globalThis.location?.search).get('update')
  return which === 'available' || which === 'ready' ? which : 'current'
}

export class DemoError extends Error {
  constructor(
    message: string,
    readonly code?: number
  ) {
    super(message)
  }
}

/** Whether this visit asked for the example plugin: the address ends in ?plugins. */
const demoPlugins = () => new URLSearchParams(globalThis.location?.search ?? '').has('plugins')

const missing = (what: string) => {
  ;((globalThis as { __demoMissing?: string[] }).__demoMissing ??= []).push(what)
  return new DemoError('Not in the demo', 404)
}

type Params = Record<string, unknown>
type DemoTask = Record<string, unknown> & { id: string; status: string; comments?: Record<string, unknown>[] }
const str = (v: unknown) => (typeof v === 'string' ? v : undefined)
const secs = (ms: number) => ms / 1000

export class DemoHermes {
  private chats = new Map<string, DemoChat>(CHATS.map(chat => [chat.id, structuredClone(chat)]))
  private rowId = 10_000
  private running = new Set<string>()
  private stopping = new Set<string>()
  private tasks: DemoTask[] = structuredClone(TASKS).map(({ done_days_ago, ...t }: DemoTask) => ({
    ...t,
    created_at: secs(now()) - 86_400 * (typeof done_days_ago === 'number' ? done_days_ago + 1 : 1),
    ...(typeof done_days_ago === 'number' ? { completed_at: secs(now()) - 86_400 * done_days_ago } : {})
  }))
  private jobs = structuredClone(JOBS).map(j => ({ ...j, next_run_at: new Date(now() + 3 * 3_600_000).toISOString() }))
  private pulse: Record<string, unknown>[] = PULSE_CARDS.map((c, i) => ({ ...c, id: i + 1, created_at: secs(now()) - (i + 1) * 1800 }))

  /** What's ticked on each chat's checklists, by its key. */
  private ticks: Record<string, Record<string, string[]>> = { 'demo-meals': { 'shopping list': ['Chickpeas (2 cans)', 'Halloumi'] } }

  private callLine = 0
  private listenedAt = 0

  /**
   * Whether the made-up caller has another line to say, asked each time a call
   * opens the microphone. A call keeps opening it turn after turn; once the
   * lines run out it listens on one quiet microphone, so the next ask after a
   * while is a new call, which starts the lines again.
   */
  hasCallLine(): boolean {
    if (this.callLine >= CALL_LINES.length && now() - this.listenedAt > 15_000) this.callLine = 0
    this.listenedAt = now()
    return this.callLine < CALL_LINES.length
  }

  constructor(private emit: (event: GatewayEventMessage) => void) {}

  async rpc(method: string, params: Params): Promise<unknown> {
    switch (method) {
      case 'profiles.list':
        return this.profiles()
      case 'session.list':
        return { sessions: this.sessionRows() }
      case 'session.resume':
        return this.resume(str(params.session_id) ?? str(params.stored_session_id) ?? '')
      case 'session.create':
        return this.create(str(params.profile) ?? 'default')
      case 'prompt.submit':
        return this.submit(str(params.session_id) ?? '', str(params.text) ?? '')
      case 'session.interrupt':
        return this.interrupt(str(params.session_id) ?? '')
      case 'session.control':
        return { ok: true }
      case 'session.title':
        return { title: this.chats.get(str(params.session_id) ?? '')?.title ?? '' }
      case 'session.usage':
        return {}
      case 'commands.catalog':
        return { commands: [] }
      default:
        if (method.startsWith('pet.') && demoPets()) return demoPetRpc(method, (params ?? {}) as Record<string, unknown>)
        throw missing(`rpc ${method}`)
    }
  }

  async http(method: string, path: string, body?: unknown): Promise<unknown> {
    const [route = '', query = ''] = path.split('?')
    const q = new URLSearchParams(query)
    const given = (body && typeof body === 'object' ? body : {}) as Params
    if (method === 'GET' && route === '/api/profiles/sessions') {
      const archived = q.get('archived') === 'only'
      const rows = archived ? [] : this.sessionRows()
      return { sessions: rows, total: rows.length }
    }
    let m = /^\/api\/sessions\/([^/]+)\/messages$/.exec(route)
    if (method === 'GET' && m) {
      const chat = this.chats.get(decodeURIComponent(m[1]!))
      return { messages: chat?.rows ?? [], total: chat?.rows.length ?? 0 }
    }
    if (route === '/api/hermes/update/check')
      return demoUpdate() === 'available'
        ? { install_method: 'git', current_version: '0.23.0', source_version: '0.24.0', behind: 12, update_available: true, can_apply: true, commits: [{ sha: 'a1b2c3d', summary: 'Faster session search' }, { sha: 'e4f5a6b', summary: 'Fix gateway restart on slow disks' }] }
        : { install_method: 'git', current_version: '0.23.0', behind: 0, update_available: false, can_apply: true }
    // A demo call: what the made-up caller said (microphone.ts). Replies are read aloud by the browser.
    if (route === '/api/audio/transcribe') {
      return { transcript: CALL_LINES[this.callLine++] ?? '' }
    }
    // The task board (Hermes' Kanban plugin).
    if (route === '/api/plugins/kanban/boards') return { boards: [{ slug: 'default', name: 'Tasks', total: this.tasks.length, counts: { blocked: this.tasks.filter(task => task.status === 'blocked').length }, is_current: true }], current: 'default' }
    if (route === '/api/plugins/kanban/board') return this.board()
    if (route === '/api/plugins/kanban/orchestration') return { default_assignee: 'default' }
    if (route === '/api/plugins/kanban/tasks' && method === 'POST') {
      const task = { id: `t-${++this.rowId}`, title: str(given.title) ?? 'New task', body: str(given.body), assignee: str(given.assignee), status: str(given.status) ?? 'todo', priority: typeof given.priority === 'number' ? given.priority : 1, created_at: secs(now()) }
      this.tasks.push(task)
      return { task }
    }
    m = /^\/api\/plugins\/kanban\/tasks\/([^/]+)(\/comments)?$/.exec(route)
    if (m) {
      const task = this.tasks.find(t => t.id === decodeURIComponent(m![1]!))
      if (!task) throw new DemoError('No such task', 404)
      if (m[2]) {
        task.comments = [...(task.comments ?? []), { id: `c-${++this.rowId}`, author: 'you', body: str(given.body) ?? '', created_at: secs(now()) }]
        return { ok: true }
      }
      if (method === 'PATCH') Object.assign(task, given)
      if (method === 'DELETE') {
        this.tasks = this.tasks.filter(t => t !== task)
        return { ok: true }
      }
      // A blocked task's question is its newest `blocked` event's reason, as Hermes records it.
      const events = task.status === 'blocked' && str(task.block_reason) ? [{ id: 1, kind: 'blocked', created_at: secs(now()) - 3600, payload: { reason: task.block_reason, kind: task.block_kind } }] : []
      return { task: { ...task, comment_count: task.comments?.length ?? 0 }, comments: task.comments ?? [], events, runs: [], attachments: [] }
    }
    // The bot's workstreams (the plugin's Work panel routes).
    if (route === '/api/plugins/conduit_push/workstreams') {
      const profile = q.get('conduit_profile') ?? q.get('profile') ?? 'default'
      const work: Record<string, unknown>[] = (WORKSTREAMS[profile] ?? []).map(item => ({ ...item, updated_at: secs(now()) - 120 }))
      const statusOf = (w: Record<string, unknown>) => String(w.status ?? '')
      const sessionOf = (w: Record<string, unknown>) => String(w.session_id ?? '')
      return {
        policy: 'on',
        work,
        counts: { working: work.filter(w => statusOf(w) === 'running' || statusOf(w) === 'starting').length, needs_you: 0, ready: 0, background: 0 },
        resolved_count: 0,
        workstream_sessions: work.map(sessionOf).filter(Boolean),
        workstream_sessions_rev: 'demo-1',
        coordination: { items: [] }
      }
    }
    // A Hermes new enough for the job editor's change monitors and continuity.
    if (route === '/api/health') return { ok: true, version: '0.23.6' }
    // Scheduled jobs.
    if (route === '/api/cron/jobs' && method === 'GET') {
      const profile = q.get('profile')
      return { jobs: this.jobs.filter(job => !profile || profile === 'all' || job.profile === profile) }
    }
    m = /^\/api\/cron\/jobs\/([^/]+)(?:\/(pause|resume|run|runs))?$/.exec(route)
    if (m) {
      const job = this.jobs.find(j => j.id === decodeURIComponent(m![1]!))
      if (!job) throw new DemoError('No such job', 404)
      if (m[2] === 'runs') return { runs: [] }
      if (m[2] === 'pause') job.enabled = false
      if (m[2] === 'resume') job.enabled = true
      return job
    }
    // Pulse.
    if (route === '/api/plugins/conduit_push/pulse/feed') return { cards: this.pulse, unseen: this.pulse.filter(c => !c.seen_at && !c.done_at && !c.dismissed_at).length, home_chat_id: 'demo-hermes-botchat', profile: 'default' }
    if (route === '/api/plugins/conduit_push/pulse' && method === 'GET') return { enabled: true, running: true, home_chat: { id: 'demo-hermes-botchat', title: 'Hermes' }, profile: 'default', brief_time: '07:00' }
    m = /^\/api\/plugins\/conduit_push\/pulse\/(rate|done|dismiss|acted|feed\/seen)$/.exec(route)
    if (m && method === 'POST') {
      const card = this.pulse.find(c => c.id === given.card)
      if (card && m[1] === 'done') card.done_at = given.done === false ? null : secs(now())
      if (card && m[1] === 'dismiss') card.dismissed_at = given.dismissed === false ? null : secs(now())
      if (card && m[1] === 'rate') Object.assign(card, { rating: str(given.rating) ?? '', reason: str(given.reason) ?? '', rated_at: secs(now()) })
      if (m[1] === 'feed/seen') for (const c of this.pulse) c.seen_at ??= secs(now())
      return { ok: true }
    }
    // The plugin, for what it keeps here: a chat's checklist ticks, by its key (the demo's chats go by one id).
    if (route === '/api/plugins/conduit_push/capabilities') return { managed_by: 'demo', capabilities: ['board-checklists'] }
    if (route === '/api/plugins/conduit_push/boards/checklists') {
      const change = given.change as { item: string; ticked: boolean } | undefined
      const chat = (Array.isArray(given.sessions) ? given.sessions.map(String) : q.getAll('session')).find(id => this.chats.has(id)) ?? ''
      const ticks = (this.ticks[chat] ??= {})
      const key = str(given.key)
      if (change && key) ticks[key] = [...(ticks[key] ?? []).filter(item => item !== change.item), ...(change.ticked ? [change.item] : [])]
      return { ticks }
    }
    // Artifacts: the links the bots shared.
    if (route === '/api/plugins/conduit_push/artifacts') {
      const ids = q.getAll('session_id')
      const profile = q.get('profile') ?? 'default'
      const items = LINKS.filter(l => (ids.length ? ids.includes(l.session_id) : this.chats.get(l.session_id)?.profile === profile)).filter(() => !q.get('kind') || q.get('kind') === 'link')
      return { ok: true, items: items.map((l, i) => ({ ...l, kind: 'link', source: 'link', message_id: i + 1, timestamp: secs(now()) - i * 3600 })), next_before: null }
    }
    if (route === '/api/plugins/conduit_push/artifacts/pins') return { ok: true, pins: [] }
    // A Hermes Desktop plugin, only when the address asks for one (?plugins): the smoke test turns it on.
    if (demoPlugins() && route === '/api/plugins/conduit_push/desktop-plugins') {
      return { plugins: [{ name: 'tide-table', package: null, bytes: tideTable.length }] }
    }
    if (demoPlugins() && route === '/api/plugins/conduit_push/desktop-plugins/source' && q.get('name') === 'tide-table') {
      return { name: 'tide-table', package: null, bytes: tideTable.length, text: tideTable }
    }
    throw missing(`http ${method} ${route}`)
  }

  private board() {
    const lanes = ['triage', 'todo', 'ready', 'running', 'blocked', 'review', 'done']
    return {
      columns: lanes.map(name => ({ name, tasks: this.tasks.filter(t => t.status === name).map(t => ({ ...t, comment_count: t.comments?.length ?? 0 })) })),
      assignees: BOTS.map(b => b.name)
    }
  }

  private profiles() {
    return {
      bot_mode_protocol: true,
      profiles: BOTS.map((bot, index) => {
        const botChat = [...this.chats.values()].find(chat => chat.profile === bot.name && chat.botChat)
        const last = this.latest(bot.name)
        return {
          name: bot.name,
          is_default: index === 0,
          display_name: bot.title,
          description: bot.description,
          model: bot.model,
          has_avatar: false,
          ui_meta: { [BOTS_META_KEY]: { title: bot.title, pinned: bot.pinned === true } },
          canonical_session: botChat ? { id: botChat.id, preview: lastText(botChat), last_active: secs(botChat.activeAt) } : null,
          last_session: last ? { id: last.id, last_active: secs(last.activeAt) } : null
        }
      })
    }
  }

  private latest(profile: string): DemoChat | undefined {
    return [...this.chats.values()].filter(c => c.profile === profile).sort((a, b) => b.activeAt - a.activeAt)[0]
  }

  private sessionRows() {
    // As a dashboard asked for min_messages=1: a new chat nobody wrote in isn't listed.
    return [...this.chats.values()]
      .filter(chat => chat.rows.length > 0)
      .sort((a, b) => b.activeAt - a.activeAt)
      .map(chat => ({
        id: chat.id,
        title: chat.title,
        preview: lastText(chat),
        last_active: secs(chat.activeAt),
        started_at: secs(chat.rows[0]?.timestamp ? chat.rows[0].timestamp * 1000 : chat.activeAt),
        profile: chat.profile,
        source: 'desktop',
        message_count: chat.rows.length,
        pinned: chat.pinned === true
      }))
  }

  private resume(id: string) {
    const chat = this.chats.get(id)
    if (!chat) throw new DemoError('No such chat', 404)
    const bot = BOTS.find(b => b.name === chat.profile)
    return {
      session_id: chat.id,
      stored_session_id: chat.id,
      messages: chat.rows,
      running: this.running.has(chat.id),
      info: { title: chat.title, model: bot?.model }
    }
  }

  private create(profile: string) {
    const id = `demo-${Date.now().toString(36)}`
    const chat: DemoChat = { id, profile, title: '', activeAt: now(), rows: [] }
    this.chats.set(id, chat)
    return { session_id: id, stored_session_id: id, info: { model: BOTS.find(b => b.name === profile)?.model } }
  }

  private submit(id: string, text: string) {
    const chat = this.chats.get(id)
    if (!chat) throw new DemoError('No such chat', 404)
    chat.rows.push({ role: 'user', text, timestamp: secs(now()), row_id: ++this.rowId })
    chat.activeAt = now()
    if (!chat.title) chat.title = titleOf(text)
    this.emit({ type: 'sessions.changed', session_id: id })
    void this.play(chat, scriptFor(text, chat.profile))
    return { ok: true }
  }

  /** Stop: the turn ends where it is, kept as far as it got, as an interrupted one. */
  private interrupt(id: string) {
    if (this.running.has(id)) this.stopping.add(id)
    return { ok: true }
  }

  /** A scripted turn, streamed as the gateway streams one, then kept in the chat's rows. */
  private async play(chat: DemoChat, steps: TurnStep[]) {
    const id = chat.id
    this.running.add(id)
    const emit = (type: string, payload: Record<string, unknown> = {}) => this.emit({ type, session_id: id, payload })
    await wait(450)
    emit('message.start')
    let reply = ''
    const stopped = () => this.stopping.has(id)
    for (const step of steps) {
      if (stopped()) break
      if (step.kind === 'tool') {
        const toolId = `call-${++this.rowId}`
        emit('tool.start', { tool_id: toolId, name: step.name, context: step.context, args: step.args })
        const reports = step.progress ?? []
        for (const [i, message] of reports.entries()) {
          await wait((step.ms ?? 900) / reports.length)
          if (stopped()) break
          emit('tool.progress', { tool_id: toolId, name: step.name, progress: i + 1, total: reports.length, percent: ((i + 1) / reports.length) * 100, message })
        }
        if (!reports.length) await wait(step.ms ?? 900)
        if (stopped()) break
        emit('tool.complete', { tool_id: toolId, name: step.name, args: step.args, result: step.result, summary: step.summary, duration_s: (step.ms ?? 900) / 1000 })
        chat.rows.push({
          role: 'tool',
          name: step.name,
          context: step.context ?? null,
          args: step.args,
          text: typeof step.result === 'string' ? step.result : JSON.stringify(step.result),
          tool_call_id: toolId,
          timestamp: secs(now()),
          row_id: ++this.rowId
        })
      } else if (step.kind === 'think') {
        for (const piece of chunks(step.text)) {
          if (stopped()) break
          emit('reasoning.delta', { text: piece })
          await wait(30)
        }
      } else {
        for (const piece of chunks(step.text)) {
          if (stopped()) break
          emit('message.delta', { text: piece })
          reply += piece
          await wait(28 + Math.random() * 30)
        }
      }
    }
    const rowId = ++this.rowId
    chat.rows.push({ role: 'assistant', text: reply, timestamp: secs(now()), row_id: rowId })
    chat.activeAt = now()
    const status = stopped() ? 'interrupted' : 'complete'
    this.running.delete(id)
    this.stopping.delete(id)
    emit('message.complete', { text: reply, status, persisted_turn: { final_assistant_row_id: rowId } })
    this.emit({ type: 'sessions.changed', session_id: id })
  }
}

function lastText(chat: DemoChat): string {
  for (let i = chat.rows.length - 1; i >= 0; i--) {
    const row: DemoRow = chat.rows[i]!
    if ((row.role === 'assistant' || row.role === 'user') && row.text) return row.text.replace(/[#*_`>|-]/g, '').slice(0, 140)
  }
  return ''
}

const titleOf = (text: string) => {
  const words = text.trim().split(/\s+/).slice(0, 6).join(' ')
  return words.length < text.trim().length ? `${words}…` : words
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

/** A reply's text in the small pieces a model streams. */
function chunks(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? []
}
