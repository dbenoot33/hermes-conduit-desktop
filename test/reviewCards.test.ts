import { beforeEach, describe, expect, it, vi } from 'vitest'
import { boardFrom, drawnCard, plainMessage, type Card } from '../src/renderer/src/state/boards'
import {
  REVIEW_ACTION,
  REVIEWS_PATH,
  capNote,
  forgetReviewRound,
  forgetReviews,
  keepReviewDraft,
  keptReviewDraft,
  keptReviewRound,
  loadReviewRound,
  parseReview,
  parseReviewRound,
  reviewLabel,
  reviewMarkEntries,
  reviewMessage,
  reviewPage,
  reviewQuickPick,
  reviewRoundPath,
  reviewTap,
  type Review,
  type ReviewMark
} from '../src/renderer/src/state/reviewCards'

const gatewayHttp = vi.fn()
const keptHttp = vi.fn()
const shownHttp = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => gatewayHttp(...args) },
  shownHostHttp:
    (host: string) =>
    (...args: unknown[]) =>
      shownHttp(host, ...args),
  keptGateway: (host: string) => ({ http: (...args: unknown[]) => keptHttp(host, ...args) })
}))

const cardActions = await import('../src/renderer/src/state/cardActions')
const { sendReviewTap } = cardActions
type CardChat = import('../src/renderer/src/state/cardActions').CardChat

const ID = 'rv-0123456789abcdef'
const page = '<!doctype html><html><body><h1>Cards</h1></body></html>'

const card = (review: Record<string, unknown> = {}): Card =>
  ({
    type: 'review',
    title: 'Recipe app home',
    review: {
      id: ID,
      round: 1,
      for: 'W3',
      decisions: [
        {
          id: 'd1',
          title: 'Home layout',
          text: 'Pick a home',
          options: [
            { id: 'A', label: 'Cards', kind: 'page', recommended: true },
            { id: 'B', label: 'List', kind: 'page' },
            { id: 'C', label: 'Photo', kind: 'image', url: 'https://img.test/photo.png' }
          ]
        },
        {
          id: 'd2',
          title: 'Save button colour',
          layout: 'switch',
          options: [
            { id: 'A', label: 'Amber', kind: 'page' },
            { id: 'B', label: 'Green', kind: 'page' }
          ]
        }
      ],
      settled: [{ title: 'Old choice', mark: 'approve', choice: 'Amber', round: 1 }, { title: 'Dropped', mark: 'skip' }],
      ...review
    }
  }) as Card

const reviewOf = (value: unknown): Review => {
  const parsed = parseReview(value as Card)
  expect(parsed).not.toBeNull()
  return parsed!
}

const chat = (over: Partial<CardChat> = {}): CardChat => {
  const value: CardChat = {
    chat: 'https://a\u001Fdefault\u001Fs1',
    host: 'https://a',
    profile: 'default',
    sessionIds: ['s1', 's2', 's3', 's4', 's5'],
    canSend: true,
    taps: true,
    drops: true,
    states: true,
    written: true,
    send: vi.fn(async () => true),
    latest: () => ({ chat: value.chat, canSend: value.canSend }),
    ...over
  }
  return value
}

beforeEach(() => {
  gatewayHttp.mockReset()
  keptHttp.mockReset()
  shownHttp.mockReset()
})

