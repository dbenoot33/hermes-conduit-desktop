/**
 * The two ways an artifact goes, never one for the other. Remove from
 * Artifacts takes it out of the lists and leaves its file, its saved copy and
 * its chat alone. Delete from Host deletes the file itself: the host first
 * says which files those are, the user agrees to that list, and only a file
 * that is still the one listed goes. The phone's ArtifactRemoval.swift keeps
 * the same rules.
 */
import { t } from '../../../shared/i18n'
import { ARTIFACTS_PATH, parsePins, pinsPath, withProfile, type ArtifactItem } from './artifacts'
import { changeKeptAnswers, eachKeptAnswer, isAnswerOut } from './keptAnswers'

export const REMOVE_CAPABILITY = 'artifact-remove'
export const DELETE_CAPABILITY = 'artifact-delete'
/** The host's limits on one request. */
const REMOVE_AT_ONCE = 200
const FILES_AT_ONCE = 100

export type Send = (path: string, body: unknown, timeoutMs: number) => Promise<unknown>
export type Get = (path: string, timeoutMs: number) => Promise<unknown>

/** What the host knows an artifact by: its path, else its address as the host spelled it. */
export const hostId = (item: ArtifactItem) => item.path ?? item.hostUrl ?? item.url ?? ''

const chunks = <T>(all: readonly T[], size: number): T[][] => Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size))

/** Ids one profile is asked about, or took, and when each one that was out before had been taken out. */
export interface Taken {
  profile: string
  ids: string[]
  was?: Record<string, number>
}

/** `rest`: what wasn't taken, to ask again; `failure`: the first reason why. */
export interface Change {
  taken: Taken[]
  rest: Taken[]
  failure?: unknown
}

async function changeEach(send: Send, action: 'remove' | 'restore', wanted: readonly Taken[]): Promise<Change> {
  const change: Change = { taken: [], rest: [] }
  for (const one of wanted) {
    const { profile, ids, was } = one
    try {
      const answer = (await send(withProfile(`${ARTIFACTS_PATH}/removed`, profile), { [action]: ids, ...(was ? { was } : {}) }, 20_000)) as { was?: Record<string, number> } | null
      const before = action === 'restore' ? was : answer?.was
      change.taken.push({ profile, ids, ...(before ? { was: before } : {}) })
    } catch (e) {
      change.rest.push(one)
      change.failure ??= e
    }
  }
  return change
}

/**
 * Takes `items` out of every list `profiles` feed, or puts them back: one path or address is one artifact in all of
 * them, so one left in another profile would still show. Every profile is tried.
 */
export function changeRemoved(send: Send, action: 'remove' | 'restore', items: readonly ArtifactItem[], profiles: readonly (string | undefined)[]): Promise<Change> {
  const ids = [...new Set(items.map(hostId).filter(Boolean))]
  return changeEach(
    send,
    action,
    [...new Set(profiles.map(p => p ?? 'default'))].flatMap(profile => chunks(ids, REMOVE_AT_ONCE).map(some => ({ profile, ids: some })))
  )
}

/**
 * Undoes a removal where it was taken, and only that one: what an earlier removal had taken out stays out. Also asks
 * again for what an Undo or a Put Back left.
 */
export const undoRemoved = (send: Send, taken: readonly Taken[]): Promise<Change> => changeEach(send, 'restore', taken)

/** What a list's kept answers must follow: a removal, one put back (`was` as `Taken` has it), or a delete. */
export type KeptListChange = 'removed' | 'restored' | 'deleted'
type KeptRow = { path?: string; url?: string; timestamp?: number; removed?: boolean } | null

/**
 * Changes the rows one profile took in every answer kept for its lists on the dashboard `host`: the page's, each chat's
 * own, and Saved. One left as it was would open a list on a row that's gone until Hermes answers, or all the time
 * without it. A removed row stays there, marked, and the lists leave it out (`parsePage`): so putting it back finds it.
 */
