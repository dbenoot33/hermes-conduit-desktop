// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { PRESENCE_CAPABILITY, PRESENCE_PATH, RINGS_CAPABILITY, RINGS_PATH, OUTCOMES_PATH, declineOnHost, useCallPresence, useRings, type RingHost } from '../src/renderer/src/state/rings'

type Outcome = { ok: true; result: unknown } | { ok: false; error: string; code?: number }
type HttpCall = { method: string; path: string; body?: unknown }
type KeptCall = { host: string; method?: string; path: string; body?: unknown }

const ok = (result: unknown): Outcome => ({ ok: true, result })

let httpCalls: HttpCall[] = []
let keptCalls: KeptCall[] = []
let onHttp: (method: string, path: string, body?: unknown) => unknown
let onKept: (host: string, method: string | undefined, path: string, body?: unknown) => unknown

const status = ok({ version: '1', capabilities: [RINGS_CAPABILITY] })

beforeEach(() => {
  httpCalls = []
  keptCalls = []
  onHttp = (method, path) => {
    if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
    if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings: [] })
    return ok({})
  }
  onKept = (_host, method, path) => {
    if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
    if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings: [] })
    return ok({})
  }
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: (method: string, path: string, body?: unknown) => {
      httpCalls.push({ method, path, body })
      return Promise.resolve(onHttp(method, path, body))
    },
    keptHttp: (host: string, path: string, method?: string, body?: unknown) => {
      keptCalls.push({ host, path, method, body })
      return Promise.resolve(onKept(host, method, path, body))
    }
  }
})

const flush = async () => {
  await settle()
  await settle()
}

const hosts = (list: RingHost[]) => list

describe('rings across a dropped connection (desktop#216)', () => {
  it("drops a poll's answer that lands after the reset", async () => {
    const held: ((value: Outcome) => void)[] = []
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return new Promise<Outcome>(resolve => held.push(resolve))
      return ok({})
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [] }])), { connected: true })
    await flush()
    expect(held).toHaveLength(1)
    hook.rerender({ connected: false })
    held[0]!({ ok: true, result: { now: 100, rings: [{ id: 'r1', at: 95, state: 'ringing', name: 'Nahida' }] } })
    await flush()
    expect(hook.result().ringing).toEqual([])

    // Back on: the ring is still ringing on the host, so it rings now, read afresh.
    hook.rerender({ connected: true })
    await flush()
    held[1]!({ ok: true, result: { now: 101, rings: [{ id: 'r1', at: 95, state: 'ringing', name: 'Nahida' }] } })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['r1'])
    hook.unmount()
  })
})

describe('a test ring handled here across a dropped connection (desktop issue 2057)', () => {
  it('is not delivered again, while an ordinary ring still rings again', async () => {
    const rings = [
      // A Settings Try a test call ring: the host never hears of its settlement and goes on ringing it for its TTL.
      { id: 't1', at: 98, state: 'ringing', name: 'Hermes', session_ids: ['conduit-test-call'] },
      { id: 'r1', at: 98, state: 'ringing', name: 'Nahida' }
    ]
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings })
      return ok({})
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [] }])), { connected: true })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['t1', 'r1'])
    act(() => hook.result().dismiss('t1'))
    expect(hook.result().ringing.map(r => r.id)).toEqual(['r1'])

    hook.rerender({ connected: false })
    hook.rerender({ connected: true })
    await flush()
    // The dismissed test ring stays gone (no second confirmation); the ordinary ring still rings, as on a fresh launch.
    expect(hook.result().ringing.map(r => r.id)).toEqual(['r1'])
    hook.unmount()
  })
})

