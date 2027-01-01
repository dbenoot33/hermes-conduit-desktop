// @vitest-environment happy-dom
/**
 * The work panel's one-time tip on a bot's coordination helper, through the real panel, editor section and model list:
 * who it's for, that it stays away until the host says so, that closing it keeps, that it changes nothing itself, and
 * that a pick is saved for the bot it was about.
 */
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { helperPicks, isSmallChatModel } from '../src/renderer/src/state/helperPicks'
import { TIPS_DONE_KEY, doneTips, resetTipsForTests, retireTip } from '../src/renderer/src/state/tips'
import { helperUse, parseWorkSettings, wantsHelperTip } from '../src/renderer/src/state/workSettings'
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

const NONE = { provider: '', model: '', endpoint: '', format: '', has_key: false, automatic: true }
const JEV = { provider: 'opencode-go', model: 'jev-1.16', endpoint: '', format: 'systemone', has_key: false, automatic: false }
const base = (overrides: Json = {}): Json => ({
  policy: 'lookups', policies: ['off', 'strict', 'lookups'], coordination: 'auto', max_running: 2, max_running_limit: 6,
  after_restart: 'continue', workstream_approvals: 'chats', chat_approvals: 'manual', workstream_model: null, unavailable: '',
  impact_route: 'on', decision_model: NONE, managed_work: 'on', ...overrides
})
const PROVIDERS = [
  { slug: 'openrouter', name: 'OpenRouter', models: ['big/one', 'typesafe/jev-1.9', 'google/gemini-3-flash-image', 'google/gemini-3-flash'] },
  { slug: 'opencode-go', name: 'OpenCode Go', models: ['jev-1.9', 'jev-1.16', 'glm-5.3', 'deepseek-v4.1-flash'] },
  { slug: 'own', name: 'Own', models: ['big-chat', 'own-mini'], is_current: true },
  { slug: 'more', name: 'More', models: ['x-nano'] }
]

const work = (ref: string, more: Json = {}): Json => ({ ref, kind: 'workstream', title: ref, status: 'running', session_id: `s-${ref}`, ...more })
let kept: Json | Error
let calls: { method: string; path: string; body?: Json }[]
let root: Root
let box: HTMLDivElement
let WorkPanel: ComponentType<Json>
let BotWorkSettings: ComponentType<Json>
let parseWork: (raw: unknown) => unknown

beforeEach(async () => {
  setLanguage('en')
  localStorage.clear()
  resetTipsForTests()
  Object.assign(window, { conduit: new Proxy({ platform: 'linux' } as Json, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }) })
  Element.prototype.scrollIntoView = () => {}
  kept = base()
  calls = []
  httpMock.mockReset()
  httpMock.mockImplementation(async (method: string, path: string, body?: Json) => {
    calls.push({ method, path, body })
    if (kept instanceof Error) throw kept
    if (path.startsWith('/api/model/set')) kept = { ...kept, decision_model: { ...JEV, provider: body?.provider, model: body?.model } }
    else if (method === 'POST') kept = { ...kept, ...body }
    return kept
  })
  // Paths the node typecheck doesn't follow: the renderer's own, checked by tsconfig.web.json.
  const at = '../src/renderer/src/'
  ;({ WorkPanel } = (await import(/* @vite-ignore */ `${at}components/WorkPanel.tsx`)) as never)
  ;({ BotWorkSettings } = (await import(/* @vite-ignore */ `${at}components/BotWorkSettings.tsx`)) as never)
  ;({ parseWork } = (await import(/* @vite-ignore */ `${at}state/work.ts`)) as never)
  box = document.createElement('div')
  document.body.append(box)
  root = createRoot(box)
})
afterEach(() => {
  act(() => root.unmount())
  box.remove()
  document.querySelectorAll('.shortcuts-backdrop').forEach(node => node.remove())
})

const chose = vi.fn()
const panel = async (items: Json[], props: Json = {}) => {
  const snapshot = parseWork({ ok: true, policy: 'lookups', bot: 'Furina', work: items, counts: {} })
  await act(async () => {
    root.render(createElement(WorkPanel, { profile: 'furina', botName: 'Furina', host: 'https://a.test', snapshot, error: null, onReload: () => {}, onOpenChat: () => {}, onClose: () => {}, onChooseHelper: chose, ...props }))
  })
  await settle()
}
const tip = () => box.querySelector('[data-tip="helperModel"]')
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!
const reads = () => calls.filter(call => call.path.includes('/settings'))

