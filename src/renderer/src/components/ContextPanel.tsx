import { useEffect, useRef, useState } from 'react'
import { gateway } from '../gateway'
import { locale, t } from '@shared/i18n'
import { cacheHitPercent, contextBaselinePath, money, parseBreakdown, parseSessionUsage, sessionUsagePath, type ContextBreakdown, type SessionUsage } from '../state/context'
import { replySpeedLabel } from '../state/replySpeeds'
import type { OpenChat } from '../state/useChat'
import { Icon } from './icons'
import { promptCacheClock } from '../state/promptCache'
import { usePromptCacheState } from '../state/usePromptCache'
import { PANEL_FRESH_MS, usePlanLimits } from '../state/planLimits'
import { quotaLine, quotaSummary, type ProviderQuota } from '../state/usage'
import { ProviderLogo } from './ProviderLogo'
import { Quota } from './QuotaView'

interface Props {
  chat: OpenChat
  profile?: string
  /** Whether a reply is running: Hermes refuses a compression mid-turn. */
  running: boolean
  onClose: () => void
  /** Runs /compress in the chat, as the typed command does. */
  onCompress: () => void
  /** Opens Settings > Usage; without it Plan limits has no All usage link (a chat's own window). */
  onAllUsage?: () => void
  /** The chat compresses now: Compress Now waits for it, as on the phone. */
  compressing?: boolean
}

type UsageReadout = { kind: 'loading' } | { kind: 'loaded'; usage: SessionUsage } | { kind: 'empty' } | { kind: 'update' } | { kind: 'failed' }

const count = (value: number) => value.toLocaleString(locale())

/**
 * The phone's Context sheet: how full the chat's window is and what fills
 * it, Compress Now, the plan limits of the chat's provider and the others
 * (hermes-conduit issue 3847), and the chat's tokens and cost. Esc or a
 * click outside closes it.
 */
