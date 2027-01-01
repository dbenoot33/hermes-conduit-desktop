/**
 * What a message typed into a running turn does, after the phone's
 * BusyInputMode: Steer adds it to the reply, Interrupt turns the reply to
 * it, Queue lets it wait its turn. It's Settings > Chat's During a response,
 * the profile's `display.busy_input_mode` (unset is Interrupt, as Hermes has
 * it). `hermes dashboard` applies it to the send itself; the gateway's own
 * listener (the Webapp) queues every send and leaves the mode to the client.
 * It's read from the profile at each such send, not from the Webapp's
 * `config.get busy`, which keeps the value the chat started with: a change
 * in Settings applies to the chats already open too.
 */
import { useEffect, useState } from 'react'
import { GatewayError, gateway } from '../gateway'
import { configPath } from './profileConfig'
import { turnControl, type Rpc } from './turnControl'

export type BusyMode = 'steer' | 'interrupt' | 'queue'

export function busyModeOf(value: unknown): BusyMode {
  const mode = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return mode === 'steer' || mode === 'queue' ? mode : 'interrupt'
}

/** A dashboard read: this one's, or a test's. */
export type ConfigRead = (path: string) => Promise<unknown>

/** The profile's busy mode; a read that fails is Queue, which loses nothing. */
export async function profileBusyMode(read: ConfigRead, profile?: string): Promise<BusyMode> {
  try {
    // Hermes' own route takes `?profile=`, as every reader of the display block does (never the plugin's parameter).
    const config = (await read(configPath(profile ?? ''))) as { display?: { busy_input_mode?: unknown } } | null
    return busyModeOf(config?.display?.busy_input_mode)
  } catch {
    return 'queue'
  }
}

const SAVED_KEY = 'conduit.busyModeSaved'
const SAVED_EVENT = 'conduit:busy-mode-saved'

/** Settings saved a profile's During a response: every window's surfaces in that profile read it again. */
export function noteBusyModeSaved(profile: string): void {
  const name = profile || 'default'
  try {
    // A changing value, so another window's storage event fires even for the same profile twice.
    localStorage.setItem(SAVED_KEY, JSON.stringify({ profile: name, at: Date.now() }))
  } catch {
    // This window still hears it below.
  }
  window.dispatchEvent(new CustomEvent(SAVED_EVENT, { detail: name }))
}

/** Calls `saved` with the profile whose During a response Settings saved, here or in another window. */
export function onBusyModeSaved(saved: (profile: string) => void): () => void {
  const local = (event: Event) => saved(String((event as CustomEvent).detail ?? 'default'))
  const stored = (event: StorageEvent) => {
    if (event.key !== SAVED_KEY || !event.newValue) return
    try {
      const { profile } = JSON.parse(event.newValue) as { profile?: unknown }
      saved(typeof profile === 'string' && profile ? profile : 'default')
    } catch {
      // Not ours.
    }
  }
  window.addEventListener(SAVED_EVENT, local)
  window.addEventListener('storage', stored)
  return () => {
    window.removeEventListener(SAVED_EVENT, local)
    window.removeEventListener('storage', stored)
  }
}

/**
 * The profile's busy mode for a surface, read again when `refresh` changes (a
 * visit to Settings) and whenever Settings saves the profile's During a
 * response, in this window or another (a chat window, a beside pane). Another
 * device can change it too, so it's read again when the window comes back to
 * the front: the composer says what a send does by it.
 */
