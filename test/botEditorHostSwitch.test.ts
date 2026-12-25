// @vitest-environment happy-dom
/**
 * Edit Bot and New Bot across a shown-dashboard switch (issue 1312).
 *
 * Every write in BotEditor (plus BotDefaultFolder, BotWorkSettings, BotHolds, BotPluginRow) and NewBot is pinned to the
 * dashboard the sheet was drawn for, and open confirmations carry an AbortSignal that aborts when the sheet unmounts
 * on a switch. The stand-in for main routes unpinned calls to whichever dashboard is shown and refuses a pinned call
 * for another, matching `pinnedHostMatches`.
 */
import { StrictMode, act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pinnedHostMatches } from '../src/main/keptHosts'
import { setLanguage } from '../src/shared/i18n'
import { settle } from './hookHarness'

const HOST_A = 'https://a.example'
const HOST_B = 'https://b.example'

type Call = { kind: 'rpc' | 'http'; label: string; host: string; pinned?: string; body?: unknown }
let shown = HOST_A
let calls: Call[] = []
let refused: string[] = []
let held: Array<{ resolve: (v?: unknown) => void }> = []
let gateCreate = false
let configGate = 0
let configReads = 0

const CONFIG_A = { agent: { reasoning_effort: 'low' }, display: { personality: 'pirate' }, terminal: { cwd: '/srv/host-a' } }
const CONFIG_B = { agent: { reasoning_effort: 'low' }, display: { personality: 'noir' }, terminal: { cwd: '/srv/host-b' } }

const describeAnswer = {
  description: 'Old description',
  soul: 'SOUL A',
  model: { provider: 'openai', default: 'gpt-4' },
  skills: [],
  toolsets: [],
  mcp_servers: []
}
const catalogAnswer = { providers: [{ slug: 'expensive', name: 'Expensive AI', models: ['gpt-5'] }] }

const BOT = {
  name: 'worker',
  title: 'Worker',
  description: 'Old description',
  face: 1,
  color: '#ffd54a',
  meta: { title: 'Worker' },
  metaRevision: 1,
  hasAvatar: false,
  isDefault: false
} as never

beforeEach(() => {
  setLanguage('en')
  localStorage.clear()
  shown = HOST_A
  calls = []
  refused = []
  held = []
  gateCreate = false
  configGate = 0
  configReads = 0
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string, params?: Record<string, unknown>, pinnedHost?: string) => {
      if (!pinnedHostMatches(pinnedHost, shown)) {
        refused.push(`RPC ${method}`)
        return { ok: false, error: 'That Hermes is no longer shown.' }
      }
      const host = shown
      const suffix = params && params.confirm_expensive_model === true ? ' [confirm-resend]' : ''
      calls.push({ kind: 'rpc', label: `${method}${suffix}`, host, pinned: pinnedHost, body: params })
      if (method === 'profiles.describe') return { ok: true, result: describeAnswer }
      if (method === 'model.options') return { ok: true, result: catalogAnswer }
      if (method === 'profiles.configure' && params && 'provider' in params && params.confirm_expensive_model !== true) {
        return { ok: true, result: { confirm_required: true, confirm_message: 'gpt-5 costs a lot on Expensive AI' } }
      }
      if (method === 'profiles.configure') return { ok: true, result: { applied: { description: true, ui_meta: true } } }
      if (method === 'profiles.create') {
        if (gateCreate) await new Promise<unknown>(resolve => held.push({ resolve }))
        return { ok: true, result: { name: params?.name } }
      }
      if (method === 'profiles.list') return { ok: true, result: { profiles: [] } }
      return { ok: true, result: {} }
    },
    httpOutcome: async (method: string, path: string, body?: unknown, _timeout?: unknown, pinnedHost?: string) => {
      if (!pinnedHostMatches(pinnedHost, shown)) {
        refused.push(`${method} ${path}`)
        return { ok: false, error: 'That Hermes is no longer shown.' }
      }
      const host = shown
      calls.push({ kind: 'http', label: `${method} ${path}`, host, pinned: pinnedHost, body })
      if (method === 'GET' && path.startsWith('/api/config')) {
        configReads += 1
        if (configGate && configReads >= configGate) {
          const answer = await new Promise<unknown>(resolve => held.push({ resolve }))
          return { ok: true, result: answer }
        }
        return { ok: true, result: host === HOST_A ? CONFIG_A : CONFIG_B }
      }
      if (method === 'PUT' && path.startsWith('/api/config')) return { ok: true, result: {} }
      if (path.startsWith('/api/plugins/conduit_push/capabilities')) {
        return { ok: true, result: { version: '0.200.0', capabilities: ['bot-plugin'] } }
      }
      if (path.startsWith('/api/plugins/conduit_push/profiles/plugin')) {
        if (method === 'GET') return { ok: true, result: { on: false, can_turn_on: true } }
        return { ok: true, result: { on: true, can_turn_on: true } }
      }
      if (path.startsWith('/api/plugins/conduit_push/directory/holds')) {
        if (method === 'GET') {
          return {
            ok: true,
            result: {
              ok: true,
              limit: 60,
              bots: [{ profile: 'worker', name: 'Worker' }],
              entries: [
                {
                  id: 'h1',
                  title: 'Build log',
                  summary: '',
                  relation: 'has',
                  category: 'knowledge',
                  sensitive: false,
                  confirmed_at: 1_700_000_000,
                  visibility: { level: 'private', own: 'private', bots: [] }
                }
              ]
            }
          }
        }
        return { ok: true, result: { ok: true } }
      }
      return { ok: false, code: 404, error: 'no route' }
    }
  }
})

