// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import {
  PageData,
  PageStorage,
  matchingRows,
  ownStores,
  pageDirective,
  pageDirectives,
  pageRows,
  pagesPath,
  parseHtml,
  parseMeta,
  parsePages,
  type PageHttp,
  type PageSummary
} from '../src/renderer/src/state/livePages'
import { splitReply } from '../src/renderer/src/state/media'
import { firstTab } from '../src/renderer/src/state/launchTab'

let serve: ((request: { url: string }) => Response) | null = null
vi.mock('electron', () => ({ protocol: { handle: (_scheme: string, handler: typeof serve) => (serve = handler) } }))
const { pageUrl, servePages } = await import('../src/main/pages')
const { keptWritable } = await import('../src/main/keptHosts')

const page = (id: string, updatedAt: number, more: Partial<PageSummary> = {}): PageSummary => ({ id, title: id, description: '', updatedAt, current: 1, versionCount: 1, card: false, ...more })

describe('Live Pages as the plugin lists them', () => {
  it('reads the list newest first and passes over rows without a well-formed id', () => {
    const pages = parsePages({
      ok: true,
      pages: [
        { id: 'habits', title: ' Habits ', updated_at: 10, current: 2, version_count: 2 },
        { id: 'No', title: 'bad id' },
        { id: 'budget', description: 'Monthly', created_at: 30 }
      ]
    })
    expect(pages).toEqual([
      { id: 'budget', title: 'budget', description: 'Monthly', updatedAt: 30, current: 1, versionCount: 1, card: false },
      { id: 'habits', title: 'Habits', description: '', updatedAt: 10, current: 2, versionCount: 2, card: false }
    ])
    expect(parsePages({ ok: false, error: 'x' })).toBeNull()
    expect(parsePages('<html>')).toBeNull()
  })

  it('reads a page’s versions newest first', () => {
    const meta = parseMeta({ ok: true, page: { id: 'habits', title: 'Habits', current: 3, versions: [{ n: 1, created_at: 5 }, { n: 3, created_at: 9, note: 'streaks' }, { n: 'x' }] } })
    expect(meta?.current).toBe(3)
    expect(meta?.versions).toEqual([
      { number: 3, createdAt: 9, note: 'streaks' },
      { number: 1, createdAt: 5, note: null }
    ])
  })

  it('names each route under the profile it reads', () => {
    expect(pagesPath()).toBe('/api/plugins/conduit_push/pages')
    expect(pagesPath('default', 'habits')).toBe('/api/plugins/conduit_push/pages/habits')
    expect(pagesPath('furina', 'habits', 'html', undefined, 2)).toBe('/api/plugins/conduit_push/pages/habits/html?v=2&profile=furina')
    expect(pagesPath('furina', 'habits', 'data', 'a.b')).toBe('/api/plugins/conduit_push/pages/habits/data/a.b?profile=furina')
  })

  it('takes a version’s HTML as text or wrapped', () => {
    expect(parseHtml('<p>hi</p>')).toBe('<p>hi</p>')
    expect(parseHtml({ html: '<p>hi</p>' })).toBe('<p>hi</p>')
    expect(parseHtml({ ok: false })).toBeNull()
    expect(parseHtml('  ')).toBeNull()
  })
})

