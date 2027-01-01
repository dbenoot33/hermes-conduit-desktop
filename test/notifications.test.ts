import { afterEach, describe, expect, it, vi } from 'vitest'
import { isPanePick, keepChatRef, namedByBot, notificationTitleFor, type ChatRef, placedNotification, plainLine, requestNotification, showNotification, showSpec, turnNotification, TurnReplies, turnTells, untitledAsNone } from '../src/renderer/src/state/notifications'
import type { PageNotice } from '../src/shared/ipc'

describe('notifications', () => {
  it("keeps a chat's ref under the bot it opened in, not the next pick's", () => {
    const chats = new Map<string, ChatRef>()
    keepChatRef(chats, 'live-furina', 'furina', 'furina', { storedId: 's-f', profile: 'furina', bot: 'Furina' })
    // The render just after picking Zhongli: the pane still holds Furina's live session.
    keepChatRef(chats, 'live-furina', 'furina', 'zhongli', { storedId: 's-f', profile: 'zhongli', bot: 'Zhongli' })
    expect(chats.get('live-furina')).toMatchObject({ profile: 'furina', bot: 'Furina' })
    expect(turnNotification('live-furina', { text: 'Done.', status: 'complete' }, chats.get('live-furina'))).toMatchObject({ title: 'Furina' })
    // Zhongli's own session, once it opens; a profile spelled in another case is the same one.
    keepChatRef(chats, 'live-zhongli', 'Zhongli', 'zhongli', { storedId: 's-z', profile: 'zhongli', bot: 'Zhongli' })
    expect(chats.get('live-zhongli')).toMatchObject({ bot: 'Zhongli' })
    keepChatRef(chats, null, 'zhongli', 'zhongli', { storedId: null, bot: 'Zhongli' })
    expect(chats.size).toBe(2)
    // A default chat (no profile named) keeps its own too, and is the "default" profile spelled out.
    keepChatRef(chats, 'live-main', undefined, undefined, { storedId: 's-m', bot: 'Hermes' })
    keepChatRef(chats, 'live-main', undefined, 'zhongli', { storedId: 's-m', profile: 'zhongli', bot: 'Zhongli' })
    expect(chats.get('live-main')).toMatchObject({ bot: 'Hermes' })
    keepChatRef(chats, 'live-main', undefined, 'default', { storedId: 's-m', profile: 'default', title: 'Plans', bot: 'Hermes' })
    expect(chats.get('live-main')).toMatchObject({ title: 'Plans' })
  })

  it('takes the pane chat’s title while a pick is only a stale render (issue 577)', () => {
    // The pane still holds a titled chat while the user picked that bot's Bot Chat.
    expect(isPanePick('s-old', 'bot-chat-id')).toBe(false)
    expect(notificationTitleFor({ pick: false, workItem: true, title: 'Furina', chatTitle: 'Trip' })).toBe('Trip')
    expect(notificationTitleFor({ pick: false, botChat: true, title: 'Furina', chatTitle: 'Trip' })).toBe('Trip')
    // Once the pane really holds the pick, its bot's name is the title.
    expect(notificationTitleFor({ pick: true, botChat: true, title: 'Furina', chatTitle: '' })).toBe('Furina')
    // A created chat without a stored id is not the pick just because one is selected.
    expect(isPanePick(null, 'selected-1')).toBe(false)
    // A null selection is only the pane's pick when the pane itself is a draft.
    expect(isPanePick('s-old', null)).toBe(false)
    expect(isPanePick(null, null)).toBe(true)
    expect(notificationTitleFor({ pick: false, chatTitle: 'Trip', selectedTitle: 'Furina' })).toBe('Trip')
  })

  it('tells a finished turn with its reply as one plain line', () => {
    expect(turnNotification('live-1', { text: '**Done.** See the table:\n\n| a | b |\n```\ncode\n```\nMEDIA:/tmp/x.ogg', status: 'complete' }, { storedId: 's1', title: 'Trip' })).toEqual({
      title: 'Trip',
      body: 'Done. See the table: a b 📎 x.ogg',
      tag: 'turn-live-1'
    })
  })

  it('titles a reply in an untitled chat by its bot, as the phone does', () => {
    expect(turnNotification('l', { text: 'Done.', status: 'complete' }, { storedId: 's', bot: 'Kaleb' })).toMatchObject({ title: 'Kaleb', body: 'Done.' })
    expect(turnNotification('l', { text: 'Done.', status: 'complete' }, { storedId: 's', title: 'Trip', bot: 'Kaleb' })).toMatchObject({ title: 'Trip · Kaleb' })
    expect(turnNotification('l', { status: 'error', error: 'Model overloaded' }, { storedId: 's', bot: 'Kaleb' })).toMatchObject({ title: 'Kaleb' })
  })

  it('takes the list\'s "Untitled chat" and a window\'s "Chat" as no title, so the bot names the reply', () => {
    expect(untitledAsNone('Untitled chat')).toBeUndefined()
    expect(untitledAsNone('')).toBeUndefined()
    expect(untitledAsNone('Chat')).toBeUndefined()
    expect(untitledAsNone('Trip')).toBe('Trip')
    expect(turnNotification('l', { text: 'Done.', status: 'complete' }, { storedId: 's', title: 'Untitled chat', bot: 'Kaleb' })).toMatchObject({ title: 'Kaleb' })
    expect(turnNotification('l', { text: 'Done.', status: 'complete' }, { storedId: 's', title: 'Chat', bot: 'Kaleb' })).toMatchObject({ title: 'Kaleb' })
    expect(requestNotification({ id: 'r', method: 'approval', sessionId: 'l', params: { description: 'x' }, receivedAt: 0 }, { storedId: 's', title: 'Untitled chat' }).title).toBe('Needs your OK')
  })

  it("says which bot replied in its Bot Chat, which Hermes titles the same for every bot", () => {
    const chat = { storedId: 's', title: 'Agent Chat', bot: 'Herta' }
    expect(turnNotification('l', { text: 'On it.', status: 'complete' }, chat)).toMatchObject({ title: 'Herta', body: 'On it.' })
    expect(requestNotification({ id: 'r', method: 'approval', sessionId: 'l', params: { description: 'x' }, receivedAt: 0 }, chat).title).toBe('Needs your OK · Herta')
    expect(placedNotification({ title: 'Herta', body: 'Done.', tag: 't' }, 'W3 · Fix the export', chat).title).toBe('W3 · Fix the export · Herta')
    // A workstream's chat goes by its name, without the code after it.
    expect(turnNotification('l', { text: 'Done.' }, { storedId: 's', title: 'Fix the export · 6e69f0b9322f', bot: 'Herta' })?.title).toBe('Fix the export · Herta')
    // A chat the user named so in part keeps its name.
    expect(untitledAsNone('Bot Chat ideas')).toBe('Bot Chat ideas')
  })

  it('names the bot once, last, where a long title can’t push it out, and never a main bot nobody named', () => {
    expect(namedByBot('Trip', 'Herta')).toBe('Trip · Herta')
    expect(namedByBot('Herta', 'herta')).toBe('Herta')
    expect(namedByBot('W3 · Herta', 'Herta')).toBe('W3 · Herta')
    expect(namedByBot('Trip', 'Hermes')).toBe('Trip')
    expect(namedByBot('Trip', undefined)).toBe('Trip')
    expect(namedByBot('a'.repeat(200), 'Herta')).toBe(`${'a'.repeat(59)}… · Herta`)
  })

  it('says a failure, and stays quiet about a stop', () => {
    expect(turnNotification('l', { status: 'error', error: 'Model overloaded' }, undefined)).toMatchObject({ title: 'Hermes', body: 'Model overloaded' })
    expect(turnNotification('l', { status: 'interrupted' }, undefined)).toBeNull()
  })

  it("stays quiet about a reply that is only a silence marker, as the plugin's push does", () => {
    expect(turnNotification('l', { text: '[SILENT]', status: 'complete' }, undefined)).toBeNull()
    expect(turnNotification('l', { text: '  *NO_REPLY*\n', status: 'complete' }, undefined)).toBeNull()
    expect(turnNotification('l', { text: 'Done.\n\n[SILENT]', status: 'complete' }, undefined)).toMatchObject({ body: 'Done.' })
    expect(turnNotification('l', { text: 'I stayed [SILENT] there.', status: 'complete' }, undefined)).toMatchObject({ body: 'I stayed [SILENT] there.' })
  })

  it('never tells only that something replied: a turn with no words sent none', () => {
    const herta = { storedId: 's', title: 'Agent Chat', bot: 'Herta' }
    for (const chat of [undefined, herta]) {
      expect(turnNotification('l', { text: '', status: 'complete' }, chat)).toBeNull()
      // The dashboard lost the Hermes a forwarded turn runs in (owner_forward.py): the turn still runs there.
      expect(turnNotification('l', { text: '' }, chat)).toBeNull()
    }
    expect(turnTells({ text: '' }, 'Said on the way.')).toBe(true)
    expect(turnTells({ status: 'interrupted', text: 'Half' })).toBe(false)
    // A reply it can't put in words: told where it came from, not by "Hermes" alone.
    expect(turnNotification('l', { text: '---', status: 'complete' }, herta)).toMatchObject({ title: 'Herta', body: 'Replied.' })
    expect(turnNotification('l', { text: '---', status: 'complete' }, undefined)).toBeNull()
  })

  it('says a failure as Hermes told it, whichever way, and never drops one', () => {
    const body = (payload: object) => turnNotification('l', { status: 'error', ...payload }, undefined)?.body
    expect(body({ error: 'Model overloaded', text: 'x' })).toBe('Model overloaded')
    // The session authority's: no `error`, the account of it is the turn's text.
    expect(body({ text: 'The provider refused the key.', outcome: 'failed' })).toBe('The provider refused the key.')
    expect(body({ text: 'The first half of', partial: true })).toBe('The turn failed.')
    expect(body({ text: '', error: '' })).toBe('The turn failed.')
  })

  it('names a sent file, a card or a page, and never the host path', () => {
    const chat = { storedId: 's', bot: 'Herta' }
    const says = (text: string) => turnNotification('l', { text, status: 'complete' }, chat)?.body
    expect(says('MEDIA:/root/out/chart one.png')).toBe('📎 chart one.png')
    expect(says('Here it is:\n\nMEDIA:/root/out/report.pdf')).toBe('Here it is: 📎 report.pdf')
    expect(says('See MEDIA:/root/out/chart.png')).toBe('See 📎 chart.png')
    expect(says('::preview{file="/root/out/page.html"}')).toBe('📎 page.html')
    expect(says('MEDIA:/root/.hermes/cache/doc_0123456789ab_Invoice.pdf')).toBe('📎 Invoice.pdf')
    expect(says('MEDIA:/root/.hermes/cache/img_0123456789ab.png')).toBe('📎 PNG')
    expect(says('MEDIA:/data/0123456789abcdef')).toBe('📎 0123456789abcdef')
    expect(says('![](/root/out/shot.png)')).toBe('📎 shot.png')
    expect(says('```py\nprint(1)\n```')).toBe('print(1)')
    expect(says('::conduit-board{id="cb-0123456789ab"}')).toBe('🗂 Card')
    expect(says('<div>hi</div>')).toBe('🗂 Page')
  })

  it('reads a Bot Chat turn that ends with no text by the reply it streamed last', () => {
    const replies = new TurnReplies()
    const turn = (events: Array<{ type: string; payload?: unknown }>) => {
      let streamed = ''
      for (const e of events) streamed = replies.note({ ...e, session_id: 'bc' })?.streamed ?? streamed
      return streamed
    }
    const silent = turn([
      { type: 'message.start' },
      { type: 'message.delta', payload: { text: 'Checking the board.' } },
      { type: 'tool.start', payload: { name: 'work' } },
      { type: 'tool.complete', payload: { name: 'work' } },
      { type: 'message.delta', payload: { text: '[SIL' } },
      { type: 'message.delta', payload: { text: 'ENT]' } },
      { type: 'message.complete', payload: { text: '', status: 'complete' } }
    ])
    expect(silent).toBe('[SILENT]')
    expect(turnNotification('bc', { text: '', status: 'complete' }, { storedId: 's', bot: 'Kaleb' }, silent)).toBeNull()
    const spoke = turn([
      { type: 'message.start' },
      { type: 'message.delta', payload: { text: 'W2 is done.' } },
      { type: 'message.complete', payload: { text: '', status: 'complete' } }
    ])
    expect(turnNotification('bc', { text: '', status: 'complete' }, { storedId: 's', bot: 'Kaleb' }, spoke)).toMatchObject({ title: 'Kaleb', body: 'W2 is done.' })
    // The turn's own text wins, and the next turn starts clean.
    expect(turnNotification('bc', { text: '[SILENT]', status: 'complete' }, undefined, 'W2 is done.')).toBeNull()
    expect(turn([{ type: 'message.start' }, { type: 'message.complete', payload: { text: 'Hi' } }])).toBe('')
  })

  it('closes a reply where the chat does: reasoning, and a reply sent whole', () => {
    const replies = new TurnReplies()
    const run = (events: Array<{ type: string; payload?: unknown }>) =>
      events.map(e => replies.note({ ...e, session_id: 'x' })).find(Boolean)?.streamed
    expect(run([
      { type: 'message.start' },
      { type: 'message.delta', payload: { text: 'Done.' } },
      { type: 'reasoning.delta', payload: { text: 'nothing more' } },
      { type: 'message.delta', payload: { text: '[SILENT]' } },
      { type: 'message.complete', payload: { text: '' } }
    ])).toBe('[SILENT]')
    expect(run([
      { type: 'message.start' },
      { type: 'message.interim', payload: { text: 'Looking now.', already_streamed: false } },
      { type: 'message.complete', payload: { text: '' } }
    ])).toBe('Looking now.')
    expect(run([
      { type: 'message.start' },
      { type: 'message.delta', payload: { text: 'Streamed.' } },
      { type: 'message.interim', payload: { text: 'Streamed.', already_streamed: true } },
      { type: 'message.complete', payload: { text: '' } }
    ])).toBe('Streamed.')
  })

  it('shows no reply cut by a lost connection, and the next one whole', () => {
    const run = (events: Array<{ type: string; payload?: unknown }>) => {
      const replies = new TurnReplies()
      return events.map(e => replies.note({ ...e, session_id: 'x' })).find(Boolean)?.streamed
    }
    const cut = [
      { type: 'message.start' },
      { type: 'message.delta', payload: { text: 'Before.' } },
      { type: 'session.replay_gap', payload: {} },
      { type: 'message.delta', payload: { text: 'lf a sentence.' } }
    ]
    const end = { type: 'message.complete', payload: { text: '' } }
    expect(run([...cut, end])).toBe('')
    const dropped = new TurnReplies()
    dropped.note({ type: 'message.start', session_id: 'x' }, 1000)
    dropped.note({ type: 'message.delta', session_id: 'x', payload: { text: 'Before.' } })
    dropped.disconnected()
    dropped.note({ type: 'message.delta', session_id: 'x', payload: { text: 'lf a sentence.' } })
    expect(dropped.note({ ...end, session_id: 'x' })).toEqual({ streamed: '', startedAt: 1000 })
    expect(run([...cut, { type: 'tool.start' }, { type: 'message.delta', payload: { text: 'All done.' } }, end])).toBe('All done.')
  })

  it('says when a turn started, and nothing for a turn it never saw start', () => {
    const replies = new TurnReplies()
    expect(replies.note({ type: 'message.start', session_id: 'a' }, 1000)).toBeNull()
    expect(replies.note({ type: 'message.complete', session_id: 'a', payload: { text: 'x' } }, 5000)).toEqual({ streamed: '', startedAt: 1000 })
    expect(replies.note({ type: 'message.complete', session_id: 'b', payload: { text: 'x' } })).toEqual({ streamed: '', startedAt: null })
  })

  it('names what an approval or a question wants', () => {
    expect(requestNotification({ id: 'r1', method: 'approval', sessionId: 'l', params: { description: 'delete in root path', command: 'rm -rf /tmp/x' }, receivedAt: 0 }, { storedId: 's', title: 'Cleanup' })).toEqual({
      title: 'Needs your OK · Cleanup',
      body: 'delete in root path: rm -rf /tmp/x',
      tag: 'ask-r1'
    })
    expect(requestNotification({ id: 'r2', method: 'clarify', sessionId: 'l', params: { questions: [{ qid: 'a', question: 'Which day?' }, { qid: 'b', question: 'Time?' }] }, receivedAt: 0 }, undefined)).toEqual({
      title: '2 questions',
      body: 'Which day?',
      tag: 'ask-r2'
    })
  })

  it('reads a table without its rule row', () => {
    expect(plainLine('The command printed **hello**.\n\n| Category | Spent |\n| --- | ---: |\n| Food | $5 |')).toBe('The command printed hello. Category Spent Food $5')
  })

  it('cuts a long line', () => {
    expect(plainLine('a'.repeat(300), 10)).toBe(`${'a'.repeat(9)}…`)
  })

  it('titles a finished turn with where its chat lives, as the phone does', () => {
    const spec = { title: 'x', body: 'Done.', tag: 'turn-s' }
    const ref = (title?: string): ChatRef => ({ title, bot: 'Cortana' }) as ChatRef
    expect(placedNotification(spec, 'Conduit', ref('Fix the login bug')).title).toBe('Conduit · Fix the login bug · Cortana')
    expect(placedNotification(spec, 'Daily digest', ref(undefined)).title).toBe('Daily digest · Cortana')
    expect(placedNotification(spec, 'Daily digest', ref('Daily digest · Nov 29 08:00'))).toBe(spec)
    expect(placedNotification(spec, 'W3 · Fix the export', ref('Cortana')).title).toBe('W3 · Fix the export · Cortana')
    expect(placedNotification(spec, '', ref('Trip'))).toBe(spec)
  })
})

