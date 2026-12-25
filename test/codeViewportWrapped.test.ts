// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { LiveSocketEvent } from '../src/shared/ipc'
import { settle } from './hookHarness'

const size = vi.hoisted(() => ({ cols: 32, rows: 24 }))
const no = () => undefined
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    private term?: Terminal
    activate(term: Terminal) { this.term = term }
    fit() { this.term?.resize(size.cols, size.rows) }
    dispose() {}
  }
}))

it('keeps the same wrapped logical line when the terminal grows wider', async () => {
  size.cols = 32
  const events = new Set<(event: LiveSocketEvent) => void>()
  const opened = vi.fn(async () => ({ ok: true, id: 'synthetic' }))
  const sent = vi.fn<(id: string, data: string) => void>()
  ;(window as unknown as { conduit: unknown }).conduit = {
    liveOpen: opened, liveClose: no, liveSend: sent,
    onLive: (fn: (event: LiveSocketEvent) => void) => { events.add(fn); return () => events.delete(fn) }
  }
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalView } = await import(/* @vite-ignore */ path) as { TerminalView: (props: Record<string, unknown>) => null }
  const scroll = '../src/renderer/src/components/TerminalScrollButtons.tsx'
  const { TerminalScrollButtons } = await import(/* @vite-ignore */ scroll) as { TerminalScrollButtons: (props: Record<string, unknown>) => null }
  const kept = '../src/renderer/src/components/KeptPane.tsx'
  const { KeptPane } = await import(/* @vite-ignore */ kept) as { KeptPane: (p: { away: boolean; children: ReactNode }) => null }
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const clients = new Map<string, Terminal>()
  const row = { id: 'fixture', root: '/fixture', title: 'Fixture', exited: false, exitCode: null, end: 0 }
  const render = async (away: boolean) => {
    const terminal = createElement(TerminalView, { code: true, row, shown: true, focused: true, clients, font: 12.5, onFocus: no, onEnded: no, onGone: no, onLive: no })
    const tools = createElement(TerminalScrollButtons, { active: row.id, clients, exited: false, connected: () => true })
    await act(async () => root.render(createElement(KeptPane, { away, children: createElement('section', null, tools, terminal) })))
    await settle()
  }
  try {
    await render(false)
    const term = clients.get(row.id)!
    const markers = vi.spyOn(term, 'registerMarker')
    await vi.waitFor(() => expect(term.cols).toBe(32))
    const payload = Array.from({ length: 100 }, (_, i) =>
      'fixture line ' + String(i + 1).padStart(3, '0') + '  ' + 'abcdefghij'.repeat(7)
    ).join('\r\n')
    await act(async () => {
      for (const fn of events) {
        fn({ id: 'synthetic', type: 'open' })
        fn({ id: 'synthetic', type: 'message', data: JSON.stringify({ type: 'output', b64: Buffer.from(payload).toString('base64'), end: Buffer.byteLength(payload) }) })
      }
    })
    await vi.waitFor(() => expect(term.buffer.active.baseY).toBeGreaterThan(250))
    const top = () => term.buffer.active.getLine(term.buffer.active.viewportY)
    const logicalTop = () => {
      const b = term.buffer.active
      let line = b.viewportY
      while (line > 0 && b.getLine(line)?.isWrapped) line--
      return b.getLine(line)?.translateToString(true).match(/^fixture line \d{3}/)?.[0]
    }
    const page = (dir: 'up' | 'down') => act(() => div.querySelector<HTMLButtonElement>('[aria-label="Scroll ' + dir + '"]')!.click())
    for (let i = 0; i < 4; i++) page('up')
    expect(top()?.isWrapped).toBe(true)
    const reading = logicalTop()
    expect(reading).toMatch(/^fixture line \d{3}$/)
    expect(term.buffer.active.viewportY).toBeLessThan(term.buffer.active.baseY)

    await render(true)
    size.cols = 96
    await render(false)
    await vi.waitFor(() => expect(term.cols).toBe(96))
    const b = term.buffer.active
    // This line really can be the top row after widening; the screen is not clamped to its live edge.
    expect(Array.from({ length: b.baseY + 1 }, (_, i) => b.getLine(i)?.translateToString(true))
      .some(text => text?.startsWith(reading + '  '))).toBe(true)
    expect(logicalTop()).toBe(reading)

    await render(true)
    size.cols = 32
    await render(false)
    await vi.waitFor(() => expect(term.cols).toBe(32))
    expect(logicalTop()).toBe(reading)
    expect(markers.mock.results.length).toBeGreaterThanOrEqual(2)
    expect(markers.mock.results.every(r => r.type === 'return' && r.value.isDisposed)).toBe(true)
    markers.mockClear()

    for (let i = 0; i < 15 && term.buffer.active.viewportY < term.buffer.active.baseY; i++) page('down')
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY)
    await render(true)
    size.cols = 96
    await render(false)
    await vi.waitFor(() => expect(term.cols).toBe(96))
    expect(term.buffer.active.viewportY).toBe(term.buffer.active.baseY)
    expect(markers).not.toHaveBeenCalled()
    expect(opened).toHaveBeenCalledTimes(1)
    expect(sent.mock.calls.every(([, data]) => JSON.parse(data).type === 'resize')).toBe(true)
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})