describe('::page in a reply', () => {
  it('reads the id and the version it names', () => {
    expect(pageDirective('id="habits"')).toEqual({ id: 'habits', version: null })
    expect(pageDirective("id='habits' v=\"3\"")).toEqual({ id: 'habits', version: 3 })
    expect(pageDirective('id=habits v=2')).toEqual({ id: 'habits', version: 2 })
    expect(pageDirective('id="Habits"')).toBeNull()
    expect(pageDirective('id="habits" v="0"')).toBeNull()
    expect(pageDirective('v="2"')).toBeNull()
    // A bare version that is no whole number rejects the directive, as its quoted form does: read as left out, it drew the current page for a reply that named another.
    expect(pageDirective('id="habits" v="1.5"')).toBeNull()
    expect(pageDirective('id=habits v=1.5')).toBeNull()
    expect(pageDirective('id=habits v=latest')).toBeNull()
    expect(pageDirective('id=Bad_ID')).toBeNull()
  })

  it('is found at a word’s start and never inside a code span', () => {
    expect(pageDirectives('See ::page{id="habits"} now').map(found => found.page.id)).toEqual(['habits'])
    expect(pageDirectives('std::page{id="habits"}')).toEqual([])
    expect(pageDirectives('Write `::page{id="habits"}` to show one.')).toEqual([])
  })

  it('becomes a Live Page card where the reply writes it, the words around it kept', () => {
    expect(splitReply('Updated it.\n::page{id="habits" v="2"}\nAnything else?')).toEqual([
      { kind: 'markdown', text: 'Updated it.' },
      { kind: 'livePage', id: 'habits', version: 2 },
      { kind: 'markdown', text: 'Anything else?' }
    ])
    expect(splitReply('Here: ::page{id="habits"} done')).toEqual([
      { kind: 'markdown', text: 'Here:' },
      { kind: 'livePage', id: 'habits', version: null },
      { kind: 'markdown', text: 'done' }
    ])
    expect(splitReply('> ::page{id="habits"}')).toEqual([{ kind: 'markdown', text: '> ::page{id="habits"}' }])
    expect(splitReply('```\n::page{id="habits"}\n```')).toEqual([{ kind: 'markdown', text: '```\n::page{id="habits"}\n```' }])
    expect(splitReply('::page{id="NOPE"}')).toEqual([{ kind: 'markdown', text: '::page{id="NOPE"}' }])
    // A table's row keeps its cells: the directive stays text there, as a board's line does.
    const table = '| Page | Card |\n| --- | --- |\n| Habits | ::page{id="habits"} |'
    expect(splitReply(table)).toEqual([{ kind: 'markdown', text: table }])
  })
})

describe('the Live Pages list across stores', () => {
  it('reads the profile in use, then each other bot’s', () => {
    const bots = [{ name: 'default', title: 'Hermes' }, { name: 'furina', title: 'Furina' }, { name: 'yelan' }]
    expect(ownStores('furina', ['default', 'furina', 'yelan'], bots)).toEqual([
      { host: null, profile: 'furina' },
      { host: null, profile: 'default', label: 'Hermes' },
      { host: null, profile: 'yelan', label: 'yelan' }
    ])
  })

  it('on All reads the default profile and every profile All shows, then the bots left out', () => {
    const bots = [{ name: 'furina', title: 'Furina' }, { name: 'yelan', title: 'Yelan' }]
    expect(ownStores(null, ['Furina'], bots)).toEqual([
      { host: null, profile: 'default' },
      { host: null, profile: 'Furina', label: 'Furina' },
      { host: null, profile: 'yelan', label: 'Yelan' }
    ])
  })

  it('lists every store’s pages as one, the page changed last first, and searches titles, descriptions and owners', () => {
    const here = { host: null, profile: 'default' }
    const far = { host: 'https://far.example', profile: 'default', label: 'Far' }
    const rows = pageRows([
      { store: here, pages: [page('habits', 10, { title: 'Habits' }), page('budget', 30, { description: 'Monthly money' })] },
      { store: far, pages: [page('habits', 20)] }
    ])
    expect(rows.map(row => `${row.store.host ?? 'here'}:${row.page.id}`)).toEqual(['here:budget', 'https://far.example:habits', 'here:habits'])
    expect(matchingRows(rows, 'money').map(row => row.page.id)).toEqual(['budget'])
    expect(matchingRows(rows, 'far').map(row => row.store.host)).toEqual(['https://far.example'])
    expect(matchingRows(rows, ' ')).toHaveLength(3)
  })
})

