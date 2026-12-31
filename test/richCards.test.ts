import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { boardFrom } from '../src/renderer/src/state/boards'
import { mapsDirections, mapsPlace, weatherCondition } from '../src/renderer/src/state/richCards'

// The cards a "show me every kind of card" ask answers with (desktop issue 1397), in the plugin's shapes
// (card_schema.py). The desktop declared info, media and diff cards but drew none of these, so the whole
// board fell back to its Markdown.
const chart = { type: 'chart', title: 'Visits', chart: { kind: 'bar', labels: ['Mon', 'Tue'], series: [{ name: 'Visits', values: [3, 5] }] } }
const pie = { type: 'chart', title: 'Share', chart: { kind: 'pie', labels: ['A', 'B'], series: [{ name: 'Share', values: [1, 3] }] } }
const weather = {
  type: 'weather',
  title: 'Weather',
  weather: { place: 'Lisbon', unit: 'C', now: { temp: 21, condition: 'partly_cloudy' }, days: [{ day: 'Fri', high: 23, low: 15, condition: 'rain' }] },
  source: { name: 'Open-Meteo', url: 'https://open-meteo.com' }
}
const comparison = {
  type: 'comparison',
  title: 'Laptops',
  options: [
    { name: 'Air', recommended: true, pros: ['Light'], cons: ['Fewer ports'] },
    { name: 'Pro', pros: ['Fast'] }
  ]
}
const media = { type: 'media', title: 'Photos', media: [{ kind: 'image', url: 'https://example.com/a.jpg', caption: 'Harbor' }] }
const place = { type: 'place', title: 'Lunch', places: [{ name: 'Cafe Sol', address: '1 Rua Augusta, Lisbon' }] }
const route = { type: 'map', title: 'Route', places: [{ name: 'Home' }, { name: 'Work' }], route: { from: 0, to: 1, mode: 'walking' } }
const diff = {
  type: 'diff',
  title: 'Changes',
  diff: {
    id: 'cd-0123456789abcdef',
    added: 1,
    removed: 1,
    files: [{ path: 'app.ts', status: 'modified', added: 1, removed: 1, hunks: [{ old_start: 1, new_start: 1, lines: ['-old', '+new'] }] }]
  }
}

async function draw(board: unknown): Promise<string> {
  const path = '../src/renderer/src/components/BoardView.tsx'
  const { BoardView } = (await import(/* @vite-ignore */ path)) as { BoardView: unknown }
  return renderToStaticMarkup(createElement(BoardView as never, { board }))
}

describe('the card kinds the desktop declares (desktop issue 1397)', () => {
  it('draws a showcase of every kind instead of falling back to the Markdown', async () => {
    const cards = [chart, pie, weather, comparison, media, place, route, diff]
    const board = boardFrom('conduit_show', { ok: true, cards, markdown: '## Fallback' }, undefined)!
    expect(board.cards.map(card => card.type)).toEqual(['chart', 'chart', 'weather', 'comparison', 'media', 'place', 'map', 'diff'])
    const html = await draw(board)
    expect(html).not.toContain('Fallback')
    expect(html).toContain('<svg')
    for (const words of ['Lisbon', 'Partly cloudy', 'Rain', '21°C', 'Air', 'Recommended', 'Fewer ports', 'Harbor', 'Cafe Sol', 'Directions', 'app.ts', 'new'])
      expect(html).toContain(words)
    expect(html).toContain('From')
    expect(html).toContain('href="https://open-meteo.com"')
    expect(html).toContain('src="https://example.com/a.jpg"')
  })

  it('leaves a review card it can’t read to the board’s Markdown', () => {
    const board = boardFrom('conduit_show', { ok: true, cards: [chart, { type: 'review', review: { options: [] } }], markdown: '## Pick' }, undefined)!
    expect(board).toMatchObject({ cards: [], markdown: '## Pick' })
  })

  it('draws no picture from a link that isn’t https', async () => {
    const board = boardFrom('conduit_show', { ok: true, cards: [{ ...media, media: [{ kind: 'image', url: 'file:///etc/passwd' }] }] }, undefined)!
    expect(await draw(board)).not.toContain('file:///')
  })

  it('links a picture’s page only over http(s), else the picture itself', async () => {
    const page = (link: string) => ({ ...media, media: [{ kind: 'image', url: 'https://example.com/a.jpg', page: link }] })
    const unsafe = await draw(boardFrom('conduit_show', { ok: true, cards: [page('javascript:alert(1)')] }, undefined)!)
    expect(unsafe).not.toContain('javascript:')
    expect(unsafe).toContain('href="https://example.com/a.jpg"')
    const web = await draw(boardFrom('conduit_show', { ok: true, cards: [page('https://example.com/album')] }, undefined)!)
    expect(web).toContain('href="https://example.com/album"')
  })

  it('plays a video from its page only over http(s), else from the file itself', async () => {
    const video = (page?: string) => ({
      ...media,
      media: [{ kind: 'video', url: 'https://example.com/a.mp4', title: 'Clip', ...(page === undefined ? {} : { page }) }]
    })
    const play = (html: string) => html.slice(html.indexOf('>Play</a>') - 200, html.indexOf('>Play</a>'))
    const unsafe = await draw(boardFrom('conduit_show', { ok: true, cards: [video('javascript:alert(1)')] }, undefined)!)
    expect(unsafe).toContain('>Play</a>')
    expect(unsafe).not.toContain('javascript:')
    expect(play(unsafe)).toContain('href="https://example.com/a.mp4"')
    // No page at all: the file itself.
    const bare = await draw(boardFrom('conduit_show', { ok: true, cards: [video()] }, undefined)!)
    expect(play(bare)).toContain('href="https://example.com/a.mp4"')
    const web = await draw(boardFrom('conduit_show', { ok: true, cards: [video('https://example.com/watch')] }, undefined)!)
    expect(play(web)).toContain('href="https://example.com/watch"')
  })

  it('names a condition in words and opens places in Apple Maps', () => {
    expect(weatherCondition('thunderstorm')).toBe('Thunderstorms')
    expect(weatherCondition('volcanic ash')).toBe('volcanic ash')
    expect(mapsPlace({ name: 'Cafe Sol', address: '1 Rua Augusta' })).toMatch(/^https:\/\/maps\.apple\.com\/\?/)
    expect(mapsDirections([{ name: 'Home' }, { name: 'Work' }], { from: 0, to: 1, mode: 'walking' })).toMatch(/^https:\/\/maps\.apple\.com\/\?.*dirflg=w/)
  })
})