describe('a review card’s review', () => {
  it('reads the host’s decisions, options, settled lines and workstream', () => {
    const review = reviewOf(card())
    expect(review).toMatchObject({ id: ID, round: 1, forRef: 'W3' })
    expect(reviewQuickPick(review)).toBe(false)
    expect(review.decisions.map(decision => decision.id)).toEqual(['d1', 'd2'])
    expect(review.decisions[0]).toMatchObject({ title: 'Home layout', text: 'Pick a home', layout: 'side' })
    expect(review.decisions[0]!.options).toEqual([
      { id: 'A', label: 'Cards', kind: 'page', recommended: true },
      { id: 'B', label: 'List', kind: 'page', recommended: false },
      { id: 'C', label: 'Photo', kind: 'image', recommended: false, url: 'https://img.test/photo.png' }
    ])
    expect(review.decisions[1]!.layout).toBe('switch')
    expect(review.settled).toEqual([
      { title: 'Old choice', approved: true, choice: 'Amber' },
      { title: 'Dropped', approved: false }
    ])
  })

  it('needs a host id and decisions with two displayable options', () => {
    expect(parseReview({ type: 'review', review: {} } as Card)).toBeNull()
    expect(parseReview(card({ id: 'rv-nothex' }) as Card)).toBeNull()
    expect(parseReview(card({ decisions: [{ id: 'd1', title: 'One', options: [{ id: 'A', label: 'A', kind: 'page' }] }] }) as Card)).toBeNull()
    // A picture needs an https link; a decision with fewer than two options left is left out.
    const review = reviewOf(
      card({
        decisions: [
          {
            id: 'd1',
            title: 'Home',
            options: [
              { id: 'A', label: 'Cards', kind: 'page' },
              { id: 'B', label: 'Picture', kind: 'image', url: 'http://img.test/a.png' }
            ]
          },
          { id: 'd2', title: 'Colour', options: [{ id: 'A', label: 'Amber', kind: 'page' }, { id: 'B', label: 'Green', kind: 'page' }, { id: 'A', label: 'Again', kind: 'page' }] }
        ]
      })
    )
    expect(review.decisions.map(decision => decision.id)).toEqual(['d2'])
    expect(review.decisions[0]!.options.map(option => option.id)).toEqual(['A', 'B'])
  })

  it('is drawn alone or with other cards, and kept as Markdown when it can’t be read', () => {
    expect(drawnCard(card())).toBe(true)
    expect(drawnCard({ type: 'review', review: { id: ID, decisions: [] } } as Card)).toBe(false)
    const board = boardFrom('conduit_show', { ok: true, cards: [card()], markdown: '## Pick' }, undefined)
    expect(board).toMatchObject({ cards: [expect.objectContaining({ type: 'review' })] })
    expect(board!.markdown).toBe('## Pick')
    const broken = boardFrom('conduit_show', { ok: true, cards: [card({ decisions: [] })], markdown: '## Pick' }, undefined)
    expect(broken).toMatchObject({ cards: [], markdown: '## Pick' })
  })
})

