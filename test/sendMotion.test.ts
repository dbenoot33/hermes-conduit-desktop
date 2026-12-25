// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { atEnd, keepEndInView } from '../src/renderer/src/state/scrollEnd'
import { EndFollower, GLIDE_FROM, GLIDE_MS, THREAD_SNAP, cutOffPath, glideEase, threadPath } from '../src/renderer/src/state/sendMotion'
import { addPendingUser, emptyTranscript, type TranscriptItem, type TranscriptState } from '../src/renderer/src/state/transcript'

let clock = 0
let frames: FrameRequestCallback[] = []
let still = false
const realMatchMedia = window.matchMedia
/** Draws every frame of `ms`, 60 a second. */
const run = (ms: number) => {
  for (const end = clock + ms; clock < end; ) {
    clock += 1000 / 60
    for (const cb of frames.splice(0)) cb(clock)
  }
}

beforeEach(() => {
  clock = 1000
  frames = []
  still = false
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => {
    frames = []
  })
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  window.matchMedia = ((query: string) => ({ matches: still && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  window.matchMedia = realMatchMedia
})

/** A chat's scroller, `content` tall in a `view`: happy-dom lays nothing out. */
function scrollerOf(content: number, view = 500) {
  const el = document.createElement('div')
  const size = { content, view, top: content - view }
  Object.defineProperties(el, {
    scrollHeight: { get: () => size.content },
    clientHeight: { get: () => size.view },
    scrollTop: { get: () => size.top, set: (top: number) => (size.top = Math.max(0, Math.min(size.content - size.view, top))) }
  })
  return { el, size, fromEnd: () => size.content - size.view - size.top }
}

describe('a sent message’s glide', () => {
  it('eases to the end, and its reader counts as there meanwhile', () => {
    const { el, size, fromEnd } = scrollerOf(2000)
    const follower = new EndFollower(el, () => true)
    size.content += 90
    follower.follow(true)
    expect(fromEnd()).toBe(90)
    expect(atEnd(el)).toBe(true)
    let last = 90
    for (let i = 0; i < 10; i++) {
      run(17)
      expect(fromEnd()).toBeLessThan(last)
      last = fromEnd()
    }
    run(GLIDE_MS)
    expect(fromEnd()).toBe(0)
  })

  it('takes in what arrives under the message without a jump', () => {
    const { el, size } = scrollerOf(2000)
    const follower = new EndFollower(el, () => true)
    size.content += 90
    follower.follow(true)
    run(150)
    const before = size.top
    size.content += 60
    follower.follow(true)
    expect(Math.abs(size.top - before)).toBeLessThan(2)
    run(GLIDE_MS + 20)
    expect(size.top).toBe(size.content - size.view)
  })

  it('starts close by when the reader was far up, and moves at once for anything else', () => {
    const { el, size, fromEnd } = scrollerOf(9000)
    const follower = new EndFollower(el, () => true)
    size.top = 100
    follower.follow(true)
    expect(fromEnd()).toBe(GLIDE_FROM)
    follower.stop()
    size.top = 100
    follower.follow()
    expect(fromEnd()).toBe(0)
  })

  it('gives the chat to a reader who scrolls up, and to a jump elsewhere', () => {
    const { el, size, fromEnd } = scrollerOf(2000)
    let following = true
    const follower = new EndFollower(el, () => following)
    size.content += 90
    follower.follow(true)
    run(50)
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: -40 }))
    const left = fromEnd()
    run(GLIDE_MS)
    expect(left).toBeGreaterThan(20)
    expect(fromEnd()).toBe(left)

    follower.follow(true)
    run(50)
    following = false
    const jumped = fromEnd()
    run(GLIDE_MS)
    expect(fromEnd()).toBe(jumped)
  })

  it('isn’t cut short by the chat’s own follow of a box or a row that changes size', () => {
    let resized = () => {}
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { resized = cb } observe() {} disconnect() {} })
    const { el, size, fromEnd } = scrollerOf(2000)
    keepEndInView(el, () => true)
    const follower = new EndFollower(el, () => true)
    size.content += 90
    follower.follow(true)
    resized()
    expect(fromEnd()).toBe(90)
    run(GLIDE_MS + 20)
    size.content += 40
    resized()
    expect(fromEnd()).toBe(0)
  })

  it('doesn’t travel under Reduce Motion', () => {
    still = true
    const { el, size, fromEnd } = scrollerOf(2000)
    const follower = new EndFollower(el, () => true)
    size.content += 90
    follower.follow(true)
    expect(fromEnd()).toBe(0)
    expect(atEnd(el)).toBe(true)
  })
})

