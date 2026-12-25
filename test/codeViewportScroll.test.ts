// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { LiveSocketEvent } from '../src/shared/ipc'
import { settle } from './hookHarness'

const fixture = vi.hoisted(() => ({ size: { cols: 80, rows: 24 }, terminals: [] as Terminal[] }))
const no = () => undefined
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ available: true, terminals: [{ id: 'shell', root: '/fixture', title: 'Fixture shell' }] }) }
}))
// Mock only layout dimensions: real xterm handles writes, resizing, scrolling and its mounted DOM.
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    private terminal?: Terminal
    activate(terminal: Terminal) {
      this.terminal = terminal
      fixture.terminals.push(terminal)
    }
    fit() { this.terminal?.resize(fixture.size.cols, fixture.size.rows) }
    dispose() {}
  }
}))

it('keeps the terminal line being read after a tab change, reconnect and height shrink', async () => {
  fixture.size = { cols: 80, rows: 24 }
  fixture.terminals = []
  const draws: Record<string, string>[] = []
  const events = new Set<(event: LiveSocketEvent) => void>()
  const outgoing: Array<{ id: string; data: string }> = []
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    liveOpen: async (_path: string, query: Record<string, string>) => {
      draws.push(query)
      return { ok: true, id: 'socket-' + draws.length }
    },
    liveClose: no,
    liveSend: (id: string, data: string) => outgoing.push({ id, data }),
    onLive: (fn: (event: LiveSocketEvent) => void) => { events.add(fn); return () => events.delete(fn) }
  }
  const emit = (frame: LiveSocketEvent) => act(() => { for (const fn of events) fn(frame) })
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = await import(/* @vite-ignore */ path) as { TerminalDrawer: (props: Record<string, unknown>) => null }
  const kept = '../src/renderer/src/components/KeptPane.tsx'
  const { KeptPane } = await import(/* @vite-ignore */ kept) as { KeptPane: (p: { away: boolean; children: ReactNode }) => null }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const render = async (away: boolean) => {
    const children = createElement(TerminalDrawer, { code: true, root: '/fixture', profile: 'dev', onFold: no, folded: false, shells: true, steps: [], at: null, botTurn: 0 })
    await act(async () => root.render(createElement(KeptPane, { away, children })))
    await settle()
  }
  const output = (id: string, text: string, since = 0) => emit({
    id, type: 'message', data: JSON.stringify({ type: 'output', b64: Buffer.from(text).toString('base64'), end: since + Buffer.byteLength(text) })
  })
  try {
    await render(false)
    expect(fixture.terminals).toHaveLength(1)
    const term = fixture.terminals[0]!
    const markers = vi.spyOn(term, 'registerMarker')
    const top = () => term.buffer.active.getLine(term.buffer.active.viewportY)?.translateToString(true)
    const last = () => term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY)?.translateToString(true)
    const initial = Array.from({ length: 100 }, (_, i) => 'fixture line ' + (i + 1)).join('\r\n')
    emit({ id: 'socket-1', type: 'open' })
    output('socket-1', initial)
    await vi.waitFor(() => expect(last()).toBe('fixture line 100'))
    const page = (dir: 'up' | 'down') => act(() => div.querySelector<HTMLButtonElement>('[aria-label="Scroll ' + dir + '"]')!.click())
    page('up')
    page('up')
    expect(term.buffer.active.viewportY).toBeLessThan(term.buffer.active.baseY)
    const reading = top()
    expect(reading).toMatch(/^fixture line \d+$/)

    await render(true)
    fixture.size = { cols: 80, rows: 8 }
    emit({ id: 'socket-1', type: 'close', code: 1006, reason: 'synthetic disconnect' })
    await vi.waitFor(() => expect(draws).toHaveLength(2), { timeout: 2500 })
    expect(draws[1]).toMatchObject({ id: 'shell', since: String(Buffer.byteLength(initial)) })
    emit({ id: 'socket-2', type: 'open' })
    output('socket-2', '\r\nfixture line 101', Buffer.byteLength(initial))
    await vi.waitFor(() => expect(last()).toBe('fixture line 101'))
    expect(top()).toBe(reading)

    await render(false)
    await vi.waitFor(() => expect(term.rows).toBe(8))
    expect(fixture.terminals).toHaveLength(1)
    expect(top()).toBe(reading)
    expect(outgoing.every(({ data }) => JSON.parse(data).type === 'resize')).toBe(true)
    expect(markers).toHaveBeenCalled()
    expect(markers.mock.results.every(r => r.type === 'return' && r.value.isDisposed)).toBe(true)
    markers.mockClear()

    for (let i = 0; i < 20 && term.buffer.active.viewportY < term.buffer.active.baseY; i++) page('down')
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY)
    fixture.size = { cols: 80, rows: 16 }
    await render(true)
    await render(false)
    await vi.waitFor(() => expect(term.rows).toBe(16))
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY)
    expect(markers).not.toHaveBeenCalled()

    // An alternate-screen program owns its drawing; resizing should not issue scrollback commands.
    output('socket-2', '\x1b[?1049hfullscreen fixture', Buffer.byteLength(initial + '\r\nfixture line 101'))
    await vi.waitFor(() => expect(term.buffer.active.type).toBe('alternate'))
    fixture.size = { cols: 80, rows: 12 }
    await render(true)
    await render(false)
    await vi.waitFor(() => expect(term.rows).toBe(12))
    expect(term.buffer.active.type).toBe('alternate')
    expect(markers).not.toHaveBeenCalled()
    expect(draws).toHaveLength(2)
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})
