// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { settle } from './hookHarness'
import type { Anchor, CutState, StudioView } from '../src/shared/studio'

const makeCut = (key: string, fps = 24): CutState => ({
  key, file: `/fixture/.conduit-studio/cuts/${key}.mp4`, fps, frames: 96, starts: [0], at: 0, missing: [],
  items: [{ id: 'shot', hash: key, version: 1, in: 0, out: 96, xfadeIn: 0 }]
})
const saved = { ...makeCut('exact', 30), id: 'kept', name: 'Exact saved cut' }
const note = { cut: 'approved', cutKey: 'exact', cutFrames: [45, 53] } satisfies Anchor
let root: Root
let div: HTMLDivElement
let v: StudioView
let changed: (id: string) => void
let calls: string[]
let lastChange: unknown
const video = () => div.querySelector('video')!
const tab = (label: string) => [...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent?.trim() === label)!
const choice = () => div.querySelector<HTMLSelectElement>('select[aria-label="Which pass"]')?.value
const click = (button: HTMLButtonElement) => act(() => button.click())
const jump = () => click(div.querySelector<HTMLButtonElement>('button[title="Go there"]')!)
const ready = (el = video()) => {
  Object.defineProperty(el, 'readyState', { value: 1, configurable: true })
  act(() => el.dispatchEvent(new Event('loadedmetadata')))
}
const tick = () => act(async () => void await new Promise(resolve => setTimeout(resolve, 70)))
const draw = async (n: Anchor = note, passes: StudioView['passes'] = [saved], strict = false) => {
  v = {
    id: 'fixture', title: 'Timestamp notes', folder: '/fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x',
    sceneUrl: '', page: '', stageScene: null, scenes: {}, plan: { scenes: [{ id: 'shot' }] },
    cuts: { working: makeCut('working'), approved: makeCut('replacement') }, passes,
    notes: [{ id: 'N-1', text: 'Look here', status: 'sent', to: null, created: 0, ...n }],
    changes: [], shelf: [], needs: [], sources: [], board: [], idea: '', pages: [], facts: [], agents: [],
    log: [], queue: [], rendering: null, problem: null, commands: []
  } as StudioView
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = await import(/* @vite-ignore */ path)
  act(() => root.render(strict ? createElement(StrictMode, null, createElement(StudioApp)) : createElement(StudioApp)))
  await tick()
  click(tab('Your changes'))
  await settle()
}
beforeEach(() => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  calls = []
  lastChange = undefined
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'fixture')
  ;(window as unknown as { studio: unknown }).studio = {
    view: async () => v,
    act: async (_id: string, a: { op: string }) => { calls.push(a.op); if (a.op === 'change') lastChange = a; return { ok: {} } },
    onChanged: (fn: (id: string) => void) => { changed = fn; return () => {} }
  }
})
afterEach(() => { act(() => root.unmount()); div.remove() })

it('opens an exact saved pass, then jumps on that video’s metadata instead of the replacement Approved Cut', async () => {
  await draw()
  jump()
  await tick()
  expect(choice()).toBe('kept')
  expect(video().src).toContain('exact.mp4')
  expect(video().currentTime).toBe(0)
  const el = video()
  Object.defineProperty(el, 'currentSrc', { value: 'http://127.0.0.1:1/stale.mp4', configurable: true })
  ready(el)
  expect(el.currentTime).toBe(0)
  Object.defineProperty(el, 'currentSrc', { value: el.src, configurable: true })
  ready(el)
  expect(el.currentTime).toBeCloseTo(1.501)
  expect(calls.filter(op => !['showing', 'peaks', 'rhythm'].includes(op))).toEqual([])
})

it('does not change current playback or view when the key is gone', async () => {
  await draw(note, [])
  const el = video()
  ready(el)
  act(() => {
    el.currentTime = 0.625
    el.dispatchEvent(new Event('timeupdate'))
  })
  jump()
  await tick()
  expect(tab('Stage').getAttribute('aria-selected')).toBe('true')
  expect(video()).toBe(el)
  expect(el.currentTime).toBe(0.625)
})

