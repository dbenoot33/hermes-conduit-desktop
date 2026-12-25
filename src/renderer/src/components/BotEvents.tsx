import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { language, t } from '@shared/i18n'
import { gateway, shownHostHttp } from '../gateway'
import { ask } from '../state/dialogs'
import { relativeTime } from '../state/pulseLook'
import { SummaryHost } from '../state/useStepSummaries'
import {
  newRule,
  readEventRules,
  previewEventRule,
  ruleFields,
  removeEventRule,
  isWebhookSource,
  routeSubtitle,
  routeTitle,
  ruleName,
  saveEventRule,
  sourceName,
  typedList,
  WEBHOOK,
  type EventRule,
  type EventRules,
  type EventSample,
  type PreviewOutcome,
  type Http,
  type Outcome,
  type WebhookRoute
} from '../state/connectorEvents'
import { Select } from './Select'

const OTHER = '\u0000other'

const OUTCOME_TITLES: Record<Outcome, () => string> = {
  delivered: () => t('Delivered'),
  queued: () => t('Queued'),
  held: () => t('Held (too many this hour)'),
  blocked: () => t('Blocked'),
  duplicate: () => t('Already shown'),
  failed: () => t('Not delivered')
}

/**
 * Edit Bot > Events, after the phone's BotEventsView: rules that bring email, Slack and other platforms'
 * messages the bot gets into its Bot Chat, as a notice or a turn. The plugin keeps them; a rule saves with
 * Save, so a half-typed filter never fires. Hidden where the plugin doesn't serve them.
 */
export function BotEvents({ bot, botName, host }: { bot: string; botName: string; host?: string }) {
  const contextHost = useContext(SummaryHost)
  const pageHost = host ?? (contextHost || undefined)
  // Keep drafts, samples and pending requests scoped to the dashboard that loaded them.
  return <HostEvents key={JSON.stringify([pageHost, bot])} bot={bot} botName={botName} pageHost={pageHost} />
}