describe('showNotification', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stub(permission: NotificationPermission) {
    const order: string[] = []
    const made: Omit<PageNotice, 'id'>[] = []
    const show = ({ id: _id, ...notice }: PageNotice) => {
      order.push('shown')
      made.push(notice)
    }
    const notified = vi.fn(() => order.push('notified'))
    vi.stubGlobal('Notification', { permission })
    vi.stubGlobal('window', { conduit: { notified, notice: { show, close: vi.fn(), onEvent: vi.fn() } } })
    return { order, made, notified }
  }

  it('asks for attention once, after the notification is shown', () => {
    const { order, made, notified } = stub('granted')
    showNotification('Missed call from Furina', { body: 'About the trip', tag: 'missed-1' })
    expect(made).toEqual([{ title: 'Missed call from Furina', body: 'About the trip', tag: 'missed-1', silent: false }])
    expect(notified).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['shown', 'notified'])
  })

  it("shows a spec's notification with sound and asks for attention with it", () => {
    const { made, notified } = stub('granted')
    showSpec({ title: 'Furina', body: 'Done.', tag: 'turn-1' })
    expect(made[0]).toEqual({ title: 'Furina', body: 'Done.', tag: 'turn-1', silent: false })
    expect(notified).toHaveBeenCalledTimes(1)
  })

  it('plays the picked tone itself, with the system silent, and plays nothing for a notification the system won’t show', () => {
    const played: string[] = []
    vi.stubGlobal('localStorage', { getItem: () => 'lantern' })
    vi.stubGlobal('Audio', class {
      constructor(readonly src: string) {}
      addEventListener() {}
      pause() {}
      play() {
        played.push(this.src)
        return Promise.resolve()
      }
    })
    const { made } = stub('granted')
    showSpec({ title: 'Furina', body: 'Done.', tag: 'turn-1' })
    expect(made[0]).toEqual({ title: 'Furina', body: 'Done.', tag: 'turn-1', silent: true })
    expect(played).toHaveLength(1)
    expect(played[0]).toMatch(/notification-lantern/)
    stub('denied')
    showSpec({ title: 'Furina', body: 'Done.', tag: 'turn-2' })
    expect(played).toHaveLength(1)
    vi.unstubAllGlobals()
  })

  it("asks for nothing when the system won't show notifications", () => {
    const { notified } = stub('denied')
    showSpec({ title: 'Furina', body: 'Done.', tag: 'turn-1' })
    expect(notified).not.toHaveBeenCalled()
  })
})
