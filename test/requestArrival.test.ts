// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PendingRequest } from '../src/shared/ipc'
import { forgetArrivals, mayTakeFocus, requestAnnouncement, SAID_FOR_MS } from '../src/renderer/src/state/requestArrival'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../src/renderer/src/gateway', () => ({ gateway: { rpc: vi.fn() } }))

// By a path tsc doesn't follow: the node config that checks tests has no JSX (as clarifySkip.test.ts does).
const component = '../src/renderer/src/components/RequestCard'
const { RequestCard } = (await import(/* @vite-ignore */ component)) as {
  RequestCard: ComponentType<{ request: PendingRequest; arrives?: boolean }>
}

const mounted: Root[] = []
afterEach(() => {
  for (const root of mounted.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
  forgetArrivals()
  vi.useRealTimers()
})

const question = (id: string, text: string, more: Record<string, unknown>[] = []): PendingRequest =>
  ({ id, method: 'clarify', sessionId: 's1', receivedAt: 1, params: { questions: [{ qid: id, question: text, choices: ['Yes', 'No'] }, ...more] } }) as PendingRequest

/** A chat as the window draws it: the transcript, then the composer. */
function chat(draft = '') {
  document.body.innerHTML = '<div class="transcript"><div class="cards"></div></div><div class="composer-wrap"><textarea id="composer-input" aria-label="Message"></textarea></div>'
  const composer = document.querySelector<HTMLTextAreaElement>('#composer-input')!
  composer.value = draft
  composer.focus()
  const root = createRoot(document.querySelector('.cards')!)
  mounted.push(root)
  return {
    composer,
    show: (requests: PendingRequest[], arrives = true) =>
      act(() => root.render(requests.map(request => createElement(RequestCard, { key: request.id, request, arrives }))))
  }
}

const alert = () => document.querySelector('.ask [role="alert"]')?.textContent ?? null
const title = () => document.querySelector('.ask .ask-title')

describe('what a card says when it comes in (issue 4602)', () => {
  it("says Hermes' question, as the phone says a confirmation", () => {
    expect(requestAnnouncement(question('p1', 'Which day?'))).toBe('Hermes asks: Which day?')
  })
  it('counts a batch before its first question', () => {
    expect(requestAnnouncement(question('p1', 'Which day?', [{ qid: 'b', question: 'What time?' }]))).toBe('2 questions. Hermes asks: Which day?')
  })
  it("says an approval's reason", () => {
    const approval = { id: 'a1', method: 'approval', sessionId: 's1', receivedAt: 1, params: { description: 'Delete the old logs', command: 'rm -r logs' } } as PendingRequest
    expect(requestAnnouncement(approval)).toBe('Needs your OK: Delete the old logs')
  })
})

describe('where a card may take the keyboard from', () => {
  it('from nowhere, the transcript or an empty composer', () => {
    document.body.innerHTML = '<div class="transcript"><button id="copy">Copy</button></div><div class="composer-wrap"><textarea aria-label="Message"></textarea></div>'
    expect(mayTakeFocus(null)).toBe(true)
    expect(mayTakeFocus(document.body)).toBe(true)
    expect(mayTakeFocus(document.querySelector('#copy'))).toBe(true)
    expect(mayTakeFocus(document.querySelector('textarea'))).toBe(true)
  })
  it('never from a draft, another card, a menu or the rest of the window', () => {
    document.body.innerHTML = `
      <div class="composer-wrap"><textarea aria-label="Message">half a sentence</textarea></div>
      <div class="transcript"><section class="ask"><button id="yes">Yes</button></section><div role="menu"><button role="menuitem" id="item">Rename</button></div></div>
      <nav><button id="chats">Chats</button></nav>
      <input id="search" aria-label="Search">`
    expect(mayTakeFocus(document.querySelector('textarea'))).toBe(false)
    expect(mayTakeFocus(document.querySelector('#yes'))).toBe(false)
    expect(mayTakeFocus(document.querySelector('#item'))).toBe(false)
    expect(mayTakeFocus(document.querySelector('#chats'))).toBe(false)
    // An empty field that isn't the composer (a search box) is still the user's.
    expect(mayTakeFocus(document.querySelector('#search'))).toBe(false)
  })
  it("never from the other pane's chat or a quote's comment, given the card", () => {
    document.body.innerHTML = `
      <main><div class="transcript"><section class="ask" id="card"><span>A question</span></section><button id="copy">Copy</button></div>
        <div class="composer-wrap"><div class="quote-editor"><textarea aria-label="Comment"></textarea></div><textarea id="main" aria-label="Message"></textarea></div></main>
      <aside class="beside-chat"><div class="transcript"><button id="beside-copy">Copy</button></div><div class="composer-wrap"><textarea id="beside" aria-label="Message"></textarea></div></aside>`
    const card = document.querySelector('#card')
    expect(mayTakeFocus(document.querySelector('#main'), card)).toBe(true)
    expect(mayTakeFocus(document.querySelector('#copy'), card)).toBe(true)
    expect(mayTakeFocus(document.querySelector('.quote-editor textarea'), card)).toBe(false)
    expect(mayTakeFocus(document.querySelector('#beside'), card)).toBe(false)
    expect(mayTakeFocus(document.querySelector('#beside-copy'), card)).toBe(false)
  })
})

describe("a card in the chat on screen, for a screen reader", () => {
  it('is a heading, says itself once and takes the keyboard from an empty composer', () => {
    const { show } = chat()
    show([question('p1', 'Which day?')])
    expect(title()?.getAttribute('role')).toBe('heading')
    expect(document.activeElement).toBe(title())
    expect(alert()).toBe('Hermes asks: Which day?')
    // Drawn again (a new read of the waiting list): not said or gone to twice.
    show([])
    show([question('p1', 'Which day?')])
    expect(alert()).toBe('')
  })

  it('leaves a draft alone, and still says the card', () => {
    const { show, composer } = chat('Actually, also')
    show([question('p1', 'Which day?')])
    expect(document.activeElement).toBe(composer)
    expect(alert()).toBe('Hermes asks: Which day?')
  })

  it('gives the keyboard back to the composer once answered, and the next question takes it again', async () => {
    const { show, composer } = chat()
    show([question('p1', 'Which day?')])
    document.querySelector<HTMLButtonElement>('.ask-choice')!.focus()
    show([])
    await act(() => new Promise(done => setTimeout(done, 5)))
    expect(document.activeElement).toBe(composer)
    show([question('p2', 'What time?')])
    expect(document.activeElement).toBe(title())
  })

  it('in a window behind another app, waits to be said until the window is used again', () => {
    const focused = vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const { show } = chat()
    show([question('p1', 'Which day?')])
    expect(alert()).toBe('')
    expect(document.activeElement).not.toBe(title())
    focused.mockReturnValue(true)
    act(() => window.dispatchEvent(new Event('focus')))
    expect(alert()).toBe('Hermes asks: Which day?')
    expect(document.activeElement).toBe(title())
    focused.mockRestore()
  })

  it('empties its live line after a while, so reading the card meets the question once', () => {
    vi.useFakeTimers()
    const { show } = chat()
    show([question('p1', 'Which day?')])
    expect(alert()).toBe('Hermes asks: Which day?')
    act(() => vi.advanceTimersByTime(SAID_FOR_MS))
    expect(alert()).toBe('')
  })

  it('in the Needs you list neither says itself nor moves the keyboard', () => {
    const { show, composer } = chat()
    show([question('p1', 'Which day?')], false)
    expect(document.activeElement).toBe(composer)
    expect(alert()).toBeNull()
    expect(title()?.getAttribute('role')).toBe('heading')
  })
})
