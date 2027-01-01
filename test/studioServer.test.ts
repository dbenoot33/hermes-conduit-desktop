// CollaborativeIA Studio's engine without Electron or FFmpeg: a production with a fake
// renderer and a fake way to reach agents, its MCP tools through the local
// server, and the window's file addresses.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync, mkdirSync, readlinkSync, statSync, utimesSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATA_DIR, POSTER, Production, STATUS_STALE_MS, glanceOf, type AgentReach, type SceneRenderer } from '../src/main/studio/production'
import { StudioServer, STUDIO_TOOLS, argsFromText, didOf, type AgentInfo, type StudioHub } from '../src/main/studio/server'
import { ChatTurns, HermesRelay, TURN_MAX_MS, capped, forRemote, reachWith, remoteMessage, type HermesLink, type StudioCall } from '../src/main/studio/hermes'
import { actOn } from '../src/main/studio/acts'
import { KIT_FILE } from '../src/main/studio/kit'
import { listSources, readCopies, unusedRanges } from '../src/main/studio/sources'
import { cutKey } from '../src/main/studio/media'
import { EXPORT_STOPPED, STRIP_H, STRIP_W, cutCopyName, describeAnchor, passAfter, passBefore, stripOf, studioFileUrl, studioStillUrl, type Agent } from '../src/shared/studio'

const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex')

let dirs: string[] = []
let alive: Production[] = []
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'studio-'))
  dirs.push(d)
  return d
}

function fakes() {
  const pokes: { agent: string; text: string }[] = []
  const live = new Map<string, boolean>()
  const gone = new Set<string>()
  const renderer: SceneRenderer = {
    async render() {
      return { frames: 1 }
    },
    async frames(_url, times) {
      return times.map(() => PNG)
    }
  }
  const reach: AgentReach = {
    capabilities: (a: Agent) => (gone.has(a.id) ? { live: false, why: 'ended', gone: true } : { live: live.get(a.id) ?? true, why: live.get(a.id) === false ? 'it checks on its next turn' : '' }),
    async poke(a, text) {
      pokes.push({ agent: a.id, text })
      return { ok: true }
    }
  }
  return { renderer, reach, pokes, live, gone }
}

function production(folder = tmp(), o: { tools?: boolean; foldCase?: boolean } = {}) {
  const f = fakes()
  let t = 1_000_000
  const p = new Production({
    folder,
    tools: () => (o.tools ? { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' } : null),
    renderer: f.renderer,
    reach: f.reach,
    watch: false,
    now: () => (t += 1000),
    person: 'Eric',
    foldCase: o.foldCase,
    clipPage: (id, scene) => `http://127.0.0.1:1/p/${id}/clip/${scene}?k=key`
  })
  alive.push(p)
  return { p, ...f }
}

const settle = () => new Promise(r => setTimeout(r, 60))

afterEach(async () => {
  await settle()
  for (const p of alive) p.close()
  // a closed production's last FFmpeg run (a Cut build, a render) can still be writing in its folder: let it end first
  await Promise.all(alive.map(p => p.settled()))
  alive = []
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
  dirs = []
})

describe('changes are collected and sent together', () => {
  it('sends drafts as one batch with one poke, and keeps pins out of it', async () => {
    const { p, pokes } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.addChange({ where: 'stage', t: 1.5, text: 'Make the title larger', box: [10, 10, 100, 40] })
    await p.addChange({ where: 'stage', t: 2, text: 'Slower fade here' })
    await p.addChange({ where: 'stage', t: 3, kind: 'keep', text: 'This logo move is perfect' })
    await p.addChange({ where: 'stage', t: 4, kind: 'look' })
    const batch = await p.submit(null, a.id)
    expect(batch).toBe('B-1')
    expect(pokes).toHaveLength(1)
    expect(pokes[0].text).toContain('2 changes together')
    const open = p.openNotes(a.id)
    expect(open.notes.map(n => n.text)).toEqual(['Make the title larger', 'Slower fade here'])
    expect(open.notes.every(n => n.batch === 'B-1')).toBe(true)
    expect(open.read_first).toMatch(/one set/)
    expect(open.keep).toHaveLength(1)
    expect(open.keep[0].why).toBe('This logo move is perfect')
    // a frame for each note plus the pin's
    expect(open.images).toHaveLength(3)
    // nothing left to send: the pin and the look stay out of batches
    expect(await p.submit(null, a.id)).toBeNull()
  })

  it('nudges an agent in the Room to write the Plan down every few of the person’s words since it last wrote a page', async () => {
    const { p, pokes, reach } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'studio-claude-plan01', name: 'Claude' })
    await p.chatSay(a.id, 'It opens on the moon')
    await p.chatSay(a.id, 'The narrator is a child')
    expect(pokes.at(-1)!.text).toBe('The narrator is a child')
    await p.chatSay(a.id, 'Keep it under a minute')
    const third = pokes.at(-1)!.text
    expect(third.startsWith('Keep it under a minute\n\n[Studio: Eric has said 3 things in this conversation and you haven’t written a page of the Plan yet.')).toBe(true)
    expect(third).toContain('Start here, Script, Characters and look and Decisions are not written yet.')
    expect(third).toContain('studio_page')
    // the person's line in the Room is their words alone
    expect((p.view('', null).chats?.[a.id] ?? []).at(-1)!.text).toBe('Keep it under a minute')
    await p.chatSay(a.id, 'Warm colours')
    expect(pokes.at(-1)!.text).toBe('Warm colours')
    // a page the agent writes starts the count again, and a written page is no longer named
    p.writePage('Claude', 'Script', '# Script\n\nNarrator (a child): ...', { agent: a.id })
    await p.chatSay(a.id, 'one')
    await p.chatSay(a.id, 'two')
    expect(pokes.at(-1)!.text).toBe('two')
    // words that weren't delivered don't count: the nudge comes with the next ones
    const poke = reach.poke
    reach.poke = async () => ({ ok: false, why: 'asleep' })
    await p.chatSay(a.id, 'lost')
    reach.poke = poke
    await p.chatSay(a.id, 'three')
    expect(pokes.at(-1)!.text).toContain('[Studio: Eric has said 3 things in this conversation since you last wrote a page of the Plan.')
    expect(pokes.at(-1)!.text).toContain('Start here, Characters and look and Decisions are not written yet.')
    // a page the person, or another agent of the same name, writes doesn't count as this agent's
    p.writePage('you', 'Decisions', '# Decisions\n\nUnder a minute.')
    const other = p.join({ kind: 'mcp', name: 'Claude' })
    p.writePage('Claude', 'Start here', '# Moon\n', { agent: other.id })
    for (const w of ['four', 'five', 'six']) await p.chatSay(a.id, w)
    expect(pokes.at(-1)!.text).toContain('has said 6 things')
    expect(pokes.at(-1)!.text).toContain('Characters and look is not written yet.')
  })

  it('counts Room words sent while an earlier poke is still out, and learns who wrote the Plan before it kept count', async () => {
    const folder = tmp()
    const { p, pokes, reach } = production(folder)
    const a = p.join({ kind: 'claude-code', sessionId: 'studio-claude-plan03', name: 'Claude' })
    await p.chatSay(a.id, 'one')
    // the first poke of a turn resolves only when the model answers: the next words go meanwhile
    const poke = reach.poke
    let answer: () => void = () => {}
    reach.poke = (agent, text) => {
      pokes.push({ agent: agent.id, text })
      return new Promise(r => (answer = () => r({ ok: true })))
    }
    const second = p.chatSay(a.id, 'two')
    reach.poke = poke
    await p.chatSay(a.id, 'three')
    answer()
    await second
    expect(pokes.filter(x => x.text.includes('[Studio:'))).toHaveLength(1)
    expect(pokes.at(-1)!.text).toContain('has said 3 things')
    // a production saved before agents kept planWrote: one that wrote a page is told "since you last wrote"
    p.writePage('Claude', 'Script', '# Script', { agent: a.id })
    p.close()
    const saved = JSON.parse(readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8'))
    for (const x of Object.values(saved.agents) as { planWrote?: boolean; planSaid?: number }[]) {
      delete x.planWrote
      x.planSaid = 2
    }
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify(saved))
    const { p: q, pokes: later } = production(folder)
    await q.chatSay(a.id, 'four')
    expect(later.at(-1)!.text).toContain('since you last wrote a page of the Plan')
  })

  it('gives a failed send’s count back only while nothing came after it, and a rejected poke is not delivered', async () => {
    const folder = tmp()
    const { p, pokes, reach } = production(folder)
    const a = p.join({ kind: 'codex', sessionId: 'codex-plan04-aaaaaa', name: 'Codex' })
    const poke = reach.poke
    let fail: () => void = () => {}
    reach.poke = (agent, text) => {
      pokes.push({ agent: agent.id, text })
      return new Promise(r => (fail = () => r({ ok: false, why: 'asleep' })))
    }
    const first = p.chatSay(a.id, 'one')
    reach.poke = poke
    await p.chatSay(a.id, 'two')
    await p.chatSay(a.id, 'three')
    expect(pokes.at(-1)!.text).toContain('has said 3 things')
    fail()
    await first
    // the nudge already went with "three": a late failure of "one" doesn't bring it round again
    await p.chatSay(a.id, 'four')
    expect(pokes.at(-1)!.text).toBe('four')
    reach.poke = async () => {
      throw new Error('gone')
    }
    expect(await p.chatSay(a.id, 'five')).toEqual({ ok: false, why: 'gone' })
    expect((p.view('', null).chats?.[a.id] ?? []).at(-1)!.text).toBe('Not delivered: gone')
    reach.poke = poke
    await p.chatSay(a.id, 'six')
    expect(pokes.at(-1)!.text).toBe('six')
    // two agents of one name, saved before agents kept planWrote: neither is taken for the one that wrote
    const b = p.join({ kind: 'codex', sessionId: 'codex-plan05-bbbbbb', name: 'Codex' })
    p.writePage('Codex', 'Script', '# Script', { agent: b.id })
    p.close()
    const saved = JSON.parse(readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8'))
    for (const x of Object.values(saved.agents) as { planWrote?: boolean; planSaid?: number }[]) {
      delete x.planWrote
      x.planSaid = 2
    }
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify(saved))
    const { p: q, pokes: later } = production(folder)
    await q.chatSay(a.id, 'seven')
    expect(later.at(-1)!.text).toContain('you haven’t written a page of the Plan yet')
  })

  it('gives back both counts when two sends in a row fail, and a non-Error rejection keeps its reason', async () => {
    const { p, pokes, reach } = production()
    const a = p.join({ kind: 'codex', sessionId: 'codex-plan06-aaaaaa', name: 'Codex' })
    const poke = reach.poke
    const fails: (() => void)[] = []
    reach.poke = (agent, text) => {
      pokes.push({ agent: agent.id, text })
      return new Promise(r => fails.push(() => r({ ok: false, why: 'asleep' })))
    }
    const first = p.chatSay(a.id, 'one')
    const second = p.chatSay(a.id, 'two')
    fails.shift()!()
    await first
    fails.shift()!()
    await second
    reach.poke = poke
    // neither was delivered, so the count starts again at zero: the nudge waits for three more words
    await p.chatSay(a.id, 'three')
    expect(pokes.at(-1)!.text).toBe('three')
    await p.chatSay(a.id, 'four')
    expect(pokes.at(-1)!.text).toBe('four')
    await p.chatSay(a.id, 'five')
    expect(pokes.at(-1)!.text).toContain('has said 3 things')
    reach.poke = async () => {
      throw 'asleep'
    }
    expect(await p.chatSay(a.id, 'six')).toEqual({ ok: false, why: 'asleep' })
    expect((p.view('', null).chats?.[a.id] ?? []).at(-1)!.text).toBe('Not delivered: asleep')
  })

  it('lands a failed send’s give-back on the agent record a same-id join replaced mid-poke', async () => {
    const { p, pokes, reach } = production()
    const a = p.join({ kind: 'codex', sessionId: 'codex-plan07-aaaaaa', name: 'Codex' })
    const poke = reach.poke
    let fail: () => void = () => {}
    reach.poke = (agent, text) => {
      pokes.push({ agent: agent.id, text })
      return new Promise(r => (fail = () => r({ ok: false, why: 'asleep' })))
    }
    const first = p.chatSay(a.id, 'one')
    // the same session joins again while the poke is out: its record is replaced
    const fresh = p.join({ kind: 'codex', sessionId: 'codex-plan07-aaaaaa', name: 'Codex' })
    expect(fresh).not.toBe(a)
    fail()
    await first
    reach.poke = poke
    await p.chatSay(a.id, 'two')
    await p.chatSay(a.id, 'three')
    expect(pokes.at(-1)!.text).toBe('three')
    await p.chatSay(a.id, 'four')
    expect(pokes.at(-1)!.text).toContain('has said 3 things')
  })

  it('carries a gone agent’s planWrote to the same-name agent that rejoins under a new id', async () => {
    const { p, pokes, gone } = production()
    const a = p.join({ kind: 'codex', sessionId: 'codex-plan08-aaaaaa', name: 'Codex' })
    p.writePage('Codex', 'Script', '# Script', { agent: a.id })
    gone.add(a.id)
    const b = p.join({ kind: 'codex', sessionId: 'codex-plan08-bbbbbb', name: 'Codex' })
    expect(b.id).not.toBe(a.id)
    expect(b.planWrote).toBe(true)
    for (const w of ['one', 'two', 'three']) await p.chatSay(b.id, w)
    expect(pokes.at(-1)!.text).toContain('has said 3 things in this conversation since you last wrote a page of the Plan')
  })

  it('queues a note when deliver’s poke throws instead of leaving the rejection unhandled', async () => {
    const { p, reach } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'studio-claude-throw1', name: 'Claude' })
    reach.poke = async () => {
      throw new Error('gone')
    }
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: a.id })
    const note = p.view('', null).notes[0]
    expect(note.delivery).toBe('queued (gone); the agent gets it when it next checks')
    expect(note.pokes).toBe(1)
    expect((p.view('', null).chats?.[a.id] ?? []).slice(-2).map(l => l.text)).toEqual([
      'Sent B-1: 1 change',
      'Not delivered yet: gone. Claude gets it when it next checks.'
    ])
  })

  it('tells agents to write the Plan down in the turn a thing is settled, in both briefs and studio_page', () => {
    const { p } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'studio-claude-plan02', name: 'Claude' })
    expect(p.brief(false, { agent: a.id })).toContain('write it on its page in that same turn, not at the end')
    expect(p.brief(true, { agent: a.id })).toContain('write it on its page in that same turn, not at the end')
    expect(STUDIO_TOOLS.find(t => t.name === 'studio_page')!.description).toContain("in the turn it's settled")
  })

  it('keeps the Room’s conversation with an agent Studio runs: the person’s words as its turn, its own words, and what Studio sent', async () => {
    const { p, pokes } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'studio-claude-abc123', name: 'Claude' })
    expect(await p.chatSay(a.id, 'Make the opening quieter')).toEqual({ ok: true })
    expect(pokes.at(-1)).toEqual({ agent: a.id, text: 'Make the opening quieter' })
    p.said('studio-claude-abc123', 'On it: lowering the music under shot 1.')
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: a.id })
    // the poke tells it to talk in this conversation, not with reply
    expect(pokes.at(-1)!.text).toContain('just say here: Eric reads this conversation in Studio')
    expect(pokes.at(-1)!.text).toContain("don't repeat it here (studio_ack already shows what you did)")
    const lines = p.view('', null).chats?.[a.id] ?? []
    expect(lines.map(l => [l.by, l.text])).toEqual([
      ['you', 'Make the opening quieter'],
      ['agent', 'On it: lowering the music under shot 1.'],
      ['studio', 'Sent B-1: 1 change']
    ])
    // a re-poke of the same unopened batch adds no second line
    p.view('', null).notes[0].created -= 600_000
    const before = pokes.length
    await p.repoke()
    expect(pokes.length).toBe(before + 1)
    expect((p.view('', null).chats?.[a.id] ?? []).filter(l => l.by === 'studio')).toHaveLength(1)
    // whole-film things are said in the conversation: its join brief says so
    expect(p.brief(false, { agent: a.id })).toContain('reads this conversation in Studio\'s Room')
    // an agent with no conversation in the Room (a chat over MCP) has none to say into
    const mcp = p.join({ kind: 'mcp', name: 'Desktop chat' })
    expect(await p.chatSay(mcp.id, 'hi')).toMatchObject({ ok: false })
    expect(p.view('', null).chats?.[mcp.id]).toBeUndefined()
    // Claude's poke resolves on its first words: they land under the line that sent the change
    const { p: q, reach } = production()
    const c = q.join({ kind: 'claude-code', sessionId: 'studio-claude-def456', name: 'Claude' })
    reach.poke = async () => {
      q.said('studio-claude-def456', 'Brightening shot 1.')
      return { ok: true }
    }
    await q.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: c.id })
    expect((q.view('', null).chats?.[c.id] ?? []).map(l => l.text)).toEqual(['Sent B-1: 1 change', 'Brightening shot 1.'])
    // a poke that fails says so under the line
    reach.poke = async () => ({ ok: false, why: 'Claude Code is not signed in' })
    await q.addChange({ where: 'stage', t: 2, text: 'Slower', now: true, to: c.id })
    expect((q.view('', null).chats?.[c.id] ?? []).slice(-2).map(l => l.text)).toEqual(['Sent B-2: 1 change', 'Not delivered yet: Claude Code is not signed in. Claude gets it when it next checks.'])
    // an answer on a note it already has shows in the conversation too
    const asked = p.view('', null).notes[0].id
    await p.answerNote(asked, 'Brighter on the face only')
    expect((p.view('', null).chats?.[a.id] ?? []).at(-1)?.text).toBe(`You answered on ${asked}`)
    // forgetting the agent forgets its conversation: the same session joining again starts a new one
    p.forget(a.id)
    const again = p.join({ kind: 'claude-code', sessionId: 'studio-claude-abc123', name: 'Claude' })
    p.said('studio-claude-abc123', 'Back.')
    expect((p.view('', null).chats?.[again.id] ?? []).map(l => l.text)).toEqual(['Back.'])
  })

  it('queues for an agent a poke cannot reach, saying why', async () => {
    const { p, pokes, live } = production()
    const a = p.join({ kind: 'mcp', name: 'Desktop chat' })
    live.set(a.id, false)
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: a.id })
    expect(pokes).toHaveLength(0)
    const note = p.view('', null).notes[0]
    expect(note.delivery).toBe('queued: it checks on its next turn')
  })

  it('names notes an earlier poke never got to in the next poke, so none is left open', async () => {
    const { p, pokes, live } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    live.set(a.id, false)
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: a.id })
    expect(pokes).toHaveLength(0)
    live.set(a.id, true)
    await p.addChange({ where: 'stage', t: 2, text: 'Slower fade', now: true, to: a.id })
    expect(pokes).toHaveLength(1)
    expect(pokes[0].text).toContain('N-2 "Slower fade"')
    expect(pokes[0].text).toMatch(/Still open from before: N-1 "Brighter"/)
    // once N-1 is closed, it is no longer named
    await p.ack(a.id, 'N-1', 'done')
    await p.addChange({ where: 'stage', t: 3, text: 'Warmer', now: true, to: a.id })
    expect(pokes.at(-1)!.text).toMatch(/Still open from before: N-2 "Slower fade"\./)
    expect(pokes.at(-1)!.text).not.toContain('N-1')
  })

  it('tells the window when an agent stops working, with nothing else happening', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { p } = production()
      let changes = 0
      p.on('change', () => changes++)
      p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
      await vi.advanceTimersByTimeAsync(1000)
      const before = changes
      await vi.advanceTimersByTimeAsync(8000)
      expect(changes).toBeGreaterThan(before)
    } finally {
      vi.useRealTimers()
    }
  })

  it('moves open notes from an ended session to the same agent joining again', async () => {
    const { p, gone, pokes } = production()
    const old = p.join({ kind: 'claude-code', sessionId: '11111111aaaa', name: 'Claude' })
    await p.addChange({ where: 'stage', t: 1, text: 'Tighter', now: true, to: old.id })
    gone.add(old.id)
    const next = p.join({ kind: 'claude-code', sessionId: '22222222bbbb', name: 'Claude' })
    await settle()
    expect(p.openNotes(next.id).notes.map(n => n.text)).toEqual(['Tighter'])
    expect(pokes.at(-1)?.agent).toBe(next.id)
  })

  it('carries the Bot Chat notes a bot is owed to the same bot joining from another Hermes, not the ones it was left there', async () => {
    const { p, gone } = production()
    const old = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'https://old', sessionId: 's1' })
    p.noteLeft(old.id, 'moved')
    p.noteLeft(old.id, 'approved:c1')
    p.noteOwed(old.id, 'approved:c2', 'the second cut was approved')
    gone.add(old.id)
    const next = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'https://new', sessionId: 's2' })
    expect(next.id).not.toBe(old.id)
    expect(p.agentById(old.id)).toBeUndefined()
    // the new Hermes' Bot Chat never got them: the moved note is left there too
    expect(p.agentById(next.id)?.noted).toBeUndefined()
    expect(p.agentById(next.id)?.owed).toEqual({ 'approved:c2': 'the second cut was approved' })
  })

  it('settles the notes a rejoining bot already holds as owed against the ones it was left', async () => {
    const { p, gone } = production()
    const mine = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'https://new', sessionId: 's2' })
    Object.assign(p.agentById(mine.id)!, { noted: ['approved:c1'], owed: { 'approved:c1': 'left already', 'approved:c2': 'still owed' } })
    const old = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'https://old', sessionId: 's1' })
    gone.add(old.id)
    p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida', host: 'https://new', sessionId: 's2' })
    expect(p.agentById(mine.id)?.owed).toEqual({ 'approved:c2': 'still owed' })
  })

  it('never re-sends to an agent no poke reaches, so Activity is not flooded', async () => {
    const { p, pokes, live } = production()
    const a = p.join({ kind: 'mcp', name: 'Desktop chat' })
    live.set(a.id, false)
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: a.id })
    const note = p.view('', null).notes[0]
    note.created -= 600_000
    const logged = p.view('', null).log.length
    for (let i = 0; i < 5; i++) await p.repoke()
    expect(pokes).toHaveLength(0)
    expect(p.view('', null).log.length).toBe(logged)
  })

  it('moves an open note to another agent, which opens it afresh', async () => {
    const { p, pokes, live } = production()
    const chat = p.join({ kind: 'mcp', name: 'Desktop chat' })
    live.set(chat.id, false)
    const bot = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter', now: true, to: chat.id })
    p.openNotes(chat.id)
    p.reassign('N-1', bot.id)
    await settle()
    expect(pokes.at(-1)?.agent).toBe(bot.id)
    expect(p.openNotes(chat.id).notes).toHaveLength(0)
    const mine = p.openNotes(bot.id).notes
    expect(mine.map(n => n.id)).toEqual(['N-1'])
  })
})

describe('notes are threads the person and the agent both answer in Studio', () => {
  it('keeps an agent question on the note, open, and the person answer reaches the agent at once', async () => {
    const { p, pokes } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.addChange({ where: 'stage', t: 1, text: 'The clip holds too long', now: true, to: a.id })
    expect(p.say(a.id, 'N-1', 'Trim it to the beat at 2.4 s, or cut it out?')).not.toBeNull()
    const n = p.view('', null).notes[0]
    expect(n.status).toBe('opened')
    expect(n.thread).toEqual([{ by: a.id, text: 'Trim it to the beat at 2.4 s, or cut it out?', t: expect.any(Number) }])
    await p.answerNote('N-1', 'Trim it to the beat')
    expect(pokes.at(-1)!.text).toContain('Eric answered on N-1')
    expect(pokes.at(-1)!.text).toContain('"Trim it to the beat"')
    const open = p.openNotes(a.id).notes[0]
    expect(open.thread).toEqual([
      { by: 'you', text: 'Trim it to the beat at 2.4 s, or cut it out?' },
      { by: 'Eric', text: 'Trim it to the beat' }
    ])
  })

  it('opens a closed note again when the person answers it, and the closing line stays on the thread', async () => {
    const { p, pokes } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.addChange({ where: 'stage', t: 1, text: 'Warmer', now: true, to: a.id })
    p.openNotes(a.id)
    await p.ack(a.id, 'N-1', 'Warmed the grade by 300 K')
    expect(p.openNotes(a.id).notes).toHaveLength(0)
    await p.answerNote('N-1', 'Too orange now')
    const n = p.view('', null).notes[0]
    expect(n.status).toBe('sent')
    expect(n.thread!.map(x => [x.by, x.text, x.done ?? false])).toEqual([
      [a.id, 'Warmed the grade by 300 K', true],
      ['you', 'Too orange now', false]
    ])
    expect(pokes.at(-1)!.agent).toBe(a.id)
    expect(p.openNotes(a.id).notes.map(x => x.id)).toEqual(['N-1'])
  })

  it('lets an agent start a thread on the whole film, which waits on nobody until the person answers', async () => {
    const { p, pokes } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    const n = p.say(a.id, undefined, 'The cut runs 2:14; want me to bring it under 2:00?')!
    expect(n).toMatchObject({ by: a.id, to: a.id, status: 'done', film: true })
    expect(p.openNotes(a.id).notes).toHaveLength(0)
    await p.answerNote(n.id, 'Yes, lose the second market shot')
    expect(pokes).toHaveLength(1)
    expect(p.openNotes(a.id).notes[0]).toMatchObject({ id: n.id, started_by: 'you', whole_film: true })
  })

  it('refuses an answer on a note that is not the agent own', async () => {
    const { p } = production()
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    const b = p.join({ kind: 'claude-code', sessionId: '99999999ffff', name: 'Other' })
    await p.addChange({ where: 'stage', t: 1, text: 'Warmer', now: true, to: a.id })
    expect(p.say(b.id, 'N-1', 'mine now')).toBeNull()
    expect(p.say(a.id, undefined, '   ')).toBeNull()
  })

  it('moves the Stage off a scene the plan dropped, and keeps a scene shown before it is added', () => {
    const { p } = production()
    p.setPlanFrom({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'clip2_1_prob4' }] }, { files: true, by: 'Tester' })
    expect(p.view('', null).stageScene).toBe('clip2_1_prob4')
    // an agent renames its scenes: the Stage follows the plan rather than a scene nothing lists
    p.setPlanFrom({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'c01' }, { id: 'c02' }] }, { files: true, by: 'Tester' })
    expect(p.view('', null).stageScene).toBe('c01')
    // an empty plan on the way doesn't make the scene it dropped look like one shown ahead of its plan
    p.setPlanFrom({ page: 'http://127.0.0.1:5173/', scenes: [] }, { files: true, by: 'Tester' })
    p.setPlanFrom({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'c02' }] }, { files: true, by: 'Tester' })
    expect(p.view('', null).stageScene).toBe('c02')
    // a scene shown on the Stage before it is in the plan stays while the plan changes around it
    p.setStage({ scene: 'draft' })
    p.setPlanFrom({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'c01' }, { id: 'c03' }] }, { files: true, by: 'Tester' })
    expect(p.view('', null).stageScene).toBe('draft')
  })

  it('closes a note once and answers with the frames as they look now', async () => {
    const { p } = production()
    p.setStage({ scene: 'intro', dur: 5 })
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456' })
    await p.addChange({ where: 'stage', t: 1, text: 'Move it left', now: true, to: a.id })
    const id = p.openNotes(a.id).notes[0].id
    const r = await p.ack(a.id, id, 'moved 40 px left')
    expect(r?.ok).toBe(true)
    expect(r?.images.some(i => i.caption.startsWith('before:'))).toBe(true)
    expect(r?.images.some(i => i.caption.includes('= the frame of the note'))).toBe(true)
    expect((await p.ack(a.id, id, 'again'))?.already).toBe(true)
    expect(await p.ack('someone-else', id, 'x')).toBeNull()
  })

  it('edits and removes drafts but never a sent change', async () => {
    const { p } = production()
    const a = p.join({ kind: 'mcp', name: 'A' })
    const c = await p.addChange({ where: 'stage', t: 1, text: 'one' })
    expect(p.editChange(c.id, { kind: 'keep' })?.status).toBe('kept')
    expect(p.editChange(c.id, { kind: 'change', text: 'two' })?.status).toBe('draft')
    await p.submit([c.id], a.id)
    expect(p.editChange(c.id, { text: 'three' })).toBeNull()
    p.removeChange(c.id)
    expect(p.view('', null).changes.some(x => x.id === c.id)).toBe(true)
  })
})

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

