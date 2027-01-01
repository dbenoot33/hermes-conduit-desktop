import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const styles = join(__dirname, '../src/renderer/src/styles')
/** Every selector in the app's stylesheets, its comments left out. */
const selectors = readdirSync(styles)
  .filter(name => name.endsWith('.css'))
  .flatMap(name =>
    [...readFileSync(join(styles, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)].map(m => m[1]!.trim())
  )

/** What each `:has()` in a selector looks for (its arguments), nested ones too. */
function sought(selector: string): string[] {
  const found: string[] = []
  for (let at = selector.indexOf(':has('); at >= 0; at = selector.indexOf(':has(', at + 1)) {
    let end = at + 5
    for (let depth = 1; end < selector.length && depth; end++) depth += selector[end] === '(' ? 1 : selector[end] === ')' ? -1 : 0
    found.push(selector.slice(at + 5, end - 1))
  }
  return found
}

/** Whether any element at all could be what it looks for: "anything but …", `*`, or a bare state (`:hover`). */
const anyElement = (seeks: string) => /:not\(|(^|[\s>~+,(])(\*|:(?!is\(|where\())/.test(seeks)

describe('what a new row restyles', () => {
  it('reads what each :has() looks for', () => {
    expect(sought('.a:not(.b):has(> .c:not(.d), .e) > .f, .g > :not(.h:has(.i))')).toEqual(['> .c:not(.d), .e', '.i'])
    expect(anyElement('> .c:not(.d), .e')).toBe(true)
    expect(anyElement('> *')).toBe(true)
    expect(anyElement('~ .panel > :is(.a, .b)')).toBe(false)
    expect(anyElement("> input[role='switch']")).toBe(false)
    expect(selectors.filter(s => s.includes(':has(')).length).toBeGreaterThan(10)
  })

  // Chromium shares what a :has() restyles among all of them. One that any new element could answer is asked about
  // every row a chat adds, and the answer restyled the whole window, every row of the chat list with it: 64 ms a row
  // with 439 chats listed, 1 ms without. Name what's looked for: a class on it, or on the box that shows it.
  it('is never the whole window: no :has() looks for what any new element could be', () => {
    expect(selectors.filter(s => sought(s).some(anyElement))).toEqual([])
  })
})
