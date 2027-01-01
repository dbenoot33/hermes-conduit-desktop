/**
 * How Projects is ordered, after the phone's ProjectOrder (Reinhard's request,
 * Eric 2026-12-05): Recent (by each project's latest chat), Name, or Custom,
 * picked from the sort button on the Projects heading. Home leads every order.
 * Custom is the person's own: a project dragged in place or moved with Move
 * Earlier or Later, which picks Custom from whatever order was showing, and a
 * project it doesn't name yet (one just made, or a folder Hermes found) goes
 * first, newest first.
 *
 * A project is its main folder, as the phone's project page gathers it across
 * profiles, and its id when it has none; under All a folder two profiles share
 * keeps their rows together. Hermes keeps no order for projects, so the choice
 * is kept here per host and goes to the host's synced preferences as
 * `projects.order`, `{"sort": "custom", "order": ["/srv/app", "p_1a2b"]}`,
 * which a phone with Sync across devices on reads and writes too.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Project } from './projects'
import { isGuestPrivate } from './guests'
import { installationId, PREFS_PATH } from './pinnedOrder'
import { t } from '../../../shared/i18n'

const NONE: ReadonlySet<string> = new Set()

export const PROJECT_ORDER_SYNC_KEY = 'projects.order'

export type ProjectSort = 'recent' | 'name' | 'custom'
export const PROJECT_SORTS: readonly ProjectSort[] = ['recent', 'name', 'custom']

export interface ProjectOrder {
  sort: ProjectSort
  /** Custom's order, by key (`projectKey`); the ones it doesn't name go first. */
  order: string[]
}

export const DEFAULT_ORDER: ProjectOrder = { sort: 'recent', order: [] }

export const sortTitle = (sort: ProjectSort) => (sort === 'name' ? t('Name') : sort === 'custom' ? t('Custom') : t('Recent'))

/** A folder as compared: trimmed, without a trailing slash (a Windows host's backslash too), as the phone's folderKey. */
export function folderKey(path: string | undefined): string | undefined {
  let folder = path?.trim() ?? ''
  while (folder.length > 1 && (folder.endsWith('/') || folder.endsWith('\\'))) folder = folder.slice(0, -1)
  return folder || undefined
}

/** A project's place in an order: its main folder, else its id. */
export const projectKey = (project: Project) => folderKey(project.path) ?? project.id

/**
 * When a project last had a chat, in ms: Hermes' own time, else its newest preview's. With one of `hidden` (Private
 * guests' chats) among its newest, that time can be theirs: the newest other preview's.
 */
