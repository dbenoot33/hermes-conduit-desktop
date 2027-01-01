// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** The keyboard into, inside and out of what covers the window: a file, a page, the pictures and the model list. */

const state = vi.hoisted(() => ({ hold: false, release: null as (() => void) | null, refuse: false }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string) => {
      const route = new URL(path, 'http://x').pathname
      if (route === '/api/plugins/conduit_push/capabilities')
        return { version: '0.9.0', loaded_version: '0.9.0', restart_needed: false, capabilities: ['workspace-files'], managed_by: null, degraded: [] }
      if (route === '/api/plugins/conduit_push/workspace/list') return { entries: [{ name: 'notes.txt', path: '/r/notes.txt', mtime: 1 }] }
      if (route === '/api/fs/read-text') return { path: '/r/notes.txt', text: 'first line' }
      if (method === 'POST' && route === '/api/plugins/conduit_push/workspace/save') {
        if (state.hold) await new Promise<void>(resolve => (state.release = resolve))
        if (state.refuse) throw Object.assign(new Error('The disk is full.'), { code: 507 })
        return { entry: { mtime: 2 } }
      }
      return {}
    }
  },
  GatewayError: class extends Error {}
}))

const components = '../src/renderer/src/components/'
const load = async (name: string) => (await import(/* @vite-ignore */ `${components}${name}.tsx`)) as Record<string, never>

let root: Root
let uninstall: () => void
const opener = () => document.getElementById('opener') as HTMLButtonElement
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
const button = (text: string) => [...document.querySelectorAll('button')].find(b => b.textContent === text || b.getAttribute('aria-label') === text) as HTMLButtonElement
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await new Promise(resolve => setTimeout(resolve, 1))
  })
const key = (name: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  act(() => void (document.activeElement ?? document.body).dispatchEvent(event))
  return event
}
const type = (words: string) =>
  act(() => {
    const editor = document.querySelector('.ws-editor')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, words)
    editor.dispatchEvent(new Event('input', { bubbles: true }))
  })
const pressed = async (text: string) => {
  button(text).focus()
  act(() => button(text).click())
  await settle()
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(state, { hold: false, release: null, refuse: false })
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'linux', viewStagedFile: async () => ({ url: 'conduit-file://x/clip' }) } as Record<string, unknown>,
    { get: (target, name: string) => (name in target ? target[name] : () => () => {}) }
  )
  document.body.innerHTML = '<div id="app"><button id="opener">Open</button><button id="behind">Behind</button></div><div id="at"></div>'
  const { installOverlayKeys } = (await import(/* @vite-ignore */ '../src/renderer/src/state/overlayKeys')) as { installOverlayKeys: () => () => void }
  uninstall = installOverlayKeys()
  root = createRoot(document.getElementById('at')!)
  opener().focus()
})
afterEach(() => {
  act(() => root.unmount())
  uninstall()
  document.body.innerHTML = ''
})

/** Draws what `make` gives over the page until it's closed. */
async function show(make: (close: () => void) => unknown) {
  const { DialogHost } = await load('Dialogs')
  const draw = (over: unknown) => act(() => root.render(createElement('div', null, createElement(DialogHost), over as never)))
  draw(make(() => draw(null)))
  await settle()
}
const file = async (name = 'notes.txt') => {
  const { FileViewer } = await load('FileViewer')
  await show(onClose => createElement(FileViewer, { file: { path: `/r/${name}`, saving: false, onDownload: () => {} }, name, onClose } as never))
}

