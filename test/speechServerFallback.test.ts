import { afterEach, expect, it, vi } from 'vitest'
import { speakHere } from '../src/renderer/src/state/speechServerSpeech'
import { speakOnComputer } from '../src/renderer/src/state/speechOutput'

vi.mock('../src/renderer/src/state/speechOutput', () => ({
  computerCanSpeak: () => true,
  speakOnComputer: vi.fn(() => ({ done: Promise.resolve(), stop: vi.fn() }))
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const text = 'First sentence. Second sentence.'

async function start(state = 'running', note?: (step: string) => void) {
  let send!: (event: Record<string, unknown>) => void
  const starts: number[] = []
  const sources: { onended: (() => void) | null }[] = []
  let unsubscribed = 0
  const ctx = {
    state,
    currentTime: 2,
    resume: async () => {},
    close: vi.fn(async () => {}),
    createBuffer: () => ({ duration: 1, copyToChannel() {} }),
    createBufferSource: () => {
      const source = { connect() {}, start: (at: number) => starts.push(at), onended: null as null | (() => void) }
      sources.push(source)
      return source
    }
  }
  vi.stubGlobal('AudioContext', class { constructor() { return ctx } })
  vi.stubGlobal('window', { conduit: {
    liveSend() {}, liveClose() {},
    onLive(fn: typeof send) {
      send = event => fn({ id: 's1', ...event })
      return () => { unsubscribed++ }
    },
    liveOpen: async () => ({ ok: true, id: 's1' })
  } })
  const spoken = speakHere(text, 'server', undefined, note, 1.25)
  await Promise.resolve()
  send({ type: 'open' })
  const chunk = () => send({ type: 'binary', data: new Uint8Array(48000) })
  const drop = () => send({ type: 'close', reason: 'Disconnected' })
  // The server reads one sentence back: its audio, its matching transcript, then the response's end.
  const say = (words: string) => {
    send({ type: 'message', data: JSON.stringify({ type: 'response.output_audio_transcript.delta', delta: words }) })
    chunk()
    send({ type: 'message', data: JSON.stringify({ type: 'response.done' }) })
  }
  return { ctx, starts, sources, spoken, chunk, drop, say, unsubscribed: () => unsubscribed }
}

it('does not replay a reply after the first frame starts', async () => {
  const { ctx, starts, spoken, chunk, drop } = await start()
  chunk()
  ctx.currentTime = starts[0]! + 0.1
  drop()
  await spoken.done.catch(() => {})
  expect(speakOnComputer).not.toHaveBeenCalled()
  await expect(spoken.done).rejects.toThrow('Disconnected')
})

it('does not replay a partially played reply even with a later chunk queued and the context suspended again', async () => {
  const { ctx, starts, spoken, chunk, drop } = await start()
  chunk()
  ctx.currentTime = starts[0]! + 0.5
  chunk()
  expect(starts[1]).toBeGreaterThan(ctx.currentTime)
  ctx.state = 'suspended'
  drop()
  await expect(spoken.done).rejects.toThrow('Disconnected')
  expect(speakOnComputer).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalled()
})

it.each(['silent', 'suspended', 'running'])('falls back once before playback (%s)', async state => {
  const { ctx, starts, spoken, chunk, drop } = await start(state === 'suspended' ? state : 'running')
  if (state !== 'silent') {
    chunk()
    expect(starts[0]).toBeGreaterThan(ctx.currentTime)
  }
  drop()
  await spoken.done
  expect(ctx.close).toHaveBeenCalledBefore(vi.mocked(speakOnComputer))
  expect(speakOnComputer).toHaveBeenCalledExactlyOnceWith(text, undefined, 1.25)
})

it('does not revive a stopped reading while a disconnect is settling', async () => {
  const { spoken, chunk, drop } = await start('suspended')
  chunk()
  drop()
  spoken.stop()
  await expect(spoken.done).rejects.toThrow('Disconnected')
  expect(speakOnComputer).not.toHaveBeenCalled()
})

it('settles and unsubscribes when Stop ends the wait on a suspended context’s last audio', async () => {
  const { ctx, spoken, say, unsubscribed } = await start('suspended')
  say('First sentence.')
  say('Second sentence.')
  // The stream is complete and the drain wait for its last source has begun.
  await new Promise(resolve => setTimeout(resolve, 0))
  spoken.stop()
  const outcome = await Promise.race([
    spoken.done.then(() => 'settled', () => 'rejected'),
    new Promise(resolve => setTimeout(() => resolve('hung'), 100))
  ])
  expect(outcome).toBe('settled')
  expect(speakOnComputer).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(unsubscribed()).toBe(1)
})

it('fails with a useful reason when the sound stays blocked after the last sentence', async () => {
  vi.useFakeTimers()
  const notes: string[] = []
  const { ctx, spoken, say, unsubscribed } = await start('suspended', step => notes.push(step))
  say('First sentence.')
  say('Second sentence.')
  await vi.advanceTimersByTimeAsync(10_000)
  await spoken.done
  expect(notes.join('\n')).toMatch(/sound is blocked/)
  expect(speakOnComputer).toHaveBeenCalledExactlyOnceWith(text, undefined, 1.25)
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(unsubscribed()).toBe(1)
})

it('drains once when a suspended context resumes and its last source ends', async () => {
  vi.useFakeTimers()
  const { ctx, sources, spoken, say, unsubscribed } = await start('suspended')
  say('First sentence.')
  say('Second sentence.')
  await vi.advanceTimersByTimeAsync(1_000)
  ctx.state = 'running'
  ctx.currentTime = 3
  sources.at(-1)!.onended!()
  await expect(spoken.done).resolves.toBeUndefined()
  expect(speakOnComputer).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(unsubscribed()).toBe(1)
  // The wait is over: no timer left to fail or close the context again.
  await vi.advanceTimersByTimeAsync(60_000)
  expect(ctx.close).toHaveBeenCalledTimes(1)
})

it('lets done wait for the close Stop began before another voice can take over', async () => {
  const { ctx, spoken, say } = await start('suspended')
  say('First sentence.')
  say('Second sentence.')
  await new Promise(resolve => setTimeout(resolve, 0))
  let release!: () => void
  ctx.close = vi.fn(() => new Promise<void>(resolve => { release = resolve }))
  spoken.stop()
  let settled = false
  void spoken.done.then(() => { settled = true })
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(settled).toBe(false)
  release()
  await spoken.done
  expect(ctx.close).toHaveBeenCalledTimes(1)
})

it('rejects without falling back when a running context never ends its last source', async () => {
  vi.useFakeTimers()
  const notes: string[] = []
  const { ctx, spoken, say, unsubscribed } = await start('running', step => notes.push(step))
  say('First sentence.')
  say('Second sentence.')
  ctx.currentTime = 5
  const outcome = expect(spoken.done).rejects.toThrow(/sound is blocked/)
  await vi.advanceTimersByTimeAsync(10_000)
  await outcome
  expect(notes).toEqual([])
  expect(speakOnComputer).not.toHaveBeenCalled()
  expect(ctx.close).toHaveBeenCalledTimes(1)
  expect(unsubscribed()).toBe(1)
})
