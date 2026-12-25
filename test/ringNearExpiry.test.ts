// @vitest-environment happy-dom
// Settings > Voice > Calls: the switch that rings about an approval just before it expires (notifier #1883).
import { afterEach, expect, it, vi } from 'vitest'
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { gateway } from '../src/renderer/src/gateway'
import { CALLS_CAPABILITY } from '../src/renderer/src/state/callbacks'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: vi.fn() } }))
vi.mock('../src/renderer/src/state/plugin', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/renderer/src/state/plugin')>()),
  serves: (_: unknown, wanted: string[]) => wanted.includes(CALLS_CAPABILITY)
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The node tsconfig type-checks tests without jsx, so the component is loaded by a computed path.
const path = '../src/renderer/src/components/HermesCallSettings'
const { HermesCallSettings } = (await import(/* @vite-ignore */ path)) as { HermesCallSettings: ComponentType }

const LABEL = 'Ring about approvals just before they expire'
const http = vi.mocked(gateway.http)
let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  vi.useRealTimers()
  http.mockReset()
})

async function show(extra: Record<string, unknown>) {
  const settings = { enabled: true, when_asked: true, alerts: true, min_gap_s: 120, per_hour: 6, per_day: 20, ...extra }
  http.mockImplementation(async (method, path, body) => {
    if (method === 'PUT') return { ok: true, settings: (body as { settings: object }).settings }
    return path.includes('/calls') ? { ok: true, paired: true, settings } : {}
  })
  const host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root!.render(createElement(HermesCallSettings, {})))
  return host
}

const toggleFor = (host: HTMLElement) =>
  host.querySelector<HTMLElement>('[data-setting="calls.ringNearExpiry"] input, [data-setting="calls.ringNearExpiry"] [role="switch"]')

it('saves the switch', async () => {
  const host = await show({ ring_near_expiry: false })
  expect(host.textContent).toContain(LABEL)
  vi.useFakeTimers()
  await act(async () => toggleFor(host)!.click())
  await act(async () => vi.advanceTimersByTimeAsync(600))
  const put = http.mock.calls.find(call => call[0] === 'PUT')
  expect((put![2] as { settings: Record<string, unknown> }).settings.ring_near_expiry).toBe(true)
})

it('is not offered by a plugin without the setting', async () => {
  const host = await show({})
  expect(host.textContent).toContain('Call about approvals and questions')
  expect(host.textContent).not.toContain(LABEL)
})

it('is not offered while approval calls are off', async () => {
  const host = await show({ ring_near_expiry: false, alerts: false })
  expect(host.textContent).not.toContain(LABEL)
})

// The caption above the switch is read together with it (maintainer's review of desktop#2473).
it.each([
  ['', {}],
  [' while waiting at a screen', { quiet_at_screen: true }]
])('says an approval calls just before it times out when the switch is on%s', async (_, extra) => {
  const host = await show({ ring_near_expiry: true, ...extra })
  expect(host.textContent).toContain('shortly before an approval times out')
  expect(host.textContent).not.toContain('for your OK or an answer')
})

it('keeps the usual caption with the switch off, and changes it on a click', async () => {
  const host = await show({ ring_near_expiry: false })
  expect(host.textContent).toContain('waited a minute for your OK or an answer')
  await act(async () => toggleFor(host)!.click())
  expect(host.textContent).toContain('a question has waited a minute')
  expect(host.textContent).not.toContain('for your OK or an answer')
})
