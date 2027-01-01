// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { HostProbe, HostSummary } from '../src/shared/ipc'
import { probeHost } from '../src/main/auth'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Props = { editing?: HostSummary; repairing?: boolean; onCancel?: () => void }
let SignIn: ComponentType<Props>
beforeAll(async () => {
  const path = '../src/renderer/src/components/SignIn.tsx'
  ;({ SignIn } = await import(/* @vite-ignore */ path))
})

const first = 'https://dashboard.example:8787'
const second = 'https://dashboard.example:10443'
const page: HostProbe = { ok: false, error: 'Sign in here', browser: first }
const tls: HostProbe = { ok: false, error: 'Unknown certificate', help: 'tls', untrusted: first }
const open: HostProbe = { ok: true, url: first, methods: ['open'] }
const editing = { url: first, method: 'password' as const }
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

function mount(props: Props = {}) {
  const probe = vi.fn<typeof window.conduit.probe>()
  const signIn = vi.fn().mockResolvedValue({ ok: false, error: 'Closed' })
  const editHost = vi.fn().mockResolvedValue({ ok: false, error: 'Closed' })
  const cloudStatus = vi.fn().mockResolvedValue({ signedIn: false })
  const checkCertificate = vi.fn().mockResolvedValue({ ok: false, reason: 'unreachable' })
  vi.stubGlobal('conduit', { probe, signIn, editHost, cloudStatus, checkCertificate })
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(createElement(SignIn, props)))
  return { probe, signIn, editHost, cloudStatus, checkCertificate }
}

function deferProbe(probe: ReturnType<typeof mount>['probe']) {
  let finish!: (value: HostProbe) => void
  probe.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  return finish
}

function typeAddress(value: string) {
  const input = container.querySelector('input')!
  expect(input.readOnly || input.disabled).toBe(false)
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(container.querySelector('input')!.value).toBe(value)
}
const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name)
const click = async (name: string) => act(async () => button(name)!.click())
const submitAddress = async () => act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click())

function expectClean(address: string) {
  expect(container.querySelector('input')?.value).toBe(address)
  expect(container.querySelector('[role=alert]')).toBeNull()
  expect(button('Open Sign-In Page')).toBeUndefined()
  expect(button('Troubleshoot Connection')).toBeUndefined()
  expect(button('Check this server’s certificate')).toBeUndefined()
  expect(button('Continue')?.disabled).toBe(false)
}

it('withdraws the old sign-in page on a port edit and requires another check', async () => {
  const { probe, signIn } = mount()
  // As on a login proxy, the dashboard status request gets a web page.
  probe.mockImplementation(address => probeHost(address, async url =>
    String(url).endsWith('/api/auth/providers') ? new Response('{}') : new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })
  ))
  typeAddress(first)
  await click('Continue')
  expect(button('Open Sign-In Page')).toBeDefined()
  typeAddress(second)
  // If the old action survived, exercise the same click as on the reported screen.
  if (button('Open Sign-In Page')) await click('Open Sign-In Page')
  expect(signIn).not.toHaveBeenCalled()
  expectClean(second)
  await click('Continue')
  await click('Open Sign-In Page')
  expect(signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: second, method: 'browser' }))
})

it('keeps certificate and troubleshooting actions only for the address checked', async () => {
  const { probe, checkCertificate } = mount()
  probe.mockResolvedValueOnce(tls)
  typeAddress(first)
  await click('Continue')
  await click('Check this server’s certificate')
  expect(checkCertificate).toHaveBeenCalledExactlyOnceWith(first)
  await click('Troubleshoot Connection')
  await click('Back')
  typeAddress(second)
  expectClean(second)
})

const outcomes: HostProbe[] = [
  page, tls, { ok: false, error: 'Unreachable' }, open,
  { ok: true, url: first, methods: ['oidc'] }, { ok: true, url: first, methods: ['password'] }
]
it.each(outcomes)('ignores a late answer after editing the address (%j)', async answer => {
  const { probe, signIn, cloudStatus } = mount()
  const finish = deferProbe(probe)
  typeAddress(first)
  await click('Continue')
  expect(probe).toHaveBeenCalledExactlyOnceWith(first, undefined, undefined, undefined)
  typeAddress(second)
  await act(async () => finish(answer))
  expect(signIn).not.toHaveBeenCalled()
  expect(cloudStatus).not.toHaveBeenCalled()
  expectClean(second)
})

