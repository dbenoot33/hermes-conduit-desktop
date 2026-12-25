import { gateway } from '../gateway'
import { MEMORY_PATH, memoryText, withProfile } from './gptLive'
import { MEMORY_RECALL_PATH } from './liveCall'
import { GptLiveRecall } from './gptLiveRecall'

// The old global switch authorized a startup snapshot only. It must never
// silently authorize sending transcripts to a provider, even on the same host.
const legacy = 'conduit.gptLiveMemory'
const changed = 'conduit:gpt-live-memory'
/** Captured by the call owner, before permission prompts and async setup.
 * No transcript event (including a new turn) proves when audio was captured. */
export interface MemoryGrant {
  readonly key: string
  readonly token: string
  readonly automatic: boolean
}

export type Sharing = 'off' | 'startup' | 'automatic'

export function gptLiveMemory(host: string, profile = 'default') {
  const key = `${legacy}:${JSON.stringify([host, profile || 'default'])}`
  // Without a dashboard host nothing can be pinned, so the setting fails
  // closed: it reads Off, refuses to turn on, and never captures a grant.
  // Transcripts and startup facts are never sent unpinned.
  // An opt-out and back in from a different window must invalidate a pending
  // result even before this window processes its queued storage events.
  function token(): string {
    if (!host) return 'off'
    try {
      return localStorage.getItem(key) ?? (localStorage.getItem(legacy) === 'true' ? 'startup' : 'off')
    } catch {
      return 'off'
    }
  }
  function modeOf(value: string): Sharing {
    if (value.startsWith('automatic:')) return 'automatic'
    return value === 'startup' || value.startsWith('startup:') ? 'startup' : 'off'
  }
  const read = () => modeOf(token())
  // The first id lasts while startup sharing stays on. A second, unique
  // id grants Automatic only until its next downgrade. Legacy startup and
  // automatic:<uuid> values remain valid without an eager migration.
  const startupID = (value: string) => value.split(':')[1] ?? 'legacy'
  function set(mode: Sharing) {
    const before = token()
    if (!host || modeOf(before) === mode) return
    try {
      const id = modeOf(before) === 'off' ? crypto.randomUUID() : startupID(before)
      localStorage.setItem(key, mode === 'off' ? mode : mode === 'startup' ? `startup:${id}` : `automatic:${id}:${crypto.randomUUID()}`)
    } catch {
      // Never authorize a lookup from an unpersisted setting.
      if (mode !== 'automatic') {
        try {
          localStorage.removeItem(key)
        } catch {
          // Inaccessible storage also fails closed in token().
        }
      }
    }
    window.dispatchEvent(new CustomEvent(changed, { detail: key }))
  }
  function subscribe(notify: () => void) {
    const sameWindow = (event: Event) => { if ((event as CustomEvent).detail === key) notify() }
    const anotherWindow = (event: StorageEvent) => { if (!event.key || event.key === key || event.key === legacy) notify() }
    window.addEventListener(changed, sameWindow)
    window.addEventListener('storage', anotherWindow)
    return () => {
      window.removeEventListener(changed, sameWindow)
      window.removeEventListener('storage', anotherWindow)
    }
  }
  function capture(): MemoryGrant | undefined {
    const value = token()
    const mode = modeOf(value)
    if (mode === 'off') return undefined
    return { key, token: value, automatic: mode === 'automatic' }
  }
  const matches = (grant: MemoryGrant) => grant.key === key && grant.token === token()
  const allowsStartup = (grant: MemoryGrant) => {
    const value = token()
    return grant.key === key && modeOf(value) !== 'off' && startupID(grant.token) === startupID(value)
  }
  return { read, set, subscribe, token, capture, matches, allowsStartup }
}
/** One call, including its reconnects. Only the call's owner changes consent;
 * the profile currently being viewed in Settings is not necessarily that one. */
export class CallMemory {
  readonly recall: GptLiveRecall
  private readonly sharing: ReturnType<typeof gptLiveMemory>
  private readonly unsubscribe: () => void
  private read?: AbortController
  private startup = ''
  private stopped = false
  private connected = false

  constructor(
    private host: string,
    private profile: string | undefined,
    private readonly grant: MemoryGrant | undefined,
    deliver: (text: string) => boolean,
    ready: () => boolean
  ) {
    this.sharing = gptLiveMemory(host, profile)
    this.recall = new GptLiveRecall(
      async (body, timeout, signal) => {
        let unsent = false
        try {
          return await gateway.http('POST', withProfile(MEMORY_RECALL_PATH, profile), () => {
            unsent = signal.aborted || !this.automatic() || !ready() || !this.recall.isCurrent(body)
            return unsent ? null : body
          }, timeout, signal, host)
        } catch (error) {
          // A question newer words replaced before it was sent isn't the host failing: no cooldown for it.
          if (unsent) return null
          throw error
        }
      },
      deliver,
      () => this.connected && this.automatic() && ready()
    )
    this.unsubscribe = this.sharing.subscribe(() => {
      // Consent only decreases during a call. A change while disconnected
      // must also prevent the next peer from picking up a new permission.
      if (!this.current()) this.stop()
      else if (!this.automatic()) this.recall.stop()
    })
  }

  private current() {
    return !this.stopped && !!this.grant && this.sharing.allowsStartup(this.grant)
  }

  private automatic() {
    return !this.stopped && !!this.grant?.automatic && this.sharing.matches(this.grant)
  }

  snapshot() {
    return this.current() ? this.startup : ''
  }

  async configure(initial: boolean) {
    if (!this.current() || !this.grant) return this.stop()
    this.connected = true
    this.read?.abort()
    if (!initial && !this.automatic()) return
    const read = this.read = new AbortController()
    const context = gateway.http('GET', withProfile(MEMORY_PATH, this.profile), undefined, undefined, read.signal, this.host).catch(() => null)
    if (this.automatic()) this.recall.begin(context)
    if (initial) {
      const response = await context
      if (!read.signal.aborted && this.current()) this.startup = memoryText(response)
    }
  }

  disconnect() {
    this.connected = false
    this.read?.abort()
    this.recall.stop()
  }

  stop() {
    this.stopped = true
    this.startup = ''
    this.unsubscribe()
    this.disconnect()
  }
}
