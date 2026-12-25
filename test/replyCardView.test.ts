// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import type { CardChat } from '../src/renderer/src/state/cardActions'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  keptGateway: () => ({ http: vi.fn() }),
  shownHostHttp: () => (...args: unknown[]) => http(...args)
}))

// The tests are type-checked without JSX, so a component is loaded by a path the checker doesn't follow.
const component = '../src/renderer/src/components/ReplyCard'
const { ReplyCardView } = (await import(/* @vite-ignore */ component)) as { ReplyCardView: (props: { markup: string; complete: boolean }) => null }
const { CardChatContext } = await import('../src/renderer/src/state/cardActions')
const { CODE_AFTER_MS, forgetReplyCards } = await import('../src/renderer/src/state/replyCards')

const chat = { chat: 'c', host: 'https://a', profile: 'default', sessionIds: ['s1'], canSend: true, taps: true, drops: true, states: true, written: true, send: async () => true, latest: () => null } as CardChat
const root = () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const made = createRoot(host)
  const draw = (context: CardChat | null, complete = true) =>
    act(() => made.render(createElement(CardChatContext.Provider, { value: context }, createElement(ReplyCardView, { markup: '<Text>Hi</Text>', complete }))))
  return { host, made, draw, done: () => act(() => made.unmount()) }
}

beforeEach(() => {
  forgetReplyCards()
  http.mockReset()
  http.mockResolvedValue({ cards: [{ card: { type: 'composed', title: 'Bagels', sections: [{ items: [{ kind: 'text', text: 'Boil first' }] }] }, markdown: 'Hi' }] })
})
afterEach(() => vi.useRealTimers())

describe('a card where the reply writes it', () => {
  it('draws the compiled card, and the code where nothing compiles it', async () => {
    const view = root()
    view.draw(chat)
    await settle()
    expect(view.host.querySelector('.shown-card h4')?.textContent).toBe('Bagels')
    expect(view.host.textContent).toContain('Boil first')
    view.done()
    for (const context of [null, { ...chat, written: false }]) {
      const plain = root()
      plain.draw(context)
      expect(plain.host.textContent).toContain('<Text>Hi</Text>')
      plain.done()
    }
  })

  it('shows a card made before while its dashboard is away', async () => {
    const first = root()
    first.draw(chat)
    await settle()
    first.done()
    const again = root()
    again.draw({ ...chat, written: null })
    expect(again.host.querySelector('.shown-card h4')?.textContent).toBe('Bagels')
    expect(http).toHaveBeenCalledTimes(1)
    again.done()
  })

  it('shows markup with tildes of its own whole as code', () => {
    const markup = '<Text>\n~~~~~\n</Text>'
    const view = root()
    act(() => view.made.render(createElement(CardChatContext.Provider, { value: null }, createElement(ReplyCardView, { markup, complete: true }))))
    expect(view.host.querySelector('code')?.textContent?.trim()).toBe(markup)
    view.done()
  })

  it('waits quietly for the card, then shows the code when none comes', async () => {
    vi.useFakeTimers()
    http.mockReset()
    http.mockReturnValue(new Promise(() => undefined))
    const view = root()
    view.draw(chat, false)
    await act(async () => void vi.advanceTimersByTime(CODE_AFTER_MS * 2))
    expect(view.host.textContent).toBe('Loading…')
    view.draw(chat)
    await act(async () => void vi.advanceTimersByTime(CODE_AFTER_MS))
    expect(view.host.textContent).toContain('<Text>Hi</Text>')
    view.done()
  })
})
