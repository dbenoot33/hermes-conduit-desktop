// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// What the host answers a search with.
let answer: Record<string, unknown> = {}
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (_method: string, path: string) => (new URL(path, 'http://x').pathname.endsWith('/search') ? answer : { entries: [] })
  },
  GatewayError: class extends Error {}
}))

let close = () => {}
beforeEach(() => {
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'linux' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
})
afterEach(() => close())

async function searched(reply: Record<string, unknown>): Promise<HTMLElement> {
  answer = reply
  const path = '../src/renderer/src/components/FilesPanel'
  const { FilesPanel } = (await import(/* @vite-ignore */ path)) as { FilesPanel: never }
  const box = document.createElement('div')
  document.body.append(box)
  const root = createRoot(box)
  close = () => {
    act(() => root.unmount())
    box.remove()
  }
  await act(async () => root.render(createElement(FilesPanel, { root: '/r', refreshKey: 0, onInsertPath: () => {}, onClose: () => {} })))
  const input = await vi.waitFor(() => {
    const found = box.querySelector<HTMLInputElement>('.ws-search input')
    if (!found) throw new Error('no search field yet')
    return found
  })
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'needle')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => new Promise(resolve => setTimeout(resolve, 400)))
  return box.querySelector<HTMLElement>('.ws-tree')!
}

const hit = { names: [{ name: 'needle.txt', path: '/r/needle.txt' }], matches: [] }

it('says that a search which found nothing stopped early', async () => {
  const tree = await searched({ names: [], matches: [], truncated: true })
  expect(tree.textContent).toContain('No Results')
  expect(tree.querySelector('[role=status]')?.textContent).toMatch(/stopped before it reached the whole folder/)
})

it('says so under a list that is only part of what there is', async () => {
  const tree = await searched({ ...hit, truncated: true })
  expect(tree.querySelectorAll('.ws-row')).toHaveLength(1)
  expect(tree.lastElementChild?.textContent).toMatch(/stopped before it reached the whole folder/)
  expect(tree.textContent).not.toContain('No Results')
})

it('adds nothing to a whole search', async () => {
  const none = await searched({ names: [], matches: [], truncated: false })
  expect(none.textContent).toBe('No Results')
  close()
  const one = await searched({ ...hit, truncated: false })
  expect(one.textContent).toBe('needle.txt')
})
