/**
 * Where each chat's events stood when this app last saw them on a dashboard: Hermes' event epoch (one per gateway
 * process, from the chat's `session.resume`) and the newest `seq`, for the next socket's reconnect replay
 * (`Connection.sendReconnectReplay`). In memory: a relaunch opens its chats as new, and a gateway restart's new epoch
 * is answered with a plain open.
 */
export interface ReplayCursor {
  epoch: string
  sequence: number
}

/** Enough for every chat a person opens in a day; past it the oldest go. */
export const REPLAY_CURSOR_CAPACITY = 256

/** The replay request is never waited for; this only bounds its pending entry. */
export const REPLAY_TIMEOUT_MS = 15_000

export class ReplayCursors {
  private cursors = new Map<string, ReplayCursor>()

  private static key(dashboard: string, session: string): string {
    return `${dashboard}\n${session}`
  }

  cursor(dashboard: string, session: string): ReplayCursor | undefined {
    return this.cursors.get(ReplayCursors.key(dashboard, session))
  }

  /**
   * A resume's cursor replaces what was kept: it is the server's own word, for every id it answered for (the id asked
   * for, the runtime id its events carry, the stored id a later return resumes by). They share one cursor, so an event
   * under one moves it for all.
   */
  note(dashboard: string, sessions: readonly string[], cursor: ReplayCursor): void {
    const keys = [...new Set(sessions.filter((id) => id !== ''))].map((id) => ReplayCursors.key(dashboard, id))
    if (keys.length === 0) return
    const shared = keys.map((key) => this.cursors.get(key)).find((kept) => kept !== undefined) ?? { ...cursor }
    // Within one epoch an event already read may have moved it past the snapshot: the newer place stays.
    if (shared.epoch !== cursor.epoch || shared.sequence <= cursor.sequence) Object.assign(shared, cursor)
    for (const key of keys) {
      this.cursors.delete(key)
      this.cursors.set(key, shared)
    }
    for (const oldest of this.cursors.keys()) {
      if (this.cursors.size <= REPLAY_CURSOR_CAPACITY) break
      this.cursors.delete(oldest)
    }
  }

  /** A refusal Hermes answered: the chat's cursor goes, under every id it shares, so later resumes go plain. */
  forget(dashboard: string, session: string): void {
    const kept = this.cursors.get(ReplayCursors.key(dashboard, session))
    if (!kept) return
    for (const [key, cursor] of [...this.cursors]) if (cursor === kept) this.cursors.delete(key)
  }

  /** A dashboard's cursors, each with every id that shares it, oldest first: what `note` takes back. */
  groups(dashboard: string): [string[], ReplayCursor][] {
    const prefix = `${dashboard}\n`
    const byCursor = new Map<ReplayCursor, string[]>()
    for (const [key, cursor] of this.cursors) {
      if (!key.startsWith(prefix)) continue
      const ids = byCursor.get(cursor) ?? []
      ids.push(key.slice(prefix.length))
      byCursor.set(cursor, ids)
    }
    return [...byCursor].map(([cursor, ids]) => [ids, { ...cursor }])
  }

  /** An event moves a kept cursor forward, never back; an event alone names no epoch. */
  advance(dashboard: string, session: string, sequence: number): void {
    const cursor = this.cursors.get(ReplayCursors.key(dashboard, session))
    if (cursor && Number.isInteger(sequence) && sequence > cursor.sequence) cursor.sequence = sequence
  }
}
