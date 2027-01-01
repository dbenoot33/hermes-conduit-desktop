// @vitest-environment happy-dom
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_UPLOAD_BYTES, copyDown, pageFiles, uploadPaths } from '../src/main/sharedBrowserFiles'
import { hostFilePath } from '../src/main/hostFiles'
import { GUARD_PAGE_CHANGED } from '../src/main/sharedBrowserGuard'
import { NO_FILES, NO_PICKER, ONE_FILE_ONLY, actOnPage, actionFrom, type HandsFiles, type HandsInput, type HandsPage } from '../src/main/sharedBrowserHands'

// The bot's files into a page (drive_preview action upload, Eric 2026-12-14: the bot "can't upload a copy of
// a file they have... because it opens a file picker"): the real scripts in a page, a fake DevTools protocol.

describe('an upload, as Hermes sends it', () => {
  it('is one of the hands’ actions, its host paths in text, one per line', () => {
    expect(actionFrom({ action: 'upload', ref: 'input-cv', text: '/home/bot/cv.pdf\n  notes.txt  \n' })).toEqual({ action: { kind: 'upload', ref: 'input-cv', text: '/home/bot/cv.pdf\n  notes.txt  \n' } })
    expect(uploadPaths('/home/bot/cv.pdf\r\n\n notes.txt ')).toEqual(['/home/bot/cv.pdf', 'notes.txt'])
    expect(uploadPaths('')).toHaveProperty('error')
    expect(uploadPaths(undefined)).toHaveProperty('error')
    expect(uploadPaths(Array.from({ length: 11 }, (_, i) => `/f${i}`).join('\n'))).toHaveProperty('error')
  })

  it('reads each path as the chat’s tools do: in the chat’s scope on the bot’s profile', () => {
    expect(hostFilePath('download', 'out/cv.pdf', 'nahida', 'chat-1')).toBe('/api/fs/download?path=out%2Fcv.pdf&profile=nahida&session_id=chat-1')
    expect(hostFilePath('download', '/x', 'default', 'chat-1')).toBe('/api/fs/download?path=%2Fx&session_id=chat-1')
  })
})

describe('the files copied down from the host', () => {
  let root = ''
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'conduit-uploads-'))
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  const served = (files: Record<string, string>) => async (path: string) => {
    if (!(path in files)) throw Object.assign(new Error('File not found'), { code: 404 })
    return new Response(files[path], { headers: { 'content-length': String(Buffer.byteLength(files[path]!)) } })
  }

  it('keep their names, two of the same name both', async () => {
    const copies = await copyDown(['/a/cv.pdf', '/b/cv.pdf'], served({ '/a/cv.pdf': 'one', '/b/cv.pdf': 'two' }), root, new AbortController().signal)
    expect(copies.map(copy => copy.split(/[\\/]/).pop())).toEqual(['cv.pdf', 'cv.pdf'])
    expect(await Promise.all(copies.map(copy => readFile(copy, 'utf8')))).toEqual(['one', 'two'])
  })

  it('stop at a file the host refuses, saying which, and leave nothing behind', async () => {
    const copying = copyDown(['/a/cv.pdf', '/nope.txt'], served({ '/a/cv.pdf': 'one' }), root, new AbortController().signal)
    await expect(copying).rejects.toThrow(/“\/nope\.txt”.*File not found.*Nothing was uploaded/)
    expect(await readdir(root)).toEqual([])
  })

  it('refuse a file too big before fetching it', async () => {
    const body = { cancel: vi.fn(async () => undefined) }
    const big = async () => ({ headers: new Headers({ 'content-length': String(MAX_UPLOAD_BYTES + 1) }), body }) as unknown as Response
    await expect(copyDown(['/big.iso'], big, root, new AbortController().signal)).rejects.toThrow(/more than the 200 MB/)
    expect(body.cancel).toHaveBeenCalled()
  })

  it('holds a host that sends no length to the same most, as the file comes, and keeps nothing of it', async () => {
    const unsized = async () => new Response(new Uint8Array(1.5 * 1024 * 1024))
    await expect(copyDown(['/big.iso'], unsized, root, new AbortController().signal, 1024 * 1024)).rejects.toThrow(/“\/big\.iso” is over 1 MB, more than the 1 MB/)
    expect(await readdir(root)).toEqual([])
    expect(await copyDown(['/ok.txt'], async () => new Response('fine'), root, new AbortController().signal, 1024 * 1024)).toHaveLength(1)
  })
})

// --- The hands, with the real scripts in a page --------------------------------------

