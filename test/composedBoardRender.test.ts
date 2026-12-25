import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { boardFrom } from '../src/renderer/src/state/boards'

// Two composed cards, each with one Copy action: the shape conduit_show
// answered for a pair of drafted texts (the phone drew a Copy button on each).
const drafted = (title: string, words: string, primary = false) => ({
  type: 'composed',
  title,
  sections: [{ items: [{ kind: 'text', text: words }] }],
  actions: [{ label: 'Copy', action: 'copy', target: words, symbol: 'doc.on.doc', ...(primary ? { style: 'primary' } : {}) }]
})
const answer = {
  ok: true,
  directive: '::conduit-board{id="cb-0123456789ab"}',
  cards: [drafted('Text 1', 'First text.', true), drafted('Text 2', 'Second text.')],
  markdown: '### Text 1\n\nFirst text.\n\nCopy: First text.\n\n### Text 2\n\nSecond text.\n\nCopy: Second text.'
}

async function draw(board: unknown): Promise<string> {
  // The component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/BoardView.tsx'
  const { BoardView } = (await import(/* @vite-ignore */ path)) as { BoardView: unknown }
  return renderToStaticMarkup(createElement(BoardView as never, { board }))
}

describe('composed cards on desktop', () => {
  it('draws two composed cards, each with its own Copy button, not the board’s Markdown', async () => {
    const board = boardFrom('conduit_show', answer, undefined)!
    expect(board.cards.map(card => card.title)).toEqual(['Text 1', 'Text 2'])
    const html = await draw(board)
    expect(html.match(/<button[^>]*>Copy<\/button>/g)).toHaveLength(2)
    expect(html).toContain('First text.')
    expect(html).toContain('Second text.')
    // The Markdown's "Copy: <text>" rows are not what's drawn.
    expect(html).not.toContain('Copy: First text.')
  })

  it('keeps the place of a picture on the host until it is read', async () => {
    const card = { type: 'composed', title: 'Bagels', sections: [{ items: [{ kind: 'image', label: 'Sesame', url: 'MEDIA:/h/cache/conduit-pictures/0123.jpg' }] }] }
    const board = boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)!
    const html = await draw(board)
    expect(html).toContain('aria-label="Sesame"')
    expect(html).not.toContain('MEDIA:')
  })

  it('draws a composed card’s elements and its open and copy buttons in a section', async () => {
    const card = {
      type: 'composed',
      title: 'Order',
      sections: [
        { items: [{ kind: 'text', text: 'Ready', role: 'heading' }, { kind: 'metric', label: 'Total', value: '$42' }, { kind: 'badge', text: 'Paid' }] },
        { items: [{ kind: 'divider' }, { kind: 'progress', progress: 0.5, label: 'Shipped' }, { kind: 'icon', symbol: 'shippingbox' }] },
        {
          items: [
            { kind: 'button', label: 'Track', action: 'open', target: 'https://example.com/track' },
            { kind: 'button', label: 'Copy code', action: 'copy', target: 'ABC123' }
          ]
        }
      ]
    }
    const board = boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)!
    expect(board.cards).toHaveLength(1)
    const html = await draw(board)
    for (const words of ['Ready', 'Total', '$42', 'Paid', 'Shipped', '>Track<', '>Copy code<']) expect(html).toContain(words)
    expect(html).toContain('width:50%')
  })

  it('draws a copy action on a kind it already drew', async () => {
    const stats = { type: 'stats', stats: [{ label: 'Steps', value: '8,412' }], actions: [{ label: 'Copy', action: 'copy', target: '8,412 steps' }] }
    const html = await draw(boardFrom('conduit_show', { ok: true, cards: [stats] }, undefined)!)
    expect(html.match(/<button[^>]*>Copy<\/button>/g)).toHaveLength(1)
  })

  it('draws fields, taps, sends, run buttons, state, code and binds, and shows the Markdown whole for app links', () => {
    const drawn = [
      { kind: 'field', id: 'when', input: 'date' },
      { kind: 'field', id: 'n', input: 'slider', min: 1, max: 9 },
      { kind: 'field', id: 's', input: 'stepper', step: 0.5 },
      { kind: 'field', id: 'size', input: 'segmented', options: ['S', 'M', 'L'] },
      { kind: 'button', label: 'Book', action: 'tap', id: 'book' },
      { kind: 'button', label: 'Ask', action: 'send', target: 'Book it' },
      { kind: 'button', label: 'Go', action: 'run', on: 'go' },
      { kind: 'text', text: 'Hi', bind: [{ to: 'text', expr: 'n' }] }
    ]
    for (const item of drawn) {
      const card = { type: 'composed', state: [{ name: 'n', number: 1 }], code: 'function go() {}', sections: [{ items: [{ kind: 'text', text: 'Hi' }, item] }] }
      expect(boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)?.cards).toHaveLength(1)
    }
    const waiting = [
      { sections: [{ items: [{ kind: 'text', text: 'Hi' }, { kind: 'button', label: 'Map', action: 'open', target: 'maps:?q=Cafe' }] }] },
    ]
    for (const shape of waiting) {
      const card = { type: 'composed', ...shape }
      expect(boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)).toMatchObject({ cards: [], markdown: 'fallback' })
    }
  })

  it('draws sliders, steppers and segmented choices at their starting values', async () => {
    const card = {
      type: 'composed',
      sections: [
        {
          items: [
            { kind: 'field', id: 'n', label: 'Guests', input: 'slider', min: 1, max: 9, value: '4' },
            { kind: 'field', id: 's', label: 'Hours', input: 'stepper', min: 0, max: 1, step: 0.5 },
            { kind: 'field', id: 'size', label: 'Size', input: 'segmented', options: ['S', 'M', 'L'], value: 'M' }
          ]
        }
      ]
    }
    const html = await draw(boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined))
    expect(html).toMatch(/<input type="range" aria-label="Guests" min="1" max="9" step="1" value="4"/)
    // The stepper starts at its min, and can't go below it.
    expect(html).toMatch(/role="group" aria-label="Hours"><button[^>]*disabled=""[^>]*>−<\/button><span aria-live="polite">0<\/span>/)
    expect(html).toContain('aria-pressed="true" class="chip on">M</button>')
    expect(html).toContain('aria-pressed="false" class="chip">S</button>')
  })

  it('steps by values the step allows, to the very ends of its range, and never shows a value that isn’t a number', async () => {
    const card = {
      type: 'composed',
      sections: [
        {
          items: [
            { kind: 'field', id: 'a', label: 'Tenths', input: 'stepper', min: 0.1, max: 0.3, step: 0.2 },
            { kind: 'field', id: 'b', label: 'Odd', input: 'stepper', min: 2, value: '4x' },
            { kind: 'field', id: 'c', label: 'Fine', input: 'stepper', min: 0.05, max: 0.15, step: 0.1 },
            { kind: 'field', id: 'd', label: 'Far', input: 'slider', value: '250' }
          ]
        }
      ]
    }
    const html = await draw(boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined))
    // 0.1 + 0.2 is 0.3, inside max: Increase is on.
    expect(html).toMatch(/aria-label="Tenths"><button[^>]*disabled=""[^>]*>−<\/button><span aria-live="polite">0.1<\/span><button type="button" class="chip" aria-label="Increase">/)
    expect(html).toMatch(/aria-label="Odd"><button[^>]*>−<\/button><span aria-live="polite">2<\/span>/)
    // From 0.05 by 0.1 the next is 0.15, inside max.
    expect(html).toMatch(/aria-label="Fine"><button[^>]*disabled=""[^>]*>−<\/button><span aria-live="polite">0.05<\/span><button type="button" class="chip" aria-label="Increase">/)
    // A slider with no max reaches its value, and shows what its thumb does.
    expect(html).toMatch(/aria-label="Far" min="0" max="250" step="1" value="250"/)
    expect(html).not.toContain('NaN')
  })

  it('nests sections inside earlier ones, as grids and as tabs showing one at a time', async () => {
    const card = {
      type: 'composed',
      sections: [
        { id: 'top', items: [{ kind: 'text', text: 'Plan' }] },
        { id: 'grid', in: 'top', layout: 'grid', columns: 3, items: [{ kind: 'metric', label: 'A', value: '1' }, { kind: 'metric', label: 'B', value: '2' }] },
        { id: 'tabs', layout: 'tabs', items: [] },
        { in: 'tabs', label: 'Monday', items: [{ kind: 'text', text: 'Gym' }] },
        { in: 'tabs', label: 'Tuesday', items: [{ kind: 'text', text: 'Swim' }] }
      ]
    }
    const board = boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)
    expect(board?.cards).toHaveLength(1)
    const html = await draw(board)
    // The grid sits inside the first section, after its own text.
    expect(html).toMatch(/Plan<\/div><div class="shown-composed-grid" style="grid-template-columns:repeat\(3, minmax\(0, 1fr\)\)">/)
    expect(html).toContain('role="tab" aria-selected="true" class="chip on">Monday</button>')
    expect(html).toContain('role="tab" aria-selected="false" class="chip">Tuesday</button>')
    expect(html).toContain('Gym')
    expect(html).not.toContain('Swim')
  })

  it('draws a composed card’s text even without a Markdown when its image isn’t on https', () => {
    const card = { type: 'composed', sections: [{ items: [{ kind: 'text', text: 'Hi' }, { kind: 'image', url: 'http://example.com/a.png' }] }] }
    expect(boardFrom('conduit_show', { ok: true, cards: [card] }, undefined)?.cards).toHaveLength(1)
  })

  it('shows the Markdown for a composed card that would draw blank: icons, a divider, empty text, an image not on https', () => {
    const blanks = [
      [{ kind: 'icon', symbol: 'star' }],
      [{ kind: 'divider' }, { kind: 'text', text: ' ' }, { kind: 'badge', text: '' }],
      [{ kind: 'image', url: 'http://example.com/a.png' }]
    ]
    for (const items of blanks) {
      const card = { type: 'composed', sections: [{ items }] }
      expect(boardFrom('conduit_show', { ok: true, cards: [card], markdown: 'fallback' }, undefined)).toMatchObject({ cards: [], markdown: 'fallback' })
    }
  })
})
