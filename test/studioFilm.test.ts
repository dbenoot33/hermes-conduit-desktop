import { describe, expect, it } from 'vitest'
import { carry, placeOf, timelineLabels } from '../src/renderer/src/studio/layout'
import { cleanMark, describeMark, markBox } from '../src/shared/studio'

const item = (id: string, len: number) => ({ id, hash: id + 'h', version: 1, in: 0, out: len, xfadeIn: 0 })
const cut = (key: string, ids: [string, number][]) => {
  const items = ids.map(([id, len]) => item(id, len))
  const starts = items.reduce<number[]>((acc, _it, i) => [...acc, i ? acc[i - 1] + items[i - 1].out : 0], [])
  return { key, items, starts, frames: starts[starts.length - 1] + items[items.length - 1].out, missing: [], at: 0 }
}

describe('the film the Stage plays', () => {
  it('keeps the person’s place by shot when a newer cut is shown', () => {
    const old = cut('k1', [['a', 30], ['b', 30], ['c', 30]])
    // b got longer and moved first; c was taken out
    const next = cut('k2', [['b', 60], ['a', 30]])
    expect(carry(old, next, 40)).toBe(10) // 10 frames into b, b now starts at 0
    expect(carry(old, next, 5)).toBe(65) // 5 frames into a, a now starts at 60
    // a shot that's gone keeps the time, inside the film
    expect(carry(old, next, 75)).toBe(75)
    expect(carry(old, cut('k3', [['b', 10]]), 75)).toBe(9)
    // a shot that got shorter: its last frame
    expect(carry(old, cut('k4', [['a', 30], ['b', 5]]), 50)).toBe(34)
    // the same shot twice: the second time stays the second time
    const twice = cut('k5', [['a', 30], ['b', 30], ['a', 30]])
    expect(carry(twice, cut('k6', [['b', 30], ['a', 30], ['a', 30]]), 70)).toBe(70)
    expect(carry(twice, cut('k6', [['b', 30], ['a', 30], ['a', 30]]), 10)).toBe(40)
  })

  it('clamps a trimmed-away render frame, but keeps the relative offset for a different render or rate', () => {
    const old = { ...cut('k1', [['a', 40]]), fps: 24 }
    const trimmed = { ...old, key: 'k2', items: [{ ...old.items[0], in: 10, out: 30 }], frames: 20 }
    expect(carry(old, trimmed, 8)).toBe(0)
    expect(carry(old, trimmed, 33)).toBe(19)
    expect(carry(old, trimmed, 13)).toBe(3)
    expect(carry(old, { ...trimmed, items: [{ ...trimmed.items[0], version: 2 }] }, 13)).toBe(13)
    expect(carry(old, { ...trimmed, items: [{ ...trimmed.items[0], hash: 'different' }] }, 13)).toBe(13)
    expect(carry(old, { ...trimmed, fps: 30 }, 13)).toBe(13)
  })

  it('finds a change on the cut shown now: its own frames, else the same shot frames', () => {
    const old = cut('k1', [['a', 30], ['b', 30]])
    const next = cut('k2', [['b', 30], ['a', 30]])
    const ch = { cutKey: 'k1', cutFrames: [35, 40] as [number, number], sceneParts: [{ scene: 'b', from_frame: 5, to_frame: 10 }] }
    expect(placeOf(ch, old)).toEqual([35, 40])
    expect(placeOf(ch, next)).toEqual([5, 10])
    // a range across a join follows both ends
    const across = { cutKey: 'k1', cutFrames: [25, 35] as [number, number], sceneParts: [{ scene: 'a', from_frame: 25, to_frame: 29 }, { scene: 'b', from_frame: 0, to_frame: 5 }] }
    expect(placeOf(across, cut('k3', [['a', 30], ['x', 10], ['b', 30]]))).toEqual([25, 45])
    // shots no longer in the film: where it was, inside the film
    expect(placeOf({ cutKey: 'k1', cutFrames: [50, 55], sceneParts: [{ scene: 'z', from_frame: 0, to_frame: 5 }] }, cut('k4', [['a', 40]]))).toEqual([39, 39])
    expect(placeOf({}, next)).toBeNull()
  })

  it('labels shots as room allows: numbers when zoomed out, titles when there is space', () => {
    const shots = Array.from({ length: 80 }, (_, i) => ({ i, x: i * 12, w: 12, title: `Shot title ${i + 1}` }))
    const out = timelineLabels(shots, { from: 0, to: 960 })
    // every few numbers, never overlapping, no titles
    expect(out.length).toBeGreaterThan(10)
    expect(out.length).toBeLessThan(80)
    expect(out.every(l => l.title === '')).toBe(true)
    for (let k = 1; k < out.length; k++) expect(out[k].x - out[k - 1].x).toBeGreaterThanOrEqual(20)
    const wide = timelineLabels([{ i: 6, x: 0, w: 200, title: 'Recognize me' }, { i: 7, x: 200, w: 30, title: 'What happens' }], { from: 0, to: 400 })
    expect(wide).toEqual([
      { i: 6, x: 0, title: 'Recognize me' },
      { i: 7, x: 200, title: '' }
    ])
    // off screen: left out
    expect(timelineLabels([{ i: 0, x: 2000, w: 100, title: 'far' }], { from: 0, to: 900 })).toEqual([])
  })

  it('takes only marks it can describe, clamped to the frame', () => {
    expect(cleanMark({ tool: 'point', pts: [[10.4, 20.6], [1, 1]], w: 100, h: 50 })).toEqual({ tool: 'point', pts: [[10, 21]], w: 100, h: 50 })
    expect(cleanMark({ tool: 'region', pts: [[-5, 10], [500, 40], [1, 1]], w: 100, h: 50 })).toEqual({ tool: 'region', pts: [[0, 10], [100, 40]], w: 100, h: 50 })
    expect(cleanMark({ tool: 'draw', pts: [[1, 1], [2, 2], [3, 'x']], w: 100, h: 50 })!.pts).toEqual([[1, 1], [2, 2]])
    expect(cleanMark({ tool: 'circle', pts: [[1, 1]], w: 100, h: 50 })).toBeNull()
    expect(cleanMark({ tool: 'lasso', pts: [[1, 1]], w: 100, h: 50 })).toBeNull()
    expect(cleanMark({ tool: 'point', pts: [[1, 1]], w: 0, h: 50 })).toBeNull()
    expect(cleanMark(null)).toBeNull()
    const c = cleanMark({ tool: 'circle', pts: [[40, 10], [10, 30]], w: 100, h: 50 })!
    expect(markBox(c)).toEqual([10, 10, 30, 20])
    expect(describeMark(c)).toBe('a circle around 25,20 (30×20)')
  })
})
