// @vitest-environment happy-dom
/**
 * Desktop issue 1158: the Model panel's layout A (a title bar with the
 * buttons, the model and provider across the card, rows that lead with their
 * provider's logo, Fast mode and the approval mode in one card) and the
 * Context panel's layout A with layout B's prompt cache pill (the percent
 * first, the legend under the bar with Free last, usage as tiles), with the
 * reasoning as layout B's row of named steps (Eric 2026-12-05).
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { settle } from './hookHarness'

const breakdown = {
  context_max: 200_000,
  context_used: 86_400,
  context_percent: 43.2,
  categories: [
    { id: 'system', label: 'System prompt', tokens: 6_200, color: 'purple' },
    { id: 'tools', label: 'Tools', tokens: 14_800, color: 'blue' },
    { id: 'messages', label: 'Messages', tokens: 65_400, color: 'orange' }
  ]
}
const usage = { input_tokens: 412_300, output_tokens: 38_900, cache_read_tokens: 0, api_call_count: 27, cost_usd: 1.84, cost_status: 'estimated' }

beforeEach(() => {
  setLanguage('en')
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => (method === 'session.context_breakdown' ? { ok: true, result: breakdown } : { ok: true, result: { providers: [] } }),
    httpOutcome: async (_method: string, path: string) => (path.includes('/sessions/usage') ? { ok: true, result: usage } : { ok: false, error: 'none', code: 404 })
  }
})

async function mount(component: 'ModelPicker' | 'ContextPanel', props: Record<string, unknown>) {
  const path = `../src/renderer/src/components/${component}`
  const module = (await import(/* @vite-ignore */ path)) as Record<string, unknown>
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(module[component] as never, props as never)))
  await settle()
  return { host, unmount: () => act(() => root.unmount()) }
}

