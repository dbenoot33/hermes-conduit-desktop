// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

const focus = vi.fn()
const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => http(...args) },
  GatewayError: class extends Error {}
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    loadAddon() {}
    open() {}
    write() {}
    focus() { focus() }
    dispose() {}
    onData() {
      return { dispose() {} }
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
  focus.mockClear()
  http.mockReset()
  opened = []
  closed = []
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  }
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: async (_kind: string, query: string) => {
      opened.push(query)
      return { ok: true, id: `socket-${opened.length}` }
    },
    liveClose: (id: string) => closed.push(id),
    liveSend: () => {},
    onLive: () => () => {}
  }
})

const row = (id: string) => ({ id, root: '/r', title: id, end: 0 })
const list = (...ids: string[]) => ({ available: true, terminals: ids.map(row) })

async function mount(code = false) {
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = (await import(/* @vite-ignore */ path)) as { TerminalDrawer: (props: unknown) => null }
  const panePath = '../src/renderer/src/components/KeptPane.tsx'
  const { KeptPane } = (await import(/* @vite-ignore */ panePath)) as { KeptPane: (props: { away: boolean; children: React.ReactNode }) => null }
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = (code: boolean, folded = false, away = false) => {
    const children = createElement(TerminalDrawer as never, { root: '/r', profile: 'dev', code, onFold: () => {}, folded, shells: true, steps: [], at: null, botTurn: 0 })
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
