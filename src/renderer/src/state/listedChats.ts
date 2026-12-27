/**
 * What the chat list holds and what it leaves out, in one place so the list
 * (components/ChatList) and the app icon's number (state/appBadge) read the
 * same chats: the number counts only what the list's Unread shows
 * (hermes-conduit issue 4295, the phone's App icon badge).
 */
import type { ChatRow } from './chats'
import type { ChatSource } from './chatSources'
import { HIDDEN_PROJECTS_KEY, hidesChat, projectOf } from './hiddenProjects'
import { HIDDEN_SOURCES_KEY, hidesSource } from './hiddenSources'
import { LEFT_OUT_KEY, includedInAll } from './profileGroups'

/** Sent on the window when Show in All, Filter › Projects or Filter › Sources changes, for the number to follow. */
export const LIST_HIDING_EVENT = 'conduit:list-hiding'

/** Where those choices are kept: another window's change to one arrives as a storage event. */
export const LIST_HIDING_KEYS: readonly string[] = [LEFT_OUT_KEY, HIDDEN_PROJECTS_KEY, HIDDEN_SOURCES_KEY]

export function noteListHidingChanged(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(LIST_HIDING_EVENT))
}

/** The list's scope: the profile picked, or All (less the profiles Show in All leaves out); another dashboard's profile lists none of these. */
export interface ListScope {
  profile?: string | null
  otherProfile?: boolean
  botNames: readonly string[]
  leftOut: readonly string[]
}

/** Show in All counts only while All can group, i.e. with two or more profiles and none picked. */
export function allLeftOut(scope: ListScope): string[] {
  return !scope.profile && !scope.otherProfile && scope.botNames.length > 1 ? [...scope.leftOut] : []
}

/** The chats the list shows before any filter: the profile chosen's, or All's. */
export function inListScope<R extends ChatRow>(rows: readonly R[] | null | undefined, scope: ListScope): R[] {
  if (scope.otherProfile) return []
  const list = rows ?? []
  const profile = scope.profile
  if (profile) return list.filter(r => (r.profile || 'default').toLowerCase() === profile.toLowerCase())
  const leftOut = allLeftOut(scope)
  if (!leftOut.length) return [...list]
  const included = new Set(includedInAll([...scope.botNames], leftOut).map(p => p.toLowerCase()))
  const out = new Set(leftOut.map(p => p.toLowerCase()))
  // Only a profile left out (while another is still in) is hidden, as shownInAll reads it.
  return list.filter(r => {
    const name = (r.profile || 'default').toLowerCase()
    return !out.has(name) || included.has(name)
  })
}

/** What Filter › Projects and Filter › Sources leave out, read once for a pass over the rows. */
export interface ListHiding {
  /** The projects hidden now (hiddenNow), for the profile whose tree is read. */
  projects: ReadonlySet<string>
  projectsIndex: ReadonlyMap<string, string>
  /** Each dashboard's and profile's hidden sources (hiddenSourcesReader). */
  sources: (host: string, profile: string) => ReadonlySet<ChatSource>
  /** This dashboard, as the choices are kept. */
  host: string
}

/**
 * Whether the list leaves a chat out. `listedWait` is a wait while Needs
 * approval is chosen, which lists every wait the amber dot counts; a source
 * the filter chose (`chosenSources`) lists its chats.
 */
export function listHides(row: ChatRow, hiding: ListHiding, listedWait = false, chosenSources: ReadonlySet<string> = new Set()): boolean {
  if (hiding.projects.size && hidesChat(projectOf(hiding.projectsIndex, row), row.pinned, listedWait, hiding.projects)) return true
  const kind = row.sourceKind ?? 'chat'
  // Voice lists a chat a call was kept with whatever its source.
  const chosen = chosenSources.has(kind) || (chosenSources.has('voice') && !!row.hasVoiceCalls)
  return hidesSource(kind, row.pinned, listedWait, chosen, hiding.sources(hiding.host, row.profile || 'default'))
}

/** The ids of the chats the list's Unread shows, with no other filter on: what the app icon's number counts. */
export function unreadListedIds<R extends ChatRow>(
  rows: readonly R[] | null | undefined,
  scope: ListScope,
  hiding: ListHiding,
  isUnread: (row: R) => boolean
): string[] {
  return inListScope(rows, scope)
    .filter(row => isUnread(row) && !listHides(row, hiding))
    .map(row => row.id)
}

/**
 * Whether the project tree is read for `profile`: in Chats, its Filter › Projects; on any page, the app icon's Unread
 * and Chats' dot in the rail when Filter › Projects hides something there, since both leave those projects out too.
 * With nothing hidden they need no tree.
 */
export function wantsProjectTree(
  onChats: boolean,
  profile: string | null,
  hiddenIn: (profile: string) => readonly string[]
): boolean {
  if (!profile) return false
  return onChats || hiddenIn(profile).length > 0
}
