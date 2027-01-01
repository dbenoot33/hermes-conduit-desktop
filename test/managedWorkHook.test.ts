// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keptManagedWorkWritable } from '../src/main/keptHosts'
import { askManagedWork, MANAGED_WORK_CAPABILITY, useManagedWork } from '../src/renderer/src/state/managedWork'
import { renderHook, settle } from './hookHarness'

// Held in a variable, so the tests' typecheck (no JSX) leaves the component alone.
const component = '../src/renderer/src/components/LivePages'
type Served = { own: boolean | null; far: readonly string[] }
const { usePluginServed } = (await import(/* @vite-ignore */ component)) as {
  usePluginServed: (connected: boolean, host: string, kept: readonly { url: string; state: 'live' }[], capability: string) => Served
}

// Asked once while the app runs, so each test has a Hermes of its own.
const HOME = 'https://home.example'
const OFFICE = 'https://office.example'
const LAB = 'https://lab.example'
const SETTINGS = '/api/plugins/conduit_push/workstreams/settings'

describe('turning the new way of working on for each Hermes', () => {
  let asked: string[]
  let answer: () => unknown
  let unmount = () => {}

  beforeEach(() => {
    asked = []
    answer = () => ({ ok: true, managed_work_host: 'on' })
    const take = (host: string, method: string, path: string, body: unknown) => {
      expect([method, path, body]).toEqual(['POST', SETTINGS, { managed_work_host: 'on' }])
      asked.push(host)
      return { ok: true, result: answer() }
    }
    ;(window as unknown as { conduit: unknown }).conduit = {
      httpOutcome: vi.fn(async (method: string, path: string, body: unknown, _timeout: unknown, host: string) => take(host, method, path, body)),
      // Through main's own check, which refuses other changes to a dashboard that isn't shown.
      keptHttp: vi.fn(async (host: string, path: string, method = 'GET', body?: unknown) =>
        keptManagedWorkWritable(method, path, body) ? take(host, method, path, body) : { ok: false, error: 'Only reads can go to another dashboard.' }
      )
    }
  })
  afterEach(() => {
    unmount()
    delete (window as unknown as { conduit?: unknown }).conduit
  })

  type Props = { connected: boolean; host?: string; own: boolean | null; far: readonly string[] }
  const mount = (props: Props) => {
    const hook = renderHook(({ connected, host, own, far }: Props) => useManagedWork(connected, host, { own, far }), props)
    unmount = hook.unmount
    return hook
  }

  it('asks each Hermes whose plugin has it, once', async () => {
    const hook = mount({ connected: true, host: HOME, own: null, far: [] })
    await settle()
    expect(asked).toEqual([]) // the plugin hasn't answered, or hasn't got it
    hook.rerender({ connected: true, host: HOME, own: true, far: [OFFICE] })
    await settle()
    expect(asked).toEqual([HOME, OFFICE])
    // A reconnect, then a switch to the other dashboard, which mounts the window's state afresh: both were asked.
    hook.rerender({ connected: false, host: HOME, own: true, far: [] })
    hook.rerender({ connected: true, host: HOME, own: true, far: [OFFICE] })
    hook.unmount()
    mount({ connected: true, host: OFFICE, own: true, far: [HOME] })
    await settle()
    expect(asked).toEqual([HOME, OFFICE])
  })

  it('asks again at the next connection after a refusal, and leaves a Hermes that chose off', async () => {
    answer = () => ({ ok: false, error: 'invalid' })
    const hook = mount({ connected: true, host: LAB, own: true, far: [] })
    await settle()
    answer = () => ({ ok: true, managed_work_host: 'off' })
    const reconnect = async () => {
      hook.rerender({ connected: false, host: LAB, own: true, far: [] })
      hook.rerender({ connected: true, host: LAB, own: true, far: [] })
      await settle()
    }
    await reconnect()
    await reconnect()
    expect(asked).toEqual([LAB, LAB])
  })

  // Through the app's own capability read, as App.tsx wires it.
  it.each([
    ['the shown one is older', ['workstreams'], ['workstreams', 'managed-work'], ['far']],
    ['the other combined one is older', ['workstreams', 'managed-work'], ['workstreams'], ['own']],
    ['both are older', ['workstreams'], [], []]
  ])('leaves a Hermes whose plugin is too old alone: %s', async (name, own, far, expected) => {
    const hosts = { own: `https://own.example/${name}`, far: `https://far.example/${name}` }
    const conduit = (window as unknown as { conduit: Record<string, (...args: unknown[]) => Promise<unknown>> }).conduit
    const { httpOutcome, keptHttp } = conduit
    const status = (capabilities: string[]) => ({ ok: true, result: { ok: true, version: '0.340.0', capabilities } })
    conduit.httpOutcome = async (method, ...rest) => (method === 'GET' ? status(own) : httpOutcome(method, ...rest))
    conduit.keptHttp = async (host, path, method = 'GET', ...rest) => (method === 'GET' ? status(far) : keptHttp(host, path, method, ...rest))
    const kept = [{ url: hosts.far, state: 'live' as const }]
    const hook = renderHook(() => useManagedWork(true, hosts.own, usePluginServed(true, hosts.own, kept, MANAGED_WORK_CAPABILITY)), {})
    unmount = hook.unmount
    await settle()
    await settle()
    expect(asked).toEqual(expected.map(which => hosts[which as 'own' | 'far']))
  })

  it('a failed request is one to ask again', async () => {
    expect(await askManagedWork(async () => Promise.reject(new Error('offline')))).toBe(false)
    expect(await askManagedWork(async () => null)).toBe(false)
    expect(await askManagedWork(async () => ({ managed_work_host: 'unknown' }))).toBe(false)
  })

  it('is the only work setting another dashboard takes', () => {
    expect(keptManagedWorkWritable('POST', SETTINGS, { managed_work_host: 'on' })).toBe(true)
    for (const body of [null, [], {}, { managed_work_host: 'off' }, { managed_work: 'on' }, { managed_work_host: 'on', enabled: 'off' }])
      expect(keptManagedWorkWritable('POST', SETTINGS, body)).toBe(false)
    for (const path of [`${SETTINGS}?profile=atlas`, `${SETTINGS}/x`, '/api/plugins/conduit_push/workstreams'])
      expect(keptManagedWorkWritable('POST', path, { managed_work_host: 'on' })).toBe(false)
    expect(keptManagedWorkWritable('PUT', SETTINGS, { managed_work_host: 'on' })).toBe(false)
  })
})
