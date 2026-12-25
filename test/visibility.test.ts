import { afterEach, describe, expect, it, vi } from 'vitest'
import { AWAY_READ_GAP_MS, CHANGE_READ_GAP_MS, everyWhileVisible, readOnChanges } from '../src/renderer/src/state/visibility'

function fakeDocument(state: DocumentVisibilityState) {
  const listeners = new Set<() => void>()
  return {
    visibilityState: state,
    addEventListener: (_: string, l: () => void) => listeners.add(l),
    removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    set(next: DocumentVisibilityState) {
      this.visibilityState = next
      for (const l of listeners) l()
    },
    listeners
  }
}

describe('timed reads while the window shows', () => {
  afterEach(() => vi.useRealTimers())

  it('skips ticks while hidden and reads at once when shown again', () => {
    vi.useFakeTimers()
    const doc = fakeDocument('visible')
    const read = vi.fn()
    const stop = everyWhileVisible(read, 1000, doc as unknown as Document)
    vi.advanceTimersByTime(2000)
    expect(read).toHaveBeenCalledTimes(2)
    doc.set('hidden')
    vi.advanceTimersByTime(5000)
    expect(read).toHaveBeenCalledTimes(2)
    doc.set('visible')
    expect(read).toHaveBeenCalledTimes(3)
    stop()
    vi.advanceTimersByTime(5000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(doc.listeners.size).toBe(0)
  })
})

describe('reads asked for by change events (issue 2102)', () => {
  afterEach(() => vi.useRealTimers())

  function fakeWindow(doc: ReturnType<typeof fakeDocument> & { focused: boolean }) {
    const listeners = new Set<() => void>()
    return {
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
      focus(next: boolean) {
        doc.focused = next
        if (next) for (const l of listeners) l()
      },
      listeners
    }
  }
  function setup(state: DocumentVisibilityState = 'visible', focused = true) {
    // `performance.now` is deliberately not faked: the read takes the clock it is given.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const doc = Object.assign(fakeDocument(state), { focused, hasFocus: () => doc.focused })
    const win = fakeWindow(doc)
    const read = vi.fn()
    const reads = readOnChanges(read, 400, doc as unknown as Document, win as unknown as Window, () => Date.now())
    return { doc, win, read, reads }
  }

  it('reads after the delay, then at most once a gap while changes keep coming', () => {
    const { read, reads } = setup()
    reads.changed()
    vi.advanceTimersByTime(399)
    expect(read).toHaveBeenCalledTimes(0)
    vi.advanceTimersByTime(1)
    expect(read).toHaveBeenCalledTimes(1)
    // An event every 100 ms for 10 s: never one read each, never held back past the gap.
    for (let t = 0; t < 100; t++) {
      reads.changed()
      vi.advanceTimersByTime(100)
    }
    expect(read.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(read.mock.calls.length).toBeLessThanOrEqual(1 + Math.ceil(10_000 / CHANGE_READ_GAP_MS))
    reads.stop()
  })

  it('reads every 30 s at most while the window is behind another or hidden, and at once on its return', () => {
    const { doc, win, read, reads } = setup('visible', false)
    reads.changed()
    vi.advanceTimersByTime(400)
    expect(read).toHaveBeenCalledTimes(1)
    for (let t = 0; t < 100; t++) {
      reads.changed()
      vi.advanceTimersByTime(100)
    }
    expect(read).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(AWAY_READ_GAP_MS)
    expect(read).toHaveBeenCalledTimes(2)
    // Hidden, then back to the front with a change unread.
    doc.set('hidden')
    reads.changed()
    vi.advanceTimersByTime(5000)
    expect(read).toHaveBeenCalledTimes(2)
    doc.set('visible')
    win.focus(true)
    vi.advanceTimersByTime(0)
    expect(read).toHaveBeenCalledTimes(3)
    // Nothing unread: coming back reads nothing.
    win.focus(false)
    win.focus(true)
    vi.advanceTimersByTime(60_000)
    expect(read).toHaveBeenCalledTimes(3)
    reads.stop()
    expect(doc.listeners.size).toBe(0)
    expect(win.listeners.size).toBe(0)
  })

  it('reads a change at once on return even right after a background read', () => {
    const { win, read, reads } = setup('visible', false)
    reads.changed()
    vi.advanceTimersByTime(400)
    expect(read).toHaveBeenCalledTimes(1)
    reads.changed()
    vi.advanceTimersByTime(1000)
    win.focus(true)
    vi.advanceTimersByTime(0)
    expect(read).toHaveBeenCalledTimes(2)
    reads.stop()
  })

  it('keeps a returned change unread when focus is lost before its read runs, then waits the away gap', () => {
    const { doc, win, read, reads } = setup('visible', false)
    reads.changed()
    vi.advanceTimersByTime(400)
    expect(read).toHaveBeenCalledTimes(1)
    reads.changed()
    vi.advanceTimersByTime(1000)
    win.focus(true)
    win.focus(false)
    vi.advanceTimersByTime(0)
    expect(read).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(AWAY_READ_GAP_MS - 1001)
    expect(read).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(read).toHaveBeenCalledTimes(2)
    reads.stop()
    expect(doc.listeners.size).toBe(0)
    expect(win.listeners.size).toBe(0)
  })

  it('stop drops a read that was waiting, and later changes read nothing', () => {
    const { read, reads } = setup()
    reads.changed()
    reads.stop()
    reads.changed()
    vi.advanceTimersByTime(60_000)
    expect(read).not.toHaveBeenCalled()
  })
})
