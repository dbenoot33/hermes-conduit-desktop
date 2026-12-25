export interface PendingInbox<T> {
  (subscribe: (wake: () => void) => () => void, receive: (item: T) => void, scope?: string): () => void
  /** Forgets held items whose scope `keep` rejects (a host removed, or saved at another address). */
  prune(keep: (scope: string) => boolean): void
}

/**
 * One pending channel: subscribe before taking the backlog. Both mount and wake-ups use the same atomic drain,
 * so a missed wake-up during startup or two overlapping takes can't lose or duplicate an item.
 *
 * A take that answers after its subscription ended (its Shell unmounted meanwhile) is held for the next
 * subscription of the same scope and never handed to the stale receiver; a subscription of another scope
 * (another host) does not get those items. `scope` names the dashboard a subscription belongs to.
 */
export function pendingInbox<T>(take: () => Promise<T[]>): PendingInbox<T> {
  // items a take already removed from main while their subscription was gone, by scope, for its next subscription
  const held = new Map<string, T[]>()
  // the last host-list filter given to prune: a take that answers after its host was removed is not held
  let kept: ((scope: string) => boolean) | null = null
  let live: { scope: string; receive: (item: T) => void } | null = null
  const deliver = (receive: (item: T) => void, items: T[]) => {
    for (const item of items) {
      try {
        receive(item)
      } catch (e) {
        console.error(e)
      }
    }
  }
  const listen = ((subscribe: (wake: () => void) => () => void, receive: (item: T) => void, scope = ''): (() => void) => {
    const me = { scope, receive }
    live = me
    const back = held.get(scope)
    if (back?.length) {
      held.delete(scope)
      deliver(receive, back)
    }
    const drain = () => {
      void take().then(
        items => {
          if (!items.length) return
          if (live?.scope === scope) deliver(live.receive, items)
          else if (kept && !kept(scope)) {
            // the host this take was for is gone (removed, or saved at another address): the link is not held
          } else {
            const q = held.get(scope)
            if (q) q.push(...items)
            else held.set(scope, [...items])
          }
        },
        e => console.warn('Could not take pending items', e)
      )
    }
    const unsubscribe = subscribe(drain)
    drain()
    return () => {
      unsubscribe()
      if (live === me) live = null
    }
  }) as PendingInbox<T>
  listen.prune = keep => {
    kept = keep
    for (const scope of [...held.keys()]) if (!keep(scope)) held.delete(scope)
  }
  return listen
}