describe('the thread', () => {
  const at = (gap: number) => ({ left: 700, right: 900, bottom: 500 - gap, floor: 490, box: 500 })
  /** The width of the thread's narrowest point: its middle, between the two curves. */
  const waist = (gap: number) => {
    const n = threadPath(at(gap), null)!.match(/-?[\d.]+/g)!.map(Number)
    // M x y, C to the left of the middle (n[6]), S, L, C to the right of it (n[18]).
    return n[18]! - n[6]!
  }
  it('thins as the bubble leaves, then its ends melt away', () => {
    expect(waist(4)).toBeGreaterThan(waist(20))
    expect(waist(20)).toBeGreaterThan(waist(THREAD_SNAP))
    expect(threadPath(at(60), 0)!.match(/Z/g)).toHaveLength(2)
    expect(threadPath(at(60), 1)).toBeNull()
  })
  it('isn’t drawn from a bubble still behind the box, or too small to hang one from', () => {
    expect(threadPath(at(-10), null)).toBeNull()
    expect(threadPath({ ...at(10), left: 880 }, null)).toBeNull()
  })
  it('carries the bubble on past the edge the rows are cut off at', () => {
    expect(cutOffPath(at(2))).not.toBeNull()
    expect(cutOffPath(at(30))).toBeNull()
  })
  it('eases without overshooting', () => {
    const steps = Array.from({ length: 101 }, (_, i) => glideEase(i / 100))
    expect(steps[0]).toBe(0)
    expect(steps[100]).toBe(1)
    steps.reduce((a, b) => (expect(b).toBeGreaterThanOrEqual(a), b))
  })
})

describe('a thread’s life', () => {
  /** A chat whose message box is at 500 and whose sent bubble ends `gap` above it once the chat is at its end. */
  function paneOf(gap: number, dock = 0) {
    const pane = document.createElement('main')
    pane.className = 'chat'
    const box = document.createElement('div')
    box.className = 'composer'
    const bubble = document.createElement('div')
    const { el, size, fromEnd } = scrollerOf(2000)
    el.append(bubble)
    pane.append(el, box)
    document.body.append(pane)
    const opened = { dock }
    const rect = (top: () => number, height: number) => () => ({ left: 100, right: 700, width: 600, height, top: top(), bottom: top() + height }) as DOMRect
    pane.getBoundingClientRect = rect(() => 0, 600)
    box.getBoundingClientRect = rect(() => 500, 80)
    el.getBoundingClientRect = rect(() => -opened.dock, 490)
    bubble.getBoundingClientRect = rect(() => 500 - gap - 40 + fromEnd(), 40)
    const follower = new EndFollower(el, () => true)
    const send = (threads = true) => {
      size.content += 90
      follower.sent(() => bubble, threads)
      follower.follow(true)
    }
    return { pane, opened, send, threads: () => pane.querySelectorAll('.sent-thread').length }
  }
  afterEach(() => document.body.replaceChildren())

  it.each([55, 20])('ends, and asks for no more frames, with the message %i px over the box', gap => {
    const { send, threads } = paneOf(gap)
    send()
    run(60)
    expect(threads()).toBe(1)
    run(GLIDE_MS + 300)
    expect(threads()).toBe(0)
    expect(frames).toHaveLength(0)
  })

  it('is cut by a dock that opens under the chat, and isn’t drawn over one already there', () => {
    const { send, opened, threads } = paneOf(20)
    send()
    run(60)
    opened.dock = 60
    run(200)
    expect(threads()).toBe(0)
    document.body.replaceChildren()
    const docked = paneOf(20, 60)
    docked.send()
    run(60)
    expect(docked.threads()).toBe(0)
  })

  it('isn’t drawn for a message on its way to the queue', () => {
    const { send, threads } = paneOf(55)
    send(false)
    run(60)
    expect(threads()).toBe(0)
  })
})

