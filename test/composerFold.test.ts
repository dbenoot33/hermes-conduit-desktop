import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { COMPOSER_FOLDS, composerFold, foldComposerRow } from '../src/renderer/src/state/composerFold'

// Comments stripped, so a commented-out rule doesn't count.
const css = readFileSync(new URL('../src/renderer/src/styles/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const composer = readFileSync(new URL('../src/renderer/src/components/Composer.tsx', import.meta.url), 'utf8')

describe('message box folds (desktop#1156)', () => {
  it('takes the first fold that fits, the last when none does', () => {
    expect(composerFold(() => true)).toBe(0)
    expect(composerFold(level => level >= 2)).toBe(2)
    expect(composerFold(() => false)).toBe(COMPOSER_FOLDS)
  })

  it('measures the row at each fold and leaves it on the one that fits', () => {
    // A row 500 px wide whose chips need 700, 640, 560, then 480 px.
    const needs = [700, 640, 560, 480, 300]
    const dataset: Record<string, string> = {}
    const row = {
      dataset,
      clientWidth: 500,
      get scrollWidth() {
        return needs[Number(dataset.fold)]!
      }
    } as unknown as HTMLElement
    expect(foldComposerRow(row)).toBe(3)
    expect(dataset.fold).toBe('3')
  })

  it('gives up room in the fixed order', () => {
    expect(css).toMatch(/\.composer-row:not\(\[data-fold='0'\]\) > \.hint\s*\{\s*display:\s*none/)
    expect(css).toMatch(/\.composer-row:is\(\[data-fold='2'\], \[data-fold='3'\]\) > :is\(\.prompt-cache-chip, \.reply-speed-chip, \.project-chip, \.folder-chip\) > \.chip-words\s*\{\s*display:\s*none/)
    expect(css).toMatch(/\.composer-row\[data-fold='3'\] > \.model-chip\s*\{[^}]*flex:\s*0 1 auto/)
    expect(css).toMatch(/\.composer-row:not\(\[data-fold='4'\]\) > \.composer-more\s*\{\s*display:\s*none/)
    // The approval mode's mark stays on the model chip; only its words fold.
    expect(css).toMatch(/\.composer-row\[data-fold='4'\] > \.model-chip > :not\(\.ico\)/)
    // Send keeps to the right edge of a folded row, also from inside the wrapper that anchors its menu (desktop#2471).
    expect(css).toMatch(/\.composer-row:not\(\[data-fold='0'\]\) > :is\(\.send, \.composer-send-wrap\)\s*\{\s*margin-left:\s*auto/)
    // No window-width rule hides the hint or shrinks the chips any more.
    expect(css).not.toMatch(/\.composer-row \.chip\s*\{[^}]*flex:\s*0 1 auto/)
  })

  it('keeps the @ menu to one line with the handle in a tooltip, both read aloud', () => {
    expect(composer).toMatch(/title=\{`@\$\{mentionTag\(bot\)\}`\} aria-label=\{`\$\{bot\.title\}, @\$\{mentionTag\(bot\)\}`\}/)
    expect(css).toMatch(/\.mention-menu-name\s*\{[^}]*text-overflow:\s*ellipsis/)
  })
})
