// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { settle } from './hookHarness'
import { composerDrafts, draftStoreKey } from '../src/renderer/src/state/composerDrafts'
import { giveBackQueueWords, returnedDraft } from '../src/renderer/src/state/queueReturn'

/**
 * The queue dock's Steer / Interrupt / Resend that couldn't send a message's words hand them back for the composer
 * (desktop#2031's review fix). They belong to the chat the action was taken in and follow the failed-send rule:
 * joined after newer typed words (desktop#1116's review), never replacing a draft and never landing in another chat's
 * composer (issue 2052).
 */

beforeEach(() => {
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {}
})

async function composerModule() {
  const path = '../src/renderer/src/components/Composer'
  return (await import(/* @vite-ignore */ path)) as { Composer: unknown }
}

async function mount(root: Root, focusKey: string) {
  const { Composer } = await composerModule()
  act(() =>
    root.render(
      createElement(Composer as never, {
        key: focusKey,
        placeholder: 'Message',
        running: false,
        disabled: false,
        onSend: () => new Promise<boolean>(() => undefined),
        onStop: () => undefined,
        focusKey
      } as never)
    )
  )
  await settle()
}

async function type(host: HTMLElement, value: string) {
  const field = host.querySelector<HTMLTextAreaElement>('#composer-input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

const field = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>('#composer-input')!.value

function setUp() {
  const host = document.createElement('div')
  document.body.append(host)
  return { host, root: createRoot(host) }
}

describe('a queue action’s unsent words come back to the chat they belong to (issue 2052)', () => {
  it('keeps the chat’s typed draft and joins the returning words after it, never replacing it', async () => {
    const key = draftStoreKey('', 'queue-typed')
    composerDrafts.save(key, { text: 'typed answer', attachments: [], quotes: [] })
    await giveBackQueueWords(key, async () => 'interrupted queued words', 'Hermes')
    expect(composerDrafts.peek(key)?.text).toBe('typed answer\n\ninterrupted queued words')
  })

  it('lands in the composer showing its chat, joined with what is typed there now', async () => {
    const { host, root } = setUp()
    await mount(root, 'queue-shown')
    await type(host, 'typed in the field')
    await act(async () => {
      await giveBackQueueWords(draftStoreKey('', 'queue-shown'), async () => 'returned words', 'Hermes')
    })
    await settle()
    expect(field(host)).toBe('typed in the field\n\nreturned words')
    act(() => root.unmount())
  })

  it('goes to the switched-from chat’s own draft, leaving the chat now open untouched', async () => {
    const a = draftStoreKey('', 'queue-chat-a')
    const b = draftStoreKey('', 'queue-chat-b')
    const { host, root } = setUp()
    await mount(root, 'queue-chat-b')
    await type(host, 'draft in chat b')
    let release: (words: string | null) => void = () => undefined
    const pending = giveBackQueueWords(
      a,
      () => new Promise<string | null>(resolve => (release = resolve)),
      'Hermes'
    )
    // The click was handled in chat A's composer; the user switched to chat B before the cancel came back.
    await act(async () => {
      release('queued words from chat a')
      await pending
    })
    await settle()
    expect(field(host)).toBe('draft in chat b')
    expect(composerDrafts.peek(b)?.text).toBe('draft in chat b')
    expect(composerDrafts.peek(a)?.text).toBe('queued words from chat a')
    act(() => root.unmount())
    // Returning to chat A brings its words back.
    const again = setUp()
    await mount(again.root, 'queue-chat-a')
    expect(field(again.host)).toBe('queued words from chat a')
    act(() => again.root.unmount())
  })

  it('creates no draft when the action sent its words itself', async () => {
    const key = draftStoreKey('', 'queue-sent')
    await giveBackQueueWords(key, async () => null, 'Hermes')
    expect(composerDrafts.peek(key)).toBeNull()
  })

  it('brings a queued message’s quoted reply back as its quote chip and its own words', async () => {
    const key = draftStoreKey('', 'queue-quoted')
    composerDrafts.save(key, { text: 'typed answer', attachments: [], quotes: [] })
    const words = '[Replying to your earlier message]\n> the earlier reply\n\nmy queued words'
    expect(returnedDraft(words, 'Hermes')).toEqual({
      text: 'my queued words',
      attachments: [],
      quotes: [{ author: 'Hermes', text: 'the earlier reply' }]
    })
    await giveBackQueueWords(key, async () => words, 'Hermes')
    const kept = composerDrafts.peek(key)!
    expect(kept.text).toBe('typed answer\n\nmy queued words')
    expect(kept.quotes).toEqual([{ author: 'Hermes', text: 'the earlier reply' }])
  })
})