it.each([false, true])('an edit invalidates the earlier probe even after typing the original address again (repair %s)', async repairing => {
  const { probe, editHost } = mount({ editing, repairing })
  const finish = deferProbe(probe)
  const retry = deferProbe(probe)
  await click('Continue')
  typeAddress(second)
  typeAddress(first)
  await submitAddress()
  await act(async () => finish(open))
  expect(editHost).not.toHaveBeenCalled()
  expect(button('Connecting…')?.disabled).toBe(true)
  await act(async () => retry(open))
  expect(editHost).toHaveBeenCalledExactlyOnceWith(first, expect.objectContaining({ url: first, method: 'open' }))
})

it.each(['Back', 'Cancel'])('%s while adding a dashboard leaves no late automatic sign-in', async name => {
  const { probe, signIn } = mount({ onCancel: () => root.render(null) })
  const finish = deferProbe(probe)
  typeAddress(first)
  await click('Continue')
  await click(name)
  expect(container.children).toHaveLength(0)
  await act(async () => finish(open))
  expect(signIn).not.toHaveBeenCalled()
})

it('keeps the new sign-in methods when an older check finishes last', async () => {
  const { probe, signIn, cloudStatus } = mount()
  const finish = deferProbe(probe)
  probe.mockResolvedValueOnce({ ok: true, url: second, methods: ['oidc'] })
  typeAddress(first)
  await click('Continue')
  typeAddress(second)
  await submitAddress()
  await act(async () => finish(open))
  expect(signIn).not.toHaveBeenCalled()
  expect(cloudStatus).toHaveBeenCalledExactlyOnceWith(false)
  await click('Sign in with browser')
  expect(signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: second, method: 'oidc' }))
  await click('Use a different address')
  expectClean(second)
})

it('keeps the target fixed during actual browser sign-in, then lets the user edit after closing it', async () => {
  const { probe, signIn } = mount()
  probe.mockResolvedValueOnce(page)
  let close!: () => void
  signIn.mockReturnValueOnce(new Promise(resolve => { close = () => resolve({ ok: false, error: 'Closed' }) }))
  typeAddress(first)
  await click('Continue')
  await click('Open Sign-In Page')
  expect(container.querySelector('input')!.readOnly).toBe(true)
  expect(signIn).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ url: first, method: 'browser' }))
  await act(async () => close())
  expect(button('Open Sign-In Page')).toBeDefined()
  typeAddress(second)
  expectClean(second)
})

it('leaves a pending Cloud lookup behind on Use a different address', async () => {
  const { probe, cloudStatus } = mount()
  let finish!: () => void
  cloudStatus.mockReturnValueOnce(new Promise(resolve => { finish = () => resolve({ signedIn: true }) }))
  probe.mockResolvedValueOnce({ ok: true, url: first, methods: ['oidc'] })
  typeAddress(first)
  await click('Continue')
  await click('Use a different address')
  typeAddress(second)
  await act(async () => finish())
  expect(cloudStatus).toHaveBeenCalledExactlyOnceWith(false)
  expectClean(second)
})

it('does not sign in after the connection screen unmounts', async () => {
  const { probe, signIn } = mount()
  const finish = deferProbe(probe)
  typeAddress(first)
  await click('Continue')
  act(() => root.render(null))
  await act(async () => finish(open))
  expect(signIn).not.toHaveBeenCalled()
})

it.each([['password', 'input[type=password]'], ['token', 'input']] as const)('forgets a typed %s when the next address is another dashboard, and keeps it for the same one', async (method, field) => {
  const { probe } = mount()
  const secret = () => container.querySelector<HTMLInputElement>(field)!
  probe.mockImplementation(async address => ({ ok: true, url: address, methods: [method] }))
  typeAddress(first)
  await click('Continue')
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(secret(), 'hunter2')
    secret().dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Use a different address')
  await click('Continue')
  expect(secret().value).toBe('hunter2')
  await click('Use a different address')
  typeAddress(second)
  await click('Continue')
  expect(secret().value).toBe('')
  await click('Use a different address')
  typeAddress(first)
  await click('Continue')
  expect(secret().value).toBe('')
})
