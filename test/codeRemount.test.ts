// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http }, shownHostHttp: () => http }))
// Keep real xterm inputs. Only layout measurement needs a stand-in.
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} fit() {} dispose() {} } }))

const row = (id: string, root = '/fixture') => ({ id, root, title: id, end: 0 })
const list = (...ids: string[]) => ({ available: true, terminals: ids.map(id => row(id)) })
const frame = async () => { await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) }) }

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function drawer(windowChoices = new Map<string, string>(), platform = 'linux') {
  http.mockReset()
  const open = vi.fn(async (_path: string, query: { id: string }, _host: string) => ({ ok: true, id: 'socket-' + query.id }))
  const send = vi.fn()
  type Event = { id: string; type: 'open' | 'close' } | { id: string; type: 'message'; data: string }
  const listeners = new Set<(event: Event) => void>()
  vi.stubGlobal('conduit', {
    platform, liveOpen: open, liveClose: vi.fn(), liveSend: send, onLive: (listener: (event: Event) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = await import(/* @vite-ignore */ path) as { TerminalDrawer: (props: Record<string, unknown>) => null }
  const host = document.createElement('div')
  document.body.append(host)
  const tree = createRoot(host)
  const mount = async (rows: ReturnType<typeof list>, root = '/fixture', profile = 'dev', hostKey = 'https://example.invalid', connection = windowChoices, account?: string) => {
    http.mockResolvedValueOnce(rows)
    act(() => tree.render(createElement(TerminalDrawer, {
      key: JSON.stringify([hostKey, profile, root, account]), account, code: true, root, profile, hostKey, windowChoices: connection,
      folded: false, onFold: () => {}, shells: true, steps: [], at: null, botTurn: 0
    })))
    await settle()
    await frame()
  }
  const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click())
  return {
    tree, mount, click, host, send, open,
    output: (id: string, text: string) => act(() => {
      const data = JSON.stringify({ type: 'output', b64: btoa(text), end: text.length })
      listeners.forEach(listener => listener({ id: 'socket-' + id, type: 'message', data }))
    }),
    emit: (id: string, type: 'open' | 'close') => act(() => {
      listeners.forEach(listener => listener({ id: 'socket-' + id, type }))
    }),
    leave: () => act(() => tree.render(null)),
    selected: () => host.querySelector('[role=tab][aria-selected=true]')?.textContent,
    input: () => host.querySelector('.bench-terminal:not([hidden]) textarea'),
    resume: () => click('button[title^="Resume last terminal"]'),
    dispose: () => { act(() => tree.unmount()); host.remove() }
  }
}

it('restores a still-listed choice after a folder round trip and focuses that input', async () => {
  const d = await drawer()
  try {
    await d.mount(list('chosen', 'later'))
    d.click('[role=tab]')
    expect(d.selected()).toBe('chosen')
    await d.mount(list(), '/elsewhere')
    expect(d.input()).toBeNull()
    await d.mount(list('later', 'chosen', 'newest'))
    expect(d.selected()).toBe('chosen')
    expect(d.input()).toBeTruthy()
    expect(document.activeElement).toBe(d.input())
    expect(d.send).not.toHaveBeenCalled()
  } finally { d.dispose() }
})

it.each(['missing', 'exited', 'other folder', 'duplicate', 'unavailable', 'disabled', 'offline'])(
  'does not substitute a new shell when Resume after remount finds the target %s', async kind => {
    const d = await drawer()
    try {
      await d.mount(list('original'))
      d.click('.ws-tab-close')
      d.leave()
      await d.mount(list('original'))
      expect(d.input()).toBeNull()
      d.open.mockClear()
      const target = row('original')
      const previous = kind === 'unavailable' || kind === 'disabled' ? [target]
        : kind === 'exited' ? [{ ...target, exited: true }]
        : kind === 'other folder' ? [row('original', '/elsewhere')]
        : kind === 'duplicate' ? [target, target] : []
      if (kind === 'offline') http.mockRejectedValueOnce(new Error('offline'))
      else http.mockResolvedValueOnce({ available: kind !== 'unavailable', enabled: kind !== 'disabled', terminals: [...previous, row('replacement')] })
      d.resume()
      await settle()
      await frame()
      expect(d.open).not.toHaveBeenCalled()
      expect(d.input()).toBeNull()
      expect(d.host.querySelector('[role=alert]')).toBeTruthy()

      http.mockResolvedValueOnce(list('original', 'replacement'))
      d.resume()
      await settle()
      await frame()
      expect(d.selected()).toBe('original')
      expect(d.open.mock.calls.map(([, query]) => query.id)).toEqual(['original'])
      expect(document.activeElement).toBe(d.input())
      expect(d.host.querySelector('[role=alert]')).toBeNull()
      expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET', 'GET', 'GET'])
      expect(d.send).not.toHaveBeenCalled()
    } finally { d.dispose() }
  }
)

it.each(['account', 'dashboard', 'profile', 'folder', 'selection'])('ignores an old Resume list after changing %s', async kind => {
  const d = await drawer()
  try {
    await d.mount(list('requested', 'active'))
    d.click('.terminal-sessions button')
    let complete!: (rows: ReturnType<typeof list>) => void
    http.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    d.click('.session-title[title="requested"]')
    expect(http).toHaveBeenCalledTimes(2)
    // A sign-out tears down the whole Shell, even on the same dashboard.
    if (kind === 'account') d.leave()
    if (kind === 'selection') d.click('[role=tab][aria-selected=true]')
    else if (kind === 'folder') await d.mount({ available: true, terminals: [row('active', '/new')] }, '/new')
    else await d.mount(list('active'), '/fixture', kind === 'profile' ? 'qa' : 'dev',
      kind === 'dashboard' ? 'https://other.invalid' : undefined)
    const active = d.input()
    d.open.mockClear()
    await act(async () => complete(list('requested', 'replacement')))
    await frame()
    expect(d.open).not.toHaveBeenCalled()
    expect(d.selected()).toBe('active')
    expect(d.input()).toBe(active)
    expect(d.send).not.toHaveBeenCalled()
  } finally { d.dispose() }
})

it('keeps each window’s own selection when a folder remounts after another window picked a tab', async () => {
  const a = await drawer()
  const b = await drawer()
  try {
    await a.mount(list('a', 'b', 'newest'))
    a.click('[role=tab]')
    expect(a.selected()).toBe('a')
    a.leave()
    await b.mount(list('a', 'b', 'newest'))
    act(() => b.host.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click())
    expect(b.selected()).toBe('b')
    await a.mount(list('a', 'b', 'newest'))
    expect(a.selected()).toBe('a')
    expect(document.activeElement).toBe(a.input())
    expect(b.selected()).toBe('b')

    // A different scope cannot inherit the window override.
    a.leave()
    await a.mount(list('a', 'b', 'newest'), '/fixture', 'other')
    expect(a.selected()).toBe('newest')
    await a.mount(list('a', 'b', 'newest'), '/fixture', 'dev', 'https://other.invalid')
    expect(a.selected()).toBe('newest')
    await a.mount({ available: true, terminals: ['a', 'b', 'newest'].map(id => row(id, '/other')) }, '/other')
    expect(a.selected()).toBe('newest')
    a.leave()
    await a.mount(list('b', 'newest'))
    expect(a.selected()).not.toBe('a')
    expect(b.send).not.toHaveBeenCalled()
  } finally { a.dispose(); b.dispose() }
})

it.each(['unavailable', 'disabled'])('ignores leftover rows when returning to a terminal service that is %s', async kind => {
  const d = await drawer()
  try {
    await d.mount(list('chosen', 'newest'))
    d.click('[role=tab]')
    d.leave()
    d.open.mockClear()
    const stale = { ...list('chosen', 'newest'), available: kind !== 'unavailable', enabled: kind !== 'disabled' }
    await d.mount(stale)
    expect(d.open).not.toHaveBeenCalled()
    expect(d.input()).toBeNull()
  } finally { d.dispose() }
})

it('discards a late Resume before it can change the next visit to the same folder', async () => {
  const d = await drawer()
  try {
    await d.mount(list('old', 'wanted', 'newest'))
    act(() => d.host.querySelectorAll<HTMLButtonElement>('[role=tab]')[1].click())
    d.click('.terminal-sessions button')
    let complete!: (rows: ReturnType<typeof list>) => void
    http.mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
    d.click('.session-title[title="old"]')
    d.leave()
    await act(async () => complete(list('old', 'wanted')))
    await d.mount(list('old', 'wanted', 'newest'))
    expect(d.selected()).toBe('wanted')
    expect(document.activeElement).toBe(d.input())
    expect(d.send).not.toHaveBeenCalled()
  } finally { d.dispose() }
})

it.each(['pin', 'hide', 'close'])('a tab visit in an older window preserves another window’s %s after remount', async action => {
  const a = await drawer()
  const b = await drawer()
  try {
    const rows = list('saved', 'visited', 'other')
    await a.mount(rows)
    await b.mount(rows)
    if (action === 'close') a.click('.ws-tab-close')
    else {
      a.click('.terminal-sessions button')
      const group = a.host.querySelector('.session-title[title="saved"]')!.parentElement!
      const label = action === 'pin' ? 'Pin' : 'Hide terminal'
      act(() => [...group.querySelectorAll('button')].find(button => button.textContent === label)!.click())
    }
    a.leave()
    // This window already had its own views. Visiting one must not undo a
    // preference saved in the other or close any viewer under the user.
    act(() => b.host.querySelectorAll<HTMLButtonElement>('[role=tab]')[1]!.click())
    expect(b.selected()).toBe('visited')
    expect(b.host.querySelectorAll('[role=tab]')).toHaveLength(3)
    b.leave()
    b.open.mockClear()
    await b.mount(rows)
    expect(b.open.mock.calls.map(([, query]) => query.id)).toEqual(
      action === 'pin' ? ['saved', 'visited', 'other'] : ['visited', 'other'])
    b.click('.terminal-sessions button')
    const group = b.host.querySelector('.session-title[title="saved"]')!.parentElement!
    expect(group.textContent).toContain(action === 'pin' ? 'Unpin' : action === 'hide' ? 'Restore terminal' : 'Reopen')
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET', 'GET'])
    expect(b.send).not.toHaveBeenCalled()
  } finally { a.dispose(); b.dispose() }
})

function attachField(d: Awaited<ReturnType<typeof drawer>>) {
  d.click('button[title^="Sessions"]')
  const group = d.host.querySelector<HTMLElement>('[role=group][aria-label="Attach to an existing tmux session"]')!
  const field = group.querySelector('textarea')!
  const type = (name: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, name)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const button = () => [...group.querySelectorAll('button')].find(b => b.textContent === 'Insert')
  return { type, button, group }
}

it('previews the exact existing name and pastes once into the selected xterm without Return', async () => {
  const d = await drawer()
  try {
    await d.mount(list('other', 'chosen'))
    d.emit('other', 'open')
    d.emit('chosen', 'open')
    d.send.mockClear()
    const a = attachField(d)
    for (const value of ['build\nother', 'x'.repeat(65), '', 'build*', 'a:b']) {
      a.type(value)
      expect(a.button()).toBeUndefined()
    }
    a.type('Build_7')
    const command = "tmux -N attach-session -t '=Build_7'"
    expect(a.group.querySelector('code')?.textContent).toBe(command)
    expect(d.send).not.toHaveBeenCalled()
    act(() => a.button()!.click())
    expect(d.send.mock.calls.map(([id, data]) => [id, JSON.parse(data)])).toEqual([
      ['socket-chosen', { type: 'input', data: command }]
    ])
    expect(d.open).toHaveBeenCalledTimes(2)
    expect(http).toHaveBeenCalledTimes(1)
  } finally { d.dispose() }
})

it.each(['socket', 'sign-in', 'folder', 'dashboard', 'profile', 'selection'])(
  'refuses a pending exact attach after a change of %s', async change => {
    const d = await drawer()
    try {
      await d.mount(list('other', 'chosen'))
      d.emit('other', 'open')
      d.emit('chosen', 'open')
      const a = attachField(d)
      a.type('Build_7')
      const button = a.button()!
      expect(button.disabled).toBe(false)
      if (change === 'socket') d.emit('chosen', 'open')
      if (change === 'selection') d.click('[role=tab]')
      if (change === 'sign-in') await d.mount(list('other', 'chosen'), undefined, undefined, undefined, new Map())
      if (change === 'folder') await d.mount(list('chosen'), '/new')
      if (change === 'profile') await d.mount(list('chosen'), undefined, 'work')
      if (change === 'dashboard') await d.mount(list('chosen'), undefined, 'dev', 'https://other.invalid')
      d.send.mockClear()
      act(() => button.click())
      expect(d.send).not.toHaveBeenCalled()
    } finally { d.dispose() }
  }
)

it('binds tmux Insert to the current connection when opening a folder without a chat', async () => {
  const d = await drawer()
  const modulePath = '../src/renderer/src/components/CodeTerminalResume.tsx'
  const { CodeTerminalResume } = await import(/* @vite-ignore */ modulePath)
  const show = (windowChoices: Map<string, string> | undefined) => act(() => d.tree.render(createElement(CodeTerminalResume, {
    host: 'https://example.invalid', profile: 'dev', hostLabel: 'Fixture', backLabel: 'Code', onBack: vi.fn(),
    connected: !!windowChoices, windowChoices
  })))
  try {
    http.mockResolvedValueOnce(list('other', 'chosen')).mockResolvedValueOnce(list('other', 'chosen'))
    show(new Map())
    await settle()
    d.click('.code-resume-list > button')
    const path = d.host.querySelector<HTMLInputElement>('.code-resume-list form input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(path, '/fixture')
      path.dispatchEvent(new Event('input', { bubbles: true }))
    })
    d.click('.code-resume-list form button')
    await settle()
    await frame()
    d.emit('other', 'open')
    d.emit('chosen', 'open')
    d.send.mockClear()
    const insert = () => {
      const a = attachField(d)
      a.type('Build_7')
      return a.button()!
    }
    const first = insert()
    expect(first.disabled).toBe(false)
    expect(d.send).not.toHaveBeenCalled()
    act(() => first.click())
    expect(d.send.mock.calls.map(([id, data]) => [id, JSON.parse(data)])).toEqual([
      ['socket-chosen', { type: 'input', data: "tmux -N attach-session -t '=Build_7'" }]
    ])
    const stale = insert()
    show(new Map())
    act(() => stale.click())
    d.click('button[title^="Sessions"]')
    const oldSocket = insert()
    act(() => oldSocket.click())
    expect(d.send).toHaveBeenCalledTimes(1)
    expect(d.open).toHaveBeenCalledTimes(2)
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET'])
  } finally { d.dispose() }
})

it('keeps input on the shortcut target when an earlier Resume returns late', async () => {
  const d = await drawer()
  try {
    const rows = list('other', 'chosen')
    await d.mount(rows)
    d.emit('other', 'open')
    d.emit('chosen', 'open')
    d.send.mockClear()
    d.click('.terminal-sessions button')
    let complete!: () => void
    http.mockReturnValueOnce(new Promise(resolve => { complete = () => resolve(rows) }))
    d.click('.session-title[title="other"]')
    const input = d.input()
    const a = attachField(d)
    a.type('Build_7')
    act(() => a.button()!.click())
    await act(async () => complete())
    await frame()
    expect(d.selected()).toBe('chosen')
    expect(document.activeElement).toBe(input)
    expect(d.send.mock.calls.map(([id, data]) => [id, JSON.parse(data)])).toEqual([
      ['socket-chosen', { type: 'input', data: "tmux -N attach-session -t '=Build_7'" }]
    ])
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET'])
    expect(d.open).toHaveBeenCalledTimes(2)
  } finally { d.dispose() }
})

it('focuses the newly visible input on activation and leaves arrow navigation on the tabs', async () => {
  const d = await drawer()
  try {
    await d.mount(list('first', 'second'))
    const [first, second] = d.host.querySelectorAll<HTMLButtonElement>('[role=tab]')
    const input = d.host.querySelector<HTMLTextAreaElement>('.bench-terminal[hidden] textarea')!
    const focusWhileVisible: boolean[] = []
    input.addEventListener('focus', () => focusWhileVisible.push(!input.closest('[hidden]')))
    act(() => { first.focus(); first.click() })
    expect(d.selected()).toBe('first')
    expect(focusWhileVisible).toEqual([true])
    expect(document.activeElement).toBe(input)
    act(() => {
      first.focus()
      first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    await frame()
    expect(d.selected()).toBe('second')
    expect(document.activeElement).toBe(second)
    expect(d.open).toHaveBeenCalledTimes(2)
    expect(d.send).not.toHaveBeenCalled()
  } finally { d.dispose() }
})

it('keeps an unsaved shortcut in this connection and lets Resume work with Sessions dismissed', async () => {
  const d = await drawer(new Map(), 'darwin')
  const toggle = () => d.click('button[title^="Sessions"]')
  const key = (key: string, modifiers: KeyboardEventInit = {}) => act(() => {
    d.host.querySelector('.bench-drawer')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...modifiers }))
  })
  const field = () => d.host.querySelector<HTMLTextAreaElement>('.session-list form textarea')
  try {
    await d.mount(list('one', 'two'))
    d.click('[role=tab]')
    toggle()
    act(() => { [...d.host.querySelectorAll('button')].find(b => b.textContent?.trim() === '+ Add')!.click() })
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), 'tmux ls')
      field()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    key('o', { metaKey: true, shiftKey: true })
    expect(field()?.value).toBe('tmux ls')
    key('t', { metaKey: true, shiftKey: true })
    expect(http).toHaveBeenCalledTimes(1)
    act(() => { d.input()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })) })
    expect(field()).toBeNull()
    http.mockResolvedValueOnce(list('one', 'two'))
    key('t', { metaKey: true, shiftKey: true })
    await settle()
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'GET'])
    toggle()
    expect(field()?.value).toBe('tmux ls')
    expect(localStorage.getItem('conduit.codeShortcuts')).toBeNull()
    toggle()
    await d.mount(list('one', 'two'), undefined, undefined, undefined, new Map())
    toggle()
    expect(field()).toBeNull()
    expect(d.send.mock.calls.filter(([, data]) => JSON.parse(data).type === 'input')).toEqual([])
  } finally { d.dispose() }
})

