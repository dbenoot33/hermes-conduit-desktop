import { describe, expect, it } from 'vitest'
import { FilmChats, HANDOFF_CHARS, NOTE_RETRY_MS, handoffFrom, type ChatProduction } from '../src/main/studio/filmChat'
import type { HermesLink } from '../src/main/studio/hermes'
import type { Agent } from '../src/shared/studio'

function hermes(o: { history?: unknown[]; titleTaken?: boolean; owned?: boolean; noteRefused?: boolean; noteDropped?: boolean; open?: boolean; noteHeld?: Promise<void> } = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const notes: { path: string; body: unknown }[] = []
  const link = {
    isOpen: () => o.open !== false,
    current: () => ({ sessionAuthority: o.owned === true }),
    http: async (_method: string, path: string, body: unknown) => {
      if (o.noteRefused) throw Object.assign(new Error('Not Found'), { code: 404 })
      if (o.noteDropped) throw new Error('request timed out')
      if (o.noteHeld) await o.noteHeld
      notes.push({ path, body })
      return { ok: true }
    },
    studioFile: async () => new Response(''),
    upload: async () => ({}),
    rpc: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      if (method === 'session.history') return { messages: o.history ?? [] }
      if (method === 'session.create') {
        if (o.titleTaken && params.title) throw new Error('Title is already in use by another session')
        return { session_id: 'live-9', stored_session_id: 'film-9' }
      }
      return {}
    }
  } as unknown as HermesLink
  return { link, calls, notes }
}

function production(a: Agent, ...more: Agent[]): ChatProduction & { logs: string[]; filmChatAgents(): Agent[] } {
  const agents: Record<string, Agent> = Object.fromEntries([a, ...more].map(x => [x.id, x]))
  const logs: string[] = []
  return {
    id: 'p1',
    title: 'Lantern Night',
    logs,
    agentById: id => agents[id],
    pinChat: (id, chat, home, name) => Object.assign(agents[id], { chat, sessionId: chat, ...(home ? { home } : {}), ...(name !== undefined ? { chatName: name } : {}) }),
    // only how production.ts clears them (a note left is never owed, and no notes owed reads as none); its caps
    // are tested against the real Production in studioServer.test.ts
    noteLeft: (id, key) => {
      if (!agents[id].noted?.includes(key)) agents[id].noted = [...(agents[id].noted ?? []), key]
      const { [key]: _left, ...rest } = agents[id].owed ?? {}
      agents[id].owed = Object.keys(rest).length ? rest : undefined
    },
    noteOwed: (id, key, text) => {
      if (agents[id].noted?.includes(key)) return
      agents[id].owed = { ...agents[id].owed, [key]: text }
    },
    filmChatAgents: () => Object.values(agents).filter(x => x.kind === 'hermes' && !!x.chat),
    log: line => logs.push(line)
  }
}

const settle = () => new Promise(r => setTimeout(r, 0))

const nahida = (): Agent => ({ id: 'hermes-nahida-ab12', name: 'Nahida', kind: 'hermes', host: 'https://h', profile: 'nahida', sessionId: 'bot-chat', joined: 1, lastCall: 1 })

