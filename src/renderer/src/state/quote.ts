/**
 * Copy and Quote on a message, after the phone's ChatQuote. A message's own
 * words quote into the draft as a Markdown blockquote; a whole reply
 * attaches as a "Replying to" chip and travels ahead of the next message
 * behind a marker line, which every Conduit reads back as a compact card:
 *
 *     [Replying to your earlier message]
 *     > the earlier reply,
 *     > line by line
 *
 *     the user's message
 *
 * In a room the marker names whose message it was ("[Replying to Atlas]"),
 * and the quote and the name are defanged so only the user's own words
 * mention anyone.
 */
import { splitReply, withoutBoardLines, withoutDrawnCards } from './media'
import { replyMarkdown, type MarkdownNode } from './replyMarkdown'
import { remarkHtmlTags } from './htmlInReplies'
import { fencedCard } from './replyCardBlocks'

/** Protocol text, not translated: Hermes and its model read it, and every Conduit parses it. */
export const REPLY_MARKER = '[Replying to your earlier message]'
const ROOM_PREFIX = '[Replying to '

/** `text` as a Markdown blockquote: `> ` on each line, a bare `>` on blank ones; "" when there's nothing to quote. */
export function blockquote(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n').map(line => line.replace(/\s+$/, ''))
  const first = lines.findIndex(line => line !== '')
  if (first < 0) return ''
  let last = lines.length - 1
  while (lines[last] === '') last--
  return lines
    .slice(first, last + 1)
    .map(line => (line ? `> ${line}` : '>'))
    .join('\n')
}

/** The draft with `quote` after what's typed, then an empty line for the reply. */
export function insertQuote(quote: string, draft: string): string {
  if (!quote) return draft
  const kept = draft.replace(/\s+$/, '')
  return kept ? `${kept}\n\n${quote}\n\n` : `${quote}\n\n`
}

