// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parsePartsEnvelope, type QuoteRequest } from '../src/renderer/src/state/quote'
import { useQuoteDesk } from '../src/renderer/src/state/quoteDesk'
import type { TranscriptState } from '../src/renderer/src/state/transcript'

let host: HTMLDivElement
let root: Root
let chatSeq = 0

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    onEvent: () => () => {},
    preferences: { get: () => Promise.resolve({}), set: () => Promise.resolve() }
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  window.getSelection()?.removeAllRanges()
  host.remove()
  vi.useRealTimers()
})

async function renderChat(items: TranscriptState['items'], onSend: (text: string) => void) {
  const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
  const composerPath = '../src/renderer/src/components/Composer.tsx'
  const { Transcript } = await import(/* @vite-ignore */ transcriptPath)
  const { Composer } = await import(/* @vite-ignore */ composerPath)

  const chatId = `chat-${++chatSeq}`
  function Harness() {
    const [quote, setQuote] = useState<QuoteRequest | null>(null)
    const quoteDesk = useQuoteDesk()
    return createElement(
      'div',
      null,
      createElement(Transcript, {
        state: { items, running: false } as TranscriptState,
        loading: false,
        error: null,
        author: 'Hermes',
        chatId,
        onQuote: setQuote,
        quoteDesk
      }),
      createElement(Composer, {
        onSend: (text: string) => {
          onSend(text)
        },
        quote,
        quoteDesk,
        focusKey: chatId,
        draftKey: chatId
      })
    )
  }

  act(() => root.render(createElement(Harness)))
}