describe('a bot’s chat for a film', () => {
  it('hands over what the earlier chat said about the film and its last lines, newest last, within the limit', () => {
    const history = [
      { role: 'user', text: 'Make me a short called Lantern Night' },
      { role: 'assistant', text: 'Started Lantern Night in Studio.' },
      ...Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: `weather ${i}` })),
      { role: 'user', text: 'hidden poke', display_kind: 'hidden' }
    ]
    const h = handoffFrom(history, 'Lantern Night')
    expect(h.split('\n')[0]).toBe('They said: Make me a short called Lantern Night')
    expect(h).toContain('You said: Started Lantern Night in Studio.')
    expect(h).toContain('weather 19')
    expect(h).not.toContain('weather 3')
    expect(h).not.toContain('hidden poke')
    const long = handoffFrom(Array.from({ length: 30 }, () => ({ role: 'user', text: `Lantern Night ${'x'.repeat(900)}` })), 'Lantern Night')
    expect(long.length).toBeLessThanOrEqual(HANDOFF_CHARS)
  })

  it('makes one titled chat with the handoff hidden, pins the bot there, starts it with Studio’s poke, and never as a workstream', async () => {
    const { link, calls } = hermes({ history: [{ role: 'user', text: 'Work on Lantern Night' }] })
    const chats = new FilmChats({ link: () => link, person: () => 'Eric' })
    const a = nahida()
    const p = production(a)
    const relayed: string[] = []
    const poke = async (_a: Agent, text: string) => (relayed.push(text), { ok: true })
    const [one, two] = await Promise.all([chats.poke(p, a, 'CollaborativeIA Studio: 2 changes', poke), chats.ensure(p, a)])
    expect(one.ok).toBe(true)
    expect(two.chat).toBe('film-9')
    expect(calls.filter(c => c.method === 'session.create')).toHaveLength(1)
    const create = calls.find(c => c.method === 'session.create')!.params
    expect(create).toMatchObject({ title: 'Lantern Night · Studio', profile: 'nahida', source: 'desktop' })
    expect(create.parent_session_id).toBeUndefined()
    const seed = create.messages as { role: string; content: string; display_kind: string }[]
    expect(seed.every(m => m.display_kind === 'hidden')).toBe(true)
    expect(seed[0].content).toContain('They said: Work on Lantern Night')
    expect(seed[0].content).toContain('never counts toward your workstream limit')
    expect(seed[0].content).toContain('Eric talks to you here')
    expect(calls.find(c => c.method === 'session.history')!.params.session_id).toBe('bot-chat')
    expect(a).toMatchObject({ chat: 'film-9', home: 'bot-chat', sessionId: 'film-9', chatName: 'Lantern Night · Studio' })
    expect(calls.find(c => c.method === 'prompt.submit')!.params).toMatchObject({ session_id: 'live-9', display_kind: 'hidden', text: 'CollaborativeIA Studio: 2 changes' })
    expect(p.logs).toEqual(['Nahida has a chat for this film now'])
    // from then on Studio's pokes go through the relay, to the chat the bot is pinned to
    await chats.poke(p, a, 'CollaborativeIA Studio: 1 change', poke)
    expect(relayed).toEqual(['CollaborativeIA Studio: 1 change'])
    expect(calls.filter(c => c.method === 'session.create')).toHaveLength(1)
  })

  it('puts the bot’s name on the title another chat already has, untitled only past that, and only for a Hermes bot', async () => {
    const { link, calls } = hermes({ titleTaken: true })
    const chats = new FilmChats({ link: () => link })
    const a = nahida()
    expect((await chats.ensure(production(a), a)).chat).toBe('film-9')
    expect(calls.filter(c => c.method === 'session.create').map(c => c.params.title)).toEqual(['Lantern Night · Studio', 'Lantern Night · Studio · Nahida', undefined])
    // untitled: Studio names no chat to the bot rather than the title another chat has
    expect(a.chatName).toBe('')
    // made with no turn: the person starts it from the Room
    expect(calls.some(c => c.method === 'prompt.submit')).toBe(false)
    const claude: Agent = { id: 'cc-1', name: 'Claude', kind: 'claude-code', joined: 1, lastCall: 1 }
    await expect(chats.ensure(production(claude), claude)).rejects.toThrow(/Hermes agent/)
  })

  it('on a gateway that owns its sessions (Hermes 1.0), makes the chat with only its create fields and hands over in a hidden first turn', async () => {
    const { link, calls } = hermes({ owned: true, history: [{ role: 'user', text: 'Work on Lantern Night' }] })
    const chats = new FilmChats({ link: () => link, person: () => 'Eric' })
    const a = nahida()
    expect((await chats.ensure(production(a), a)).chat).toBe('film-9')
    // the gateway refuses any create field of its own list: no terminal width, no seeded messages
    expect(calls.find(c => c.method === 'session.create')!.params).toEqual({ source: 'gui', profile: 'nahida', title: 'Lantern Night · Studio' })
    const opening = calls.find(c => c.method === 'prompt.submit')!.params
    expect(opening).toMatchObject({ session_id: 'live-9', display_kind: 'hidden', profile: 'nahida' })
    expect(opening.text).toContain('They said: Work on Lantern Night')
    expect(opening.text).toContain('Join "Lantern Night" with conduit_studio now, then answer once')
    // a note that makes the chat rides the same first turn
    const b = nahida()
    const second = hermes({ owned: true })
    await new FilmChats({ link: () => second.link }).poke(production(b), b, 'CollaborativeIA Studio: 2 changes', async () => ({ ok: true }))
    const submitted = second.calls.filter(c => c.method === 'prompt.submit')
    expect(submitted).toHaveLength(1)
    expect(submitted[0].params.text).toMatch(/This is your chat for the film[\s\S]*CollaborativeIA Studio: 2 changes$/)
    // a handoff that doesn't go in leaves no pin: the next try makes (reopens) the chat and hands over then
    const c = nahida()
    const third = hermes({ owned: true })
    const rpc = third.link.rpc.bind(third.link)
    let fail = true
    third.link.rpc = (async (method: string, params?: Record<string, unknown>) => {
      if (method === 'prompt.submit' && fail) throw ((fail = false), new Error('connection dropped'))
      return rpc(method, params)
    }) as typeof third.link.rpc
    const chats3 = new FilmChats({ link: () => third.link })
    const p3 = production(c)
    await expect(chats3.ensure(p3, c)).rejects.toThrow('connection dropped')
    expect(c.chat).toBeUndefined()
    expect((await chats3.ensure(p3, c)).chat).toBe('film-9')
    expect(third.calls.filter(x => x.method === 'prompt.submit')).toHaveLength(1)
  })
})

