// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { settle } from './hookHarness'

// Holding Send while a turn runs picks Steer, Queue or Interrupt for that one message (desktop#2208).
type Sent = { text: string; extras: unknown }
let host: HTMLElement
let root: Root
let sent: Sent[]
// A draft outlives its composer, so each test is its own chat: a file one test stages must not reach the next.
let chat = 0

beforeEach(() => {
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {}
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  sent = []
  chat++
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function setDraft(value: string) {
  const field = host.querySelector<HTMLTextAreaElement>('#composer-input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function render(props: Record<string, unknown>, draft = 'hello') {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
  act(() =>
    root.render(
      createElement(Composer as never, {
        placeholder: 'Message',
        disabled: false,
        onSend: (text: string, _files: unknown, extras?: unknown) => {
          sent.push({ text, extras })
        },
        onStop: () => undefined,
        focusKey: `chat-a-${chat}`,
        draftKey: `chat-a-${chat}`,
        ...props
      } as never)
    )
  )
  await settle()
  if (draft) setDraft(draft)
  await settle()
}

const sendButton = () => host.querySelector<HTMLButtonElement>('button.send:not(.stop)')!
const menu = () => host.querySelector('[role="menu"].composer-busy-menu')
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))
const fire = (el: Element, type: string, init: object = {}) => act(() => void el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })))
const items = () => Array.from(host.querySelectorAll<HTMLButtonElement>('.composer-busy-menu [role="menuitem"]'))
const key = (el: Element, name: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })))

async function hold() {
  fire(sendButton(), 'pointerdown')
  await act(async () => void (await wait(520)))
}

