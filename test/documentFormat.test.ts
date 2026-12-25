import { describe, expect, it } from 'vitest'
import { formatDocument } from '../src/renderer/src/state/documentFormat'

describe('Markdown document formatting', () => {
  it('formats only a selected passage and toggles its marks back off', () => {
    const original = '# Brief\n\nFirst second.\n\n[Keep](https://example.test)\n'
    const start = original.indexOf('second')
    const bold = formatDocument(original, start, start + 6, 'bold')
    expect(bold.text).toBe(original.replace('second', '**second**'))
    expect(bold.text.slice(bold.start, bold.end)).toBe('second')
    expect(formatDocument(bold.text, bold.start, bold.end, 'bold').text).toBe(original)
  })

  it('adds a table without replacing selected prose', () => {
    const original = 'Important prose\n\nMore prose'
    const table = formatDocument(original, 0, 9, 'table')
    expect(table.text).toContain('Important prose\n\n| Column 1 | Column 2 |')
    expect(table.text).toContain('\n\nMore prose')
    expect(table.text.slice(table.start, table.end)).toBe('Column 1')
  })

  it('creates an escaped link label and selects the placeholder URL rather than the prose', () => {
    const edit = formatDocument('see [a] next', 4, 7, 'link')
    expect(edit.text).toBe('see [\\[a\\]](https://) next')
    expect(edit.text.slice(edit.start, edit.end)).toBe('https://')
  })

  it('limits headings and list markers to the selected lines', () => {
    const heading = formatDocument('one\ntwo\nthree', 5, 5, 'heading')
    expect(heading.text).toBe('one\n## two\nthree')
    const list = formatDocument('one\ntwo\nthree', 1, 6, 'list')
    expect(list.text).toBe('- one\n- two\nthree')
  })
})

it('excludes the following line when a selection ends at its start, including reversed selections', () => {
  const lines = 'one\ntwo\nthree'
  expect(formatDocument(lines, 0, 4, 'list').text).toBe('- one\ntwo\nthree')
  expect(formatDocument(lines, 8, 0, 'heading').text).toBe('## one\n## two\nthree')
  expect(formatDocument(lines, 4, 4, 'heading').text).toBe('one\n## two\nthree')
  expect(formatDocument(lines, 0, 4, 'table').text).toMatch(/\n\ntwo\nthree$/)
})

it('toggles italic independently of bold around the same selection', () => {
  const bold = formatDocument('word', 0, 4, 'bold')
  const both = formatDocument(bold.text, bold.start, bold.end, 'italic')
  expect(both.text).toBe('***word***')
  expect(formatDocument(both.text, both.start, both.end, 'italic')).toEqual(bold)
  expect(formatDocument(both.text, both.start, both.end, 'bold').text).toBe('*word*')
})

it('keeps the one blank line already after the selection when it adds a table (desktop#2090 review)', () => {
  const edit = formatDocument('line1\n\nline2', 0, 5, 'table')
  expect(edit.text).toBe('line1\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n\nline2')
})

it('keeps the one blank line already after the selection in a CRLF file (desktop#2098)', () => {
  const edit = formatDocument('line1\r\n\r\nline2', 0, 5, 'table')
  expect(edit.text).toBe('line1\r\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n\r\nline2')
})