afterEach(() => {
  for (const one of held) one.resolve(CONFIG_A)
  held = []
  document.body.replaceChildren()
})

const typeInto = async (el: Element, value: string) => {
  await act(async () => {
    const html = el as unknown as Element
    const proto = html.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(html, value)
    html.dispatchEvent(new window.Event('input', { bubbles: true }))
    html.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
  })
}

const press = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
  })
}

const click = async (el: Element) => {
  await act(async () => {
    ;(el as HTMLElement).click()
    for (let i = 0; i < 4; i++) await settle()
  })
}

/** One window per dashboard, as `Shell key={status.url}` draws it: a switch is a fresh root; the old instance unmounts. */
async function mountPage(componentPath: string, props: Record<string, unknown>, options: { strict?: boolean } = {}) {
  const mod = (await import(/* @vite-ignore */ componentPath)) as Record<string, unknown>
  const name = componentPath.split('/').pop()!.replace('.tsx', '')
  const Component = mod[name]
  const wrap = (node: unknown) => (options.strict ? createElement(StrictMode, null, node as never) : (node as never))
  let root: ReturnType<typeof createRoot> | null = null
  const draw = async (host: string, extraProps: Record<string, unknown> = {}) => {
    if (root) await act(async () => root!.unmount())
    shown = host
    const container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () => {
      root!.render(wrap(createElement(Component as never, { ...props, host, ...extraProps })))
      for (let i = 0; i < 8; i++) await settle()
    })
    for (const input of Array.from(container.querySelectorAll('input[type="file"]'))) input.setAttribute('aria-label', 'Photo picker')
    return container
  }
  return { draw, unmount: () => root && act(async () => root!.unmount()) }
}

async function mountDialogs() {
  const path = '../src/renderer/src/components/Dialogs.tsx'
  const { DialogHost } = (await import(/* @vite-ignore */ path)) as { DialogHost: unknown }
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  await act(async () => root.render(createElement(DialogHost as never)))
  return { container, unmount: () => act(async () => root.unmount()) }
}

const writesOn = (host: string) =>
  calls.filter(c => c.host === host && ((c.kind === 'http' && c.label.startsWith('PUT')) || (c.kind === 'http' && c.label.startsWith('POST')) || (c.kind === 'rpc' && (c.label.startsWith('profiles.configure') || c.label.startsWith('profiles.set_asset')))))

