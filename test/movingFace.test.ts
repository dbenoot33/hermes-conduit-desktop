// @vitest-environment happy-dom
/**
 * A bot's moving picture is drawn on the app's beat with everything else that moves (state/motionBeat.ts): as an <img>
 * it redrew the window in frames of its own, and a video in another window stuttered.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { faceFrames, frameShowing } from '../src/renderer/src/state/movingPicture'

const { MovingFace } = (await import(/* @vite-ignore */ '../src/renderer/src/components/' + 'MovingFace')) as { MovingFace: (p: { url: string; size: number }) => null }

const gif = (name: string) => `data:image/gif;base64,${btoa(name)}`
let root: Root
let element: HTMLElement
let frames: FrameRequestCallback[]
let drawn: string[]

/** A picture of these frames, each shown for `ms`. */
const decoderOf = (count: number, ms: number) =>
  class {
    tracks = { ready: Promise.resolve(), selectedTrack: { frameCount: count } }
    decode = async ({ frameIndex }: { frameIndex: number }) => ({ image: { name: `f${frameIndex}`, duration: ms * 1000, displayWidth: 40, displayHeight: 40, close: () => {} } })
    close = () => {}
  }

const show = async (url: string, size = 30) => {
  await act(async () => root.render(createElement(MovingFace, { url, size })))
  for (let i = 0; i < 20; i++) await act(async () => {})
}

beforeEach(() => {
  frames = []
  drawn = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('IntersectionObserver', undefined)
  vi.stubGlobal('createImageBitmap', async (image: { name?: string }) => ({ name: image.name, close: () => {} }))
  vi.spyOn(performance, 'now').mockReturnValue(0)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ clearRect: () => {}, drawImage: (image: { name?: string }) => image.name && drawn.push(image.name) } as never)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})

afterEach(() => {
  act(() => root.unmount())
  for (const cb of frames.splice(0)) cb(1e6)
  element.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a moving face', () => {
  it('draws each frame for its time, on the beat, and once', async () => {
    vi.stubGlobal('ImageDecoder', decoderOf(3, 160))
    await show(gif('three'))
    expect(element.querySelector('canvas')).not.toBeNull()
    expect(element.querySelector('img')).toBeNull()
    for (let now = 0; now < 960; now += 1000 / 120) for (const cb of frames.splice(0)) cb(now)
    expect(drawn).toEqual(['f0', 'f1', 'f2', 'f0', 'f1', 'f2'])
  })

  it('asks for no more frames once it’s gone', async () => {
    vi.stubGlobal('ImageDecoder', decoderOf(3, 160))
    await show(gif('gone'))
    await act(async () => root.render(null))
    for (const cb of frames.splice(0)) cb(5000)
    expect(frames).toHaveLength(0)
  })

  it('leaves the picture to an <img> where the browser can’t take it apart', async () => {
    vi.stubGlobal('ImageDecoder', undefined)
    await show(gif('plain'))
    expect(element.querySelector('img')?.getAttribute('src')).toBe(gif('plain'))
    expect(element.querySelector('canvas')).toBeNull()
  })

  it('is read again when it’s drawn at another size, never stretched', async () => {
    vi.stubGlobal('ImageDecoder', decoderOf(3, 160))
    const sizes: number[] = []
    vi.stubGlobal('createImageBitmap', async (image: { name?: string }, ...rest: unknown[]) => {
      const to = rest.at(-1) as { resizeWidth?: number } | undefined
      if (to?.resizeWidth) sizes.push(to.resizeWidth)
      return { name: image.name, close: () => {} }
    })
    await show(gif('sized'), 30)
    expect(element.querySelector('canvas')!.width).toBe(30)
    await show(gif('sized'), 52)
    expect(element.querySelector('canvas')!.width).toBe(52)
    expect(sizes).toEqual([30, 30, 30, 52, 52, 52])
  })

  it('keeps the first 10 seconds of a longer picture', async () => {
    vi.stubGlobal('ImageDecoder', decoderOf(500, 100))
    const face = await faceFrames(gif('long'), 30)
    expect(face!.images).toHaveLength(100)
    expect(face!.ends.at(-1)).toBe(10_000)
  })

  it('finds the frame showing at any time in the loop', () => {
    expect([0, 99, 100, 299, 300, 650].map(now => frameShowing([100, 300], now))).toEqual([0, 0, 1, 1, 0, 0])
  })
})