it('takes part of a bold or italic phrase out of it, the rest kept (desktop#2096)', () => {
  const at = (text: string, part: string, format: 'bold' | 'italic') => {
    const start = text.indexOf(part)
    const edit = formatDocument(text, start, start + part.length, format)
    expect(edit.text.slice(edit.start, edit.end)).toBe(part)
    return edit.text
  }
  expect(at('**hello world**', 'world', 'bold')).toBe('**hello** world')
  expect(at('**hello world**', 'hello', 'bold')).toBe('hello **world**')
  expect(at('say **hello big world** now', 'big', 'bold')).toBe('say **hello** big **world** now')
  expect(at('*hello world*', 'world', 'italic')).toBe('*hello* world')
  // Bold and italic together: each button takes out only its own mark.
  expect(at('***word here***', 'here', 'italic')).toBe('***word* here**')
  expect(at('***word here***', 'word', 'bold')).toBe('*word **here***')
  // The run's leftover star pairs with the closing one: here stays italic, word stays bold and italic
  expect(at('***word here***', 'here', 'bold')).toBe('***word** here*')
  // Outside any phrase, or across lines, it still wraps the selection.
  expect(at('**hello** world', 'world', 'bold')).toBe('**hello** **world**')
  expect(at('**a\nb c**', 'b', 'bold')).toBe('**a\n**b** c**')
  // A phrase holding other marks, a selection across two phrases and escaped stars aren't split (phone #4957's review).
  expect(at('**hello *big world* now**', 'world', 'bold')).toBe('**hello *big **world*** now**')
  expect(at('**one two** plain **three four**', 'two** plain **three', 'bold')).toBe('**one **two** plain **three** four**')
  expect(at('\\*hello world\\*', 'world', 'italic')).toBe('\\*hello *world*\\*')
  // A mark the split would write where it can't count (before a comma or an escaped star, after a
  // backslash), or stars that aren't marks (2 * 3), wrap the selection as before.
  expect(at('**ab\\*c**', 'ab', 'bold')).toBe('****ab**\\*c**')
  expect(at('**hello, world**', 'hello', 'bold')).toBe('****hello**, world**')
  expect(at('**hello\\ world**', 'world', 'bold')).toBe('**hello\\ **world****')
  expect(at('2 * 3 * 4', '3', 'italic')).toBe('2 * *3* * 4')
  // A line with a code span, or a phrase holding an underscore mark, wraps; an emoji beside a moved mark is a
  // symbol, so the mark wouldn't count there either.
  expect(at('`**hello world**`', 'world', 'bold')).toBe('`**hello **world****`')
  expect(at('**hello _big tall world_ now**', 'tall', 'bold')).toBe('**hello _big **tall** world_ now**')
  expect(at('**hello🙂world**', 'world', 'bold')).toBe('**hello🙂**world****')
  expect(at('**hello world\\\nnext**', 'world', 'bold')).toBe('**hello **world**\\\nnext**')
})

