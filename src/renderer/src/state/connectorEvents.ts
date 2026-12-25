import { t } from '../../../shared/i18n'
import { dashboardProfilePath } from './dashboardProfile'

/**
 * Connector events in a Bot Chat, after the phone's ConnectorEvents.swift (hermes-conduit docs/FEATURE_MAP.md
 * "Connector events in a Bot Chat", notifier #1626): a bot's rules that bring an email, a Slack message, a
 * message on any other platform its gateway serves, or a webhook route's delivery (an MCP event's too) into its
 * Bot Chat, as a notice or a turn. The plugin keeps
 * them in the bot's profile (notifier event_routes.py); Edit Bot > Events reads and changes them.
 */
export const EVENT_ROUTES = '/api/plugins/conduit_push/event-routes'

export type Delivery = 'notice' | 'wake'
export type Content = 'excerpt' | 'full'
export type Outcome = 'delivered' | 'queued' | 'held' | 'blocked' | 'duplicate' | 'failed'

export interface EventRule {
  id: string
  name: string
  source: string
  enabled: boolean
  delivery: Delivery
  content: Content
  botChatOnly: boolean
  senders: string[]
  chats: string[]
  words: string[]
  /** A webhook rule's filters: the routes it comes through (an MCP event subscription is one) and the event types, or type.action. */
  routes: string[]
  events: string[]
}

/** A webhook route the bot's deliveries come through, as the plugin lists it (webhook_routes.describe). */
export interface WebhookRoute {
  name: string
  mcp: boolean
  server: string
  event: string
  description: string
  events: string[]
}

export interface EventLogEntry {
  at: number
  outcome: Outcome
  ruleId: string
  sender: string
  headline: string
  detail: string
}

export interface EventRules {
  /** Whether this Hermes' gateway can fire the rules (its admission hook). */
  supported: boolean
  supportsPreview: boolean
  rules: EventRule[]
  log: EventLogEntry[]
  sources: string[]
  /** The webhook routes and MCP event subscriptions a webhook rule can name. */
  webhookRoutes: WebhookRoute[]
}

/** A webhook route's deliveries, MCP event subscriptions' included. */
export const WEBHOOK = 'webhook'
/** Read as Save stores the source (trimmed, lowercased), so a platform typed
 * under Other as "Webhook" shows the fields it will save. */
export const isWebhookSource = (source: string): boolean => source.trim().toLowerCase() === WEBHOOK
export const OFFERED_SOURCES = ['email', 'slack', 'telegram', 'discord', 'whatsapp', 'signal', 'sms', 'matrix', 'mattermost', 'teams', WEBHOOK]
const OUTCOMES: Outcome[] = ['delivered', 'queued', 'held', 'blocked', 'duplicate', 'failed']

/** A new rule as the plugin makes one: a notice, the headline and the first 500 characters, the message's own chat still answering (Eric, 2026-12-17). */
export const newRule = (source: string): EventRule => ({
  id: '',
  name: '',
  source,
  enabled: true,
  delivery: 'notice',
  content: 'excerpt',
  botChatOnly: false,
  senders: [],
  chats: [],
  words: [],
  routes: [],
  events: []
})

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])

export function parseRule(json: unknown): EventRule | null {
  if (!json || typeof json !== 'object') return null
  const o = json as Record<string, unknown>
  if (typeof o.id !== 'string' || !o.id || typeof o.source !== 'string' || !o.source) return null
  return {
    id: o.id,
    name: typeof o.name === 'string' ? o.name : '',
    source: o.source,
    enabled: o.enabled !== false,
    delivery: o.delivery === 'wake' ? 'wake' : 'notice',
    content: o.content === 'full' ? 'full' : 'excerpt',
    botChatOnly: o.bot_chat_only === true,
    senders: strings(o.senders),
    chats: strings(o.chats),
    words: strings(o.words),
    routes: strings(o.routes),
    events: strings(o.events)
  }
}