describe('an agent suggests on the picture, and the person decides', () => {
  it.skipIf(!hasFfmpeg)('points at a frame in blue, tries a plan change with a pass before it, and keeps it or undoes it', async () => {
    const folder = tmp()
    const { p, pokes } = production(folder, { tools: true })
    for (const [f, c] of [['a.mp4', 'red'], ['b.mp4', 'blue']]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=320x180:r=30`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, f)])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    const ready = async (n: number) => {
      for (let i = 0; i < 300 && p.view('', null).cuts.working?.items.length !== n; i++) await new Promise(r => setTimeout(r, 100))
    }
    await ready(2)
    const nahida = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    // a box on the frame half a second in, and a plan change Studio checks before it waits
    const s1 = await p.suggest(nahida.id, { text: 'The red shot holds too long: take the blue one out?', at_s: 0.5, box: [0.25, 0.25, 0.5, 0.5], plan: { remove: ['b'] } }, { files: false })
    expect(s1).toMatchObject({ by: nahida.id, to: nahida.id, status: 'done', cut: 'working', cutFrames: [15, 15], suggest: { state: 'open' } })
    expect(s1.mark).toMatchObject({ tool: 'region', w: 1920, h: 1080, pts: [[480, 270], [1440, 810]] })
    expect(describeAnchor(s1)).toContain('the region 960×540 at 480,270 on the frame at 0.50 s')
    expect(s1.frame).toBeTruthy()
    expect(p.view('', null).changes).toHaveLength(0)
    expect(pokes).toHaveLength(0)
    // nothing changes until the person tries it
    expect(p.plan().scenes.map(x => x.id)).toEqual(['a', 'b'])
    await expect(p.suggest(nahida.id, { text: 'x', plan: { remove: ['nope'] } }, { files: false })).rejects.toThrow()
    await expect(p.suggest(nahida.id, { text: 'x', plan: { scenes: [] } }, { files: false })).rejects.toThrow(/only, not scenes/)
    await expect(p.suggest(nahida.id, { text: 'x', plan: { scenes: [], remove: ['b'] } }, { files: false })).rejects.toThrow(/only, not scenes/)
    await expect(p.suggest(nahida.id, { text: 'x', plan: {} }, { files: false })).rejects.toThrow(/changes nothing/)
    await expect(p.suggest(nahida.id, { text: 'x', at_s: 0.5, point: [2, 0] }, { files: false })).rejects.toThrow(/fraction/)
    await expect(p.suggest(nahida.id, { text: 'x', at_s: 0.2, to_s: 0.8, point: [0.5, 0.5] }, { files: false })).rejects.toThrow(/one frame/)
    await expect(p.suggest(nahida.id, { text: 'x', at_s: 0.8, to_s: 0.2 }, { files: false })).rejects.toThrow(/after at_s/)
    await expect(p.suggest(nahida.id, { text: ' ' }, { files: false })).rejects.toThrow(/text/)

    p.trySuggestion(s1.id)
    expect(p.plan().scenes.map(x => x.id)).toEqual(['a'])
    const before = passBefore(p.view('', null).passes, s1.id)
    expect(before?.items.map(x => x.id)).toEqual(['a', 'b'])
    await ready(1)
    // Undo puts the plan back as it was
    await p.dismissSuggestion(s1.id)
    expect(p.plan().scenes.map(x => x.id)).toEqual(['a', 'b'])
    expect(p.view('', null).notes.find(n => n.id === s1.id)?.suggest?.state).toBe('dismissed')
    expect(() => p.keepSuggestion(s1.id)).toThrow(/already decided/)
    await ready(2)

    // one kept without trying first is made, and the agent hears what was decided
    const s2 = await p.suggest(nahida.id, { text: 'Crossfade into blue', at_s: 0.9, to_s: 1.5, plan: { edit: [{ id: 'b', xfade_s: 0.2 }] } }, { files: false })
    expect(s2.cutFrames).toEqual([27, 45])
    expect(s2.mark).toBeUndefined()
    p.keepSuggestion(s2.id)
    expect(p.plan().scenes.find(x => x.id === 'b')?.xfadeIn).toBeTruthy()
    const notes = p.openNotes(nahida.id)
    expect(notes.suggestion_decisions).toEqual([
      { id: s2.id, text: 'Crossfade into blue', decision: 'kept' },
      { id: s1.id, text: 'The red shot holds too long: take the blue one out?', decision: 'dismissed' }
    ])
    expect(p.openNotes(nahida.id).suggestion_decisions).toBeUndefined()
  }, 60_000)

  it('refuses to try one made on a plan that changed since, and sends what the person says when they dismiss it', async () => {
    const folder = tmp()
    const { p, pokes } = production(folder)
    writeFileSync(join(folder, 'a.mp4'), 'x')
    writeFileSync(join(folder, 'b.mp4'), 'x')
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    const nahida = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    const s1 = await p.suggest(nahida.id, { text: 'Drop the second shot', plan: { remove: ['b'] } }, { files: false })
    expect(s1).toMatchObject({ film: true, suggest: { state: 'open' } })
    p.setPlanFrom({ edit: [{ id: 'a', in_s: 0.1 }] }, { files: false, by: 'Eric' })
    expect(() => p.trySuggestion(s1.id)).toThrow(/plan changed since/)
    await p.dismissSuggestion(s1.id, 'Keep both, just shorter')
    const n = p.view('', null).notes.find(x => x.id === s1.id)!
    expect(n.suggest?.state).toBe('dismissed')
    expect(n.thread?.at(-1)).toMatchObject({ by: 'you', text: 'Keep both, just shorter' })
    expect(pokes.at(-1)?.text).toContain('Keep both, just shorter')
    // a note with no plan change only points, and can't be tried
    const s2 = await p.suggest(nahida.id, { text: 'The end card could breathe' }, { files: false })
    expect(() => p.trySuggestion(s2.id)).toThrow(/not waiting to be tried/)
  })

  it('tries a local agent’s suggestion that names a file here, and keeps nothing when the plan moved after the try', async () => {
    const folder = tmp()
    const { p } = production(folder)
    for (const f of ['a.mp4', 'b.mp4', 'a2.mp4']) writeFileSync(join(folder, f), f)
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    const claude = p.join({ kind: 'claude-code', name: 'Claude' })
    const hermes = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    // a bot elsewhere can't name a file on this computer; an agent here can, and the person can try it
    await expect(p.suggest(hermes.id, { text: 'x', plan: { edit: [{ id: 'a', file: 'a2.mp4' }] } }, { files: false })).rejects.toThrow()
    const s1 = await p.suggest(claude.id, { text: 'The second take of the opening is warmer', plan: { edit: [{ id: 'a', file: 'a2.mp4' }] } }, { files: true })
    p.trySuggestion(s1.id)
    expect(p.plan().scenes[0].file).toBe('a2.mp4')
    expect(p.view('', null).notes.find(n => n.id === s1.id)?.suggest?.stale).toBeUndefined()
    // something else changes the plan before Keep: the agent isn't told its change stands
    p.setPlanFrom({ edit: [{ id: 'b', in_s: 0.1 }] }, { files: false, by: 'Eric' })
    expect(() => p.keepSuggestion(s1.id)).toThrow(/plan changed since you tried/)
    expect(p.view('', null).notes.find(n => n.id === s1.id)?.suggest).toMatchObject({ state: 'trying', stale: true })
    // Dismiss still decides it: the plan stands as it is, and the agent hears its change may still be there
    await p.dismissSuggestion(s1.id)
    expect(p.plan().scenes.map(x => x.file)).toEqual(['a2.mp4', 'b.mp4'])
    expect(p.openNotes(claude.id).suggestion_decisions).toEqual([{ id: s1.id, text: 'The second take of the opening is warmer', decision: 'dismissed', still_in_plan: expect.stringContaining('not taken back out') }])
    // a try the plan refuses (its file went) changes nothing and stays to be decided
    const s2 = await p.suggest(claude.id, { text: 'Use the old take', plan: { edit: [{ id: 'b', file: 'a.mp4' }] } }, { files: true })
    rmSync(join(folder, 'a.mp4'))
    expect(() => p.trySuggestion(s2.id)).toThrow()
    expect(p.plan().scenes[1].file).toBe('b.mp4')
    expect(p.view('', null).notes.find(n => n.id === s2.id)?.suggest?.state).toBe('open')
  })
})

describe('an agent Studio runs', () => {
  it('drops what it said it was doing once its turn ends, and leaves other agents’ words alone', () => {
    const { p } = production(tmp())
    const claude = p.join({ kind: 'claude-code', sessionId: 'studio-claude-abc', name: 'Claude' })
    const bot = p.join({ kind: 'hermes', sessionId: 'bot-1', name: 'Nahida' })
    p.setStatus(claude.id, 'Looking at the first shot', [{ text: 'Look', state: 'now' }, { text: 'Trim', state: 'next' }])
    p.setStatus(bot.id, 'Ready')
    p.turnEnded('studio-claude-abc')
    const agents = p.view('', null).agents
    expect(agents.find(x => x.id === claude.id)).toMatchObject({ status: null })
    expect(agents.find(x => x.id === claude.id)?.steps).toBeUndefined()
    expect(agents.find(x => x.id === bot.id)?.status).toBe('Ready')
  })
})

describe('the person adds what they made elsewhere', () => {
  it('puts a dropped file on the shelf as theirs, approved, and refuses what isn’t a still, clip or sound', async () => {
    const folder = tmp()
    const { p } = production(folder)
    const out = tmp()
    writeFileSync(join(out, 'lantern_sky-final.png'), 'png')
    writeFileSync(join(out, 'notes.txt'), 'x')
    const e = await p.addOwn(join(out, 'lantern_sky-final.png'))
    expect(e).toMatchObject({ slot: 'lantern sky final', title: 'lantern sky final', by: 'Eric', mine: true, approved: true, version: 1 })
    // the Activity sheet is the person's: it says they added it, not their name as agents know it
    expect(p.view('', null).log.map(x => x.m)).toContain('You added lantern sky final v1')
    // copied into the production: the file elsewhere can go
    expect(e.file.startsWith(join(folder, '.conduit-studio'))).toBe(true)
    rmSync(join(out, 'lantern_sky-final.png'))
    expect(existsSync(e.file)).toBe(true)
    await expect(p.addOwn(join(out, 'notes.txt'))).rejects.toThrow(/stills, clips and sounds/)
    await expect(p.addOwn(e.file)).rejects.toThrow(/already Studio/)
    // a pasted picture is written, added and the scratch copy removed
    const pasted = await p.addOwnBytes('image.png', new Uint8Array([1, 2, 3]))
    expect(pasted).toMatchObject({ mine: true, approved: true, kind: 'png', bytes: 3 })
  })

  it('fills what an agent needs with the person’s file, and tells the agent at once and in its notes', async () => {
    const folder = tmp()
    const { p, pokes } = production(folder)
    const nahida = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    expect(() => p.need(nahida.id, { slot: 'Lantern sky' })).toThrow(/prompt/)
    expect(() => p.need(nahida.id, { slot: 'Lantern sky', prompt: 'x', kind: 'gif' })).toThrow(/kind/)
    const n = p.need(nahida.id, { slot: 'Lantern sky', prompt: 'A night sky full of paper lanterns, warm, soft focus', shape: '16:9' })
    // asking again for the slot updates the open ask, keeping what it leaves out
    const again = p.need(nahida.id, { slot: 'Lantern sky', prompt: 'A night sky full of paper lanterns, drifting up', kind: 'video', seconds: 4 })
    expect(again.id).toBe(n.id)
    expect(p.view('', null).needs).toEqual([expect.objectContaining({ slot: 'Lantern sky', kind: 'video', seconds: 4, prompt: 'A night sky full of paper lanterns, drifting up', by: nahida.id })])
    expect(again.shape).toBe('16:9')
    // another agent asking for the same slot shares the ask, and hears its answer too
    const furina = p.join({ kind: 'hermes', name: 'Furina', profile: 'furina' })
    expect(p.need(furina.id, { slot: 'Lantern sky', prompt: 'Lanterns over the river' }).id).toBe(n.id)
    expect(p.view('', null).needs).toHaveLength(1)
    const out = tmp()
    writeFileSync(join(out, 'gen_0042.mp4'), 'clip')
    // a file of another kind doesn't fill it
    writeFileSync(join(out, 'song.mp3'), 'sound')
    await expect(p.addOwn(join(out, 'song.mp3'), { need: n.id })).rejects.toThrow(/needs a clip/)
    expect(p.view('', null).needs[0].filled).toBeUndefined()
    const e = await p.addOwn(join(out, 'gen_0042.mp4'), { need: n.id })
    expect(e).toMatchObject({ slot: 'Lantern sky', title: 'Lantern sky', mine: true, approved: true })
    expect(p.view('', null).needs[0]).toMatchObject({ filled: e.id, by: nahida.id, also: [furina.id] })
    expect(pokes.slice(-2).map(x => x.agent).sort()).toEqual([nahida.id, furina.id].sort())
    expect(p.openNotes(furina.id).needs_answered).toEqual([{ slot: 'Lantern sky', answer: 'Eric gave it: shelf version 1, approved' }])
    expect(p.openNotes(nahida.id).needs_answered).toEqual([{ slot: 'Lantern sky', answer: 'Eric gave it: shelf version 1, approved' }])
    expect(p.openNotes(nahida.id).needs_answered).toBeUndefined()
    await expect(p.addOwn(join(out, 'gen_0042.mp4'), { need: n.id })).rejects.toThrow(/no longer needed/)
    // one the person says isn't needed is answered so
    const card = p.need(nahida.id, { slot: 'End card', prompt: 'Conduit logo on black' })
    p.dropNeed(card.id)
    expect(p.openNotes(nahida.id).needs_answered).toEqual([{ slot: 'End card', answer: 'not needed' }])
  })

  it('plans shots with camera and length, ties prompts to a shot, and keeps the prompts the person rewrote', async () => {
    const folder = tmp()
    const { p } = production(folder)
    const nahida = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    p.setBoardFrom([{ id: 'carriage', title: 'Inside the carriage', camera: 'Wide, slow push in', seconds: 2.4 }], 'Nahida')
    expect(p.board()).toEqual([{ id: 'carriage', title: 'Inside the carriage', camera: 'Wide, slow push in', seconds: 2.4, by: 'Nahida' }])
    // too long, or a length that isn't one, is refused saying which
    expect(() => p.setBoardFrom([{ id: 'a', title: 'A', camera: 'c'.repeat(121) }], 'Nahida')).toThrow(/camera at most 120/)
    expect(() => p.setBoardFrom([{ id: 'a', title: 'A', seconds: 0 }], 'Nahida')).toThrow(/seconds is how long it runs/)
    expect(() => p.setBoardFrom([{ id: 'a', title: 'A', seconds: '2' }], 'Nahida')).toThrow(/seconds/)
    // a prompt names its shot, which must be on the Board
    expect(() => p.need(nahida.id, { slot: 'Carriage still', prompt: 'x', beat: 'nope' })).toThrow(/no shot called nope/)
    const n = p.need(nahida.id, { slot: 'Carriage still', prompt: 'Empty train carriage at dusk, city sliding past', beat: 'carriage', tool: 'Midjourney' })
    expect(n).toMatchObject({ beat: 'carriage', tool: 'Midjourney' })
    // asking again with another prompt keeps the one it replaces; left out, the shot and the tool stay
    const again = p.need(nahida.id, { slot: 'Carriage still', prompt: 'Empty train carriage at dusk, warm light' })
    expect(again).toMatchObject({ id: n.id, beat: 'carriage', prompt: 'Empty train carriage at dusk, warm light', earlier: [expect.objectContaining({ prompt: 'Empty train carriage at dusk, city sliding past', by: nahida.id })] })
    expect(again.tool).toBe('Midjourney')
    // the person rewrites it before making it: kept too, and theirs now
    expect(() => p.editNeed(n.id, '  ')).toThrow(/Write the prompt/)
    expect(() => p.editNeed(n.id, 'p'.repeat(4001))).toThrow(/at most 4000/)
    p.editNeed(n.id, 'Empty train carriage at dusk, warm light, 35mm grain')
    expect(p.view('', null).needs[0]).toMatchObject({ prompt: 'Empty train carriage at dusk, warm light, 35mm grain', promptBy: 'you' })
    expect(p.view('', null).needs[0].earlier?.map(x => x.by)).toEqual([nahida.id, nahida.id])
    expect(p.view('', null).log.map(x => x.m)).toContain('You changed the prompt for Carriage still')
    // the file they give carries the prompt it was made from, and the agent hears it was the person's
    const out = tmp()
    writeFileSync(join(out, 'carriage.png'), 'png')
    const e = await p.addOwn(join(out, 'carriage.png'), { need: n.id })
    expect(e.prompt).toBe('Empty train carriage at dusk, warm light, 35mm grain')
    expect(p.view('', null).changes.find(c => c.asset?.id === e.id)?.text).toBe('Here is Carriage still, the one you needed, made from the prompt as Eric changed it: “Empty train carriage at dusk, warm light, 35mm grain”. Use it.')
    expect(p.openNotes(nahida.id).needs_answered).toEqual([{ slot: 'Carriage still', answer: 'Eric gave it: shelf version 1, approved, made from the prompt as Eric changed it: “Empty train carriage at dusk, warm light, 35mm grain”' }])
    expect(() => p.editNeed(n.id, 'later')).toThrow(/no longer needed/)
    // an agent's own version keeps the prompt it was made from
    writeFileSync(join(out, 'sky.png'), 'sky')
    expect(p.publish('Nahida', join(out, 'sky.png'), { title: 'Sky', prompt: 'A dusk sky', tool: 'Flux' })).toMatchObject({ prompt: 'A dusk sky', tool: 'Flux' })
    expect(() => p.publish('Nahida', join(out, 'sky.png'), { title: 'Sky 2', prompt: 'p'.repeat(4001) })).toThrow(/prompt is at most 4000/)
    // the same file again with a prompt it didn't have keeps the prompt on that version
    writeFileSync(join(out, 'moon.png'), 'moon')
    p.publish('Nahida', join(out, 'moon.png'), { title: 'Moon' })
    expect(p.publish('Nahida', join(out, 'moon.png'), { title: 'Moon', prompt: 'A pale moon', tool: 'Flux' })).toMatchObject({ unchanged: true, prompt: 'A pale moon', tool: 'Flux' })
    // and the tool alone, when the prompt was there already, is kept too; neither replaces one it had
    writeFileSync(join(out, 'star.png'), 'star')
    p.publish('Nahida', join(out, 'star.png'), { title: 'Star', prompt: 'A star' })
    expect(p.publish('Nahida', join(out, 'star.png'), { title: 'Star', prompt: 'A star', tool: 'Flux' })).toMatchObject({ unchanged: true, prompt: 'A star', tool: 'Flux' })
    expect(p.publish('Nahida', join(out, 'star.png'), { title: 'Star', prompt: 'Another', tool: 'Imagen' })).toMatchObject({ prompt: 'A star', tool: 'Flux' })
  })

  it('adds what lands in the Inbox folder once it stops changing, and moves it to Added', async () => {
    const folder = tmp()
    const { p } = production(folder)
    const inbox = p.inbox()
    writeFileSync(join(inbox, 'storyboard 3.jpg'), 'jpg')
    writeFileSync(join(inbox, 'readme.txt'), 'x')
    const old = new Date(Date.now() - 10_000)
    utimesSync(join(inbox, 'storyboard 3.jpg'), old, old)
    p.importInbox()
    for (let i = 0; i < 50 && !existsSync(join(inbox, 'Added', 'storyboard 3.jpg')); i++) await new Promise(r => setTimeout(r, 20))
    expect(p.view('', null).shelf).toEqual([expect.objectContaining({ title: 'storyboard 3', mine: true })])
    expect(readdirSync(inbox).sort()).toEqual(['Added', 'readme.txt'])
    // its clips aren't footage of the film
    writeFileSync(join(inbox, 'take.mp4'), 'x')
    p.rescan()
    expect(p.view('', null).sources.map(s => s.file)).not.toContain('Inbox/take.mp4')
  })

  it('leaves a file the shelf refused in the Inbox, and tries it again only once it changes', async () => {
    const folder = tmp()
    const { p } = production(folder)
    const inbox = p.inbox()
    const f = join(inbox, 'huge.mp4')
    writeFileSync(f, 'x')
    const old = new Date(Date.now() - 10_000)
    utimesSync(f, old, old)
    const add = vi.spyOn(p, 'addOwn').mockRejectedValue(new Error('That file is too large for the shelf.'))
    const said = () => p.view('', null).log.filter(l => l.m.includes("couldn't add huge.mp4"))
    p.importInbox()
    for (let i = 0; i < 50 && !said().length; i++) await new Promise(r => setTimeout(r, 20))
    p.importInbox()
    p.importInbox()
    await new Promise(r => setTimeout(r, 30))
    expect(add).toHaveBeenCalledTimes(1)
    expect(said()).toHaveLength(1)
    expect(existsSync(f)).toBe(true)
    // the person replaced it: tried again
    const older = new Date(Date.now() - 5_000)
    utimesSync(f, older, older)
    p.importInbox()
    expect(add).toHaveBeenCalledTimes(2)
    await new Promise(r => setTimeout(r, 30))
    // a file another app held for a moment is tried again on the next scan
    const busy = Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
    const oldest = new Date(Date.now() - 8_000)
    utimesSync(f, oldest, oldest)
    add.mockRejectedValue(busy)
    p.importInbox()
    await new Promise(r => setTimeout(r, 30))
    p.importInbox()
    expect(add).toHaveBeenCalledTimes(4)
  })
})

describe('a Cut whose sources change while it is built', () => {
  it('runs the build asked for meanwhile when the one under way fails, and stops at a failure nothing followed', async () => {
    const { p } = production()
    let builds = 0
    ;(p as any).rebuildOnce = async () => {
      builds++
      await Promise.resolve()
      if (builds > 1) return
      void p.rebuild('working') // the changed sound was seen while this build ran
      throw new Error('Sound sources changed while they were read. Try again.')
    }
    await p.rebuild('working')
    expect(builds).toBe(2)
    ;(p as any).rebuildOnce = async () => (builds++, Promise.reject(new Error('no sound')))
    await expect(p.rebuild('working')).rejects.toThrow('no sound')
    expect(builds).toBe(3)
  })
})

describe('shelf clips show a still, not a player', () => {
  it.skipIf(!hasFfmpeg)('is waited for when the film closes, and one still queued then is never made', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    for (const [name, color] of [['a', 'red'], ['b', 'blue']]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, name + '.mp4')])
    const rel = (f: string) => f.slice(p.data.length + 1).replace(/\\/g, '/')
    const made = ['a', 'b'].map(n => p.publish('Nahida', join(folder, n + '.mp4'), { title: n })).map(e => p.shelfStill(rel(e.file)))
    const ended: (string | null)[] = []
    made.forEach(m => void m.then(x => ended.push(x)))
    await new Promise(r => setTimeout(r, 5))
    p.close()
    await p.settled()
    expect(ended).toHaveLength(2)
    expect(ended[1]).toBeNull()
  })

  it.skipIf(!hasFfmpeg)('makes one still per clip version, serves it with the key, and none for a still, a stranger or a shorter clip it can\'t seek', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'take.mp4')])
    // a 0.2 s card: half a second in is past its end, so its first frame is the still
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24', '-t', '0.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'card.mp4')])
    writeFileSync(join(folder, 'sky.png'), PNG)
    const take = p.publish('Nahida', join(folder, 'take.mp4'), { title: 'Take' })
    const card = p.publish('Nahida', join(folder, 'card.mp4'), { title: 'Card' })
    const sky = p.publish('Nahida', join(folder, 'sky.png'), { title: 'Sky' })
    const rel = (f: string) => f.slice(p.data.length + 1).replace(/\\/g, '/')
    const [a, b] = await Promise.all([p.shelfStill(rel(take.file)), p.shelfStill(rel(take.file))])
    expect(a).toBe(b)
    expect(a && statSync(a).size).toBeGreaterThan(0)
    expect(a!.startsWith(join(p.data, 'stills'))).toBe(true)
    expect(await p.shelfStill(rel(card.file))).toMatch(/\.jpg$/)
    expect(await p.shelfStill(rel(sky.file))).toBeNull()
    // a clip in the data folder that isn't on the shelf (a render) gets none
    mkdirSync(join(p.data, 'renders'), { recursive: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(p.data, 'renders', 'r.mp4')])
    expect(await p.shelfStill('renders/r.mp4')).toBeNull()
    expect(await p.shelfStill('../take.mp4')).toBeNull()

    const server = new StudioServer({ byId: (id: string) => (id === p.id ? p : undefined) } as unknown as StudioHub)
    await server.start([join(tmp(), 'endpoint.json')])
    try {
      const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`)
      const ok = await get(`/p/${p.id}/still/${rel(take.file)}?k=${server.key}`)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('content-type')).toBe('image/jpeg')
      expect((await get(`/p/${p.id}/still/${rel(take.file)}`)).status).toBe(401)
      expect((await get(`/p/${p.id}/still/${rel(sky.file)}?k=${server.key}`)).status).toBe(404)
      expect((await get(`/p/nope/still/${rel(take.file)}?k=${server.key}`)).status).toBe(404)
    } finally {
      server.stop()
    }
  })

  it('addresses a still beside the file on this computer, and none for a film on the Hermes host', () => {
    const here = { folder: 'C:\\films\\promo', files: 'http://127.0.0.1:9/p/x/file?k=abc' }
    expect(studioStillUrl(here, 'C:\\films\\promo\\.conduit-studio\\shelf\\a b.mp4')).toBe('http://127.0.0.1:9/p/x/still/shelf/a%20b.mp4?k=abc')
    expect(studioStillUrl({ ...here, files: 'http://127.0.0.1:9/h/x/file?k=abc' }, 'C:\\films\\promo\\.conduit-studio\\shelf\\a.mp4')).toBeNull()
    expect(studioStillUrl(here, null)).toBeNull()
  })
})

