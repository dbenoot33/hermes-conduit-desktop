/**
 * A project's pinboard (FEATURE_MAP "Project pinboard"): notes, files and
 * links pinned to the project's folder, which every new chat there starts
 * with. The plugin keeps them on the host in the folder's hidden
 * `.conduit/pinned/` (plugin capability `project-pins`), so the phone's
 * project page shows the same ones. Built from stephenlthorn's Project
 * Knowledge (desktop#2064), which kept them on one computer.
 */
import { withProfile } from './callSettings'

export const PROJECT_PINS_PATH = '/api/plugins/conduit_push/project-pins'
export const PROJECT_PINS_CAPABILITY = 'project-pins'
/** The plugin's limits: a note's text, a title, a line, a file. */
export const MAX_NOTE = 8000
export const MAX_TITLE = 120
export const MAX_LINE = 200
export const MAX_FILE_BYTES = 25 * 1024 * 1024
export const MAX_URL = 2048

export type PinKind = 'note' | 'file' | 'link'

export interface PinnedItem {
  id: string
  kind: PinKind
  title: string
  line?: string
  by?: string
  pinnedAt: number
  updatedAt: number
  /** A note's text. */
  text?: string
  /** A note's or a file's place on the host. */
  path?: string
  size?: number
  exists?: boolean
  url?: string
}

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0)

export function parsePin(raw: unknown): PinnedItem | null {
  if (!raw || typeof raw !== 'object') return null
  const row = raw as Record<string, unknown>
  const id = text(row.id)
  const kind = row.kind === 'note' || row.kind === 'file' || row.kind === 'link' ? row.kind : null
  if (!id || !kind) return null
  return {
    id,
    kind,
    title: text(row.title) ?? id,
    line: text(row.line),
    by: text(row.by),
    pinnedAt: number(row.pinned_at),
    updatedAt: number(row.updated_at),
    text: typeof row.text === 'string' ? row.text : undefined,
    path: text(row.path),
    size: typeof row.size === 'number' ? row.size : undefined,
    exists: typeof row.exists === 'boolean' ? row.exists : undefined,
    url: text(row.url)
  }
}

/** The board's items, the one pinned last first, or null for an answer that isn't one. */
export function parsePins(body: unknown): PinnedItem[] | null {
  if (!body || typeof body !== 'object') return null
  const json = body as Record<string, unknown>
  if (json.ok !== true || !Array.isArray(json.items)) return null
  return json.items.map(parsePin).filter((item): item is PinnedItem => item !== null)
}

export const listPath = (folder: string, profile?: string | null) =>
  `${PROJECT_PINS_PATH}?folder=${encodeURIComponent(folder)}${profile && profile !== 'default' ? `&profile=${encodeURIComponent(profile)}` : ''}`

export const actionPath = (action: 'add' | 'edit' | 'remove', profile?: string | null) =>
  withProfile(`${PROJECT_PINS_PATH}/${action}`, profile ?? undefined)

/** Whether a project has a pinboard: one with a folder of its own (Home has none). */
export const hasPinboard = (project: { path?: string; isHome: boolean }) => !project.isHome && !!project.path

/** What a row says under its title: a note's first words, else its line, else a link's address. */
export function pinSubtitle(item: PinnedItem): string {
  if (item.kind === 'note') return (item.text ?? '').replace(/\s+/g, ' ').trim()
  return item.line ?? item.url ?? ''
}

/** A file's bytes as the add route takes them. */
export function base64Of(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  let binary = ''
  for (let start = 0; start < view.length; start += 0x8000) binary += String.fromCharCode(...view.subarray(start, start + 0x8000))
  return btoa(binary)
}

/** A note's or a link's fields as the routes take them, trimmed; null when what it needs is missing. */
export function draftBody(kind: 'note' | 'link', draft: { title: string; text: string; line: string }): Record<string, string> | null {
  const title = draft.title.trim().slice(0, MAX_TITLE)
  const line = draft.line.trim().slice(0, MAX_LINE)
  if (kind === 'note') {
    const body = draft.text.trim()
    if (!body || body.length > MAX_NOTE) return null
    return { title, text: body }
  }
  const url = draft.text.trim()
  if (url.length > MAX_URL || !/^https?:\/\/\S+$/i.test(url)) return null
  return { title, url, line }
}
