// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { TERMINALS_RETRY_MS } from '../src/renderer/src/state/terminals'
import { TERMINAL_MENU_ACTIONS } from '../src/renderer/src/state/terminalMenu'
import { endTerminal, resetTerminalEnds, terminalEndKey } from '../src/renderer/src/state/terminalEnds'

const http = vi.fn()
const write = vi.fn()
const pages = vi.fn()
const shellInput = vi.fn()
const focusTerminal = vi.fn()
type MockTerminal = { buffer: { active: { type: 'normal' | 'alternate' } }; options: { fontSize: number } }
let terminals: MockTerminal[] = []
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  shownHostHttp: (host: string) => (...args: unknown[]) => http(host, ...args)
}))
vi.mock('@xterm/xterm/css/xterm.css', () => ({}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options = { fontSize: 12.5 }
    buffer = { active: { type: 'normal' as 'normal' | 'alternate' } }
    scrollPages(by: number) { pages(by) }
    input(data: string, force?: boolean) { shellInput(data, force) }
    loadAddon() {}
    open() { terminals.push(this) }
    write(data: unknown) { write(data) }
    focus() { focusTerminal() }
    dispose() {}
    onData() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
  }
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }))

const studio = 'https://studio.example'
const air = 'https://air.example'
const hello = new Uint8Array([104, 105])
const open = vi.fn()
const close = vi.fn()
const connected = new Set<(event: unknown) => void>()
const notify = (event: unknown) => connected.forEach(fn => fn(event))
beforeEach(() => {
  resetTerminalEnds()
  http.mockReset()
  write.mockClear()
  pages.mockReset()
  shellInput.mockReset()
  focusTerminal.mockReset()
  terminals = []
  open.mockReset().mockImplementation(async () => ({ ok: true, id: 'socket-' + open.mock.calls.length }))
  close.mockReset()
  connected.clear()
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} disconnect() {} }
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: open,
    liveClose: close,
    liveSend: () => {},
    onLive: (fn: (event: unknown) => void) => { connected.add(fn); return () => connected.delete(fn) }
  }
})

const row = (id: string, root = '/work/engine', exited = false) => ({ id, title: id, root, exited })
const list = (...rows: ReturnType<typeof row>[]) => ({ available: true, terminals: rows })
const click = (scope: HTMLElement, text: string) =>
  act(() => [...scope.querySelectorAll('button')].find(el => el.textContent?.includes(text))!.click())
const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}
async function mount() {
  const path = '../src/renderer/src/components/CodeTerminalResume.tsx'
  const { CodeTerminalResume } = await import(/* @vite-ignore */ path)
  const div = document.createElement('div')
  const root = createRoot(div)
  const leave = vi.fn(() => { root.unmount() })
  const render = async (host = studio, profile = 'dev', connected = true) => {
    act(() => root.render(createElement(CodeTerminalResume, { key: JSON.stringify([host, profile]), host, profile, connected, hostLabel: host === studio ? 'Studio' : 'Air', onBack: leave, backLabel: 'Code' })))
    await settle()
  }
  return { div, root, render, leave }
}
const url = '/api/plugins/conduit_push/terminals'
const socket = url + '/socket'

