// @vitest-environment happy-dom
/**
 * The orb beside a working bot draws 30 times a second at any refresh rate: at every refresh of a 120 Hz screen it
 * starved a video playing beside the chat (Studio's Shelf, Stage and Cut) of the graphics thread.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORB = '../src/renderer/src/components/Orb'
let root: Root
let element: HTMLElement
let frames: FrameRequestCallback[]
let draws: number

beforeEach(() => {
  frames = []
  draws = 0
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('IntersectionObserver', undefined)
  // clearRect starts each draw; whatever else the engine calls does nothing
  const context = new Proxy({}, { get: (_, name) => (name === 'clearRect' ? () => void draws++ : () => ({ addColorStop: () => undefined })), set: () => true })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})

afterEach(() => {
  act(() => root.unmount())
  element.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the orb’s draws', () => {
  it.each([60, 120, 144, 240])('stay near 30 a second on a %i Hz screen, the loop kept going', async hz => {
    vi.resetModules()
    const { Orb } = (await import(/* @vite-ignore */ ORB)) as { Orb: (p: { state: string }) => null }
    act(() => root.render(createElement(Orb, { state: 'composing' })))
    draws = 0
    for (let i = 0; i < hz; i++) {
      const due = frames.splice(0)
      expect(due).toHaveLength(1)
      for (const cb of due) cb(1000 + (i * 1000) / hz)
    }
    expect(draws).toBeGreaterThanOrEqual(29)
    expect(draws).toBeLessThanOrEqual(31)
  })
})
