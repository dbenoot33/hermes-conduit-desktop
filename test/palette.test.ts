import { describe, expect, it } from 'vitest'
import { PALETTE_GROUPS, paletteGroupTitle, paletteMarks, paletteSections, searchPalette, type PaletteItem } from '../src/renderer/src/state/palette'

const item = (key: string, group: PaletteItem['group'], title: string, extra: Partial<PaletteItem> = {}): PaletteItem => ({
  key,
  group,
  title,
  run: () => undefined,
  ...extra
})

const sample: PaletteItem[] = [
  item('new', 'commands', 'New Chat', { glyph: '⌘N', keywords: 'start compose' }),
  item('search', 'commands', 'Search Chats', { glyph: '⌘F', keywords: 'find messages' }),
  item('settings', 'go', 'Settings', { glyph: '⌘,' }),
  item('chats', 'go', 'Chats'),
  item('weekly', 'chats', 'Weekly review'),
  item('juniper', 'bots', 'juniper', { keywords: 'bot' }),
  item('appearance', 'settings', 'Appearance', { subtitle: 'Settings', keywords: 'theme avatar' }),
  item('plugin', 'plugins', 'Open Tide Table', { keywords: 'tide' })
]

describe('searchPalette', () => {
  it('returns every row in order for an empty query', () => {
    expect(searchPalette(sample, '   ').map(i => i.key)).toEqual(sample.map(i => i.key))
  })

  it('ranks a title prefix, word start, substring and keyword in that order', () => {
    const candidates = [
      item('subseq', 'commands', 'Moe'),
      item('keyword', 'commands', 'Zed', { keywords: 'me' }),
      item('sub', 'commands', 'Xme'),
      item('word', 'commands', 'Send me'),
      item('prefix', 'commands', 'Me')
    ]
    expect(searchPalette(candidates, 'me').map(i => i.key)).toEqual(['prefix', 'word', 'sub', 'keyword'])
  })

  it('takes letters merely in order only when no row has the word', () => {
    const loose = item('loose', 'commands', 'Record all day')
    const chat = item('chat', 'chats', 'Road trip')
    expect(searchPalette([loose, chat], 'road').map(i => i.key)).toEqual(['chat'])
    expect(searchPalette([loose], 'road').map(i => i.key)).toEqual(['loose'])
  })

  it('prefers a word start anywhere to an earlier substring in the same title', () => {
    const candidates = [item('time', 'commands', 'Time'), item('remember', 'commands', 'Remember me')]
    expect(searchPalette(candidates, 'me').map(i => i.key)).toEqual(['remember', 'time'])
  })

  it('matches every token, across the title, subtitle and keywords', () => {
    expect(searchPalette(sample, 'new start').map(i => i.key)).toEqual(['new'])
    expect(searchPalette(sample, 'weekly review').map(i => i.key)).toEqual(['weekly'])
    expect(searchPalette(sample, 'theme appearance').map(i => i.key)).toEqual(['appearance'])
    expect(searchPalette(sample, 'chat nomatch')).toEqual([])
  })

  it('accepts an in-order subsequence and ignores case and accents', () => {
    expect(searchPalette(sample, 'nwcht').map(i => i.key)).toEqual(['new'])
    expect(searchPalette([item('resume', 'commands', 'Résumé')], 'resume').map(i => i.key)).toEqual(['resume'])
    expect(searchPalette([item('resume', 'commands', 'Résumé')], 'RÉSUMÉ').map(i => i.key)).toEqual(['resume'])
  })

  it('keeps the group order and best matches first inside a group', () => {
    const found = searchPalette(sample, 'chat')
    expect(found.map(i => i.key)).toEqual(['new', 'search', 'chats'])
  })
})

describe('paletteSections', () => {
  it('groups consecutive rows under their translated headings in group order', () => {
    expect(PALETTE_GROUPS).toEqual(['commands', 'go', 'chats', 'bots', 'settings', 'plugins'])
    expect(paletteGroupTitle('commands')).toBe('Commands')
    expect(paletteSections(searchPalette(sample, '')).map(s => [s.group, s.title, s.items.length])).toEqual([
      ['commands', 'Commands', 2],
      ['go', 'Go to', 2],
      ['chats', 'Chats', 1],
      ['bots', 'Agents', 1],
      ['settings', 'Settings', 1],
      ['plugins', 'Plugins', 1]
    ])
  })
})

describe('paletteMarks', () => {
  it('marks whole tokens, case-insensitively', () => {
    expect(paletteMarks('New Chat', 'chat')).toEqual([
      { text: 'New ', mark: false },
      { text: 'Chat', mark: true }
    ])
  })

  it('marks nothing for an empty query, and marks accents by the folded letters', () => {
    expect(paletteMarks('New Chat', '')).toEqual([{ text: 'New Chat', mark: false }])
    expect(paletteMarks('Résumé', 'resume')).toEqual([{ text: 'Résumé', mark: true }])
  })
})
