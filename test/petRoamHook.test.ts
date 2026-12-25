// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import { usePetRoam } from '../src/renderer/src/components/usePetRoam'

// The hook's frames, run by hand at a clock the test moves.
let frames: FrameRequestCallback[] = []
let clock = 0
const frame = (ms: number) => {
  clock += ms
  const due = frames
  frames = []
  act(() => due.forEach(run => run(clock)))
}

beforeEach(() => {
  frames = []
  clock = 1_000
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run))
  vi.stubGlobal('cancelAnimationFrame', () => {})
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
})

afterEach(() => {
  // the beat's last frame, with nothing left to move: the next test starts its own
  frame(50)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type Props = { enabled: boolean; from: () => { x: number; y: number } | null }
const roamFor = (props: Props, settle = vi.fn()) => ({
  settle,
  hook: renderHook(
    ({ enabled, from }: Props) => usePetRoam({ enabled, from, width: 64, height: 64, loopMs: 800, settle }),
    props
  )
})

describe('usePetRoam', () => {
  it('is null until it wanders, then stands where it starts', () => {
    const { hook } = roamFor({ enabled: false, from: () => ({ x: 100, y: 200 }) })
    expect(hook.result()).toBeNull()
    hook.rerender({ enabled: true, from: () => ({ x: 100, y: 200 }) })
    expect(hook.result()).toEqual({ x: 100, y: 200, dir: 0, pose: 'stand' })
    hook.unmount()
  })

  it('stays null with nowhere to start from', () => {
    const { hook } = roamFor({ enabled: true, from: () => null })
    expect(hook.result()).toBeNull()
    expect(frames).toHaveLength(0)
    hook.unmount()
  })

  it('keeps where it was when the wander stops, and is null again', () => {
    const { hook, settle } = roamFor({ enabled: true, from: () => ({ x: 100.4, y: 200.6 }) })
    hook.rerender({ enabled: false, from: () => ({ x: 100.4, y: 200.6 }) })
    expect(settle).toHaveBeenLastCalledWith({ x: 100, y: 201 })
    expect(hook.result()).toBeNull()
    hook.unmount()
  })

  it('falls when dropped in the air, and keeps where it lands', () => {
    const { hook, settle } = roamFor({ enabled: true, from: () => ({ x: 300, y: 50 }) })
    // Past the drop's settle wait and the support check's interval: nothing holds it, so it falls.
    frame(400)
    expect(hook.result()?.pose).toBe('air')
    for (let i = 0; i < 200 && hook.result()?.pose === 'air'; i++) frame(50)
    const landed = hook.result()
    expect(landed?.pose).not.toBe('air')
    expect(landed!.y).toBeGreaterThan(50)
    expect(settle).toHaveBeenCalled()
    hook.unmount()
  })
})

describe('a wandering pet’s moves', () => {
  it('come once a beat on a 120 Hz screen, not at every refresh', () => {
    const { hook } = roamFor({ enabled: true, from: () => ({ x: 300, y: 50 }) })
    frame(400)
    expect(hook.result()?.pose).toBe('air')
    let moves = 0
    let y = hook.result()!.y
    for (let i = 0; i < 24; i++) {
      frame(1000 / 120)
      if (hook.result()!.y !== y) moves++
      y = hook.result()!.y
    }
    expect(moves).toBeGreaterThanOrEqual(5)
    expect(moves).toBeLessThanOrEqual(7)
    hook.unmount()
  })
})