describe('a Live Page’s storage', () => {
  const host = (data: Record<string, unknown> = {}) => {
    const calls: string[] = []
    const http: PageHttp = async (method, path, body) => {
      calls.push(`${method} ${path}${body === undefined ? '' : ` ${JSON.stringify(body)}`}`)
      if (method === 'GET') return { ok: true, data }
      return { ok: true }
    }
    return { calls, http }
  }

  it('reads the data once and answers values as JSON text', async () => {
    const { calls, http } = host({ count: 3, name: 'a' })
    const storage = new PageStorage('habits', 'furina', http)
    expect(await Promise.all([storage.answer({ op: 'get', key: 'count' }), storage.answer({ op: 'keys' })])).toEqual([
      { ok: true, value: '3' },
      { ok: true, value: '["count","name"]' }
    ])
    expect(await storage.answer({ op: 'get', key: 'none' })).toEqual({ ok: true, value: null })
    expect(calls).toEqual(['GET /api/plugins/conduit_push/pages/habits/data?profile=furina'])
  })

  it('changes the host first, then what it answers with', async () => {
    const { calls, http } = host()
    const storage = new PageStorage('habits', undefined, http)
    expect(await storage.answer({ op: 'set', key: 'count', value: '{"n":1}' })).toEqual({ ok: true, value: null })
    expect(await storage.answer({ op: 'get', key: 'count' })).toEqual({ ok: true, value: '{"n":1}' })
    expect(await storage.answer({ op: 'remove', key: 'count' })).toEqual({ ok: true, value: null })
    expect(await storage.answer({ op: 'get', key: 'count' })).toEqual({ ok: true, value: null })
    expect(calls.slice(1)).toEqual([
      'PUT /api/plugins/conduit_push/pages/habits/data/count {"value":{"n":1}}',
      'DELETE /api/plugins/conduit_push/pages/habits/data/count'
    ])
  })

  it('keeps a value the host refused out of what it answers', async () => {
    const http: PageHttp = async method => {
      if (method === 'GET') return { ok: true, data: {} }
      throw Object.assign(new Error('too large'), { code: 413 })
    }
    const storage = new PageStorage('habits', undefined, http)
    expect(await storage.answer({ op: 'set', key: 'count', value: '1' })).toEqual({ ok: false, error: 'too_large' })
    expect(await storage.answer({ op: 'get', key: 'count' })).toEqual({ ok: true, value: null })
  })

  it('refuses bad keys, bad calls and, on an older version, any change', async () => {
    const { calls, http } = host({ count: 1 })
    const old = new PageStorage('habits', undefined, http, true)
    expect(await old.answer({ op: 'get', key: 'count' })).toEqual({ ok: true, value: '1' })
    expect(await old.answer({ op: 'set', key: 'count', value: '2' })).toEqual({ ok: false, error: 'read_only' })
    expect(await old.answer({ op: 'remove', key: 'count' })).toEqual({ ok: false, error: 'read_only' })
    expect(await old.answer({ op: 'get', key: 'a/b' })).toEqual({ ok: false, error: 'bad_key' })
    // `data/..` would be the page's own route: nothing is sent for it.
    expect(await old.answer({ op: 'get', key: '..' })).toEqual({ ok: false, error: 'bad_key' })
    expect(await old.answer({ op: 'remove', key: '..' })).toEqual({ ok: false, error: 'bad_key' })
    expect(await old.answer({ op: 'drop' })).toEqual({ ok: false, error: 'bad_request' })
    expect(await old.answer(null)).toEqual({ ok: false, error: 'bad_request' })
    const live = new PageStorage('habits', undefined, http)
    expect(await live.answer({ op: 'set', key: 'count', value: 'not json' })).toEqual({ ok: false, error: 'bad_request' })
    expect(await live.answer({ op: 'set', key: 'big', value: JSON.stringify('x'.repeat(256 * 1024)) })).toEqual({ ok: false, error: 'too_large' })
    expect(calls.filter(call => !call.startsWith('GET'))).toEqual([])
  })

  it('shares a page’s data between its views, a read waiting for a change still on its way', async () => {
    let saved: (() => void) | undefined
    const kept: Record<string, unknown> = { count: 1 }
    const http: PageHttp = async (method, _path, body) => {
      if (method === 'GET') return { ok: true, data: { ...kept } }
      await new Promise<void>(resolve => (saved = resolve))
      kept.count = (body as { value: unknown }).value
      return { ok: true }
    }
    const data = new PageData('habits', undefined, http)
    const full = new PageStorage(data)
    const card = new PageStorage(data, true)
    expect(await card.answer({ op: 'get', key: 'count' })).toEqual({ ok: true, value: '1' })
    const writing = full.answer({ op: 'set', key: 'count', value: '2' })
    // The card's frame loads again while the save is still on its way.
    const read = card.answer({ op: 'get', key: 'count' })
    await new Promise(resolve => setTimeout(resolve, 0))
    saved!()
    expect(await writing).toEqual({ ok: true, value: null })
    expect(await read).toEqual({ ok: true, value: '2' })
    expect(await card.answer({ op: 'set', key: 'count', value: '3' })).toEqual({ ok: false, error: 'read_only' })
  })

  it('waits for a save from the previous frame before reloading the data', async () => {
    let finish!: () => void
    let count = 1
    const saving = new Promise<void>(resolve => { finish = resolve })
    const data = new PageData('habits', undefined, async method => {
      if (method === 'GET') return { data: { count } }
      await saving
      count = 2
      return { ok: true }
    })
    expect(await data.read()).toEqual({ count: 1 })
    const write = data.change('count', { value: 2 })
    await new Promise(resolve => setTimeout(resolve, 0))
    data.invalidate()
    const next = data.read()
    await new Promise(resolve => setTimeout(resolve, 0))
    finish()
    await write
    expect(await next).toEqual({ count: 2 })
  })

  it('does not let a late failure clear the next frame’s data', async () => {
    let fail!: (reason: Error) => void
    const first = new Promise<unknown>((_, reject) => { fail = reject })
    let gets = 0
    const data = new PageData('habits', undefined, async () => ++gets === 1 ? first : { data: { count: gets } })
    const old = data.read()
    await new Promise(resolve => setTimeout(resolve, 0))
    data.invalidate()
    expect(await data.read()).toEqual({ count: 2 })
    fail(new Error('offline'))
    await expect(old).rejects.toThrow('offline')
    expect(await data.read()).toEqual({ count: 2 })
  })

  it('keeps a __proto__ key as an ordinary value on the host and in what it answers', async () => {
    const { calls, http } = host()
    const storage = new PageStorage('habits', undefined, http)
    expect(await storage.answer({ op: 'set', key: '__proto__', value: '{"a":1}' })).toEqual({ ok: true, value: null })
    expect(await storage.answer({ op: 'get', key: '__proto__' })).toEqual({ ok: true, value: '{"a":1}' })
    expect(await storage.answer({ op: 'keys' })).toEqual({ ok: true, value: '["__proto__"]' })
    expect(({} as { a?: unknown }).a).toBeUndefined()
    expect(calls).toContain('PUT /api/plugins/conduit_push/pages/habits/data/__proto__ {"value":{"a":1}}')
  })

  it('lands a write queued after invalidate in the new data, while the first save is still on its way', async () => {
    let release!: () => void
    let gets = 0
    const kept: Record<string, unknown> = {}
    const http: PageHttp = async (method, path, body) => {
      if (method === 'GET') {
        gets++
        return { ok: true, data: { ...kept } }
      }
      const key = path.split('/').pop()!
      if (key === 'a') await new Promise<void>(resolve => { release = resolve })
      kept[key] = (body as { value: unknown }).value
      return { ok: true }
    }
    const data = new PageData('habits', undefined, http)
    const before = await data.read()
    const first = data.change('a', { value: 1 })
    await new Promise(resolve => setTimeout(resolve, 0))
    data.invalidate()
    const second = data.change('b', { value: 2 })
    release()
    await Promise.all([first, second])
    const after = await data.read()
    expect(after).not.toBe(before)
    expect(before).not.toHaveProperty('b')
    expect(after).toEqual({ a: 1, b: 2 })
    expect(gets).toBe(2)
  })

  it('does not let a late successful read replace the next frame’s data', async () => {
    let finish!: (value: unknown) => void
    let gets = 0
    const data = new PageData('habits', undefined, async () => {
      if (++gets === 1) return new Promise<unknown>(resolve => { finish = resolve })
      return { data: { count: gets } }
    })
    const old = data.read()
    await new Promise(resolve => setTimeout(resolve, 0))
    data.invalidate()
    expect(await data.read()).toEqual({ count: 2 })
    finish({ data: { count: 1 } })
    expect(await old).toEqual({ count: 1 })
    expect(await data.read()).toEqual({ count: 2 })
    expect(gets).toBe(2)
  })

  it('tells a page the host no longer has that it is gone', async () => {
    const http: PageHttp = async () => {
      throw Object.assign(new Error('missing'), { code: 404 })
    }
    expect(await new PageStorage('habits', undefined, http).answer({ op: 'keys' })).toEqual({ ok: false, error: 'gone' })
  })
})