describe('sending from a chat', () => {
  const tops = new WeakMap<Element, number>()
  const kept = ['scrollHeight', 'clientHeight', 'scrollTop'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const)
  let Transcript: Parameters<typeof createElement>[0]
  let root: Root | null = null
  const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (target, key: string) => (key in target ? target[key] : () => () => {}) })
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 2000 })
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 500 })
    Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
      configurable: true,
      get(this: Element) {
        return tops.get(this) ?? 0
      },
      set(this: Element, value: number) {
        tops.set(this, Math.max(0, Math.min(1500, value)))
      }
    })
    Transcript ??= ((await import(/* @vite-ignore */ transcriptPath)) as { Transcript: typeof Transcript }).Transcript
    const host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })
  afterEach(() => {
    act(() => root?.unmount())
    for (const [name, was] of kept) was ? Object.defineProperty(HTMLElement.prototype, name, was) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
    document.body.replaceChildren()
  })
  const rows = (count: number): TranscriptState => ({
    ...emptyTranscript,
    items: Array.from({ length: count }, (_, i) => ({ key: `row-${i}`, kind: 'user', text: `message ${i}` }) as unknown as TranscriptItem)
  })
  const show = (state: TranscriptState, chatId = 'a') => act(() => root!.render(createElement(Transcript as never, { state, loading: false, error: null, chatId, keepsPlace: () => true })))
  const scroller = () => document.querySelector<HTMLElement>('.transcript')!
  const readUpTo = (top: number) =>
    act(() => {
      scroller().scrollTop = top
      scroller().dispatchEvent(new Event('scroll'))
    })

  it('takes a reader who scrolled up to the message they sent', () => {
    show(rows(12))
    readUpTo(300)
    show(addPendingUser(rows(12), 'sent from up here', [], 'sent-1'))
    act(() => run(GLIDE_MS + 50))
    expect(scroller().scrollTop).toBe(1500)
  })

  it('leaves them there for someone else’s message', () => {
    show(rows(12))
    readUpTo(300)
    show(rows(13))
    act(() => run(GLIDE_MS + 50))
    expect(scroller().scrollTop).toBe(300)
  })

  it('doesn’t take them back twice for one message, or for a chat opened with one on its way', () => {
    const sent = addPendingUser(rows(12), 'sent', [], 'sent-2')
    show(rows(12))
    show(sent)
    act(() => run(GLIDE_MS + 50))
    readUpTo(300)
    show({ ...sent, running: true })
    act(() => run(GLIDE_MS + 50))
    expect(scroller().scrollTop).toBe(300)
    // Another tab and back: the chat opens where it was left.
    show(rows(12), 'b')
    show(sent)
    act(() => run(GLIDE_MS + 50))
    expect(scroller().scrollTop).toBe(300)
  })

  it('keeps the room for a message’s actions while it sends', () => {
    show(addPendingUser(rows(2), 'sent', [], 'sent-3'))
    const row = document.querySelector('.user.pending')!
    expect(row.querySelector('.message-actions')?.getAttribute('aria-hidden')).toBe('true')
    expect(row.querySelector('.message-actions button')).toBeNull()
  })
})
