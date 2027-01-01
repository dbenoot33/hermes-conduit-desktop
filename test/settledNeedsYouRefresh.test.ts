// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { renderHook, settle } from './hookHarness'
import type { GatewayEventMessage } from '../src/shared/ipc'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: (...args: unknown[]) => http(...args) } }))

import { WAITING_CHANGED } from '../src/renderer/src/state/lockAnswer'
import { resetNeedsYou } from '../src/renderer/src/state/needsYou'
import { useWaiting } from '../src/renderer/src/state/useNeedsYou'

const approval = (id: string, session = 'live-a') => ({ id, kind: 'approval', session_ids: [session], title: 'Chat', summary: 'Approve command', questions: 0, at: 10 })
const question = (id: string) => ({ id, kind: 'question', session_ids: ['live-q'], title: 'Chat', summary: 'Choose', questions: 1, at: 10 })
const listed = (...waiting: unknown[]) => ({ ok: true, waiting })
const deferred = () => {
  let resolve!: (body: unknown) => void
  const promise = new Promise<unknown>(r => { resolve = r })
  return { promise, resolve }
}
let listener: (event: GatewayEventMessage) => void

const event = async (type: string, replayed = false) => {
  await act(async () => listener({ type, session_id: 'live-a', payload: { prompt_id: 'exact-a' }, replayed }))
  await settle()
}
const changed = async () => {
  await act(async () => void window.dispatchEvent(new Event(WAITING_CHANGED)))
  await settle()
}
const rowIds = (hook: { result(): { rows: { id: string }[] } }) => hook.result().rows.map(row => row.id).sort()

beforeEach(() => {
  resetNeedsYou()
  vi.useFakeTimers()
  http.mockReset()
  ;(window as unknown as { conduit: unknown }).conduit = {
    onEvent: (fn: typeof listener) => { listener = fn; return () => undefined },
    onChatGone: () => () => undefined
  }
})
afterEach(() => vi.useRealTimers())

describe('Needs you after an approval or question settles', () => {
  it('reads on live approval and clarify settlement without waiting for the next turn or poll', async () => {
    http.mockResolvedValue(listed(approval('a')))
    const hook = renderHook(() => useWaiting(true, ['alpha']), undefined)
    await settle()
    expect(rowIds(hook)).toEqual(['a'])
    http.mockResolvedValue(listed())
    await event('approval.settled')
    expect(http.mock.calls.length).toBe(2)
    expect(rowIds(hook)).toEqual([])
    http.mockResolvedValue(listed(question('q')))
    await event('clarify.settled')
    expect(http.mock.calls.length).toBe(3)
    expect(rowIds(hook)).toEqual(['q'])
    hook.unmount()
  })

  it('does not read for replayed settlements or unrelated events', async () => {
    http.mockResolvedValue(listed(approval('a')))
    const hook = renderHook(() => useWaiting(true, ['alpha']), undefined)
    await settle()
    await event('approval.settled', true)
    await event('clarify.settled', true)
    await event('approval.request')
    await event('tool.complete')
    expect(http.mock.calls.length).toBe(1)
    expect(rowIds(hook)).toEqual(['a'])
    hook.unmount()
  })

  it('keeps a pending approval when the list cannot be read', async () => {
    http.mockResolvedValue(listed(approval('a')))
    const hook = renderHook(() => useWaiting(true, ['alpha']), undefined)
    await settle()
    http.mockRejectedValue(new Error('503'))
    await changed()
    expect(rowIds(hook)).toEqual(['a'])
    hook.unmount()
  })

  it('preserves the next approval in the same session and prevents an older response from resurrecting the old one', async () => {
    http.mockResolvedValue(listed(approval('a')))
    const hook = renderHook(() => useWaiting(true, ['alpha']), undefined)
    await settle()
    const old = deferred()
    http.mockImplementationOnce(() => old.promise)
    await changed()
    http.mockResolvedValue(listed(approval('replacement')))
    await event('approval.settled')
    expect(rowIds(hook)).toEqual(['replacement'])
    await act(async () => old.resolve(listed(approval('a'))))
    await settle()
    expect(rowIds(hook)).toEqual(['replacement'])
    hook.unmount()
  })
})
