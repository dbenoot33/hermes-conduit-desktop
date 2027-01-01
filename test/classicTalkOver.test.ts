// @vitest-environment happy-dom
import { act } from 'react'
import { setPushToTalk } from '../src/renderer/src/state/classicVoice'
import { setTalksOver } from '../src/renderer/src/state/speakerGate'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { lastFailureOf, settledReplyOf } from '../src/renderer/src/state/transcriptReads'
import { ClassicCall, FakeHermes, Speaker, fakeMic } from './classicCallRig'

const seam = vi.hoisted(() => ({ mic: null as unknown, output: 'hermes', speak: async (_text: string): Promise<string> => '', here: [] as string[], fellBack: () => {} }))
vi.mock('../src/renderer/src/state/useRecorder', () => ({ useRecorder: () => seam.mic }))
vi.mock('../src/renderer/src/state/dictationVocabulary', () => ({ vocabularyReady: async () => {}, applyCorrections: (text: string) => text }))
vi.mock('../src/renderer/src/state/speechOutput', () => ({ speechOutput: () => seam.output }))
vi.mock('../src/renderer/src/state/voice', async original => ({ ...await original<object>(), speak: (text: string) => seam.speak(text) }))
vi.mock('../src/renderer/src/state/speechServerSpeech', async original => ({
  ...await original<object>(),
  speakHere: (words: string, _output: string, _profile: string, note: () => void) => {
    seam.here.push(words)
    seam.fellBack = note
    return { stop: () => {}, done: new Promise<void>(resolve => setTimeout(resolve, 1000)) }
  }
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const REPLY = [
  'The backup ran at two this morning.',
  'It copied every folder you listed.',
  'One file was locked, so it was skipped.',
  'The rest took eleven minutes in all.',
  'The disk still has plenty of room.',
  'I set it to run again tonight.',
  'You can change the hour whenever you like.',
  'Tell me if you want the locked file retried.'
].join(' ')

let VoiceCall: (props: Record<string, unknown>) => null
let hermes: FakeHermes
let speaker: Speaker
let call: ClassicCall
let mic: ReturnType<typeof fakeMic>
beforeAll(async () => {
  const component = '../src/renderer/src/components/VoiceCall.tsx'
  ;({ VoiceCall } = (await import(/* @vite-ignore */ component)) as { VoiceCall: typeof VoiceCall })
})
const start = async (over: Record<string, unknown> = {}) => {
  call = new ClassicCall(VoiceCall, mic, settledReplyOf, lastFailureOf, over)
  call.draw()
  await call.wait(100)
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  hermes = new FakeHermes()
  speaker = new Speaker(hermes)
  seam.mic = mic = fakeMic()
  seam.output = 'hermes'
  seam.speak = hermes.speak
  seam.here = []
  setTalksOver(true)
  ;(window as unknown as { conduit: unknown }).conduit = hermes.bridge
})
afterEach(() => {
  call.close()
  expect(hermes.listening).toBe(0)
  expect(hermes.sockets.every(socket => socket.gone)).toBe(true)
  expect(speaker.contexts.every(context => context.closed)).toBe(true)
  setTalksOver(false)
  setPushToTalk(false)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** Hermes answering, a few sentences in. */
const answering = async () => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY)
  await call.wait(500)
  expect(call.status).toBe('Speaking')
}
const forget = vi.fn()
const talkOver = () => act(async () => mic.over!(forget))

it('talking over a reply stops it, and those words are the next turn', async () => {
  await answering()
  const starts = mic.start.mock.calls.length
  await talkOver()
  expect(call.stops).toBe(1)
  expect(mic.take).toHaveBeenCalledOnce()
  // The microphone that heard the first words goes on; a new one would lose them.
  expect(mic.start).toHaveBeenCalledTimes(starts)
  expect(call.status).toBe('Listening')
  const cutAt = speaker.words
  call.event('message.interrupted', {})
  mic.words = 'only the locked file, please'
  mic.level(0)
  await call.wait(2000)
  mic.level(0)
  await call.wait(20)
  expect(speaker.words).toBe(cutAt)
  expect(call.chat.items.filter(item => item.kind === 'user').map(item => (item as { text: string }).text)).toEqual(['how did the backup go?', 'only the locked file, please'])
})

it('keeps one microphone waiting for the whole reply, then listens', async () => {
  await answering()
  expect(mic.start.mock.calls.filter(([options]) => options?.onVoice)).toHaveLength(1)
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(speaker.words).toBe(REPLY)
  expect(call.status).toBe('Listening')
  expect(mic.start.mock.calls.filter(([options]) => options?.onVoice)).toHaveLength(1)
  expect(mic.over).toBeNull()
  // Let go of before the next turn's own microphone opens, never after.
  expect(mic.start.mock.invocationCallOrder.at(-1)!).toBeGreaterThan(mic.cancel.mock.invocationCallOrder.at(-1)!)
})

it("leaves words on the way to more work alone", async () => {
  await start()
  await call.say('is the disk full?')
  await call.write('Let me check the disk for you, this can take a little while.')
  call.event('message.interim', { text: 'Let me check the disk for you, this can take a little while.', already_streamed: true })
  await call.wait(700)
  expect(call.status).toBe('Speaking')
  forget.mockClear()
  await talkOver()
  expect(forget).toHaveBeenCalledOnce()
  expect(call.stops).toBe(0)
  expect(call.status).toBe('Speaking')
})

it.each(['off', 'push to talk'])('keeps the microphone off over a reply with talk-over %s', async why => {
  if (why === 'off') setTalksOver(false)
  await start()
  call.close()
  if (why === 'push to talk') setPushToTalk(true)
  await start({ brief: { kind: 'done', title: 'Backup', reason: 'The nightly backup finished', name: 'Furina' } })
  await call.wait(500)
  expect(call.status).toBe('Speaking')
  expect(mic.over).toBeNull()
})

it('lets go of the microphone while muted, and takes it back', async () => {
  await answering()
  await call.press('Mute microphone')
  expect(mic.over).toBeNull()
  await call.press('Unmute microphone')
  expect(mic.over).not.toBeNull()
})

it("never listens over this computer's own voice, a speech server's fallback to it included", async () => {
  const brief = { kind: 'done', title: 'Backup', reason: 'The nightly backup finished', name: 'Furina' }
  seam.output = 'computer'
  await start({ brief })
  expect(call.status).toBe('Speaking')
  expect(mic.over).toBeNull()
  call.close()
  seam.output = 'server'
  await start({ brief })
  expect(mic.over).not.toBeNull()
  await act(async () => seam.fellBack())
  expect(call.status).toBe('Speaking')
  expect(mic.over).toBeNull()
})
