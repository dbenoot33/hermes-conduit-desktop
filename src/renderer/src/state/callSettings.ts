/** The host's call settings for a profile, read and shown in Settings > Voice > Calls from Hermes. */
import { language, t } from '../../../shared/i18n'

export const withProfile = (path: string, profile?: string) => (profile && profile !== 'default' ? `${path}?profile=${encodeURIComponent(profile)}` : path)

/** The host's call settings for a profile (calls_store.py); newer settings are absent on older plugins. */
export interface CallSettings {
  enabled: boolean
  when_asked: boolean
  decides?: boolean
  alerts?: boolean
  quiet_at_screen?: boolean
  ring_near_expiry?: boolean
  min_gap_s: number
  per_hour: number
  per_day: number
  rules?: string
  [key: string]: unknown
}

export interface Bounds {
  min: number
  max: number
}

export interface CallsStatus {
  paired: boolean
  /** Calls can ring somewhere: this computer (it asks the plugin for rings) or a paired iPhone. A plugin from before can_ring says paired alone. */
  canRing: boolean
  settings: CallSettings
  bounds: { min_gap_s: Bounds; per_hour: Bounds; per_day: Bounds }
  rulesMax: number
}

const bound = (raw: unknown, fallback: Bounds): Bounds => {
  const b = (raw ?? {}) as Record<string, unknown>
  return typeof b.min === 'number' && typeof b.max === 'number' && b.min <= b.max ? { min: b.min, max: b.max } : fallback
}

/** GET /calls, as the phone's HermesCallsStatus.parse. */
export function parseCallsStatus(raw: unknown): CallsStatus | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const s = r.settings as Record<string, unknown> | undefined
  if (r.ok !== true || !s || typeof s.enabled !== 'boolean') return null
  const bounds = (r.bounds ?? {}) as Record<string, unknown>
  return {
    paired: r.paired === true,
    canRing: r.can_ring === true || r.paired === true,
    settings: {
      ...s,
      enabled: s.enabled,
      when_asked: s.when_asked !== false,
      min_gap_s: typeof s.min_gap_s === 'number' ? s.min_gap_s : 120,
      per_hour: typeof s.per_hour === 'number' ? s.per_hour : 6,
      per_day: typeof s.per_day === 'number' ? s.per_day : 20
    } as CallSettings,
    bounds: {
      min_gap_s: bound(bounds.min_gap_s, { min: 30, max: 3_600 }),
      per_hour: bound(bounds.per_hour, { min: 1, max: 30 }),
      per_day: bound(bounds.per_day, { min: 1, max: 60 })
    },
    rulesMax: typeof r.rules_max === 'number' && r.rules_max > 0 ? r.rules_max : 500
  }
}

/** The spacing choices offered, inside the host's bounds, with the current one kept. */
export function gapChoices(bounds: Bounds, current: number): number[] {
  const steps = [30, 60, 120, 300, 600, 1_800, 3_600].filter(n => n >= bounds.min && n <= bounds.max)
  return [...new Set([...steps, current])].sort((a, b) => a - b)
}

/** "2 minutes", "1 hour", "30 seconds", in the app's language. */
export function gapText(seconds: number, locale = language()): string {
  const unit = (value: number, name: 'second' | 'minute' | 'hour') =>
    new Intl.NumberFormat(locale, { style: 'unit', unit: name, unitDisplay: 'long' }).format(value)
  if (seconds % 3_600 === 0) return unit(seconds / 3_600, 'hour')
  if (seconds % 60 === 0) return unit(seconds / 60, 'minute')
  return unit(seconds, 'second')
}

/** The note as the host keeps it: each line trimmed, no empty lines. */
export const cleanRules = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .join('\n')

/** What Try a test call leaves in a new chat's composer, in the app's language. */
export const testCallPrompt = () => t('Call me now to test calls.')

/**
 * What Have Hermes watch for this leaves: scheduled checks for what the call
 * note describes, brought in line with an edited note rather than added again
 * (plugin 0.16.2's call watches). The note goes as typed, saved or not, trimmed
 * the way the host keeps it.
 */
export const watchPrompt = (note: string) =>
  t('Make my scheduled checks that call me match this note. Update the ones I already have instead of adding new ones:\n{note}', { note: cleanRules(note) })

/** Settings' Try a test call (notifier `call-test`, plugin 0.239+): the host rings the device calls go to at once, with no chat. */
export const TEST_CALL_CAPABILITY = 'call-test'
export const TEST_CALL_PATH = '/api/plugins/conduit_push/calls/test'
/** The chat a test ring names (the plugin's calls.TEST_CALL_SESSION): no chat has it, so a ring naming it is a test. */
export const TEST_CALL_SESSION = 'conduit-test-call'

