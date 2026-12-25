import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../src/renderer/src/styles/app.css', import.meta.url), 'utf8')

it('keeps the rail its own right edge in Code, where the chat list is hidden', () => {
  // The rule that joins the rail to the list beside it squares its right corners and drops its edge.
  const joins = [...css.matchAll(/\n([^\n{}]*\.list-keeper:not\(\[hidden\]\) > \.chatlist[^{]*)\{([^}]*)\}/g)].filter(m => /border-right:\s*0/.test(m[2]) && /> \.rail\s*$/.test(m[1]))
  expect(joins).toHaveLength(1)
  // Code hides the list (`.code-open .chats-section > :not(…)`) while it stays mounted, so the join leaves Code out.
  expect(joins[0]![1]).toMatch(/^\.body:not\(\.code-open\):has\(/)
})
