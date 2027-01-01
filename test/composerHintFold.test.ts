// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: {} }))

/** What the row's other chips and Send take, and a character of the hint. */
const CHIPS = 400
const LETTER = 6
const WIDTH = 500
let unmount = () => {}

// happy-dom lays nothing out: the row is as wide as its hint's words make it, while the hint shows.
beforeEach(() => {
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {}
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH)
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    const hint = this.querySelector('.hint')?.textContent ?? ''
    return CHIPS + (this.dataset.fold === '0' ? hint.length * LETTER : 0)
  })
})
afterEach(() => {
  unmount()
  vi.restoreAllMocks()
})

async function draw(prefill: string) {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: never }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
  act(() => root.render(createElement(Composer, { placeholder: 'Message', running: true, disabled: false, onSend: vi.fn(), onStop: () => undefined, focusKey: 'hint-fold', busyMode: 'interrupt', chooseBusyMode: true } as never)))
  await settle()
  const row = host.querySelector<HTMLElement>('.composer-row')!
  const field = host.querySelector('textarea')!
  const type = async (words: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
  }
  if (prefill) await type(prefill)
  return { row, type, hint: () => row.querySelector('.hint')?.textContent }
}

describe('the message box while a bot works', () => {
  // A chat window at the size it opens at: the longer hint pushed Send half out of the box.
  it('folds the hint away when a draft makes it too long for the row, and shows the short one again', async () => {
    const { row, type, hint } = await draw('')
    expect(hint()).toBe('Esc stops')
    expect(row.dataset.fold).toBe('0')
    await type('Wait')
    expect(hint()).toBe('Sends as Interrupt · Esc stops')
    expect(row.dataset.fold).toBe('1')
    await type('')
    expect(row.dataset.fold).toBe('0')
  })
})