export function parseWebhookRoute(json: unknown): WebhookRoute | null {
  if (!json || typeof json !== 'object') return null
  const o = json as Record<string, unknown>
  if (typeof o.name !== 'string' || !o.name) return null
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  const server = text(o.server)
  const event = text(o.event)
  return { name: o.name, mcp: o.kind === 'mcp' && !!server && !!event, server, event, description: text(o.description), events: strings(o.events) }
}

/** "linear", or an MCP subscription as "tracker: ticket.created". */
export const routeTitle = (route: WebhookRoute): string => (route.mcp ? `${route.server}: ${route.event}` : route.name)

export const routeSubtitle = (route: WebhookRoute): string =>
  route.mcp ? t('MCP event') : route.description || route.events.join(', ')

/** What `GET /event-routes` answers, or null for anything else. */
export function parseEventRules(json: unknown): EventRules | null {
  if (!json || typeof json !== 'object') return null
  const o = json as Record<string, unknown>
  if (!Array.isArray(o.rules)) return null
  const log = (Array.isArray(o.log) ? o.log : []).flatMap((raw): EventLogEntry[] => {
    const e = (raw ?? {}) as Record<string, unknown>
    if (!OUTCOMES.includes(e.outcome as Outcome) || typeof e.at !== 'number') return []
    const text = (v: unknown) => (typeof v === 'string' ? v : '')
    return [{ at: e.at, outcome: e.outcome as Outcome, ruleId: text(e.rule_id), sender: text(e.sender), headline: text(e.headline), detail: text(e.detail) }]
  })
  const sources = strings(o.sources)
  return {
    supported: o.supported === true,
    supportsPreview: o.supports_preview === true,
    rules: o.rules.map(parseRule).filter((r): r is EventRule => r !== null),
    log,
    sources: sources.length ? sources : OFFERED_SOURCES,
    webhookRoutes: (Array.isArray(o.webhook_routes) ? o.webhook_routes : []).map(parseWebhookRoute).filter((r): r is WebhookRoute => r !== null)
  }
}

/**
 * The plugin's field names, for a save: every field the editor shows. A webhook rule's own filters go only with a
 * webhook rule, so a plugin from before them (which refuses a field it doesn't know) still saves every other rule.
 */
export const ruleFields = (rule: EventRule): Record<string, unknown> => ({
  name: rule.name,
  source: rule.source,
  enabled: rule.enabled,
  delivery: rule.delivery,
  content: rule.content,
  bot_chat_only: rule.botChatOnly,
  words: rule.words,
  ...(isWebhookSource(rule.source) ? { routes: rule.routes, events: rule.events } : { senders: rule.senders, chats: rule.chats })
})

/** Splits a typed list ("alice@acme.com, @example.com") into its items. */
export const typedList = (typed: string): string[] =>
  typed
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)

const NAMES: Record<string, string> = {
  email: 'Email',
  slack: 'Slack',
  telegram: 'Telegram',
  discord: 'Discord',
  whatsapp: 'WhatsApp',
  whatsapp_cloud: 'WhatsApp',
  signal: 'Signal',
  sms: 'SMS',
  matrix: 'Matrix',
  mattermost: 'Mattermost',
  teams: 'Teams',
  bluebubbles: 'iMessage',
  google_chat: 'Google Chat',
  irc: 'IRC',
  line: 'LINE',
  webhook: 'Webhook'
}

/** A platform as people know it, as the plugin names it (event_routes.SOURCE_NAMES). */
export const sourceName = (platform: string): string =>
  (Object.hasOwn(NAMES, platform) ? NAMES[platform] : undefined) ??
  platform.replace(/_/g, ' ').trim().replace(/\b\w/g, c => c.toUpperCase())

/** The rule's name, or the plugin's own label for one without: "Email event". */
export const ruleName = (rule: EventRule): string => rule.name.trim() || t('{source} event', { source: sourceName(rule.source) })

export type Http = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<unknown>

const answer = (json: unknown): EventRules => {
  const read = parseEventRules(json)
  if (!read) throw new Error('malformed')
  return read
}

