// @vitest-environment happy-dom
/** A film on a Hermes host is read again while the window is open: the read that began last keeps the picture. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { settle } from './hookHarness'
import type { AgentView, StudioView } from '../src/shared/studio'

let root: Root
let div: HTMLDivElement
let changed: (id: string) => void
let pending: ((next: StudioView | null) => void)[] = []
const agent = (id: string): AgentView => ({ id, name: id, kind: 'mcp', joined: 0, lastCall: 0, state: 'idle', live: true, why: '' }) as unknown as AgentView
const tick = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 70))))
const cards = () => [...div.querySelectorAll('.agent b')].map(b => b.textContent)
const button = (name: string) => [...div.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)
const press = async (name: string) => {
  act(() => button(name)!.click())
  await tick()
  await settle()
}
const film = (agents: string[]): StudioView =>
  ({
    id: 'fixture',
    title: 'Film',
    folder: '/fixture',
    files: 'http://127.0.0.1:1/p/fixture/file?k=x',
    sceneUrl: '',
    page: '',
    stageScene: null,
    scenes: {},
    plan: { scenes: [] },
    cuts: {},
    passes: [],
    notes: [],
    changes: [],
    shelf: [],
    needs: [],
    sources: [],
    board: [],
    idea: '',
    pages: [],
    facts: [],
    agents: agents.map(agent),
    log: [],
    queue: [],
    rendering: null,
    problem: null,
    commands: []
  }) as unknown as StudioView
const draw = async () => {
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = await import(/* @vite-ignore */ path)
  act(() => root.render(createElement(StudioApp)))
  await tick()
}
beforeEach(() => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  pending = []
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'fixture')
  localStorage.setItem('conduit.studio.sideTab', 'room')
  ;(window as unknown as { studio: unknown }).studio = {
    view: () => new Promise<StudioView | null>(resolve => pending.push(resolve)),
    act: async () => ({ ok: {} }),
    onChanged: (l: (id: string) => void) => ((changed = l), () => {})
  }
})
afterEach(() => {
  act(() => root.unmount())
  div.remove()
})

it('draws the newer read when the slower older read answers last', async () => {
  await draw()
  expect(pending).toHaveLength(1)
  // the host moved the film while the first read was out, so the window reads again
  act(() => changed('fixture'))
  await tick()
  expect(pending).toHaveLength(2)
  // the newer read answers first, then the slow older one with the film as it was
  await act(async () => pending[1](film(['trial', 'coordinator'])))
  await settle()
  expect(cards()).toEqual(['trial', 'coordinator'])
  await act(async () => pending[0](film(['trial', 'editor'])))
  await settle()
  expect(cards()).toEqual(['trial', 'coordinator'])
  // the Room offers no press for the agent the newer read already left out
  await press('Agents in Room')
  expect(button('Hide: coordinator')).toBeTruthy()
  expect(button('Hide: editor')).toBeUndefined()
})

it('still draws an answer that arrives before a newer read, and the newer one after it', async () => {
  await draw()
  act(() => changed('fixture'))
  await tick()
  expect(pending).toHaveLength(2)
  await act(async () => pending[0](film(['trial', 'editor'])))
  await settle()
  expect(cards()).toEqual(['trial', 'editor'])
  await act(async () => pending[1](film(['trial', 'coordinator'])))
  await settle()
  expect(cards()).toEqual(['trial', 'coordinator'])
})
