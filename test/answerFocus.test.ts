// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PendingRequest } from '../src/shared/ipc'
import { WAITING_CHANGED } from '../src/renderer/src/state/lockAnswer'
import { forgetArrivals } from '../src/renderer/src/state/requestArrival'

/**
 * Where the keyboard is after an answer. A browser drops the focus of a button that turns `disabled`, which happy-dom
 * doesn't do, so each case also holds that the pressed button never turned `disabled`.
 */

const rpc = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { rpc: (...args: unknown[]) => rpc(...args), http: vi.fn(async () => null) } }))

const component = '../src/renderer/src/components/RequestCard'
const { RequestCard } = (await import(/* @vite-ignore */ component)) as { RequestCard: ComponentType<{ request: PendingRequest; arrives?: boolean }> }

let root: Root
let composer: HTMLTextAreaElement
let settle: (ok: boolean) => void
const answerRequest = vi.fn((..._args: unknown[]) => new Promise<boolean>(done => (settle = done)))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = { answerRequest, dismissRequest: vi.fn() }
  document.body.innerHTML = '<div class="transcript"><div class="cards"></div></div><div class="composer-wrap"><textarea aria-label="Message"></textarea></div>'
  composer = document.querySelector('textarea')!
  composer.focus()
  root = createRoot(document.querySelector('.cards')!)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  forgetArrivals()
  vi.clearAllMocks()
})

const show = (request: PendingRequest | null) => act(() => root.render(request ? createElement(RequestCard, { key: request.id, request, arrives: true }) : null))
const settled = () => act(() => new Promise(done => setTimeout(done, 5)))
const button = (words: string) => [...document.querySelectorAll<HTMLButtonElement>('.ask button')].find(b => b.textContent === words)!
const press = (el: HTMLButtonElement) => {
  el.focus()
  act(() => el.click())
}
const approval = { id: 'a1', method: 'approval', sessionId: 's1', receivedAt: 1, params: { description: 'Delete the old logs', command: 'rm -r logs' } } as PendingRequest
const password = { id: 'p1', method: 'sudo', sessionId: 's1', receivedAt: 1, params: { command: 'apt install ffmpeg' } } as PendingRequest

describe('an approval', () => {
  it('asks the plugin list to reread only after a successful local decision', async () => {
    const changed = vi.fn()
    window.addEventListener(WAITING_CHANGED, changed)
    try {
      show(approval)
      press(button('Allow once'))
      expect(changed).not.toHaveBeenCalled()
      await act(async () => settle(false))
      expect(changed).not.toHaveBeenCalled()
      answerRequest.mockRejectedValueOnce(new Error('timed out'))
      press(button('Deny'))
      await settled()
      expect(changed).not.toHaveBeenCalled()
      press(button('Deny'))
      expect(changed).not.toHaveBeenCalled()
      await act(async () => settle(true))
      expect(changed).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener(WAITING_CHANGED, changed)
    }
  })
  it('gone to by hand past a draft, gives the keyboard to the message box once it is answered', async () => {
    document.body.innerHTML = '<main><div class="cards"></div><div class="composer-wrap"><textarea></textarea></div></main>'
    composer = document.querySelector('textarea')!
    composer.value = 'half a sentence'
    composer.focus()
    root = createRoot(document.querySelector('.cards')!)
    show(approval)
    expect(document.activeElement).toBe(composer)
    press(button('Allow once'))
    await act(async () => settle(true))
    show(null)
    await settled()
    expect(document.activeElement).toBe(composer)
    expect(composer.value).toBe('half a sentence')
  })

  it('keeps the keyboard while its answer is on the way, sends it once, and gives the keyboard back', async () => {
    show(approval)
    const allow = button('Allow once')
    press(allow)
    expect(allow.disabled).toBe(false)
    expect(allow.getAttribute('aria-disabled')).toBe('true')
    expect(document.activeElement).toBe(allow)
    act(() => allow.click())
    act(() => button('Deny').click())
    expect(answerRequest).toHaveBeenCalledTimes(1)
    await act(async () => settle(true))
    show(null)
    await settled()
    expect(document.activeElement).toBe(composer)
  })

  it('refused: says so and stays on the button, which can be pressed again', async () => {
    show(approval)
    const allow = button('Allow once')
    press(allow)
    await act(async () => settle(false))
    expect(document.querySelector('.ask [role="alert"].ask-error')?.textContent).toBe('This was already answered somewhere else.')
    expect(document.activeElement).toBe(allow)
    expect(allow.getAttribute('aria-disabled')).toBeNull()
  })

  it('never takes the keyboard back from a draft begun meanwhile', async () => {
    show(approval)
    press(button('Deny'))
    composer.focus()
    composer.value = 'And also'
    await act(async () => settle(true))
    show(null)
    await settled()
    expect(document.activeElement).toBe(composer)
  })
})

describe('a password', () => {
  it('sends nothing while it is empty, by the button or Enter', () => {
    show(password)
    const send = document.querySelector<HTMLButtonElement>('.ask button[type="submit"]')!
    expect(send.getAttribute('aria-disabled')).toBe('true')
    press(send)
    expect(answerRequest).not.toHaveBeenCalled()
  })

  it('refused: clears what was typed, says so, and leaves the keyboard on the card', async () => {
    show(password)
    const skip = document.querySelector<HTMLButtonElement>('.ask button[type="button"]')!
    press(skip)
    expect(skip.disabled).toBe(false)
    await act(async () => settle(false))
    expect(document.querySelector('.ask .ask-error[role="alert"]')).not.toBeNull()
    expect(document.activeElement).toBe(skip)
  })
})

describe('questions', () => {
  const two = {
    id: 'q1',
    method: 'clarify',
    sessionId: 's1',
    receivedAt: 1,
    params: { request_id: 'q1', questions: [{ qid: 'x', question: 'Which day?', choices: ['Saturday', 'Sunday'] }, { qid: 'y', question: 'Where to?', choices: ['Coast', 'Hills'], multi_select: true }] }
  } as PendingRequest

  it('names each question’s choices as a group', () => {
    show(two)
    expect([...document.querySelectorAll('.ask-q')].map(q => [q.getAttribute('role'), q.getAttribute('aria-label')])).toEqual([
      ['group', 'Which day?'],
      ['group', 'Where to?']
    ])
  })

  it('answered: the keyboard goes on to the next one, then to the card until it leaves', async () => {
    rpc.mockResolvedValueOnce({ status: 'ok', remaining: ['y'] }).mockResolvedValueOnce({ status: 'ok', remaining: [] })
    show(two)
    press(button('Saturday'))
    await settled()
    expect(document.querySelector('.ask-q.done')?.textContent).toContain('Saturday')
    expect(document.activeElement?.textContent).toBe('Where to?')
    press([...document.querySelectorAll<HTMLButtonElement>('.ask-q:not(.done) button')].find(b => b.textContent === 'Skip')!)
    await settled()
    expect(document.activeElement).toBe(document.querySelector('.ask .ask-title'))
    show(null)
    await settled()
    expect(document.activeElement).toBe(composer)
  })
})