describe('who the helper tip is for', () => {
  const use = (o: Json) => helperUse(parseWorkSettings(base(o)))
  it('knows when the helper does something, and what', () => {
    expect(use({})).toBe('decides')
    expect(use({ impact_route: 'off' })).toBeNull()
    expect(use({ coordination: 'ask' })).toBeNull() // the new way passes findings on only on Automatic
    expect(use({ coordination: 'off' })).toBeNull()
    expect(use({ policy: 'off' })).toBeNull()
    expect(use({ unavailable: 'Too old' })).toBeNull()
    expect(use({ managed_work: 'off' })).toBe('reads')
    expect(use({ managed_work: 'off', coordination: 'ask' })).toBe('reads')
    expect(use({ managed_work: 'off', coordination: 'ask', impact_route: 'off' })).toBe('reads')
    // Hosts from before either setting don't say, so nothing is claimed.
    expect(use({ managed_work: undefined })).toBeNull()
    expect(use({ decision_model: undefined })).toBeNull()
  })

  it('needs two open workstreams and nothing picked', () => {
    const settings = parseWorkSettings(base())
    expect([0, 1, 2, 5].map(n => wantsHelperTip(settings, n))).toEqual([false, false, true, true])
    expect(wantsHelperTip(null, 5)).toBe(false)
    expect(wantsHelperTip(parseWorkSettings(base({ decision_model: JEV })), 5)).toBe(false)
    expect(wantsHelperTip(parseWorkSettings(base({ decision_model: { ...NONE, automatic: undefined } })), 5)).toBe(false)
  })
})

describe('the models suggested for it', () => {
  it('puts the newest decision model of each provider first, then small chat models, the bot’s provider leading', () => {
    expect(helperPicks(PROVIDERS, true)).toEqual({
      decide: [{ provider: 'openrouter', model: 'typesafe/jev-1.9' }, { provider: 'opencode-go', model: 'jev-1.16' }],
      chat: [{ provider: 'own', model: 'own-mini' }, { provider: 'openrouter', model: 'google/gemini-3-flash' }, { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }]
    })
  })
  it('leaves decision models out where the helper has to write, or where Conduit couldn’t ask one', () => {
    expect(helperPicks(PROVIDERS, false).decide).toEqual([])
    expect(helperPicks([{ slug: 'elsewhere', name: 'E', models: ['jev-1.16', 'big'] }], true)).toEqual({ decide: [], chat: [] })
    expect(helperPicks(null, true)).toEqual({ decide: [], chat: [] })
  })
  it('leaves out a provider that’s signed out and models hidden or unavailable, taking the next one', () => {
    const go = { slug: 'opencode-go', name: 'OpenCode Go', models: ['jev-1.16', 'jev-1.14', 'a-mini', 'b-mini'] }
    expect(helperPicks([{ ...go, authenticated: false }], true)).toEqual({ decide: [], chat: [] })
    const next = { decide: [{ provider: 'opencode-go', model: 'jev-1.14' }], chat: [{ provider: 'opencode-go', model: 'b-mini' }] }
    expect(helperPicks([{ ...go, unavailable_models: ['jev-1.16', 'a-mini'] }], true)).toEqual(next)
    expect(helperPicks([go], true, (_provider, model) => ['jev-1.16', 'a-mini'].includes(model))).toEqual(next)
  })
  it('reads small from whole words', () => {
    expect(['gpt-5-mini', 'claude-haiku-4.5', 'x/grok-5-fast'].every(isSmallChatModel)).toBe(true)
    expect(['minimax-m3', 'gemini-3-pro', 'gpt-5-mini-tts', 'gemini-3-flash-image', 'openai/o4-mini-deep-research'].some(isSmallChatModel)).toBe(false)
  })
})

