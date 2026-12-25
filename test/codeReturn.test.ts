// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http } }))
// No layout in happy-dom. Use real xterm clients and their focusable inputs.
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { activate() {} fit() {} dispose() {} } }))

it.each(['tab', 'timeline'])('returns to the chosen Code shell after viewing the bot via %s', async via => {
  http.mockReset().mockResolvedValue({
    available: true, terminals: ['picked', 'newest'].map(id => ({ id, root: '/fixture', title: id, end: 0 }))
  })
  const open = vi.fn(async (_path: string, query: { id: string }) => ({ ok: true, id: 'socket-' + query.id }))
  const close = vi.fn()
  const send = vi.fn()
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'linux', liveOpen: open, liveClose: close, liveSend: send, onLive: () => () => {}
  }
  const path = '../src/renderer/src/components/TerminalDrawer.tsx'
  const { TerminalDrawer } = await import(/* @vite-ignore */ path) as { TerminalDrawer: (props: Record<string, unknown>) => null }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (code: boolean, botTurn = 0) => act(() => root.render(createElement(TerminalDrawer, {
    code, root: '/fixture', profile: 'dev', folded: false, onFold: () => {}, shells: true, steps: [], at: null, botTurn
  })))
  const select = (name: string) => act(() => {
    const tab = [...host.querySelectorAll<HTMLButtonElement>('[role=tab]')].find(el => el.textContent === name)!
    tab.focus()
    tab.click()
  })
  const selected = () => host.querySelector('[role=tab][aria-selected=true]')?.textContent
  const input = () => host.querySelector('.bench-terminal:not([hidden]) textarea')
  try {
    render(true)
    await settle()
    expect(selected()).toBe('newest')
    select('picked')
    const picked = input()
    expect(picked).toBeTruthy()
    const turn = via === 'timeline' ? 1 : 0
    render(false, turn)
    if (!turn) select('Agent’s Commands')
    expect(selected()).toBe('Agent’s Commands')
    expect(input()).toBeNull()
    // Return before the next frame. The old input must regain focus.
    render(true, turn)
    expect(selected()).toBe('picked')
    expect(input()).toBe(picked)
    await act(async () => { await new Promise(resolve => requestAnimationFrame(resolve)) })
    expect(document.activeElement).toBe(picked)

    render(false, turn)
    expect(selected()).toBe('Agent’s Commands')
    select('newest')
    render(true, turn)
    expect(selected()).toBe('newest')
    expect(input()).not.toBe(picked)
    expect(http.mock.calls.map(call => call[0])).toEqual(['GET'])
    expect(open.mock.calls.map(([, query]) => query.id)).toEqual(['picked', 'newest'])
    expect(close).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
