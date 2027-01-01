/**
 * A steer, redirect or stop of a chat's running turn, after the phone's
 * turnControl (HermesClient.swift). `hermes dashboard` takes the chat's id;
 * the gateway's own listener (the Webapp, Hermes 0.23's session authority)
 * also names the turn by its execution generation and refuses a control
 * without one (`invalid_params` for a steer or redirect, `stale_generation`
 * for a stop), so the turn is read from the chat's snapshot first.
 */
import { GatewayError } from '../gateway'

/** Any connection's call: this dashboard's, a kept one's, or a test's. */
export type Rpc = (method: string, params: Record<string, unknown>) => Promise<unknown>

export type TurnVerb = 'session.steer' | 'session.redirect' | 'session.interrupt'

type Row = Record<string, unknown>

const reason = (e: unknown) => (e instanceof GatewayError ? (e.reason ?? e.message) : null)

/** The authority's refusal of the dashboard's shape: given before anything runs, so the authority's shape can follow. */
const refusesShape = (e: unknown) => reason(e) === 'invalid_params' || reason(e) === 'stale_generation'

/** The running turn's generation from the chat's snapshot, or null when no turn runs there. */
async function runningTurn(rpc: Rpc, sessionId: string, profile?: string): Promise<number | null | undefined> {
  const params: Row = { session_id: sessionId, cols: 96, source: 'desktop', omit_messages: true }
  if (profile) params.profile = profile
  const snapshot = (await rpc('session.resume', params)) as Row | null
  if (snapshot?.running !== true) return null
  const generation = snapshot.execution_generation
  return typeof generation === 'number' && Number.isInteger(generation) ? generation : undefined
}

/**
 * The admission a message with files may stop, for `prompt.submit`'s `interrupt_admission_id`: the turn running
 * now, by the row the chat's snapshot lists as started. Read before the files go up, so a slow upload never stops
 * a turn that began meanwhile. Null where nothing should be stopped: no turn runs, it waits on an answer of the
 * user's (an approval, a question, a password: `prompts` and `open_requests`), or Hermes doesn't name it.
 */
export async function interruptibleAdmission(rpc: Rpc, sessionId: string, profile?: string): Promise<string | null> {
  const params: Row = { session_id: sessionId, cols: 96, source: 'desktop', omit_messages: true }
  if (profile) params.profile = profile
  const snapshot = (await rpc('session.resume', params)) as Row | null
  const asks = (list: unknown) => Array.isArray(list) && list.length > 0
  if (snapshot?.running !== true || asks(snapshot.prompts) || asks(snapshot.open_requests)) return null
  const rows = Array.isArray(snapshot.pending) ? (snapshot.pending as (Row | null)[]) : []
  // A message on its way into the running turn is listed as started too: it isn't the turn.
  const turn = rows.find(row => row?.status === 'started' && row.steering !== true)
  return typeof turn?.admission_id === 'string' && turn.admission_id ? turn.admission_id : null
}

/**
 * Runs `verb` on the chat's running turn and gives Hermes' answer, or null
 * when no turn runs there to take it. `authority`: the chat is on the
 * Webapp; unknown, the dashboard's shape goes first and the authority's
 * follows its refusal.
 */
export async function turnControl<T = Row>(
  rpc: Rpc,
  verb: TurnVerb,
  sessionId: string,
  options: { profile?: string; text?: string; authority?: boolean } = {}
): Promise<T | null> {
  const params: Row = { session_id: sessionId }
  if (options.text !== undefined) params.text = options.text
  if (options.profile) params.profile = options.profile
  if (options.authority !== true) {
    try {
      return (await rpc(verb, params)) as T
    } catch (e) {
      if (options.authority === false || !refusesShape(e)) throw e
    }
  }
  const named = async (refusal?: unknown): Promise<T | null> => {
    const generation = await runningTurn(rpc, sessionId, options.profile)
    if (generation === null) return null
    // A turn runs but the chat doesn't name it: a refusal of the unnamed shape stands; else that shape goes.
    if (generation === undefined) {
      if (refusal) throw refusal
      return (await rpc(verb, params)) as T
    }
    return (await rpc(verb, { ...params, execution_generation: generation })) as T
  }
  try {
    return await named()
  } catch (e) {
    // The turn ended or another started while this was on its way: read it once more.
    if (reason(e) !== 'stale_generation') throw e
    return named(e)
  }
}
