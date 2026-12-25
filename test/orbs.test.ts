import { readFileSync } from 'fs'
import { join } from 'path'
import { describe, expect, it } from 'vitest'
import { orbForDoing, orbForStep, orbForTool } from '../src/renderer/src/state/liveDoing'
import { hexTint } from '../src/renderer/src/state/orbTint'
import { MODE_FRAMES, resolvePreset } from '../src/renderer/src/vendor/thinking-orbs/engine.js'

const read = (path: string) => readFileSync(join(__dirname, '../src/renderer/src', path), 'utf8')

describe('orbs: what a bot is doing (docs/design/animation-libraries.md, Eric 2026-11-29)', () => {
  it('picks the orb by the kind of step', () => {
    expect(orbForTool('web_search')).toBe('searching')
    expect(orbForTool('read_file')).toBe('searching')
    expect(orbForTool('terminal')).toBe('solving')
    expect(orbForTool('patch')).toBe('solving')
    expect(orbForTool('delegate_task')).toBe('connecting')
    expect(orbForTool('todo')).toBe('working')
    expect(orbForTool('todo_list')).toBe('working')
    expect(orbForTool('skills_list')).toBe('searching')
    expect(orbForTool(undefined)).toBe('working')
    expect(orbForStep({ phase: 'thinking' })).toBe('composing')
    expect(orbForStep({ phase: 'tool', tool: 'web' })).toBe('searching')
    expect(orbForStep({ phase: 'tool', tool: 'terminal' })).toBe('solving')
    expect(orbForStep({ phase: 'tool', tool: 'agents' })).toBe('connecting')
    expect(orbForStep(null)).toBe('working')
    expect(orbForDoing('Thinking…')).toBe('composing')
    expect(orbForDoing('Running a command')).toBe('solving')
    expect(orbForDoing('Searching the web')).toBe('searching')
    expect(orbForDoing('Something else')).toBe('working')
  })

  it('draws every state Conduit uses at every size it uses, from the vendored engine', () => {
    for (const state of ['composing', 'working', 'searching', 'solving', 'connecting'] as const) {
      for (const size of [20, 32] as const) {
        const { mode, opts } = resolvePreset(state, size)
        const frame = MODE_FRAMES[mode](size, 1.2, opts)
        expect(frame.dots.length, `${state} ${size}`).toBeGreaterThan(0)
      }
    }
  })

  it('tints in the working blue read from the theme', () => {
    expect(hexTint(' #7fa8ff')).toEqual({ r: 127, g: 168, b: 255 })
    expect(hexTint('rgba(0,0,0,1)')).toBeUndefined()
  })

  it('puts an orb where a bot works and the one spinner where the app waits', () => {
    expect(read('components/Transcript.tsx')).toMatch(/<Orb state=\{orbForTool\(item\.name\)\} \/>/)
    expect(read('components/Transcript.tsx')).toMatch(/state\.running && \(state\.status \|\| !replyStreams\(state\.items\)\)/)
    expect(read('components/LiveWorkDock.tsx')).toMatch(/<Orb state=\{orbForStep\(work\.step\)\} \/>/)
    expect(read('components/BackgroundWorkDock.tsx')).toMatch(/<Orb state="working" \/>/)
    expect(read('components/TitleBar.tsx')).toMatch(/<Orb state="connecting" size=\{32\} \/>/)
    expect(read('components/ModelSheet.tsx')).toMatch(/<Spinner/)
    // The old spinning icon is gone, so nothing draws its own spinner.
    expect(read('components/icons.tsx')).not.toMatch(/\bspinner:/)
    const css = read('styles/app.css')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.spinner \.spinner-arc \{\s*animation: none;/)
    expect(css).not.toMatch(/rail-brand-reconnecting/)
  })
})
