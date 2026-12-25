import { describe, expect, it } from 'vitest'
import { contentRows, type ContentHit } from '../src/renderer/src/state/contentSearch'
import { parseWork, sameBotWork } from '../src/renderer/src/state/work'
import { SIDE_RECENT_MS, matchPlace, shortName, sideNames, sideWork, workChats, workNamed, workOfHit, workOnScreen, type WorkBot } from '../src/renderer/src/state/workSide'

const NOW = 1_800_000_000_000
/** A row as the plugin lists it, last changed `hours` ago. */
const row = (ref: string, status: string, hours = 0, more: Record<string, unknown> = {}) => ({
  ref,
  kind: 'workstream',
  status,
  title: `Task ${ref}`,
  session_id: `s-${ref}`,
  updated_at: NOW / 1000 - hours * 3600,
  ...more
})
const chats = (rows: unknown[]) => workChats(parseWork({ work: rows }).items)
const refs = (rows: unknown[], options: Parameters<typeof sideWork>[1] = {}) => sideWork(chats(rows), { now: NOW, ...options }).rows.map(chat => chat.ref)

describe("a bot's workstreams under it in the Bots list", () => {
  const finished = [1, 2, 3, 4, 5, 6].map(n => row(`W${n}`, n % 2 ? 'done' : 'ready', 100 - n))

  it('lists what waits on the user, then what runs, newest started first', () => {
    const busy = [row('W9', 'running', 9), row('W12', 'running'), row('W10', 'needs_you', 5), row('W11', 'waiting', 3)]
    expect(refs(busy)).toEqual(['W10', 'W12', 'W11', 'W9'])
    // A job at its next step was changed last, and no row moves.
    expect(refs([row('W9', 'running', 0), ...busy.slice(1)])).toEqual(['W10', 'W12', 'W11', 'W9'])
  })

  it('leaves a bot with nothing going a single row, unless its chat is open', () => {
    expect(sideWork(chats(finished), { now: NOW })).toEqual({ rows: [], finished: 0, more: 0 })
    // Open, its last finished are there between jobs, and the rest a click away.
    const open = sideWork(chats(finished), { open: true, now: NOW })
    expect(open.rows.map(chat => chat.ref)).toEqual(['W6', 'W5', 'W4'])
    expect(open.finished).toBe(3)
    expect(refs([...finished, row('W9', 'running')], { open: true })).toEqual(['W9', 'W6', 'W5'])
    expect(refs([...finished, row('W0', 'done', 300, { pinned: true })], { open: true })).toEqual(['W0', 'W6', 'W5'])
  })

  it('keeps a result nobody has opened under any bot for a day', () => {
    const day = SIDE_RECENT_MS / 3_600_000
    expect(refs([row('W1', 'ready', 1), row('W2', 'failed', 2), row('W3', 'done', 1), row('W4', 'ready', day + 1)])).toEqual(['W1', 'W2'])
    // Twenty-six old ones, as one of Eric's bots kept, are no wall of rows.
    expect(refs(Array.from({ length: 26 }, (_, i) => row(`W${i + 1}`, 'ready', 48 + i)))).toEqual([])
  })

  it("caps a busy bot that isn't open, and lists all of the open one's", () => {
    const busy = Array.from({ length: 8 }, (_, i) => row(`W${i + 1}`, 'running'))
    expect(sideWork(chats(busy), { now: NOW })).toMatchObject({ more: 3, finished: 0 })
    expect(refs(busy)).toEqual(['W8', 'W7', 'W6', 'W5', 'W4'])
    expect(refs(busy, { open: true })).toHaveLength(8)
  })

  it('always lists the workstream on screen, a resolved one too', () => {
    const [resolved] = workChats(parseWork({ work: [row('W20', 'done')] }).items)
    expect(refs(finished, { open: true, onScreen: resolved })).toEqual(['W6', 'W5', 'W4', 'W20'])
    expect(refs(finished, { open: true, onScreen: chats(finished)[4] })).toEqual(['W6', 'W5', 'W4'])
  })

  it("leaves out asks, a call's jobs, resolved ones and any with no chat yet", () => {
    expect(
      chats([
        row('A1', 'waiting', 0, { kind: 'ask_out' }),
        row('W2', 'running', 0, { from_call: 'phone' }),
        row('W3', 'done', 0, { closed: true }),
        row('W4', 'starting', 0, { session_id: '' })
      ])
    ).toEqual([])
  })

  it('says the step it is on, else where it stands, and nothing once done', () => {
    const steps = { checklist: [{ step: 'Read', state: 'done' }, { step: 'Fix', state: 'doing' }, { step: 'Test' }, { step: 'Ship' }] }
    expect(chats([row('W1', 'running', 0, steps), row('W2', 'needs_you', 0, steps), row('W3', 'ready'), row('W4', 'done')]).map(chat => chat.note)).toEqual([
      'Step 2 of 4',
      'Needs you',
      'Ready',
      ''
    ])
  })

  it('is a change to the list only when a row would draw differently', () => {
    const read = (rows: unknown[]) => new Map([['herta', { working: 1, needsYou: 0, chats: chats(rows) }]])
    expect(sameBotWork(read([row('W1', 'running', 5)]), read([row('W1', 'running', 0)]))).toBe(true)
    expect(sameBotWork(read([row('W1', 'running')]), read([row('W1', 'ready')]))).toBe(false)
    expect(sameBotWork(read([row('W1', 'running')]), read([row('W1', 'running'), row('W2', 'running')]))).toBe(false)
    // One that was resolved before it was ever listed here: its chat is the only sign of it.
    const known = (...sessions: string[]) => new Map([['herta', { working: 0, needsYou: 0, sessions }]])
    expect(sameBotWork(known('s-W1'), known('s-W1'))).toBe(true)
    expect(sameBotWork(known('s-W1'), known('s-W1', 's-W2'))).toBe(false)
  })
})

