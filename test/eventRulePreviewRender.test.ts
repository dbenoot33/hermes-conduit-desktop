// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { newRule, type EventRule, type EventSample, type PreviewOutcome } from '../src/renderer/src/state/connectorEvents'

const COMPONENT = '../src/renderer/src/components/BotEvents.tsx'
let node: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.assign(window, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>,
    { get: (target, key: string) => key in target ? target[key] : () => () => {} }) })
  node = document.createElement('div')
  document.body.append(node)
  root = createRoot(node)
})

afterEach(async () => {
  await act(() => root.unmount())
  node.remove()
  vi.unstubAllGlobals()
})

it('runs a user-entered fixture without saving, and hides a result after a filter edit', async () => {
  const { EventRulePreview } = await import(/* @vite-ignore */ COMPONENT) as {
    EventRulePreview: ComponentType<{ rule: EventRule; test: (rule: EventRule, sample: EventSample) => Promise<PreviewOutcome>; disabled: boolean }>
  }
  const test = vi.fn(async (): Promise<PreviewOutcome> => 'match')
  const initial = { ...newRule('slack'), words: ['dispatch'] }
  const props = { rule: initial, test, disabled: false }
  await act(() => root.render(createElement(EventRulePreview, props)))
  const pane = node.querySelector('details')!
  pane.open = true
  const button = pane.querySelector('button')!
  expect(button.disabled).toBe(true)
  const text = pane.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Dispatch is ready')
    text.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(button.disabled).toBe(false)
  await act(async () => button.click())
  expect(test).toHaveBeenCalledExactlyOnceWith(initial, { text: 'Dispatch is ready' })
  expect(pane.querySelector('[role="status"]')?.textContent).toBe('This rule matches.')
  expect(node.textContent).toContain('No event is sent and no rule is saved')
  await act(() => root.render(createElement(EventRulePreview, { ...props, rule: { ...initial, words: ['new filter'] } })))
  expect(pane.querySelector('[role="status"]')?.textContent).toBe('')
})

it('pins Test Rule to the editor host and discards the sample on a same-name bot switch', async () => {
  const { BotEvents } = await import(/* @vite-ignore */ COMPONENT)
  const http = vi.fn(async (method: string, _path: string, _body: unknown, _timeout: unknown, host: string) => ({
    ok: true,
    result: method === 'GET'
      ? { supported: true, supports_preview: host === 'alpha', rules: [{ id: 'er_1', source: 'slack', delivery: 'wake' }] }
      : { ok: true, outcome: 'shadowed' }
  }))
  Object.assign(window.conduit, { httpOutcome: http })
  const show = (host: string) => act(async () => root.render(createElement(BotEvents, { host, bot: 'Ops', botName: 'Ops' })))
  const edit = () => act(async () => node.querySelector<HTMLButtonElement>('.bot-holds-list button')!.click())
  await show('alpha')
  await edit()
  const pane = node.querySelector<HTMLDetailsElement>('details.bot-event-editor')!
  pane.open = true
  const text = pane.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Synthetic example')
    text.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => pane.querySelector('button')!.click())
  expect(pane.textContent).toContain('An earlier rule matches first.')
  await show('beta')
  expect(node.contains(text)).toBe(false)
  await edit()
  expect(node.textContent).not.toContain('Test Rule')
  expect(http.mock.calls.map(([method, path, , , host]) => [method, path, host])).toEqual([
    ['GET', '/api/plugins/conduit_push/event-routes?profile=Ops', 'alpha'],
    ['POST', '/api/plugins/conduit_push/event-routes/preview?profile=Ops', 'alpha'],
    ['GET', '/api/plugins/conduit_push/event-routes?profile=Ops', 'beta']
  ])
})

