// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { resetTrackedNotifications, trackNotification, trackedNotifications } from '../src/renderer/src/state/notificationTracking'
import {
  CLEARS_POLL_MS,
  clearsFrom,
  notificationClearPath,
  notificationClearsPath,
  reportNotificationRead,
  resetNotificationClearState,
  useNotificationClears
} from '../src/renderer/src/state/notificationClears'

type Outcome = { ok: true; result: unknown } | { ok: false; error: string; code?: number }
type Call = { method: string; path: string; body?: unknown }
const ok = (result: unknown): Outcome => ({ ok: true, result })
const fail = (code?: number, error = 'failed'): Outcome => ({ ok: false, error, ...(code ? { code } : {}) })

function fake() {
  return { close: vi.fn(), onclose: null } as unknown as Notification
}

let calls: Call[] = []
let onHttp: (method: string, path: string, body?: unknown) => unknown

beforeEach(() => {
  calls = []
  onHttp = () => ok({ seq: 1, clears: [] })
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: (method: string, path: string, body?: unknown) => {
      calls.push({ method, path, body })
      return Promise.resolve(onHttp(method, path, body))
    }
  }
})

afterEach(() => {
  resetTrackedNotifications()
  resetNotificationClearState()
  vi.restoreAllMocks()
})

const flush = async () => {
  await settle()
  await settle()
}

describe('notification clear paths and parsing', () => {
  it('normalizes profile names and adds ?profile= only for a non-default profile and after only when known', () => {
    expect(notificationClearPath(undefined)).toBe('/api/plugins/conduit_push/notifications/clear')
    expect(notificationClearPath('default')).toBe('/api/plugins/conduit_push/notifications/clear')
    expect(notificationClearPath(' DEFAULT ')).toBe('/api/plugins/conduit_push/notifications/clear')
    expect(notificationClearPath('work')).toBe('/api/plugins/conduit_push/notifications/clear?profile=work')
    expect(notificationClearPath(' Work ')).toBe('/api/plugins/conduit_push/notifications/clear?profile=Work')
    expect(notificationClearsPath(undefined)).toBe('/api/plugins/conduit_push/notifications/clears')
    expect(notificationClearsPath('', 7)).toBe('/api/plugins/conduit_push/notifications/clears?after=7')
    expect(notificationClearsPath('DEFAULT', 7)).toBe('/api/plugins/conduit_push/notifications/clears?after=7')
    expect(notificationClearsPath('work', 7)).toBe('/api/plugins/conduit_push/notifications/clears?profile=work&after=7')
    expect(notificationClearsPath(' Work ', 7)).toBe('/api/plugins/conduit_push/notifications/clears?profile=Work&after=7')
    expect(CLEARS_POLL_MS).toBe(4000)
  })

  it('parses the clears response and ignores malformed or empty clears', () => {
    expect(
      clearsFrom({
        seq: 4,
        clears: [
          {
            seq: 3,
            at: 1.5,
            kind: 'completion',
            session_ids: ['s1', ''],
            chat: 'root',
            slot: '0123456789abcdef',
            request_id: 'req',
            room: 'room-1',
            thread: 'thread-1'
          },
          { kind: 'other', session_ids: ['x'] },
          { kind: 'waiting' },
          { kind: 'waiting', request_id: 'r2' },
          { kind: 'completion', thread: 'turn-thread-only' }
        ]
      })
    ).toEqual({
      seq: 4,
      clears: [
        {
          seq: 3,
          at: 1.5,
          kind: 'completion',
          sessionIds: ['s1'],
          chat: 'root',
          slot: '0123456789abcdef',
          requestId: 'req',
          room: 'room-1',
          thread: 'thread-1'
        },
        { kind: 'waiting', sessionIds: [], requestId: 'r2' },
        { kind: 'completion', sessionIds: [], thread: 'turn-thread-only' }
      ]
    })
  })
})

