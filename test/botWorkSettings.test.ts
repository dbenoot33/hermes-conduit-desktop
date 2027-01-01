// @vitest-environment happy-dom
/**
 * Edit Bot > Work > Coordination's watch budget, through the real component:
 * presets and Custom save the exact full pair, unrelated saves leave it out,
 * legacy hosts keep the controls away, stale echoes never look saved, and
 * each bot + dashboard keeps its own values and retries cleanly.
 */
import { act, createElement, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { onWorkLimits } from '../src/renderer/src/state/work'
import { settle } from './hookHarness'

type Json = Record<string, unknown>

const httpMock = vi.fn()

vi.mock('../src/renderer/src/gateway', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/gateway')>()
  return {
    ...actual,
    gateway: { ...actual.gateway, http: (method: string, path: string, body?: unknown) => httpMock(method, path, body, undefined) },
    shownHostHttp: (host: string) => (method: string, path: string, body?: unknown) => httpMock(method, path, body, host)
  }
})

const HOST_A = 'https://a.example'
const HOST_B = 'https://b.example'

type Call = { method: string; path: string; body?: unknown; host?: string }
let calls: Call[] = []

const baseSettings = (overrides: Json = {}): Json => ({
  policy: 'lookups',
  policies: ['off', 'strict', 'lookups'],
  quick_steps: 5,
  quick_steps_choices: [3, 5, 10],
  coordination: 'ask',
  max_running: 2,
  max_running_limit: 6,
  after_restart: 'continue',
  workstream_approvals: 'chats',
  chat_approvals: 'manual',
  workstream_model: null,
  unavailable: '',
  watch_budget: { reads: 30, wakeups: 12 },
  ...overrides
})

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

let roots: { root: Root; container: HTMLDivElement }[] = []

beforeEach(() => {
  setLanguage('en')
  setDashboardProfilesHost('')
  calls = []
  httpMock.mockReset()
})

afterEach(async () => {
  for (const { root, container } of roots) {
    await act(async () => root.unmount())
    container.remove()
  }
  roots = []
  document.body.replaceChildren()
  setLanguage('en')
})

const Component = async () => {
  const path = '../src/renderer/src/components/BotWorkSettings.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as { BotWorkSettings: unknown }
  return mod.BotWorkSettings
}

async function render(props: { bot?: string; botName?: string; host?: string } = {}, onCommit?: (text: string) => void) {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const BotWorkSettings = await Component()
  const form = createElement(BotWorkSettings as never, {
    bot: props.bot ?? 'worker',
    botName: props.botName ?? 'Worker',
    providers: null,
    host: props.host ?? HOST_A,
    ...props
  } as never)
  await act(async () => {
    // A Profiler's onRender runs after each commit's DOM changes, before passive effects: the way to see a
    // warning that a field-seeding effect would clear before the next paint.
    root.render(onCommit ? createElement(Profiler, { id: 'commits', onRender: () => onCommit(container.textContent ?? '') }, form) : form)
    for (let i = 0; i < 8; i++) await settle()
  })
  const entry = { root, container }
  roots.push(entry)
  const dispose = async () => {
    await act(async () => root.unmount())
    container.remove()
    roots = roots.filter(one => one !== entry)
  }
  return { container, root, dispose }
}

const click = async (el: Element) => {
  await act(async () => {
    ;(el as HTMLElement).click()
    for (let i = 0; i < 6; i++) await settle()
  })
}

const typeInto = async (el: Element, value: string) => {
  await act(async () => {
    const input = el as HTMLInputElement
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await settle()
  })
}

const trigger = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button[aria-label]')].find(button => button.getAttribute('aria-label') === label)

const choose = async (label: string, option: string) => {
  const field = trigger(label)
  expect(field, `select ${label}`).toBeTruthy()
  await click(field!)
  const row = [...document.querySelectorAll<HTMLButtonElement>('.conduit-select-menu [role="option"]')].find(
    each => (each.textContent ?? '').trim() === option
  )
  expect(row, `option ${option}`).toBeTruthy()
  await click(row!)
}

