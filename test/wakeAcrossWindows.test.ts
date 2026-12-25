import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The wake phrase across windows that run the Shell (issue #1480): one global listener hears every
// window's phrases, and a heard phrase reaches the window that asked for it, with its own index.
const env = vi.hoisted(() => {
  type Listener = ((...args: unknown[]) => void) & { listener?: Listener }

  class FakeWebContents {
    readonly id: number
    destroyed = false
    private listeners = new Map<string, Listener[]>()
    constructor(id: number) {
      this.id = id
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    send(channel: string, value: unknown): void {
      env.sent.push({ to: this.id, channel, value })
    }
    on(event: string, cb: Listener): void {
      const list = this.listeners.get(event) ?? []
      list.push(cb)
      this.listeners.set(event, list)
    }
    // Electron is Node's EventEmitter: removeListener matches a once wrapper by the callback it wraps.
    off(event: string, cb: Listener): void {
      this.listeners.set(event, (this.listeners.get(event) ?? []).filter(fn => fn !== cb && fn.listener !== cb))
    }
    once(event: string, cb: Listener): void {
      const wrapped: Listener = (...args: unknown[]) => {
        const list = this.listeners.get(event) ?? []
        const at = list.indexOf(wrapped)
        if (at >= 0) list.splice(at, 1)
        cb(...args)
      }
      wrapped.listener = cb
      this.on(event, wrapped)
    }
    emit(event: string, ...args: unknown[]): void {
      for (const cb of [...(this.listeners.get(event) ?? [])]) cb(...args)
    }
  }

  class FakeWindow {
    readonly webContents: FakeWebContents
    destroyed = false
    focused = false
    private listeners = new Map<string, Listener[]>()
    constructor(id: number) {
      this.webContents = new FakeWebContents(id)
    }
    isDestroyed(): boolean {
      return this.destroyed
    }
    on(event: string, cb: Listener): void {
      const list = this.listeners.get(event) ?? []
      list.push(cb)
      this.listeners.set(event, list)
    }
    emit(event: string, ...args: unknown[]): void {
      for (const cb of [...(this.listeners.get(event) ?? [])]) cb(...args)
    }
    loadFile(): Promise<void> {
      queueMicrotask(() => this.webContents.emit('did-finish-load'))
      return Promise.resolve()
    }
    loadURL(): Promise<void> {
      return this.loadFile()
    }
    destroy(): void {
      this.destroyed = true
      this.webContents.destroyed = true
      this.emit('closed')
    }
  }

  const state = { home: '', fetch: null as null | ((url: string) => Promise<Response>) }
  const windows: FakeWindow[] = []
  const handles = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  const events = new Map<string, Listener[]>()
  const sent: { to: number; channel: string; value: unknown }[] = []
  let nextId = 100

  const makeWindow = (): FakeWindow => {
    const window = new FakeWindow(nextId++)
    windows.push(window)
    return window
  }

  const BrowserWindow = Object.assign(
    function () {
      return makeWindow()
    },
    {
      getAllWindows: () => windows,
      getFocusedWindow: () => windows.find(window => window.focused) ?? null
    }
  )

  const electronStub = {
    app: { getPath: () => state.home, on: () => undefined },
    BrowserWindow,
    ipcMain: {
      handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => {
        handles.set(channel, fn)
      },
      on: (channel: string, fn: Listener) => {
        const list = events.get(channel) ?? []
        list.push(fn)
        events.set(channel, list)
      }
    },
    net: {
      fetch: async (url: string) => {
        if (state.fetch) return state.fetch(url)
        throw new Error('no network in the test')
      }
    },
    protocol: { handle: () => undefined }
  }

  return { state, windows, handles, events, sent, makeWindow, electronStub }
})

vi.mock('electron', () => env.electronStub)

async function harness() {
  const home = mkdtempSync(join(tmpdir(), 'wake-1480-'))
  env.state.home = home
  const dir = join(home, 'wake-model')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'model.json'), JSON.stringify({ lang: 'en', name: 'vosk-model-small-en-us-0.15', label: 'English' }))
  writeFileSync(join(dir, 'model.tar.gz'), 'abcde')
  env.sent.length = 0
  env.windows.length = 0
  env.events.clear()
  env.handles.clear()
  env.state.fetch = null

  vi.resetModules()
  const { registerWake } = await import('../src/main/wake')
  const { IPC } = await import('../src/shared/ipc')

  const mainWindow = env.makeWindow()
  const dashboard = env.makeWindow()
  const { isListener } = registerWake() as unknown as { isListener: (window: unknown) => boolean }
  const listen = (window: { webContents: unknown }, phrases: string[] | null) => {
    for (const fn of env.events.get(IPC.wakeListen) ?? []) fn({ sender: window.webContents }, phrases)
  }
  const report = (contents: unknown, value: unknown) => {
    for (const fn of env.events.get(IPC.wakeReport) ?? []) fn({ sender: contents }, value)
  }
  const flush = () => new Promise(resolve => setTimeout(resolve, 20))
  const ask = async (window: { webContents: unknown }, phrases: string[] | null) => {
    const sentPhrases = () => env.sent.filter(s => s.channel === IPC.wakePhrases).length
    const before = sentPhrases()
    listen(window, phrases)
    // Starting the listener reads the model's file first, which a busy machine takes its time over.
    if (phrases) await vi.waitFor(() => expect(sentPhrases()).toBeGreaterThan(before))
    await flush()
  }
  const classic = (window: typeof mainWindow, action: string) => {
    for (const fn of env.events.get(IPC.guestListen) ?? []) fn({ sender: window.webContents }, 'call', action)
  }
  const models = () => env.handles.get(IPC.wakeModels)!({ sender: mainWindow.webContents })
  const download = (lang: string) => env.handles.get(IPC.wakeDownload)!({ sender: mainWindow.webContents }, lang) as Promise<unknown>
  return { IPC, mainWindow, dashboard, listen, ask, report, flush, isListener, classic, models, download }
}

