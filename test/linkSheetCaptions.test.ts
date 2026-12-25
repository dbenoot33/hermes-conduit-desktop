import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// Comments stripped, so a commented-out rule doesn't count.
const css = readFileSync(new URL('../src/renderer/src/styles/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string) => {
  const found = new RegExp('(?:^|\\n)' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css)
  expect(found, selector).not.toBeNull()
  return found![1]
}

describe('a sheet’s captions (Share with a guest)', () => {
  it('wrap in full, where `.meta` is one ellipsized line elsewhere', () => {
    const captions = rule('.link-sheet p.meta')
    expect(captions).toMatch(/white-space:\s*normal/)
    expect(captions).toMatch(/overflow-wrap:\s*anywhere/)
    expect(rule('.meta')).toMatch(/white-space:\s*nowrap/)
  })

  it('sit on an opaque sheet, so the chat behind doesn’t show through', () => {
    // The composer tint is 96% opaque; the page color under it fills the rest.
    expect(rule('.shortcuts-sheet')).toMatch(/background:\s*linear-gradient\(var\(--composer\),\s*var\(--composer\)\),\s*var\(--backdrop\)/)
  })
})
