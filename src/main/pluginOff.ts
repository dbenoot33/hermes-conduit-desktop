/**
 * Bots whose Conduit plugin is off. Hermes answers every plugin request that
 * names such a profile 404 "Plugin not found", and each window polls several
 * plugin routes for every bot: on a host with 59 of them that was over a
 * thousand 404s a minute, enough to stall its dashboard for every client
 * (issue 2429). Once a profile answers that, its plugin reads are answered
 * here the same way, whichever window or poll asks, except one real ask at a
 * doubling pace, so a plugin turned on later is still found.
 */

const PLUGIN = '/api/plugins/conduit_push/'
/** Turning a bot's plugin on, asked of the dashboard's own profile (renderer state/botPlugin.ts). */
const TURN_ON = `${PLUGIN}profiles/plugin`
/** Hermes' words for a plugin the profile has off; a route an older plugin lacks says "Not Found". */
export const PLUGIN_OFF = 'Plugin not found'

export const FIRST_WAIT_MS = 20_000
export const LONGEST_WAIT_MS = 300_000
/** How long one real ask may be out before another may go. */
export const PROBE_MS = 30_000

/** The wait after the nth "Plugin not found" in a row. */
export const askAgainAfterMs = (misses: number): number => Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(Math.max(misses, 1) - 1, 8))

/** One plugin read on its way to Hermes, to say what came back. */
export interface PluginAsk {
  /** Hermes said the profile has the plugin off. */
  off(): void
  /** Hermes' plugin answered for the profile. */
  on(): void
}

const NOTED_ELSEWHERE: PluginAsk = { off: () => undefined, on: () => undefined }

export class PluginOff {
  private host = ''
  /** Dashboards left and bots turned on: an answer that was out meanwhile says nothing about this one, or that bot now. */
  private hosts = 0
  private turnedOn = new Map<string, number>()
  private known = new Map<string, { misses: number; dueAt: number }>()

  constructor(private readonly now: () => number = Date.now) {}

  /**
   * A dashboard request about to go to `host`. Null when it's a read for a profile known to have the plugin off that
   * isn't due another ask: the caller answers it as Hermes would. `read` is false for a change, which always goes.
   */
  ask(host: string, path: string, read: boolean): PluginAsk | null {
    if (host !== this.host) {
      this.host = host
      this.hosts++
      this.known.clear()
      this.turnedOn.clear()
    }
    const profile = this.profileOf(path)
    if (!profile) return NOTED_ELSEWHERE
    const entry = this.known.get(profile)
    let probe = false
    if (read && entry) {
      if (this.now() < entry.dueAt) return null
      // One real ask at a time: the other polls due now hear the last answer.
      entry.dueAt = this.now() + PROBE_MS
      probe = true
    }
    const { hosts } = this
    const turnedOn = this.turnedOn.get(profile)
    const before = entry?.misses
    const same = () => this.hosts === hosts && this.turnedOn.get(profile) === turnedOn
    return {
      off: () => {
        if (!same()) return
        const was = this.known.get(profile)
        // Reads that were out together count once.
        if (was && (!probe || was.misses !== before)) return
        const misses = (was?.misses ?? 0) + 1
        this.known.set(profile, { misses, dueAt: this.now() + askAgainAfterMs(misses) })
      },
      on: () => {
        if (same()) this.known.delete(profile)
      }
    }
  }

  /** What the dashboard says about a bot's plugin (Edit Bot, Turn On, New Bot): one that's on is asked at once. */
  heard(host: string, path: string, sent: unknown, answer: unknown): void {
    if (host !== this.host || path.split('?', 1)[0] !== TURN_ON) return
    if (!answer || typeof answer !== 'object' || (answer as { on?: unknown }).on !== true) return
    const named = (sent as { name?: unknown } | null | undefined)?.name ?? new URLSearchParams(path.split('?')[1] ?? '').get('name')
    if (typeof named !== 'string') return
    this.turnedOn.set(named, (this.turnedOn.get(named) ?? 0) + 1)
    this.known.delete(named)
  }

  /** The dashboard was reached again (it may have restarted with the plugin on): each profile is due one ask. */
  reconnected(): void {
    for (const entry of this.known.values()) entry.dueAt = 0
  }

  /**
   * The other profile a plugin request goes to, by either name it goes under (state/dashboardProfile.ts; the plugin
   * answers `conduit_profile` in Hermes' words); null for the dashboard's own, which is one profile and always asked.
   */
  private profileOf(path: string): string | null {
    if (!path.startsWith(PLUGIN)) return null
    const query = new URLSearchParams(path.split('?')[1] ?? '')
    const profile = query.get('profile') || query.get('conduit_profile')
    return profile && profile !== 'default' ? profile : null
  }
}
