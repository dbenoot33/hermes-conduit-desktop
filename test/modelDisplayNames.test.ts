// @vitest-environment happy-dom
/** The names Hermes sends for its models (`model_displays`), where the lists draw them; the id stays in the tooltip and in what is picked. */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { settle } from './hookHarness'

// `a` is named after another model's id, so it shows its own.
const home = { slug: 'home', name: 'Home Models', is_current: true, models: ['cloud-gpt', 'a', 'b'], model_displays: { 'cloud-gpt': 'GPT-6.1 Sol', a: 'b', b: 'B' } }

beforeEach(() => {
  vi.resetModules()
  setLanguage('en')
  localStorage.clear()
  document.body.replaceChildren()
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => ({ ok: true, result: method === 'model.options' ? { providers: [home] } : {} }),
    httpOutcome: async () => ({ ok: false, error: 'none', code: 404 })
  }
})

async function mount(component: string, props: Record<string, unknown>) {
  const path = `../src/renderer/src/components/${component}`
  const module = (await import(/* @vite-ignore */ path)) as Record<string, unknown>
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(module[component] as never, props as never)))
  await settle()
  return () => act(() => root.unmount())
}

async function type(text: string) {
  const input = document.querySelector<HTMLInputElement>('.model-search-field input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

const named = (selector: string) => [...document.querySelectorAll(selector)].map(e => [e.textContent, e.getAttribute('title')])

describe('the names Hermes sends for its models', () => {
  it('are on the Model panel’s card and matches, and Pin’s name', async () => {
    const nothing = async () => undefined
    const unmount = await mount('ModelPicker', {
      chat: { messages: [], model: 'cloud-gpt', provider: 'home' },
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: nothing,
      setSpeed: nothing,
      setYolo: nothing,
      setApprovalMode: nothing
    })
    expect(named('.model-card-name')).toEqual([['GPT-6.1 Sol', 'cloud-gpt']])
    await type('sol')
    expect(named('.pick-row-name')).toEqual([['GPT-6.1 Sol', 'cloud-gpt']])
    expect(document.querySelector('.pick-row-pin')?.getAttribute('aria-label')).toBe('Pin GPT-6.1 Sol, Home Models')
    unmount()
  })

  it('are on a setting’s row and its page’s card, each resolved once from the id its tooltip keeps', async () => {
    const picked: string[] = []
    const props = { providers: [home], defaultLabel: 'Default', label: 'Model', onChange: (value: string) => void picked.push(value) }
    const unmount = await mount('ModelChooser', { ...props, value: 'home\nb' })
    expect(named('.model-chooser-title')).toEqual([['B', 'b']])
    act(() => document.querySelector<HTMLButtonElement>('.model-chooser-row')!.click())
    await settle()
    expect(named('.model-card-name')).toEqual([['B', 'b']])
    await type('sol')
    act(() => document.querySelector<HTMLElement>('.pick-row-name')!.click())
    await settle()
    expect(picked).toEqual(['home\ncloud-gpt'])
    unmount()
  })

  it('stay on a setting’s row, card and matches when the other model of that name is hidden with Edit', async () => {
    const twins = { ...home, model_displays: { ...home.model_displays, b: 'GPT-6.1 Sol' } }
    const visibility = await import('../src/renderer/src/state/modelVisibility')
    const unmount = await mount('ModelChooser', { providers: [twins], defaultLabel: 'Default', label: 'Model', onChange: () => undefined, value: 'home\ncloud-gpt' })
    expect(named('.model-chooser-title')).toEqual([['cloud-gpt', 'cloud-gpt']])
    act(() => visibility.saveVisibility('', { ...visibility.NOTHING_HIDDEN, hiddenModels: [visibility.modelKey('home', 'b')] }))
    expect(named('.model-chooser-title')).toEqual([['GPT-6.1 Sol', 'cloud-gpt']])
    act(() => document.querySelector<HTMLButtonElement>('.model-chooser-row')!.click())
    await settle()
    expect(named('.model-card-name')).toEqual([['GPT-6.1 Sol', 'cloud-gpt']])
    await type('sol')
    expect(named('.pick-row-name')).toEqual([['GPT-6.1 Sol', 'cloud-gpt'], ['b', 'b']])
    unmount()
  })

  it('are in Edit, with whether each is shown', async () => {
    const unmount = await mount('ModelVisibilityEditor', { providers: [home], openProvider: 'home', onDone: () => undefined })
    expect(named('.visibility-model .pick-row-name')).toEqual([['GPT-6.1 Sol', 'cloud-gpt'], ['a', 'a'], ['B', 'b']])
    expect([...document.querySelectorAll('.visibility-model')].map(e => e.getAttribute('aria-label'))).toEqual(['GPT-6.1 Sol, Visible', 'a, Visible', 'B, Visible'])
    unmount()
  })

  it('read in Edit as they do in the lists once a model of the same name is hidden', async () => {
    const twins = { ...home, model_displays: { ...home.model_displays, b: 'GPT-6.1 Sol' } }
    const visibility = await import('../src/renderer/src/state/modelVisibility')
    const unmount = await mount('ModelVisibilityEditor', { providers: [twins], openProvider: 'home', onDone: () => undefined })
    const names = () => [...document.querySelectorAll('.visibility-model')].map(e => e.getAttribute('aria-label'))
    expect(names()).toEqual(['cloud-gpt, Visible', 'a, Visible', 'b, Visible'])
    act(() => visibility.saveVisibility('', { ...visibility.NOTHING_HIDDEN, hiddenModels: [visibility.modelKey('home', 'b')] }))
    expect(names()).toEqual(['GPT-6.1 Sol, Visible', 'a, Visible', 'b, Hidden'])
    unmount()
  })
})