describe('the Bot Chat hearing where a film stands', () => {
  it('says once that work on the film moved to the bot’s new chat, in the bot’s own profile, with no turn', async () => {
    const { link, notes, calls } = hermes()
    const chats = new FilmChats({ link: () => link })
    const a = nahida()
    const p = production(a)
    await chats.ensure(p, a)
    await settle()
    expect(notes).toEqual([
      {
        path: '/api/plugins/conduit_push/studio/note?profile=nahida',
        body: { key: 'p1:moved', text: "CollaborativeIA Studio: work on the film \"Lantern Night\" moved to its own chat, \"Lantern Night · Studio\". Studio's notes and changes for the film go there now." }
      }
    ])
    // a note, never a turn
    expect(calls.filter(c => c.method === 'prompt.submit')).toHaveLength(0)
    expect(a.noted).toEqual(['moved'])
    await chats.ensure(p, a)
    await settle()
    expect(notes).toHaveLength(1)
  })

  it('says it for a chat made before Studio did (Anime’s), the next time Studio reaches the bot there', async () => {
    const { link, notes } = hermes()
    const chats = new FilmChats({ link: () => link })
    const a = { ...nahida(), chat: 'film-1', sessionId: 'film-1', home: 'bot-chat', chatName: 'Lantern Night · Studio' }
    const p = production(a)
    expect((await chats.ensure(p, a)).started).toBe(false)
    await settle()
    expect(notes.map(n => (n.body as { key: string }).key)).toEqual(['p1:moved'])
  })

  it('tells each bot’s Bot Chat when a cut is approved, once for that cut', async () => {
    const { link, notes } = hermes()
    const chats = new FilmChats({ link: () => link })
    const a = { ...nahida(), chat: 'film-1', noted: ['moved'] }
    const mcp: Agent = { id: 'c1', name: 'Desktop chat', kind: 'mcp', joined: 1, lastCall: 1 }
    const p = production(a, mcp)
    await chats.approved(p, 'cut abc/1', 3)
    await chats.approved(p, 'cut abc/1', 3)
    expect(notes).toEqual([
      { path: '/api/plugins/conduit_push/studio/note?profile=nahida', body: { key: 'p1:approved:cut-abc-1', text: 'CollaborativeIA Studio: the cut of "Lantern Night" was approved in Studio (3 shots newly approved).' } }
    ])
  })

  it('logs a refused note once, and tries it again only after a while', async () => {
    const o = { noteRefused: true }
    const { link, notes } = hermes(o)
    let t = 1_000_000
    const chats = new FilmChats({ link: () => link, now: () => t })
    const a = { ...nahida(), chat: 'film-1' }
    const p = production(a)
    expect(await chats.moved(p, a)).toBe(false)
    expect(p.logs.filter(l => l.includes("Nahida's Agent Chat didn't get Studio's note"))).toHaveLength(1)
    // every note and Room opening reaches the bot: no new try, no new log line
    for (let i = 0; i < 5; i++) await chats.ensure(p, a)
    await settle()
    expect(p.logs.filter(l => l.includes("didn't get Studio's note"))).toHaveLength(1)
    expect(a.noted).toBeUndefined()
    // the plugin updated: after the wait, it lands
    o.noteRefused = false
    t += NOTE_RETRY_MS
    expect(await chats.moved(p, a)).toBe(true)
    expect(notes).toHaveLength(1)
    expect(a.noted).toEqual(['moved'])
  })

  it('sends a note a dropped request lost the next time Studio reaches the bot, logging it once', async () => {
    const o = { noteDropped: true }
    const { link, notes } = hermes(o)
    const chats = new FilmChats({ link: () => link })
    const a = { ...nahida(), chat: 'film-1', noted: ['moved'] }
    const p = production(a)
    await chats.approved(p, 'cut-1', 2)
    expect(notes).toHaveLength(0)
    await chats.ensure(p, a)
    await settle()
    expect(p.logs.filter(l => l.includes("didn't get Studio's note"))).toHaveLength(1)
    o.noteDropped = false
    await chats.ensure(p, a)
    await settle()
    expect(notes.map(n => (n.body as { key: string }).key)).toEqual(['p1:approved:cut-1'])
    expect(a.noted).toEqual(['moved', 'approved:cut-1'])
  })

  it('keeps a note asked for while the host is away with the production, and sends it after a restart, unlogged', async () => {
    const o = { open: false }
    const { link, notes } = hermes(o)
    const a = { ...nahida(), chat: 'film-1', noted: ['moved'] }
    const p = production(a)
    await new FilmChats({ link: () => link }).approved(p, 'cut-1', 2)
    expect(notes).toHaveLength(0)
    expect(a.owed).toEqual({ 'approved:cut-1': 'CollaborativeIA Studio: the cut of "Lantern Night" was approved in Studio (2 shots newly approved).' })
    expect(p.logs).toEqual([])
    // Studio restarts (a new FilmChats, nothing in memory) and reaches the bot again
    o.open = true
    await new FilmChats({ link: () => link }).ensure(p, a)
    await settle()
    expect(notes.map(n => (n.body as { key: string }).key)).toEqual(['p1:approved:cut-1'])
    expect(a.owed).toBeUndefined()
    expect(a.noted).toEqual(['moved', 'approved:cut-1'])
  })

  it('still sends a note, and again later, when the production couldn’t keep it as owed', async () => {
    const { link, notes } = hermes()
    const a = { ...nahida(), chat: 'film-1', noted: ['moved'] }
    const p = production(a)
    p.noteOwed = () => {
      throw new Error('disk full')
    }
    const chats = new FilmChats({ link: () => link })
    expect(await chats.botChatNote(p, a, 'approved:cut-1', 'approved')).toBe(true)
    expect(notes).toHaveLength(1)
    // and the host away: no unhandled rejection, just not left
    const away = new FilmChats({ link: () => ({ ...link, isOpen: () => false }) as typeof link })
    expect(await away.botChatNote(p, a, 'approved:cut-2', 'approved again')).toBe(false)
  })

  it('owes a note while its request is out, so a quit then doesn’t lose it', async () => {
    let answer = () => {}
    const { link, notes } = hermes({ noteHeld: new Promise<void>(r => (answer = r)) })
    const a = { ...nahida(), chat: 'film-1', noted: ['moved'] }
    const p = production(a)
    const sent = new FilmChats({ link: () => link }).approved(p, 'cut-1', 2)
    await settle()
    expect(Object.keys(a.owed ?? {})).toEqual(['approved:cut-1'])
    answer()
    await sent
    expect(notes).toHaveLength(1)
    expect(a.owed).toBeUndefined()
  })

  it('names no chat in the note when the chat was made untitled', async () => {
    const { link, notes } = hermes()
    const chats = new FilmChats({ link: () => link })
    const a = { ...nahida(), chat: 'film-1', chatName: '' }
    await chats.moved(production(a), a)
    expect((notes[0].body as { text: string }).text).toBe("CollaborativeIA Studio: work on the film \"Lantern Night\" moved to its own chat. Studio's notes and changes for the film go there now.")
  })
})