describe('clip scenes', () => {
  it('adds clips in order with ids from their names, and music', () => {
    const folder = tmp()
    const { p } = production(folder)
    mkdirSync(join(folder, 'clips'))
    for (const n of ['clip13_1_prob4.mp4', 'clip14 final.mov', 'notes.txt']) writeFileSync(join(folder, 'clips', n), n)
    const outside = join(tmp(), 'clip13_1_prob4.mp4')
    writeFileSync(outside, 'x')
    expect(p.addClips([join(folder, 'clips', 'clip13_1_prob4.mp4'), join(folder, 'clips', 'clip14 final.mov'), join(folder, 'clips', 'notes.txt'), outside])).toEqual(['clip13_1_prob4', 'clip14-final', 'clip13_1_prob4-2'])
    const plan = p.plan()
    expect(plan.scenes.map(x => x.file)).toEqual(['clips/clip13_1_prob4.mp4', 'clips/clip14 final.mov', outside])
    writeFileSync(join(folder, 'song.mp3'), 'la')
    p.setMusic(join(folder, 'song.mp3'))
    expect(p.plan().music).toBe('song.mp3')
  })

  it('gives a regenerated clip a new version, plays it from its own page, and leaves code scenes alone', async () => {
    const folder = tmp()
    const { p } = production(folder)
    // a clip is read in chunks; its version comes when the read ends
    const read = async (h?: string) => {
      for (let i = 0; i < 50 && (!p.view('', null).scenes.shot?.hash || p.view('', null).scenes.shot.hash === h); i++) await new Promise(r => setTimeout(r, 20))
    }
    mkdirSync(join(folder, 'scenes'))
    writeFileSync(join(folder, 'scenes', 'intro.tsx'), 'code')
    writeFileSync(join(folder, 'a.mp4'), 'take 1')
    p.setPlan({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'intro' }, { id: 'shot', file: 'a.mp4' }], music: null })
    await read()
    const before = structuredClone(p.view('', null).scenes)
    expect(before.shot.version).toBe(1)
    writeFileSync(join(folder, 'b.mp4'), 'take 2')
    p.setPlan({ ...p.plan(), scenes: [{ id: 'intro' }, { id: 'shot', file: 'b.mp4' }] })
    p.setStage({ scene: 'shot' })
    await read(before.shot.hash)
    // the first version was never rendered, so it takes the new file; the next change is version 2
    const second = p.view('', null).scenes.shot.hash
    writeFileSync(join(folder, 'b.mp4'), 'take 3!')
    p.rescan()
    await read(second)
    const after = p.view('', null)
    expect(after.scenes.intro.hash).toBe(before.intro.hash)
    expect(after.scenes.shot.hash).not.toBe(before.shot.hash)
    expect(after.scenes.shot.hash).not.toBe(second)
    expect(after.sceneUrl).toBe(`http://127.0.0.1:1/p/${p.id}/clip/shot?k=key&v=${after.scenes.shot.hash}`)
    expect(after.page).toContain('5173')
  })

  it('renders a swapped clip only once its new file is read, under the new version', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    writeFileSync(join(folder, 'a.mp4'), 'take 1')
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    const a = p.view('', null).scenes.shot.hash
    for (let i = 0; i < 100 && p.view('', null).rendering; i++) await new Promise(r => setTimeout(r, 20))
    writeFileSync(join(folder, 'b.mp4'), 'take 2, longer')
    p.setPlan({ ...p.plan(), scenes: [{ id: 'shot', file: 'b.mp4' }] })
    // the old version still stands while b.mp4 is read, and nothing renders under it
    expect(p.view('', null).rendering).toBeNull()
    expect(p.view('', null).queue).not.toContain('shot')
    for (let i = 0; i < 50 && p.view('', null).scenes.shot.hash === a; i++) await new Promise(r => setTimeout(r, 20))
    expect(p.view('', null).scenes.shot.hash).not.toBe(a)
  })

  it.skipIf(!hasFfmpeg)('names a Cut range by the clip it is mostly in, with each clip\'s file and seconds', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    for (const [f, c] of [['a.mp4', 'red'], ['b.mp4', 'blue']]) execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${c}:s=320x180:r=24`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, f)])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4', xfadeIn: { value: 6, rate: 30 } }], music: null })
    for (let i = 0; i < 150 && !(p.view('', null).cuts.working?.items.length === 2 && p.view('', null).cuts.working?.file); i++) await new Promise(r => setTimeout(r, 100))
    const w = p.view('', null).cuts.working!
    const b0 = w.starts![1]
    const a = p.join({ kind: 'mcp', name: 'Tester' })
    // two frames of a's tail, then well into b
    await p.addChange({ where: 'cut', cut: 'working', range: [b0 - 2, b0 + 20], text: 'Longer here', now: true, to: a.id })
    const n = p.openNotes(a.id).notes[0] as Record<string, any>
    expect(n.scene).toBe('b')
    expect(n.clip_file).toBe(join(folder, 'b.mp4'))
    expect(n.scene_ranges.map((r: any) => r.clip_file)).toEqual([join(folder, 'a.mp4'), join(folder, 'b.mp4')])
    expect(n.scene_ranges[1].clip_from_s).toBe(+(n.scene_ranges[1].from_frame / 30).toFixed(3))
  }, 30_000)

  it.skipIf(!hasFfmpeg)('gives Home a poster from the middle of the first shot and a glance at what the production holds', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    expect(glanceOf(folder)).toBeNull()
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    const pic = join(folder, DATA_DIR, POSTER)
    for (let i = 0; i < 200 && !(p.view('', null).cuts.working?.items.length === 2 && existsSync(pic)); i++) await new Promise(r => setTimeout(r, 100))
    // 640 wide, and red: the first shot's middle, not the blue second shot
    expect(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', pic], { encoding: 'utf8' }).trim()).toBe('640,360')
    const px = execFileSync('ffmpeg', ['-v', 'error', '-i', pic, '-vf', 'format=rgb24,crop=1:1:320:180', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])
    expect(px[0]).toBeGreaterThan(180)
    expect(px[2]).toBeLessThan(80)
    await p.addChange({ where: 'cut', cut: 'working', range: [10, 20], text: 'Warmer' })
    await new Promise(r => setTimeout(r, 80))
    const g = glanceOf(folder)!
    expect(g).toMatchObject({ shots: 2, approved: 0, drafts: 1, passes: 0 })
    expect(g.seconds).toBeCloseTo(3, 1)
    expect(g.poster).toBe(statSync(pic).mtimeMs)
  }, 40_000)

  it.skipIf(!hasFfmpeg)('makes each render a filmstrip the strips draw from, and the approved cut from the working one in one step', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    // 2 s at 30 fps: a tile every 8 frames (about four a second)
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    const stripped = () => Object.values(p.view('', null).scenes).filter(sc => sc.renders.at(-1)?.strip).length
    for (let i = 0; i < 200 && !(stripped() === 2 && p.view('', null).cuts.working?.items.length === 2); i++) await new Promise(r => setTimeout(r, 100))
    const a = p.view('', null).scenes.a.renders.at(-1)!
    expect(a.strip).toEqual({ every: 8, count: 8 })
    expect(existsSync(stripOf(a.file))).toBe(true)
    // one row of 128×72 tiles
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', stripOf(a.file)]).toString().trim()
    expect(probe).toBe(`${8 * STRIP_W},${STRIP_H}`)
    // Approve cut approves every shot as the window shows the Working Cut, once: a newer one made while the person
    // watched (here, a only) waits behind Load, and approving what they watched approves both shots they saw
    const seen = p.view('', null).cuts.working!
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 200 && p.view('', null).cuts.working?.items.length !== 1; i++) await new Promise(r => setTimeout(r, 100))
    expect(p.approveCut(seen.key)).toBe(2)
    const v = p.view('', null)
    expect(seen.items.every(it => v.scenes[it.id].approved === it.hash)).toBe(true)
    expect(p.approveCut()).toBe(0)
    // a cut the window names that Studio no longer keeps is refused, never swapped for the newer one
    expect(() => p.approveCut('0123456789ab')).toThrow(/gone/)
    // and the shots a kept cut shows stay when newer renders of them push past the last four
    const sc = (p as any).s.scenes.b
    const held = seen.items.find(it => it.id === 'b')!.hash
    sc.approved = null
    sc.renders = [sc.renders.find((r: any) => r.hash === held), ...[1, 2, 3, 4].map(n => ({ ...sc.renders[0], hash: `newer${n}`, file: join(folder, `newer${n}.mp4`) }))]
    ;(p as any).prune(sc)
    expect(sc.renders.some((r: any) => r.hash === held)).toBe(true)
  }, 40_000)

  it.skipIf(!hasFfmpeg)('names the sounds a range of the sound lane covers, placed as the Cut plays them', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=0.5', '-y', join(folder, 'door.wav')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=d=3:a=0.05', '-y', join(folder, 'room.wav')])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null, audio: [{ id: 'room', file: 'room.wav' }, { id: 'door', file: 'door.wav', scene: 'b', at: 0.2 }] })
    for (let i = 0; i < 300 && !(p.view('', null).cuts.working?.items.length === 2 && p.view('', null).cuts.working?.file); i++) await new Promise(r => setTimeout(r, 100))
    await p.probeSources()
    const w = p.view('', null).cuts.working!
    const b0 = w.starts![1]
    // a range late in shot b: the room tone has ended (3 s into a 3 s Cut), the door plays from b's start + 0.2 s
    const at = b0 + 9
    const ch = await p.addChange({ where: 'cut', cut: 'working', cutKey: w.key, range: [at, at + 3], track: 'sound', kind: 'change', text: 'softer door' })
    expect(ch.track).toBe('sound')
    expect(ch.sounds).toEqual([
      { id: 'room', file: 'room.wav', from_s: 0, to_s: 3 },
      { id: 'door', file: 'door.wav', from_s: +((b0 + 6) / 30).toFixed(3), to_s: +((b0 + 21) / 30).toFixed(3) }
    ])
    expect(describeAnchor(ch)).toContain('the sounds room, door at')
    const a = p.join({ kind: 'mcp', name: 'Tester' })
    await p.addChange({ where: 'cut', cut: 'working', cutKey: w.key, range: [0, 3], track: 'sound', kind: 'change', text: 'quieter room', now: true, to: a.id })
    const n = p.openNotes(a.id).notes[0] as Record<string, any>
    expect(n.sounds).toEqual([{ id: 'room', file: 'room.wav', from_s: 0, to_s: 3 }])
  }, 40_000)

  it.skipIf(!hasFfmpeg)('anchors a mark, a join and a whole-film note to the Working Cut the window shows, and draws the mark on its frame', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.items.length !== 2; i++) await new Promise(r => setTimeout(r, 100))
    const first = p.view('', null).cuts.working!
    // what the window draws, at the Cut's own size: transparent, but for a gold box where the person marked
    const [W, H] = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', first.file!]).toString().trim().split(',').map(Number)
    const k = W / 320
    const over = join(folder, 'over.png')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=0xe0ab47:s=${40 * k}x${40 * k},format=rgba,pad=${W}:${H}:${100 * k}:${50 * k}:color=black@0`, '-frames:v', '1', '-y', over])
    const mark = { tool: 'region' as const, pts: [[100 * k, 50 * k], [140 * k, 90 * k]], w: W, h: H }
    const ch = await p.addChange({ where: 'cut', cut: 'working', cutKey: first.key, frame: 10, kind: 'change', text: 'brighter here', mark, overlay: readFileSync(over).toString('base64') })
    expect(ch.mark).toEqual(mark)
    expect(ch.cutFrames).toEqual([10, 10])
    expect(describeAnchor(ch)).toContain(`the region ${40 * k}×${40 * k} at ${100 * k},${50 * k} on the frame at 0.33 s`)
    const px = (file: string, x: number, y: number) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])]
    const gold = px(ch.frame!, 120 * k, 70 * k)
    expect(Math.abs(gold[0] - 0xe0) + Math.abs(gold[1] - 0xab) + Math.abs(gold[2] - 0x47)).toBeLessThan(30)
    expect(px(ch.frame!, 10, 10).every(c => c < 30)).toBe(true)
    // a mark the window can't describe is left out, and a picture that isn't a PNG leaves the frame as it was
    const bad = await p.addChange({ where: 'cut', cut: 'working', frame: 12, kind: 'change', text: 'x', mark: { tool: 'lasso', pts: [[1, 1]], w: W, h: H }, overlay: 'bm90IGEgcG5n' })
    expect(bad.mark).toBeUndefined()
    expect(px(bad.frame!, 120 * k, 70 * k).every(c => c < 30)).toBe(true)
    // a join: a few frames either side of where the shot after it starts, both shots named
    const j = await p.addChange({ where: 'cut', cut: 'working', join: 1, kind: 'change', text: 'crossfade here' })
    expect(j.join).toEqual(['a', 'b'])
    expect(j.cutFrames).toEqual([57, 63])
    expect(j.sceneParts!.map(x => x.scene)).toEqual(['a', 'b'])
    expect(describeAnchor(j)).toMatch(/^the join from a into b, /)
    // the whole film
    const f = await p.addChange({ where: 'film', kind: 'change', text: 'warmer overall' })
    expect(f).toMatchObject({ film: true, cut: 'working', cutKey: first.key, cutVersion: first.version })
    expect(describeAnchor(f)).toBe(`the whole film (the Working Cut, version ${first.version})`)
    // a newer Working Cut (the shots swapped) doesn't move what the person saw on the one still shown
    p.setPlan({ page: null, scenes: [{ id: 'b', file: 'b.mp4' }, { id: 'a', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.items[0]?.id !== 'b'; i++) await new Promise(r => setTimeout(r, 100))
    const seen = await p.addChange({ where: 'cut', cut: 'working', cutKey: first.key, frame: 70, kind: 'change', text: 'on the blue' })
    expect(seen.cutKey).toBe(first.key)
    // each Working Cut has its own number, and a note says the one the person was watching, not the newest
    const newer = p.view('', null).cuts.working!
    expect(newer.version).toBeGreaterThan(first.version!)
    expect(seen.cutVersion).toBe(first.version)
    expect(describeAnchor(seen)).toContain(`of the Working Cut, version ${first.version} (`)
    const agent = p.join({ kind: 'mcp', name: 'Tester' })
    await p.submit([seen.id], agent.id)
    const told = p.openNotes(agent.id) as { working_cut_version?: number; notes: { cut_version?: number }[] }
    expect(told.working_cut_version).toBe(newer.version)
    expect(told.notes[0].cut_version).toBe(first.version)
    expect(await p.framesFor({ at_s: 0 })).toMatchObject({ cut: 'the Working Cut', cut_version: newer.version })
    // the first order back is the first cut back, under its own number, and approved it's still that version
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }], music: null })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.key !== first.key; i++) await new Promise(r => setTimeout(r, 100))
    expect(p.view('', null).cuts.working?.version).toBe(first.version)
    p.approveCut(first.key)
    for (let i = 0; i < 300 && p.view('', null).cuts.approved?.key !== first.key; i++) await new Promise(r => setTimeout(r, 100))
    expect(p.view('', null).cuts.approved?.version).toBe(first.version)
    p.setPlan({ page: null, scenes: [{ id: 'b', file: 'b.mp4' }, { id: 'a', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.items[0]?.id !== 'b'; i++) await new Promise(r => setTimeout(r, 100))
    expect(seen.sceneParts).toEqual([expect.objectContaining({ scene: 'b', from_frame: 10, to_frame: 10 })])
    const now = await p.addChange({ where: 'cut', cut: 'working', frame: 70, kind: 'change', text: 'on the newest' })
    expect(now.sceneParts![0].scene).toBe('a')
  }, 60_000)

  it.skipIf(!hasFfmpeg)('keeps the cut a batch was sent on and the cut once the agent closed it, as passes to compare', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'smptebars=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.items.length !== 2; i++) await new Promise(r => setTimeout(r, 100))
    const sentOn = p.view('', null).cuts.working!.key
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.addChange({ where: 'film', kind: 'change', text: 'Bars first' })
    await p.submit(null, a.id)
    expect(p.view('', null).passes).toEqual([expect.objectContaining({ auto: 'before', batch: 'B-1', key: sentOn })])
    // the agent changes the plan, then closes the note while the new cut is still being made
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'b', file: 'b.mp4' }, { id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Claude' })
    await p.ack(a.id, 'N-1', 'Bars first now')
    for (let i = 0; i < 300 && p.view('', null).passes.length < 2; i++) await new Promise(r => setTimeout(r, 100))
    const [before, after] = p.view('', null).passes
    expect(after).toMatchObject({ auto: 'after', batch: 'B-1' })
    expect(after.items[0].id).toBe('b')
    expect(after.key).not.toBe(before.key)
    // a batch on the same cut with nothing changed on the picture adds no pass
    await p.addChange({ where: 'film', kind: 'change', text: 'Is the end right?' })
    await p.submit(null, a.id)
    await p.ack(a.id, 'N-2', 'Yes, nothing to change')
    await settle()
    expect(p.view('', null).passes).toHaveLength(2)
    // that batch was sent on the "after" cut, which stands as its "before"
    expect(passBefore(p.view('', null).passes, 'B-2')?.id).toBe(after.id)
    // a question sent on the cut on screen while a change made before it is still being made: the agent answers and
    // changes nothing, so no after (the cut that lands meanwhile shows the earlier change, not this answer)
    const shown = p.view('', null).cuts.working!.key
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Claude' })
    await p.addChange({ where: 'film', kind: 'change', text: 'Why the bars?', now: true, to: a.id, cutKey: shown })
    await p.ack(a.id, 'N-3', 'They set the mood')
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.key === shown; i++) await new Promise(r => setTimeout(r, 100))
    await settle()
    expect(passBefore(p.view('', null).passes, 'B-3')?.key).toBe(shown)
    expect(passAfter(p.view('', null).passes, 'B-3')).toBeUndefined()
  }, 60_000)

  it.skipIf(!hasFfmpeg)('keeps the cut the person was watching as the before, a new after when a closed note reopens, and one after for batches closed on the same cut', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'smptebars=s=320x180:r=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'b.mp4')])
    const plan = async (ids: string[]) => {
      const was = p.view('', null).cuts.working?.key
      p.setPlanFrom({ rate: 24, scenes: ids.map(id => ({ id, file: id === 'b' ? 'b.mp4' : 'a.mp4' })) }, { files: true, by: 'Claude' })
      for (let i = 0; i < 300 && (p.view('', null).cuts.working?.key === was || p.view('', null).cuts.working?.items.length !== ids.length); i++) await new Promise(r => setTimeout(r, 100))
      return p.view('', null).cuts.working!.key!
    }
    const settled = async (n: number) => {
      for (let i = 0; i < 300 && p.view('', null).passes.length < n; i++) await new Promise(r => setTimeout(r, 100))
    }
    const k1 = await plan(['a', 'b'])
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    // the change is made on K1; a newer cut lands before it goes out
    await p.addChange({ where: 'film', kind: 'change', text: 'Bars first' })
    const k2 = await plan(['b', 'a'])
    expect(k2).not.toBe(k1)
    await p.submit(null, a.id)
    expect(passBefore(p.view('', null).passes, 'B-1')?.key).toBe(k1)
    const k3 = await plan(['b'])
    await p.ack(a.id, 'N-1', 'Bars only')
    await settled(2)
    expect(passAfter(p.view('', null).passes, 'B-1')?.key).toBe(k3)
    // the person answers on the closed note: once the agent closes it again, the newer cut is its after
    await p.answerNote('N-1', 'Put the test card back after the bars')
    const k4 = await plan(['b', 'c'])
    await p.ack(a.id, 'N-1', 'Test card after the bars')
    await settled(3)
    expect(passAfter(p.view('', null).passes, 'B-1')?.key).toBe(k4)
    // two batches sent on one cut and closed on the same new one share its after
    await p.addChange({ where: 'film', kind: 'change', text: 'Shorter' })
    await p.submit(null, a.id)
    await p.addChange({ where: 'film', kind: 'change', text: 'Test card first' })
    await p.submit(null, a.id)
    const k5 = await plan(['c'])
    await p.ack(a.id, 'N-2', 'Shorter')
    await p.ack(a.id, 'N-3', 'Test card only')
    await settled(4)
    await settle()
    expect(passAfter(p.view('', null).passes, 'B-2')?.key).toBe(k5)
    expect(passAfter(p.view('', null).passes, 'B-3')?.key).toBe(k5)
    expect(p.view('', null).passes.filter(x => x.key === k5)).toHaveLength(1)
    // a Talk note sent now while a newer cut waits behind the one on screen: the one on screen is the before
    const k6 = await plan(['a'])
    await p.addChange({ where: 'film', kind: 'change', text: 'Back to the test card?', now: true, to: a.id, cutKey: k5 })
    expect(passBefore(p.view('', null).passes, 'B-4')?.key).toBe(k5)
    expect(k6).not.toBe(k5)
    // once newer cuts push K5 out of the ones Studio remembers, its kept pass is still the before of a note made on it
    for (const ids of [['a', 'c'], ['c', 'a'], ['c', 'b'], ['a', 'b', 'c'], ['c', 'b', 'a'], ['b', 'a', 'c'], ['b', 'c', 'a']]) await plan(ids)
    await p.addChange({ where: 'film', kind: 'change', text: 'Was the test card better?', now: true, to: a.id, cutKey: k5 })
    expect(p.view('', null).notes.find(n => n.text === 'Was the test card better?')?.cutKey).toBe(k5)
    expect(passBefore(p.view('', null).passes, 'B-5')?.key).toBe(k5)
    // a cut that's gone and was never kept: the note keeps its key and has no before, never the newest cut as a stand-in
    await p.addChange({ where: 'film', kind: 'change', text: 'And the very first version?', now: true, to: a.id, cutKey: 'gone-cut' })
    expect(p.view('', null).notes.find(n => n.text === 'And the very first version?')?.cutKey).toBe('gone-cut')
    expect(passBefore(p.view('', null).passes, 'B-6')).toBeUndefined()
    // and with no before there is nothing for an after to compare with: closing it on a newer cut keeps no pass,
    // rather than an orphan "after" that takes one of the twenty auto-pass slots
    const n6 = p.view('', null).notes.find(n => n.batch === 'B-6')!
    await plan(['c', 'b'])
    await p.ack(a.id, n6.id, 'The first version stands')
    await new Promise(r => setTimeout(r, 300))
    expect(passAfter(p.view('', null).passes, 'B-6')).toBeUndefined()
    expect(p.view('', null).passes.some(x => x.batch === 'B-6')).toBe(false)
    // the person answers on that closed note and the agent closes it again on a newer cut: still no after, since the
    // answer path must not resurrect one for a batch with no before either
    await p.answerNote(n6.id, 'Keep it as it was')
    // the film changes while the note is open: an after queued for it now would compare against a cut it never had
    await plan(['b'])
    await p.ack(a.id, n6.id, 'As it was')
    // a further cut built after the close gives a queued after its chance to land
    await plan(['a', 'c'])
    await new Promise(r => setTimeout(r, 800))
    expect(p.view('', null).passes.some(x => x.batch === 'B-6' || x.afterFor?.includes('B-6'))).toBe(false)
  }, 180_000)

  it.skipIf(!hasFfmpeg)('finds the music\'s beats once, and says how far each cut is from the nearest one', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    // a click every half second (120 BPM), starting a quarter second in
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', "aevalsrc='if(gte(t,0.25)*lt(mod(t-0.25,0.5),0.02),sin(2*PI*900*t)*exp(-mod(t-0.25,0.5)*200),0)':s=44100:d=8", '-y', join(folder, 'click.wav')])
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4', out_s: 1.3 }, { id: 'b', file: 'a.mp4', in_s: 0.2, out_s: 1.6 }], music: 'click.wav', musicIn: 0.25 }, { files: true, by: 'Tester' })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.items.length !== 2; i++) await new Promise(r => setTimeout(r, 100))
    const r = (await p.rhythmView({}, { files: true })) as { bpm: number; steadiness: number; beats_s: number[]; cuts: { before: string; after: string; at_s: number; beat_s: number; off_s: number; off_frames: number }[] }
    expect(Math.abs(r.bpm - 120)).toBeLessThan(1.5)
    expect(r.steadiness).toBeGreaterThan(0.3)
    // the song is cut in at its first click, so the Cut's beats fall on its half seconds
    for (const t of r.beats_s) expect(Math.abs(t - Math.round(t * 2) / 2)).toBeLessThan(0.03)
    expect(r.cuts).toHaveLength(1)
    expect(r.cuts[0]).toMatchObject({ before: 'a', after: 'b' })
    expect(r.cuts[0].at_s).toBeCloseTo(1.292, 2)
    expect(Math.abs(r.cuts[0].beat_s - 1.5)).toBeLessThan(0.03)
    expect(r.cuts[0].off_frames).toBe(Math.round(r.cuts[0].off_s * 24))
    // found once: kept in the production's beats folder
    expect(readdirSync(join(folder, '.conduit-studio', 'beats'))).toHaveLength(1)
    const own = (await p.rhythmView({ source: 'click.wav', to_s: 2 }, { files: true })) as { beats_s: number[] }
    expect(own.beats_s[0]).toBeCloseTo(0.25, 1)
    // a stretch further in reads from there, in the file's own seconds
    const later = (await p.rhythmView({ source: 'click.wav', from_s: 4, to_s: 7 }, { files: true })) as { beats_s: number[] }
    expect(later.beats_s[0]).toBeGreaterThanOrEqual(4)
    for (const t of later.beats_s) expect(Math.abs(t - 0.25 - Math.round((t - 0.25) * 2) / 2)).toBeLessThan(0.03)
    const lane = await p.rhythmFrames()
    expect(lane.beats.slice(0, 2).map(f => Math.round(f / 12))).toEqual([0, 1])
    // a pass keeps its own rate and cut-in: after the plan moves to 30 fps its beats still count at 24
    const pass = p.savePass('at 24')!
    p.setPlanFrom({ rate: 30, scenes: [{ id: 'a', file: 'a.mp4', out_s: 1.3 }, { id: 'b', file: 'a.mp4', in_s: 0.2, out_s: 1.6 }], music: 'click.wav', musicIn: 0.25 }, { files: true, by: 'Tester' })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.fps !== 30; i++) await new Promise(r => setTimeout(r, 100))
    expect((await p.rhythmFrames(pass.id)).beats.slice(0, 2).map(f => Math.round(f / 12))).toEqual([0, 1])
    expect((await p.rhythmFrames('working')).beats.slice(0, 2).map(f => Math.round(f / 15))).toEqual([0, 1])
    await expect(p.rhythmView({ source: 'nope.wav' }, { files: true })).rejects.toThrow(/no source/)
  }, 60_000)

  it.skipIf(!hasFfmpeg)('makes a scene with operations, a still and the sounds under the Cut, and a changed value reuses the scene’s picture', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90', '-frames:v', '1', '-y', join(folder, 'card.png')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-y', join(folder, 'hit.wav')])
    const ready = async (frames: number) => {
      for (let i = 0; i < 300 && p.view('', null).cuts.working?.frames !== frames; i++) await new Promise(r => setTimeout(r, 100))
      return p.view('', null).cuts.working!
    }
    p.setPlanFrom(
      {
        rate: 24,
        scenes: [
          { id: 'a', file: 'a.mp4', in_s: 0.5, out_s: 1.5, ops: [{ op: 'speed', rate: 2 }, { op: 'flip', h: true }, { op: 'transform', scale: [{ t: 0, v: 1 }, { t: 0.5, v: 1.2, ease: 'easeInOut' }] }] },
          { id: 'card', file: 'card.png', out_s: 0.5, ops: [{ op: 'dip', color: '#ffffff', amount: [{ t: 0, v: 1 }, { t: 0.25, v: 0 }] }] }
        ],
        audio: [{ file: 'hit.wav', scene: 'card', at: 0.1, gain: [{ t: 0, v: 0 }, { t: 0.3, v: -12 }] }]
      },
      { files: true, by: 'Tester' }
    )
    // a second of clip at twice the speed is 12 frames; the still half a second
    const w = await ready(24)
    expect(w.items.map(i => [i.id, i.in, i.out])).toEqual([
      ['a', 0, 12],
      ['card', 0, 12]
    ])
    expect(p.planView().scenes[0]).toMatchObject({ made_by_studio: true, ops: [{ id: 'speed1' }, { id: 'flip1' }, { id: 'transform1' }] })
    const streams = String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', w.file!])).trim().split('\n')
    expect(streams).toContain('audio')
    const sc = (p as unknown as { s: { scenes: Record<string, { renders: { base?: string; file: string }[] }> } }).s.scenes.a
    const base = sc.renders.at(-1)!.base!
    // one value changed alone: a new version of the scene, made from the same picture (not prepared again)
    const v = p.planView().version
    p.setPlanFrom({ base_version: v, set: [{ scene: 'a', op: 'transform1', param: 'scale', value: 1.5 }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 300 && sc.renders.length < 2; i++) await new Promise(r => setTimeout(r, 100))
    expect(sc.renders).toHaveLength(2)
    expect(sc.renders[1].base).toBe(base)
    expect(existsSync(join(folder, '.conduit-studio', 'renders', `base-a-${base}.mp4`))).toBe(true)
    // made against the plan before that change: refused
    expect(() => p.setPlanFrom({ base_version: v, set: [{ scene: 'a', op: 'transform1', param: 'scale', value: 1.1 }] }, { files: true, by: 'Tester' })).toThrow(/changed since/)
  }, 90_000)

  it.skipIf(!hasFfmpeg)('exports a Cut at the film’s full size with its timing and sound, and a shot changed since from its preview', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=1920x1080:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x90', '-frames:v', '1', '-y', join(folder, 'card.png')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=f=440:d=1', '-y', join(folder, 'hit.wav')])
    p.setPlanFrom(
      {
        rate: 24,
        scenes: [
          { id: 'a', file: 'a.mp4', in_s: 0.5, out_s: 1.5, ops: [{ op: 'transform', scale: 1.2 }] },
          { id: 'b', file: 'a.mp4', in_s: 0, out_s: 0.5 },
          { id: 'card', file: 'card.png', out_s: 0.5 }
        ],
        audio: [{ file: 'hit.wav', scene: 'card', at: 0.1 }]
      },
      { files: true, by: 'Tester' }
    )
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.frames !== 48; i++) await new Promise(r => setTimeout(r, 100))
    const w = p.view('', null).cuts.working!
    expect(w.frames).toBe(48)
    const probe = (f: string, what: string) => String(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', ...(what === 'frames' ? ['-count_packets'] : []), '-show_entries', what === 'frames' ? 'stream=nb_read_packets' : 'stream=width,height', '-of', 'csv=p=0', f])).trim()
    expect(probe(w.file!, 'size')).toBe('960,540') // the Cut plays at preview size
    const dest = join(tmp(), 'Film - Working Cut.mp4')
    expect(p.exportRefusal('working')).toBeNull()
    const done = await p.exportCut('working', dest)
    expect(done).toMatchObject({ done: true, file: dest, progress: 1 })
    expect(done.fromPreview).toBeUndefined()
    expect(probe(dest, 'size')).toBe('1920,1080')
    expect(probe(dest, 'frames')).toBe('48')
    expect(String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', dest]))).toContain('audio')
    // its working files are gone once it's saved
    expect(existsSync(join(folder, '.conduit-studio', 'export'))).toBe(false)
    // the Approved Cut keeps a shot's version from before a change: that one comes from its preview, scaled
    p.approveCut(w.key)
    for (let i = 0; i < 300 && !p.view('', null).cuts.approved?.file; i++) await new Promise(r => setTimeout(r, 100))
    const v = p.planView().version
    p.setPlanFrom({ base_version: v, set: [{ scene: 'a', op: 'transform1', param: 'scale', value: 1.5 }] }, { files: true, by: 'Tester' })
    const sc = (p as unknown as { s: { scenes: Record<string, { renders: unknown[] }> } }).s.scenes.a
    for (let i = 0; i < 300 && sc.renders.length < 2; i++) await new Promise(r => setTimeout(r, 100))
    const again = await p.exportCut('approved', dest)
    expect(again).toMatchObject({ done: true, fromPreview: ['a'] })
    expect(probe(dest, 'size')).toBe('1920,1080')
    expect(probe(dest, 'frames')).toBe('48')
    expect(p.view('', null).exporting).toMatchObject({ cut: 'approved', done: true })
    expect(p.view('', null).cuts.approved?.mix?.clips).toHaveLength(1) // the mix it was assembled with
    // the plan moves on (shot b trimmed longer): the Approved Cut, and its export, stay as approved
    p.setPlanFrom({ base_version: p.planView().version, edit: [{ id: 'b', out_s: 1 }] }, { files: true, by: 'Tester' })
    const kept = await p.exportCut('approved', dest)
    expect(kept).toMatchObject({ done: true, fromPreview: ['a'] })
    expect(probe(dest, 'frames')).toBe('48')
    // stopped: nothing saved, nothing left behind, and a second one can start
    const elsewhere = join(tmp(), 'stopped.mp4')
    const running = p.exportCut('working', elsewhere)
    expect(p.exportRefusal('working')).toMatch(/already under way/)
    p.cancelExport()
    // the Cut bar says Stop was heard while the step under way finishes
    expect(p.view('', null).exporting).toMatchObject({ stopping: true })
    const ended = await running
    expect(ended).toMatchObject({ error: EXPORT_STOPPED })
    expect(ended.stopping).toBeUndefined()
    expect(existsSync(elsewhere)).toBe(false)
    expect(existsSync(join(folder, '.conduit-studio', 'export'))).toBe(false)
    expect(p.exportRefusal('working')).toBeNull()
    // never saved inside the export's own folder, which goes when it ends; the Cut bar says so
    const inside = join(folder, '.conduit-studio', 'export', 'mine.mp4')
    const first = await p.exportCut('working', inside)
    expect(first).toMatchObject({ error: 'Pick a place outside Studio’s own folder.' })
    expect(p.view('', null).exporting?.error).toBe('Pick a place outside Studio’s own folder.')
    // the same refusal again is a new try, so the Cut bar shows it even after the first was closed
    const second = await p.exportCut('working', inside)
    expect(second.error).toBe(first.error)
    expect(second.attempt).toBeGreaterThan(first.attempt ?? 0)
    expect(p.exportRefusal('working')).toBeNull()
    // a sound the Approved Cut was mixed with is gone: refused before the dialog, and in the Cut bar after it
    rmSync(join(folder, 'hit.wav'))
    expect(p.exportRefusal('approved')).toBe('A sound in that Cut is gone: hit.wav')
    expect(await p.exportCut('approved', dest)).toMatchObject({ error: 'A sound in that Cut is gone: hit.wav' })
  }, 120_000)

  it.skipIf(!hasFfmpeg)('keeps the Cut at its old rate until its scenes are made at the new one', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    p.setPlanFrom({ scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 200 && p.view('', null).cuts.working?.frames !== 60; i++) await new Promise(r => setTimeout(r, 50))
    expect(p.view('', null).cuts.working).toMatchObject({ frames: 60 })
    // a Cut keeps its mix even with nothing in it, so its export never takes a mix the plan gets later
    expect(p.view('', null).cuts.working?.mix).toEqual({})
    // to the footage's 24 fps: every Cut on the way is two seconds long at its own rate, never 30 fps frames played at 24
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Tester' })
    const seen: string[] = []
    for (let i = 0; i < 200 && p.view('', null).cuts.working?.fps !== 24; i++) {
      const w = p.view('', null).cuts.working
      if (w?.frames) seen.push(`${w.frames}@${w.fps ?? 30}`)
      await new Promise(r => setTimeout(r, 20))
    }
    const w = p.view('', null).cuts.working!
    seen.push(`${w.frames}@${w.fps ?? 30}`)
    expect(new Set(seen)).toEqual(new Set(seen.filter(x => x === '60@30' || x === '48@24')))
    expect(w).toMatchObject({ frames: 48, fps: 24 })
  }, 60_000)

  it.skipIf(!hasFfmpeg)('reads the rate of a render that records none (made before renders did) and counts it at that rate', async () => {
    const folder = tmp()
    const first = production(folder, { tools: true }).p
    for (const n of ['a', 'b'])
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, `${n}.mp4`)])
    first.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 200 && first.view('', null).cuts.working?.frames !== 48; i++) await new Promise(r => setTimeout(r, 50))
    first.close()
    // as an earlier build left it: its renders say nothing of their rate
    const file = join(folder, '.conduit-studio', 'state.json')
    const st = JSON.parse(readFileSync(file, 'utf8')) as { scenes: Record<string, { renders: { fps?: number }[] }> }
    for (const sc of Object.values(st.scenes)) for (const r of sc.renders) delete r.fps
    writeFileSync(file, JSON.stringify(st))
    // a scene added now renders and records 24; the earlier one's render still counts, so the Cut grows
    const { p } = production(folder, { tools: true })
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'b.mp4' }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 300 && p.view('', null).cuts.working?.frames !== 96; i++) await new Promise(r => setTimeout(r, 50))
    expect(p.view('', null).cuts.working).toMatchObject({ frames: 96, fps: 24 })
  }, 60_000)

  it.skipIf(!hasFfmpeg)('reads the rate of an older render that records none, so a Cut at another rate never takes it', async () => {
    const folder = tmp()
    const first = production(folder, { tools: true }).p
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    first.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Tester' })
    for (let i = 0; i < 200 && first.view('', null).cuts.working?.frames !== 48; i++) await new Promise(r => setTimeout(r, 50))
    first.close()
    const file = join(folder, '.conduit-studio', 'state.json')
    const st = JSON.parse(readFileSync(file, 'utf8')) as { scenes: Record<string, { renders: { fps?: number }[] }> }
    for (const sc of Object.values(st.scenes)) for (const r of sc.renders) delete r.fps
    writeFileSync(file, JSON.stringify(st))
    // back at 30: the old render is another version's and records no rate; it's read as 24, never taken as 30
    const { p } = production(folder, { tools: true })
    p.setPlanFrom({ rate: 30, scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Tester' })
    const seen: string[] = []
    for (let i = 0; i < 1000 && p.view('', null).cuts.working?.frames !== 60; i++) {
      const w = p.view('', null).cuts.working
      if (w?.frames) seen.push(`${w.frames}@${w.fps ?? 30}`)
      await new Promise(r => setTimeout(r, 20))
    }
    expect(p.view('', null).cuts.working).toMatchObject({ frames: 60 })
    expect(seen.filter(x => x !== '48@24' && x !== '60@30')).toEqual([])
    const renders = (p as unknown as { s: { scenes: Record<string, { renders: { fps?: number }[] }> } }).s.scenes.a.renders
    expect(renders.map(r => r.fps)).toEqual([24, 30])
  }, 60_000)

  it.skipIf(!hasFfmpeg)('makes a Cut at the footage’s own rate, shows its frames and a contact sheet, and clears out Cuts nothing shows', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    const ready = async (frames: number) => {
      for (let i = 0; i < 200 && p.view('', null).cuts.working?.frames !== frames; i++) await new Promise(r => setTimeout(r, 100))
      return p.view('', null).cuts.working!
    }
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'a', file: 'a.mp4', in: { value: 5, rate: 24 }, out: { value: 29, rate: 24 } }] }, { files: true, by: 'Tester' })
    const w = await ready(24)
    // the clip's frames 5 to 28, exactly: no frame added or dropped by a 30 fps Cut
    expect(w.fps).toBe(24)
    expect(w.items[0]).toMatchObject({ in: 5, out: 29 })
    expect(p.sources().find(x => x.file === 'a.mp4')?.rate ?? (await p.probeSources(), p.sources().find(x => x.file === 'a.mp4')?.rate)).toBe(24)
    const look = await p.framesFor({ at_s: [0, 0.5] })
    expect(look.fps).toBe(24)
    expect(look.frames).toMatchObject([{ frame: 0, scene: 'a', scene_s: +(5 / 24).toFixed(4) }, { frame: 12, scene: 'a' }])
    // from the clip itself at the production's size: the Cut's render shows the clip as it is now
    expect(look.images[0].caption).toMatch(/own clip/)
    expect(look.images[0].mime).toBe('image/jpeg')
    const asCut = await p.framesFor({ at_s: 0.5, full: false })
    expect(asCut.images[0].caption).toMatch(/preview size/)
    const sheet = await p.framesFor({ from_s: 0, to_s: 1, count: 6 })
    expect(sheet.frames).toHaveLength(6)
    expect(sheet.images).toHaveLength(1)
    expect(Buffer.from(sheet.images[0].b64, 'base64').subarray(0, 2).toString('hex')).toBe('ffd8')
    await expect(p.framesFor({ cut: 'approved', at_s: 0 })).rejects.toThrow(/isn't assembled|no Cut/)
    await expect(p.framesFor({ from_s: 2, to_s: 1 })).rejects.toThrow(/stretch/)
    // a trim makes a new Cut; the one before stays a minute (the other Cut may have just made it), then goes
    const first = w.file!
    p.setPlanFrom({ edit: [{ id: 'a', out_s: 1 }] }, { files: true, by: 'Tester' })
    await ready(19)
    expect(existsSync(first)).toBe(true)
    utimesSync(first, new Date(Date.now() - 120_000), new Date(Date.now() - 120_000))
    // the window still plays it (the newer one only offers itself), so it stays while held there
    p.showing(first)
    p.setPlanFrom({ edit: [{ id: 'a', out_s: 0.5 }] }, { files: true, by: 'Tester' })
    const last = await ready(7)
    expect(existsSync(first)).toBe(true)
    p.showing(last.file!)
    p.setPlanFrom({ edit: [{ id: 'a', out_s: 1 }] }, { files: true, by: 'Tester' })
    await ready(19)
    expect(existsSync(first)).toBe(false)
    expect(existsSync(last.file!)).toBe(true)
  }, 60_000)

  it('says once when a clip can\'t be read yet, then gives it a version once it can', async () => {
    const folder = tmp()
    const { p } = production(folder)
    // a folder named like a video: it exists, but reading it fails
    mkdirSync(join(folder, 'busy.mp4'))
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'busy.mp4' }], music: null })
    for (let i = 0; i < 50 && !p.view('', null).log.some(l => l.m.includes("can't read busy.mp4 yet")); i++) await new Promise(r => setTimeout(r, 20))
    p.rescan()
    p.rescan()
    await settle()
    expect(p.view('', null).log.filter(l => l.m.includes("can't read busy.mp4 yet"))).toHaveLength(1)
    expect(p.view('', null).scenes.shot?.hash).toBeFalsy()
    // the generator finishes: the file is there now, and changed, so it's read without waiting out the retry
    rmSync(join(folder, 'busy.mp4'), { recursive: true })
    writeFileSync(join(folder, 'busy.mp4'), 'done')
    p.rescan()
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    expect(p.view('', null).scenes.shot.hash).toBeTruthy()
  })

  it('drops a queued clip whose file was swapped before its render started', async () => {
    const folder = tmp()
    let tools = false
    const { p } = production(folder)
    ;(p as any).deps.tools = () => (tools ? { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' } : null)
    writeFileSync(join(folder, 'a.mp4'), 'take 1')
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    // no FFmpeg yet, so the clip waits in the queue under its first version
    expect(p.view('', null).queue).toContain('shot')
    writeFileSync(join(folder, 'b.mp4'), 'take 2, longer')
    p.setPlan({ ...p.plan(), scenes: [{ id: 'shot', file: 'b.mp4' }] })
    tools = true
    void (p as any).kick()
    expect(p.view('', null).rendering).toBeNull()
  })

  it('queues again a swapped clip whose new file has the same bytes', async () => {
    const folder = tmp()
    let tools = false
    const { p } = production(folder)
    ;(p as any).deps.tools = () => (tools ? { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' } : null)
    writeFileSync(join(folder, 'a.mp4'), 'same take')
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    writeFileSync(join(folder, 'b.mp4'), 'same take')
    p.setPlan({ ...p.plan(), scenes: [{ id: 'shot', file: 'b.mp4' }] })
    tools = true
    void (p as any).kick() // drops it: b.mp4 isn't read yet
    expect(p.view('', null).queue).not.toContain('shot')
    tools = false
    for (let i = 0; i < 50 && !p.view('', null).queue.includes('shot'); i++) await new Promise(r => setTimeout(r, 20))
    expect(p.view('', null).queue).toContain('shot')
  })

  it('reads an unreadable clip again after a wait that grows', async () => {
    const folder = tmp()
    const { p } = production(folder)
    mkdirSync(join(folder, 'busy.mp4'))
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'busy.mp4' }], music: null })
    const tries = () => (p as any).unreadable.get(join(folder, 'busy.mp4'))
    for (let i = 0; i < 50 && !tries(); i++) await new Promise(r => setTimeout(r, 20))
    expect(tries().n).toBe(1)
    const first = tries().at
    // a timer can fire a millisecond before the clock says its wait is over: it reads the clip all the same
    const clock = vi.spyOn(Date, 'now').mockReturnValue(first - 1)
    // the retry fires on its own some 3 s later (a busy CI machine can be late to it) and fails again: the next wait is longer
    for (let i = 0; i < 300 && tries().n < 2; i++) await new Promise(r => setTimeout(r, 25))
    clock.mockRestore()
    expect(tries().n).toBe(2)
    expect(tries().at - first).toBeGreaterThan(5500)
  }, 10_000)

  it('starts the back-off over for a replaced unreadable clip, even at the same mtime', async () => {
    const folder = tmp()
    const { p } = production(folder)
    const file = join(folder, 'busy.mp4')
    // a folder named like a video: it exists, but reading it fails
    mkdirSync(file)
    const when = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000)
    utimesSync(file, when, when)
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'busy.mp4' }], music: null })
    const tries = () => (p as any).unreadable.get(file)
    for (let i = 0; i < 50 && !tries(); i++) await new Promise(r => setTimeout(r, 20))
    expect(tries().n).toBe(1)
    // the generator replaces it with a real take, at the time the folder had (a copy that preserved it)
    rmSync(file, { recursive: true })
    writeFileSync(file, 'done')
    utimesSync(file, when, when)
    expect(statSync(file).mtimeMs).toBe(when.getTime())
    p.rescan()
    // a new take is read at once, rather than after the wait the folder had earned
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    expect(p.view('', null).scenes.shot.hash).toBeTruthy()
    expect(tries()).toBeUndefined()
  })

  it('clears out old Cuts it can delete and keeps going past one it cannot', () => {
    const folder = tmp()
    const { p } = production(folder)
    const cuts = join(folder, '.conduit-studio', 'cuts')
    mkdirSync(cuts, { recursive: true })
    const when = new Date(Date.now() - 120_000)
    // a Cut something still has open: here a folder by that name, which a plain delete refuses everywhere
    const held = join(cuts, 'cut-aaaaaaaaaaaa.mp4')
    mkdirSync(held)
    const gone = join(cuts, 'cut-bbbbbbbbbbbb.mp4')
    writeFileSync(gone, 'old cut')
    for (const f of [held, gone]) utimesSync(f, when, when)
    expect(() => (p as any).tidy()).not.toThrow()
    expect(existsSync(gone)).toBe(false)
    expect(existsSync(held)).toBe(true)
  })

  it('says again when a clip scene is pointed from one missing file to another, whatever its id', () => {
    const { p } = production()
    const said = () => p.view('', null).log.filter(l => l.m.includes('no video file at'))
    // an id with a colon in it: the scene id is what a missing file is remembered by, not a joined key parsed apart
    p.setPlan({ page: null, scenes: [{ id: 'take:2', file: 'gone.mp4' }], music: null })
    p.rescan()
    p.rescan()
    expect(said()).toHaveLength(1)
    expect(said()[0].m).toBe('take:2: no video file at gone.mp4')
    p.setPlan({ page: null, scenes: [{ id: 'take:2', file: 'also-gone.mp4' }], music: null })
    expect(said()).toHaveLength(2)
    expect(said()[0].m).toBe('take:2: no video file at also-gone.mp4')
    p.rescan()
    p.rescan()
    expect(said()).toHaveLength(2)
  })

  it('tells the window when a scan puts a clip back in the queue', async () => {
    const folder = tmp()
    // no FFmpeg: nothing renders, so the clip stays where the queue has it
    const { p } = production(folder)
    writeFileSync(join(folder, 'a.mp4'), 'take 1')
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 50 && !p.view('', null).scenes.shot?.hash; i++) await new Promise(r => setTimeout(r, 20))
    // let the scan that gave it its version finish telling the window, so the next one is the one under test
    await settle()
    // a scan after a dropped render finds the clip unrendered and out of the queue, and queues it again
    ;(p as any).queue = []
    let pushed = 0
    p.on('change', () => pushed++)
    p.rescan()
    await settle()
    expect(p.view('', null).queue).toContain('shot')
    expect(pushed).toBeGreaterThan(0)
  })

  it('reads the plan once per scan', () => {
    const { p } = production()
    p.setPlan({ page: null, scenes: [{ id: 'intro' }], music: null })
    const plan = vi.spyOn(p, 'plan')
    p.rescan()
    expect(plan).toHaveBeenCalledTimes(1)
    plan.mockRestore()
  })

  it('says when a clip scene names a file that isn\'t there', () => {
    const { p } = production()
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'gone.mp4' }], music: null })
    p.rescan()
    expect(p.view('', null).log.filter(l => l.m.includes('no video file at gone.mp4'))).toHaveLength(1)
    // taken out of the plan and put back, still missing: said again
    p.setPlan({ page: null, scenes: [], music: null })
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'gone.mp4' }], music: null })
    expect(p.view('', null).log.filter(l => l.m.includes('no video file at gone.mp4'))).toHaveLength(2)
  })

  it('keeps the plan\'s scene page when the first scene is a clip', async () => {
    const folder = tmp()
    const { p } = production(folder)
    writeFileSync(join(folder, 'a.mp4'), 'take 1')
    p.setPlan({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'shot', file: 'a.mp4' }], music: null })
    expect(p.view('', null).page).toBe('http://127.0.0.1:5173/')
    p.setMusic(join(folder, 'song.wav'))
    expect(p.plan().music).toBeTruthy()
    p.setMusic(null)
    expect(p.plan().music).toBeNull()
  })

  it.skipIf(!hasFfmpeg)('prepares a clip for the Cut and points notes at the clip itself', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'shot.mp4')])
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'shot.mp4' }], music: null })
    for (let i = 0; i < 100 && !p.view('', null).scenes.shot?.renders.length; i++) await new Promise(r => setTimeout(r, 100))
    expect(p.view('', null).scenes.shot.renders[0].frames).toBe(30)
    p.setStage({ scene: 'shot', dur: 1 })
    const a = p.join({ kind: 'mcp', name: 'Tester' })
    await p.addChange({ where: 'stage', t: 0.5, text: 'Warmer light', box: [10, 10, 100, 100], now: true, to: a.id })
    const n = p.openNotes(a.id).notes[0] as Record<string, unknown>
    expect(n.clip_file).toBe(join(folder, 'shot.mp4'))
    expect(n.clip_time_s).toBe(0.5)
    expect(n.scene_url).toBeUndefined()
    const r = await p.ack(a.id, n.id as string, 'graded warmer')
    expect(r?.images.some(i => i.caption.startsWith('now,'))).toBe(true)
  }, 30_000)
})

