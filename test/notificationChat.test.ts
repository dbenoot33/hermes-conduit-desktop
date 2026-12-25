import { describe, expect, it } from 'vitest'
import type { Bot } from '../src/renderer/src/state/bots'
import type { ChatRow } from '../src/renderer/src/state/chats'
import type { WaitingRow } from '../src/renderer/src/state/needsYou'
import { notifiedOpen, notifiedRef, type ListedChats, type NotifiedChat } from '../src/renderer/src/state/notificationChat'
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
    expect(turnNotification('live-1', { text: '' }, notifiedRef(left, listed()))).toMatchObject({ title: 'Herta', body: 'Replied.' })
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
})
