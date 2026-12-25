// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

/** An unlock Hermes hasn't answered yet. */
const unlock = vi.hoisted(() => ({ profiles: [] as unknown[], answer: () => {} }))

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async () => ({}),
    rpc: async (method: string, params?: { profile?: string }) =>
      method === 'vault.unlock' ? new Promise<void>(done => {
        unlock.profiles.push(params?.profile)
        unlock.answer = done
      }) : method === 'vault.sources' ? { sources: [{ name: 'bitwarden', display_name: 'Bitwarden', installed: true, enabled: true, unlocked: false }] } : { items: [] }
  }
}))

let VaultPage: ComponentType<{ bots: { name: string; title: string }[]; profile: string; onBack: () => void }>
beforeAll(async () => {
  // Renderer TSX is checked separately from the node test project.
  const path = '../src/renderer/src/components/VaultPage.tsx'
  ;({ VaultPage } = await import(/* @vite-ignore */ path))
})

let cleanup: (() => void) | undefined
afterEach(() => {
  cleanup?.()
  vi.unstubAllGlobals()
})

async function open() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  cleanup = () => {
    act(() => root.unmount())
    host.remove()
  }
  const bots = [{ name: 'default', title: 'Ada' }, { name: 'sage', title: 'Sage' }]
  await act(async () => root.render(createElement(VaultPage, { bots, profile: 'default', onBack: () => {} })))
  const click = (label: string) =>
    act(async () => [...document.querySelectorAll<HTMLElement>('button, [role="option"]')].find(b => b.textContent?.trim() === label)!.click())
  const pickSage = async () => {
    await act(async () => host.querySelector<HTMLElement>('.pulse-head [aria-label="Agent"]')!.click())
    await click('Sage')
  }
  return { host, click, pickSage }
}

it('another bot picked closes the forms, so nothing typed for one goes to the other', async () => {
  const { host, click, pickSage } = await open()
  await click('Add a login, card or address')
  await click('Unlock')
  expect(host.querySelectorAll('.vault-form')).toHaveLength(2)
  await pickSage()
  expect(host.textContent).toContain('For the Sage profile.')
  expect(host.querySelectorAll('.vault-form')).toHaveLength(0)
})

it("an unlock answered after another bot is picked leaves that bot's form open", async () => {
  const { host, click, pickSage } = await open()
  await click('Unlock')
  const field = host.querySelector<HTMLInputElement>('.vault-form input')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'hunter2')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...host.querySelectorAll<HTMLElement>('.vault-form button')].find(b => b.textContent?.trim() === 'Unlock')!.click())
  expect(unlock.profiles).toEqual([undefined])
  await pickSage()
  await click('Unlock')
  await act(async () => unlock.answer())
  expect(host.querySelectorAll('.vault-form')).toHaveLength(1)
})
