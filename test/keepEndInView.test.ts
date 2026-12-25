import { afterEach, describe, expect, it, vi } from 'vitest'
import { atEnd, keepEndInView } from '../src/renderer/src/state/scrollEnd'

// The scroller of the chat under the message box: its height follows the room the box leaves.
function fakeScroller(content: number, view: number) {
  const events = new EventTarget()
  const s = Object.assign(events, {
    clientWidth: 1000,
    querySelector: () => ({}),
    ownerDocument: { getSelection: () => null },
    scrollTop: content - view,
    clientHeight: view,
    scrollHeight: content
  })
  return s as unknown as HTMLElement & typeof s
}

let resized: () => void = () => {}
let watched = 0
let stopped = 0
class FakeResizeObserver {
  constructor(cb: () => void) {
    resized = cb
  }
  observe() {
    watched++
  }
  disconnect() {
    stopped++
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  watched = 0
  stopped = 0
})

describe('a chat at its end stays there when the message box takes more room (desktop#1341)', () => {
  it('scrolls to the end when the scroller gets shorter and the reader follows the chat', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    keepEndInView(s, () => true)
    // The box grew by 200px: the scroller is shorter and its scrollTop stays, leaving 200px of rows under its edge.
    s.clientHeight = 300
    resized()
    expect(s.scrollTop).toBe(s.scrollHeight)
  })

  it('leaves a reader who scrolled up where they are', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    s.scrollTop = 120
    keepEndInView(s, () => false)
    s.clientHeight = 300
    resized()
    expect(s.scrollTop).toBe(120)
  })

  it('leaves a scroller that is hidden or did not change height alone', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    s.scrollTop = 100
    keepEndInView(s, () => true)
    resized()
    expect(s.scrollTop).toBe(100)
    s.clientHeight = 0
    resized()
    expect(s.scrollTop).toBe(100)
  })

  it('settles Work reflow before a queued scroll can turn off following (#2383)', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(56000, 900)
    let pinned = true
    keepEndInView(s, () => pinned)
    s.addEventListener('scroll', () => { pinned = atEnd(s) })
    s.clientWidth -= 484
    s.scrollHeight += 14720
    s.dispatchEvent(new Event('scroll'))
    expect(pinned).toBe(true)
    const reading = s.scrollHeight - s.clientHeight - 500
    s.scrollTop = reading
    s.dispatchEvent(new Event('scroll'))
    expect(pinned).toBe(false)
    s.scrollHeight += 400
    resized()
    expect(s.scrollTop).toBe(reading)
  })

  it('follows content growth without a scroll, but not an upward scroll during growth', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    keepEndInView(s, () => true)
    s.scrollHeight = 1500
    resized()
    expect(s.scrollTop).toBe(1500)
    s.scrollTop = 800
    s.scrollHeight = 1600
    s.dispatchEvent(new Event('scroll'))
    resized()
    expect(s.scrollTop).toBe(800)
  })

  it.each([[1000, 700], [800, 500], [1000, 500]])('respects an upward scroll during reflow to %i rows px and %i viewport px', (content, height) => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    keepEndInView(s, () => true)
    s.clientWidth += 200
    s.clientHeight = height
    s.scrollHeight = content
    s.scrollTop = 100
    s.dispatchEvent(new Event('scroll'))
    resized()
    expect(s.scrollTop).toBe(100)
  })

  it('leaves a selection inside the transcript alone', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const s = fakeScroller(1000, 500)
    Object.assign(s, { ownerDocument: { getSelection: () => ({ isCollapsed: false, anchorNode: s }) }, contains: (node: Node) => node === s })
    keepEndInView(s, () => true)
    s.scrollHeight = 1300
    resized()
    expect(s.scrollTop).toBe(500)
  })

  it('watches the scroller and its rows and stops when they go away', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)
    const stop = keepEndInView(fakeScroller(1000, 500), () => true)
    expect(watched).toBe(2)
    stop()
    expect(stopped).toBe(1)
  })
})
