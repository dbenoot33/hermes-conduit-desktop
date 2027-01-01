/**
 * Hermes' `MEDIA:<path>` delivery tags in a reply, after the phone's
 * GatewayMediaTags: a tag alone on its line (any path), a Markdown image or
 * link around one, or a tag mid-sentence whose path ends in a known
 * extension. Each becomes a file card; the words around it stay Markdown.
 * Tags inside code or a blockquote are examples, not files.
 */

import { pageAt, startsPageAt } from './htmlInReplies'
import { pageDirectives } from './livePages'
import { baseName } from './text'
import { isPulseAddedLine, withoutPulseAddedAmongWords } from './pulseAdded'
import { splitWorkLinks } from './workLinks'
import { withoutDesktopCards } from './desktopCards'
import { closesFence, mayHoldReplyCard, opensReplyCard, replyCardTitle } from './replyCardBlocks'

export type ReplyBlock =
  | { kind: 'markdown'; text: string }
  | { kind: 'media'; path: string; alt?: string }
  | { kind: 'preview'; path: string }
  /** HTML written in the reply itself, drawn as a page (htmlInReplies); `complete` once nothing more will join it. */
  | { kind: 'page'; html: string; complete: boolean }
  /** A conduit_show board, where the reply's `::conduit-board{id="cb-…"}` line places it (boards.ts placeBoards). */
  | { kind: 'board'; id: string }
  /** A Live Page the reply shows with `::page{id="…"}` (livePages.ts); `version` when it names one. */
  | { kind: 'livePage'; id: string; version: number | null }
  /** A card the reply writes as a `ui` block (replyCards.ts); `complete` once its fence closed. */
  | { kind: 'card'; markup: string; complete: boolean }

/** The plugin's board line, after the phone's TranscriptDirectives: at a word's start, its id `cb-` and 12 hex digits. */
const BOARD_LINE = /(?:^|(?<=\s))::conduit-board\{\s*id="(cb-[0-9a-f]{12})"\s*\}/g

/** The board lines in a line that name one of `ids`, each with where it stands; none inside a code span. */
function boardLines(line: string, ids: ReadonlySet<string>): { index: number; length: number; id: string }[] {
  const found: { index: number; length: number; id: string }[] = []
  for (const match of line.matchAll(BOARD_LINE)) {
    const index = match.index ?? 0
    const ticks = (line.slice(0, index).match(/`/g) ?? []).length
    if (ticks % 2 === 1 && line.indexOf('`', index) >= 0) continue
    if (ids.has(match[1]!)) found.push({ index, length: match[0].length, id: match[1]! })
  }
  return found
}

/**
 * Hermes Desktop's `::preview{file="…"}`, after the phone's TranscriptDirectives: the directive starts a
 * word (so `std::preview` isn't one), its file is `file="…"` or `file='…'`, and one without a file stays text.
 */
const PREVIEW = /(?:^|(?<=\s))::preview\{([^{}\n]{0,1024})\}/g
const FILE_ATTRIBUTE = /(?:^|\s)file=(?:"([^"]*)"|'([^']*)')/

/** The previews in a line, each with where it stands; none inside a code span. */
function previews(line: string): { index: number; length: number; path: string }[] {
  const found: { index: number; length: number; path: string }[] = []
  for (const match of line.matchAll(PREVIEW)) {
    const index = match.index ?? 0
    const ticks = (line.slice(0, index).match(/`/g) ?? []).length
    if (ticks % 2 === 1 && line.indexOf('`', index) >= 0) continue
    const attribute = FILE_ATTRIBUTE.exec(match[1] ?? '')
    const path = (attribute?.[1] ?? attribute?.[2] ?? '').trim()
    if (path) found.push({ index, length: match[0].length, path })
  }
  return found
}

/** Whether a preview's file draws in place; anything else gets a file card. */
export const isHtmlPage = (path: string) => /\.(?:html?|xhtml)$/i.test(path)

export const KNOWN_EXTENSIONS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'tiff',
  'tif',
  'heic',
  'heif',
  'svg',
  'mp4',
  'mov',
  'm4v',
  'avi',
  'mkv',
  'webm',
  '3gp',
  'mp3',
  'm2a',
  'wav',
  'ogg',
  'oga',
  'opus',
  'm4a',
  'aac',
  'flac',
  'caf',
  'aiff',
  'aif',
  'pdf',
  'docx',
  'doc',
  'odt',
  'rtf',
  'txt',
  'md',
  'epub',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'tsv',
  'json',
  'xml',
  'yaml',
  'yml',
  'kmz',
  'kml',
  'geojson',
  'gpx',
  'pptx',
  'ppt',
  'odp',
  'key',
  'pages',
  'numbers',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'apk',
  'ipa',
  'html',
  'htm'
]

const DIRECTIVES = ['[[audio_as_voice]]', '[[as_document]]']

const ROOT = String.raw`(?:~\/|\/|[A-Za-z]:[\\/])`
const EXT = [...KNOWN_EXTENSIONS].sort((a, b) => b.length - a.length).join('|')

const WHOLE_LINE = new RegExp(String.raw`^[\x60"'*_]{0,3}MEDIA:[^\S\n]*[\x60"']?(${ROOT}.*?)[\x60"']?[\x60"'*_]{0,3}\.?$`, 'i')
const MARKDOWN_LINK = new RegExp(String.raw`^!?\[([^\]]*)\]\([^\S\n]*MEDIA:[^\S\n]*[\x60"']?(${ROOT}[^)]*?)[\x60"']?[^\S\n]*\)$`, 'i')
const MID_LINE = new RegExp(
  String.raw`(?:!?\[([^\]]*)\]\()?[\x60"'*_]{0,3}MEDIA:[^\S\n]*[\x60"']?(${ROOT}\S+?\.(?:${EXT}))[\x60"']?(?=[\s\x60"'*_,;:)\]}]|$|\.(?:\s|$))[\x60"'*_]{0,3}\)?`,
  'gi'
)

export type MediaKind = 'image' | 'audio' | 'video' | 'file'

export function mediaKind(path: string): MediaKind {
  const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'heic', 'heif', 'svg'].includes(ext)) return 'image'
  if (['mp3', 'm2a', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'caf', 'aiff', 'aif'].includes(ext)) return 'audio'
  if (['mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', '3gp'].includes(ext)) return 'video'
  return 'file'
}