export function useBusyMode(profile: string | undefined, connected: boolean, refresh: unknown): BusyMode {
  const [mode, setMode] = useState<BusyMode>('interrupt')
  const [saves, setSaves] = useState(0)
  // Another profile's mode never stands in while this one's read is out.
  useEffect(() => setMode('interrupt'), [profile])
  useEffect(
    () =>
      onBusyModeSaved(saved => {
        if (saved === (profile || 'default')) setSaves(n => n + 1)
      }),
    [profile]
  )
  useEffect(() => {
    const back = () => setSaves(n => n + 1)
    window.addEventListener('focus', back)
    return () => window.removeEventListener('focus', back)
  }, [])
  useEffect(() => {
    if (!connected) return
    let live = true
    gateway
      .http<{ display?: { busy_input_mode?: unknown } } | null>('GET', configPath(profile ?? ''))
      .then(config => {
        if (live) setMode(busyModeOf(config?.display?.busy_input_mode))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [profile, connected, refresh, saves])
  return mode
}

/**
 * Refusals where `session.redirect` could not take the message into the running turn, so Interrupt falls
 * back to `session.interrupt` + `prompt.submit` (matching the phone's `isUnsupportedRedirect` plus the
 * session authority's undelivered-correction refusals; a gateway refusing `turnControl`'s snapshot read
 * with `invalid_params` also falls through cleanly to `prompt.submit`).
 */
const REDIRECT_FALLBACK_REASONS = new Set(['execution_not_ready', 'unsupported_control', 'stale_generation', 'invalid_params'])

function isUnsupportedTurnControl(error: unknown, method: 'session.redirect' | 'session.interrupt'): boolean {
  if (!(error instanceof GatewayError)) return false
  if (error.code === -32601 || error.code === 4010) return true
  const message = error.message.toLowerCase()
  return message.includes('unknown method') && message.includes(method)
}

function isRedirectFallbackError(error: unknown): boolean {
  if (!(error instanceof GatewayError)) return false
  if (typeof error.reason === 'string' && REDIRECT_FALLBACK_REASONS.has(error.reason)) return true
  return isUnsupportedTurnControl(error, 'session.redirect')
}

export type RunningTurnOutcome = 'steer' | 'redirect' | 'stopped' | 'interrupted' | 'idle' | null

/**
 * A message into the chat's running turn, by its busy mode:
 * - `steer`: the reply took it in (no `prompt.submit`);
 * - `redirect`: the reply turned to it (no `prompt.submit`);
 * - `stopped`: the words were a stop phrase that ended the chat's voice chat (no `prompt.submit`);
 * - `interrupted`: Interrupt could not redirect in place (build window before the agent exists, between
 *   LLM requests, or an agent/worker without redirect), so it stopped the running turn (`session.interrupt`)
 *   and the caller should submit the words as the next turn (not held behind the stopped one);
 * - `idle`: Hermes confirmed no turn is running any more, so the caller should submit as a fresh turn;
 * - `null`: Queue (or a steer that couldn't be delivered, which never escalates to a hard interrupt),
 *   so the caller falls through to an ordinary send.
 * `mode` is a one-message override of the profile's setting, as a typed `/queue <message>` or
 * `/steer <message>` (or the queue dock's Steer/Interrupt) sends it: taken as it is, without reading the profile.
 */
export async function sendIntoRunningTurn(
  rpc: Rpc,
  read: ConfigRead,
  sessionId: string,
  text: string,
  profile?: string,
  mode?: BusyMode,
  authority = true
): Promise<RunningTurnOutcome> {
  const taken = mode ?? (await profileBusyMode(read, profile))
  if (taken === 'queue') return null
  const interruptRunning = async (): Promise<'interrupted' | 'idle' | null> => {
    try {
      const stopped = await turnControl<{ status?: unknown } | null>(rpc, 'session.interrupt', sessionId, {
        profile,
        authority
      })
      if (!stopped || stopped.status === 'not_interrupted') return 'idle'
      return 'interrupted'
    } catch (e) {
      if ((e instanceof GatewayError && e.reason) || isUnsupportedTurnControl(e, 'session.interrupt')) return null
      throw e
    }
  }
  try {
    const answer = await turnControl<{ status?: unknown; voice_stopped?: unknown } | null>(rpc, taken === 'steer' ? 'session.steer' : 'session.redirect', sessionId, {
      profile,
      text,
      authority
    })
    // No turn runs on Hermes any more: send as a fresh turn without holding it behind an ended turn.
    if (answer === null) return 'idle'
    // A bare stop phrase ended the chat's Local Live voice chat: taken, and never sent as a prompt.
    if (answer.voice_stopped === true) return 'stopped'
    // A turn whose agent is still starting takes a steer as queued: it reads it once it's up.
    const status = answer.status
    if (status === 'queued' || status === 'redirected') return taken === 'steer' ? 'steer' : 'redirect'
    // Interrupt: Hermes rejected the in-place redirect (e.g. build window with no agent yet, or between LLM
    // requests). Stop the running turn if it is still running so prompt.submit runs next instead of queueing.
    if (taken === 'interrupt') return await interruptRunning()
    return null
  } catch (e) {
    if (taken === 'interrupt' && isRedirectFallbackError(e)) return await interruptRunning()
    if (e instanceof GatewayError && e.reason) return null
    throw e
  }
}
