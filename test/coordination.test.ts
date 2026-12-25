// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { coordinationCaption, coordinationHeadline, coordinationSaidBy, coordinationState, parseCoordination } from '../src/renderer/src/state/coordination'
import { parseWork } from '../src/renderer/src/state/work'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: vi.fn() }, GatewayError: class extends Error {} }))

const at = 1_798_000_000
const rows = [
  { id: 'E9', kind: 'passed', ref: 'W2', title: 'Plan the iOS build', from: 'W1', from_title: 'Update Python', by: 'model', state: 'delivered', text: 'Python is 3.14 now', at, why: [] },
  { id: 'E8', kind: 'passed', ref: 'W3', from: 'W1', by: 'worker', state: '', text: 'The lab moves on Friday', at },
  { id: 'E7', kind: 'flag', ref: 'W1', with: ['W2', 'W3'], woke: false, text: 'Removed the device lab', at, why: [{ ref: 'W1', kind: 'changed', text: 'Took it down', at }] },
  { id: 'E6', kind: 'sent', ref: 'W2', state: 'not_arrived', text: 'Check before you move', at },
  { id: 'P5', kind: 'proposal', status: 'answered', refs: ['W1', 'W2'], choices: ['Blue', 'Green'], answer: 'Blue', text: 'Which one?', at },
  { id: 'E4', kind: 'something-newer', ref: 'W1', text: 'x', at },
  { id: 'E9', kind: 'sent', ref: 'W1', text: 'the same id again', at }
]

describe('what a bot did to keep its work in step', () => {
  it('lists each kind once, in the phone\'s words, and leaves out kinds it doesn\'t know', () => {
    const items = parseCoordination(rows)
    expect(items.map(coordinationHeadline)).toEqual(['Passed from W1 to W2', 'Passed from W1 to W3', 'W1 may affect W2, W3', 'Sent to W2', 'Asked you about W1, W2'])
    expect(items.map(coordinationState)).toEqual(['In its chat', null, 'Kept on the board', 'Didn’t arrive', 'You picked “Blue”'])
    expect(items.map(item => coordinationCaption(item, 'Herta'))).toEqual([
      'The decision model chose to pass this on.', 'W1 passed this on itself.', 'What a helper model read while the work ran.', null, null
    ])
    expect(coordinationSaidBy(items[2]!.why[0]!)).toBe('W1 changed')
    expect(items[0]!.at).toBe(at * 1000)
    expect(items[2]!.why[0]!.at).toBe(at * 1000)
  })
  it('names only the workstream when nothing says what it may affect, and keeps a time already in milliseconds', () => {
    const [item] = parseCoordination([{ id: 'E1', kind: 'flag', ref: 'W1', text: 'x', at: at * 1000, why: [{ ref: 'W1', kind: 'found', text: 'y', at: at * 1000 }] }])
    expect(coordinationHeadline(item!)).toBe('Noticed about W1')
    expect([item!.at, item!.why[0]!.at]).toEqual([at * 1000, at * 1000])
  })
  it('says less rather than leave a gap when a passed-on line names no sender', () => {
    const [item] = parseCoordination([{ id: 'E2', kind: 'passed', ref: 'W2', text: 'x', at, by: 'worker' }])
    expect([coordinationHeadline(item!), coordinationCaption(item!, 'Herta')]).toEqual(['Sent to W2', null])
  })
  it('is empty for a plugin that sends no list, or a damaged one', () => {
    expect(parseWork({}).coordination).toEqual([])
    expect(parseWork({ coordination: { mode: 'auto', items: 'no' } }).coordination).toEqual([])
    expect(parseCoordination([null, 4, { id: '', kind: 'sent', at }, { id: 'E1', kind: 'sent' }])).toEqual([])
  })
})

let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  document.body.replaceChildren()
})

it('opens from the Work panel, shows what was behind a row, and goes back', async () => {
  const path = '../src/renderer/src/components/WorkPanel.tsx'
  const { WorkPanel } = (await import(/* @vite-ignore */ path)) as { WorkPanel: never }
  const box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  const draw = (items: unknown[]) =>
    act(() => root!.render(createElement(WorkPanel, { botName: 'Herta', snapshot: parseWork({ policy: 'open', work: [], coordination: { mode: 'auto', items } }), error: null, onReload: vi.fn(), onOpenChat: vi.fn(), onClose: vi.fn() } as never)))
  const link = () => [...box.querySelectorAll<HTMLButtonElement>('.pset-link')].find(b => b.textContent?.includes('Coordination'))
  draw([])
  expect(link()).toBeUndefined()
  draw(rows)
  expect(link()!.textContent).toContain('5')
  act(() => link()!.click())
  expect(box.querySelector('.ws-title')!.textContent).toBe('Coordination')
  const first = box.querySelector<HTMLButtonElement>('.coord-head')!
  expect(first.getAttribute('aria-expanded')).toBe('false')
  act(() => first.click())
  expect(box.textContent).toContain('The decision model chose to pass this on.')
  expect(box.textContent).toContain('W2 · Plan the iOS build')
  // The day passed while it was open: it says so rather than going blank.
  draw([])
  expect(box.textContent).toContain('Nothing in the last day.')
  act(() => box.querySelector<HTMLButtonElement>('[aria-label="Back"]')!.click())
  expect(box.querySelector('.ws-title')!.textContent).toBe('Herta’s work')
})
