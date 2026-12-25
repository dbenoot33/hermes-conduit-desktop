// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { addingQuote, parsePartsEnvelope, quotedMessage, type ReplyReference } from '../src/renderer/src/state/quote'
import { QuoteDesk } from '../src/renderer/src/state/quoteDesk'
import type { TranscriptState } from '../src/renderer/src/state/transcript'

// Right-click on one of the chat's own notes: Copy and Remove (hermes-conduit issue 3696).
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = { platform: 'linux', onEvent: () => () => {} }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  window.getSelection()?.removeAllRanges()
  host.remove()
})

const state: TranscriptState = {
  items: [
    { kind: 'user', key: 'row-1', text: 'Hi' },
    { kind: 'output', key: 'note-1', command: '/help', text: 'See [docs](https://example.com) for more.', format: 'markdown' }
  ],
  running: false
} as TranscriptState

async function draw(onRemoveNote?: (key: string) => void) {
  const path = '../src/renderer/src/components/Transcript.tsx'
  const { Transcript } = await import(/* @vite-ignore */ path)
  act(() => root.render(createElement(Transcript, { state, loading: false, error: null, onRemoveNote })))
}
const rightClick = (target: Element) => {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  act(() => void target.dispatchEvent(event))
  return event
}
const menuLabels = () => [...document.querySelectorAll('.selection-menu [role="menuitem"]')].map(b => b.textContent)

it('quotes separate passages only from the expanded report body and keeps reply selection working', async () => {
  const path = '../src/renderer/src/components/Transcript.tsx'
  const { Transcript } = await import(/* @vite-ignore */ path)
  const items = [
    { kind: 'cron', key: 'report', job: 'Rain', report: 'Rain today. Rain tomorrow. Wind later.' },
    { kind: 'assistant', key: 'reply', text: 'Bring boots.' }
  ]
  const onQuote = vi.fn()
  const quoteDesk = new QuoteDesk()
  const pins = { list: [], pin: vi.fn(), unpin: vi.fn(), label: vi.fn(), showAll: vi.fn(), refresh: vi.fn(), onRevealed: vi.fn() }
  act(() => root.render(createElement(Transcript, { state: { items, running: false }, loading: false, error: null, onQuote, quoteDesk, pins })))
  const select = (selector: string, start: number, end: number, through = selector) => {
    const node = host.querySelector(selector)!
    const range = document.createRange()
    range.setStart(node.firstChild!, start)
    range.setEnd(host.querySelector(through)!.firstChild!, end)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    return rightClick(node).defaultPrevented
  }
  const body = '.cron-report-body p'
  expect(select(body, 0, 4)).toBe(false)
  act(() => host.querySelector<HTMLButtonElement>('.cron-report-head button')!.click())
  expect(select('.cron-report-head strong', 0, 4)).toBe(false)
  expect(select(body, 0, 5, '.assistant p')).toBe(false)
  const quote = (selector: string, start: number, end: number): ReplyReference => {
    expect(select(selector, start, end)).toBe(true)
    expect(menuLabels()).toEqual(selector === body ? ['Copy', 'Quote'] : ['Copy', 'Quote', 'Pin'])
    act(() => document.querySelectorAll<HTMLButtonElement>('.selection-menu button')[1]!.click())
    return onQuote.mock.lastCall![0].reply
  }
  expect(quote('.assistant p', 6, 11)).toMatchObject({ source: 'reply', text: 'boots', passage: true })
  const first = quote(body, 12, 16)
  const second = quote(body, 27, 31)
  expect(first).toMatchObject({ source: 'report', text: 'Rain', passage: true, at: 1 })
  expect(second).toMatchObject({ source: 'report', text: 'Wind', passage: true })
  const chips = addingQuote([{ ...first, comment: 'When?' }], { ...second, comment: 'How strong?' })
  // happy-dom has no layout. Give real matched ranges a box and check the selected showing.
  const rects = vi.spyOn(Range.prototype, 'getClientRects').mockImplementation(function (this: Range) {
    return [new DOMRect(this.startOffset, 0, 10, 10)] as unknown as DOMRectList
  })
  try {
    act(() => quoteDesk.publish(chips))
    const marks = () => [...host.querySelectorAll<HTMLElement>('.quote-mark')].map(mark => mark.style.left)
    expect(marks()).toEqual(['12px', '27px'])
    act(() => quoteDesk.publish([{ author: 'Bot', text: 'Wind' }]))
    expect(marks()).toEqual(['27px'])
  } finally {
    rects.mockRestore()
  }
  expect(parsePartsEnvelope(quotedMessage(chips, 'Details?'))?.parts).toEqual([
    { quote: 'Rain', comment: 'When?' }, { quote: 'Wind', comment: 'How strong?' }
  ])
})

