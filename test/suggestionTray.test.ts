import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { suggestionKey } from '../src/renderer/src/state/predictive'

const css = readFileSync(new URL('../src/renderer/src/styles/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
const press = (code: string, mods: Partial<Record<'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey', boolean>> = {}) =>
  suggestionKey({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, code, ...mods })

describe('the suggestion list inside the composer (Eric 2026-12-16)', () => {
  it('picks by Alt (Option) and the digit key, whatever character Option types', () => {
    expect(press('Digit1', { altKey: true })).toBe(0)
    expect(press('Digit3', { altKey: true })).toBe(2)
    expect(press('Numpad9', { altKey: true })).toBe(8)
  })

  it('leaves Ctrl and Cmd with a digit to the sections, and plain digits to typing', () => {
    expect(press('Digit1')).toBeNull()
    expect(press('Digit1', { ctrlKey: true })).toBeNull()
    expect(press('Digit1', { metaKey: true })).toBeNull()
    expect(press('Digit1', { altKey: true, shiftKey: true })).toBeNull()
    expect(press('Digit0', { altKey: true })).toBeNull()
    expect(press('KeyA', { altKey: true })).toBeNull()
  })

  it('grows and folds over a short transition, and not at all with Reduce Motion', () => {
    expect(rule('.suggestion-tray')).toMatch(/grid-template-rows:\s*0fr/)
    expect(rule('.suggestion-tray')).toMatch(/transition:\s*grid-template-rows 180ms/)
    expect(rule('.suggestion-tray.open')).toMatch(/grid-template-rows:\s*1fr/)
    expect(rule('.suggestion-tray-inner')).toMatch(/overflow:\s*hidden/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.suggestion-tray\s*\{\s*transition:\s*none/)
  })
})