const phrasesHeard = (ipc: { wakePhrases: string }) => env.sent.filter(s => s.channel === ipc.wakePhrases).map(s => s.value)
const heard = (ipc: { wakeHeard: string }) => env.sent.filter(s => s.channel === ipc.wakeHeard)

describe('Classic has one microphone owner', () => {
  it.each(['end', 'destroyed', 'did-start-loading', 'render-process-gone'])('restores wake phrases after %s', async reason => {
    const h = await harness()
    await h.ask(h.dashboard, ['hey ana one'])
    const owner = env.windows.find(h.isListener)!
    h.classic(h.mainWindow, 'listen')
    expect(owner.destroyed).toBe(true)
    const mic = env.windows.find(h.isListener)!
    h.classic(h.dashboard, 'listen')
    expect(env.sent.at(-1)).toEqual({ to: h.dashboard.webContents.id, channel: h.IPC.guestHeard, value: { id: 'call' } })
    expect(mic.destroyed).toBe(false)
    h.classic(h.mainWindow, 'mute')
    expect(mic.destroyed).toBe(true)
    h.report(mic.webContents, { kind: 'words', text: 'stale' })
    expect(env.windows.find(h.isListener)).toBeUndefined()
    h.classic(h.mainWindow, 'listen')
    const second = env.windows.find(h.isListener)!
    h.report(second.webContents, { kind: 'words', text: 'guest only' })
    expect(env.sent.at(-1)).toEqual({ to: h.mainWindow.webContents.id, channel: h.IPC.guestHeard, value: { id: 'call', text: 'guest only' } })
    expect(heard(h.IPC)).toEqual([])
    expect(env.windows.find(h.isListener)).toBeUndefined()
    if (reason === 'end') h.classic(h.mainWindow, 'end')
    else h.mainWindow.webContents.emit(reason)
    await vi.waitFor(() => expect(phrasesHeard(h.IPC)).toEqual([['hey ana one'], ['hey ana one']]))
    expect(env.windows.filter(h.isListener)).toHaveLength(1)
  })
})

describe('a finished Classic call leaves no lifecycle listener behind', () => {
  it('an old page’s lifecycle event does not release the next call', async () => {
    const h = await harness()
    h.classic(h.mainWindow, 'listen')
    const first = env.windows.find(h.isListener)!
    h.classic(h.mainWindow, 'end')
    expect(first.destroyed).toBe(true)
    h.classic(h.dashboard, 'listen')
    const mic = env.windows.find(h.isListener)!
    // The first call's once('did-start-loading') listener is removed when its call ends.
    h.mainWindow.webContents.emit('did-start-loading')
    await h.flush()
    expect(mic.destroyed).toBe(false)
    expect(env.windows.find(h.isListener)).toBe(mic)
    h.report(mic.webContents, { kind: 'words', text: 'hello' })
    expect(env.sent.at(-1)).toEqual({ to: h.dashboard.webContents.id, channel: h.IPC.guestHeard, value: { id: 'call', text: 'hello' } })
  })
})

/** A zip of stored entries: what Vosk ships its models as. */
function storedZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const nameBytes = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    locals.push(local, nameBytes, data)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    centrals.push(central, nameBytes)
    offset += 30 + nameBytes.length + data.length
  }
  const directory = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

