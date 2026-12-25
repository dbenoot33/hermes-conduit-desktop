/**
 * `/reload-mcp` and `/reload-skills` (`/reload mcp` and `/reload skills` since
 * Hermes 0.23.6), as the phone runs them: never through
 * `slash.exec`, which Hermes refuses both for an app's chat
 * (`unsupported_command`), but through Hermes' own `reload.mcp` and
 * `skills.reload` (issue 987). Only a gateway without the method (`-32601`)
 * goes back to `slash.exec`.
 */
import { t } from '../../../shared/i18n'

type Rpc = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>

/** The words after `/reload-mcp` that go ahead without asking first, as in Hermes' own clients. */
const CONFIRM_WORDS = new Set(['now', 'yes', 'once', 'approve', 'always'])

const isReloadMcp = (name: string) => name === 'reload-mcp' || name === 'reload_mcp'
const isReloadSkills = (name: string) => name === 'reload-skills' || name === 'reload_skills'

/**
 * Which reload a typed command asks for, and the words after it: `/reload-mcp now`
 * and `/reload-skills`, or Hermes 0.23.6's spelling of the same two, `/reload mcp now`
 * and `/reload skills`. Bare `/reload` (the terminal's .env) is Hermes' own: null.
 */
export function reloadAsked(name: string, arg: string): { verb: 'mcp' | 'skills'; arg: string } | null {
  if (isReloadMcp(name)) return { verb: 'mcp', arg }
  if (isReloadSkills(name)) return { verb: 'skills', arg }
  if (name !== 'reload') return null
  const [word = '', ...rest] = arg.trim().split(/\s+/)
  const verb = word.toLowerCase()
  return verb === 'mcp' || verb === 'skills' ? { verb, arg: rest.join(' ') } : null
}

type ReloadResult = { status?: unknown; message?: unknown; session?: unknown; unavailable?: unknown }

/**
 * A Hermes whose session authority predates `always` on `reload.mcp` (v1.0.4 and earlier)
 * refuses the key as `invalid_params`, without a field the wire carries (the refusal's
 * `fields` stay in `data`). `always` is the only key on the authority newer than the route
 * itself, so that refusal is the key's and the call goes again without it (issue 1950).
 */
export function refusesAlways(error: unknown): boolean {
  const refusal = (error ?? {}) as { reason?: unknown; message?: unknown }
  if (refusal.reason === 'invalid_params') return true
  const text = typeof refusal.message === 'string' ? refusal.message : error instanceof Error ? error.message : String(error ?? '')
  return text.includes('invalid_params') || text.toLowerCase().includes('invalid params')
}

/** `reload.mcp`, without `always` once more where Hermes refuses that key. */
async function reloadCall(rpc: Rpc, params: Record<string, unknown>): Promise<ReloadResult> {
  try {
    return await rpc<ReloadResult>('reload.mcp', params)
  } catch (e) {
    if (!params.always || !refusesAlways(e)) throw e
    const { always: _, ...older } = params
    return rpc<ReloadResult>('reload.mcp', older)
  }
}

/**
 * Reloads the chat's MCP servers, and says what happened. Bare, Hermes may
 * only ask first (`confirm_required`); `now` and the other words go ahead,
 * `always` also turning the question off where Hermes keeps that setting
 * (`hermes dashboard`, and the session authority since Hermes 1.0.4; older
 * authorities refuse `always` as `invalid_params`, so it goes again without
 * it). Neither `hermes dashboard`'s contract (Hermes 0.23.5, issue 987) nor
 * the session authority's (Hermes 1.0.4 to 1.0.7, hermes-conduit issue 4894)
 * has `profile` for `reload.mcp`, and both refuse it, so none is sent: Hermes
 * reloads the profile of the chat `session_id` names.
 */
export async function reloadMcp(rpc: Rpc, sessionId: string, arg: string): Promise<string> {
  const word = arg.trim().toLowerCase()
  const params: Record<string, unknown> = { session_id: sessionId }
  if (CONFIRM_WORDS.has(word)) params.confirm = true
  if (word === 'always') params.always = true
  const result = await reloadCall(rpc, params)
  const message = typeof result?.message === 'string' ? result.message.trim() : ''
  if (result?.status !== 'confirm_required') {
    // The listener holds back this chat's change while a turn runs or waits.
    const reloaded = message || (result?.session === 'busy' ? t('MCP servers reloaded. This chat takes the change once its reply finishes.') : t('MCP servers reloaded.'))
    // A reload that applied can still leave servers out (hermes-conduit issue 3695).
    const names = (Array.isArray(result?.unavailable) ? result.unavailable : [])
      .map(name => (typeof name === 'string' ? name.trim() : ''))
      .filter(Boolean)
    return names.length ? `${reloaded}\n${t("These MCP servers didn't connect: {names}", { names: names.join(', ') })}` : reloaded
  }
  const goAhead = t('Send /reload-mcp now to reload.')
  if (!message) return goAhead
  // Hermes' dashboard already says which words go ahead.
  // Hermes 0.23.6's dashboard says `/reload mcp now`, which Conduit runs too.
  return message.includes('/reload-mcp now') || message.includes('/reload mcp now') ? message : `${message}\n${goAhead}`
}

/** A reload in which nothing took effect because servers didn't connect names them, as the phone does. */
export function mcpReloadFailure(error: unknown): string | null {
  const { reason, detail } = (error ?? {}) as { reason?: unknown; detail?: unknown }
  if (reason !== 'mcp_servers_unavailable') return null
  const names = typeof detail === 'string' ? detail.trim().replace(/^did not connect:\s*/, '') : ''
  return names ? t("Nothing reloaded: these MCP servers didn't connect: {names}", { names }) : null
}

/** Rescans the profile's skills (the chat's, through its session) and returns what Hermes said changed. */
export async function reloadSkills(rpc: Rpc, sessionId: string, profile: string | undefined): Promise<string> {
  const result = await rpc<{ output?: unknown }>('skills.reload', profile ? { session_id: sessionId, profile } : { session_id: sessionId })
  const output = typeof result?.output === 'string' ? result.output.trim() : ''
  return output || t('Skills reloaded.')
}
