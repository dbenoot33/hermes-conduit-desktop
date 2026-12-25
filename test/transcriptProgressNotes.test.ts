// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyTranscript, type TranscriptItem, type TranscriptState } from '../src/renderer/src/state/transcript'

// Saved chats draw Hermes' projected progress notes as assistant rows (#2227). A note is not a
// reply: it carries none of a reply's controls, and a note trailing an answer must not turn an
// earlier unsaved answer into the newest reply for reactions, speed or provider stamps (desktop#2239).

const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
let Transcript: Parameters<typeof createElement>[0]

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  Transcript ??= ((await import(/* @vite-ignore */ transcriptPath)) as { Transcript: typeof Transcript }).Transcript
})

let host: HTMLDivElement | null = null
let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host?.remove()
  host = null
  vi.restoreAllMocks()
})

const userRow: TranscriptItem = { kind: 'user', key: 'row-0', text: 'Hi' }

function noteRow(key: string, source: string, text = 'Checking the path.'): TranscriptItem {
  return { kind: 'assistant', key, commentaryOf: source, text, streaming: false }
}

function answerRow(key: string, rowId?: number, text = 'The answer.'): TranscriptItem {
  return { kind: 'assistant', key, text, streaming: false, ...(rowId != null ? { rowId } : {}) }
}

function show(items: TranscriptItem[]) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const state: TranscriptState = { ...emptyTranscript, items }
  const pins = { list: [], pin: vi.fn(), unpin: vi.fn(), label: vi.fn(), showAll: vi.fn(), refresh: vi.fn(), onRevealed: vi.fn() }
  const replySpeeds = {
    byRow: new Map([[5, 42]]),
    unsaved: 55,
    providersByRow: new Map([[5, ['DeepInfra']]]),
    unsavedProviders: ['Groq']
  }
  act(() =>
    root!.render(
      createElement(Transcript as never, {
        state,
        loading: false,
        error: null,
        onQuote: vi.fn(),
        onCommand: vi.fn(),
        onBranch: vi.fn(),
        onReact: vi.fn(),
        pins,
        replySpeeds,
        face: (moving: boolean) => createElement('span', { className: moving ? 'face-moving' : 'face-still' })
      })
    )
  )
}

const row = (key: string) => host!.querySelector<HTMLElement>(`.assistant[data-key="${key}"]`)!

function menuLabels(key: string): string[] {
  const more = row(key).querySelector<HTMLButtonElement>('button[aria-label="More"]')!
  act(() => more.click())
  return [...row(key).querySelectorAll('.message-menu [role="menuitem"]')].map(item => item.textContent ?? '')
}

const hasReactButton = (key: string) => row(key).querySelector('button[aria-label="React to this response"]') !== null
const speedStamp = (key: string) => row(key).querySelector('.reply-speed')?.textContent ?? null
const providerStamp = (key: string) => row(key).querySelector('.reply-provider')?.textContent ?? null

function assertNoReplyControls(key: string) {
  expect(hasReactButton(key)).toBe(false)
  expect(speedStamp(key)).toBeNull()
  expect(providerStamp(key)).toBeNull()
  const labels = menuLabels(key)
  expect(labels).not.toContain('Retry')
  expect(labels).not.toContain('Branch')
  expect(labels).not.toContain('Pin reply')
}

function rightClick(target: Element) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })
  act(() => void target.dispatchEvent(event))
}

function selectWords(key: string, words: string) {
  const paragraph = row(key).querySelector('p')!
  const text = paragraph.firstChild as Text
  const start = text.data.indexOf(words)
  expect(start).toBeGreaterThanOrEqual(0)
  const range = document.createRange()
  range.setStart(text, start)
  range.setEnd(text, start + words.length)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

const selectionLabels = () => [...document.querySelectorAll('.selection-menu [role="menuitem"]')].map(item => item.textContent ?? '')

describe('projected progress notes in the transcript', () => {
  it('keeps the reply controls on the answer and none on a note before it', () => {
    show([userRow, noteRow('row-5-commentary-0', 'row-5'), answerRow('row-5', 5)])
    assertNoReplyControls('row-5-commentary-0')
    expect(row('row-5-commentary-0').querySelector('.face-moving')).toBeNull()
    expect(row('row-5').querySelector('.face-moving')).not.toBeNull()
    expect(hasReactButton('row-5')).toBe(true)
    expect(speedStamp('row-5')).toBe('42 tok/s')
    expect(providerStamp('row-5')).toBe('via DeepInfra')
    expect(menuLabels('row-5')).toEqual(expect.arrayContaining(['Retry', 'Branch', 'Pin reply']))
  })

  it('keeps the reply controls on a saved answer with a note after it', () => {
    show([userRow, answerRow('row-5', 5), noteRow('row-5-commentary-0', 'row-5')])
    assertNoReplyControls('row-5-commentary-0')
    // A trailing note is no reply: it does not move the face or stand in as the newest reply.
    expect(host!.querySelector('.face-moving')).toBeNull()
    expect(row('row-5-commentary-0').querySelector('.face-still')).not.toBeNull()
    expect(hasReactButton('row-5')).toBe(true)
    expect(speedStamp('row-5')).toBe('42 tok/s')
    expect(providerStamp('row-5')).toBe('via DeepInfra')
    expect(menuLabels('row-5')).toEqual(expect.arrayContaining(['Retry', 'Branch', 'Pin reply']))
  })

  it('does not make an earlier unsaved answer the newest reply through a trailing note', () => {
    show([userRow, answerRow('live'), noteRow('live-commentary-0', 'live')])
    // The unsaved speed/provider and the newest-role reaction belong to no row while a note trails.
    expect(hasReactButton('live')).toBe(false)
    expect(speedStamp('live')).toBeNull()
    expect(providerStamp('live')).toBeNull()
    expect(host!.querySelector('.face-moving')).toBeNull()
    // Ordinary answer controls still work on the answer, and the note still has none.
    expect(menuLabels('live')).toEqual(expect.arrayContaining(['Retry', 'Branch', 'Pin reply']))
    assertNoReplyControls('live-commentary-0')
  })

  it('offers passage Pin on a reply’s selected words but not on a note’s', () => {
    show([userRow, answerRow('row-5', 5, 'The answer stands.'), noteRow('row-5-commentary-0', 'row-5', 'Checking the path.')])
    selectWords('row-5', 'answer')
    rightClick(row('row-5').querySelector('p')!)
    expect(selectionLabels()).toEqual(expect.arrayContaining(['Copy', 'Quote', 'Pin']))
    selectWords('row-5-commentary-0', 'path')
    rightClick(row('row-5-commentary-0').querySelector('p')!)
    const labels = selectionLabels()
    expect(labels).toContain('Copy')
    expect(labels).not.toContain('Pin')
  })
})
