/**
 * Talk, it clicks: runs one spoken or typed request on this computer with Control
 * from Hermes' own executor and driver (pcExecutor.ts, pcDriver.ts). An instant
 * command (shared/talkClick.ts) is captured, planned and gated here, with no
 * model and nothing leaving the computer; anything else comes back as a prompt
 * for Hermes, which drives through conduit_user_computer as it already does.
 *
 * Dry-run captures the window (a read, local) and says what it would do, posting
 * no input. Live runs each allowed action in background delivery, asks before a
 * confirm, never runs a deny, and stops at the first action that fails or when
 * `stillCurrent` says a Stop came in.
 */
import type { FrontWindow, PcAction, PcResult } from './pcExecutor'
import { t } from '../shared/i18n'
import { describeAction, gate, InstantError, planIntent, routeUtterance, type TalkAction, type Verdict } from '../shared/talkClick'

export type TalkMode = 'dry-run' | 'live'

export interface TalkStep {
  description: string
  action: TalkAction
  verdict: Verdict['verdict']
  reason: string
  /** Whether it was posted to the computer. */
  ran: boolean
  result?: PcResult
}

export interface TalkRun {
  route: 'instant' | 'hermes'
  /** The request for Hermes, when it isn't an instant command. */
  prompt?: string
  mode: TalkMode
  app?: string
  steps: TalkStep[]
  ok: boolean
  message: string
  /** Why the driver refused, when it said (pcExecutor's codes). */
  code?: string
}

/** What a session remembers between requests: the last scroll, for "again" and "a little more". */
export interface TalkMemory {
  lastScroll: { at: number; notches: number } | null
}

export interface TalkDeps {
  executor: { run(session: string, request: PcAction): Promise<PcResult> }
  session: string
  /** The app to act in ('' for the front window). */
  app: string
  /** With no `app`: which window is in front (pcExecutor's frontWindow). */
  front?: FrontWindow
  mode: TalkMode
  /** Asked before a confirm action runs live; a throw or no answer is a no. */
  confirm?: (step: TalkStep, app: string) => Promise<boolean>
  /** False once a Stop came in since the request started. */
  stillCurrent?: () => boolean
  memory?: TalkMemory
  platform?: string
  confirmations?: boolean
  now?: () => number
}

export async function runTalk(text: string, deps: TalkDeps): Promise<TalkRun> {
  const now = deps.now ?? Date.now
  const memory = deps.memory ?? { lastScroll: null }
  const routed = routeUtterance(text, { lastScroll: memory.lastScroll, now: now(), platform: deps.platform })
  if (routed.route === 'hermes') {
    return { route: 'hermes', prompt: routed.prompt, mode: deps.mode, steps: [], ok: true, message: t('Not an instant command: it goes to Hermes.') }
  }
  const intent = routed.intent
  const current = deps.stillCurrent ?? (() => true)
  let frame = { width: 1, height: 1 }
  let app = deps.app
  if (intent.kind !== 'open') {
    // A read of the window: what to act on, its size and its elements. Nothing is posted.
    const capture = await deps.executor.run(deps.session, { action: 'capture', args: { mode: 'som', app: deps.app, ...(deps.front ? { front: deps.front } : {}) } })
    if (!capture.ok) return { route: 'instant', mode: deps.mode, steps: [], ok: false, message: capture.message ?? t('Couldn’t capture the window.'), ...(capture.code ? { code: capture.code } : {}) }
    frame = { width: capture.width ?? 0, height: capture.height ?? 0 }
    app = capture.app ?? app
  }
  let actions: TalkAction[]
  try {
    actions = planIntent(intent, frame)
  } catch (error) {
    if (error instanceof InstantError) return { route: 'instant', mode: deps.mode, app, steps: [], ok: false, message: error.message }
    throw error
  }
  const steps: TalkStep[] = actions.map(action => {
    const v = gate(action, { platform: deps.platform, confirmations: deps.confirmations })
    return { description: describeAction(action), action, verdict: v.verdict, reason: v.reason, ran: false }
  })
  const where = app || t('the front window')
  if (deps.mode === 'dry-run') {
    const lines = steps.map(s => {
      if (s.verdict === 'allow') return s.description
      return s.verdict === 'deny'
        ? t('{description} (refused: {reason})', { description: s.description, reason: s.reason })
        : t('{description} (would ask: {reason})', { description: s.description, reason: s.reason })
    })
    return { route: 'instant', mode: 'dry-run', app, steps, ok: true, message: t('Dry run in {app}, nothing posted: {lines}', { app: where, lines: lines.join('; ') }) }
  }
  for (const step of steps) {
    if (!current()) return { route: 'instant', mode: 'live', app, steps, ok: false, message: t('Stopped.') }
    if (step.verdict === 'deny') return { route: 'instant', mode: 'live', app, steps, ok: false, message: t('Refused: {reason}.', { reason: step.reason }) }
    if (step.verdict === 'confirm') {
      let yes = false
      try {
        yes = (await deps.confirm?.(step, app)) === true
      } catch {
        yes = false
      }
      if (!yes) return { route: 'instant', mode: 'live', app, steps, ok: false, message: t('Not done: {reason}, and it wasn’t confirmed.', { reason: step.reason }) }
      if (!current()) return { route: 'instant', mode: 'live', app, steps, ok: false, message: t('Stopped.') }
    }
    step.ran = true
    step.result = await deps.executor.run(deps.session, { action: step.action.action, args: step.action.args })
    if (!step.result.ok) return { route: 'instant', mode: 'live', app, steps, ok: false, message: step.result.message ?? t('The action failed.'), ...(step.result.code ? { code: step.result.code } : {}) }
    if (step.action.action === 'scroll') {
      const sign = step.action.args.direction === 'up' ? -1 : 1
      memory.lastScroll = { at: now(), notches: sign * Number(step.action.args.amount) }
    }
  }
  return { route: 'instant', mode: 'live', app, steps, ok: true, message: t('Done in {app}: {steps}', { app: where, steps: steps.map(s => s.description).join('; ') }) }
}