describe('window.hermes.storage in a Live Page’s frame', () => {
  it('is given only to a page opened by its id', async () => {
    servePages()
    expect(await serve!({ url: pageUrl('<p>page</p>')! }).text()).not.toContain('conduitPageStorage')
    expect(await serve!({ url: pageUrl('<p>page</p>', true)! }).text()).toContain('conduitPageStorage')
  })

  it('asks the view that shows the frame and hands back what it saved', async () => {
    const asked: { id: number; op: string; key?: string; value?: string }[] = []
    Object.defineProperty(window, 'parent', { value: { postMessage: (message: { conduitPageStorage: (typeof asked)[number] }) => asked.push(message.conduitPageStorage) }, configurable: true })
    servePages()
    const html = await serve!({ url: pageUrl('<p>page</p>', true)! }).text()
    for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      if (code!.includes('conduitPageStorage')) (0, eval)(code!)
    }
    const hermes = (window as unknown as { hermes: { send(text: string): Promise<unknown>; storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; keys(): Promise<string[]> } } }).hermes
    const reply = (id: number, answer: object) => window.dispatchEvent(new MessageEvent('message', { source: window.parent as never, data: { conduitPageStorageReply: { id, ...answer } } }))
    const saved = hermes.storage.set('count', { n: 1 })
    expect(asked[0]).toEqual({ id: 1, op: 'set', key: 'count', value: '{"n":1}' })
    reply(1, { ok: true, value: null })
    await expect(saved).resolves.toBeUndefined()
    const read = hermes.storage.get('count')
    reply(2, { ok: true, value: '{"n":1}' })
    await expect(read).resolves.toEqual({ n: 1 })
    const refused = hermes.storage.set('count', 2)
    reply(3, { ok: false, error: 'read_only' })
    await expect(refused).rejects.toThrow('read_only')
    await expect(hermes.storage.set('fn', undefined)).rejects.toThrow()
    await expect(hermes.send('hi')).resolves.toEqual({ ok: false, error: 'undelivered' })
  })
})

describe('Live Pages on another combined dashboard', () => {
  it('lets a page’s data and its deletion through the kept connection', () => {
    expect(keptWritable('/api/plugins/conduit_push/pages/habits/data/count')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pages/habits?profile=furina')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/pages/../self/restart')).toBe(false)
  })
})

describe('the phone’s Live Pages tab', () => {
  it('is a page a launch opens on once the layout turns it on', () => {
    expect(firstTab(['pages', 'bots'])).toBe('pages')
    expect(firstTab(['-pages', 'bots'])).toBe('bots')
  })
})