describe('what a production keeps on disk', () => {
  it('never writes an agent’s inbox key into the production folder', async () => {
    const folder = tmp()
    const { p } = production(folder)
    p.join({ kind: 'claude-code', sessionId: 'abcdef123456', socket: '/tmp/sock', token: 'secret-token' })
    p.close()
    const disk = readFileSync(join(folder, '.conduit-studio', 'state.json'), 'utf8')
    expect(disk).not.toContain('secret-token')
    expect(disk).toContain('abcdef123456')
    expect(p.view('', null).agents[0]).not.toHaveProperty('token')
  })

  it('shows an agent reachable by the key it holds in memory, without showing the key', () => {
    const { p, reach } = production()
    reach.capabilities = a => (a.token ? { live: true, why: '' } : { live: false, why: 'no inbox' })
    p.join({ kind: 'claude-code', sessionId: 'abcdef123456', socket: '/tmp/sock', token: 'secret-token' })
    const a = p.view('', null).agents[0]
    expect(a.live).toBe(true)
    expect(a).not.toHaveProperty('token')
  })
})

describe('the shelf', () => {
  it('never replaces an approved version and knows a repeat publish', () => {
    const { p } = production()
    const src = tmp()
    writeFileSync(join(src, 'a.png'), 'one')
    writeFileSync(join(src, 'b.png'), 'two')
    const v1 = p.publish('Nahida', join(src, 'a.png'), { title: 'Card', slot: 'Closing card' })
    p.approveAsset(v1.id)
    const v2 = p.publish('Nahida', join(src, 'b.png'), { title: 'Card', slot: 'Closing card' })
    expect(v2.version).toBe(2)
    expect(p.pickAsset('Closing card')?.version).toBe(1)
    expect(p.pickAsset('Closing card', 2)?.version).toBe(2)
    expect(p.publish('Nahida', join(src, 'a.png'), { title: 'Card', slot: 'Closing card' }).unchanged).toBe(true)
    expect(p.shelfItems()).toHaveLength(2)
  })

  it('says where the Cut lags behind what was approved, to agents in notes, the plan and the Room', async () => {
    const { p, pokes, reach } = production()
    const src = tmp()
    for (const [f, b] of [['one.mp4', 'one'], ['two.mp4', 'two'], ['song.mp3', 'la'], ['ref.png', 'look']]) writeFileSync(join(src, f), b)
    const a = p.join({ kind: 'codex', sessionId: 'codex-steps01-aaaaaa', name: 'Codex' })
    const v1 = p.publish('Codex', join(src, 'one.mp4'), { title: 'Opening', slot: 'Opening', agent: a.id, role: 'source' })
    expect(p.outOfStep()).toEqual([])
    p.approveAsset(v1.id)
    // approved source footage and no Cut at all offers the two ways to start, never inserting every approved file
    p.setBoardFrom([{ id: 'b1', title: 'Door opens' }, { id: 'b2', title: 'She looks up' }], 'Codex')
    expect(p.outOfStep()).toEqual(['There\'s no Cut yet: the plan has no shots, though Eric approved source “Opening” and the shot list has 2 shots. Offer Eric “Build editable draft” from chosen beats and source ranges, or “Shelf comparison only”; don\'t add every approved file to a timeline.'])
    expect(p.facts().join('\n')).not.toContain('Nothing is made yet')
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Opening', version: 1 }] }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual([])
    // a newer take the person approves doesn't reach the Cut by itself
    const v2 = p.publish('Codex', join(src, 'two.mp4'), { title: 'Opening', slot: 'Opening', agent: a.id, role: 'source' })
    p.approveAsset(v2.id)
    // approved music nothing plays; a still that's only a reference never counts
    p.approveAsset(p.publish('Codex', join(src, 'song.mp3'), { title: 'Song', slot: 'Song', agent: a.id, role: 'audio' }).id)
    p.approveAsset(p.publish('Codex', join(src, 'ref.png'), { title: 'Look', slot: 'Look', agent: a.id, role: 'reference' }).id)
    const lag = p.outOfStep()
    expect(lag).toEqual(['Shot s1 plays version 1 of “Opening”; Eric approved version 2.', 'Approved and not in the Cut: “Song”.'])
    expect(p.facts()).toEqual(expect.arrayContaining(lag))
    expect(p.view('', null).outOfStep).toEqual(lag)
    expect((p.openNotes(a.id) as { out_of_step?: { lines: string[] } }).out_of_step?.lines).toEqual(lag)
    // the Room says it once, and again only when it changes
    await p.chatSay(a.id, 'hi')
    expect(pokes.at(-1)!.text).toContain('[Studio: the Cut is behind what Eric approved. Shot s1 plays version 1')
    expect(pokes.at(-1)!.text).not.toContain('Put each in the plan')
    await p.chatSay(a.id, 'and?')
    expect(pokes.at(-1)!.text).toBe('and?')
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Opening', version: 2 }], music: 'Song' }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual([])
    // a clip layered over a shot plays too, and lags like a shot when a newer take is approved
    writeFileSync(join(src, 'glow.mp4'), 'glow')
    writeFileSync(join(src, 'glow2.mp4'), 'glow2')
    p.approveAsset(p.publish('Codex', join(src, 'glow.mp4'), { title: 'Glow', slot: 'Glow', agent: a.id, role: 'overlay' }).id)
    expect(p.outOfStep()).toEqual(['Approved and not in the Cut: “Glow”.'])
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Opening', version: 2, ops: [{ op: 'layer', asset: 'Glow', version: 1 }] }], music: 'Song' }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual([])
    p.approveAsset(p.publish('Codex', join(src, 'glow2.mp4'), { title: 'Glow', slot: 'Glow', agent: a.id, role: 'overlay' }).id)
    expect(p.outOfStep()).toEqual(['The layer on shot s1 plays version 1 of “Glow”; Eric approved version 2.'])
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Opening', version: 2, ops: [{ op: 'layer', asset: 'Glow', version: 2 }] }], music: 'Song' }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual([])
    await p.chatSay(a.id, 'good')
    expect(pokes.at(-1)!.text).toContain('[Studio: Eric has said 3 things')
    expect(pokes.at(-1)!.text).not.toContain('the Cut is behind')
    // a send that fails just after the lag cleared gives the old one back, so its return isn't told twice
    const layered = (version: number) =>
      p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Opening', version: 2, ops: [{ op: 'layer', asset: 'Glow', version }] }], music: 'Song' }, { files: true, by: 'Codex' })
    layered(1)
    await p.chatSay(a.id, 'the glow?')
    expect(pokes.at(-1)!.text).toContain('the Cut is behind')
    layered(2)
    const poke = reach.poke
    reach.poke = async () => ({ ok: false, why: 'asleep' })
    await p.chatSay(a.id, 'lost')
    reach.poke = poke
    layered(1)
    await p.chatSay(a.id, 'still?')
    expect(pokes.at(-1)!.text).not.toContain('the Cut is behind')
  })

  it('Shelf confirmation refuses a stale batch before approving any slot', async () => {
    const { p } = production()
    const file = join(tmp(), 'sample.png')
    const publish = (slot: string, data: string) => {
      writeFileSync(file, data)
      const { id, version } = p.publish('Artist', file, { title: slot, slot, saidApproved: true })
      return { id, slot, version }
    }
    const first = publish('Sky', 'one')
    const next = publish('Sea', 'two')
    const request = { op: 'confirm-said' as const, targets: [first, next] }
    const newer = publish('Sea', 'three')
    await actOn(p, request)
    expect(p.shelfItems().filter(e => e.approved)).toEqual([])
    expect(await actOn(p, { ...request, targets: [newer, first] })).toBe(2)
    expect(p.shelfItems().filter(e => e.approved).map(e => e.id)).toEqual([newer.id, first.id])
  })

  it('Shelf confirmation requires distinct visible targets and distinguishes slots sharing a file', async () => {
    const { p } = production()
    const file = join(tmp(), 'shared.png')
    writeFileSync(file, PNG)
    const sky = p.publish('Artist', file, { title: 'Sky', saidApproved: true })
    const sea = p.publish('Artist', file, { title: 'Sea', saidApproved: true })
    expect(sea.id).toBe(sky.id)
    const confirm = (targets: typeof sky[]) => actOn(p, { op: 'confirm-said', targets })
    for (const targets of [[], [sky, sky], [{ ...sky, slot: 'Absent' }], [{ ...sky, version: 3 }], [{ ...sky, id: 'missing' }]]) {
      expect(await confirm(targets)).toBe(0)
    }
    expect(p.shelfItems().some(e => e.approved)).toBe(false)
    expect(await confirm([sky])).toBe(1)
    expect(sky.approved).toBe(true)
    expect(sea.approved).toBe(false)
    expect(await confirm([sky])).toBe(0)
  })

  it('Shelf confirmation never substitutes another slot for a single reviewed version', async () => {
    const { p } = production()
    const file = join(tmp(), 'shared.png')
    writeFileSync(file, PNG)
    const sky = p.publish('Artist', file, { title: 'Sky' })
    const sea = p.publish('Artist', file, { title: 'Sea' })
    const request = { op: 'approve-asset' as const, id: sky.id, slot: sky.slot, version: sky.version }
    // a version that isn't there says so, rather than pass for approved
    expect(await actOn(p, { ...request, version: 2 })).toBe(false)
    expect(p.shelfItems().some(e => e.approved)).toBe(false)
    expect(await actOn(p, request)).toBe(true)
    expect(sky.approved).toBe(true)
    expect(sea.approved).toBe(false)
    await actOn(p, { op: 'approve-asset', id: sea.id })
    expect(sea.approved).toBe(true)
  })

  it('keeps what an agent says was approved in its chat apart until the person confirms it', () => {
    const { p } = production()
    const src = tmp()
    writeFileSync(join(src, 'a.png'), 'one')
    writeFileSync(join(src, 'b.png'), 'two')
    const a = p.publish('Nahida', join(src, 'a.png'), { title: 'Sky', slot: 'Sky', saidApproved: true })
    const b = p.publish('Nahida', join(src, 'b.png'), { title: 'Sea', slot: 'Sea' })
    expect(p.shelfItems().find(e => e.id === a.id)).toMatchObject({ saidApproved: true, approved: false })
    // the same file again, now said approved: marked, not a new version
    expect(p.publish('Nahida', join(src, 'b.png'), { title: 'Sea', slot: 'Sea', saidApproved: true }).unchanged).toBe(true)
    expect(p.shelfItems().find(e => e.id === b.id)?.saidApproved).toBe(true)
    expect(p.confirmSaid([a, b])).toBe(2)
    expect(p.shelfItems().every(e => e.approved && !e.saidApproved)).toBe(true)
    expect(p.confirmSaid([a, b])).toBe(0)
  })

  it('confirms the newest version said approved in a slot, and an approval clears what was said of the others', () => {
    const { p } = production()
    const src = tmp()
    for (const f of ['a', 'b', 'c']) writeFileSync(join(src, f + '.png'), f)
    const v1 = p.publish('Nahida', join(src, 'a.png'), { title: 'Sky', slot: 'Sky', saidApproved: true })
    const v2 = p.publish('Nahida', join(src, 'b.png'), { title: 'Sky', slot: 'Sky', saidApproved: true })
    expect(p.confirmSaid([v2])).toBe(1)
    expect(p.pickAsset('Sky')?.id).toBe(v2.id)
    expect(p.shelfItems().find(e => e.id === v1.id)).toMatchObject({ approved: false, saidApproved: false })
    const v3 = p.publish('Nahida', join(src, 'c.png'), { title: 'Sky', slot: 'Sky', saidApproved: true })
    p.approveAsset(v1.id)
    expect(p.shelfItems().find(e => e.id === v3.id)?.saidApproved).toBe(false)
    expect(p.confirmSaid([v3])).toBe(0)
    expect(p.pickAsset('Sky')?.id).toBe(v1.id)
  })

  it('tells the agent that made a version when the person turns it down, and what was decided since it last looked', async () => {
    const { p, pokes, live } = production()
    const nahida = p.join({ kind: 'hermes', name: 'Nahida', profile: 'nahida' })
    live.set(nahida.id, true)
    const src = tmp()
    writeFileSync(join(src, 'a.png'), 'one')
    writeFileSync(join(src, 'b.png'), 'two')
    const a = p.publish('Nahida', join(src, 'a.png'), { title: 'Sky', slot: 'Sky', agent: nahida.id })
    const b = p.publish('Nahida', join(src, 'b.png'), { title: 'Sky', slot: 'Sky', agent: nahida.id })
    expect(p.makerOf(a)).toBe(nahida.id)
    await p.declineAsset(a.id, 'too dark')
    p.approveAsset(b.id)
    await settle()
    const note = p.view('', null).notes.find(n => n.asset?.id === a.id)
    expect(note).toMatchObject({ asset: { id: a.id, version: 1 }, to: nahida.id, text: 'Turned down: too dark' })
    expect(pokes.some(x => x.agent === nahida.id)).toBe(true)
    expect(p.shelfItems().find(e => e.id === a.id)).toMatchObject({ declined: true, approved: false })
    const first = p.openNotes(nahida.id)
    expect(first.shelf_decisions).toEqual([
      { slot: 'Sky', version: 2, title: 'Sky', decision: 'approved' },
      { slot: 'Sky', version: 1, title: 'Sky', decision: 'turned down' }
    ])
    expect(p.openNotes(nahida.id).shelf_decisions).toBeUndefined()
  })

  it.skipIf(!hasFfmpeg)('draws what the person marked on a still, and keeps the frame of a clip where they stopped', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    const src = tmp()
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=320x180', '-frames:v', '1', '-y', join(src, 'still.png')])
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(src, 'clip.mp4')])
    const still = p.publish('Nahida', join(src, 'still.png'), { title: 'Sky', slot: 'Sky' })
    const clip = p.publish('Nahida', join(src, 'clip.mp4'), { title: 'Sea', slot: 'Sea' })
    const over = join(src, 'over.png')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xe0ab47:s=40x40,format=rgba,pad=320:180:100:50:color=black@0', '-frames:v', '1', '-y', over])
    const mark = { tool: 'region' as const, pts: [[100, 50], [140, 90]], w: 320, h: 180 }
    const ch = await p.addChange({ where: 'shelf', asset: still.id, kind: 'change', text: 'a moon here', mark, overlay: readFileSync(over).toString('base64') })
    expect(ch.mark).toEqual(mark)
    const px = (file: string, x: number, y: number) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `crop=1:1:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])]
    const gold = px(ch.frame!, 120, 70)
    expect(Math.abs(gold[0] - 0xe0) + Math.abs(gold[1] - 0xab) + Math.abs(gold[2] - 0x47)).toBeLessThan(30)
    expect(px(ch.frame!, 10, 10).every(c => c < 30)).toBe(true)
    expect(ch.frame).not.toBe(still.file)
    const at = await p.addChange({ where: 'shelf', asset: clip.id, kind: 'change', text: 'slower here', t: 1 })
    expect(at.t).toBe(1)
    expect(at.frame).toBeTruthy()
    const blue = px(at.frame!, 10, 10)
    expect(blue[2]).toBeGreaterThan(150)
    // a portrait clip marked where they stopped: the frame is its own size, and the mark lands where they drew it
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=180x320:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(src, 'tall.mp4')])
    const tall = p.publish('Nahida', join(src, 'tall.mp4'), { title: 'Tower', slot: 'Tower' })
    const overTall = join(src, 'over-tall.png')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xe0ab47:s=40x40,format=rgba,pad=180:320:60:200:color=black@0', '-frames:v', '1', '-y', overTall])
    const tallMark = { tool: 'region' as const, pts: [[60, 200], [100, 240]], w: 180, h: 320 }
    const marked = await p.addChange({ where: 'shelf', asset: tall.id, kind: 'change', text: 'a window here', t: 1, mark: tallMark, overlay: readFileSync(overTall).toString('base64') })
    expect(String(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', marked.frame!])).trim()).toBe('180,320')
    const lit = px(marked.frame!, 80, 220)
    expect(Math.abs(lit[0] - 0xe0) + Math.abs(lit[1] - 0xab) + Math.abs(lit[2] - 0x47)).toBeLessThan(40)
    expect(px(marked.frame!, 10, 10)[2]).toBeGreaterThan(150)
  }, 30_000)

  it('settles probes asked for together with no FFmpeg, never asking again forever', async () => {
    const { p } = production(tmp())
    await Promise.all([p.probeSources(), p.probeSources()])
    // a timer still runs: no endless chain of probes holds the event loop
    await new Promise(r => setTimeout(r, 20))
    expect(await p.probeSources()).toBeUndefined()
  })

  it.skipIf(!hasFfmpeg)('reads the rate of a clip published while a probe runs', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    const src = tmp()
    for (const [name, r] of [['one', 24], ['two', 25]] as const)
      execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=160x90:r=${r}`, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(src, `${name}.mp4`)])
    const a = p.publish('Nahida', join(src, 'one.mp4'), { title: 'One', slot: 'One' })
    const b = p.publish('Nahida', join(src, 'two.mp4'), { title: 'Two', slot: 'Two' })
    const fps = (id: string) => p.view('', null).shelf.find(e => e.id === id)?.fps
    for (let i = 0; i < 100 && !(fps(a.id) && fps(b.id)); i++) await new Promise(r => setTimeout(r, 50))
    expect([fps(a.id), fps(b.id)]).toEqual([24, 25])
  }, 30_000)

  it.skipIf(!hasFfmpeg)('counts a shelf clip’s frames at its own rate, from 0, in the view, the note and what the agent hears', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    const src = tmp()
    // a 24 fps clip in a production with no rate set (the Cut's 30): its frames must count at 24
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(src, 'clip.mp4')])
    const nahida = p.join({ kind: 'mcp', sessionId: 'n-1', name: 'Nahida' })
    const clip = p.publish('Nahida', join(src, 'clip.mp4'), { title: 'Sea', slot: 'Sea', agent: nahida.id })
    await p.probeSources()
    expect(p.view('', null).shelf.find(e => e.id === clip.id)?.fps).toBe(24)
    expect(p.shelfItems().find(e => e.id === clip.id)?.fps).toBeUndefined() // never stored
    // paused on frame 48 (the Shelf seeks to the middle of it): 2.0208 s
    const ch = await p.addChange({ where: 'shelf', asset: clip.id, kind: 'change', text: 'slower from here', t: 48.5 / 24 })
    expect(ch.fps).toBe(24)
    expect(describeAnchor(ch)).toContain('2.02 s (frame 48 at 24 fps, from 0) of Sea v1')
    await p.submit([ch.id], nahida.id)
    const note = p.openNotes(nahida.id).notes?.find(n => n.text === 'slower from here')
    expect(note).toMatchObject({ frame: 48, clip_fps: 24 })
    // paused at the very end (4 s): the last frame the person saw, 95, never a 96th
    const end = await p.addChange({ where: 'shelf', asset: clip.id, kind: 'change', text: 'end on this', t: 4 })
    expect(describeAnchor(end)).toContain('frame 95 at 24 fps')
  }, 30_000)

  it.skipIf(!hasFfmpeg)('sends the picture of the frame the person paused on, never the next one', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    const src = tmp()
    // each frame its own grey: frame k is 8k in limited range, about 9.3k once read as full range (frame 12 is 93), lossless
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', "nullsrc=s=64x36:r=24,geq=lum='N*8':cb=128:cr=128", '-t', '1.25', '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', '-y', join(src, 'ramp.mp4')])
    const clip = p.publish('Nahida', join(src, 'ramp.mp4'), { title: 'Ramp', slot: 'Ramp' })
    await p.probeSources()
    const lum = (file: string) => [...execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', 'crop=1:1:30:18,format=gray', '-f', 'rawvideo', '-'])][0]
    // the Shelf parks mid-frame (frame 12 at 12.5/24 s), on a frame start, and just short of the next one
    for (const t of [12.5 / 24, 12 / 24, 12.99 / 24]) {
      const ch = await p.addChange({ where: 'shelf', asset: clip.id, kind: 'change', text: 'this one', t })
      expect(Math.abs(lum(ch.frame!) - 93)).toBeLessThan(4)
    }
  }, 30_000)

  it.skipIf(!hasFfmpeg)('takes several numbered marks in one shelf note, each on its own frame, with a picture per frame', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    const src = tmp()
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=24', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(src, 'clip.mp4')])
    const nahida = p.join({ kind: 'mcp', sessionId: 'n-1', name: 'Nahida' })
    const clip = p.publish('Nahida', join(src, 'clip.mp4'), { title: 'Sea', slot: 'Sea', agent: nahida.id })
    await p.probeSources()
    const over = join(src, 'over.png')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=0xe0ab47:s=40x40,format=rgba,pad=320:180:100:50:color=black@0', '-frames:v', '1', '-y', over])
    const png = readFileSync(over).toString('base64')
    const box = (x: number) => ({ tool: 'region' as const, pts: [[x, 50], [x + 40, 90]], w: 320, h: 180 })
    // marks 1 and 3 on frame 12, mark 2 (the person removed none, but numbers are theirs) on frame 48
    const ch = await p.addChange({
      where: 'shelf',
      asset: clip.id,
      kind: 'change',
      text: '1 brighter, 2 take this out, 3 softer',
      marks: [
        { n: 1, mark: box(100), t: 12.5 / 24, overlay: png },
        { n: 2, mark: box(200), t: 48.5 / 24, overlay: png },
        { n: 3, mark: { tool: 'point', pts: [[20, 20]], w: 320, h: 180 }, t: 12.5 / 24 }
      ]
    })
    expect(ch.marks?.map(m => m.n)).toEqual([1, 2, 3])
    expect(ch.marks?.[0].frame).toBe(ch.marks?.[2].frame) // one picture for the frame both are on
    expect(ch.marks?.[1].frame).not.toBe(ch.marks?.[0].frame)
    expect(ch.mark).toEqual(box(100))
    expect(ch.frame).toBe(ch.marks?.[0].frame)
    expect(describeAnchor(ch)).toContain('3 numbered marks on Sea v1 from the shelf (1: the region 40×40 at 100,50 at 0.52 s (frame 12 at 24 fps, from 0); 2:')
    await p.submit([ch.id], nahida.id)
    const got = p.openNotes(nahida.id)
    const note = got.notes?.find(n => n.text.startsWith('1 brighter'))
    expect(note?.marks?.map(m => [m.n, m.frame])).toEqual([[1, 12], [2, 48], [3, 12]])
    expect(note?.marked_px).toBeUndefined()
    const pics = got.images?.filter(i => i.caption.startsWith(note!.id)) ?? []
    expect(pics.map(i => i.caption.replace(/^N-\d+: /, ''))).toEqual([
      'the frame Eric saw at 0.52 s (frame 12, from 0), with marks 1, 3 drawn in gold and numbered',
      'the frame Eric saw at 2.02 s (frame 48, from 0), with mark 2 drawn in gold and numbered'
    ])
    // a mark that isn't one is dropped; one mark left is the plain single mark
    const one = await p.addChange({ where: 'shelf', asset: clip.id, kind: 'change', text: 'here', marks: [{ n: 1, mark: box(100), t: 1 }, { n: 2, mark: { tool: 'blob' } }] })
    expect(one.marks).toBeUndefined()
    expect(one).toMatchObject({ mark: box(100), t: 1 })
  }, 30_000)

  it('names a saved copy of a Cut by film, Cut and day, safely, and copies only a Cut of this production', () => {
    expect(cutCopyName('Anime', 'Working Cut', new Date(2026, 11, 13, 8, 39))).toBe('Anime - Working Cut - 2026-12-13.mp4')
    expect(cutCopyName('A/B: "night"?', 'Pass 2', new Date(2026, 0, 5))).toBe('A-B- -night- - Pass 2 - 2026-01-05.mp4')
    expect(cutCopyName('  ', '', new Date(2026, 0, 5))).toBe('Film - 2026-01-05.mp4')
    // a long name is cut by characters, never between an emoji's halves
    expect(cutCopyName('a'.repeat(149) + '🎬', 'Working Cut', new Date(2026, 0, 5))).toBe('a'.repeat(149) + '🎬.mp4')
    const folder = tmp()
    const { p } = production(folder)
    const cut = join(folder, '.conduit-studio', 'cuts', 'cut-abc123.mp4')
    writeFileSync(cut, 'mp4')
    expect(p.cutFileFor(cut)).toBe(cut)
    // by its name, wherever the renderer's path came from; never another file, and never one that's gone
    expect(p.cutFileFor('/elsewhere/cut-abc123.mp4')).toBe(cut)
    expect(p.cutFileFor(join(folder, '.conduit-studio', 'cut.json'))).toBeNull()
    expect(p.cutFileFor('../../secrets/cut-abc123.mp4.txt')).toBeNull()
    expect(p.cutFileFor(join(folder, '.conduit-studio', 'cuts', 'cut-gone.mp4'))).toBeNull()
  })

  it('tells an agent that joined again under a new id what was decided about what it published before', () => {
    const { p, gone } = production()
    const src = tmp()
    writeFileSync(join(src, 'a.png'), 'one')
    const first = p.join({ kind: 'claude-code', sessionId: 'aaaaaaaaaaaa', name: 'Claude' })
    const e = p.publish('Claude', join(src, 'a.png'), { title: 'Card', slot: 'Card', agent: first.id })
    // its session ended, and it came back in a new one
    gone.add(first.id)
    const again = p.join({ kind: 'claude-code', sessionId: 'bbbbbbbbbbbb', name: 'Claude' })
    expect(again.id).not.toBe(first.id)
    p.approveAsset(e.id)
    expect(p.openNotes(again.id).shelf_decisions).toEqual([{ slot: 'Card', version: 1, title: 'Card', decision: 'approved' }])
  })

  it('tells an agent that joined again under a new id what was decided about its suggestions, and nothing it already read', async () => {
    const { p, gone } = production()
    const first = p.join({ kind: 'claude-code', sessionId: 'aaaaaaaaaaaa', name: 'Claude' })
    const read = await p.suggest(first.id, { text: 'Trim the ending' }, { files: true })
    await p.dismissSuggestion(read.id)
    expect(p.openNotes(first.id).suggestion_decisions).toHaveLength(1)
    const s = await p.suggest(first.id, { text: 'A slower opening' }, { files: true })
    gone.add(first.id)
    const again = p.join({ kind: 'claude-code', sessionId: 'bbbbbbbbbbbb', name: 'Claude' })
    expect(p.view('', null).notes.find(n => n.id === s.id)).toMatchObject({ by: again.id, to: again.id })
    await p.dismissSuggestion(s.id)
    expect(p.openNotes(again.id).suggestion_decisions).toEqual([{ id: s.id, text: 'A slower opening', decision: 'dismissed' }])
  })

  it('moves a suggestion the person answered on, and what the agent said under it, to the agent that joined again', async () => {
    const { p, gone } = production()
    const first = p.join({ kind: 'claude-code', sessionId: 'aaaaaaaaaaaa', name: 'Claude' })
    const s = await p.suggest(first.id, { text: 'A slower opening' }, { files: true })
    p.say(first.id, s.id, 'Two more seconds on the sky')
    await p.answerNote(s.id, 'Why the sky?')
    gone.add(first.id)
    const again = p.join({ kind: 'claude-code', sessionId: 'bbbbbbbbbbbb', name: 'Claude' })
    const n = p.view('', null).notes.find(x => x.id === s.id)
    expect(n).toMatchObject({ by: again.id, to: again.id })
    expect(n?.thread?.map(x => x.by)).toEqual([again.id, 'you'])
    await p.dismissSuggestion(s.id)
    expect(p.openNotes(again.id).suggestion_decisions).toEqual([{ id: s.id, text: 'A slower opening', decision: 'dismissed' }])
  })

  it('moves what an agent asked for, and its own threads on the whole film, to the agent that joined again', async () => {
    const folder = tmp()
    const { p, gone, pokes } = production(folder)
    const first = p.join({ kind: 'claude-code', sessionId: 'aaaaaaaaaaaa', name: 'Claude' })
    const furina = p.join({ kind: 'hermes', name: 'Furina', profile: 'furina' })
    const w = p.need(furina.id, { slot: 'Lantern sky', prompt: 'Lanterns over the river' })
    p.need(first.id, { slot: 'Lantern sky', prompt: 'A night sky full of paper lanterns' })
    const own = p.need(first.id, { slot: 'End card', prompt: 'Conduit logo on black' })
    const said = p.say(first.id, undefined, 'Should the ending hold longer?')!
    gone.add(first.id)
    const again = p.join({ kind: 'claude-code', sessionId: 'bbbbbbbbbbbb', name: 'Claude' })
    expect(p.view('', null).needs.find(x => x.id === w.id)).toMatchObject({ by: furina.id, also: [again.id] })
    expect(p.view('', null).needs.find(x => x.id === own.id)).toMatchObject({ by: again.id })
    expect(p.view('', null).notes.find(n => n.id === said.id)).toMatchObject({ by: again.id, to: again.id })
    // the person answers its thread: it reaches the agent as it is now
    await p.answerNote(said.id, 'Yes, two more seconds')
    expect(p.openNotes(again.id).notes.map(n => n.id)).toContain(said.id)
    const out = tmp()
    writeFileSync(join(out, 'card.png'), 'png')
    await p.addOwn(join(out, 'card.png'), { need: own.id })
    expect(pokes.at(-1)?.agent).toBe(again.id)
    expect(p.openNotes(again.id).needs_answered).toEqual([{ slot: 'End card', answer: 'Eric gave it: shelf version 1, approved' }])
  })

  it('finds the maker by name when it published without an id, and none once it left', async () => {
    const { p } = production()
    const src = tmp()
    writeFileSync(join(src, 'a.png'), 'one')
    const e = p.publish('Furina', join(src, 'a.png'), { title: 'Card', slot: 'Card' })
    expect(p.makerOf(e)).toBeNull()
    const furina = p.join({ kind: 'hermes', name: 'Furina', profile: 'furina' })
    expect(p.makerOf(e)).toBe(furina.id)
  })
})

