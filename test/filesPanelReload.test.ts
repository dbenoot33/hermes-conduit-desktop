// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The host's file: its text and date move on as a scheduled job rewrites it.
let version = 1
// The text a save wrote, or null while the file reads `version <n>`.
let written: string | null = null
// While set, a save that fails writes the file all the same, as a host that answers too late does.
let landsAnyway = false
// While set, the file's text can't be read.
let readFails = false
let dateless = false
let saveCode = 0
const saves: unknown[] = []
const reads: string[] = []
// While set, a text read waits until `release` is called.
let held: (() => void) | null = null
let holdReads = false
// While set, a save answer waits until its release is called.
let heldSave: (() => void) | null = null
let holdSaves = false
// Dialogs: answer at once, or wait for the test to answer.
const asked: string[] = []
let askAnswer = true
let heldAsk: ((ok: boolean) => void) | null = null
let holdAsk = false
// What the rename question is answered with.
let renameTo: string | null = null
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (_method: string, path: string, body?: unknown) => {
      const url = new URL(path, 'http://x')
      if (url.pathname.endsWith('/list'))
        return {
          entries: [
            { name: 'notes.md', path: '/r/notes.md', mtime: version },
            { name: 'notes.txt', path: '/r/notes.txt', mtime: 1 },
            { name: 'data.tsv', path: '/r/data.tsv', mtime: 1 },
            { name: 'more.tsv', path: '/r/more.tsv', mtime: 1 }
          ]
        }
      if (url.pathname.endsWith('/read-text')) {
        const file = url.searchParams.get('path')!
        reads.push(file)
        if (readFails) throw new Error('Could not read the file.')
        const text = written ?? (file.endsWith('.tsv') ? 'Name\tCost\nA\t3\nB\t2' : `version ${version}`)
        if (holdReads) await new Promise<void>(resolve => (held = resolve))
        return { path: file, text }
      }
      if (url.pathname.endsWith('/save')) {
        saves.push(body)
        if (holdSaves) await new Promise<void>(resolve => (heldSave = resolve))
        if (saveCode) {
          const code = saveCode
          saveCode = 0
          if (landsAnyway) {
            written = (body as { content: string }).content
            version += 1
          }
          throw Object.assign(new Error('This file changed on your Hermes host.'), { code })
        }
        return dateless ? {} : { entry: { mtime: 100 } }
      }
      return {}
    }
  },
  GatewayError: class extends Error {}
}))
vi.mock('../src/renderer/src/state/dialogs', () => {
  const ask = async (message: string) => {
    asked.push(message)
    if (holdAsk) return new Promise<boolean>(resolve => (heldAsk = resolve))
    return askAnswer
  }
  return { usePageDialogs: () => ({ ask, askText: async () => renameTo }) }
})

beforeEach(() => {
  holdReads = false
  held = null
  holdSaves = false
  heldSave = null
  saveCode = 0
  version = 1
  written = null
  landsAnyway = false
  readFails = false
  dateless = false
  saves.length = 0
  reads.length = 0
  asked.length = 0
  askAnswer = true
  holdAsk = false
  heldAsk = null
  renameTo = null
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'linux' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
})

const settle = () => act(async () => {
  for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0))
})

