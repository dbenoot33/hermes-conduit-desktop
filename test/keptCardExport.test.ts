// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PageStore } from '../src/renderer/src/state/livePages'
import { renderHook, settle } from './hookHarness'

const asked = vi.fn()
vi.mock('../src/renderer/src/gateway', async original => ({
  ...(await original<object>()),
  dashboardHttp: (host: string | null) => (method: string, path: string, body?: unknown) => asked(host, method, path, body)
}))

type Post = (method: string, path: string, body?: unknown) => Promise<unknown>
const component = '../src/renderer/src/components/LivePages.tsx'
const { useExportPost } = (await import(component)) as { useExportPost: (store: PageStore) => Post | null }
const store = (host: string | null): PageStore => ({ host, profile: 'default' })
const status = (...capabilities: string[]) => ({ version: '1', loaded_version: '1', capabilities })

afterEach(() => {
  asked.mockReset()
  vi.useRealTimers()
})

describe("a kept card's words and tables", () => {
  it("wait on the page's own dashboard saying it writes them", async () => {
    asked.mockImplementation(async (host: string | null) => (host ? status('card-pages', 'card-export') : status('card-pages')))
    const hook = renderHook(({ host }: { host: string | null }) => useExportPost(store(host)), { host: null as string | null })
    await settle()
    expect(hook.result()).toBeNull()
    hook.rerender({ host: 'https://far' })
    expect(hook.result()).toBeNull()
    await settle()
    await hook.result()!('POST', '/x', { card: 1 })
    expect(asked).toHaveBeenLastCalledWith('https://far', 'POST', '/x', { card: 1 })
    hook.unmount()
  })

  it('are asked about again after a failure, and not once the route is missing', async () => {
    vi.useFakeTimers()
    asked.mockRejectedValueOnce(new Error('away')).mockRejectedValue({ code: 404 })
    const hook = renderHook(() => useExportPost(store(null)), {})
    await vi.advanceTimersByTimeAsync(6_000)
    expect(asked).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(asked).toHaveBeenCalledTimes(2)
    expect(hook.result()).toBeNull()
    hook.unmount()
  })
})