const buttonWithText = (container: Element, text: string) =>
  [...container.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.trim() === text)

const posts = () => calls.filter(call => call.method === 'POST')
const profileOf = (path: string) => new URLSearchParams(path.split('?')[1] ?? '').get('profile')

/** The plugin's settings route, holding one settings row per (host, bot). */
function serve(rows: Record<string, Json>, options: { legacy?: boolean; stale?: boolean; failNext?: boolean } = {}) {
  const state = options
  httpMock.mockImplementation(async (method: string, path: string, body: unknown, host?: string) => {
    calls.push({ method, path, body, host })
    const key = `${host}|${profileOf(path) ?? ''}`
    const row = rows[key]
    if (!row) throw new Error(`unexpected route ${method} ${path} on ${host}`)
    if (method === 'GET') return clone(row)
    if (method !== 'POST') throw new Error(`unexpected ${method}`)
    if (state.failNext) {
      state.failNext = false
      throw new Error('network down')
    }
    const change = body && typeof body === 'object' ? (body as Json) : {}
    if (!state.legacy && !state.stale && 'watch_budget' in change) row.watch_budget = clone(change.watch_budget)
    if ('coordination' in change) row.coordination = change.coordination
    if ('managed_work' in change) row.managed_work = change.managed_work
    const answer = clone(row)
    if (state.legacy) delete answer.watch_budget
    return answer
  })
}