/** A Markdown table's rule line, the phone's `TranscriptDirectives.isTableHeader` test. */
const TABLE_RULE = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?$/

/**
 * The indexes of `lines` that are a Markdown table's (header, rule and rows), as the phone's
 * `TranscriptDirectives.readLines` finds them (desktop#526): a line with a `|` whose next line is a rule heads
 * a table, and its rows go on while each holds a `|`. A `|` in prose is not a table. Lines in a fenced block
 * are code, never a table.
 */
export function tableLines(lines: readonly string[]): Set<number> {
  const table = new Set<number>()
  let fence: string | null = null
  let end = -1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line)
    if (fence) {
      if (fenceMatch && fenceMatch[1]!.startsWith(fence)) fence = null
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!
      continue
    }
    if (index > end && line.includes('|') && index + 1 < lines.length && TABLE_RULE.test(lines[index + 1]!.trim())) {
      end = index + 1
      while (end + 1 < lines.length && lines[end + 1]!.includes('|') && lines[end + 1]!.trim()) end++
    }
    if (index <= end) table.add(index)
  }
  return table
}

/**
 * Splits a reply into Markdown runs and the files it delivers. With `boards`, the ids of the boards the reply
 * places, it is also cut at the first line naming each (phone issue 3215): the words on that line stay before
 * the board, and a line in a fence, a quote or a table is never a cut.
 */
