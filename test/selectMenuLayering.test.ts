import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Issue 1948: the app's dropdown menu is portaled onto <body> with `position: fixed`, but its z-index
// lost the cascade. `.conduit-select-menu` declared z-index 1000 near the top of app.css while
// `.host-menu` (same element, same one-class specificity) declared 50 further down, so the menu sat
// at 50: behind a sheet's `.shortcuts-backdrop` (1000) and the New Feed dialog's Notifications and
// Keep in menus rendered behind the dialog. The winning value is resolved here the way the browser's
// cascade does it (specificity, then source order) instead of pinning a text fragment.

const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')

type Rule = { selector: string; order: number; zIndex: number }

function topLevelRules(source: string): Rule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: Rule[] = []
  let i = 0
  let order = 0
  while (i < text.length) {
    const open = text.indexOf('{', i)
    if (open === -1) break
    const prelude = text.slice(i, open).trim()
    // Walk to the matching close brace so an at-rule's nested blocks are skipped as one unit.
    let depth = 1
    let j = open + 1
    while (j < text.length && depth > 0) {
      if (text[j] === '{') depth++
      else if (text[j] === '}') depth--
      j++
    }
    const body = text.slice(open + 1, j - 1)
    i = j
    if (prelude.startsWith('@')) continue
    const z = (body.match(/z-index\s*:\s*(-?\d+)\s*;/) ?? [])[1]
    if (z === undefined) continue
    for (const selector of prelude.split(',').map(part => part.trim())) rules.push({ selector, order: order++, zIndex: Number(z) })
  }
  return rules
}

const rules = topLevelRules(css)

/** The winning z-index for an element carrying exactly `classes`, or null when no rule gives it one. */
function zIndexOf(classes: string[]): number | null {
  const present = new Set(classes)
  let winner: { specificity: number; order: number; zIndex: number } | null = null
  for (const rule of rules) {
    // Only plain compounded class selectors here: the element carries these classes and no tag, id,
    // attribute or pseudo-class that another selector could match on.
    const names = rule.selector.split('.')
    if (names[0] !== '' || names.slice(1).some(name => !/^[A-Za-z0-9_-]+$/.test(name))) continue
    const matched = names.slice(1)
    if (!matched.every(name => present.has(name))) continue
    const specificity = matched.length
    if (!winner || specificity > winner.specificity || (specificity === winner.specificity && rule.order > winner.order)) {
      winner = { specificity, order: rule.order, zIndex: rule.zIndex }
    }
  }
  return winner ? winner.zIndex : null
}

describe('the dropdown menu on top of the sheet that opens it', () => {
  it('gives the menu a z-index above the sheet backdrop and the notice dialog backdrop', () => {
    const menu = zIndexOf(['host-menu', 'conduit-select-menu'])
    const sheet = zIndexOf(['shortcuts-backdrop'])
    const dialog = zIndexOf(['dialog-backdrop'])
    expect(sheet).toBe(1000)
    expect(dialog).toBeGreaterThan(sheet!)
    expect(menu).toBeGreaterThan(dialog!)
  })

  it('keeps a plain menu in the page flow above its siblings without outrunning the sheets', () => {
    expect(zIndexOf(['host-menu'])).toBe(50)
  })
})
