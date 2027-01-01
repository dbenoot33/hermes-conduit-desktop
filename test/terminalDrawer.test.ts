// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { endTerminal, resetTerminalEnds, terminalEndKey } from '../src/renderer/src/state/terminalEnds'

const focus = vi.fn()
const paste = vi.fn()
const http = vi.fn()
type MockTerminal = {
  input(data: string): void
  options: { disableStdin?: boolean }
  buffer: { active: { type: 'normal' | 'alternate' } }
  scrollPages: ReturnType<typeof vi.fn>
  inputs: string[]
  element?: HTMLElement
}
let terminals: MockTerminal[] = []
const sent = vi.fn<(id: string, data: string) => void>()
let liveListeners: Set<(event: {type: 'open' | 'close' | 'message'; id: string; code?: number; data?: string}) => void>
vi.mock('../src/renderer/src/gateway', () => ({
  shownHostHttp: () => http,
  gateway: { http: (...args: unknown[]) => http(...args) },
  GatewayError: class extends Error {}
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    constructor(readonly options: { disableStdin?: boolean }) {}
    cols = 80
    rows = 24
    buffer = { active: { type: 'normal' as 'normal' | 'alternate' } }
    scrollPages = vi.fn()
    inputs: string[] = []
    send: ((data: string) => void) | undefined
    input(data: string) { this.inputs.push(data); this.send?.(data) }
    loadAddon() {}
    element?: HTMLElement
    open(element: HTMLElement) { this.element = element; terminals.push(this as unknown as MockTerminal) }
    write() {}
    hasSelection() { return false }
    focus() { focus() }
    paste(text: string) { paste(text) }
    dispose() {}
    onData(send: (data: string) => void) {
      this.send = send
      return { dispose: () => { this.send = undefined } }
    }
    onResize() {
      return { dispose() {} }
    }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

let opened: string[] = []
let closed: string[] = []
beforeEach(() => {
  resetTerminalEnds()
  focus.mockClear()
  paste.mockClear()
  http.mockReset()
  sent.mockReset()
  terminals = []
  liveListeners = new Set()
  opened = []
  closed = []
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    liveOpen: async (_kind: string, query: string) => {
      opened.push(query)
      return { ok: true, id: `socket-${opened.length}` }
    },
    liveClose: (id: string) => closed.push(id),
    liveSend: sent,
    onLive: (listener: (typeof liveListeners extends Set<infer Item> ? Item : never)) => {
      liveListeners.add(listener)
      return () => liveListeners.delete(listener)
    }
  }
})

const row = (id: string) => ({ id, root: '/r', title: id, end: 0 })
const list = (...ids: string[]) => ({ available: true, terminals: ids.map(row) })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(res => { resolve = res })
  return { promise, resolve }
}

async function mount(code = false, botTurn = 0, hostKey?: string) {
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = (await import(/* @vite-ignore */ path)) as { TerminalDrawer: (props: unknown) => null }
  const panePath = '../src/renderer/src/components/KeptPane.tsx'
  const { KeptPane } = (await import(/* @vite-ignore */ panePath)) as { KeptPane: (props: { away: boolean; children: React.ReactNode }) => null }
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (code: boolean, folded = false, away = false, turn = botTurn) => {
    const children = createElement(TerminalDrawer as never, { root: '/r', hostKey, profile: 'dev', code, onFold: () => {}, folded, shells: true, steps: [], at: null, botTurn: turn })
    act(() => root.render(createElement(KeptPane, { away, children })))
  }
  render(code)
  await settle()
  return { host, root, render }
}

const tabs = (host: HTMLElement) => host.querySelectorAll('.xterm-host, [data-terminal]').length
const buttons = (host: HTMLElement, label: string) => [...host.querySelectorAll('button')].filter(b => b.textContent === label)

describe('Code and the Workbench share the terminal drawer', () => {
  it('only starts a shell on request in the selected folder and profile, and keeps its client when changing views', async () => {
    http.mockResolvedValueOnce(list()).mockResolvedValueOnce({ terminal: row('dev-shell') })
    const { host, root, render } = await mount(true)
    expect(http.mock.calls).toEqual([['GET', '/api/plugins/conduit_push/terminals?root=%2Fr&profile=dev']])
    expect(host.textContent).not.toContain('Agent’s Commands')
    expect(host.querySelector('.git-icon')).toBeNull()
    act(() => buttons(host, 'New Terminal')[0]!.click())
    await settle()
    expect(http.mock.calls[1]).toEqual(['POST', '/api/plugins/conduit_push/terminals?profile=dev', { root: '/r', cols: 100, rows: 24 }])
    expect(opened).toEqual([{ id: 'dev-shell', profile: 'dev', since: '0' }])
    const client = host.querySelector('.bench-terminal')
    expect(client).not.toBeNull()
    render(false, true)
    expect(host.textContent).toContain('Agent’s Commands')
    expect(host.querySelector('.bench-drawer-body')?.hasAttribute('hidden')).toBe(true)
    render(true)
    expect(host.querySelector('.bench-terminal:not([hidden])')).toBe(client)
    expect(closed).toEqual([])
    expect(opened).toHaveLength(1)
    act(() => root.unmount())
    expect(closed).toEqual(['socket-1'])
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('reopens the socket and replays from the start when the Workbench unmounts and mounts again', async () => {
    http.mockResolvedValueOnce(list()).mockResolvedValueOnce({ terminal: row('dev-shell') })
    const first = await mount(true)
    act(() => buttons(first.host, 'New Terminal')[0]!.click())
    await settle()
    expect(opened).toEqual([{ id: 'dev-shell', profile: 'dev', since: '0' }])
    // Leaving Code for Chats with the bench closed unmounts the Workbench: its socket closes.
    act(() => first.root.unmount())
    expect(closed).toEqual(['socket-1'])
    // Coming back mounts a fresh Workbench: its terminal opens a new socket that replays from the start.
    http.mockResolvedValue(list('dev-shell'))
    const second = await mount(true)
    await settle()
    expect(opened).toEqual([
      { id: 'dev-shell', profile: 'dev', since: '0' },
      { id: 'dev-shell', profile: 'dev', since: '0' }
    ])
    act(() => second.root.unmount())
    expect(closed).toEqual(['socket-1', 'socket-2'])
  })

  it('focuses the shell again on return from another section without reopening the socket', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    try {
      http.mockResolvedValue(list('one'))
      const { root, render } = await mount(true)
      vi.advanceTimersByTime(32)
      expect(focus).toHaveBeenCalledTimes(1)
      render(true, false, true)
      vi.advanceTimersByTime(32)
      expect(focus).toHaveBeenCalledTimes(1)
      render(true)
      vi.advanceTimersByTime(32)
      expect(focus).toHaveBeenCalledTimes(2)
      expect(opened).toHaveLength(1)
      act(() => root.unmount())
    } finally {
      vi.useRealTimers()
    }
  })

  it('pages only the picked terminal and never sends a key for normal scrollback', async () => {
    http.mockResolvedValue(list('first', 'second'))
    const { host, root } = await mount(true)
    expect(terminals).toHaveLength(2)
    const page = (direction: 'up' | 'down') => act(() =>
      host.querySelector<HTMLButtonElement>(`[aria-label="Scroll ${direction}"]`)!.click()
    )
    page('up')
    page('down')
    expect(terminals[0]!.scrollPages).not.toHaveBeenCalled()
    expect(terminals[1]!.scrollPages.mock.calls).toEqual([[-1], [1]])
    expect(sent).not.toHaveBeenCalled()

    terminals[0]!.buffer.active.type = 'alternate'
    act(() => host.querySelector<HTMLButtonElement>('[role="tab"][title="first"]')!.click())
    const pageKeys = () => sent.mock.calls
      .map(([id, frame]) => { const msg = JSON.parse(frame); return msg.type === 'input' ? [id, msg.data] as [string, string] : null })
      .filter((entry): entry is [string, string] => entry !== null)
    page('up')
    page('down')
    expect(pageKeys()).toEqual([])
    expect(terminals[0]!.inputs).toEqual([])
    act(() => {
      for (const listener of liveListeners) listener({type: 'open', id: 'socket-1'})
    })
    page('up')
    page('down')
    expect(terminals[0]!.scrollPages).not.toHaveBeenCalled()
    expect(pageKeys()).toEqual([
      ['socket-1', '\x1b[5~'], ['socket-1', '\x1b[6~']
    ])
    sent.mockClear()
    const paged = terminals[0]!.scrollPages.mock.calls.length
    act(() => {
      for (const listener of liveListeners) listener({type: 'close', id: 'socket-1', code: 4401})
    })
    page('up')
    page('down')
    expect(sent).not.toHaveBeenCalled()
    expect(terminals[0]!.inputs).toEqual(['\x1b[5~', '\x1b[6~'])
    expect(terminals[0]!.scrollPages).toHaveBeenCalledTimes(paged)
    expect(terminals[1]!.scrollPages.mock.calls).toEqual([[-1], [1]])
    act(() => root.unmount())
  })

  it('sends no alternate-screen paging keys after the shell exits', async () => {
    http.mockResolvedValue(list('first'))
    const { host, root } = await mount(true)
    const page = (direction: 'up' | 'down') => act(() =>
      host.querySelector<HTMLButtonElement>(`[aria-label="Scroll ${direction}"]`)!.click()
    )
    const pageKeys = () => sent.mock.calls
      .map(([, frame]) => JSON.parse(String(frame)))
      .filter(msg => msg.type === 'input')
      .map(msg => msg.data)
    terminals[0]!.buffer.active.type = 'alternate'
    page('up')
    expect(pageKeys()).toEqual([])
    act(() => {
      for (const listener of liveListeners) listener({type: 'open', id: 'socket-1'})
    })
    page('up')
    expect(pageKeys()).toEqual(['\x1b[5~'])
    sent.mockClear()
    act(() => {
      for (const listener of liveListeners) {
        listener({type: 'message', id: 'socket-1', data: JSON.stringify({ type: 'exit', code: 0, end: 0 })})
      }
    })
    page('up')
    page('down')
    expect(pageKeys()).toEqual([])
    expect(terminals[0]!.inputs).toEqual(['\x1b[5~'])
    act(() => root.unmount())
  })

  it('keeps input off until the current socket opens and never replays blocked keys', async () => {
    http.mockResolvedValue(list('chosen'))
    const first = deferred<{ ok: true; id: string }>()
    const next = deferred<{ ok: true; id: string }>()
    const liveOpen = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(next.promise)
    Object.assign(window.conduit, { liveOpen })
    const { host, root } = await mount(true)
    const term = terminals[0]!
    const status = () => host.querySelector('.bench-terminal [role=status]')?.textContent
    const opened = (id: string) => act(() => {
      for (const listener of liveListeners) listener({ type: 'open', id })
    })
    const input = () => sent.mock.calls.filter(([, frame]) => JSON.parse(frame).type === 'input')
    expect.soft(status()).toContain('Connecting…')
    expect.soft(term.options.disableStdin).toBe(true)
    term.input('a')
    await act(async () => first.resolve({ ok: true, id: 'first' }))
    term.input('b')
    expect.soft(input()).toEqual([])
    expect.soft(status()).toContain('Connecting…')
    opened('first')
    expect(status()).toBeUndefined()
    expect(term.options.disableStdin).toBe(false)
    term.input('c')
    expect(input()).toEqual([['first', JSON.stringify({ type: 'input', data: 'c' })]])
    sent.mockClear()
    act(() => {
      for (const listener of liveListeners) listener({ type: 'close', id: 'first', code: 4403 })
    })
    expect(status()).toContain('Terminal disconnected.')
    expect(term.options.disableStdin).toBe(true)
    term.input('d')
    act(() => buttons(host, 'Reconnect')[0]!.click())
    await act(async () => next.resolve({ ok: true, id: 'next' }))
    opened('first')
    term.input('e')
    expect(status()).toContain('Connecting…')
    expect(input()).toEqual([])
    opened('next')
    term.input('f')
    expect(input()).toEqual([['next', JSON.stringify({ type: 'input', data: 'f' })]])
    expect(terminals).toHaveLength(1)
    expect(liveOpen).toHaveBeenCalledTimes(2)
    act(() => root.unmount())
  })

  it('pages the alternate buffer only once the terminal has a live socket', async () => {
    http.mockResolvedValue(list('first'))
    const opened = deferred<{ ok: boolean; id: string }>()
    ;(window as unknown as { conduit: { liveOpen: () => Promise<{ ok: boolean; id: string }> } }).conduit.liveOpen =
      () => opened.promise
    const { host, root } = await mount(true)
    terminals[0]!.buffer.active.type = 'alternate'
    const page = (direction: 'up' | 'down') => act(() =>
      host.querySelector<HTMLButtonElement>(`[aria-label="Scroll ${direction}"]`)!.click()
    )
    const pageKeys = () => sent.mock.calls
      .map(([id, frame]) => { const msg = JSON.parse(String(frame)); return msg.type === 'input' ? [id, msg.data] as [string, string] : null })
      .filter((entry): entry is [string, string] => entry !== null)
    // While liveOpen is still pending the row has no socket to send a key on.
    page('up')
    expect(terminals[0]!.inputs).toEqual([])
    expect(pageKeys()).toEqual([])
    opened.resolve({ ok: true, id: 'socket-1' })
    await settle()
    act(() => {
      for (const listener of liveListeners) listener({type: 'open', id: 'socket-1'})
    })
    page('down')
    expect(terminals[0]!.inputs).toEqual(['\x1b[6~'])
    expect(pageKeys()).toEqual([['socket-1', '\x1b[6~']])
    sent.mockClear()
    act(() => {
      for (const listener of liveListeners) listener({type: 'close', id: 'socket-1', code: 4401})
    })
    page('up')
    expect(terminals[0]!.inputs).toEqual(['\x1b[6~'])
    expect(sent).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('preserves focus only for primary-button paging from the selected terminal', async () => {
    http.mockResolvedValue(list('first', 'second'))
    const { host, root } = await mount(true)
    document.body.append(host)
    try {
      const focusTerminal = (index: number) => {
        const input = document.createElement('textarea')
        input.setAttribute('aria-label', 'Terminal input')
        terminals[index]!.element!.append(input)
        act(() => input.focus())
        expect(document.activeElement).toBe(input)
      }
      const down = (label: string, button = 0) => {
        const control = host.querySelector<HTMLButtonElement>(`[aria-label="Scroll ${label}"]`)!
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button })
        act(() => { control.dispatchEvent(event) })
        return event.defaultPrevented
      }

      focusTerminal(1)
      expect(down('up')).toBe(true)
      expect(down('down')).toBe(true)
      expect(down('up', 1)).toBe(false)
      const control = host.querySelector<HTMLButtonElement>('[aria-label="Scroll up"]')!
      act(() => control.focus())
      expect(down('up')).toBe(false)
      act(() => control.click())
      expect(document.activeElement).toBe(control)
      expect(terminals[1]!.scrollPages).toHaveBeenCalledWith(-1)
      expect(sent).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('shows the host refusal without a start button or a connection', async () => {
    http.mockResolvedValue({ available: false, reason: 'Terminals disabled', terminals: [] })
    const { host, root } = await mount(true)
    expect(host.textContent).toContain('Terminals disabled')
    expect(host.querySelector('button')).toBeNull()
    expect(opened).toEqual([])
    act(() => root.unmount())
  })
})

describe('the terminal drawer when a list read fails (issue 681)', () => {
  it('keeps the terminals it has, says so, and reads again on Try Again', async () => {
    http.mockImplementation(async (method: string) => (method === 'GET' ? list('a', 'b', 'c') : {}))
    const { host, root } = await mount()
    const views = () => host.querySelectorAll('.bench-drawer-body > :not(.bench-note):not(.bench-empty)').length
    const before = views()
    expect(opened.length).toBe(3)
    // Closing one tab reads the list again, and that read fails (the dashboard restarting).
    http.mockImplementation(async (method: string) => {
      if (method === 'GET') throw new Error('connection lost')
      return {}
    })
    const close = host.querySelectorAll('.ws-tab-close')
    act(() => (close[close.length - 1] as HTMLElement).click())
    await settle()
    expect(views()).toBe(before - 1) // only the closed one went
    expect(closed).toEqual(['socket-3'])
    expect(host.textContent).toContain('connection lost')
    http.mockImplementation(async () => list('a', 'b'))
    act(() => buttons(host, 'Try Again')[0]!.click())
    await settle()
    expect(host.textContent).not.toContain('connection lost')
    expect(closed).toEqual(['socket-3'])
    act(() => root.unmount())
    expect(tabs(host)).toBe(0)
  })

  it('reads again by itself after a failed first read, but not for an older plugin', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      http.mockRejectedValueOnce(new Error('timed out'))
      const { host, root } = await mount()
      expect(opened.length).toBe(0)
      // Said on the only tab there is, with Try Again.
      expect(host.textContent).toContain('timed out')
      expect(buttons(host, 'Try Again').length).toBe(1)
      http.mockResolvedValue(list('a'))
      act(() => vi.advanceTimersByTime(10_000))
      await settle()
      expect(opened.length).toBe(1)
      act(() => root.unmount())

      http.mockReset()
      http.mockRejectedValue(Object.assign(new Error('Not Found'), { code: 404 }))
      const old = await mount()
      const calls = http.mock.calls.length
      act(() => vi.advanceTimersByTime(30_000))
      await settle()
      expect(http.mock.calls.length).toBe(calls)
      act(() => old.root.unmount())
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('Code terminal controls', () => {
  const control = (host: HTMLElement, name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
  const tabs = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')]
  const panes = (host: HTMLElement) => [...host.querySelectorAll<HTMLElement>('.bench-terminal:not([hidden])')]
  const key = (target: Element, key: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })
    act(() => { target.dispatchEvent(event) })
    return event.defaultPrevented
  }
  async function split(host: HTMLElement, name: string, id: string) {
    http.mockResolvedValueOnce({ terminal: row(id) })
    act(() => control(host, name).click())
    await settle()
  }

  it('renames through the host, retains its socket, and leaves the old name on rejection', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    function edit(value: string) {
      act(() => { tabs(host)[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
      const input = host.querySelector<HTMLInputElement>('input[aria-label=Rename]')!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      return input
    }
    const long = '🪴'.repeat(85)
    http.mockResolvedValueOnce({ terminal: { ...row('one'), title: 'shared' } })
    expect(edit(long).value).toBe('🪴'.repeat(80))
    act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await settle()
    expect(http.mock.calls[1]).toEqual(['POST', '/api/plugins/conduit_push/terminals/rename?profile=dev', { id: 'one', title: '🪴'.repeat(80) }])
    expect(tabs(host)[0]!.textContent).toBe('shared')
    http.mockRejectedValueOnce(new Error('denied'))
    edit('rejected')
    act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await settle()
    expect(host.textContent).toContain('denied')
    key(host.querySelector('input')!, 'Escape')
    expect(tabs(host)[0]!.textContent).toBe('shared')
    expect(opened).toHaveLength(1)
    expect(closed).toHaveLength(0)
    act(() => root.unmount())
  })

  it('keeps a surviving sibling focused, resizes a collapsed split and never opens duplicate clients', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    await split(host, 'Split right', 'two')
    await split(host, 'Split below', 'three')
    expect(panes(host)).toHaveLength(3)
    expect(host.querySelectorAll('[role=separator]')).toHaveLength(2)
    act(() => control(host, 'Zoom pane').click())
    expect(panes(host)).toHaveLength(1)
    act(() => control(host, 'Restore panes').click())
    await split(host, 'New Terminal', 'unrelated')
    act(() => tabs(host)[2]!.click())
    expect(panes(host)).toHaveLength(3)
    act(() => control(host, 'Terminal actions').click())
    act(() => buttons(host, 'End terminal')[0]!.click())
    expect(http.mock.calls.every(call => call[0] !== 'DELETE')).toBe(true)
    http.mockResolvedValueOnce({}).mockResolvedValueOnce(list('one', 'two', 'unrelated'))
    act(() => buttons(host, 'End terminal')[0]!.click())
    await settle()
    expect(http.mock.calls.at(-2)).toEqual(['DELETE', '/api/plugins/conduit_push/terminals?id=three&profile=dev'])
    expect(panes(host)).toHaveLength(2)
    const divider = host.querySelector('[role=separator]')!
    key(divider, 'ArrowRight')
    expect(divider.getAttribute('aria-valuenow')).toBe('55')
    expect(panes(host)[0]!.style.width).toContain('55')
    expect(opened).toHaveLength(4)
    expect(closed).toEqual(['socket-3'])
    act(() => root.unmount())
  })

  it('never redirects an open close or rename to a different pane', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    await split(host, 'Split right', 'two')
    function switchPane(at: number) {
      act(() => { panes(host)[at]!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    }
    act(() => control(host, 'Terminal actions').click())
    act(() => buttons(host, 'End terminal')[0]!.click())
    expect(host.querySelector('[role=alertdialog]')).not.toBeNull()
    switchPane(0)
    expect(host.querySelector('[role=alertdialog]')).toBeNull()
    key(tabs(host)[0]!, 'F2')
    expect(host.querySelector('input[aria-label=Rename]')).not.toBeNull()
    switchPane(1)
    expect(host.querySelector('input')).toBeNull()
    expect(http).toHaveBeenCalledTimes(2)
    expect(closed).toHaveLength(0)
    act(() => root.unmount())
  })

  it('routes native Find locally, leaves shell Ctrl+D alone, and disables shortcuts when hidden', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root, render } = await mount(true)
    const shell = panes(host)[0]!
    const drawer = host.querySelector('.bench-drawer')!
    const find = () => drawer.dispatchEvent(new CustomEvent('terminal-menu', { detail: 'search', cancelable: true }))
    act(() => { expect(find()).toBe(false) })
    expect(host.querySelector('input[type=search]')).not.toBeNull()
    key(host.querySelector('input')!, 'Escape')
    expect(key(shell, 'd', { ctrlKey: true })).toBe(false)
    expect(http).toHaveBeenCalledTimes(1)
    render(true, false, true)
    expect(find()).toBe(true)
    expect(key(shell, 'd', { metaKey: true })).toBe(false)
    render(true)
    http.mockResolvedValueOnce({ terminal: row('two') })
    expect(key(shell, 'd', { metaKey: true })).toBe(true)
    await settle()
    expect(panes(host)).toHaveLength(2)
    act(() => root.unmount())
  })

  const typeInto = (input: HTMLInputElement, value: string) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const submit = (host: HTMLElement) => {
    act(() => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  }

  it('keeps the search query when the search panel closes and reopens', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    const drawer = host.querySelector('.bench-drawer')!
    const find = () => drawer.dispatchEvent(new CustomEvent('terminal-menu', { detail: 'search', cancelable: true }))
    act(() => { find() })
    typeInto(host.querySelector<HTMLInputElement>('input[type=search]')!, 'needle')
    key(host.querySelector('input[type=search]')!, 'Escape')
    expect(host.querySelector('input[type=search]')).toBeNull()
    act(() => { find() })
    expect(host.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('needle')
    act(() => root.unmount())
  })

  it.each(['New Terminal', 'Split right'])('keeps an intervening selection when %s finishes', async name => {
    const create = deferred<{ terminal: ReturnType<typeof row> }>()
    http.mockResolvedValueOnce(list('one', 'two')).mockReturnValueOnce(create.promise)
    const { host, root } = await mount(true)
    act(() => control(host, name).click())
    act(() => tabs(host)[0]!.click())
    key(panes(host)[0]!, 'x')
    await act(async () => { create.resolve({ terminal: row('three') }) })
    await settle()
    expect(tabs(host).map(tab => tab.textContent)).toEqual(['one', 'two', 'three'])
    expect(host.querySelector('[aria-selected=true]')!.textContent).toBe('one')
    expect(panes(host)).toHaveLength(name === 'Split right' ? 2 : 1)
    expect(opened).toHaveLength(3)
    act(() => root.unmount())
  })

  it('keeps typing on the same pane when New Session returns, but selects an uninterrupted start', async () => {
    const create = deferred<{ terminal: ReturnType<typeof row> }>()
    http.mockResolvedValueOnce(list('one')).mockReturnValueOnce(create.promise)
    const { host, root } = await mount(true)
    act(() => tabs(host)[0]!.click())
    act(() => buttons(host, '+ New Session')[0]!.click())
    key(panes(host)[0]!, 'x')
    await act(async () => { create.resolve({ terminal: row('two') }) })
    await settle()
    expect(host.querySelector('[aria-selected=true]')!.textContent).toBe('one')
    await split(host, 'New Terminal', 'three')
    expect(host.querySelector('[aria-selected=true]')!.textContent).toBe('three')
    act(() => root.unmount())
  })

  it('joins a split beside the tab shown when the new shell comes back, not the one at the click', async () => {
    const create = deferred<{ terminal: ReturnType<typeof row> }>()
    http.mockImplementation((method: string) => {
      if (method === 'GET') return Promise.resolve(list('one', 'two'))
      if (method === 'POST') return create.promise
      return Promise.resolve({})
    })
    const { host, root } = await mount(true)
    // The initial active tab is the last one ('two'); split from 'one'.
    act(() => tabs(host)[0]!.click())
    act(() => control(host, 'Split right').click())
    // While the shell is starting, show the other tab.
    act(() => tabs(host)[1]!.click())
    create.resolve({ terminal: row('three') })
    await settle()
    // DOM order follows the list: one, two, three.
    const shown = [...host.querySelectorAll<HTMLElement>('.bench-terminal')].map(el => !el.hasAttribute('hidden'))
    expect(shown).toEqual([false, true, true])
    act(() => root.unmount())
  })

  it('a late rename leaves another tab alone and moves no focus', async () => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const { host, root } = await mount(true)
    const answer = deferred<{ terminal: unknown }>()
    http.mockReturnValueOnce(answer.promise)
    act(() => tabs(host)[0]!.click())
    act(() => { tabs(host)[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    typeInto(host.querySelector<HTMLInputElement>('input[aria-label=Rename]')!, 'renamed')
    submit(host)
    // Picked another tab while the rename was out. (Open rename turns the strip into a group, so no role=tab.)
    act(() => host.querySelector<HTMLButtonElement>('.ws-tab button[title="two"]')!.click())
    await settle()
    focus.mockClear()
    answer.resolve({ terminal: { ...row('one'), title: 'renamed' } })
    await settle()
    expect(tabs(host)[0]!.textContent).toBe('renamed')
    expect(host.querySelector('input[aria-label=Rename]')).toBeNull()
    expect(focus).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('a late rename does not close a new rename form opened on the same tab meanwhile', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    const first = deferred<{ terminal: unknown }>()
    http.mockReturnValueOnce(first.promise)
    act(() => { tabs(host)[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    typeInto(host.querySelector<HTMLInputElement>('input[aria-label=Rename]')!, 'first')
    submit(host)
    // Cancel and open a fresh rename form on the same tab while the first answer is out.
    act(() => { host.querySelector<HTMLButtonElement>('button[aria-label=Cancel]')!.click() })
    act(() => { tabs(host)[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    typeInto(host.querySelector<HTMLInputElement>('input[aria-label=Rename]')!, 'second')
    first.resolve({ terminal: { ...row('one'), title: 'first' } })
    await settle()
    const form = host.querySelector<HTMLInputElement>('input[aria-label=Rename]')
    expect(form).not.toBeNull()
    expect(form!.value).toBe('second')
    http.mockResolvedValueOnce({ terminal: { ...row('one'), title: 'second' } })
    submit(host)
    await settle()
    expect(host.querySelector('input[aria-label=Rename]')).toBeNull()
    expect(tabs(host)[0]!.textContent).toBe('second')
    act(() => root.unmount())
  })

  it('a late rename does not move focus out of a Search panel opened on the same tab meanwhile', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    const answer = deferred<{ terminal: unknown }>()
    http.mockReturnValueOnce(answer.promise)
    act(() => { tabs(host)[0]!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    typeInto(host.querySelector<HTMLInputElement>('input[aria-label=Rename]')!, 'renamed')
    submit(host)
    act(() => control(host, 'Search').click())
    expect(host.querySelector('input[type=search]')).not.toBeNull()
    focus.mockClear()
    answer.resolve({ terminal: { ...row('one'), title: 'renamed' } })
    await settle()
    expect(host.querySelector('input[type=search]')).not.toBeNull()
    expect(focus).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('keeps a confirmed End refusal when its drawer goes away and shows it once on the next drawer', async () => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const first = await mount(true)
    await settle()
    let rejectDelete!: (reason: unknown) => void
    const pendingDelete = new Promise<Record<string, never>>((_, reject) => { rejectDelete = reject })
    http.mockReturnValueOnce(pendingDelete)
    act(() => control(first.host, 'Terminal actions').click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    await settle()
    expect(http.mock.calls.at(-1)).toEqual(['DELETE', '/api/plugins/conduit_push/terminals?id=two&profile=dev'])
    act(() => first.root.unmount())

    // The host refuses while no drawer is up: the refusal is kept for the next one that shows the shell.
    await act(async () => { rejectDelete(new Error('Terminal disabled')) })
    await settle()
    http.mockResolvedValueOnce(list('one', 'two'))
    const second = await mount(true)
    await settle()
    expect(second.host.textContent).toContain('Terminal disabled')
    expect(second.host.textContent).toContain('two')
    expect(tabs(second.host)).toHaveLength(2)
    act(() => second.root.unmount())

    // Shown once: the following drawer lists the shell without the old refusal.
    http.mockResolvedValueOnce(list('two'))
    const third = await mount(true)
    await settle()
    expect(third.host.textContent).not.toContain('Terminal disabled')
    expect(third.host.textContent).toContain('two')
    act(() => third.root.unmount())
  })

  it('leaves a shell whose End is out of a fresh drawer until the host answers', async () => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const first = await mount(true)
    await settle()
    let rejectDelete!: (reason: unknown) => void
    const pendingDelete = new Promise<Record<string, never>>((_, reject) => { rejectDelete = reject })
    http.mockReturnValueOnce(pendingDelete)
    act(() => control(first.host, 'Terminal actions').click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    await settle()
    act(() => first.root.unmount())

    // A fresh drawer lists the shell still (the DELETE is unanswered) but leaves it out until the host answers.
    http.mockResolvedValueOnce(list('one', 'two'))
    opened = []
    const second = await mount(true)
    await settle()
    expect(tabs(second.host)).toHaveLength(1)
    expect(second.host.textContent).not.toContain('two')
    expect((opened as unknown as { id: string }[]).map(query => query.id)).toEqual(['one'])

    // The host refuses: the shell comes back and the refusal is shown once.
    await act(async () => { rejectDelete(new Error('Terminal disabled')) })
    await settle()
    expect(second.host.textContent).toContain('Terminal disabled')
    expect(second.host.textContent).toContain('two')
    expect(tabs(second.host)).toHaveLength(2)
    act(() => second.root.unmount())
  })

  it('drops a shell left out while ending from the drawer that did not ask once the host answers', async () => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const first = await mount(true)
    await settle()
    let resolveDelete!: (value: Record<string, never>) => void
    const pendingDelete = new Promise<Record<string, never>>(resolve => { resolveDelete = resolve })
    http.mockReturnValueOnce(pendingDelete)
    act(() => control(first.host, 'Terminal actions').click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    act(() => buttons(first.host, 'End terminal')[0]!.click())
    await settle()
    act(() => first.root.unmount())

    http.mockResolvedValueOnce(list('one', 'two'))
    opened = []
    const second = await mount(true)
    await settle()
    expect(second.host.textContent).not.toContain('two')
    let resolveRefresh!: (value: ReturnType<typeof list>) => void
    const refresh = new Promise<ReturnType<typeof list>>(done => { resolveRefresh = done })
    http.mockReturnValueOnce(refresh)
    await act(async () => { resolveDelete({}) })
    await settle()
    // Still out while the fresh list read is in flight.
    expect(second.host.textContent).not.toContain('two')
    expect(tabs(second.host)).toHaveLength(1)
    await act(async () => { resolveRefresh(list('one')) })
    await settle()
    expect(second.host.textContent).not.toContain('two')
    expect(tabs(second.host)).toHaveLength(1)
    expect((opened as unknown as { id: string }[]).map(query => query.id)).toEqual(['one'])
    act(() => second.root.unmount())
  })

  it.each([[], [{ ...row('one'), exited: true }], [{ ...row('one'), root: '/elsewhere' }]])(
    'never resumes a missing, exited or wrong-folder session %#', async (...terminals) => {
      http.mockResolvedValueOnce(list('one')).mockResolvedValueOnce({ available: true, terminals })
      const { host, root } = await mount(true)
      key(panes(host)[0]!, 'a')
      expect(buttons(host, 'Resume last terminal')[0]!.disabled).toBe(false)
      act(() => host.querySelector<HTMLButtonElement>('.ws-tab-close')!.click())
      act(() => buttons(host, 'Resume last terminal')[0]!.click())
      await settle()
      expect(panes(host)).toHaveLength(0)
      expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET'])
      expect(opened).toHaveLength(1)
      act(() => root.unmount())
    }
  )

  it.each(['keydown', 'pointerdown', 'paste', 'wheel'])('cancels a pending resume on %s in the already recent pane', async kind => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const { host, root } = await mount(true)
    const selected = () => host.querySelector('[aria-selected=true]')?.textContent
    const active = selected()
    const other = active === 'one' ? 'two' : 'one'
    const shell = panes(host)[0]!
    key(shell, 'a')
    act(() => host.querySelector<HTMLButtonElement>('.terminal-sessions button')!.click())
    const read = deferred<ReturnType<typeof list>>()
    http.mockReturnValueOnce(read.promise)
    act(() => host.querySelector<HTMLButtonElement>(`.session-title[title="${other}"]`)!.click())
    expect(http).toHaveBeenCalledTimes(2)
    if (kind === 'keydown') key(shell, 'b')
    else act(() => { shell.dispatchEvent(new Event(kind, { bubbles: true })) })
    await act(async () => { read.resolve(list('one', 'two')) })
    await settle()
    expect(selected()).toBe(active)
    act(() => root.unmount())
  })

  it('keeps disconnected history and restores only a surviving folder shell across relaunch', async () => {
    const url = 'https://restart.invalid'
    http.mockResolvedValueOnce(list('first', 'second'))
    const one = await mount(true, 0, url)
    act(() => tabs(one.host)[0]!.click())
    act(() => one.root.unmount())
    http.mockResolvedValueOnce(list())
    const empty = await mount(true, 0, url)
    act(() => empty.host.querySelector<HTMLButtonElement>('.terminal-sessions button')!.click())
    expect(empty.host.textContent).toContain('Not connected')
    expect(empty.host.textContent).toContain('first')
    expect(empty.host.querySelector('.session-title')).toBeNull()
    act(() => empty.root.unmount())
    http.mockResolvedValueOnce(list('first', 'second'))
    const back = await mount(true, 0, url)
    expect(back.host.querySelector('[aria-selected=true]')!.textContent).toBe('first')
    expect(http.mock.calls.every(call => call[0] === 'GET')).toBe(true)
    expect(paste).not.toHaveBeenCalled()
    act(() => back.root.unmount())
  })

  it('returns focus to the same shell after closing an inactive tab', async () => {
    http.mockResolvedValueOnce(list('one', 'two'))
    const { host, root } = await mount(true)
    const active = host.querySelector('[aria-selected=true]')!.textContent
    const close = host.querySelector<HTMLButtonElement>('[aria-selected=false] ~ .ws-tab-close')!
    focus.mockClear()
    act(() => { close.focus(); close.click() })
    expect(tabs(host)).toHaveLength(1)
    expect(tabs(host)[0]!.textContent).toBe(active)
    expect(focus).toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('only pastes the named tmux shortcut on demand, without Return', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    liveListeners.forEach(listener => listener({ type: 'open', id: 'socket-1' }))
    key(panes(host)[0]!, 'O', { metaKey: true, shiftKey: true })
    expect(paste).not.toHaveBeenCalled()
    act(() => buttons(host, 'Insert').at(-1)!.click())
    expect(paste.mock.calls).toEqual([['tmux new-session -A -s main']])
    act(() => root.unmount())
  })

  it('inserts via paste only while the original socket is open', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    const shell = panes(host)[0]!
    const emit = (type: 'open') => liveListeners.forEach(listener => listener({ type, id: 'socket-1' }))
    emit('open')
    expect(key(shell, 'O', { metaKey: true, shiftKey: true })).toBe(true)
    act(() => buttons(host, 'Insert')[4]!.click())
    expect(paste.mock.calls).toEqual([['tmux attach -t ']])
    key(shell, 'O', { metaKey: true, shiftKey: true })
    emit('open')
    act(() => buttons(host, 'Insert')[0]!.click())
    expect(paste).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('This terminal is no longer running.')
    act(() => root.unmount())
  })

  it('a middle click on the tab close button closes the tab like the tab itself', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root } = await mount(true)
    const close = host.querySelector<HTMLButtonElement>('.ws-tab-close')!
    const down = new MouseEvent('mousedown', { button: 1, bubbles: true, cancelable: true })
    act(() => { close.dispatchEvent(down) })
    expect(down.defaultPrevented).toBe(true)
    const aux = new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true })
    act(() => { close.dispatchEvent(aux) })
    expect(aux.defaultPrevented).toBe(true)
    expect(host.querySelector('[role=alertdialog]')).toBeNull()
    expect(http).toHaveBeenCalledTimes(1)
    expect(closed).toEqual(['socket-1'])
    http.mockResolvedValueOnce(list('one'))
    key(buttons(host, 'Resume last terminal')[0]!, 'T', { metaKey: true, shiftKey: true })
    await settle()
    expect(opened).toHaveLength(2)
    expect(http.mock.calls.every(call => call[0] === 'GET')).toBe(true)
    act(() => root.unmount())
  })

  it('keeps a shell whose End settles while the first list read is held out of the drawer', async () => {
    let resolveFirst!: (value: ReturnType<typeof list>) => void
    const firstGet = new Promise<ReturnType<typeof list>>(done => { resolveFirst = done })
    http.mockReturnValueOnce(firstGet)
    const { host, root } = await mount(true)
    let resolveDelete!: () => void
    const pendingDelete = new Promise<void>(done => { resolveDelete = done })
    const ending = endTerminal(terminalEndKey(undefined, 'dev', 'two'), () => pendingDelete)
    await act(async () => { await Promise.resolve() })
    http.mockResolvedValueOnce(list('one'))
    opened = []
    await act(async () => { resolveDelete() })
    expect(await ending).toEqual({ ok: true })
    await settle()
    await act(async () => { resolveFirst(list('one', 'two')) })
    await settle()
    expect(host.textContent).not.toContain('two')
    expect(tabs(host)).toHaveLength(1)
    expect((opened as unknown as { id: string }[]).map(query => query.id)).toEqual(['one'])
    act(() => root.unmount())
  })

  it('starts on the shell in another folder after a chat showed the bot’s commands, and shows them when the timeline lands on one', async () => {
    http.mockResolvedValueOnce(list('one'))
    const { host, root, render } = await mount(false, 2)
    const shell = () => host.querySelector('.bench-terminal:not([hidden])')
    expect(shell()).not.toBeNull()
    render(false, false, false, 0)
    expect(shell()).not.toBeNull()
    render(false, false, false, 1)
    expect(shell()).toBeNull()
    act(() => root.unmount())
  })
})
