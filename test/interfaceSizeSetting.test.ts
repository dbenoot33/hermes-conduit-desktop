// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

// By a path the type check doesn't follow: this folder is checked without JSX.
const path = '../src/renderer/src/components/InterfaceSizeSetting'
const { InterfaceSizeHint, InterfaceSizeSetting } = (await import(/* @vite-ignore */ path)) as { InterfaceSizeHint: () => null; InterfaceSizeSetting: () => null }

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
const listeners = new Set<(size: number) => void>()
const elsewhere = (size: number) => listeners.forEach(listener => listener(size))
const setInterfaceSize = vi.fn(async (size: number) => size)

async function draw(size: number | null) {
  Object.assign(window, {
    conduit: { interfaceSize: async () => size, setInterfaceSize, onInterfaceSize: (listener: typeof elsewhere) => (listeners.add(listener), () => listeners.delete(listener)) }
  })
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(createElement('div', null, createElement(InterfaceSizeSetting), createElement(InterfaceSizeHint))))
  return { host, chosen: () => host.querySelector('[aria-pressed="true"]')?.textContent }
}

afterEach(() => {
  act(() => root?.unmount())
  document.body.innerHTML = ''
  setInterfaceSize.mockClear()
})

describe('Settings › Appearance › Interface size', () => {
  it('shows the size in use, sets the one picked, and follows another window', async () => {
    const { host, chosen } = await draw(1)
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['80%', '90%', '100%', '110%', '125%', '150%'])
    expect(chosen()).toBe('100%')
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === '125%')!.click())
    expect(setInterfaceSize).toHaveBeenCalledWith(1.25)
    expect(chosen()).toBe('125%')
    act(() => elsewhere(0.9))
    expect(chosen()).toBe('90%')
  })

  it('is left out, with the line under Chat text size, where there is no window to size', async () => {
    const { host } = await draw(null)
    expect(host.textContent).toBe('')
  })
})