describe('a review’s marks', () => {
  const review = reviewOf(card())

  it('names the option of an approval or change, leaves a skip’s option out, and drops incomplete marks', () => {
    const marks: Record<string, ReviewMark> = {
      d1: { kind: 'approve', option: 'B', note: '  More photos  ' },
      d2: { kind: 'skip', option: 'A', note: '' }
    }
    expect(reviewMarkEntries(review, marks)).toEqual([
      { decision: 'd1', mark: 'approve', option: 'B', note: 'More photos' },
      { decision: 'd2', mark: 'skip' }
    ])
    expect(reviewMarkEntries(review, { d1: { kind: 'approve', note: 'x' } })).toEqual([])
    expect(reviewMarkEntries(review, { d1: { kind: 'change', option: 'A', note: '' } })).toEqual([{ decision: 'd1', mark: 'change', option: 'A' }])
    expect(reviewMarkEntries(review, { d1: { kind: 'skip', note: '' }, d2: { kind: 'approve', option: 'B', note: '' } })).toEqual([
      { decision: 'd1', mark: 'skip' },
      { decision: 'd2', mark: 'approve', option: 'B' }
    ])
  })

  it('carries the round, its marks, its note and the message’s label, cutting notes at 2,000 code points', () => {
    const long = `${'a'.repeat(2000)}😀tail`
    expect(capNote(` ${long} `)).toBe('a'.repeat(2000))
    const tap = reviewTap(review, { d1: { kind: 'change', option: 'B', note: long }, d2: { kind: 'skip', note: '' } }, '  Warmer  ')
    expect(tap).toEqual({
      round: 1,
      marks: [
        { decision: 'd1', mark: 'change', option: 'B', note: 'a'.repeat(2000) },
        { decision: 'd2', mark: 'skip' }
      ],
      label: 'Sent review',
      note: 'Warmer'
    })
    // A quick pick is labelled Picked, and names its note on the mark; the round itself has none.
    const quick = reviewOf(card({ decisions: [{ id: 'd1', title: 'Layout', options: [{ id: 'A', label: 'Bars', kind: 'page' }, { id: 'B', label: 'Line', kind: 'page' }] }] }))
    expect(reviewLabel(quick)).toBe('Picked')
    expect(reviewTap(quick, { d1: { kind: 'approve', option: 'B', note: 'Cleaner' } }, '')).toEqual({
      round: 1,
      marks: [{ decision: 'd1', mark: 'approve', option: 'B', note: 'Cleaner' }],
      label: 'Picked'
    })
  })

  it('names the quick pick’s option in the message, and the card in a review’s, while both stay plain', () => {
    const quick = reviewOf(card({ decisions: [{ id: 'd1', title: 'Layout', options: [{ id: 'A', label: 'Bars', kind: 'page' }, { id: 'B', label: 'Line', kind: 'page' }] }] }))
    expect(reviewMessage(quick, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Picked', 'Chart')).toBe('Picked B · Line')
    expect(reviewMessage(quick, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Picked', 'Chart')).toBe(plainMessage('Picked B · Line') ? 'Picked B · Line' : 'Picked')
    // A reference in the label or title would stop the message being plain: the label alone goes.
    expect(reviewMessage(quick, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Picked @ana', 'Chart')).toBe('Picked @ana')
    expect(reviewMessage(review, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Sent review', 'Recipe app home')).toBe('Sent review · Recipe app home')
    expect(reviewMessage(review, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Sent review', '@recipe')).toBe('Sent review')
    expect(reviewMessage(review, { d1: { kind: 'approve', option: 'B', note: '' } }, 'Sent review', undefined)).toBe('Sent review')
  })
})

describe('a round the host keeps (GET /boards/reviews)', () => {
  const round = {
    id: ID,
    round: 1,
    rounds: 2,
    title: 'Recipe app home',
    decisions: [
      { id: 'd1', title: 'Home layout', options: [{ id: 'A', label: 'Cards', kind: 'page' }, { id: 'B', label: 'List', kind: 'page' }] }
    ],
    pages: { 'd1/A': page, 'd1/B': page.replace('Cards', 'List'), 'd1/C': 42 },
    marks: { decisions: [{ decision: 'd1', mark: 'change', option: 'B', note: ' More photos ' }], note: ' Warmer ', at: 1, tap: 'x' }
  }

  it('reads the decisions, pages and marks, cutting oversized pages', () => {
    const read = parseReviewRound(round)!
    expect(read).toMatchObject({ round: 1, rounds: 2, wasSent: true, note: 'Warmer' })
    expect(read.decisions).toHaveLength(1)
    expect(read.pages).toEqual({ 'd1/A': page, 'd1/B': page.replace('Cards', 'List') })
    expect(read.marks).toEqual({ d1: { kind: 'change', option: 'B', note: 'More photos' } })
    expect(reviewPage(read, 'd1', 'A')).toBe(page)
    expect(parseReviewRound({ ...round, pages: { 'd1/A': 'x'.repeat(4 * 1024 * 1024 + 1) }, marks: undefined })).toMatchObject({ pages: {}, marks: {}, wasSent: false })
    expect(parseReviewRound({ ...round, pages: undefined, marks: {} })).toMatchObject({ pages: {}, wasSent: false })
    expect(parseReviewRound(null)).toBeNull()
    expect(parseReviewRound({ round: 1 })).toBeNull()
    expect(parseReviewRound({ round: 0, rounds: 1 })).toBeNull()
  })

  it('asks for a round on the chat’s profile, the default one included as on every board route', () => {
    expect(reviewRoundPath(ID, 2)).toBe(`${REVIEWS_PATH}?id=${ID}&round=2`)
    expect(reviewRoundPath(ID, 2, 'work')).toBe(`${REVIEWS_PATH}?id=${ID}&round=2&profile=work`)
    expect(reviewRoundPath(ID, 2, 'default')).toBe(`${REVIEWS_PATH}?id=${ID}&round=2&profile=default`)
  })

  it('reads a round from the chat’s dashboard, keeps it, and asks again only when fresh is asked for', async () => {
    const id = 'rv-1111111111111111'
    const ref = { id, round: 1, host: 'https://a', profile: 'work' }
    shownHttp.mockResolvedValueOnce({ review: { ...round, id } })
    await expect(loadReviewRound(ref, { now: 1000 })).resolves.toMatchObject({ round: 1, pages: { 'd1/A': page } })
    expect(shownHttp).toHaveBeenCalledWith('https://a', 'GET', `${REVIEWS_PATH}?id=${id}&round=1&profile=work`)
    expect(keptReviewRound(ref)).toMatchObject({ round: 1 })
    // Kept: no second read, unless fresh is asked for.
    await loadReviewRound(ref, { now: 2000 })
    expect(shownHttp).toHaveBeenCalledTimes(1)
    await loadReviewRound(ref, { fresh: true, freshFor: 30_000, now: 2000 })
    expect(shownHttp).toHaveBeenCalledTimes(1)
    shownHttp.mockResolvedValueOnce({ review: { ...round, id, round: 2 } })
    await loadReviewRound({ ...ref, round: 2 }, { fresh: true, freshFor: 30_000, now: 2000 })
    expect(shownHttp).toHaveBeenCalledTimes(2)
    // Fresh past the row's hold reads again; a failed read throws and leaves the kept round standing.
    shownHttp.mockRejectedValueOnce(new Error('offline'))
    await expect(loadReviewRound(ref, { fresh: true, freshFor: 30_000, now: 40_000 })).rejects.toThrow('offline')
    expect(keptReviewRound(ref)).toMatchObject({ round: 1 })
    // Forgetting it makes the next read ask again; another host or profile is another round.
    forgetReviewRound(ref)
    expect(keptReviewRound(ref)).toBeNull()
    shownHttp.mockResolvedValueOnce({ review: { ...round, id } })
    await loadReviewRound(ref)
    expect(shownHttp).toHaveBeenCalledTimes(4)
    shownHttp.mockResolvedValueOnce({ review: { ...round, id } })
    await loadReviewRound({ ...ref, host: 'https://b' })
    expect(shownHttp).toHaveBeenCalledWith('https://b', 'GET', `${REVIEWS_PATH}?id=${id}&round=1&profile=work`)
    // No host: the shown dashboard answers.
    gatewayHttp.mockResolvedValueOnce({ review: { ...round, id: 'rv-2222222222222222' } })
    await loadReviewRound({ id: 'rv-2222222222222222', round: 1 })
    expect(gatewayHttp).toHaveBeenCalledWith('GET', `${REVIEWS_PATH}?id=rv-2222222222222222&round=1`)
    // An answer that isn't a round fails rather than being drawn.
    gatewayHttp.mockResolvedValueOnce({ review: { nope: true } })
    await expect(loadReviewRound({ id: 'rv-3333333333333333', round: 1 })).rejects.toThrow('not a review round')
  })
})

describe('a dashboard signed out', () => {
  it('takes its unsent marks and kept rounds with it', async () => {
    const draft = { picked: 'B', note: '', marks: {}, choices: {} }
    const refs = ['https://a', 'https://b'].map(host => ({ id: 'rv-4444444444444444', round: 1, host }))
    for (const ref of refs) {
      keepReviewDraft(`${ref.host}\u001Fdefault\u001Fs1\u0000card`, draft)
      shownHttp.mockResolvedValueOnce({ review: { round: 1, rounds: 1, decisions: [], pages: {} } })
      await loadReviewRound(ref)
    }
    forgetReviews(['https://b'])
    expect(refs.map(ref => keptReviewDraft(`${ref.host}\u001Fdefault\u001Fs1\u0000card`))).toEqual([undefined, draft])
    expect(refs.map(ref => keptReviewRound(ref) !== null)).toEqual([false, true])
  })
})

describe('a review’s marks as a tap', () => {
  it('posts action review with the round’s marks, then sends the user’s message', async () => {
    shownHttp.mockResolvedValueOnce({ ok: true, id: 'tap1' })
    const context = chat({ profile: 'work' })
    const review = reviewOf(card())
    const tap = reviewTap(review, { d1: { kind: 'change', option: 'B', note: 'More photos' }, d2: { kind: 'skip', note: '' } }, 'Warmer')
    const message = reviewMessage(review, { d1: { kind: 'change', option: 'B', note: 'More photos' }, d2: { kind: 'skip', note: '' } }, 'Sent review', 'Recipe app home')
    await sendReviewTap(context, card(), tap, message)
    expect(shownHttp).toHaveBeenCalledTimes(1)
    const [host, method, path, body] = shownHttp.mock.calls[0]!
    expect(host).toBe('https://a')
    expect(method).toBe('POST')
    expect(path).toBe(`${cardActions.TAPS_PATH}?profile=work`)
    expect(body).toEqual({
      card: card(),
      action: REVIEW_ACTION,
      review: {
        round: 1,
        marks: [
          { decision: 'd1', mark: 'change', option: 'B', note: 'More photos' },
          { decision: 'd2', mark: 'skip' }
        ],
        label: 'Sent review',
        note: 'Warmer'
      },
      sessions: ['s1', 's2', 's3', 's4']
    })
    expect(context.send).toHaveBeenCalledWith('Sent review · Recipe app home')
  })

  it('forgets a tap whose message can’t go any more, and reports a tap the host refused', async () => {
    shownHttp.mockResolvedValueOnce({ ok: true, id: 'tap2' }).mockResolvedValueOnce({ ok: true })
    const context = chat()
    context.latest = () => ({ chat: context.chat, canSend: false })
    const review = reviewOf(card())
    await expect(sendReviewTap(context, card(), reviewTap(review, { d1: { kind: 'skip', note: '' } }, ''), 'Sent review')).rejects.toThrow()
    expect(shownHttp.mock.calls[1]!.slice(0, 3)).toEqual(['https://a', 'DELETE', `${cardActions.TAPS_PATH}?profile=default&id=tap2`])
    expect(context.send).not.toHaveBeenCalled()
    // A review the host refused (gone, or a newer round in the chat): no message goes.
    shownHttp.mockReset()
    shownHttp.mockRejectedValueOnce(new Error('that review is gone from the host'))
    const refused = chat()
    const error = await sendReviewTap(refused, card(), reviewTap(review, { d1: { kind: 'skip', note: '' } }, ''), 'Sent review').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(cardActions.TapNotSent)
    expect((error as InstanceType<typeof cardActions.TapNotSent>).reached).toBe(false)
    expect(refused.send).not.toHaveBeenCalled()
  })
})
