/**
 * What the open chat says about reading its newest messages (hermes-conduit's
 * map entry "A chat while it opens"; the phone's ChatUpdateGate). A chat that
 * is up to date says nothing, and neither does a read that lands quickly: only
 * a slow one shows a mark, and one that failed says so until a read works.
 *
 * Held outside React state, so a quick read draws nothing at all.
 */
import { useSyncExternalStore } from 'react'

/** `retrying` is `failed` while a read runs. */
export type ChatCheckStatus = 'hidden' | 'checking' | 'failed' | 'retrying'

/** How long a read runs before it's shown. */
export const CHECK_DELAY_MS = 800
/** A check can take several reads: a pause this short between two neither hides the mark nor starts the wait over. */
export const CHECK_BRIDGE_MS = 200

export class ChatCheck {
  private status: ChatCheckStatus = 'hidden'
  /** The last read failed and none has worked since. */
  private broken = false
  private runs = 0
  private since: number | null = null
  /** When the last read running ended. */
  private endedAt: number | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The chat's open the reads belong to, so one a switch left behind ends nothing. */
  private open = 0
  private readonly listeners = new Set<() => void>()

  get = (): ChatCheckStatus => this.status
  /** Whether a read has failed, before the moment it takes to show. */
  failed = (): boolean => this.broken

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Another chat, or another connection: nothing said so far holds. */
  reset(): void {
    this.open++
    this.runs = 0
    this.since = null
    this.endedAt = null
    this.broken = false
    this.show('hidden')
  }

  /** A read of the chat began. Answers what ends it; ending it twice does nothing. */
  begin(): () => void {
    const { open } = this
    let running = true
    // The timer that ends a check can run late: past its pause, this is the next one, with a wait of its own.
    if (this.endedAt !== null && Date.now() - this.endedAt >= CHECK_BRIDGE_MS) {
      this.since = null
      if (this.status === 'checking') this.show('hidden')
    }
    this.endedAt = null
    this.runs++
    this.since ??= Date.now()
    this.step()
    return () => {
      if (!running || open !== this.open) return
      running = false
      this.runs--
      if (!this.runs) this.endedAt = Date.now()
      this.step()
    }
  }

  fail(): void {
    this.broken = true
    this.step()
    this.tell()
  }

  /** A read worked: what it brought is what Hermes has. */
  pass(): void {
    if (!this.broken) return
    this.broken = false
    this.step()
    this.tell()
  }

  private step(): void {
    const warned = this.status === 'failed' || this.status === 'retrying'
    // A warning stays through its own retry, which it shows itself.
    if (warned && this.broken) return this.show(this.runs ? 'retrying' : 'failed')
    if (warned) this.show('hidden')
    if (this.runs) return this.after(CHECK_DELAY_MS - (Date.now() - (this.since ?? 0)), 'checking')
    if (!this.broken && this.since === null) return
    this.after(CHECK_BRIDGE_MS, this.broken ? 'failed' : 'hidden')
  }

  private after(ms: number, status: ChatCheckStatus): void {
    this.stop()
    if (status === this.status) {
      if (status === 'hidden') this.timer = setTimeout(() => (this.since = null), ms)
      return
    }
    this.timer = setTimeout(() => {
      if (!this.runs) this.since = null
      this.show(status)
    }, Math.max(0, ms))
  }

  private show(status: ChatCheckStatus): void {
    this.stop()
    if (status === this.status) return
    this.status = status
    this.tell()
  }

  private stop(): void {
    if (this.timer !== null) clearTimeout(this.timer)
    this.timer = null
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

/** Draws again only when what shows changes. */
export function useChatCheck(check: ChatCheck): ChatCheckStatus {
  return useSyncExternalStore(check.subscribe, check.get)
}

/** Whether a failed read's own words stand for the chat (the error line stays out). */
export function useChatCheckFailed(check: ChatCheck): boolean {
  return useSyncExternalStore(check.subscribe, check.failed)
}
