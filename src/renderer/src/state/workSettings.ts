/**
 * Edit Bot > Work, after the phone's: whether the Bot Chat hands longer
 * tasks to workstreams, what it does itself, how many run at once, how it
 * keeps them in step, the model they start on, and their safety. Read and
 * saved through the plugin's /workstreams/settings, a change at a time.
 */
import { t } from '../../../shared/i18n'

export type Policy = 'off' | 'strict' | 'lookups' | 'open'
export type Coordination = 'off' | 'ask' | 'auto'
export type Approvals = 'chats' | 'ask' | 'off'

/** A bot's hourly watch limits: helper model reads and Bot Chat wakeups. */
export interface WatchBudget {
  reads: number
  wakeups: number
}

export type WatchBudgetPreset = 'economy' | 'standard' | 'high'
export type WatchBudgetChoice = WatchBudgetPreset | 'custom'

export const WATCH_BUDGET_LIMITS = {
  reads: { min: 1, max: 240 },
  wakeups: { min: 1, max: 120 }
} as const

/** Economy 10/4, Standard 30/12 (the default), High 120/48. */
export const WATCH_BUDGET_PRESETS: Record<WatchBudgetPreset, WatchBudget> = {
  economy: { reads: 10, wakeups: 4 },
  standard: { reads: 30, wakeups: 12 },
  high: { reads: 120, wakeups: 48 }
}

/** Both limits whole numbers inside their own bounds. */
export function watchBudgetInBounds(reads: number, wakeups: number): boolean {
  return (
    Number.isInteger(reads) &&
    Number.isInteger(wakeups) &&
    reads >= WATCH_BUDGET_LIMITS.reads.min &&
    reads <= WATCH_BUDGET_LIMITS.reads.max &&
    wakeups >= WATCH_BUDGET_LIMITS.wakeups.min &&
    wakeups <= WATCH_BUDGET_LIMITS.wakeups.max
  )
}

/** A host's watch_budget: a valid full pair, or null for a missing/invalid value (a legacy host). */
export function parseWatchBudget(raw: unknown): WatchBudget | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Row
  const reads = o.reads
  const wakeups = o.wakeups
  if (typeof reads !== 'number' || typeof wakeups !== 'number' || !watchBudgetInBounds(reads, wakeups)) return null
  return { reads, wakeups }
}

/** Which preset a budget matches, or Custom. */
export function watchBudgetChoice(budget: WatchBudget): WatchBudgetChoice {
  for (const id of ['economy', 'standard', 'high'] as const) {
    const preset = WATCH_BUDGET_PRESETS[id]
    if (preset.reads === budget.reads && preset.wakeups === budget.wakeups) return id
  }
  return 'custom'
}

/** Custom inputs: whole numbers inside both bounds, or null while the text isn't one. */
export function watchBudgetFromInput(readsText: string, wakeupsText: string): WatchBudget | null {
  const reads = readsText.trim()
  const wakeups = wakeupsText.trim()
  if (!/^\d+$/.test(reads) || !/^\d+$/.test(wakeups)) return null
  const next = { reads: Number(reads), wakeups: Number(wakeups) }
  return watchBudgetInBounds(next.reads, next.wakeups) ? next : null
}

/** The body that saves a watch budget: always the exact full pair. */
export function watchBudgetBody(budget: WatchBudget): Row {
  return { watch_budget: { reads: budget.reads, wakeups: budget.wakeups } }
}

/** A workstream model; an empty `model` with a level runs the Bot Chat's model at that level. */
export interface WorkModel {
  model: string
  provider?: string
  reasoningEffort?: string
}

/** Which request a model's endpoint takes: Jev's, OpenAI's Decisions, or an ordinary chat. */
export type DecisionFormat = 'systemone' | 'decisions' | 'chat'

/** The model that decides which workstreams should hear about a finding, as the host keeps it. Its key never comes back. */
export interface DecisionModel {
  on: boolean
  provider: string
  model: string
  /** Set when it was entered by hand. */
  endpoint: string
  format?: DecisionFormat
  hasKey: boolean
  /** Nothing picked, so Hermes chooses the helper, as before there was a choice. False on a host that then has none. */
  automatic: boolean
}