it('uses the already-held Working Cut at its own frame rate after refresh', async () => {
  await draw({ ...note, cut: 'working', cutKey: 'working' })
  const el = video()
  ready(el)
  act(() => {
    el.currentTime = 0.5
    el.dispatchEvent(new Event('timeupdate'))
  })
  v = { ...v, cuts: { ...v.cuts, working: makeCut('new-working') } }
  act(() => changed(v.id))
  await tick()
  expect(video().src).toContain('working.mp4')
  jump()
  await tick()
  expect(video()).toBe(el)
  expect(el.currentTime).toBeCloseTo(45 / 24 + 0.001)
})



it('cancels the pending review seek if the person chooses a different Cut while media loads', async () => {
  await draw()
  jump()
  await tick()
  expect(choice()).toBe('kept')
  click(tab('Working'))
  click(div.querySelector<HTMLButtonElement>('.cut-tabs button:last-child')!)
  expect(choice()).toBe('kept')
  ready()
  expect(video().currentTime).toBe(0)
})

it('targets the exact range, not an earlier source selection, after Go there', async () => {
  await draw()
  Object.assign(v.plan.scenes[0], { file: 'talk.mp4' })
  v.sources = [{ file: 'talk.mp4', name: 'Talk', kind: 'video', uses: [], unused: [[4, 6]], seconds: 8, transcript: false }]
  click(tab('Cut'))
  await tick()
  click(div.querySelector<HTMLButtonElement>('.origin .gold-soft')!)
  expect(div.querySelector('.compose .what')?.textContent).toContain('Talk')
  jump()
  await tick()
  expect(div.querySelector('.compose')).toBeNull()
  ready()
  // A second jump to the already loaded pass must retain the range too.
  jump()
  await tick()
  const keep = [...div.querySelectorAll('button')].find(b => b.textContent === 'Keep')!
  await act(async () => keep.click())
  expect(lastChange).toMatchObject({ where: 'cut', cut: 'kept', cutKey: 'exact', range: [45, 53] })
})

it('does not reopen the old Film composer on the first marker after a point jump', async () => {
  await draw({ cut: 'working', cutKey: 'working', cutFrames: [45, 45] })
  ready()
  const mark = (key: string) => act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  mark('i')
  video().currentTime = 1
  mark('o')
  expect(div.querySelector('.compose')).not.toBeNull()
  jump()
  await tick()
  expect(div.querySelector('.compose')).toBeNull()
  mark('i')
  expect(div.querySelector('.compose')).toBeNull()
})

it('clamps both ends of a note range to the exact saved Cut', async () => {
  await draw({ ...note, cutFrames: [100, 159] })
  jump()
  await tick()
  ready()
  expect(video().currentTime).toBeCloseTo(95 / 30 + 0.001)
})

it('keeps the pre-existing selector jump for notes without an identity key', async () => {
  const legacy = { ...note, cutKey: undefined }
  await draw(legacy)
  jump()
  await tick()
  expect(video().src).toContain('replacement.mp4')
  ready()
  expect(video().currentTime).toBeCloseTo(45 / 24 + 0.001)
})
it('fits the initial film to its actual dimensions after StrictMode replays mount effects', async () => {
  await draw(note, [saved], true)
  const el = video()
  Object.defineProperties(el, { videoWidth: { value: 720 }, videoHeight: { value: 1280 } })
  ready(el)
  const box = div.querySelector<HTMLElement>('.film-box')!
  expect(parseFloat(box.style.width) / parseFloat(box.style.height)).toBeCloseTo(720 / 1280)
})

const cutNotes = async () => {
  await draw()
  click(tab('Cut'))
  await tick()
  ready()
  const pending: { request: Record<string, unknown>; reply: (result: { error?: string }) => void }[] = []
  const bridge = (window as unknown as { studio: { act: (id: string, a: Record<string, unknown>) => Promise<{ error?: string }> } }).studio
  const original = bridge.act
  bridge.act = (id, a) => a.op === 'change' ? new Promise(reply => pending.push({ request: a, reply })) : original(id, a)
  const input = () => div.querySelector<HTMLInputElement>('.compose input')
  const add = () => [...div.querySelectorAll<HTMLButtonElement>('.compose button')].find(b => b.textContent === 'Add')!
  const label = () => div.querySelector('.compose .what')?.textContent
  const write = (words: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), words)
    input()!.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const seek = (frame: number) => act(() => {
    video().currentTime = frame / 24
    video().dispatchEvent(new Event('timeupdate'))
  })
  seek(6)
  click(div.querySelector<HTMLButtonElement>('button[title="n"]')!)
  write('first')
  return { pending, input, add, label, write, seek }
}

