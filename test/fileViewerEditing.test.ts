// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  capabilities: ['workspace-files'] as string[],
  texts: new Map<string, string>(),
  saves: [] as { path: string; content: string; expected_mtime?: number }[],
  pendingRead: null as Promise<void> | null,
  listings: 0,
  saveCode: 0,
  /** The failing save writes the file all the same, as a host that answers too late does. */
  landsAnyway: false,
  hold: false,
  release: null as null | (() => void),
  asked: [] as string[],
  answer: true,
  hostMtime: 1,
  saveWithoutDate: false,
  listFails: false
}))

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string, body?: unknown) => {
      const url = new URL(path, 'http://x')
      if (url.pathname === '/api/plugins/conduit_push/capabilities')
        return { version: '0.9.0', loaded_version: '0.9.0', restart_needed: false, capabilities: state.capabilities, managed_by: null, degraded: [] }
      if (url.pathname === '/api/plugins/conduit_push/workspace/list') {
        state.listings++
        if (state.listFails) throw new Error('Could not list the folder.')
        const profile = url.searchParams.get('profile')
        const mtime = profile === 'two' ? 2 : state.hostMtime
        return { entries: ['notes.txt', 'data.csv'].map(name => ({ name, path: `/r/${name}`, mtime })) }
      }
      if (url.pathname === '/api/fs/read-text') {
        const file = url.searchParams.get('path')!
        const text = state.texts.get(file) ?? ''
        const pending = state.pendingRead
        state.pendingRead = null
        if (pending) await pending
        return { path: file, text }
      }
      if (method === 'POST' && url.pathname === '/api/plugins/conduit_push/workspace/save') {
        if (state.saveCode) {
          const code = state.saveCode
          state.saveCode = 0
          if (state.hold) await new Promise<void>(resolve => (state.release = resolve))
          if (state.landsAnyway) {
            state.texts.set('/r/notes.txt', (body as { content: string }).content)
            state.hostMtime += 1
          }
          throw Object.assign(new Error(code === 504 ? 'The host took too long to answer.' : 'This file changed on your Hermes host.'), { code })
        }
        const saved = body as { path: string; content: string; expected_mtime?: number }
        const profile = url.searchParams.get('profile')
        const mtime = profile === 'two' ? 2 : state.hostMtime
        if (saved.expected_mtime !== undefined && saved.expected_mtime !== mtime)
          throw Object.assign(new Error('This file changed on your Hermes host.'), { code: 409 })
        state.saves.push(saved)
        if (state.hold) await new Promise<void>(resolve => (state.release = resolve))
        if (profile !== 'two') state.hostMtime += 1
        return state.saveWithoutDate ? {} : { entry: { mtime: profile === 'two' ? 2 : state.hostMtime } }
      }
      return {}
    }
  },
  GatewayError: class extends Error {}
}))

vi.mock('../src/renderer/src/state/dialogs', () => {
  const ask = async (message: string) => {
    state.asked.push(message)
    return state.answer
  }
  return { ask, usePageDialogs: () => ({ ask }) }
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

beforeEach(() => {
  state.capabilities = ['workspace-files']
  state.texts = new Map([['/r/notes.txt', 'first line']])
  state.pendingRead = null
  state.listings = 0
  state.saves = []
  state.saveCode = 0
  state.landsAnyway = false
  state.hold = false
  state.release = null
  state.asked = []
  state.answer = true
  state.hostMtime = 1
  state.saveWithoutDate = false
  state.listFails = false
  document.body.innerHTML = ''
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'linux' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0))
  })