describe('Code terminal handoff', () => {
  it('opens folder Code without a chat and starts only after an explicit new session click', async () => {
    http.mockResolvedValue(list())
    const { div, root, render } = await mount()
    await render()
    expect(div.textContent).toContain('Sessions')
    click(div, 'New Session')
    const input = div.querySelector('input')!
    const type = (value: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    type('relative')
    act(() => { div.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(http).toHaveBeenCalledTimes(1)
    type('/work/engine')
    act(() => { div.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    await settle()
    expect(http.mock.calls.at(-1)?.slice(0, 3)).toEqual([studio, 'GET', url + '?root=%2Fwork%2Fengine&profile=dev'])
    expect(open).not.toHaveBeenCalled()
    expect(http.mock.calls.every(call => call[1] === 'GET')).toBe(true)
    http.mockResolvedValueOnce({ terminal: row('new') })
    click(div, 'New Session')
    await settle()
    expect(http.mock.calls.at(-1)).toEqual([studio, 'POST', url + '?profile=dev', { root: '/work/engine', cols: 100, rows: 24 }])
    expect(open).toHaveBeenCalledTimes(1)
    expect(shellInput).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('discovers all live folders without opening a shell, then attaches the exact existing id and replays output', async () => {
    http.mockResolvedValue(list(row('other', '/work/web'), row('chosen'), row('ended', '/work/web', true), row('duplicate'), row('duplicate', '/work/web')))
    const { div, render, leave } = await mount()
    await render()
    expect(div.textContent).toContain('Studio · dev')
    expect(div.textContent).toContain('/work/web')
    expect(div.textContent).not.toMatch(/ended|duplicate/)
    expect(open).not.toHaveBeenCalled()
    expect(http.mock.calls).toEqual([[studio, 'GET', url + '?profile=dev', undefined, 8000]])
    click(div, 'chosen')
    await settle()
    expect(open.mock.calls).toEqual([[socket, { id: 'chosen', profile: 'dev', since: '0' }, studio]])
    act(() => notify({ id: 'socket-1', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) }))
    expect(write).toHaveBeenCalledWith(hello)
    click(div, 'Code')
    expect(leave).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledExactlyOnceWith('socket-1')
    expect(http.mock.calls.every((call) => call[1] === 'GET')).toBe(true)
  })

  it('replays same-socket output received before the bridge identifies the connection', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const delayed = deferred<{ ok: true; id: string }>()
    open.mockReturnValueOnce(delayed.promise)
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    act(() => {
      notify({ id: 'wrong', type: 'message', data: JSON.stringify({ type: 'output', b64: 'WA==', end: 1 }) })
      notify({ id: 'correct', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) })
    })
    expect(write).not.toHaveBeenCalled()
    act(() => {
      for (let i = 0; i < 4; i++) {
        const data = JSON.stringify({ type: 'output', b64: btoa('x'.repeat(256 * 1024)), end: 256 * 1024 })
        notify({ id: 'unrelated-' + i, type: 'message', data })
      }
    })
    await act(async () => delayed.resolve({ ok: true, id: 'correct' }))
    expect(write).toHaveBeenCalledExactlyOnceWith(hello)
    expect(close).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it('keeps a healthy socket when other terminals replay during its open, and reconnects only when its own replay was dropped', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const healthy = deferred<{ ok: true; id: string }>()
    open.mockReturnValueOnce(healthy.promise)
    const first = await mount()
    await first.render()
    click(first.div, 'chosen')
    await settle()
    act(() => {
      for (let i = 0; i < 14; i++) {
        notify({ id: 'other-' + i, type: 'message', data: JSON.stringify({ type: 'output', b64: 'WA==', end: 1 }) })
      }
    })
    await act(async () => healthy.resolve({ ok: true, id: 'correct' }))
    expect(close).not.toHaveBeenCalled()
    expect(first.div.textContent).not.toContain('Terminal disconnected.')
    act(() => notify({ id: 'correct', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) }))
    expect(write).toHaveBeenCalledWith(hello)
    act(() => first.root.unmount())

    write.mockClear()
    close.mockReset()
    const lost = deferred<{ ok: true; id: string }>()
    open.mockReturnValueOnce(lost.promise)
    const second = await mount()
    await second.render()
    click(second.div, 'chosen')
    await settle()
    act(() => {
      for (let i = 0; i < 12; i++) {
        notify({ id: 'other-' + i, type: 'message', data: JSON.stringify({ type: 'output', b64: 'WA==', end: 1 }) })
      }
      notify({ id: 'correct', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) })
    })
    await act(async () => lost.resolve({ ok: true, id: 'correct' }))
    expect(close).toHaveBeenCalledExactlyOnceWith('correct')
    expect(second.div.textContent).toContain('Terminal disconnected.')
    expect(write).not.toHaveBeenCalled()
    act(() => second.root.unmount())
  })

  it('pages, zooms and searches the resumed terminal from its own controls and menu shortcuts', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    expect(terminals).toHaveLength(1)
    const button = (label: string) => div.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
    act(() => notify({ id: 'socket-1', type: 'open' }))
    act(() => button('Scroll up').click())
    act(() => button('Scroll down').click())
    expect(pages.mock.calls).toEqual([[-1], [1]])
    expect(shellInput).not.toHaveBeenCalled()

    terminals[0]!.buffer.active.type = 'alternate'
    act(() => button('Scroll up').click())
    expect(shellInput.mock.calls).toEqual([['\x1b[5~', true]])
    expect(pages.mock.calls).toEqual([[-1], [1]])
    // Without a live socket a fullscreen program is left alone; local scrollback still pages.
    act(() => notify({ id: 'socket-1', type: 'close', code: 4401 }))
    act(() => button('Scroll up').click())
    expect(shellInput.mock.calls).toEqual([['\x1b[5~', true]])
    terminals[0]!.buffer.active.type = 'normal'
    act(() => button('Scroll down').click())
    expect(pages.mock.calls).toEqual([[-1], [1], [1]])

    act(() => button('Zoom In').click())
    expect(terminals[0]!.options.fontSize).toBe(13.5)
    const pane = div.querySelector('.code-resume-terminal')!
    act(() => { expect(pane.dispatchEvent(new CustomEvent('terminal-menu', { detail: 'text-normal', cancelable: true }))).toBe(false) })
    expect(terminals[0]!.options.fontSize).toBe(12.5)

    act(() => { expect(pane.dispatchEvent(new CustomEvent('terminal-menu', { detail: 'search', cancelable: true }))).toBe(false) })
    const input = div.querySelector<HTMLInputElement>('input[type=search]')!
    expect(input).not.toBeNull()
    focusTerminal.mockClear()
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(div.querySelector('input[type=search]')).toBeNull()
    expect(focusTerminal).toHaveBeenCalled()
    // Escape closes search while the terminal itself has focus, before xterm sends it to the shell.
    act(() => button('Search').click())
    focusTerminal.mockClear()
    act(() => {
      const key = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      div.querySelector('.bench-terminal')!.dispatchEvent(key)
      expect(key.defaultPrevented).toBe(true)
    })
    expect(div.querySelector('input[type=search]')).toBeNull()
    expect(focusTerminal).toHaveBeenCalled()
    act(() => button('Search').click())
    focusTerminal.mockClear()
    act(() => button('Close').click())
    expect(div.querySelector('input[type=search]')).toBeNull()
    expect(focusTerminal).toHaveBeenCalled()
    // Non-Mac keydown shortcuts are captured before xterm sends them to the shell.
    terminals[0]!.buffer.active.type = 'normal'
    const terminalNode = div.querySelector('.bench-terminal')!
    const chord = (key: string, code = '') => {
      const event = new KeyboardEvent('keydown', { key, code, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
      act(() => { terminalNode.dispatchEvent(event) })
      return event
    }
    const start = terminals[0]!.options.fontSize
    expect(chord('F').defaultPrevented).toBe(true)
    expect(div.querySelector('input[type=search]')).not.toBeNull()
    act(() => div.querySelector('input[type=search]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(div.querySelector('input[type=search]')).toBeNull()
    expect(chord('=', '').defaultPrevented).toBe(true)
    expect(terminals[0]!.options.fontSize).toBe(start + 1)
    expect(chord('0', 'Digit0').defaultPrevented).toBe(true)
    expect(terminals[0]!.options.fontSize).toBe(start)
    expect(chord('f', 'KeyF').defaultPrevented).toBe(true)
    act(() => div.querySelector('input[type=search]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(div.querySelector('input[type=search]')).toBeNull()

    // Reconnect stays beside the open search form when the shell drops.
    act(() => notify({ id: 'socket-1', type: 'close', code: 1006 }))
    expect(div.textContent).toContain('Terminal disconnected.')
    act(() => button('Search').click())
    expect(div.querySelector('input[type=search]')).not.toBeNull()
    expect([...div.querySelectorAll('button')].find(el => el.textContent === 'Reconnect')).toBeTruthy()
    act(() => root.unmount())
  })

  it('takes every action in the shared terminal menu set and leaves the rest to the app', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    const pane = div.querySelector('.code-resume-terminal')!
    const send = (detail: string) => act(() => {
      expect(pane.dispatchEvent(new CustomEvent('terminal-menu', { detail, cancelable: true }))).toBe(false)
    })
    send('text-bigger')
    expect(terminals[0]!.options.fontSize).toBe(13.5)
    send('text-smaller')
    expect(terminals[0]!.options.fontSize).toBe(12.5)
    send('text-bigger')
    send('text-normal')
    expect(terminals[0]!.options.fontSize).toBe(12.5)
    send('search')
    expect(div.querySelector('input[type=search]')).not.toBeNull()
    // Adding an action to the shared set without a handler here fails: the resume screen would swallow it.
    expect([...TERMINAL_MENU_ACTIONS].sort()).toEqual(['search', 'text-bigger', 'text-normal', 'text-smaller'])
    act(() => {
      expect(pane.dispatchEvent(new CustomEvent('terminal-menu', { detail: 'new-chat', cancelable: true }))).toBe(true)
    })
    act(() => root.unmount())
  })

  it('refuses a stale selection that vanished, ended, or changed folders, never substituting another shell', async () => {
    http.mockResolvedValueOnce(list(row('chosen'))).mockResolvedValueOnce(list(row('chosen', '/different'), row('other')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    expect(div.textContent).toContain('That terminal is no longer running.')
    expect(open).not.toHaveBeenCalled()
    expect(http.mock.calls.every(call => call[1] === 'GET')).toBe(true)
    act(() => root.unmount())
  })

  it('keeps a healthy socket through gateway reconnect and reattaches a dropped shell at the last drawn byte when the connection returns', async () => {
    http.mockResolvedValue(list(row('chosen'), row('other')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    act(() => notify({ id: 'socket-1', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) }))
    await render(studio, 'dev', false)
    expect(close).not.toHaveBeenCalled()
    expect(div.textContent).toContain('chosen')
    act(() => notify({ id: 'socket-1', type: 'close', code: 1006 }))
    expect(div.textContent).toContain('Terminal disconnected.')
    expect([...div.querySelectorAll('button')].find(el => el.textContent === 'Reconnect')?.disabled).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    await render(studio, 'dev', true)
    expect(open.mock.calls).toEqual([
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio],
      [socket, { id: 'chosen', profile: 'dev', since: '2' }, studio]
    ])
    expect(terminals).toHaveLength(1)
    expect(div.textContent).not.toContain('Terminal disconnected.')
    expect(http.mock.calls.every(call => call[1] === 'GET' && call[2] === url + '?profile=dev')).toBe(true)
    act(() => root.unmount())
  })

  it('Reconnect opens the same shell again at the last drawn byte without dropping the viewer', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    act(() => notify({ id: 'socket-1', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) }))
    act(() => notify({ id: 'socket-1', type: 'close', code: 1006 }))
    expect(div.textContent).toContain('Terminal disconnected.')
    const reads = http.mock.calls.length
    click(div, 'Reconnect')
    await settle()
    expect(open.mock.calls).toEqual([
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio],
      [socket, { id: 'chosen', profile: 'dev', since: '2' }, studio]
    ])
    expect(http.mock.calls).toHaveLength(reads)
    expect(terminals).toHaveLength(1)
    expect(div.textContent).not.toContain('Terminal disconnected.')
    act(() => root.unmount())
  })

  it('says a shell that ended while away is gone when the reopened socket answers gone', async () => {
    http.mockResolvedValue(list(row('chosen')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    await render(studio, 'dev', false)
    act(() => notify({ id: 'socket-1', type: 'close', code: 1006 }))
    await render(studio, 'dev', true)
    expect(open.mock.calls).toEqual([
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio],
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio]
    ])
    act(() => notify({ id: 'socket-2', type: 'close', code: 4404 }))
    expect(div.textContent).toContain('That terminal is no longer running.')
    expect(div.querySelector('.bench-terminal')).toBeNull()
    act(() => root.unmount())
  })

  it('opens one socket when a new shell is picked after an earlier reconnect', async () => {
    http.mockResolvedValue(list(row('chosen'), row('other')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    act(() => notify({ id: 'socket-1', type: 'close', code: 1006 }))
    click(div, 'Reconnect')
    await settle()
    expect(open).toHaveBeenCalledTimes(2)
    click(div, 'Running terminals')
    await settle()
    click(div, 'other')
    await settle()
    expect(open.mock.calls).toEqual([
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio],
      [socket, { id: 'chosen', profile: 'dev', since: '0' }, studio],
      [socket, { id: 'other', profile: 'dev', since: '0' }, studio]
    ])
    expect(terminals).toHaveLength(2)
    act(() => root.unmount())
  })

  it('switches between bots with the same terminal ID without carrying output or sending mutations', async () => {
    http.mockResolvedValue(list(row('same')))
    const { div, root, render } = await mount()
    await render(studio, 'dev')
    click(div, 'same')
    await settle()
    act(() => notify({ id: 'socket-1', type: 'message', data: JSON.stringify({ type: 'output', b64: 'aGk=', end: 2 }) }))
    expect(write).toHaveBeenCalledWith(hello)
    await render(studio, 'research')
    expect(close).toHaveBeenCalledWith('socket-1')
    expect(open).toHaveBeenCalledTimes(1)
    const oldWrites = write.mock.calls.length
    act(() => notify({ id: 'socket-1', type: 'message', data: JSON.stringify({ type: 'output', b64: 'WA==', end: 3 }) }))
    expect(write.mock.calls.length).toBe(oldWrites)
    click(div, 'same')
    await settle()
    expect(open.mock.calls.at(-1)).toEqual([socket, { id: 'same', profile: 'research', since: '0' }, studio])
    await render(studio, 'dev')
    expect(close).toHaveBeenCalledWith('socket-2')
    expect(open).toHaveBeenCalledTimes(2)
    expect(http.mock.calls.every(call => call[1] === 'GET')).toBe(true)
    expect(shellInput).not.toHaveBeenCalled()
    click(div, 'same')
    await settle()
    expect(open.mock.calls.at(-1)).toEqual([socket, { id: 'same', profile: 'dev', since: '0' }, studio])
    act(() => root.unmount())
  })

  it('ignores late list and attach responses from a dashboard/profile the user left', async () => {
    const late = deferred<ReturnType<typeof list>>()
    http.mockResolvedValueOnce(list(row('chosen'))).mockResolvedValueOnce(list(row('chosen')))
      .mockReturnValueOnce(late.promise).mockResolvedValueOnce(list(row('air-personal')))
    const delayed = deferred<{ ok: true; id: string }>()
    open.mockReturnValueOnce(delayed.promise)
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
    await render(studio, 'research')
    await render(air, 'personal')
    await act(async () => {
      delayed.resolve({ ok: true, id: 'old-socket' })
      late.resolve(list(row('studio-research')))
    })
    expect(div.textContent).toContain('Air · personal')
    expect(div.textContent).toContain('air-personal')
    expect(div.textContent).not.toContain('studio-research')
    expect(open).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledExactlyOnceWith('old-socket')
    expect(http.mock.calls.at(-1)?.slice(0, 3)).toEqual([air, 'GET', url + '?profile=personal'])
    act(() => root.unmount())
  })

  it('reads the list again by itself after a failed read and on reconnect, but not for an older plugin', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      http.mockRejectedValueOnce(new Error('timed out'))
      const { div, root, render } = await mount()
      await render()
      expect(div.textContent).toContain('Couldn’t read the terminals: timed out')
      const retried = deferred<ReturnType<typeof list>>()
      http.mockReturnValueOnce(retried.promise)
      act(() => vi.advanceTimersByTime(TERMINALS_RETRY_MS))
      await settle()
      // A retry keeps the notice until the answer lands instead of flashing Loading.
      expect(div.textContent).toContain('Couldn’t read the terminals: timed out')
      expect(div.textContent).not.toContain('Loading')
      await act(async () => retried.resolve(list(row('chosen'))))
      await settle()
      expect(div.textContent).toContain('chosen')
      expect(div.textContent).not.toContain('timed out')
      act(() => root.unmount())

      // A reconnect while a list is shown reads it again; a shown terminal keeps its own Reconnect.
      http.mockReset()
      http.mockResolvedValueOnce(list(row('one'))).mockResolvedValueOnce(list(row('two')))
      const second = await mount()
      await second.render()
      expect(second.div.textContent).toContain('one')
      await second.render(studio, 'dev', false)
      await second.render(studio, 'dev', true)
      expect(second.div.textContent).toContain('two')
      act(() => second.root.unmount())

      // An older plugin's 404 waits for an update; it does not retry.
      http.mockReset()
      http.mockRejectedValue(Object.assign(new Error('Not Found'), { code: 404 }))
      const old = await mount()
      await old.render()
      const calls = http.mock.calls.length
      act(() => vi.advanceTimersByTime(30_000))
      await settle()
      expect(http.mock.calls.length).toBe(calls)
      expect(old.div.textContent).toContain('Update the CollaborativeIA plugin on this host to open terminals here.')
      act(() => old.root.unmount())
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a shell whose End is out off the resume list until the host answers, then shows its refusal once', async () => {
    const key = terminalEndKey(studio, 'dev', 'chosen')
    let rejectDelete!: (reason: unknown) => void
    const pendingDelete = new Promise<void>((_, reject) => { rejectDelete = reject })
    const ending = endTerminal(key, () => pendingDelete)
    await Promise.resolve()
    http.mockResolvedValueOnce(list(row('chosen'), row('other', '/work/web')))
    const { div, root, render } = await mount()
    await render()
    expect(div.textContent).toContain('other')
    expect(div.textContent).not.toContain('chosen')
    expect(open).not.toHaveBeenCalled()

    // The host refuses while no folder drawer is up: the row returns with the reason once.
    await act(async () => { rejectDelete(new Error('Terminal disabled')) })
    expect(await ending).toEqual({ ok: false, error: 'Terminal disabled' })
    await settle()
    expect(div.textContent).toContain('Terminal disabled')
    expect(div.textContent).toContain('chosen')
    expect(http.mock.calls.filter(call => call[1] === 'GET')).toHaveLength(1)
    act(() => root.unmount())
    http.mockResolvedValueOnce(list(row('chosen')))
    const again = await mount()
    await again.render()
    expect(again.div.textContent).toContain('chosen')
    expect(again.div.textContent).not.toContain('Terminal disabled')
    act(() => again.root.unmount())

    // A kept refusal from an End answered while the page was away is shown on arrival.
    const kept = terminalEndKey(studio, 'dev', 'kept')
    await endTerminal(kept, async () => { throw new Error('Terminal disabled again') })
    http.mockResolvedValueOnce(list(row('kept')))
    const next = await mount()
    await next.render()
    expect(next.div.textContent).toContain('Terminal disabled again')
    expect(next.div.textContent).toContain('kept')
    act(() => next.root.unmount())
  })

  it('keeps a shell hidden after its End succeeds until the refreshed list lands', async () => {
    http.mockResolvedValueOnce(list(row('chosen'), row('other', '/work/web')))
    const { div, root, render } = await mount()
    await render()
    expect(div.textContent).toContain('chosen')
    let resolveEnd!: () => void
    const ending = endTerminal(terminalEndKey(studio, 'dev', 'chosen'), () => new Promise<void>(done => { resolveEnd = done }))
    await act(async () => { await Promise.resolve() })
    expect(div.textContent).not.toContain('chosen')
    let resolveRefresh!: (value: ReturnType<typeof list>) => void
    const refresh = new Promise<ReturnType<typeof list>>(done => { resolveRefresh = done })
    http.mockReturnValueOnce(refresh)
    await act(async () => { resolveEnd() })
    expect(await ending).toEqual({ ok: true })
    await settle()
    expect(div.textContent).not.toContain('chosen')
    await act(async () => { resolveRefresh(list(row('other', '/work/web'))) })
    await settle()
    expect(div.textContent).not.toContain('chosen')
    expect(div.textContent).toContain('other')
    act(() => root.unmount())
  })

  it('keeps a shell whose End settles while the resume list read is held off the list', async () => {
    let resolveFirst!: (value: ReturnType<typeof list>) => void
    const firstGet = new Promise<ReturnType<typeof list>>(done => { resolveFirst = done })
    http.mockReturnValueOnce(firstGet)
    const { div, root, render } = await mount()
    await render()
    let resolveDelete!: () => void
    const ending = endTerminal(terminalEndKey(studio, 'dev', 'two'), () => new Promise<void>(done => { resolveDelete = done }))
    await act(async () => { await Promise.resolve() })
    http.mockResolvedValueOnce(list(row('one')))
    await act(async () => { resolveDelete() })
    expect(await ending).toEqual({ ok: true })
    await settle()
    await act(async () => { resolveFirst(list(row('one'), row('two'))) })
    await settle()
    expect(div.textContent).not.toContain('two')
    expect(div.textContent).toContain('one')
    act(() => root.unmount())
  })

  it('keeps an open resumed terminal when another shell\'s End settles', async () => {
    http.mockResolvedValue(list(row('chosen'), row('other', '/work/web')))
    const { div, root, render } = await mount()
    await render()
    click(div, 'chosen')
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
    const gets = http.mock.calls.filter(call => call[1] === 'GET').length
    await act(async () => { await endTerminal(terminalEndKey(studio, 'dev', 'other'), async () => {}) })
    await settle()
    expect(open).toHaveBeenCalledTimes(1)
    expect(http.mock.calls.filter(call => call[1] === 'GET')).toHaveLength(gets)
    expect(div.textContent).toContain('Running terminals')
    act(() => root.unmount())
  })
})
