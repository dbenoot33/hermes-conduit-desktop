export type DocumentFormat = 'heading' | 'bold' | 'italic' | 'link' | 'list' | 'table'
type Edit = { text: string; start: number; end: number }

/** Format only the explicit selection. Keep everything else in the document byte-for-byte unchanged, except that
 *  Bold or Italic on part of a phrase in that mark moves the phrase's own marks to the words kept in it (#2096). */
export function formatDocument(text: string, start: number, end: number, format: DocumentFormat): Edit {
  const left = Math.max(0, Math.min(start, end, text.length))
  const right = Math.max(left, Math.min(Math.max(start, end), text.length))
  const selected = text.slice(left, right)
  const replace = (from: number, to: number, value: string, selectionStart: number, selectionEnd: number): Edit =>
    ({ text: text.slice(0, from) + value + text.slice(to), start: from + selectionStart, end: from + selectionEnd })

  if (format === 'bold' || format === 'italic') {
    const mark = format === 'bold' ? '**' : '*'
    // Two stars mean bold. Only an odd paired run includes italic.
    const holds = (run: number) => (format === 'bold' ? run >= 2 : run % 2 === 1)
    let pairs = 0
    while (text[left - pairs - 1] === '*' && text[right + pairs] === '*') pairs++
    // The stars next to the selection may be part of a longer run that also closes an earlier phrase
    // and opens the next (`**a****b**`): they must still be the stars that open the phrase on the left
    // and close it on the right, or toggling off would eat another phrase's marks (`**a**x**z**`). A
    // literal star inside the phrase (`**a*b**`) can make the pairing scan count fewer closing stars,
    // so a run that only opens (left) or only closes (right) still counts when it is long enough.
    if (selected && holds(pairs)) {
      let leftStart = left
      while (leftStart > 0 && text[leftStart - 1] === '*') leftStart--
      let rightEnd = right
      while (rightEnd < text.length && text[rightEnd] === '*') rightEnd++
      const leftRole = runRole(text, leftStart, left)
      const rightRole = runRole(text, right, rightEnd)
      const pureLeft = pureOpener(leftRole) || (canOpen(text, leftStart, left) && !canClose(text, leftStart, left))
      const pureRight = pureCloser(rightRole) || (canClose(text, right, rightEnd) && !canOpen(text, right, rightEnd))
      const leftClean = pureLeft && left - leftStart >= mark.length
      const opens = leftRole.openStars >= mark.length || leftClean
      // A closing run followed by a word (`**a*b**c`) reads as opening too; when the left run already
      // opens this mark cleanly, the run still closes the phrase around the selection.
      const closes = rightRole.closeStars >= mark.length || (pureRight && rightEnd - right >= mark.length) ||
        (leftClean && rightRole.closes && rightEnd - right >= mark.length)
      if (opens && closes)
        return replace(left - mark.length, right + mark.length, selected, 0, selected.length)
    }
    // Part of a phrase already in this mark: that part leaves it, the rest keeps it (desktop#2096).
    const span = selected ? markedSpan(text, left, right, format) : null
    if (span && span !== 'marks') {
      const before = text.slice(span.open, left)
      const after = text.slice(right, span.close)
      const kept = before.trimEnd()
      const space = before.slice(kept.length)
      const rest = after.trimStart()
      const lead = after.slice(0, after.length - rest.length)
      // A closing mark goes before the blank and an opening one after it, so both still count.
      const head = (kept ? mark + kept + mark : '') + space
      const value = head + selected + lead + (rest ? mark + rest + mark : '')
      const from = span.open - mark.length
      const edit = replace(from, span.close + mark.length, value, head.length, head.length + selected.length)
      // Each mark the split writes must still count where it lands (not after a comma or a backslash);
      // where one wouldn't, the selection is wrapped as before
      const closes = from + mark.length + kept.length
      const opens = from + head.length + selected.length + lead.length
      if ((!kept || canClose(edit.text, closes, closes + mark.length)) && (!rest || canOpen(edit.text, opens, opens + mark.length)))
        return edit
    }
    // A phrase that can't be split (it holds another mark, or a run of this mark only looks like its
    // opener) leaves the text alone where a star run of this mark or a run that closes one phrase and
    // opens the next touches the selection: wrapping would nest a second mark or merge the neighbours.
    if (!span || span === 'marks') {
      let open = left
      while (open > 0 && text[open - 1] !== '*') open--
      let openStart = open
      while (openStart > 0 && text[openStart - 1] === '*') openStart--
      let close = right
      while (close < text.length && text[close] !== '*') close++
      let closeEnd = close
      while (closeEnd < text.length && text[closeEnd] === '*') closeEnd++
      const openRole = open > openStart ? runRole(text, openStart, open) : { opens: false, closes: false }
      const closeRole = closeEnd > close ? runRole(text, close, closeEnd) : { opens: false, closes: false }
      const mixed = (open === left && openRole.opens && openRole.closes) || (close === right && closeRole.opens && closeRole.closes)
      const held = span === 'marks' && (
        (open === left && pureOpener(openRole) && holds(open - openStart)) ||
        (close === right && pureCloser(closeRole) && holds(closeEnd - close))
      )
      if (mixed || held) return { text, start: left, end: right }
    }
    const words = selected || 'text'
    return replace(left, right, mark + words + mark, mark.length, mark.length + words.length)
  }
  if (format === 'link') {
    const label = (selected || 'Link text').replace(/[\[\]\\]/g, '\\$&').replace(/[\r\n]+/g, ' ')
    const value = '[' + label + '](https://)'
    return replace(left, right, value, value.length - 9, value.length - 1)
  }
  // Selecting through a newline excludes the line that starts at the selection end.
  const last = right > left ? right - 1 : right
  if (format === 'table') {
    // Never replace highlighted prose with a table. Start an independent block after the selected line(s).
    const after = text.indexOf('\n', last)
    const at = after < 0 ? text.length : after
    const prefix = at === 0 ? '' : '\n\n'
    const table = '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |'
    // A blank line already after the selection stays the table's only one (LF or CRLF).
    const blank = text[at + 1] === '\n' || (text[at + 1] === '\r' && text[at + 2] === '\n')
    const value = prefix + table + (at < text.length && !blank ? '\n' : '')
    return replace(at, at, value, prefix.length + 2, prefix.length + 10)
  }
  const from = left === 0 ? 0 : text.lastIndexOf('\n', left - 1) + 1
  const to = text.indexOf('\n', last)
  const limit = to < 0 ? text.length : to
  const lines = text.slice(from, limit)
  const marker = format === 'heading' ? '## ' : '- '
  const value = (lines || (format === 'heading' ? 'Heading' : 'Item')).split('\n').map(line => {
    if (!line) return line
    if (format === 'heading' && /^#{1,6} /.test(line)) return line.replace(/^#{1,6} /, marker)
    return line.startsWith(marker) ? line : marker + line
  }).join('\n')
  return replace(from, limit, value, marker.length, value.length)
}

/** The phrase in `format` around a one-line selection that sits inside it, not at its marks: from the end
 *  of its opening run to the start of its closing one. Star runs read as the editor's buttons write them:
 *  two stars toggle bold, an odd run toggles italic. `'marks'` says a phrase in this mark was found but
 *  holds another mark, so it can't be split. */
function markedSpan(text: string, left: number, right: number, format: 'bold' | 'italic'): { open: number; close: number } | 'marks' | null {
  // A selection ending in an unescaped backslash would escape the mark put after it. A lone CR ends a line too.
  if (/[\r\n]/.test(text.slice(left, right)) || escaped(text, right)) return null
  const lineStart = startOfLine(text, left)
  const lineEnd = endOfLine(text, right)
  // Stars in a fenced block are code, so its line is wrapped as before. Inline code spans only matter
  // where they cross this phrase: a code span elsewhere in the paragraph is skipped by the scans below.
  const context = codeContext(text, lineStart)
  if (context.fenced) return null
  const code = context.spans
  const toggles = (run: number) => format === 'bold' ? Math.floor(run / 2) % 2 === 1 : run % 2 === 1
  let on = false
  let open = -1
  for (let i = lineStart; i < left;) {
    const span = codeSpanAt(code, i)
    if (span) { i = span.end; continue }
    // An escaped star is a literal one
    if (text[i] === '\\') { i += 2; continue }
    if (text[i] !== '*') { i++; continue }
    let run = 0
    while (text[i + run] === '*') run++
    if (i + run > left) return null
    // A run that can't open (or close) emphasis where it stands, like the stars in 2 * 3, is literal;
    // a run that closes one phrase and opens the next (`*a**b**c*`) is neither a clean opener nor a
    // clean closer, so it starts nothing here.
    const role = runRole(text, i, i + run, code)
    if (toggles(run) && (on ? canClose(text, i, i + run) && pureCloser(role) : canOpen(text, i, i + run) && pureOpener(role))) { on = !on; open = i + run }
    i += run
  }
  if (!on) return null
  for (let i = right; i < lineEnd;) {
    const span = codeSpanAt(code, i)
    if (span) { i = span.end; continue }
    if (text[i] === '\\') { i += 2; continue }
    if (text[i] !== '*') { i++; continue }
    let run = 0
    while (text[i + run] === '*') run++
    // Its mark is the run's first stars, the ones that close the phrase
    if (toggles(run) && canClose(text, i, i + run) && pureCloser(runRole(text, i, i + run, code))) {
      // A phrase holding a code span (or any stray backtick) can't be split across it; wrap as before.
      if (text.slice(open, i).includes('`') || code.some(span => span.start < i && span.end > open)) return null
      // Only a phrase with no other marks in it: one that holds another (an italic inside the bold) or ends
      // inside the selection is wrapped as before, since splitting it would cross those marks. Underscores
      // count as marks too; an escaped star is no mark.
      return /[*_]/.test(text.slice(open, i).replace(/\\./g, '')) ? 'marks' : { open, close: i }
    }
    i += run
  }
  return null
}

/** The two roles a star run can play, cleanly: one that only opens a phrase, or one that only closes it. */
const pureOpener = (run: { opens: boolean; closes: boolean }) => run.opens && !run.closes
const pureCloser = (run: { opens: boolean; closes: boolean }) => run.closes && !run.opens

/** Which role the star run at [from, to) plays among the runs of its line: whether it opens a phrase,
 *  closes one, or both (a run with stars left after closing the earlier phrase, like the `**` between
 *  `*a` and `b**c*`), and how many of its stars do each. Runs pair left to right the way CommonMark
 *  pairs them, so the closing run of `**a**` is not taken for the opener around `x` in `**a**x**z**`. */
type CodeSpan = { start: number; end: number }
function runRole(text: string, from: number, to: number, code?: CodeSpan[]): { opens: boolean; closes: boolean; openStars: number; closeStars: number } {
  const none = { opens: false, closes: false, openStars: 0, closeStars: 0 }
  if (to <= from || (from > 0 && text[from - 1] === '*') || text[to] === '*') return none
  const lineStart = startOfLine(text, from)
  const spans = code ?? codeContext(text, lineStart).spans
  const stack: number[] = []
  let opens = false
  let closes = false
  let openStars = 0
  let closeStars = 0
  for (let at = lineStart; at < to;) {
    const span = codeSpanAt(spans, at)
    if (span) { at = span.end; continue }
    if (text[at] === '\\') { at += 2; continue }
    if (text[at] !== '*') { at++; continue }
    const start = at
    while (at < to && text[at] === '*') at++
    const canO = canOpen(text, start, at)
    const canC = canClose(text, start, at)
    let length = at - start
    let closed = 0
    while (canC && stack.length > 0 && length > 0) {
      const used = Math.min(stack[stack.length - 1], length)
      stack[stack.length - 1] -= used
      length -= used
      closed += used
      if (stack[stack.length - 1] === 0) stack.pop()
    }
    const opened = canO && length > 0
    if (opened) stack.push(length)
    if (start === from) {
      opens = opened
      closes = closed > 0
      openStars = opened ? length : 0
      closeStars = closed
    }
  }
  return { opens, closes, openStars, closeStars }
}
/** Where the line holding `at` starts, or ends: after or at an LF, a CR or a CRLF. */
const startOfLine = (text: string, at: number) => Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1
function endOfLine(text: string, at: number): number {
  const lf = text.indexOf('\n', at), cr = text.indexOf('\r', at)
  return Math.min(lf < 0 ? text.length : lf, cr < 0 ? text.length : cr)
}

// A fence may sit in a blockquote or a list item (`> ~~~`, `- ~~~`), so their markers and the indent are
// skipped first. An indented code block's line then reads as a fence too, which only wraps more.
const MARKERS = /^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))*/
const CONTAINER = /^(?:[ \t]*(?:>|[-+*](?=[ \t])|\d{1,9}[.)](?=[ \t])))*[ \t]*/
const FENCE = /^(`{3,}|~{3,})/
// `base` is the container's content column: after its last marker and the one blank that follows it
type Fence = { fence: string; quotes: number; base: number }
const fenceIn = (line: string) => {
  const prefix = CONTAINER.exec(line)![0]
  const markers = MARKERS.exec(line)![0].length
  const base = markers && markers < prefix.length ? markers + 1 : markers
  const body = line.slice(prefix.length)
  const fence = FENCE.exec(body)
  return fence ? { fence: fence[1], rest: body.slice(fence[0].length), quotes: prefix.split('>').length - 1, indent: prefix.length, tab: prefix.includes('\t'), base, item: /[-+*\d]/.test(prefix) } : null
}
/** The fence a line opens, if it opens one: a backtick fence's info string can't hold a backtick. */
function fenceOpened(line: string): Fence | null {
  const open = fenceIn(line)
  return open && !(open.fence[0] === '`' && open.rest.includes('`')) ? { fence: open.fence, quotes: open.quotes, base: open.base } : null
}
/** Whether a line closes the fence: the same character, at least as many, and nothing after, in the
 *  fence's own blockquote and not a new list item, so `> ~~~` in a top-level block is still code, and
 *  indented at most three spaces in that container, whatever the opener's own indent, so a `    ~~~` in the
 *  block is too. A tab reaches column 4, so a closer with one anywhere before its fence stays code. */
function fenceClosed(line: string, open: Fence): boolean {
  const close = fenceIn(line)
  return !!close && !close.item && close.quotes === open.quotes && !close.tab && close.indent <= open.base + 3 && close.fence[0] === open.fence[0] &&
    close.fence.length >= open.fence.length && !close.rest.trim()
}

const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/
// An empty list item can't interrupt a paragraph, so only an item with text after its marker ends one
const ITEM = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]+\S/
const QUOTE = /^ {0,3}>/
/** A line without its blockquote markers, so a heading or a list item in a quote reads as one, and without
 *  its list markers too (`bare`), so a heading in a list item does. */
const unquote = (line: string) => line.replace(/^(?: {0,3}>[ \t]?)*/, '')
const bare = (line: string) => line.replace(/^(?: {0,3}(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))[ \t]?)*/, '')
/** Whether a paragraph ends between two lines, so a code span can't run across them: a blank line, a
 *  heading on either, or a list item, blockquote or fence starting the second, in a quote or not. A plain
 *  line after a quote or a list item is a lazy continuation of it, so the paragraph goes on. */
function paragraphBreak(line: string, next: string): boolean {
  const here = unquote(line), there = unquote(next)
  return !here.trim() || !there.trim() || HEADING.test(bare(line)) || HEADING.test(bare(next)) || ITEM.test(there) ||
    (QUOTE.test(next) && !QUOTE.test(line)) || !!fenceOpened(next)
}

/** The code spans and fenced-block state for the line starting at `lineStart`. A code span pairs
 *  backtick runs of the same length across the paragraph's lines, so a backtick elsewhere in the
 *  paragraph only matters where its span crosses the phrase being split. A line inside (or on) a
 *  fenced block is `fenced`; a paragraph stops at a fence, a heading, a list item or a blockquote. */
function codeContext(text: string, lineStart: number): { fenced: boolean; spans: CodeSpan[] } {
  const lines: { start: number; line: string }[] = []
  let from = 0
  for (const each of text.matchAll(/\r\n|\r|\n/g)) {
    lines.push({ start: from, line: text.slice(from, each.index) })
    from = each.index + each[0].length
  }
  lines.push({ start: from, line: text.slice(from) })
  const index = lines.findIndex(each => each.start === lineStart)
  if (index < 0) return { fenced: true, spans: [] }
  // Which lines before this one are a fenced block's, its fences included
  const fenced: boolean[] = []
  let fence: Fence | null = null
  for (let k = 0; k <= index; k++) {
    const line = lines[k].line
    if (fence) {
      if (fenceClosed(line, fence)) fence = null
      if (k === index) return { fenced: true, spans: [] }
      fenced[k] = true
      continue
    }
    const open = fenceOpened(line)
    if (open) {
      if (k === index) return { fenced: true, spans: [] }
      fence = open
      fenced[k] = true
    }
  }
  let first = index
  while (first > 0 && !fenced[first - 1] && !paragraphBreak(lines[first - 1].line, lines[first].line)) first--
  let last = index
  while (last < lines.length - 1 && !paragraphBreak(lines[last].line, lines[last + 1].line)) last++
  const start = lines[first].start
  const end = lines[last].start + lines[last].line.length
  const chunk = text.slice(start, end)
  if (!chunk.includes('`')) return { fenced: false, spans: [] }
  return { fenced: false, spans: backtickSpans(chunk, start) }
}

