// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AWAY_READ_GAP_MS, CHANGE_READ_GAP_MS } from '../src/renderer/src/state/visibility'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { rpc: vi.fn(), http: (...args: unknown[]) => http(...args) }
}))

afterEach(() => {
  delete (window as unknown as { conduit?: unknown }).conduit
  http.mockReset()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** A bot's Work panel, read again on its three change events (issue 2102). */
async function mount(focused: boolean) {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
  let event: (event: { type: string }) => void = () => undefined
  ;(window as unknown as { conduit: unknown }).conduit = { onEvent: (fn: typeof event) => { event = fn; return () => undefined } }
  http.mockResolvedValue({ work: [] })
  const { useWork } = await import('../src/renderer/src/state/useWork')
  function Probe() {
    useWork('atlas', true, false)
    return null
  }
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Probe)))
  expect(http).toHaveBeenCalledTimes(1)
  return {
    root,
    async emit(type: string, ms: number) {
      await act(async () => {
        event({ type })
        await vi.advanceTimersByTimeAsync(ms)
      })
    }
  }
}

describe("a bot's Work read on changes", () => {
  it('never shows a previous bot’s read error on the first render after a switch', async () => {
    const { useWork } = await import('../src/renderer/src/state/useWork')
    ;(window as unknown as { conduit: unknown }).conduit = { onEvent: () => () => undefined }
    http.mockRejectedValueOnce(new Error('Atlas is down')).mockRejectedValueOnce(new Error('Luna is down'))
    const seen: [string, string | null][] = []
    function Probe({ name }: { name: string }) {
      seen.push([name, useWork(name, true, false).error])
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe, { name: 'atlas' })))
      expect(seen.at(-1)).toEqual(['atlas', 'Atlas is down'])
      await act(async () => root.render(createElement(Probe, { name: 'luna' })))
      expect(seen).not.toContainEqual(['luna', 'Atlas is down'])
      expect(seen.at(-1)).toEqual(['luna', 'Luna is down'])
    } finally {
      act(() => root.unmount())
    }
  })

  it('drops a read error once the plugin has no work to read', async () => {
    const { useWork } = await import('../src/renderer/src/state/useWork')
    ;(window as unknown as { conduit: unknown }).conduit = { onEvent: () => () => undefined }
    http.mockRejectedValueOnce(new Error('Atlas is down')).mockRejectedValueOnce(Object.assign(new Error('Not found'), { code: 404 }))
    let work!: ReturnType<typeof useWork>
    function Probe() {
      work = useWork('atlas', true, false)
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe)))
      expect(work.error).toBe('Atlas is down')
      await act(async () => { await work.reload() })
      expect(work.error).toBeNull()
    } finally {
      act(() => root.unmount())
    }
  })

  it('never shows a previous bot’s checklist on the first render after following a link', async () => {
    const { useWork } = await import('../src/renderer/src/state/useWork')
    ;(window as unknown as { conduit: unknown }).conduit = { onEvent: () => () => undefined }
    const answer = (step: string) => ({ work: [{ ref: 'W1', session_id: 'same', checklist: [{ step, state: 'doing' }] }] })
    http.mockResolvedValueOnce(answer('Atlas task')).mockResolvedValueOnce(answer('Luna task'))
    const seen: (string | undefined)[] = []
    function Probe({ name }: { name: string }) {
      const work = useWork(name, true, false)
      seen.push(work.snapshot?.items[0]?.checklist[0]?.text)
      return null
    }
    const root = createRoot(document.createElement('div'))
    try {
      await act(async () => root.render(createElement(Probe, { name: 'atlas' })))
      expect(seen.at(-1)).toBe('Atlas task')
      seen.length = 0
      await act(async () => root.render(createElement(Probe, { name: 'luna' })))
      expect(seen).not.toContain('Atlas task')
      expect(seen.at(-1)).toBe('Luna task')
    } finally {
      act(() => root.unmount())
    }
  })

  it('reads after each of its events, at most once a gap', async () => {
    const probe = await mount(true)
    try {
      await probe.emit('message.complete', 799)
      expect(http).toHaveBeenCalledTimes(1)
      await probe.emit('sessions.changed', 1)
      expect(http).toHaveBeenCalledTimes(2)
      await probe.emit('approval.request', CHANGE_READ_GAP_MS)
      expect(http).toHaveBeenCalledTimes(3)
      // A subscribed event inside the gap waits out the rest of it, not read early.
      await probe.emit('message.complete', 1000)
      expect(http).toHaveBeenCalledTimes(3)
      await probe.emit('approval.request', CHANGE_READ_GAP_MS - 1000)
      expect(http).toHaveBeenCalledTimes(4)
      // An event it doesn't subscribe to reads nothing.
      await probe.emit('session.title', CHANGE_READ_GAP_MS)
      expect(http).toHaveBeenCalledTimes(4)
    } finally {
      act(() => probe.root.unmount())
    }
  })

  it('reads every 30 s at most while the window is in the background', async () => {
    const probe = await mount(false)
    try {
      await probe.emit('message.complete', 800)
      expect(http).toHaveBeenCalledTimes(2)
      await probe.emit('message.complete', AWAY_READ_GAP_MS - 1000)
      expect(http).toHaveBeenCalledTimes(2)
      await probe.emit('message.complete', 1000)
      expect(http).toHaveBeenCalledTimes(3)
    } finally {
      act(() => probe.root.unmount())
    }
  })
})