describe('Edit Bot and New Bot across a shown-dashboard switch', () => {
  it('cancels the expensive-model confirmation on switch and never re-sends to the newly-shown dashboard', async () => {
    const dialogs = await mountDialogs()
    const page = await mountPage('../src/renderer/src/components/BotEditor.tsx', { bot: BOT, among: [], onClose: () => undefined, onSaved: () => undefined })
    try {
      const editor = await page.draw(HOST_A)
      await click(editor.querySelector('button[aria-label="Model"]')!)
      const search = document.querySelector('input[aria-label="Search providers or models"]')!
      await typeInto(search, 'gpt')
      await press(search)

      await click(editor.querySelector('button.primary')!)
      expect(dialogs.container.textContent).toContain('costs a lot')

      // Switch while the confirmation dialog is waiting.
      await page.draw(HOST_B)
      expect(dialogs.container.textContent).not.toContain('costs a lot')
      expect(calls.filter(c => c.label === 'profiles.configure [confirm-resend]')).toHaveLength(0)
      expect(writesOn(HOST_B)).toHaveLength(0)
    } finally {
      await page.unmount()
      await dialogs.unmount()
    }
  })

  it('refuses an in-flight reasoning config PUT once another dashboard is shown', async () => {
    const page = await mountPage('../src/renderer/src/components/BotEditor.tsx', { bot: BOT, among: [], onClose: () => undefined, onSaved: () => undefined })
    try {
      const editor = await page.draw(HOST_A)
      await click(editor.querySelector('button[aria-label="Model"]')!)
      const steps = Array.from(document.querySelectorAll('.reasoning-step'))
      const high = steps.find(b => (b as HTMLElement).title === 'High') ?? steps.find(b => (b as HTMLElement).getAttribute('title') === 'High')
      expect(high).toBeTruthy()
      await click(high!)
      const closeBtn = document.querySelector('button[aria-label="Close"]')
      if (closeBtn) await click(closeBtn)

      configGate = configReads + 1
      await click(editor.querySelector('button.primary')!)
      expect(held).toHaveLength(1)

      // Switch while GET /api/config is still in flight; resolve with A's config afterwards.
      await page.draw(HOST_B)
      const heldGet = held.shift()!
      await act(async () => {
        heldGet.resolve(CONFIG_A)
        for (let i = 0; i < 6; i++) await settle()
      })

      expect(refused.some(r => r.startsWith('PUT /api/config'))).toBe(true)
      expect(writesOn(HOST_B)).toHaveLength(0)
    } finally {
      await page.unmount()
    }
  })

  it('does not send New Bot follow-up writes to the newly-shown dashboard after switching mid-create', async () => {
    const page = await mountPage('../src/renderer/src/components/NewBot.tsx', {
      bots: [],
      protocol: false,
      onClose: () => undefined,
      onCreated: () => undefined
    })
    try {
      const sheet = await page.draw(HOST_A)
      await typeInto(sheet.querySelector('input[aria-label="Name"]')!, 'freshbot')
      gateCreate = true
      await click(sheet.querySelector('button.primary')!)
      expect(held).toHaveLength(1)
      expect(calls.some(c => c.label === 'profiles.create' && c.host === HOST_A && c.pinned === HOST_A)).toBe(true)

      await page.draw(HOST_B)
      const heldCreate = held.shift()!
      await act(async () => {
        heldCreate.resolve(undefined)
        for (let i = 0; i < 8; i++) await settle()
      })

      expect(writesOn(HOST_B)).toHaveLength(0)
      expect(calls.filter(c => c.host === HOST_B && c.label.includes('/profiles/plugin'))).toHaveLength(0)
    } finally {
      await page.unmount()
    }
  })

  it('makes New Bot on another combined dashboard there in place, through its kept connection, with no switch', async () => {
    const kept: Array<{ kind: 'rpc' | 'http'; label: string; host: string; body?: unknown }> = []
    const conduit = (window as unknown as { conduit: Record<string, unknown> }).conduit
    conduit.keptRpc = async (url: string, method: string, params?: Record<string, unknown>) => {
      kept.push({ kind: 'rpc', label: method, host: url, body: params })
      if (method === 'profiles.create') return { ok: true, result: { name: params?.name } }
      if (method === 'profiles.list')
        return { ok: true, result: { bot_mode_protocol: true, profiles: params?.include_sessions ? [{ name: 'scout' }, { name: 'raiden' }] : [{ name: 'raiden' }] } }
      if (method === 'setup.runtime_check') return { ok: true, result: { ready: true } }
      return { ok: true, result: { applied: { ui_meta: true } } }
    }
    conduit.keptHttp = async (url: string, path: string, method?: string, body?: unknown) => {
      kept.push({ kind: 'http', label: `${method ?? 'GET'} ${path}`, host: url, body })
      if (path.startsWith('/api/plugins/conduit_push/capabilities')) return { ok: true, result: { version: '0.200.0', capabilities: ['bot-plugin'] } }
      if (path.startsWith('/api/plugins/conduit_push/profiles/plugin')) return { ok: true, result: { on: method === 'POST', can_turn_on: true } }
      return { ok: false, code: 404, error: 'no route' }
    }
    const made: unknown[][] = []
    const page = await mountPage('../src/renderer/src/components/NewBot.tsx', {
      bots: [],
      protocol: false,
      onClose: () => undefined,
      onCreated: (...args: unknown[]) => made.push(args),
      dashboards: [
        { url: HOST_A, name: 'Home', badge: null, taken: [] },
        { url: HOST_B, name: 'Lab', badge: null, taken: ['raiden'] }
      ]
    })
    try {
      const sheet = await page.draw(HOST_A)
      await typeInto(sheet.querySelector('input[aria-label="Name"]')!, 'scout')
      await click(Array.from(sheet.querySelectorAll('button[role="radio"]')).find(b => b.textContent?.includes('Lab'))!)
      expect(sheet.textContent).toContain('Create makes the agent on Lab')
      await click(sheet.querySelector('button.primary')!)
      // Nothing went to the dashboard on screen, and the shown dashboard never changed.
      expect(calls.filter(c => c.label.startsWith('profiles.'))).toHaveLength(0)
      expect(shown).toBe(HOST_A)
      expect(kept.every(c => c.host === HOST_B)).toBe(true)
      const create = kept.find(c => c.label === 'profiles.create')!.body as Record<string, unknown>
      expect(create.name).toBe('scout')
      expect(kept.some(c => c.label === 'POST /api/plugins/conduit_push/profiles/plugin')).toBe(true)
      expect(made).toHaveLength(1)
      expect((made[0]![0] as { name: string }).name).toBe('scout')
      expect(made[0]![1]).toBe(true)
      expect(made[0]![3]).toBe(HOST_B)
    } finally {
      await page.unmount()
    }
  })

  it('cancels BotHolds Remove confirmation on switch without touching the newly-shown dashboard', async () => {
    const dialogs = await mountDialogs()
    const page = await mountPage('../src/renderer/src/components/BotHolds.tsx', { bot: 'worker', botName: 'Worker' })
    try {
      const section = await page.draw(HOST_A)
      const removeBtn = Array.from(section.querySelectorAll('button')).find(b => b.textContent === 'Remove')!
      expect(removeBtn).toBeTruthy()
      await click(removeBtn)
      expect(dialogs.container.textContent).toContain('Remove from the directory?')

      await page.draw(HOST_B)
      expect(dialogs.container.textContent).not.toContain('Remove from the directory?')
      expect(writesOn(HOST_B)).toHaveLength(0)
    } finally {
      await page.unmount()
      await dialogs.unmount()
    }
  })

  it('still completes BotEditor saves on its own dashboard under StrictMode when no switch occurs', async () => {
    const dialogs = await mountDialogs()
    const page = await mountPage(
      '../src/renderer/src/components/BotEditor.tsx',
      { bot: BOT, among: [], onClose: () => undefined, onSaved: () => undefined },
      { strict: true }
    )
    try {
      const editor = await page.draw(HOST_A)
      await click(editor.querySelector('button[aria-label="Model"]')!)
      const search = document.querySelector('input[aria-label="Search providers or models"]')!
      await typeInto(search, 'gpt')
      await press(search)

      await click(editor.querySelector('button.primary')!)
      expect(dialogs.container.textContent).toContain('costs a lot')
      await click(dialogs.container.querySelector('button.primary')!)

      const resends = calls.filter(c => c.label === 'profiles.configure [confirm-resend]')
      expect(resends).toHaveLength(1)
      expect(resends[0]!.host).toBe(HOST_A)
      expect(resends[0]!.pinned).toBe(HOST_A)
    } finally {
      await page.unmount()
      await dialogs.unmount()
    }
  })
})
