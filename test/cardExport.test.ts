// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { dataIn, exportCard, exportName, picturePageOf, withFieldValues } from '../src/renderer/src/state/cardExport'
import type { Card } from '../src/renderer/src/state/boards'

const card = {
  type: 'composed',
  title: 'Loan',
  sections: [
    { items: [{ kind: 'field', id: 'rate', input: 'slider', value: '3' }, { kind: 'chart', label: 'Balance', chart: {} }] },
    { items: [{ kind: 'text', text: 'x' }, { kind: 'table', table: {} }] }
  ]
} as unknown as Card

describe('a card taken out of Conduit', () => {
  it('goes with what the user set on it', async () => {
    const asked: unknown[] = []
    const answer = await exportCard(
      async (...call) => {
        asked.push(call)
        return { markdown: 'words', tables: [{ title: 'Balance', csv: 'a' }] }
      },
      'my bot',
      withFieldValues(card, { rate: '4.5', gone: '1' })
    )
    expect(answer.tables[0]!.csv).toBe('a')
    const [method, path, body] = asked[0] as [string, string, { card: { sections: { items: { value?: string }[] }[] } }]
    expect([method, path]).toEqual(['POST', '/api/plugins/conduit_push/boards/export?profile=my+bot'])
    expect(body.card.sections[0]!.items[0]!.value).toBe('4.5')
    await expect(exportCard(async () => ({ error: 'no' }), 'p', card)).rejects.toThrow()
  })

  it('names its tables and charts in the order the host gives them out', () => {
    expect(dataIn(card)).toEqual(['Balance', null])
    expect(dataIn({ type: 'table', title: 'Prices', table: {} } as unknown as Card)).toEqual(['Prices'])
    expect(dataIn({ type: 'callout', title: 'Note' } as unknown as Card)).toEqual([])
  })

  it('makes a file name of any title', () => {
    expect(exportName('Loan: a/b\n"c"', 'png')).toBe('Loan a b c.png')
    expect(exportName('  ', 'csv')).toBe('Card.csv')
    expect(exportName('CON', 'png')).toBe('CON card.png')
    expect(exportName('..hidden', 'png')).toBe('hidden.png')
    expect(exportName(`${'a'.repeat(79)}😀b`, 'png')).toBe(`${'a'.repeat(79)}😀.png`)
  })

  it('draws the picture with what is typed, and the title where the window has it elsewhere', () => {
    document.body.innerHTML = '<section class="shown-card" style="padding: 0px; border: 0px"><input type="text" value="Ann"><textarea>old</textarea><select><option>one</option><option>two</option></select></section>'
    const drawn = document.querySelector<HTMLElement>('.shown-card')!
    drawn.querySelector('input')!.value = 'Zed'
    drawn.querySelector('textarea')!.value = 'new <b>'
    drawn.querySelector('select')!.selectedIndex = 1
    const { html } = picturePageOf(drawn, 'Loan')
    expect(html).toContain('<h4>Loan</h4>')
    expect(html).toContain('value="Zed"')
    expect(html).toMatch(/shown-card"[^>]*padding: 0px/)
    expect(html).toContain('new &lt;b&gt;</textarea>')
    expect(html).toMatch(/<option>one<\/option><option selected[^>]*>two/)
    expect(drawn.querySelector('h4')).toBeNull()
  })
})