/** A one-line plain preview of a Markdown reply, for the chip and the card. */
export function excerpt(markdown: string, limit = 200): string {
  const words: string[] = []
  let length = 0
  for (const raw of markdown.split('\n')) {
    if (length > limit) break
    let line = raw.trim()
    if (line.startsWith('```') || line.startsWith('~~~')) continue
    line = drawnLine(line)
    line = line.replace(/\*\*|__|`/g, '')
    if (line) {
      words.push(line)
      length += line.length + 1
    }
  }
  const joined = words.join(' ').replace(/\s+/g, ' ')
  return joined.length > limit ? `${joined.slice(0, limit).trim()}…` : joined
}

/** False only for what runs as a slash command (a `/name`, no files): the reply waits for the next message. */
export function carriesReply(draft: string, hasAttachments: boolean): boolean {
  if (hasAttachments) return true
  const trimmed = draft.trimStart()
  if (!trimmed.startsWith('/')) return true
  return trimmed.replace(/^\/+/, '').trim() === ''
}

export function replyEnvelope(reply: string, message: string): string {
  const quote = blockquote(reply)
  return quote ? `${REPLY_MARKER}\n${quote}\n\n${message}` : message
}

/** A sent message's quoted reply and the user's own words, or null when it isn't one. */
export function parseReplyEnvelope(content: string): { quote: string; message: string } | null {
  if (!content.startsWith(`${REPLY_MARKER}\n`)) return null
  const lines = content.slice(REPLY_MARKER.length + 1).split('\n')
  const quoted: string[] = []
  let i = 0
  while (i < lines.length && lines[i]!.startsWith('>')) {
    const unquoted = lines[i]!.slice(1)
    quoted.push(unquoted.startsWith(' ') ? unquoted.slice(1) : unquoted)
    i++
  }
  if (!quoted.length) return null
  if (i < lines.length) {
    if (lines[i] !== '') return null
    i++
  }
  return { quote: quoted.join('\n'), message: lines.slice(i).join('\n') }
}

/** `@name` with a word joiner after the `@`, so a quote mentions nobody. */
export function defanged(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9])/g, '@⁠')
}

export function refanged(text: string): string {
  return text.replace(/@⁠/g, '@')
}

export function roomReplyText(quoting: string, author: string, message: string): string {
  const quote = blockquote(defanged(quoting))
  if (!quote) return message
  const name = defanged(author.replace(/]/g, ')').replace(/\n/g, ' '))
  return `${ROOM_PREFIX}${name}]\n${quote}\n\n${message}`
}

/** A room message's quoted author, quote and own words, or null when it isn't a reply. */
export function parseRoomReply(content: string): { author: string; quote: string; message: string } | null {
  if (!content.startsWith(ROOM_PREFIX)) return null
  const end = content.indexOf('\n')
  if (end < 0) return null
  const header = content.slice(0, end)
  if (!header.endsWith(']')) return null
  const author = header.slice(ROOM_PREFIX.length, -1)
  if (!author) return null
  const body = parseReplyEnvelope(REPLY_MARKER + content.slice(end))
  if (!body) return null
  return { author: refanged(author), quote: refanged(body.quote), message: body.message }
}

/** A reply as Copy puts it on the clipboard: its words, and each file it delivered by its path. */
export function copyableReply(text: string): string {
  return splitReply(withoutBoardLines(text))
    // `splitReply` is called without board ids here, so no board block can appear;
    // the branch only keeps the union exhaustive.
    .map(block => (block.kind === 'markdown' ? block.text.trim() : block.kind === 'board' || block.kind === 'livePage' ? '' : block.kind === 'page' ? block.html : block.kind === 'card' ? fencedCard(block.markup) : block.path))
    .filter(Boolean)
    .join('\n\n')
}

/** The same text as a quote holds it, for finding the reply a card quoted. */
export function sameQuotedText(a: string, b: string): boolean {
  const quoted = blockquote(a)
  return quoted !== '' && quoted === blockquote(b)
}

/**
 * A quote on its way with the next message: a whole message (the ⋯ menu's Quote) or a passage selected in a reply
 * (issue 1672). The composer holds several, numbered in order, each with an optional comment.
 */
export interface ReplyReference {
  author: string
  text: string
  /** What the user says about this quote, sent under it. */
  comment?: string
  /** The transcript row it came from, where its numbered mark is drawn while it waits. */
  source?: string
  /** A passage of that row, marked where it stands; a whole message is marked by its number alone. */
  passage?: true
  /** Which showing of the passage in its row was selected, from 0, when the row holds it more than once (issue 4524). */
  at?: number
  /** A room message's thread: the reply goes in that discussion, not a new one. */
  threadId?: string
}

/**
 * Several quotes, or one with a comment, as they travel (issue 1672): a marker line, then each quote as a numbered
 * list item holding the quote and, under it, the comment, then the user's own words. Plain Markdown, so Hermes and a
 * Conduit that doesn't parse it read a numbered list of quotes; every Conduit that does draws a numbered card for
 * each. One quote with no comment keeps REPLY_MARKER's envelope.
 *
 *     [Replying to parts of earlier messages]
 *     1. > the first passage,
 *        > line by line
 *
 *        what the user says about it
 *
 *     2. > the second passage
 *
 *     the user's message
 */
export const PARTS_MARKER = '[Replying to parts of earlier messages]'

/** One numbered quote in a sent message: the quoted words and the comment under them ("" when none). */
export interface QuotedPart {
  quote: string
  comment: string
}

export function partsEnvelope(parts: readonly { text: string; comment?: string }[], message: string): string {
  const lines = [PARTS_MARKER]
  let n = 0
  for (const part of parts) {
    const quoted = blockquote(part.text)
    if (!quoted) continue
    n++
    const pad = ' '.repeat(`${n}. `.length)
    const [first, ...rest] = quoted.split('\n')
    lines.push(`${n}. ${first}`, ...rest.map(line => pad + line))
    const comment = commentLines(part.comment)
    if (comment.length) lines.push('', ...comment.map(line => (line ? pad + line : '')))
    lines.push('')
  }
  if (!n) return message
  return `${lines.join('\n')}\n${escapingNextItem(message, n)}`
}

/**
 * The user's words, with a first line that would read as the next quote (`3. >` after two) escaped as Markdown
 * escapes a list number, `3\. >`: Markdown still draws `3. >`, and a reader takes it as the message (issue 4524).
 * parsePartsEnvelope takes the backslash off again. The phone writes and reads it the same way.
 */
function escapingNextItem(message: string, count: number): string {
  const number = `${count + 1}`
  return message.startsWith(`${number}. >`) ? `${number}\\${message.slice(number.length)}` : message
}

/** A comment's lines, trailing spaces and surrounding blank lines dropped. */
function commentLines(comment: string | undefined): string[] {
  const lines = (comment ?? '').replace(/\r\n/g, '\n').split('\n').map(line => line.replace(/\s+$/, ''))
  const first = lines.findIndex(line => line !== '')
  if (first < 0) return []
  let last = lines.length - 1
  while (lines[last] === '') last--
  return lines.slice(first, last + 1)
}

const unquoted = (line: string) => {
  const rest = line.slice(1)
  return rest.startsWith(' ') ? rest.slice(1) : rest
}

/** A sent message's numbered quotes, their comments and the user's own words, or null when it isn't one. */
export function parsePartsEnvelope(content: string): { parts: QuotedPart[]; message: string } | null {
  if (!content.startsWith(`${PARTS_MARKER}\n`)) return null
  const lines = content.slice(PARTS_MARKER.length + 1).split('\n')
  const parts: QuotedPart[] = []
  let i = 0
  for (;;) {
    const head = `${parts.length + 1}. `
    // Items after the first stand after a blank line.
    if (parts.length && lines[i] === '' && lines[i + 1]?.startsWith(`${head}>`)) i++
    if (i >= lines.length || !lines[i]!.startsWith(`${head}>`)) break
    const pad = ' '.repeat(head.length)
    const quote = [unquoted(lines[i]!.slice(head.length))]
    i++
    while (i < lines.length && lines[i]!.startsWith(`${pad}>`)) quote.push(unquoted(lines[i++]!.slice(pad.length)))
    const comment: string[] = []
    // The comment: lines indented under the item, after a blank line; blank lines inside it are kept.
    while (i < lines.length && lines[i] === '') {
      let next = i
      while (next < lines.length && lines[next] === '') next++
      if (next >= lines.length || !lines[next]!.startsWith(pad) || !lines[next]!.trim()) break
      if (comment.length) for (let blank = i; blank < next; blank++) comment.push('')
      i = next
      while (i < lines.length && lines[i]!.startsWith(pad) && lines[i]!.trim()) comment.push(lines[i++]!.slice(pad.length))
    }
    parts.push({ quote: quote.join('\n'), comment: comment.join('\n') })
  }
  if (!parts.length) return null
  if (i < lines.length) {
    if (lines[i] !== '') return null
    i++
  }
  const message = lines.slice(i).join('\n')
  const number = `${parts.length + 1}`
  return { parts, message: message.startsWith(`${number}\\. >`) ? number + message.slice(number.length + 1) : message }
}

/** The text a chat sends for `message` with `quotes`: one plain quote as REPLY_MARKER's envelope, more (or a comment) as PARTS_MARKER's. */
export function quotedMessage(quotes: readonly ReplyReference[], message: string): string {
  if (!quotes.length) return message
  if (quotes.length === 1 && !quotes[0]!.comment?.trim()) return replyEnvelope(quotes[0]!.text, message)
  return partsEnvelope(quotes, message)
}

/** The quotes a sent message carried, back as the composer holds them (Edit and resend, /undo), with its own words. */
export function parseQuotedMessage(content: string, author: string): { quotes: ReplyReference[]; message: string } | null {
  const parts = parsePartsEnvelope(content)
  if (parts) return { quotes: parts.parts.map(part => ({ author, text: part.quote, ...(part.comment ? { comment: part.comment } : {}) })), message: parts.message }
  const envelope = parseReplyEnvelope(content)
  return envelope ? { quotes: [{ author, text: envelope.quote }], message: envelope.message } : null
}

/** Where `quote` already waits in `quotes`, or -1. A quote given back by /undo has no row: it's the same as one quoted again from its reply. */
export function quoteIndex(quotes: readonly ReplyReference[], quote: ReplyReference): number {
  return quotes.findIndex(q => q.text === quote.text && (q.source === quote.source || !q.source || !quote.source))
}

/** The composer's quotes with `quote` added: a passage or message already there isn't added twice. Quoted again, it keeps both comments. */
export function addingQuote(quotes: readonly ReplyReference[], quote: ReplyReference): ReplyReference[] {
  const index = quoteIndex(quotes, quote)
  if (index < 0) return [...quotes, quote]
  // Quoted again from its reply: the chip takes the row and the showing quoted now, so its mark shows there.
  const placed = quote.source ? placedAt(quotes[index], quote) : quotes[index]
  // Quoted again: one chip, keeping both comments.
  const here = quotes[index].comment?.trim() ?? ''
  const incoming = quote.comment?.trim() ?? ''
  const next = [...quotes]
  next[index] = !incoming || incoming === here ? placed : { ...placed, comment: here ? `${quotes[index].comment}\n\n${quote.comment}` : quote.comment }
  return next
}

function placedAt(was: ReplyReference, quote: ReplyReference): ReplyReference {
  const { source: _source, passage: _passage, at: _at, ...rest } = was
  return { ...rest, source: quote.source, ...(quote.passage ? { passage: true as const } : {}), ...(quote.passage && quote.at ? { at: quote.at } : {}) }
}

/** Everything the user wrote in a sent message: each quote's comment, in order, then the message. What Copy takes. */
export function ownWords(content: string): string {
  const parts = parsePartsEnvelope(content)
  if (parts) return [...parts.parts.map(p => p.comment), parts.message].filter(w => w.trim()).join('\n\n')
  const envelope = parseReplyEnvelope(content)
  return envelope ? envelope.message : content
}

/**
 * The reply a quote given back with no row came from (Edit and resend, /undo, a lost message sent again; issue 4524),
 * so its mark shows again: the latest reply that is the quote whole, else the latest that holds it as a passage, as
 * the phone finds it (quotedReplyMessageID). Null when none does.
 */
export function givenBackSource(
  text: string,
  replies: readonly { key: string; text: string; passageOnly?: boolean }[]
): { source: string; passage: boolean; at?: number } | null {
  const quotes = quoteForms(text)
  for (let i = replies.length - 1; i >= 0; i--) {
    const reply = withoutDrawnCards(replies[i]!.text)
    if (quotes.some(quote => sameQuotedText(reply, quote))) return { source: replies[i]!.key, passage: !!replies[i]!.passageOnly }
  }
  for (let i = replies.length - 1; i >= 0; i--) {
    const reply = withoutDrawnCards(replies[i]!.text)
    for (const form of quotes) {
      const match = passageMatch(reply, form)
      if (match) return { source: replies[i]!.key, passage: true, ...match }
    }
  }
  return null
}

/**
 * The forms a quote is looked for in a reply's drawn words: as drawn, and as written when it holds a directive the
 * drawing keeps as text (in a table cell, a code block or a link label: KEEPS_TEXT; desktop#1907). Without the
 * second form the directive would be cut from the quote alone while the reply keeps it as words.
 */
export function quoteForms(text: string): string[] {
  const drawn = withoutDrawnCards(text)
  return drawn === text ? [drawn] : [drawn, text]
}

/** A Markdown line as it's drawn: without its quote marks, heading, list mark or checkbox. */
export function drawnLine(line: string): string {
  return line.trim().replace(/^(?:>\s*)*(?:#{1,6}\s+|(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)?/, '')
}

/** As a selection reads the words: a link as its text, Markdown's emphasis and code marks not drawn. */
function foldDrawn(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Which showing of a short passage, from 0 as passageRange counts them (whitespace aside), is the reply's first
 * whole line of it. Undefined for a longer passage, or one no line holds whole.
 */
export function wholeLineShowing(reply: string, passage: string): number | undefined {
  const wanted = foldDrawn(passage)
  if (!wanted || [...wanted].length >= MIN_PASSAGE) return undefined
  if (!mayHaveTags.test(reply) && !foldDrawn(reply).includes(wanted)) return undefined
  const lines = shortQuoteLines(reply)
  const index = lines.findIndex(line => foldDrawn(line) === wanted)
  if (index < 0) return undefined
  const bare = (text: string) => text.replace(/\s+/g, '')
  const before = bare(lines.slice(0, index).map(foldDrawn).join(''))
  const target = bare(wanted)
  const through = before + target
  let count = 0
  for (let i = through.indexOf(target); i >= 0 && i < before.length; i = through.indexOf(target, i + 1)) count++
  return count
}

/** Use the transcript parser, not a prefix regexp: # inside a code block is part of the code. */
function blockWords(node: MarkdownNode): string {
  if (node.type === 'definition') return ''
  if (node.type === 'break') return '\n'
  if (!node.children) return node.value ?? ''
  const inline = ['paragraph', 'heading', 'emphasis', 'strong', 'delete', 'link', 'linkReference', 'tableCell', 'htmlTag', 'htmlSummary'].includes(node.type)
  return node.children.map(blockWords).join(inline ? '' : '\n')
}

function parsedWords(reply: string): string {
  const tree = replyMarkdown(reply)
  remarkHtmlTags()(tree)
  return blockWords(tree)
}

// Paired text tags can split even the first word of a selection: <b>Ye</b>s is drawn as Yes.
const mayHaveTags = /<[a-z]/i

function shortQuoteLines(reply: string): string[] {
  if (mayHaveTags.test(reply) || /```|~~~|^(?: {4}|\t)|\|[ \t]*:?-|-[ \t]*:?\|/m.test(reply)) {
    return parsedWords(reply).split(/\r?\n/)
  }
  return reply.split(/\r?\n/).map(drawnLine)
}

