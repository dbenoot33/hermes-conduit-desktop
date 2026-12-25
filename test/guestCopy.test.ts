import { describe, expect, it } from 'vitest'
import type { GuestTurnSnapshot, GuestTurnState } from '../src/shared/guestTranscript'
import type { GuestMessageRow, GuestTurnRow } from '../src/shared/guestTypes'
import {
  authorName, chatTurns, guestRoute, joinErrorMessage, MOMENT_AFTER_MS, noBotsSharedAnyNote, noBotsSharedNote, offersAlways, ownUserTexts, ownerLabel, refusal, replyView,
  requestErrorMessage, resetGuestFailed, resetGuestLabel, resetGuestNote, resetGuestTitle, retryToolLines, revokedTitle, sharingTitle, startedBy,
} from '../src/renderer/src/state/guestCopy'

const snap = (state: GuestTurnState, text = '', tools: GuestTurnSnapshot['tools'] = []): GuestTurnSnapshot =>
  ({ turn: 't1', text, tools, prompts: [], openPrompt: null, state, lastContiguous: -1, files: [], cards: null })
const furina = { id: 'furina', name: 'Furina' }
const owner = { inbox: 'i', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [furina], joined: true, features: [], notify: true }

describe('guest copy', () => {
  it('guest phase with access and no host', () => {
    expect(guestRoute(false, true, false)).toBe('guest')
    expect(guestRoute(false, false, false)).toBe('login')
    expect(guestRoute(false, true, true)).toBe('login')
  })

  it('the full app wins with a host', () => {
    expect(guestRoute(true, true, false)).toBe('full')
  })

  it('join card copy for one and many bots', () => {
    expect(sharingTitle('Eric', [furina])).toBe('Eric is sharing Furina with you')
    expect(sharingTitle('Eric', [furina, { id: 'z', name: 'Zhongli' }])).toBe('Eric is sharing 2 agents with you')
    expect(sharingTitle(null, [furina])).toBe('Your host is sharing Furina with you')
    expect(ownerLabel('  ')).toBe('Your host')
  })

  it('join errors map to copy', () => {
    expect(joinErrorMessage('expired', 'Eric')).toBe('This invite has expired. Ask Eric for a new one.')
    expect(joinErrorMessage('used', 'Eric')).toBe('This invite was already used. Ask Eric for a new one.')
    expect(joinErrorMessage('unknown', 'Eric')).toBe("This invite isn't valid anymore. Ask Eric for a new one.")
    expect(joinErrorMessage('timed_out', 'Eric')).toBe("Couldn't reach Eric's Hermes. Check your connection and try again.")
    expect(joinErrorMessage('unreachable', null)).toBe("Couldn't reach Your host's Hermes. Check your connection and try again.")
  })

  it('no safe storage shows its message', () => {
    expect(joinErrorMessage('no_safe_storage', 'Eric')).toBe("This computer can't keep your guest sign-in safe, so guest access isn't available here.")
  })

  it('a stale bot asks the owner to repair it or send a fresh invite, not setup or network', () => {
    expect(joinErrorMessage('stale_bot', 'Eric'))
      .toBe('One of the agents in this invite is no longer available. Ask Eric to remove or replace it, or send a fresh invite.')
    expect(joinErrorMessage('stale_bot', 'Eric')).not.toContain('Set up')
    expect(joinErrorMessage('stale_bot', 'Eric')).not.toContain('Check your connection')
    expect(refusal('stale_bot', 'Furina'))
      .toBe('Furina is no longer available. Ask whoever shared it to remove or replace it, or send you a fresh invite.')
    expect(requestErrorMessage('stale_bot', 'Furina', 'Eric'))
      .toBe('Furina is no longer available. Ask whoever shared it to remove or replace it, or send you a fresh invite.')
    expect(noBotsSharedNote('Eric')).toBe('Ask Eric to remove or replace an agent, or send you a fresh invite.')
    expect(noBotsSharedAnyNote()).toBe('Ask the owner to remove or replace an agent, or send you a fresh invite.')
  })

  it('unreadable storage, a failed save and a join on its way each say so', () => {
    expect(joinErrorMessage('store_unreadable', 'Eric'))
      .toBe("This computer's saved guest sign-in can't be read. Reset guest access to join again.")
    expect(joinErrorMessage('storage_unavailable', 'Eric')).toBe("Couldn't save your guest sign-in on this computer. Try again.")
    expect(joinErrorMessage('joining', 'Eric')).toBe('This join is already on its way. Wait a moment.')
  })

  it('the reset guest access control and its confirmation say what they do', () => {
    expect(resetGuestLabel()).toBe('Reset guest access')
    expect(resetGuestTitle()).toBe('Reset guest access?')
    expect(resetGuestNote()).toBe("This removes the saved guest sign-in on this computer. You'll need a new invite to join again.")
    expect(resetGuestFailed()).toBe("Couldn't reset guest access. Try again.")
  })

  it('taking a moment after 4s', () => {
    expect(replyView(snap({ kind: 'arriving' }), 0, MOMENT_AFTER_MS - 1, 'Furina')).toEqual({ kind: 'arriving', text: '' })
    expect(replyView(snap({ kind: 'arriving' }), 0, MOMENT_AFTER_MS, 'Furina')).toEqual({ kind: 'moment' })
    expect(replyView(undefined, 0, MOMENT_AFTER_MS, 'Furina')).toEqual({ kind: 'moment' })
    expect(replyView(snap({ kind: 'arriving' }, 'Hi'), 0, 60_000, 'Furina')).toEqual({ kind: 'arriving', text: 'Hi' })
    expect(replyView(snap({ kind: 'arriving' }, '', [{ name: 'web_search', state: 'running' }]), 0, 60_000, 'Furina').kind).toBe('arriving')
  })

  it('checking then check again', () => {
    expect(replyView(snap({ kind: 'checking' }, 'Half'), 0, 0, 'Furina')).toEqual({ kind: 'checking', text: 'Half' })
  })

  it('retry asks first when tools ran', () => {
    const lost = snap({ kind: 'lost', tools: [{ name: 'web_search', state: 'done' }, { name: 'send_email', state: 'unknown' }, { name: 'calendar', state: 'failed' }] })
    expect(retryToolLines(lost, 'Furina')).toEqual([
      'Furina web_search.', "Furina started send_email. We don't know if it went through.", "Furina tried calendar, and it didn't work.",
    ])
    expect(retryToolLines(snap({ kind: 'failed', code: 'unavailable', tools: null }), 'Furina')).toEqual([])
    expect(replyView(lost, 0, 0, 'Furina').kind).toBe('didnt-finish')
  })

  it('refusals before a run show their words, not Retry', () => {
    expect(replyView(snap({ kind: 'failed', code: 'cap_reached', tools: null }), 0, 0, 'Furina'))
      .toEqual({ kind: 'refused', words: "You've reached today's limit for Furina. Try again tomorrow." })
    expect(replyView(snap({ kind: 'failed', code: 'already_retried', tools: [{ name: 'x', state: 'done' }] }, 'Partly'), 0, 0, 'Furina'))
      .toEqual({ kind: 'refused', words: 'This reply was already retried.' })
    expect(replyView(snap({ kind: 'failed', code: 'busy', tools: null }, 'Partly'), 0, 0, 'Furina').kind).toBe('didnt-finish')
    // A message that never reached the bot says so and keeps Retry.
    expect(replyView(snap({ kind: 'failed', code: 'not_sent', tools: null }), 0, 0, 'Furina'))
      .toEqual({ kind: 'didnt-finish', text: '', tools: [], notice: "This message didn't reach the agent. Retry to send it again." })
    expect(requestErrorMessage('slash_refused', 'Furina', 'Eric')).toBe("Commands aren't available to guests.")
    expect(requestErrorMessage('unreachable', 'Furina', 'Eric')).toBe("Couldn't reach Eric's Hermes. Check your connection and try again.")
    expect(requestErrorMessage('upload_missing', 'Furina', 'Eric')).toBe('This file is no longer on this computer. Add the file again.')
    expect(requestErrorMessage('cancelled', 'Furina', 'Eric')).toBe('Sending was cancelled.')
  })

  it('always allow only when offered', () => {
    const prompt = { id: 'p', kind: 'approval', text: 'Run it?', answered: null }
    expect(offersAlways({ ...prompt, choices: ['once', 'deny'] })).toBe(false)
    expect(offersAlways({ ...prompt, choices: ['once', 'always', 'deny'] })).toBe(true)
  })

  it('who started a chat and who wrote a message', () => {
    const row = { id: 'c', title: '', updatedAt: 0, mine: false, startedBy: { kind: 'owner' as const } }
    expect(startedBy(row, 'Eric')).toBe('Eric started this')
    expect(startedBy({ ...row, startedBy: { kind: 'guest', id: 'g_ana', name: 'Ana' } }, 'Eric')).toBe('Ana started this')
    expect(startedBy({ ...row, mine: true }, 'Eric')).toBe('You started this')
    const message = { id: 1, role: 'user', text: 'Hi', at: 0, truncated: false }
    expect(authorName({ ...message, author: { kind: 'guest', id: 'g_mei', name: 'Mei' } }, owner)).toBe('You')
    expect(authorName({ ...message, author: { kind: 'guest', id: 'g_ana', name: 'Ana' } }, owner)).toBe('Ana')
    expect(authorName({ ...message, author: { kind: 'owner' } }, owner)).toBe('Eric')
  })

  it('revoked copy for one and many bots', () => {
    expect(revokedTitle({ owner: 'i', ownerName: 'Eric', bots: ['Furina'] })).toBe('Eric stopped sharing Furina')
    expect(revokedTitle({ owner: 'i', ownerName: 'Eric', bots: ['Furina', 'Zhongli'] })).toBe('Eric stopped sharing their agents with you')
  })

  it('a chat draws every turn this computer sent to it, from any window, until the page holds it', () => {
    const row = (turn: string, over: Partial<GuestTurnRow> = {}): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 1, retryOf: null, gone: false, snapshot: { ...snap({ kind: 'arriving' }), turn }, ...over })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([
      ['t3', row('t3', { sentAt: 3, text: 'Again' })],
      ['t1', row('t1', { snapshot: { ...snap({ kind: 'done', usage: {} }), turn: 't1' } })],
      ['t2', row('t2', { sentAt: 2, chat: 'c_2' })],
      ['t4', row('t4', { sentAt: 4, chat: 'new' })],
      ['t5', row('t5', { sentAt: 5, chat: 'new', bot: 'zhongli' })],
    ])
    expect(chatTurns(turns, 'c_1', 'furina', []).map((r) => r.snapshot.turn)).toEqual(['t1', 't3'])
    // The page now holds t1's message and reply: shown from the page.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 1])).map((r) => r.snapshot.turn)).toEqual(['t3'])
    // A running turn stays even when the page has its words.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 1], ['Again', 3])).map((r) => r.snapshot.turn)).toEqual(['t3'])
    // A new chat: this bot's turns whose accept hasn't named it yet.
    expect(chatTurns(turns, null, 'furina', []).map((r) => r.snapshot.turn)).toEqual(['t4'])
    // Once the accept names the chat it started, that turn stays in the new-chat view until it switches.
    const named = new Map(turns)
    named.set('t4', { ...turns.get('t4')!, chat: 'c_9' })
    expect(chatTurns(named, null, 'furina', [], 0, 't4').map((r) => r.snapshot.turn)).toEqual(['t4'])
    expect(chatTurns(named, null, 'furina', [], 0, 't_other').map((r) => r.snapshot.turn)).toEqual([])
    // A turn the owner refused as not ours belongs to no later new chat (its own chat still sees it).
    const refused = new Map([['t5', { ...row('t5', { chat: 'new' }), snapshot: { ...snap({ kind: 'failed', code: 'not_yours', tools: null }), turn: 't5' } }]])
    expect(chatTurns(refused, null, 'furina', []).map((r) => r.snapshot.turn)).toEqual([])
    expect(chatTurns(refused, 'c_1', 'furina', []).length).toBe(0)
    expect(chatTurns(new Map([['t6', { ...row('t6', { chat: 'c_1' }), snapshot: { ...snap({ kind: 'failed', code: 'not_yours', tools: null }), turn: 't6' } }]]), 'c_1', 'furina', []).map((r) => r.snapshot.turn)).toEqual(['t6'])
  })

  it("a finished turn sent before the page's newest message is left to the page", () => {
    const row = (turn: string, sentAt: number, kind: 'done' | 'arriving'): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Old ' + turn, sentAt, retryOf: null, gone: false,
        snapshot: { ...snap(kind === 'done' ? { kind: 'done', usage: {} } : { kind: 'arriving' }), turn } })
    const turns = new Map([['t1', row('t1', 100, 'done')], ['t2', row('t2', 300, 'done')], ['t3', row('t3', 150, 'arriving')]])
    expect(chatTurns(turns, 'c_1', 'furina', [], 200).map((r) => r.snapshot.turn)).toEqual(['t3', 't2'])
  })

  it('a failed or lost turn stays, with its notice and Retry, when the page holds its words and newer messages', () => {
    const row = (turn: string, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 100, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([
      ['t1', row('t1', { kind: 'failed', code: 'turn_failed', tools: null })],
      ['t2', row('t2', { kind: 'lost', tools: [] })],
    ])
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 100], ['Hi', 100]), 200).map((r) => r.snapshot.turn)).toEqual(['t1', 't2'])
    // The page already shows their messages: only the replies are drawn, so nothing shows twice.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 100]), 200).map((r) => r.wordsOnPage)).toEqual([true, false])
  })

  it('a turn sent before the newest page matches the rows kept from earlier pages', () => {
    const row = (turn: string, sentAt: number, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([
      ['t1', row('t1', 100, { kind: 'arriving' })],
      ['t2', row('t2', 110, { kind: 'failed', code: 'turn_failed', tools: null })],
    ])
    // A busy chat moved their rows off the newest page; the retained rows still hold the words.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Newer', 300]), 300, null, texts(['Hi', 100], ['Hi', 110])).map((r) => r.wordsOnPage)).toEqual([true, true])
    // Their rows may still be on the newest page: that matches too, once per copy.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 100]), 300, null, []).map((r) => r.wordsOnPage)).toEqual([true, false])
    // Retained rows are preferred, so a newest-page copy stays free for a newer turn.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Hi', 110]), 300, null, texts(['Hi', 100])).map((r) => r.wordsOnPage)).toEqual([true, true])
  })

  it("a shared chat matches only this computer's own rows (or legacy rows with no author)", () => {
    const messages = [
      { id: 1, role: 'user', text: 'Yes', at: 50, author: { kind: 'guest' as const, id: 'g_ana', name: 'Ana' }, truncated: false },
      { id: 2, role: 'user', text: 'No', at: 50, author: { kind: 'owner' as const }, truncated: false },
      { id: 3, role: 'user', text: 'Yes', at: 60, author: { kind: 'guest' as const, id: 'g_mei', name: 'Mei' }, truncated: false },
      { id: 4, role: 'user', text: 'Legacy', at: 70, author: null, truncated: false },
      { id: 5, role: 'assistant', text: 'Yes', at: 80, author: null, truncated: false },
    ]
    expect(ownUserTexts(messages, 'g_mei')).toEqual([{ id: 3, text: 'Yes', at: 60 }, { id: 4, text: 'Legacy', at: 70 }])
    // Only another guest's retained "Yes" is on the page: it can't stand in for this computer's stuck turn.
    const turn = { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 55, retryOf: null, gone: false,
      snapshot: { ...snap({ kind: 'arriving' }), turn: 't_stuck' } }
    const turns = new Map([['t_stuck', turn]])
    expect(chatTurns(turns, 'c_1', 'furina', [], 200, null, ownUserTexts(messages.slice(0, 1), 'g_mei')).map((r) => r.wordsOnPage)).toEqual([false])
    // This computer's own retained "Yes" at or after the send does match it.
    expect(chatTurns(turns, 'c_1', 'furina', [], 200, null, ownUserTexts(messages, 'g_mei')).map((r) => r.wordsOnPage)).toEqual([true])
  })

  it('an old retained row never hides a turn sent at or after the newest page', () => {
    const row = (turn: string, sentAt: number): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Yes', sentAt, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'arriving' }), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([['t_new', row('t_new', 300)]])
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Newer', 200]), 200, null, texts(['Yes', 50])).map((r) => r.wordsOnPage)).toEqual([false])
    // A newest-page copy older than this turn is not its copy: its words stay drawn.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Yes', 150]), 200, null, texts(['Yes', 50])).map((r) => r.wordsOnPage)).toEqual([false])
    // An old turn with the same words and a new one: the old one takes its own retained copy, the new one stays drawn.
    const both = new Map([['t_old', row('t_old', 100)], ['t_new', row('t_new', 300)]])
    expect(chatTurns(both, 'c_1', 'furina', texts(['Newer', 200]), 200, null, texts(['Yes', 100])).map((r) => r.wordsOnPage)).toEqual([true, false])
    // An older own copy retained, the old turn's own row on the newest page, and a new send after the page:
    // the old turn matches its newer page row, and the new turn never takes that older page row.
    expect(chatTurns(both, 'c_1', 'furina', texts(['Yes', 100]), 200, null, texts(['Yes', 50])).map((r) => r.wordsOnPage)).toEqual([true, false])
  })

  it('matches a turn’s own page row when the owner’s clock runs a few seconds behind', () => {
    const row = (turn: string, sentAt: number, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Hi', sentAt, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const stuck = new Map([['t1', row('t1', 100, { kind: 'failed', code: 'turn_failed', tools: null })]])
    // The page's copy of a stuck turn's message is 3 s behind the send: one copy, shown on the page only.
    expect(chatTurns(stuck, 'c_1', 'furina', texts(['Hi', 97]), 200).map((r) => r.wordsOnPage)).toEqual([true])
    // Rows kept from earlier pages come from the same owner clock.
    expect(chatTurns(stuck, 'c_1', 'furina', texts(['Newer', 300]), 300, null, texts(['Hi', 97])).map((r) => r.wordsOnPage)).toEqual([true])
    // Beyond the grace window a same-text copy is not this turn's row.
    expect(chatTurns(stuck, 'c_1', 'furina', texts(['Hi', 94]), 200).map((r) => r.wordsOnPage)).toEqual([false])
  })

  it('leaves a finished turn sent in the newest page’s second to the page, even when its row is only retained', () => {
    const done: GuestTurnRow = { chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: 100, retryOf: null, gone: false,
      snapshot: { ...snap({ kind: 'done', usage: {} }), turn: 't1' } }
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    // Another message at the same second is the newest on the page; this turn's row was pushed into retained rows.
    expect(chatTurns(new Map([['t1', done]]), 'c_1', 'furina', texts(['Newer', 100]), 100, null, texts(['Hi', 100])).map((r) => r.snapshot.turn)).toEqual([])
    // The page read raced the send and holds no copy yet: the done turn stays drawn until the refresh lands.
    expect(chatTurns(new Map([['t1', done]]), 'c_1', 'furina', texts(['Newer', 100]), 100).map((r) => [r.snapshot.turn, r.wordsOnPage])).toEqual([['t1', false]])
  })

  it('a finished turn left to the page cannot lend its copy to a later send of the same words', () => {
    const row = (turn: string, sentAt: number, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Yes', sentAt, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([
      ['t_old', row('t_old', 100, { kind: 'done', usage: {} })],
      ['t_new', row('t_new', 103, { kind: 'arriving' })],
    ])
    // A retry-style send 3 s after the old done turn is within the grace window of the old page row at 100,
    // but that row is already the old turn's copy: the new turn's words stay drawn in its bubble.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Yes', 100], ['Newer', 300]), 300)
      .filter((r) => r.snapshot.turn === 't_new').map((r) => r.wordsOnPage)).toEqual([false])
  })

  it('an old done turn never takes a much newer turn’s page row for its own copy', () => {
    const row = (turn: string, sentAt: number, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'ok', sentAt, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    // The old done turn's own message sits on an unloaded older page; the newest page holds only the newer 'ok' at 500.
    const arriving = new Map([
      ['t_old', row('t_old', 100, { kind: 'done', usage: {} })],
      ['t_new', row('t_new', 503, { kind: 'arriving' })],
    ])
    expect(chatTurns(arriving, 'c_1', 'furina', texts(['ok', 500]), 500)
      .filter((r) => r.snapshot.turn === 't_new').map((r) => r.wordsOnPage)).toEqual([true])
    const done = new Map([
      ['t_old', row('t_old', 100, { kind: 'done', usage: {} })],
      ['t_new', row('t_new', 501, { kind: 'done', usage: {} })],
    ])
    // The newer finished turn is still left to the page instead of being drawn a second time beside its row.
    expect(chatTurns(done, 'c_1', 'furina', texts(['ok', 500]), 500).map((r) => r.snapshot.turn)).toEqual([])
  })

  it('reserves the newest copy for a later send when the owner clock trails an older finished turn', () => {
    for (const sentAt of [100, 100.2]) {
      const turns = new Map([
        ['first', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt, retryOf: null, gone: false,
          snapshot: { ...snap({ kind: 'done', usage: {} }), turn: 'first' } }],
        ['next', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false,
          snapshot: { ...snap({ kind: 'arriving' }), turn: 'next' } }],
      ])
      const page = [{ text: 'Yes', at: 100, firstSeenAt: 103.2 }]
      for (const retained of [[], [{ text: 'Yes', at: 97, firstSeenAt: 101 }]]) {
        expect(chatTurns(turns, 'c_1', 'furina', page, 100, null, retained)
          .map(r => [r.snapshot.turn, r.wordsOnPage])).toEqual([['next', true]])
      }
    }
  })

  it('keeps the later send’s match when its reserved copy scrolls into retained history', () => {
    for (const sentAt of [100, 100.2]) {
      const turns = new Map([
        ['first', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt, retryOf: null, gone: false,
          snapshot: { ...snap({ kind: 'done', usage: {} }), turn: 'first' } }],
        ['next', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false,
          snapshot: { ...snap({ kind: 'arriving' }), turn: 'next' } }],
      ])
      const copy = { text: 'Yes', at: 100, firstSeenAt: 103.2 }
      // The newest owner timestamp can still trail the arriving send after the scroll.
      for (const newest of [100, 103, 110]) {
        expect(chatTurns(turns, 'c_1', 'furina', [], newest, null, [copy])
          .map(r => [r.snapshot.turn, r.wordsOnPage])).toEqual([['next', true]])
      }
    }
  })

  it('gives the failed send its exclusive copy before a closer but shared one', () => {
    const turns = new Map([
      ['old', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'failed', code: 'turn_failed', tools: null }), turn: 'old' } }],
      ['new', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 104, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'arriving' }), turn: 'new' } }],
    ])
    const page = [97, 100].map(at => ({ text: 'Yes', at, firstSeenAt: 105 }))
    expect(chatTurns(turns, 'c_1', 'furina', page, 100).map(r => r.wordsOnPage)).toEqual([true, true])
  })

  it('keeps the old reply without reclaiming the later send’s row or attributing a different answer to it', () => {
    const turns = new Map([
      ['old', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }, 'Saved'), turn: 'old' } }],
      ['new', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'arriving' }), turn: 'new' } }],
    ])
    const claims = new Map<number, string>()
    const own = { id: 3, role: 'user', text: 'Yes', at: 98, firstSeenAt: 104, author: null, truncated: false }
    const answer = { ...own, role: 'assistant', text: 'Later', id: 4 }
    const older = { ...own, id: 1, at: 97 }
    const saved = { ...answer, id: 2, text: 'Saved' }
    const project = (messages: typeof own[]) => chatTurns(turns, 'c_1', 'furina', messages.filter(r => r.role === 'user'), 100, null, [],
      { claims, messages, earlier: new Set(), readAt: 104 }).map(r => [r.snapshot.turn, r.wordsOnPage])
    expect(project([own])).toEqual([['old', true], ['new', true]])
    expect(claims.get(3)).toBe('new')
    expect(project([own, answer])).toEqual([['old', true], ['new', true]])
    expect(project([older, own, answer])).toEqual([['old', true], ['new', true]])
    expect(project([older, saved, own, answer])).toEqual([['new', true]])
    expect(claims.get(1)).toBe('old')
    expect(claims.get(3)).toBe('new')
  })

  it.each(['Old answer', 'New answer'])('does not revive an off-page finished repeat or spend the new answer: %s', oldText => {
    const turns = new Map([
      ['old', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }, oldText), turn: 'old' } }],
      ['new', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 300, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }, 'New answer'), turn: 'new' } }],
    ])
    const own = { id: 5, role: 'user', text: 'Yes', at: 300, firstSeenAt: 301, author: null, truncated: false }
    const reply = { ...own, id: 6, role: 'assistant', text: 'New answer' }
    const history = { claims: new Map<number, string>(), messages: [own, reply], earlier: new Set<number>(), readAt: 301 }
    expect(chatTurns(turns, 'c_1', 'furina', [own], 300, null, [], history)).toEqual([])
    expect(history.claims.get(5)).toBe('new')
    expect(chatTurns(turns, 'c_1', 'furina', [own], 300, null, [], history)).toEqual([])
  })

  it('does not lend a finished turn’s already visible row when the owner clock is ahead', () => {
    const turns = new Map([
      ['first', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }), turn: 'first' } }],
      ['next', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 104, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'arriving' }), turn: 'next' } }],
    ])
    const seen = [{ text: 'Yes', at: 102, firstSeenAt: 101 }]
    expect(chatTurns(turns, 'c_1', 'furina', seen, 102).map(r => r.wordsOnPage)).toEqual([false])
    expect(chatTurns(turns, 'c_1', 'furina', [], 110, null, seen).map(r => r.wordsOnPage)).toEqual([false])
  })

  it('a dropped old done turn does not consume a later turn’s page row within the grace window', () => {
    const row = (turn: string, sentAt: number, state: GuestTurnRow['snapshot']['state']): GuestTurnRow =>
      ({ chat: 'c_1', bot: 'furina', text: 'Yes', sentAt, retryOf: null, gone: false, snapshot: { ...snap(state), turn } })
    const texts = (...copies: [string, number][]) => copies.map(([text, at]) => ({ text, at }))
    const turns = new Map([
      ['t_old', row('t_old', 100, { kind: 'done', usage: {} })],
      ['t_new', row('t_new', 103, { kind: 'arriving' })],
    ])
    // The page's 'Yes' at 103 is the newest row and t_new's own; the old done turn's row is on an unloaded page.
    expect(chatTurns(turns, 'c_1', 'furina', texts(['Yes', 103]), 103)
      .filter((r) => r.snapshot.turn === 't_new').map((r) => r.wordsOnPage)).toEqual([true])
  })

  it('hides a shortened page reply while keeping the complete local answer', () => {
    const turns = new Map([
      ['t_full', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }, 'A long saved reply'), turn: 't_full' } }],
    ])
    const question = { id: 1, role: 'user', text: 'Yes', at: 100, firstSeenAt: 100, author: null, truncated: false }
    const shortened = { id: 2, role: 'assistant', text: 'A long saved', at: 101, firstSeenAt: 100, author: null, truncated: true }
    const project = (reply: GuestMessageRow, messages: GuestMessageRow[] = [question, reply], earlier: number[] = []) => {
      const history = { claims: new Map<number, string>(), messages, earlier: new Set<number>(earlier), readAt: 101, hidden: new Set<number>() }
      const rows = chatTurns(turns, 'c_1', 'furina', [question], 101, null, [], history)
      return { rows, hidden: history.hidden }
    }
    const cut = project(shortened)
    expect(cut.rows.map(r => [r.snapshot.turn, r.wordsOnPage])).toEqual([['t_full', true]])
    expect([...cut.hidden]).toEqual([2])
    // A full row with the same head is a different message: nothing is hidden.
    expect(project({ ...shortened, truncated: false }).hidden.size).toBe(0)
    // Another guest's question in between makes the shortened row theirs, not ours.
    const other = { ...question, id: 2, text: 'Other', at: 100.5, author: { kind: 'guest' as const, id: 'g_ana', name: 'Ana' } }
    const theirs = { ...shortened, id: 3, author: other.author }
    expect(project(theirs, [question, other, theirs]).hidden.size).toBe(0)
    // A shortened user row after the question is never a reply to hide.
    expect(project(shortened, [question, { ...other, truncated: true, text: 'A long saved' }]).hidden.size).toBe(0)
    // A gap cursor on the shortened row means the real reply may be unloaded.
    expect(project(shortened, [question, shortened], [2]).hidden.size).toBe(0)
    // A cursor on the question itself only loads rows before it; the reply still follows directly.
    expect([...project(shortened, [question, shortened], [1]).hidden]).toEqual([2])
  })

  it('reconciles a spanning question across another guest’s message once its exact fresh reply is seen', () => {
    const turns = new Map([
      ['t_span', { chat: 'c_1', bot: 'furina', text: 'Yes', sentAt: 103.2, retryOf: null, gone: false,
        snapshot: { ...snap({ kind: 'done', usage: {} }, 'Saved reply'), turn: 't_span' } }],
    ])
    const question = { id: 1, role: 'user', text: 'Yes', at: 103, firstSeenAt: 100, returnedAt: 105, author: null, truncated: false }
    const other = { ...question, id: 2, text: 'Other', at: 103.5, author: { kind: 'guest' as const, id: 'g_ana', name: 'Ana' } }
    const reply = { ...question, id: 3, role: 'assistant', text: 'Saved reply', at: 104 }
    const project = (returnedAt: number, gap = false) => {
      const history = { claims: new Map<number, string>(), messages: [question, other, { ...reply, returnedAt }],
        earlier: new Set(gap ? [2] : []), readAt: 105, hidden: new Set<number>() }
      return chatTurns(turns, 'c_1', 'furina', [question], 104, null, [], history)
    }
    expect(project(105)).toEqual([])
    expect(project(105, true)).toEqual([])
    // An identical answer first returned before the send is not evidence.
    expect(project(102).map(r => r.snapshot.turn)).toEqual(['t_span'])
  })
})