describe("a workstream's name in a narrow row", () => {
  it("is a long title's first part", () => {
    expect(shortName('Login bug')).toBe('Login bug')
    expect(shortName('Contributor fixes: session titles, dictation')).toBe('Contributor fixes')
    expect(shortName('Guest access, Classic calls and dashboards')).toBe('Guest access')
    // One short word could be any of its work, and a hyphen isn't a dash.
    expect(shortName('Conduit: rebuild the sidebar and the search')).toBe('Conduit: rebuild the sidebar and the search')
    expect(shortName('Submit Conduit-chan for unlisted Devvit review')).toBe('Submit Conduit-chan for unlisted Devvit review')
  })

  it('goes by number when two would look the same, cut to the row', () => {
    const alike = chats([
      row('W1', 'done', 0, { title: 'Release notes: the iPhone app this week' }),
      row('W2', 'done', 0, { title: 'Release notes: the computer app this week' }),
      row('W4', 'done', 0, { title: 'Submit Conduit-chan for unlisted Devvit review' }),
      row('W5', 'done', 0, { title: 'submit Conduit-chan for listed review' }),
      row('W6', 'done', 0, { title: 'Login bug' })
    ])
    expect(Object.fromEntries(sideNames(alike))).toEqual({
      W1: 'W1 · Release notes',
      W2: 'W2 · Release notes',
      W4: 'W4 · Submit Conduit-chan for unlisted Devvit review',
      W5: 'W5 · submit Conduit-chan for listed review',
      W6: 'Login bug'
    })
    // One of the bot's with no row here could be taken for it too, so its name is the same without the other's row.
    expect([...sideNames(alike.slice(0, 1), alike).entries()]).toEqual([['W1', 'W1 · Release notes']])
    expect([...sideNames(alike.slice(0, 1)).values()]).toEqual(['Release notes'])
  })

  it('knows the one on screen in another dashboard’s chat, a resolved one by its chat alone', () => {
    const work = { chats: chats([row('W1', 'running')]), sessions: ['s-W1', 's-W9'] }
    expect(workOnScreen(work, { id: 's-W1', title: 'Whatever' })).toBe(work.chats[0])
    const resolved = workOnScreen(work, { id: 's-W9', title: 'Old job · 91065264efe7' })!
    expect(resolved).toMatchObject({ ref: '', sessionId: 's-W9', title: 'Old job', tone: 'done', going: false })
    // It has a row of its own under its bot, by its name.
    const rows = sideWork(work.chats, { open: true, onScreen: resolved, now: NOW }).rows
    expect(rows.map(chat => chat.sessionId)).toEqual(['s-W1', 's-W9'])
    expect(sideNames(rows).get('')).toBe('Old job')
    // Its Bot Chat, or a chat of a bot whose work isn't read, is no workstream.
    expect(workOnScreen(work, { id: 'botchat', title: 'Bot Chat' })).toBeNull()
    expect(workOnScreen(undefined, { id: 's-W1' })).toBeNull()
  })
})

