/**
 * The chat list's "In messages", after the phone's SessionContentSearch:
 * the search field filters the listed chats by title and preview at once,
 * and this asks Hermes' own `GET /api/sessions/search` for chats whose
 * messages hold the words, so a chat that only talked about something is
 * found too. Hermes marks the matched words `>>>like this<<<`. No row says
 * which message matched, so a match opens its chat. A Hermes without the
 * route (404, 405, 410) isn't asked again on that host. Another combined
 * dashboard's chats are searched too, through its kept connection, as the
 * phone's In messages searches them (#3280): each match names its host and
 * opens there in place, as its row does.
 */
import { useEffect, useState } from 'react'
import { searchQuery } from './chatFinder'
import { isGuestPrivate, readGuestChats, withGuestStarter } from './guests'
import { isLegacyKanbanWorker, type ChatRow } from './chats'
import type { WorkMatch } from './workSide'

export const MIN_QUERY = 2
/** Matches shown; Hermes is asked for three times as many, since old Kanban workers pass its source filter and are dropped after. */
export const RESULT_LIMIT = 20
const SEARCH_LIMIT = RESULT_LIMIT * 3
const NOT_CHATS = 'kanban,oneshot,tool'

export interface SnippetRun {
  text: string
  match: boolean
}

export interface ContentHit {
  /** The conversation's live tip, which opens it. */
  sessionId: string
  lineageRoot?: string
  title: string
  snippet: SnippetRun[]
  /** Seconds since the epoch. */
  lastActive?: number
  archived: boolean
  /** The profile it was found in. */
  profile: string
  /** Another combined dashboard's, read through its kept connection; none for this one's. */
  host?: string
  /** The guest who started it, as a listed row has it (ChatRow.guestStarter); read with another dashboard's exclusions. */
  guestStarter?: string | null
}

/** One profile In messages asks: this dashboard's (`far` false) or another combined one's. */
export interface SearchTarget {
  host: string
  profile: string
  far?: boolean
}

export interface ContentRow {
  key: string
  /** The chat to open: the listed row when there is one. */
  row: ChatRow
  /** The list holds this chat (shown or filtered out), so its row's right-click menu applies; the phone's row.session. */
  known: boolean
  snippet: SnippetRun[]
  /** The bot's workstream it was found in: it shows and opens as one. */
  work?: WorkMatch
}

/** Hermes session_rules/session_ids.py. Only complete IDs bypass the word tokenizer off-page. */
export const isSessionId = (text: string) => /^(?:\d{8}_\d{6}_[a-f0-9]{6,32}|cron_[\w.-]+_\d{8}_\d{6}|bg_(?:\d{6}_)?[a-f0-9]{6}|(?:room|run)_[a-f0-9]{32}|api_\d{9,}_[a-f0-9]{8}|api-[a-f0-9]{16}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/.test(text)

export const matchesSessionId = (row: ChatRow, id: string) => row.id === id || row.lineageRoot === id

/** The words Hermes can search, or null while there's too little to ask about. */
export function searchableQuery(raw: string): string | null {
  const trimmed = raw.trim()
  if ([...trimmed].length < MIN_QUERY) return null
  return isSessionId(trimmed) ? trimmed : searchQuery(trimmed) || null
}

export function contentSearchPath(query: string, profile: string): string {
  const path = `/api/sessions/search?q=${encodeURIComponent(query)}&limit=${SEARCH_LIMIT}&exclude_sources=${NOT_CHATS}`
  return profile && profile !== 'default' ? `${path}&profile=${encodeURIComponent(profile)}` : path
}

export const isUnsupported = (code?: number) => code === 404 || code === 405 || code === 410

const oneLine = (raw: string) =>
  raw
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
    .replace(/^\.\.\./, '…')
    .replace(/\.\.\.$/, '…')

function merged(runs: SnippetRun[]): SnippetRun[] {
  const out: SnippetRun[] = []
  for (const run of runs) {
    if (!run.text) continue
    const last = out[out.length - 1]
    if (last && last.match === run.match) last.text += run.text
    else out.push({ ...run })
  }
  return out
}

/** `line` with every case-insensitive occurrence of the query's words as a match. */
function highlighting(line: string, query: string): SnippetRun[] {
  const words = query.split(/\s+/).filter(Boolean)
  if (!line) return []
  if (!words.length) return [{ text: line, match: false }]
  const pattern = new RegExp(words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu')
  const runs: SnippetRun[] = []
  let cursor = 0
  for (const found of line.matchAll(pattern)) {
    if (!found[0]) continue
    runs.push({ text: line.slice(cursor, found.index), match: false }, { text: found[0], match: true })
    cursor = found.index! + found[0].length
  }
  runs.push({ text: line.slice(cursor), match: false })
  return merged(runs)
}

/**
 * Hermes' snippet on one line, its marks as matches. A `>>>` with no `<<<`
 * before the next `>>>` is the message's own text. A snippet with no marks
 * (a session-id hit, a short CJK query) gets the query's words marked.
 */
export function parseSnippet(raw: string, query: string): SnippetRun[] {
  const line = oneLine(raw)
  const runs: SnippetRun[] = []
  let rest = line
  let inMatch = false
  while (rest) {
    let at = -1
    if (inMatch) at = rest.indexOf('<<<')
    else {
      let from = 0
      for (;;) {
        const open = rest.indexOf('>>>', from)
        if (open < 0) break
        const close = rest.indexOf('<<<', open + 3)
        if (close < 0) break
        const next = rest.indexOf('>>>', open + 3)
        if (next >= 0 && next < close) {
          from = next
          continue
        }
        at = open
        break
      }
    }
    if (at < 0) {
      runs.push({ text: rest, match: inMatch })
      break
    }
    runs.push({ text: rest.slice(0, at), match: inMatch })
    rest = rest.slice(at + 3)
    inMatch = !inMatch
  }
  if (!runs.some(r => r.match && r.text)) return highlighting(line, query)
  return merged(runs.map(r => ({ ...r, text: r.text.replace(/<<</g, '') })))
}

type Raw = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '')
const seconds = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN
  return Number.isFinite(n) && n > 0 ? n : undefined
}