describe('editorial roles and the start of a Cut', () => {
  const files = () => {
    const src = tmp()
    for (const f of ['ref1.png', 'ref2.png', 'ref3.png', 'shot.mp4', 'take2.mp4', 'still.png', 'master.mp4', 'glow.mp4', 'oath.wav', 'room.wav', 'plate.mp4']) writeFileSync(join(src, f), f)
    return src
  }

  it('never asks to insert references alone, and names only a source beside them', () => {
    const { p } = production()
    const src = files()
    for (const [f, slot] of [['ref1.png', 'Look 1'], ['ref2.png', 'Look 2'], ['ref3.png', 'Look 3']] as const)
      p.approveAsset(p.publish('Nahida', join(src, f), { title: slot, slot, role: 'reference' }).id)
    // refs-only empty: no insertion request at all
    expect(p.outOfStep()).toEqual([])
    const source = p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' })
    p.approveAsset(source.id)
    // refs + approved source: only the source is named
    expect(p.outOfStep()).toEqual([
      "There's no Cut yet: the plan has no shots, though Eric approved source “Shore”. Offer Eric “Build editable draft” from chosen beats and source ranges, or “Shelf comparison only”; don't add every approved file to a timeline."
    ])
  })

  it('treats a still explicitly published as a source as an eligible shot, not a reference', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' }).id)
    p.approveAsset(p.publish('Nahida', join(src, 'still.png'), { title: 'Poster', slot: 'Poster', role: 'source' }).id)
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Shore', version: 1 }] }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual(['Approved and not in the Cut: “Poster”.'])
    // the same still as a reference is never named as material
    const { p: q } = production()
    q.approveAsset(q.publish('Nahida', join(src, 'still.png'), { title: 'Poster', slot: 'Poster', role: 'reference' }).id)
    expect(q.outOfStep()).toEqual([])
  })

  it('offers compare/reconstruct for an approved master, tracked by its source Cut, never append', () => {
    const { p } = production()
    const src = files()
    const m = p.publish('Nahida', join(src, 'master.mp4'), { title: 'Master 1440p', slot: 'Master 1440p', role: 'master', sourceCut: 'cut-old' })
    p.approveAsset(m.id)
    expect(p.outOfStep()).toEqual([
      "Approved master “Master 1440p” v1 (exported from Cut cut-old) is a finished cut, not footage to insert. Compare it with the Working Cut, or reconstruct the Cut from its inputs; don't append the master."
    ])
    expect(p.outOfStep().join(' ')).not.toMatch(/Make the Cut from|not in the Cut/)
    // its source Cut is tracked apart from approval: a master of the Working Cut as it is now is in step
    ;(p as unknown as { s: { cuts: { working?: { key: string; items: object[]; frames: number } } } }).s.cuts.working = { key: 'cut-old', items: [], frames: 0 }
    expect(p.outOfStep()).toEqual([])
  })

  it('keeps the stale-version alert when a newer take is approved over the one the Cut plays', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' }).id)
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Shore', version: 1 }] }, { files: true, by: 'Codex' })
    p.approveAsset(p.publish('Nahida', join(src, 'take2.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' }).id)
    expect(p.outOfStep()).toEqual(['Shot s1 plays version 1 of “Shore”; Eric approved version 2.'])
  })

  it('does not call a used overlay or sound idle', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'glow.mp4'), { title: 'Glow', slot: 'Glow', role: 'overlay' }).id)
    p.approveAsset(p.publish('Nahida', join(src, 'oath.wav'), { title: 'The Oath', slot: 'The Oath', role: 'audio' }).id)
    expect(p.outOfStep()).toEqual(['Approved and not in the Cut: “The Oath”, “Glow”.'])
    p.setPlanFrom({ scenes: [{ id: 's1', ops: [{ op: 'layer', asset: 'Glow', version: 1 }] }], music: 'The Oath' }, { files: true, by: 'Codex' })
    expect(p.outOfStep()).toEqual([])
  })

  it('asks to classify an approved clip whose role is missing instead of inserting it', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Mystery', slot: 'Mystery' }).id)
    expect(p.outOfStep()).toEqual(['Approved, not classified: “Mystery”. Ask Eric to classify each slot (reference, source, overlay, audio, review or master) before anything is put in the Cut.'])
    p.classify('Mystery', 'source')
    expect(p.outOfStep()).toEqual([
      "There's no Cut yet: the plan has no shots, though Eric approved source “Mystery”. Offer Eric “Build editable draft” from chosen beats and source ranges, or “Shelf comparison only”; don't add every approved file to a timeline."
    ])
  })

  it('carries a role on the slot across versions and validates publish and classify', () => {
    const { p } = production()
    const src = files()
    const v1 = p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' })
    expect(v1.role).toBe('source')
    const v2 = p.publish('Nahida', join(src, 'take2.mp4'), { title: 'Shore', slot: 'Shore' })
    expect(v2.role).toBe('source')
    expect(() => p.publish('Nahida', join(src, 'still.png'), { title: 'Bad', slot: 'Bad', role: 'footage' })).toThrow(/role is one of/)
    expect(() => p.publish('Nahida', join(src, 'still.png'), { title: 'Bad', slot: 'Bad', sourceCut: 'k' })).toThrow(/belongs to a master/)
    expect(p.classify('Shore', 'overlay')).toMatchObject({ slot: 'Shore', role: 'overlay', versions: [1, 2] })
    expect(p.shelfView().filter(e => e.slot === 'Shore').every(e => e.role === 'overlay')).toBe(true)
    expect(() => p.classify('Nope', 'source')).toThrow(/nothing on the shelf/)
    expect(() => p.classify('Shore', 'master', { sourceCut: 'k', version: 9 })).toThrow(/no version 9/)
    expect(p.classify('Shore', 'master', { sourceCut: 'cut-1', version: 2 })).toMatchObject({ role: 'master', sourceCut: 'cut-1' })
    expect(p.shelfItems().find(e => e.version === 2)?.sourceCut).toBe('cut-1')
    // without a version, a master's source Cut goes to the approved version (the one outOfStep reads), else the newest
    p.approveAsset(p.shelfItems().find(e => e.version === 1)!.id)
    p.classify('Shore', 'master', { sourceCut: 'cut-2' })
    expect(p.shelfItems().find(e => e.version === 1)?.sourceCut).toBe('cut-2')
    // reclassifying away from master clears every version's source Cut
    p.classify('Shore', 'source')
    expect(p.shelfItems().filter(e => e.slot === 'Shore').every(e => e.sourceCut === undefined)).toBe(true)
    // the Room nudge only tells the agent to update a scene when a stale version is actually playing
    expect(p.stepNote(['Shot s1 plays version 1 of “Shore”; Eric approved version 2.'])).toContain('Update a scene that plays an older approved version')
    expect(p.stepNote(['Approved master “Final” v1 is a finished cut, not footage to insert.'])).not.toContain('Update a scene')
  })

  it('offers Build editable draft or Shelf comparison only at the first review with footage and no Cut', () => {
    const { p } = production()
    const src = files()
    expect(p.noCutOffer()).toBeUndefined()
    const a = p.join({ kind: 'codex', sessionId: 'codex-start01-aaaaaa', name: 'Codex' })
    p.publish('Codex', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' })
    expect(p.noCutOffer()).toEqual({
      choices: ['Build editable draft', 'Shelf comparison only'],
      note: "There's footage and no Cut yet. Ask Eric to choose “Build editable draft” from chosen beats and their source ranges, or “Shelf comparison only”. Never derive a timeline by adding every approved file; once they authorize a draft, work by scene edits and Stage review, and offer suggest for changes that are their call."
    })
    expect((p.openNotes(a.id) as { no_cut?: { choices: string[] } }).no_cut?.choices).toEqual(['Build editable draft', 'Shelf comparison only'])
    expect(p.brief(false, { agent: a.id })).toContain('Build editable draft')
    expect(p.brief(true, { agent: a.id })).toContain('Build editable draft')
    p.setPlanFrom({ scenes: [{ id: 's1', asset: 'Shore', version: 1 }] }, { files: true, by: 'Codex' })
    expect(p.noCutOffer()).toBeUndefined()
    expect((p.openNotes(a.id) as { no_cut?: unknown }).no_cut).toBeUndefined()
  })

  it('links beats to source-range scenes in one transaction, with a dry-run diff', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' }).id)
    p.setBoardFrom([{ id: 'b1', title: 'Door opens' }, { id: 'b2', title: 'She looks up' }], 'Codex')
    const link = [
      { beat: 'b1', scene: 's1', asset: 'Shore', in_s: 1, out_s: 3 },
      { beat: 'b2', scene: 's2', asset: 'Shore', in_s: 0, out_s: 2 }
    ]
    const dry = p.dryRunPlan({ link }, { files: true })
    expect(dry).toMatchObject({
      dry_run: true,
      scenes: { added: ['s1', 's2'], removed: [], changed: [] },
      beats: [{ beat: 'b1', before: null, after: 's1' }, { beat: 'b2', before: null, after: 's2' }],
      links: [{ beat: 'b1', scene: 's1' }, { beat: 'b2', scene: 's2' }]
    })
    // a dry run writes nothing
    expect(p.plan().scenes).toEqual([])
    expect(p.board().map(b => b.scene)).toEqual([undefined, undefined])
    // a refused link writes neither the plan nor the Board
    expect(() => p.setPlanFrom({ link: [{ beat: 'nope', scene: 's1', asset: 'Shore' }] }, { files: true, by: 'Codex' })).toThrow(/no beat nope/)
    expect(p.plan().scenes).toEqual([])
    expect(p.board().map(b => b.scene)).toEqual([undefined, undefined])
    const done = p.setPlanFrom({ link }, { files: true, by: 'Codex' })
    expect(done.linked).toEqual([{ beat: 'b1', scene: 's1' }, { beat: 'b2', scene: 's2' }])
    expect(p.plan().scenes.map(x => x.id)).toEqual(['s1', 's2'])
    expect(p.board().map(b => b.scene)).toEqual(['s1', 's2'])
    expect(p.planView().scenes[0]).toMatchObject({ asset: 'Shore', version: 1, in_s: 1, out_s: 3 })
    // changing a linked scene's range reports it as changed, and re-linking the same beat updates the Board
    const again = p.dryRunPlan({ link: [{ beat: 'b1', scene: 's1', in_s: 1.5 }] }, { files: true })
    expect(again).toMatchObject({ scenes: { added: [], removed: [], changed: ['s1'] } })
    expect(again).not.toHaveProperty('beats')
    // moving a scene without changing its fields is still a change the dry run reports
    const moved = p.dryRunPlan({ edit: [{ id: 's2', after: null }] }, { files: true })
    expect(moved).toMatchObject({ scenes: { added: [], removed: [], changed: [], reordered: true } })
    // moving and editing a scene in one edit reports both
    const movedAndChanged = p.dryRunPlan({ edit: [{ id: 's2', after: null, out_s: 5 }] }, { files: true })
    expect(movedAndChanged).toMatchObject({ scenes: { added: [], removed: [], changed: ['s2'], reordered: true } })
    expect(p.plan().scenes.map(x => x.id)).toEqual(['s1', 's2'])
  })

  it('flags duplicate scene ids a hand-edited plan lists twice in a dry run instead of reporting no change', () => {
    const { p } = production()
    const src = files()
    p.approveAsset(p.publish('Nahida', join(src, 'shot.mp4'), { title: 'Shore', slot: 'Shore', role: 'source' }).id)
    const scenes = [
      { id: 's1', asset: 'Shore', version: 1 },
      { id: 's2', asset: 'Shore', version: 1 }
    ]
    p.setPlanFrom({ scenes }, { files: true, by: 'Codex' })
    // a hand edit repeats a scene id; plan() keeps both entries, so the id-keyed diff would call this unchanged
    const cut = join(p.folder, '.conduit-studio', 'cut.json')
    const raw = JSON.parse(readFileSync(cut, 'utf8')) as { scenes: unknown[] }
    raw.scenes = [...raw.scenes, raw.scenes[0]]
    writeFileSync(cut, JSON.stringify(raw))
    const dry = p.dryRunPlan({ scenes }, { files: true })
    expect(dry).toMatchObject({ scenes: { added: [], removed: [], changed: [], duplicate_ids: ['s1'] } })
    // the real call rewrites the plan without the repeated scene, so the flagged dry run matches what it does
    p.setPlanFrom({ scenes }, { files: true, by: 'Codex' })
    expect(p.plan().scenes.map(x => x.id)).toEqual(['s1', 's2'])
    // a clean plan's diff carries no duplicate_ids
    expect(p.dryRunPlan({ edit: [{ id: 's2', after: null }] }, { files: true })).not.toHaveProperty('scenes.duplicate_ids')
  })

})

describe('Stage observability and Start here', () => {
  it('reads Stage state and scene-local frames without moving the Stage', async () => {
    const { p, renderer } = production()
    const calls: { url: string; times: number[] }[] = []
    const fake = renderer.frames
    renderer.frames = async (url, times, opts) => {
      calls.push({ url, times })
      return fake(url, times, opts)
    }
    // with no scene on the Stage, both version fields read 0, never null
    expect(p.stageState()).toMatchObject({ scene: null, version: 0, scenes: [] })
    p.setPlanFrom({ rate: 24, scenes: [{ id: 's13' }, { id: 's14' }] }, { files: true, by: 'Codex' })
    p.setStage({ scene: 's13', w: 1280, h: 720, dur: 4 })
    const st = p.stageState()
    expect(st).toMatchObject({ read_only: true, scene: 's13', version: 1, fps: 24, size: { w: 1280, h: 720 }, dur: 4 })
    expect(st.page).toContain('127.0.0.1:5173')
    expect(st.url).toContain('s13')
    expect(st.scenes).toEqual([
      { id: 's13', version: 1, on_stage: true },
      { id: 's14', version: 1 }
    ])
    expect(st.note).toMatch(/playhead is not kept/i)
    // scene-local frame 32 at 24 fps is 32/24 s into s13, read from the scene itself
    const local = await p.framesFor({ scene: 's13', frame: 32 })
    expect(local).toMatchObject({ scene: 's13', fps: 24 })
    expect(local.frames).toEqual([{ scene: 's13', version: local.version, frame: 32, time_s: +((32 / 24).toFixed(4)) }])
    expect(calls.at(-1)!.times).toEqual([+((32 / 24).toFixed(6))])
    expect(calls.at(-1)!.url).toContain('s13')
    expect(local.images[0].caption).toMatch(/^scene s13 v\d+ at 1\.33 s \(frame 32 at 24 fps\)$/)
    // seconds into the scene land on the same scene-local frame
    const bySec = await p.framesFor({ scene: 's13', at_s: 1.5 })
    expect(bySec.frames[0]).toMatchObject({ scene: 's13', frame: 36, time_s: 1.5 })
    // read-only: neither call moved the Stage's selected scene
    expect(p.stageState().scene).toBe('s13')
    expect(p.view('', null).stageScene).toBe('s13')
    // a frame alone has no scene to count from: refuse it instead of showing the Cut's contact sheet
    await expect(p.framesFor({ frame: 3 })).rejects.toThrow(/^frame needs scene/)
    await expect(p.framesFor({ scene: 'nope', frame: 1 })).rejects.toThrow(/no scene nope/)
    await expect(p.framesFor({ scene: 's13' })).rejects.toThrow(/give at_s.*or frame/)
    await expect(p.framesFor({ scene: 's13', frame: -1 })).rejects.toThrow(/whole frame number/)
    await expect(p.framesFor({ scene: 's13', frame: 1.5 })).rejects.toThrow(/whole frame number/)
    await expect(p.framesFor({ scene: 's13', frame: 1, at_s: 1 })).rejects.toThrow(/not both/)
    await expect(p.framesFor({ scene: 's13', frame: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] })).rejects.toThrow(/up to 12/)
  })

  it('reports version 0 for the Stage scene and plan scenes Studio has no state for', () => {
    const folder = tmp()
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(
      join(folder, '.conduit-studio', 'state.json'),
      JSON.stringify({ v: 1, stage: { w: 1280, h: 720, dur: 0, scene: 'unrendered' } })
    )
    writeFileSync(join(folder, '.conduit-studio', 'cut.json'), JSON.stringify({ page: null, scenes: [{ id: 'unrendered' }], music: null }))
    const { p } = production(folder)
    const st = p.stageState()
    expect(st).toMatchObject({ scene: 'unrendered', version: 0 })
    expect(st.scenes).toEqual([{ id: 'unrendered', version: 0, on_stage: true }])
  })

  it('bounds scene-local frames to the scene and applies sc.in only where its source starts at 0', async () => {
    const { p, renderer } = production()
    const calls: { url: string; times: number[] }[] = []
    const fake = renderer.frames
    renderer.frames = async (url, times, opts) => {
      calls.push({ url, times })
      return fake(url, times, opts)
    }
    // a code scene from 2 s to 4 s is 2 s long at its own start, and reads from source time 2
    p.setPlanFrom({ rate: 24, scenes: [{ id: 'code', in_s: 2, out_s: 4 }] }, { files: true, by: 'Codex' })
    const last = await p.framesFor({ scene: 'code', frame: 47 })
    expect(last.frames[0]).toMatchObject({ scene: 'code', frame: 47 })
    expect(calls.at(-1)!.times).toEqual([+(2 + 47 / 24).toFixed(6)])
    expect(calls.at(-1)!.url).toContain('code')
    await expect(p.framesFor({ scene: 'code', frame: 48 })).rejects.toThrow(/scene code is 2 s long/)
    await expect(p.framesFor({ scene: 'code', at_s: 2 })).rejects.toThrow(/scene code is 2 s long/)
    await p.framesFor({ scene: 'code', at_s: 0.5 })
    expect(calls.at(-1)!.times).toEqual([2.5])
    // a raw clip uses its file's length when the clip is longer than out
    const folder = tmp()
    writeFileSync(join(folder, 'clip.mp4'), 'clip')
    const clip = production(folder).p
    const asked: number[][] = []
    ;(clip as any).shots = async (_id: string, times: number[]) => (asked.push(times), times.map(() => PNG))
    const abs = join(folder, 'clip.mp4')
    ;(clip as any).lengths.set(abs, { stamp: (clip as any).stampOf(abs), s: 5 })
    clip.setPlanFrom({ rate: 24, scenes: [{ id: 'c', file: 'clip.mp4', in_s: 1, out_s: 4 }] }, { files: true, by: 'Codex' })
    await clip.framesFor({ scene: 'c', frame: 71 })
    expect(asked.at(-1)).toEqual([+(1 + 71 / 24).toFixed(6)])
    await expect(clip.framesFor({ scene: 'c', frame: 72 })).rejects.toThrow(/scene c is 3 s long/)
    await expect(clip.framesFor({ scene: 'c', at_s: 3 })).rejects.toThrow(/scene c is 3 s long/)
    // a range render command renders the scene from its start: out - in, no sc.in offset
    ;(p as any).shots = async (_id: string, times: number[]) => (asked.push(times), times.map(() => PNG))
    p.setPlanFrom(
      { rate: 24, scenes: [{ id: 'r', in_s: 2, out_s: 5, render: { cmd: 'sh', args: ['{from}', '{to}', '{out}'] } }] },
      { files: true, by: 'Codex' }
    )
    await p.framesFor({ scene: 'r', at_s: 1 })
    expect(asked.at(-1)).toEqual([1])
    await expect(p.framesFor({ scene: 'r', frame: 72 })).rejects.toThrow(/scene r is 3 s long/)
    await expect(p.framesFor({ scene: 'r', at_s: 3 })).rejects.toThrow(/scene r is 3 s long/)
    expect((await p.framesFor({ scene: 'r', frame: 71 })).frames[0]).toMatchObject({ scene: 'r', frame: 71 })
    // a finished render's own frame count sets the scene's length ahead of out
    ;(p as any).s.scenes.r = {
      id: 'r', hash: 'h', version: 1, approved: null, error: null,
      renders: [{ hash: 'h', version: 1, file: join(folder, 'r.mp4'), frames: 48, at: 1, fps: 24 }]
    }
    expect((await p.framesFor({ scene: 'r', frame: 47 })).seconds).toBe(2)
    await expect(p.framesFor({ scene: 'r', frame: 48 })).rejects.toThrow(/scene r is 2 s long/)
    await expect(p.framesFor({ scene: 'r', at_s: 2 })).rejects.toThrow(/scene r is 2 s long/)
    // a non-range render command also starts at 0, so sc.in offsets it
    p.setPlanFrom(
      { rate: 24, scenes: [{ id: 'full', in_s: 1, out_s: 3, render: { cmd: 'sh', args: ['{out}'] } }] },
      { files: true, by: 'Codex' }
    )
    await p.framesFor({ scene: 'full', at_s: 0.5 })
    expect(asked.at(-1)).toEqual([1.5])
  })

  it('gives a trimmed scene its own length, the one its frames are held to, not its render\'s', async () => {
    const { p } = production()
    ;(p as any).shots = async (_id: string, times: number[]) => times.map(() => PNG)
    p.setPlanFrom({ rate: 24, scenes: [{ id: 't', in_s: 1, out_s: 3, render: { cmd: 'sh', args: ['{out}'] } }] }, { files: true, by: 'Codex' })
    ;(p as any).s.scenes.t = { id: 't', hash: 'h', version: 1, approved: null, error: null, renders: [{ hash: 'h', version: 1, file: '/nonexistent/t.mp4', frames: 240, at: 1, fps: 24 }] }
    expect((await p.framesFor({ scene: 't', at_s: 1.9 })).seconds).toBe(2)
    await expect(p.framesFor({ scene: 't', at_s: 2 })).rejects.toThrow(/scene t is 2 s long/)
  })

  it('ignores a stale render for the scene length and a non-positive length', async () => {
    const { p } = production()
    const asked: number[][] = []
    ;(p as any).shots = async (_id: string, times: number[]) => (asked.push(times), times.map(() => PNG))
    // a range render command from 2 s to 5 s is 3 s long; the scene was edited since its only render (1 s at another
    // hash), so the stale render must not set the length and refuse frames the Cut already plays
    p.setPlanFrom(
      { rate: 24, scenes: [{ id: 'r', in_s: 2, out_s: 5, render: { cmd: 'sh', args: ['{from}', '{to}', '{out}'] } }] },
      { files: true, by: 'Codex' }
    )
    ;(p as any).s.scenes.r = {
      id: 'r', hash: 'new', version: 2, approved: null, error: null,
      renders: [{ hash: 'old', version: 1, file: '/nonexistent/r.mp4', frames: 24, at: 1, fps: 24 }]
    }
    const stale = await p.framesFor({ scene: 'r', at_s: 2.5 })
    expect(asked.at(-1)).toEqual([2.5])
    // the stale render no longer sets the scene length, so no seconds is reported for it
    expect(stale.seconds).toBeUndefined()
    await expect(p.framesFor({ scene: 'r', at_s: 3 })).rejects.toThrow(/scene r is 3 s long/)
    // a clip replaced by a shorter file while the plan keeps a larger in: min(1, 4) - 2 is negative, not a bound
    const folder = tmp()
    writeFileSync(join(folder, 'short.mp4'), 'clip')
    const clip = production(folder).p
    const clipAsked: number[][] = []
    ;(clip as any).shots = async (_id: string, times: number[]) => (clipAsked.push(times), times.map(() => PNG))
    const abs = join(folder, 'short.mp4')
    ;(clip as any).lengths.set(abs, { stamp: (clip as any).stampOf(abs), s: 1 })
    clip.setPlanFrom({ rate: 24, scenes: [{ id: 'c', file: 'short.mp4', in_s: 2, out_s: 4 }] }, { files: true, by: 'Codex' })
    await clip.framesFor({ scene: 'c', frame: 0 })
    expect(clipAsked.at(-1)).toEqual([2])
  })

  it('reads the Board once in facts, shelfView, outOfStep and the no-Cut offer', () => {
    const { p } = production()
    const src = tmp()
    for (const f of ['tone.wav', 'plate.mp4']) writeFileSync(join(src, f), f)
    p.publish('Nahida', join(src, 'tone.wav'), { title: 'Tone', slot: 'Tone' })
    p.publish('Nahida', join(src, 'plate.mp4'), { title: 'Plate', slot: 'Plate', role: 'source' })
    p.setBoardFrom([{ id: 'b1', title: 'Door opens', refs: ['Tone'] }], 'Codex')
    let n = 0
    const real = p.board.bind(p)
    ;(p as any).board = () => (n++, real())
    try {
      p.facts()
      expect(n).toBe(1)
      p.shelfView()
      expect(n).toBe(2)
      p.outOfStep()
      expect(n).toBe(3)
      p.noCutOffer()
      expect(n).toBe(4)
    } finally {
      delete (p as any).board
    }
  })

  it('shows slot and version in Start here and counts technical inputs apart from review requests', () => {
    const { p } = production()
    const src = tmp()
    for (const f of ['oath.wav', 'plate.mp4', 'room.wav', 'ref1.png']) writeFileSync(join(src, f), f)
    const oath = p.publish('Nahida', join(src, 'oath.wav'), { title: 'The Oath', slot: 'The Oath', role: 'audio' })
    p.approveAsset(oath.id)
    p.setPlanFrom({ music: 'The Oath' }, { files: true, by: 'Codex' })
    const facts = p.facts()
    expect(facts).toContain('Music: “The Oath” v1.')
    expect(facts.join('\n')).not.toContain(oath.sha)
    expect(p.shelfView().find(e => e.id === oath.id)?.role).toBe('audio')
    // technical inputs (sources, overlays, sounds) are not review requests, while approval status stays as it was
    p.publish('Nahida', join(src, 'plate.mp4'), { title: 'Plate', slot: 'Plate', role: 'source' })
    p.publish('Nahida', join(src, 'room.wav'), { title: 'Room tone', slot: 'Room tone', role: 'audio' })
    const look = p.publish('Nahida', join(src, 'ref1.png'), { title: 'Look', slot: 'Look', role: 'reference' })
    const waiting = p.facts()
    expect(waiting).toContain('1 shelf asset waiting for Eric’s review.')
    expect(waiting.join('\n')).toContain('2 technical inputs not approved yet (sources, overlays and sounds); they can be planned without a review.')
    expect(p.shelfItems().find(e => e.id === look.id)?.approved).toBe(false)
    expect(p.shelfItems().filter(e => ['Plate', 'Room tone'].includes(e.slot)).every(e => !e.approved)).toBe(true)
  })

  it('counts a beat-referenced audio slot as a review request and technical inputs apart in facts', () => {
    const { p } = production()
    const src = tmp()
    for (const f of ['tone.wav', 'plate.mp4']) writeFileSync(join(src, f), f)
    const tone = p.publish('Nahida', join(src, 'tone.wav'), { title: 'Tone', slot: 'Tone' })
    p.publish('Nahida', join(src, 'plate.mp4'), { title: 'Plate', slot: 'Plate', role: 'source' })
    p.setBoardFrom([{ id: 'b1', title: 'Door opens', refs: ['Tone'] }], 'Codex')
    // the beat ref makes the sound a reference, not an audio input: it waits for review while the source is technical
    expect(p.shelfView().find(e => e.id === tone.id)?.role).toBe('reference')
    const facts = p.facts()
    expect(facts).toContain('1 shelf asset waiting for Eric’s review.')
    expect(facts.join('\n')).toContain('1 technical input not approved yet (sources, overlays and sounds); they can be planned without a review.')
  })
})