export function ContextPanel({ chat, profile, running, onClose, onCompress, onAllUsage, compressing }: Props) {
  const [breakdown, setBreakdown] = useState<ContextBreakdown | null>(null)
  const [usage, setUsage] = useState<UsageReadout>({ kind: 'loading' })
  const panel = useRef<HTMLDivElement>(null)
  // Opened to look, so a quota older than half a minute is read again.
  const plan = usePlanLimits(profile, chat.provider, 'panel', PANEL_FRESH_MS)

  useEffect(() => {
    let live = true
    // What another chat, model or draft read isn't this one's.
    setBreakdown(null)
    setUsage({ kind: 'loading' })
    // A new chat before its first message: the plugin's measure of what it starts with (context.ts).
    const read = chat.liveId
      ? gateway.rpc('session.context_breakdown', { session_id: chat.liveId, ...(chat.profile ? { profile: chat.profile } : {}) })
      : chat.storedId
        ? null
        : gateway.http('GET', contextBaselinePath(profile, chat.model, chat.provider))
    read?.then(raw => live && setBreakdown(parseBreakdown(raw))).catch(() => undefined)
    const id = chat.storedId ?? chat.liveId
    if (id) {
      gateway
        .http('GET', sessionUsagePath(id, profile))
        .then(raw => live && setUsage({ kind: 'loaded', usage: parseSessionUsage(raw) }))
        .catch(e => {
          if (!live) return
          const code = (e as { code?: unknown }).code
          const text = e instanceof Error ? e.message : String(e)
          // The plugin's answer for a chat with no row yet; any other 404 is an older plugin.
          setUsage(code === 404 ? (/^session not found$/i.test(text.trim()) ? { kind: 'empty' } : { kind: 'update' }) : { kind: 'failed' })
        })
    } else {
      setUsage({ kind: 'empty' })
    }
    return () => {
      live = false
    }
  }, [chat.liveId, chat.storedId, chat.model, chat.provider, chat.context === undefined, profile])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (panel.current && !panel.current.contains(target) && !target.closest?.('.context-chip[aria-haspopup]')) onClose()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [onClose])

  // The breakdown is Hermes' full accounting, as the phone takes it; the live tick until it's read.
  const window_ = breakdown?.window ?? chat.context ?? null
  const capacity = Math.max(window_?.max ?? 0, breakdown?.window?.max ?? 0)
  const shown = (breakdown?.categories ?? []).filter(c => c.tokens > 0)
  const filled = shown.reduce((sum, c) => sum + c.tokens, 0)
  const total = Math.max(capacity, filled, 1)
  const free = capacity > filled ? capacity - filled : 0
  const percent = Math.round(window_?.percent ?? 0)
  const used = window_?.used ?? 0
  // The chat's prompt split, as the plugin reported it: null while nothing was cached or read.
  const sessionCacheHit = usage.kind === 'loaded'
    ? cacheHitPercent(usage.usage.cacheRead, usage.usage.input + usage.usage.cacheRead + usage.usage.cacheWrite)
    : null

  return (
    <div className="model-picker context-panel" role="dialog" aria-label={t('Context')} ref={panel}>
      <div className="model-card-bar context-bar-title">
        <span className="model-card-title">{t('Context')}</span>
        <button className="staged-remove" aria-label={t('Close')} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <div className="context-body">
        {/* Desktop issue 1158, layout A: how full the window is says itself first, the prompt cache a pill under it (from layout B). */}
        <div className="context-hero">
          {/* A window Hermes hasn't said is unknown, never 0%. */}
          <strong className="context-percent">{window_ ? `${percent}%` : '—'}</strong>
          <div className="context-hero-text">
            <span>{t('of the window is used')}</span>
            {window_ ? <span className="meta">{capacity ? t('{used} of {capacity} tokens', { used: count(used), capacity: count(capacity) }) : t('{count} tokens', { count: count(used) })}</span> : null}
            <PromptCachePill warmUntil={chat.cacheWarmUntil} />
          </div>
        </div>
        <div className="context-meter">
          <div className="context-bar" role="img" aria-label={window_ ? `${t('Window usage')}: ${percent}%` : t('Window usage')}>
            {shown.length ? (
              shown.map(c => <span key={c.id} style={{ width: `max(${(c.tokens / total) * 100}%, 2px)`, background: c.color }} title={`${c.label}: ${count(c.tokens)}`} />)
            ) : (
              <span style={{ width: `${Math.min(100, window_?.percent ?? 0)}%`, background: 'var(--accent)' }} />
            )}
          </div>
          {shown.length ? (
            <div className="context-legend" role="group" aria-label={t('Breakdown')}>
              {shown.map(c => (
                <div key={c.id} className="context-row">
                  <span className="context-dot" style={{ background: c.color }} />
                  <span className="context-row-label">{c.label}</span>
                  <span className="context-row-count">{count(c.tokens)}</span>
                </div>
              ))}
              {capacity ? (
                <div className="context-row">
                  <span className="context-dot free" />
                  <span className="context-row-label">{t('Free')}</span>
                  <span className="context-row-count">{count(free)}</span>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="context-compress">
          <button
            className="secondary"
            disabled={running || compressing || !chat.liveId}
            onClick={() => {
              onClose()
              onCompress()
            }}
          >
            {t('Compress Now')}
          </button>
          <span className="meta">{t('Summarizes older messages so the chat has room again. The chat and its memory stay.')}</span>
        </div>
        {(plan.inUse && quotaSummary(plan.inUse, plan.now)) || plan.others.some(quota => quotaSummary(quota, plan.now)) ? (
          <PlanLimits inUse={plan.inUse} others={plan.others} now={plan.now} onAllUsage={onAllUsage} />
        ) : null}
        <section className="job-section">
          <h3>{t('Usage')}</h3>
          {usage.kind === 'loading' ? <span className="meta">{t('Loading…')}</span> : null}
          {usage.kind === 'empty' ? <span className="meta">{t('Nothing has run in this chat yet.')}</span> : null}
          {usage.kind === 'update' ? <span className="meta">{t("Update the CollaborativeIA plugin on this host to see this chat's tokens and cost.")}</span> : null}
          {usage.kind === 'failed' ? <span className="meta">{t("Couldn't load this chat's usage.")}</span> : null}
          {usage.kind === 'loaded' ? (
            <>
              <div className="usage-tiles">
                <UsageTile label={t('Input')} value={count(usage.usage.input)} />
                <UsageTile label={t('Output')} value={count(usage.usage.output)} />
                {usage.usage.cacheRead ? <UsageTile label={t('Cache reads')} value={count(usage.usage.cacheRead)} /> : null}
                {usage.usage.cacheWrite ? <UsageTile label={t('Cache writes')} value={count(usage.usage.cacheWrite)} /> : null}
                {usage.usage.reasoning ? <UsageTile label={t('Reasoning')} value={count(usage.usage.reasoning)} /> : null}
                {sessionCacheHit !== null ? (
                  <UsageTile label={t('Cache hit')} value={`${sessionCacheHit}%`} />
                ) : null}
                <UsageTile label={usage.usage.costStatus === 'estimated' ? t('Estimated cost') : t('Cost')} value={costText(usage.usage)} cost />
                <UsageTile label={t('API calls')} value={count(usage.usage.apiCalls)} />
              </div>
              {usage.usage.lastTurn ? (
                <details className="usage-last-turn">
                  <summary>{t('Last reply')}</summary>
                  <div className="usage-tiles">
                    {usage.usage.lastTurn.tokensPerSecond !== null ? (
                      <UsageTile label={t('Reply speed')} value={replySpeedLabel(usage.usage.lastTurn.tokensPerSecond)} />
                    ) : null}
                    {usage.usage.lastTurn.ttftSeconds !== null ? (
                      <UsageTile label={t('First token')} value={secondsLabel(usage.usage.lastTurn.ttftSeconds)} />
                    ) : null}
                    {usage.usage.lastTurn.cacheHitPercent !== null ? (
                      <UsageTile label={t('Cache hit')} value={`${usage.usage.lastTurn.cacheHitPercent}%`} />
                    ) : null}
                    {usage.usage.lastTurn.cacheRead ? <UsageTile label={t('Cache reads')} value={count(usage.usage.lastTurn.cacheRead)} /> : null}
                    {usage.usage.lastTurn.cacheWrite ? <UsageTile label={t('Cache writes')} value={count(usage.usage.lastTurn.cacheWrite)} /> : null}
                    {usage.usage.lastTurn.inputReported ? <UsageTile label={t('Input')} value={count(usage.usage.lastTurn.input)} /> : null}
                    {usage.usage.lastTurn.output ? <UsageTile label={t('Output')} value={count(usage.usage.lastTurn.output)} /> : null}
                    {usage.usage.lastTurn.reasoning ? <UsageTile label={t('Reasoning')} value={count(usage.usage.lastTurn.reasoning)} /> : null}
                  </div>
                </details>
              ) : null}
              {usage.usage.compressions || usage.usage.subagentRuns ? <span className="meta">{t("Includes the chat's compressions and the agents it started.")}</span> : null}
            </>
          ) : null}
        </section>
      </div>
    </div>
  )
}

/** One of the chat's numbers as a tile; the cost tinted, so it's found at a glance. */
function UsageTile({ label, value, cost }: { label: string; value: string; cost?: boolean }) {
  return (
    <div className={`usage-tile${cost ? ' cost' : ''}`}>
      <span className="usage-tile-label">{label}</span>
      <span className="usage-tile-value">{value}</span>
    </div>
  )
}

/**
 * The chat's provider with each of its windows, then every other provider
 * that reports a quota on one line, as its model list row says it; Settings
 * > Usage has the rest. Only providers that report one are drawn.
 */
function PlanLimits({ inUse, others, now, onAllUsage }: { inUse: ProviderQuota | null; others: ProviderQuota[]; now: number; onAllUsage?: () => void }) {
  const language = locale()
  return (
    <section className="job-section plan-limits">
      <h3>{t('Plan limits')}</h3>
      {inUse && quotaSummary(inUse, now) ? (
        <div className="plan-limits-in-use">
          <Quota quota={inUse} language={language} now={now} />
          <span className="meta">{t('In this chat')}</span>
        </div>
      ) : null}
      {others.map(quota => {
        const summary = quotaSummary(quota, now)
        if (!summary) return null
        const line = quotaLine(summary, now)
        return (
          <div key={quota.slug} className="plan-limits-row">
            <ProviderLogo slug={quota.slug} title={quota.title} />
            <span className="plan-limits-name">{quota.title}</span>
            {line ? <span className={`provider-header-quota ${line.tone}`}>{line.text}</span> : null}
          </div>
        )
      })}
      {onAllUsage ? (
        <button className="link-button plan-limits-all" onClick={onAllUsage}>
          {t('All usage')}
        </button>
      ) : null}
    </section>
  )
}

/** The prompt cache's state as a pill under the window's numbers, as the composer's chip has it, with when it goes cold; nothing while it's unknown. */
function PromptCachePill({ warmUntil }: { warmUntil?: number }) {
  const { live, timeLeft } = usePromptCacheState(warmUntil)
  if (live === undefined || warmUntil === undefined) return null
  return (
    <span
      className={`context-cache-pill${live ? ' live' : ''}`}
      title={live ? t('Your next message reuses the cached prompt, so it costs less and starts faster.') : t('Your next message processes the whole prompt again.')}
    >
      <span className="context-cache-dot" aria-hidden="true" />
      {live ? t('Prompt cache live · {time} left (until {clock})', { time: timeLeft ?? '', clock: promptCacheClock(warmUntil) }) : t('Prompt cache cold')}
    </span>
  )
}

/** A wait in seconds: "0.4 s", "2.5 s", whole past ten, as Hermes timed the first chunk; a positive wait below what
 * three decimals show reads "<0.001 s", never as zero. */
function secondsLabel(value: number): string {
  if (value > 0 && value < 0.0005) {
    const floor = new Intl.NumberFormat(locale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(0.001)
    return t('{count} s', { count: `<${floor}` })
  }
  const amount = new Intl.NumberFormat(locale(), { minimumFractionDigits: value < 10 ? 1 : 0, maximumFractionDigits: value < 0.1 ? 3 : value < 10 ? 1 : 0 }).format(value)
  return t('{count} s', { count: amount })
}

function costText(usage: SessionUsage): string {
  switch (usage.costStatus) {
    case 'unknown':
      return t('Not reported by this host')
    case 'included':
      return t('Included in your plan')
    case 'partial':
      return usage.costUSD === null ? t('Not reported by this host') : t('At least {amount}', { amount: money(usage.costUSD, locale()) })
    default:
      return usage.costUSD === null ? t('Not reported by this host') : money(usage.costUSD, locale())
  }
}
