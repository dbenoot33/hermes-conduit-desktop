// @vitest-environment happy-dom
/**
 * Everything that keeps moving in a window moves in one frame, 30 times a second (state/motionBeat.ts): moving at every
 * refresh, or each in frames of its own, starved a video playing beside a working bot's chat.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCompiler, stylesFor } from '../src/renderer/src/plugins/tailwind'
import { BEAT_MS, keepLoopsOnBeat, nextBeat, onBeat } from '../src/renderer/src/state/motionBeat'

const renderer = join(__dirname, '../src/renderer')
const sheets = readdirSync(renderer, { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.css') && !f.includes('node_modules'))

describe('looping animations', () => {
  it('are each stepped in the stylesheets, one step a beat', () => {
    const css = sheets.map(f => readFileSync(join(renderer, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '')
    const loops = [...css.matchAll(/animation:([^;}]*\binfinite\b[^;}]*)/g)].map(m => m[1].trim())
    expect(loops.length).toBeGreaterThan(10)
    expect(css).not.toMatch(/animation-iteration-count:\s*infinite/)
    for (const loop of loops) {
      const [, name, seconds, steps] = /^([\w-]+) ([\d.]+)s steps\((\d+)\) infinite$/.exec(loop) ?? []
      expect(steps, `${loop}: write it as "name 1.4s steps(n) infinite", each step a 30th of a second`).toBeDefined()
      // the steps run between keyframes, so a loop with a middle one has them twice
      const body = new RegExp(`@keyframes ${name}\\s*\\{([\\s\\S]*?\\})\\s*\\}`).exec(css)?.[1] ?? ''
      const stretches = /\b50%/.test(body) ? 2 : 1
      expect((Number(seconds) * 1000) / stretches / Number(steps), loop).toBeCloseTo(BEAT_MS, 1)
    }
  })
})

describe('the beat', () => {
  let frames: FrameRequestCallback[]
  let clock: number
  let changed: Set<number>
  /** Draws every frame of `ms` on a screen of `hz`. */
  const run = (ms: number, hz: number) => {
    for (const end = clock + ms; clock < end; clock += 1000 / hz) for (const cb of frames.splice(0)) cb(clock)
  }
  beforeEach(() => {
    frames = []
    clock = 5_000
    changed = new Set()
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
  })
  afterEach(() => {
    stop()
    stop = () => {}
    run(100, 60)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  let stop = () => {}
  /** An element whose animations are these, telling the page that `name` started on it. */
  const starts = (name: string, animations: object[]) => {
    const element = document.createElement('i')
    document.body.append(element)
    Object.assign(element, { getAnimations: () => animations })
    element.dispatchEvent(Object.assign(new Event('animationstart', { bubbles: true }), { animationName: name }))
  }
  /** An animation that notes the frames it moves in. */
  const animation = (animationName: string, currentTime = 0, iterations = Infinity) => {
    let at = currentTime
    return {
      animationName,
      playState: 'running',
      effect: { getTiming: () => ({ iterations }) },
      pause() { this.playState = 'paused' },
      play() { this.playState = 'running' },
      get currentTime() { return at },
      set currentTime(ms: number) { (at = ms), changed.add(clock) }
    }
  }

  it.each([60, 120, 144])('changes a window with orbs, loops and a streaming reply 30 times a second at most, at %i Hz', hz => {
    stop = keepLoopsOnBeat()
    const off = [onBeat(() => changed.add(clock)), onBeat(() => changed.add(clock))]
    starts('pulse', [animation('pulse')])
    run(7, hz)
    starts('spin', [animation('spin'), animation('spin', 11)])
    // a reply's words arrive faster than any screen draws
    let quiet = () => {}
    const reply = () => (quiet = nextBeat(() => (changed.add(clock), reply())))
    reply()
    changed.clear()
    run(1000, hz)
    expect(changed.size).toBeGreaterThanOrEqual(29)
    expect(changed.size).toBeLessThanOrEqual(31)
    for (const end of [...off, quiet]) end()
  })

  it('moves a loop at its own speed from where it was', () => {
    stop = keepLoopsOnBeat()
    const loop = animation('pulse', 400)
    starts('pulse', [loop])
    expect(loop.playState).toBe('paused')
    run(2000, 120)
    expect(Math.abs(loop.currentTime - 2400)).toBeLessThan(2 * BEAT_MS)
  })

  it('leaves an animation that ends and another’s alone, and lets go of one the browser dropped', () => {
    stop = keepLoopsOnBeat()
    const [once, other, gone] = [animation('pulse', 0, 1), animation('spin'), animation('pulse')]
    starts('pulse', [once, other, gone])
    expect([once.playState, other.playState, gone.playState]).toEqual(['running', 'running', 'paused'])
    gone.playState = 'idle'
    changed.clear()
    run(200, 60)
    expect(changed.size).toBe(0)
    // nothing left to move: no more frames are asked for
    expect(frames).toHaveLength(0)
  })

  it('hands the loops back to the browser when it stops', () => {
    stop = keepLoopsOnBeat()
    const loop = animation('pulse')
    starts('pulse', [loop])
    stop()
    expect(loop.playState).toBe('running')
  })

  it('draws what a move changes in React’s state in its own frame, never the one after', async () => {
    const Walker = () => {
      const [x, setX] = useState(0)
      useEffect(() => onBeat(now => setX(now)), [])
      return createElement('i', null, x)
    }
    const element = document.createElement('div')
    const root = createRoot(element)
    root.render(createElement(Walker))
    await vi.waitFor(() => expect(frames).toHaveLength(1))
    clock += 100
    for (const cb of frames.splice(0)) cb(clock)
    expect(element.textContent).toBe(String(clock))
    root.unmount()
  })

  it('goes on after one of its moves fails, and never runs a cancelled one', () => {
    const cancelled = vi.fn()
    nextBeat(cancelled)()
    const off = onBeat(() => { throw new Error('no') })
    expect(() => run(40, 60)).toThrow('no')
    off()
    const next = vi.fn()
    nextBeat(next)
    run(100, 60)
    expect(next).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()
  })
})

describe('the loops a plugin’s Tailwind classes draw', () => {
  it('are stepped on the same beat, though their sheet is built as the app runs', async () => {
    const built = createCompiler(readFileSync(require.resolve('tailwindcss/theme.css'), 'utf8'))
    const css = await stylesFor(['animate-spin', 'animate-ping', 'animate-pulse', 'animate-bounce'], built)
    const loops = [...css.matchAll(/--animate-[\w-]+:([^;}]*\binfinite\b[^;}]*)/g)].map(m => m[1].trim())
    expect(new Set(loops.map(l => l.split(' ')[0]))).toEqual(new Set(['hp-tw-spin', 'hp-tw-ping', 'hp-tw-pulse', 'hp-tw-bounce']))
    // the share of the loop between two keyframes that differ
    const stretch: Record<string, number> = { spin: 1, ping: 0.75, pulse: 0.5, bounce: 0.5 }
    for (const loop of loops) {
      const [, name, seconds, steps] = /^hp-tw-(\w+) ([\d.]+)s steps\((\d+)\) infinite$/.exec(loop) ?? []
      expect((Number(seconds) * 1000 * stretch[name]) / Number(steps), loop).toBeCloseTo(BEAT_MS, 1)
    }
    // an easing inside the keyframes that win (the last of a name) would undo the steps
    for (const name of Object.keys(stretch)) {
      const last = css.split(`@keyframes hp-tw-${name} `).at(-1)!.split(/@keyframes|@scope|@property/)[0]
      expect(last, name).not.toContain('animation-timing-function')
    }
  })
})
