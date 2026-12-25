// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { LiveSocketEvent } from '../src/shared/ipc'
import { settle } from './hookHarness'

const fixture = vi.hoisted(() => ({ terminals: [] as Terminal[] }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ available: true, terminals: ['first', 'second'].map(id => ({ id, root: '/fixture', title: id })) }) }
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    activate(terminal: Terminal) { fixture.terminals.push(terminal) }
    fit() {}
    proposeDimensions() { return { cols: 80, rows: 24 } }
    dispose() {}
  }
}))

it('does not leave an old find highlight on a miss or clear another tab or a manual selection', async () => {
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = await import(/* @vite-ignore */ path) as { TerminalDrawer: (props: Record<string, unknown>) => null }
  const events = new Set<(event: LiveSocketEvent) => void>()
  const sent = vi.fn()
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    liveOpen: async (_path: string, query: { id: string }) => ({ ok: true, id: query.id }),
    liveClose: vi.fn(), liveSend: sent,
    onLive: (fn: (event: LiveSocketEvent) => void) => { events.add(fn); return () => events.delete(fn) }
  }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = (selector: string) => act(() => host.querySelector<HTMLButtonElement>(selector)!.click())
  const tab = (name: string) => click('[role="tab"][title="' + name + '"]')
  const open = () => click('button[aria-label="Search"]')
  const next = () => act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  const search = (value: string) => {
    const input = host.querySelector<HTMLInputElement>('input[type=search]')!
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      set.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  try {
    act(() => root.render(createElement(TerminalDrawer, { code: true, root: '/fixture', profile: 'dev', onFold() {}, folded: false, shells: true, steps: [], at: null, botTurn: 0 })))
    await settle()
    const [first, second] = fixture.terminals
    const seed = (id: string, lead: string) => {
      const bytes = Buffer.from(Array.from({ length: 64 }, (_, i) => i === 6 ? lead + 'needle and manual' : 'line ' + i + ' extra terminal output').join('\r\n'))
      act(() => {
        for (const fn of events) {
          fn({ id, type: 'open' })
          fn({ id, type: 'message', data: JSON.stringify({ type: 'output', b64: bytes.toString('base64'), end: bytes.length }) })
        }
      })
    }
    seed('first', 'A ')
    seed('second', 'BBBB ')
    await vi.waitFor(() => {
      expect(first!.buffer.active.getLine(6)?.translateToString(true)).toBe('A needle and manual')
      expect(second!.buffer.active.getLine(6)?.translateToString(true)).toBe('BBBB needle and manual')
    })
    // Only the visible tab can report a size, after its layout frame.
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
    expect(sent.mock.calls.map(([id]) => id)).toEqual(['second'])
    tab('first')
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
    open()
    search('needle')
    next()
    expect(first!.getSelection()).toBe('needle')
    expect(first!.buffer.active.viewportY).toBe(0)
    expect(second!.getSelection()).toBe('')
    tab('second')
    open()
    expect(host.querySelector<HTMLInputElement>('input[type=search]')?.value).toBe('needle')
    next()
    expect(second!.getSelection()).toBe('needle')
    const secondOffset = second!.buffer.active.viewportY
    search('unfindable')
    next()
    expect(host.querySelector('form [role=status]')?.textContent).toBe('No matches')
    expect(second!.getSelection()).toBe('')
    expect(first!.getSelection()).toBe('needle')
    expect(second!.buffer.active.viewportY).toBe(secondOffset)

    search('needle')
    next()
    expect(second!.getSelection()).toBe('needle')
    act(() => second!.select(16, 6, 6))
    expect(second!.getSelection()).toBe('manual')
    search('unfindable')
    next()
    expect(second!.getSelection()).toBe('manual')
    expect(first!.getSelection()).toBe('needle')

    // Changing tabs remounts Find, but the terminal still owns its old highlight.
    tab('first')
    open()
    expect(host.querySelector<HTMLInputElement>('input[type=search]')?.value).toBe('unfindable')
    next()
    expect(host.querySelector('form [role=status]')?.textContent).toBe('No matches')
    expect(first!.getSelection()).toBe('')
    expect(second!.getSelection()).toBe('manual')

    // A manual selection of the same text and range after closing Find is new.
    search('needle')
    next()
    expect(first!.getSelection()).toBe('needle')
    tab('second')
    act(() => {
      first!.clearSelection()
      first!.select(2, 6, 6)
    })
    tab('first')
    open()
    search('unfindable')
    next()
    expect(first!.getSelection()).toBe('needle')
    expect(second!.getSelection()).toBe('manual')
    expect(sent.mock.calls.map(([id, frame]) => [id, JSON.parse(frame)])).toEqual([
      ['second', { type: 'resize', cols: 80, rows: 24 }],
      ['first', { type: 'resize', cols: 80, rows: 24 }]
    ])
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
