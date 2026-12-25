import type { Ring } from './rings'

/** A chat row of the shown dashboard or another kept one, as a ring's ids find it. */
export interface RingChatRow {
  id: string
  profile?: string
  title?: string
  host?: string
}

export interface RingChatTarget {
  /** The ring came from another kept dashboard, not the one this window shows. */
  far: boolean
  host?: string
  id: string | null
  profile?: string
  title: string
}

export const sameProfile = (a?: string, b?: string) =>
  (!a || a.toLowerCase() === 'default' ? 'default' : a.toLowerCase()) === (!b || b.toLowerCase() === 'default' ? 'default' : b.toLowerCase())

/**
 * Where a ring's chat opens: on the ring's own kept dashboard when it rang there, else on the shown one.
 * The ring's profile wins, so a far ring never opens or calls a same-named chat on the shown dashboard.
 */
export function ringChatTarget(
  call: Ring,
  shownHost: string,
  shownRows: readonly RingChatRow[],
  otherRows: readonly RingChatRow[]
): RingChatTarget {
  const far = !!call.host && call.host !== shownHost
  const rows = far ? otherRows.filter(row => row.host === call.host) : shownRows
  const known =
    rows.find(row => call.sessionIds.includes(row.id) && (!call.profile || sameProfile(row.profile, call.profile))) ??
    rows.find(row => call.sessionIds.includes(row.id))
  const id = known?.id ?? call.sessionIds.at(-1) ?? null
  return {
    far,
    ...(far && call.host ? { host: call.host } : {}),
    id,
    profile: call.profile ?? known?.profile,
    title: known?.title ?? call.title
  }
}
