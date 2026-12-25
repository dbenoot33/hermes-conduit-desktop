// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import type { CutItem, CutState } from '../src/shared/studio'
import './hookHarness'

const no = () => undefined
const intro: CutItem = { id: 'intro', hash: 'intro-render', version: 1, in: 0, out: 24, xfadeIn: 0 }
const take: CutItem = { id: 'take', hash: 'take-render', version: 3, in: 8, out: 56, xfadeIn: 0 }
const make = (key: string, items: CutItem[]): CutState => {
  const starts = [0, items[0].out - items[0].in]
  return { key, items, starts, fps: 24, frames: starts[1] + items[1].out - items[1].in, at: 0, missing: [], file: '/fake/.conduit-studio/cuts/' + key + '.mp4' }
}

it.each(['Cut', 'Film'] as const)('keeps the same source frame in %s through a trim, reorder and undo', async place => {
  const path = place === 'Cut' ? '../src/renderer/src/studio/Cut' : '../src/renderer/src/studio/Film'
  const module = await import(/* @vite-ignore */ path) as Record<typeof place, (props: Record<string, unknown>) => null>
  const Component = module[place]
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: {} }) }
  const fixture = {
    id: 'fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', passes: [], scenes: {}, queue: [],
    plan: { scenes: [{ id: 'intro' }, { id: 'take' }] }, sources: [], board: [], agents: [], changes: [], notes: []
  }
  const draw = (working: CutState) => act(async () => {
    root.render(createElement(Component, {
      v: { ...fixture, cuts: { working } }, detail: false, onDetail: no, focus: null, onHere: no, onStage: no, toggle: null
    }))
  })
  const video = () => div.querySelector('video')!
  const metadata = (src: string) => act(() => {
    Object.defineProperty(video(), 'currentSrc', { configurable: true, value: src })
    video().dispatchEvent(new Event('loadedmetadata'))
    video().dispatchEvent(new Event('seeked'))
  })
  const load = () => act(async () => {
    div.querySelector<HTMLButtonElement>('.newer, .newer-pill')!.click()
  })
  try {
    await draw(make('original', [intro, take]))
    const original = video().src
    expect(original).toContain('original.mp4')
    metadata(original)
    // A pause in the latter half of frame 48 still shows that frame.
    act(() => {
      video().currentTime = 48.75 / 24
      video().dispatchEvent(new Event('seeked'))
    })
    expect(div.querySelector('.timecode')?.getAttribute('title')).toBe('2.000 s · frame 48')
    act(() => div.querySelector<HTMLButtonElement>('[aria-label="Next frame"]')!.click())
    expect(video().currentTime).toBeCloseTo(49 / 24 + 0.001, 5)
    act(() => {
      video().currentTime = 72 / 24
      video().dispatchEvent(new Event('timeupdate'))
    })
    expect(div.querySelector('.timecode')?.getAttribute('title')).toBe('2.958 s · frame 71')
    act(() => div.querySelector<HTMLButtonElement>('[aria-label="Previous frame"]')!.click())
    expect(video().currentTime).toBeCloseTo(70 / 24 + 0.001, 5)
    act(() => {
      video().currentTime = 48.75 / 24 // take's render frame 8 + (48 - 24) = 32
      video().dispatchEvent(new Event('timeupdate'))
    })
    await draw(make('trimmed', [{ ...take, in: 20 }, intro]))
    expect(video().src).toBe(original)
    await load()
    expect(video().src).toContain('trimmed.mp4')
    metadata(original) // a late event from the previous preview must not consume the pending seek
    expect(video().currentTime).toBe(48.75 / 24)
    metadata(video().src)
    expect(video().currentTime).toBeCloseTo(12 / 24 + 0.001, 5) // render frame 32 minus new in 20
    expect(div.querySelector('.timecode')?.getAttribute('title')).toBe('0.500 s · frame 12')

    // Undo publishes the original item order/range again. The same clip moment should be restored.
    await draw(make('undo', [intro, take]))
    await load()
    expect(video().src).toContain('undo.mp4')
    metadata(video().src)
    expect(video().currentTime).toBeCloseTo(48 / 24 + 0.001, 5)
    expect(div.querySelector('.timecode')?.getAttribute('title')).toBe('2.000 s · frame 48')
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})
