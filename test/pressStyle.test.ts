// What a press may and may not do (styles/press.css): measured in the running app, held here so an edit keeps it.
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (f: string) => readFileSync(new URL('../src/renderer/src/' + f, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const css = read('styles/press.css')
const pressed = [...css.matchAll(/([^{}]*:active[^{}]*)\{([^{}]*)\}/g)].map(m => ({ on: m[1], does: m[2] }))

it('dims a pressed button at once, in Conduit’s windows and in Studio’s', () => {
  expect(pressed[0].does).toMatch(/--press-ease: opacity 0s;\s*opacity: 0\.7;\s*transition-duration: 0s;/)
  expect(read('main.tsx')).toContain("import './styles/press.css'")
  expect(read('studio/main.tsx')).toContain("import '../styles/press.css'")
})

it('never moves or shrinks the button itself: a click from its edge would miss, and its neighbours would jump', () => {
  for (const { on, does } of pressed) if (!/> svg/.test(on)) expect(does).not.toMatch(/scale|transform|translate|width|height|margin|padding|inset|border/)
})

it('leaves out a button that is off, one being dragged, and one held to talk', () => {
  // each of a rule's selectors by itself: one that has them doesn't answer for the one beside it
  const each = pressed.flatMap(({ on }) => {
    let depth = 0
    return [...on].map(c => ((depth += c === '(' ? 1 : c === ')' ? -1 : 0), c === ',' && !depth ? '\n\n' : c)).join('').split('\n\n').map(s => s.trim())
  })
  expect(each).toHaveLength(3)
  for (const on of each) {
    const outs = ["[aria-disabled='true']", "[draggable='true']", '.dragging', '.pet-grab', ...(on.startsWith('button') ? [':disabled', '.voice-call-round.on'] : [':has(button:active)'])]
    for (const out of outs) expect(on).toContain(out)
  }
})

it('under Reduce Motion only dims: no icon draws in, and nothing eases', () => {
  const still = css.slice(css.indexOf('prefers-reduced-motion: reduce'))
  expect(still).toContain('--press-ease: opacity 0s')
  expect(css.slice(css.indexOf('> svg:only-child') - 400, css.indexOf('> svg:only-child'))).toContain('prefers-reduced-motion: no-preference')
})
