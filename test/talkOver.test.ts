import { expect, it } from 'vitest'
import { SampleRecorder, TalkOverDetector } from '../src/renderer/src/state/talkOver'

const RATE = 16_000
/** 20 ms of sound at each level. */
const sound = (levels: number[]) => {
  const samples = new Float32Array(levels.length * 320)
  levels.forEach((level, i) => samples.fill(level, i * 320, (i + 1) * 320))
  return samples
}
const steady = (level: number, ms: number) => Array<number>(ms / 20).fill(level)

it('counts a voice after 0.3 s, however the samples come', () => {
  expect(new TalkOverDetector(RATE).hear(sound(steady(0.2, 300)))).toBe(false)
  expect(new TalkOverDetector(RATE).hear(sound(steady(0.2, 320)))).toBe(true)
  const pieces = new TalkOverDetector(RATE)
  const all = sound(steady(0.2, 340))
  let counted = false
  for (let at = 0; at < all.length; at += 1024) counted = pieces.hear(all.subarray(at, at + 1024)) || counted
  expect(counted).toBe(true)
})

it('goes on through one quiet moment in a word, not through a pause', () => {
  expect(new TalkOverDetector(RATE).hear(sound([...steady(0.2, 160), 0.01, ...steady(0.2, 160)]))).toBe(true)
  expect(new TalkOverDetector(RATE).hear(sound([...steady(0.2, 160), 0.01, 0.01, ...steady(0.2, 160)]))).toBe(false)
})

it('never adds knocks, or a quiet room, up to a voice', () => {
  const knock = [...steady(0.5, 100), ...steady(0.01, 100)]
  expect(new TalkOverDetector(RATE).hear(sound(Array(10).fill(knock).flat() as number[]))).toBe(false)
  expect(new TalkOverDetector(RATE).hear(sound(steady(0.05, 3000)))).toBe(false)
})

it('starts over when told to forget', () => {
  const detector = new TalkOverDetector(RATE)
  detector.hear(sound(steady(0.2, 300)))
  detector.reset()
  expect(detector.hear(sound(steady(0.2, 100)))).toBe(false)
})

it('keeps the end of what it heard, and gives it as a WAV', async () => {
  const clip = new SampleRecorder(RATE)
  clip.start()
  for (let i = 0; i < 100; i++) {
    clip.hear(sound([i / 100]))
    clip.keepLast(0.1)
  }
  expect(clip.seconds).toBeCloseTo(0.1)
  const got = new Promise<Blob>(resolve => { clip.ondataavailable = event => resolve(event.data) })
  clip.stop()
  const view = new DataView(await (await got).arrayBuffer())
  expect(view.byteLength).toBe(44 + 1600 * 2)
  expect(view.getUint32(24, true)).toBe(RATE)
  expect(view.getInt16(44, true) / 0x7fff).toBeCloseTo(0.95, 3)
  expect(view.getInt16(view.byteLength - 2, true) / 0x7fff).toBeCloseTo(0.99, 3)
})
