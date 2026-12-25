// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { FunctionComponent } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { settle } from './hookHarness'

// The Live Pages section's gallery and compact list: the choice is kept on this computer, and neither
// draws a page's HTML before it's opened.
const PAGE = { id: 'pantry', title: 'Pantry', description: 'What is left', current: 2, updated_at: 1_790_000_000, version_count: 2 }
let asked: string[] = []

async function show() {
  // By path, as the other component tests do: the tests' typecheck draws no JSX.
  const path = '../src/renderer/src/components/LivePages.tsx'
  const { LivePages } = (await import(/* @vite-ignore */ path)) as { LivePages: FunctionComponent<Record<string, unknown>> }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(LivePages, { connected: true, stores: [{ host: null, profile: 'default' }], served: true, farHosts: [] })))
  await settle()
  const button = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!
  return {
    host,
    layout: () => host.querySelector('.live-pages-list')?.getAttribute('data-layout'),
    button,
    press: (name: string) => act(async () => button(name).click()),
    unmount: () => act(async () => root.unmount())
  }
}

beforeEach(() => {
  asked = []
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: async (_method: string, path: string) => {
      asked.push(path)
      return { ok: true, result: { ok: true, pages: [PAGE] } }
    }
  }
})
afterEach(() => {
  document.body.innerHTML = ''
})

describe('the Live Pages layout', () => {
  it('starts as a gallery, and keeps the list once picked', async () => {
    const first = await show()
    expect(first.host.textContent).toContain('Pantry')
    expect(first.layout()).toBe('gallery')
    expect(first.button('Gallery view').getAttribute('aria-pressed')).toBe('true')
    await first.press('List view')
    expect(first.layout()).toBe('list')
    expect(first.button('List view').getAttribute('aria-pressed')).toBe('true')
    await first.unmount()

    const again = await show()
    expect(again.layout()).toBe('list')
    await again.press('Gallery view')
    await again.unmount()
    const last = await show()
    expect(last.layout()).toBe('gallery')
    await last.unmount()
  })

  it('draws its covers without reading a page', async () => {
    const section = await show()
    expect(section.host.querySelectorAll('.page-cover')).toHaveLength(1)
    expect(section.host.querySelector('iframe')).toBeNull()
    expect(asked.filter(path => path.includes('/html'))).toEqual([])
    await section.unmount()
  })
})
