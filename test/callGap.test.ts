// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { CallGap, GAP_TRANSCRIPTION_WAIT_MS, gapNote, hermesGapWords, type GapRecorder } from '../src/renderer/src/state/callGap'

// Issue 3874: what the user says while a live call reconnects reaches the model once it's back.

// Hermes' transcription of a gap's recording: the signal it was given, and a promise that only ends on an abort.
const tried: (AbortSignal | undefined)[] = []
vi.mock('../src/renderer/src/state/voice', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: async (_audio: string, _mime: string, _profile?: string, signal?: AbortSignal) => {
    tried.push(signal)
    return new Promise<string>(() => {})
  }
}))

function fakeRecorder(blob: Blob | null) {
  const log: string[] = []
  const recorder: GapRecorder = {
    start: () => log.push('start'),
    pause: () => log.push('pause'),
    resume: () => log.push('resume'),
    stop: async () => {
      log.push('stop')
      return blob
    }
  }
  return { recorder, log }
}

const stream = {} as MediaStream

describe('a call gap', () => {
  it('records from the drop and gives Hermes words once the call is back', async () => {
    const { recorder, log } = fakeRecorder(new Blob(['pcm']))
    const heard: (string | undefined)[] = []
    const gap = new CallGap('navia', () => recorder, async (_blob, profile) => {
      heard.push(profile)
      return 'take the next exit'
    })
    expect(gap.begin(stream)).toBe(true)
    // A failed retry within the same drop starts nothing new, and plays no second cue.
    expect(gap.begin(stream)).toBe(false)
    expect(gap.recording).toBe(true)
    expect(await gap.finish()).toBe('take the next exit')
    expect(heard).toEqual(['navia'])
    expect(log).toEqual(['start', 'stop'])
    expect(gap.recording).toBe(false)
    expect(await gap.finish()).toBeNull()
  })

  it('keeps nothing while muted, and nothing without speech or a microphone', async () => {
    const muted = fakeRecorder(new Blob(['pcm']))
    const gap = new CallGap(undefined, () => muted.recorder, async () => 'words')
    gap.setMuted(true)
    gap.begin(stream)
    gap.setMuted(false)
    expect(muted.log).toEqual(['start', 'pause', 'resume'])

    const silent = new CallGap(undefined, () => fakeRecorder(null).recorder, async () => 'never')
    silent.begin(stream)
    expect(await silent.finish()).toBeNull()

    expect(new CallGap(undefined, () => muted.recorder).begin(null)).toBe(false)
    expect(new CallGap(undefined, () => null).begin(stream)).toBe(false)
  })

  it('carries words the call could not deliver into the next drop', async () => {
    const first = fakeRecorder(new Blob(['pcm']))
    let said = 'take the next exit'
    const gap = new CallGap(undefined, () => first.recorder, async () => said)
    gap.begin(stream)
    // The call dropped again while Hermes was still transcribing: the words wait.
    gap.carry(await gap.finish() as string)
    expect(gap.recording).toBe(false)
    expect(gap.pending).toBe(true)
    said = 'then left'
    gap.begin(stream)
    expect(await gap.finish()).toBe('take the next exit then left')
    expect(gap.pending).toBe(false)

    gap.carry('dropped')
    gap.cancel()
    expect(gap.pending).toBe(false)
    expect(await gap.finish()).toBeNull()
  })

  it('gives a later finish the words an earlier one could not deliver, when the two overlap', async () => {
    const replies: ((words: string) => void)[] = []
    const gap = new CallGap(undefined, () => fakeRecorder(new Blob(['pcm'])).recorder, () => new Promise(resolve => replies.push(resolve)))
    gap.begin(stream)
    // Drop 1's words are still with Hermes when the call drops again and its new session starts.
    const first = gap.finish()
    void first.then(words => words && gap.carry(words))
    gap.begin(stream)
    const second = gap.finish()
    expect(gap.pending).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    replies[1]!('then left')
    replies[0]!('take the next exit')
    expect(await second).toBe('take the next exit then left')
    expect(gap.pending).toBe(false)
  })

  it('finishes without words when the recorder fails to stop, keeping what was carried', async () => {
    const { recorder } = fakeRecorder(new Blob(['pcm']))
    const gap = new CallGap(undefined, () => ({ ...recorder, stop: () => Promise.reject(new Error('InvalidStateError')) }), async () => 'never')
    gap.carry('then left')
    gap.begin(stream)
    expect(await gap.finish()).toBe('then left')
    expect(gap.pending).toBe(false)
  })

  it('stops recording when the call ends', () => {
    const { recorder, log } = fakeRecorder(new Blob(['pcm']))
    const gap = new CallGap(undefined, () => recorder)
    gap.begin(stream)
    gap.cancel()
    expect(log).toEqual(['start', 'stop'])
    expect(gap.recording).toBe(false)
  })

  it('treats an unreadable recording as no new words and still returns carried words once', async () => {
    tried.length = 0
    const blob = new Blob(['speech'])
    vi.spyOn(blob, 'arrayBuffer').mockRejectedValue(new DOMException('Read failed', 'NotReadableError'))
    const gap = new CallGap('navia', () => fakeRecorder(blob).recorder)
    gap.begin(stream)
    await expect(gap.finish()).resolves.toBeNull()
    expect(gap.pending).toBe(false)

    gap.carry('take the next exit')
    gap.begin(stream)
    expect(await gap.finish()).toBe('take the next exit')
    expect(gap.last).toBeNull()
    expect(await gap.finish()).toBeNull()
    expect(tried).toEqual([])
  })

  it('ends the transcription once the call stops waiting for its words', async () => {
    vi.useFakeTimers()
    try {
      tried.length = 0
      const words = hermesGapWords(new Blob(['speech']), 'navia')
      // The recording is read and the request started.
      await vi.advanceTimersByTimeAsync(0)
      expect(tried).toHaveLength(1)
      expect(tried[0]?.aborted).toBe(false)
      // The call's wait runs out: it goes on without the words, and Hermes' request ends with it.
      await vi.advanceTimersByTimeAsync(GAP_TRANSCRIPTION_WAIT_MS)
      expect(await words).toBeNull()
      expect(tried[0]?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("quotes the words in the phone's note without closing it early", () => {
    const note = gapNote('take [the] "next" exit')
    expect(note.startsWith('[While the connection was down')).toBe(true)
    expect(note).toContain("take (the) 'next' exit")
    expect(note.split(']').length - 1).toBe(1)
  })
})