// PocketManey, Reddit 2026-11-30: a file open in the Folder kept its old text
// after a scheduled job rewrote it, and Refresh didn't read it again.
describe('a file open in the Folder shows what the host has now', () => {
  it('Refresh and the window coming back read the file on screen again, and a draft with changes is kept and told', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.md')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    const shown = () => host.querySelector('.ws-code, .ws-markdown')?.textContent ?? ''
    expect(shown()).toContain('version 1')

    // Refresh reads it again in place.
    version = 2
    act(() => (host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    expect(shown()).toContain('version 2')

    // Back to the window: read again, once for focus that comes and goes at once.
    version = 3
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await settle()
    expect(shown()).toContain('version 3')
    const readsAfterFocus = reads.length
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await settle()
    expect(reads.length).toBe(readsAfterFocus)

    // Being edited with no changes yet: the editor takes the new text.
    const edit = [...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === 'Edit') as HTMLButtonElement
    act(() => edit.click())
    await settle()
    const editor = host.querySelector('.ws-editor') as HTMLTextAreaElement
    version = 4
    act(() => (host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    expect((host.querySelector('.ws-editor') as HTMLTextAreaElement).value).toBe('version 4')
    expect(host.querySelector('.ws-viewer [role="status"]')).toBeNull()

    // Being edited with changes: the draft stays, the editor says the file moved on.
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(editor, 'my words')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    version = 5
    const readsBeforeEdit = reads.length
    act(() => (host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    expect((host.querySelector('.ws-editor') as HTMLTextAreaElement).value).toBe('my words')
    expect(host.querySelector('.ws-viewer [role="status"]')?.textContent).toContain('changed on your Hermes host')
    expect(reads.length).toBe(readsBeforeEdit)

    // The changes undone: the next refresh takes the file's text and date, and the notice goes.
    act(() => {
      setValue.call(host.querySelector('.ws-editor'), 'version 4')
      host.querySelector('.ws-editor')!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    version = 6
    act(() => (host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    expect((host.querySelector('.ws-editor') as HTMLTextAreaElement).value).toBe('version 6')
    expect(host.querySelector('.ws-viewer [role="status"]')).toBeNull()
    act(() => root.unmount())
  })

  it.each([false, true])('an outstanding read cannot replace saved text or lose its guard (dateless: %s)', async missing => {
    dateless = missing
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.md')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    const edit = [...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === 'Edit') as HTMLButtonElement
    act(() => edit.click())
    await settle()

    // A refresh's read goes out with the draft still unchanged, and waits.
    version = 2
    holdReads = true
    act(() => (host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement).click())
    await settle()
    expect(held).not.toBeNull()

    // Typed and saved meanwhile.
    const editor = host.querySelector('.ws-editor') as HTMLTextAreaElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    act(() => {
      setValue.call(editor, 'mine')
      editor.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    act(() => ([...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === 'Save') as HTMLButtonElement).click())
    await settle()
    expect(host.querySelector('.ws-code, .ws-markdown')?.textContent).toContain('mine')

    // The old read lands: the saved text stays.
    holdReads = false
    act(() => held!())
    await settle()
    expect(host.querySelector('.ws-code, .ws-markdown')?.textContent).toContain('mine')
    expect(host.querySelector('.ws-viewer [role="status"]')).toBeNull()
    const click = (label: string) => act(() => ([...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === label) as HTMLButtonElement).click())
    click('Edit')
    act(() => {
      const field = host.querySelector('.ws-editor')!
      setValue.call(field, 'second edit')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    click('Save')
    await settle()
    expect(saves[1]).toMatchObject({ content: 'second edit', expected_mtime: missing ? 1 : 100 })
    act(() => root.unmount())
  })

  it('a panel the workbench keeps hidden doesn’t refresh as the window comes back, and catches up when shown', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const props = { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {}, embedded: true }
    act(() => root.render(createElement(FilesPanel as never, { ...props, shown: false } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.md')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    expect(reads.length).toBe(1)
    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    await settle()
    expect(reads.length).toBe(1)

    // Shown again: the file is read again, with what changed while hidden.
    version = 2
    act(() => root.render(createElement(FilesPanel as never, { ...props, shown: true } as never)))
    await settle()
    expect(reads.length).toBe(2)
    expect(host.querySelector('.ws-code, .ws-markdown')?.textContent).toContain('version 2')
    act(() => root.unmount())
  })

  it('a Markdown file edits with the formatting bar and a live preview, as an artifact does (desktop#2066)', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.md')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    act(() => ([...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === 'Edit') as HTMLButtonElement).click())
    await settle()
    const editor = host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!
    expect(editor.value).toBe('version 1')
    editor.setSelectionRange(0, 7)
    const bold = [...host.querySelectorAll<HTMLButtonElement>('.document-editor-format button')].find(b => b.textContent === 'Bold')!
    act(() => bold.click())
    await settle()
    expect(host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!.value).toBe('**version** 1')
    expect(host.querySelector('.document-editor-preview strong')?.textContent).toBe('version')

    // A line already in a list stays as it is, and so does the selection.
    const field = host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!
    const list = [...host.querySelectorAll<HTMLButtonElement>('.document-editor-format button')].find(b => b.textContent === 'Bulleted list')!
    act(() => list.click())
    await settle()
    field.setSelectionRange(field.value.length, field.value.length)
    act(() => list.click())
    expect(field.value).toBe('- **version** 1')
    expect([field.selectionStart, field.selectionEnd]).toEqual([field.value.length, field.value.length])

    // Tab indents by two spaces rather than leaving the editor.
    field.setSelectionRange(0, 0)
    act(() => {
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }))
    })
    await settle()
    expect(host.querySelector<HTMLTextAreaElement>('.document-editor textarea')!.value).toBe('  - **version** 1')
    expect(host.querySelector('.document-editor textarea')!.getAttribute('spellcheck')).toBe('false')
    act(() => root.unmount())
  })

  it('a Markdown file shows formatted, with Show Source beside Download (issue 1043)', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.md')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    expect(host.querySelector('.ws-markdown')?.textContent).toContain('version 1')
    expect(host.querySelector('.ws-code')).toBeNull()
    const toggle = () => [...host.querySelectorAll('.ws-viewer-head button')].find(b => /Show (Source|Formatted)/.test(b.textContent ?? '')) as HTMLButtonElement
    expect(toggle().textContent).toBe('Show Source')
    act(() => toggle().click())
    await settle()
    expect(host.querySelector('.ws-code')?.textContent).toContain('version 1')
    expect(toggle().textContent).toBe('Show Formatted')
    act(() => root.unmount())
  })

  it('asks before Cancel throws away the words typed in a file, and leaves at once with none (desktop#2524)', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    act(() => ([...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.txt')) as HTMLButtonElement).click())
    await settle()
    const press = async (label: string) => {
      act(() => ([...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === label) as HTMLButtonElement).click())
      await settle()
    }
    const editor = () => host.querySelector<HTMLTextAreaElement>('.ws-editor')
    await press('Edit')
    await press('Cancel')
    expect(asked).toEqual([])
    expect(editor()).toBeNull()

    await press('Edit')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor(), 'half a thought')
      editor()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    askAnswer = false
    await press('Cancel')
    expect(asked).toEqual(['Discard unsaved changes?'])
    expect(editor()?.value).toBe('half a thought')

    askAnswer = true
    await press('Cancel')
    expect(editor()).toBeNull()
    expect(host.querySelector('.ws-code')?.textContent).toContain('version 1')
    expect(saves).toEqual([])
    act(() => root.unmount())
  })

  it('the Folder plain-text editor indents two spaces on a bare Tab and leaves Shift+Tab to the window (desktop#2098)', async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes('notes.txt')) as HTMLButtonElement
    act(() => row.click())
    await settle()
    act(() => ([...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === 'Edit') as HTMLButtonElement).click())
    await settle()
    const editor = host.querySelector<HTMLTextAreaElement>('.ws-editor')!
    expect(editor.value).toBe('version 1')
    editor.setSelectionRange(0, 0)
    let tabCanceled = false
    act(() => {
      tabCanceled = !editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(tabCanceled).toBe(true)
    const indented = host.querySelector<HTMLTextAreaElement>('.ws-editor')!
    expect(indented.value).toBe('  version 1')
    expect([indented.selectionStart, indented.selectionEnd]).toEqual([2, 2])
    let shiftCanceled = true
    act(() => {
      shiftCanceled = !indented.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }))
    })
    await settle()
    expect(shiftCanceled).toBe(false)
    expect(host.querySelector<HTMLTextAreaElement>('.ws-editor')!.value).toBe('  version 1')
    act(() => root.unmount())
  })
})

// desktop#2246: a save's answer or 409 confirmation can arrive after its tab,
// draft or words changed.
describe('a Folder save that lands after its tab or draft changed', () => {
  const mountFolder = async () => {
    const path = '../src/renderer/src/components/FilesPanel.tsx'
    const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() => root.render(createElement(FilesPanel as never, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} } as never)))
    await settle()
    const row = (name: string) =>
      [...host.querySelectorAll('.ws-tree .ws-row')].find(b => b.textContent?.includes(name)) as HTMLButtonElement
    const button = (label: string) =>
      [...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === label) as HTMLButtonElement
    const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('.ws-tab [role="tab"]')]
    const click = async (control: Element | null | undefined) => {
      if (!control) throw new Error('control missing')
      act(() => (control as HTMLElement).click())
      await settle()
    }
    const type = async (text: string) => {
      const editor = host.querySelector<HTMLTextAreaElement>('.ws-editor')!
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      act(() => {
        setValue.call(editor, text)
        editor.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await settle()
    }
    return { host, root, row, button, tabs, click, type }
  }
  const shown = (host: HTMLElement) => host.querySelector('.ws-code, .ws-markdown')?.textContent ?? ''
  const asksReplace = () => asked.some(message => message.includes('Replace it with your changes?'))

  it('a fresh read after a dateless save pairs the new date with the text, and the next save sends that date', async () => {
    dateless = true
    const { host, root, row, button, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('saved text')
    await click(button('Save'))
    expect(saves).toHaveLength(1)

    version = 5
    await click(host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement)
    expect(shown(host)).toContain('version 5')

    await click(button('Edit'))
    await type('after repair')
    await click(button('Save'))
    expect(saves[1]).toMatchObject({ content: 'after repair', expected_mtime: 5 })
    act(() => root.unmount())
  })

  it('sorts in the Folder without changing the numbered source or the edit draft', async () => {
    const { host, root, row, button, click } = await mountFolder()
    await click(row('data.tsv'))
    await click(host.querySelectorAll('thead button')[1])
    expect(host.querySelector('tbody th')?.textContent).toBe('3')
    await click(host.querySelector('.dt-tools button'))
    expect(host.querySelectorAll('.ws-line')[1].textContent).toContain('A\t3')
    await click(button('Edit'))
    expect(host.querySelector('textarea')?.value).toBe('Name\tCost\nA\t3\nB\t2')
    expect(saves).toHaveLength(0)
    act(() => root.unmount())
  })

  it('keeps the filter and the sort when Hermes adds rows to the table on screen, and starts over on other columns', async () => {
    const { host, root, row, click } = await mountFolder()
    await click(row('data.tsv'))
    await click(host.querySelectorAll('thead button')[1])
    const input = host.querySelector<HTMLInputElement>('.dt-tools input[type=search]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'b')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const names = () => [...host.querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)
    expect(names()).toEqual(['B'])
    written = 'Name\tCost\nA\t3\nB\t2\nBee\t1'
    await click(host.querySelector('button[aria-label="Refresh"]'))
    expect(names()).toEqual(['Bee', 'B'])
    expect(host.querySelector<HTMLInputElement>('.dt-tools input[type=search]')?.value).toBe('b')
    written = 'Name\tCost\tNote\nA\t3\t\nB\t2\t'
    await click(host.querySelector('button[aria-label="Refresh"]'))
    expect(names()).toEqual(['A', 'B'])
    expect(host.querySelector('th[aria-sort]')).toBeNull()
    act(() => root.unmount())
  })

  it('keeps the filter and the sort through an edit, and the header switch through a file of one row, until the file is closed', async () => {
    const { host, root, row, click } = await mountFolder()
    const head = (label: string) => [...host.querySelectorAll('.ws-viewer-head button')].find(b => b.textContent === label)!
    const refresh = async (text: string) => {
      written = text
      await click(host.querySelector('button[aria-label="Refresh"]'))
    }
    const search = () => host.querySelector<HTMLInputElement>('.dt-tools input[type=search]')!
    const names = () => [...host.querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)
    await click(row('data.tsv'))
    await click(host.querySelectorAll('thead button')[1])
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), 'b')
      search().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(head('Edit'))
    expect(host.querySelector('.dt-tools')).toBeNull()
    act(() => {
      const field = host.querySelector<HTMLTextAreaElement>('.ws-editor')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Name\tCost\nA\t3\nB\t2\nBee\t1')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(head('Save'))
    expect(saves).toHaveLength(1)
    expect(search().value).toBe('b')
    expect(names()).toEqual(['Bee', 'B'])

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), '')
      search().dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(host.querySelector('.dt-tools input[type=checkbox]'))
    await refresh('Name\tCost')
    await refresh('Name\tCost\nA\t3')
    expect(host.querySelector<HTMLInputElement>('.dt-tools input[type=checkbox]')?.checked).toBe(false)
    expect(names()).toContain('Name')

    // Back to the tree keeps the tab, and so its table; closing the tab doesn't.
    const back = () => click(host.querySelector('.ws-viewer-head [aria-label="Back"]'))
    await back()
    await click(row('data.tsv'))
    expect(host.querySelector<HTMLInputElement>('.dt-tools input[type=checkbox]')?.checked).toBe(false)
    await back()
    await click(host.querySelector('.ws-tab-close'))
    await click(row('data.tsv'))
    expect(host.querySelector<HTMLInputElement>('.dt-tools input[type=checkbox]')?.checked).toBe(true)
    expect(host.querySelector('th[aria-sort]')).toBeNull()
    act(() => root.unmount())
  })

  it('keeps each open table’s filter and header with its own tab, through a rename, and forgets them when that tab closes', async () => {
    const { host, root, row, tabs, click } = await mountFolder()
    const search = () => host.querySelector<HTMLInputElement>('.dt-tools input[type=search]')!
    const header = () => host.querySelector<HTMLInputElement>('.dt-tools input[type=checkbox]')!
    const filter = (text: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), text)
        search().dispatchEvent(new Event('input', { bubbles: true }))
      })
    const tab = (name: string) => tabs().find(b => b.textContent?.includes(name))
    const tree = () => click(host.querySelector('.ws-viewer-head [aria-label="Back"]'))
    await click(row('data.tsv'))
    filter('b')
    await click(header())
    // Another table in a tab of its own starts fresh, and each keeps what it showed.
    await tree()
    await click(row('more.tsv'))
    expect([search().value, header().checked]).toEqual(['', true])
    filter('a')
    await click(tab('data.tsv'))
    expect([search().value, header().checked]).toEqual(['b', false])
    await click(tab('more.tsv'))
    expect([search().value, header().checked]).toEqual(['a', true])

    // A renamed file's tab stays open, and so does what its table shows.
    await tree()
    renameTo = 'less.tsv'
    act(() => row('more.tsv').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
    await settle()
    await click([...document.querySelectorAll('button')].find(b => b.textContent === 'Rename'))
    await click(tab('less.tsv'))
    expect(search().value).toBe('a')

    // Its own tab closed while the other stays open: opened again, it starts over.
    await click(tab('data.tsv')!.closest('.ws-tab')!.querySelector('.ws-tab-close'))
    expect(tab('data.tsv')).toBeUndefined()
    expect(search().value).toBe('a')
    await tree()
    await click(row('data.tsv'))
    expect([search().value, header().checked]).toEqual(['', true])
    act(() => root.unmount())
  })

  it('a save held while its tab is closed and reopened leaves the replacement tab’s text and date alone', async () => {
    const { host, root, row, button, tabs, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(host.querySelector('[data-back]'))
    await click(row('notes.txt'))
    await click(tabs().find(tab => tab.textContent?.includes('notes.md')))
    await click(button('Edit'))
    await type('old tab text')

    holdSaves = true
    await click(button('Save'))
    expect(heldSave).not.toBeNull()
    expect(saves).toHaveLength(1)

    // Close the tab that is saving (the discard is confirmed), then reopen it
    // on a fresh read and edit it.
    await click(host.querySelector('.ws-tab.on .ws-tab-close'))
    await click(host.querySelector('[data-back]'))
    version = 2
    await click(host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement)
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('replacement draft')

    holdSaves = false
    act(() => heldSave!())
    await settle()
    expect(host.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('replacement draft')
    await click(button('Save'))
    expect(saves[1]).toMatchObject({ content: 'replacement draft', expected_mtime: 2 })
    act(() => root.unmount())
  })

  it('closing a tab asks only when words would go, as Cancel does', async () => {
    const { host, root, row, button, tabs, click, type } = await mountFolder()
    const closeShown = () => click(host.querySelector('.ws-tab.on .ws-tab-close'))
    await click(row('notes.md'))
    await click(host.querySelector('[data-back]'))
    await click(row('notes.txt'))
    expect(tabs()).toHaveLength(2)
    askAnswer = false
    await click(button('Edit'))
    await type('half a thought')
    await closeShown()
    expect(asked).toEqual(['Discard unsaved changes?'])
    await type('version 1')
    await closeShown()
    expect(asked).toHaveLength(1)
    expect(tabs()).toHaveLength(0)
    act(() => root.unmount())
  })

  it('closing a tab still asks while a save runs', async () => {
    const { host, root, row, button, tabs, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(host.querySelector('[data-back]'))
    await click(row('notes.txt'))
    await click(button('Edit'))
    await type('edited')
    holdSaves = true
    await click(button('Save'))
    await type('version 1')
    askAnswer = false
    await click(host.querySelector('.ws-tab.on .ws-tab-close'))
    expect(asked).toEqual(['Discard unsaved changes?'])
    expect(tabs()).toHaveLength(2)
    holdSaves = false
    act(() => heldSave!())
    await settle()
    act(() => root.unmount())
  })

  /** Saves `edited`, undoes it while the save runs, and has the host answer 504 after writing it. */
  const undoTimedOutSave = async () => {
    const folder = await mountFolder()
    await folder.click(folder.row('notes.txt'))
    await folder.click(folder.button('Edit'))
    await folder.type('edited')
    holdSaves = true
    saveCode = 504
    landsAnyway = true
    await folder.click(folder.button('Save'))
    await folder.type('version 1')
    holdSaves = false
    return { ...folder, answer: async () => { act(() => heldSave!()); await settle() } }
  }
  const editor = (host: HTMLElement) => host.querySelector<HTMLTextAreaElement>('.ws-editor')?.value

  it('keeps an undo unsaved when the save timed out but landed (hermes-conduit#5372)', async () => {
    const { host, root, button, click, answer } = await undoTimedOutSave()
    await answer()
    askAnswer = false
    await click(button('Cancel'))
    expect(asked).toEqual(['Discard unsaved changes?'])
    await click(host.querySelector('.ws-head [aria-label="Refresh"]'))
    expect(editor(host)).toBe('version 1')
    await click(button('Save'))
    expect(saves.at(-1)).toMatchObject({ content: 'version 1' })
    act(() => root.unmount())
  })

  it('keeps an undo unsaved when saving it timed out too', async () => {
    const { host, root, button, click, answer } = await undoTimedOutSave()
    readFails = true
    await answer()
    // Putting the original back over words the host may have: nobody can say whether that landed either.
    landsAnyway = false
    saveCode = 504
    await click(button('Save'))
    readFails = false
    askAnswer = false
    await click(button('Cancel'))
    expect(asked).toEqual(['Discard unsaved changes?'])
    expect(editor(host)).toBe('version 1')
    act(() => root.unmount())
  })

  it('keeps an undo through a refresh when the file couldn’t be read after the timed-out save', async () => {
    const { host, root, button, click, answer } = await undoTimedOutSave()
    readFails = true
    await answer()
    readFails = false
    await click(host.querySelector('.ws-head [aria-label="Refresh"]'))
    expect(editor(host)).toBe('version 1')
    askAnswer = false
    await click(button('Cancel'))
    expect(asked).toEqual(['Discard unsaved changes?'])
    // Discarded: the next refresh takes the host's text again.
    askAnswer = true
    await click(button('Cancel'))
    await click(host.querySelector('.ws-head [aria-label="Refresh"]'))
    expect(shown(host)).toContain('edited')
    act(() => root.unmount())
  })

  it('an immediate 409 asks to replace and saves the draft without the old guard', async () => {
    const { host, root, row, button, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('first draft')

    saveCode = 409
    await click(button('Save'))
    expect(asksReplace()).toBe(true)
    expect(saves).toHaveLength(2)
    expect(saves[0]).toMatchObject({ content: 'first draft', expected_mtime: 1 })
    expect(saves[1]).toMatchObject({ content: 'first draft' })
    expect((saves[1] as { expected_mtime?: number }).expected_mtime).toBeUndefined()
    expect(shown(host)).toContain('first draft')
    act(() => root.unmount())
  })

  it('a 409 confirmation saves the draft as it stands when confirmed, not the one saved before', async () => {
    const { host, root, row, button, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('first draft')

    holdSaves = true
    saveCode = 409
    await click(button('Save'))
    expect(heldSave).not.toBeNull()
    // Typed while the save waited, and again while its Replace question waits.
    await type('second draft')
    holdSaves = false
    holdAsk = true
    act(() => heldSave!())
    await settle()
    expect(asksReplace()).toBe(true)
    expect(heldAsk).not.toBeNull()

    await type('third draft')
    act(() => heldAsk!(true))
    await settle()
    expect(saves).toHaveLength(2)
    expect(saves[1]).toMatchObject({ content: 'third draft' })
    expect((saves[1] as { expected_mtime?: number }).expected_mtime).toBeUndefined()
    expect(shown(host)).toContain('third draft')
    act(() => root.unmount())
  })

  it('a held 409 after its tab was closed and reopened neither prompts nor replaces the new draft', async () => {
    const { host, root, row, button, tabs, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(host.querySelector('[data-back]'))
    await click(row('notes.txt'))
    await click(tabs().find(tab => tab.textContent?.includes('notes.md')))
    await click(button('Edit'))
    await type('old draft')

    holdSaves = true
    saveCode = 409
    await click(button('Save'))
    expect(heldSave).not.toBeNull()

    await click(host.querySelector('.ws-tab.on .ws-tab-close'))
    await click(host.querySelector('[data-back]'))
    version = 2
    await click(host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement)
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('replacement draft')

    const askedBefore = asked.length
    holdSaves = false
    act(() => heldSave!())
    await settle()
    expect(asked.slice(askedBefore).some(message => message.includes('Replace it with your changes?'))).toBe(false)
    expect(saves).toHaveLength(1)
    expect(host.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('replacement draft')
    await click(button('Save'))
    expect(saves[1]).toMatchObject({ content: 'replacement draft', expected_mtime: 2 })
    act(() => root.unmount())
  })

  it('a 409 confirmation after its tab was closed and reopened does not replace the new draft', async () => {
    const { host, root, row, button, tabs, click, type } = await mountFolder()
    await click(row('notes.md'))
    await click(host.querySelector('[data-back]'))
    await click(row('notes.txt'))
    await click(tabs().find(tab => tab.textContent?.includes('notes.md')))
    await click(button('Edit'))
    await type('old draft')

    holdSaves = true
    saveCode = 409
    await click(button('Save'))
    expect(heldSave).not.toBeNull()
    holdSaves = false
    holdAsk = true
    act(() => heldSave!())
    await settle()
    expect(asksReplace()).toBe(true)
    expect(heldAsk).not.toBeNull()

    // While the conflict question waits, leave that tab and open the file
    // again with a new draft. The discard question answers at once.
    holdAsk = false
    await click(host.querySelector('.ws-tab.on .ws-tab-close'))
    await click(host.querySelector('[data-back]'))
    version = 2
    await click(host.querySelector('.ws-head [aria-label="Refresh"]') as HTMLButtonElement)
    await click(row('notes.md'))
    await click(button('Edit'))
    await type('replacement draft')

    act(() => heldAsk!(true))
    await settle()
    expect(saves).toHaveLength(1)
    expect(host.querySelector<HTMLTextAreaElement>('.ws-editor')?.value).toBe('replacement draft')
    act(() => root.unmount())
  })
})