it('wraps instead of splitting in code, across a lone CR, and splits after an even backslash run (#4967)', () => {
  const at = (text: string, part: string, format: 'bold' | 'italic') => {
    const start = text.indexOf(part)
    const edit = formatDocument(text, start, start + part.length, format)
    expect(edit.text.slice(edit.start, edit.end)).toBe(part)
    return edit.text
  }
  // A fenced code block, even past a blank line, or a code span whose backticks are on other lines: its stars are code.
  expect(at('```\n**hello world**\n```', 'world', 'bold')).toBe('```\n**hello **world****\n```')
  expect(at('~~~\n\n**hello world**\n~~~', 'world', 'bold')).toBe('~~~\n\n**hello **world****\n~~~')
  expect(at('`a\n**hello world**\nb`', 'world', 'bold')).toBe('`a\n**hello **world****\nb`')
  expect(at('```\r\n**hello world**\r\n```', 'world', 'bold')).toBe('```\r\n**hello **world****\r\n```')
  // After the fence closes, or a paragraph away from a code span, the phrase still splits.
  expect(at('```\ncode\n```\n\n**hello world**', 'world', 'bold')).toBe('```\ncode\n```\n\n**hello** world')
  expect(at('`code`\n\n**hello world**', 'world', 'bold')).toBe('`code`\n\n**hello** world')
  // A fence ends the paragraph, so prose right beside one, with no blank line, splits too.
  expect(at('```\ncode\n```\n**hello world**', 'world', 'bold')).toBe('```\ncode\n```\n**hello** world')
  expect(at('**hello world**\n```\ncode\n```', 'world', 'bold')).toBe('**hello** world\n```\ncode\n```')
  // A lone CR ends a line like LF; CRLF lines still split.
  expect(at('**hello\rworld**', 'world', 'bold')).toBe('**hello\r**world****')
  expect(at('**a\rb c**', 'b', 'bold')).toBe('**a\r**b** c**')
  expect(at('**hello world**\r\nnext', 'world', 'bold')).toBe('**hello** world\r\nnext')
  // An even backslash run is literal backslashes, so the mark after it counts; an odd one still escapes it.
  expect(at('**hello\\\\ world**', 'world', 'bold')).toBe('**hello\\\\** world')
  expect(at('**hello\\\\\\ world**', 'world', 'bold')).toBe('**hello\\\\\\ **world****')
  expect(at('*hello\\\\ world*', 'world', 'italic')).toBe('*hello\\\\* world')
  // A selection ending in an even run splits too; one ending in an odd run would escape the mark after it, so it wraps as before.
  expect(at('**hello\\\\ world**', 'hello\\\\', 'bold')).toBe('hello\\\\ **world**')
  expect(at('**hello\\\\\\ world**', 'hello\\\\\\', 'bold')).toBe('****hello\\\\\\** world**')
  // A fence in a list item or a blockquote is code too.
  expect(at('- ~~~\n  **hello world**\n  ~~~', 'world', 'bold')).toBe('- ~~~\n  **hello **world****\n  ~~~')
  expect(at('> ~~~\n> **hello world**\n> ~~~', 'world', 'bold')).toBe('> ~~~\n> **hello **world****\n> ~~~')
  // A heading, a list item or a blockquote ends the paragraph, so a code span in the one before doesn't count.
  expect(at('- `code`\n- **hello world**', 'world', 'bold')).toBe('- `code`\n- **hello** world')
  expect(at('# `code`\n**hello world**', 'world', 'bold')).toBe('# `code`\n**hello** world')
  expect(at('`code`\n> **hello world**', 'world', 'bold')).toBe('`code`\n> **hello** world')
  // A fence-like line in another container doesn't close a fence, so the lines after it are still code.
  expect(at('~~~\n> ~~~\n**hello world**\n~~~', 'world', 'bold')).toBe('~~~\n> ~~~\n**hello **world****\n~~~')
  expect(at('~~~\n- ~~~\n**hello world**\n~~~', 'world', 'bold')).toBe('~~~\n- ~~~\n**hello **world****\n~~~')
  // A fence line indented four spaces or more is the block's content, not its closing fence.
  expect(at('~~~\ncode\n    ~~~\n**hello world**\n~~~', 'world', 'bold')).toBe('~~~\ncode\n    ~~~\n**hello **world****\n~~~')
  expect(at('  ~~~\ncode\n    ~~~\n**hello world**\n  ~~~', 'world', 'bold')).toBe('  ~~~\ncode\n    ~~~\n**hello **world****\n  ~~~')
  expect(at('~~~\n\t~~~\n**hello world**\n~~~', 'world', 'bold')).toBe('~~~\n\t~~~\n**hello **world****\n~~~')
  expect(at('> ~~~\n\t> ~~~\n> **hello world**\n> ~~~', 'world', 'bold')).toBe('> ~~~\n\t> ~~~\n> **hello **world****\n> ~~~')
  // A heading or a list item in a blockquote, or a heading in a list item, ends the paragraph too.
  expect(at('># `code`\n**hello world**', 'world', 'bold')).toBe('># `code`\n**hello** world')
  expect(at('- # `code`\n**hello world**', 'world', 'bold')).toBe('- # `code`\n**hello** world')
  expect(at('> - `code`\n> - **hello world**', 'world', 'bold')).toBe('> - `code`\n> - **hello** world')
  expect(at('> # `code`\n> **hello world**', 'world', 'bold')).toBe('> # `code`\n> **hello** world')
  // An empty list item can't interrupt a paragraph, so a code span's backticks pair across it and cover
  // the phrase on either side.
  expect(at('`a\n*\n**hello world**\n`', 'world', 'bold')).toBe('`a\n*\n**hello **world****\n`')
  expect(at('`a **hello world**\n*\n`', 'world', 'bold')).toBe('`a **hello **world****\n*\n`')
  // A separate code span after the phrase doesn't block its split, even across the empty item.
  expect(at('**hello world**\n*\n`code`', 'world', 'bold')).toBe('**hello** world\n*\n`code`')
  // A lazy continuation line is still the item's paragraph, so its code span may cross into it.
  expect(at('- `a\n**hello world**`', 'world', 'bold')).toBe('- `a\n**hello **world****`')
  // A code span beside the phrase doesn't cover it, so the phrase still splits; a code span inside
  // or around it wraps as before, and stars in a code span beside it don't pair in the star scans.
  expect(at('**hello world** and `code`', 'world', 'bold')).toBe('**hello** world and `code`')
  expect(at('`code` and **hello world**', 'world', 'bold')).toBe('`code` and **hello** world')
  expect(at('**hello `code` world**', 'world', 'bold')).toBe('**hello `code` **world****')
  expect(at('`**` and **hello world**', 'world', 'bold')).toBe('`**` and **hello** world')
  expect(at('*code*\n**hello world**', 'world', 'bold')).toBe('*code*\n**hello** world')
  expect(at('**hello world**\n`code`', 'world', 'bold')).toBe('**hello** world\n`code`')
  expect(at('`**` and *hello world*', 'world', 'italic')).toBe('`**` and *hello* world')
})