describe('the MCP server', () => {
  let p: Production
  let server: StudioServer
  let cwd: string
  let started: Production[]

  beforeEach(async () => {
    cwd = tmp()
    p = production(cwd).p
    started = []
    const hub: StudioHub = {
      byId: id => [p, ...started].find(x => x.id === id),
      forAgent: info => [p, ...started].find(x => info.cwd?.startsWith(x.folder)),
      start: folder => {
        const s = production(folder).p
        started.push(s)
        return s
      },
      byTitle: title => [p, ...started].find(x => x.title === title),
      startRemote: title => {
        const s = production(tmp()).p
        s.configure({ title })
        started.push(s)
        return s
      }
    }
    server = new StudioServer(hub)
    await server.start()
  })
  afterEach(() => server.stop())

  const info = (o: Partial<AgentInfo> = {}): AgentInfo => ({ kind: 'mcp', name: 'Tester', pid: 1, cwd, ...o })
  const call = async (name: string, args: Record<string, unknown> = {}, who = info()) => {
    const r = (await server.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, who)) as { result: { isError?: boolean; content: { type: string; text?: string }[] } }
    return { error: r.result.isError, json: r.result.isError ? null : JSON.parse(r.result.content[0].text!), text: r.result.content[0].text!, content: r.result.content }
  }

  it('tells an agent Studio started to say whole-film things in its conversation, not as a studio_reply thread', async () => {
    const claude = info({ kind: 'claude-code', name: 'Claude', sessionId: 'studio-claude-abc123' })
    await call('studio_join', {}, claude)
    const r = await call('studio_reply', { text: 'Looks good' }, claude)
    expect(r.error).toBe(true)
    expect(r.text).toContain('plain words in this conversation')
    expect(p.view('', null).notes).toHaveLength(0)
  })

  it('answers studio_plan with what the Cut lacks of what was approved', async () => {
    writeFileSync(join(cwd, 'song.wav'), 'song')
    const pub = await call('studio_publish', { path: 'song.wav', title: 'Song', slot: 'Song', role: 'audio' })
    p.approveAsset(pub.json.id)
    expect((await call('studio_plan')).json.out_of_step).toEqual(['Approved and not in the Cut: “Song”.'])
    writeFileSync(join(cwd, 'a.mp4'), 'clip')
    expect((await call('studio_plan', { scenes: [{ id: 'a', file: 'a.mp4' }] })).json.out_of_step).toEqual(['Approved and not in the Cut: “Song”.'])
    expect((await call('studio_plan', { music: 'Song' })).json).not.toHaveProperty('out_of_step')
  })

  it('exposes read-only stage_state and scene-local frames through the MCP tools', async () => {
    p.setPlanFrom({ rate: 24, scenes: [{ id: 's13' }] }, { files: true, by: 'Codex' })
    p.setStage({ scene: 's13', w: 1280, h: 720, dur: 2 })
    const st = await call('studio_stage_state')
    expect(st.json).toMatchObject({ read_only: true, scene: 's13', version: 1, fps: 24, size: { w: 1280, h: 720 }, dur: 2 })
    expect(st.json.scenes).toEqual([{ id: 's13', version: 1, on_stage: true }])
    const fr = await call('studio_frames', { scene: 's13', frame: 32 })
    expect(fr.json.frames[0]).toMatchObject({ scene: 's13', frame: 32, time_s: 1.3333 })
    expect(fr.content.some(c => c.type === 'text' && /scene s13 v\d+ at 1\.33 s \(frame 32 at 24 fps\)/.test(c.text ?? ''))).toBe(true)
    expect((await call('studio_frames', { scene: 'nope', frame: 1 })).error).toBe(true)
    expect(p.stageState().scene).toBe('s13')
  })

  it('takes editorial roles on publish, classifies slots and links beats with a dry run', async () => {
    writeFileSync(join(cwd, 'clip.mp4'), 'clip')
    writeFileSync(join(cwd, 'master.mp4'), 'master')
    const pub = await call('studio_publish', { path: 'clip.mp4', title: 'Shore', slot: 'Shore', role: 'source' })
    expect(pub.json.role).toBe('source')
    const m = await call('studio_publish', { path: 'master.mp4', title: 'Final', slot: 'Final', role: 'master', source_cut: 'cut-9' })
    expect(m.json).toMatchObject({ role: 'master', source_cut: 'cut-9' })
    p.approveAsset(m.json.id)
    expect((await call('studio_find', { query: 'Final' })).json.assets[0]).toMatchObject({ role: 'master', source_cut: 'cut-9' })
    expect((await call('studio_classify', { slot: 'Shore', role: 'overlay' })).json).toMatchObject({ ok: true, slot: 'Shore', role: 'overlay' })
    expect((await call('studio_classify', { slot: 'Shore', role: 'master', source_cut: 'cut-9' })).json.role).toBe('master')
    expect((await call('studio_classify', { slot: 'Shore', role: 'nope' })).error).toBe(true)
    expect(didOf('studio_plan', { edit: [{ id: 'a' }], dry_run: true }, { dry_run: true })).toBeNull()
    expect(didOf('studio_classify', { slot: 'Shore', role: 'source' }, {})).toEqual({ kind: 'plan', what: 'classified Shore as source' })
    p.approveAsset(pub.json.id)
    p.setBoardFrom([{ id: 'b1', title: 'Door opens' }], 'Codex')
    p.classify('Shore', 'source')
    const dry = await call('studio_plan', { dry_run: true, link: [{ beat: 'b1', scene: 's1', asset: 'Shore', in_s: 0, out_s: 2 }] })
    expect(dry.json).toMatchObject({ dry_run: true, scenes: { added: ['s1'] }, beats: [{ beat: 'b1', before: null, after: 's1' }] })
    expect(p.plan().scenes).toEqual([])
    const linked = await call('studio_plan', { link: [{ beat: 'b1', scene: 's1', asset: 'Shore', in_s: 0, out_s: 2 }] })
    expect(linked.json.linked).toEqual([{ beat: 'b1', scene: 's1' }])
    expect(p.plan().scenes.map(x => x.id)).toEqual(['s1'])
    expect(p.board()[0].scene).toBe('s1')
  })

  it('reads and changes the Cut\'s plan with studio_plan: files in the folder, code scenes and shelf music', async () => {
    writeFileSync(join(cwd, 'a.mp4'), 'clip')
    writeFileSync(join(cwd, 'song.wav'), 'song')
    await call('studio_publish', { path: 'song.wav', title: 'Song', slot: 'Song' })
    const r = await call('studio_plan', { page: 'http://127.0.0.1:5173/', scenes: [{ id: 'intro' }, { id: 'a', file: 'a.mp4', xfadeIn: 6 }], music: 'Song' })
    expect(r.error).toBeFalsy()
    expect(p.plan()).toMatchObject({ page: 'http://127.0.0.1:5173/', scenes: [{ id: 'intro' }, { id: 'a', file: 'a.mp4', xfadeIn: { value: 6, rate: 30 } }] })
    expect(r.json.music).toMatchObject({ asset: 'Song', version: 1 })
    expect((await call('studio_plan', { scenes: [{ id: 'b', file: 'missing.mp4' }] })).error).toBe(true)
    expect((await call('studio_plan')).json.scenes).toHaveLength(2)
  })

  it('takes times in seconds or a clip’s own frames, keeps them as given, and changes one scene at a time', async () => {
    for (const f of ['a.mp4', 'b.mp4', 'c.mp4']) writeFileSync(join(cwd, f), f)
    const r = await call('studio_plan', { rate: 24, scenes: [{ id: 'a', file: 'a.mp4', in_s: 1.5, out: { value: 96, rate: 24 } }, { id: 'b', file: 'b.mp4', in: 12 }] })
    expect(r.error).toBeFalsy()
    expect(r.json.rate).toBe(24)
    // seconds stay seconds, a clip's frames stay its frames, a plain number is a frame at the Cut's rate
    expect(p.plan().scenes).toEqual([
      { id: 'a', file: 'a.mp4', in: { value: 1.5, rate: 1 }, out: { value: 96, rate: 24 } },
      { id: 'b', file: 'b.mp4', in: { value: 12, rate: 24 } }
    ])
    expect(r.json.scenes[0]).toMatchObject({ in_s: 1.5, out_s: 4 })
    // one scene changes without the rest being sent: a trim, a new scene placed after another, one taken out
    const e = await call('studio_plan', { edit: [{ id: 'a', out_s: 3 }, { id: 'c', file: 'c.mp4', after: 'a', xfade_s: 0.5 }], remove: ['b'] })
    expect(e.error).toBeFalsy()
    expect(p.plan().scenes.map(x => x.id)).toEqual(['a', 'c'])
    expect(p.plan().scenes[0]).toEqual({ id: 'a', file: 'a.mp4', in: { value: 1.5, rate: 1 }, out: { value: 3, rate: 1 } })
    expect(p.plan().scenes[1].xfadeIn).toEqual({ value: 0.5, rate: 1 })
    // moved first, a trim cleared
    await call('studio_plan', { edit: [{ id: 'c', after: null, xfade_s: null }, { id: 'a', in_s: null }] })
    expect(p.plan().scenes).toEqual([{ id: 'c', file: 'c.mp4' }, { id: 'a', file: 'a.mp4', out: { value: 3, rate: 1 } }])
    expect((await call('studio_plan', { edit: [{ id: 'a', in_s: 1, in: 3 }] })).text).toMatch(/not both/)
    expect((await call('studio_plan', { edit: [{ id: 'a', in_s: 4 }] })).text).toMatch(/out must come after in/)
    expect((await call('studio_plan', { remove: ['nope'] })).text).toMatch(/no scene nope/)
    expect((await call('studio_plan', { edit: [{ id: 'd', file: 'a.mp4', after: 'nope' }] })).text).toMatch(/no scene nope/)
    expect((await call('studio_plan', { scenes: [], edit: [] })).text).toMatch(/not both/)
    expect((await call('studio_plan', { rate: 31 })).text).toMatch(/23.976/)
    // NTSC is kept exactly, and back to 30 the plan names no rate
    await call('studio_plan', { rate: 29.97 })
    expect(p.fps()).toBe(30000 / 1001)
    await call('studio_plan', { rate: 30 })
    expect(p.plan().rate).toBeUndefined()
  })

  it('takes a scene’s operations as a stack, names each, changes one value alone, and says what a wrong one should be', async () => {
    for (const f of ['a.mp4', 'logo.png', 'hit.wav']) writeFileSync(join(cwd, f), f)
    const ops = [
      { op: 'flip', h: true },
      { op: 'crop', left: 40 },
      { op: 'transform', id: 'push', scale: [{ t: 0, v: 1 }, { t: 4, v: 1.15, ease: 'easeInOut' }], anchorX: -200 },
      { op: 'speed', rate: [{ t: 0, v: 1 }, { t: 1, v: 1.4 }] },
      { op: 'layer', file: 'logo.png', at: 1, blend: 'screen', opacity: [{ t: 0, v: 0 }, { t: 0.5, v: 1 }] },
      { op: 'dip', color: '#FFFFFF', amount: [{ t: 0, v: 1 }, { t: 0.1, v: 0 }] }
    ]
    const r = await call('studio_plan', { scenes: [{ id: 'a', file: 'a.mp4', ops }], audio: [{ file: 'hit.wav', scene: 'a', at: 1.2, gain: -6 }], musicGain: [{ t: 0, v: 0 }, { t: 2, v: -9 }] })
    expect(r.error).toBeFalsy()
    const got = p.plan()
    expect(got.scenes[0].ops!.map(o => o.id)).toEqual(['flip1', 'crop1', 'push', 'speed1', 'layer1', 'dip1'])
    expect(got.scenes[0].ops![5]).toMatchObject({ color: '#ffffff' })
    expect(got.audio).toEqual([{ id: 'sound1', file: 'hit.wav', scene: 'a', at: 1.2, gain: -6 }])
    expect(r.json.version).toMatch(/^\w{10}$/)
    expect(r.json.scenes[0].made_by_studio).toBe(true)
    // one value, by scene and operation id; and a sound's
    const s = await call('studio_plan', { base_version: r.json.version, set: [{ scene: 'a', op: 'push', param: 'scale', value: 1.3 }, { sound: 'sound1', param: 'gain', value: [{ t: 0, v: 0 }, { t: 0.2, v: -20 }] }] })
    expect(s.error).toBeFalsy()
    expect(p.plan().scenes[0].ops![2]).toMatchObject({ id: 'push', scale: 1.3, anchorX: -200 })
    expect(p.plan().audio![0].gain).toEqual([{ t: 0, v: 0 }, { t: 0.2, v: -20 }])
    expect(p.plan().scenes[0].ops![4]).toMatchObject({ file: 'logo.png' }) // a layer keeps its picture
    // made against the plan before that: refused, nothing changed
    expect((await call('studio_plan', { base_version: r.json.version, set: [{ scene: 'a', op: 'push', param: 'scale', value: 2 }] })).text).toMatch(/changed since/)
    expect(p.plan().scenes[0].ops![2]).toMatchObject({ scale: 1.3 })
    const wrong = async (args: Record<string, unknown>) => (await call('studio_plan', args)).text
    expect(await wrong({ set: [{ scene: 'a', op: 'nope', param: 'scale', value: 1 }] })).toMatch(/no operation nope \(it has flip1, crop1, push/)
    expect(await wrong({ set: [{ scene: 'a', op: 'push', param: 'color', value: 1 }] })).toMatch(/transform has no color/)
    expect(await wrong({ set: [{ scene: 'a', op: 'push', param: 'scale', value: 99 }] })).toMatch(/0.01 to 20/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'blur' }] }] })).toMatch(/op is one of/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'transform', x: [{ t: 1, v: 0 }, { t: 1, v: 5 }] }] }] })).toMatch(/two keys at 1 s/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'transform', x: [{ t: 0, v: 0, ease: 'bounce' }] }] }] })).toMatch(/easeInOut/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'flip' }] }] })).toMatch(/flip h/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'dip', color: 'white', amount: 1 }] }] })).toMatch(/#rrggbb/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'remap', src: 2 }] }] })).toMatch(/two or more/)
    expect(await wrong({ edit: [{ id: 'a', ops: [{ op: 'layer', file: 'nope.png' }] }] })).toMatch(/not a video or a still/)
    expect(await wrong({ audio: [{ file: 'hit.wav', scene: 'nope' }] })).toMatch(/no scene nope/)
    expect(await wrong({ edit: [{ id: 'card', file: 'logo.png' }] })).toMatch(/still shows for as long as its out/)
    // null takes the stack away
    await call('studio_plan', { edit: [{ id: 'a', ops: null }] })
    expect(p.plan().scenes[0].ops).toBeUndefined()
  })

  it('reads a cut.json from before times had rates as frames at 30 fps', () => {
    writeFileSync(join(cwd, 'a.mp4'), 'a')
    mkdirSync(join(cwd, '.conduit-studio'), { recursive: true })
    writeFileSync(join(cwd, '.conduit-studio', 'cut.json'), JSON.stringify({ scenes: [{ id: 'a', file: 'a.mp4', in: 15, out: 45, xfadeIn: 0 }] }))
    expect(p.plan().scenes).toEqual([{ id: 'a', file: 'a.mp4', in: { value: 15, rate: 30 }, out: { value: 45, rate: 30 }, xfadeIn: { value: 0, rate: 30 } }])
    expect(p.planView().scenes[0]).toMatchObject({ in_s: 0.5, out_s: 1.5 })
  })

  it('narrows the sources list and folds copies of a clip under the one kept', async () => {
    for (const f of ['clip7.mp4', 'clip7_1_prob4.mp4', 'clip8.mp4', 'song.wav']) writeFileSync(join(cwd, f), f)
    p.rescan()
    const all = (await call('studio_sources')).json.sources as { file: string }[]
    expect(all.map(x => x.file).sort()).toEqual(['clip7.mp4', 'clip7_1_prob4.mp4', 'clip8.mp4', 'song.wav'])
    const marked = await call('studio_sources', { copies: [{ file: 'clip7.mp4', of: 'clip7_1_prob4.mp4' }] })
    expect(marked.json.copies_hidden).toBe(1)
    expect(marked.json.sources.find((x: { file: string }) => x.file === 'clip7_1_prob4.mp4').copies).toEqual(['clip7.mp4'])
    expect(marked.json.sources.map((x: { file: string }) => x.file)).not.toContain('clip7.mp4')
    expect((await call('studio_sources', { kind: 'audio' })).json.sources.map((x: { file: string }) => x.file)).toEqual(['song.wav'])
    const q = await call('studio_sources', { query: 'clip8' })
    expect(q.json.sources.map((x: { file: string }) => x.file)).toEqual(['clip8.mp4'])
    expect(q.json.left_out).toMatch(/2 of 3/)
    // a copy the plan uses is listed where it is used
    await call('studio_plan', { scenes: [{ id: 'seven', file: 'clip7.mp4' }] })
    expect((await call('studio_sources')).json.sources.map((x: { file: string }) => x.file)).toContain('clip7.mp4')
    // unmarked, it is a source of its own again
    await call('studio_sources', { copies: [{ file: 'clip7.mp4', of: null }] })
    expect((await call('studio_sources')).json.copies_hidden).toBeUndefined()
    expect((await call('studio_sources', { copies: [{ file: 'clip8.mp4', of: 'clip8.mp4' }] })).text).toMatch(/itself/)
  })

  it('answers initialize, lists its tools and ignores notifications', async () => {
    const init = (await server.rpc({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, {})) as { result: { protocolVersion: string; serverInfo: { name: string } } }
    expect(init.result.protocolVersion).toBe('2025-03-26')
    expect(init.result.serverInfo.name).toBe('conduit-studio')
    const list = (await server.rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {})) as { result: { tools: { name: string }[] } }
    expect(list.result.tools.map(t => t.name)).toEqual(STUDIO_TOOLS.map(t => t.name))
    expect(await server.rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, {})).toBeNull()
  })

  it('answers a client with an older copy of studio_plan plainly', async () => {
    // the join answer carries the plan's fields and the ops as Studio takes them now
    const j = await call('studio_join')
    const ref = j.json.plan_reference as string
    expect(ref).toContain('in_s')
    expect(ref).toContain('ops: ')
    expect(ref).toContain('speed {rate}')
    writeFileSync(join(cwd, 'a.mp4'), 'take')
    p.setPlanFrom({ scenes: [{ id: 'a', file: 'a.mp4' }] }, { files: true, by: 'Claude' })
    // a list sent as text says so, rather than complaining about an id
    expect(() => p.setPlanFrom({ edit: '[{"id":"a","out_s":1}]' }, { files: true, by: 'Claude' })).toThrow(/edit came as text/)
    expect(() => p.setPlanFrom({ scenes: '[]' }, { files: true, by: 'Claude' })).toThrow(/scenes came as text/)
    expect(() => p.setPlanFrom({ edit: ['{"id":"a"}'] }, { files: true, by: 'Claude' })).toThrow(/edit 1 is text/)
    expect(() => p.setPlanFrom({ scenes: ['a'] }, { files: true, by: 'Claude' })).toThrow(/scene 1 is text/)
    // null clears the page; so does the text "null" an older copy sends for it
    p.setPlanFrom({ page: 'http://localhost:5173/' }, { files: true, by: 'Claude' })
    expect(p.plan().page).toBe('http://localhost:5173/')
    p.setPlanFrom({ page: 'null' }, { files: true, by: 'Claude' })
    expect(p.plan().page).toBeNull()
    p.setPlanFrom({ page: 'http://localhost:5173/' }, { files: true, by: 'Claude' })
    p.setPlanFrom({ page: null }, { files: true, by: 'Claude' })
    expect(p.plan().page).toBeNull()
    expect(JSON.parse(readFileSync(join(cwd, '.conduit-studio', 'cut.json'), 'utf8')).page).toBeNull()
  })

  it('reads a scene page saved as the text "null" as no page, and never saves one', () => {
    const folder = tmp()
    mkdirSync(join(folder, '.conduit-studio'), { recursive: true })
    writeFileSync(join(folder, '.conduit-studio', 'state.json'), JSON.stringify({ v: 1, id: 'nullpage', title: 'Anime', sceneUrl: 'null' }))
    const { p } = production(folder)
    expect(p.view('', null).page).toBe('http://127.0.0.1:5173/')
    p.configure({ sceneUrl: 'null' })
    p.configure({ sceneUrl: '  ' })
    expect(p.view('', null).page).toBe('http://127.0.0.1:5173/')
    p.configure({ sceneUrl: 'http://localhost:3000/' })
    expect(p.view('', null).page).toBe('http://localhost:3000/')
  })

  it('takes a list an older tool copy sent as JSON text, says when it is not, and names scenes a replace dropped', async () => {
    await call('studio_join')
    writeFileSync(join(cwd, 'a.mp4'), 'take')
    await call('studio_plan', { scenes: [{ id: 'a', file: 'a.mp4' }, { id: 'b', file: 'a.mp4' }, { id: 'c', file: 'a.mp4' }] })
    // edit, and ops inside it, as text: parsed when it is valid JSON of that shape
    const ok = await call('studio_plan', { edit: '[{"id":"a","out_s":1.5,"ops":"[{\\"op\\":\\"flip\\",\\"h\\":true}]"}]', musicFadeIn: 'null' })
    expect(ok.error).toBeFalsy()
    const a = p.plan().scenes.find(x => x.id === 'a')!
    expect(a.out).toEqual({ value: 1.5, rate: 1 })
    expect(a.ops?.[0]).toMatchObject({ op: 'flip', h: true })
    // text that is not a list says so, never a complaint about an id
    const bad = await call('studio_plan', { edit: 'a: out 1.5' })
    expect(bad.error).toBe(true)
    expect(bad.text).toContain('edit arrived as text, not a list')
    // a whole-plan replace names what it took out
    const r = await call('studio_plan', { scenes: [{ id: 'a', file: 'a.mp4' }] })
    expect(r.json.dropped).toEqual(['b', 'c'])
    expect((await call('studio_plan')).json.dropped).toBeUndefined()
    // a field that also takes text: "null" is none and a JSON list is the list, other text stays text
    const schema = { type: 'object', properties: { music: { type: ['string', 'null'] }, set: { type: 'array', items: { type: 'object', properties: { value: { type: ['number', 'string', 'array'] } } } } } }
    expect(argsFromText(schema, { music: 'null', set: [{ value: '[{"t":0,"v":1}]' }] })).toEqual({ music: null, set: [{ value: [{ t: 0, v: 1 }] }] })
    expect(argsFromText(schema, { music: 'song.wav', set: [{ value: '[not json' }, { value: 'ease' }] })).toEqual({ music: 'song.wav', set: [{ value: '[not json' }, { value: 'ease' }] })
  })

  it('says where the Working Cut plays a moment of a source a note points at', () => {
    ;(p as any).sources = () => [{ file: 'fight.mp4', name: 'fight', uses: [{ scene: 'b', from_s: 10, to_s: 20 }] }]
    // b plays 10 s of fight.mp4 from 10 s into the Cut; c crossfades a second over b's end
    ;(p as any).s.cuts.working = { key: 'k', file: join(cwd, 'cut.mp4'), frames: 870, starts: [0, 300, 570], items: [{ id: 'a', in: 0, out: 300 }, { id: 'b', in: 300, out: 600 }, { id: 'c', in: 0, out: 300, xfadeIn: 30 }], missing: [], at: 1 }
    const s = (p as any).sourceAnchor(join(cwd, 'fight.mp4'), 15, 15)
    expect(s.in_cut).toEqual([{ scene: 'b', cut_s: 15 }])
    expect(describeAnchor({ source: s })).toContain('used in b, at 15.00 s of the Working Cut')
    // b's last moments still play at their own pace under the crossfade, not squeezed into the time before it
    expect((p as any).sourceAnchor(join(cwd, 'fight.mp4'), 19.9, 19.9).in_cut).toEqual([{ scene: 'b', cut_s: 19.9 }])
    // a moment the Cut doesn't use says so
    expect((p as any).sourceAnchor(join(cwd, 'fight.mp4'), 30, 30).in_cut).toBeUndefined()
    // a Cut that records no rate was assembled at 30, whatever the plan's rate is now
    const plan = (p as any).plan.bind(p)
    ;(p as any).plan = () => ({ ...plan(), rate: 24 })
    expect((p as any).sourceAnchor(join(cwd, 'fight.mp4'), 15, 15).in_cut).toEqual([{ scene: 'b', cut_s: 15 }])
    // a retimed scene has no one place for a source moment: left out, not guessed
    ;(p as any).plan = () => ({ ...plan(), scenes: [{ id: 'a' }, { id: 'b', file: 'fight.mp4', ops: [{ op: 'speed', rate: 2 }] }] })
    expect((p as any).sourceAnchor(join(cwd, 'fight.mp4'), 15, 15).in_cut).toBeUndefined()
    ;(p as any).plan = plan
  })

  it("closes a note with frames of the note's own scene, not the Stage's shorter one", async () => {
    const you = (await call('studio_join')).json.you as string
    const st = (p as any).s
    st.stage = { ...st.stage, scene: 'short', dur: 5.04 }
    st.scenes.long = { id: 'long', hash: 'h', version: 1, renders: [{ hash: 'h', version: 1, file: join(cwd, 'long.mp4'), frames: 900, at: 1, fps: 30 }], approved: null, error: null }
    const asked: number[][] = []
    ;(p as any).shots = async (_id: string, ts: number[]) => (asked.push(ts), ts.map(() => Buffer.from('x')))
    st.notes.push({ id: 'N-9', text: 'tighter', to: you, status: 'sent', created: 1, scene: 'long', t: 20.5 })
    const ack = await call('studio_ack', { id: 'N-9', summary: 'done' })
    expect(asked[0]).toContain(20.5)
    expect(ack.content.some(c => c.type === 'text' && !!c.text?.includes('now, long at 20.50 s (frame 615) = the frame of the note'))).toBe(true)
  })

  it('joins the agent on its first call and hands it its notes with pictures', async () => {
    const join1 = await call('studio_join')
    expect(join1.json.brief).toContain('CollaborativeIA Studio')
    const agentId = join1.json.you as string
    await p.addChange({ where: 'stage', t: 1, text: 'Bigger', now: true, to: agentId })
    const notes = await call('studio_notes')
    expect(notes.json.notes[0].text).toBe('Bigger')
    expect(notes.content.some(c => c.type === 'image')).toBe(true)
    const ack = await call('studio_ack', { id: notes.json.notes[0].id, summary: 'done' })
    expect(ack.error).toBeFalsy()
  })

  it('keeps the steps an agent reports with its status, and when the work started', async () => {
    const you = (await call('studio_join')).json.you as string
    const r = await call('studio_status', {
      text: 'Cutting the chorus',
      steps: [
        { text: 'Read the notes', state: 'done' },
        { text: 'Cut the chorus', state: 'now', progress: 1.7 },
        { text: 'Render', state: 'next', progress: 0.5 },
        { text: '   ', state: 'now' },
        { text: 'Odd', state: 'later' },
      ],
    })
    expect(r.error).toBeFalsy()
    const a = p.agentById(you)!
    expect(a.status).toBe('Cutting the chorus')
    // a step with no words is dropped, an unknown state reads as still to come;
    // progress is only kept on the step underway, at most 1
    expect(a.steps).toEqual([
      { text: 'Read the notes', state: 'done' },
      { text: 'Cut the chorus', state: 'now', progress: 1 },
      { text: 'Render', state: 'next' },
      { text: 'Odd', state: 'next' },
    ])
    const since = a.since
    expect(since).toBeGreaterThan(0)
    // the next update in the same run keeps when it started
    await call('studio_status', { text: 'Rendering', steps: [{ text: 'Cut the chorus', state: 'done' }, { text: 'Render', state: 'now', progress: 0.25 }] })
    expect(p.agentById(you)!.since).toBe(since)
    // a status with no steps leaves the steps as they were
    await call('studio_status', { text: 'Rendering, nearly there' })
    expect(p.agentById(you)!.steps).toHaveLength(2)
    expect(p.agentById(you)!.since).toBe(since)
    // a new list with none done, left unfinished, is a new piece of work with its own start
    await call('studio_status', { text: 'Starting the outro', steps: [{ text: 'Find the last line', state: 'now' }, { text: 'Trim', state: 'next' }] })
    const outro = p.agentById(you)!.since
    expect(outro).toBeGreaterThan(since!)
    // a revised list with a step put in front, sharing the rest, is the same work
    await call('studio_status', { text: 'Reading first', steps: [{ text: 'Read the lyrics', state: 'now' }, { text: 'Find the last line', state: 'next' }, { text: 'Trim', state: 'next' }] })
    expect(p.agentById(you)!.since).toBe(outro)
    // its first step sent again, still underway, keeps that start
    await call('studio_status', { text: 'Still looking', steps: [{ text: 'Find the last line', state: 'now', progress: 0.5 }, { text: 'Trim', state: 'next' }] })
    expect(p.agentById(you)!.since).toBe(outro)
    // an empty list clears them
    await call('studio_status', { text: 'Idle', steps: [] })
    expect(p.agentById(you)!.steps).toBeUndefined()
    expect(p.agentById(you)!.since).toBeUndefined()
  })

  it('keeps what an agent last did for the Room, and clears its line when it comes back after a long quiet', async () => {
    const you = (await call('studio_join')).json.you as string
    // a read does nothing the person would see
    await call('studio_notes')
    expect(p.agentById(you)!.did).toBeUndefined()
    await call('studio_need', { slot: 'Lantern sky', prompt: 'Paper lanterns at night' })
    expect(p.agentById(you)!.did).toMatchObject({ kind: 'need', what: 'Lantern sky' })
    await call('studio_board', { beats: [{ id: 'open', title: 'Open' }] })
    expect(p.agentById(you)!.did).toMatchObject({ kind: 'board' })
    await call('studio_board')
    expect(p.agentById(you)!.did?.kind).toBe('board')
    expect(didOf('studio_publish', {}, { unchanged: true })).toBeNull()
    expect(didOf('studio_publish', {}, { title: 'Sky', version: 2 })).toEqual({ kind: 'publish', what: 'Sky v2' })
    expect(didOf('studio_plan', {}, {})).toBeNull()
    // a page is a file: from a bot on another computer it changes nothing
    expect(didOf('studio_plan', { page: 'x.png' }, {}, true)).toBeNull()
    expect(didOf('studio_plan', { page: 'x.png' }, {})).toEqual({ kind: 'plan' })
    // closing a closed note again changes nothing, and keeping one open answers it rather than closing it
    expect(didOf('studio_ack', { done: true }, { already: true })).toBeNull()
    expect(didOf('studio_ack', { done: false }, {})).toEqual({ kind: 'reply' })
    expect(didOf('studio_ack', {}, {})).toEqual({ kind: 'ack' })
    expect(didOf('studio_reply', { id: 'N-1', text: 'done' }, {})).toEqual({ kind: 'reply' })
    expect(didOf('studio_reply', { text: 'rough cut is up' }, {})).toEqual({ kind: 'film' })
    // a status line set before a long quiet is gone at the next call: it was about work before
    await call('studio_status', { text: 'Rebuilding the plaza', steps: [{ text: 'Plaza', state: 'now' }] })
    await call('studio_notes')
    expect(p.agentById(you)!.status).toBe('Rebuilding the plaza')
    // even when closing a note cleared lastCall (it reads idle then), the quiet counts from its last call
    const ag = p.agentById(you)!
    ag.lastCall = 0
    ag.seen! -= STATUS_STALE_MS + 1
    await call('studio_notes')
    expect(p.agentById(you)!).toMatchObject({ status: null })
    expect(p.agentById(you)!.steps).toBeUndefined()
    expect(p.agentById(you)!.since).toBeUndefined()
    // a state saved before seen was kept, closed (lastCall 0): its quiet counts from its join
    await call('studio_status', { text: 'Old line' })
    delete ag.seen
    ag.lastCall = 0
    ag.joined -= STATUS_STALE_MS + 1
    await call('studio_notes')
    expect(p.agentById(you)!.status).toBeNull()
    // joining again after a long quiet is coming back too
    await call('studio_status', { text: 'Shrine fight next' })
    p.agentById(you)!.seen! -= STATUS_STALE_MS + 1
    await call('studio_join')
    expect(p.agentById(you)!.status).toBeNull()
  })

  it('joins a production by its name, wherever the agent works, and keeps its later calls there', async () => {
    const other = production(tmp()).p
    other.configure({ title: 'Other' })
    started.push(other)
    // from inside p's folder, as Claude desktop or any agent with one fixed config would
    const j = await call('studio_join', { production: 'Other' })
    expect(j.json.production).toBe('Other')
    await call('studio_status', { text: 'cutting the intro' })
    expect(other.agentById(j.json.you as string)?.status).toBe('cutting the intro')
    expect((await call('studio_join', { production: 'Nope' })).error).toBe(true)
    // start=true with the name of one that exists joins it rather than starting another
    expect((await call('studio_join', { production: 'Other', start: true })).json.production).toBe('Other')
    expect(started).toHaveLength(1)
    // so does a start's title that is already a production's name
    expect((await call('studio_join', { start: true, title: 'Other' }, info({ cwd: tmp() }))).json.production).toBe('Other')
    expect(started).toHaveLength(1)
    // a name nothing answers to, from inside p's folder, says so instead of joining p
    const missing = await call('studio_join', { production: 'Elsewhere', start: true })
    expect(missing.error).toBe(true)
    expect(missing.text).toContain('already belongs to')
    // and with no folder to start it in, says that
    expect((await call('studio_join', { production: 'Elsewhere', start: true }, info({ cwd: 'relative' }))).text).toContain('no folder to start it in')
    // a join without a name goes by the folder again
    expect((await call('studio_join')).json.production).toBe(p.title)
  })

  it('starts a production in the agent folder only when asked', async () => {
    const elsewhere = tmp()
    expect((await call('studio_notes', {}, info({ cwd: elsewhere }))).error).toBe(true)
    const r = await call('studio_join', { start: true, title: 'Promo' }, info({ cwd: elsewhere }))
    expect(r.error).toBeFalsy()
    expect(started).toHaveLength(1)
    expect(started[0].folder).toBe(elsewhere)
  })

  it('writes the kit and fetched assets only inside the project', async () => {
    const kit = await call('studio_kit')
    expect(kit.json.wrote).toBe(join(cwd, 'src', KIT_FILE))
    expect(readFileSync(kit.json.wrote, 'utf8')).toContain('attachStudio')
    expect((await call('studio_kit', { dest: '../outside.ts' })).error).toBe(true)

    mkdirSync(join(cwd, 'art'))
    writeFileSync(join(cwd, 'art', 'bg.png'), 'pixels')
    const pub = await call('studio_publish', { path: 'art/bg.png', title: 'Background', slot: 'Closing card' })
    expect(pub.json.version).toBe(1)
    expect((await call('studio_find', { query: 'closing' })).json.assets).toHaveLength(1)
    // the same file again, said approved in the agent's chat: marked for the person to confirm, never approved
    expect((await call('studio_publish', { path: 'art/bg.png', title: 'Background', slot: 'Closing card', approved_in_chat: true })).json.unchanged).toBe(true)
    expect(p.shelfItems()[0]).toMatchObject({ saidApproved: true, approved: false })
    // published without its prompt, the agent is told to give it; given on the same file again, it's kept and the nudge stops
    expect(pub.json.prompt_missing).toMatch(/No prompt given/)
    // a prompt without its generator is asked for the tool
    expect((await call('studio_publish', { path: 'art/bg.png', title: 'Background', slot: 'Closing card', prompt: 'Soft gold gradient, film grain' })).json.prompt_missing).toMatch(/No tool given/)
    const again = await call('studio_publish', { path: 'art/bg.png', title: 'Background', slot: 'Closing card', tool: 'Midjourney' })
    expect(again.json.prompt_missing).toBeUndefined()
    expect(p.shelfItems()[0]).toMatchObject({ prompt: 'Soft gold gradient, film grain', tool: 'Midjourney' })
    // the person's own file, published again by an agent, has no prompt to ask for
    writeFileSync(join(cwd, 'art', 'mine.png'), 'own pixels')
    const own = await p.addOwn(join(cwd, 'art', 'mine.png'))
    const ownAgain = (await call('studio_publish', { path: 'art/mine.png', title: own.title, slot: own.slot })).json
    expect(ownAgain.unchanged).toBe(true)
    expect(ownAgain).not.toHaveProperty('prompt_missing')
    expect((await call('studio_fetch', { slot: 'Closing card', dest: '../../x.png' })).error).toBe(true)
    const got = await call('studio_fetch', { slot: 'Closing card', dest: 'public/card.png' })
    expect(readFileSync(got.json.wrote, 'utf8')).toBe('pixels')
  })

  const http = (path: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; body: string; headers: Record<string, unknown> }>((ok, fail) => {
      const req = request({ host: '127.0.0.1', port: server.port, path, method: o.method ?? 'GET', headers: o.headers }, res => {
        let b = ''
        res.on('data', c => (b += c))
        res.on('end', () => ok({ status: res.statusCode!, body: b, headers: res.headers }))
      })
      req.on('error', fail)
      req.end(o.body)
    })

  it('needs its key and refuses requests from web pages', async () => {
    const rpc = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
    expect((await http('/mcp', { method: 'POST', body: rpc })).status).toBe(401)
    expect((await http('/mcp', { method: 'POST', body: rpc, headers: { authorization: `Bearer ${server.key}`, origin: 'https://example.com' } })).status).toBe(403)
    const r = await http('/mcp', { method: 'POST', body: rpc, headers: { authorization: `Bearer ${server.key}` } })
    expect(r.status).toBe(200)
    expect(JSON.parse(r.body).result).toEqual({})
  })

  it('serves a clip scene as a player page and its file, and nothing that is not a clip in the plan', async () => {
    writeFileSync(join(cwd, 'shot.mp4'), 'video bytes')
    writeFileSync(join(cwd, 'secret.txt'), 'no')
    p.setPlan({ page: null, scenes: [{ id: 'shot', file: 'shot.mp4' }, { id: 'odd', file: 'secret.txt' }], music: null })
    const page = await http(`/p/${p.id}/clip/shot?k=${server.key}&v=1`)
    expect(page.status).toBe(200)
    expect(page.body).toContain(`/p/${p.id}/src/shot?k=${server.key}&v=1`)
    expect(page.headers['content-security-policy']).toContain("default-src 'none'")
    const src = await http(`/p/${p.id}/src/shot?k=${server.key}`, { headers: { range: 'bytes=0-4' } })
    expect(src.body).toBe('video')
    expect((await http(`/p/${p.id}/src/odd?k=${server.key}`)).status).toBe(404)
    expect((await http(`/p/${p.id}/src/shot`)).status).toBe(401)
  })

  it('serves production files with byte ranges and nothing outside them', async () => {
    writeFileSync(join(p.data, 'renders', 'clip.mp4'), '0123456789')
    const base = `/p/${p.id}/file`
    const whole = await http(`${base}/renders/clip.mp4?k=${server.key}`)
    expect(whole.status).toBe(200)
    expect(whole.headers['content-type']).toBe('video/mp4')
    const part = await http(`${base}/renders/clip.mp4?k=${server.key}`, { headers: { range: 'bytes=2-4' } })
    expect(part.status).toBe(206)
    expect(part.body).toBe('234')
    expect((await http(`${base}/..%2Fstate.json?k=${server.key}`)).status).toBe(404)
    expect((await http(`${base}/../../etc/passwd?k=${server.key}`)).status).toBe(404)
  })
})