describe('a guest Classic call downloads the speech model', () => {
  const list = [
    { type: 'small', obsolete: 'false', lang: 'en', name: 'vosk-model-small-en-us-0.15', size: 100, lang_text: 'English' },
    { type: 'small', obsolete: 'false', lang: 'fr', name: 'vosk-model-small-fr-0.22', size: 100, lang_text: 'French' }
  ]

  it('a busy guest closing cannot cancel the active download, even in the same window', async () => {
    const h = await harness()
    const zip = storedZip({ 'model/am/final.mdl': 'acoustic' })
    env.state.fetch = async () => new Response(JSON.stringify(list))
    await h.models()
    for (const owner of [undefined, 'first', 'closing']) {
      let release!: (response: Response) => void
      env.state.fetch = () => new Promise(resolve => { release = resolve })
      const sender = h.mainWindow.webContents
      const start = env.handles.get(h.IPC.wakeDownload)!
      const pending = start({ sender }, 'en', owner)
      const busy = start({ sender }, 'en', 'second')
      for (const cancel of env.events.get(h.IPC.wakeCancel) ?? []) cancel({ sender }, owner === 'closing' ? owner : 'second')
      release(new Response(new Uint8Array(zip)))
      await expect(busy).resolves.toBe('busy')
      await expect(pending).resolves.toBe(owner === 'closing' ? 'failed' : 'installed')
    }
  })

  it('refuses an unknown language and a download while a call owns the microphone', async () => {
    const h = await harness()
    env.state.fetch = async () => new Response(JSON.stringify(list))
    await h.models()
    await expect(h.download('xx')).resolves.toBe('failed')
    h.classic(h.mainWindow, 'listen')
    await expect(h.download('en')).resolves.toBe('busy')
  })

  it('reports installed for a listed model and failed for a broken download', async () => {
    const h = await harness()
    const zip = storedZip({ 'model/am/final.mdl': 'acoustic' })
    env.state.fetch = async (url: string) => {
      if (url.endsWith('model-list.json')) return new Response(JSON.stringify(list))
      if (url.endsWith('vosk-model-small-en-us-0.15.zip')) return new Response(new Uint8Array(zip))
      return new Response('not found', { status: 404 })
    }
    await h.models()
    await expect(h.download('en')).resolves.toBe('installed')
    await expect(h.download('fr')).resolves.toBe('failed')
  })
})

