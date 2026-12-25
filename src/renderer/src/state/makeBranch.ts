/**
 * Branch, from one reply of a chat, after the phone's Branch: a new chat of
 * its own carrying the turns through that reply. The session authority
 * branches its own rows (through the reply's row); `hermes dashboard` makes a
 * chat from a copy of them (`session.create`). Shared by the main window's
 * chat column and a chat's own screen (a chat window and the side panel).
 */
import { t } from '../../../shared/i18n'
import { gateway } from '../gateway'
import { branchPlan } from './branch'
import { authorityMutation } from './chatActions'
import type { TranscriptItem } from './transcript'
import { sessionCreate } from './useChat'

/** The chat a branch made: its id, and the title it was given. */
export interface BranchMade {
  id: string
  title: string
}

/**
 * Makes the branch for the reply `key`, or answers null (saying why) when
 * the chat has no history to carry or the host refused it.
 */
export async function makeBranch({
  items,
  key,
  liveId,
  storedId,
  cwd,
  profile,
  sessionAuthority,
  title,
  notice
}: {
  items: readonly TranscriptItem[]
  key: string
  /** The chat's runtime session. */
  liveId: string | undefined
  storedId: string | undefined
  cwd: string | undefined
  profile: string | undefined
  sessionAuthority: boolean
  /** The chat's title, for the branch's own. */
  title: string
  notice: (text: string, tone: 'error' | 'info') => void
}): Promise<BranchMade | null> {
  const parent = liveId
  if (!parent) return null
  const plan = branchPlan(items, key)
  if (!plan) {
    notice(t('There is no message history to branch from.'), 'error')
    return null
  }
  const scoped = profile && profile !== 'default' ? { profile } : {}
  const branchTitle = t('Branch of {title}', { title: title || t('New chat') })
  try {
    let id: string
    if (sessionAuthority) {
      // Without the reply's row the branch would keep what came after it too.
      if (!plan.rowId && !plan.newest) throw new Error(t('Open the chat again to branch from this reply.'))
      const result = await authorityMutation<{ branched_session_id?: string }>(gateway.rpc, gateway.http, parent, profile, 'branch', {
        title: branchTitle,
        ...(plan.rowId ? { through_message_id: plan.rowId } : {})
      })
      if (!result?.branched_session_id) throw new Error(t('The chat didn’t open. Try again.'))
      id = result.branched_session_id
    } else {
      // The parent's folder is the branch's own choice, as a new chat's is (desktop#1350).
      const made = await sessionCreate((method, params) => gateway.rpc<{ session_id?: string; stored_session_id?: string | null }>(method, params), {
        cols: 96,
        source: 'desktop',
        // The stored chat: Hermes keeps the branch under it, and a runtime id names no stored row.
        parent_session_id: storedId ?? parent,
        title: branchTitle,
        messages: plan.messages,
        ...scoped,
        ...(cwd ? { cwd, cwd_explicit: true } : {})
      })
      if (!made?.session_id) throw new Error(t('The chat didn’t open. Try again.'))
      await gateway.rpc('session.title', { session_id: made.session_id, title: branchTitle, ...scoped }).catch(() => undefined)
      // Hermes resumes a chat by its stored id, never the runtime one.
      id = made.stored_session_id || made.session_id
    }
    return { id, title: branchTitle }
  } catch (e) {
    notice(t('Could not branch conversation: {error}', { error: e instanceof Error ? e.message : String(e) }), 'error')
    return null
  }
}
