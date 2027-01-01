import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../src/renderer/src/state/bots'
import type { ChatRow } from '../src/renderer/src/state/chats'
import type { WaitingRow } from '../src/renderer/src/state/needsYou'
import { notifiedOpen, notifiedRef, storedIdOf, whoseChat, type ListedChats, type NotifiedChat } from '../src/renderer/src/state/notificationChat'
import { requestNotification, turnNotification } from '../src/renderer/src/state/notifications'

const HOME = 'https://home.example'
const bot = (name: string, title: string, botChatId?: string, more: Partial<Bot> = {}) => ({ name, title, botChatId, ...more }) as Bot
const listed = (over: Partial<ListedChats> = {}): ListedChats => ({
  host: HOME,
  bots: [bot('default', 'Hermes', 'bc-main'), bot('herta', 'Herta', 'bc-herta'), bot('raiden', 'Raiden', 'bc-raiden')],
  rows: [{ id: 's-trip', title: 'Trip', profile: 'raiden' } as ChatRow],
  waiting: [],
  ...over
})
const chat = (over: Partial<NotifiedChat> = {}): NotifiedChat => ({ sessionId: 'live-1', ids: [], host: HOME, ...over })
const opens = (c: NotifiedChat, l = listed()) => notifiedOpen(notifiedRef(c, l), c.host)

describe('the chat a notification is about', () => {
  it('names a Bot Chat by its bot and opens it as Bots does, whatever title it was kept under', () => {
    // Left for one of the same bot's workstreams: the ref was written over with Hermes' own title.
    const left = chat({ ref: { storedId: 'bc-herta', profile: 'herta', title: 'Bot Chat', bot: 'Herta', botChat: true } })
    expect(turnNotification('live-1', { text: 'On it.' }, notifiedRef(left, listed()))).toMatchObject({ title: 'Herta', body: 'On it.' })
    expect(opens(left)).toEqual({ storedId: 'bc-herta', profile: 'herta', title: 'Herta', botChat: true, host: HOME })
  })

  it('opens a Bot Chat at the session its bot has now, once compaction moved it on', () => {
    const c = chat({ ref: { storedId: 'bc-herta-old', profile: 'herta', title: 'Bot Chat', bot: 'Herta', botChat: true } })
    expect(opens(c)).toMatchObject({ storedId: 'bc-herta', botChat: true })
    // Its bot renamed since: the ref's profile is the old one.
    const renamed = listed({ bots: [bot('ruan', 'Ruan Mei', 'bc-ruan', { previousNames: ['herta'] })] })
    expect(opens(c, renamed)).toMatchObject({ storedId: 'bc-ruan', profile: 'ruan', title: 'Ruan Mei' })
    // Its bot not listed: the chat as it was kept.
    expect(opens(c, listed({ bots: [] }))).toEqual({ storedId: 'bc-herta-old', profile: 'herta', title: 'Herta', botChat: true, host: HOME })
  })

  it('names and opens a chat this window never opened, by the session the plugin named', () => {
    const c = chat({ ref: { storedId: 's-trip', profile: 'raiden' } })
    expect(turnNotification('live-1', { text: 'Booked.' }, notifiedRef(c, listed()))).toMatchObject({ title: 'Trip · Raiden' })
    expect(opens(c)).toEqual({ storedId: 's-trip', profile: 'raiden', title: 'Trip', host: HOME })
    expect(opens(chat({ ref: { storedId: 'bc-raiden', profile: 'raiden' } }))).toMatchObject({ profile: 'raiden', title: 'Raiden', botChat: true })
  })

  it('finds one by a waiting row, but a room\'s wait and an unknown chat stay with Needs you', () => {
    const wait = { sessionIds: ['s-work', 'live-1'], title: 'Release', profile: 'herta' } as WaitingRow
    const known = notifiedRef(chat(), listed({ waiting: [wait] }))
    expect(requestNotification({ id: 'r', method: 'approval', sessionId: 'live-1', params: { description: 'x' }, receivedAt: 0 }, known).title).toBe('Needs your OK · Release · Herta')
    expect(opens(chat(), listed({ waiting: [wait] }))).toMatchObject({ storedId: 's-work', profile: 'herta' })
    expect(opens(chat(), listed({ waiting: [{ ...wait, roomId: 'room-1' }] }))).toBeNull()
    expect(opens(chat())).toBeNull()
  })

  it('never takes another dashboard\'s bot of the same name for it', () => {
    const c = chat({ host: 'https://far.example', ref: { storedId: 'far-chat', profile: 'herta', title: 'Bot Chat', bot: 'Far Herta', botChat: true } })
    expect(opens(c)).toEqual({ storedId: 'far-chat', profile: 'herta', title: 'Far Herta', botChat: true, host: 'https://far.example' })
  })

  it('asks Hermes whose a chat is when nothing here says, and never guesses', async () => {
    const asked: string[] = []
    const rows: Record<string, unknown> = {
      '/api/sessions/w-1?profile=herta': { id: 'w-1', title: 'Fix the export · 6e69f0b9322f', profile: 'herta' },
      '/api/sessions/both': { id: 'both', title: 'A' },
      '/api/sessions/both?profile=herta': { id: 'both', title: 'B' },
      '/api/sessions/w?profile=herta': { id: 'w-1', title: 'Another chat, found by a part of its id' }
    }
    const http = async (_method: 'GET', path: string) => {
      asked.push(path)
      if (!rows[path]) throw new Error('404')
      return rows[path]
    }
    const found = await whoseChat(http, 'w-1', ['default', 'herta'])
    expect(found).toEqual({ storedId: 'w-1', profile: 'herta', title: 'Fix the export · 6e69f0b9322f' })
    expect(asked).toEqual(['/api/sessions/w-1', '/api/sessions/w-1?profile=herta'])
    const known = notifiedRef(chat({ sessionId: 'w-1', ref: found }), listed())
    expect(turnNotification('w-1', { status: 'error', error: 'Out of credit' }, known)).toMatchObject({ title: 'Fix the export · Herta', body: 'Out of credit' })
    expect(notifiedOpen(known, HOME)).toMatchObject({ storedId: 'w-1', profile: 'herta' })
    // Two profiles have it, none has, or a different chat answered: nobody's.
    expect(await whoseChat(http, 'both', ['default', 'herta'])).toBeUndefined()
    expect(await whoseChat(http, 'gone', ['default', 'herta'])).toBeUndefined()
    expect(await whoseChat(http, 'w', ['default', 'herta'])).toBeUndefined()
    // A Hermes that doesn't answer doesn't hold the notification.
    expect(await whoseChat(() => new Promise(() => undefined), 'w-1', ['herta'], 5)).toBeUndefined()
  })

  it('finds the stored chat behind a live id on a Hermes without session authority', async () => {
    const rpc = async (method: string) => {
      expect(method).toBe('session.active_list')
      return { sessions: [null, { id: 'a1b2', session_key: 'other' }, { id: 'c3d4', session_key: 'w-1' }] }
    }
    expect(await storedIdOf(rpc, 'c3d4')).toBe('w-1')
    expect(await storedIdOf(rpc, 'gone')).toBeUndefined()
    expect(await storedIdOf(async () => Promise.reject(new Error('unknown method')), 'c3d4')).toBeUndefined()
    expect(await storedIdOf(() => new Promise(() => undefined), 'c3d4', 5)).toBeUndefined()
    // An answer in time leaves no timer behind.
    vi.useFakeTimers()
    try {
      expect(await storedIdOf(rpc, 'c3d4')).toBe('w-1')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