describe('the Model panel, layout A with layout B\'s steps and tiles', () => {
  it('puts the buttons in a title bar and gives the model and provider the card, each whole in a tooltip', async () => {
    const { host, unmount } = await mount('ModelPicker', {
      chat: { messages: [], model: 'claude-sonnet-4.5', provider: 'example-gateway', approvalMode: 'smart' },
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: async () => undefined,
      setSpeed: async () => undefined,
      setYolo: async () => undefined,
      setApprovalMode: async () => undefined
    })
    const bar = host.querySelector('.model-card > .model-card-bar')!
    expect(bar.querySelector('.model-card-title')?.textContent).toBe('Model')
    expect(bar.querySelector('button[aria-label="Close"]')).not.toBeNull()
    const head = host.querySelector('.model-card > .model-card-head')!
    expect(head.querySelector('button')).toBeNull()
    expect(head.querySelector('.model-card-name')?.getAttribute('title')).toBe('claude-sonnet-4.5')
    expect(head.querySelector('.model-card-provider')?.getAttribute('title')).toBe('example-gateway')
    // Fast mode and the approval mode, one card.
    const rows = [...host.querySelectorAll('.model-switches > .model-switch')].map(r => r.textContent ?? '')
    expect(rows[0]).toContain('Fast mode')
    expect(rows[1]).toContain('Approval mode')
    unmount()
  })
  it('draws the reasoning as named steps, the picked one checked and named with its place', async () => {
    const picked: string[] = []
    const { host, unmount } = await mount('ModelPicker', {
      chat: { messages: [], model: 'm', provider: 'p', reasoning: 'high' },
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: async (level: string) => void picked.push(level),
      setSpeed: async () => undefined,
      setYolo: async () => undefined,
      setApprovalMode: async () => undefined
    })
    const steps = [...host.querySelectorAll('.reasoning-steps-row > button[role="radio"]')]
    expect(steps.map(s => s.textContent)).toEqual(['Off', 'Min', 'Low', 'Med', 'High', 'XHigh', 'Max', 'Ultra'])
    expect(steps.map(s => s.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false', 'false', 'true', 'false', 'false', 'false'])
    expect(host.querySelector('.reasoning-steps-head b')?.textContent).toBe('High · step 5 of 8')
    expect(host.querySelector('.reasoning-bars')).toBeNull()
    await act(async () => (steps[6] as HTMLButtonElement).click())
    await settle()
    expect(picked).toEqual(['max'])
    unmount()
  })
  it('reads a hand-written saved off level as Off on the steps, not as a level of its own', async () => {
    const { host, unmount } = await mount('ModelPicker', {
      chat: { messages: [], model: 'm', provider: 'p', reasoning: 'off' },
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: async () => undefined,
      setSpeed: async () => undefined,
      setYolo: async () => undefined,
      setApprovalMode: async () => undefined
    })
    const steps = [...host.querySelectorAll('.reasoning-steps-row > button[role="radio"]')]
    expect(steps.map(s => s.textContent)).toEqual(['Off', 'Min', 'Low', 'Med', 'High', 'XHigh', 'Max', 'Ultra'])
    expect(steps.map(s => s.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false', 'false', 'false', 'false', 'false', 'false'])
    expect(host.querySelector('.reasoning-steps-head b')?.textContent).toBe('Off · step 1 of 8')
    unmount()
  })
  it('offers only the levels the chat\'s model takes, and names one it runs on that isn\'t among them', async () => {
    vi.resetModules()
    ;(window as unknown as { conduit: { rpcOutcome: unknown } }).conduit.rpcOutcome = async (method: string) =>
      method === 'model.options'
        ? { ok: true, result: { providers: [{ slug: 'gufo', name: 'Gufo', aliases: ['custom:gufo'], is_current: true, models: ['qwen'], capabilities: { qwen: { reasoning_efforts: ['none', 'low', 'medium', 'max'] } } }] } }
        : { ok: true, result: {} }
    const picked: string[] = []
    const props = {
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: async (level: string) => void picked.push(level),
      setSpeed: async () => undefined,
      setYolo: async () => undefined,
      setApprovalMode: async () => undefined
    }
    const steps = (host: HTMLElement) => [...host.querySelectorAll('.reasoning-steps-row > button[role="radio"]')]
    const chat = await mount('ModelPicker', { ...props, chat: { messages: [], model: 'qwen', provider: 'custom:gufo', reasoning: 'high' } })
    expect(steps(chat.host).map(s => s.textContent)).toEqual(['Off', 'Low', 'Med', 'Max'])
    expect(steps(chat.host).some(s => s.getAttribute('aria-checked') === 'true')).toBe(false)
    expect(chat.host.querySelector('.reasoning-steps-head b')?.textContent).toBe('High')
    act(() => { chat.host.querySelector('.reasoning-steps-row')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })) })
    await settle()
    expect(picked).toEqual(['max'])
    chat.unmount()
    // Above every level offered, a step up leaves it: it never lowers it.
    const over = await mount('ModelPicker', { ...props, chat: { messages: [], model: 'qwen', provider: 'custom:gufo', reasoning: 'ultra' } })
    const press = (key: string) => act(() => { over.host.querySelector('.reasoning-steps-row')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    picked.length = 0
    press('ArrowRight')
    await settle()
    expect(picked).toEqual([])
    press('ArrowLeft')
    await settle()
    expect(picked).toEqual(['max'])
    over.unmount()
    // A new draft has no model of its own yet: the profile's, on its current provider.
    const draft = await mount('ModelPicker', { ...props, chat: { messages: [] }, defaultModel: 'qwen' })
    expect(steps(draft.host).map(s => s.textContent)).toEqual(['Off', 'Low', 'Med', 'Max'])
    draft.unmount()
  })
  it('names a raw saved level in the steps head as the Model settings do', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const path = '../src/renderer/src/components/' + 'ModelSheet'
    const { ReasoningSteps } = (await import(/* @vite-ignore */ path)) as { ReasoningSteps: never }
    act(() =>
      root.render(createElement(ReasoningSteps, { levels: ['minimal', 'high', 'max'], value: 'false', onPick: () => undefined } as never))
    )
    await settle()
    expect(host.querySelector('.reasoning-steps-head b')?.textContent).toBe('Off')
    act(() => root.unmount())
    host.remove()
  })
  it('draws Pinned and recent as tiles, two to a row, each with its logo, Pin, the model and its provider', async () => {
    // A fresh catalog: the earlier tests' panels kept Hermes' empty answer.
    vi.resetModules()
    localStorage.setItem('conduit.modelQuickPicks.', JSON.stringify({ pinned: [{ model: 'gemini-3-pro', provider: 'google' }], recent: [{ model: 'gpt-5.1', provider: 'openai' }] }))
    ;(window as unknown as { conduit: { rpcOutcome: unknown } }).conduit.rpcOutcome = async (method: string) =>
      method === 'model.options'
        ? { ok: true, result: { providers: [{ slug: 'google', name: 'Google', models: ['gemini-3-pro'] }, { slug: 'openai', name: 'OpenAI', models: ['gpt-5.1'] }] } }
        : { ok: true, result: {} }
    const { host, unmount } = await mount('ModelPicker', {
      chat: { messages: [], model: 'm', provider: 'p' },
      onClose: () => undefined,
      setModel: async () => ({ kind: 'switched' }),
      setReasoning: async () => undefined,
      setSpeed: async () => undefined,
      setYolo: async () => undefined,
      setApprovalMode: async () => undefined
    })
    const section = host.querySelector('.model-quick-tiles')!
    expect(section.querySelector('.model-group-name')?.textContent).toBe('Pinned and recent')
    const tiles = [...section.querySelectorAll('.model-quick-grid > .pick-tile-wrap')]
    expect(tiles.map(tile => [tile.querySelector('.pick-tile-name')?.textContent, tile.querySelector('.pick-tile-provider')?.textContent])).toEqual([
      ['gemini-3-pro', 'Google'],
      ['gpt-5.1', 'OpenAI']
    ])
    expect(tiles[0]!.querySelector('.pick-row-pin.pinned')).not.toBeNull()
    expect(tiles[1]!.querySelector('.pick-row-pin.pinned')).toBeNull()
    unmount()
  })
})

describe('the Context panel, layout A with the cache pill', () => {
  it('says the percent first, the legend under the bar with Free last, the cache as a pill and usage as tiles', async () => {
    const { host, unmount } = await mount('ContextPanel', {
      chat: { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p', cacheWarmUntil: Date.now() / 1000 + 240 },
      running: false,
      onClose: () => undefined,
      onCompress: () => undefined
    })
    expect(host.querySelector('.context-hero .context-percent')?.textContent).toBe('43%')
    expect(host.querySelector('.context-bar')?.getAttribute('aria-label')).toBe('Window usage: 43%')
    expect(host.querySelector('.context-hero-text')?.textContent).toContain('86,400 of 200,000 tokens')
    expect(host.querySelector('.context-hero .context-cache-pill.live')?.textContent).toMatch(/^Prompt cache live · /)
    const legend = [...host.querySelectorAll('.context-legend .context-row')].map(r => r.textContent)
    expect(legend).toEqual(['System prompt6,200', 'Tools14,800', 'Messages65,400', 'Free113,600'])
    const tiles = [...host.querySelectorAll('.usage-tiles .usage-tile')].map(t => [t.querySelector('.usage-tile-label')?.textContent, t.classList.contains('cost')])
    // No cache reads, so no tile for them; the prompt cache is the pill, not a tile.
    expect(tiles).toEqual([
      ['Input', false],
      ['Output', false],
      ['Estimated cost', true],
      ['API calls', false]
    ])
    // An older plugin keeps no last turn: no disclosure and no cache tiles.
    expect(host.querySelector('.usage-last-turn')).toBeNull()
    unmount()
  })
  it('shows the chat’s Cache writes and Reasoning, and rounds its cache hit share half up', async () => {
    const withUsage = (result: Record<string, unknown>) => {
      ;(window as unknown as { conduit: { httpOutcome: unknown } }).conduit.httpOutcome = async (_method: string, path: string) =>
        path.includes('/sessions/usage') ? { ok: true, result } : { ok: false, error: 'none', code: 404 }
    }
    const chat = { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p' }
    // 23 cached of 40 prompt tokens is 57.5%: half a percent and up rounds up.
    withUsage({ input_tokens: 17, output_tokens: 10, cache_read_tokens: 23, reasoning_tokens: 12, api_call_count: 9, cost_status: 'unknown' })
    const first = await mount('ContextPanel', { chat, running: false, onClose: () => undefined, onCompress: () => undefined })
    const tiles = [...first.host.querySelectorAll('.usage-tiles .usage-tile')].map(t => [t.querySelector('.usage-tile-label')?.textContent, t.querySelector('.usage-tile-value')?.textContent])
    expect(tiles).toEqual([
      ['Input', '17'],
      ['Output', '10'],
      ['Cache reads', '23'],
      ['Reasoning', '12'],
      ['Cache hit', '58%'],
      ['Cost', 'Not reported by this host'],
      ['API calls', '9']
    ])
    first.unmount()
    withUsage({ input_tokens: 17, output_tokens: 10, cache_write_tokens: 250, cost_status: 'unknown' })
    const second = await mount('ContextPanel', { chat, running: false, onClose: () => undefined, onCompress: () => undefined })
    expect([...second.host.querySelectorAll('.usage-tiles .usage-tile')].map(t => [t.querySelector('.usage-tile-label')?.textContent, t.querySelector('.usage-tile-value')?.textContent])).toEqual([
      ['Input', '17'],
      ['Output', '10'],
      ['Cache writes', '250'],
      ['Cost', 'Not reported by this host'],
      ['API calls', '0']
    ])
    second.unmount()
  })
  it('draws the Last reply disclosure collapsed, with a Reply speed label and only its measured tiles', async () => {
    ;(window as unknown as { conduit: { httpOutcome: unknown } }).conduit.httpOutcome = async (_method: string, path: string) =>
      path.includes('/sessions/usage')
        ? { ok: true, result: {
            input_tokens: 1700, output_tokens: 170, cache_read_tokens: 3900, api_call_count: 9, cost_status: 'unknown',
            last_turn: { tokens_per_s: 42.5, ttft_s: 0.4, input_tokens: 100, output_tokens: 85, cache_read_tokens: 1900, cache_write_tokens: 0 }
          } }
        : { ok: false, error: 'none', code: 404 }
    const { host, unmount } = await mount('ContextPanel', {
      chat: { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p' },
      running: false,
      onClose: () => undefined,
      onCompress: () => undefined
    })
    const details = host.querySelector('details.usage-last-turn') as HTMLDetailsElement | null
    expect(details).not.toBeNull()
    // Collapsed by default, so the chat's totals stay the whole visible card.
    expect(details?.open).toBe(false)
    expect(details?.querySelector('summary')?.textContent).toBe('Last reply')
    const tiles = [...(details?.querySelectorAll('.usage-tile') ?? [])].map(t => [t.querySelector('.usage-tile-label')?.textContent, t.querySelector('.usage-tile-value')?.textContent])
    // The dedicated label: the shared "Speed" string is the voice speech rate in several languages.
    expect(tiles).toEqual([
      ['Reply speed', '43 tok/s'],
      ['First token', '0.4 s'],
      ['Cache hit', '95%'],
      ['Cache reads', '1,900'],
      ['Input', '100'],
      ['Output', '85']
    ])
    unmount()
  })
  it('shows only what a last reply measured, and a reported zero input on a fully cached reply', async () => {
    const withLastTurn = (last_turn: Record<string, unknown>) => {
      ;(window as unknown as { conduit: { httpOutcome: unknown } }).conduit.httpOutcome = async (_method: string, path: string) =>
        path.includes('/sessions/usage')
          ? { ok: true, result: { input_tokens: 1700, output_tokens: 170, api_call_count: 9, cost_status: 'unknown', last_turn } }
          : { ok: false, error: 'none', code: 404 }
    }
    const props = {
      chat: { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p' },
      running: false,
      onClose: () => undefined,
      onCompress: () => undefined
    }
    const lastTiles = async () => {
      const { host, unmount } = await mount('ContextPanel', props)
      const tiles = [...host.querySelectorAll('details.usage-last-turn .usage-tile')].map(t => [t.querySelector('.usage-tile-label')?.textContent, t.querySelector('.usage-tile-value')?.textContent])
      unmount()
      return tiles
    }
    // A wait Hermes timed below three decimals never reads as zero.
    withLastTurn({ ttft_s: 0.0004 })
    expect(await lastTiles()).toEqual([['First token', '<0.001 s']])
    // Fully cached: the provider reported 0 uncached input beside its cache reads, so the Input tile shows 0.
    withLastTurn({ input_tokens: 0, cache_read_tokens: 23, output_tokens: 50 })
    expect(await lastTiles()).toEqual([
      ['Cache hit', '100%'],
      ['Cache reads', '23'],
      ['Input', '0'],
      ['Output', '50']
    ])
    // An old store kept no prompt split: its zero input is missing, not a measured zero.
    withLastTurn({ output_tokens: 85 })
    expect(await lastTiles()).toEqual([['Output', '85']])
  })
  it("says an unknown window as a dash, never 0%", async () => {
    ;(window as unknown as { conduit: { rpcOutcome: unknown } }).conduit.rpcOutcome = async () => ({ ok: true, result: { categories: breakdown.categories } })
    const { host, unmount } = await mount('ContextPanel', {
      chat: { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p' },
      running: false,
      onClose: () => undefined,
      onCompress: () => undefined
    })
    expect(host.querySelector('.context-hero .context-percent')?.textContent).toBe('—')
    expect(host.querySelector('.context-hero-text .meta')).toBeNull()
    expect(host.querySelector('.context-bar')?.getAttribute('aria-label')).toBe('Window usage')
    unmount()
  })
  it('stays open for a press on the ring that opens it, and closes for a ring shown only (the Beside pane\'s)', async () => {
    let closed = 0
    const opener = document.createElement('button')
    opener.className = 'chip chip-button context-chip'
    opener.setAttribute('aria-haspopup', 'dialog')
    opener.setAttribute('aria-label', 'Context: 12% full')
    const shownOnly = document.createElement('span')
    shownOnly.className = 'chip context-chip'
    document.body.append(opener, shownOnly)
    const { unmount } = await mount('ContextPanel', {
      chat: { messages: [], liveId: 'live-1', storedId: 'stored-1', model: 'm', provider: 'p' },
      running: false,
      onClose: () => { closed += 1 },
      onCompress: () => undefined
    })
    act(() => { opener.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(closed).toBe(0)
    act(() => { shownOnly.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(closed).toBe(1)
    unmount()
    opener.remove()
    shownOnly.remove()
  })
})

describe('a settings Model page, layout B', () => {
  it('keeps a saved level the page doesn\'t list in its place among the levels', async () => {
    const { reasoningWord, shownLevels } = await import('../src/renderer/src/state/models')
    const noOff = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
    expect(shownLevels(noOff, 'none')).toEqual(['none', ...noOff])
    expect(shownLevels(noOff, 'high')).toBe(noOff)
    expect(shownLevels(noOff, '')).toBe(noOff)
    expect(shownLevels(['low', 'high'], 'medium')).toEqual(['low', 'medium', 'high'])
    // One Conduit doesn't know goes last.
    expect(shownLevels(['low', 'high'], 'turbo')).toEqual(['low', 'high', 'turbo'])
    // A hand-written config's word is read as Conduit names it.
    expect(['High', ' off ', 'Disabled', 'false', ''].map(reasoningWord)).toEqual(['high', 'none', 'none', 'none', ''])
    expect(shownLevels(noOff, reasoningWord('Off'))).toEqual(['none', ...noOff])
  })
  it('narrows a setting\'s levels to its pick\'s, and names a saved one the pick doesn\'t take', async () => {
    const { ModelChooser } = (await import(/* @vite-ignore */ '../src/renderer/src/components/' + 'ModelChooser')) as { ModelChooser: never }
    const { REASONING_LEVELS } = await import('../src/renderer/src/state/models')
    const providers = [{ slug: 'gufo', name: 'Gufo', models: ['qwen'], capabilities: { qwen: { reasoning_efforts: ['none', 'low', 'max'] } } }]
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const steps = async (value: string) => {
      act(() =>
        root.render(
          createElement(ModelChooser, {
            value, providers, label: 'Delegate model', defaultLabel: 'Same as chats', onChange: () => undefined,
            reasoning: { value: 'high', levels: REASONING_LEVELS, inheritLabel: 'Same as chats', onChange: () => undefined }
          } as never)
        )
      )
      if (!document.querySelector('.model-chooser')) act(() => { host.querySelector<HTMLElement>('.model-chooser-row')!.click() })
      await settle()
      return [...document.querySelectorAll('.model-chooser .reasoning-step')].map(step => step.textContent)
    }
    expect(await steps('gufo\nqwen')).toEqual(['Off', 'Low', 'Max'])
    expect(document.querySelector('.model-chooser .reasoning-steps-head b')?.textContent).toBe('High')
    expect(await steps('')).toHaveLength(REASONING_LEVELS.length)
    act(() => root.unmount())
    host.remove()
  })
  it('names a hand-written saved level on the row as the page does', async () => {
    const { ModelChooser } = (await import(/* @vite-ignore */ '../src/renderer/src/components/' + 'ModelChooser')) as { ModelChooser: never }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelChooser, {
          value: '',
          onChange: () => undefined,
          providers: [],
          defaultLabel: 'Same as chats',
          label: 'Delegate model',
          reasoning: { value: ' DISABLED ', levels: ['low', 'high'], onChange: () => undefined }
        } as never)
      )
    )
    expect(host.querySelector('.model-chooser-detail')?.textContent).toContain('Off')
    act(() => root.unmount())
    host.remove()
  })
  it('draws Pinned and recent as tiles on the page too', async () => {
    vi.resetModules()
    localStorage.setItem('conduit.modelQuickPicks.', JSON.stringify({ pinned: [{ model: 'gemini-3-pro', provider: 'google' }], recent: [{ model: 'gpt-5.1', provider: 'openai' }] }))
    const { ModelChooser } = (await import(/* @vite-ignore */ '../src/renderer/src/components/' + 'ModelChooser')) as { ModelChooser: never }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(ModelChooser, {
          value: '',
          onChange: () => undefined,
          providers: [
            { slug: 'google', name: 'Google', models: ['gemini-3-pro'] },
            { slug: 'openai', name: 'OpenAI', models: ['gpt-5.1'] }
          ],
          defaultLabel: 'Same as chats',
          label: 'Delegate model'
        } as never)
      )
    )
    await act(async () => (host.querySelector('.model-chooser-row') as HTMLButtonElement).click())
    await settle()
    const section = document.querySelector('.model-quick-tiles')!
    expect(section.querySelector('.model-group-name')?.textContent).toBe('Pinned and recent')
    const tiles = [...section.querySelectorAll('.model-quick-grid > .pick-tile-wrap')]
    expect(tiles.map(tile => [tile.querySelector('.pick-tile-name')?.textContent, tile.querySelector('.pick-tile-provider')?.textContent])).toEqual([
      ['gemini-3-pro', 'Google'],
      ['gpt-5.1', 'OpenAI']
    ])
    expect(tiles[0]!.querySelector('.pick-row-pin.pinned')).not.toBeNull()
    act(() => root.unmount())
    host.remove()
  })
})
