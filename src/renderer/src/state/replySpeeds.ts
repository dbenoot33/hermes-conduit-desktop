/**
 * How fast each reply was written, in tokens per second, after the phone's
 * ReplySpeeds: shown beside a reply's time while Settings > Chat > Show reply
 * speed is on (kept on this computer, off by default). The Conduit plugin
 * measures it from Hermes' model calls, the provider's own output tokens over
 * the time the model spent writing, and ties each turn to the reply it ended
 * on (`/sessions/reply-speeds`, plugin 0.204.0+). Hermes Desktop's figure
 * averages the chat's last ten calls with the wait for the first token in, so
 * Conduit doesn't use it.
 *
 * The same answer names who served each reply when an aggregator such as
 * OpenRouter picked a provider for it, for Settings > Chat > Show provider
 * ("via DeepInfra" after the speed): Hermes passes the response's serving
 * provider to the plugin's hook, which keeps it with the turn.
 */
import { t } from '../../../shared/i18n'
import { dashboardProfilePath } from './dashboardProfile'

export const REPLY_SPEEDS_PATH = '/api/plugins/conduit_push/sessions/reply-speeds'
const SHOWN_KEY = 'conduit.showReplySpeed'
/** Show reply speed in the composer (desktop#718): its own switch, beside the one for each reply. */
const COMPOSER_KEY = 'conduit.showReplySpeedInComposer'
/** Show provider: who an aggregator sent each reply to, after its speed. */
const PROVIDER_KEY = 'conduit.showReplyProvider'

export interface ReplySpeeds {
  /** Each saved reply's speed, by Hermes' row id. */
  byRow: Map<number, number>
  /** The newest turn's while its reply isn't saved yet: the reply still drawn from the stream. */
  unsaved?: number
  /** Who served each saved reply, by Hermes' row id, when an aggregator said: in the order they first served its turn. */
  providersByRow?: Map<number, string[]>
  /** Who served the newest turn while its reply isn't saved yet. */
  unsavedProviders?: string[]
}

export function replySpeedsPath(sessionId: string, profile?: string | null): string {
  return dashboardProfilePath(`${REPLY_SPEEDS_PATH}?session_id=${encodeURIComponent(sessionId)}`, profile)
}

function providerNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const name of raw) {
    if (typeof name !== 'string') continue
    const trimmed = name.trim()
    // One provider spelled two ways is one: the first spelling stays.
    if (trimmed && trimmed.length <= 64 && !out.some(kept => kept.toLowerCase() === trimmed.toLowerCase())) out.push(trimmed)
    if (out.length === 4) break
  }
  return out
}

export function parseReplySpeeds(raw: unknown): ReplySpeeds {
  const object = (raw ?? {}) as Record<string, unknown>
  const replies = Array.isArray(object.replies) ? object.replies : []
  const speeds: ReplySpeeds = { byRow: new Map() }
  replies.forEach((reply, index) => {
    if (!reply || typeof reply !== 'object') return
    const r = reply as Record<string, unknown>
    const value = r.tokens_per_s
    const rate = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
    const providers = providerNames(r.providers)
    if (rate === undefined && !providers.length) return
    const row = r.row_id
    if (typeof row === 'number' && Number.isInteger(row) && row > 0) {
      if (rate !== undefined) speeds.byRow.set(row, rate)
      if (providers.length) (speeds.providersByRow ??= new Map()).set(row, providers)
    } else if (index === replies.length - 1) {
      speeds.unsaved = rate
      if (providers.length) speeds.unsavedProviders = providers
    }
  })
  return speeds
}

/** Keeps what the switches that are on show: Show reply speed the speeds, Show provider the providers. */
export function keepShown(speeds: ReplySpeeds, speed: boolean, provider: boolean): ReplySpeeds {
  return {
    byRow: speed ? speeds.byRow : new Map(),
    unsaved: speed ? speeds.unsaved : undefined,
    providersByRow: provider ? speeds.providersByRow : undefined,
    unsavedProviders: provider ? speeds.unsavedProviders : undefined
  }
}

/** Who served a reply, found as its speed is: "DeepInfra, Together", or undefined. */
export function replyProvidersFor(
  speeds: ReplySpeeds | undefined,
  item: { key: string; rowId?: number | null },
  newestReply: string | undefined,
  running: boolean
): string | undefined {
  if (!speeds) return undefined
  const names = item.rowId
    ? speeds.providersByRow?.get(item.rowId)
    : !running && item.key === newestReply
      ? speeds.unsavedProviders
      : undefined
  return names?.length ? names.join(', ') : undefined
}

/** A reply's speed: its saved row's, else, for the newest reply once its turn is done, the newest turn's. */
export function replySpeedFor(
  speeds: ReplySpeeds | undefined,
  item: { key: string; rowId?: number | null },
  newestReply: string | undefined,
  running: boolean
): number | undefined {
  if (!speeds) return undefined
  if (item.rowId) return speeds.byRow.get(item.rowId)
  return !running && item.key === newestReply ? speeds.unsaved : undefined
}

/** The newest reply's speed: the newest turn's while its reply isn't saved yet, else the newest saved row's. */
export function newestReplySpeed(speeds: ReplySpeeds | undefined): number | undefined {
  if (!speeds) return undefined
  if (speeds.unsaved != null) return speeds.unsaved
  let newest = 0
  let rate: number | undefined
  for (const [row, speed] of speeds.byRow) {
    if (row > newest) {
      newest = row
      rate = speed
    }
  }
  return rate
}

const number = (rate: number) => (Math.round(rate * 10) < 100 ? rate.toFixed(1) : String(Math.round(rate)))

/** "42 tok/s"; one decimal under 10. */
export const replySpeedLabel = (rate: number) => t('{speed} tok/s', { speed: number(rate) })
export const replySpeedSpoken = (rate: number) => t('Written at {speed} tokens per second', { speed: number(rate) })

/** "via DeepInfra". */
export const replyProviderLabel = (providers: string) => t('via {providers}', { providers })
export const replyProviderSpoken = (providers: string) => t('Served by {providers}', { providers })

const listeners = new Set<() => void>()

function flag(key: string): boolean {
  try {
    return localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

function setFlag(key: string, on: boolean): void {
  try {
    if (on) localStorage.setItem(key, 'true')
    else localStorage.removeItem(key)
  } catch {
    // Off next time.
  }
  for (const listener of listeners) listener()
}

/** Show reply speed: beside each reply's time. */
export const replySpeedShown = () => flag(SHOWN_KEY)
export const setReplySpeedShown = (on: boolean) => setFlag(SHOWN_KEY, on)
/** Show reply speed in the composer: the newest reply's, as a chip after the context ring. */
export const replySpeedInComposer = () => flag(COMPOSER_KEY)
export const setReplySpeedInComposer = (on: boolean) => setFlag(COMPOSER_KEY, on)

/** Show provider: after each reply's speed, beside its time. */
export const replyProviderShown = () => flag(PROVIDER_KEY)
export const setReplyProviderShown = (on: boolean) => setFlag(PROVIDER_KEY, on)

/** For useSyncExternalStore: any of the switches, in this window or another (through the storage event). */
export function subscribeReplySpeedShown(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === SHOWN_KEY || event.key === COMPOSER_KEY || event.key === PROVIDER_KEY || event.key === null) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}
