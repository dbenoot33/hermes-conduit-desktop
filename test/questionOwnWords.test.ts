// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: vi.fn(), rpc: vi.fn() } }))
const { gateway } = await import('../src/renderer/src/gateway')
const { parseQuestion } = await import('../src/renderer/src/state/work')
type WorkQuestion = import('../src/renderer/src/state/work').WorkQuestion

const http = gateway.http as unknown as ReturnType<typeof vi.fn>

type CardProps = { question: WorkQuestion; profile?: string; onChanged: () => void }
let QuestionCard: ComponentType<CardProps>

beforeAll(async () => {
  Object.assign(window, {
    conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  })
  // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/WorkPanel.tsx'
  ;({ QuestionCard } = (await import(/* @vite-ignore */ path)) as { QuestionCard: ComponentType<CardProps> })
})

const base = { id: 'P7', kind: 'proposal', status: 'open', refs: ['W3'], title: 'Fix the build', text: 'Which branch?', at: 1, chat: '' }

/** Types into a React-controlled input. */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe("the Work panel's answer in your own words (hermes-conduit issue 4965)", () => {
  beforeEach(() => http.mockReset())

  it('opens the field from Other… beside the choices and posts the words', async () => {
    http.mockResolvedValue({ ok: true })
    const changed = vi.fn()
    const host = document.createElement('div')
    const root = createRoot(host)
    const question = parseQuestion({ ...base, actions: ['answer', 'words', 'dismiss'], choices: ['main', 'dev'] })!
    act(() => root.render(createElement(QuestionCard, { question, profile: 'furina', onChanged: changed })))

    expect(host.querySelector('.work-question-words')).toBeNull()
    const other = [...host.querySelectorAll('button')].find(b => b.textContent === 'Other…')!
    expect(other).toBeDefined()
    act(() => other.click())
    const input = host.querySelector('.work-question-words input') as HTMLInputElement
    act(() => type(input, '  the release branch  '))
    act(() => (host.querySelector('.work-question-words') as HTMLFormElement).requestSubmit())
    await settle()

    expect(http).toHaveBeenCalledTimes(1)
    expect(http.mock.calls[0]![0]).toBe('POST')
    expect(http.mock.calls[0]![1]).toContain('/P7/words')
    expect(JSON.stringify(http.mock.calls[0])).toContain('"text":"the release branch"')
    expect(changed).toHaveBeenCalledTimes(1)
    act(() => root.unmount())
  })

  it('shows the field at once for a question with no choices, and offers no Other… for an older plugin', () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const free = parseQuestion({ ...base, actions: ['answer', 'words', 'dismiss'], choices: [] })!
    act(() => root.render(createElement(QuestionCard, { question: free, onChanged: () => undefined })))
    expect(host.querySelector('.work-question-words input')).not.toBeNull()

    const older = parseQuestion({ ...base, actions: ['answer', 'dismiss'], choices: ['main', 'dev'] })!
    act(() => root.render(createElement(QuestionCard, { question: older, onChanged: () => undefined })))
    expect(host.querySelector('.work-question-words')).toBeNull()
    expect([...host.querySelectorAll('button')].some(b => b.textContent === 'Other…')).toBe(false)
    act(() => root.unmount())
  })
})