describe('the tip in the work panel', () => {
  it('shows with two open, says what does the job now, and writes nothing', async () => {
    await panel([work('W1'), work('W2')])
    expect(tip()?.textContent).toContain('Pick a helper for Furina’s workstreams')
    expect(tip()?.textContent).toContain('normally Furina’s main chat model')
    expect(tip()?.textContent).toContain('Jev')
    expect(reads().map(call => call.path)).toEqual(['/api/plugins/conduit_push/workstreams/settings?profile=furina'])
    expect(calls.every(call => call.method === 'GET')).toBe(true)
    // The rest of the panel is there and usable under it.
    expect(box.querySelectorAll('.work-card')).toHaveLength(2)
  })

  it('doesn’t name a decision model where the helper has to write', async () => {
    kept = base({ managed_work: 'off', coordination: 'ask' })
    await panel([work('W1'), work('W2')])
    expect(tip()?.textContent).toContain('reads what they report and tells Furina')
    expect(tip()?.textContent).not.toContain('Jev')
  })

  it('asks nothing with fewer than two open: finished work and other bots’ asks don’t count', async () => {
    await panel([work('W1'), work('W2', { status: 'done' }), work('A1', { kind: 'ask_in' }), work('W3', { from_call: 'phone' })])
    expect(tip()).toBeNull()
    expect(reads()).toEqual([])
  })

  it('stays away until the host answers, and when it can’t', async () => {
    let answer: (v: Json) => void = () => {}
    httpMock.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)))
    await panel([work('W1'), work('W2')])
    expect(tip()).toBeNull()
    await act(async () => answer(base()))
    expect(tip()).not.toBeNull()
    act(() => root.render(null))
    kept = new Error('offline')
    await panel([work('W1'), work('W2')])
    expect(tip()).toBeNull()
  })

  it.each([['picked', { decision_model: JEV }], ['coordination off', { coordination: 'off' }], ['an older plugin', { decision_model: undefined, impact_route: undefined }]])('isn’t shown with %s', async (_name, more) => {
    kept = base(more)
    await panel([work('W1'), work('W2')])
    expect(tip()).toBeNull()
  })

  it('isn’t shown where Edit Bot can’t open, or behind an open workstream', async () => {
    await panel([work('W1'), work('W2')], { onChooseHelper: undefined })
    expect(tip()).toBeNull()
    await panel([work('W1'), work('W2')], { hidden: true })
    expect(tip()).toBeNull()
    expect(reads()).toEqual([])
  })

  it.each(['Not now', 'Close'])('%s puts it away for good, for every bot, without a write', async label => {
    await panel([work('W1'), work('W2')])
    act(() => (label === 'Close' ? tip()!.querySelector<HTMLButtonElement>('.tip-card-close')! : button(label, box)).click())
    expect(tip()).toBeNull()
    expect(JSON.parse(localStorage.getItem(TIPS_DONE_KEY)!)).toEqual(['helperModel'])
    // A later run, another bot.
    act(() => root.render(null))
    resetTipsForTests()
    calls = []
    await panel([work('W1'), work('W2')], { profile: 'nahida', botName: 'Nahida' })
    expect(tip()).toBeNull()
    expect(calls).toEqual([])
    expect(chose).not.toHaveBeenCalled()
  })

  it('tries a failed read again while the panel stays open', async () => {
    vi.useFakeTimers()
    try {
      kept = new Error('restarting')
      await act(async () => void panel([work('W1'), work('W2')]))
      await act(async () => vi.advanceTimersByTimeAsync(4900))
      expect(reads()).toHaveLength(1)
      kept = base()
      await act(async () => vi.advanceTimersByTimeAsync(200))
      expect(reads()).toHaveLength(2)
      expect(tip()).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([['an older plugin', 404], ['a tip put away meanwhile', 500]])('stops asking after a failed read: %s', async (_name, code) => {
    vi.useFakeTimers()
    try {
      kept = Object.assign(new Error('no'), { code })
      await act(async () => void panel([work('W1'), work('W2')]))
      await act(async () => vi.advanceTimersByTimeAsync(0))
      if (code !== 404) retireTip('helperModel')
      await act(async () => vi.advanceTimersByTimeAsync(200_000))
      expect(reads()).toHaveLength(code === 404 ? 1 : 2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('isn’t shown on an earlier list while the work can’t be read', async () => {
    await panel([work('W1'), work('W2')])
    expect(tip()).not.toBeNull()
    await panel([work('W1'), work('W2')], { error: 'offline' })
    expect(tip()).toBeNull()
    expect(box.querySelectorAll('.work-card')).toHaveLength(2)
    await panel([work('W1'), work('W2')])
    expect(tip()).not.toBeNull()
  })

  it('asks anew when work opens again, never showing on the old answer', async () => {
    await panel([work('W1'), work('W2')])
    await panel([work('W1')])
    expect(tip()).toBeNull()
    kept = base({ decision_model: JEV })
    await panel([work('W1'), work('W2')])
    expect(reads()).toHaveLength(2)
    expect(tip()).toBeNull()
  })

  it('Choose a helper model leads to the list and stays until that opens', async () => {
    await panel([work('W1'), work('W2')])
    act(() => button('Choose a helper model', box).click())
    expect(chose).toHaveBeenCalledTimes(1)
    expect(doneTips().has('helperModel')).toBe(false)
    expect(calls.every(call => call.method === 'GET')).toBe(true)
  })

  it('reads the settings of the bot it’s shown for', async () => {
    await panel([work('W1'), work('W2')])
    kept = base({ decision_model: JEV })
    await panel([work('W1'), work('W2')], { profile: 'nahida', botName: 'Nahida' })
    expect(tip()).toBeNull()
    expect(reads().at(-1)?.path).toContain('profile=nahida')
  })
})

describe('Edit Bot > Work, led to by the tip', () => {
  const editor = async (props: Json = {}) => {
    await act(async () => root.render(createElement(BotWorkSettings, { bot: 'nahida', botName: 'Nahida', providers: PROVIDERS, ...props })))
    await settle()
  }
  const list = () => document.querySelector('.model-chooser')

  it('opens the bot’s model list with the suggestions over the default and every provider kept', async () => {
    await editor({ opensHelper: true })
    expect(doneTips().has('helperModel')).toBe(true)
    const text = list()!.textContent!
    for (const part of ['Automatic', 'Recommended', 'Decision models', 'jev-1.16', 'Small, fast chat models', 'OpenCode Go']) expect(text).toContain(part)
    expect(text.indexOf('Decision models')).toBeLessThan(text.indexOf('Small, fast chat models'))
    // Left without a pick: nothing is saved, and it doesn't open by itself again.
    act(() => list()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click())
    expect(list()).toBeNull()
    expect(calls.filter(call => call.method === 'POST')).toEqual([])
    expect(button('Enter One by Hand')).toBeTruthy()
  })

  it('saves a suggestion for that bot alone', async () => {
    await editor({ opensHelper: true })
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('.model-suggested .pick-row')].find(b => b.textContent!.includes('jev-1.16'))!.click())
    await settle()
    expect(calls.filter(call => call.path.startsWith('/api/model/set'))).toEqual([
      { method: 'POST', path: '/api/model/set?profile=nahida', body: { scope: 'auxiliary', task: 'conduit_work_watch', provider: 'opencode-go', model: 'jev-1.16' } }
    ])
  })

  it('keeps the tip when the list couldn’t open', async () => {
    kept = new Error('offline')
    await editor({ opensHelper: true })
    expect(list()).toBeNull()
    expect(doneTips().has('helperModel')).toBe(false)
    kept = base()
    await act(async () => button('Try Again', box).click())
    await settle()
    expect(list()).not.toBeNull()
    expect(doneTips().has('helperModel')).toBe(true)
  })

  it('keeps the tip when passing on was switched off meanwhile, so there’s no list to open', async () => {
    kept = base({ impact_route: 'off' })
    await editor({ opensHelper: true })
    expect(list()).toBeNull()
    expect(doneTips().has('helperModel')).toBe(false)
  })

  it('stays closed when opened any other way, and says what Automatic uses', async () => {
    await editor()
    expect(list()).toBeNull()
    expect(box.textContent).toContain('It only decides who hears about a finding.')
    expect(box.textContent).toContain('Automatic normally uses Nahida’s main chat model.')
  })

  it('under Ask Me First the model that reads along can be picked, without touching the switch', async () => {
    kept = base({ managed_work: 'off', coordination: 'ask' })
    await editor({ opensHelper: true })
    expect(list()!.textContent).not.toContain('Decision models')
    await act(async () => document.querySelector<HTMLButtonElement>('.model-suggested .pick-row')!.click())
    await settle()
    expect(box.textContent).toContain('Watch Model')
    expect(box.textContent).not.toContain('Let a Model Pass On Findings')
    expect(calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/api/model/set?profile=nahida'])
  })
})