/** The response's chats in Hermes' order, each once, the first twenty; null when it isn't a search answer. */
export function hitsFrom(response: unknown, query: string, profile: string, host?: string): ContentHit[] | null {
  const rows = ((response ?? {}) as Raw).results
  if (!Array.isArray(rows)) return null
  const exact = isSessionId(query)
  const seen = new Set<string>()
  return rows
    .flatMap((raw): ContentHit[] => {
      const row = (raw ?? {}) as Raw
      const id = (str(row.session_id) || str(row.id)).trim()
      if (!id || seen.has(id) || isLegacyKanbanWorker(str(row.source), str(row.preview))) return []
      seen.add(id)
      const root = str(row.lineage_root).trim()
      if (exact && id !== query && root !== query) return []
      return [
        {
          sessionId: id,
          lineageRoot: root || undefined,
          title: str(row.title).trim(),
          snippet: parseSnippet(str(row.snippet), query),
          lastActive: seconds(row.last_active) ?? seconds(row.session_started) ?? seconds(row.started_at),
          archived: row.archived === true,
          profile,
          ...(host ? { host } : {})
        }
      ]
    })
    .slice(0, RESULT_LIMIT)
}

const scoped = (profile: string | undefined, id: string, host?: string) => `${host ?? ''}\u001f${(profile || 'default').toLowerCase()}\u001f${id}`
const rowScoped = (row: ChatRow) => {
  const host = (row as ChatRow & { host?: unknown }).host
  return scoped(row.profile, row.id, typeof host === 'string' ? host : undefined)
}

/**
 * The matches the list doesn't already show: a hit for a chat among
 * `listed` (the title and preview matches on screen) is left out, as is an
 * archived one. `known` is every chat Conduit has listed, for the title and
 * the row it opens; `allowed`, while a filter is on, keeps only its chats.
 * Another dashboard's hit is matched against its own host's rows only, and
 * one the list doesn't hold opens as that host's row; `allowed` (this
 * dashboard's filters) leaves it alone. `workOf` says which hits are a bot's
 * workstreams: they come as those, and a filter, which is about chats, drops them.
 */