describe('studioFileUrl', () => {
  const v = { folder: 'C:\\films\\promo', files: 'http://127.0.0.1:9/p/x/file?k=abc' }
  it('maps files under the production data folder and nothing else', () => {
    expect(studioFileUrl(v, 'C:\\films\\promo\\.conduit-studio\\cuts\\a b.mp4')).toBe('http://127.0.0.1:9/p/x/file/cuts/a%20b.mp4?k=abc')
    expect(studioFileUrl(v, 'C:\\films\\promo\\src\\main.ts')).toBeNull()
    expect(studioFileUrl(v, null)).toBeNull()
  })
})

describe('the Studio window preload', () => {
  it('names the same channels as the main process', () => {
    const channels = (file: string, start: RegExp) => {
      const src = readFileSync(join(__dirname, '..', file), 'utf8')
      const block = src.slice(src.search(start)).split('}')[0]
      return Object.fromEntries([...block.matchAll(/(\w+): '([^']+)'/g)].map(m => [m[1], m[2]]))
    }
    const main = channels('src/main/studio/index.ts', /export const STUDIO_IPC = \{/)
    const preload = channels('src/preload/studio.ts', /const IPC = \{/)
    expect(Object.keys(main).length).toBeGreaterThan(5)
    expect(preload).toEqual(main)
  })
})

it('keeps the bridge script in the packaged resources', () => {
  expect(existsSync(join(__dirname, '..', 'resources', 'studio-mcp.js'))).toBe(true)
  expect(readFileSync(join(__dirname, '..', 'electron-builder.yml'), 'utf8')).toContain('studio-mcp.js')
})

it('the bridge skips an address left by a Conduit that has quit and reaches the running one through the home copy', async () => {
  // as Claude desktop on Windows shows it: its private AppData holds an old address, the home folder the live one
  const home = mkdtempSync(join(tmpdir(), 'studio-home-'))
  const shadow = join(mkdtempSync(join(tmpdir(), 'studio-shadow-')), 'endpoint.json')
  writeFileSync(shadow, JSON.stringify({ url: 'http://127.0.0.1:9', key: 'old', pid: 2 ** 22 + 7 }))
  const live = new StudioServer({ byId: () => undefined, forAgent: () => undefined, start: () => { throw new Error('no') }, byTitle: () => undefined, startRemote: () => { throw new Error('no') } } as unknown as StudioHub)
  const data = join(mkdtempSync(join(tmpdir(), 'studio-data-')), 'endpoint.json')
  await live.start([data, join(home, '.conduit', 'studio-endpoint.json')])
  try {
    expect(JSON.parse(readFileSync(join(home, '.conduit', 'studio-endpoint.json'), 'utf8'))).toEqual(JSON.parse(readFileSync(data, 'utf8')))
    type Answer = { tools?: { name: string; description: string }[]; instructions?: string }
    const bridge = (endpoint: string | undefined, request: { method: string; params?: object }, env: Record<string, string> = {}) =>
      new Promise<Answer>((done, fail) => {
        const spawnEnv: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home, ...env }
        if (endpoint) spawnEnv.STUDIO_ENDPOINT = endpoint
        else delete spawnEnv.STUDIO_ENDPOINT
        const child = spawn(process.execPath, [join(__dirname, '..', 'resources', 'studio-mcp.js')], { env: spawnEnv, stdio: ['pipe', 'pipe', 'inherit'] })
        let out = ''
        child.stdout.on('data', d => {
          out += String(d)
          if (!out.includes('\n')) return
          child.kill()
          done((JSON.parse(out.split('\n')[0]) as { result: Answer }).result)
        })
        child.on('error', fail)
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, ...request }) + '\n')
      })
    const ask = async (endpoint?: string, env: Record<string, string> = {}) => ({ tools: (await bridge(endpoint, { method: 'tools/list' }, env)).tools || [] })
    // the installed app's add-once config names no data file: the home copy alone is enough
    const plain = await ask()
    expect(plain.tools.map(x => x.description).join(' ')).not.toContain('not running')
    const reached = await ask(shadow)
    expect(reached.tools.length).toBeGreaterThan(1)
    expect(reached.tools.map(x => x.description).join(' ')).not.toContain('not running')
    // a stale copy whose pid lives on and whose port now answers something else is passed over too
    const squatter = createServer((_, res) => res.writeHead(404).end('not here'))
    await new Promise<void>(ok => squatter.listen(0, '127.0.0.1', ok))
    writeFileSync(shadow, JSON.stringify({ url: `http://127.0.0.1:${(squatter.address() as { port: number }).port}`, key: 'old', pid: process.pid }))
    try {
      expect((await ask(shadow)).tools.length).toBeGreaterThan(1)
    } finally {
      squatter.close()
    }
    // a copy that takes the call and never answers is Studio being slow, said as such, never "not running"
    const stuck = createServer(() => {})
    await new Promise<void>(ok => stuck.listen(0, '127.0.0.1', ok))
    writeFileSync(join(home, '.conduit', 'studio-endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${(stuck.address() as { port: number }).port}`, key: 'k', pid: process.pid }))
    try {
      const said = await new Promise<string>((done, fail) => {
        const child = spawn(process.execPath, [join(__dirname, '..', 'resources', 'studio-mcp.js')], { env: { ...process.env, HOME: home, USERPROFILE: home, STUDIO_ENDPOINT: shadow, STUDIO_TIMEOUT_MS: '300' }, stdio: ['pipe', 'pipe', 'inherit'] })
        let out = ''
        child.stdout.on('data', d => {
          out += String(d)
          if (!out.includes('\n')) return
          child.kill()
          done((JSON.parse(out.split('\n')[0]) as { result: { content: { text: string }[] } }).result.content[0]!.text)
        })
        child.on('error', fail)
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'studio_notes', arguments: {} } }) + '\n')
      })
      expect(said).toContain('took too long')
      // the same timeout on initialize or tools/list keeps those words too, instead of reporting Conduit away
      const slowList = await ask(shadow, { STUDIO_TIMEOUT_MS: '300' })
      expect(slowList.tools).toHaveLength(1)
      expect(slowList.tools[0]!.description).toContain('took too long')
      expect(slowList.tools[0]!.description).not.toContain('not running')
      const slowStart = await bridge(shadow, { method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { STUDIO_TIMEOUT_MS: '300' })
      expect(slowStart.instructions).toContain('took too long')
      expect(slowStart.instructions).not.toContain('not running')
    } finally {
      stuck.closeAllConnections()
      stuck.close()
    }
    // with the home copy gone too, it says Conduit is away
    rmSync(join(home, '.conduit'), { recursive: true })
    const away = await ask(shadow)
    expect(away.tools).toHaveLength(1)
    expect(away.tools[0]!.description).toContain('not running')
    expect(Object.keys((away.tools[0] as unknown as { inputSchema: { properties: object } }).inputSchema.properties)).toEqual(['production'])
    expect((await bridge(shadow, { method: 'initialize', params: { protocolVersion: '2025-06-18' } })).instructions).toContain('not running')
  } finally {
    live.stop()
  }
})

it('Studio starts when the home folder refuses its address, and not when its own data folder does', async () => {
  const hub = { byId: () => undefined, forAgent: () => undefined, byTitle: () => undefined } as unknown as StudioHub
  const dir = mkdtempSync(join(tmpdir(), 'studio-locked-'))
  writeFileSync(join(dir, 'a-file'), '')
  const data = join(dir, 'endpoint.json')
  const s = new StudioServer(hub)
  expect(await s.start([data, join(dir, 'a-file', 'studio-endpoint.json')])).toBeGreaterThan(0)
  expect(JSON.parse(readFileSync(data, 'utf8')).url).toContain('127.0.0.1')
  s.stop()
  await expect(new StudioServer(hub).start([join(dir, 'a-file', 'endpoint.json')])).rejects.toThrow()
})