it('sends a webhook sample as route, event type and action', async () => {
  const { EventRulePreview } = await import(/* @vite-ignore */ COMPONENT) as {
    EventRulePreview: ComponentType<{ rule: EventRule; test: (rule: EventRule, sample: EventSample) => Promise<PreviewOutcome>; disabled: boolean }>
  }
  const test = vi.fn(async (): Promise<PreviewOutcome> => 'no_match')
  const rule = newRule('webhook')
  await act(() => root.render(createElement(EventRulePreview, { rule, test, disabled: false })))
  const pane = node.querySelector('details')!
  pane.open = true
  const type = (label: string, value: string) => {
    const input = pane.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  expect(pane.querySelector('[aria-label="Senders"]')).toBeNull()
  await act(() => {
    type('Webhook or MCP Event', 'github')
    type('Event types', 'pull_request')
    type('Event action', 'opened')
    type('Sample headline', 'Fix the build')
    type('Sample message', 'CI is red')
  })
  const button = [...pane.querySelectorAll('button')].find(b => b.textContent === 'Run Test')!
  await act(async () => button.click())
  expect(test).toHaveBeenCalledExactlyOnceWith(rule, {
    route: 'github', event_type: 'pull_request', action: 'opened', headline: 'Fix the build', text: 'CI is red'
  })
  expect(pane.querySelector('[role="status"]')?.textContent).toBe('This rule does not match.')
})

it('keeps the sample while the platform is edited, until the fields change shape', async () => {
  const { previewPaneKey } = await import(/* @vite-ignore */ COMPONENT) as { previewPaneKey: (source: string) => string }
  expect(previewPaneKey('i')).toBe(previewPaneKey('irc'))
  expect(previewPaneKey('slack')).toBe(previewPaneKey('email'))
  expect(previewPaneKey('webhook')).not.toBe(previewPaneKey('slack'))
})

it('sends the sample trimmed, without blank fields, and holds the fields while a test runs', async () => {
  const { EventRulePreview, sentSample } = await import(/* @vite-ignore */ COMPONENT) as {
    EventRulePreview: ComponentType<{ rule: EventRule; test: (rule: EventRule, sample: EventSample) => Promise<PreviewOutcome>; disabled: boolean }>
    sentSample: (sample: EventSample) => EventSample
  }
  expect(sentSample({ sender: ' alice@acme.com ', place: '   ', text: 'Hi' })).toEqual({ sender: 'alice@acme.com', text: 'Hi' })
  let answer: (outcome: PreviewOutcome) => void = () => {}
  const test = vi.fn(() => new Promise<PreviewOutcome>(resolve => { answer = resolve }))
  const rule = newRule('slack')
  await act(() => root.render(createElement(EventRulePreview, { rule, test, disabled: false })))
  const pane = node.querySelector('details')!
  pane.open = true
  const text = pane.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, '  Dispatch  ')
    text.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const button = [...pane.querySelectorAll('button')].find(b => b.textContent === 'Run Test')!
  await act(async () => button.click())
  expect(test).toHaveBeenCalledExactlyOnceWith(rule, { text: 'Dispatch' })
  expect(text.disabled).toBe(true)
  await act(async () => answer('match'))
  expect(text.disabled).toBe(false)
  expect(pane.querySelector('[role="status"]')?.textContent).toBe('This rule matches.')
})

it('invalidates a Test Rule verdict on successful rules refresh but keeps the sample', async () => {
  const { BotEvents } = await import(/* @vite-ignore */ COMPONENT)
  const draft = { id: 'er_draft', source: 'slack', delivery: 'wake' }
  let reads = 0
  let decide: (value: unknown) => void = () => {}
  let previews = 0
  const http = vi.fn(async (method: string) => {
    if (method === 'GET') {
      reads++
      if (reads === 2) throw new Error('Temporary read failure')
      return { ok: true, result: {
        supported: true, supports_preview: true,
        rules: reads === 1 ? [draft] : [{ ...draft, id: `er_earlier_${reads}` }, draft]
      } }
    }
    previews++
    if (previews === 2) return new Promise(resolve => { decide = resolve })
    return { ok: true, result: { ok: true, outcome: previews === 1 ? 'match' : 'shadowed' } }
  })
  Object.assign(window.conduit, { httpOutcome: http })
  await act(async () => root.render(createElement(BotEvents, { host: 'alpha', bot: 'Ops', botName: 'Ops' })))
  await act(async () => node.querySelector<HTMLButtonElement>('.bot-holds-list button')!.click())
  const pane = node.querySelector<HTMLDetailsElement>('details.bot-event-editor')!
  pane.open = true
  const sample = pane.querySelector('textarea')!
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(sample, 'Synthetic example')
    sample.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const run = () => act(async () => pane.querySelector('button')!.click())
  const refresh = () => act(async () => [...node.querySelectorAll('button')].find(b => b.textContent === 'Refresh')!.click())
  const verdict = () => pane.querySelector('[role="status"]')?.textContent
  await run()
  expect(verdict()).toBe('This rule matches.')
  await refresh()
  expect(verdict()).toBe('This rule matches.')
  await refresh()
  expect(verdict()).toBe('')
  expect(sample.value).toBe('Synthetic example')
  await run()
  await refresh()
  await act(async () => decide({ ok: true, result: { ok: true, outcome: 'match' } }))
  expect(verdict()).toBe('')
  expect(node.contains(sample)).toBe(true)
  expect(sample.value).toBe('Synthetic example')
  await run()
  expect(verdict()).toBe('An earlier rule matches first.')
  expect(http.mock.calls.map(([method]) => method)).toEqual(['GET', 'POST', 'GET', 'GET', 'POST', 'GET', 'POST'])
})