export const isTestRing = (sessionIds: readonly string[]) => sessionIds.includes(TEST_CALL_SESSION)

/**
 * The line a test ring that arrives while a call is running here says instead of ringing over the call: Settings
 * already said it rang this computer, so the ring is confirmed rather than dropped without a word (desktop issue
 * 2057). Null for any other ring, or when no call is running (it rings normally then).
 */
export const heldTestRingLine = (
  ring: { sessionIds: readonly string[]; name?: string } | null | undefined,
  inCall: boolean
): string | null => (ring && inCall && isTestRing(ring.sessionIds) ? testCallSpokenLine(ring.name || 'Hermes') : null)

export type TestCallOutcome = 'rang' | 'not_rung' | 'muted' | 'apple_refused' | 'refused' | 'blocked' | 'relay_failed' | 'computer' | 'nowhere'
const OUTCOMES: readonly TestCallOutcome[] = ['rang', 'not_rung', 'muted', 'apple_refused', 'refused', 'blocked', 'relay_failed', 'computer', 'nowhere']

export interface TestCallResult {
  outcome: TestCallOutcome
  /** The device calls ring, as it named itself when it paired. */
  deviceName?: string
  /** Why it didn't ring: `no_ring_token`, `no_call`, `apns_unreachable`, or Apple's reason (BadDeviceToken for a development build's token). */
  ringRefused?: string
  /** Apple's reason for refusing it outright. */
  reason?: string
}

// A word the relay sent, never free text.
const word = (v: unknown) => (typeof v === 'string' && /^[A-Za-z0-9_.' -]{1,80}$/.test(v.trim()) ? v.trim() : undefined)

/** Whether a failed test-call request was the dashboard asking for a fresh sign-in (401), not the connection, as on the phone. */
export function testCallSignInNeeded(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 401
}

/** POST /calls/test's answer, as the phone's HermesTestCallResult.parse; null when it isn't one. */
export function parseTestCall(raw: unknown): TestCallResult | null {
  const r = (raw ?? {}) as Record<string, unknown>
  const test = (r.test ?? {}) as Record<string, unknown>
  if (r.ok !== true || !(OUTCOMES as readonly unknown[]).includes(test.outcome)) return null
  const device = (test.device ?? {}) as Record<string, unknown>
  const name = typeof device.name === 'string' && device.name.trim() ? device.name.trim().slice(0, 64) : undefined
  return { outcome: test.outcome as TestCallOutcome, deviceName: name, ringRefused: word(test.ring_refused), reason: word(test.reason) }
}

export const testCallRang = (result: TestCallResult) => result.outcome === 'rang' || result.outcome === 'computer'

/** Where the test ring went or where it stopped, in the app's language (the phone's words). */
export function testCallMessage(result: TestCallResult): string {
  const name = result.deviceName ?? t('The paired device')
  const devHint = t("A development build of CollaborativeIA can't be rung through the relay. Install CollaborativeIA from TestFlight or the App Store.")
  switch (result.outcome) {
    case 'rang':
      return t('Rang {name}. Calls from this profile go to that device.', { name })
    case 'computer':
      return t('Rang CollaborativeIA on your computer. No iPhone is paired with this profile.')
    case 'not_rung': {
      const lead = t('{name} got a notification instead of a ring.', { name })
      if (result.ringRefused === 'no_ring_token')
        return `${lead} ${t('It gave the relay no call token. Turn on Ring like a phone call in Settings > Calls from Hermes on that device.')}`
      if (result.ringRefused === 'BadDeviceToken') return `${lead} ${devHint}`
      if (result.ringRefused) return `${lead} ${t('Apple refused its call token ({reason}).', { reason: result.ringRefused })}`
      return lead
    }
    case 'muted':
      return t('Nothing rang: {name} turned off this kind of notification.', { name })
    case 'apple_refused': {
      const line = t('Nothing reached {name}: Apple refused it ({reason}).', { name, reason: result.reason ?? '?' })
      return result.reason === 'BadDeviceToken' || result.ringRefused === 'BadDeviceToken' ? `${line} ${devHint}` : line
    }
    case 'refused':
      return t("Nothing rang: the relay no longer knows this profile's devices. Pair this profile again in Settings > Notifications.")
    case 'blocked':
      return t('Nothing rang: something in front of the push relay, such as a firewall or blocklist, refused your Hermes host.')
    case 'relay_failed':
      return t("Nothing rang: the push relay couldn't take the call. Try again in a moment.")
    case 'nowhere':
      return t('Nothing rang: no device is paired with this profile, and no computer running CollaborativeIA is asking for its calls.')
  }
}

/** What an answered test ring says here. */
export const testCallSpokenLine = (name: string) => t('This is a test call from {name}. Calls from Hermes ring this computer. Goodbye.', { name })
