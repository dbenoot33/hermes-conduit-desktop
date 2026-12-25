import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Comments stripped, so a commented-out rule doesn't count.
const css = readFileSync(join(__dirname, '../src/renderer/src/styles/terminalTabs.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Every declaration block for `selector`, joined. */
function rules(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')
  return [...css.matchAll(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'gm'))].map(m => m[1]).join(';')
}

describe('the resumed terminal search form on a narrow header (desktop#2178)', () => {
  it('lets the search form shrink in the resume header while keeping other inline forms non-shrinking', () => {
    // The shared rule's flex: none suits the vertical stack beside a tab bar; in
    // the resume header it kept the form at max-content width and pushed the
    // "No matches" status/buttons past the card.
    expect(rules('.terminal-inline')).toMatch(/flex:\s*none/)
    const resumeForm = rules('.code-resume-page .bench-head > .terminal-inline')
    expect(resumeForm).toMatch(/flex:\s*0\s+1\s+auto/)
    // The form and its input already carry min-width: 0, so the row can fold it.
    expect(css).toMatch(/\.terminal-bar,\s*\.terminal-tools,\s*\.terminal-inline,\s*\.terminal-bar form\s*\{[^}]*min-width:\s*0/s)
    expect(rules('.terminal-bar input, .terminal-inline input')).toMatch(/min-width:\s*0/)
  })

  it('makes the title give way to the open search form before the buttons are clipped', () => {
    expect(rules('.code-resume-page .bench-head:has(> .terminal-inline) > .bench-title')).toMatch(/flex-shrink:\s*100/)
  })
})