export function splitReply(text: string, boards?: ReadonlySet<string>): ReplyBlock[] {
  const left = boards?.size && text.includes('::conduit-board{') ? new Set(boards) : null
  if (!left && !/MEDIA:/i.test(text) && !text.includes('::preview') && !text.includes('::page{') && !DIRECTIVES.some(d => text.includes(d)) && !/^ {0,3}</m.test(text) && !mayHoldReplyCard(text))
    return [{ kind: 'markdown', text }]
  const blocks: ReplyBlock[] = []
  let run: string[] = []
  const flush = () => {
    const joined = run.join('\n')
    if (joined.trim()) blocks.push({ kind: 'markdown', text: joined })
    run = []
  }
  let fence: string | null = null
  const lines = text.split('\n')
  const pagesNamed = text.includes('::page{')
  const table = left || pagesNamed ? tableLines(lines) : null
  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index]!
    const fenceMatch = /^\s*(```+|~~~+)/.exec(rawLine)
    if (fence) {
      run.push(rawLine)
      if (fenceMatch && fenceMatch[1]!.startsWith(fence)) fence = null
      continue
    }
    const opened = fenceMatch ? opensReplyCard(rawLine) : null
    if (opened) {
      let end = index + 1
      while (end < lines.length && !closesFence(lines[end]!, opened)) end++
      flush()
      blocks.push({ kind: 'card', markup: lines.slice(index + 1, end).join('\n'), complete: end < lines.length })
      index = end
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!
      run.push(rawLine)
      continue
    }
    // HTML written in the reply: a page, drawn as `::preview`'s are.
    if (startsPageAt(lines, index)) {
      const page = pageAt(lines, index)
      flush()
      blocks.push({ kind: 'page', html: lines.slice(page.start, page.end).join('\n').trim(), complete: page.complete })
      index = page.end - 1
      continue
    }
    let line = rawLine
    const hadDirective = DIRECTIVES.some(d => line.includes(d))
    for (const directive of DIRECTIVES) line = line.split(directive).join('')
    const trimmed = line.trim()
    if (hadDirective && !trimmed) continue
    const placed = left?.size && !trimmed.startsWith('>') && !table!.has(index) ? boardLines(trimmed, left) : []
    if (placed.length) {
      // Each board once: a second line naming it stays text, which the Markdown hides.
      const first = placed.filter(board => left!.delete(board.id))
      flush()
      // The words before each board stay before it; a line naming a board again keeps that as text.
      let cursor = 0
      for (const board of first) {
        const before = trimmed.slice(cursor, board.index).trim()
        if (before) blocks.push(...splitReply(before))
        blocks.push({ kind: 'board', id: board.id })
        cursor = board.index + board.length
      }
      const after = trimmed.slice(cursor).trim()
      if (after) run.push(after)
      continue
    }
    const live = trimmed.startsWith('>') || !trimmed.includes('::page{') || table?.has(index) ? [] : pageDirectives(trimmed)
    if (live.length) {
      // The words around a Live Page stay around it; each of them may deliver files of its own.
      let cursor = 0
      for (const found of live) {
        const before = trimmed.slice(cursor, found.index).trim()
        flush()
        if (before) blocks.push(...splitReply(before))
        blocks.push({ kind: 'livePage', id: found.page.id, version: found.page.version })
        cursor = found.index + found.length
      }
      const after = trimmed.slice(cursor).trim()
      if (after) blocks.push(...splitReply(after))
      continue
    }
    const drawn = trimmed.startsWith('>') ? [] : previews(trimmed)
    if (drawn.length) {
      let cursor = 0
      for (const page of drawn) {
        const before = trimmed.slice(cursor, page.index).trim()
        if (before) run.push(before)
        flush()
        blocks.push(isHtmlPage(page.path) ? { kind: 'preview', path: page.path } : { kind: 'media', path: page.path })
        cursor = page.index + page.length
      }
      const after = trimmed.slice(cursor).trim()
      if (after) run.push(after)
      continue
    }
    if (!/MEDIA:/i.test(trimmed) || trimmed.startsWith('>')) {
      run.push(hadDirective ? line : rawLine)
      continue
    }
    const link = MARKDOWN_LINK.exec(trimmed)
    if (link) {
      flush()
      blocks.push({ kind: 'media', path: link[2]!.trim(), alt: link[1]?.trim() || undefined })
      continue
    }
    const mid = [...trimmed.matchAll(MID_LINE)].filter(m => !insideCode(trimmed, m.index ?? 0))
    if (mid.length) {
      const files: ReplyBlock[] = []
      let rest = ''
      let cursor = 0
      for (const match of mid) {
        rest += trimmed.slice(cursor, match.index)
        cursor = (match.index ?? 0) + match[0].length
        files.push({ kind: 'media', path: match[2]!, alt: match[1]?.trim() || undefined })
      }
      rest += trimmed.slice(cursor)
      if (rest.trim()) run.push(rest.replace(/[^\S\n]{2,}/g, ' ').trimEnd())
      flush()
      blocks.push(...files)
      continue
    }
    const whole = WHOLE_LINE.exec(trimmed)
    if (whole) {
      flush()
      blocks.push({ kind: 'media', path: whole[1]!.trim() })
      continue
    }
    run.push(rawLine)
  }
  flush()
  return blocks
}

/** Whether the `MEDIA:` keyword of a match starting at `index` sits inside a `code span`. */
function insideCode(line: string, index: number): boolean {
  const keyword = line.toUpperCase().indexOf('MEDIA:', index)
  let ticks = 0
  for (let i = 0; i < keyword; i++) if (line[i] === '`') ticks++
  return ticks % 2 === 1 && line.indexOf('`', keyword) >= 0
}

