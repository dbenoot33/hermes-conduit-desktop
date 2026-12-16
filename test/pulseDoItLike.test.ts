import { describe, expect, it } from 'vitest'
import { learnedDoItTarget, likeLastTimeText, parseFeed } from '../src/renderer/src/state/pulse'

const fromChat = { id: 1, kind: 'followup', item_id: 1, chat_id: 'c1', chat_title: 'Chat', title: 'Send Dana the numbers', news: '' }
const fromNoChat = { id: 2, kind: 'noticed', topic: 'deadline', item_id: 2, news: 'Passport' }
const card = (row: Record<string, unknown>) => parseFeed({ cards: [row] }).cards[0]!
const bots = [
  { name: 'default', title: 'Hermes', botChatId: 'main', isDefault: true },
  { name: 'atlas', title: 'Atlas', botChatId: 'tip', isDefault: false },
  { name: 'kai', title: 'Kai', botChatId: 'k', hidden: true, isDefault: false }
]

describe('Do it goes where it last got the kind done (Eric, 2026-12-05)', () => {
  it('reads the feed’s do_it_like, ignoring what it doesn’t know', () => {
    expect(card({ ...fromChat, do_it_like: { route: 'bot', profile: 'atlas' } }).doItLike).toEqual({ route: 'bot', profile: 'atlas' })
    expect(card({ ...fromChat, do_it_like: { route: 'new' } }).doItLike).toEqual({ route: 'new', profile: '' })
    expect(card({ ...fromChat, do_it_like: { route: 'elsewhere' } }).doItLike).toBeUndefined()
    expect(card({ ...fromChat, do_it_like: 'bot' }).doItLike).toBeUndefined()
    expect(card(fromChat).doItLike).toBeUndefined()
  })

  it('goes to that place while it is still there', () => {
    expect(learnedDoItTarget(card({ ...fromChat, do_it_like: { route: 'bot', profile: 'atlas' } }), bots)).toEqual({ kind: 'bot', name: 'atlas', chatId: 'tip', title: 'Atlas' })
    // The main bot has no profile.
    expect(learnedDoItTarget(card({ ...fromNoChat, do_it_like: { route: 'bot', profile: '' } }), bots)).toEqual({ kind: 'bot', name: 'default', chatId: 'main', title: 'Hermes' })
    // A bot hidden or gone, a card with no chat of its own: Settings' pick.
    expect(learnedDoItTarget(card({ ...fromChat, do_it_like: { route: 'bot', profile: 'kai' } }), bots)).toBeUndefined()
    expect(learnedDoItTarget(card({ ...fromChat, do_it_like: { route: 'bot', profile: 'atlas' } }), null)).toBeUndefined()
    expect(learnedDoItTarget(card({ ...fromNoChat, do_it_like: { route: 'own' } }), bots)).toBeUndefined()
    expect(learnedDoItTarget(card({ ...fromChat, do_it_like: { route: 'own' } }), bots)).toEqual({ kind: 'own' })
    expect(learnedDoItTarget(card({ ...fromNoChat, do_it_like: { route: 'new' } }), bots)).toEqual({ kind: 'new' })
    expect(learnedDoItTarget(card(fromChat), bots)).toBeUndefined()
  })

  it('says so only when that isn’t where Do it would go anyway', () => {
    const atlas = { kind: 'bot', name: 'atlas', chatId: 'tip', title: 'Atlas' } as const
    expect(likeLastTimeText(card(fromChat), atlas, null)).toBe("Do it goes to Atlas's Agent Chat, like last time")
    // Settings' bot already is Atlas, for a card from no chat.
    expect(likeLastTimeText(card(fromNoChat), atlas, 'atlas')).toBeNull()
    expect(likeLastTimeText(card(fromChat), { kind: 'new' }, null)).toBe('Do it opens a new chat, like last time')
    expect(likeLastTimeText(card(fromNoChat), { kind: 'new' }, null)).toBeNull()
    expect(likeLastTimeText(card(fromNoChat), { kind: 'new' }, 'atlas')).toBe('Do it opens a new chat, like last time')
    expect(likeLastTimeText(card(fromChat), { kind: 'own' }, null)).toBeNull()
    expect(likeLastTimeText(card({ ...fromChat, do_it_elsewhere: 'gateway' }), { kind: 'own' }, null)).toBe('Do it opens its chat, like last time')
    expect(likeLastTimeText(card(fromChat), undefined, 'atlas')).toBeNull()
  })
})
