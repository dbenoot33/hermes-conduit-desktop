// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installOverlayKeys } from '../src/renderer/src/state/overlayKeys'

/** Every menu's arrow keys and every sheet's Tab, and where the keyboard is once they close. */

let uninstall: () => void
beforeEach(() => {
  document.body.innerHTML = '<div id="app"><button id="more">More</button><button id="next">Next</button><textarea aria-label="Message"></textarea></div>'
  uninstall = installOverlayKeys()
})
afterEach(() => {
  uninstall()
  document.body.innerHTML = ''
})

/** Lets the timers set so far run, then those they set, and so on: by their order, so a slow machine changes nothing. */
const wait = async () => {
  for (let turn = 0; turn < 4; turn++) await new Promise(done => setTimeout(done, 0))
}
const el = (id: string) => document.getElementById(id) as HTMLElement
const at = () => (document.activeElement === document.body ? 'nowhere' : (document.activeElement as HTMLElement).id || document.activeElement!.textContent)
function key(name: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  ;(document.activeElement ?? document.body).dispatchEvent(event)
  return event
}
function add(html: string): HTMLElement {
  const host = document.createElement('div')
  host.innerHTML = html
  const node = host.firstElementChild as HTMLElement
  el('app').append(node)
  return node
}
const menu = (lines = '<button role="menuitem">Pin</button><button role="menuitem" disabled>Star</button><button role="menuitem">Rename</button><button role="menuitem">Delete</button>') =>
  add(`<div class="host-menu" role="menu">${lines}</div>`)

describe('a menu', () => {
  it('opened by keyboard takes the focus, and the arrows, Home, End, letters and Tab go through its lines', async () => {
    el('more').focus()
    key('Enter')
    menu()
    await wait()
    expect(at()).toBe('Pin')
    for (const [name, line] of [['ArrowDown', 'Rename'], ['ArrowDown', 'Delete'], ['ArrowDown', 'Pin'], ['ArrowUp', 'Delete'], ['Home', 'Pin'], ['End', 'Delete'], ['r', 'Rename'], ['Tab', 'Delete'], ['Tab', 'Pin']]) {
      expect(key(name!).defaultPrevented, name).toBe(true)
      expect(at(), name).toBe(line)
    }
    key('Tab', { shiftKey: true })
    expect(at()).toBe('Delete')
  })

  it('closed, gives the keyboard back to its button, unless something else took it', async () => {
    el('more').focus()
    key('Enter')
    const first = menu()
    await wait()
    first.remove()
    await wait()
    expect(at()).toBe('more')
    key('Enter')
    const second = menu()
    await wait()
    second.remove()
    document.querySelector('textarea')!.focus()
    await wait()
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
  })

  it('opened with the mouse leaves the focus, and an arrow goes in', async () => {
    el('more').focus()
    window.dispatchEvent(new MouseEvent('pointerdown'))
    menu()
    await wait()
    expect(at()).toBe('more')
    key('ArrowUp')
    expect(at()).toBe('Delete')
  })

  it('opened with the mouse never takes the arrows from a message being written', async () => {
    window.dispatchEvent(new MouseEvent('pointerdown'))
    el('more').focus()
    menu()
    await wait()
    document.querySelector('textarea')!.focus()
    expect(key('ArrowDown').defaultPrevented).toBe(false)
    expect(document.activeElement?.tagName).toBe('TEXTAREA')
  })

  it('that shows other lines in its place keeps the keyboard, and still gives it back to the first button', async () => {
    el('more').focus()
    key('Enter')
    const box = add('<div class="host-menu"><div role="menu" id="one"><button role="menuitem">Move to Project ›</button></div></div>')
    await wait()
    expect(at()).toBe('Move to Project ›')
    box.innerHTML = '<div role="menu" id="two"><button role="menuitem">‹ Back</button><button role="menuitem">Home</button></div>'
    await wait()
    expect(at()).toBe('‹ Back')
    box.remove()
    await wait()
    expect(at()).toBe('more')
  })

  it('goes from its search field to its lines, and leaves the field its letters and Home', async () => {
    el('more').focus()
    key('Enter')
    const box = document.createElement('div')
    box.className = 'host-menu'
    box.innerHTML = '<input aria-label="Search"><div role="menu"><button role="menuitem">Home</button></div>'
    el('app').append(box)
    box.querySelector('input')!.focus()
    await wait()
    expect(document.activeElement?.tagName).toBe('INPUT')
    expect(key('h').defaultPrevented).toBe(false)
    expect(key('Home').defaultPrevented).toBe(false)
    key('ArrowDown')
    expect(at()).toBe('Home')
  })

  it('starts its letters anew after another menu’s', async () => {
    el('more').focus()
    key('Enter')
    const first = menu()
    await wait()
    key('d')
    first.remove()
    await wait()
    key('Enter')
    menu()
    await wait()
    key('r')
    expect(at()).toBe('Rename')
  })

  it('with keys of its own keeps them', async () => {
    el('more').focus()
    key('Enter')
    const own = menu()
    own.addEventListener('keydown', e => e.preventDefault())
    await wait()
    key('ArrowDown')
    expect(at()).toBe('Pin')
  })
})