/** A delivered file's name, never its path on the host. */
export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * A reply without its `::conduit-board{…}` lines and the plugin's `::conduit-pulse{…}` line, for what leaves the transcript (Copy, a quote, a live model's
 * text): the line draws a board here and means nothing anywhere else. A line in a fence, a code span, a quote or
 * a table is kept, as the reply draws it.
 */
export function withoutBoardLines(text: string): string {
  if (!text.includes('::conduit-board{') && !text.includes('::conduit-pulse{')) return text
  const kept: string[] = []
  let fence: string | null = null
  const lines = text.split('\n')
  const table = tableLines(lines)
  for (const [index, line] of lines.entries()) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line)
    if (fence) {
      if (fenceMatch && fenceMatch[1]!.startsWith(fence)) fence = null
    } else if (fenceMatch) fence = fenceMatch[1]!
    // The plugin's Pulse line (pulseAdded.ts) is this app's to draw, like a board's.
    else if (isPulseAddedLine(line)) continue
    // A `|` in prose is not a table: only a real table's lines keep their directive, as the phone reads them.
    else if ((line.includes('::conduit-board{') || line.includes('::conduit-pulse{')) && !line.trim().startsWith('>') && !table.has(index)) {
      // A Pulse line among the words is drawn as the line too, so it leaves with it (issue 1485).
      let words = withoutPulseAddedAmongWords(line)
      const among = words
      const found = [...among.matchAll(BOARD_LINE)].filter(match => {
        const index = match.index ?? 0
        const ticks = (among.slice(0, index).match(/`/g) ?? []).length
        return !(ticks % 2 === 1 && among.indexOf('`', index) >= 0)
      })
      for (const match of found.reverse()) words = words.slice(0, match.index ?? 0) + words.slice((match.index ?? 0) + match[0].length)
      if (words !== line) {
        if (words.trim()) kept.push(words.replace(/[^\S\n]{2,}/g, ' ').trimEnd())
        continue
      }
    }
    kept.push(line)
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * A reply's source as the words it draws, for finding a quote's words in it (desktop#1903): the same cards that
 * stay out of a selection and a passage search (NOT_REPLY_TEXT) are left out here, each by its own rule. A board
 * line and the Pulse line go as withoutBoardLines leaves them; a work link becomes its ref, or nothing, as
 * splitWorkLinks draws it; a Desktop card directive goes as withoutDesktopCards leaves it; and a file tag, a
 * `::preview`, a reply's HTML page, a card it writes and its delivery directives go with splitReply's blocks, keeping only Markdown.
 */
export function withoutDrawnCards(text: string): string {
  let words = withoutBoardLines(text)
  const work = splitWorkLinks(words)
  if (work) words = work.text
  words = withoutDesktopCards(words)
  return splitReply(words)
    .filter((block): block is Extract<ReplyBlock, { kind: 'markdown' }> => block.kind === 'markdown')
    .map(block => block.text)
    .join('\n\n')
}

/** A cron report's `@image:` / `@file:` line as a `MEDIA:` tag the reply renderer already draws (desktop#895). */
export function cronReportMediaTags(report: string): string {
  return reportLines(report)
    .map(({ line, literal }) => {
      if (literal) return line
      const reference = cronReportReference(line)
      return reference ? `${reference.indent}MEDIA:${reference.path}` : line
    })
    .join('\n')
}

/** A cron report without the lines that only deliver a file, for Read Aloud: a path is never said, even one no card draws. */
export function cronReportWords(report: string): string {
  return reportLines(report)
    .filter(({ line, literal }) => literal || !(cronReportReference(line) || /^\s*MEDIA:/i.test(line)))
    .map(({ line }) => line)
    .join('\n')
}

/**
 * A cron report folded to what the phone shows: a reference line (or a line that is only
 * an older plugin's `MEDIA:` tag) is just the file's name; every other line stays as written.
 * Fenced code and math blocks are left alone, as the open report draws them.
 */
export function cronReportPreview(report: string): string {
  return reportLines(report)
    .map(({ line, literal }) => {
      if (literal) return line
      const reference = cronReportReference(line)
      if (reference) return fileName(reference.path)
      const blocks = splitReply(line)
      if (blocks.length === 1 && (blocks[0]!.kind === 'media' || blocks[0]!.kind === 'preview')) return fileName(blocks[0]!.path)
      return line
    })
    .join('\n')
}

/** A report line, and whether it sits inside a fence or a math block the phone leaves as written. */
function reportLines(report: string): { line: string; literal: boolean }[] {
  let fence: string | null = null
  let math: '$$' | '\\[' | null = null
  return report.split('\n').map(raw => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const literal = fence !== null || math !== null
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line)
    if (fence) {
      if (fenceMatch && fenceMatch[1]!.startsWith(fence)) fence = null
    } else if (math === '$$') {
      if (line.includes('$$')) math = null
    } else if (math === '\\[') {
      if (line.includes('\\]')) math = null
    } else if (fenceMatch) {
      fence = fenceMatch[1]!
    } else if ((line.match(/\$\$/g) ?? []).length % 2 === 1) {
      math = '$$'
    } else if (line.includes('\\[') && !line.includes('\\]')) {
      math = '\\['
    }
    return { line, literal }
  })
}

/** The path of a whole-line reference, with its indentation; null when the phone would not draw it. */
function cronReportReference(line: string): { indent: string; path: string } | null {
  const match = /^([ \t]*)(?:(?:[-*+]|\d+[.)])[ \t]+)?@(?:image|file):(.+?)[ \t]*$/i.exec(line)
  if (!match) return null
  const value = match[2]!
  const quoted = /^`([^`\r\n]+)`$/.exec(value) ?? /^"([^"\r\n]+)"$/.exec(value) ?? /^'([^'\r\n]+)'$/.exec(value)
  const path = quoted ? quoted[1]! : /^\S+$/.test(value) ? value : null
  if (!path) return null
  // Two references run together, a backtick, a bare value that starts like a quote, or only quotes: not a reference.
  if (/@(?:image|file):/i.test(path) || path.includes('`') || /^["']/.test(path) || /^["']+$/.test(path)) return null
  return { indent: match[1]!, path }
}

