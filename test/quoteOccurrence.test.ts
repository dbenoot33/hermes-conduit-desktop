// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { cleanDraft } from '../src/shared/composerDrafts'
import { passageRange } from '../src/renderer/src/state/passageRange'
import { addingQuote, givenBackSource, parsePartsEnvelope, partsEnvelope } from '../src/renderer/src/state/quote'
import { QuoteDesk } from '../src/renderer/src/state/quoteDesk'

// Issue 4524: the leftovers of several quotes (issue 1672).
describe('several quotes', () => {
  it('marks the showing of a passage that was selected', () => {
    const row = document.createElement('div')
    row.innerHTML = '<p>Rotate the keys.</p><p>Then rotate the keys again.</p>'
    const first = passageRange(row, 'the keys')!
    const second = passageRange(row, 'the keys', 1)!
    expect(first.startContainer.textContent).toBe('Rotate the keys.')
    expect(second.startContainer.textContent).toBe('Then rotate the keys again.')
    // Past the last showing, the first.
    expect(passageRange(row, 'the keys', 5)!.startContainer).toBe(first.startContainer)
  })

  it('keeps words that read as the next quote as the message', () => {
    const parts = [{ text: 'a' }, { text: 'b' }]
    const sent = partsEnvelope(parts, '3. > not a quote')
    expect(sent.endsWith('\n3\\. > not a quote')).toBe(true)
    expect(parsePartsEnvelope(sent)).toEqual({ parts: [{ quote: 'a', comment: '' }, { quote: 'b', comment: '' }], message: '3. > not a quote' })
    // Only the next number is escaped.
    const other = partsEnvelope(parts, '1. > fine')
    expect(other.endsWith('\n1. > fine')).toBe(true)
    expect(parsePartsEnvelope(other)?.message).toBe('1. > fine')
    // As the phone writes it (ChatQuote.swift QuotedPartsEnvelope).
    expect(parsePartsEnvelope('[Replying to parts of earlier messages]\n1. > a\n\n2. > b\n\n3\\. > mine')?.message).toBe('3. > mine')
  })

  it('finds the reply a given-back quote came from, latest first, whole before passage', () => {
    const replies = [
      { key: 'r1', text: 'Rotate the keys every month.' },
      { key: 'r2', text: 'Whole answer' },
      { key: 'r3', text: 'Also: rotate the keys every month.' }
    ]
    expect(givenBackSource('Whole answer', replies)).toEqual({ source: 'r2', passage: false })
    const report = { key: 'report', text: 'Whole answer', passageOnly: true }
    expect(givenBackSource('Whole answer', [...replies, report])).toEqual({ source: 'report', passage: true })
    expect(givenBackSource('the keys every', replies)).toEqual({ source: 'r3', passage: true })
    expect(givenBackSource('Rotate the keys every month.', replies)).toEqual({ source: 'r1', passage: false })
    expect(givenBackSource('nowhere at all', replies)).toBeNull()
    // A word or two is in too many replies to say which, unless it's a whole line of one.
    expect(givenBackSource('the', replies)).toBeNull()
  })

  it('finds rendered passages across report blocks without discarding literal marks', () => {
    const report = { key: 'report', text: 'First\n\n# **Second**\n- Third\n> Fourth', passageOnly: true }
    const text = 'First\n\nSecond\nThird\nFourth'
    expect(givenBackSource(text, [report])).toEqual({ source: 'report', passage: true })
    expect(givenBackSource('First\n# Second', [report])?.source).toBe('report')
    // The envelope carries words only: a whole reply still wins over an ambiguous passage.
    expect(givenBackSource('Second', [{ key: 'reply', text: 'Second' }, report])).toEqual({ source: 'reply', passage: false })
  })

  it('keeps code comments literal and searches rendered table cells and fenced bodies', () => {
    const reply = { key: 'old', text: 'Run:\ngit status\nls -l' }
    for (const text of ['```sh\ngit status\n# ls -l\n```', '    git status\n    # ls -l']) {
      const report = { key: 'new', text, passageOnly: true }
      expect(givenBackSource('git status\nls -l', [reply, report])?.source).toBe('old')
    }
    expect(givenBackSource('Yes', [{ key: 'code', text: '```sh\n# Yes\n```' }])).toBeNull()
    const text = 'Before\n\n```sh\n# setup\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |'
    expect(givenBackSource('Before\n# setup\nA\tB\n1\t2', [{ key: 'new', text, passageOnly: true }])?.source).toBe('new')
  })

  it('does not skip the newest matching row when a text tag splits a word', () => {
    const rows = [{ key: 'old', text: 'Earlier:\nYes' }, { key: 'report', text: 'Pick:\n<b>Ye</b>s\n<i>Rep</i>ort ready' }]
    expect(givenBackSource('Yes', rows)?.source).toBe('report')
    expect(givenBackSource('Report ready', rows)?.source).toBe('report')
    expect(givenBackSource('Report ready', [{ key: 'one', text: '<b>Rep</b>ort ready' }])?.source).toBe('one')
  })

  it('reads table-only cells and keeps unknown tags literal when finding a passage', () => {
    const table = [{ key: 'table', text: '| A | B |\n|---|---|\n| Yes | No |', passageOnly: true }]
    expect(givenBackSource('Yes', table)).toEqual({ source: 'table', passage: true, at: 0 })
    expect(givenBackSource('A B Yes No', table)?.source).toBe('table')
    const html = [{ key: 'report', text: 'First\n\n# <a>Note</a> and <b>more</b><br>next' }]
    expect(givenBackSource('First <a>Note</a> and more next', html)?.source).toBe('report')
  })

  it('finds a short given-back quote by a whole line, and marks that line', () => {
    const replies = [
      { key: 'r1', text: 'Pick one:\nYes' },
      { key: 'r2', text: 'Yes-men aside, pick one:\n> - Yes\nNo' }
    ]
    // The latest reply holding it as a line; its first showing is inside Yes-men, so the mark goes to the second.
    expect(givenBackSource('Yes', replies)).toEqual({ source: 'r2', passage: true, at: 1 })
    expect(givenBackSource('No', replies)).toEqual({ source: 'r2', passage: true, at: 0 })
    // Only an earlier reply holds it as a line.
    expect(givenBackSource('Yes', [replies[0]!, { key: 'r3', text: 'Yesterday it ran.' }])).toEqual({ source: 'r1', passage: true, at: 0 })
    expect(givenBackSource('Yes', [{ key: 'r3', text: 'Yesterday it ran.' }])).toBeNull()
  })

  it('publishes a given-back quote with no row for the transcript to place', () => {
    const desk = new QuoteDesk()
    desk.publish([{ author: 'H', text: 'given back' }, { author: 'H', text: 'the keys', source: 'r1', passage: true, at: 1 }])
    expect(desk.get()).toEqual([
      { n: 1, source: '', text: 'given back', passage: false, at: 0 },
      { n: 2, source: 'r1', text: 'the keys', passage: true, at: 1 }
    ])
  })

  it('keeps which showing was quoted in a stored draft, and moves it when quoted again', () => {
    const quote = { author: 'H', text: 'the keys', source: 'r1', passage: true as const, at: 1 }
    expect(cleanDraft({ text: '', attachments: [], quotes: [quote] })?.quotes).toEqual([quote])
    expect(cleanDraft({ text: '', attachments: [], quotes: [{ ...quote, passage: undefined }] })?.quotes).toEqual([{ author: 'H', text: 'the keys', source: 'r1' }])
    expect(addingQuote([quote], { ...quote, at: undefined, comment: 'Why?' })).toEqual([{ author: 'H', text: 'the keys', source: 'r1', passage: true, comment: 'Why?' }])
    expect(addingQuote([{ author: 'H', text: 'the keys' }], quote)).toEqual([quote])
  })

  it("marks a given-back short quote's line in the drawn row, the bot's name and file labels aside (desktop#1893)", () => {
    const text = 'Nobody minds:\n1. [ ] No'
    const found = givenBackSource('No', [{ key: 'r1', text }])
    expect(found).toEqual({ source: 'r1', passage: true, at: 1 })
    const row = document.createElement('div')
    row.innerHTML =
      '<div class="reply-head"><span class="reply-name">Nova</span></div>' +
      '<p>Nobody minds:</p><ol><li><input type="checkbox"> <span class="file-type">No</span>No</li></ol>'
    const range = passageRange(row, 'No', found!.at)!
    expect(range.startContainer.textContent).toBe('No')
    expect(range.startContainer.parentElement?.tagName).toBe('LI')
  })

  it("counts no showing in a card, its chips, reactions or a screen-reader note (desktop#1899's review)", () => {
    const row = document.createElement('div')
    row.innerHTML =
      '<div class="shown"><section class="shown-card"><h3>No plan</h3></section></div>' +
      '<div class="shown-next"><button>No thanks</button></div>' +
      '<pre><span class="sr-only">No copy</span><code>x</code></pre>' +
      '<p>Nobody minds:</p><ol><li>No</li></ol>' +
      '<div class="reaction-chips"><button>No 1</button></div>'
    const first = passageRange(row, 'No', 0)!
    expect(first.startContainer.parentElement?.tagName).toBe('P')
    const second = passageRange(row, 'No', 1)!
    expect(second.startContainer.parentElement?.tagName).toBe('LI')
  })

  it("finds a passage across a file, a preview, a work link, a Desktop card and a Pulse line (desktop#1903)", () => {
    const replies = [
      { key: 'r1', text: 'First line.\n\nMEDIA:/home/mike/report.pdf\n\nSecond line.' },
      { key: 'r2', text: 'First line.\n\n::preview{file="/home/mike/page.html"}\n\nSecond line.' },
      { key: 'r3', text: 'First line.\n\n[Open W3](conduit://session/s1?profile=default)\n\nSecond line.' },
      { key: 'r4', text: 'First line.\n\n::richui{id="ru-0123456789ab"}\n\nSecond line.' },
      { key: 'r5', text: 'Start. First line. ::conduit-pulse{id="12" at="1796720400"}\n\nSecond line. End.' }
    ]
    for (const reply of replies) {
      expect(givenBackSource('First line.\n\nSecond line.', [reply])).toEqual({ source: reply.key, passage: true })
    }
    // A directive the drawing keeps as text (in a quote) is still the reply's words.
    const quoted = { key: 'r6', text: '> First line. ::richui{id="ru-0123456789ab"}' }
    expect(givenBackSource('First line. ::richui{id="ru-0123456789ab"}', [quoted])).toEqual({ source: 'r6', passage: true })
    // A directive kept as text in a table cell (KEEPS_TEXT) is the reply's words too, though the quote alone would lose it (desktop#1907).
    const table = { key: 'r7', text: '| Head | Note |\n| --- | --- |\n| First line. ::richui{id="ru-0123456789ab"} Second line. | Other |' }
    expect(givenBackSource('First line. ::richui{id="ru-0123456789ab"} Second line.', [table])).toEqual({ source: 'r7', passage: true })
  })

  it("counts no showing in a file, page, work link, Desktop card or Pulse line (desktop#1903)", () => {
    const row = document.createElement('div')
    row.innerHTML =
      '<div class="file-card"><span>No.pdf</span></div>' +
      '<div class="page-preview"><div class="page-preview-head"><span>No</span></div></div>' +
      '<pre class="page-source">No source</pre>' +
      '<div class="work-links"><button>No</button></div>' +
      '<span class="desktop-card-wrap"><button>No</button></span>' +
      '<span class="pulse-added-line">No</span>' +
      '<p>Nobody minds:</p><ol><li>No</li></ol>'
    const first = passageRange(row, 'No', 0)!
    expect(first.startContainer.parentElement?.tagName).toBe('P')
    const second = passageRange(row, 'No', 1)!
    expect(second.startContainer.parentElement?.tagName).toBe('LI')
  })
})