/** Hermes' helper slot the model is kept in. */
export const DECISION_TASK = 'conduit_work_watch'

export interface WorkSettings {
  policy: Policy
  policies: Policy[]
  quickSteps?: number
  quickStepsChoices: number[]
  coordination?: Coordination
  /** The bot's watch limits; undefined when the host is older or sent an invalid pair. */
  watchBudget?: WatchBudget
  /** Undefined on a host that doesn't take one. */
  decision?: DecisionModel
  /** Whether the bot runs the new way of working; undefined on a plugin without the choice. */
  managedWork?: boolean
  maxRunning: number
  maxRunningLimit: number
  afterRestart: 'continue' | 'ask'
  approvals: Approvals
  chatApprovals: string
  model: WorkModel | null
  unavailable: string
}

/**
 * What the bot's helper model does now, or null where it does nothing or the host doesn't say. `decides`: it only picks
 * who hears about a finding (the new way of working, on Automatic). `reads`: it reads what workstreams report and writes
 * a note, which a model that only decides can't. The phone's BotWorkSettings.helperUse.
 */
export function helperUse(settings: WorkSettings): 'decides' | 'reads' | null {
  const { coordination, decision, managedWork } = settings
  if (settings.policy === 'off' || settings.unavailable || !decision || managedWork === undefined) return null
  if (coordination === 'auto') return !decision.on ? null : managedWork ? 'decides' : 'reads'
  return coordination === 'ask' && !managedWork ? 'reads' : null
}

/** Whether a bot with this many open workstreams could do with the tip on its helper model: one is in use and none was picked. */
export const wantsHelperTip = (settings: WorkSettings | null, openWork: number): boolean =>
  !!settings && openWork >= 2 && settings.decision?.automatic === true && helperUse(settings) !== null

type Row = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const int = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) ? v : undefined)
const POLICIES: Policy[] = ['off', 'strict', 'lookups', 'open']

function parseDecisionModel(o: Row): DecisionModel | undefined {
  const slot = o.decision_model
  if ((o.impact_route !== 'on' && o.impact_route !== 'off') || !slot || typeof slot !== 'object') return undefined
  const row = slot as Row
  const picked = str(row.model) && !['', 'auto'].includes(str(row.provider))
  const format = str(row.format)
  return {
    on: o.impact_route === 'on',
    provider: picked ? str(row.provider) : '',
    model: picked ? str(row.model) : '',
    endpoint: picked ? str(row.endpoint) : '',
    format: picked && ['systemone', 'decisions', 'chat'].includes(format) ? (format as DecisionFormat) : undefined,
    hasKey: row.has_key === true,
    automatic: !picked && row.automatic === true
  }
}