export function changeKeptLists(host: string, { profile, ids, was }: Taken, how: KeptListChange): void {
  const wanted = new Set(ids)
  const idOf = (row: KeptRow) => row?.path ?? row?.url ?? ''
  const changed = (row: KeptRow): KeptRow => {
    if (!row || !wanted.has(idOf(row))) return row
    if (how === 'deleted') return { ...row, exists: false } as KeptRow
    if (how === 'removed') return { ...row, removed: true }
    // Out since before this removal, unless it came up again after that (the host's own rule).
    const before = was?.[idOf(row)]
    if (before !== undefined && (row.timestamp ?? 0) <= before) return row
    const { removed: _, ...back } = row
    return back
  }
  changeKeptAnswers(host, (path, value) => {
    const url = new URL(path, 'https://hermes')
    if ((url.searchParams.get('profile') ?? 'default') !== profile) return undefined
    const key = url.pathname === ARTIFACTS_PATH ? 'items' : url.pathname === pinsPath() && how === 'deleted' ? 'pins' : null
    const rows = key && (value as Record<string, unknown> | null)?.[key]
    if (!key || !Array.isArray(rows) || !rows.some(row => wanted.has(idOf(row as KeptRow)))) return undefined
    return { ...(value as object), [key]: rows.map(changed) }
  })
}

/**
 * Which of `paths` the lists kept for `profile` have. On this host that's the file just deleted; on a machine of the
 * profile's own it isn't, and only Hermes can say which (`goneIn`), asked about these alone. All of them while a list of
 * the profile's is still on its way: it may have any, and lands as it was before the delete.
 */
export function keptPathsOf(host: string, paths: readonly string[], profile: string): string[] {
  const kept = new Set<string>()
  const keyOf = (path: string) => {
    const url = new URL(path, 'https://hermes')
    if ((url.searchParams.get('profile') ?? 'default') !== profile) return null
    return url.pathname === ARTIFACTS_PATH ? 'items' : url.pathname === pinsPath() ? 'pins' : null
  }
  if (isAnswerOut(host, path => keyOf(path) !== null)) return [...paths]
  eachKeptAnswer(host, (path, value) => {
    const key = keyOf(path)
    const rows = key && (value as Record<string, unknown> | null)?.[key]
    if (!Array.isArray(rows)) return
    for (const row of rows as KeptRow[]) if (row?.path) kept.add(row.path)
  })
  return paths.filter(path => kept.has(path))
}

/** Which of `paths` the host no longer has where `profile` works. Changes nothing; one it can't say, or didn't answer for, is left out. */
export async function goneIn(send: Send, profile: string, paths: readonly string[]): Promise<string[]> {
  const gone: string[] = []
  for (const some of chunks(paths, FILES_AT_ONCE))
    try {
      const answer = await send(withProfile(`${ARTIFACTS_PATH}/files/check`, profile), { ids: some }, 35_000)
      if ((answer as { ok?: unknown } | null)?.ok !== true) continue
      const rows = rowsOf(answer, 'files')
      gone.push(...some.filter(path => rows.get(path)?.refused === 'gone'))
    } catch (e) {
      console.warn(e)
    }
  return gone
}

/** Why a file stays, or how its delete went. */
export type FileStatus = 'deleted' | 'gone' | 'changed' | 'protected' | 'outside' | 'not_file' | 'saved_copy' | 'no_access' | 'failed' | 'unknown' | 'link'
const STATUSES: readonly string[] = ['deleted', 'gone', 'changed', 'protected', 'outside', 'not_file', 'saved_copy', 'no_access', 'failed', 'unknown']

/** One artifact the user asked to delete, as the host's check answered. */
export interface CheckedFile {
  item: ArtifactItem
  /** The profile its path is read in. */
  profile: string
  /** Where the file really is, its size and which version it is; none of them when it stays. */
  path?: string
  size?: number
  version?: string
  /** A link on the host's disk: it goes itself, and what it points to stays. */
  link?: boolean
  stays?: FileStatus
}

const byProfile = <T extends { profile: string }>(all: readonly T[]) => {
  const groups = new Map<string, T[]>()
  for (const one of all) groups.set(one.profile, [...(groups.get(one.profile) ?? []), one])
  return [...groups]
}
const rowsOf = (answer: unknown, key: 'files' | 'results') => {
  const rows = (answer as Record<string, unknown> | null)?.[key]
  return new Map((Array.isArray(rows) ? rows : []).map(row => [(row as { id?: unknown })?.id, row as Record<string, unknown>]))
}