/** Tab from the front dialog's last stop and Shift+Tab from its first go round, never behind it. */
function goesRound() {
  const stops = [...dialog()!.querySelectorAll<HTMLElement>('button, [tabindex="0"], input, textarea')].filter(el => !(el as HTMLButtonElement).disabled)
  const first = stops[0]!
  const last = stops[stops.length - 1]!
  last.focus()
  expect(key('Tab').defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(first)
  expect(key('Tab', { shiftKey: true }).defaultPrevented).toBe(true)
  expect(document.activeElement).toBe(last)
}

describe('a file over the window', () => {
  it('takes the keyboard itself, keeps it, has its text as a stop, and gives it back at Done', async () => {
    await file()
    expect(document.activeElement).toBe(dialog())
    expect(dialog()!.getAttribute('aria-modal')).toBe('true')
    expect(document.querySelector('pre')!.tabIndex).toBe(0)
    goesRound()
    await pressed('Done')
    expect(dialog()).toBe(null)
    expect(document.activeElement).toBe(opener())
  })

  it('gives it back at Escape', async () => {
    await file()
    key('Escape')
    await settle()
    expect(dialog()).toBe(null)
    expect(document.activeElement).toBe(opener())
  })

  it('goes to its editor, to the question over it and back, and to where it was opened from', async () => {
    await file()
    await pressed('Edit')
    const editor = document.querySelector<HTMLTextAreaElement>('.ws-editor')!
    expect(document.activeElement).toBe(editor)
    type('half a thought')
    key('Escape')
    await settle()
    const question = document.querySelector<HTMLElement>('.conduit-dialog')!
    expect(question.contains(document.activeElement)).toBe(true)
    for (let i = 0; i < 4; i++) {
      key('Tab')
      expect(question.contains(document.activeElement)).toBe(true)
    }
    // Escape answers the question alone.
    key('Escape')
    await settle()
    expect(document.querySelector('.conduit-dialog')).toBe(null)
    expect(document.activeElement).toBe(editor)
    expect(editor.value).toBe('half a thought')
    await pressed('Done')
    act(() => (document.activeElement as HTMLElement).click())
    await settle()
    await settle()
    expect(dialog()).toBe(null)
    expect(document.activeElement).toBe(opener())
  })

  it('keeps it on Save while that runs and when it’s refused, which is said, and in the viewer once saved', async () => {
    await file()
    await pressed('Edit')
    type('other words')
    Object.assign(state, { hold: true, refuse: true })
    await pressed('Save')
    const save = button('Saving…')
    expect(document.activeElement).toBe(save)
    expect(save.getAttribute('aria-disabled')).toBe('true')
    state.release!()
    await settle()
    expect(document.activeElement).toBe(button('Save'))
    expect(document.querySelector('.file-viewer-note[role="alert"]')?.textContent).toBe('The disk is full.')
    Object.assign(state, { hold: false, refuse: false })
    await pressed('Save')
    await settle()
    expect(document.querySelector('.ws-editor')).toBe(null)
    expect(dialog()!.contains(document.activeElement)).toBe(true)
  })

  it.each([
    ['video', 'clip.mp4', 'video/mp4'],
    ['audio', 'clip.mp3', 'audio/mpeg']
  ])('names its %s, and reaches it by Tab', async (tag, name, mime) => {
    const { FileViewer } = await load('FileViewer')
    await show(onClose => createElement(FileViewer, { file: { staged: { name, mime, base64: 'AAAA' } }, name, onClose } as never))
    const media = document.querySelector<HTMLElement>(tag)!
    expect(media.getAttribute('aria-label')).toBe(name)
    // What Chromium gives one with controls, and happy-dom doesn't.
    media.tabIndex = 0
    media.style.display = 'block'
    button('Done').focus()
    expect(key('Tab').defaultPrevented).toBe(false)
    media.focus()
    key('Escape')
    await settle()
    expect(document.activeElement).toBe(opener())
  })
})

it('a page over the window takes the keyboard, keeps it, and gives it back', async () => {
  const { PageFull } = await load('PagePreview')
  await show(onClose => createElement(PageFull, { url: undefined, name: 'Trip', onClose } as never))
  expect(document.activeElement).toBe(dialog())
  goesRound()
  await pressed('Done')
  expect(document.activeElement).toBe(opener())
})

it('the pictures: the viewer, its grid and back, with the last arrow’s press kept', async () => {
  const { PictureViewerHost, PictureMosaic, ...rest } = await load('Picture')
  const pictureFrom = rest.pictureFrom as unknown as (src: string, name: string) => unknown
  const pictures = ['lake', 'hill'].map(name => pictureFrom(`data:image/png;base64,${name}`, name))
  await show(() => createElement(PictureViewerHost, null, createElement(PictureMosaic, { pictures } as never)))
  const small = document.querySelector<HTMLButtonElement>('#at button')!
  small.focus()
  act(() => small.click())
  await settle()
  expect(document.activeElement).toBe(dialog())
  goesRound()
  await pressed('Next picture')
  expect(dialog()!.getAttribute('aria-label')).toBe('hill')
  expect(document.activeElement).toBe(button('Next picture'))
  // At the end a press does nothing, closing included.
  act(() => button('Next picture').click())
  expect(dialog()!.getAttribute('aria-label')).toBe('hill')
  await pressed('All 2')
  const grid = document.querySelector('.picture-grid')!
  expect(grid.contains(document.activeElement)).toBe(true)
  key('Tab')
  expect(grid.contains(document.activeElement)).toBe(true)
  // One sheet at a time for a screen reader too.
  expect([...document.querySelectorAll('[aria-modal="true"]')].filter(el => !el.closest('[inert]'))).toEqual([grid])
  const closeGrid = grid.querySelector<HTMLButtonElement>('.picture-grid-close')!
  closeGrid.focus()
  act(() => closeGrid.click())
  await settle()
  expect(document.activeElement).toBe(button('All 2'))
  expect(document.querySelector('[inert]')).toBe(null)
  // The viewer is the front sheet again: Tab stays in it.
  goesRound()
  await pressed('Close')
  expect(dialog()).toBe(null)
  expect(document.activeElement).toBe(small)
})

it('the pictures: Copy and Download keep the keyboard on one that isn’t read yet, and do nothing there', async () => {
  const { PictureViewerHost, PictureMosaic, ...rest } = await load('Picture')
  const pictureFrom = rest.pictureFrom as unknown as (src: string, name: string) => unknown
  const slow = { key: 'slow', name: 'slow', kept: () => undefined, read: () => new Promise<string | null>(() => {}) }
  const pictures = [pictureFrom('data:image/png;base64,lake', 'lake'), slow]
  await show(() => createElement(PictureViewerHost, null, createElement(PictureMosaic, { pictures } as never)))
  act(() => document.querySelector<HTMLButtonElement>('#at button')!.click())
  await settle()
  for (const name of ['Download', 'Copy']) {
    button(name).focus()
    key('ArrowRight')
    await settle()
    expect(dialog()!.getAttribute('aria-label')).toBe('slow')
    expect(document.activeElement).toBe(button(name))
    expect(button(name).getAttribute('aria-disabled')).toBe('true')
    await pressed(name)
    expect(dialog()!.getAttribute('aria-label')).toBe('slow')
    key('ArrowLeft')
    await settle()
    expect(button(name).getAttribute('aria-disabled')).toBe(null)
  }
})

it('a long paste keeps the keyboard, from its words', async () => {
  const { PastedTextEditor } = await load('PastedTextEditor')
  await show(() => createElement(PastedTextEditor, { text: 'words', onDone: () => {}, onInsert: () => {} } as never))
  expect(document.activeElement?.tagName).toBe('TEXTAREA')
  goesRound()
})

it('the model list keeps the keyboard, from its search field', async () => {
  const { ModelChooser } = await load('ModelChooser')
  await show(() => createElement(ModelChooser, { value: '', providers: [], defaultLabel: null, label: 'Model', onChange: () => {} } as never))
  const row = button('Model')
  row.focus()
  act(() => row.click())
  await settle()
  expect(document.activeElement?.tagName).toBe('INPUT')
  goesRound()
  await pressed('Close')
  expect(document.activeElement).toBe(row)
})