describe('Send button, a mode for one message', () => {
  it('a short press sends once, as before, with no menu', async () => {
    await render({ running: true, chooseBusyMode: true })
    fire(sendButton(), 'pointerdown')
    fire(sendButton(), 'pointerup')
    fire(sendButton(), 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: undefined }])
    expect(menu()).toBeNull()
  })

  it('a hold opens the three choices and the release sends nothing', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    expect(items().map(i => i.textContent)).toEqual(['Steer', 'Queue', 'Interrupt'])
    fire(sendButton(), 'pointerup')
    fire(sendButton(), 'click')
    await settle()
    expect(sent).toEqual([])
    expect(menu()).not.toBeNull()
  })

  it.each([
    [0, 'steer'],
    [1, 'queue'],
    [2, 'interrupt']
  ])('choice %i sends that one message once with %s', async (at, mode) => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(items()[at]!, 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: { busyMode: mode } }])
    expect(menu()).toBeNull()
  })

  it('the next plain click on Send carries no mode: the choice was for one message', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(items()[0]!, 'click')
    await settle()
    setDraft('next')
    await settle()
    fire(sendButton(), 'click')
    await settle()
    expect(sent.map(s => s.extras)).toEqual([{ busyMode: 'steer' }, undefined])
  })

  it('right-click opens the menu without sending', async () => {
    await render({ running: true, chooseBusyMode: true })
    fire(sendButton(), 'contextmenu', { button: 2 })
    expect(menu()).not.toBeNull()
    expect(sent).toEqual([])
  })

  it('ArrowUp on the focused button opens it, arrows move, a pick sends', async () => {
    await render({ running: true, chooseBusyMode: true })
    key(sendButton(), 'ArrowUp')
    expect(menu()).not.toBeNull()
    expect(document.activeElement).toBe(items()[0])
    key(items()[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(items()[1])
    fire(items()[1]!, 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: { busyMode: 'queue' } }])
  })

  it('Escape closes without sending', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(menu()).toBeNull()
    expect(sent).toEqual([])
  })

  it('a click outside closes without sending', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(document.body, 'click')
    expect(menu()).toBeNull()
    expect(sent).toEqual([])
  })

  it('is not offered when idle', async () => {
    await render({ running: false, chooseBusyMode: true })
    await hold()
    fire(sendButton(), 'contextmenu', { button: 2 })
    key(sendButton(), 'ArrowUp')
    expect(menu()).toBeNull()
    expect(sendButton().getAttribute('aria-haspopup')).toBeNull()
    expect(sent).toEqual([])
  })

  it('is not offered where the modes do not apply (rooms, Quick ask)', async () => {
    await render({ running: true })
    await hold()
    fire(sendButton(), 'contextmenu', { button: 2 })
    expect(menu()).toBeNull()
  })

  it('closes when the turn ends', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    await render({ running: false, chooseBusyMode: true }, '')
    expect(menu()).toBeNull()
  })

  // Closing under the user's focus must not drop it on the page (maintainer's review of desktop#2471).
  it.each([
    ['the turn ends', { running: false }],
    ['the connection drops', { running: true, disabled: true }]
  ])('puts focus back in the message box when %s under an open menu', async (_, change) => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    expect(menu()!.contains(document.activeElement)).toBe(true)
    await render({ chooseBusyMode: true, ...change }, '')
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(host.querySelector('textarea'))
  })

  it('moves no focus when the turn ends with no menu open', async () => {
    await render({ running: true, chooseBusyMode: true })
    sendButton().focus()
    await render({ running: false, chooseBusyMode: true }, '')
    expect(document.activeElement).toBe(sendButton())
  })

  it('hold, slide onto a choice and release picks it once', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    const wrap = host.querySelector('.composer-send-wrap')!
    fire(sendButton(), 'pointerleave')
    fire(items()[2]!, 'pointerup')
    fire(wrap, 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: { busyMode: 'interrupt' } }])
    expect(menu()).toBeNull()
  })

  it('hold, slide off the menu and release sends nothing, and the next click on Send sends', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(sendButton(), 'pointerleave')
    fire(document.body, 'pointerup')
    fire(document.body, 'click')
    await act(async () => void (await wait(10)))
    expect(sent).toEqual([])
    expect(menu()).toBeNull()
    fire(sendButton(), 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: undefined }])
  })

  it('a turn that ends during the hold opens nothing, and the release on idle Send sends', async () => {
    await render({ running: true, chooseBusyMode: true })
    fire(sendButton(), 'pointerdown')
    await act(async () => void (await wait(150)))
    await render({ running: false, chooseBusyMode: true }, '')
    await act(async () => void (await wait(400)))
    fire(sendButton(), 'pointerup')
    fire(sendButton(), 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: undefined }])
    await render({ running: true, chooseBusyMode: true }, '')
    expect(menu()).toBeNull()
  })

  async function attach() {
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File(['x'], 'a.txt', { type: 'text/plain' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    act(() => void input.dispatchEvent(new Event('change', { bubbles: true })))
    await act(async () => void (await wait(100)))
  }

  it.each([[0, 'queue'], [1, 'interrupt']])('with a file it offers Queue and Interrupt, never Steer, and choice %i sends %s', async (at, mode) => {
    await render({ running: true, chooseBusyMode: true, canAttach: true, filesInterrupt: true })
    await attach()
    expect(sendButton().title).toBe('Send. Hold to queue or interrupt')
    await hold()
    expect(items().map(item => item.textContent)).toEqual(['Queue', 'Interrupt'])
    fire(items()[at]!, 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: { busyMode: mode } }])
  })

  it('is offered with a file whose words start like a command, which go as a message', async () => {
    await render({ running: true, chooseBusyMode: true, canAttach: true, filesInterrupt: true }, '/note this is the one')
    expect(sendButton().title).toBe('Send')
    await attach()
    expect(sendButton().title).toBe('Send. Hold to queue or interrupt')
  })

  it('is not offered with a file where Hermes only queues files', async () => {
    await render({ running: true, chooseBusyMode: true, canAttach: true })
    await attach()
    fire(sendButton(), 'contextmenu', { button: 2 })
    expect(host.querySelector('.send-wrap, .composer-send-wrap')).not.toBeNull()
    expect(menu()).toBeNull()
  })

  it('closes when the message can no longer go (disconnect)', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    await render({ running: true, chooseBusyMode: true, disabled: true }, '')
    expect(menu()).toBeNull()
  })

  it('a hold begun in one chat does not open the menu in the next', async () => {
    await render({ running: true, chooseBusyMode: true })
    fire(sendButton(), 'pointerdown')
    await act(async () => void (await wait(100)))
    await render({ running: true, chooseBusyMode: true, focusKey: 'chat-b', draftKey: 'chat-b' }, 'other words')
    await act(async () => void (await wait(450)))
    expect(menu()).toBeNull()
  })

  it('is not offered for a slash command', async () => {
    await render({ running: true, chooseBusyMode: true }, '/model foo')
    await hold()
    fire(sendButton(), 'contextmenu', { button: 2 })
    expect(menu()).toBeNull()
  })

  const field = () => host.querySelector<HTMLTextAreaElement>('#composer-input')!

  it.each([
    [0, 'steer'],
    [1, 'queue'],
    [2, 'interrupt']
  ])('after picking choice %i focus is back in the message box', async (at) => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(items()[at]!, 'click')
    await settle()
    expect(document.activeElement).toBe(field())
  })

  it('after a slide-and-release pick focus is back in the message box', async () => {
    await render({ running: true, chooseBusyMode: true })
    await hold()
    fire(items()[1]!, 'pointerup')
    await settle()
    expect(document.activeElement).toBe(field())
  })

  it('a short press moves no focus', async () => {
    await render({ running: true, chooseBusyMode: true })
    act(() => sendButton().focus())
    fire(sendButton(), 'pointerdown')
    fire(sendButton(), 'pointerup')
    fire(sendButton(), 'click')
    await settle()
    expect(document.activeElement).not.toBe(field())
  })

  it('Tab closes the menu without sending and leaves the key to move on from Send', async () => {
    await render({ running: true, chooseBusyMode: true })
    key(sendButton(), 'ArrowUp')
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
    act(() => void items()[0]!.dispatchEvent(tab))
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(sendButton())
    expect(tab.defaultPrevented).toBe(false)
    expect(sent).toEqual([])
  })

  it('focus moving away closes the menu, moving between choices does not', async () => {
    await render({ running: true, chooseBusyMode: true })
    key(sendButton(), 'ArrowUp')
    act(() => items()[2]!.focus())
    expect(menu()).not.toBeNull()
    act(() => field().focus())
    expect(menu()).toBeNull()
    expect(document.activeElement).toBe(field())
    expect(sent).toEqual([])
  })

  it('a press inside the menu keeps focus where it is', async () => {
    await render({ running: true, chooseBusyMode: true })
    key(sendButton(), 'ArrowUp')
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => void menu()!.dispatchEvent(press))
    expect(press.defaultPrevented).toBe(true)
  })

  it('End and Home go to the last and first choice', async () => {
    await render({ running: true, chooseBusyMode: true })
    key(sendButton(), 'ArrowUp')
    key(items()[0]!, 'End')
    expect(document.activeElement).toBe(items()[2])
    key(items()[2]!, 'Home')
    expect(document.activeElement).toBe(items()[0])
  })

  it('the tooltip says Send can be held only while the menu is offered', async () => {
    const hint = 'Send. Hold to steer, queue or interrupt'
    await render({ running: true, chooseBusyMode: true })
    expect(sendButton().title).toBe(hint)
    expect(sendButton().getAttribute('aria-label')).toBe('Send')
    await render({ running: false, chooseBusyMode: true }, '')
    expect(sendButton().title).toBe('Send')
    await render({ running: true }, '')
    expect(sendButton().title).toBe('Send')
    await render({ running: true, chooseBusyMode: true }, '/model foo')
    expect(sendButton().title).toBe('Send')
  })
})

