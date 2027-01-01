// The Plan's pages (Eric, 2026-12-13): the film written down in Markdown files a new agent reads to know what's going
// on. Start here is handed to every agent that joins, with where the film stands kept on top by Studio; each page
// keeps its earlier versions, and an edit made against an older page is refused rather than lost.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Production, type AgentReach, type SceneRenderer } from '../src/main/studio/production'
import { FACTS_CLOSE, FACTS_OPEN, PAGE_CHANGED, PLAN_DIR, Pages, pageNameProblem, withFacts, withoutFacts } from '../src/main/studio/pages'
import { StudioServer, type AgentInfo, type StudioHub } from '../src/main/studio/server'

let dirs: string[] = []
let alive: Production[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'studio-plan-'))
  dirs.push(d)
  return d
}

/** Pages with Studio's data folder already there, as a production opens it. */
const pagesIn = (folder: string, now: () => number = () => 1) => {
  mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
  return new Pages(folder, join(folder, '.conduit-studio'), now)
}

afterEach(async () => {
  for (const p of alive) p.close()
  await Promise.all(alive.map(p => p.settled()))
  alive = []
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  dirs = []
})

function production(folder = tmp()) {
  const renderer: SceneRenderer = { render: async () => ({ frames: 1 }), frames: async (_u, times) => times.map(() => Buffer.alloc(0)) }
  const reach: AgentReach = { capabilities: () => ({ live: true, why: '' }), poke: async () => ({ ok: true }) }
  let t = 1_000_000
  const p = new Production({ folder, tools: () => null, renderer, reach, watch: false, now: () => (t += 1000), person: 'Eric' })
  alive.push(p)
  return p
}

describe('Plan pages on disk', () => {
  it('writes a page as a Markdown file in the Plan folder and keeps each new text as a version, newest first', () => {
    let t = 0
    const folder = tmp()
    const pages = pagesIn(folder, () => (t += 10))
    expect(pages.write('Script', '# Script\n\nShot 1: “Wait!”', 'Nahida')).toEqual({ name: 'Script', created: true })
    expect(readFileSync(join(folder, PLAN_DIR, 'Script.md'), 'utf8')).toBe('# Script\n\nShot 1: “Wait!”')
    pages.write('script', '# Script\n\nShot 1: “Wait for me!”', 'you')
    // the same text again is no new version
    pages.write('Script', '# Script\n\nShot 1: “Wait for me!”', 'you')
    expect(pages.versions('Script').map(v => v.by)).toEqual(['you', 'Nahida'])
    expect(pages.names()).toEqual(['Script'])
  })

  it('lists Start here first, then the other starters, then the rest by name', () => {
    const folder = tmp()
    const pages = pagesIn(folder)
    for (const n of ['Song timing', 'Decisions', 'Start here', 'Ark', 'Script']) pages.write(n, `# ${n}`, 'you')
    expect(pages.names()).toEqual(['Start here', 'Script', 'Decisions', 'Ark', 'Song timing'])
  })

  it('refuses a save made against a page that changed since, and keeps an outside edit as a version', () => {
    let t = 0
    const folder = tmp()
    const pages = pagesIn(folder, () => (t += 10))
    pages.write('Decisions', 'one', 'Nahida')
    // an agent on this computer writes the file itself
    writeFileSync(join(folder, PLAN_DIR, 'Decisions.md'), 'two')
    expect(() => pages.write('Decisions', 'mine', 'you', { base: 'one' })).toThrow(PAGE_CHANGED)
    expect(pages.notice()).toEqual(['Decisions'])
    expect(pages.versions('Decisions').map(v => [v.by, v.text])).toEqual([
      ['edited in the folder', 'two'],
      ['Nahida', 'one']
    ])
    pages.write('Decisions', 'three', 'you', { base: 'two' })
    expect(pages.read('Decisions')).toBe('three')
  })

  it('keeps the part Studio writes in Start here between its markers, and never counts it as an edit', () => {
    const folder = tmp()
    const pages = pagesIn(folder)
    pages.write('Start here', '# Beyond the Afterglow\n\nA girl chases the last train.', 'Nahida', { facts: ['57 shots'] })
    const disk = readFileSync(join(folder, PLAN_DIR, 'Start here.md'), 'utf8')
    expect(disk.startsWith(FACTS_OPEN)).toBe(true)
    expect(disk).toContain('- 57 shots\n' + FACTS_CLOSE)
    expect(pages.read('Start here')).toBe('# Beyond the Afterglow\n\nA girl chases the last train.')
    expect(pages.refreshFacts(['57 shots'])).toBe(false)
    expect(pages.refreshFacts(['58 shots'])).toBe(true)
    expect(pages.notice()).toEqual([])
    expect(withoutFacts(withFacts('body', ['a', 'b']))).toBe('body')
    // an agent that wrote the markers into its text gets them replaced, not doubled
    expect(withFacts(withFacts('body', ['a']), ['b']).split(FACTS_OPEN)).toHaveLength(2)
  })

  it('adds to the end of a page with append', () => {
    const folder = tmp()
    const pages = pagesIn(folder)
    pages.append('Decisions', '- Dusk palette until the bridge.', 'Nahida')
    pages.append('Decisions', '- Hana keeps her navy uniform.', 'Nahida')
    expect(pages.read('Decisions')).toBe('- Dusk palette until the bridge.\n\n- Hana keeps her navy uniform.\n')
  })

  it('keeps the markers as written in a page other than Start here', () => {
    const folder = tmp()
    const pages = pagesIn(folder)
    const text = `# How Start here looks\n\n${FACTS_OPEN}\n- a fact\n${FACTS_CLOSE}\n\nand after.`
    pages.write('Notes on pages', text, 'Nahida')
    expect(pages.read('Notes on pages')).toBe(text)
    // an opener with no close, even in Start here, drops nothing
    pages.write('Start here', `# Film\n\n${FACTS_OPEN}\nthe rest`, 'Nahida')
    expect(pages.read('Start here')).toBe(`# Film\n\n${FACTS_OPEN}\nthe rest`)
  })

  it('refuses names that can’t be file names', () => {
    for (const bad of ['', 'a/b', 'a\\b', 'CON', 'x'.repeat(61), '.hidden', 'What?', ' Script', 'Script ']) expect(pageNameProblem(bad)).not.toBeNull()
    expect(pageNameProblem('Characters and look')).toBeNull()
  })
})

