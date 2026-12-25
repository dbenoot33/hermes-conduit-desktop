// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import './hookHarness'

let MenuBarSettings: ComponentType
let root: ReturnType<typeof createRoot> | null = null

beforeAll(async () => {
  const path = '../src/renderer/src/components/MenuBarSettings.tsx'
  ;({ MenuBarSettings } = await import(/* @vite-ignore */ path))
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  vi.unstubAllGlobals()
})

async function shown(hidesDock: boolean | null, icon: boolean | null) {
  const conduit = {
    hideDock: async () => hidesDock,
    setHideDock: vi.fn(async (on: boolean) => on),
    menuBarIcon: async () => icon,
    setMenuBarIcon: vi.fn(async (on: boolean) => on)
  }
  vi.stubGlobal('conduit', conduit)
  const element = document.createElement('div')
  root = createRoot(element)
  await act(async () => root!.render(createElement('dl', null, createElement(MenuBarSettings))))
  return { element, conduit, switches: () => [...element.querySelectorAll<HTMLInputElement>('input')] }
}

describe('Settings › Menu Bar on the Mac (desktop issue 2135)', () => {
  it('turns the menu bar icon off, and says how to open Conduit again', async () => {
    const { element, conduit, switches } = await shown(false, true)
    expect(switches().map(input => input.checked)).toEqual([true, false])
    expect(element.textContent).not.toContain('The Dock icon comes back')
    await act(async () => switches()[0].click())
    expect(conduit.setMenuBarIcon).toHaveBeenCalledWith(false)
    expect(element.textContent).toContain('Its Dock icon opens it again.')
    await act(async () => switches()[1].click())
    expect(conduit.setHideDock).toHaveBeenCalledWith(true)
    expect(element.textContent).toContain('CollaborativeIA shows no icon at all')
  })

  it('shows nothing off the Mac', async () => {
    const { element } = await shown(null, null)
    expect(element.textContent).toBe('')
  })
})
