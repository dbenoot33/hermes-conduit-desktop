import { describe, expect, it } from 'vitest'
import { guestNotification, isWatching } from '../src/renderer/src/state/guestNotify'
import type { GuestOwner, GuestTurnEvent } from '../src/shared/guestTypes'
import type { GuestTurnSnapshot } from '../src/shared/guestTranscript'

const owner = (over: Partial<GuestOwner> = {}): GuestOwner => ({
  inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }], joined: true,
  features: ['files', 'push'], notify: true, ...over,
})
const snap = (over: Partial<GuestTurnSnapshot> = {}): GuestTurnSnapshot =>
  ({ turn: 't1', text: '', tools: [], prompts: [], openPrompt: null, state: { kind: 'arriving' }, lastContiguous: -1, files: [], cards: null, ...over })
const event = (snapshot: GuestTurnSnapshot): GuestTurnEvent =>
  ({ owner: 'i_eric', chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 1, retryOf: null, gone: false, snapshot })
const running = event(snap())
const finished = event(snap({ text: 'Booked for **four** at 7.', state: { kind: 'done', usage: null } }))

describe('guest notifications', () => {
  it('notifies when a guest reply finishes in a chat that isn\'t focused', () => {
    expect(guestNotification(running, finished, owner(), false)).toEqual({ title: 'Furina', body: 'Booked for four at 7.', tag: 'guest:i_eric:c_1' })
  })

  it('names a file by its name, a card and a page by what they are, never by the path or the raw line', () => {
    const says = (text: string) => guestNotification(running, event(snap({ text, state: { kind: 'done', usage: null } })), owner(), false)?.body
    expect(says('MEDIA:/root/.hermes/cache/doc_0123456789ab_Menu.pdf')).toBe('📎 Menu.pdf')
    expect(says('MEDIA:/data/0123456789abcdef')).toBe('📎 0123456789abcdef')
    expect(says('::preview{file="/root/out/page.html"}')).toBe('📎 page.html')
    expect(says('::conduit-board{id="cb-0123456789ab"}')).toBe('🗂 Card')
  })

  it('does not notify for the focused guest chat', () => {
    expect(guestNotification(running, finished, owner(), true)).toBeNull()
  })

  it('does not notify with the switch off or without push', () => {
    expect(guestNotification(running, finished, owner({ notify: false }), false)).toBeNull()
    expect(guestNotification(running, finished, owner({ features: ['files'] }), false)).toBeNull()
  })

  it('notifies once: a closed turn seen again, or first seen closed, says nothing', () => {
    expect(guestNotification(finished, finished, owner(), false)).toBeNull()
    expect(guestNotification(undefined, finished, owner(), false)).toBeNull()
  })

  it('a question newly waiting notifies; one already shown does not', () => {
    const prompt = { id: 'run_1:approval', kind: 'approval', text: 'Book a table?', choices: ['once', 'deny'], answered: null }
    const asking = event(snap({ openPrompt: prompt, prompts: [prompt] }))
    expect(guestNotification(running, asking, owner(), false)?.body).toBe('Furina needs your approval: Book a table?')
    expect(guestNotification(asking, asking, owner(), false)).toBeNull()
  })

  it("a reply that didn't finish says so", () => {
    const failed = event(snap({ state: { kind: 'lost', tools: [] } }))
    expect(guestNotification(running, failed, owner(), false)?.body).toBe("This reply didn't finish.")
  })
})

describe('guest notification clicks', () => {
  it('a click opens the guest chat, even before the guest app is drawn', async () => {
    const { openGuestChat, takePendingGuestOpen, GUEST_OPEN_CHAT_EVENT } = await import('../src/renderer/src/state/guestNotify')
    const heard: unknown[] = []
    const g = globalThis as unknown as { window?: EventTarget & { dispatchEvent: (e: Event) => boolean } }
    const target = new EventTarget()
    const had = g.window
    g.window = target as never
    target.addEventListener(GUEST_OPEN_CHAT_EVENT, (e) => heard.push((e as CustomEvent).detail))
    try {
      openGuestChat({ owner: 'i_eric', bot: 'furina', chat: 'c_1' })
      expect(heard).toEqual([{ owner: 'i_eric', bot: 'furina', chat: 'c_1' }])
      expect(takePendingGuestOpen()).toEqual({ owner: 'i_eric', bot: 'furina', chat: 'c_1' })
      expect(takePendingGuestOpen()).toBeNull()
    } finally { g.window = had as never }
  })

  it('watches only the chat on screen in a focused window, a new chat by its bot or its own turn', () => {
    const screen = (chat: string | null, bot = 'furina', turn: string | null = null) => ({ owner: 'i_eric', bot, chat, turn })
    const turn = (chat: string, bot = 'furina', id?: string) => ({ owner: 'i_eric', bot, chat, ...(id ? { turn: id } : {}) })
    expect(isWatching(screen('c_1'), turn('c_1'), true)).toBe(true)
    expect(isWatching(screen('c_1'), turn('c_1'), false)).toBe(false)
    expect(isWatching(screen('c_1'), turn('c_2'), true)).toBe(false)
    expect(isWatching(screen(null), turn('new'), true)).toBe(true)
    expect(isWatching(screen(null), turn('new', 'zhongli'), true)).toBe(false)
    expect(isWatching(screen(null), turn('c_1'), true)).toBe(false)
    // The accept named the chat this new chat started, before the screen switched: still watching it.
    expect(isWatching(screen(null, 'furina', 't_1'), turn('c_9', 'furina', 't_1'), true)).toBe(true)
    expect(isWatching(screen(null, 'furina', 't_1'), turn('c_9', 'furina', 't_2'), true)).toBe(false)
    expect(isWatching(screen(null, 'furina', 't_1'), turn('c_9', 'zhongli', 't_1'), true)).toBe(false)
    expect(isWatching({ owner: 'i_other', bot: 'furina', chat: 'c_1' }, turn('c_1'), true)).toBe(false)
  })
})
