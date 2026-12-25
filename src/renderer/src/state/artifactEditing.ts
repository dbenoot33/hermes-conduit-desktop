/**
 * Editing an artifact's original file from In This Chat and the Artifacts
 * page (desktop issue 1043), after the phone's WorkspaceDocumentPolicy
 * (hermes-conduit #4046): the file is saved through the Conduit plugin's
 * workspace routes on its own profile, rooted at its folder, with the
 * version its folder listed when editing began, so a file that changed on
 * the host meanwhile is never written over without asking. Kept copies,
 * files the user sent, a room's stored files and environment files open
 * for reading only.
 */
import { baseName, listPath, parentPath, parseListing, parsePreview, readTextPath, type WorkspaceListing } from './workspace'
import { openablePath, type ArtifactItem } from './artifacts'

/** The plugin's capability for its workspace routes, the save among them. */
export const WORKSPACE_FILES_CAPABILITY = 'workspace-files'

/** `.env`, `.env.*` and `.envrc`: Hermes keeps them to itself, and so does Conduit. */
export function isEnvironmentFile(path: string): boolean {
  const name = baseName(path).toLowerCase()
  return name === '.env' || name.startsWith('.env.') || name === '.envrc'
}

const CONFIG_EXTENSIONS = new Set(['config', 'conf', 'cfg', 'ini', 'json', 'jsonc', 'properties', 'toml', 'yaml', 'yml'])

/** A configuration file: its text stays hidden until shown, and a save asks before replacing it. */
export function isConfiguration(path: string): boolean {
  const name = baseName(path).toLowerCase()
  const dot = name.lastIndexOf('.')
  return isEnvironmentFile(path) || (dot > 0 && CONFIG_EXTENSIONS.has(name.slice(dot + 1)))
}

/** A file a group room keeps for its members (`…/conduit/room-files/<room>/<file>`). */
function isRoomFile(path: string): boolean {
  const at = path.lastIndexOf('/conduit/room-files/')
  if (!path.startsWith('/') || at < 0) return false
  const parts = path.slice(at + '/conduit/room-files/'.length).split('/')
  return parts.length === 2 && !!parts[0] && !!parts[1]
}

/** The path as spelled, its `.` and `..` resolved lexically; symlinks and the host's mappings are Hermes'. */
function normalized(path: string): string {
  const windows = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\')
  if (!windows && !path.startsWith('/') && !path.startsWith('~/')) return path
  const spelled = windows ? path.replace(/\\/g, '/').toLowerCase() : path
  const parts: string[] = []
  for (const part of spelled.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** Whether the original at `path` may be edited here: not an environment file or a room's stored file, however spelled. */
export function canEditPath(path: string): boolean {
  if (isEnvironmentFile(path) || isRoomFile(path)) return false
  const spelled = normalized(path)
  return !isEnvironmentFile(spelled) && !isRoomFile(spelled)
}

/**
 * Whether the viewer offers Edit on an artifact whose whole text it shows: the original, still on this host (a kept
 * copy or another dashboard's row reads only), one Hermes made rather than one the user sent, and not a page.
 */
export function canEditArtifact(item: ArtifactItem, text: { truncated?: boolean } | undefined, elsewhere: boolean): boolean {
  if (elsewhere || !text || text.truncated || item.kind === 'page' || item.source === 'attached') return false
  if (!item.exists || !item.path || openablePath(item) !== item.path) return false
  return canEditPath(item.path)
}

/** The folder a save is rooted at: the file's own. */
export const editRoot = (path: string) => parentPath(path)

/** The file's version (its date, in milliseconds) as its folder lists it: only the exact child of that folder. */
export function editVersion(path: string, listing: WorkspaceListing): number | undefined {
  const name = baseName(path)
  return listing.entries.find(entry => !entry.isDirectory && entry.name === name)?.mtime
}

/**
 * Whether leaving an editor drops words: typed over the text read, or put back to it while a save still carries others
 * to the host (desktop#2498), or may have (hermes-conduit#5372). `sent`: the text of each such save.
 */
export const hasUnsavedWords = (draft: string | undefined, read: string | undefined, ...sent: (string | undefined)[]): boolean =>
  draft !== undefined && (draft !== read || sent.some(text => text !== undefined && text !== draft))

/**
 * Whether a save's failure says the host wrote nothing: an answer that refuses it. A timeout, a dropped connection or
 * a server error can come after the write landed.
 */
export function saveRefused(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'number' && code >= 400 && code < 500 && code !== 408
}

/** What the host's text says of a save that failed without a refusal: it landed after all, never did, or can't be told. */
export const saveOutcome = (sent: string, before: string | undefined, now: string | undefined): 'landed' | 'lost' | 'unknown' =>
  now === undefined ? 'unknown' : now === sent ? 'landed' : now === before ? 'lost' : 'unknown'

/**
 * The words the host may have once a save failed, `earlier` being those of a save before it: its own when it can't be
 * told, unless it put the original back, which leaves the earlier ones in doubt. A refusal says nothing of them.
 */
export const unsettledAfter = (outcome: 'landed' | 'lost' | 'unknown' | 'refused', sent: string, before: string | undefined, earlier: string | undefined): string | undefined =>
  outcome === 'refused' || (outcome === 'unknown' && sent === before) ? earlier : outcome === 'unknown' ? sent : undefined

/** The file read again after such a save: its folder's date first, so it's never newer than the text. Null when either can't be read. */
export async function readBack(http: (method: 'GET', path: string, body: undefined, timeoutMs: number) => Promise<unknown>, root: string, path: string, profile?: string): Promise<{ text: string; version: number } | null> {
  try {
    const version = editVersion(path, parseListing(await http('GET', listPath(root, parentPath(path), profile), undefined, READ_BACK_MS)))
    const { text, binary, truncated } = parsePreview(await http('GET', readTextPath(path, profile), undefined, READ_BACK_MS))
    return version === undefined || binary || truncated ? null : { text, version }
  } catch {
    return null
  }
}

/** How long each of those reads may take: Save waits on them, on a host that just failed to answer in time. */
const READ_BACK_MS = 10_000
