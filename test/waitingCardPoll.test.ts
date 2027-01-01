// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, useMemo } from 'react'
import { renderHook, settle } from './hookHarness'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: (...args: unknown[]) => http(...args) } }))

import { WAITING_CHANGED } from '../src/renderer/src/state/lockAnswer'
import { WAITING_CARD_POLL_MS, WAITING_HIDDEN_POLL_MS, WAITING_MISSING_POLL_MS, WAITING_POLL_MS, noteRowSettled, rowCards, waitingFromResponse, waitingPollDelay } from '../src/renderer/src/state/needsYou'
import { useWaiting } from '../src/renderer/src/state/useNeedsYou'

const decision = { kind: 'clarify', request_id: 'conduit-push-p', question: 'Ship it?', questions: [{ qid: 'q0', question: 'Ship it?', choices: ['Yes', 'No'] }] }
const withCard = { card_answers: true, waiting: [{ id: 'w1', kind: 'question', session_ids: ['live-1'], title: 'Release', summary: 'Ship it?', questions: 1, at: 10, decision }] }
const without = { card_answers: true, waiting: [{ ...withCard.waiting[0], decision: undefined }] }

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  http.mockReset()
  ;(window as unknown as { conduit: unknown }).conduit = { onEvent: () => () => {}, onChatGone: () => () => {} }
})
afterEach(() => vi.useRealTimers())

describe("the waiting list's pace while a relayed question's card shows (issue 1011)", () => {
  it('is short with a card, longer after failed reads, and the usual poll with none', () => {
    const rows = waitingFromResponse(withCard, 'furina')
    expect(waitingPollDelay(rows, 0)).toBe(WAITING_CARD_POLL_MS)
    expect(waitingPollDelay(rows, 1)).toBe(2 * WAITING_CARD_POLL_MS)
    expect(waitingPollDelay(rows, 20)).toBe(WAITING_POLL_MS)
    expect(waitingPollDelay(waitingFromResponse(without, 'furina'), 0)).toBe(WAITING_POLL_MS)
    expect(waitingPollDelay([], 0)).toBe(WAITING_POLL_MS)
  })

  it('falls back to the usual poll when the only card was settled here and the host still lists the row', () => {
    const settled = waitingFromResponse({ card_answers: true, waiting: [{ ...withCard.waiting[0], decision: { ...decision, request_id: 'conduit-push-listed' } }] }, 'furina')
    expect(waitingPollDelay(settled, 0)).toBe(WAITING_CARD_POLL_MS)
    noteRowSettled('conduit-push-listed')
    expect(waitingPollDelay(settled, 0)).toBe(WAITING_POLL_MS)
    expect(waitingPollDelay(settled, 3)).toBe(WAITING_POLL_MS)
    // A second, unsettled card keeps the short pace.
    const both = [...settled, ...waitingFromResponse(withCard, 'furina')]
    expect(waitingPollDelay(both, 0)).toBe(WAITING_CARD_POLL_MS)
  })

  it('reads again every few seconds while the card shows, and drops back once the phone answered and the row left', async () => {
    http.mockResolvedValue(withCard)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    expect(http).toHaveBeenCalledTimes(1)
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(2)
    expect(hook.result().rows.map(r => r.decision?.requestId)).toEqual(['conduit-push-p'])
    // Answered on the phone: the plugin's list no longer has the row, and the card goes with the next read.
    http.mockResolvedValue({ card_answers: true, waiting: [] })
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(3)
    expect(hook.result().rows).toEqual([])
    await advance(WAITING_CARD_POLL_MS * 3)
    expect(http).toHaveBeenCalledTimes(3)
    await advance(WAITING_POLL_MS)
    expect(http).toHaveBeenCalledTimes(4)
    hook.unmount()
  })

  it('stays at the usual poll when no row carries a card, backs off when reads fail, and stops with the window', async () => {
    http.mockResolvedValue(without)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    await advance(WAITING_POLL_MS - 1)
    expect(http).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(http).toHaveBeenCalledTimes(2)
    hook.unmount()
    await advance(WAITING_POLL_MS * 2)
    expect(http).toHaveBeenCalledTimes(2)

    http.mockReset()
    http.mockResolvedValueOnce(withCard).mockRejectedValue(new Error('503'))
    const failing = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    await advance(WAITING_CARD_POLL_MS) // 2nd read fails
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(2)
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(3)
    failing.unmount()
  })
})

