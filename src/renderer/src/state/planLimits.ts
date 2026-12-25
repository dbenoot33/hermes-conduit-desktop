/**
 * Plan limits beside the chat (hermes-conduit issue 3847, desktop 456):
 * the provider quota Settings > Usage shows, one click from the message
 * box. The Context panel the ring opens draws the chat's provider first with
 * each window, then every other provider that reports one on a line; the
 * ring carries a dot when the chat's provider is under a fifth left (orange)
 * or limited (red). The same `model.options` answer as Settings > Usage,
 * kept under the same name, so a read on either serves both.
 *
 * Read on the chat's open, its provider's change and a reply's end, at most
 * every five minutes (a provider's quota check can be rate-limited on the
 * host); the panel's open reads one older than half a minute.
 */
import { useEffect, useState } from 'react'
import { gateway } from '../gateway'
import { answerKeeper, keptAnswer, keptAt, keptAnswersHost } from './keptAnswers'
import { nextQuotaReset, parseQuotas, quotaLine, quotaSummary, type ProviderQuota } from './usage'

/** Where the quotas' `model.options` answer is kept: an RPC, so a name of its own. Settings > Usage keeps it here too. */
export const quotasKey = (profile?: string) => `rpc:model.options:quotas:${profile || 'default'}`

/** The ring's reads: no more often than this. */
export const RING_FRESH_MS = 5 * 60_000
/** The panel's: it's opened to look, so a read older than this goes again. */
export const PANEL_FRESH_MS = 30_000

/** The params Settings > Usage asks with: only the providers the profile set up. */
export function quotasParams(profile?: string): Record<string, unknown> {
  const params: Record<string, unknown> = { explicit_only: true }
  if (profile && profile !== 'default') params.profile = profile
  return params
}

const inFlight = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

/** Tell every ring and panel a new answer is kept. */
export function notePlanLimitsRead(): void {
  for (const listener of listeners) listener()
}

/**
 * Reads the profile's quota unless one kept is fresher than `freshMs`; one read
 * at a time per dashboard and profile. A failed read keeps the last answer.
 */
export function readPlanLimits(profile: string | undefined, freshMs: number): Promise<void> {
  // No dashboard to keep it for (a window before it knows its host): nothing it read could be kept or drawn.
  if (!keptAnswersHost()) return Promise.resolve()
  const key = quotasKey(profile)
  const at = keptAt(key)
  if (at !== null && Date.now() - at < freshMs) return Promise.resolve()
  const flight = `${keptAnswersHost()}\n${key}`
  const running = inFlight.get(flight)
  if (running) return running
  // The keeper is made now: what another dashboard answered isn't kept under this one's (answerKeeper drops it).
  const keep = answerKeeper(key)
  const read = gateway
    .rpc('model.options', quotasParams(profile))
    .then(answer => {
      if (!answer || typeof answer !== 'object') return
      keep(answer)
      notePlanLimitsRead()
    })
    .catch(() => undefined)
    .finally(() => inFlight.delete(flight))
  inFlight.set(flight, read)
  return read
}

/** The quota as last kept for the profile, or null when none is. */
export function keptQuotas(profile?: string): ProviderQuota[] | null {
  const kept = keptAnswer(quotasKey(profile))
  return kept ? parseQuotas(kept) : null
}

/** The chat's provider's quota first (null when it reports none), then the others in the catalog's order. */
export function planLimitsFor(quotas: ProviderQuota[] | null, provider?: string): { inUse: ProviderQuota | null; others: ProviderQuota[] } {
  if (!quotas) return { inUse: null, others: [] }
  const wanted = provider?.trim().toLowerCase()
  const inUse = (wanted && quotas.find(q => q.slug.toLowerCase() === wanted)) || null
  return { inUse, others: quotas.filter(q => q !== inUse) }
}

export interface PlanAlert {
  tone: 'low' | 'out'
  /** The quota line the dot's tooltip reads: "12% left · resets 6:40 PM", "Limited until Mon". */
  text: string
}

/** The ring's dot: the chat's provider under a fifth left or limited, as its provider row's line colours it; else none. */
export function planAlert(inUse: ProviderQuota | null, now = Date.now()): PlanAlert | null {
  const summary = inUse ? quotaSummary(inUse, now) : null
  if (!summary) return null
  const line = quotaLine(summary, now)
  return line.tone === 'plain' ? null : { tone: line.tone, text: `${inUse!.title}: ${line.text}` }
}

/**
 * The profile's quota for a chat on `provider`: kept at once, read again when
 * the chat, its provider or `turn` (a reply's end) changes, no more often
 * than `freshMs`. Off while `enabled` is false. `chatOpening`: the chat on
 * screen is still being read back (an open, a reconnect), and the read waits
 * for it: Hermes answers one connection's requests one at a time, and
 * `model.options` asks every provider for its quota (a second on Eric's
 * host), so sent beside a return's resume it held the chat behind it (phone,
 * 2026-12-17). The kept quota stands in meanwhile.
 */
export function usePlanLimits(profile: string | undefined, provider: string | undefined, turn: unknown, freshMs = RING_FRESH_MS, enabled = true, chatOpening = false) {
  // Held with the profile it's for: the render after a profile switch draws that profile's kept quota, never the last one's.
  const [held, setHeld] = useState<{ profile?: string; quotas: ProviderQuota[] | null }>(() => ({ profile, quotas: keptQuotas(profile) }))
  useEffect(() => {
    if (!enabled) return
    setHeld({ profile, quotas: keptQuotas(profile) })
    const listener = () => setHeld({ profile, quotas: keptQuotas(profile) })
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [profile, enabled])
  useEffect(() => {
    if (!enabled || chatOpening) return
    void readPlanLimits(profile, freshMs)
  }, [profile, provider, turn, freshMs, enabled, chatOpening])
  const quotas = held.profile === profile ? held.quotas : keptQuotas(profile)
  const { inUse, others } = planLimitsFor(enabled ? quotas : null, provider)
  const now = useRefreshAtQuotaReset(enabled ? quotas : null)
  return { inUse, others, alert: planAlert(inUse, now), now }
}

/** `setTimeout` fires at once past 2³¹−1 ms, so a reset further out is re-armed in chunks. */
export const MAX_QUOTA_TIMER_MS = 2_147_483_647

export function quotaResetDelay(next: number, now = Date.now()): number {
  return Math.min(Math.max(1, next - now + 1), MAX_QUOTA_TIMER_MS)
}

/** Redraws when the soonest reset still ahead arrives, so an open panel clears a limit that has passed. */
export function useRefreshAtQuotaReset(quotas: readonly ProviderQuota[] | null | undefined): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // Use the clock this hook last drew with, not the wall clock. A read can
    // arrive with a reset that is already past the wall clock but still ahead
    // of that draw; measuring from the wall clock would schedule nothing.
    const next = nextQuotaReset(quotas, now)
    if (next === undefined) return
    const timer = window.setTimeout(() => setNow(Date.now()), quotaResetDelay(next))
    return () => window.clearTimeout(timer)
  }, [quotas, now])
  return now
}

const usageListeners = new Set<() => void>()

/** Plan limits' All usage: the app opens Settings > Usage. */
export function openUsageSettings(): void {
  for (const listener of usageListeners) listener()
}

export function onUsageSettings(listener: () => void): () => void {
  usageListeners.add(listener)
  return () => {
    usageListeners.delete(listener)
  }
}
