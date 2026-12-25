/**
 * Gateway and dashboard calls from the window. They go through the
 * preload's outcome calls, because an error thrown across Electron's
 * context bridge arrives with only its message: this one carries the code
 * as well (an HTTP status, or a JSON-RPC error code), which the window reads
 * to tell a missing route from a conflict from a failure.
 */
import { t } from '../../shared/i18n'
import type { RpcOutcome } from '../../shared/ipc'

export class GatewayError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    /** A gateway refusal's `data.reason`. */
    readonly reason?: string,
    /** A gateway refusal's `data.detail`. */
    readonly detail?: string
  ) {
    super(message)
    this.name = 'GatewayError'
  }
}

/** Hermes' bare token for a profile its gateway doesn't serve, in words that say what to do (hermes-conduit 5233). */
function refusalText(error: string): string {
  if (error !== 'profile_mismatch') return error
  return t('This connection’s gateway doesn’t serve this profile. Run hermes gateway migrate --multiplex on the host to serve every profile from one gateway, or add this profile’s own dashboard.')
}

function settled<T>(outcome: RpcOutcome<T>): T {
  if (!outcome.ok) throw new GatewayError(refusalText(outcome.error), outcome.code, outcome.reason, outcome.detail)
  return outcome.result
}

export const gateway = {
  async rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
    return settled(await window.conduit.rpcOutcome<T>(method, params))
  },
  /**
   * `signal`: the caller stops waiting before the request's own timeout, and the request ends in main with it (a
   * gap's transcription once a reconnected call stops waiting for its words). Without one, nothing can end it early.
   */
  async http<T = unknown>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    timeoutMs?: number,
    signal?: AbortSignal,
    host?: string
  ): Promise<T> {
    if (!signal) {
      if (host) return shownHostHttp(host)<T>(method, path, body, timeoutMs)
      return settled(await window.conduit.httpOutcome<T>(method, path, body, timeoutMs))
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError')
    // The ticket names this request in main, where the signal can't go. It's random, not counted: every window
    // bundles its own copy of this module, and main keys its stops by the ticket alone.
    const ticket = `http-${crypto.randomUUID()}`
    const stop = () => window.conduit.httpCancel(ticket)
    signal.addEventListener('abort', stop, { once: true })
    try {
      return settled(await window.conduit.httpOutcome<T>(method, path, body, timeoutMs, host, ticket))
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
}

/** A dashboard's calls: this one's, or (`host`) another combined dashboard's, through its kept connection. */
export type DashboardHttp = <T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown) => Promise<T>

/**
 * Another combined dashboard's calls, through its kept connection: any read, and changes only to
 * its scheduled jobs, task board, plugin update and a new bot's plugin turn-on (main's KEPT_WRITE_PATHS), and New Bot
 * made there (main's keptRpcWritable).
 */
export function keptGateway(host: string) {
  return {
    async rpc<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      return settled(await window.conduit.keptRpc<T>(host, method, params))
    },
    async http<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number): Promise<T> {
      return settled(await window.conduit.keptHttp<T>(host, path, method === 'GET' ? undefined : method, body, timeoutMs))
    }
  }
}

/**
 * The shown dashboard's rpc, pinned to `host`: once another dashboard is shown, main refuses the call instead of
 * sending it there (issue 1312).
 */
export const shownHostRpc =
  (host: string) =>
  async <T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> =>
    settled(await window.conduit.rpcOutcome<T>(method, params, host))

/**
 * The shown dashboard's http, pinned to `host`: once another dashboard is shown, main refuses the call instead of
 * sending it there. For what's sent later than it's asked for, like the chat categories' queued sends (issue 1024).
 */
export const shownHostHttp =
  (host: string) =>
  async <T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number): Promise<T> =>
    settled(await window.conduit.httpOutcome<T>(method, path, body, timeoutMs, host))

/** This dashboard's http (null), or a kept one's. */
export const dashboardHttp = (host: string | null): DashboardHttp => (host ? keptGateway(host).http : (method, path, body) => gateway.http(method, path, body))

/**
 * A page's own RPC calls, pinned to the dashboard it was drawn for: once another dashboard is shown, main refuses
 * them instead of sending them there (issue 1312). A page drawn on its own, without a host, sends them unpinned,
 * as before.
 */
export const pinnedRpc =
  (host?: string) =>
  async <T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> =>
    host ? shownHostRpc(host)<T>(method, params) : gateway.rpc<T>(method, params)

/**
 * A settings page's own calls, pinned to the dashboard it was drawn for: once another dashboard is shown, main refuses
 * them instead of sending them there (the fence of issue 1024). A page drawn on its own, without a host, sends them
 * unpinned, as before.
 */
export const pinnedHttp =
  (host?: string) =>
  async <T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, timeoutMs?: number): Promise<T> =>
    host ? shownHostHttp(host)<T>(method, path, body, timeoutMs) : gateway.http<T>(method, path, body, timeoutMs)