/** Asks the host which files a delete would remove. Changes nothing, and throws when the host can't be asked. */
export async function checkFiles(send: Send, items: readonly ArtifactItem[], profileOf: (item: ArtifactItem) => string): Promise<CheckedFile[]> {
  const wanted = items.map((item): CheckedFile => ({ item, profile: profileOf(item), ...(item.path ? {} : { stays: 'link' as const }) }))
  for (const [profile, group] of byProfile(wanted.filter(file => !file.stays)))
    for (const some of chunks(group, FILES_AT_ONCE)) {
      const answer = await send(withProfile(`${ARTIFACTS_PATH}/files/check`, profile), { ids: some.map(file => file.item.path) }, 35_000)
      if ((answer as { ok?: unknown } | null)?.ok !== true) throw new Error('The host gave no answer CollaborativeIA can read')
      const rows = rowsOf(answer, 'files')
      for (const file of some) {
        const row = rows.get(file.item.path)
        if (typeof row?.path === 'string' && typeof row.version === 'string') {
          file.path = row.path
          file.version = row.version
          file.link = row.link === true
          if (typeof row.size === 'number') file.size = row.size
        } else file.stays = STATUSES.includes(row?.refused as string) ? (row!.refused as FileStatus) : 'failed'
      }
    }
  return wanted
}

/**
 * Everything saved in `profiles`, asked of the host as the files are checked, whichever chat it was saved from. Null when
 * one couldn't be read: the sheet says so, and never passes over a saved file that keeps no copy.
 */
export async function savedIn(get: Get, profiles: readonly (string | undefined)[]): Promise<ArtifactItem[] | null> {
  const saved: ArtifactItem[] = []
  try {
    for (const profile of new Set(profiles.map(p => p ?? 'default'))) saved.push(...parsePins(await get(pinsPath(profile), 20_000)))
    return saved
  } catch (e) {
    console.warn(e)
    return null
  }
}

/** A refusal: the host answered that it did nothing. A timeout or a lost connection says no such thing. */
const refused = (e: unknown) => {
  const code = (e as { code?: unknown } | null)?.code
  return typeof code === 'number' && code >= 400 && code < 500 && code !== 408
}

/** Deletes the files the user agreed to, and says how each went. Never sent twice: after no answer a file may be gone. */
export async function deleteFiles(send: Send, files: readonly CheckedFile[]): Promise<{ file: CheckedFile; status: FileStatus }[]> {
  const done: { file: CheckedFile; status: FileStatus }[] = []
  for (const [profile, group] of byProfile(files.filter(file => file.version && !file.stays)))
    for (const some of chunks(group, FILES_AT_ONCE)) {
      let rows: ReturnType<typeof rowsOf> | null = null
      let otherwise: FileStatus = 'unknown'
      try {
        rows = rowsOf(await send(withProfile(`${ARTIFACTS_PATH}/files/delete`, profile), { files: some.map(file => ({ id: file.item.path, version: file.version })) }, 35_000), 'results')
      } catch (e) {
        if (refused(e)) otherwise = 'failed'
        console.warn(e)
      }
      for (const file of some) {
        const status = rows?.get(file.item.path)?.status as string
        done.push({ file, status: STATUSES.includes(status) ? (status as FileStatus) : otherwise })
      }
    }
  return done
}

/** Whether the file is off the host now. */
export const isGone = (status: FileStatus) => status === 'deleted' || status === 'gone'

export function statusText(status: FileStatus): string {
  switch (status) {
    case 'gone':
      return t('No longer on the host')
    case 'changed':
      return t('Changed since you looked')
    case 'protected':
      return t('Protected, because it can hold keys or passwords')
    case 'outside':
      return t('Outside the folder this Hermes keeps files in')
    case 'not_file':
      return t('Not a file')
    case 'saved_copy':
      return t('The copy Saved keeps')
    case 'no_access':
      return t('Hermes isn’t allowed to delete it')
    case 'link':
      return t('A web link, with no file on the host')
    case 'unknown':
      return t('No answer from the host, so it may be gone')
    default:
      return t('Couldn’t be deleted')
  }
}