describe('the Plan in a production', () => {
  it('says where the film stands from what Studio holds', () => {
    const p = production()
    expect(p.facts()).toContain('Nothing is made yet: the plan has no scenes.')
    p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'http://h' })
    const a = Object.keys(p.view('', null).agents.reduce((m, x) => ({ ...m, [x.id]: 1 }), {}))[0]!
    p.need(a, { slot: 'Carriage still', prompt: 'an empty carriage at dusk', kind: 'image' })
    p.writePage('Nahida', 'Script', '# Script', {})
    const facts = p.facts()
    expect(facts).toContain('Waiting for Eric to make: Carriage still.')
    expect(facts).toContain('Agents on this film: Nahida.')
    expect(facts).toContain('Other pages in the Plan: Script.')
  })

  it('never counts the Plan’s pages as a code scene’s source, so writing one leaves every scene as it was', () => {
    const folder = tmp()
    writeFileSync(join(folder, 'intro.js'), 'export const t = 1')
    const p = production(folder)
    const before = (p as unknown as { hashes: (plan: object) => Record<string, string> }).hashes({ scenes: [{ id: 'intro' }], page: 'http://127.0.0.1:1/' })
    expect(Object.keys(before)).toEqual(['intro'])
    p.writePage('Nahida', 'Start here', '# Film', {})
    p.writePage('Nahida', 'Script', '# Script', {})
    expect((p as unknown as { hashes: (plan: object) => Record<string, string> }).hashes({ scenes: [{ id: 'intro' }], page: 'http://127.0.0.1:1/' })).toEqual(before)
  })

  it('reads a length that rounds up to the next minute as that minute', () => {
    const p = production()
    ;(p as unknown as { s: { cuts: { working: object } } }).s.cuts.working = { items: [{ id: 'a', hash: 'h', in: 0, out: 1788 }], fps: 30, frames: 1788 }
    expect(p.facts()[0]).toContain('1:00 long at 30 fps')
  })

  it('numbers the cuts a film from before the count kept, in the order they were kept, and tells agents which one plays', () => {
    const folder = tmp()
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    const cut = (key: string) => ({ key, items: [{ id: 'a', hash: 'h', in: 0, out: 30 }], missing: [], at: 1, frames: 30, fps: 30 })
    const pass = (key: string, id: string) => ({ ...cut(key), id, name: id })
    writeFileSync(
      join(folder, '.conduit-studio', 'state.json'),
      JSON.stringify({ passes: [pass('k1', 'P-1'), pass('k2', 'P-2'), pass('k1', 'P-3')], cuts: { working: cut('k3'), approved: cut('k2') }, seq: { note: 4, change: 0, batch: 0, pass: 3 }, notes: [{ id: 'N-1', text: 'Warmer', to: null, created: 1, status: 'sent', cutKey: 'k2' }] })
    )
    const p = production(folder)
    const v = p.view('', null)
    expect(v.passes.map(p => p.version)).toEqual([1, 2, 1])
    expect(v.cuts.working?.version).toBe(3)
    expect(v.cuts.approved?.version).toBe(2)
    expect(v.facts[0]).toMatch(/^The Working Cut is version 3: it has 1 shot, /)
    // what was said on one of them before says which one
    expect(v.notes[0]?.cutVersion).toBe(2)
    // one that comes back has its own number, also when nothing kept it and Studio started again since
    type Numbered = { versionOf: (kind: 'working' | 'approved', key: string) => number | undefined; s: { cutNumbers?: Record<string, number> } }
    const numbered = p as unknown as Numbered
    expect(numbered.versionOf('working', 'k4')).toBe(4)
    const saved = JSON.parse(readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8')) as object
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ ...saved, seq: { note: 4, change: 0, batch: 0, pass: 3, cut: 4 }, cutNumbers: numbered.s.cutNumbers }))
    const again = production(folder) as unknown as Numbered
    expect(again.versionOf('working', 'k4')).toBe(4)
    expect(again.versionOf('approved', 'k5')).toBeUndefined()
    expect(again.versionOf('working', 'k5')).toBe(5)
  })

  it('sends a batch that names nobody (a phone’s Send all) to an agent it can wake, and a named one only there', async () => {
    const p = production()
    p.join({ kind: 'mcp', name: 'First' })
    const second = p.join({ kind: 'mcp', name: 'Second' })
    const poked: string[] = []
    ;(p as unknown as { deps: { reach: AgentReach } }).deps.reach = {
      capabilities: a => (a.name === 'First' ? { live: false, why: 'its session ended', gone: true } : { live: true, why: '' }),
      poke: async a => (poked.push(a.name), { ok: true })
    }
    await p.addChange({ where: 'film', kind: 'change', text: 'Warmer' })
    await p.submit(null, null)
    expect(p.openNotes(second.id).notes).toHaveLength(1)
    expect(poked).toEqual(['Second'])
    const first = p.agentList().find(a => a.name === 'First')!
    await p.addChange({ where: 'film', kind: 'change', text: 'Slower' })
    await p.submit(null, first.id)
    expect(p.view('', null).notes.find(n => n.text === 'Slower')?.to).toBe(first.id)
    expect(poked).toEqual(['Second'])
  })

  it('passes a batch that names nobody on when the first agent can’t be woken, and never a named one', async () => {
    const p = production()
    p.join({ kind: 'mcp', name: 'One' })
    p.join({ kind: 'mcp', name: 'Two' })
    const poked: string[] = []
    ;(p as unknown as { deps: { reach: AgentReach } }).deps.reach = {
      capabilities: () => ({ live: true, why: '' }),
      // the first tried has a chat that was deleted
      poke: async a => (poked.push(a.name), poked.length === 1 ? { ok: false, why: 'its chat is gone' } : { ok: true })
    }
    await p.addChange({ where: 'film', kind: 'change', text: 'Warmer' })
    await p.submit(null, null)
    expect(new Set(poked)).toEqual(new Set(['One', 'Two']))
    const sent = p.view('', null).notes.find(n => n.text === 'Warmer')!
    expect(p.agentList().find(a => a.id === sent.to)?.name).toBe(poked[1])
    expect(sent.delivery).toBe('sent to the session')
    const one = p.agentList().find(a => a.name === 'One')!
    poked.length = 0
    await p.addChange({ where: 'film', kind: 'change', text: 'Slower' })
    await p.submit(null, one.id)
    expect(poked).toEqual(['One'])
    expect(p.view('', null).notes.find(n => n.text === 'Slower')?.to).toBe(one.id)
  })

  it('hands over Start here on join, or asks for one when there is none', () => {
    const p = production()
    expect(p.handover()).toMatchObject({ no_start_here: expect.stringContaining('studio_page'), plan_pages: [] })
    expect(p.handover(true).no_start_here).toContain('write one with page')
    p.writePage('Nahida', 'Start here', '# Anime\n\nRules: cuts land on the beat.')
    p.writePage('Nahida', 'Decisions', '- Prop sheet is canon.')
    const h = p.handover()
    expect(h.start_here).toBe('# Anime\n\nRules: cuts land on the beat.')
    expect(h.plan_pages).toEqual(['Decisions'])
    expect(h.where_it_stands.length).toBeGreaterThan(0)
  })

  it('brings an earlier version back as a new one, and names the person, not “you”, to agents', () => {
    const p = production()
    p.writePage('Nahida', 'Script', 'first')
    p.writePage('you', 'Script', 'second')
    const first = p.view('', null).pages[0]!.versions[1]!
    expect(p.pageVersion('Script', first.at)).toBe('first')
    p.restorePage('Script', first.at)
    expect(p.pages.read('Script')).toBe('first')
    const read = p.pageFor('Script') as { versions: { by: string }[] }
    expect(read.versions.map(v => v.by)).toEqual(['Eric', 'Eric', 'Nahida'])
    expect(p.view('', null).pages[0]!.by).toBe('you')
  })
})