describe('the wake phrase across windows that run the Shell', () => {
  beforeEach(() => {
    env.sent.length = 0
  })

  it('listens for every window’s phrases at once, not the last window’s alone', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one', 'hey ana two'])
    expect(env.windows.filter(h.isListener).length).toBe(1)
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey ana one', 'hey ana two'])

    await h.ask(h.dashboard, ['hey bob one'])
    expect(env.windows.filter(h.isListener).length).toBe(1)
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey ana one', 'hey ana two', 'hey bob one'])
  })

  it('gives a heard phrase back to the window that asked, with that window’s own index', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one', 'hey ana two'])
    await h.ask(h.dashboard, ['hey bob one', 'hey bob two'])
    const listener = env.windows.find(h.isListener)!

    h.report(listener.webContents, { kind: 'heard', index: 3 })
    await h.flush()
    expect(heard(h.IPC).map(s => ({ to: s.to, index: s.value }))).toEqual([{ to: h.dashboard.webContents.id, index: 1 }])

    env.sent.length = 0
    h.report(listener.webContents, { kind: 'heard', index: 1 })
    await h.flush()
    expect(heard(h.IPC).map(s => ({ to: s.to, index: s.value }))).toEqual([{ to: h.mainWindow.webContents.id, index: 1 }])

    env.sent.length = 0
    h.report(listener.webContents, { kind: 'heard', index: 2 })
    await h.flush()
    expect(heard(h.IPC).map(s => ({ to: s.to, index: s.value }))).toEqual([{ to: h.dashboard.webContents.id, index: 0 }])
  })

  it('wakes the focused window where two windows asked for the same phrase', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey same one'])
    await h.ask(h.dashboard, ['hey same one'])
    // One phrase asked for twice is listened for once.
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey same one'])
    const listener = env.windows.find(h.isListener)!

    h.dashboard.focused = true
    h.report(listener.webContents, { kind: 'heard', index: 0 })
    await h.flush()
    expect(heard(h.IPC).map(s => s.to)).toEqual([h.dashboard.webContents.id])

    h.dashboard.focused = false
    h.mainWindow.focused = true
    env.sent.length = 0
    h.report(listener.webContents, { kind: 'heard', index: 0 })
    await h.flush()
    expect(heard(h.IPC).map(s => s.to)).toEqual([h.mainWindow.webContents.id])

    // With neither window focused, the one that asked first wakes.
    h.mainWindow.focused = false
    env.sent.length = 0
    h.report(listener.webContents, { kind: 'heard', index: 0 })
    await h.flush()
    expect(heard(h.IPC).map(s => s.to)).toEqual([h.mainWindow.webContents.id])
  })

  it('keeps listening for a window that goes quiet until every window has', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one'])
    await h.ask(h.dashboard, ['hey bob one'])
    const listener = env.windows.find(h.isListener)!

    // A dashboard window starts a call: App.tsx gates wakePhrases on `calling`, so it sends null.
    await h.ask(h.dashboard, null)
    expect(listener.isDestroyed()).toBe(false)
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey ana one'])

    await h.ask(h.mainWindow, null)
    expect(listener.isDestroyed()).toBe(true)
    expect(env.windows.filter(h.isListener).length).toBe(0)
  })

  it('drops a closed window’s phrases and keeps the others', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one'])
    await h.ask(h.dashboard, ['hey bob one'])

    h.dashboard.webContents.destroyed = true
    h.dashboard.webContents.emit('destroyed')
    await h.flush()
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey ana one'])
  })

  it('sends the model’s and the listener’s state to a dashboard window too, never to the listener', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one'])
    const listener = env.windows.find(h.isListener)!

    const listenStates = env.sent.filter(s => s.channel === h.IPC.wakeListener)
    expect(listenStates.map(s => s.to)).toContain(h.mainWindow.webContents.id)
    expect(listenStates.map(s => s.to)).toContain(h.dashboard.webContents.id)
    expect(listenStates.map(s => s.to)).not.toContain(listener.webContents.id)

    env.sent.length = 0
    await env.handles.get(h.IPC.wakeModels)!({ sender: h.dashboard.webContents })
    h.report(listener.webContents, { kind: 'listening' })
    await h.flush()
    const changed = env.sent.filter(s => s.channel === h.IPC.wakeModelsChanged || s.channel === h.IPC.wakeListener)
    expect(changed.map(s => s.to)).toContain(h.dashboard.webContents.id)
    expect(changed.map(s => s.to)).not.toContain(listener.webContents.id)
  })

  it('ignores a heard report from a page that is not the listener', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one'])
    env.sent.length = 0
    h.report(h.dashboard.webContents, { kind: 'heard', index: 0 })
    await h.flush()
    expect(heard(h.IPC)).toEqual([])
  })

  it('CONTROL: with one window only, the heard index comes back unchanged', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one', 'hey ana two'])
    const listener = env.windows.find(h.isListener)!
    h.report(listener.webContents, { kind: 'heard', index: 1 })
    await h.flush()
    expect(heard(h.IPC).map(s => ({ to: s.to, index: s.value }))).toEqual([{ to: h.mainWindow.webContents.id, index: 1 }])
    expect(phrasesHeard(h.IPC).at(-1)).toEqual(['hey ana one', 'hey ana two'])
  })

  it('ignores an index no window asked for', async () => {
    const h = await harness()
    await h.ask(h.mainWindow, ['hey ana one'])
    const listener = env.windows.find(h.isListener)!
    env.sent.length = 0
    h.report(listener.webContents, { kind: 'heard', index: 7 })
    await h.flush()
    expect(heard(h.IPC)).toEqual([])
  })
})

describe('whose phrase a heard index belongs to', () => {
  const page = (id: number, dead = false) => ({ id, isDestroyed: () => dead, send: () => undefined })

  it('lists every window’s phrases once, in the order the windows asked', async () => {
    const { listeningPhrases } = await import('../src/main/wakeWants')
    expect(
      listeningPhrases([
        { page: page(1), phrases: ['one', 'two'] },
        { page: page(2), phrases: ['two', 'three'] }
      ])
    ).toEqual(['one', 'two', 'three'])
  })

  it('gives the index in the owner’s own list, and skips an owner that is gone', async () => {
    const { wakeOwner } = await import('../src/main/wakeWants')
    const gone = page(1, true)
    const alive = page(2)
    const wants = [
      { page: gone, phrases: ['same'] },
      { page: alive, phrases: ['other', 'same'] }
    ]
    expect(wakeOwner(wants, 0, null)).toMatchObject({ page: alive, index: 1 })
    expect(wakeOwner(wants, 5, null)).toBeNull()
  })
})
