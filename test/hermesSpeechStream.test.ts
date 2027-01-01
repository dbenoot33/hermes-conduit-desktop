import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SPEAK_STREAM_SOCKET_PATH, type LiveSocketEvent } from '../src/shared/ipc'
import { FIRST_AUDIO_MS, NEXT_AUDIO_MS, hermesSpeech } from '../src/renderer/src/state/hermesSpeechStream'

let samples: number[] = []
let rates: number[] = []
let sources: { onended: null | (() => void) }[] = []
let ctx: { currentTime: number; close: ReturnType<typeof vi.fn> }

beforeEach(() => {
  vi.useFakeTimers()
  samples = []
  rates = []
  sources = []
  vi.stubGlobal('AudioContext', class {
    state = 'running'
    currentTime = 0
    close = vi.fn(async () => {})
    constructor(options: { sampleRate: number }) {
      rates.push(options.sampleRate)
      ctx = this
    }
    createBuffer = (_: number, length: number) => ({ duration: length, copyToChannel: (from: Float32Array) => samples.push(...from) })
    createBufferSource = () => {
      const source = { connect() {}, start() {}, buffer: null, onended: null }
      sources.push(source)
      return source
    }
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function rig(profile?: string) {
  let listener!: (event: LiveSocketEvent) => void
  let answer!: (opened: { ok: true; id: string } | { ok: false; error: string }) => void
  const off = vi.fn()
  const bridge = {
    liveOpen: vi.fn(() => new Promise<{ ok: true; id: string } | { ok: false; error: string }>(resolve => (answer = resolve))),
    liveSend: vi.fn(),
    liveClose: vi.fn(),
    onLive: (fn: typeof listener) => {
      listener = fn
      return off
    }
  }
  const onSpeaking = vi.fn()
  const speech = hermesSpeech({ profile, onSpeaking, bridge })
  const outcome = vi.fn()
  void speech.done.then(() => outcome('spoken'), (e: Error) => outcome(e.message))
  const tell = (row: Record<string, unknown>) => listener({ id: 's', type: 'message', data: JSON.stringify(row) })
  const audio = (...bytes: number[]) => listener({ id: 's', type: 'binary', data: new Uint8Array(bytes) })
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const open = async () => {
    await settle()
    answer({ ok: true, id: 's' })
    await settle()
    listener({ id: 's', type: 'open' })
  }
  return { bridge, speech, outcome, tell, audio, settle, open, off, onSpeaking, emit: (event: LiveSocketEvent) => listener(event), answer: (a: Parameters<typeof answer>[0]) => answer(a) }
}
const sent = (r: ReturnType<typeof rig>) => r.bridge.liveSend.mock.calls.map(call => JSON.parse(call[1] as string) as unknown)

it("gets Hermes' PCM as bytes, over a socket that's pinged while it's quiet", () => {
  const main = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
  expect(main).toContain('const speech = path === SPEAK_STREAM_SOCKET_PATH')
  expect(main).toContain('keepLive(event.sender, socket, speech, speech || path === TRANSCRIBE_SOCKET_PATH)')
})

it('sends what was said while the socket opened, plays PCM cut mid-sample at the rate Hermes names, and is done once it has played', async () => {
  const r = rig('furina')
  r.speech.append('One. ')
  await r.settle()
  expect(r.bridge.liveOpen).toHaveBeenCalledWith(SPEAK_STREAM_SOCKET_PATH, { profile: 'furina' })
  // The open can be told before liveOpen answers with the socket's id.
  r.emit({ id: 'other', type: 'close', code: 1000, reason: '' })
  r.emit({ id: 's', type: 'open' })
  r.answer({ ok: true, id: 's' })
  await r.settle()
  r.speech.append('Two. ')
  r.speech.finish()
  r.speech.append('Never. ')
  expect(sent(r)).toEqual([{ text: 'One. ' }, { text: 'Two. ' }, { done: true }])
  r.tell({ type: 'start', sample_rate: 22050, channels: 1 })
  expect(r.onSpeaking).not.toHaveBeenCalled()
  r.audio(0, 0x40, 0)
  r.audio(0xc0, 0)
  r.audio(0x20)
  expect(rates).toEqual([22050])
  expect(samples).toEqual([0.5, -0.5, 0.25])
  expect(r.onSpeaking).toHaveBeenCalledOnce()
  r.tell({ type: 'end' })
  await r.settle()
  expect(r.outcome).not.toHaveBeenCalled()
  sources.at(-1)!.onended!()
  await r.settle()
  expect(r.outcome).toHaveBeenCalledExactlyOnceWith('spoken')
  expect(ctx.close).toHaveBeenCalledOnce()
  expect(r.bridge.liveClose).toHaveBeenCalledExactlyOnceWith('s')
  expect(r.off).toHaveBeenCalledOnce()
})

it('plays out what came before it failed, then says why', async () => {
  const r = rig()
  r.speech.append('One. ')
  await r.open()
  expect(r.bridge.liveOpen).toHaveBeenCalledWith(SPEAK_STREAM_SOCKET_PATH, {})
  r.audio(0, 1)
  ctx.currentTime = 1
  r.emit({ id: 's', type: 'close', code: 1006, reason: '' })
  await r.settle()
  expect(r.outcome).not.toHaveBeenCalled()
  sources[0]!.onended!()
  await r.settle()
  expect(r.outcome).toHaveBeenCalledExactlyOnceWith('Lost the connection to Hermes speech.')
  expect(r.speech.started).toBe(true)
})

it.each([
  ['the socket is refused', (r: ReturnType<typeof rig>) => r.answer({ ok: false, error: '404' })],
  ['Hermes ends before the words did', async (r: ReturnType<typeof rig>) => (await r.open(), r.tell({ type: 'end' }))],
  ['Hermes asks for the recording', async (r: ReturnType<typeof rig>) => (await r.open(), r.tell({ type: 'fallback' }))]
])('fails unheard when %s', async (_, fail) => {
  const r = rig()
  r.speech.append('One. ')
  await r.settle()
  await fail(r)
  await r.settle()
  expect(r.outcome).toHaveBeenCalledOnce()
  expect(r.speech.started).toBe(false)
  expect(r.off).toHaveBeenCalledOnce()
})

it('waits 20 seconds for the first sound and 60 between sounds, only once all the words are sent', async () => {
  const quiet = rig()
  quiet.speech.append('One. ')
  await quiet.open()
  await vi.advanceTimersByTimeAsync(300_000)
  expect(quiet.outcome).not.toHaveBeenCalled()
  quiet.speech.finish()
  await vi.advanceTimersByTimeAsync(FIRST_AUDIO_MS - 1)
  expect(quiet.outcome).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(quiet.outcome).toHaveBeenCalledExactlyOnceWith('Hermes speech streaming timed out.')

  const slow = rig()
  slow.speech.append('One. ')
  await slow.open()
  slow.speech.finish()
  slow.audio(0, 1)
  sources.at(-1)!.onended!()
  await vi.advanceTimersByTimeAsync(NEXT_AUDIO_MS - 1)
  slow.audio(0, 1)
  sources.at(-1)!.onended!()
  await vi.advanceTimersByTimeAsync(NEXT_AUDIO_MS - 1)
  expect(slow.outcome).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(slow.outcome).toHaveBeenCalledExactlyOnceWith('Hermes speech streaming timed out.')
})

it('stops at once while its last words still play, and closes a socket that opens after a stop', async () => {
  const r = rig()
  r.speech.append('One. ')
  await r.open()
  r.speech.finish()
  r.audio(0, 1)
  r.tell({ type: 'end' })
  await r.settle()
  r.speech.stop()
  expect(ctx.close).toHaveBeenCalledOnce()
  await r.settle()
  expect(r.outcome).toHaveBeenCalledExactlyOnceWith('spoken')

  const late = rig()
  await late.settle()
  late.speech.stop()
  late.answer({ ok: true, id: 'late' })
  await late.settle()
  expect(late.bridge.liveClose).toHaveBeenCalledExactlyOnceWith('late')
  expect(late.bridge.liveSend).not.toHaveBeenCalled()
})
