/**
 * Approvals and questions for scripts/demo-keyboard.mjs, which puts them in
 * the open chat to see what a screen reader hears of them and where the
 * keyboard is once they're answered. The demo itself asks nothing: the list
 * stays empty until the check fills it.
 */
import type { PendingRequest } from '../../shared/ipc'

let waiting: PendingRequest[] = []
let refuses = false
const listeners = new Set<(requests: PendingRequest[]) => void>()

function set(next: PendingRequest[]) {
  waiting = next
  for (const listener of [...listeners]) listener(waiting)
}

export const demoAsks = {
  requests: async () => waiting,
  onRequests: (listener: (requests: PendingRequest[]) => void) => {
    listeners.add(listener)
    return () => void listeners.delete(listener)
  },
  /** As the main process answers: false when the request was settled elsewhere. */
  answerRequest: async (id: string) => {
    await new Promise(done => setTimeout(done, 150))
    if (refuses) return false
    set(waiting.filter(request => request.id !== id))
    return true
  }
}

declare global {
  interface Window {
    conduitDemoAsks?: { set: (requests: PendingRequest[]) => void; refuse: (on: boolean) => void }
  }
}

export function installDemoAsks(): void {
  window.conduitDemoAsks = { set, refuse: on => void (refuses = on) }
}