function pageWith(html: string, files: Partial<HandsFiles> = {}): HandsPage & { sent: HandsInput[] } {
  document.body.innerHTML = html
  for (const el of Array.from(document.querySelectorAll('*'))) {
    // A laid-out page: everything has a box on screen, except what is hidden.
    const hidden = (el as HTMLElement).style.display === 'none'
    ;(el as HTMLElement).getBoundingClientRect = () => ({ left: 10, top: 10, right: hidden ? 10 : 110, bottom: hidden ? 10 : 40, width: hidden ? 0 : 100, height: hidden ? 0 : 30, x: 10, y: 10, toJSON: () => ({}) }) as DOMRect
  }
  const page: HandsPage & { sent: HandsInput[] } = {
    sent: [],
    run: async code => (0, eval)(code),
    send: event => {
      page.sent.push(event)
      // A real press on the button reaches it, as the page's own handlers would hear.
      const button = document.querySelector('button')
      if (event.type === 'mouseDown') button?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      if (event.type === 'mouseUp') button?.click()
    },
    focus: () => undefined,
    loads: () => 0,
    loading: () => false,
    pointer: { x: 0, y: 0, placed: false },
    mac: false,
    who: 'Hermes',
    files: {
      toField: vi.fn(async () => undefined),
      byPicker: vi.fn(async (press: (arm: () => Promise<void>) => Promise<import('../src/main/sharedBrowserHands').HandsResult>) => ({ result: await press(async () => undefined), picker: 'set' as const })),
      ...files
    }
  }
  return page
}

const live = () => new AbortController().signal
const holder = () => (window as unknown as { __conduitActHolder: { uploadField?: Element | null } }).__conduitActHolder

describe('the bot’s upload', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('puts the files straight into a file field it names, a hidden one too, with no picker', async () => {
    const page = pageWith('<label for="cv">Résumé</label><input id="cv" type="file" style="display:none">')
    const result = await actOnPage(page, { kind: 'upload', selector: '#cv', files: ['/tmp/u/0/cv.pdf'] }, live())
    expect(result).toMatchObject({ success: true, acted: expect.stringContaining('put “cv.pdf” into input') })
    expect(page.files!.toField).toHaveBeenCalledWith(['/tmp/u/0/cv.pdf'])
    expect(page.files!.byPicker).not.toHaveBeenCalled()
    expect(holder().uploadField?.id).toBe('cv')
    // A hidden field has nowhere on screen for the pointer to go.
    expect(page.sent).toEqual([])
  })

  it('finds the field through its label, or inside what it names', async () => {
    const page = pageWith('<label id="lab" for="cv">Résumé</label><input id="cv" type="file" multiple><div id="zone">Drop here<input id="in" type="file"></div>')
    expect(await actOnPage(page, { kind: 'upload', selector: '#lab', files: ['/a', '/b'] }, live())).toMatchObject({ success: true })
    expect(holder().uploadField?.id).toBe('cv')
    expect(await actOnPage(page, { kind: 'upload', selector: '#zone', files: ['/a'] }, live())).toMatchObject({ success: true })
    expect(holder().uploadField?.id).toBe('in')
  })

  it('refuses more files than a single field takes', async () => {
    const page = pageWith('<input id="cv" type="file">')
    expect(await actOnPage(page, { kind: 'upload', selector: '#cv', files: ['/a', '/b'] }, live())).toEqual({ success: false, error: ONE_FILE_ONLY })
    expect(page.files!.toField).not.toHaveBeenCalled()
  })

  it('clicks a button that opens the page’s picker for real, and the caught picker takes the files', async () => {
    const page = pageWith('<button id="up" data-opens>Upload photo</button>')
    const result = await actOnPage(page, { kind: 'upload', selector: '#up', files: ['/tmp/u/0/me.jpg'] }, live())
    expect(page.files!.byPicker).toHaveBeenCalledWith(expect.any(Function), expect.any(Number), ['/tmp/u/0/me.jpg'], expect.any(AbortSignal))
    expect(result).toMatchObject({ success: true, acted: 'clicked button "Upload photo" and put “me.jpg” into the file picker it opened' })
    expect(page.sent.map(event => event.type)).toContain('mouseDown')
  })

  it('says so when its click opened no picker, or one that takes a single file', async () => {
    const none = pageWith('<button id="up">Upload</button>', { byPicker: async press => ({ result: await press(async () => undefined), picker: 'none' }) })
    expect(await actOnPage(none, { kind: 'upload', selector: '#up', files: ['/a'] }, live())).toMatchObject({ success: false, error: NO_PICKER })
    const single = pageWith('<button id="up">Upload</button>', { byPicker: async press => ({ result: await press(async () => undefined), picker: 'one-only' }) })
    expect(await actOnPage(single, { kind: 'upload', selector: '#up', files: ['/a', '/b'] }, live())).toMatchObject({ success: false, error: ONE_FILE_ONLY })
  })

  it('asks the guard about the field as about a press on it, and puts nothing in when it’s refused', async () => {
    const page = pageWith('<input id="cv" type="file">')
    const guard = vi.fn(async () => ({ refuse: { success: false, error: 'held' } }))
    expect(await actOnPage(page, { kind: 'upload', selector: '#cv', files: ['/a'] }, live(), guard)).toEqual({ success: false, error: 'held' })
    expect(guard).toHaveBeenCalled()
    expect(page.files!.toField).not.toHaveBeenCalled()
  })

  it('holds its click when the user acts while the picker is being readied', async () => {
    const stop = new AbortController()
    const page = pageWith('<button id="up" data-opens>Upload photo</button>', {
      byPicker: async press => ({ result: await press(async () => stop.abort('user')), picker: 'none' })
    })
    expect(await actOnPage(page, { kind: 'upload', selector: '#up', files: ['/a'] }, stop.signal)).toMatchObject({ success: false })
    expect(page.sent.some(event => event.type === 'mouseDown')).toBe(false)
  })

  it('catches the picker only once the guard has its say, just before the click goes in', async () => {
    const order: string[] = []
    const page = pageWith('<button id="up" data-opens>Upload photo</button>', {
      byPicker: async press => ({
        result: await press(async () => {
          order.push(`armed after ${page.sent.filter(event => event.type === 'mouseDown').length} clicks`)
        }),
        picker: 'set'
      })
    })
    const guard = vi.fn(async () => {
      order.push('asked')
      return { waited: false }
    })
    expect(await actOnPage(page, { kind: 'upload', selector: '#up', files: ['/a'] }, live(), guard)).toMatchObject({ success: true })
    expect(order).toEqual(['asked', 'armed after 0 clicks'])
    expect(page.sent.map(event => event.type)).toContain('mouseDown')
  })

  it('puts nothing in a field the page swapped for another while the user was asked', async () => {
    const page = pageWith('<input id="cv" type="file">')
    const guard = vi.fn(async () => {
      document.body.innerHTML = '<input id="cv" type="file">'
      return { waited: true }
    })
    expect(await actOnPage(page, { kind: 'upload', selector: '#cv', files: ['/a'] }, live(), guard)).toEqual({ success: false, error: GUARD_PAGE_CHANGED })
    expect(page.files!.toField).not.toHaveBeenCalled()
  })

  it('needs its files, and a page that can take them', async () => {
    const page = pageWith('<input id="cv" type="file">')
    expect(await actOnPage(page, { kind: 'upload', selector: '#cv' }, live())).toEqual({ success: false, error: NO_FILES })
    const bare = pageWith('<input id="cv" type="file">')
    delete bare.files
    expect((await actOnPage(bare, { kind: 'upload', selector: '#cv', files: ['/a'] }, live())).success).toBe(false)
  })
})

