import { describe, expect, it } from 'vitest'
import { restChoices, restTitle, actionMessage, backText, doItBots, doItMessage, doItOpensOwnChat, canDoItInOwnChat, hasChat, learnedDoItTarget, canAct, inProgressText, isInProgress, withTapHere, canBeDone, canPutAwayForGood, clearedTitle, freshAfterRead, heading, markSeenDue, SEEN_RETRY_MS, layout, lookedText, lostAccessLine, parseFeed, tint } from '../src/renderer/src/state/pulse'

describe('Pulse Not now', () => {
  it('keeps existing choices until both capabilities are reported', () => {
    const legacy = ['later_today', 'tomorrow', 'next_week']
    for (const caps of [null, [], ['pulse_rest'], ['pulse_half_hour']]) {
      expect(restChoices(caps)).toEqual(legacy)
    }
    expect(restChoices(['pulse_rest', 'pulse_half_hour'])).toEqual(['half_hour', ...legacy])
    expect(restTitle('half_hour')).toBe('+30 minutes')
    expect(restChoices(null)).toEqual(legacy)
  })
})

const raw = {
  cards: [
    { id: 3, kind: 'noticed', topic: 'fact', level: 'screen', news: 'Rain tomorrow', item_id: null, looked: ['calendar', 'web', 'nope'], created_at: 1795013846 },
    { id: 2, kind: 'noticed', topic: 'deadline', item_id: 2, news: 'Passport', seen_at: 1795013000 },
    { id: 1, kind: 'followup', item_id: 1, chat_id: 'c1', chat_title: 'Chat', title: 'Send Dana the numbers', news: '', done_at: 1795013900, done_by: 'user' },
    { id: 4, kind: 'report', news: '**Three things**', dismissed_at: 1795013000, rest_until: 1795099400 },
    { kind: 'report' },
    'junk'
  ],
  unseen: 1,
  home_chat_id: 'pulse-chat',
  profile: 'work',
  quiet_now: 'until',
  quiet_ends_at: 1795099400
}

