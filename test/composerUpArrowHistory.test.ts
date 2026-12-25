// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { clearComposerHistory } from '../src/renderer/src/state/composerHistory'
import { chatDraft } from '../src/renderer/src/state/composerDrafts'

// A voice message is the recorder's, stood in for here: it records while `recordingNow` is set and stops with a clip.
let recordingNow = false
vi.mock('../src/renderer/src/state/useRecorder', () => ({
  useRecorder: () => ({
    recording: recordingNow,
    elapsed: 0,
    onLevel: () => () => undefined,
    error: null,
    start: async () => undefined,
    stop: async () => ({ blob: new Blob(['x']), mime: 'audio/webm', duration: 5 }),
    cancel: () => undefined,
    clearError: () => undefined
  })
}))
vi.mock('../src/renderer/src/state/voice', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: async () => (heldTranscript ? heldTranscript : 'what I said aloud')
}))
// A transcription still out: a test holds it here, and lets it land when it likes.
let heldTranscript: Promise<string> | null = null

// Up in the message box (desktop issue 1403): it recalls what was sent while there is text in the box too, once the
// caret is at the very start, so a multi-line draft still moves through its own lines first.
// A voice message's words are asked for by the send, as the chat's does on a dashboard that doesn't write them out itself.
const onSend = vi.fn((...args: unknown[]) => {
  ;(args[2] as { voiceWords?: { arrival?: { hear: () => void } } } | undefined)?.voiceWords?.arrival?.hear()
  return undefined
})
let roots: Root[] = []
// The frame callbacks the box asked for, run by press() once React has drawn the new text, as a frame does.
let frames: Array<() => void> = []
beforeEach(() => {
  localStorage.clear()
  clearComposerHistory()
  onSend.mockClear()
  ;(window as unknown as { conduit: unknown }).conduit = { platform: 'linux' }
  frames = []
  recordingNow = false
  heldTranscript = null
  focusKey = `chat-${++tests}`
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => frames.push(run))
})
afterEach(() => {
  act(() => roots.forEach(root => root.unmount()))
  roots = []
  document.body.innerHTML = ''
  delete (window as unknown as { conduit?: unknown }).conduit
  vi.unstubAllGlobals()
})

const NEW_TAB = chatDraft('default', 'new\u0000tab-1')
const MADE = chatDraft('default', 's-made')
type Props = Record<string, unknown>
// Each test's own chat, as drafts are kept across mounts.
let focusKey = 'chat-0'
let tests = 0

async function draw(props: Props = {}) {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(createElement(Composer as never, { placeholder: 'Message', running: false, disabled: false, onSend, onStop: () => undefined, focusKey, ...props } as never)))
  await settle()
  return host.querySelector('textarea')!
}

/** Draws again with other props, on the same mounted composer, as the app does when a New Chat gets its id. */
async function redraw(props: Props) {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
  const root = roots[0]!
  act(() => root.render(createElement(Composer as never, { placeholder: 'Message', running: false, disabled: false, onSend, onStop: () => undefined, focusKey, ...props } as never)))
  await settle()
  return document.querySelector('textarea')!
}

