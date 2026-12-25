import type { Terminal } from '@xterm/xterm'

type Match = { start: number; end: number }

/** Search the active buffer only. A soft wrap continues a line, a newline ends it. */
export function findTerminalMatch(term: Terminal, query: string, backwards: boolean): boolean {
  if (!query) return false
  const { cols, rows } = term
  const buffer = term.buffer.active
  const selection = term.getSelectionPosition()
  const edge = backwards ? selection?.start : selection?.end
  const pivot = edge ? edge.y * cols + edge.x : backwards ? Infinity : 0
  const literal = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  let wrapped: Match | undefined
  let found: Match | undefined

  for (let row = 0; row < buffer.length; row++) {
    const first = row
    let text = ''
    do {
      const line = buffer.getLine(row)!
      const next = buffer.getLine(row + 1)
      // A wide glyph pushed to the next row can leave one empty cell behind.
      const gap = next?.isWrapped && next.getCell(0)?.getWidth() === 2 && line.getCell(cols - 1)?.getChars() === ''
      text += line.translateToString(!next?.isWrapped, 0, gap ? cols - 1 : cols)
      if (!next?.isWrapped) break
      row++
    } while (row < buffer.length)
    if (!literal.test(text)) continue
    literal.lastIndex = 0

    // Translate UTF-16 offsets to screen cells only for lines containing a match.
    const starts: number[] = []
    const ends: number[] = []
    const cell = buffer.getNullCell()
    for (let y = first; y <= row; y++) {
      const line = buffer.getLine(y)!
      for (let x = 0; x < cols && starts.length < text.length; x++) {
        const current = line.getCell(x, cell)!
        const width = current.getWidth()
        if (!width) continue
        const chars = current.getChars()
        if (!chars && x === cols - 1 && y < row && buffer.getLine(y + 1)?.getCell(0)?.getWidth() === 2) continue
        for (let i = 0; i < (chars.length || 1); i++) {
          starts.push(y * cols + x)
          ends.push(y * cols + x + width)
        }
      }
    }
    for (const match of text.matchAll(literal)) {
      const start = starts[match.index!]!
      const end = ends[match.index! + match[0].length - 1]!
      if (backwards) {
        wrapped = { start, end }
        if (end <= pivot) found = wrapped
      } else {
        wrapped ??= { start, end }
        if (start >= pivot) {
          found = { start, end }
          break
        }
      }
    }
    if (found && (!backwards || row * cols >= pivot)) break
  }
  const result = found ?? wrapped
  if (!result) return false
  const y = Math.floor(result.start / cols)
  term.select(result.start % cols, y, result.end - result.start)
  if (y < buffer.viewportY || result.end > (buffer.viewportY + rows) * cols) {
    term.scrollToLine(Math.max(0, y - Math.floor(rows / 2)))
  }
  return true
}