describe('Edit Bot > Work > Coordination watch budget', () => {
  it('saves presets as the exact full pair and leaves unrelated saves without it', async () => {
    const row = baseSettings()
    serve({ [`${HOST_A}|worker`]: row })
    const page = await render()

    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ method: 'GET', host: HOST_A })
    expect(calls[0]!.path).toBe('/api/plugins/conduit_push/workstreams/settings?profile=worker')
    expect(page.container.textContent).toContain('Watch Budget')
    expect(page.container.textContent).toContain('30 helper model reads and 12 Agent Chat wakeups per rolling hour.')
    expect(page.container.textContent).toContain('High allows 120 reads and 48 wakeups')
    expect(page.container.textContent).toContain('helper model reading')
    expect(page.container.textContent).toContain('don’t cap total tokens or ordinary work completion updates')
    expect(page.container.textContent).toContain('Agent Chat wakeups')
    expect(page.container.textContent).toContain('tokens')
    expect(page.container.textContent).toContain('miss checks or delay alerts')
    expect(page.container.textContent).toContain('workstreams run at once')
    expect(trigger('Watch Budget')!.textContent).toContain('Standard')

    await choose('Watch Budget', 'Economy')
    expect(posts()).toHaveLength(1)
    expect(posts()[0]!.body).toEqual({ watch_budget: { reads: 10, wakeups: 4 } })
    expect(Object.keys(posts()[0]!.body as object)).toEqual(['watch_budget'])
    expect(Object.keys(((posts()[0]!.body as Json).watch_budget as object))).toEqual(['reads', 'wakeups'])
    expect(posts()[0]).toMatchObject({ host: HOST_A })
    expect(posts()[0]!.path).toBe('/api/plugins/conduit_push/workstreams/settings?profile=worker')
    expect(trigger('Watch Budget')!.textContent).toContain('Economy')
    expect(page.container.textContent).toContain('10 helper model reads and 4 Agent Chat wakeups per rolling hour.')

    // Another setting's save does not carry watch_budget, and the budget stays shown.
    const automatic = [...page.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      button => button.textContent?.trim() === 'Automatic'
    )
    await click(automatic!)
    expect(posts()).toHaveLength(2)
    expect(posts()[1]!.body).toEqual({ coordination: 'auto' })
    expect('watch_budget' in (posts()[1]!.body as object)).toBe(false)
    expect(trigger('Watch Budget')!.textContent).toContain('Economy')
  })

  it('starts a stored Custom pair without a bounds warning and lets an edit be retried', async () => {
    const warning = 'Reads must be 1 to 240, and wakeups 1 to 120.'
    // Every commit counts: a warning that shows for one commit before a field effect
    // seeds the inputs is still a flash the person sees.
    const commits: string[] = []
    const row = baseSettings({ watch_budget: { reads: 45, wakeups: 9 } })
    serve({ [`${HOST_A}|worker`]: row }, { failNext: true })
    let loading = true
    const page = await render({}, text => { if (loading) commits.push(text) })
    loading = false

    // The loaded pair was seen, not only the Loading state before it.
    expect(commits.some(text => text.includes('45 helper model reads'))).toBe(true)
    expect(commits.filter(text => text.includes(warning))).toEqual([])
    expect(posts()).toHaveLength(0)
    expect(trigger('Watch Budget')!.textContent).toContain('Custom')
    expect(page.container.textContent).toContain('45 helper model reads and 9 Agent Chat wakeups per rolling hour.')
    const reads = page.container.querySelector('input[aria-label="Helper Model Reads"]')!
    const wakeups = page.container.querySelector('input[aria-label="Agent Chat Wakeups"]')!
    expect((reads as HTMLInputElement).value).toBe('45')
    expect((wakeups as HTMLInputElement).value).toBe('9')
    expect(page.container.textContent).not.toContain(warning)
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(true)

    // An out-of-bounds edit still warns; a valid edit enables Apply again.
    await typeInto(reads, '0')
    expect(page.container.textContent).toContain(warning)
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(true)
    expect(posts()).toHaveLength(0)

    await typeInto(reads, '50')
    expect(page.container.textContent).not.toContain(warning)
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(false)

    // A failed save keeps the draft and the retry lands it.
    await click(buttonWithText(page.container, 'Apply')!)
    expect(page.container.textContent).toContain('Couldn’t save that change. Try again.')
    expect((reads as HTMLInputElement).value).toBe('50')
    expect((wakeups as HTMLInputElement).value).toBe('9')
    expect(page.container.textContent).not.toContain(warning)
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(false)
    expect(posts()).toHaveLength(1)

    await click(buttonWithText(page.container, 'Apply')!)
    expect(posts()).toHaveLength(2)
    expect(posts()[1]!.body).toEqual({ watch_budget: { reads: 50, wakeups: 9 } })
    expect(row.watch_budget).toEqual({ reads: 50, wakeups: 9 })
    expect(page.container.textContent).toContain('50 helper model reads and 9 Agent Chat wakeups per rolling hour.')
    expect(page.container.textContent).not.toContain(warning)
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(true)
  })

  it('edits custom limits within their bounds and only applies on Apply', async () => {
    const row = baseSettings()
    serve({ [`${HOST_A}|worker`]: row })
    const page = await render()

    await choose('Watch Budget', 'Custom')
    expect(posts()).toHaveLength(0)
    const reads = page.container.querySelector('input[aria-label="Helper Model Reads"]')!
    const wakeups = page.container.querySelector('input[aria-label="Agent Chat Wakeups"]')!
    expect((reads as HTMLInputElement).value).toBe('30')
    expect((wakeups as HTMLInputElement).value).toBe('12')
    expect((reads as HTMLInputElement).min).toBe('1')
    expect((reads as HTMLInputElement).max).toBe('240')
    expect((wakeups as HTMLInputElement).min).toBe('1')
    expect((wakeups as HTMLInputElement).max).toBe('120')
    const apply = buttonWithText(page.container, 'Apply')!
    expect(apply.disabled).toBe(true)

    await typeInto(reads, '0')
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(true)
    expect(page.container.textContent).toContain('Reads must be 1 to 240, and wakeups 1 to 120.')
    expect(posts()).toHaveLength(0)

    await typeInto(reads, '241')
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(true)
    expect(posts()).toHaveLength(0)

    await typeInto(reads, '45')
    await typeInto(wakeups, '9')
    expect(buttonWithText(page.container, 'Apply')!.disabled).toBe(false)
    expect(page.container.textContent).not.toContain('Reads must be 1 to 240, and wakeups 1 to 120.')

    await click(buttonWithText(page.container, 'Apply')!)
    expect(posts()).toHaveLength(1)
    expect(posts()[0]!.body).toEqual({ watch_budget: { reads: 45, wakeups: 9 } })
    expect(Object.keys(posts()[0]!.body as object)).toEqual(['watch_budget'])
    expect(trigger('Watch Budget')!.textContent).toContain('Custom')
    expect(page.container.textContent).toContain('45 helper model reads and 9 Agent Chat wakeups per rolling hour.')

    await choose('Watch Budget', 'High')
    expect(posts()).toHaveLength(2)
    expect(posts()[1]!.body).toEqual({ watch_budget: { reads: 120, wakeups: 48 } })
    expect(trigger('Watch Budget')!.textContent).toContain('High')
  })

  it('shows the picked preset as saving, and goes back when it fails', async () => {
    const options = { failNext: true }
    serve({ [`${HOST_A}|worker`]: baseSettings() }, options)
    const answer = httpMock.getMockImplementation()!
    let release = () => {}
    httpMock.mockImplementation(async (method: string, ...rest: unknown[]) => {
      if (method === 'POST') await new Promise<void>(resolve => (release = resolve))
      return (answer as (...args: unknown[]) => unknown)(method, ...rest)
    })
    const page = await render()
    for (const settled of ['Standard', 'High']) {
      await choose('Watch Budget', 'High')
      expect(trigger('Watch Budget')!.textContent).toContain('High')
      expect(page.container.textContent).toContain('Saving…')
      expect(page.container.textContent).not.toContain('per rolling hour.')
      await act(async () => {
        release()
        for (let i = 0; i < 6; i++) await settle()
      })
      expect(trigger('Watch Budget')!.textContent).toContain(settled)
      expect(page.container.textContent).not.toContain('Saving…')
    }
  })

  it('omits the controls on a legacy host and never sends watch_budget', async () => {
    for (const watch of [undefined, { reads: 0, wakeups: 12 }, { reads: '30', wakeups: 12 }, { reads: 30 }]) {
      calls = []
      const row = baseSettings({ watch_budget: watch })
      serve({ [`${HOST_A}|worker`]: row }, { legacy: true })
      const page = await render()
      expect(page.container.textContent).not.toContain('Watch Budget')
      expect(trigger('Watch Budget')).toBeUndefined()

      const automatic = [...page.container.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
        button => button.textContent?.trim() === 'Automatic'
      )
      await click(automatic!)
      expect(posts()).toHaveLength(1)
      expect('watch_budget' in (posts()[0]!.body as object)).toBe(false)
      expect(page.container.textContent).not.toContain('Watch Budget')
      await page.dispose()
    }
  })

  it('hides the watch budget when coordination or work is off', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings({ coordination: 'off' }) })
    const page = await render()
    expect(page.container.textContent).not.toContain('Watch Budget')
    await page.dispose()

    serve({ [`${HOST_A}|worker`]: baseSettings({ policy: 'off', coordination: 'off' }) })
    const off = await render()
    expect(off.container.textContent).not.toContain('Watch Budget')
  })

  it('drops numbers not applied when coordination goes off, over a saved Custom pair too', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings({ watch_budget: { reads: 45, wakeups: 9 } }) })
    const page = await render()
    const reads = () => page.container.querySelector<HTMLInputElement>('input[aria-label="Helper Model Reads"]')!
    await typeInto(reads(), '99')
    expect(reads().value).toBe('99')
    await click(buttonWithText(page.container, 'Off')!)
    expect(reads()).toBeNull()
    await click(buttonWithText(page.container, 'Ask Me First')!)
    expect(reads().value).toBe('45')
    expect(posts().every(call => !('watch_budget' in (call.body as object)))).toBe(true)
  })

  it('keeps numbers not applied when turning coordination off fails', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings({ watch_budget: { reads: 45, wakeups: 9 } }) }, { failNext: true })
    const page = await render()
    const reads = () => page.container.querySelector<HTMLInputElement>('input[aria-label="Helper Model Reads"]')!
    await typeInto(reads(), '99')
    await click(buttonWithText(page.container, 'Off')!)
    expect(reads().value).toBe('99')
  })

  it('treats a stale or missing echoed pair as an unsaved change, and retries on the same budget', async () => {
    const row = baseSettings()
    serve({ [`${HOST_A}|worker`]: row }, { stale: true })
    const page = await render()
    await choose('Watch Budget', 'Economy')
    expect(page.container.textContent).toContain('Couldn’t save that change. Try again.')
    expect(trigger('Watch Budget')!.textContent).toContain('Standard')
    expect(page.container.textContent).toContain('30 helper model reads and 12 Agent Chat wakeups per rolling hour.')

    // A legacy-shaped answer that omits the echoed pair is not a save either.
    serve({ [`${HOST_A}|worker`]: baseSettings() }, { legacy: true })
    await choose('Watch Budget', 'Economy')
    expect(page.container.textContent).toContain('Couldn’t save that change. Try again.')
    expect(trigger('Watch Budget')!.textContent).toContain('Standard')

    // A network failure then a retry on the same row.
    const retryRow = baseSettings()
    calls = []
    serve({ [`${HOST_A}|worker`]: retryRow }, { failNext: true })
    await page.dispose()
    const retry = await render()
    await choose('Watch Budget', 'Economy')
    expect(retry.container.textContent).toContain('Couldn’t save that change. Try again.')
    expect(trigger('Watch Budget')!.textContent).toContain('Standard')
    httpMock.mockClear()
    calls = []
    await choose('Watch Budget', 'Economy')
    expect(retry.container.textContent).not.toContain('Couldn’t save that change. Try again.')
    expect(trigger('Watch Budget')!.textContent).toContain('Economy')
    expect(posts()[0]!.body).toEqual({ watch_budget: { reads: 10, wakeups: 4 } })
  })

  it('keeps each bot and dashboard isolated with its own pair', async () => {
    const alpha = baseSettings()
    const beta = baseSettings({ coordination: 'auto', watch_budget: { reads: 10, wakeups: 4 } })
    const rows: Record<string, Json> = { [`${HOST_A}|alpha`]: alpha, [`${HOST_B}|beta`]: beta }
    httpMock.mockImplementation(async (method: string, path: string, body: unknown, host?: string) => {
      calls.push({ method, path, body, host })
      const key = `${host}|${profileOf(path) ?? ''}`
      const row = rows[key]
      if (!row) throw new Error(`unexpected route ${method} ${path} on ${host}`)
      if (method === 'GET') return clone(row)
      const change = body && typeof body === 'object' ? (body as Json) : {}
      if ('watch_budget' in change) row.watch_budget = clone(change.watch_budget)
      if ('coordination' in change) row.coordination = change.coordination
      return clone(row)
    })

    const first = await render({ bot: 'alpha', botName: 'Alpha', host: HOST_A })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.host).toBe(HOST_A)
    expect(calls[0]!.path).toBe('/api/plugins/conduit_push/workstreams/settings?profile=alpha')
    expect(trigger('Watch Budget')!.textContent).toContain('Standard')
    await choose('Watch Budget', 'High')
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ host: HOST_A, path: '/api/plugins/conduit_push/workstreams/settings?profile=alpha' })
    expect(posts()[0]!.body).toEqual({ watch_budget: { reads: 120, wakeups: 48 } })
    expect(alpha.watch_budget).toEqual({ reads: 120, wakeups: 48 })
    expect(beta.watch_budget).toEqual({ reads: 10, wakeups: 4 })
    await choose('Watch Budget', 'Custom')
    await typeInto(first.container.querySelector('input[aria-label="Helper Model Reads"]')!, '239')
    calls = []
    const Form = await Component()
    await act(async () => {
      first.root.render(createElement(Form as never, { bot: 'beta', botName: 'Beta', providers: null, host: HOST_B } as never))
    })
    const second = first
    expect(calls).toHaveLength(1)
    expect(calls[0]!.host).toBe(HOST_B)
    expect(calls[0]!.path).toBe('/api/plugins/conduit_push/workstreams/settings?profile=beta')
    expect(calls.some(call => call.host === HOST_A)).toBe(false)
    expect(trigger('Watch Budget')!.textContent).toContain('Economy')

    await choose('Watch Budget', 'Custom')
    await typeInto(second.container.querySelector('input[aria-label="Helper Model Reads"]')!, '20')
    await typeInto(second.container.querySelector('input[aria-label="Agent Chat Wakeups"]')!, '8')
    await click(buttonWithText(second.container, 'Apply')!)
    expect(posts()).toHaveLength(1)
    expect(posts()[0]).toMatchObject({ host: HOST_B, path: '/api/plugins/conduit_push/workstreams/settings?profile=beta' })
    expect(posts()[0]!.body).toEqual({ watch_budget: { reads: 20, wakeups: 8 } })
    expect(beta.watch_budget).toEqual({ reads: 20, wakeups: 8 })
    expect(alpha.watch_budget).toEqual({ reads: 120, wakeups: 48 })
  })
})