describe('polling remote notification clears', () => {
  it('records the first seq without replaying its clears, then applies new completion clears', async () => {
    const completion = fake()
    const waiting = fake()
    trackNotification(completion, { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://host.example', profile: '', shownAt: 1 })
    trackNotification(waiting, { tag: 'ask-r1', kind: 'waiting', sessionIds: ['s1'], requestId: 'r1', host: 'https://host.example', profile: '', shownAt: 1 })
    let polls = 0
    onHttp = () => {
      polls += 1
      if (polls === 1) return ok({ seq: 5, clears: [{ seq: 4, kind: 'completion', session_ids: ['s1'] }] })
      return ok({ seq: 6, clears: [{ seq: 6, kind: 'completion', session_ids: ['s1'], chat: 'root' }] })
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: [''] }), {
      connected: true
    })
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'GET', path: '/api/plugins/conduit_push/notifications/clears' })
    // First answer only records the sequence; the old clear is not replayed.
    expect(completion.close).not.toHaveBeenCalled()
    expect(waiting.close).not.toHaveBeenCalled()

    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(calls).toHaveLength(2)
    expect(calls[1].path).toBe('/api/plugins/conduit_push/notifications/clears?after=5')
    expect(completion.close).toHaveBeenCalledOnce()
    expect(waiting.close).not.toHaveBeenCalled()
    expect(trackedNotifications().map(n => n.tag)).toEqual(['ask-r1'])
    hook.unmount()
  })

  it('backs off after a 404 without hammering the missing route on focus', async () => {
    onHttp = () => fail(404, 'not found')
    const hook = renderHook(({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: ['work'] }), {
      connected: true
    })
    await flush()
    expect(calls).toHaveLength(1)
    expect(calls[0].path).toBe('/api/plugins/conduit_push/notifications/clears?profile=work')
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(calls).toHaveLength(1)
    hook.unmount()
  })

  it('does not close notifications from another host or profile', async () => {
    const sameScope = fake()
    const otherHost = fake()
    const otherProfile = fake()
    trackNotification(sameScope, { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://host.example', profile: '', shownAt: 1 })
    trackNotification(otherHost, { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://other.example', profile: '', shownAt: 1 })
    trackNotification(otherProfile, { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://host.example', profile: 'work', shownAt: 1 })
    let polls = 0
    onHttp = () => {
      polls += 1
      if (polls === 1) return ok({ seq: 1, clears: [] })
      return ok({ seq: 2, clears: [{ seq: 2, kind: 'completion', session_ids: ['s1'] }] })
    }
    const hook = renderHook(
      ({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example/', { profiles: [' Default '] }),
      { connected: true }
    )
    await flush()
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(sameScope.close).toHaveBeenCalledOnce()
    expect(otherHost.close).not.toHaveBeenCalled()
    expect(otherProfile.close).not.toHaveBeenCalled()
    hook.unmount()
  })

  it('ignores a stale regressed sequence and skips overlapping polls for a profile', async () => {
    const completion = fake()
    trackNotification(completion, { tag: 'turn-s1', kind: 'completion', sessionIds: ['s1'], host: 'https://host.example', profile: '', shownAt: 1 })
    let polls = 0
    onHttp = () => {
      polls += 1
      if (polls === 1) return ok({ seq: 5, clears: [] })
      if (polls === 2) return ok({ seq: 3, clears: [{ seq: 4, kind: 'completion', session_ids: ['s1'] }] })
      return ok({ seq: 6, clears: [{ seq: 6, kind: 'completion', session_ids: ['s1'] }] })
    }
    const hook = renderHook(
      ({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: [''] }),
      { connected: true }
    )
    await flush()
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    // The regressed answer is stale: its clear is ignored and the sequence stays at 5.
    expect(completion.close).not.toHaveBeenCalled()
    calls = []
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(calls.map(c => c.path)).toEqual(['/api/plugins/conduit_push/notifications/clears?after=5'])
    expect(completion.close).toHaveBeenCalledOnce()
    hook.unmount()

    // Overlapping polls for one profile don't start a second request while the first is still out.
    resetTrackedNotifications()
    const held: ((value: Outcome) => void)[] = []
    onHttp = () => new Promise<Outcome>(resolve => held.push(resolve))
    const busy = renderHook(
      ({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: ['work'] }),
      { connected: true }
    )
    await flush()
    expect(held).toHaveLength(1)
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(held).toHaveLength(1)
    held[0]!(ok({ seq: 1, clears: [] }))
    await flush()
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(held).toHaveLength(2)
    held[1]!(ok({ seq: 2, clears: [] }))
    await flush()
    busy.unmount()
  })

  it('restarts polling for a profile set that arrives after connect', async () => {
    const hook = renderHook(
      ({ profiles }: { profiles: string[] }) =>
        useNotificationClears(true, 'https://host.example', { profiles }),
      { profiles: [''] }
    )
    await flush()
    expect(calls.map(c => c.path)).toEqual(['/api/plugins/conduit_push/notifications/clears'])
    calls = []
    hook.rerender({ profiles: ['', 'work'] })
    await flush()
    expect(calls.map(c => c.path).sort()).toEqual(
      [
        '/api/plugins/conduit_push/notifications/clears?after=1',
        '/api/plugins/conduit_push/notifications/clears?profile=work'
      ].sort()
    )
    hook.unmount()
  })

  it('polls every profile with its own last seq', async () => {
    const seen: Record<string, number> = { '': 0, work: 0 }
    onHttp = (_method, path) => {
      const url = new URL(path, 'http://x.invalid')
      const profile = url.searchParams.get('profile') ?? ''
      const after = url.searchParams.get('after')
      if (after === null) {
        seen[profile] = profile === 'work' ? 3 : 10
      }
      return ok({ seq: seen[profile], clears: [] })
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: ['', 'work'] }), {
      connected: true
    })
    await flush()
    expect(calls.map(c => c.path).sort()).toEqual(
      ['/api/plugins/conduit_push/notifications/clears', '/api/plugins/conduit_push/notifications/clears?profile=work'].sort()
    )
    calls = []
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(calls.map(c => c.path).sort()).toEqual(
      ['/api/plugins/conduit_push/notifications/clears?after=10', '/api/plugins/conduit_push/notifications/clears?profile=work&after=3'].sort()
    )
    hook.unmount()
  })

  it('closes a requested waiting notification and calls onWaitingClear for a chat-wide waiting clear', async () => {
    const asked = fake()
    trackNotification(asked, { tag: 'ask-req1', kind: 'waiting', sessionIds: ['s1'], requestId: 'req1', host: 'https://host.example', profile: '', shownAt: 1 })
    const responses: Outcome[] = [
      ok({ seq: 1, clears: [] }),
      ok({ seq: 2, clears: [{ seq: 2, kind: 'waiting', request_id: 'req1', session_ids: ['s1'] }] }),
      ok({ seq: 3, clears: [{ seq: 3, kind: 'waiting', session_ids: ['s2'] }] })
    ]
    onHttp = () => responses.shift() ?? ok({ seq: 3, clears: [] })
    const onWaitingClear = vi.fn()
    const hook = renderHook(
      ({ connected }: { connected: boolean }) => useNotificationClears(connected, 'https://host.example', { profiles: [''], onWaitingClear }),
      { connected: true }
    )
    await flush()
    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(asked.close).toHaveBeenCalledOnce()
    expect(onWaitingClear).not.toHaveBeenCalled()
    expect(trackedNotifications()).toEqual([])

    act(() => void window.dispatchEvent(new Event('focus')))
    await flush()
    expect(onWaitingClear).toHaveBeenCalledOnce()
    hook.unmount()
  })
})

describe('reporting a local chat read', () => {
  it('posts once per call to /notifications/clear with session_ids and kind completion', async () => {
    const posts: { path: string; body: unknown }[] = []
    const post = vi.fn(async (path: string, body: unknown) => {
      posts.push({ path, body })
    })
    expect(await reportNotificationRead('work', ['s1', 's1', 's2'], 'https://a.example', post)).toBe(true)
    expect(posts).toEqual([
      { path: '/api/plugins/conduit_push/notifications/clear?profile=work', body: { session_ids: ['s1', 's2'], kind: 'completion' } }
    ])
    await reportNotificationRead('default', ['s1'], 'https://a.example', post)
    expect(posts[1]).toEqual({ path: '/api/plugins/conduit_push/notifications/clear', body: { session_ids: ['s1'], kind: 'completion' } })
  })

  it('backs off a 404 per host and profile so another supporting host or profile still reports', async () => {
    const post = vi.fn(async () => {
      throw Object.assign(new Error('not found'), { code: 404 })
    })
    expect(await reportNotificationRead(' Work ', ['s1'], 'https://old.example/', post)).toBe(false)
    expect(await reportNotificationRead('work', ['s1'], 'https://old.example', post)).toBe(false)
    expect(post).toHaveBeenCalledTimes(1)
    const supporting = vi.fn(async () => undefined)
    expect(await reportNotificationRead('work', ['s1'], 'https://new.example', supporting)).toBe(true)
    expect(await reportNotificationRead('default', ['s1'], 'https://old.example', supporting)).toBe(true)
    expect(supporting).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('prefers the structured error code and ignores errors that are not a missing route', async () => {
    const post = vi.fn(async () => {
      throw Object.assign(new Error('404'), { code: 500 })
    })
    expect(await reportNotificationRead('work', ['s1'], 'https://a.example', post)).toBe(false)
    expect(await reportNotificationRead('work', ['s1'], 'https://a.example', post)).toBe(false)
    expect(post).toHaveBeenCalledTimes(2)
  })
})