describe('every trigger shares one paced reader (issue 1011)', () => {
  const setHidden = (hidden: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  afterEach(() => setHidden(false))
  const named = (url: string) => (/profile=([^&]*)/.exec(url)?.[1] ?? '')

  it('does not draw a card back when an older read lands after a newer one', async () => {
    let finishOlder!: (body: unknown) => void
    http.mockImplementationOnce(() => new Promise(resolve => (finishOlder = resolve)))
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    // The card was answered meanwhile: the read a trigger started returns no row, and lands first.
    http.mockResolvedValue({ card_answers: true, waiting: [] })
    await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await settle()
    expect(http).toHaveBeenCalledTimes(2)
    finishOlder(withCard)
    await settle()
    expect(hook.result().rows).toEqual([])
    hook.unmount()
  })

  it('reads once when the window is shown again, and none while it is hidden with nothing waiting', async () => {
    http.mockResolvedValue({ card_answers: true, waiting: [] })
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    setHidden(true)
    await advance(60_000)
    expect(http).toHaveBeenCalledTimes(1)
    setHidden(false)
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await settle()
    expect(http).toHaveBeenCalledTimes(2)
    hook.unmount()
  })

  it('lets go of a row answered elsewhere while the window is hidden, reading only the profile with rows, once a minute (issue 2568)', async () => {
    http.mockImplementation(async (_method: string, url: string) => (named(url) === 'furina' ? withCard : { card_answers: true, waiting: [] }))
    const hook = renderHook(() => useWaiting(true, ['furina', 'quiet']), undefined)
    await settle()
    const reads = (name: string) => http.mock.calls.filter(call => named(call[1] as string) === name).length
    setHidden(true)
    await advance(WAITING_CARD_POLL_MS)
    const first = reads('furina')
    // Turns ending in the background ask for no more than the slow pace.
    for (let i = 0; i < 5; i++) await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await advance(WAITING_HIDDEN_POLL_MS * 10)
    expect(reads('furina')).toBe(first + 10)
    expect(reads('quiet')).toBe(1)
    expect(hook.result().rows).toHaveLength(1)
    // A read that fails says nothing: the row stays.
    http.mockRejectedValue(new Error('503'))
    await advance(WAITING_HIDDEN_POLL_MS)
    expect(hook.result().rows).toHaveLength(1)
    http.mockResolvedValue({ card_answers: true, waiting: [] })
    await advance(WAITING_HIDDEN_POLL_MS)
    expect(hook.result().rows).toEqual([])
    // Nothing is counted any more, so nothing is read.
    const calls = http.mock.calls.length
    await advance(WAITING_HIDDEN_POLL_MS * 10)
    expect(http).toHaveBeenCalledTimes(calls)
    hook.unmount()
  })

  it('sleeps a whole hidden minute with nothing counted, instead of waking every 20 s to read nothing (desktop#2586)', async () => {
    http.mockResolvedValue({ card_answers: true, waiting: [] })
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    setHidden(true)
    const spy = vi.spyOn(globalThis, 'setTimeout')
    try {
      await advance(WAITING_POLL_MS)
      const delays = spy.mock.calls.map(call => call[1])
      expect(delays).toContain(WAITING_HIDDEN_POLL_MS)
      expect(delays).not.toContain(WAITING_POLL_MS)
    } finally {
      spy.mockRestore()
    }
    expect(http).toHaveBeenCalledTimes(1)
    hook.unmount()
  })

  it('goes back to the short pace after a good read', async () => {
    http.mockResolvedValueOnce(withCard).mockRejectedValueOnce(new Error('503')).mockRejectedValueOnce(new Error('503')).mockResolvedValue(withCard)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    await advance(WAITING_CARD_POLL_MS) // fails
    await advance(2 * WAITING_CARD_POLL_MS) // fails
    await advance(4 * WAITING_CARD_POLL_MS) // good
    expect(http).toHaveBeenCalledTimes(4)
    await advance(WAITING_CARD_POLL_MS)
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(6)
    hook.unmount()
  })

  it('times the poll from a card that arrived through refresh', async () => {
    http.mockResolvedValue(without)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    http.mockResolvedValue(withCard)
    await act(async () => void (await hook.result().refresh()))
    expect(http).toHaveBeenCalledTimes(2)
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(3)
    hook.unmount()
  })

  it('reads only the profile with a card at the short pace, and one failing profile does not slow it', async () => {
    http.mockImplementation(async (_method: string, url: string) => {
      if (named(url) === 'broken') throw new Error('500')
      return named(url) === 'furina' ? withCard : without
    })
    const hook = renderHook(() => useWaiting(true, ['broken', 'furina', 'quiet']), undefined)
    await settle()
    await advance(60_000)
    const reads = (name: string) => http.mock.calls.filter(call => named(call[1] as string) === name).length
    expect(reads('furina')).toBe(16)
    expect(reads('quiet')).toBe(4)
    expect(reads('broken')).toBeLessThan(6)
    expect(hook.result().rows).toHaveLength(2)
    hook.unmount()
  })

  it('keeps a newly added profile when an older read of the shorter list lands last', async () => {
    let finishOlder!: (body: unknown) => void
    http.mockImplementationOnce(() => new Promise(resolve => (finishOlder = resolve)))
    http.mockImplementation(async (_method: string, url: string) => (named(url) === 'newbie' ? withCard : without))
    const hook = renderHook(({ names }: { names: string[] }) => useWaiting(true, names), { names: ['furina'] })
    await settle()
    hook.rerender({ names: ['furina', 'newbie'] })
    await settle()
    expect(hook.result().rows.map(r => r.profile)).toContain('newbie')
    finishOlder(without)
    await settle()
    expect(hook.result().rows.map(r => r.profile)).toContain('newbie')
    // Its timing survived too: the card pace, not the slow one.
    const before = http.mock.calls.filter(call => named(call[1] as string) === 'newbie').length
    await advance(WAITING_CARD_POLL_MS)
    expect(http.mock.calls.filter(call => named(call[1] as string) === 'newbie').length).toBe(before + 1)
    hook.unmount()
  })

  it("does not bring a removed profile's rows back when its slow read lands after the list shrank", async () => {
    let finishB!: (body: unknown) => void
    let holdB = true
    http.mockImplementation((_method: string, url: string) => {
      if (named(url) === 'b' && holdB) return new Promise(resolve => (finishB = resolve))
      return Promise.resolve(named(url) === 'a' ? withCard : without)
    })
    const hook = renderHook(({ names }: { names: string[] }) => useWaiting(true, names), { names: ['a', 'b'] })
    await settle()
    hook.rerender({ names: ['a'] })
    await settle()
    holdB = false
    expect(hook.result().rows.map(r => r.profile)).toEqual(['a'])
    finishB({ card_answers: true, waiting: [{ ...withCard.waiting[0], id: 'wb', decision: undefined }] })
    await settle()
    expect(hook.result().rows.map(r => r.profile)).toEqual(['a'])
    expect(hook.result().rows.some(r => r.id === 'wb')).toBe(false)
    // Nothing keeps reading it either.
    await advance(60_000)
    expect(http.mock.calls.filter(call => named(call[1] as string) === 'b')).toHaveLength(1)
    hook.unmount()
  })

  it('does not publish a new rows array when a read returns the same rows', async () => {
    http.mockResolvedValue(withCard)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    const first = hook.result().rows
    await advance(WAITING_CARD_POLL_MS)
    expect(http).toHaveBeenCalledTimes(2)
    expect(hook.result().rows).toBe(first)
    hook.unmount()
  })

  it('drops a settled card when the next read returns the same row', async () => {
    const settledCard = { card_answers: true, waiting: [{ ...withCard.waiting[0], decision: { ...decision, request_id: 'conduit-push-settled' } }] }
    http.mockResolvedValue(settledCard)
    // The memoized caller: cards are recomputed only when the published rows change.
    const hook = renderHook(() => {
      const waiting = useWaiting(true, ['furina'])
      return useMemo(() => rowCards(waiting.rows, [], 'furina', ['live-1']), [waiting.rows])
    }, undefined)
    await settle()
    expect(hook.result()).toHaveLength(1)
    noteRowSettled('conduit-push-settled')
    await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await settle()
    expect(http).toHaveBeenCalledTimes(2)
    expect(hook.result()).toEqual([])
    // Ordinary unchanged polls afterwards stay quiet.
    const after = hook.result()
    await advance(WAITING_POLL_MS)
    expect(hook.result()).toBe(after)
    hook.unmount()
  })

  it('leaves a row answered here out of the published list at once, so Needs you and the counts clear with the card', async () => {
    const answered = { card_answers: true, waiting: [{ ...withCard.waiting[0], id: 'w-answered', decision: { ...decision, request_id: 'conduit-push-answered' } }, { ...without.waiting[0], id: 'w-other', session_ids: ['live-2'] }] }
    http.mockResolvedValue(answered)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    expect(hook.result().rows.map(row => row.id)).toEqual(['w-answered', 'w-other'])
    noteRowSettled('conduit-push-answered')
    await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await settle()
    // The host still lists it; the window does not.
    expect(http).toHaveBeenCalledTimes(2)
    expect(hook.result().rows.map(row => row.id)).toEqual(['w-other'])
    hook.unmount()
  })

  it("shows an older full read's profile when a newer partial poll finished first", async () => {
    const other = { card_answers: true, waiting: [{ ...withCard.waiting[0], id: 'w2', decision: undefined }] }
    let finishB!: (body: unknown) => void
    let holdB = false
    http.mockImplementation((_method: string, url: string) => {
      if (named(url) === 'a') return Promise.resolve(withCard)
      return holdB ? new Promise(resolve => (finishB = resolve)) : Promise.resolve(without)
    })
    const hook = renderHook(() => useWaiting(true, ['a', 'b']), undefined)
    await settle()
    holdB = true
    // A full read: A answers at once, B is slow.
    await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await settle()
    // A's card pace is due, B's is not: the partial poll reads A only, and publishes first.
    await advance(WAITING_CARD_POLL_MS)
    finishB(other)
    await settle()
    expect(hook.result().rows.some(r => r.id === 'w2')).toBe(true)
    hook.unmount()
  })

  it('re-arms at the slow pace while the window is hidden, even with a card listed', async () => {
    http.mockResolvedValue(withCard)
    const hook = renderHook(() => useWaiting(true, ['furina']), undefined)
    await settle()
    setHidden(true)
    await advance(WAITING_CARD_POLL_MS) // the timer's tick while hidden: one read of the row it counts, re-armed at the slow pace
    expect(http).toHaveBeenCalledTimes(2)
    await advance(WAITING_HIDDEN_POLL_MS - 1)
    expect(http).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(http).toHaveBeenCalledTimes(3)
    hook.unmount()
  })
})

describe('one profile without the list (desktop PR 1461)', () => {
  const named = (url: string) => decodeURIComponent(/profile=([^&]*)/.exec(url)?.[1] ?? '')
  const calls = (name: string) => http.mock.calls.filter(call => named(String(call[1])) === name).length

  it("keeps the other profiles' rows, asks the missing one less and less often, and takes it back when it answers", async () => {
    let installed = false
    http.mockImplementation(async (_method: string, url: string) => {
      if (named(url) === 'broken' && !installed) throw new Error('HTTP 404 Not Found')
      return without
    })
    const hook = renderHook(() => useWaiting(true, ['broken', 'furina']), undefined)
    await settle()
    expect(hook.result().available).toBe(true)
    expect(hook.result().rows.map(row => row.id)).toEqual(['w1'])
    expect(calls('broken')).toBe(1)
    // The usual poll reads furina every 20 s; the missing profile waits 20 s, then 40 s, then 80 s.
    await advance(WAITING_POLL_MS)
    expect(calls('broken')).toBe(2)
    await advance(WAITING_POLL_MS)
    expect(calls('broken')).toBe(2)
    expect(calls('furina')).toBe(3)
    // A read of everything (a turn ended, an answer given) leaves the missing profile to its own pace.
    await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
    await settle()
    expect(calls('furina')).toBe(4)
    expect(calls('broken')).toBe(2)
    await advance(WAITING_POLL_MS)
    expect(calls('broken')).toBe(3)
    // The plugin arrives: the next due read lists its rows, with no relaunch.
    installed = true
    await advance(WAITING_MISSING_POLL_MS)
    expect(hook.result().rows.map(row => row.profile).sort()).toEqual(['broken', 'furina'])
    hook.unmount()
  })

  it("leaves a missing list's pace alone through failures that aren't a 404", async () => {
    let answer: 'missing' | 'down' = 'missing'
    http.mockImplementation(async (_method: string, url: string) => {
      if (named(url) !== 'broken') return without
      throw new Error(answer === 'missing' ? 'HTTP 404 Not Found' : '503')
    })
    const hook = renderHook(() => useWaiting(true, ['broken', 'furina']), undefined)
    await settle()
    answer = 'down'
    // The outage's failures keep it at the first miss's 20 s, where 404s would have doubled it.
    await advance(WAITING_POLL_MS * 3)
    expect(calls('broken')).toBe(4)
    hook.unmount()
  })

  it('says the list is unavailable only when every profile is missing', async () => {
    http.mockRejectedValue(new Error('HTTP 404 Not Found'))
    const hook = renderHook(() => useWaiting(true, ['broken', 'furina']), undefined)
    await settle()
    expect(hook.result().available).toBe(false)
    expect(hook.result().rows).toEqual([])
    hook.unmount()
  })
})
