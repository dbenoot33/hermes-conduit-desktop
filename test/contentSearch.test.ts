import { describe, expect, it } from 'vitest'
import { contentRows, contentSearchPath, hitsFrom, parseSnippet, searchableQuery } from '../src/renderer/src/state/contentSearch'
import type { ChatRow } from '../src/renderer/src/state/chats'

const row = (id: string, profile?: string): ChatRow => ({ id, title: `Chat ${id}`, pinned: false, profile })

describe('In messages', () => {
  it('preserves a pasted Hermes ID and admits only the exact conversation, even beyond the listed page', () => {
    const id = '20261203_101500_ab12cd'
    expect(searchableQuery(`  ${id} `)).toBe(id)
    expect(searchableQuery('20261203_101500')).toBe('20261203 101500')
    const results = [{ session_id: 'irrelevant', title: id }, { session_id: 'tip', lineage_root: id }]
    expect(hitsFrom({ results }, id, 'default')?.map(hit => hit.sessionId)).toEqual(['tip'])
    expect(hitsFrom({ results }, '20261203_101500_ef34ab', 'default')).toEqual([])
  })

  it('asks only once there are words to search', () => {
    expect(searchableQuery(' a ')).toBeNull()
    expect(searchableQuery('"gpu": setup*')).toBe('gpu setup')
    expect(contentSearchPath('gpu setup', 'furina')).toBe('/api/sessions/search?q=gpu%20setup&limit=60&exclude_sources=kanban,oneshot,tool&profile=furina')
    expect(contentSearchPath('x y', 'default')).not.toContain('profile=')
  })

  it('reads Hermes’ marks, and marks the words itself when there are none', () => {
    expect(parseSnippet('...the >>>GPU<<< setup\nworks...', 'gpu')).toEqual([
      { text: '…the ', match: false },
      { text: 'GPU', match: true },
      { text: ' setup works…', match: false }
    ])
    // A `>>>` Hermes didn't close is the message's own text.
    expect(parseSnippet('>>> print(1) then >>>x<<<', 'x')).toEqual([
      { text: '>>> print(1) then ', match: false },
      { text: 'x', match: true }
    ])
    expect(parseSnippet('Recycling bins', 'recycling')).toEqual([
      { text: 'Recycling', match: true },
      { text: ' bins', match: false }
    ])
  })

  it('keeps each chat once, drops old Kanban workers, and leaves out what the list shows', () => {
    const hits = hitsFrom(
      {
        results: [
          { session_id: 'a', snippet: '>>>gpu<<<', title: 'GPU', last_active: 10 },
          { session_id: 'a', snippet: 'again' },
          { session_id: 'w', snippet: 'x', source: 'local', preview: 'work kanban task t_9f2c' },
          { session_id: 'b', lineage_root: 'root', snippet: 'gpu', archived: false },
          { session_id: 'c', snippet: 'gpu', archived: true },
          { session_id: 'd', snippet: 'gpu' }
        ]
      },
      'gpu',
      'default'
    )!
    expect(hits.map(h => h.sessionId)).toEqual(['a', 'b', 'c', 'd'])
    expect(hitsFrom({ nope: 1 }, 'gpu', 'default')).toBeNull()
    const rows = contentRows(hits, [row('a')], [row('a'), row('root'), row('d', 'furina')])
    // a is listed already, c archived; b opens its listed lineage root; d is another profile's chat, so not known here.
    expect(rows.map(r => [r.row.id, r.row.title])).toEqual([
      ['root', 'Chat root'],
      ['d', '']
    ])
    expect(contentRows(hits, [], [row('a')], [row('a')]).map(r => r.row.id)).toEqual(['a'])
  })
})

describe("In messages on another combined dashboard", () => {
  it("matches a far hit against its own host's rows only, and opens one it doesn't list as that host's row", () => {
    const far = (id: string, host: string) => ({ ...row(id), host })
    const hits = [
      ...hitsFrom({ results: [{ session_id: 'a', snippet: 'gpu' }, { session_id: 'n', snippet: 'gpu', title: 'New' }] }, 'gpu', 'default', 'https://mac.example')!,
      ...hitsFrom({ results: [{ session_id: 'z', snippet: 'gpu' }] }, 'gpu', 'default')!
    ]
    expect(hits.map(h => h.host ?? '')).toEqual(['https://mac.example', 'https://mac.example', ''])
    // This dashboard's own `a` listed doesn't hide Mac's `a`; Mac's own listed `a` does.
    const rows = contentRows(hits, [row('a'), row('z')], [row('a'), far('a', 'https://mac.example')])
    expect(rows.map(r => [r.row.id, (r.row as { host?: string }).host ?? '', r.known])).toEqual([
      ['a', 'https://mac.example', true],
      ['n', 'https://mac.example', false]
    ])
    expect(contentRows(hits, [far('a', 'https://mac.example')], [], [row('x')]).map(r => r.row.id)).toEqual(['n'])
  })
})

describe('In messages, one Hermes saved at two addresses', () => {
  it("lists a chat both searches found once, as this host's", () => {
    const hits = [
      ...hitsFrom({ results: [{ session_id: 'a', snippet: 'gpu' }] }, 'gpu', 'default')!,
      ...hitsFrom({ results: [{ session_id: 'a', snippet: 'gpu' }, { session_id: 'b', snippet: 'gpu' }] }, 'gpu', 'default', 'https://twin.example')!
    ]
    expect(contentRows(hits, [], []).map(r => [r.row.id, (r.row as { host?: string }).host ?? ''])).toEqual([
      ['a', ''],
      ['b', 'https://twin.example']
    ])
  })
})

describe('In messages, one Hermes saved at two far addresses', () => {
  it('lists a chat both far searches found once, as the first host’s', () => {
    const hits = [
      ...hitsFrom({ results: [{ session_id: 'a', snippet: 'gpu' }] }, 'gpu', 'default', 'https://mac.example')!,
      ...hitsFrom({ results: [{ session_id: 'a', snippet: 'gpu' }] }, 'gpu', 'default', 'https://pc.example')!
    ]
    expect(contentRows(hits, [], []).map(r => (r.row as { host?: string }).host)).toEqual(['https://mac.example'])
  })
})