export function contentRows(hits: ContentHit[], listed: ChatRow[], known: ChatRow[], allowed?: ChatRow[], workOf?: (hit: ContentHit) => WorkMatch | null): ContentRow[] {
  const listedIds = new Set(listed.map(rowScoped))
  const knownById = new Map(known.map(r => [rowScoped(r), r]))
  const allowedIds = allowed ? new Set(allowed.map(rowScoped)) : null
  const shown = new Set<string>()
  // One Hermes saved at two combined addresses answers both searches: its chat is listed once, this host's first, then
  // the first far host's, as the list lists it (keptHosts otherHostsChats).
  const bare = (hit: ContentHit) => [hit.sessionId, ...(hit.lineageRoot ? [hit.lineageRoot] : [])]
  const ordered = [...hits.filter(hit => !hit.host), ...hits.filter(hit => hit.host)]
  const answered = new Set<string>()
  const firstAnswers = new Set<ContentHit>()
  for (const hit of ordered) {
    if (bare(hit).some(id => answered.has(id))) continue
    firstAnswers.add(hit)
    for (const id of bare(hit)) answered.add(id)
  }
  return hits.flatMap((hit): ContentRow[] => {
    const ids = [hit.sessionId, ...(hit.lineageRoot ? [hit.lineageRoot] : [])].map(id => scoped(hit.profile, id, hit.host))
    if (ids.some(id => listedIds.has(id)) || hit.archived) return []
    if (!firstAnswers.has(hit)) return []
    const work = workOf?.(hit)
    if (allowedIds && (work || (!hit.host && !ids.some(id => allowedIds.has(id))))) return []
    const knownRow = ids.map(id => knownById.get(id)).find(Boolean)
    const row: ChatRow = knownRow ?? {
      id: hit.sessionId,
      title: hit.title,
      profile: hit.profile === 'default' ? undefined : hit.profile,
      pinned: false,
      activeAt: hit.lastActive ? hit.lastActive * 1000 : undefined,
      ...(hit.host ? { host: hit.host } : {}),
      ...(hit.guestStarter !== undefined ? { guestStarter: hit.guestStarter } : {})
    }
    const key = work?.key ?? rowScoped(row)
    if (shown.has(key)) return []
    shown.add(key)
    return [{ key, row, known: !!knownRow, snippet: hit.snippet, ...(work ? { work } : {}) }]
  })
}

/** Hosts whose Hermes has no search route: not asked again while Conduit runs. */
const unsupportedHosts = new Set<string>()

const targetKey = (target: SearchTarget) => `${target.far ? '1' : '0'}\u001f${target.host}\u001f${target.profile}`
const targetFrom = (key: string): SearchTarget => {
  const [far, host, profile] = key.split('\u001f')
  return { far: far === '1', host, profile }
}

/**
 * Follows the search field: debounced, the profiles searched one request
 * each (the one shown first), this dashboard's and any other combined
 * dashboard's in `targets`, only the latest query's answer kept. A host
 * without the route isn't asked again; other failures keep the list's own
 * matches and say nothing.
 */
export function useContentSearch(raw: string, targets: SearchTarget[], http: (target: SearchTarget, path: string) => Promise<unknown>) {
  const query = searchableQuery(raw)
  const key = targets.map(targetKey).join('\n')
  const [state, setState] = useState<{ query: string | null; key: string; hits: ContentHit[]; searching: boolean }>({ query, key, hits: [], searching: false })
  useEffect(() => {
    const asked = key ? key.split('\n').map(targetFrom).filter(target => !unsupportedHosts.has(target.host)) : []
    if (!query || !asked.length) {
      setState({ query, key, hits: [], searching: false })
      return
    }
    let live = true
    setState({ query, key, hits: [], searching: true })
    const timer = setTimeout(async () => {
      const results = await Promise.all(
        asked.map(target =>
          http(target, contentSearchPath(query, target.profile)).then(
            response => hitsFrom(response, query, target.profile, target.far ? target.host : undefined) ?? [],
            (e: { code?: number }) => {
              if (isUnsupported(e?.code)) unsupportedHosts.add(target.host)
              return [] as ContentHit[]
            }
          )
        )
      )
      // An off-page ID hit may be Private. Kept dashboards have no live exclusion
      // set in ChatList, so check their message matches too, once per answering host.
      if (live) {
        const exact = isSessionId(query)
        const hosts = new Map(asked.filter((target, index) => results[index].length && (exact || target.far)).map(target => [target.host, target]))
        await Promise.all([...hosts.values()].map(async target => {
          const guests = await readGuestChats(path => http(target, path))
          asked.forEach((source, index) => {
            if (source.host === target.host) results[index] = guests ? results[index]
              .filter(hit => !isGuestPrivate([hit.sessionId, hit.lineageRoot], guests.hidden))
              .map(hit => ({ ...hit, guestStarter: withGuestStarter({ id: hit.sessionId, lineageRoot: hit.lineageRoot, profile: hit.profile }, guests).guestStarter })) : []
          })
        }))
      }
      if (live) setState({ query, key, hits: results.flat(), searching: false })
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [query, key, http])
  // Never paint a previous host's or the preceding text query's results before the effect clears them.
  return state.query === query && state.key === key ? state : { hits: [], searching: !!query }
}
