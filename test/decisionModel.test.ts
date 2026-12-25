// @vitest-environment happy-dom
/**
 * Edit Bot > Work > Coordination's decision model, through the real component: hidden where the host takes none, a
 * pick or a hand-entered endpoint saved to Hermes' helper slot, the key sent once and never shown, and Test's answer.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { decisionEntryProblem, decisionTestResult, parseWorkSettings, readableOnTheWay } from '../src/renderer/src/state/workSettings'
import * as dialogs from '../src/renderer/src/state/dialogs'
import { settle } from './hookHarness'

type Json = Record<string, unknown>
const httpMock = vi.fn()

vi.mock('../src/renderer/src/gateway', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/gateway')>()
  return {
    ...actual,
    gateway: { ...actual.gateway, http: (method: string, path: string, body?: unknown) => httpMock(method, path, body) },
    shownHostHttp: () => (method: string, path: string, body?: unknown) => httpMock(method, path, body)
  }
})

const JEV = { provider: 'opencode-go', model: 'jev-1.16', endpoint: '', format: 'systemone', has_key: false }
const base = (overrides: Json = {}): Json => ({
  policy: 'lookups', policies: ['off', 'strict', 'lookups'], coordination: 'auto', max_running: 2, max_running_limit: 6,
  after_restart: 'continue', workstream_approvals: 'chats', chat_approvals: 'manual', workstream_model: null, unavailable: '',
  impact_route: 'on', decision_model: JEV, ...overrides
})

let kept: Json
let posts: { path: string; body: Json }[]
let root: Root
let box: HTMLDivElement

beforeEach(() => {
  setLanguage('en')
  posts = []
  httpMock.mockReset()
  httpMock.mockImplementation(async (method: string, path: string, body?: Json) => {
    if (method === 'GET') return kept
    posts.push({ path, body: body ?? {} })
    if (path.includes('test-model')) return { ok: true, works: true, why: '', format: 'decisions', model: 'gpt-6-luna' }
    if (path.startsWith('/api/model/set')) {
      const custom = !!body?.base_url
      kept = { ...kept, decision_model: { provider: body?.provider, model: body?.model, endpoint: body?.base_url ?? '', format: custom ? 'decisions' : 'chat', has_key: custom } }
      return { ok: true }
    }
    kept = { ...kept, ...body }
    return kept
  })
})

afterEach(() => {
  act(() => root.unmount())
  box.remove()
})

async function show(settings: Json) {
  kept = settings
  const path = '../src/renderer/src/components/BotWorkSettings.tsx'
  const { BotWorkSettings } = await import(path)
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
  await act(async () => root.render(createElement(BotWorkSettings, { bot: 'herta', botName: 'Herta', providers: [], host: 'https://a.example' })))
  await act(async () => settle())
}

const button = (name: string) => [...box.querySelectorAll('button')].find(b => b.textContent?.trim() === name) as HTMLButtonElement
const click = async (name: string) => {
  await act(async () => button(name).click())
  await act(async () => settle())
}
const type = async (input: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

describe('the decision model', () => {
  it('says so when Hermes asks again after a yes, and keeps what was typed', async () => {
    const usual = httpMock.getMockImplementation()!
    httpMock.mockImplementation(async (method: string, path: string, body?: Json) => {
      if (!path.startsWith('/api/model/set')) return usual(method, path, body)
      posts.push({ path, body: body ?? {} })
      return { confirm_required: true, confirm_message: 'This one is dear.' }
    })
    vi.spyOn(dialogs, 'ask').mockResolvedValue(true)
    await show(base())
    await click('Enter One by Hand')
    const [model, endpoint] = [...box.querySelectorAll<HTMLInputElement>('.decision-model-form input')]
    await type(model!, 'gpt-6-luna')
    await type(endpoint!, 'https://api.openai.com/v1/decisions')
    await click('Save')
    expect(posts.map(p => p.body.confirm_expensive_model)).toEqual([undefined, true])
    expect(box.querySelector('.error-text')!.textContent).toContain('This one is dear.')
    expect(box.querySelector<HTMLInputElement>('.decision-model-form input')!.value).toBe('gpt-6-luna')
  })

  it('says Hermes chooses when nothing is picked, and that can be tested', async () => {
    await show(base({ decision_model: { provider: '', model: '', endpoint: '', format: '', has_key: false, automatic: true } }))
    expect(box.textContent).toContain('Automatic')
    expect(box.textContent).toContain('Hermes chooses the helper model.')
    expect([...box.querySelectorAll('button')].find(b => b.textContent === 'Test')!.disabled).toBe(false)
  })

  it('stays away on a host that takes none, and unless coordination is automatic', async () => {
    await show(base({ impact_route: undefined, decision_model: undefined }))
    expect(box.textContent).not.toContain('Decision Model')
    act(() => root.unmount())
    box.remove()
    await show(base({ coordination: 'ask' }))
    expect(box.textContent).not.toContain('Decision Model')
  })

  it('saves a hand-entered endpoint and key once, and never shows the key again', async () => {
    await show(base())
    expect(box.textContent).toContain('jev-1.16')
    await click('Enter One by Hand')
    const [model, endpoint, key] = [...box.querySelectorAll<HTMLInputElement>('.decision-model-form input')]
    expect(key!.type).toBe('password')
    expect(button('Save').disabled).toBe(true)
    await type(model!, ' gpt-6-luna ')
    await type(endpoint!, 'https://api.openai.com/v1/decisions')
    await type(key!, 'sk-hand')
    await click('Save')
    expect(posts[0]).toEqual({
      path: '/api/model/set?profile=herta',
      body: { scope: 'auxiliary', task: 'conduit_work_watch', provider: 'custom', model: 'gpt-6-luna', base_url: 'https://api.openai.com/v1/decisions', api_key: 'sk-hand' }
    })
    expect(posts[1]!.body).toEqual({ impact_route: 'on' })
    expect(box.textContent).toContain('https://api.openai.com/v1/decisions')
    expect(box.innerHTML).not.toContain('sk-hand')
    await click('Edit Endpoint')
    const again = box.querySelector<HTMLInputElement>('.decision-model-form input[type=password]')!
    expect([again.value, again.placeholder]).toEqual(['', 'Saved. Type to replace it.'])
    // Left empty, the saved key stays: no blank one is sent over it.
    await click('Save')
    expect(posts[2]!.body).not.toHaveProperty('api_key')
  })

  it('tests the saved model and says what happened', async () => {
    await show(base())
    await click('Test')
    expect(posts.map(p => p.path.split('?')[0])).toEqual(['/api/plugins/conduit_push/workstreams/test-model'])
    expect(box.querySelector('[role=status]')!.textContent).toBe('It works: gpt-6-luna answered.')
  })

  it('turns off without touching the model', async () => {
    await show(base())
    await act(async () => [...box.querySelectorAll('label')].find(l => l.textContent?.includes('Let a Model Pass On Findings'))!.querySelector('input')!.click())
    await act(async () => settle())
    expect(posts).toEqual([{ path: expect.stringContaining('/workstreams/settings'), body: { impact_route: 'off' } }])
    expect(box.textContent).not.toContain('Enter One by Hand')
  })

  it('knows an unset model, a bad address and the host’s reasons', () => {
    expect(parseWorkSettings(base({ decision_model: { provider: 'auto', model: '' } })).decision).toMatchObject({ on: true, model: '', provider: '' })
    expect(parseWorkSettings(base({ decision_model: { provider: '', model: '', automatic: true } })).decision).toMatchObject({ on: true, model: '', automatic: true })
    // A picked model is never also automatic, whatever the host says.
    expect(parseWorkSettings(base({ decision_model: { ...JEV, automatic: true } })).decision?.automatic).toBe(false)
    expect(decisionTestResult({ works: true, model: '' }).text).toBe('It works: the helper model answered.')
    expect(decisionEntryProblem({ model: 'm', endpoint: 'api.openai.com' })).not.toBe('')
    expect(decisionEntryProblem({ model: 'm', endpoint: 'https://me:pw@api.openai.com/v1/decisions' })).toContain('own field')
    expect(decisionEntryProblem({ model: 'm', endpoint: 'http://192.168.1.9:8000/v1' })).toBe('')
    expect(decisionTestResult({ works: false, why: 'http-401' })).toEqual({ works: false, text: 'The provider refused the key.' })
    expect(decisionTestResult(null).works).toBe(false)
  })
})

describe('a key sent to this dashboard', () => {
  it('is called readable only where it is', () => {
    for (const address of ['http://192.168.1.20:9119', 'HTTP://hermes.example.com', 'http://[fd12:3456::1]:9119', 'http://[::ffff:7f:1]:9119']) expect(readableOnTheWay(address), address).toBe(true)
    for (const address of ['https://hermes.example.com', 'http://localhost:9119', 'http://127.0.0.1', 'http://127.1:9119', 'http://0.0.0.0:9119', 'http://[::ffff:127.0.0.1]:9119', 'http://100.101.102.103:9119', 'http://box.tail1234.ts.net', 'http://[fd7a:115c:a1e0::1]:9119', '', undefined])
      expect(readableOnTheWay(address), address).toBe(false)
  })
})