describe('the Pulse feed', () => {
  it('reads cards leniently, with the screen’s state', () => {
    const feed = parseFeed(raw)
    expect(feed.cards.map(c => c.id)).toEqual([3, 2, 1, 4])
    expect(feed).toMatchObject({ unseen: 1, homeChatId: 'pulse-chat', profile: 'work', quietNow: 'until', quietEndsAt: 1795099400000 })
    expect(feed.cards[0]).toMatchObject({ itemId: undefined, createdAt: 1795013846000 })
    expect(parseFeed({ quiet_now: 'never' }).quietNow).toBeNull()
    // Its turns failing in a row (plugin 0.225.0); "" while they get through or from an older plugin.
    expect(parseFeed({ trouble: " Pulse's last 3 turns didn't get through. " }).trouble).toBe("Pulse's last 3 turns didn't get through.")
    expect([parseFeed(raw).trouble, parseFeed({ trouble: 7 }).trouble]).toEqual(['', ''])
  })

  it('says what Pulse lost sight of (plugin 0.293.0)', () => {
    const lost = parseFeed({
      lost_access: [
        { source: 'phone', device: " Ul'dah ", since: 1791954300, what: ['calendar'] },
        { source: 'location', device: '', since: 1791954300 },
        { source: 'inbox', since: 1791954300 },
        { source: 'phone' }
      ]
    }).lostAccess
    expect(lost).toEqual([
      { source: 'phone', device: "Ul'dah", since: 1791954300000 },
      { source: 'location', device: '', since: 1791954300000 }
    ])
    expect(lostAccessLine(lost[0]!)).toContain("Ul'dah")
    expect(lostAccessLine(lost[1]!)).toContain('your phone')
    expect(parseFeed(raw).lostAccess).toEqual([])
  })

  it('gives each card the actions the phone does', () => {
    const [found, deadline, followup, report] = parseFeed(raw).cards as [any, any, any, any]
    expect([canAct(found), canBeDone(found)]).toEqual([true, true])
    expect([canAct(deadline), canBeDone(deadline)]).toEqual([true, true])
    // Done already: under Done and cleared, no Do it.
    expect(canAct(followup)).toBe(false)
    expect([canAct(report), canBeDone(report), canPutAwayForGood(report)]).toEqual([false, false, true])
    // A calendar entry's card with no named step is a reminder (plugin 0.226.0): no Do it, its Join kept.
    const [meeting] = parseFeed({ cards: [{ id: 9, kind: 'noticed', topic: 'date', news: 'Meeting tomorrow', created_at: 1,
      look: { shape: 'plain', reminder: true, actions: [{ does: 'open', label: 'Join', url: 'https://zoom.us/j/1' }] } }] }).cards as [any]
    expect([canAct(meeting), canBeDone(meeting), meeting.look.actions[0].label]).toEqual([false, true, 'Join'])
    expect(heading(found)).toBe('Worth knowing')
    expect(heading(followup)).toBe('Follow-ups')
    // A calendar entry's prep: its heading, tinted like its lines.
    const [prep] = parseFeed({ cards: [{ id: 10, kind: 'noticed', topic: 'prep', news: 'Get ready', created_at: 1 }] }).cards as [any]
    expect([heading(prep), tint(prep)]).toEqual(['Getting ready', 'var(--pulse-cyan)'])
  })

  it('splits New, Earlier and Done and cleared', () => {
    const feed = parseFeed(raw)
    const sections = layout(feed.cards, new Set([3]))
    expect(sections.fresh.map(c => c.id)).toEqual([3])
    expect(sections.earlier.map(c => c.id)).toEqual([2])
    expect(sections.cleared.map(c => c.id)).toEqual([1, 4])
  })

  it('keeps only the newest morning brief up, as the phone does', () => {
    const feed = parseFeed({
      cards: [
        { id: 12, kind: 'noticed', topic: 'date', news: 'From Tuesday’s brief, still open', created_at: 1795000100 },
        { id: 11, kind: 'brief', news: 'Tuesday', created_at: 1795000000 },
        { id: 20, kind: 'brief', news: 'Wednesday', created_at: 1795086400 },
        { id: 5, kind: 'brief', news: 'Monday', created_at: 1794913600, seen_at: 1794913700 }
      ]
    })
    const sections = layout(feed.cards, new Set([11, 20]))
    expect(sections.fresh.map(c => c.id)).toEqual([20])
    // An older brief's open card stays a card of its own.
    expect(sections.earlier.map(c => c.id)).toEqual([12])
    expect(sections.cleared.map(c => c.id)).toEqual([11, 5])
    // One just acted on stays where it was.
    expect(layout(feed.cards, new Set(), new Set([11])).earlier.map(c => c.id)).toEqual([12, 11, 20])
  })

  it('words Do it by what the card is about', () => {
    const [found, deadline, followup] = parseFeed(raw).cards as [any, any, any]
    expect(actionMessage(followup)).toBe('Pulse reminded me: Send Dana the numbers\n\nGo ahead with it now.')
    expect(actionMessage(deadline)).toBe('Pulse brought this up: Passport\n\nHelp me take care of it before then.')
    expect(actionMessage({ ...found, kanbanTask: 't_9' })).toMatch(/Kanban task t_9/)
  })

  it('says when a put-off card comes back and what Pulse looked at', () => {
    const now = new Date(2026, 10, 18, 12).getTime()
    expect(backText(new Date(2026, 10, 18, 18).getTime(), now)).toBe('Back later today')
    expect(backText(new Date(2026, 10, 19, 9).getTime(), now)).toBe('Back tomorrow')
    expect(backText(new Date(2026, 11, 1).getTime(), now)).toBe('Back next week')
    const report = parseFeed(raw).cards[3]!
    expect(clearedTitle({ ...report, restUntil: new Date(2026, 10, 19, 9).getTime() }, now)).toBe('Not now · Back tomorrow')
    expect(lookedText(parseFeed(raw).cards[0]!, 'en')).toBe('Before writing this, Pulse looked at your calendar and the web.')
  })
})