it('leaves the text alone where a run of the same mark or a mixed run already touches the selection (desktop#2096)', () => {
  const at = (text: string, part: string, format: 'bold' | 'italic') => {
    const start = text.indexOf(part)
    const edit = formatDocument(text, start, start + part.length, format)
    expect(edit.text.slice(edit.start, edit.end)).toBe(part)
    return edit.text
  }
  // The run between the two phrases only closes the first and opens the second: it is not a pair around
  // the selection, so Bold wraps `x` between them instead of merging all three into one phrase.
  expect(at('**a**x**z**', 'x', 'bold')).toBe('**a****x****z**')
  // The selection sits inside a phrase holding another mark: wrapping would nest a second mark.
  expect(at('**hello *world***', 'world', 'bold')).toBe('**hello *world***')
  // A run that closes one phrase and opens the next is neither a clean opener nor a clean closer.
  expect(at('*a**b**c*', 'b', 'italic')).toBe('*a**b**c*')
  expect(at('*a**b**c*', 'b', 'bold')).toBe('*a**b**c*')
  // Still toggles and wraps where the runs are clean.
  expect(at('**a**b', 'b', 'bold')).toBe('**a****b**')
  expect(at('a*b*c', 'b', 'italic')).toBe('abc')
  expect(at('a**b**c', 'b', 'bold')).toBe('abc')
  // The stars next to the selection in a merged run are still its own mark: Bold toggles them off again.
  const once = formatDocument('**a**b', 5, 6, 'bold')
  expect(once.text).toBe('**a****b**')
  expect(formatDocument(once.text, once.start, once.end, 'bold').text).toBe('**a**b')
  const middle = formatDocument('**a****b****c**', 7, 8, 'bold')
  expect(middle.text).toBe('**a**b**c**')
  expect(formatDocument(middle.text, middle.start, middle.end, 'bold').text).toBe('**a****b****c**')
  // The same round trips for Italic and for a run that closes a different mark than it opens.
  const italicOnce = formatDocument('*a*b', 3, 4, 'italic')
  expect(italicOnce.text).toBe('*a**b*')
  expect(formatDocument(italicOnce.text, italicOnce.start, italicOnce.end, 'italic').text).toBe('*a*b')
  const cross = formatDocument('*a***b**', 5, 6, 'bold')
  expect(cross.text).toBe('*a*b')
  expect(formatDocument(cross.text, cross.start, cross.end, 'bold').text).toBe('*a***b**')
  // A literal star inside the phrase doesn't stop Bold from taking the phrase out.
  expect(at('**a*b**', 'a*b', 'bold')).toBe('a*b')
  expect(at('**a*b*c**', 'a*b*c', 'bold')).toBe('a*b*c')
  expect(at('**file*.txt**', 'file*.txt', 'bold')).toBe('file*.txt')
  expect(at('**a*b**c', 'a*b', 'bold')).toBe('a*bc')
})
