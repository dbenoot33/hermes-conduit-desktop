/** What a Tab key press keeps: the key, its modifiers, and whether an IME is composing. */
export type TabPress = {
  key: string
  shiftKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  /** React keeps the native IME state on nativeEvent; a plain KeyboardEvent has isComposing itself. */
  nativeEvent?: { isComposing?: boolean }
  isComposing?: boolean
}

/** A bare Tab — no Shift, Cmd, Ctrl or Alt, and not while composing — is the shared two-space indent. Shift+Tab and the modifier chords keep their own meaning. */
export function isIndentTab(e: TabPress): boolean {
  return e.key === 'Tab' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !(e.nativeEvent?.isComposing ?? e.isComposing)
}

/** Inserts two spaces at the caret (replacing any selection) and returns the text with the caret after them. */
export function insertTwoSpaces(draft: string, selectionStart: number, selectionEnd: number): { draft: string; caret: number } {
  const caret = selectionStart + 2
  return { draft: `${draft.slice(0, selectionStart)}  ${draft.slice(selectionEnd)}`, caret }
}
