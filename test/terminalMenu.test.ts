// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { TERMINAL_MENU_ACTIONS, terminalMenuRoute } from '../src/renderer/src/state/terminalMenu'

const dom = (html: string): Element => {
  document.body.innerHTML = html
  return document.body
}

describe('terminal menu shortcut routing', () => {
  it('lets the folder tab bar take its own actions and leaves other app actions alone', () => {
    const body = dom('<aside class="bench-code"><div class="bench-drawer" id="drawer"><div class="bench-terminal"><textarea id="t"></textarea></div></div></aside>')
    const focus = body.querySelector('#t')!
    expect(terminalMenuRoute(focus, 'search')).toEqual({ target: body.querySelector('#drawer'), consumed: false })
    expect(terminalMenuRoute(focus, 'text-bigger')).toEqual({ target: body.querySelector('#drawer'), consumed: false })
    expect(terminalMenuRoute(focus, 'new-chat')).toEqual({ target: body.querySelector('#drawer'), consumed: false })
  })

  it('sends search and text size to the resumed terminal when one of its header buttons has focus', () => {
    const body = dom('<main class="bench code-resume-page"><button id="refresh">Refresh</button><div class="code-resume-terminal" id="pane"><div class="bench-terminal"><textarea id="t"></textarea></div></div></main>')
    const refresh = body.querySelector('#refresh')!
    const pane = body.querySelector('#pane')!
    for (const action of TERMINAL_MENU_ACTIONS) {
      expect(terminalMenuRoute(refresh, action)).toEqual({ target: pane, consumed: true })
    }
    expect(terminalMenuRoute(refresh, 'new-chat')).toEqual({ target: null, consumed: false })
    // The terminal itself already matched, so its own listener decides through preventDefault.
    expect(terminalMenuRoute(body.querySelector('#t')!, 'search')).toEqual({ target: pane, consumed: false })
  })

  it('consumes terminal actions on the resume list screen where no terminal pane is shown', () => {
    const body = dom('<main class="bench code-resume-page"><button id="row">chosen</button></main>')
    for (const action of TERMINAL_MENU_ACTIONS) {
      expect(terminalMenuRoute(body.querySelector('#row')!, action)).toEqual({ target: null, consumed: true })
    }
    expect(terminalMenuRoute(body.querySelector('#row')!, 'settings')).toEqual({ target: null, consumed: false })
  })

  it('leaves the rest of the window alone', () => {
    const body = dom('<div><button id="b">b</button></div>')
    expect(terminalMenuRoute(body.querySelector('#b')!, 'search')).toEqual({ target: null, consumed: false })
  })
})
