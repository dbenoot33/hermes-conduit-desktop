// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PagesInCall, type CallingPage } from '../src/main/pagesInCall'
import { useGuestCalling } from '../src/renderer/src/state/guestCalling'

function page(id: number) {
  const on = new Map<string, (value?: unknown) => void>()
  const add = (event: string, listener: (value: never) => void) => on.set(event, listener as never)
  return { page: { id, on: add, once: add } as unknown as CallingPage, emit: (event: string, value?: unknown) => on.get(event)?.(value) }
}

describe('guest calls', () => {
  it('count while they run, and tell what was listening once as they start', () => {
    const started = vi.fn()
    const calls = new PagesInCall(started)
    const a = page(1)
    calls.note(a.page, true)
    calls.note(a.page, true)
    expect([calls.any, started.mock.calls.length]).toEqual([true, 1])
    calls.note(a.page, false)
    expect(calls.any).toBe(false)
    calls.note(a.page, true)
    expect(started).toHaveBeenCalledTimes(2)
  })

  it('end with their page, and with a reload but not a move inside it', () => {
    const calls = new PagesInCall(() => undefined)
    const a = page(1)
    calls.note(a.page, true)
    a.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(calls.any).toBe(true)
    a.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(calls.any).toBe(false)
    calls.note(a.page, true)
    a.emit('destroyed')
    expect(calls.any).toBe(false)
  })
})

describe('a guest call bar', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('reports its call from start to end, and when it closes mid-call', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const told = vi.fn()
    ;(window as unknown as { conduit: unknown }).conduit = { setGuestCalling: told }
    const Bar = ({ on }: { on: boolean }) => (useGuestCalling(on), null)
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(Bar, { on: false })))
    expect(told).not.toHaveBeenCalled()
    act(() => root.render(createElement(Bar, { on: true })))
    act(() => root.render(createElement(Bar, { on: false })))
    act(() => root.render(createElement(Bar, { on: true })))
    act(() => root.unmount())
    expect(told.mock.calls.flat()).toEqual([true, false, true, false])
  })
})