it('keeps shortcuts saved by another Code window and refuses a stale edit or delete', async () => {
  const a = await drawer()
  const b = await drawer()
  const open = (d: typeof a) => d.click('button[title^="Sessions"]')
  const press = (d: typeof a, name: string) => act(() => {
    const control = [...d.host.querySelectorAll('button')].find(button => button.textContent?.trim() === name)!
    control.click()
  })
  const draft = (d: typeof a, label: string, action = '+ Add') => {
    press(d, action)
    act(() => {
      for (const input of d.host.querySelectorAll('.session-list form input, .session-list form textarea')) {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, label)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
  }
  const commands = (d: typeof a) => [...d.host.querySelectorAll('.session-custom code')].map(el => el.textContent)
  try {
    await a.mount(list('one'))
    await b.mount(list('one'))
    open(a)
    open(b)
    draft(a, 'alpha')
    draft(b, 'bravo')
    press(a, 'Save')
    press(b, 'Save')
    expect(commands(b)).toEqual(['alpha', 'bravo'])
    open(a)
    open(a)
    expect(commands(a)).toEqual(['alpha', 'bravo'])

    draft(a, 'newer', 'Edit')
    draft(b, 'older', 'Edit')
    open(b)
    press(a, 'Save')
    open(b)
    expect(commands(b)).toEqual(['newer', 'bravo'])
    expect(b.host.querySelector<HTMLTextAreaElement>('form textarea')?.value).toBe('older')
    press(b, 'Save')
    expect(b.host.querySelector<HTMLTextAreaElement>('form textarea')?.value).toBe('older')
    expect(b.host.querySelector('[role=status]')?.textContent).toContain('changed')
    press(b, 'Save')
    press(b, 'Cancel')
    expect(commands(b)).toEqual(['newer', 'bravo'])

    press(a, 'Delete')
    press(b, 'Delete')
    expect(commands(b)).toEqual(['bravo'])
    b.leave()
    await b.mount(list('one'))
    open(b)
    expect(commands(b)).toEqual(['bravo'])
    expect(b.send.mock.calls.filter(([, data]) => JSON.parse(data).type === 'input')).toEqual([])
  } finally {
    a.dispose()
    b.dispose()
  }
})

it('opens, keeps and resumes shells in a folder the host names by its real path', async () => {
  const d = await drawer()
  const real = (id: string) => row(id, '/data/fixture')
  try {
    // Asked for /fixture, a link to /data/fixture.
    await d.mount({ available: true, terminals: [] })
    http.mockResolvedValueOnce({ terminal: real('first') })
    d.click('.terminal-tools button:nth-child(2)')
    await settle()
    expect(d.host.querySelector('[role=alert]')).toBeNull()
    expect(d.selected()).toBe('first')
    d.leave()
    await d.mount({ available: true, terminals: [real('first'), real('second')] })
    expect(d.selected()).toBe('first')
    d.click('.ws-tab-close')
    http.mockResolvedValueOnce({ available: true, terminals: [real('first'), real('second')] })
    d.resume()
    await settle()
    expect(d.selected()).toBe('first')
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET', 'POST', 'GET', 'GET'])
  } finally { d.dispose() }
})

it('keeps the window’s shells and Insert through a reconnect, and starts over on another sign-in', async () => {
  const { useWindowChoices } = await import('../src/renderer/src/state/terminalSessions')
  const status = { phase: 'open', url: 'https://example.invalid', username: 'one', method: 'password', hosts: [] as unknown[] }
  const h = renderHook((now: typeof status) => useWindowChoices(now), status)
  const first = h.result()
  first.set('folder', 'shell')
  // The dashboard drops and returns, says it's ready, and is renamed.
  for (const phase of ['reconnecting', 'connecting', 'open', 'open']) h.rerender({ ...status, phase, hosts: [{}] })
  expect(h.result()).toBe(first)
  h.rerender({ ...status, username: 'two' })
  expect(h.result()).not.toBe(first)
  expect(h.result().size).toBe(0)
  h.unmount()
})

it('keeps each account’s pins and commands apart on one dashboard', async () => {
  const { readShortcuts, saveShortcut, recentFolders } = await import('../src/renderer/src/state/terminalSessions')
  const { terminalScope } = await import('../src/renderer/src/state/terminalPanes')
  const host = 'https://example.invalid'
  const d = await drawer()
  const as = (account: string) => d.mount(list('one', 'two'), undefined, undefined, undefined, new Map(), account)
  const commands = () => {
    d.click('button[title^="Sessions"]')
    return [...d.host.querySelectorAll('.session-custom code')].map(el => el.textContent)
  }
  try {
    saveShortcut(terminalScope(host, 'dev', '/fixture', 'alice'), [], 0, { label: 'Build', command: 'make' })
    await as('alice')
    d.click('[role=tab]')
    expect(commands()).toEqual(['make'])
    await as('bob')
    expect(d.selected()).toBe('two')
    expect(commands()).toEqual([])
    expect(recentFolders(host, 'dev', 'alice')).toEqual(['/fixture'])
    expect(recentFolders(host, 'dev', 'bob')).toEqual([])
    await as('alice')
    expect(d.selected()).toBe('one')
    expect(commands()).toEqual(['make'])
    expect(readShortcuts(terminalScope(host, 'dev', '/fixture'))).toEqual([])
  } finally { d.dispose() }
})

it('refuses a whole oversized paste in the selected xterm and keeps typing on that socket', async () => {
  const d = await drawer()
  try {
    await d.mount(list('other', 'chosen'))
    d.emit('other', 'open')
    d.emit('chosen', 'open')
    d.send.mockClear()
    const input = d.input()!
    const paste = (text: string) => act(() => {
      const event = Object.assign(new Event('paste', { bubbles: true }), { clipboardData: { getData: () => text } })
      input.dispatchEvent(event)
    })
    // Both limits matter: the second paste fits in bytes but JSON escapes each control.
    paste('x'.repeat(100_000))
    expect(d.send.mock.calls.length).toBe(0)
    expect(d.host.querySelector('[role=alert]')?.textContent).toBe('Paste too large. Try a smaller selection.')
    expect(document.activeElement).toBe(input)
    act(() => { input.dispatchEvent(new InputEvent('input', { data: 'k', inputType: 'insertText' })) })
    expect(d.send.mock.calls).toEqual([['socket-chosen', JSON.stringify({ type: 'input', data: 'k' })]])
    expect(d.host.querySelector('[role=alert]')).toBeNull()

    d.send.mockClear()
    paste('\x01'.repeat(22000))
    expect(d.send.mock.calls.length).toBe(0)
    expect(d.host.querySelector('[role=alert]')).toBeTruthy()
    // xterm reads output on a later timer; its report shows that bracketed paste is on.
    // The report leaves the notice up, and a second refused paste gets a notice of its own.
    const notice = d.host.querySelector('[role=alert]')
    d.output('chosen', '\x1b[?2004h\x1b[5n')
    await vi.waitFor(() => expect(d.send.mock.calls).toEqual([['socket-chosen', JSON.stringify({ type: 'input', data: '\x1b[0n' })]]), { timeout: 5000 })
    await frame()
    expect(d.host.querySelector('[role=alert]') === notice).toBe(true)
    paste('x'.repeat(100_000))
    expect(d.host.querySelector('[role=alert]')).toBeTruthy()
    expect(d.host.querySelector('[role=alert]') === notice).toBe(false)
    d.send.mockClear()
    paste('a\r\nb')
    expect(d.host.querySelector('[role=alert]')).toBeNull()
    expect(JSON.parse(d.send.mock.calls[0][1]).data).toBe('\x1b[200~a\rb\x1b[201~')
    d.send.mockClear()
    const fits = 'x'.repeat(65536 - 12)
    paste(fits + 'x')
    expect(d.send.mock.calls.length).toBe(0)
    expect(d.host.querySelector('[role=alert]')).toBeTruthy()
    paste(fits)
    expect(d.send.mock.calls).toEqual([['socket-chosen', JSON.stringify({ type: 'input', data: '\x1b[200~' + fits + '\x1b[201~' })]])
    expect(d.open).toHaveBeenCalledTimes(2)
  } finally { d.dispose() }
})
