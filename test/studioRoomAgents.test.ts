// @vitest-environment happy-dom
/** The Room opens on the agent the person chose, lists the ones they kept, in their order, and Agents in Room changes that. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { settle } from './hookHarness'
import type { RoomChoices } from '../src/shared/roomChoices'
import type { AgentView, StudioView } from '../src/shared/studio'

let root: Root
let div: HTMLDivElement
let v: StudioView
let changed: (id: string) => void
const agent = (id: string, live = true): AgentView =>
  ({ id, name: id, kind: 'mcp', joined: 0, lastCall: 0, state: 'idle', live, why: '' }) as unknown as AgentView
const tick = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 70))))
const cards = () => [...div.querySelectorAll('.agent b')].map(b => b.textContent)
const on = () => div.querySelector('.agent.on b')?.textContent
const button = (name: string) => [...div.querySelectorAll<HTMLButtonElement>('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === name)!
const press = async (name: string) => {
  act(() => button(name).click())
  await tick()
  await settle()
}
const draw = async (room?: RoomChoices) => {
  v = {
    id: 'fixture', title: 'Room', folder: '/fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x', sceneUrl: '', page: '', stageScene: null,
    scenes: {}, plan: { scenes: [] }, cuts: {}, passes: [], notes: [], changes: [], shelf: [], needs: [], sources: [], board: [], idea: '',
    pages: [], facts: [], agents: [agent('trial'), agent('editor'), agent('coordinator')], log: [], queue: [], rendering: null, problem: null, commands: [], room
  } as unknown as StudioView
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = await import(/* @vite-ignore */ path)
  act(() => root.render(createElement(StudioApp)))
  await tick()
  await settle()
}
beforeEach(() => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'fixture')
  localStorage.setItem('conduit.studio.sideTab', 'room')
  ;(window as unknown as { studio: unknown }).studio = {
    view: async () => v,
    act: async (_id: string, a: { op: string; room?: RoomChoices }) => {
      if (a.op === 'room') {
        v = { ...v, room: a.room }
        changed('fixture')
      }
      return { ok: {} }
    },
    onChanged: (l: (id: string) => void) => ((changed = l), () => {})
  }
})
afterEach(() => {
  act(() => root.unmount())
  div.remove()
})

it('opens on the first agent with nothing chosen, and on the chosen one otherwise', async () => {
  await draw()
  expect(cards()).toEqual(['trial', 'editor', 'coordinator'])
  expect(on()).toBe('trial')
  act(() => root.unmount())
  root = createRoot(div)
  await draw({ first: { id: 'coordinator', name: 'coordinator' }, order: [], hidden: [], at: 1 })
  expect(on()).toBe('coordinator')
})

it('changes the choices from Agents in Room without moving the person', async () => {
  await draw()
  await press('Agents in Room')
  await press('Opens first: coordinator')
  expect(button('Opens first: coordinator').getAttribute('aria-pressed')).toBe('true')
  expect(on()).toBe('trial')
  await press('Move up: coordinator')
  expect(cards().slice(0, 3)).toEqual(['trial', 'coordinator', 'editor'])
  await press('Hide: trial')
  expect(cards().slice(0, 2)).toEqual(['coordinator', 'editor'])
  // the one they were on is off the list, so the chosen one shows
  expect(on()).toBe('coordinator')
  await press('Unhide: trial')
  expect(cards().slice(0, 3)).toEqual(['trial', 'coordinator', 'editor'])
})

it('keeps both of two quick presses', async () => {
  await draw()
  await press('Agents in Room')
  act(() => button('Move up: coordinator').click())
  act(() => button('Move up: coordinator').click())
  await tick()
  await settle()
  expect(cards().slice(0, 3)).toEqual(['coordinator', 'trial', 'editor'])
})

it('says so when every agent is hidden, with the way back', async () => {
  const hidden = ['trial', 'editor', 'coordinator'].map(id => ({ id, name: id }))
  await draw({ order: [], hidden, at: 1 })
  expect(div.textContent).toContain('Every agent is hidden.')
  await press('Agents in Room')
  await press('Unhide: editor')
  expect(cards()[0]).toBe('editor')
})

it('lists one that ended last, to hide only, so each press moves a row in the Room', async () => {
  await draw()
  v = { ...v, agents: [agent('trial'), { ...agent('old', false), state: 'gone' }, agent('coordinator')] }
  act(() => changed('fixture'))
  await tick()
  await press('Agents in Room')
  expect(button('Move up: old')).toBeUndefined()
  expect(button('Hide: old')).toBeTruthy()
  await press('Move up: coordinator')
  expect(cards().slice(0, 2)).toEqual(['coordinator', 'trial'])
})

it('goes back to what is saved when a press is refused, and still follows the film', async () => {
  await draw()
  await press('Agents in Room')
  const studio = (window as unknown as { studio: { act: unknown } }).studio
  studio.act = async () => {
    throw new Error('That film is closed.')
  }
  await press('Move up: coordinator')
  expect(div.querySelector('[role=alert]')?.textContent).toBe('That film is closed.')
  // the phone changes it next
  v = { ...v, room: { first: { id: 'editor', name: 'editor' }, order: [], hidden: [], at: 2 } }
  act(() => changed('fixture'))
  await tick()
  expect(button('Opens first: editor').getAttribute('aria-pressed')).toBe('true')
})

it('lets one that ended stop being the one that opens first', async () => {
  await draw({ first: { id: 'old', name: 'old' }, order: [], hidden: [], at: 1 })
  v = { ...v, agents: [agent('trial'), { ...agent('old', false), state: 'gone' }] }
  act(() => changed('fixture'))
  await tick()
  await press('Agents in Room')
  await press('Opens first: old')
  expect(button('Opens first: old')).toBeUndefined()
  expect(button('Hide: old')).toBeTruthy()
})