it.each(['success', 'failure'])('keeps the draft through a late Cut note %s on a different frame, even with identical words', async outcome => {
  const { pending, input, add, label, seek } = await cutNotes()
  click(add())
  expect(pending[0].request).toMatchObject({ where: 'cut', cut: 'working', cutKey: 'working', frame: 6, text: 'first' })
  seek(24)
  expect(label()).toContain('frame 24')
  await act(async () => pending[0].reply(outcome === 'success' ? {} : { error: 'old failure' }))
  expect(input()?.value).toBe('first')
  // the draft stays as it is, but a note that wasn't sent says so
  expect(label()).toContain(outcome === 'success' ? 'frame 24' : 'old failure')
  click(add())
  expect(pending[1].request).toMatchObject({ frame: 24, text: 'first' })
  await act(async () => pending[1].reply({}))
  expect(input()).toBeNull()
})

it('keeps an edited Cut note after a late success on the same frame', async () => {
  const { pending, input, add, write } = await cutNotes()
  click(add())
  write('newer')
  await act(async () => pending[0].reply({}))
  expect(input()?.value).toBe('newer')
  expect(add().disabled).toBe(false)
})

it('submits a Cut note once on rapid Add and Enter and allows a retry on the same target', async () => {
  const { pending, input, add, label } = await cutNotes()
  act(() => {
    add().click()
    input()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(pending).toHaveLength(1)
  expect(add().disabled).toBe(true)
  await act(async () => pending[0].reply({ error: 'try again' }))
  expect(label()).toBe('try again')
  expect(input()?.value).toBe('first')
  click(add())
  expect(pending).toHaveLength(2)
  expect(pending[1].request).toEqual(pending[0].request)
  await act(async () => pending[1].reply({}))
  expect(input()).toBeNull()
})

it('protects a Cut note after a seek away and back before the reply', async () => {
  const { pending, input, add, seek } = await cutNotes()
  click(add())
  seek(24)
  seek(6)
  await act(async () => pending[0].reply({}))
  expect(input()?.value).toBe('first')
})

it.each(['before', 'after'])('checks the Cut note playhead when timeupdate trails a seek %s Add', async timing => {
  const { pending, input, add, seek } = await cutNotes()
  if (timing === 'before') video().currentTime = 1
  click(add())
  expect(pending[0].request.frame).toBe(timing === 'before' ? 24 : 6)
  if (timing === 'before') seek(24)
  else video().currentTime = 1
  await act(async () => pending[0].reply({}))
  if (timing === 'before') expect(input()).toBeNull()
  else expect(input()?.value).toBe('first')
})

it('says a Cut note whose send never got an answer was not sent, and keeps its words', async () => {
  const { pending, input, add, label } = await cutNotes()
  click(add())
  await act(async () => pending[0].reply(Promise.reject(new Error('Disconnected')) as never))
  expect(label()).toBe('Disconnected')
  expect(input()?.value).toBe('first')
  expect(add().disabled).toBe(false)
})

it('says which version of the Working Cut is on screen, and keeps saying it while a newer one waits', async () => {
  await draw({ cut: 'working', cutKey: 'working', cutFrames: [45, 45] })
  v = { ...v, cuts: { ...v.cuts, working: { ...makeCut('working'), version: 8 } } }
  act(() => changed('fixture'))
  await tick()
  click(tab('Cut'))
  await tick()
  expect(div.querySelector('.player .lbl')?.textContent).toContain('Working Cut · Version 8')
  ready()
  video().currentTime = 1
  act(() => video().dispatchEvent(new Event('seeked')))
  v = { ...v, cuts: { ...v.cuts, working: { ...makeCut('newer'), version: 9 } } }
  act(() => changed('fixture'))
  await tick()
  expect(div.querySelector('button.newer')).not.toBeNull()
  expect(div.querySelector('.player .lbl')?.textContent).toContain('Working Cut · Version 8')
})