function selectText(el: Element, start: number, end: number, detail = 1) {
  const node = el.firstChild!
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  act(() => {
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail }))
    window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, detail }))
    vi.runAllTimers()
  })
}

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('selection quick-reply', () => {
  it('shows the floating pill on drag, double-click, and triple-click selection and lets Enter accumulate and Cmd+Enter send immediately', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    await renderChat(
      [{ kind: 'assistant', key: 'r1', text: 'First sentence here. Second sentence here.', streaming: false }],
      text => sent.push(text)
    )

    const p = host.querySelector('.assistant p')!

    // Double-click word selection shows the floating pill.
    selectText(p, 0, 5, 2)
    expect(host.querySelector('.selection-reply-pill')).not.toBeNull()
    expect(host.querySelectorAll('.selection-reply-pill button').length).toBe(2)

    // Clicking Reply opens the inline quick-reply popover right at the selection.
    act(() => host.querySelector<HTMLButtonElement>('.selection-reply-pill .primary-pill')!.click())
    const popover = host.querySelector('.selection-reply-popover')
    expect(popover).not.toBeNull()
    expect(popover!.getAttribute('role')).toBe('dialog')
    expect(popover!.getAttribute('aria-modal')).toBe('true')

    const input = popover!.querySelector<HTMLTextAreaElement>('textarea.selection-reply-input')!
    setTextareaValue(input, 'Keep this part')

    // Shift+Enter does not submit or close the popover.
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.selection-reply-popover')).not.toBeNull()
    expect(sent).toHaveLength(0)

    // Enter accumulates the quote + comment to the composer and closes the popover without opening QuoteEditor.
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.selection-reply-popover')).toBeNull()
    expect(host.querySelector('.quote-editor')).toBeNull()
    expect(host.querySelectorAll('.quote-chip')).toHaveLength(1)
    expect(sent).toHaveLength(0)

    // Triple-click selection for a second passage, then Cmd+Enter sends right away with both quotes!
    selectText(p, 21, 42, 3)
    expect(host.querySelector('.selection-reply-pill')).not.toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.selection-reply-pill .primary-pill')!.click())
    const input2 = host.querySelector<HTMLTextAreaElement>('textarea.selection-reply-input')!
    setTextareaValue(input2, 'Expand on this')
    act(() => {
      input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
    })

    expect(host.querySelector('.selection-reply-popover')).toBeNull()
    expect(host.querySelectorAll('.quote-chip')).toHaveLength(0)
    expect(sent).toHaveLength(1)
    const parsed = parsePartsEnvelope(sent[0]!)
    expect(parsed).not.toBeNull()
    expect(parsed!.parts).toEqual([
      { quote: 'First', comment: 'Keep this part' },
      { quote: 'Second sentence here.', comment: 'Expand on this' }
    ])
  })

  it('one-click Quote on the pill adds a quote chip quietly without opening QuoteEditor', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    await renderChat([{ kind: 'assistant', key: 'r1', text: 'Check the logs first.', streaming: false }], text => sent.push(text))

    const p = host.querySelector('.assistant p')!
    selectText(p, 10, 14, 2)
    const quoteBtn = host.querySelectorAll<HTMLButtonElement>('.selection-reply-pill button')[1]!
    act(() => quoteBtn.click())

    expect(host.querySelector('.selection-reply-pill')).toBeNull()
    expect(host.querySelector('.quote-editor')).toBeNull()
    expect(host.querySelectorAll('.quote-chip')).toHaveLength(1)
    expect(sent).toHaveLength(0)
  })

  it('Escape cancels the inline popover without adding a quote, and right-click hides the pill', async () => {
    vi.useFakeTimers()
    await renderChat([{ kind: 'assistant', key: 'r1', text: 'Hello world.', streaming: false }], () => {})

    const p = host.querySelector('.assistant p')!
    selectText(p, 0, 5, 2)
    expect(host.querySelector('.selection-reply-pill')).not.toBeNull()

    // Right-click opens SelectionMenu and hides the pill.
    act(() => {
      p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    expect(host.querySelector('.selection-reply-pill')).toBeNull()
    expect(host.querySelector('.selection-menu')).not.toBeNull()

    // Dismiss menu, select again, open popover, press Escape -> no quote added.
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    selectText(p, 6, 11, 2)
    act(() => host.querySelector<HTMLButtonElement>('.selection-reply-pill .primary-pill')!.click())
    const input = host.querySelector<HTMLTextAreaElement>('textarea.selection-reply-input')!
    setTextareaValue(input, 'Never mind')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.selection-reply-popover')).toBeNull()
    expect(host.querySelectorAll('.quote-chip')).toHaveLength(0)
    expect(document.activeElement).toBe(host.querySelector('.composer-wrap textarea'))
  })

  it('does not show the floating pill for a streaming assistant reply', async () => {
    vi.useFakeTimers()
    await renderChat([{ kind: 'assistant', key: 'r1', text: 'Still writing…', streaming: true }], () => {})

    const p = host.querySelector('.assistant p')!
    selectText(p, 0, 5, 2)
    expect(host.querySelector('.selection-reply-pill')).toBeNull()
  })

  it('supports Ctrl+Enter in QuoteEditor to send immediately', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    await renderChat([{ kind: 'assistant', key: 'r1', text: 'Deploy to staging.', streaming: false }], text => sent.push(text))

    const p = host.querySelector('.assistant p')!
    selectText(p, 10, 17, 2)
    // Right-click -> Quote opens QuoteEditor above the composer.
    act(() => {
      p.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
    })
    act(() => host.querySelectorAll<HTMLButtonElement>('.selection-menu button')[1]!.click())
    const editorInput = host.querySelector<HTMLTextAreaElement>('.quote-editor-comment')!
    expect(editorInput).not.toBeNull()
    setTextareaValue(editorInput, 'Sounds good')
    act(() => {
      editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })

    expect(sent).toHaveLength(1)
    const parsed = parsePartsEnvelope(sent[0]!)
    expect(parsed!.parts).toEqual([{ quote: 'staging', comment: 'Sounds good' }])
  })

  it('disables Send in the inline popover when nothing is sendable, announces quiet quotes, and closes QuoteEditor on Ctrl+Enter when unsendable', async () => {
    vi.useFakeTimers()
    const sent: string[] = []
    await renderChat([{ kind: 'assistant', key: 'r1', text: 'Check staging logs.', streaming: false }], text => sent.push(text))

    const p = host.querySelector('.assistant p')!
    selectText(p, 0, 5, 2)
    act(() => host.querySelector<HTMLButtonElement>('.selection-reply-pill .primary-pill')!.click())

    const sendBtn = host.querySelector<HTMLButtonElement>('.selection-reply-actions .primary')!
    expect(sendBtn.disabled).toBe(true)

    // Typing a comment enables Send.
    const input = host.querySelector<HTMLTextAreaElement>('textarea.selection-reply-input')!
    setTextareaValue(input, 'Now sendable')
    expect(host.querySelector<HTMLButtonElement>('.selection-reply-actions .primary')!.disabled).toBe(false)

    // Clearing the comment disables Send again; Enter adds quietly and announces for screen readers.
    setTextareaValue(input, '')
    expect(host.querySelector<HTMLButtonElement>('.selection-reply-actions .primary')!.disabled).toBe(true)
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.selection-reply-popover')).toBeNull()
    expect(host.querySelector('.composer-wrap [role="status"]')?.textContent).toBe('Quote 1')
    expect(sent).toHaveLength(0)

    // Opening QuoteEditor with an empty comment and empty draft: Ctrl+Enter closes the editor (onDone) instead of swallowing the key.
    act(() => host.querySelector<HTMLButtonElement>('.quote-chip-open')!.click())
    const editorInput = host.querySelector<HTMLTextAreaElement>('.quote-editor-comment')!
    expect(host.querySelector<HTMLButtonElement>('.quote-editor-actions .primary')!.disabled).toBe(true)
    act(() => {
      editorInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('.quote-editor')).toBeNull()
    expect(sent).toHaveLength(0)
  })
})