/** The code spans in `text` (the paragraph's lines, line breaks included), offset by `offset`.
 *  A backtick run pairs with the next run of the same length; an escaped backtick opens nothing,
 *  and an unmatched run is literal, as in CommonMark. */
function backtickSpans(text: string, offset: number): CodeSpan[] {
  const spans: CodeSpan[] = []
  let at = 0
  while (at < text.length) {
    if (text[at] === '\\') { at += 2; continue }
    if (text[at] !== '`') { at++; continue }
    let run = 0
    while (text[at + run] === '`') run++
    let search = at + run
    let found = -1
    while (search < text.length) {
      if (text[search] !== '`') { search++; continue }
      let match = 0
      while (text[search + match] === '`') match++
      if (match === run) { found = search; break }
      search += match
    }
    if (found >= 0) {
      spans.push({ start: offset + at, end: offset + found + run })
      at = found + run
    } else {
      at += run
    }
  }
  return spans
}

/** The code span holding `at`, if any; `spans` are sorted and disjoint. */
function codeSpanAt(spans: CodeSpan[], at: number): CodeSpan | null {
  let low = 0
  let high = spans.length - 1
  while (low <= high) {
    const mid = (low + high) >> 1
    const span = spans[mid]
    if (at < span.start) high = mid - 1
    else if (at >= span.end) low = mid + 1
    else return span
  }
  return null
}

