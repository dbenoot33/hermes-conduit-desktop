import { describe, expect, it } from 'vitest'
import { insertTwoSpaces, isIndentTab } from '../src/renderer/src/state/editorTab'

describe('shared editor Tab (desktop#2098)', () => {
  it('indents only on a bare Tab: Shift+Tab, modifier chords and IME composition keep their meaning', () => {
    expect(isIndentTab({ key: 'Tab' })).toBe(true)
    expect(isIndentTab({ key: 'Tab', shiftKey: true })).toBe(false)
    expect(isIndentTab({ key: 'Tab', metaKey: true })).toBe(false)
    expect(isIndentTab({ key: 'Tab', ctrlKey: true })).toBe(false)
    expect(isIndentTab({ key: 'Tab', altKey: true })).toBe(false)
    expect(isIndentTab({ key: 'Tab', nativeEvent: { isComposing: true } })).toBe(false)
    expect(isIndentTab({ key: 'Tab', isComposing: true })).toBe(false)
    expect(isIndentTab({ key: 'Enter' })).toBe(false)
  })

  it('inserts two spaces at the caret, replaces a selection, and puts the caret after them', () => {
    expect(insertTwoSpaces('ab', 1, 1)).toEqual({ draft: 'a  b', caret: 3 })
    expect(insertTwoSpaces('one two', 0, 3)).toEqual({ draft: '   two', caret: 2 })
  })
})
