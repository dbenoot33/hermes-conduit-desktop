// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'

const gatewayHttp = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => gatewayHttp(...args) }
}))

const { useCardTapCapabilities } = await import('../src/renderer/src/state/cardActions')
const { askPluginStatus } = await import('../src/renderer/src/state/plugin')

const status = (loaded: string) => ({ version: loaded, loaded_version: loaded, capabilities: ['card-taps', 'card-tap-drop', 'card-state', 'board-checklists'] })

afterEach(() => gatewayHttp.mockReset())

describe("a dashboard's card tap capabilities", () => {
  it('asks once on mount, and again only when a read reports another loaded version', async () => {
    gatewayHttp.mockResolvedValue(status('0.300.0'))
    const hook = renderHook(({ connected }: { connected: boolean }) => useCardTapCapabilities(connected, 'https://a'), { connected: true })
    await settle()
    expect(gatewayHttp).toHaveBeenCalledTimes(1)
    expect(hook.result()).toEqual({ taps: true, drops: true, states: true, checklists: true, written: false, keeps: false, exports: false })
    // Another caller's read of the same version asks nothing more.
    await askPluginStatus(async () => status('0.300.0'))
    await settle()
    expect(gatewayHttp).toHaveBeenCalledTimes(1)
    // A plugin updated on the host is asked about again, once.
    gatewayHttp.mockResolvedValue(status('0.301.0'))
    await askPluginStatus(async () => status('0.301.0'))
    await settle()
    expect(gatewayHttp).toHaveBeenCalledTimes(2)
    hook.unmount()
  })

  it('asks again when an update is heard while its own read is still out', async () => {
    let answer: (body: unknown) => void = () => undefined
    gatewayHttp.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)))
    const hook = renderHook(({ connected }: { connected: boolean }) => useCardTapCapabilities(connected, 'https://a'), { connected: true })
    // Another read reports the updated plugin before this hook's own (sent earlier) answers with the old one.
    await askPluginStatus(async () => status('0.301.0'))
    gatewayHttp.mockResolvedValue(status('0.301.0'))
    answer(status('0.300.0'))
    await settle()
    expect(gatewayHttp).toHaveBeenCalledTimes(2)
    hook.unmount()
  })
})