describe('a sheet', () => {
  const sheet = (inside = '<button id="cancel">Cancel</button><button id="delete">Delete</button>') => add(`<div role="dialog" aria-modal="true" aria-label="Delete?">${inside}</div>`)

  it('keeps Tab inside, both ways, and gives the keyboard back', async () => {
    el('more').focus()
    const open = sheet()
    el('delete').focus()
    await wait()
    expect(key('Tab').defaultPrevented).toBe(true)
    expect(at()).toBe('cancel')
    key('Tab', { shiftKey: true })
    expect(at()).toBe('delete')
    // Between its controls the browser moves as always.
    el('cancel').focus()
    expect(key('Tab').defaultPrevented).toBe(false)
    open.remove()
    await wait()
    expect(at()).toBe('more')
  })

  it('takes the focus when it did not itself, even with nothing to press', async () => {
    el('more').focus()
    const open = sheet('<p>Working…</p>')
    await wait()
    expect(document.activeElement).toBe(open)
    expect(key('Tab').defaultPrevented).toBe(true)
  })

  it('opened from a menu’s line gives the keyboard back to that menu’s button', async () => {
    el('more').focus()
    key('Enter')
    const lines = menu()
    await wait()
    lines.remove()
    const open = sheet()
    el('delete').focus()
    await wait()
    expect(at()).toBe('delete')
    open.remove()
    await wait()
    expect(at()).toBe('more')
  })

  it('over another one: Tab stays in the front one, and closing it goes back to the one under it', async () => {
    el('more').focus()
    sheet('<button id="under">Under</button>')
    el('under').focus()
    await wait()
    const front = add('<div role="alertdialog" aria-modal="true" aria-label="Sure?"><button id="ok">OK</button></div>')
    await wait()
    expect(at()).toBe('ok')
    key('Tab')
    expect(at()).toBe('ok')
    front.remove()
    await wait()
    expect(at()).toBe('under')
  })

  it('that closes with a motion gives the keyboard back while its inert copy is still drawn', async () => {
    el('more').focus()
    const open = sheet()
    el('delete').focus()
    await wait()
    open.setAttribute('inert', '')
    await wait()
    expect(at()).toBe('more')
  })

  it('with a tabindex of its own takes the focus itself, not its first button', async () => {
    el('more').focus()
    const open = add('<div role="dialog" aria-modal="true" aria-label="lake.png" tabindex="-1"><button id="download">Download</button><button id="done">Done</button></div>')
    await wait()
    expect(document.activeElement).toBe(open)
    key('Tab', { shiftKey: true })
    expect(at()).toBe('done')
    open.remove()
    await wait()
    expect(at()).toBe('more')
  })

  describe('with a page’s frame, a video or a sound', () => {
    const DEEP = ['<video id="deep" controls tabindex="0"></video>', '<audio id="deep" controls tabindex="0" style="display: block"></audio>', '<iframe id="deep" title="A page" tabindex="0"></iframe>']
    const viewer = (deep: string) =>
      add(`<div role="dialog" aria-modal="true" aria-label="A file" tabindex="-1"><button id="download">Download</button><button id="done">Done</button>${deep}</div>`)

    it.each(DEEP)('counts it as a stop, and leaves Tab to it: %s', async deep => {
      el('more').focus()
      viewer(deep)
      await wait()
      el('download').focus()
      key('Tab', { shiftKey: true })
      expect(at()).toBe('deep')
      expect(key('Tab').defaultPrevented).toBe(false)
      expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(false)
      // Past its end, Electron goes on to the first button of the page.
      el('more').focus()
      await wait()
      expect(at()).toBe('download')
    })

    it.each(DEEP)('sends back what left it while the viewer’s first focus is still to come: %s', async deep => {
      el('more').focus()
      const late: (() => void)[] = []
      const timer = vi.spyOn(window, 'setTimeout').mockImplementationOnce(((run: () => void) => late.push(run)) as never)
      const open = viewer(deep)
      // The viewer is found, and its first focus set for later, before any timer runs.
      await Promise.resolve()
      timer.mockRestore()
      expect(late).toHaveLength(1)
      expect(at()).toBe('more')
      el('download').focus()
      key('Tab', { shiftKey: true })
      expect(at()).toBe('deep')
      el('more').focus()
      late[0]!()
      await wait()
      expect(at()).toBe('download')
      open.remove()
      await wait()
      expect(at()).toBe('more')
    })

    it('its first focus still to come doesn’t take the keyboard between a video and what’s behind it', async () => {
      el('more').focus()
      const late: (() => void)[] = []
      const timer = vi.spyOn(window, 'setTimeout').mockImplementationOnce(((run: () => void) => late.push(run)) as never)
      viewer(DEEP[0]!)
      await Promise.resolve()
      timer.mockRestore()
      el('deep').focus()
      // Past a video's last control Chromium has it nowhere for a moment.
      el('deep').blur()
      expect(at()).toBe('nowhere')
      late[0]!()
      el('more').focus()
      await wait()
      expect(at()).toBe('download')
    })

    it('sends back what left a frame, which only the window losing the keyboard told of', async () => {
      el('more').focus()
      const open = viewer('<iframe id="deep" title="A page"></iframe>')
      await wait()
      const active = vi.spyOn(document, 'activeElement', 'get').mockReturnValue(el('deep'))
      window.dispatchEvent(new Event('blur'))
      active.mockRestore()
      el('next').focus()
      await wait()
      expect(at()).toBe('download')
      // From the viewer's own buttons it isn't the frame that was left.
      el('done').focus()
      open.remove()
      await wait()
      expect(at()).toBe('more')
    })

    it('lets a press behind it, a sheet over it and what closed it have the keyboard', async () => {
      el('more').focus()
      const open = viewer('<video id="deep" controls tabindex="0"></video>')
      await wait()
      el('deep').focus()
      window.dispatchEvent(new Event('pointerdown'))
      el('next').focus()
      await wait()
      expect(at()).toBe('next')
      el('deep').focus()
      const over = add('<div role="alertdialog" aria-modal="true" aria-label="Sure?"><button id="ok">OK</button></div>')
      el('ok').focus()
      expect(at()).toBe('ok')
      await wait()
      over.remove()
      await wait()
      expect(at()).toBe('deep')
      // Escape in the video: the message box is given the keyboard, then the viewer goes.
      el('next').focus()
      open.remove()
      await wait()
      expect(at()).toBe('next')
    })
  })

  it('leaves Tab alone with none open, and in the plugins’ own menus', async () => {
    el('more').focus()
    expect(key('Tab').defaultPrevented).toBe(false)
    add('<div data-radix-popper-content-wrapper><div role="menu"><button role="menuitem" id="kit">Kit</button></div></div>')
    await wait()
    expect(at()).toBe('more')
    expect(key('ArrowDown').defaultPrevented).toBe(false)
  })
})

it('leaves nothing behind once it is uninstalled', async () => {
  uninstall()
  el('more').focus()
  const spy = vi.spyOn(HTMLElement.prototype, 'focus')
  menu()
  await wait()
  expect(spy).not.toHaveBeenCalled()
  spy.mockRestore()
})
