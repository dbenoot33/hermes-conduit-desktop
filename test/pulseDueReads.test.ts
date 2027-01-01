// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { renderHook, settle } from './hookHarness'

const reads = vi.hoisted(() => ({ paths: [] as string[] }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (_method: string, path: string) => {
      reads.paths.push(path)
      return path.includes('/feed') ? { cards: [], due: 1, home_chat_id: 'pulse' } : { enabled: true }
    }
  }
}))

import { pulseDueCount } from '../src/renderer/src/state/appBadge'
import { useKeptPulse } from '../src/renderer/src/state/keptHosts'
import { usePulse } from '../src/renderer/src/state/usePulse'
import type { KeptHost } from '../src/shared/ipc'

const kept: KeptHost[] = [{ url: 'https://far.example', state: 'live' }]
const feeds = () => reads.paths.filter(path => path.includes('/feed')).length
const pass = async (ms: number) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
  await settle()
}

/** The feed read for the app icon's number while the window is hidden (hermes-conduit-notifier issue 2086). */
describe("Pulse's due count with the window hidden", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    reads.paths = []
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    ;(window as unknown as { conduit: unknown }).conduit = {
      keptHttp: async (_url: string, path: string) => {
        reads.paths.push(path)
        return { ok: true, result: { cards: [], due: 2, home_chat_id: 'far-pulse' } }
      }
    }
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('is read each minute under Urgent and due only, on the Pulse page too, and not once it is off', async () => {
    const hook = renderHook(({ badge }: { badge: boolean }) => usePulse(true, true, badge), { badge: true })
    await settle()
    expect(feeds()).toBe(1)
    await pass(120_000)
    expect(feeds()).toBe(3)
    hook.rerender({ badge: false })
    await settle()
    const before = feeds()
    await pass(120_000)
    expect(feeds()).toBe(before)
    hook.unmount()
  })

  it("is read from the other combined dashboards, and not once it's off", async () => {
    const hook = renderHook(({ badge }: { badge: boolean }) => useKeptPulse(kept, false, badge), { badge: true })
    await settle()
    expect(pulseDueCount(hook.result().due)).toBe(2)
    await pass(60_000)
    expect(feeds()).toBe(2)
    hook.rerender({ badge: false })
    await pass(120_000)
    expect(feeds()).toBe(2)
    expect(pulseDueCount(hook.result().due)).toBe(0)
    hook.unmount()
  })
})

it('counts one Hermes saved at two addresses once', () => {
  expect(pulseDueCount([{ due: 3, homeChatId: 'a' }, { due: 3, homeChatId: 'a' }, { due: 1, homeChatId: 'b' }])).toBe(4)
  expect(pulseDueCount([{ due: 1, homeChatId: '' }, { due: 1, homeChatId: '' }])).toBe(2)
})
