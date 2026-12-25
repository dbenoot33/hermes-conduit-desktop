// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import type { LiveSocketEvent } from '../src/shared/ipc'
import { settle } from './hookHarness'

const no = () => undefined
const layout = vi.hoisted(() => ({ ready: true, cols: 108, rows: 32, terms: [] as Terminal[] }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ available: true, terminals: ['first', 'second'].map(id => ({ id, title: id, root: '/fixture' })) }) }
}))
// Give real xterm an explicit grid in place of browser layout.
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    private term?: Terminal
    activate(term: Terminal) { this.term = term; layout.terms.push(term) }
    proposeDimensions() { return layout.ready ? { cols: layout.cols, rows: layout.rows } : undefined }
    fit() { if (layout.ready) this.term?.resize(layout.cols, layout.rows) }
    dispose() {}
  }
}))

async function mount(ready = true) {
  layout.ready = ready
  const resizes = new Map<Element, () => void>()
  const Observer = ResizeObserver
  vi.stubGlobal('ResizeObserver', class extends Observer {
    constructor(private fn: ResizeObserverCallback) { super(fn) }
    override observe(node: Element) {
      if (!node.classList.contains('bench-terminal')) return super.observe(node)
      Object.defineProperty(node, 'offsetParent', { configurable: true, value: document.body })
      resizes.set(node, () => this.fn([], this))
    }
  })
  layout.terms = []
  layout.cols = 108
  layout.rows = 32
  const opens: Record<string, string>[] = []
  const sent: [string, string, number, number][] = []
  const listeners = new Set<(event: LiveSocketEvent) => void>()
  const emit = (event: LiveSocketEvent) => act(() => { for (const fn of listeners) fn(event) })
  const open = (id: string) => emit({ type: 'open', id })
  const output = (id: string, text: string, end: number) => emit({
    type: 'message', id, data: JSON.stringify({ type: 'output', b64: Buffer.from(text).toString('base64'), end })
  })
  vi.stubGlobal('conduit', {
    platform: 'linux',
    liveOpen: async (_path: string, query: Record<string, string>) => {
      opens.push(query)
      return { ok: true, id: query.id + opens.length }
    },
    liveClose: no,
    liveSend: (id: string, data: string) => {
      const { type, cols, rows } = JSON.parse(data)
      sent.push([id, type, cols, rows])
    },
    onLive: (fn: (event: LiveSocketEvent) => void) => { listeners.add(fn); return () => listeners.delete(fn) }
  })
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = await import(/* @vite-ignore */ path) as { TerminalDrawer: (props: Record<string, unknown>) => null }
  const kept = '../src/renderer/src/components/KeptPane.tsx'
  const { KeptPane } = await import(/* @vite-ignore */ kept) as { KeptPane: (p: { away: boolean; children: ReactNode }) => null }
  const host = document.createElement('div')
  document.body.append(host)
  const tree = createRoot(host)
  const render = async (away: boolean) => {
    const children = createElement(TerminalDrawer, { code: true, root: '/fixture', profile: 'dev', onFold: no, folded: false, shells: true, steps: [], at: null, botTurn: 0 })
    act(() => tree.render(createElement(KeptPane, { away, children })))
    await settle()
  }
  const frame = () => act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
  const pick = (i: number) => act(() => host.querySelectorAll<HTMLButtonElement>('[role=tab]')[i]!.click())
  await render(false)
  return {
    opens, sent, emit, open, output, render, frame, pick,
    resize: () => act(() => { for (const fn of resizes.values()) fn() }),
    dispose: () => { act(() => tree.unmount()); host.remove(); vi.unstubAllGlobals() }
  }
}

it('only announces fitted sizes for visible tabs and reasserts an unchanged grid on return', async () => {
  const d = await mount()
  try {
    d.open('first1')
    d.open('second2')
    await d.frame()
    expect(d.sent).toEqual([['second2', 'resize', 108, 32]])
    d.sent.length = 0
    d.pick(0)
    d.pick(1)
    await d.frame()
    expect(d.sent).toEqual([['second2', 'resize', 108, 32]])
    d.sent.length = 0
    d.pick(0)
    await d.frame()
    expect(d.sent).toEqual([['first1', 'resize', 108, 32]])
    expect(document.activeElement).toBe(layout.terms[0]!.textarea)
    expect(d.opens.map(q => q.id)).toEqual(['first', 'second'])
  } finally { d.dispose() }
})

it('keeps replay while away and sends only the returning pane’s current grid after reconnect', async () => {
  const d = await mount()
  try {
    d.open('second2')
    await d.frame()
    const term = layout.terms[1]!
    const initial = 'before'
    d.output('second2', initial, initial.length)
    const firstLine = () => term.buffer.active.getLine(0)?.translateToString(true)
    await vi.waitFor(() => expect(firstLine()).toBe(initial))
    await d.render(true)
    d.sent.length = 0
    layout.cols = 92
    layout.rows = 27
    d.resize()
    expect(term.cols).toBe(108)
    d.emit({ type: 'close', id: 'second2', code: 1006, reason: 'fixture' })
    await act(async () => { await vi.waitFor(() => expect(d.opens).toHaveLength(3), { timeout: 3000 }) })
    expect(d.opens[2]).toMatchObject({ id: 'second', profile: 'dev', since: '6' })
    d.open('second3')
    d.output('second3', 'fore after', 12)
    await vi.waitFor(() => expect(firstLine()).toBe('before after'))
    expect(d.sent).toEqual([])
    await d.render(false)
    await d.frame()
    expect(d.sent).toEqual([['second3', 'resize', 92, 27]])
    expect(layout.terms).toHaveLength(2)
    expect(document.activeElement).toBe(term.textarea)
    expect(firstLine()).toBe('before after')
  } finally { d.dispose() }
})

it('waits for real dimensions even when the first measurable grid is the xterm default', async () => {
  const d = await mount(false)
  try {
    d.open('second2')
    await d.frame()
    expect(d.sent).toEqual([])
    layout.ready = true
    layout.cols = 80
    layout.rows = 24
    d.resize()
    d.resize()
    layout.cols = 94
    d.resize()
    layout.rows = 25
    d.resize()
    expect(d.sent).toEqual([
      ['second2', 'resize', 80, 24],
      ['second2', 'resize', 94, 24],
      ['second2', 'resize', 94, 25]
    ])
  } finally { d.dispose() }
})

it('measures the content area inside the padded terminal pane', async () => {
  const d = await mount()
  try {
    const term = layout.terms[1]!
    const pane = term.element!.closest('.bench-terminal')!
    const measured = term.element!.parentElement!
    // FitAddon reads the whole computed size of the immediate parent, including its padding.
    expect(measured).not.toBe(pane)
    expect(measured.parentElement).toBe(pane)
    expect(measured.style.height).toBe('100%')
    d.open('second2')
    await d.frame()
    expect(d.sent).toEqual([['second2', 'resize', 108, 32]])
  } finally { d.dispose() }
})
