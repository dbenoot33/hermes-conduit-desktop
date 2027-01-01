import { NOT_REPLY_TEXT, passageOccurrence } from './passageRange'

/**
 * A reply's selection: its text and the row it's in, when it lies within one reply or expanded scheduled report, and `at`, which showing
 * of the text it is when the reply holds it more than once (issue 4524).
 */
export function replySelection(): { key: string; text: string; at?: number } | null {
  const selection = window.getSelection()
  const text = selection?.toString() ?? ''
  if (!selection || selection.rangeCount === 0 || !text.trim()) return null
  const range = selection.getRangeAt(0)
  const replyOf = (node: Node) => (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('.assistant[data-key], .cron-report-body[data-quote-source]')
  const start = replyOf(range.startContainer)
  if (!start || start !== replyOf(range.endContainer)) return null
  // What isn't the reply's words (its head, foot, chips, a card: NOT_REPLY_TEXT) stays out of the quote: a selection
  // dragged from it starts after it, one into it stops before it, and one within it is none, as passageRange leaves
  // them out of a reply's showings (desktop#1897's and #1899's reviews).
  const key = start.dataset.quoteSource ?? start.dataset.key
  if (!key) return null
  if (!Array.from(start.querySelectorAll(NOT_REPLY_TEXT)).some(el => range.intersectsNode(el))) return withAt(start, key, text, range)
  const picked = range.cloneRange()
  const from = outermostNotWords(range.startContainer, start)
  if (from) picked.setStartAfter(from)
  const to = outermostNotWords(range.endContainer, start)
  if (to) picked.setEndBefore(to)
  if (picked.collapsed) return null
  const words = wordsOf(picked).trim()
  return words ? withAt(start, key, words, picked) : null
}

/** The outermost part of `row` around `node` that isn't the reply's words, if any. */
function outermostNotWords(node: Node, row: HTMLElement): Element | null {
  let found: Element | null = null
  for (let el = (node instanceof Element ? node : node.parentElement)?.closest(NOT_REPLY_TEXT) ?? null; el && row.contains(el) && el !== row; el = el.parentElement?.closest(NOT_REPLY_TEXT) ?? null) found = el
  return found
}

const BLOCKS = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, tr, td, th, dt, dd, div, figcaption'
const CELLS = new Set(['TD', 'TH'])

/**
 * A range's words with what isn't the reply's words left out, a line break between blocks (two around a paragraph)
 * as a selection's text has them, a tab between the cells of a table's row (as Chromium's own selection text has
 * them; desktop#1903), and a paragraph-ending `<br>` not adding a third newline before the next block.
 */
function wordsOf(range: Range): string {
  const root = range.commonAncestorContainer
  if (root instanceof Text) return root.data.slice(range.startOffset, range.endOffset)
  let out = ''
  let block: Element | null | undefined
  // Newlines at the end of `out` that came from a `<br>` or a block join, not from the text itself: only those are
  // held to a paragraph's two at a join, so a code block's own blank lines stay (desktop#1903's review).
  let breaks = 0
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: node =>
      node instanceof Element && node.matches(NOT_REPLY_TEXT)
        ? NodeFilter.FILTER_REJECT
        : range.intersectsNode(node)
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP
  })
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Element) {
      if (node.tagName === 'BR') {
        out += '\n'
        breaks += 1
      }
      continue
    }
    const text = node as Text
    const begin = text === range.startContainer ? range.startOffset : 0
    const end = text === range.endContainer ? range.endOffset : text.data.length
    const piece = text.data.slice(begin, end)
    const here = text.parentElement?.closest(BLOCKS)
    if (!piece || (!piece.trim() && here !== block)) continue
    if (out && block !== undefined && here !== block) {
      const cells = block && here && CELLS.has(block.tagName) && CELLS.has(here.tagName) && block.closest('tr') === here.closest('tr')
      if (cells && block && here) {
        // A tab for every cell boundary, crossing a cell that holds no text too (`| a |  | c |` reads `a\t\tc`; desktop#1907).
        const row = block.closest('tr')
        const crossed = row ? Array.prototype.indexOf.call(row.children, here) - Array.prototype.indexOf.call(row.children, block) : 1
        out += '\t'.repeat(Math.max(1, crossed))
      }
      else if (block?.tagName === 'P' || here?.tagName === 'P') {
        // A paragraph-ending `<br>` already put one newline there: the paragraph gap stays two newlines, not three.
        out += '\n'.repeat(Math.max(0, 2 - breaks))
        breaks = 2
      } else {
        out += '\n'
        breaks += 1
      }
    }
    block = here
    out += piece
    breaks = 0
  }
  return out
}

function withAt(row: HTMLElement, key: string, text: string, range: Range): { key: string; text: string; at?: number } {
  const at = passageOccurrence(row, text, range)
  return at ? { key, text, at } : { key, text }
}

export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

/**
 * The viewport rectangle of the current DOM selection, used to anchor the floating selection
 * quick-reply pill and popover near the selected text.
 */
export function selectionAnchorRect(): SelectionRect | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const rect = range.getBoundingClientRect()
  if (rect.width > 0 || rect.height > 0) {
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
  }
  const first = range.getClientRects()[0]
  if (first) {
    return { left: first.left, top: first.top, right: first.right, bottom: first.bottom, width: first.width, height: first.height }
  }
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height }
}
