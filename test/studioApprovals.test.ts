// @vitest-environment happy-dom
// Approving in Studio, from the press to the word on how it went: the Shelf, the Room, a shot and the whole cut.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ShelfItem, StudioView } from '../src/shared/studio'

type Answer = { ok?: unknown; error?: string }
let root: Root
let div: HTMLDivElement
let v: StudioView
let changed: (id: string) => void
let answer: (a: Record<string, unknown>) => Promise<Answer>
let sent: Record<string, unknown>[]

const wait = (ms = 70) => act(async () => void (await new Promise(r => setTimeout(r, ms))))
const button = (name: string, scope: ParentNode = div) => [...scope.querySelectorAll('button')].find(b => b.textContent?.trim() === name)
const press = (b: HTMLButtonElement | undefined) => act(async () => b!.click())
const tab = (name: string) => press([...div.querySelectorAll<HTMLButtonElement>('nav.places button')].find(b => b.textContent!.startsWith(name)))
const notes = () => [...div.querySelectorAll('.approval-note')].map(n => n.querySelector('.grow')!.textContent)
const refresh = async () => (act(() => changed(v.id)), await wait())

const item = (id: string, o: Partial<ShelfItem> = {}): ShelfItem => ({ id, slot: id, title: id, version: 1, sha: id, kind: 'png', note: '', by: 'Painter', agent: 'a1', approved: false, created: 1, file: `/f/.conduit-studio/shelf/${id}.png`, bytes: 3, ...o }) as ShelfItem
const approveIn = {
  shelf: (id: string) => (v = { ...v, shelf: v.shelf.map(e => (e.id === id ? { ...e, approved: true } : e)) }),
  shot: (id: string) => (v = { ...v, scenes: { ...v.scenes, [id]: { ...v.scenes[id], approved: id } } })
}

beforeEach(async () => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  sent = []
  answer = async () => ({ ok: null })
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'f' + Math.random())
  const scene = (id: string) => ({ id, version: 1, renders: [{ hash: id, version: 1, file: `/f/${id}.mp4`, frames: 24, at: 0 }] })
  v = {
    id: localStorage.getItem('conduit.studio.last'), title: 'Harbor', folder: '/f', files: 'http://127.0.0.1:1/p/f/file?k=x', sceneUrl: '', page: '', stageScene: null,
    scenes: { a: scene('a'), b: scene('b') }, plan: { scenes: [{ id: 'a' }, { id: 'b' }] },
    cuts: { working: { key: 'cut1', file: '/f/.conduit-studio/cuts/cut1.mp4', fps: 24, frames: 48, starts: [0, 24], at: 0, missing: [], items: ['a', 'b'].map(id => ({ id, hash: id, version: 1, in: 0, out: 24, xfadeIn: 0 })) } },
    passes: [], notes: [], changes: [], shelf: [item('Boat'), item('Pier')], needs: [], sources: [], board: [], idea: '', pages: [], facts: [],
    agents: [], log: [], queue: [], rendering: null, problem: null, commands: []
  } as unknown as StudioView
  ;(window as unknown as { studio: unknown }).studio = {
    view: async () => v,
    act: async (_id: string, a: Record<string, unknown>) => (String(a.op).startsWith('approve') ? (sent.push(a), answer(a)) : { ok: null }),
    onChanged: (fn: typeof changed) => ((changed = fn), () => {})
  }
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = (await import(/* @vite-ignore */ path)) as { StudioApp: () => null }
  act(() => root.render(createElement(StudioApp)))
  await wait()
  await press([...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent!.startsWith('Room')))
})
afterEach(() => (act(() => root.unmount()), div.remove(), vi.useRealTimers()))

it('approves the cut once however often it is pressed, says so while it goes, and keeps the keyboard’s place', async () => {
  let done = (_: Answer) => {}
  answer = () => new Promise(r => (done = r))
  const b = button('Approve cut')!
  b.focus()
  await press(b)
  await press(b)
  await press(b)
  expect(sent).toEqual([{ op: 'approve-cut', key: 'cut1' }])
  expect(b.getAttribute('aria-busy')).toBe('true')
  await wait(200)
  expect(b.textContent).toBe('Approving…')
  expect(document.activeElement).toBe(b)
  approveIn.shot('a')
  approveIn.shot('b')
  await act(async () => done({ ok: 2 }))
  await refresh()
  expect(div.querySelector('.approved-chip')?.textContent).toBe('Approved')
  expect(document.activeElement).toBe(div.querySelector('.approved-chip'))
  expect(notes()).toEqual([])
})