describe('Do it past a poor chat (issue 3827)', () => {
  it('opens a new chat for a messaging or quiet chat, saying where the card came from', () => {
    const fromChat = raw.cards[2] as Record<string, unknown>
    const fromNoChat = raw.cards[1] as Record<string, unknown>
    const [, , followup] = parseFeed(raw).cards
    expect(doItOpensOwnChat(followup)).toBe(true)
    expect(doItMessage(followup)).toBe(actionMessage(followup))
    const [gateway] = parseFeed({ cards: [{ ...fromChat, do_it_elsewhere: 'gateway' }] }).cards
    expect(gateway.doItElsewhere).toBe('gateway')
    expect(doItOpensOwnChat(gateway)).toBe(false)
    expect(doItMessage(gateway)).toBe(`${actionMessage(gateway)}\n\nThis came up in my chat “Chat” (session c1). Look there if you need more of what was said.`)
    expect(doItMessage({ ...gateway, chatTitle: '' }, 'Book it')).toBe('Book it\n\nThis came up in another chat of mine (session c1). Look there if you need more of what was said.')
    // From no chat, a note about another chat makes no sense; "" from an older plugin is no reason.
    const [found] = parseFeed({ cards: [{ ...fromNoChat, do_it_elsewhere: 'idle' }] }).cards
    expect(doItMessage(found)).toBe(actionMessage(found))
    expect(parseFeed({ cards: [{ ...fromChat, do_it_elsewhere: '' }] }).cards[0].doItElsewhere).toBeUndefined()
  })

  it('never opens a scheduled job’s run, which takes no messages (issue 5522)', () => {
    const [job] = parseFeed({ cards: [{ ...(raw.cards[2] as Record<string, unknown>), do_it_elsewhere: 'cron' }] }).cards
    expect(hasChat(job)).toBe(true) // the card still links to the run
    expect(canDoItInOwnChat(job)).toBe(false)
    expect(doItOpensOwnChat(job)).toBe(false)
    expect(doItOpensOwnChat(job, { kind: 'own' })).toBe(false)
    expect(learnedDoItTarget({ ...job, doItLike: { route: 'own', profile: '' } }, [])).toBeUndefined()
    expect(doItMessage(job)).toMatch(/This came up in my chat “Chat” \(session c1\)/)
  })

  it('goes where the card’s menu picks, its own chat included', () => {
    const [, , followup] = parseFeed(raw).cards
    const [gateway] = parseFeed({ cards: [{ ...(raw.cards[2] as Record<string, unknown>), do_it_elsewhere: 'gateway' }] }).cards
    expect(doItOpensOwnChat(gateway, { kind: 'own' })).toBe(true)
    expect(doItMessage(gateway, undefined, { kind: 'own' })).toBe(actionMessage(gateway))
    expect(doItOpensOwnChat(followup, { kind: 'new' })).toBe(false)
    const bot = { kind: 'bot', name: 'atlas', chatId: 'tip', title: 'Atlas' } as const
    expect(doItMessage(followup, undefined, bot)).toMatch(/This came up in my chat “Chat”/)
    expect(doItMessage({ ...followup, profile: 'work' }, undefined, bot)).toMatch(/\(session work\/c1\)/)
    // Only bots the Bots list shows with a Bot Chat, which acted can name.
    const bots = [
      { name: 'atlas', title: 'Atlas', botChatId: 'tip' },
      { name: 'kai', title: 'Kai', botChatId: 'k', hidden: true },
      { name: 'new', title: 'New' }
    ]
    expect(doItBots(bots).map(b => b.name)).toEqual(['atlas'])
    expect(doItBots(null)).toEqual([])
  })
})