/** Shorter passages are too common to find their reply by. */
const MIN_PASSAGE = 4

/** Whether `reply` holds `passage`, whitespace folded: a selection spans lines as drawn (issue 1672). */
export function holdsPassage(reply: string, passage: string): boolean {
  return passageMatch(reply, passage) !== null
}

/** Keep a short match's position so restoring its mark doesn't parse the row a second time. */
function passageMatch(reply: string, passage: string): { at?: number } | null {
  const wanted = foldDrawn(passage)
  if (!wanted) return null
  // A word or two is in too many replies to say which one it came from, unless it's a whole line of one, read
  // as it's drawn (drawnLine: without its quote marks, heading, list mark or checkbox) (`Yes`, `No`; hermes-conduit#4660).
  if ([...wanted].length < MIN_PASSAGE) {
    const at = wholeLineShowing(reply, passage)
    return at === undefined ? null : { at }
  }
  // A selection across blocks loses heading, list and quote marks. Try the literal form first (e.g. code).
  const literal = foldDrawn(reply)
  if (literal.includes(wanted)) return {}
  // Skip parsing unrelated rows on a long transcript. A block boundary doesn't change the first word.
  if (!mayHaveTags.test(reply) && (!reply.includes('\n') || !literal.includes(wanted.split(' ', 1)[0]!))) return null
  return foldDrawn(parsedWords(reply)).includes(wanted) ? {} : null
}

/**
 * Words on their way to the composer; each has its own id, so quoting twice
 * lands twice. `text` is a quote added to the draft, `reply` a quote added
 * to the composer's numbered chips, `draft` words that replace the draft and
 * its quotes (what /undo takes back).
 */
export type QuoteRequest =
  | { id: number; text: string }
  | { id: number; reply: ReplyReference; quiet?: true; sendNow?: true }
  | { id: number; draft: string; quotes?: ReplyReference[] }
  /** Words put in at the caret, as typed: a file's path. */
  | { id: number; insert: string }
