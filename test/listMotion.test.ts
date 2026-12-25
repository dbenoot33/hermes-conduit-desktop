// @vitest-environment happy-dom
import { act, createElement, useRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIST_MOVE_MS, useListMotion } from '../src/renderer/src/state/listMotion'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Started = { target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions; cancelled: boolean; onfinish: (() => void) | null; progress: number }
let started: Started[] = []
let still = false
const realAnimate = Element.prototype.animate
const realRect = Element.prototype.getBoundingClientRect
const realClientRects = Element.prototype.getClientRects
/** A list kept but hidden lays nothing out. */
let hidden = false
const realMatchMedia = window.matchMedia

/** happy-dom lays nothing out: a row sits 10px below the row before it, in a lane 100px right of the lane before. */
function rect(this: Element): DOMRect {
  let top = 0
  let left = 0
  if (this instanceof HTMLElement && this.dataset.motionKey) {
    const siblings = [...(this.parentElement?.children ?? [])].filter(el => (el as HTMLElement).dataset.motionKey)
    // A lane scrolled by itself shows its rows that much higher.
    top = siblings.indexOf(this) * 10 - (this.parentElement?.scrollTop ?? 0)
    left = Number(this.parentElement?.getAttribute('data-lane') ?? 0) * 100
  }
  return { width: 80, height: 10, x: left, y: top, top, left, right: left + 80, bottom: top + 10, toJSON() {} } as DOMRect
}

beforeEach(() => {
  vi.useFakeTimers()
  started = []
  still = false
  hidden = false
  Element.prototype.getBoundingClientRect = rect
  Element.prototype.getClientRects = function (this: Element) {
    return (hidden ? [] : [rect.call(this)]) as unknown as DOMRectList
  }
  Element.prototype.animate = function (this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
    const fake: Started = { target: this, keyframes, options, cancelled: false, onfinish: null, progress: 0 }
    started.push(fake)
    return {
      ...fake,
      effect: { getComputedTiming: () => ({ progress: fake.progress }) },
      cancel: () => (fake.cancelled = true),
      set onfinish(f: (() => void) | null) {
        fake.onfinish = f
      }
    } as unknown as Animation
  } as typeof Element.prototype.animate
  window.matchMedia = ((query: string) => ({
    matches: still && query.includes('reduce'),
    media: query,
    addEventListener() {},
    removeEventListener() {}
  })) as unknown as typeof window.matchMedia
})

const mounted: { root: Root; host: HTMLElement }[] = []
afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    act(() => root.unmount())
    host.remove()
  }
  Element.prototype.animate = realAnimate
  Element.prototype.getBoundingClientRect = realRect
  Element.prototype.getClientRects = realClientRects
  window.matchMedia = realMatchMedia
  vi.useRealTimers()
})