export function lastActivity(project: Project, hidden: ReadonlySet<string> = NONE): number | undefined {
  const previews = hidden.size ? project.previews.filter(chat => !isGuestPrivate([chat.id, chat.lineageRoot], hidden)) : project.previews
  if (project.lastActive && previews.length === project.previews.length) return project.lastActive
  const times = previews.flatMap(chat => (chat.lastActive ? [chat.lastActive] : []))
  return times.length ? Math.max(...times) : undefined
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const byName = (a: Project, b: Project) => collator.compare(a.title, b.title) || (projectKey(a) < projectKey(b) ? -1 : projectKey(a) > projectKey(b) ? 1 : 0)

/**
 * Newest activity first; ones with none last, by name. A folder's activity is its newest row's, so under All one
 * folder's rows (one per profile) sit together, in their profiles' order (the sort is stable).
 */
function byRecent(projects: readonly Project[], hidden: ReadonlySet<string>): Project[] {
  const newest = new Map<string, number>()
  for (const project of projects) {
    const time = lastActivity(project, hidden)
    const key = projectKey(project)
    if (time !== undefined && time > (newest.get(key) ?? -Infinity)) newest.set(key, time)
  }
  return [...projects].sort((a, b) => {
    const x = newest.get(projectKey(a))
    const y = newest.get(projectKey(b))
    if (x !== undefined && y !== undefined && x !== y) return y - x
    if (x !== undefined && y === undefined) return -1
    if (x === undefined && y !== undefined) return 1
    return projectKey(a) === projectKey(b) ? 0 : byName(a, b)
  })
}

/** `projects` as Projects shows them: the Homes first, then the rest in the order picked. */
export function arrangedProjects(projects: readonly Project[], { sort, order }: ProjectOrder, hidden: ReadonlySet<string> = NONE): Project[] {
  const rest = projects.filter(p => !p.isHome)
  let ordered: Project[]
  if (sort === 'name') ordered = [...rest].sort(byName)
  else if (sort === 'custom' && order.length) {
    const place = new Map(order.map((key, i) => [key, i]))
    const recent = byRecent(rest, hidden)
    // Unnamed first, newest first, then the named in their order (the phone's BotOrder for rooms).
    ordered = recent
      .map((project, i) => ({ project, rank: place.get(projectKey(project)) ?? i - recent.length }))
      .sort((a, b) => a.rank - b.rank)
      .map(r => r.project)
  } else ordered = byRecent(rest, hidden)
  return [...projects.filter(p => p.isHome), ...ordered]
}

/** The shown projects' keys, Home left out, each once (under All two profiles' rows can share a folder). */
export function shownKeys(shown: readonly Project[]): string[] {
  return [...new Set(shown.filter(p => !p.isHome).map(projectKey))]
}

/** Custom from what `shown` shows: the order itself while Custom is picked, else the shown order. */
function base({ sort, order }: ProjectOrder, keys: readonly string[]): string[] {
  if (sort !== 'custom') return [...keys]
  const missing = keys.filter(k => !order.includes(k))
  return [...missing, ...order]
}

/** Custom with `moved` placed before `before` (null: after the last shown), the names not shown keeping their places. */
function placing(current: ProjectOrder, keys: readonly string[], moved: string, before: string | null): ProjectOrder {
  const full = base(current, keys).filter(k => k !== moved)
  const at = before ? full.indexOf(before) : -1
  if (at >= 0) full.splice(at, 0, moved)
  else {
    const last = [...keys].reverse().find(k => k !== moved)
    const after = last ? full.indexOf(last) : -1
    full.splice(after >= 0 ? after + 1 : full.length, 0, moved)
  }
  return { sort: 'custom', order: full }
}

/** Whether `project` can move `step` places (Move Earlier is -1) among `shown`. */
export function canMoveProject(project: Project, step: -1 | 1, shown: readonly Project[]): boolean {
  if (project.isHome) return false
  const keys = shownKeys(shown)
  const at = keys.indexOf(projectKey(project))
  return at >= 0 && at + step >= 0 && at + step < keys.length
}

/** Custom after Move Earlier (-1) or Later (1) among `shown`; the same order at either end. */
export function movingProject(current: ProjectOrder, project: Project, step: -1 | 1, shown: readonly Project[]): ProjectOrder {
  if (!canMoveProject(project, step, shown)) return current
  const keys = shownKeys(shown)
  const at = keys.indexOf(projectKey(project))
  const target = at + step
  // Down: before the one after the neighbour (or at the end).
  const before = step < 0 ? keys[target]! : (keys[target + 1] ?? null)
  return placing(current, keys, projectKey(project), before)
}

/** Custom after a drag of `moved` that ended over `over`, taking its place: carried on, after it; carried back, before it. */
export function droppingProject(current: ProjectOrder, moved: string, over: string, shown: readonly Project[]): ProjectOrder {
  const keys = shownKeys(shown)
  const from = keys.indexOf(moved)
  const to = keys.indexOf(over)
  if (from < 0 || to < 0 || from === to) return current
  const before = from < to ? (keys[to + 1] ?? null) : over
  return placing(current, keys, moved, before)
}

/** An order from a synced or saved value: an unknown sort reads as Recent. */
export function cleanProjectOrder(value: unknown): ProjectOrder {
  const object = (value && typeof value === 'object' ? value : {}) as { sort?: unknown; order?: unknown }
  const sort = PROJECT_SORTS.includes(object.sort as ProjectSort) ? (object.sort as ProjectSort) : 'recent'
  const keys = Array.isArray(object.order) ? object.order.flatMap(k => (typeof k === 'string' && folderKey(k) ? [folderKey(k)!] : [])) : []
  return { sort, order: [...new Set(keys)] }
}

/** The value saved and synced; null for Recent with no order kept. */
export const projectOrderValue = (order: ProjectOrder) => (order.sort === 'recent' && !order.order.length ? null : { sort: order.sort, order: order.order })

const STORAGE = 'conduit.projectOrder'

export function loadProjectOrder(host: string): ProjectOrder {
  try {
    return cleanProjectOrder(JSON.parse(localStorage.getItem(`${STORAGE}.${host}`) ?? 'null'))
  } catch {
    return DEFAULT_ORDER
  }
}

function saveProjectOrder(host: string, order: ProjectOrder): void {
  try {
    const value = projectOrderValue(order)
    if (value) localStorage.setItem(`${STORAGE}.${host}`, JSON.stringify(value))
    else localStorage.removeItem(`${STORAGE}.${host}`)
  } catch {
    // Kept for this window only.
  }
}

const same = (a: ProjectOrder, b: ProjectOrder) => a.sort === b.sort && a.order.length === b.order.length && a.order.every((k, i) => k === b.order[i])

type Http = (method: 'GET' | 'PUT', path: string, body?: unknown) => Promise<unknown>

/**
 * This host's Projects order: read from this computer, then the host's synced
 * copy once per connection, which wins (the phone's merge is replace). A change
 * saves here and goes to the host; a host without the route keeps it here.
 */
export function useProjectOrder(host: string, connected: boolean, http: Http) {
  const [order, setOrder] = useState<ProjectOrder>(() => loadProjectOrder(host))
  const asked = useRef('')
  useEffect(() => {
    setOrder(loadProjectOrder(host))
    asked.current = ''
  }, [host])
  useEffect(() => {
    if (!connected) asked.current = ''
    if (!host || !connected || asked.current === host) return
    asked.current = host
    let live = true
    http('GET', PREFS_PATH).then(
      response => {
        const values = (response as { values?: Record<string, { value?: unknown }> } | null)?.values
        if (!live || !values || !(PROJECT_ORDER_SYNC_KEY in values)) return
        const synced = cleanProjectOrder(values[PROJECT_ORDER_SYNC_KEY]?.value)
        setOrder(current => {
          if (same(current, synced)) return current
          saveProjectOrder(host, synced)
          return synced
        })
      },
      () => undefined
    )
    return () => {
      live = false
    }
  }, [host, connected, http])
  // The latest order, so a menu item or a drop that closed over an older render
  // still moves from what is on screen now, and change keeps one identity.
  const latest = useRef(order)
  latest.current = order
  const change = useCallback(
    (next: ProjectOrder | ((current: ProjectOrder) => ProjectOrder)) => {
      const value = typeof next === 'function' ? next(latest.current) : next
      if (same(value, latest.current)) return
      latest.current = value
      setOrder(value)
      saveProjectOrder(host, value)
      void http('PUT', PREFS_PATH, {
        installation_id: installationId(),
        device: 'CollaborativeIA for desktop',
        changes: { [PROJECT_ORDER_SYNC_KEY]: projectOrderValue(value) }
      }).catch(() => undefined)
    },
    [host, http]
  )
  return { order, change }
}