describe('workstreams in the Chats search', () => {
  const herta: WorkBot = { profile: 'herta', botName: 'Herta', chats: chats([row('W1', 'done', 2, { title: 'Login notes' }), row('W12', 'running', 0, { title: 'Café login' })]), sessions: ['s-W1', 's-W12', 's-W9'] }
  const far: WorkBot = { host: 'https://mac.example', profile: 'herta', botName: 'Herta on Mac', chats: chats([row('W3', 'ready', 1, { title: 'Login page' })]), sessions: ['s-W3', 's-W2'] }
  const hit = (id: string, title: string, more: Partial<ContentHit> = {}): ContentHit => ({ sessionId: id, title, snippet: [{ text: 'said', match: true }], archived: false, profile: 'herta', ...more })

  it('are found by name or number, without accents, on every dashboard', () => {
    // What's going first, then the last finished, whoever's.
    expect(workNamed([herta, far], 'login').map(matchPlace)).toEqual(['Herta · W12', 'Herta on Mac · W3', 'Herta · W1'])
    expect(workNamed([far, herta], 'login').map(matchPlace)).toEqual(['Herta · W12', 'Herta on Mac · W3', 'Herta · W1'])
    expect(workNamed([herta], 'cafe').map(match => match.title)).toEqual(['Café login'])
    expect(workNamed([herta, far], 'w3').map(match => match.host)).toEqual(['https://mac.example'])
    expect(workNamed([herta], '  ')).toEqual([])
  })

  it('are found by what was said in them, a resolved one too, and stay out of a filtered list', () => {
    const workOf = (one: ContentHit) => workOfHit(one, [herta, far])
    expect(workOf(hit('tip', 'Login notes · 6e69f0b9322f', { lineageRoot: 's-W1' }))).toMatchObject({ sessionId: 's-W1', title: 'Login notes', ref: 'W1' })
    // Resolved ones have left their bot's list, and are known by their chat.
    expect(workOf(hit('s-W9', 'Old job · 91065264efe7'))).toMatchObject({ sessionId: 's-W9', title: 'Old job', botName: 'Herta', ref: '' })
    expect(workOf(hit('s-W2', 'Old job · 91065264efe7', { host: 'https://mac.example' }))).toMatchObject({ title: 'Old job', botName: 'Herta on Mac' })
    // Not by a name that ends like one, and not by another bot's or another dashboard's chat of the same id.
    expect(workOf(hit('plain', 'A chat · 91065264efe7'))).toBeNull()
    expect(workOf(hit('x', 'A chat · 91065264efe7', { host: 'https://mac.example' }))).toBeNull()
    expect(workOf(hit('s-W1', 'A chat', { profile: 'raiden' }))).toBeNull()
    expect(workOf(hit('s-W9', 'A chat', { host: 'https://mac.example' }))).toBeNull()
    const hits = [hit('s-W1', 'Login notes · 6e69f0b9322f'), hit('plain', 'A chat')]
    expect(contentRows(hits, [], [], undefined, workOf).map(found => found.work?.title ?? found.row.title)).toEqual(['Login notes', 'A chat'])
    expect(contentRows(hits, [], [], [{ id: 'plain', title: 'A chat', pinned: false, profile: 'herta' }], workOf).map(found => found.row.title)).toEqual(['A chat'])
  })
})
