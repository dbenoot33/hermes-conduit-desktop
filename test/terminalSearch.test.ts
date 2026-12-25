import { Terminal } from '@xterm/xterm'
import { afterEach, expect, it, vi } from 'vitest'
import { findTerminalMatch } from '../src/renderer/src/state/terminalSearch'

let term: Terminal
afterEach(() => term.dispose())

// Use xterm's real parser and buffer. Only selection and scrolling need an attached renderer.
async function write(text: string, cols = 12) {
  term = new Terminal({ cols, rows: 3 })
  await new Promise<void>(done => term.write(text, done))
  const select = vi.spyOn(term, 'select').mockImplementation((x, y, length) => {
    vi.mocked(term.getSelectionPosition).mockReturnValue({
      start: { x, y }, end: { x: (x + length) % cols, y: y + Math.floor((x + length) / cols) }
    })
  })
  vi.spyOn(term, 'getSelectionPosition').mockReturnValue(undefined)
  const scroll = vi.spyOn(term, 'scrollToLine').mockImplementation(() => {})
  return { select, scroll }
}

it('finds literal text case-insensitively and cycles from the selection in both directions', async () => {
  const { select } = await write('A.b axb a.B')
  for (const [backwards, col] of [[false, 0], [false, 8], [false, 0], [true, 8], [true, 0]] as const) {
    expect(findTerminalMatch(term, 'a.b', backwards)).toBe(true)
    expect(select).toHaveBeenLastCalledWith(col, 0, 3)
  }
})

it('selects screen cells for combined and wide glyphs across a soft wrap', async () => {
  const { select } = await write('e\u0301abc界z', 5)
  expect(findTerminalMatch(term, 'bc界', false)).toBe(true)
  expect(select).toHaveBeenLastCalledWith(2, 0, 5)
  expect(findTerminalMatch(term, '界z', false)).toBe(true)
  expect(select).toHaveBeenLastCalledWith(0, 1, 3)
})

it('preserves real spaces at a soft wrap and never joins hard lines', async () => {
  const { select } = await write('abc  def\r\nghi', 5)
  expect(findTerminalMatch(term, 'defghi', false)).toBe(false)
  expect(findTerminalMatch(term, '', true)).toBe(false)
  expect(select).not.toHaveBeenCalled()
  expect(findTerminalMatch(term, 'c  de', true)).toBe(true)
  expect(select).toHaveBeenCalledWith(2, 0, 5)
})

it('starts backwards at the last match and reveals offscreen scrollback', async () => {
  const { select, scroll } = await write('hit\r\n1\r\n2\r\n3\r\nhit')
  expect(findTerminalMatch(term, 'hit', true)).toBe(true)
  expect(select).toHaveBeenLastCalledWith(0, 4, 3)
  expect(scroll).not.toHaveBeenCalled()
  expect(findTerminalMatch(term, 'hit', true)).toBe(true)
  expect(scroll).toHaveBeenCalledWith(0)
})

it('searches only the active screen and keeps non-BMP offsets aligned', async () => {
  const { select } = await write('history\x1b[?1049h\x1b[H😀ab')
  expect(findTerminalMatch(term, 'history', false)).toBe(false)
  expect(findTerminalMatch(term, 'ab', false)).toBe(true)
  expect(select).toHaveBeenCalledWith(term.buffer.active.getLine(0)!.getCell(0)!.getWidth(), 0, 2)
})
