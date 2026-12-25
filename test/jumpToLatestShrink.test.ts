// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Reports a size change only to the observers of the element that changed, as the browser does.
const observers = new Set<FakeResizeObserver>()
class FakeResizeObserver {
  watched = new Set<Element>()
  constructor(readonly changed: () => void) { observers.add(this) }
  observe(el: Element) { this.watched.add(el) }
  unobserve(el: Element) { this.watched.delete(el) }
  disconnect() { observers.delete(this) }
}
const resize = (el: Element) => act(() => observers.forEach(o => { if (o.watched.has(el)) o.changed() }))

// Imported by path: the node tsconfig this folder is checked with has no JSX.
const path = '../src/renderer/src/components/JumpToLatest.tsx'
let root: Root
let scroller: HTMLDivElement
let inner: HTMLDivElement
let height = 0

beforeEach(async () => {
  const { JumpToLatest } = (await import(/* @vite-ignore */ path)) as { JumpToLatest: (props: { scroller: { current: HTMLDivElement }; onJump: () => void }) => null }
  vi.stubGlobal('ResizeObserver', FakeResizeObserver)
  scroller = document.createElement('div')
  inner = document.createElement('div')
  inner.className = 'transcript-inner'
  const host = document.createElement('div')
  scroller.append(inner, host)
  document.body.append(scroller)
  height = 2000
  Object.defineProperties(scroller, { scrollHeight: { get: () => height }, clientHeight: { get: () => 300 } })
  root = createRoot(host)
  act(() => root.render(createElement(JumpToLatest, { scroller: { current: scroller }, onJump: () => {} })))
})

afterEach(() => {
  act(() => root.unmount())
  scroller.remove()
  observers.clear()
  vi.unstubAllGlobals()
})

describe('jump to latest', () => {
  it('goes when the chat empties under a reader at its top', () => {
    expect(scroller.querySelector('.jump-latest')).not.toBeNull()
    // A revert from the first message: the rows go, the scroller keeps its size and scrollTop stays 0, so nothing scrolls.
    height = 300
    resize(inner)
    expect(scroller.querySelector('.jump-latest')).toBeNull()
  })

  it('does not flash when content grows under a reader who is following', () => {
    height = 300
    resize(inner)
    // A new block: its size is reported here before the chat has scrolled to the new end.
    height = 700
    resize(inner)
    expect(scroller.querySelector('.jump-latest')).toBeNull()
  })
})
