// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const read = vi.fn<() => Promise<unknown>>()
vi.mock('../src/renderer/src/gateway', () => ({ dashboardHttp: () => read }))

const { BLOCKED_POLL_MS, BLOCKED_RETRY_MS, noteBlockedTasks, useBlockedTasks } = await import('../src/renderer/src/state/blockedTasks')

const boards = (...blocked: number[]) => ({ boards: blocked.map((count, i) => ({ slug: `b${i}`, counts: { blocked: count, todo: 4 } })) })
const row = (blocked: number) => ({ slug: 'b0', name: 'b0', total: 4, current: true, blocked })

let root: Root
let count = -1
function Probe({ connected, host }: { connected: boolean; host: string }) {
  count = useBlockedTasks(connected, host)
  return null
}
const show = (host: string, connected = true) => act(async () => root.render(createElement(Probe, { connected, host })))
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  vi.useFakeTimers()
  read.mockReset()
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('the tasks waiting in Blocked', () => {
  it('counts every board, and follows them each minute', async () => {
    read.mockResolvedValueOnce(boards(1, 2)).mockResolvedValue(boards(0, 0))
    await show('https://a')
    expect(count).toBe(3)
    await pass(BLOCKED_POLL_MS)
    expect(read).toHaveBeenCalledTimes(2)
    expect(count).toBe(0)
  })

  it('keeps the last count through a failed read, and asks a dashboard with no boards less often', async () => {
    read.mockResolvedValueOnce(boards(1)).mockRejectedValue(new Error('404'))
    await show('https://b')
    await pass(BLOCKED_POLL_MS)
    expect(count).toBe(1)
    await pass(BLOCKED_POLL_MS)
    expect(read).toHaveBeenCalledTimes(2)
    await pass(BLOCKED_RETRY_MS - BLOCKED_POLL_MS)
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('never shows one dashboard’s count on another, nor an answer that comes after the switch', async () => {
    let late: (value: unknown) => void = () => {}
    read.mockReturnValueOnce(new Promise(resolve => (late = resolve))).mockResolvedValue(boards(0))
    await show('https://c')
    await show('https://d')
    await act(async () => late(boards(5)))
    expect(count).toBe(0)
    act(() => noteBlockedTasks('https://c', [row(5)]))
    expect(count).toBe(0)
  })

  it('takes the newer list Tasks read over its own slower one', async () => {
    let late: (value: unknown) => void = () => {}
    read.mockReturnValueOnce(new Promise(resolve => (late = resolve)))
    await show('https://e')
    act(() => noteBlockedTasks('https://e', [row(2)]))
    await act(async () => late(boards(0)))
    expect(count).toBe(2)
  })

  it('reads nothing while the window is hidden, and at once when it’s back', async () => {
    read.mockResolvedValue(boards(1))
    await show('https://f')
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await pass(BLOCKED_POLL_MS * 3)
    expect(read).toHaveBeenCalledTimes(1)
    visibility.mockRestore()
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(read).toHaveBeenCalledTimes(2)
  })
})
