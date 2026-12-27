/**
 * The website demo's pretend Hermes (src/renderer/demo) read through the
 * app's own parsers: a change to what the app expects from a route that the
 * demo's answers no longer fit fails here, not on the website.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEventMessage } from '../src/shared/ipc'
import { DemoHermes, demoUpdate } from '../src/renderer/demo/hermes'
import { BOTS, CHATS, JOBS, LINKS, PULSE_CARDS, TASKS } from '../src/renderer/demo/data'
import { CALL_LINES, SUGGESTIONS, scriptFor } from '../src/renderer/demo/scripts'
import { rosterFromProfiles } from '../src/renderer/src/state/bots'
import { CHAT_LIST_PATH, rowsFromResponse } from '../src/renderer/src/state/chats'
import { parseBoard, parseBoards, parseTaskDetail } from '../src/renderer/src/state/kanban'
import { parseJobs } from '../src/renderer/src/state/cron'
import { PULSE, canBeDone, parseFeed } from '../src/renderer/src/state/pulse'
import { parseSettings } from '../src/renderer/src/state/pulseSettings'
import { listPath, parsePage } from '../src/renderer/src/state/artifacts'
import { applyEvent, emptyTranscript, fromHistory, type TranscriptState } from '../src/renderer/src/state/transcript'
import { parseUpdateCheck } from '../src/renderer/src/state/hostActions'

function demo() {
  const events: GatewayEventMessage[] = []
  return { hermes: new DemoHermes(event => events.push(event)), events }
}

describe('the demo’s world, read by the app', () => {
  it('lists every bot, the first as the default, each with its Bot Chat when it has one', async () => {
    const { hermes } = demo()
    const roster = rosterFromProfiles(await hermes.rpc('profiles.list', { include_sessions: true }))
    expect(roster.bots.map(b => b.name).sort()).toEqual(BOTS.map(b => b.name).sort())
    expect(roster.bots.find(b => b.isDefault)?.title).toBe('Hermes')
    expect(roster.bots.find(b => b.name === 'atlas')?.botChatId).toBe('demo-atlas-botchat')
  })

  it('lists every chat on the chat list, newest first, each with its bot', async () => {
    const { hermes } = demo()
    const rows = rowsFromResponse(await hermes.http('GET', CHAT_LIST_PATH))
    expect(rows.map(r => r.id).sort()).toEqual(CHATS.map(c => c.id).sort())
    expect(rows.every(r => r.profile && r.title && r.activeAt)).toBe(true)
    const times = rows.map(r => r.activeAt!)
    expect([...times].sort((a, b) => b - a)).toEqual(times)
  })

  it('opens each chat with rows the transcript draws, its cards included', async () => {
    const { hermes } = demo()
    for (const chat of CHATS) {
      const resumed = (await hermes.rpc('session.resume', { session_id: chat.id })) as { messages: Parameters<typeof fromHistory>[0] }
      const items = fromHistory(resumed.messages)
      expect(items.some(i => i.kind === 'assistant'), chat.id).toBe(true)
      // Every conduit_show row draws its cards, never Markdown in their place.
      for (const tool of items.filter(i => i.kind === 'tool' && i.name === 'conduit_show')) {
        expect(tool.kind === 'tool' && tool.board?.cards.length, `${chat.id} card`).toBeGreaterThan(0)
      }
    }
  })

  it('draws the task board in its lanes, and a task opens', async () => {
    const { hermes } = demo()
    const board = parseBoard(await hermes.http('GET', '/api/plugins/kanban/board'))
    expect(board.columns.flatMap(c => c.tasks).length).toBe(TASKS.length)
    expect(parseBoards(await hermes.http('GET', '/api/plugins/kanban/boards'))).toEqual([{ slug: 'default', name: 'Tasks', total: TASKS.length, current: true, blocked: 2 }])
    expect(parseTaskDetail(await hermes.http('GET', '/api/plugins/kanban/tasks/t-101'))?.task.title).toBe(TASKS[0]!.title)
  })

  it('moves a task between lanes, and adds one', async () => {
    const { hermes } = demo()
    await hermes.http('PATCH', '/api/plugins/kanban/tasks/t-104', { status: 'done' })
    await hermes.http('POST', '/api/plugins/kanban/tasks', { title: 'Water the plants', status: 'todo' })
    const board = parseBoard(await hermes.http('GET', '/api/plugins/kanban/board'))
    expect(board.columns.find(c => c.name === 'done')?.tasks.map(t => t.id)).toContain('t-104')
    expect(board.columns.find(c => c.name === 'todo')?.tasks.map(t => t.title)).toContain('Water the plants')
  })

  it('lists the scheduled jobs with their schedules', async () => {
    const { hermes } = demo()
    const jobs = parseJobs(await hermes.http('GET', '/api/cron/jobs?profile=all'))
    expect(jobs.length).toBe(JOBS.length)
    expect(jobs.every(j => j.schedule?.display)).toBe(true)
  })

  it('Pulse’s follow-ups can be done, and opening Pulse clears its new-card count', async () => {
    const { hermes } = demo()
    const feed = parseFeed(await hermes.http('GET', `${PULSE}/feed?looks=1&proposals=1`))
    for (const card of feed.cards.filter(c => c.kind === 'followup')) expect(canBeDone(card), card.title).toBe(true)
    expect(feed.unseen).toBeGreaterThan(0)
    await hermes.http('POST', `${PULSE}/feed/seen`, {})
    expect(parseFeed(await hermes.http('GET', `${PULSE}/feed?looks=1&proposals=1`)).unseen).toBe(0)
  })

  it('shows Pulse on, with its cards, and a card done leaves them', async () => {
    const { hermes } = demo()
    expect(parseSettings(await hermes.http('GET', PULSE)).enabled).toBe(true)
    const feed = parseFeed(await hermes.http('GET', `${PULSE}/feed?looks=1&proposals=1`))
    expect(feed.cards.length).toBe(PULSE_CARDS.length)
    await hermes.http('POST', `${PULSE}/done`, { card: feed.cards[0]!.id, done: true })
    const after = parseFeed(await hermes.http('GET', `${PULSE}/feed?looks=1&proposals=1`))
    expect(after.cards[0]!.doneAt).toBeDefined()
  })

  it('lists each bot’s shared links under Artifacts, once each', async () => {
    const { hermes } = demo()
    const ids = new Set<string>()
    for (const bot of BOTS) {
      const page = parsePage(await hermes.http('GET', listPath({ profile: bot.name })))
      for (const item of page.items) {
        expect(ids.has(item.id)).toBe(false)
        ids.add(item.id)
      }
    }
    expect(ids.size).toBe(LINKS.length)
  })

  afterEach(() => void vi.unstubAllGlobals())

  it('says Hermes is up to date', async () => {
    const { hermes } = demo()
    expect(parseUpdateCheck(await hermes.http('GET', '/api/hermes/update/check'))?.updateAvailable).toBe(false)
  })

  it('has Hermes behind only when the page asks (?update=available), and Conduit’s update ready on ?update=ready', async () => {
    const { hermes } = demo()
    const ask = async (search: string) => {
      vi.stubGlobal('location', { search })
      return { which: demoUpdate(), hermes: parseUpdateCheck(await hermes.http('GET', '/api/hermes/update/check')) }
    }
    expect(await ask('')).toMatchObject({ which: 'current', hermes: { updateAvailable: false } })
    expect(await ask('?update=ready')).toMatchObject({ which: 'ready', hermes: { updateAvailable: false } })
    expect(await ask('?update=available')).toMatchObject({ which: 'available', hermes: { updateAvailable: true, sourceVersion: '0.24.0' } })
    expect(await ask('?update=nonsense')).toMatchObject({ which: 'current' })
  })

  it('leaves the page’s own location in place once that test is over, even when it failed', () => {
    expect((globalThis as { location?: { search?: string } }).location?.search).not.toBe('?update=nonsense')
  })

  it('answers a call it doesn’t know as a dashboard without that route', async () => {
    const { hermes } = demo()
    await expect(hermes.rpc('nothing.here', {})).rejects.toMatchObject({ code: 404 })
    await expect(hermes.http('GET', '/api/nothing')).rejects.toMatchObject({ code: 404 })
  })
})

describe('a typed message', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  async function turn(text: string) {
    const { hermes, events } = demo()
    await hermes.rpc('prompt.submit', { session_id: 'demo-lisbon', text })
    await vi.runAllTimersAsync()
    let state: TranscriptState = emptyTranscript
    for (const event of events.filter(e => e.session_id === 'demo-lisbon')) state = applyEvent(state, event)
    const resumed = (await hermes.rpc('session.resume', { session_id: 'demo-lisbon' })) as { messages: Parameters<typeof fromHistory>[0]; running: boolean }
    return { state, resumed }
  }

  it.each([...SUGGESTIONS, ...CALL_LINES, 'hello there'])('“%s” streams a reply the transcript draws, and the chat keeps it', async text => {
    const { state, resumed } = await turn(text)
    expect(state.running).toBe(false)
    const reply = state.items.filter(i => i.kind === 'assistant').at(-1)
    expect(reply?.kind === 'assistant' && reply.text.length).toBeGreaterThan(20)
    for (const tool of state.items.filter(i => i.kind === 'tool' && i.name === 'conduit_show')) {
      expect(tool.kind === 'tool' && tool.board?.cards.length).toBeGreaterThan(0)
    }
    expect(resumed.running).toBe(false)
    expect(resumed.messages.at(-1)).toMatchObject({ role: 'assistant' })
    expect(resumed.messages.some(m => m.role === 'user' && m.text === text)).toBe(true)
  })

  it('Stop ends the turn where it is, as an interrupted one, and the chat is idle again', async () => {
    const { hermes, events } = demo()
    await hermes.rpc('prompt.submit', { session_id: 'demo-lisbon', text: 'Plan a day trip for Saturday' })
    await vi.advanceTimersByTimeAsync(800)
    await hermes.rpc('session.interrupt', { session_id: 'demo-lisbon' })
    await vi.runAllTimersAsync()
    const mine = events.filter(e => e.session_id === 'demo-lisbon')
    expect(mine.filter(e => e.type === 'message.complete').map(e => (e.payload as { status?: string }).status)).toEqual(['interrupted'])
    expect(mine.some(e => e.type === 'message.delta')).toBe(false)
    let state: TranscriptState = emptyTranscript
    for (const event of mine) state = applyEvent(state, event)
    expect(state.running).toBe(false)
    const resumed = (await hermes.rpc('session.resume', { session_id: 'demo-lisbon' })) as { running: boolean }
    expect(resumed.running).toBe(false)
  })

  it('a new chat nobody wrote in stays off the chat list, as with min_messages=1', async () => {
    const { hermes } = demo()
    const { session_id } = (await hermes.rpc('session.create', { profile: 'default' })) as { session_id: string }
    const listed = (await hermes.http('GET', CHAT_LIST_PATH)) as { total: number }
    expect(rowsFromResponse(listed).map(r => r.id)).not.toContain(session_id)
    expect(listed.total).toBe(CHATS.length)
    await hermes.rpc('prompt.submit', { session_id, text: 'hello there' })
    expect(rowsFromResponse(await hermes.http('GET', CHAT_LIST_PATH)).map(r => r.id)).toContain(session_id)
    await vi.runAllTimersAsync()
  })

  it('each suggestion has its own script, not the fallback or another one’s', () => {
    const firstTool = (text: string) => scriptFor(text, 'default').find(step => step.kind === 'tool')
    const expected: Record<string, string | undefined> = {
      'Plan a day trip for Saturday': 'day trip ideas near you',
      'Compare three laptops for travel': 'best travel laptop 2026',
      'Why is my build slow?': 'npm run build -- --profile',
      'What should I cook tonight?': 'Pantry list'
    }
    expect(Object.keys(expected).sort()).toEqual([...SUGGESTIONS].sort())
    for (const text of SUGGESTIONS) expect(firstTool(text)?.kind === 'tool' && firstTool(text)?.context, text).toBe(expected[text])
  })
})

describe('the demo’s chat list, whatever the time of day', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetModules()
  })

  async function openedAt(clock: string) {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(`2026-12-03T${clock}`))
    vi.resetModules()
    const { CHATS: chats } = await import('../src/renderer/demo/data')
    const { sectionRows: sections } = await import('../src/renderer/src/state/chats')
    const rows = chats.filter(c => !c.botChat).map(c => ({ id: c.id, title: c.title, activeAt: c.activeAt, pinned: false }))
    const where = Object.fromEntries(sections(rows).flatMap(s => s.rows.map(r => [r.id, s.key])))
    const newest = [...chats].sort((a, b) => b.activeAt - a.activeAt).map(c => c.id)
    return { chats, where, newest }
  }

  // Each chat stays in the section it was written for, in the same order:
  // opened just after midnight, this morning's chats used to slide under
  // Yesterday and yesterday's into the folded Previous 7 days (the smoke
  // test's step 3).
  for (const clock of ['00:00:20', '00:16', '01:59', '09:30', '14:00', '23:59']) {
    it(`keeps each chat in its section and order at ${clock}`, async () => {
      const { newest: written } = await openedAt('14:00')
      const { chats, where, newest } = await openedAt(clock)
      expect(where['demo-lisbon']).toBe('date:today')
      expect(where['demo-flaky-test']).toBe('date:today')
      expect(where['demo-ebikes']).toBe('date:yesterday')
      expect(where['demo-garden']).toBe('date:week')
      expect(newest).toEqual(written)
      for (const chat of chats) {
        const times = chat.rows.map(r => r.timestamp * 1000)
        expect([...times].sort((a, b) => a - b), chat.id).toEqual(times)
        expect(Math.max(...times), chat.id).toBeLessThanOrEqual(Date.now())
      }
    })
  }
})
