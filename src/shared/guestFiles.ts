/**
 * Guest access stage 3 on the wire (hermes-conduit-notifier guest_protocol.py): the limits, and
 * the files, cards and bot pictures a page, a close or a bots reply carries. Shared by the main
 * process (guestSession.ts) and the renderer. Conduit on iPhone's twin is GuestFilesProtocol.swift.
 */

export const CHUNK_BYTES = 96 * 1024
export const MAX_FILE_BYTES = 16 * 1024 * 1024
export const MAX_FILES_PER_SEND = 10
/** The longest message a guest can send (guest_protocol.MAX_TEXT). */
export const MAX_TEXT = 32_000
/** Measured as the owner does, in code points: an emoji counts once, not as its two UTF-16 units. */
export const fitsMessage = (text: string) => text.length <= MAX_TEXT || (text.length <= 2 * MAX_TEXT && [...text].length <= MAX_TEXT)
export const FILE_WINDOW = 16

export type GuestFileKind = 'image' | 'audio' | 'video' | 'file'
/** A file the guest is shown, fetched by its offer id. */
export interface GuestFileRow { file: string; name: string; size: number; mime: string; kind: GuestFileKind }
/** A message's cards (`conduit_show`'s answer, cleaned by the owner). */
export interface GuestCardsRow { cards?: unknown[]; layout?: string; next?: string[]; markdown?: string }
export interface GuestAvatar { file: string; revision: string }
/** A file this computer uploaded, named on a send. */
export interface GuestUploadRef { upload: string; name: string }
export interface GuestVoiceRef { upload: string; name: string; words?: string }

const OFFER_ID = /^f\.[0-9a-f]{32}$/
const UPLOAD_ID = /^\d{8}-[0-9a-f]{32}$/
// What room_files_link._name_ok refuses: separators, : * ? " ' ` < > |, controls, zero-width and bidi marks.
const BAD_NAME = /[\\/\u0000-\u001f\u007f-\u009f:*?"'`<>|\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const MAX_NAME_BYTES = 255
const utf8 = new TextEncoder()
const bytes = (value: string) => utf8.encode(value).length
const KINDS = new Set<GuestFileKind>(['image', 'audio', 'video', 'file'])

/** An owner's guest inbox, as invites carry it: the only owner id a folder is named by. */
export const isOwnerInbox = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value)
export const isOfferId = (value: unknown): value is string => typeof value === 'string' && OFFER_ID.test(value)
export const isUploadId = (value: unknown): value is string => typeof value === 'string' && UPLOAD_ID.test(value)
export const isFileName = (value: unknown): value is string =>
  typeof value === 'string' && value.length >= 1 && bytes(value) <= MAX_NAME_BYTES && !BAD_NAME.test(value) && value !== '.' && value !== '..'

/** A name the owner takes: what it refuses becomes `_`, and a name past 255 UTF-8 bytes is cut at the end of its stem, keeping its extension. */
export function safeName(name: string): string {
  const cleaned = [...name].map((c) => (BAD_NAME.test(c) ? '_' : c)).join('').trim()
  const cut = fit(cleaned)
  return cut && cut !== '.' && cut !== '..' ? cut : 'file'
}

function fit(name: string): string {
  if (bytes(name) <= MAX_NAME_BYTES) return name
  const dot = name.lastIndexOf('.')
  const suffix = dot > 0 && bytes(name.slice(dot)) <= 17 ? name.slice(dot) : ''
  // One pass over the stem's code points, stopping at the byte budget: linear for any name.
  let budget = MAX_NAME_BYTES - bytes(suffix)
  let stem = ''
  for (const c of suffix ? name.slice(0, dot) : name) {
    const size = bytes(c)
    if (size > budget) break
    budget -= size
    stem += c
  }
  return stem + suffix
}

/** Chunks a file of `size` bytes is sent in: at least one, as the owner checks it. */
export const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES))

/** A new upload id: the UTC day and 32 random hex, as the owner's folder names. */
export function newUploadId(now: Date, randomHex: string): string {
  const day = `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`
  return `${day}-${randomHex}`
}

export function fileRows(value: unknown): GuestFileRow[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((row: unknown) => {
    const r = row as Record<string, unknown>
    if (!r || !isOfferId(r.file) || typeof r.name !== 'string' || typeof r.size !== 'number' || typeof r.mime !== 'string') return []
    const kind = KINDS.has(r.kind as GuestFileKind) ? (r.kind as GuestFileKind) : 'file'
    return [{ file: r.file, name: r.name, size: r.size, mime: r.mime, kind }]
  })
}

export function cardsRow(value: unknown): GuestCardsRow | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const out: GuestCardsRow = {}
  if (Array.isArray(v.cards) && v.cards.length) out.cards = v.cards.filter((c) => c && typeof c === 'object')
  if (typeof v.layout === 'string') out.layout = v.layout
  if (Array.isArray(v.next)) {
    const next = v.next.filter((n): n is string => typeof n === 'string' && n.length > 0)
    if (next.length) out.next = next
  }
  if (typeof v.markdown === 'string' && v.markdown) out.markdown = v.markdown
  return out.cards?.length || out.markdown ? out : null
}

export function avatarOf(value: unknown): GuestAvatar | undefined {
  const v = value as Record<string, unknown> | null
  if (!v || typeof v !== 'object' || !isOfferId(v.file) || typeof v.revision !== 'string' || !v.revision) return undefined
  return { file: v.file, revision: v.revision }
}

export const featuresOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((f): f is string => typeof f === 'string') : []

/** What kind of file a name is, as the owner sorts them (guest_files.kind_of). */
export function kindOfName(name: string): GuestFileKind {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'heic'].includes(ext)) return 'image'
  if (['m4a', 'mp3', 'wav', 'ogg', 'opus', 'aac'].includes(ext)) return 'audio'
  if (['mp4', 'mov', 'm4v', 'webm'].includes(ext)) return 'video'
  return 'file'
}