const mount = async (file: { path: string; profile?: string }) => {
  const path = '../src/renderer/src/components/FileViewer.tsx'
  const { FileViewer } = (await import(/* @vite-ignore */ path)) as { FileViewer: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const closed = vi.fn()
  const draw = (profile?: string) =>
    act(() =>
      root.render(
        createElement(FileViewer as never, {
          file: { path: file.path, profile, saving: false, onDownload: () => {} },
          name: file.path.split('/').pop()!,
          onClose: closed
        } as never)
      )
    )
  draw(file.profile)
  await settle()
  const button = (text: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent === text) as HTMLButtonElement | undefined
  return { host, root, button, closed, draw: async (profile?: string) => { draw(profile); await settle() } }
}

describe('a staged table opens from its bytes', () => {
  it('keeps record identity when sorting and filtering a nullable decimal column', async () => {
    const path = '../src/renderer/src/components/FileViewer.tsx'
    const { FileViewer } = (await import(/* @vite-ignore */ path)) as { FileViewer: unknown }
    const root = createRoot(document.createElement('div'))
    const text = ['Name,Value', 'blank,', 'keep A,-2', 'keep B,-10', 'keep C,0.2', 'keep D,0.11',
      ...Array.from({ length: 21 }, (_, i) => 'other,' + (i + 1))].join('\n')
    const staged = { name: 'amounts.csv', mime: 'text/csv', base64: btoa(text) }
    act(() => root.render(createElement(FileViewer as never, { file: { staged }, name: staged.name, onClose: vi.fn() } as never)))
    const numbers = () => [...document.querySelectorAll('tbody th')].map(cell => Number(cell.textContent))
    const click = (name: string) => act(() => [...document.querySelectorAll('button')].find(b => b.textContent === name)!.click())
    const sort = () => act(() => document.querySelectorAll<HTMLButtonElement>('thead button')[1].click())
    try {
      sort()
      expect(numbers().slice(0, 4)).toEqual([4, 3, 6, 5])
      click('Next Page')
      expect(numbers()).toEqual([2])
      const input = document.querySelector<HTMLInputElement>('input[type=search]')!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'keep')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(numbers()).toEqual([4, 3, 6, 5])
      click('Show Source')
      expect(document.querySelector('pre')?.textContent).toBe(text)
      click('Show Formatted')
      expect(numbers()).toEqual([4, 3, 6, 5])
      sort()
      expect(numbers()).toEqual([5, 6, 3, 4])
      sort()
      expect(numbers()).toEqual([3, 4, 5, 6])
      expect(state.saves).toHaveLength(0)
    } finally {
      act(() => root.unmount())
    }
  })

  it('pages, filters and shows the original source without sending or saving it', async () => {
    const path = '../src/renderer/src/components/FileViewer.tsx'
    const { FileViewer } = (await import(/* @vite-ignore */ path)) as { FileViewer: unknown }
    const root = createRoot(document.createElement('div'))
    const text = 'ID,Name\r\n' + Array.from({ length: 26 }, (_, i) => i + ',"Bay, ' + i + '"').join('\r\n')
    const show = (base64: string) => {
      const staged = { name: 'bays.CSV', mime: 'text/csv', base64 }
      act(() => root.render(createElement(FileViewer as never, { file: { staged }, name: staged.name, onClose: vi.fn() } as never)))
    }
    show(btoa(text))
    const numbers = () => [...document.querySelectorAll('tbody th')].map(cell => cell.textContent)
    const click = (name: string) => act(() => [...document.querySelectorAll('button')].find(b => b.textContent === name)!.click())
    expect(numbers()).toHaveLength(25)
    click('Next Page')
    expect(numbers()).toEqual(['27'])
    const input = document.querySelector<HTMLInputElement>('input[type=search]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'BAY, 14')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(numbers()).toEqual(['16'])
    click('Show Source')
    expect(document.querySelector('pre')?.textContent).toBe(text)
    click('Show Formatted')
    expect(numbers()).toEqual(['16'])
    show(btoa('one,two,three\nx,y,3\nx,y,2'))
    act(() => document.querySelectorAll<HTMLButtonElement>('thead button')[2].click())
    expect(numbers()).toEqual(['3', '2'])
    show(btoa('one,two\n3,4\n5,6'))
    expect(numbers()).toEqual(['2', '3'])
    expect(document.querySelector('th[aria-sort]')).toBeNull()
    show(btoa('one,two\n3,4'))
    expect(numbers()).toEqual(['2'])
    act(() => document.querySelector<HTMLInputElement>('input[type=checkbox]')!.click())
    expect(numbers()).toEqual(['1', '2'])
    show('/w==')
    expect(document.querySelector('table')).toBeNull()
    expect(document.body.textContent).toContain("This file isn't text")
    expect(state.saves).toHaveLength(0)
    act(() => root.unmount())
  })
})

describe('a text file the card opens, edited in the viewer (issue 1627)', () => {
  it('offers Edit beside Download, and saves the words through the plugin with the version it listed', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    expect(document.body.textContent).toContain('first line')
    expect(button('Download')).toBeTruthy()
    const edit = button('Edit')
    expect(edit).toBeTruthy()

    act(() => edit!.click())
    await settle()
    const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
    expect(editor.value).toBe('first line')
    expect(button('Save')).toBeTruthy()
    expect(button('Cancel')).toBeTruthy()

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(editor, 'first line, corrected')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    act(() => button('Save')!.click())
    await settle()

    expect(state.saves).toHaveLength(1)
    expect(state.saves[0]).toEqual({ root: '/r', path: '/r/notes.txt', content: 'first line, corrected', expected_mtime: 1 })
    expect(document.body.querySelector('.ws-editor')).toBeNull()
    expect(document.body.textContent).toContain('first line, corrected')
  })

  const delayRead = () => {
    let release!: () => void
    state.pendingRead = new Promise<void>(resolve => (release = resolve))
    return async () => { release(); await settle() }
  }

  const type = (text: string) => {
    const editor = document.body.querySelector('.ws-editor')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, text)
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('keeps a table’s filter and sort through an edit', async () => {
    state.texts.set('/r/data.csv', 'Name,Cost\nA,3\nB,2')
    const { root, button } = await mount({ path: '/r/data.csv' })
    const search = () => document.querySelector<HTMLInputElement>('.dt-tools input[type=search]')!
    const names = () => [...document.querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)
    act(() => document.querySelectorAll<HTMLButtonElement>('.dt-scroll thead button')[1].click())
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), 'b')
      search().dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('Edit')!.click())
    await settle()
    expect(document.querySelector('.dt-tools')).toBeNull()
    act(() => {
      const field = document.querySelector<HTMLTextAreaElement>('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Name,Cost\nA,3\nB,2\nBee,1')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves).toHaveLength(1)
    expect(search().value).toBe('b')
    expect(names()).toEqual(['Bee', 'B'])
    act(() => root.unmount())
  })

  it('opens one edit even when pressed again before the text arrives, and allows a fresh edit after Cancel', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    const finish = delayRead()
    act(() => button('Edit')!.click())
    await settle()
    act(() => button('Edit')!.click())
    await settle()
    expect(state.listings).toBe(1)
    await finish()
    act(() => button('Cancel')!.click())
    act(() => button('Edit')!.click())
    await settle()
    expect(state.listings).toBe(2)
    expect(button('Save')).toBeTruthy()
  })

  it('keeps the words typed when both presses came before the button could turn off, whichever read answers first', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    const finish = delayRead()
    act(() => {
      button('Edit')!.click()
      button('Edit')!.click()
    })
    await settle()
    // One read is held. A second press that got through has its own, answered by now, and opens the editor first.
    if (!document.body.querySelector('.ws-editor')) await finish()
    type('words typed here')
    await finish()
    expect(document.body.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('words typed here')
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves).toEqual([{ root: '/r', path: '/r/notes.txt', content: 'words typed here', expected_mtime: 1 }])
  })

  it('keeps a draft when the same default profile becomes explicit', async () => {
    const { button, draw } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    type('still here')
    await draw('default')
    expect(document.body.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('still here')
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves).toEqual([{ root: '/r', path: '/r/notes.txt', content: 'still here', expected_mtime: 1 }])
  })

  it('keeps the new profile’s draft and version when the old edit read lands late at the same path', async () => {
    const { button, draw } = await mount({ path: '/r/notes.txt', profile: 'one' })
    const finish = delayRead()
    act(() => button('Edit')!.click())
    await settle()
    state.texts.set('/r/notes.txt', 'second profile')
    await draw('two')
    act(() => button('Edit')!.click())
    await settle()
    type('second draft')
    await finish()
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves).toEqual([{ root: '/r', path: '/r/notes.txt', content: 'second draft', expected_mtime: 2 }])
  })

  it('never lets the initial preview replace a newer saved edit', async () => {
    const finish = delayRead()
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    type('saved correction')
    act(() => button('Save')!.click())
    await settle()
    expect(document.body.textContent).toContain('saved correction')
    await finish()
    expect(document.body.textContent).toContain('saved correction')
  })

  it('lets a failed edit read retry without losing the preview', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    let fail!: () => void
    state.pendingRead = new Promise<void>((_, reject) => (fail = () => reject(new Error('Read interrupted'))))
    act(() => button('Edit')!.click())
    await settle()
    fail()
    await settle()
    expect(document.body.textContent).toContain('Read interrupted')
    expect(document.body.textContent).toContain('first line')
    act(() => button('Edit')!.click())
    await settle()
    expect(button('Save')).toBeTruthy()
    expect(document.body.textContent).not.toContain('Read interrupted')
  })

  it('indents two spaces on a bare Tab and leaves Shift+Tab to the window, as the Markdown editor does (desktop#2098)', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
    editor.setSelectionRange(0, 0)
    let tabCanceled = false
    act(() => {
      tabCanceled = !editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(tabCanceled).toBe(true)
    expect((document.body.querySelector('.ws-editor') as HTMLTextAreaElement).value).toBe('  first line')

    const shifted = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
    let shiftCanceled = true
    act(() => {
      shiftCanceled = !shifted.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    await settle()
    expect(shiftCanceled).toBe(false)
    expect((document.body.querySelector('.ws-editor') as HTMLTextAreaElement).value).toBe('  first line')
  })

  it('asks before replacing a file that changed on the host meanwhile, then saves over it', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    state.saveCode = 409
    act(() => button('Edit')!.click())
    await settle()
    act(() => button('Save')!.click())
    await settle()
    expect(state.asked[0]).toContain('This file changed on your Hermes host.')
    expect(state.asked[0]).toContain('Replace it with your changes?')
    expect(state.saves).toHaveLength(1)
    expect(state.saves[0].expected_mtime).toBeUndefined()
  })

  it('keeps the words typed while the save was running, as the Folder keeps them', async () => {
    state.hold = true
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    const type = (text: string) => {
      const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
        setter.call(editor, text)
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    act(() => button('Save')!.click())
    await settle()
    type('first line, corrected while saving')
    await settle()
    act(() => state.release!())
    await settle()

    expect(state.saves.map(save => save.content)).toEqual(['first line'])
    const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement | null
    expect(editor).not.toBeNull()
    expect(editor!.value).toBe('first line, corrected while saving')
  })

  it('keeps an undo back to the original text while a different save is pending', async () => {
    const { button, closed } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    state.hold = true
    type('')
    act(() => button('Save')!.click())
    await settle()
    type('first line')
    state.answer = false
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?'])
    expect(closed).not.toHaveBeenCalled()
    expect(state.saves.map(s => s.content)).toEqual([''])
    state.hold = false
    act(() => state.release!())
    await settle()
    expect(document.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('first line')
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves.map(s => [s.content, s.expected_mtime])).toEqual([['', 1], ['first line', 2]])
  })

  /** Saves `edited`, undoes it to the original while the save runs, and lets the host answer `code`. */
  const saveThenUndo = async (code: number, landsAnyway: boolean) => {
    const viewer = await mount({ path: '/r/notes.txt' })
    act(() => viewer.button('Edit')!.click())
    await settle()
    type('edited')
    state.hold = true
    state.saveCode = code
    state.landsAnyway = landsAnyway
    act(() => viewer.button('Save')!.click())
    await settle()
    type('first line')
    state.hold = false
    return { ...viewer, answer: async () => { act(() => state.release!()); await settle() } }
  }

  it('keeps an undo unsaved when the save timed out but landed, and saves it over what landed (hermes-conduit#5372)', async () => {
    const { button, closed, answer } = await saveThenUndo(504, true)
    await answer()
    state.answer = false
    act(() => button('Cancel')!.click())
    await settle()
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?', 'Discard unsaved changes?'])
    expect(closed).not.toHaveBeenCalled()
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves.map(s => [s.content, s.expected_mtime])).toEqual([['first line', 2]])
  })

  it('asks nothing about an undo once the host shows the timed-out save never landed', async () => {
    const { button, closed, answer } = await saveThenUndo(504, false)
    await answer()
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual([])
    expect(closed).toHaveBeenCalledOnce()
  })

  it('still asks about an undo when the file can’t be read again after a timed-out save', async () => {
    const { button, closed, answer } = await saveThenUndo(504, true)
    state.listFails = true
    await answer()
    expect(document.body.textContent).toContain('The host took too long to answer.')
    state.answer = false
    act(() => button('Cancel')!.click())
    await settle()
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?', 'Discard unsaved changes?'])
    expect(closed).not.toHaveBeenCalled()
    expect(document.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('first line')
  })

  it('asks nothing about an undo after a save the host refused', async () => {
    const { button, answer } = await saveThenUndo(403, false)
    const listed = state.listings
    await answer()
    act(() => button('Cancel')!.click())
    await settle()
    expect(state.asked).toEqual([])
    expect(document.querySelector('.ws-editor')).toBeNull()
    expect(state.listings).toBe(listed)
  })

  it('counts a timed-out save that landed as saved when nothing was typed since', async () => {
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    type('edited')
    state.saveCode = 504
    state.landsAnyway = true
    act(() => button('Save')!.click())
    await settle()
    expect(document.querySelector('.ws-editor')).toBeNull()
    expect(document.body.textContent).toContain('edited')
    expect(document.body.textContent).not.toContain('The host took too long to answer.')
    act(() => button('Edit')!.click())
    await settle()
    act(() => button('Save')!.click())
    await settle()
    expect(state.saves.map(s => s.expected_mtime)).toEqual([2])
  })

  it('closes without a discard question when the pending save and draft both match the original', async () => {
    const { button, closed } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    state.hold = true
    act(() => button('Save')!.click())
    await settle()
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual([])
    expect(closed).toHaveBeenCalledOnce()
    act(() => state.release!())
    await settle()
  })

  it('asks before Done while a save is still running, since the words typed after it began are not in it', async () => {
    state.hold = true
    const { button, closed } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    act(() => button('Save')!.click())
    await settle()
    const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(editor, 'typed after the save began')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    state.answer = false
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?'])
    expect(closed).not.toHaveBeenCalled()
    act(() => state.release!())
    await settle()
  })

  it('asks before Done throws away the words typed here, and keeps the viewer open when told no', async () => {
    const { button, closed } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    const editor = document.body.querySelector('.ws-editor') as HTMLTextAreaElement
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      setter.call(editor, 'half a thought')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    state.answer = false
    act(() => button('Done')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?'])
    expect(closed).not.toHaveBeenCalled()
    expect(document.body.querySelector('.ws-editor')).not.toBeNull()

    state.answer = true
    act(() => button('Done')!.click())
    await settle()
    expect(closed).toHaveBeenCalledTimes(1)
  })

  it('asks before Cancel throws away the words typed here, and leaves at once with none (issue 2524)', async () => {
    const { button, closed } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    act(() => button('Cancel')!.click())
    await settle()
    expect(state.asked).toEqual([])
    expect(document.body.querySelector('.ws-editor')).toBeNull()

    act(() => button('Edit')!.click())
    await settle()
    type('half a thought')
    state.answer = false
    act(() => button('Cancel')!.click())
    await settle()
    expect(state.asked).toEqual(['Discard unsaved changes?'])
    expect(document.body.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('half a thought')

    state.answer = true
    act(() => button('Cancel')!.click())
    await settle()
    expect(document.body.querySelector('.ws-editor')).toBeNull()
    expect(document.body.textContent).toContain('first line')
    expect(state.saves).toEqual([])
    expect(closed).not.toHaveBeenCalled()
  })

  it('leaves the editor for a profile change, as the text is read again for that profile', async () => {
    const { button, draw } = await mount({ path: '/r/notes.txt', profile: 'one' })
    act(() => button('Edit')!.click())
    await settle()
    expect(document.body.querySelector('.ws-editor')).not.toBeNull()
    await draw('two')
    expect(document.body.querySelector('.ws-editor')).toBeNull()
    expect(button('Edit')).toBeTruthy()
  })

  it('offers no Edit when the plugin does not save files, and none for a configuration file', async () => {
    state.capabilities = []
    const bare = await mount({ path: '/r/notes.txt' })
    expect(bare.button('Download')).toBeTruthy()
    expect(bare.button('Edit')).toBeUndefined()

    state.capabilities = ['workspace-files']
    const config = await mount({ path: '/r/notes.json' })
    expect(config.button('Edit')).toBeUndefined()
  })

  it('lists the folder again when a save is answered without a date, so the next save does not ask (issue 2524)', async () => {
    state.hold = true
    state.saveWithoutDate = true
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    expect(state.listings).toBe(1)
    type('first words')
    act(() => button('Save')!.click())
    await settle()
    // Kept in the editor so the next save reuses the version the answerless save left behind.
    type('more words typed while saving')
    state.hold = false
    act(() => state.release!())
    await settle()
    expect(state.listings).toBe(2)
    expect(state.saves.map(save => save.expected_mtime)).toEqual([1])
    expect(state.asked).toEqual([])

    act(() => button('Save')!.click())
    await settle()
    expect(state.asked).toEqual([])
    expect(state.saves.map(save => save.expected_mtime)).toEqual([1, 2])
    expect(document.body.querySelector('.ws-editor')).toBeNull()
    expect(document.body.textContent).toContain('more words typed while saving')
  })

  it('keeps the old date when the folder cannot be listed after a date-less save, so the next save still asks (issue 2524)', async () => {
    state.hold = true
    state.saveWithoutDate = true
    const { button } = await mount({ path: '/r/notes.txt' })
    act(() => button('Edit')!.click())
    await settle()
    type('first words')
    act(() => button('Save')!.click())
    await settle()
    type('more words typed while saving')
    state.listFails = true
    state.hold = false
    act(() => state.release!())
    await settle()
    expect(state.saves.map(save => save.expected_mtime)).toEqual([1])

    act(() => button('Save')!.click())
    await settle()
    expect(state.asked[0]).toContain('This file changed on your Hermes host.')
    expect(state.asked[0]).toContain('Replace it with your changes?')
    expect(state.saves.map(save => save.expected_mtime)).toEqual([1, undefined])
    expect(document.body.querySelector('.ws-editor')).toBeNull()
    expect(document.body.textContent).toContain('more words typed while saving')
  })
})