describe('a card tapped Do it (notifier issue 1234)', () => {
  const card = (extra: Record<string, unknown> = {}) =>
    parseFeed({ cards: [{ id: 7, kind: 'followup', item_id: 1, news: 'x', acted_at: 1795013000, ...extra }] }).cards[0]

  it('stays up, in progress, until it is done or put away; Do it again on a card back starts over', () => {
    expect(card().actedAt).toBe(1795013000_000)
    expect(isInProgress(card())).toBe(true)
    expect(inProgressText(card(), 1795013000_000 + 5 * 60_000, 'en')).toBe('In progress · Do it 5 minutes ago')
    expect(isInProgress(card({ done_at: 1795013100 }))).toBe(false)
    expect(isInProgress(card({ dismissed_at: 1795013100 }))).toBe(false)
    expect(isInProgress(card({ back: 'not_done', created_at: 1795013100 }))).toBe(false)
    expect(isInProgress(card({ back: 'not_done', created_at: 1795012900 }))).toBe(true)
    expect(isInProgress(card({ acted_at: null }))).toBe(false)
    expect(inProgressText(card({ acted_at: null }))).toBeNull()
  })

  it('shows a Do it tapped here at once, the later tap winning, but not on a card back as new since', () => {
    const fresh = card({ acted_at: null, created_at: 1795012000 })
    expect(withTapHere(fresh, undefined)).toBe(fresh)
    expect(withTapHere(fresh, 1795013000_000).actedAt).toBe(1795013000_000)
    // Back from a rest after the tap: the feed's created_at is later, so the old tap doesn't mark it.
    expect(withTapHere(card({ acted_at: null, created_at: 1795014000 }), 1795013000_000).actedAt).toBeUndefined()
    // Tapped again here after the feed's tap: the newer one shows; an older local tap doesn't replace the feed's.
    expect(withTapHere(card({ created_at: 1795012000 }), 1795013500_000).actedAt).toBe(1795013500_000)
    expect(withTapHere(card({ created_at: 1795012000 }), 1795012500_000).actedAt).toBe(1795013000_000)
  })
})

describe('New after a later feed read (phone issue 4566)', () => {
  const cards = (rows: Record<string, unknown>[]) => parseFeed({ cards: rows.map(row => ({ kind: 'noticed', news: 'x', item_id: null, ...row })) }).cards

  it('lists a card back from a rest during the visit, and keeps the same set when nothing joins', () => {
    const first = freshAfterRead(null, cards([{ id: 1 }, { id: 2, seen_at: 1795013000 }]))
    expect([...first]).toEqual([1])
    // The page marked them seen; the same read again changes nothing.
    expect(freshAfterRead(first, cards([{ id: 1, seen_at: 1795013100 }, { id: 2, seen_at: 1795013000 }]))).toBe(first)
    // Card 2 comes back from +30 minutes as unseen: it joins New, card 1 stays.
    const later = freshAfterRead(first, cards([{ id: 1, seen_at: 1795013100 }, { id: 2 }]))
    expect([...later].sort()).toEqual([1, 2])
    // A cleared card never joins.
    expect(freshAfterRead(first, cards([{ id: 3, dismissed_at: 1795013200 }]))).toBe(first)
  })
})

describe('marking seen after a failed mark (desktop#1841 review)', () => {
  it('marks when a card joins, retries a failed mark only once its time comes', () => {
    expect(markSeenDue(true, null, 0)).toBe(true)
    expect(markSeenDue(false, null, 0)).toBe(false)
    // The reload a failed mark brings lands before the retry time: no loop.
    expect(markSeenDue(false, 1_000 + SEEN_RETRY_MS, 1_500)).toBe(false)
    expect(markSeenDue(false, 1_000 + SEEN_RETRY_MS, 1_000 + SEEN_RETRY_MS)).toBe(true)
  })
})