it('says why the cut wasn’t approved in the window, not only in a tooltip, and lets it go again', async () => {
  answer = async () => ({ error: 'That cut is gone now. Show the newer cut, then approve it.' })
  await press(button('Approve cut'))
  await wait()
  expect(notes()).toEqual(['Not approved: That cut is gone now. Show the newer cut, then approve it.'])
  expect(div.querySelector('.approval-note')!.getAttribute('role')).toBe('alert')
  answer = async () => (approveIn.shot('a'), approveIn.shot('b'), { ok: 2 })
  await press(button('Approve cut'))
  await refresh()
  expect(notes()).toEqual([])
  expect(div.querySelector('.approved-chip')).toBeTruthy()
})

it('never calls a cut approved when only some of its shots were', async () => {
  answer = async () => (approveIn.shot('a'), { ok: 1 })
  await press(button('Approve cut'))
  await refresh()
  expect(div.querySelector('.approved-chip')).toBeNull()
  expect(notes()[0]).toContain('not all of it is approved')
})

it('says a version wasn’t approved when Studio answered without approving it, or didn’t answer', async () => {
  await tab('Shelf')
  const gold = () => div.querySelector<HTMLButtonElement>('.review-actions .gold')!
  await press(gold())
  await wait()
  expect(notes()).toEqual(['Not approved: It changed since it was shown here. Look at it again, then approve it.'])
  answer = async () => Promise.reject(new Error('gone'))
  await press(gold())
  await wait()
  expect(notes()).toEqual(['Not approved: Studio didn’t answer. Try again.'])
  expect(gold().textContent).toBe('Approve')
  expect(gold().disabled).toBe(false)
  // another version says nothing of it, and this one still does on return
  const card = (name: string) => [...div.querySelectorAll<HTMLButtonElement>('.shelf-card')].find(c => c.textContent!.includes(name))
  await press(card('Pier'))
  expect(notes()).toEqual([])
  await press(card('Boat'))
  expect(notes()).toHaveLength(1)
  await press(div.querySelector<HTMLButtonElement>('.approval-note .x')!)
  expect(notes()).toEqual([])
})

it('approves one shot in the Cut once, says why it wasn’t, and shows it approved after another press', async () => {
  await tab('Cut')
  let done = (_: Answer) => {}
  answer = () => new Promise(r => (done = r))
  const b = button('Approve this version')!
  await press(b)
  await press(b)
  expect(sent).toEqual([{ op: 'approve-scene', id: 'a', hash: 'a' }])
  await wait(200)
  expect(b.textContent).toBe('Approving…')
  await act(async () => done({ error: 'The disk is full.' }))
  expect(notes()).toEqual(['Not approved: The disk is full.'])
  answer = async () => (approveIn.shot('a'), { ok: true })
  await press(b)
  await refresh()
  expect(notes()).toEqual([])
  expect(b.textContent).toBe('v1 approved')
  expect(sent).toHaveLength(2)
  // one shot of two: the whole cut still isn't
  expect(button('Approve cut')).toBeTruthy()
})

it('counts one press on the Shelf and in the Room, and tells how it went where it was pressed', async () => {
  await tab('Shelf')
  let done = (_: Answer) => {}
  answer = () => new Promise(r => (done = r))
  const inRoom = () => [...div.querySelectorAll('.said')].find(s => s.textContent!.includes('Boat'))!.querySelector<HTMLButtonElement>('button.approve')!
  await press(inRoom())
  await wait(200)
  await press(div.querySelector<HTMLButtonElement>('.review-actions .gold')!)
  expect(sent).toHaveLength(1)
  expect(inRoom().getAttribute('aria-label')).toBe('Approving…')
  await act(async () => done({ error: 'The disk is full.' }))
  expect(notes()).toEqual(['Not approved: The disk is full.'])
  expect(div.querySelector('.said .approval-note, .said ~ .approval-note')).toBeTruthy()
})

it('says a Hermes host still has it, and shows it approved when that host has done it', async () => {
  await tab('Shelf')
  answer = async () => ({ ok: { waiting: true } })
  await press(div.querySelector<HTMLButtonElement>('.review-actions .gold')!)
  await wait(200)
  expect(notes()[0]).toContain('Sent to your Hermes host')
  expect(button('Send again')).toBeTruthy()
  approveIn.shelf('Boat')
  await refresh()
  expect(notes()).toEqual([])
  expect(div.querySelector('.review-actions .gold')!.textContent).toBe('Approved')
})
