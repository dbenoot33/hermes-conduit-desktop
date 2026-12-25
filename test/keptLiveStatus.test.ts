// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useKeptLiveStatus, type KeptLiveTarget } from '../src/renderer/src/state/liveStatus'
import { useContentSearch, type SearchTarget } from '../src/renderer/src/state/contentSearch'

let asked: { host: string; method: string; params?: Record<string, unknown> }[] = []

beforeEach(() => {
  asked = []
  ;(window as unknown as { conduit: unknown }).conduit = {
    keptRpc: async (host: string, method: string, params?: Record<string, unknown>) => {
      asked.push({ host, method, params })
      if (host === 'https://down.example') return { ok: false, error: 'Not connected' }
      if (params?.profile === 'atlas') return { ok: true, result: { sessions: [{ id: 'rt-a', session_key: 'atlas-1', status: 'working', source: 'tui' }] } }
      return { ok: true, result: { sessions: [{ id: 'rt-d', session_key: 'mac-1', status: 'waiting', source: 'tui' }] } }
    }
  }
})

let mounted: { unmount: () => void }[] = []
afterEach(() => {
  mounted.forEach(hook => hook.unmount())
  mounted = []
})

describe("Running on another combined dashboard's rows (#3280)", () => {
  it("reads each kept host's registry for its listed profiles, keyed by host and id, working only", async () => {
    const targets: KeptLiveTarget[] = [
      { host: 'https://mac.example', profiles: ['atlas', 'default'] },
      { host: 'https://down.example', profiles: ['default'] }
    ]
    const hook = renderHook(({ active, list }: { active: boolean; list: KeptLiveTarget[] }) => useKeptLiveStatus(active, list, 0), { active: true, list: targets })
    mounted.push(hook)
    await settle()
    expect(asked.map(a => `${a.host} ${a.method} ${String(a.params?.profile ?? '')}`).sort()).toEqual([
      'https://down.example session.active_list ',
      'https://mac.example session.active_list ',
      'https://mac.example session.active_list atlas'
    ])
    // A waiting chat says Needs approval from the plugin's list, not Running; a host down shows none.
    expect([...hook.result()].sort()).toEqual(['https://mac.example\natlas-1', 'https://mac.example\nrt-a'])
    // Off the list, nothing is read and nothing shows.
    hook.rerender({ active: false, list: targets })
    await settle()
    expect(hook.result().size).toBe(0)
  })
})

describe("In messages on another combined dashboard (#3280)", () => {
  it('keeps an older exact ID only on a dashboard that can show it', async () => {
    const id = '20261203_101500_ab12cd'
    const targets = ['private', 'failed', 'legacy'].map(host => ({ host, profile: 'default', far: true }))
    const http = async (target: SearchTarget, path: string) => {
      if (path.endsWith('/guests')) {
        if (target.host === 'legacy') throw { code: 404 }
        if (target.host === 'failed') throw { code: 503 }
        return { private_sessions: ['root'] }
      }
      expect(path).toContain(`q=${id}&`)
      return { results: [{ session_id: 'unrelated' }, { session_id: id, lineage_root: 'root' }] }
    }
    const hook = renderHook(() => useContentSearch(id, targets, http), {})
    mounted.push(hook)
    await new Promise(resolve => setTimeout(resolve, 350))
    await settle()
    expect(hook.result().hits.map(h => [h.sessionId, h.host])).toEqual([[id, 'legacy']])
  })

  it('asks each target through its own connection and names the far host on its hits', async () => {
    const calls: string[] = []
    const http = async (target: SearchTarget, path: string) => {
      if (path.endsWith('/guests')) return { private_sessions: ['private'] }
      calls.push(`${target.far ? 'far' : 'own'} ${target.host} ${path.includes('profile=atlas') ? 'atlas' : 'default'}`)
      if (target.host === 'https://old.example') throw { code: 404 }
      return { results: [{ session_id: target.far ? 'far-1' : 'own-1', snippet: '>>>gpu<<<' }, ...(target.far ? [{ session_id: 'private' }] : [])] }
    }
    const targets: SearchTarget[] = [
      { host: 'https://here.example', profile: 'default' },
      { host: 'https://mac.example', profile: 'atlas', far: true },
      { host: 'https://old.example', profile: 'default', far: true }
    ]
    const hook = renderHook(({ q }: { q: string }) => useContentSearch(q, targets, http), { q: 'gpu' })
    mounted.push(hook)
    await new Promise(resolve => setTimeout(resolve, 350))
    await settle()
    expect(calls.sort()).toEqual(['far https://mac.example atlas', 'far https://old.example default', 'own https://here.example default'])
    expect(hook.result().hits.map(h => [h.sessionId, h.host ?? ''])).toEqual([
      ['own-1', ''],
      ['far-1', 'https://mac.example']
    ])
    // A Hermes without the route isn't asked again.
    calls.length = 0
    hook.rerender({ q: 'gpu setup' })
    await new Promise(resolve => setTimeout(resolve, 350))
    await settle()
    expect(calls.some(c => c.includes('old.example'))).toBe(false)
  })
})