describe('Edit Bot > Work > New Way of Working', () => {
  const toggle = () => [...document.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find(box => box.closest('label')?.textContent?.includes('Use It for This Agent'))

  it('stays away on a host that doesn’t report it', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings() })
    await render()
    expect(toggle()).toBeUndefined()
  })

  it('saves the bot’s own choice, on and off', async () => {
    const row = baseSettings({ managed_work: 'off' })
    serve({ [`${HOST_A}|worker`]: row })
    await render()
    expect(toggle()!.checked).toBe(false)
    await click(toggle()!)
    await click(toggle()!)
    expect(posts().map(post => post.body)).toEqual([{ managed_work: 'on' }, { managed_work: 'off' }])
    expect(toggle()!.checked).toBe(false)
  })

  it('goes back when the save fails', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings({ managed_work: 'on' }) }, { failNext: true })
    await render()
    await click(toggle()!)
    expect(posts()).toHaveLength(1)
    expect(toggle()!.checked).toBe(true)
  })
})

describe('Edit Bot > Work > Running at Once', () => {
  it('has the counts read again, also when the save was not confirmed, and no other setting does', async () => {
    const row = baseSettings({ max_running: 2 })
    const told: string[][] = []
    const off = onWorkLimits((host, bot) => {
      told.push([host, bot, `${posts().length} sent`])
    })
    try {
      serve({ [`${HOST_A}|worker`]: row })
      await render()
      await choose('Watch Budget', 'Economy')
      expect(told).toEqual([])
      await choose('Running at Once', '4')
      expect(posts().at(-1)!.body).toEqual({ max_running: 4 })
      expect(told).toEqual([[HOST_A, 'worker', '2 sent']])
      serve({ [`${HOST_A}|worker`]: row }, { failNext: true })
      await choose('Running at Once', '5')
      expect(told).toHaveLength(2)
      await click([...document.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find(box => box.closest('label')?.textContent?.includes('Coordinate Work'))!)
      expect(posts().at(-1)!.body).toEqual({ policy: 'off' })
      expect(told).toHaveLength(3)
    } finally {
      off()
    }
  })
})

describe('Edit Bot > Work, to a screen reader', () => {
  it('names every picker by the words beside it', async () => {
    serve({ [`${HOST_A}|worker`]: baseSettings() })
    const page = await render()
    const pickers = [...page.container.querySelectorAll('[aria-haspopup="listbox"], [role="radiogroup"]')].filter(el => el.closest('.pset-row')?.querySelector(':scope > span'))
    expect(pickers.length).toBeGreaterThanOrEqual(7)
    for (const el of pickers) expect(el.getAttribute('aria-label')).toBe(el.closest('.pset-row')!.querySelector(':scope > span')!.textContent)
  })
})