function HostEvents({ bot, botName, pageHost }: { bot: string; botName: string; pageHost?: string }) {
  const http: Http = useMemo(() => {
    const send = pageHost ? shownHostHttp(pageHost) : gateway.http
    return (method, path, body) => send(method, path, body)
  }, [pageHost])
  const [rules, setRules] = useState<EventRules | null>(null)
  const [previewRevision, setPreviewRevision] = useState(0)
  const [missing, setMissing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [editing, setEditing] = useState<EventRule | null>(null)
  // Drop an older read if a newer refresh started.
  const generation = useRef(0)
  const loaded = useRef(false)

  const load = async () => {
    const mine = ++generation.current
    setLoadError(false)
    try {
      const read = await readEventRules(http, bot)
      if (generation.current === mine) {
        loaded.current = true
        setRules(read)
        setPreviewRevision(mine)
      }
    } catch (e) {
      if (generation.current !== mine) return
      // A 404 on the first read hides the section (no route on this plugin); a later one is a failed read, so
      // an open rule editor isn't thrown away.
      if ((e as { code?: unknown }).code === 404 && !loaded.current) setMissing(true)
      else setLoadError(true)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  if (missing) return null
  return (
    <section className="pset-section bot-events">
      <h2>{t('Events')}</h2>
      {!rules ? (
        loadError ? (
          <div className="pset-row">
            <span className="meta">{t('Couldn’t load the event rules.')}</span>
            <button className="secondary" onClick={() => void load()}>
              {t('Try Again')}
            </button>
          </div>
        ) : (
          <p className="meta">{t('Loading…')}</p>
        )
      ) : (
        <>
          {loadError ? <p className="error-text">{t('Couldn’t load the event rules.')}</p> : null}
          {!rules.supported ? <p className="pset-warn">{t('This Hermes can’t bring events to a Agent Chat yet. Update Hermes to use these rules.')}</p> : null}
          <p className="meta">
            {t('Bring messages that reach {bot} on email, Slack or another platform it’s connected to, and webhook or MCP events, into its Agent Chat. They’re shown as outside content, never as your words.', {
              bot: botName
            })}
          </p>
          <ul className="bot-holds-list">
            {rules.rules.map(rule =>
              editing?.id === rule.id ? null : (
                <li key={rule.id} className="bot-hold">
                  <div className="bot-hold-head">
                    <strong>{ruleName(rule)}</strong>
                    <span className="meta">{!rule.enabled ? t('Off') : rule.delivery === 'wake' ? t('Turn') : t('Notice')}</span>
                    <button className="secondary" disabled={editing !== null} onClick={() => setEditing(rule)}>
                      {t('Edit')}
                    </button>
                  </div>
                </li>
              )
            )}
          </ul>
          {editing ? (
            <RuleEditor
              key={editing.id || 'new'}
              rule={editing}
              sources={rules.sources}
              webhookRoutes={rules.webhookRoutes}
              botName={botName}
              previewRevision={previewRevision}
              onPreview={rules.supportsPreview ? (rule, sample) => previewEventRule(http, bot, rule, sample) : undefined}
              onCancel={() => setEditing(null)}
              onSave={async rule => {
                const saved = await saveEventRule(http, bot, rule)
                generation.current++
                setLoadError(false)
                setRules(saved)
                setEditing(null)
              }}
              onRemove={
                editing.id
                  ? async () => {
                      const saved = await removeEventRule(http, bot, editing.id)
                      generation.current++
                      setLoadError(false)
                      setRules(saved)
                      setEditing(null)
                    }
                  : undefined
              }
            />
          ) : (
            <button className="secondary" onClick={() => setEditing(newRule(rules.sources[0] ?? 'email'))}>
              {t('Add Rule')}
            </button>
          )}
          {/* Refresh is always there: an event sent to try a new rule shows here once it's read again. */}
          <div className="bot-hold-head">
            <h3>{t('Recent Events')}</h3>
            <span className="spacer" />
            <button className="secondary" onClick={() => void load()}>
              {t('Refresh')}
            </button>
          </div>
          {rules.log.length ? (
            <>
              <ul className="bot-holds-list">
                {rules.log.slice(0, 20).map((entry, index) => (
                  <li key={`${index}:${entry.at}`} className="bot-hold">
                    <span className={`meta bot-hold-standing ${entry.outcome === 'delivered' ? 'ok' : entry.outcome === 'queued' || entry.outcome === 'duplicate' ? '' : 'warn'}`}>
                      {OUTCOME_TITLES[entry.outcome]()} · {relativeTime(new Date(entry.at * 1000), new Date(), language())}
                    </span>
                    <span>{[entry.sender, entry.headline].filter(Boolean).join(' · ')}</span>
                    {entry.detail ? <span className="meta">{entry.detail}</span> : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </section>
  )
}

function RuleEditor({
  rule: start,
  sources: offered,
  webhookRoutes: listed,
  botName,
  onCancel,
  onSave,
  onPreview,
  previewRevision,
  onRemove
}: {
  rule: EventRule
  sources: string[]
  webhookRoutes: WebhookRoute[]
  botName: string
  onCancel: () => void
  onSave: (rule: EventRule) => Promise<void>
  onPreview?: (rule: EventRule, sample: EventSample) => Promise<PreviewOutcome>
  previewRevision: number
  onRemove?: () => Promise<void>
}) {
  const [rule, setRule] = useState(start)
  const [senders, setSenders] = useState(start.senders.join(', '))
  const [chats, setChats] = useState(start.chats.join(', '))
  const [words, setWords] = useState(start.words.join(', '))
  const [events, setEvents] = useState(start.events.join(', '))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // Other types any platform the bot's gateway serves, by Hermes' name for it (irc, google_chat).
  const [typesSource, setTypesSource] = useState(false)
  const sources = offered.includes(start.source) ? offered : [...offered, start.source]
  const change = (patch: Partial<EventRule>) => setRule(current => ({ ...current, ...patch }))
  // A route the rule names that the host no longer lists stays, so it can be taken off.
  // One row per name, whatever its case: a row's key is its name.
  const seen = new Set<string>()
  const routes = [
    ...listed,
    ...start.routes.map((name): WebhookRoute => ({ name, mcp: false, server: '', event: '', description: '', events: [] }))
  ].filter(route => !seen.has(route.name.toLowerCase()) && !!seen.add(route.name.toLowerCase()))
  const picked = (name: string) => rule.routes.some(r => r.toLowerCase() === name.toLowerCase())
  const pick = (name: string, on: boolean) =>
    change({ routes: [...rule.routes.filter(r => r.toLowerCase() !== name.toLowerCase()), ...(on ? [name] : [])] })
  const webhook = isWebhookSource(rule.source)

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setFailed(false)
    try {
      await action()
    } catch {
      setFailed(true)
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!onRemove) return
    const sure = await ask(t('Delete this rule?'), { confirm: t('Delete Rule'), destructive: true })
    if (sure) await run(onRemove)
  }

  const source = sourceName(rule.source)
  const draft = {
    ...rule,
    source: rule.source.trim().toLowerCase(),
    senders: typedList(senders),
    chats: typedList(chats),
    words: typedList(words),
    events: typedList(events)
  }
  return (
    <div className="bot-hold bot-event-editor">
      {failed ? <p className="error-text">{t('Couldn’t save that rule. Try again.')}</p> : null}
      <input type="text" placeholder={t('Name (optional)')} aria-label={t('Name (optional)')} value={rule.name} disabled={busy} onChange={e => change({ name: e.target.value })} />
      <div className="pset-row">
        <span>{t('Platform')}</span>
        <Select
          className="language-select"
          value={typesSource ? OTHER : rule.source}
          disabled={busy}
          onChange={value => {
            setTypesSource(value === OTHER)
            change({ source: value === OTHER ? '' : value })
          }}
        >
          {sources.map(s => (
            <option key={s} value={s}>
              {s === WEBHOOK ? t('Webhook or MCP Event') : sourceName(s)}
            </option>
          ))}
          <option value={OTHER}>{t('Other')}</option>
        </Select>
      </div>
      {typesSource ? (
        <input type="text" placeholder={t('Platform')} aria-label={t('Platform')} value={rule.source} disabled={busy} onChange={e => change({ source: e.target.value })} />
      ) : null}
      {webhook ? (
        <>
          {routes.length ? (
            <>
              {routes.map(route => (
                <label key={route.name} className="toggle">
                  <input type="checkbox" role="switch" checked={picked(route.name)} disabled={busy} onChange={e => pick(route.name, e.target.checked)} />
                  <span>
                    {routeTitle(route)}
                    {routeSubtitle(route) ? <span className="meta"> · {routeSubtitle(route)}</span> : null}
                  </span>
                </label>
              ))}
              <p className="meta">{t('Pick none to bring events from every route.')}</p>
            </>
          ) : (
            <p className="meta">{t('No webhook routes or MCP event subscriptions reach {bot} yet. Add one in Hermes, and it shows here.', { bot: botName })}</p>
          )}
          <input type="text" placeholder={t('Event types')} aria-label={t('Event types')} value={events} disabled={busy} onChange={e => setEvents(e.target.value)} />
          <p className="meta">{t('Separated by commas, such as Issue or pull_request. Add the action after a dot for only that: Issue.create.')}</p>
          <input type="text" placeholder={t('Words')} aria-label={t('Words')} value={words} disabled={busy} onChange={e => setWords(e.target.value)} />
          <p className="meta">{t('An event matches when it has any one of these words. Leave both empty to bring every event from the routes you picked.')}</p>
        </>
      ) : (
        <>
          <input type="text" placeholder={t('Senders')} aria-label={t('Senders')} value={senders} disabled={busy} onChange={e => setSenders(e.target.value)} />
          <p className="meta">{t('Addresses, names or ids, separated by commas. @example.com matches a whole domain.')}</p>
          <input type="text" placeholder={t('Chats or channels')} aria-label={t('Chats or channels')} value={chats} disabled={busy} onChange={e => setChats(e.target.value)} />
          <input type="text" placeholder={t('Words')} aria-label={t('Words')} value={words} disabled={busy} onChange={e => setWords(e.target.value)} />
          <p className="meta">
            {t('A message matches when it has any one of these words. Leave all three empty to bring every {source} message {bot} gets.', { source, bot: botName })}
          </p>
        </>
      )}
      <div className="pset-row">
        <span>{t('Shown As')}</span>
        <Select className="language-select" value={rule.delivery} disabled={busy} onChange={value => change({ delivery: value === 'wake' ? 'wake' : 'notice' })}>
          <option value="notice">{t('Notice')}</option>
          <option value="wake">{t('Turn')}</option>
        </Select>
      </div>
      <p className="meta">
        {rule.delivery === 'wake'
          ? t('{bot} takes a turn on it in its Agent Chat, as outside content that isn’t from you and isn’t approval to act.', { bot: botName })
          : t('A note in the Agent Chat and a notification. {bot} sees it next time you write but doesn’t answer it.', { bot: botName })}
      </p>
      <div className="pset-row">
        <span>{t('Content')}</span>
        <Select className="language-select" value={rule.content} disabled={busy} onChange={value => change({ content: value === 'full' ? 'full' : 'excerpt' })}>
          <option value="excerpt">{t('Headline and Start')}</option>
          <option value="full">{t('The Message Too')}</option>
        </Select>
      </div>
      <p className="meta">{rule.content === 'full' ? t('The headline and the message, up to 4,000 characters.') : t('The headline and the first 500 characters.')}</p>
      <label className="toggle">
        <input type="checkbox" role="switch" checked={rule.botChatOnly} disabled={busy} onChange={e => change({ botChatOnly: e.target.checked })} />
        {t('Agent Chat Only')}
      </label>
      <p className="meta">
        {webhook
          ? rule.botChatOnly
            ? t('The route’s own run doesn’t start: the event only comes to the Agent Chat.')
            : t('The route’s own run starts as usual, and the event also comes to the Agent Chat.')
          : rule.botChatOnly
            ? t('The message’s own chat doesn’t answer it: it only comes to the Agent Chat.')
            : t('The message’s own chat answers it as usual, and it also comes to the Agent Chat.')}
      </p>
      <label className="toggle">
        <input type="checkbox" role="switch" checked={rule.enabled} disabled={busy} onChange={e => change({ enabled: e.target.checked })} />
        {t('On')}
      </label>
      {onPreview && draft.source ? <EventRulePreview key={previewPaneKey(draft.source)} rule={draft} test={onPreview} disabled={busy} revision={previewRevision} /> : null}
      <div className="bot-hold-head">
        {onRemove ? (
          <button className="secondary" disabled={busy} onClick={() => void remove()}>
            {t('Delete Rule')}
          </button>
        ) : null}
        <span className="spacer" />
        <button className="secondary" disabled={busy} onClick={onCancel}>
          {t('Cancel')}
        </button>
        <button
          className="primary"
          disabled={busy || !rule.source.trim()}
          onClick={() => void run(() => onSave(draft))}
        >
          {t('Save')}
        </button>
      </div>
    </div>
  )
}

/** The Test Rule pane keeps its sample while the platform is edited (typed
 * letter by letter under Other, or picked again), and starts over only when the
 * sample's fields change shape: a webhook's route and event, or a sender and place. */
export function previewPaneKey(source: string): string {
  return isWebhookSource(source) ? 'webhook' : 'chat'
}

/** The sample as it's sent: each field trimmed, as the rule's own typed lists are,
 * and a blank one left out, so the matcher never reads spaces as a value. */
export function sentSample(sample: EventSample): EventSample {
  return Object.fromEntries(Object.entries(sample)
    .map(([field, value]) => [field, (value ?? '').trim()])
    .filter(([, value]) => value)) as EventSample
}

const PREVIEW_LABELS: Record<PreviewOutcome | 'failed', () => string> = {
  match: () => t('This rule matches.'),
  no_match: () => t('This rule does not match.'),
  shadowed: () => t('An earlier rule matches first.'),
  off: () => t('This rule is off.'),
  failed: () => t('Couldn’t test the rule.')
}

export function EventRulePreview({ rule, test, disabled, revision = 0 }: {
  rule: EventRule
  test: (rule: EventRule, sample: EventSample) => Promise<PreviewOutcome>
  disabled: boolean
  revision?: number
}) {
  const [sample, setSample] = useState<EventSample>({})
  const [testing, setTesting] = useState(false)
  const [answer, setAnswer] = useState<{ key: string; outcome: PreviewOutcome | 'failed' } | null>(null)
  const sent = sentSample(sample)
  // The server also checks earlier saved rules. A successful refresh changes
  // that context without discarding the sample or remounting the pane.
  const key = JSON.stringify([revision, rule.id, ruleFields(rule), sent])
  const field = (key: keyof EventSample, label: string) => (
    <input type="text" autoComplete="off" aria-label={label} placeholder={label}
      disabled={disabled || testing} value={sample[key] ?? ''} maxLength={200}
      onChange={e => setSample(current => ({ ...current, [key]: e.target.value }))} />
  )
  const run = async () => {
    if (testing || disabled) return
    setTesting(true)
    setAnswer(null)
    try {
      setAnswer({ key, outcome: await test(rule, sent) })
    } catch {
      setAnswer({ key, outcome: 'failed' })
    } finally {
      setTesting(false)
    }
  }
  return (
    <details className="bot-hold bot-event-editor">
      <summary>{t('Test Rule')}</summary>
      <p className="meta">{t('Use a sample. No event is sent and no rule is saved.')}</p>
      {isWebhookSource(rule.source) ? <>
        {field('route', t('Webhook or MCP Event'))}
        {field('event_type', t('Event types'))}
        {field('action', t('Event action'))}
      </> : <>
        {field('sender', t('Senders'))}
        {field('place', t('Chats or channels'))}
      </>}
      {field('headline', t('Sample headline'))}
      <textarea aria-label={t('Sample message')} placeholder={t('Sample message')} autoComplete="off"
        disabled={disabled || testing} value={sample.text ?? ''} maxLength={1_500}
        onChange={e => setSample(current => ({ ...current, text: e.target.value }))} />
      <div className="bot-hold-head">
        <button className="secondary" disabled={disabled || testing || !Object.keys(sent).length}
          onClick={() => void run()}>{testing ? t('Loading…') : t('Run Test')}</button>
        <span role="status">{answer?.key === key ? PREVIEW_LABELS[answer.outcome]() : ''}</span>
      </div>
    </details>
  )
}