describe('a file field by the DevTools protocol', () => {
  /** A tab whose page set the hands' own name to a node of its choice, beside the worlds listed. */
  function protocolTab(worlds: { id: number; isDefault: boolean; field?: string }[]) {
    const listeners = new Set<(event: unknown, method: string, params: Record<string, unknown>) => void>()
    const sent: { method: string; params?: Record<string, unknown> }[] = []
    let attached = false
    const contents = {
      isDestroyed: () => false,
      debugger: {
        isAttached: () => attached,
        attach: () => void (attached = true),
        detach: () => void (attached = false),
        on: (_event: string, listener: (event: unknown, method: string, params: Record<string, unknown>) => void) => void listeners.add(listener),
        removeListener: (_event: string, listener: (event: unknown, method: string, params: Record<string, unknown>) => void) => void listeners.delete(listener),
        sendCommand: async (method: string, params?: Record<string, unknown>) => {
          sent.push({ method, params })
          if (method === 'Runtime.enable') {
            for (const { id, isDefault } of worlds) for (const listener of listeners) listener({}, 'Runtime.executionContextCreated', { context: { id, auxData: { isDefault } } })
          }
          if (method !== 'Runtime.evaluate') return {}
          const world = params?.contextId === undefined ? worlds.find(w => w.isDefault) : worlds.find(w => w.id === params.contextId)
          return { result: world?.field ? { subtype: 'node', objectId: world.field } : { type: 'undefined' } }
        }
      }
    }
    return { contents: contents as unknown as Electron.WebContents, sent }
  }

  it('is the one the hands found in their own world, not one the page named', async () => {
    const { contents, sent } = protocolTab([{ id: 1, isDefault: true, field: 'the page’s' }, { id: 2, isDefault: false }, { id: 3, isDefault: false, field: 'the hands’' }])
    await pageFiles(() => contents).toField(['/tmp/u/0/cv.pdf'])
    expect(sent.filter(s => s.method === 'DOM.setFileInputFiles')).toEqual([{ method: 'DOM.setFileInputFiles', params: { files: ['/tmp/u/0/cv.pdf'], objectId: 'the hands’' } }])
    expect(sent.map(s => s.method)).toContain('Runtime.disable')
  })

  it('takes nothing when the hands’ world has none', async () => {
    const { contents, sent } = protocolTab([{ id: 1, isDefault: true, field: 'the page’s' }, { id: 3, isDefault: false }])
    await expect(pageFiles(() => contents).toField(['/tmp/u/0/cv.pdf'])).rejects.toThrow('gone')
    expect(sent.some(s => s.method === 'DOM.setFileInputFiles')).toBe(false)
  })
})
