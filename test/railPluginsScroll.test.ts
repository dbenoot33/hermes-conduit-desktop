import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (name: string) => readFileSync(join(__dirname, '../src/renderer/src/styles', name), 'utf8').replace(/\r\n/g, '\n')
const plugins = read('plugins.css')
const app = read('app.css')
const rail = readFileSync(join(__dirname, '../src/renderer/src/components/SectionRail.tsx'), 'utf8')

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))
  expect(match, `missing CSS rule ${selector}`).not.toBeNull()
  return match![1]
}

describe('Sidebar plugin pages (issue 1960)', () => {
  it('scroll in their own frame, which gives way when the rail runs short', () => {
    const frame = rule(plugins, '.rail-plugins-frame')
    expect(frame).toMatch(/flex:\s*0 1 auto/)
    expect(frame).toMatch(/min-height:\s*0/)
    expect(frame).toMatch(/position:\s*relative/)
    const list = rule(plugins, '.rail-plugins')
    expect(list).toMatch(/min-height:\s*0/)
    expect(list).toMatch(/overflow-y:\s*auto/)
  })

  it('are the only rail child but the faces strip to give way, strip or not', () => {
    // Every other rail child keeps its full size, Settings included, with or without the faces strip
    // (without the rule, the rail's 44px buttons shrank toward their icons when the pages ran long).
    const keep = app.match(/\n\.rail > :not\(([^)]*)\)\s*\{[^}]*flex-shrink:\s*0/)
    expect(keep, 'missing the rail keep-size rule').not.toBeNull()
    expect(keep![1]).toContain('.rail-plugins-frame')
    expect(keep![1]).toContain('.rail-faces')
    expect(app).not.toMatch(/\.rail:has\(> \.rail-faces\) > :not\(/)
  })

  it('say when more pages are past an end', () => {
    expect(rail).toMatch(/<ScrollHints scroller=\{pluginsRef\} \/>/)
  })

  it("keeps each page's button its full size while the group shrinks", () => {
    expect(rule(plugins, '.rail-plugins > .railbtn')).toMatch(/flex:\s*none/)
  })
})
