// @vitest-environment happy-dom
/**
 * The Room's film chat is Conduit's chat page in a frame, and loading that page is the wait. Before, the frame went
 * whenever Your changes showed or the side panel folded, so every way back to the Room opened the chat again. Now
 * it's kept while the film is open: the same frame comes back, the chat isn't asked for again, and the page hears
 * when it isn't on screen, so it still notifies.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { settle } from './hookHarness'
import { IPC } from '../src/shared/ipc'
import type { AgentView, CutState, StudioView } from '../src/shared/studio'

let root: Root
let div: HTMLDivElement
let v: StudioView
let opens: string[]
const cut = (key: string): CutState => ({
  key, file: `/fixture/.conduit-studio/cuts/${key}.mp4`, fps: 24, frames: 96, starts: [0], at: 0, missing: [],
  items: [{ id: 'shot', hash: key, version: 1, in: 0, out: 96, xfadeIn: 0 }]
})
const agent = (id: string, name: string): AgentView =>
  ({ id, name, kind: 'hermes', host: 'http://hermes.test', profile: id, chat: `chat-${id}`, joined: 0, lastCall: 0, state: 'idle', live: true, why: '' }) as AgentView
const tab = (label: string) => [...div.querySelectorAll<HTMLButtonElement>('button[role=tab]')].find(b => b.textContent?.trim().startsWith(label))!
const click = (button: HTMLButtonElement) => act(() => button.click())
const tick = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 70))))
const frame = () => div.querySelector<HTMLElement>('webview.film-chat')
/** What the page was told about being on screen. */
const told = (el: HTMLElement) => {
  const said: unknown[] = []
  ;(el as HTMLElement & { send: (channel: string, shown: unknown) => void }).send = (channel, shown) => {
    if (channel === IPC.dockedShown) said.push(shown)
  }
  return said
}
const draw = async (more: Partial<StudioView> = {}) => {
  v = {
    id: 'fixture', title: 'Kept room', folder: '/fixture', files: 'http://127.0.0.1:1/p/fixture/file?k=x',
    sceneUrl: '', page: '', stageScene: null, scenes: {}, plan: { scenes: [{ id: 'shot' }] },
    cuts: { working: cut('working') }, passes: [],
    notes: [], changes: [], shelf: [], needs: [], sources: [], board: [], idea: '', pages: [], facts: [],
    agents: [agent('nahida', 'Nahida')],
    log: [], queue: [], rendering: null, problem: null, commands: [],
    ...more
  } as unknown as StudioView
  const path = '../src/renderer/src/studio/Studio'
  const { StudioApp } = await import(/* @vite-ignore */ path)
  act(() => root.render(createElement(StudioApp)))
  await tick()
}
beforeEach(() => {
  div = document.createElement('div')
  document.body.append(div)
  root = createRoot(div)
  opens = []
  localStorage.clear()
  localStorage.setItem('conduit.studio.last', 'fixture')
  ;(window as unknown as { studio: unknown }).studio = {
    view: async () => v,
    act: async (_id: string, a: { op: string; agent?: string }) => {
      if (a.op !== 'chat-open') return { ok: {} }
      opens.push(a.agent!)
      return { ok: { url: `http://127.0.0.1:1/chat/${a.agent}` } }
    },
    onChanged: () => () => {}
  }
})
afterEach(() => {
  act(() => root.unmount())
  div.remove()
})

it('keeps the chat while Your changes shows, and tells its page it is away', async () => {
  localStorage.setItem('conduit.studio.sideTab', 'room')
  await draw()
  await settle()
  const el = frame()!
  expect(el).toBeTruthy()
  expect(opens).toEqual(['nahida'])
  const said = told(el)

  click(tab('Your changes'))
  await settle()
  expect(frame()).toBe(el)
  expect(el.closest('.side-room')!.classList.contains('away')).toBe(true)
  expect(el.closest('.side-room')!.hasAttribute('inert')).toBe(true)
  expect(said.at(-1)).toBe(false)

  click(tab('Room'))
  await settle()
  expect(frame()).toBe(el)
  expect(el.closest('.side-room')!.classList.contains('away')).toBe(false)
  expect(said.at(-1)).toBe(true)
  expect(opens).toEqual(['nahida'])
})

it('keeps the chat while the side panel is folded', async () => {
  localStorage.setItem('conduit.studio.sideTab', 'room')
  await draw()
  await settle()
  const el = frame()!
  const said = told(el)
  const fold = () => click(div.querySelector<HTMLButtonElement>('button[aria-pressed]')!)

  fold()
  await settle()
  expect(frame()).toBe(el)
  expect(el.closest('aside.side')!.classList.contains('away')).toBe(true)
  expect(said.at(-1)).toBe(false)

  fold()
  await settle()
  expect(frame()).toBe(el)
  expect(el.closest('aside.side')!.classList.contains('away')).toBe(false)
  expect(said.at(-1)).toBe(true)
  expect(opens).toEqual(['nahida'])
})

it('opens no chat behind Your changes before the Room has shown it', async () => {
  localStorage.setItem('conduit.studio.sideTab', 'changes')
  await draw()
  await settle()
  expect(frame()).toBeNull()
  expect(opens).toEqual([])

  click(tab('Room'))
  await settle()
  expect(frame()).toBeTruthy()
  expect(opens).toEqual(['nahida'])
})

it('opens a chat that failed while kept away again as the Room comes back', async () => {
  localStorage.setItem('conduit.studio.sideTab', 'room')
  await draw()
  await settle()
  const el = frame()!
  click(tab('Your changes'))
  await settle()
  // the page can't load meanwhile (its dashboard went, say)
  act(() => void el.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -105, isMainFrame: true })))
  await settle()
  expect(frame()).toBeNull()
  expect(opens).toEqual(['nahida'])

  click(tab('Room'))
  await settle()
  expect(opens).toEqual(['nahida', 'nahida'])
  expect(frame()).toBeTruthy()
})

it('lets the chat go when another agent is picked behind Your changes, even if the first is picked again', async () => {
  localStorage.setItem('conduit.studio.sideTab', 'room')
  await draw({ agents: [agent('nahida', 'Nahida'), agent('furina', 'Furina')], changes: [{ id: 'C-1', kind: 'change', status: 'draft', text: 'x' }] } as unknown as Partial<StudioView>)
  await settle()
  expect(opens).toEqual(['nahida'])
  click(tab('Your changes'))
  await settle()
  const to = div.querySelector<HTMLSelectElement>('.send select')!
  const pick = (id: string) =>
    act(() => {
      to.value = id
      to.dispatchEvent(new Event('change', { bubbles: true }))
    })

  pick('furina')
  await settle()
  expect(frame()).toBeNull()
  pick('nahida')
  await settle()
  expect(frame()).toBeNull()
  expect(opens).toEqual(['nahida'])

  click(tab('Room'))
  await settle()
  expect(frame()).toBeTruthy()
  expect(opens).toEqual(['nahida', 'nahida'])
})