it('jumps from a sent passage to its folded report, never its heading or a later reply', async () => {
  const path = '../src/renderer/src/components/Transcript.tsx'
  const { Transcript } = await import(/* @vite-ignore */ path)
  const text = quotedMessage(['Rain today', 'Daily forecast', 'Later answer'].map(text => ({ author: 'Bot', text })), 'Details?')
  const items = [
    { kind: 'cron', key: 'report', job: 'Daily forecast', report: 'Morning: **Rain** today. Wind later.', acted: true },
    { kind: 'user', key: 'sent', text },
    { kind: 'assistant', key: 'later', text: 'Later answer' }
  ]
  act(() => root.render(createElement(Transcript, { state: { items, running: false }, loading: false, error: null })))
  const cards = [...host.querySelectorAll<HTMLButtonElement>('.quoted-card')]
  expect(cards.map(card => card.disabled)).toEqual([false, true, true])
  const report = host.querySelector<HTMLElement>('.cron-report')!
  report.scrollIntoView = vi.fn()
  act(() => cards[0]!.click())
  expect(report.scrollIntoView).toHaveBeenCalledOnce()
})

it('offers Copy and Remove on a note, and Remove names that note', async () => {
  const removed = vi.fn()
  await draw(removed)
  const note = host.querySelector('.command-output[data-key="note-1"]')!
  const event = rightClick(note.querySelector('.command-name')!)
  expect(event.defaultPrevented).toBe(true)
  expect(menuLabels()).toEqual(['Copy', 'Remove'])
  const remove = [...document.querySelectorAll<HTMLButtonElement>('.selection-menu [role="menuitem"]')].find(b => b.textContent === 'Remove')!
  act(() => remove.click())
  expect(removed).toHaveBeenCalledWith('note-1')
})

it('leaves a link inside a note its own menu', async () => {
  await draw(vi.fn())
  const event = rightClick(host.querySelector('.command-output a[href]')!)
  expect(event.defaultPrevented).toBe(false)
  expect(menuLabels()).toEqual([])
})

it('offers nothing where notes can\'t be removed', async () => {
  await draw()
  const event = rightClick(host.querySelector('.command-output .command-name')!)
  expect(event.defaultPrevented).toBe(false)
  expect(menuLabels()).toEqual([])
})

function copyWith(selection: Partial<Selection> | null) {
  const writeText = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const getSelection = vi.spyOn(window, 'getSelection').mockReturnValue(selection as Selection | null)
  rightClick(host.querySelector('.command-output .command-name')!)
  const copy = [...document.querySelectorAll<HTMLButtonElement>('.selection-menu [role="menuitem"]')].find(b => b.textContent === 'Copy')!
  act(() => copy.click())
  getSelection.mockRestore()
  return writeText
}

it('copies the whole note when nothing in it is selected', async () => {
  await draw(vi.fn())
  expect(copyWith(null)).toHaveBeenCalledWith('See [docs](https://example.com) for more.')
})

it('copies a passage selected inside the note, as selected', async () => {
  await draw(vi.fn())
  const inside = host.querySelector('.command-output .command-name')!
  const writeText = copyWith({ isCollapsed: false, rangeCount: 0, anchorNode: inside, focusNode: inside, toString: () => ' /help ' })
  expect(writeText).toHaveBeenCalledWith(' /help ')
})

it('copies the whole note when the selection runs out of it', async () => {
  await draw(vi.fn())
  const inside = host.querySelector('.command-output .command-name')!
  const outside = [...host.querySelectorAll('*')].find(el => el.textContent === 'Hi' && !el.closest('.command-output'))!
  const writeText = copyWith({ isCollapsed: false, rangeCount: 0, anchorNode: inside, focusNode: outside, toString: () => '/help Hi' })
  expect(writeText).toHaveBeenCalledWith('See [docs](https://example.com) for more.')
})