type Lanes = string[][]
function List({ lanes, enter, exit }: { lanes: Lanes; enter?: boolean; exit?: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  useListMotion(box, { enter, exit })
  return createElement(
    'div',
    { ref: box },
    lanes.map((keys, lane) =>
      createElement(
        'div',
        { key: lane, 'data-lane': lane },
        keys.map(key => createElement('div', { key, 'data-motion-key': key }, key))
      )
    )
  )
}

function mount(lanes: Lanes, options: { enter?: boolean; exit?: boolean } = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted.push({ root, host })
  const draw = (next: Lanes) => act(() => root.render(createElement(List, { lanes: next, ...options })))
  draw(lanes)
  return { host, draw }
}

const moveOf = (key: string) => started.find(s => s.target.getAttribute('data-motion-key') === key && !s.cancelled)

describe('useListMotion', () => {
  it('draws the first time still', () => {
    mount([['a', 'b', 'c']], { enter: true })
    expect(started).toEqual([])
  })

  it('glides rows that moved from where they were to their new place', () => {
    const { draw } = mount([['a', 'b', 'c']])
    draw([['c', 'a', 'b']])
    expect(moveOf('c')?.keyframes).toEqual([{ translate: '0px 20px' }, { translate: '0 0' }])
    expect(moveOf('a')?.keyframes).toEqual([{ translate: '0px -10px' }, { translate: '0 0' }])
    expect(moveOf('a')?.options.duration).toBe(LIST_MOVE_MS)
  })

  it('leaves rows that stayed where they were', () => {
    const { draw } = mount([['a', 'b', 'c']])
    draw([['b', 'a', 'c']])
    expect(moveOf('c')).toBeUndefined()
    expect(started).toHaveLength(2)
  })

  it('glides a card to another lane', () => {
    const { draw } = mount([['a', 'b'], ['c']])
    draw([['a'], ['c', 'b']])
    expect(moveOf('b')?.keyframes[0]).toEqual({ translate: '-100px 0px' })
  })

  it('moves nothing under Reduce Motion', () => {
    still = true
    const { draw } = mount([['a', 'b', 'c']], { enter: true, exit: true })
    draw([['c', 'd']])
    expect(started).toEqual([])
    expect(document.querySelectorAll('[aria-hidden="true"]')).toHaveLength(0)
  })

  it('fades a new row in only when asked to', () => {
    const plain = mount([['a']])
    plain.draw([['b', 'a']])
    expect(moveOf('b')).toBeUndefined()
    started = []
    const entering = mount([['a']], { enter: true })
    entering.draw([['b', 'a']])
    expect(moveOf('b')?.keyframes[0]).toMatchObject({ opacity: 0 })
  })

  it('fades a removed row out from a copy where it was, then takes the copy away', () => {
    const { host, draw } = mount([['a', 'b', 'c']], { exit: true })
    draw([['a', 'c']])
    const ghost = host.querySelector<HTMLElement>('[aria-hidden="true"]')
    expect(ghost?.textContent).toBe('b')
    expect(ghost?.style.top).toBe('10px')
    expect(ghost?.hasAttribute('data-motion-key')).toBe(false)
    // c closes the gap.
    expect(moveOf('c')?.keyframes[0]).toEqual({ translate: '0px 10px' })
    act(() => vi.advanceTimersByTime(LIST_MOVE_MS + 200))
    expect(host.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('starts still when a list kept hidden shows again', () => {
    const { draw } = mount([['a', 'b', 'c']])
    hidden = true
    draw([['c', 'a', 'b']])
    hidden = false
    draw([['c', 'a', 'b']])
    expect(started).toEqual([])
    draw([['a', 'c', 'b']])
    expect(moveOf('a')?.keyframes[0]).toEqual({ translate: '0px 10px' })
  })

  it('starts a removed row’s copy where its move had it (desktop#885)', () => {
    const { host, draw } = mount([['a', 'b', 'c']], { exit: true })
    draw([['c', 'a', 'b']])
    // c is halfway up from 20px below; then it's answered and goes.
    moveOf('c')!.progress = 0.5
    draw([['a', 'b']])
    const ghost = host.querySelector<HTMLElement>('[aria-hidden="true"]')!
    expect(ghost.textContent).toBe('c')
    expect(ghost.style.top).toBe('10px')
    started = []
    // A row fading in, a quarter of the way, goes from where its fade had it.
    const entering = mount([['a']], { enter: true, exit: true })
    entering.draw([['b', 'a']])
    moveOf('b')!.progress = 0.25
    entering.draw([['a']])
    const copy = entering.host.querySelector<HTMLElement>('[aria-hidden="true"]')!
    expect(copy.style.top).toBe('-3px')
    expect(started.at(-1)!.keyframes[0]).toMatchObject({ opacity: 0.25 })
  })

  it('moves nothing when a lane scrolls by itself between draws', () => {
    const { host, draw } = mount([['a', 'b', 'c'], ['d']])
    const lane = host.querySelector<HTMLElement>('[data-lane="0"]')!
    lane.scrollTop = 10
    expect(lane.scrollTop).toBe(10)
    draw([['a', 'b', 'c'], ['d']])
    expect(started).toEqual([])
  })

  it('glides a card out of a scrolled lane from where it was seen', () => {
    const { host, draw } = mount([['a', 'b', 'c'], ['d']])
    host.querySelector<HTMLElement>('[data-lane="0"]')!.scrollTop = 10
    draw([['a', 'b', 'c'], ['d']])
    // c was seen 10px down lane 0 (20 less the lane's 10 of scroll); it lands under d in lane 1.
    draw([['a', 'b'], ['d', 'c']])
    expect(moveOf('c')?.keyframes[0]).toEqual({ translate: '-100px 0px' })
  })

  it('takes its ghosts away when the list goes before they finish (desktop#885)', () => {
    const { host, draw } = mount([['a', 'b']], { exit: true })
    draw([['a']])
    expect(host.querySelector('[aria-hidden="true"]')).not.toBeNull()
    const entry = mounted.pop()!
    act(() => entry.root.unmount())
    expect(vi.getTimerCount()).toBe(0)
    entry.host.remove()
  })

  it('gives the list its own position back once the last ghost goes', () => {
    const { host, draw } = mount([['a', 'b', 'c']], { exit: true })
    const box = host.firstElementChild as HTMLElement
    draw([['a', 'c']])
    expect(box.style.position).toBe('relative')
    act(() => vi.advanceTimersByTime(LIST_MOVE_MS + 200))
    expect(box.style.position).toBe('')
  })

  it('leaves a list inside a row to itself, which moves its own rows and no others', () => {
    function Kids({ keys }: { keys: string[] }) {
      const box = useRef<HTMLDivElement>(null)
      useListMotion(box, { enter: true })
      return createElement('div', { ref: box }, keys.map(key => createElement('div', { key, 'data-motion-key': key }, key)))
    }
    function Outer({ kids }: { kids: string[] }) {
      const box = useRef<HTMLDivElement>(null)
      useListMotion(box, { enter: true })
      return createElement('div', { ref: box }, createElement('div', { 'data-motion-key': 'bot' }, createElement(Kids, { keys: kids })))
    }
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    mounted.push({ root, host })
    act(() => root.render(createElement(Outer, { kids: ['a', 'b'] })))
    act(() => root.render(createElement(Outer, { kids: ['b', 'a', 'c'] })))
    // Once each: the outer list plays none of them again.
    expect(started.map(s => (s.target as HTMLElement).dataset.motionKey).sort()).toEqual(['a', 'b', 'c'])
  })

  it('learns where rows are as one changes height by itself, so a later draw plays nothing back', () => {
    let resized = () => {}
    const real = globalThis.ResizeObserver
    globalThis.ResizeObserver = class { constructor(cb: () => void) { resized = cb } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver
    try {
      let below = 0
      Element.prototype.getBoundingClientRect = function (this: Element) {
        const at = rect.call(this)
        const top = at.top + ((this as HTMLElement).dataset?.motionKey === 'b' ? below : 0)
        return { ...at, y: top, top, bottom: top + 10 } as DOMRect
      }
      function Cards({ n }: { n: number }) {
        const box = useRef<HTMLDivElement>(null)
        useListMotion(box, { resizes: true })
        return createElement('div', { ref: box, title: String(n) }, ['a', 'b'].map(key => createElement('div', { key, 'data-motion-key': key }, key)))
      }
      const host = document.body.appendChild(document.createElement('div'))
      const root = createRoot(host)
      mounted.push({ root, host })
      act(() => root.render(createElement(Cards, { n: 1 })))
      below = 150
      resized()
      act(() => root.render(createElement(Cards, { n: 2 })))
      expect(started).toEqual([])
    } finally {
      globalThis.ResizeObserver = real
    }
  })
})