describe('Hermes bots through their plugin', () => {
  let p: Production
  let server: StudioServer
  let started: Production[]
  let relay: HermesRelay
  let pokes: { agent: string; text: string }[]
  const HOST = 'https://hermes.example'

  /** The plugin's side as the relay sees it: the files a publish carries, what it was answered, what a fetch uploaded. */
  function plugin() {
    const answers: Record<string, { ok: boolean; production?: string; data?: Record<string, unknown>; images?: unknown[]; code?: string; message?: string }> = {}
    const blobs = new Map<string, Buffer>()
    const uploads = new Map<string, Buffer>()
    const rpcs: { method: string; params: Record<string, unknown> }[] = []
    const calls: { method: string; path: string }[] = []
    let running = false
    let hidden = true
    let open = true
    const link: HermesLink = {
      isOpen: () => open,
      async http<T>(method: string, path: string, body?: unknown): Promise<T> {
        calls.push({ method, path })
        if (method === 'POST' && path.endsWith('/studio/result')) {
          const b = body as { id: string; result: (typeof answers)[string] }
          answers[b.id] = b.result
        }
        return {} as T
      },
      async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        rpcs.push({ method, params })
        if (method === 'session.resume') return { running, execution_generation: 7 } as T
        if (method === 'prompt.submit' && !hidden && params.display_kind) throw new Error('unknown field display_kind')
        return {} as T
      },
      async studioFile(path: string) {
        const id = new URL(path, 'http://x').searchParams.get('id')!
        return new Response(new Uint8Array(blobs.get(id) ?? Buffer.alloc(0)))
      },
      async upload(path: string, bytes: Uint8Array) {
        uploads.set(new URL(path, 'http://x').searchParams.get('id')!, Buffer.from(bytes))
        return { ok: true }
      }
    }
    let n = 0
    const call = async (tool: string, args: Record<string, unknown> = {}, o: Omit<Partial<StudioCall>, 'blob'> & { blob?: Buffer; name?: string } = {}) => {
      const id = `call-${++n}-xxxxxxxx`
      if (o.blob) blobs.set(id, o.blob)
      await relay.handle(HOST, link, { id, profile: 'nahida', bot: 'Nahida', session: 's-1', chat: 'Opening', tool, args, ...o, blob: o.blob ? { name: o.name ?? 'shot.mp4', bytes: o.blob.length } : undefined })
      return { ...answers[id], id }
    }
    return {
      link,
      call,
      uploads,
      rpcs,
      calls,
      set: (o: { running?: boolean; hidden?: boolean; open?: boolean }) => {
        running = o.running ?? running
        hidden = o.hidden ?? hidden
        open = o.open ?? open
      }
    }
  }

  let hp: ReturnType<typeof plugin>

  beforeEach(async () => {
    const made = production()
    p = made.p
    p.configure({ title: 'Opening' })
    pokes = made.pokes
    started = []
    const hub: StudioHub = {
      byId: id => [p, ...started].find(x => x.id === id),
      forAgent: info => [p, ...started].find(x => info.host && x.hermesAgent(info.host, info.profile ?? '')) ?? p,
      start: folder => production(folder).p,
      byTitle: title => [p, ...started].find(x => x.title === title),
      startRemote: title => {
        const s = production(tmp()).p
        s.configure({ title })
        started.push(s)
        return s
      }
    }
    server = new StudioServer(hub)
    hp = plugin()
    relay = new HermesRelay({
      hosts: () => [HOST],
      link: () => hp.link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: (name, args, info) => server.callFor(name, args, info),
      incoming: () => join(p.folder, 'incoming')
    })
  })

  it('joins the bot as one agent with the remote brief, and starts a production by name', async () => {
    const joined = await hp.call('join')
    expect(joined.ok).toBe(true)
    expect(joined.production).toBe('Opening')
    expect(String(joined.data?.brief)).toContain('conduit_studio')
    expect(joined.data?.folder).toBeUndefined()
    const agents = Object.values(p.view('', null).agents)
    expect(agents).toHaveLength(1)
    expect(agents[0]).toMatchObject({ kind: 'hermes', name: 'Nahida', host: HOST, profile: 'nahida', sessionId: 's-1' })
    // another chat of the same bot is the same agent, and its pokes follow it there
    await hp.call('notes', {}, { session: 's-2' })
    expect(Object.values(p.view('', null).agents)).toHaveLength(1)
    expect(Object.values(p.view('', null).agents)[0].sessionId).toBe('s-2')
    const fresh = await hp.call('join', { start: true, title: 'Bike repair' })
    expect(fresh.production).toBe('Bike repair')
    expect(started.map(x => x.title)).toEqual(['Bike repair'])
    // naming one that isn't there is refused, never a new production by accident
    const named = await hp.call('join', { production: 'Nope' })
    expect(named).toMatchObject({ ok: false, code: 'refused' })
    expect(String(named.message)).toContain('start=true')
  })

  it('keeps a bot with a chat for the film on that chat, follows the chat when Hermes compacts it, and has it talk there', async () => {
    await hp.call('join')
    const id = Object.keys(p.view('', null).agents.reduce((m, a) => ({ ...m, [a.id]: 1 }), {}))[0]
    p.pinChat(id, 'film-1', 's-1', 'Opening · Studio')
    expect(p.agentById(id)).toMatchObject({ chat: 'film-1', home: 's-1', sessionId: 'film-1', chatName: 'Opening · Studio' })
    // its Bot Chat calls again: Studio still reaches it in the film's chat, and the brief says so
    const joined = await hp.call('join', {}, { session: 's-2', chat: 'Agent Chat' })
    expect(p.agentById(id)?.sessionId).toBe('film-1')
    expect(String(joined.data?.brief)).toContain('Opening · Studio')
    expect(String(joined.data?.brief)).toContain("finish what you're doing here")
    // a call from the film's chat is told to talk there, and doesn't hear it's calling from elsewhere
    const there = await hp.call('join', {}, { session: 'film-1', chat: 'Opening · Studio' })
    expect(String(there.data?.brief)).not.toContain('calling from another chat')
    // what's about the whole film is said in the chat, not as a thread
    const said = await hp.call('reply', { text: 'Looks good' }, { session: 'film-1', chat: 'Opening · Studio' })
    expect(said).toMatchObject({ ok: false })
    expect(String(said.message)).toContain('Opening · Studio')
    // Hermes compacted the film's chat into a new one of the same title: the pin moves there
    await hp.call('notes', {}, { session: 'film-2', chat: 'Opening · Studio #2' })
    expect(p.agentById(id)).toMatchObject({ chat: 'film-2', sessionId: 'film-2' })
    // a production renamed after: its chat keeps the title it got, and so does the brief
    p.configure({ title: 'Opening night' })
    await hp.call('notes', {}, { session: 'film-3', chat: 'Opening · Studio #3' })
    expect(p.agentById(id)?.chat).toBe('film-3')
    expect(String((await hp.call('join', { production: 'Opening night' }, { session: 'film-3', chat: 'Opening · Studio #3' })).data?.brief)).toContain('"Opening · Studio"')
  })

  it('keeps the Bot Chat notes it owes a bot with the production until they are left', async () => {
    await hp.call('join')
    const id = Object.values(p.view('', null).agents)[0].id
    p.noteOwed(id, 'approved:c1', 'the cut was approved')
    for (let i = 0; i < 25; i++) p.noteOwed(id, `approved:x${i}`, 'x')
    expect(Object.keys(p.agentById(id)?.owed ?? {})).toHaveLength(20)
    expect(p.agentById(id)?.owed?.['approved:c1']).toBeUndefined() // the newest 20
    p.noteLeft(id, 'approved:x24')
    expect(p.agentById(id)?.owed?.['approved:x24']).toBeUndefined()
    expect(p.agentById(id)?.noted).toContain('approved:x24')
    // a note already left is never owed again
    p.noteOwed(id, 'approved:x24', 'x')
    expect(p.agentById(id)?.owed?.['approved:x24']).toBeUndefined()
  })

  it('remembers the last 50 Bot Chat notes for a bot, and the moved note always', async () => {
    await hp.call('join')
    const id = Object.values(p.view('', null).agents)[0].id
    p.noteLeft(id, 'moved')
    for (let i = 0; i < 60; i++) p.noteLeft(id, `cut:${i}`)
    const noted = p.agentById(id)?.noted ?? []
    expect(noted[0]).toBe('moved')
    expect(noted).toHaveLength(51)
    expect(noted.at(-1)).toBe('cut:59')
    expect(noted).not.toContain('cut:9')
  })

  it('publishes a file the plugin carries, fetches one back, and refuses code scenes', async () => {
    const published = await hp.call('publish', { title: 'Shot 4', slot: 'Shot 4', note: 'the bridge' }, { blob: Buffer.from('clip one') })
    expect(published).toMatchObject({ ok: true, data: { slot: 'Shot 4', version: 1 } })
    expect(p.shelfItems()[0]).toMatchObject({ by: 'Nahida', slot: 'Shot 4', bytes: 8 })
    // the file on its way in is gone once it's on the shelf
    expect(existsSync(join(p.folder, 'incoming')) ? execFileSync('ls', [join(p.folder, 'incoming')]).toString() : '').toBe('')
    const fetched = await hp.call('fetch', { slot: 'Shot 4' })
    expect(fetched).toMatchObject({ ok: true, data: { file: 'shot-4.mp4', version: 1 } })
    expect(JSON.stringify(fetched.data)).not.toContain(p.folder)
    expect(hp.uploads.get(fetched.id)?.toString()).toBe('clip one')
    expect(await hp.call('fetch', { slot: 'Nothing' })).toMatchObject({ ok: false, code: 'refused' })
  })

  it('lays out the Cut from shelf clips and keeps the version it names', async () => {
    await hp.call('publish', { title: 'Shot 1', slot: 'Shot 1' }, { blob: Buffer.from('take one') })
    await hp.call('publish', { title: 'Song', slot: 'Song' }, { blob: Buffer.from('music'), name: 'song.wav' })
    const set = await hp.call('plan', { scenes: [{ id: 'one', asset: 'Shot 1', in: 0, out: 48 }], music: 'Song' })
    expect(set.ok).toBe(true)
    expect(set.data?.music).toEqual({ asset: 'Song', version: 1, approved: false, title: 'Song' })
    expect(await hp.call('plan', { music: 'Shot 1' })).toMatchObject({ ok: false })
    expect(set.data?.scenes).toEqual([{ id: 'one', asset: 'Shot 1', version: 1, approved: false, title: 'Shot 1', in: { value: 0, rate: 30 }, out: { value: 48, rate: 30 }, in_s: 0, out_s: 1.6 }])
    const file = p.plan().scenes[0].file!
    expect(file.startsWith('.conduit-studio/shelf/')).toBe(true)
    // a newer take on the shelf doesn't move the plan
    await hp.call('publish', { title: 'Shot 1', slot: 'Shot 1' }, { blob: Buffer.from('take two') })
    expect(p.plan().scenes[0].file).toBe(file)
    // a file on the bot's host means nothing here
    expect(await hp.call('plan', { scenes: [{ id: 'x', file: '/home/nahida/x.mp4' }] })).toMatchObject({ ok: false })
    expect(await hp.call('plan', { scenes: [{ id: 'x' }] })).toMatchObject({ ok: false })
    expect(await hp.call('plan', { scenes: [{ id: 'a', asset: 'Shot 1' }, { id: 'a', asset: 'Shot 1' }] })).toMatchObject({ ok: false })
  })

  it('pokes the bot in its chat: a hidden turn, a steer while a turn runs', async () => {
    const reach = reachWith({ capabilities: () => ({ live: false, why: 'local' }), poke: async () => ({ ok: false }) }, () => relay)
    await hp.call('join')
    const a = Object.values(p.view('', null).agents)[0] as unknown as Agent
    expect(reach.capabilities(a).live).toBe(true)
    expect(await reach.poke(a, 'changes wait')).toEqual({ ok: true })
    expect(hp.rpcs.map(r => r.method)).toEqual(['session.resume', 'prompt.submit'])
    expect(hp.rpcs[1].params).toEqual({ session_id: 's-1', text: 'changes wait', display_kind: 'hidden', profile: 'nahida' })
    hp.rpcs.length = 0
    hp.set({ running: true })
    await reach.poke(a, 'more')
    expect(hp.rpcs[1]).toEqual({ method: 'session.steer', params: { session_id: 's-1', text: 'more', profile: 'nahida', execution_generation: 7 } })
    hp.rpcs.length = 0
    hp.set({ running: false, hidden: false })
    await reach.poke(a, 'plain')
    expect(hp.rpcs.map(r => r.params.display_kind)).toEqual([undefined, 'hidden', undefined])
    hp.set({ open: false })
    expect(reach.capabilities(a)).toMatchObject({ live: false })
    expect(reach.capabilities({ ...a, kind: 'mcp' })).toEqual({ live: false, why: 'local' })
  })

  it('shows a bot working while a turn runs in its chat, between Studio calls', async () => {
    let now = 1_000
    const turns = new ChatTurns(() => now)
    const r = new HermesRelay({
      hosts: () => [HOST],
      link: () => hp.link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: (name, args, info) => server.callFor(name, args, info),
      incoming: () => join(p.folder, 'incoming'),
      running: (host, id) => turns.has(host, id)
    })
    await hp.call('join')
    const a = Object.values(p.view('', null).agents)[0] as unknown as Agent
    expect(r.capabilities(a).busy).toBeUndefined()
    // another chat's turn, or another dashboard's, isn't this bot's
    expect(turns.note(HOST, { type: 'message.start', session_id: 'other' })).toBe(true)
    expect(turns.note('http://elsewhere', { type: 'message.start', session_id: a.sessionId! })).toBe(true)
    expect(r.capabilities(a).busy).toBeUndefined()
    expect(turns.note(HOST, { type: 'message.start', session_id: a.sessionId! })).toBe(true)
    expect(turns.note(HOST, { type: 'message.start', session_id: a.sessionId! })).toBe(false)
    expect(r.capabilities(a).busy).toBe(true)
    // still going: anything from the turn keeps it, past the limit
    now += TURN_MAX_MS - 1
    expect(turns.note(HOST, { type: 'message.delta', session_id: a.sessionId! })).toBe(false)
    now += TURN_MAX_MS - 1
    expect(r.capabilities(a).busy).toBe(true)
    // an error mid-turn doesn't end it; the turn's end does, however it ends
    expect(turns.note(HOST, { type: 'error', session_id: a.sessionId! })).toBe(false)
    expect(r.capabilities(a).busy).toBe(true)
    expect(turns.note(HOST, { type: 'message.complete', session_id: a.sessionId! })).toBe(true)
    expect(r.capabilities(a).busy).toBeUndefined()
    for (const end of ['message.interrupted', 'session.interrupted']) {
      turns.note(HOST, { type: 'message.start', session_id: a.sessionId! })
      expect(turns.note(HOST, { type: end, session_id: a.sessionId! })).toBe(true)
      expect(r.capabilities(a).busy).toBeUndefined()
    }
    // a turn whose end never came is over after the limit, and the sweep names it so its bot shows idle again
    turns.note(HOST, { type: 'message.start', session_id: a.sessionId! })
    now += TURN_MAX_MS + 1
    // a read before the sweep says it's over but leaves it for the sweep to name
    expect(r.capabilities(a).busy).toBeUndefined()
    expect(turns.sweep()).toContainEqual({ host: HOST, sessionId: a.sessionId! })
    expect(turns.sweep()).toEqual([])
    expect(r.capabilities(a).busy).toBeUndefined()
    // a turn drawn idle past the limit that turns out still going shows working again (and the sweep leaves it)
    turns.note(HOST, { type: 'message.start', session_id: a.sessionId! })
    now += TURN_MAX_MS + 1
    expect(r.capabilities(a).busy).toBeUndefined()
    expect(turns.note(HOST, { type: 'message.delta', session_id: a.sessionId! })).toBe(true)
    expect(r.capabilities(a).busy).toBe(true)
    expect(turns.sweep()).not.toContainEqual({ host: HOST, sessionId: a.sessionId! })
    expect(turns.note(HOST, { type: 'message.delta', session_id: a.sessionId! })).toBe(false)
    expect(turns.note(HOST, { type: 'message.complete', session_id: a.sessionId! })).toBe(true)
    expect(turns.note(HOST, { type: 'error' })).toBe(false)
  })

  it('tells the bot its changes in conduit_studio words', async () => {
    await hp.call('join')
    const a = Object.values(p.view('', null).agents)[0]
    await p.addChange({ where: 'stage', t: 1, text: 'Warmer light' })
    await p.submit(null, a.id)
    expect(pokes.at(-1)?.text).toContain('conduit_studio with action notes')
    const notes = await hp.call('notes')
    expect(notes.ok).toBe(true)
    expect(JSON.stringify(notes.data)).toContain('Warmer light')
  })

  it('lists the sources and writes a transcript for a shelf clip, by its slot', async () => {
    await hp.call('publish', { title: 'Interview', slot: 'Interview' }, { blob: Buffer.from('talk') })
    await hp.call('plan', { scenes: [{ id: 'talk', asset: 'Interview', in: 0, out: 30 }] })
    const listed = await hp.call('sources')
    const src = (listed.data?.sources as { file: string; asset?: { slot: string } }[])[0]
    expect(src.asset?.slot).toBe('Interview')
    expect(src.file.startsWith('.conduit-studio/shelf/')).toBe(true)
    const wrote = await hp.call('transcript', { source: 'Interview', segments: [{ start: 0, end: 1.5, text: 'Hi' }] })
    expect(wrote).toMatchObject({ ok: true, data: { by: 'Nahida' } })
    expect((await hp.call('transcript', { source: 'Interview' })).data?.segments).toEqual([{ start: 0, end: 1.5, text: 'Hi' }])
    // a path on this computer that isn't a source is never read for a bot
    expect(await hp.call('transcript', { source: join(p.folder, 'nothing.mp4') })).toMatchObject({ ok: false })
  })

  it.each([
    { kind: 'empty', segments: [], why: /at least one/ },
    { kind: 'collapsed at millisecond precision', segments: [{ start: 0.0001, end: 0.0004, text: 'Too short' }], why: /millisecond precision/ },
    { kind: 'overflowing at millisecond precision', segments: [{ start: 1e306, end: 2e306, text: 'Too large' }], why: /millisecond precision/ }
  ])('rejects a $kind transcript import without replacing the existing captions', async ({ segments, why }) => {
    const source = 'Interview'
    await hp.call('publish', { title: source, slot: source }, { blob: Buffer.from('synthetic footage') })
    const original = [{ start: 0, end: 1.5, text: 'Keep the original', speaker: 'Mia' }]
    expect(await hp.call('transcript', { source, segments: original })).toMatchObject({ ok: true })
    const dir = join(p.folder, '.conduit-studio', 'transcripts')
    const file = join(dir, readdirSync(dir)[0])
    const before = readFileSync(file, 'utf8')

    const rejected = await hp.call('transcript', { source, segments })
    expect.soft(rejected).toMatchObject({ ok: false })
    expect.soft(JSON.stringify(rejected)).toMatch(why)
    expect.soft(readFileSync(file, 'utf8')).toBe(before)
    expect.soft(await hp.call('transcript', { source })).toMatchObject({ ok: true, data: { segments: original } })

    const corrected = [{ start: 0.0004, end: 0.0014, text: 'One millisecond rounds correctly' }]
    expect(await hp.call('transcript', { source, segments: corrected })).toMatchObject({ ok: true })
    expect(await hp.call('transcript', { source })).toMatchObject({
      ok: true, data: { segments: [{ ...corrected[0], start: 0, end: 0.001 }] }
    })
  })

  it('never hands the bot a path or loopback page of this computer', async () => {
    writeFileSync(join(p.folder, 'song.wav'), 'music')
    await server.callFor('studio_plan', { music: 'song.wav' }, { kind: 'mcp', name: 'Claude' })
    await hp.call('join')
    const plan = await hp.call('plan')
    expect(JSON.stringify(plan.data)).toContain('song.wav')
    expect(JSON.stringify(plan.data)).not.toContain(p.folder)
    const a = Object.values(p.view('', null).agents).find(x => x.kind === 'hermes')!
    await p.addChange({ where: 'stage', t: 1, text: 'Brighter' })
    await p.submit(null, a.id)
    const notes = await hp.call('notes')
    expect(JSON.stringify(notes)).not.toContain(p.folder)
    expect(forRemote({ music_file: join(p.folder, 'a.wav'), scene_url: 'http://127.0.0.1:5174/', clips: ['C:\\Users\\Micro\\x.mp4'], text: `see ${p.folder}/b.png` }, [p.folder])).toEqual({
      music_file: 'a.wav',
      clips: ['x.mp4'],
      text: 'see …/b.png'
    })
  })

  it('lays out the Board by shelf slots, and a change points at a beat', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    await hp.call('publish', { title: 'Mug photo', slot: 'Mug photo' }, { blob: png, name: 'mug.png' })
    const laid = await hp.call('board', {
      beats: [
        { id: 'open', title: 'Hands on clay', what: 'Close on wet hands shaping the mug', refs: ['Mug photo'] },
        { id: 'end', title: 'The finished mug', scene: 'end' }
      ]
    })
    expect(laid.ok).toBe(true)
    expect(laid.data?.beats).toEqual([
      { id: 'open', title: 'Hands on clay', what: 'Close on wet hands shaping the mug', refs: ['Mug photo'], by: 'Nahida' },
      { id: 'end', title: 'The finished mug', scene: 'end', by: 'Nahida', in_cut: false, scene_state: 'not made yet' }
    ])
    expect(p.view('', null).board.map(b => b.id)).toEqual(['open', 'end'])
    // a reference that isn't on the shelf, two beats with one id: refused, the Board kept
    expect(await hp.call('board', { beats: [{ id: 'x', title: 'X', refs: ['Nope'] }] })).toMatchObject({ ok: false })
    expect(await hp.call('board', { beats: [{ id: 'a', title: 'A' }, { id: 'a', title: 'B' }] })).toMatchObject({ ok: false })
    // too long is refused, saying what, never cut short
    expect(await hp.call('board', { beats: [{ id: 'a', title: 't'.repeat(121) }] })).toMatchObject({ ok: false, message: expect.stringContaining('title at most 120') })
    expect(await hp.call('board', { beats: [{ id: 'a', title: 'A', refs: Array.from({ length: 13 }, () => 'Mug photo') }] })).toMatchObject({ ok: false, message: expect.stringContaining('at most 12 shelf slots') })
    expect(await hp.call('board', { beats: [{ id: 'a', title: 'A', what: 'w'.repeat(2001) }] })).toMatchObject({ ok: false })
    expect(p.board()).toHaveLength(2)
    // the idea, said alone, keeps the beats; null clears it; too long is refused
    const said = await hp.call('board', { idea: 'Hands make a mug from wet clay. Warm, slow, 20 seconds.' })
    expect(said.data?.idea).toBe('Hands make a mug from wet clay. Warm, slow, 20 seconds.')
    expect(p.view('', null).idea).toBe('Hands make a mug from wet clay. Warm, slow, 20 seconds.')
    expect(p.board()).toHaveLength(2)
    await hp.call('board', { beats: [{ id: 'open', title: 'Hands on clay', what: 'Close on wet hands shaping the mug', refs: ['Mug photo'] }, { id: 'end', title: 'The finished mug', scene: 'end' }] })
    expect(p.view('', null).idea).toBe('Hands make a mug from wet clay. Warm, slow, 20 seconds.')
    expect(await hp.call('board', { idea: 'i'.repeat(601) })).toMatchObject({ ok: false, message: expect.stringContaining('at most 600') })
    await hp.call('board', { idea: null })
    expect(p.view('', null).idea).toBe('')
    expect(p.board()).toHaveLength(2)
    const ch = await p.addChange({ where: 'board', beat: 'open', text: 'Slower, and warmer light' })
    expect(ch.beat).toEqual({ id: 'open', title: 'Hands on clay' })
    expect(ch.frame).toBe(p.shelfItems()[0].file)
    expect(describeAnchor(ch)).toBe('the beat “Hands on clay” (open) on the Board, not made yet')
    await expect(p.addChange({ where: 'board', beat: 'gone' })).rejects.toThrow('no longer on the Board')
    // the file (written by hand, say) keeps its good beats, and the bad one is logged once
    writeFileSync(join(p.folder, '.conduit-studio', 'board.json'), JSON.stringify({ beats: [{ id: 'ok', title: 'Fine' }, { id: 'bad', title: 't'.repeat(121) }] }))
    expect(p.board().map(b => b.id)).toEqual(['ok'])
    p.board()
    expect(p.view('', null).log.filter(l => l.m.startsWith('board.json')).length).toBe(1)
    // one past 200 beats keeps the first 200, and says so
    writeFileSync(join(p.folder, '.conduit-studio', 'board.json'), JSON.stringify({ beats: Array.from({ length: 201 }, (_, i) => ({ id: `b${i}`, title: 'T' })) }))
    expect(p.board()).toHaveLength(200)
    expect(p.view('', null).log.some(l => l.m.includes('kept the first 200 of 201 beats'))).toBe(true)
    // and a bad beat among them is named too
    writeFileSync(join(p.folder, '.conduit-studio', 'board.json'), JSON.stringify({ beats: Array.from({ length: 202 }, (_, i) => ({ id: `b${i}`, title: i === 0 ? 't'.repeat(121) : 'T' })) }))
    expect(p.board()).toHaveLength(199)
    expect(p.view('', null).log.some(l => l.m.includes("kept the first 200 of 202 beats; b0: a beat's title"))).toBe(true)
  })

  it('names no path of this computer in an error, and drops a loopback origin without a slash', async () => {
    const home = homedir()
    expect(remoteMessage(`ENOENT: no such file or directory, stat '${join(home, 'Films', '.conduit-studio', 'shelf', 'ab.mp4')}'`)).toBe(
      "ENOENT: no such file or directory, stat 'ab.mp4'"
    )
    expect(remoteMessage(`EPERM: operation not permitted, open "C:\\Users\\Micro\\x.wav"`)).toBe('EPERM: operation not permitted, open "x.wav"')
    expect(remoteMessage(`couldn't read ${home}/notes.txt`)).toBe("couldn't read notes.txt")
    expect(forRemote({ page: 'http://localhost:5173', file: 'file:///C:/films/a.mp4', keep: 'http://localhost.example/' }, [])).toEqual({ keep: 'http://localhost.example/' })
    // words that only start like an address stay
    expect(forRemote({ text: 'file: check the new cut' }, [])).toEqual({ text: 'file: check the new cut' })
    // a quote inside a folder's name, a bare path (FFmpeg's "path: message"), one with spaces at the end of the line
    expect(remoteMessage("stat '/home/dave/Dave's Videos/.conduit-studio/shelf/x.png'", [])).toBe("stat 'x.png'")
    expect(remoteMessage('/mnt/raid/Prod/.conduit-studio/shelf/x.mp4: Invalid data found when processing input', [])).toBe('x.mp4: Invalid data found when processing input')
    expect(remoteMessage('no such file: D:\\Prods\\a b\\clip.mp4', [])).toBe('no such file: clip.mp4')
    expect(remoteMessage('D:\\Prods\\a b\\clip.mp4: Invalid data found when processing input', [])).toBe('clip.mp4: Invalid data found when processing input')
    expect(remoteMessage('see (/var/tmp/a.txt) now', [])).toBe('see (a.txt) now')
    // not paths: a web address without its scheme, a ratio
    expect(remoteMessage("fetch '//cdn.example.com/logo.png' failed, ratio 1/2", [])).toBe("fetch '//cdn.example.com/logo.png' failed, ratio 1/2")
    // a fetch whose file went missing on disk answers without the shelf's path
    await hp.call('publish', { slot: 'Shot 4' }, { blob: Buffer.from('clip one') })
    for (const f of readdirSync(join(p.folder, '.conduit-studio', 'shelf'))) rmSync(join(p.folder, '.conduit-studio', 'shelf', f))
    const fetched = await hp.call('fetch', { slot: 'Shot 4' })
    expect(fetched.ok).toBe(false)
    expect(String(fetched.message)).not.toContain(p.folder)
  })

  it('tells a dashboard that went away that this computer is gone, and cuts a download past its limit', async () => {
    let hosts = [HOST]
    const r = new HermesRelay({
      hosts: () => hosts,
      link: () => hp.link,
      computer: () => ({ id: 'asuka-computer-1', name: 'Asuka', platform: 'windows' }),
      call: (name, args, info) => server.callFor(name, args, info),
      incoming: () => join(p.folder, 'incoming')
    })
    r.sync()
    hosts = []
    r.sync()
    expect(hp.calls).toContainEqual({ method: 'DELETE', path: '/api/plugins/conduit_push/studio/computer?computer=asuka-computer-1' })
    r.stop()
    const big = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(6))
        c.enqueue(new Uint8Array(6))
        c.close()
      }
    })
    const reader = capped(big as never, 10).getReader()
    await expect((async () => { while (!(await reader.read()).done); })()).rejects.toThrow('larger than 10 bytes')
  })

  it('answers a call it has no tool for, and one that throws', async () => {
    expect(await hp.call('kit')).toMatchObject({ ok: false, code: 'bad_action' })
    expect(await hp.call('ack', { id: 'N-9', summary: 'x' })).toMatchObject({ ok: false, code: 'refused' })
  })
})

describe('sources: what the Cut uses and what it leaves out', () => {
  it('finds the stretches no scene uses, a second or longer', () => {
    expect(unusedRanges(20, [{ from_s: 2, to_s: 5 }, { from_s: 4, to_s: 8 }, { from_s: 8.5, to_s: 10 }])).toEqual([
      [0, 2],
      [10, 20]
    ])
    expect(unusedRanges(10, [])).toEqual([[0, 10]])
    expect(unusedRanges(10, [{ from_s: 0, to_s: 9.5 }])).toEqual([])
  })

  it('lists the plan’s clips and music, the shelf’s and the folder’s, with uses by scene and the song cut in later', () => {
    const folder = tmp()
    for (const f of ['a.mp4', 'b.mov', 'song.wav', 'notes.txt']) writeFileSync(join(folder, f), f)
    const list = listSources({
      folder,
      plan: { scenes: [{ id: 'one', file: 'a.mp4', in: { value: 30, rate: 30 }, out: { value: 90, rate: 30 } }, { id: 'two', file: 'a.mp4', in: { value: 300, rate: 30 } }], music: 'song.wav', musicIn: 12 },
      shelf: [],
      folderFiles: ['a.mp4', 'b.mov', 'song.wav', 'notes.txt'].map(f => join(folder, f)),
      seconds: abs => (abs.endsWith('a.mp4') ? 20 : abs.endsWith('song.wav') ? 180 : null),
      cutFrames: 900,
      hasTranscript: abs => abs.endsWith('a.mp4'),
      lengthUnknown: abs => abs.endsWith('b.mov')
    })
    // where the file system ignores case, one file spelled two ways is one source
    writeFileSync(join(folder, 'A.MP4'), 'a')
    const folded = listSources({
      folder,
      plan: { scenes: [{ id: 'one', file: 'A.MP4', in: { value: 30, rate: 30 }, out: { value: 90, rate: 30 } }], music: null },
      shelf: [],
      folderFiles: [join(folder, 'a.mp4')],
      seconds: () => 20,
      cutFrames: 0,
      hasTranscript: () => false,
      foldCase: true
    })
    expect(folded).toHaveLength(1)
    expect(folded[0].uses).toEqual([{ scene: 'one', from_s: 1, to_s: 3 }])
    expect(list.map(x => x.file)).toEqual(['a.mp4', 'song.wav', 'b.mov'])
    expect(list[0]).toMatchObject({ kind: 'video', seconds: 20, transcript: true, uses: [{ scene: 'one', from_s: 1, to_s: 3 }, { scene: 'two', from_s: 10, to_s: 20 }], unused: [[0, 1], [3, 10]] })
    expect(list[1]).toMatchObject({ kind: 'audio', uses: [{ scene: 'music', from_s: 12, to_s: 42 }], unused: [[0, 12], [42, 180]] })
    expect(list[2]).toMatchObject({ seconds: null, lengthUnknown: true, uses: [], unused: [] })
    expect(list[0].lengthUnknown).toBeUndefined()
  })

  it('keeps an agent’s transcript, checks it, and points a change at a stretch of a source', async () => {
    const { p } = production()
    writeFileSync(join(p.folder, 'talk.mp4'), 'x')
    p.setPlan({ scenes: [{ id: 'intro', file: 'talk.mp4', in: { value: 0, rate: 30 }, out: { value: 60, rate: 30 } }], music: null })
    p.rescan()
    expect(() => p.transcript('talk.mp4', [{ start: 2, end: 1, text: 'no' }], { files: true, by: 'Claude' })).toThrow(/end after start/)
    const long = Array.from({ length: 1400 }, (_, i) => ({ start: i, end: i + 1, text: 'w'.repeat(1500) }))
    expect(() => p.transcript('talk.mp4', long, { files: true, by: 'Claude' })).toThrow(/characters in all/)
    const t = p.transcript('talk.mp4', [{ start: 3, end: 5, text: 'second line' }, { start: 0, end: 2.5, text: 'Hello there', speaker: 'Mia' }], { files: true, by: 'Claude' })
    expect(t.segments.map(s => s.text)).toEqual(['Hello there', 'second line'])
    expect(p.transcript('talk.mp4', undefined, { files: false, by: '' }).segments).toHaveLength(2)
    expect(p.sources()[0].transcript).toBe(true)
    // a file edited by hand keeps its lines that still make sense; one that isn't JSON says so instead of reading forever
    const dir = join(p.folder, '.conduit-studio', 'transcripts')
    const file = join(dir, readdirSync(dir)[0])
    writeFileSync(file, JSON.stringify({ segments: [{ start: 'soon', end: 2, text: 'x' }, { start: 0, end: 1, text: 'kept' }, null] }))
    expect(p.transcript('talk.mp4', undefined, { files: false, by: '' }).segments).toEqual([{ start: 0, end: 1, text: 'kept' }])
    writeFileSync(file, JSON.stringify({ segments: [{ start: 'soon', end: 2, text: 'x' }] }))
    expect(() => p.transcript('talk.mp4', undefined, { files: false, by: '' })).toThrow(/isn’t readable/)
    writeFileSync(file, '{ not json')
    expect(() => p.transcript('talk.mp4', undefined, { files: false, by: '' })).toThrow(/isn’t readable; write it again/)
    expect(() => p.transcript('/etc/passwd', undefined, { files: false, by: '' })).toThrow(/no source/)
    const ch = await p.addChange({ where: 'source', source: 'talk.mp4', seconds: [3, 5], scene: 'intro', text: 'Use this line instead' })
    expect(ch.source).toEqual({ file: 'talk.mp4', name: 'talk.mp4', from_s: 3, to_s: 5, used_by: [], scene: 'intro' })
    expect(describeAnchor(ch)).toBe('3.00–5.00 s of the source talk.mp4 (talk.mp4; not in the Cut), for intro')
    const used = await p.addChange({ where: 'source', source: 'talk.mp4', seconds: [0.5, 1], text: 'tighter' })
    expect(used.source?.used_by).toEqual(['intro'])
    await expect(p.addChange({ where: 'source', source: '../elsewhere.mp4', text: 'x' })).rejects.toThrow(/no longer/)
    // an agent reads the stretch as fields, not only in words
    const a = p.join({ kind: 'claude-code', sessionId: 'abcdef123456', name: 'Claude' })
    await p.submit(null, a.id)
    expect(p.openNotes(a.id).notes.map(n => n.source)).toEqual([
      { file: 'talk.mp4', name: 'talk.mp4', from_s: 3, to_s: 5, used_by: [], scene: 'intro' },
      expect.objectContaining({ file: 'talk.mp4', from_s: 0.5, to_s: 1, used_by: ['intro'] })
    ])
  })

  it('cuts the song in later, in the plan and the Cut’s key', () => {
    const { p } = production()
    writeFileSync(join(p.folder, 'song.wav'), 'x')
    p.setPlanFrom({ music: 'song.wav', musicIn: 12.5 }, { files: true, by: 'Claude' })
    expect(p.plan()).toMatchObject({ music: 'song.wav', musicIn: 12.5 })
    expect(p.planView().musicIn).toBe(12.5)
    expect(() => p.setPlanFrom({ musicIn: -1 }, { files: true, by: 'Claude' })).toThrow(/musicIn/)
    p.setPlanFrom({ musicIn: 0 }, { files: true, by: 'Claude' })
    expect(p.plan().musicIn).toBeUndefined()
    const item = { file: 'a.mp4', in: 0, out: 30, xfadeIn: 0 } as never
    const song = join(p.folder, 'song.wav')
    expect(cutKey([item], song, 0)).toBe(cutKey([item], song))
    expect(cutKey([item], song, 12)).not.toBe(cutKey([item], song))
  })
})

// Studio step 1's leftovers (desktop#1649): nothing misbehaves in normal use, but each answer is wrong in a corner
describe('a note made before the Cut had a rate', () => {
  it.skipIf(!hasFfmpeg)('stays in the frames of the Cut it was made on after the Cut moves to 24 fps', async () => {
    const folder = tmp()
    const { p } = production(folder, { tools: true })
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(folder, 'a.mp4')])
    p.setPlan({ page: null, scenes: [{ id: 'a', file: 'a.mp4' }], music: null })
    for (let i = 0; i < 200 && !(p.view('', null).cuts.working?.file && p.view('', null).cuts.working?.frames); i++) await new Promise(r => setTimeout(r, 100))
    const a = p.join({ kind: 'mcp', name: 'Tester' })
    // no `fps` on the note: the Cut was assembled at 30, which is how its frames count
    await p.addChange({ where: 'cut', cut: 'working', range: [10, 20], text: 'Tighter here', now: true, to: a.id })
    // the plan then moves to 24; the note's own numbers must agree with each other
    p.setPlanFrom({ rate: 24 }, { files: true, by: 'Tester' })
    const n = p.openNotes(a.id).notes[0] as Record<string, any>
    expect(n.cut_frames).toEqual([10, 20])
    expect(n.cut_fps).toBe(30)
    expect(n.frame).toBe(10)
    expect(n.frame).toBe(Math.round(n.time_s * 30))
  }, 40_000)

  it('names a Cut that is not made yet as not assembled, not as an unknown one', async () => {
    // without FFmpeg the Cut can never assemble, so the tool is what to name
    const { p } = production()
    await expect(p.framesFor({ at_s: [0] })).rejects.toThrow('Studio needs FFmpeg for that')
    const made = production(undefined, { tools: true }).p
    await expect(made.framesFor({ at_s: [0] })).rejects.toThrow("the Working Cut isn't assembled yet")
    await expect(made.framesFor({ cut: 'approved', at_s: [0] })).rejects.toThrow("the Approved Cut isn't assembled yet")
    // a pass that was never saved is still an unknown name
    await expect(made.framesFor({ cut: 'take 3', at_s: [0] })).rejects.toThrow(/no Cut called take 3/)
  })

  it('counts a stage note at the production’s rate, not at 30', async () => {
    const { p } = production()
    p.setStage({ scene: 'intro', dur: 5 })
    p.setPlanFrom({ rate: 24 }, { files: true, by: 'Tester' })
    const a = p.join({ kind: 'mcp', name: 'Tester' })
    await p.addChange({ where: 'stage', t: 1.5, text: 'Bigger', now: true, to: a.id })
    const n = p.openNotes(a.id).notes[0] as Record<string, any>
    // no Cut frames on it: its seconds are scene seconds, and the scene renders at the production's rate
    expect(n.cut_frames).toBeUndefined()
    expect(n.frame).toBe(36)
  })
})

describe('copies where the file system ignores case', () => {
  it('reads a pointer that only differs in case as the same file', () => {
    const data = tmp()
    writeFileSync(join(data, 'sources.json'), JSON.stringify({ copies: { 'A.mp4': 'a.MP4', 'b.mp4': 'keep.mp4' } }))
    // macOS and Windows see one file there: it is not a copy of itself
    expect(readCopies(data, true)).toEqual({ 'b.mp4': 'keep.mp4' })
    expect(readCopies(data, false)).toEqual({ 'A.mp4': 'a.MP4', 'b.mp4': 'keep.mp4' })
  })

  it('treats a copy marked with another spelling as itself, and points older pointers at the file it copies', () => {
    const folder = tmp()
    const { p } = production(folder, { foldCase: true })
    for (const f of ['clip9.mp4', 'Clip9.mp4', 'keep9.mp4', 'x9.mp4']) writeFileSync(join(folder, f), f)
    p.rescan()
    // one source, however the folder spells it
    expect(p.sources().filter(x => x.file.toLowerCase() === 'clip9.mp4')).toHaveLength(1)
    expect(() => p.markCopies([{ file: 'clip9.mp4', of: 'Clip9.mp4' }], { files: true, by: 'Tester' })).toThrow(/itself/)
    p.markCopies([{ file: 'x9.mp4', of: 'clip9.mp4' }], { files: true, by: 'Tester' })
    p.markCopies([{ file: 'Clip9.mp4', of: 'keep9.mp4' }], { files: true, by: 'Tester' })
    // the older pointer at clip9.mp4 follows the file its copy now copies
    expect(readCopies(join(folder, '.conduit-studio'), true)).toEqual({ 'x9.mp4': 'keep9.mp4', 'Clip9.mp4': 'keep9.mp4' })
    // and unmarking by another spelling clears it
    p.markCopies([{ file: 'clip9.mp4', of: null }], { files: true, by: 'Tester' })
    expect(readCopies(join(folder, '.conduit-studio'), true)).toEqual({ 'x9.mp4': 'keep9.mp4' })
  })
})

it('passes a host film’s video on to the window’s player as it arrives, with the player’s range (Eric 2026-12-16)', async () => {
  const s = new StudioServer({ byId: () => undefined, forAgent: () => undefined, start: () => { throw new Error('no') }, byTitle: () => undefined, startRemote: () => { throw new Error('no') } } as unknown as StudioHub)
  const asked: string[] = []
  s.hostStream = async (_id, rel, range) => {
    asked.push(`${rel} ${range}`)
    return { response: new Response('2345', { status: 206, headers: { 'content-type': 'video/mp4', 'content-length': '4', 'content-range': 'bytes 2-5/10' } }) }
  }
  s.hostFile = async () => {
    throw new Error('a streamed file is never copied down')
  }
  await s.start()
  try {
    const answer = await fetch(`${s.hostFilesBase('a1b2c3d4e5').replace('/file?', '/file/shelf/take.mp4?')}`, { headers: { range: 'bytes=2-5' } })
    expect(answer.status).toBe(206)
    expect(answer.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(answer.headers.get('content-type')).toBe('video/mp4')
    expect(await answer.text()).toBe('2345')
    expect(asked).toEqual(['shelf/take.mp4 bytes=2-5'])
  } finally {
    s.stop()
  }
})

// Linux lists a process's open files; the server is the same code on every system
it.skipIf(!existsSync('/proc/self/fd'))('closes a video the player leaves partway, so a Cut tidied away can be deleted on Windows', async () => {
  const { p } = production()
  mkdirSync(join(p.data, 'cuts'), { recursive: true })
  const file = join(p.data, 'cuts', 'cut-abc.mp4')
  writeFileSync(file, Buffer.alloc(16 << 20))
  const open = () =>
    readdirSync('/proc/self/fd').filter(fd => {
      try {
        return readlinkSync(`/proc/self/fd/${fd}`) === file
      } catch {
        return false
      }
    }).length
  const s = new StudioServer({ byId: () => p } as unknown as StudioHub)
  await s.start()
  try {
    for (const range of [undefined, 'bytes=1000-']) {
      const req = request(`${s.filesBase(p.id).replace('/file?', '/file/cuts/cut-abc.mp4?')}`, { headers: range ? { range } : {} })
      req.end()
      const res = await new Promise<import('node:http').IncomingMessage>(ok => req.on('response', ok))
      await new Promise(ok => res.once('data', ok))
      expect(open()).toBe(1)
      res.destroy()
      await vi.waitFor(() => expect(open()).toBe(0))
    }
  } finally {
    s.stop()
  }
})