async function type(area: HTMLTextAreaElement, value: string, caret = value.length) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => {
    setter.call(area, value)
    area.setSelectionRange(caret, caret)
    area.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

/** Returns whether the field's own handling was left alone (the key was not taken). */
async function press(area: HTMLTextAreaElement, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  act(() => void area.dispatchEvent(event))
  await settle()
  act(() => frames.splice(0).forEach(run => run()))
  return !event.defaultPrevented
}

async function send(area: HTMLTextAreaElement, words: string) {
  await type(area, words)
  await press(area, 'Enter')
}

describe('Up recalls the messages sent from the box', () => {
  it('recalls the last message from an empty box, and goes on back with each Up', async () => {
    const area = await draw()
    await send(area, 'first')
    await send(area, 'second')
    expect(area.value).toBe('')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('second')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('first')
  })

  it('recalls from a box that has text once the caret is at its start, and Down brings the draft back', async () => {
    const area = await draw()
    await send(area, 'sent before')
    await type(area, 'half a thought', 0)
    expect(await press(area, 'ArrowUp')).toBe(false)
    expect(area.value).toBe('sent before')
    area.setSelectionRange(area.value.length, area.value.length)
    expect(await press(area, 'ArrowDown')).toBe(false)
    expect(area.value).toBe('half a thought')
  })

  it("leaves Up to the field while the caret is not at the start, so a draft's own lines still move", async () => {
    const area = await draw()
    await send(area, 'sent before')
    await type(area, 'line one\nline two', 12)
    expect(await press(area, 'ArrowUp')).toBe(true)
    expect(area.value).toBe('line one\nline two')
    await type(area, 'line one\nline two', 3)
    expect(await press(area, 'ArrowUp')).toBe(true)
    expect(area.value).toBe('line one\nline two')
  })

  it('does nothing when nothing was sent, and stops at the oldest message', async () => {
    const area = await draw()
    await type(area, 'draft', 0)
    expect(await press(area, 'ArrowUp')).toBe(true)
    expect(area.value).toBe('draft')
    await type(area, '')
    await send(area, 'only')
    await press(area, 'ArrowUp')
    expect(await press(area, 'ArrowUp')).toBe(true)
    expect(area.value).toBe('only')
  })

  it('keeps the first message of a New Chat recallable once Hermes gives the chat its id', async () => {
    const area = await draw({ draftKey: NEW_TAB })
    await send(area, 'first words')
    const named = await redraw({ draftKey: MADE, draftClaim: { key: MADE } })
    expect(named.value).toBe('')
    await press(named, 'ArrowUp')
    expect(named.value).toBe('first words')
    await send(named, 'later words')
    await press(named, 'ArrowUp')
    await press(named, 'ArrowUp')
    expect(named.value).toBe('first words')
  })

  it('keeps it when only the profile is learned late (the same tab under another key)', async () => {
    const area = await draw({ draftKey: chatDraft('', 'new\u0000tab-1') })
    await send(area, 'bot-less send')
    const named = await redraw({ draftKey: NEW_TAB })
    await press(named, 'ArrowUp')
    expect(named.value).toBe('bot-less send')
  })

  it('does not keep a send that did not go: its words are back in the box, once', async () => {
    onSend.mockImplementationOnce((() => Promise.resolve(false)) as never)
    const area = await draw({ onSend })
    await type(area, '/reset')
    await press(area, 'Enter')
    await send(area, 'next one')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('next one')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('next one')
  })

  it('does not keep a send that threw on its way: its words are back in the box, once', async () => {
    onSend.mockImplementationOnce((() => Promise.reject(new Error('gone'))) as never)
    const area = await draw({ onSend })
    await type(area, '/reset')
    await press(area, 'Enter')
    expect(area.value).toBe('/reset')
    await send(area, 'next one')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('next one')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('next one')
  })

  it('recalls a suggested reply that was sent from the chips', async () => {
    const onSuggestion = vi.fn()
    const area = await draw({ onSuggestion, replies: ['Yes, go ahead'] })
    const chip = document.querySelector<HTMLButtonElement>('.suggestion-tray.open .suggestion')!
    // The chips ignore a tap that lands the moment they appear.
    await new Promise(resolve => setTimeout(resolve, 400))
    act(() => chip.click())
    await settle()
    expect(onSuggestion).toHaveBeenCalledWith('Yes, go ahead')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('Yes, go ahead')
  })

  it('sends a suggestion with Alt and its number, not before it has settled', async () => {
    const onSuggestion = vi.fn()
    const area = await draw({ onSuggestion, replies: ['Yes, go ahead', 'Not yet'] })
    const altTwo = () => {
      const event = new KeyboardEvent('keydown', { key: '™', code: 'Digit2', altKey: true, bubbles: true, cancelable: true })
      act(() => void area.dispatchEvent(event))
      return event.defaultPrevented
    }
    // The first 0.4 s ignore it, as they ignore a click; the key is still the list's.
    expect(altTwo()).toBe(true)
    await settle()
    expect(onSuggestion).not.toHaveBeenCalled()
    await new Promise(resolve => setTimeout(resolve, 400))
    altTwo()
    await settle()
    expect(onSuggestion).toHaveBeenCalledWith('Not yet')
  })

  it('puts a reply in the draft on a right-click or an Alt-click instead of sending it', async () => {
    const onSuggestion = vi.fn()
    const area = await draw({ onSuggestion, replies: ['Yes, go ahead'] })
    await new Promise(resolve => setTimeout(resolve, 400))
    const row = () => document.querySelector<HTMLButtonElement>('.suggestion-tray.open .suggestion')!
    act(() => void row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    await settle()
    expect(area.value).toBe('Yes, go ahead')
    // An empty box shows the list again, which waits its 0.4 s again.
    await type(area, '')
    await settle()
    await new Promise(resolve => setTimeout(resolve, 400))
    act(() => void row().dispatchEvent(new MouseEvent('click', { altKey: true, bubbles: true, cancelable: true })))
    await settle()
    expect(area.value).toBe('Yes, go ahead')
    expect(onSuggestion).not.toHaveBeenCalled()
  })

  it('gives the field its focus back after a row is clicked, so Alt and a number sends from the next list', async () => {
    const onSuggestion = vi.fn()
    const area = await draw({ onSuggestion, replies: ['Yes, go ahead'] })
    await new Promise(resolve => setTimeout(resolve, 400))
    const row = document.querySelector<HTMLButtonElement>('.suggestion-tray.open .suggestion')!
    row.focus()
    act(() => row.click())
    await settle()
    act(() => frames.splice(0).forEach(run => run()))
    expect(onSuggestion).toHaveBeenCalledWith('Yes, go ahead')
    expect(document.activeElement).toBe(area)
  })

  it("recalls a voice message's transcript, not its wrapper", async () => {
    recordingNow = true
    const area = await draw({ canAttach: true, voice: {} })
    act(() => void area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })))
    await settle()
    await new Promise(resolve => setTimeout(resolve, 50))
    await settle()
    expect(onSend).toHaveBeenCalledTimes(1)
    recordingNow = false
    await redraw({ canAttach: true, voice: {} })
    await press(area, 'ArrowUp')
    expect(area.value).toBe('what I said aloud')
  })

  it('notes a voice message into the chat it was sent from, when another chat opened while Hermes still listened (desktop issue 1523)', async () => {
    let land: (words: string) => void = () => undefined
    heldTranscript = new Promise(resolve => (land = resolve))
    recordingNow = true
    const here = focusKey
    const area = await draw({ canAttach: true, voice: {} })
    act(() => void area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })))
    await settle()
    await new Promise(resolve => setTimeout(resolve, 50))
    recordingNow = false
    // Another chat opens in the same pane while the transcription is out.
    await redraw({ canAttach: true, voice: {}, focusKey: `${here}-other` })
    land('said in the first chat')
    await new Promise(resolve => setTimeout(resolve, 50))
    await settle()
    expect(onSend).toHaveBeenCalledTimes(1)
    await press(area, 'ArrowUp')
    expect(area.value).toBe('')
    await redraw({ canAttach: true, voice: {}, focusKey: here })
    await press(area, 'ArrowUp')
    expect(area.value).toBe('said in the first chat')
  })

  it("a voice message's note follows a New Chat to the chat Hermes made for it, when the name landed first", async () => {
    let land: (words: string) => void = () => undefined
    heldTranscript = new Promise(resolve => (land = resolve))
    recordingNow = true
    // This test's own tab and chat: drafts are kept across the file's tests.
    const tab = chatDraft('default', 'new\u0000tab-voice')
    const made = chatDraft('default', 's-voice-made')
    const area = await draw({ canAttach: true, voice: {}, draftKey: tab })
    act(() => void area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })))
    await settle()
    await new Promise(resolve => setTimeout(resolve, 50))
    recordingNow = false
    await redraw({ canAttach: true, voice: {}, draftKey: made, draftClaim: { key: made } })
    land('said in the new chat')
    await new Promise(resolve => setTimeout(resolve, 50))
    await settle()
    await press(area, 'ArrowUp')
    expect(area.value).toBe('said in the new chat')
  })

  it('Down right after an Up walks forward, whatever the caret did, and a draft with no walk keeps its own lines', async () => {
    const area = await draw()
    await send(area, 'one')
    await send(area, 'line a\nline b')
    await press(area, 'ArrowUp')
    await press(area, 'ArrowUp')
    expect(area.value).toBe('one')
    expect(area.selectionStart).toBe(0)
    expect(await press(area, 'ArrowDown')).toBe(false)
    expect(area.value).toBe('line a\nline b')
    expect(await press(area, 'ArrowDown')).toBe(false)
    expect(area.value).toBe('')
    await type(area, 'plain\ntext', 0)
    expect(await press(area, 'ArrowDown')).toBe(true)
    expect(area.value).toBe('plain\ntext')
  })
})
