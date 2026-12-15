// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { STARTING_GRACE_MS, type QueuedPrompt } from '../src/renderer/src/state/chatQueue'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (id: string, starting: boolean): QueuedPrompt => ({ admissionId: id, inputId: id, text: `words ${id}`, status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false, starting })
const done = async () => {}

describe('the queue dock and a send Hermes is starting', () => {
  // The dock is TSX, which the tests' typecheck doesn't compile: loaded by path, as the other component tests are.
  let ChatQueueDock: unknown
  beforeEach(async () => {
    const path = '../src/renderer/src/components/ChatQueueDock.tsx'
    ;({ ChatQueueDock } = (await import(/* @vite-ignore */ path)) as { ChatQueueDock: unknown })
    vi.useFakeTimers()
  })
  afterEach(() => vi.useRealTimers())

  function draw() {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const show = (rows: QueuedPrompt[]) =>
      act(() => root.render(createElement(ChatQueueDock as never, { rows, chatKey: 'c', onSendNow: done, onEdit: done, onCancel: done, onDiscard: done, onResend: done })))
    const texts = () => [...host.querySelectorAll('.queue-text')].map(each => each.textContent)
    const summary = () => host.querySelector('.queue-summary')?.textContent ?? null
    return { show, texts, summary, unmount: () => act(() => root.unmount()) }
  }

  it('draws a starting row only once it has stood its moment, each row on its own clock', () => {
    const dock = draw()
    dock.show([row('a', true)])
    expect(dock.texts()).toEqual([])
    act(() => vi.advanceTimersByTime(STARTING_GRACE_MS / 2))
    // A second send halfway through doesn't push the first one's moment back.
    dock.show([row('a', true), row('b', true)])
    act(() => vi.advanceTimersByTime(STARTING_GRACE_MS / 2))
    expect(dock.texts()).toEqual(['words a'])
    act(() => vi.advanceTimersByTime(STARTING_GRACE_MS / 2))
    // Both stand now: past one waiting message the dock is its one line.
    expect(dock.summary()).toContain('2')
    dock.unmount()
  })

  it('draws a row at once when a later snapshot says it waits for real, and never one that started', () => {
    const dock = draw()
    dock.show([row('a', true)])
    dock.show([row('a', false)])
    expect(dock.texts()).toEqual(['words a'])
    dock.show([row('b', true)])
    dock.show([])
    act(() => vi.advanceTimersByTime(STARTING_GRACE_MS * 2))
    expect(dock.texts()).toEqual([])
    dock.unmount()
  })
})
