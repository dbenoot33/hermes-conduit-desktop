// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOCK_CLOSE_MS, DOCK_OPEN_MS, DOCK_SETTLE_MS } from '../src/renderer/src/state/dockMotion'

/** The bars between a chat and its message box ease in and out (state/dockMotion.ts), and what a bar opens folds (Unfold). */
type Started = { target: HTMLElement; from: Keyframe; to: Keyframe; fake: { onfinish: (() => void) | null } }
let started: Started[] = []
let still = false
let clock = 0
let root: Root
let host: HTMLElement
const real = { animate: Element.prototype.animate, rect: Element.prototype.getBoundingClientRect, media: window.matchMedia }
let DockMotion: Parameters<typeof createElement>[0]
let Unfold: Parameters<typeof createElement>[0]

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const path = '../src/renderer/src/components/'
  ;({ DockMotion } = (await import(/* @vite-ignore */ `${path}DockMotion.tsx`)) as { DockMotion: typeof DockMotion })
  ;({ Unfold } = (await import(/* @vite-ignore */ `${path}Unfold.tsx`)) as { Unfold: typeof Unfold })
  started = []
  still = false
  clock = 1000
  vi.useFakeTimers()
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  Element.prototype.getBoundingClientRect = () => ({ height: 36, width: 400, top: 0, left: 0, right: 400, bottom: 36, x: 0, y: 0 }) as DOMRect
  Element.prototype.animate = function (this: HTMLElement, frames: Keyframe[]) {
    const fake = { onfinish: null, cancel() {} }
    started.push({ target: this, from: frames[0]!, to: frames.at(-1)!, fake })
    return fake as unknown as Animation
  } as unknown as typeof real.animate
  window.matchMedia = ((query: string) => ({ matches: still && query.includes('reduce'), media: query, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  Element.prototype.animate = real.animate
  Element.prototype.getBoundingClientRect = real.rect
  window.matchMedia = real.media
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const bar = (name: string, more = '') => createElement('div', { key: name, className: `${name}${more}` }, name)
const draw = async (bars: string[], chatKey = 'a') => {
  await act(async () => root.render(createElement(DockMotion as never, { chatKey } as never, ...bars.map(one => bar(one)))))
}
const drawn = () => [...host.querySelector('.dock-motion')!.children].map(el => el.className + ((el as HTMLElement).inert ? '*' : ''))

describe('the bars around the message box', () => {
  it('grow open where they are, once the chat has settled', async () => {
    await draw(['queue-dock'])
    clock += DOCK_SETTLE_MS
    await draw(['plan-dock', 'queue-dock'])
    expect(started.map(s => s.target.className)).toEqual(['plan-dock'])
    expect(started[0]!.from).toMatchObject({ height: '0px', opacity: 0 })
    expect(started[0]!.to).toMatchObject({ height: '36px', opacity: 1 })
    act(() => vi.advanceTimersByTime(DOCK_OPEN_MS + 200))
    expect(host.querySelector<HTMLElement>('.plan-dock')!.style.overflow).toBe('')
  })

  it('fold away where they were, out of reach, then are gone', async () => {
    await draw(['plan-dock', 'queue-dock'])
    clock += DOCK_SETTLE_MS
    await draw(['queue-dock'])
    expect(drawn()).toEqual(['plan-dock*', 'queue-dock'])
    expect(started[0]!.to).toMatchObject({ height: '0px' })
    act(() => vi.advanceTimersByTime(DOCK_CLOSE_MS + 200))
    expect(drawn()).toEqual(['queue-dock'])
  })

  it('take the place of their own copy when they come straight back', async () => {
    await draw(['plan-dock'])
    clock += DOCK_SETTLE_MS
    await draw([])
    await draw(['plan-dock'])
    expect(drawn()).toEqual(['plan-dock'])
    expect(started.at(-1)!.from).toMatchObject({ height: '36px' })
  })

  it('are just there for a chat that opens, and the last chat’s don’t linger', async () => {
    await draw(['plan-dock'])
    clock += DOCK_SETTLE_MS
    await draw([])
    expect(drawn()).toEqual(['plan-dock*'])
    await draw(['queue-dock'], 'b')
    expect(drawn()).toEqual(['queue-dock'])
    expect(started).toHaveLength(1)
  })

  it('don’t move under Reduce Motion', async () => {
    still = true
    await draw([])
    clock += DOCK_SETTLE_MS
    await draw(['plan-dock'])
    await draw([])
    expect(started).toEqual([])
    expect(drawn()).toEqual([])
  })
})

describe('what a row opens under itself', () => {
  const show = (open: boolean) => act(() => root.render(createElement(Unfold as never, { open, gap: 10 } as never, 'details')))
  it('grows open, and stays, inert, until it has folded', () => {
    show(false)
    expect(host.textContent).toBe('')
    show(true)
    expect(started[0]!.from).toMatchObject({ height: '0px', marginTop: '-10px' })
    show(false)
    expect(host.querySelector<HTMLElement>('div')!.inert).toBe(true)
    act(() => started.at(-1)!.fake.onfinish!())
    expect(host.textContent).toBe('')
  })

  it('is just there when first drawn open, and just goes under Reduce Motion', () => {
    show(true)
    expect(started).toEqual([])
    still = true
    show(false)
    expect(host.textContent).toBe('')
  })
})
