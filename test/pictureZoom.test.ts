// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FITTED, maxScale, placed, wheelFactor, zoomedAt, type PictureRoom } from '../src/renderer/src/state/pictureZoom'

const { PictureMosaic, PictureViewerHost, pictureFrom } = (await import('../src/renderer/src/components/Picture' as string)) as {
  PictureMosaic: FunctionComponent<{ pictures: unknown[] }>
  PictureViewerHost: FunctionComponent<{ children?: ReactNode }>
  pictureFrom: (src: string, name: string) => unknown
}

/** Zoom and pan in the picture viewer (desktop#2549). */

const room: PictureRoom = { width: 600, height: 400, stageWidth: 800, stageHeight: 600, naturalWidth: 1200 }
const turn = (deltaY: number, more: Partial<WheelEvent> = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, ...more })

describe('pictureZoom', () => {
  it('keeps what is under the pointer under it', () => {
    const at = { x: 200, y: -120 }
    const view = zoomedAt({ scale: 3, x: 40, y: 10 }, 1.5, at, room)
    expect(view.scale).toBe(4.5)
    expect((at.x - view.x) / view.scale).toBeCloseTo((at.x - 40) / 3)
    expect((at.y - view.y) / view.scale).toBeCloseTo((at.y - 10) / 3)
  })

  it('never goes under the fitted size, and back at it sits in the middle', () => {
    expect(zoomedAt({ scale: 1.2, x: 50, y: 50 }, 0.1, { x: 0, y: 0 }, room)).toEqual(FITTED)
    expect(zoomedAt(FITTED, 1000, { x: 0, y: 0 }, room).scale).toBe(8)
    expect(maxScale({ ...room, width: 100, naturalWidth: 1500 })).toBe(30)
  })

  it('moves no further than its edges, nor where it is smaller than the room', () => {
    expect(placed({ scale: 2, x: 9999, y: -9999 }, room)).toEqual({ scale: 2, x: 200, y: -100 })
    expect(placed({ scale: 1.2, x: 90, y: 90 }, room)).toEqual({ scale: 1.2, x: 0, y: 0 })
  })

  it('reads a scroll up and a pinch out as larger, and leaves a sideways swipe', () => {
    expect(wheelFactor(turn(-100))).toBeGreaterThan(1)
    expect(wheelFactor(turn(100))).toBeLessThan(1)
    expect(wheelFactor(turn(-5, { ctrlKey: true }))!).toBeGreaterThan(wheelFactor(turn(-5))!)
    expect(wheelFactor(turn(-5, { deltaX: 40 }))).toBeNull()
  })
})

describe('The viewer', () => {
  let root: Root
  const behind = vi.fn()
  const image = () => document.querySelector<HTMLImageElement>('.picture-viewer-stage img')!
  const wheel = (deltaY: number, ctrlKey = false) => {
    const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true })
    // happy-dom keeps no modifier keys on a wheel event.
    Object.defineProperty(event, 'ctrlKey', { value: ctrlKey })
    act(() => void image().dispatchEvent(event))
  }
  const key = (name: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })))
  const pointer = (type: string, x: number, y: number) => act(() => void image().dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true })))
  const click = () => act(() => image().click())

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    behind.mockReset()
    window.addEventListener('wheel', behind)
    for (const [name, value] of [['offsetWidth', 600], ['offsetHeight', 400]] as const) vi.spyOn(HTMLImageElement.prototype, name, 'get').mockReturnValue(value)
    document.body.innerHTML = '<div id="at"></div>'
    root = createRoot(document.getElementById('at')!)
    const pictures = [pictureFrom('data:image/png;base64,AA==', 'one.png'), pictureFrom('data:image/png;base64,BB==', 'two.png')]
    act(() => root.render(createElement(PictureViewerHost, null, createElement(PictureMosaic, { pictures }))))
    act(() => document.querySelector<HTMLButtonElement>('.picture-tile')!.click())
  })
  afterEach(() => {
    act(() => root.unmount())
    window.removeEventListener('wheel', behind)
    vi.restoreAllMocks()
  })

  it("zooms on a scroll or a pinch, which the chat's text size behind it never hears", () => {
    wheel(-100)
    expect(image().style.transform).toContain('scale(1.3')
    wheel(-20, true)
    expect(image().style.transform).toContain('scale(1.6')
    expect(behind).not.toHaveBeenCalled()
  })

  it("keeps a pinch from the chat's text size while a picture hasn't loaded", () => {
    const slow = { key: 'slow', name: 'slow.png', kept: () => undefined, read: () => new Promise(() => {}) }
    const pictures = [pictureFrom('data:image/png;base64,AA==', 'one.png'), slow]
    act(() => root.unmount())
    root = createRoot(document.getElementById('at')!)
    act(() => root.render(createElement(PictureViewerHost, null, createElement(PictureMosaic, { pictures }))))
    act(() => document.querySelector<HTMLButtonElement>('.picture-tile')!.click())
    act(() => document.querySelector<HTMLButtonElement>('.picture-viewer-step.next')!.click())
    const note = document.querySelector('.picture-viewer-note')!
    const event = new WheelEvent('wheel', { deltaY: -20, bubbles: true, cancelable: true })
    Object.defineProperty(event, 'ctrlKey', { value: true })
    act(() => void note.dispatchEvent(event))
    expect(event.defaultPrevented).toBe(true)
    expect(behind).not.toHaveBeenCalled()
  })

  it('moves on a drag without closing, and a double-click fits it again', () => {
    wheel(-100)
    pointer('pointerdown', 100, 100)
    pointer('pointermove', 160, 130)
    expect(image().style.transform).toContain('translate(60px, 30px)')
    pointer('pointerup', 160, 130)
    click()
    expect(image()).toBeTruthy()
    act(() => void image().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    expect(image().style.transform).toBe('')
    // Fitted, a click closes it as before.
    pointer('pointerdown', 100, 100)
    pointer('pointerup', 100, 100)
    click()
    expect(document.querySelector('.picture-viewer')).toBeNull()
  })

  it('zooms and moves from the keyboard, and pages again once fitted, the next picture fitted too', () => {
    key('+')
    expect(image().style.transform).toContain('scale(1.5)')
    key('ArrowRight')
    expect(image().alt).toBe('one.png')
    expect(image().style.transform).toContain('translate(-80px')
    act(() => document.querySelector<HTMLButtonElement>('.picture-viewer-step.next')!.click())
    expect(image().alt).toBe('two.png')
    expect(image().style.transform).toBe('')
    key('ArrowLeft')
    expect(image().alt).toBe('one.png')
  })
})
