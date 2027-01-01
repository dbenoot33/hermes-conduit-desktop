// @vitest-environment happy-dom
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const recorder = vi.hoisted(() => ({ start: vi.fn(async () => true), stop: vi.fn(async () => null), cancel: vi.fn() }))
vi.mock('../src/renderer/src/state/useRecorder', () => ({ useRecorder: () => recorder }))
vi.mock('../src/renderer/src/state/useBots', () => ({ useBots: () => ({ bots: [{ name: 'default', title: 'Furina', isDefault: true }] }) }))
const said = vi.hoisted(() => ({ sayAloud: vi.fn(), hushVoice: vi.fn(), voiceTone: vi.fn() }))
vi.mock('../src/renderer/src/state/voiceSay', () => said)

let root: Root
let box: HTMLElement
let press: (now: { calling: boolean; reader: boolean }) => void
let answer: (status: unknown) => void
let hear: (event: { id: string; text?: string; ready?: boolean }) => void
let listening = { id: '', action: '' }
const models = vi.fn(async (_installedOnly?: boolean) => ({ installed: { lang: 'de', name: 'm', label: 'Deutsch' } }))
const host = { ready: vi.fn(), needs: vi.fn(async (n: { asking: boolean }) => ({ yes: n.asking ? 'Ctrl+Shift+Return' : null, escape: true })), scroll: vi.fn(), stopScroll: vi.fn(), send: vi.fn(async () => true) }
const pressed = (more = {}) => act(async () => press({ calling: false, reader: false, ...more }))

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.clearAllMocks()
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'win32',
    onStatus: () => () => undefined,
    status: () => new Promise(resolve => (answer = resolve)),
    wake: { models, modelCopy: async () => 'model', guestListen: (id: string, action: string) => (listening = { id, action }), onGuestHeard: (l: typeof hear) => ((hear = l), () => undefined) },
    voiceControl: { ...host, onPress: (l: typeof press) => ((press = l), () => undefined), onCancel: () => () => undefined, onYes: () => () => undefined }
  }
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  const path = '../src/renderer/src/components/VoiceControl'
  const { VoiceControl } = (await import(/* @vite-ignore */ path)) as { VoiceControl: () => null }
  await act(async () => root.render(createElement(StrictMode, null, createElement(VoiceControl))))
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})

it('takes its first press only once it knows the connection', async () => {
  expect(host.ready).not.toHaveBeenCalled()
  await act(async () => answer({ phase: 'open', url: 'https://a' }))
  expect(host.ready).toHaveBeenCalled()
  await pressed()
  expect(recorder.start).toHaveBeenCalledTimes(1)
  expect(box.textContent).toContain('Listening')
})

it('opens no microphone during a call', async () => {
  await act(async () => answer({ phase: 'open', url: 'https://a' }))
  await pressed({ calling: true })
  expect(box.textContent).toContain('during a call')
  expect(recorder.start).not.toHaveBeenCalled()
})

it.each([
  [{ phase: 'connecting', url: 'https://a' }, 'Not connected'],
  [{ phase: 'signed-out', url: null }, 'Sign in'],
  [{ phase: 'locked', url: null }, 'Unlock']
])('opens no microphone while %o', async (status, words) => {
  await act(async () => answer(status))
  await pressed()
  expect(box.textContent).toContain(words)
  expect(recorder.start).not.toHaveBeenCalled()
})

it('says results aloud for a screen reader, and leaves them to the page otherwise', async () => {
  await act(async () => answer({ phase: 'signed-out', url: null }))
  await pressed({ reader: true })
  expect(said.sayAloud).toHaveBeenCalledWith('Sign in to Hermes in the CollaborativeIA window first.')
  expect(box.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('off')
  said.sayAloud.mockClear()
  await pressed({ reader: false })
  expect(said.sayAloud).not.toHaveBeenCalled()
  expect(box.querySelector('[role="status"]')!.getAttribute('aria-live')).toBe('polite')
})

it('knows the offline model’s language when speech was switched to it after the window opened', async () => {
  await act(async () => answer({ phase: 'open', url: 'https://a' }))
  host.scroll.mockResolvedValue({ ok: true, message: '' })
  localStorage.setItem('conduit.voiceControl.speech', 'local')
  await pressed()
  await act(async () => hear({ id: listening.id, ready: true }))
  await pressed()
  expect(listening.action).toBe('finish')
  await act(async () => hear({ id: listening.id, text: 'nach unten scrollen' }))
  expect(host.scroll).toHaveBeenCalledWith('scroll down')
  // Without reading Vosk's list: nothing here needs the network.
  expect(models.mock.calls).toEqual([[true], [true]])
})