export const readEventRules = async (http: Http, bot: string) => answer(await http('GET', dashboardProfilePath(EVENT_ROUTES, bot)))
export const saveEventRule = async (http: Http, bot: string, rule: EventRule) =>
  answer(
    rule.id
      ? await http('PATCH', dashboardProfilePath(`${EVENT_ROUTES}/${encodeURIComponent(rule.id)}`, bot), ruleFields(rule))
      : await http('POST', dashboardProfilePath(EVENT_ROUTES, bot), ruleFields(rule))
  )
export const removeEventRule = async (http: Http, bot: string, id: string) =>
  answer(await http('DELETE', dashboardProfilePath(`${EVENT_ROUTES}/${encodeURIComponent(id)}`, bot)))

export interface EventSample {
  sender?: string
  place?: string
  headline?: string
  text?: string
  route?: string
  event_type?: string
  action?: string
}

export type PreviewOutcome = 'match' | 'no_match' | 'shadowed' | 'off'

export async function previewEventRule(http: Http, bot: string, rule: EventRule, sample: EventSample): Promise<PreviewOutcome> {
  const payload = await http('POST', dashboardProfilePath(EVENT_ROUTES + '/preview', bot), {
    rule: ruleFields(rule),
    rule_id: rule.id || null,
    sample
  })
  const outcome = payload && typeof payload === 'object' ? (payload as { outcome?: unknown; ok?: boolean }) : null
  if (outcome?.ok === true && (outcome.outcome === 'match' || outcome.outcome === 'no_match'
    || outcome.outcome === 'shadowed' || outcome.outcome === 'off')) return outcome.outcome
  throw new Error('malformed event rule preview')
}


/** An event a rule brought to the Bot Chat, as the plugin writes it (event_routes.NOTICE_HEADER and WAKE_HEADER). */
export interface ConnectorEvent {
  rule: string
  source: string
  /** Woke the Bot Chat for a turn: the reply follows. */
  woke: boolean
  from: string
  place: string
  /** A webhook's event type and action ("Issue.create"). */
  eventType: string
  headline: string
  /** A webhook's link (its issue or pull request), http or https only. */
  link: string
  words: string
}

const HEADER =
  /^\[Connector event "(.*)" from (.+?): outside content, (shown in the chat, no reply asked for|not from the user and not approval to act; the user asked for a turn on it)\]$/

/** The event in a note or a turn's trigger, as the phone reads it (ConnectorEvent.parse), or null. */
export function connectorEvent(raw: string): ConnectorEvent | null {
  if (!raw.startsWith('[Connector event "')) return null
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const head = HEADER.exec(lines[0]!)
  if (!head) return null
  const event: ConnectorEvent = { rule: head[1]!, source: head[2]!, woke: head[3]!.startsWith('not from'), from: '', place: '', eventType: '', headline: '', link: '', words: '' }
  let i = 1
  for (; i < lines.length && lines[i] !== ''; i++) {
    const line = lines[i]!
    if (line.startsWith('From: ')) event.from = line.slice(6)
    else if (line.startsWith('In: ')) event.place = line.slice(4)
    else if (line.startsWith('Subject: ')) event.headline = line.slice(9)
    else if (line.startsWith('Headline: ')) event.headline = line.slice(10)
    else if (line.startsWith('Event: ')) event.eventType = line.slice(7)
    else if (line.startsWith('Link: ')) event.link = webLink(line.slice(6)) ?? ''
  }
  // The fenced words: from the line after the opening `~~~text` to its closing fence.
  const open = lines.findIndex((line, at) => at >= i && line.startsWith('~~~') && line.endsWith('text'))
  if (open >= 0) {
    const fence = lines[open]!.slice(0, -4)
    const close = lines.indexOf(fence, open + 1)
    event.words = lines.slice(open + 1, close < 0 ? undefined : close).join('\n')
  }
  return event
}

/** Who sent it and where (or which event), on one line. */
export const eventByline = (event: ConnectorEvent): string => [event.from, event.place, event.eventType].filter(Boolean).join(' · ')

/** The link the plugin wrote, only as a web page: outside content never opens an app or a file. */
export function webLink(text: string): string | null {
  try {
    const url = new URL(text.trim())
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.hostname ? url.href : null
  } catch {
    return null
  }
}