describe('what a plain send does while a turn runs (desktop#2623)', () => {
  const working = { running: true, chooseBusyMode: true, filesInterrupt: true, goalActive: true }
  const hint = () => host.querySelector('.composer-row .hint')?.textContent
  const warning = () => [...host.querySelectorAll('.composer-notice')].find(each => each.textContent?.includes('can pause the goal'))

  it.each([
    ['steer', 'Steer'],
    ['interrupt', 'Interrupt'],
    ['queue', 'Queue']
  ])('%s is named beside Send once there are words', async (busyMode, name) => {
    await render({ ...working, busyMode }, '')
    expect(hint()).toBe('Esc stops')
    setDraft('hello')
    await settle()
    expect(hint()).toBe(`Sends as ${name} · Esc stops`)
  })

  it.each(['steer', 'interrupt'])('%s into a goal says it can pause it, and Queue sends that message queued', async busyMode => {
    await render({ ...working, busyMode })
    expect(warning()).toBeTruthy()
    fire(warning()!.querySelector('button')!, 'click')
    await settle()
    expect(sent).toEqual([{ text: 'hello', extras: { busyMode: 'queue' } }])
    expect(warning()).toBeUndefined()
    expect(document.activeElement?.id).toBe('composer-input')
  })

  it.each([
    ['Queue is the setting', { busyMode: 'queue' }, 'hello'],
    ['no goal runs', { busyMode: 'interrupt', goalActive: false }, 'hello'],
    ['no turn runs', { busyMode: 'interrupt', running: false }, 'hello'],
    ['hermes dashboard runs the turn', { busyMode: 'interrupt', filesInterrupt: false }, 'hello'],
    ['the draft is a slash command', { busyMode: 'interrupt' }, '/goal pause'],
    ['nothing is typed', { busyMode: 'interrupt' }, '']
  ])('says nothing about the goal when %s', async (_why, props, draft) => {
    await render({ ...working, ...props }, draft)
    expect(warning()).toBeUndefined()
  })

  it('the menu says which modes can pause the goal, when Queue is the setting too', async () => {
    await render({ ...working, busyMode: 'queue' })
    await hold()
    expect(items().map(each => each.textContent)).toEqual(['Steer Can pause the goal', 'Queue', 'Interrupt Can pause the goal'])
  })

  it('the menu says nothing about a goal that is not running', async () => {
    await render({ ...working, busyMode: 'queue', goalActive: false })
    await hold()
    expect(items().map(each => each.textContent)).toEqual(['Steer', 'Queue', 'Interrupt'])
  })
})