describe('ring answer settle (desktop#1237)', () => {
  it('sends PUT /calls/presence once to the ring’s own kept host and profile with call_id, and never twice', async () => {
    onKept = (_host, method, path) => {
      if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) {
        return ok({ now: 100, rings: [{ id: 'far1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }] })
      }
      return ok({})
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [''] }, { host: 'https://far.example', profiles: ['atlas'] }])), {
      connected: true
    })
    await flush()
    const ring = hook.result().ringing.find(r => r.id === 'far1')!
    expect(ring.host).toBe('https://far.example')
    expect(ring.profile).toBe('atlas')

    act(() => hook.result().answer(ring))
    await flush()
    const settles = keptCalls.filter(c => c.method === 'PUT')
    expect(settles).toEqual([
      {
        host: 'https://far.example',
        method: 'PUT',
        path: `${PRESENCE_PATH}?profile=atlas`,
        body: { call_id: 'far1', device: 'computer', hold_s: 90 }
      }
    ])
    // Answering the same ring again does not send a second settle.
    act(() => hook.result().answer(ring))
    await flush()
    expect(keptCalls.filter(c => c.method === 'PUT')).toHaveLength(1)
    expect(httpCalls.filter(c => c.method === 'PUT')).toHaveLength(0)
    hook.unmount()
  })

  it('sends nothing for a Settings Try a test call ring', async () => {
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) {
        return ok({ now: 100, rings: [{ id: 't1', at: 98, state: 'ringing', name: 'Hermes', session_ids: ['conduit-test-call'] }] })
      }
      return ok({})
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [] }])), { connected: true })
    await flush()
    const ring = hook.result().ringing[0]!
    act(() => hook.result().answer(ring))
    await flush()
    expect(httpCalls.filter(c => c.method !== 'GET')).toEqual([])
    expect(hook.result().ringing).toEqual([])
    hook.unmount()
  })

  it('does not re-ring an answered ring after reconnect, while an unanswered control ring does', async () => {
    const rings = [
      { id: 'answered', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] },
      { id: 'control', at: 98, state: 'ringing', name: 'Nahida', session_ids: ['s2'] }
    ]
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings })
      return ok({})
    }
    const hook = renderHook(({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [] }])), { connected: true })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['answered', 'control'])
    const answeredRing = hook.result().ringing.find(r => r.id === 'answered')!
    act(() => hook.result().answer(answeredRing))
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['control'])
    expect(httpCalls.filter(c => c.method === 'PUT')).toHaveLength(1)

    hook.rerender({ connected: false })
    hook.rerender({ connected: true })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['control'])
    expect(hook.result().answered.size).toBe(1)
    expect(httpCalls.filter(c => c.method === 'PUT')).toHaveLength(1)
    hook.unmount()
  })

  it('clears the answered memory on a host switch, so the ring rings on the next host', async () => {
    const rings = [{ id: 'r1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }]
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings })
      return ok({})
    }
    const hook = renderHook(
      ({ connected, host }: { connected: boolean; host: string }) => useRings(connected, hosts([{ profiles: [] }]), host),
      { connected: true, host: 'https://one.example' }
    )
    await flush()
    act(() => hook.result().answer(hook.result().ringing[0]!))
    await flush()
    expect(hook.result().answered.size).toBe(1)

    // Another dashboard is shown: the rings answered on the one left are forgotten.
    hook.rerender({ connected: true, host: 'https://two.example' })
    await flush()
    expect(hook.result().answered.size).toBe(0)
    // On the new host the same id rings again.
    hook.rerender({ connected: false, host: 'https://two.example' })
    hook.rerender({ connected: true, host: 'https://two.example' })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['r1'])
    hook.unmount()
  })

  it('keeps the answered memory when a drop briefly clears the active host', async () => {
    const rings = [{ id: 'r1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }]
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings })
      return ok({})
    }
    const hook = renderHook(
      ({ connected, host }: { connected: boolean; host: string }) => useRings(connected, hosts([{ profiles: [] }]), host),
      { connected: true, host: 'https://one.example' }
    )
    await flush()
    act(() => hook.result().answer(hook.result().ringing[0]!))
    await flush()
    expect(hook.result().answered.size).toBe(1)
    hook.rerender({ connected: false, host: '' })
    hook.rerender({ connected: true, host: 'https://one.example' })
    await flush()
    expect(hook.result().answered.size).toBe(1)
    expect(hook.result().ringing).toEqual([])
    hook.unmount()
  })

  it('keeps a kept host’s ring ringing and polling while the shown host drops', async () => {
    let farNow = 100
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) {
        return ok({ now: 100, rings: [{ id: 'shown1', at: 98, state: 'ringing', name: 'Shown', session_ids: ['s0'] }] })
      }
      return ok({})
    }
    onKept = (_host, method, path) => {
      if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) {
        return ok({ now: farNow, rings: [{ id: 'far1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }] })
      }
      return ok({})
    }
    const hook = renderHook(
      ({ connected }: { connected: boolean }) =>
        useRings(connected, hosts([{ profiles: [''] }, { host: 'https://far.example', profiles: ['atlas'] }])),
      { connected: true }
    )
    await flush()
    expect(hook.result().ringing.map(r => r.id).sort()).toEqual(['far1', 'shown1'])

    // The shown dashboard drops while the kept one is still live: the kept ring stays and keeps polling (even past
    // the 30 s first-read freshness window).
    farNow = 200
    keptCalls.length = 0
    hook.rerender({ connected: false })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['far1'])
    expect(keptCalls.some(c => (c.method ?? 'GET') === 'GET' && c.path.startsWith(RINGS_PATH) && c.path.includes('after=100'))).toBe(true)
    // When the shown host returns, the kept ring is still there once, not duplicated by the reconnect.
    hook.rerender({ connected: true })
    await flush()
    expect(hook.result().ringing.filter(r => r.id === 'far1')).toHaveLength(1)
    hook.unmount()
  })

  it('resets and invalidates a kept host that drops from the ring hosts', async () => {
    let farNow = 100
    let farRings = [{ id: 'far1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }]
    const held: ((value: Outcome) => void)[] = []
    let holdAtlas = false
    onKept = (_host, method, path) => {
      if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) {
        if (!path.includes('profile=atlas')) return ok({ now: farNow, rings: [] })
        if (holdAtlas) {
          holdAtlas = false
          return new Promise<Outcome>(resolve => held.push(resolve))
        }
        return ok({ now: farNow, rings: farRings })
      }
      return ok({})
    }
    const farHosts = (profiles: string[]): RingHost[] => [{ profiles: [''] }, { host: 'https://far.example', profiles }]
    const hook = renderHook(({ connected, html }: { connected: boolean; html: RingHost[] }) => useRings(connected, html), {
      connected: true,
      html: farHosts(['atlas'])
    })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['far1'])

    // A poll is in flight when the kept host drops: its late answer must not add a ring.
    holdAtlas = true
    farNow = 200
    farRings = [{ id: 'late', at: 195, state: 'ringing', name: 'Atlas', session_ids: ['s2'] }]
    hook.rerender({ connected: true, html: farHosts(['atlas', 'bob']) })
    await flush()
    expect(held).toHaveLength(1)
    hook.rerender({ connected: true, html: [{ profiles: [''] }] })
    await flush()
    expect(hook.result().ringing).toEqual([])
    held[0]!(ok({ now: farNow, rings: farRings }))
    await flush()
    expect(hook.result().ringing).toEqual([])

    // Reconnecting re-runs freshness (an old ringing ring no longer rings) rather than using a stale `after`.
    farNow = 200
    farRings = [{ id: 'far_old', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s3'] }]
    hook.rerender({ connected: true, html: farHosts(['atlas']) })
    await flush()
    expect(hook.result().ringing).toEqual([])
    // A new fresh ring after that reconnect does ring.
    farRings = [{ id: 'far_new', at: 195, state: 'ringing', name: 'Atlas', session_ids: ['s4'] }]
    hook.rerender({ connected: true, html: farHosts(['atlas', 'bob']) })
    await flush()
    expect(hook.result().ringing.map(r => r.id)).toEqual(['far_new'])
    hook.unmount()
  })

  it('declines a kept-host ring through its own host and profile', async () => {
    onKept = (_host, method, path) => {
      if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) {
        return ok({ now: 100, rings: [{ id: 'far1', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s1'] }] })
      }
      return ok({})
    }
    const hook = renderHook(
      ({ connected }: { connected: boolean }) => useRings(connected, hosts([{ profiles: [''] }, { host: 'https://far.example', profiles: ['atlas'] }])),
      { connected: true }
    )
    await flush()
    const ring = hook.result().ringing.find(r => r.id === 'far1')!
    keptCalls.length = 0
    act(() => declineOnHost(ring))
    await flush()
    expect(keptCalls).toContainEqual({
      host: 'https://far.example',
      method: 'POST',
      path: `${OUTCOMES_PATH}?profile=atlas`,
      body: expect.objectContaining({ call_id: 'far1', outcome: 'declined' })
    })
    expect(httpCalls.filter(c => c.method === 'POST')).toEqual([])
    hook.unmount()
  })

  it('pins call presence (hold and release) to the call’s own dashboard host', async () => {
    const seen: { method: string; path: string; host?: string }[] = []
    ;(window as unknown as { conduit: unknown }).conduit = {
      httpOutcome: (method: string, path: string, _body?: unknown, _timeout?: number, host?: string) => {
        seen.push({ method, path, host })
        if (method === 'GET') return Promise.resolve(ok({ version: '1', capabilities: [PRESENCE_CAPABILITY] }))
        return Promise.resolve(ok({}))
      }
    }
    const hook = renderHook(({ calling }: { calling: boolean }) => useCallPresence(calling, 'atlas', 'https://far.example'), { calling: true })
    await flush()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.every(c => c.host === 'https://far.example')).toBe(true)
    expect(seen.some(c => c.method === 'PUT' && c.path === `${PRESENCE_PATH}?profile=atlas`)).toBe(true)
    hook.unmount()
  })

  it('polls and settles every profile and every kept host on its own host/profile', async () => {
    const byTarget: Record<string, unknown[]> = {
      '|': [{ id: 'a0', at: 98, state: 'ringing', name: 'Default', session_ids: ['s0'] }],
      '|work': [{ id: 'aw', at: 98, state: 'ringing', name: 'Work', session_ids: ['s1'] }],
      'https://far.example|atlas': [{ id: 'fa', at: 98, state: 'ringing', name: 'Atlas', session_ids: ['s2'] }],
      'https://far.example|bob': [{ id: 'fb', at: 98, state: 'ringing', name: 'Bob', session_ids: ['s3'] }]
    }
    const targetOf = (host: string, path: string) => {
      const url = new URL(path, 'http://x.invalid')
      const profile = url.searchParams.get('profile') ?? ''
      return `${host}|${profile}`
    }
    onHttp = (method, path) => {
      if (method === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if (method === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings: byTarget[targetOf('', path)] ?? [] })
      return ok({})
    }
    onKept = (host, method, path) => {
      if ((method ?? 'GET') === 'GET' && path.startsWith('/api/plugins/conduit_push/capabilities')) return status
      if ((method ?? 'GET') === 'GET' && path.startsWith(RINGS_PATH)) return ok({ now: 100, rings: byTarget[targetOf(host, path)] ?? [] })
      return ok({})
    }
    const hook = renderHook(
      ({ connected }: { connected: boolean }) =>
        useRings(connected, hosts([{ profiles: ['', 'work'] }, { host: 'https://far.example', profiles: ['atlas', 'bob'] }])),
      { connected: true }
    )
    await flush()
    const rings = hook.result().ringing
    expect(rings.map(r => r.id).sort()).toEqual(['a0', 'aw', 'fa', 'fb'])
    expect(rings.find(r => r.id === 'aw')).toMatchObject({ profile: 'work' })
    expect(rings.find(r => r.id === 'fa')).toMatchObject({ host: 'https://far.example', profile: 'atlas' })

    httpCalls.length = 0
    keptCalls.length = 0
    for (const ring of rings) act(() => hook.result().answer(ring))
    await flush()
    const ownSettles = httpCalls.filter(c => c.method === 'PUT')
    const farSettles = keptCalls.filter(c => c.method === 'PUT')
    expect(ownSettles).toHaveLength(2)
    expect(ownSettles.map(c => c.path).sort()).toEqual([PRESENCE_PATH, `${PRESENCE_PATH}?profile=work`].sort())
    expect(ownSettles.map(c => (c.body as { call_id: string }).call_id).sort()).toEqual(['a0', 'aw'])
    expect(farSettles).toHaveLength(2)
    expect(farSettles.every(c => c.host === 'https://far.example')).toBe(true)
    expect(farSettles.map(c => c.path).sort()).toEqual([`${PRESENCE_PATH}?profile=atlas`, `${PRESENCE_PATH}?profile=bob`].sort())
    expect(farSettles.map(c => (c.body as { call_id: string }).call_id).sort()).toEqual(['fa', 'fb'])
    hook.unmount()
  })
})