/**
 * A reply as a voice model gets it, after the phone's GatewayMediaTags.namingFiles:
 * each delivered file or preview named, never given by its path (live models
 * are told of a file by name, #1449), and a page written in the reply said to be one.
 */
export function namingFiles(given: string): string {
  const text = withoutBoardLines(given)
  const blocks = splitReply(text)
  if (blocks.length === 1 && blocks[0]!.kind === 'markdown') return blocks[0]!.text
  return blocks
    .map(block =>
      block.kind === 'markdown'
        ? block.text
        : block.kind === 'board'
          ? ''
          : block.kind === 'page' || block.kind === 'livePage'
            ? '(a page in the chat)'
            : block.kind === 'card'
              ? `(a card in the chat${replyCardTitle(block.markup) ? `: ${replyCardTitle(block.markup)}` : ''})`
              : `${block.kind === 'media' && block.alt ? `${block.alt} ` : ''}(a file in the chat: ${fileName(block.path)})`
    )
    .join('\n')
}

/** A reply's blocks, with each run of `MEDIA:` pictures one after another joined into one (desktop#1161). */
export type ReplyPart = ReplyBlock | { kind: 'pictures'; paths: { path: string; name: string }[] }

export function joinReplyPictures(blocks: ReplyBlock[]): ReplyPart[] {
  const parts: ReplyPart[] = []
  for (const block of blocks) {
    if (block.kind === 'media' && mediaKind(block.path) === 'image') {
      const picture = { path: block.path, name: block.alt || baseName(block.path) }
      const last = parts[parts.length - 1]
      if (last?.kind === 'pictures') last.paths.push(picture)
      else if (last?.kind === 'media' && mediaKind(last.path) === 'image')
        parts[parts.length - 1] = { kind: 'pictures', paths: [{ path: last.path, name: last.alt || baseName(last.path) }, picture] }
      else parts.push(block)
    } else parts.push(block)
  }
  return parts
}

/**
 * Each Live Page block's React key, by the page and its version and how many
 * times the reply showed that page before, not by the block's place: a block
 * streaming in above the card shifts its index, and a key from the index
 * would mount the card again, reading the page and reloading its frame
 * mid-reply (issue 1814). Other blocks get none.
 */
export function livePageBlockKeys(blocks: readonly ({ kind: string } & Partial<{ id: string; version: number | null }>)[]): (string | undefined)[] {
  const seen = new Map<string, number>()
  return blocks.map(block => {
    if (block.kind !== 'livePage' || block.id === undefined) return undefined
    const page = `${block.id}:${block.version ?? ''}`
    const n = seen.get(page) ?? 0
    seen.set(page, n + 1)
    return `livePage:${page}:${n}`
  })
}