/** Whether the character at `at` is escaped: an odd run of backslashes before it (an even run is literal backslashes). */
function escaped(text: string, at: number): boolean {
  let run = 0
  while (at - run - 1 >= 0 && text[at - run - 1] === '\\') run++
  return run % 2 === 1
}

/** The whole character (an emoji's both halves) at, or just before, a UTF-16 index. */
const charAt = (text: string, at: number) => { const code = text.codePointAt(at); return code === undefined ? undefined : String.fromCodePoint(code) }
const charBefore = (text: string, at: number) =>
  at >= 2 && /[\uDC00-\uDFFF]/.test(text[at - 1]) && /[\uD800-\uDBFF]/.test(text[at - 2]) ? text.slice(at - 2, at) : text[at - 1]
const blank = (c: string | undefined) => c === undefined || /\s/.test(c)
const punctuation = (c: string | undefined) => c !== undefined && /[\p{P}\p{S}]/u.test(c)

/** CommonMark's flanking rules for the star run at [from, to): whether it can open emphasis. A run after an
 *  odd run of backslashes is escaped. */
function canOpen(text: string, from: number, to: number): boolean {
  const before = charBefore(text, from), after = charAt(text, to)
  return !escaped(text, from) && !blank(after) && (!punctuation(after) || blank(before) || punctuation(before))
}

/** Whether the star run at [from, to) can close emphasis. */
function canClose(text: string, from: number, to: number): boolean {
  const before = charBefore(text, from), after = charAt(text, to)
  return !escaped(text, from) && !blank(before) && (!punctuation(before) || blank(after) || punctuation(after))
}
