import { describe, expect, it } from 'vitest'
import { isFallbackStatus, readFallbackRoute } from '../src/renderer/src/state/fallbackRoute'

const rpcAnswering = (answers: Record<string, unknown>) => {
  const calls: string[] = []
  const rpc = async <T,>(method: string): Promise<T> => {
    calls.push(method)
    if (!(method in answers)) throw new Error(`unknown method ${method}`)
    return answers[method] as T
  }
  return { rpc, calls }
}

describe('fallback route (hermes-conduit 4432)', () => {
  it('reads only a fallback status, never other kinds', () => {
    expect(isFallbackStatus({ kind: 'fallback', text: 'Switching to glm-5' })).toBe(true)
    expect(isFallbackStatus({ kind: 'lifecycle', text: 'fallback' })).toBe(false)
    expect(isFallbackStatus({ kind: 'compacting' })).toBe(false)
    expect(isFallbackStatus(undefined)).toBe(false)
  })

  it('takes the model and provider from the session info', async () => {
    const { rpc, calls } = rpcAnswering({ 'session.info': { model: 'glm-5', provider: 'zai' } })
    expect(await readFallbackRoute(rpc, 's1')).toEqual({ model: 'glm-5', provider: 'zai' })
    expect(calls).toEqual(['session.info'])
  })

  it("falls back to the usage's model on a gateway without session.info", async () => {
    const { rpc, calls } = rpcAnswering({ 'session.usage': { usage: { model: 'glm-5' } } })
    // The provider key rides along so the chat's merge clears the main one (desktop#1705).
    expect(await readFallbackRoute(rpc, 's1')).toStrictEqual({ model: 'glm-5', provider: undefined })
    expect(calls).toEqual(['session.info', 'session.usage'])
  })

  it("names a non-default chat's profile on both reads, and none for a default chat", async () => {
    const seen: { method: string; params: unknown }[] = []
    const rpc = async <T,>(method: string, params?: unknown): Promise<T> => {
      seen.push({ method, params })
      return (method === 'session.usage' ? { usage: { model: 'glm-5' } } : {}) as T
    }
    await readFallbackRoute(rpc, 's1', 'furina')
    expect(seen).toEqual([
      { method: 'session.info', params: { session_id: 's1', profile: 'furina' } },
      { method: 'session.usage', params: { session_id: 's1', profile: 'furina' } }
    ])
    seen.length = 0
    await readFallbackRoute(rpc, 's1')
    expect(seen.map(call => call.params)).toEqual([{ session_id: 's1' }, { session_id: 's1' }])
  })

  it("completes a provider-only info from the usage's model, never pairing it with the main model", async () => {
    const { rpc, calls } = rpcAnswering({ 'session.info': { provider: 'zai' }, 'session.usage': { usage: { model: 'glm-5' } } })
    expect(await readFallbackRoute(rpc, 's1')).toEqual({ model: 'glm-5', provider: 'zai' })
    expect(calls).toEqual(['session.info', 'session.usage'])
    const alone = rpcAnswering({ 'session.info': { provider: 'zai' }, 'session.usage': {} })
    expect(await readFallbackRoute(alone.rpc, 's1')).toBeNull()
  })

  it("takes the usage's provider with its model", async () => {
    const { rpc } = rpcAnswering({ 'session.usage': { usage: { model: 'glm-5', provider: 'zai' } } })
    expect(await readFallbackRoute(rpc, 's1')).toEqual({ model: 'glm-5', provider: 'zai' })
  })

  it("takes the usage's provider beside the model when the info row names only the usage's (desktop#1705)", async () => {
    const { rpc, calls } = rpcAnswering({ 'session.info': { usage: { model: 'glm-5', provider: 'zai' } } })
    expect(await readFallbackRoute(rpc, 's1')).toStrictEqual({ model: 'glm-5', provider: 'zai' })
    expect(calls).toEqual(['session.info'])
  })

  it('asks the usage for a provider the info leaves out, once (desktop#1705)', async () => {
    const { rpc, calls } = rpcAnswering({ 'session.info': { model: 'glm-5' }, 'session.usage': { usage: { provider: 'zai' } } })
    expect(await readFallbackRoute(rpc, 's1')).toStrictEqual({ model: 'glm-5', provider: 'zai' })
    expect(calls).toEqual(['session.info', 'session.usage'])
  })

  it('clears the provider when neither answer names one, never leaving the main route beside it (desktop#1705)', async () => {
    const { rpc, calls } = rpcAnswering({ 'session.info': { model: 'glm-5' }, 'session.usage': {} })
    const route = await readFallbackRoute(rpc, 's1')
    expect(route).toStrictEqual({ model: 'glm-5', provider: undefined })
    expect(calls).toEqual(['session.info', 'session.usage'])
    // The chat merges the route over its own settings, so the key has to be there to clear one.
    expect({ model: 'main-model', provider: 'main', ...route }).toStrictEqual({ model: 'glm-5', provider: undefined })
  })

  it('says nothing when Hermes names no route', async () => {
    const { rpc } = rpcAnswering({ 'session.info': {}, 'session.usage': {} })
    expect(await readFallbackRoute(rpc, 's1')).toBeNull()
    expect(await readFallbackRoute(rpc, '')).toBeNull()
  })
})