/** What a hand-entered model still needs, or '' when it can be saved. Plain http only for this computer or a private network, as the host checks again. */
export function decisionEntryProblem(entry: { model: string; endpoint: string }): string {
  if (!entry.model.trim() || !entry.endpoint.trim()) return t('Enter a model name and an endpoint.')
  let url: URL
  try {
    url = new URL(entry.endpoint.trim())
  } catch {
    return t('The endpoint is a full address, such as https://api.openai.com/v1/decisions.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return t('The endpoint is a full address, such as https://api.openai.com/v1/decisions.')
  if (url.username || url.password) return t('Put the key in its own field, not in the endpoint.')
  return ''
}

/** Whether what's sent to this dashboard can be read on the way: plain http, except to this computer or over Tailscale, which encrypts by itself. As the phone's ConnectionURLPolicy.isReadableOnTheWay. */
export function readableOnTheWay(address: string | undefined): boolean {
  let url: URL
  try {
    url = new URL(address ?? '')
  } catch {
    return false
  }
  const name = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const [a, b] = /^\d+\.\d+\.\d+\.\d+$/.test(name) ? name.split('.').map(Number) : []
  // URL writes 127.1 out in full, and an IPv4 address inside an IPv6 one in hex.
  const own = name === 'localhost' || a === 127 || name === '0.0.0.0' || name === '::1' || /^::ffff:7f[0-9a-f]{2}:/.test(name)
  const tailscale = name.endsWith('.ts.net') || (a === 100 && b! >= 64 && b! <= 127) || name.startsWith('fd7a:115c:a1e0:')
  return url.protocol === 'http:' && !own && !tailscale
}

export function decisionFormatCaption(format: DecisionFormat | undefined): string {
  switch (format) {
    case 'systemone':
    case 'decisions':
      return t('A decision model: it picks from fixed answers and says how sure it is.')
    case 'chat':
      return t('An ordinary model: it works as the helper, without saying how sure it is.')
    default:
      return ''
  }
}

/** The Test button's answer in words, from the host's short codes. */
export function decisionTestResult(raw: unknown): { works: boolean; text: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Row
  if (o.works === true) return { works: true, text: str(o.model) ? t('It works: {model} answered.', { model: str(o.model) }) : t('It works: the helper model answered.') }
  const why = str(o.why)
  const known: Record<string, string> = {
    'no-model-picked': t('Choose a model first.'),
    'provider-unknown': t('Hermes doesn’t know this provider.'),
    'endpoint-not-allowed': t('That endpoint isn’t allowed. Use https, or http only on your own network.'),
    'no-key': t('Hermes has no key for this provider.'),
    'key-not-readable': t('The saved key can’t be read. Enter it again.'),
    'plan-used-up': t('The OpenCode Go plan has almost nothing left for now.'),
    'model-not-resolved': t('Hermes couldn’t set this model up.'),
    'answer-not-understood': t('It answered, but not in a way CollaborativeIA understands. Check that the endpoint fits the model.'),
    'timed-out': t('It took too long to answer.'),
    'http-401': t('The provider refused the key.'),
    'http-403': t('The provider refused the key.'),
    'http-404': t('Nothing at that endpoint, or no model by that name.'),
    'http-429': t('The provider is limiting requests. Try again later.')
  }
  return { works: false, text: known[why] ?? t('Couldn’t reach the model.') }
}

export function parseWorkSettings(raw: unknown): WorkSettings {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Row
  const policies = (Array.isArray(o.policies) ? o.policies : []).filter((p): p is Policy => POLICIES.includes(p as Policy))
  const model = o.workstream_model && typeof o.workstream_model === 'object' ? (o.workstream_model as Row) : null
  const coordination = str(o.coordination)
  return {
    policy: POLICIES.includes(o.policy as Policy) ? (o.policy as Policy) : 'lookups',
    policies,
    quickSteps: int(o.quick_steps),
    quickStepsChoices: (Array.isArray(o.quick_steps_choices) ? o.quick_steps_choices : []).filter((n): n is number => Number.isInteger(n) && (n as number) > 0),
    coordination: ['off', 'ask', 'auto'].includes(coordination) ? (coordination as Coordination) : undefined,
    watchBudget: parseWatchBudget(o.watch_budget) ?? undefined,
    decision: parseDecisionModel(o),
    managedWork: o.managed_work === 'on' ? true : o.managed_work === 'off' ? false : undefined,
    maxRunning: Math.max(1, int(o.max_running) ?? 3),
    maxRunningLimit: Math.max(1, int(o.max_running_limit) ?? 8),
    afterRestart: o.after_restart === 'ask' ? 'ask' : 'continue',
    approvals: o.workstream_approvals === 'ask' || o.workstream_approvals === 'off' ? (o.workstream_approvals as Approvals) : 'chats',
    chatApprovals: str(o.chat_approvals),
    model:
      model && (str(model.model) || str(model.reasoning_effort))
        ? {
            model: str(model.model),
            provider: (str(model.model) && str(model.provider)) || undefined,
            reasoningEffort: str(model.reasoning_effort) || undefined
          }
        : null,
    unavailable: str(o.unavailable)
  }
}

/** What the Bot Chat may do itself, by what the user notices; Everything Here only where the plugin takes it. */
export function policyChoices(settings: WorkSettings): { id: Policy; title: string }[] {
  const choices: { id: Policy; title: string }[] = [{ id: 'lookups', title: t('Quick Things Here') }]
  if (settings.policies.includes('open') || settings.policy === 'open') choices.push({ id: 'open', title: t('Everything Here') })
  choices.push({ id: 'strict', title: t('Only Coordinates') })
  return choices
}

/** The step counts the plugin takes, with the bot's own when it isn't one of them. */
export function quickStepsChoices(settings: WorkSettings): number[] {
  const counts = [...settings.quickStepsChoices]
  if (settings.quickSteps !== undefined && !counts.includes(settings.quickSteps)) counts.push(settings.quickSteps)
  return counts.sort((a, b) => a - b)
}

export function policyCaption(policy: Policy, bot: string): string {
  switch (policy) {
    case 'open':
      return t('{agent} does everything in its Agent Chat, and runs work in the background only when you ask or it’s clearly long. The chat is busy while it works.',
        { bot }
      )
    case 'strict':
      return t('Everything but cards, maps, notifications, memories and its questions to you runs in the background, so its Agent Chat is always free to talk.')
    default:
      return t('{agent} answers and does quick things in its Agent Chat. Anything that takes longer runs in the background, and you’re told there when it’s done.',
        { bot }
      )
  }
}

export function coordinationCaption(coordination: Coordination, bot: string): string {
  switch (coordination) {
    case 'ask':
      return t('{agent} follows what each workstream finds and changes. When one affects another, it tells you what it recommends and asks before it starts, stops or redirects work.',
        { bot }
      )
    case 'auto':
      return t('{agent} keeps its workstreams in step on its own. When one affects another, it can start, stop or redirect work, and tells you in a line when it did.',
        { bot }
      )
    default:
      return t('{agent} only passes on what its workstreams report.', { agent: bot })
  }
}

export function approvalsCaption(settings: WorkSettings, bot: string): string {
  const off = settings.chatApprovals === 'off'
  switch (settings.approvals) {
    case 'chats':
      return off
        ? t('Approvals are off for this agent in Hermes, so its chats and workstreams run without asking.')
        : t('Workstreams ask for approval as this agent’s chats do in Hermes.')
    case 'ask':
      return off
        ? t('Approvals are off for this agent in Hermes, so no approval card comes. Its workstreams are told to wait for your own go-ahead before a step that can’t be undone.'
          )
        : t('Before a step that can’t be undone, workstreams wait for your own go-ahead, never {agent}’s alone.', { agent: bot })
    default:
      return t('Workstreams run commands without asking for approval. Commands Hermes never runs stay blocked.')
  }
}

/** The body that saves a workstream model pick: null for the Bot Chat's own, a level alone for the Bot Chat's model at it. */
export function modelBody(pick: WorkModel | null): Row | null {
  if (!pick || (!pick.model && !pick.reasoningEffort)) return null
  return {
    ...(pick.model ? { model: pick.model } : {}),
    ...(pick.model && pick.provider ? { provider: pick.provider } : {}),
    ...(pick.reasoningEffort ? { reasoning_effort: pick.reasoningEffort } : {})
  }
}

/** The Workstream Model's chooser value: '' while it follows the Bot Chat's model. */
export const workModelValue = (current: WorkModel | null) => (current?.model ? `${current.provider ?? ''}\n${current.model}` : '')

/** A model picked ('' for Same as Bot Chat), keeping the level picked for the last one. */
export function withWorkModel(current: WorkModel | null, provider: string, model: string): WorkModel | null {
  const reasoningEffort = current?.reasoningEffort
  if (!model && !reasoningEffort) return null
  return { model, provider: (model && provider) || undefined, reasoningEffort }
}

/** A level picked ('' for the model's default), on the model picked or the Bot Chat's. */
export function withWorkReasoning(current: WorkModel | null, level: string): WorkModel | null {
  if (!current?.model && !level) return null
  return { model: current?.model ?? '', provider: current?.provider, reasoningEffort: level || undefined }
}
