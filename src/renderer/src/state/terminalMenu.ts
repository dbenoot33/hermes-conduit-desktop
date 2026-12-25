/** Menu actions a terminal's tab bar takes itself (TerminalTabs' `terminal-menu` event). */
export const TERMINAL_MENU_ACTIONS: ReadonlySet<string> = new Set(['search', 'text-bigger', 'text-smaller', 'text-normal'])

/**
 * The terminal menu action a key chord asks for on this platform, if any:
 * search and text size, the actions a terminal screen takes itself.
 */
export function terminalMenuChord(event: KeyboardEvent, mac: boolean): string | null {
  if (event.isComposing || event.defaultPrevented) return null
  const key = event.key.toLowerCase()
  const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && event.shiftKey && !event.metaKey
  if (!mod || event.altKey) return null
  if (key === 'f') return 'search'
  if (key === '+' || key === '=') return 'text-bigger'
  if (key === '-' || key === '_') return 'text-smaller'
  if (key === '0' || event.code === 'Digit0') return 'text-normal'
  return null
}

/**
 * Where a terminal menu action goes for the focused element.
 *
 * Folder Code's tab bar (and a resumed terminal) take their own actions through the
 * `terminal-menu` event. The resume screen draws no tab bar of its own: when one of
 * its header buttons has focus, the action still goes to its terminal when one is
 * shown, and `consumed` keeps search and text size from opening chat search or
 * changing the app's scale. Other actions leave to the app as everywhere else.
 */
export function terminalMenuRoute(active: Element | null, action: string): { target: Element | null; consumed: boolean } {
  const terminal = active?.closest('.bench-code .bench-drawer, .code-resume-terminal')
  if (terminal) return { target: terminal, consumed: false }
  const resume = active?.closest('.code-resume-page')
  if (resume && TERMINAL_MENU_ACTIONS.has(action)) return { target: resume.querySelector('.code-resume-terminal'), consumed: true }
  return { target: null, consumed: false }
}