describe('studio_page', () => {
  it('writes and reads pages, and studio_join hands Start here to the next agent', async () => {
    const folder = tmp()
    const p = production(folder)
    const hub = { byId: () => p, forAgent: () => p, start: () => p, byTitle: () => p, startRemote: () => p } as unknown as StudioHub
    const server = new StudioServer(hub)
    await server.start()
    try {
      const info = (name: string): AgentInfo => ({ kind: 'mcp', name, pid: 1, cwd: folder })
      const call = async (tool: string, args: Record<string, unknown>, who: AgentInfo) => {
        const r = (await server.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }, who)) as { result: { isError?: boolean; content: { text?: string }[] } }
        return { error: r.result.isError, text: r.result.content[0]!.text!, json: r.result.isError ? null : JSON.parse(r.result.content[0]!.text!) }
      }
      const nahida = info('Nahida')
      const first = await call('studio_join', {}, nahida)
      expect(first.json.no_start_here).toContain('studio_page')
      expect((await call('studio_page', { page: 'Start here', text: '# Anime\n\nNext: shots 13 to 18.' }, nahida)).json).toMatchObject({ ok: true, page: 'Start here', created: true })
      expect(existsSync(join(folder, PLAN_DIR, 'Start here.md'))).toBe(true)
      expect((await call('studio_page', { text: 'no page' }, nahida)).error).toBe(true)
      // text that isn't text is refused rather than read as a plain read
      expect((await call('studio_page', { page: 'Script', text: 42 }, nahida)).error).toBe(true)
      expect((await call('studio_page', { page: 'Nope' }, nahida)).text).toContain('no page called')
      const next = await call('studio_join', {}, info('Claude'))
      expect(next.json.start_here).toBe('# Anime\n\nNext: shots 13 to 18.')
      expect(next.json.where_it_stands).toEqual(expect.arrayContaining(['Agents on this film: Nahida, Claude.']))
      const list = await call('studio_page', {}, nahida)
      expect(list.json.pages.map((x: { name: string }) => x.name)).toEqual(['Start here'])
    } finally {
      server.stop()
    }
  })
})
