// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { keepSameRows, rowCost, rowsFromResponse, type ChatRow } from '../src/renderer/src/state/chats'
import { applyDensity, applySecondLine, readDensity, readSecondLine, usageLine, usageTip } from '../src/renderer/src/state/chatRows'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ ok: true }), rpc: async () => ({ found: false }) },
  GatewayError: class extends Error {}
}))

const now = Date.now()
const listed = (extra: Record<string, unknown>, id = 'a') => ({
  id,
  title: `Chat ${id}`,
  preview: `words of ${id}`,
  last_active: now / 1000,
  api_call_count: 3,
  input_tokens: 1200,
  output_tokens: 300,
  model: 'demo-model-1',
  estimated_cost_usd: null,
  actual_cost_usd: null,
  cost_status: null,
  ...extra
})
const rowOf1 = (extra: Record<string, unknown>) => rowsFromResponse({ sessions: [listed(extra)] })[0]!

describe('what the list response gives a row (desktop#1159)', () => {
  it('carries tokens, cost and model from the list row', () => {
    const row = rowOf1({ cost_status: 'actual', actual_cost_usd: 0.42 })
    expect(row).toMatchObject({ tokens: 1500, costUSD: 0.42, costStatus: 'actual', model: 'demo-model-1' })
  })

  it('prices a row by the plugin’s per-session rule, and never invents $0', () => {
    expect(rowCost(listed({ cost_status: 'estimated', estimated_cost_usd: 0.05 }))).toEqual({ costUSD: 0.05, costStatus: 'estimated' })
    // Billed beats the estimate; a billed row with no billed amount falls back to its estimate.
    expect(rowCost(listed({ cost_status: 'actual', actual_cost_usd: 1.5, estimated_cost_usd: 2 }))).toEqual({ costUSD: 1.5, costStatus: 'actual' })
    expect(rowCost(listed({ cost_status: 'actual', estimated_cost_usd: 2 }))).toEqual({ costUSD: 2, costStatus: 'estimated' })
    expect(rowCost(listed({ cost_status: 'included' }))).toEqual({ costUSD: 0, costStatus: 'included' })
    // Unpriced calls: no cost at all, not 0.
    expect(rowCost(listed({ cost_status: 'unknown' }))).toEqual({})
    expect(rowCost(listed({}))).toEqual({})
    // A session that made no call has no usage, whatever its status says.
    expect(rowCost({ ...listed({ cost_status: 'included' }), api_call_count: 0, input_tokens: 0, output_tokens: 0 })).toEqual({})
  })

  it('leaves tokens and model off a row whose list carried none (the gateway’s own session.list)', () => {
    const row = rowsFromResponse({ sessions: [{ id: 'g', title: 'Gateway chat', preview: 'hi', started_at: now / 1000, message_count: 2, source: 'cli' }] })[0]!
    expect(row.tokens).toBeUndefined()
    expect(row.costUSD).toBeUndefined()
    expect(row.model).toBeUndefined()
  })

  it('keeps the row object when a refresh brings the same usage', () => {
    const first = rowsFromResponse({ sessions: [listed({ cost_status: 'actual', actual_cost_usd: 0.4 })] })
    const again = rowsFromResponse({ sessions: [listed({ cost_status: 'actual', actual_cost_usd: 0.4 })] })
    expect(keepSameRows(first, again)).toBe(first)
  })
})

describe('the second line’s text', () => {
  const base: ChatRow = { id: 'a', title: 'A', pinned: false }
  it('shows a dash for a chat with no usage yet, never $0', () => {
    expect(usageLine(base, 'tokens')).toBe('—')
    expect(usageLine(base, 'cost')).toBe('—')
    expect(usageLine(base, 'model')).toBe('—')
  })
  it('writes tokens, cost and model', () => {
    const row: ChatRow = { ...base, tokens: 12_400, costUSD: 0.0042, costStatus: 'estimated', model: 'demo-model-1' }
    expect(usageLine(row, 'tokens')).toBe('12.4K tokens')
    expect(usageLine(row, 'cost')).toBe('~$0.0042')
    expect(usageLine({ ...row, costUSD: 1.5, costStatus: 'actual' }, 'cost')).toBe('$1.50')
    expect(usageLine({ ...row, costUSD: 0, costStatus: 'included' }, 'cost')).toBe('Included in your plan')
    expect(usageLine(row, 'model')).toBe('demo-model-1')
  })
})

describe('what a compacted chat’s list row carries (review of desktop#1159)', () => {
  // The shape Hermes sends (session_list.py project_compression_tips): newest segment's model and title on the first segment's row, its own counters kept.
  const projected = listed({ continuation_kind: 'compression', _lineage_root_id: 'a', model: 'newest-model', input_tokens: 90, output_tokens: 10, cost_status: 'actual', actual_cost_usd: 0.01 })

  it('shows no tokens or cost for it, since the counters are the first segment’s, and keeps the model', () => {
    const row = rowOf1(projected)
    expect(row.tokens).toBeUndefined()
    expect(row.costUSD).toBeUndefined()
    expect(row.model).toBe('newest-model')
    expect([usageLine(row, 'tokens'), usageLine(row, 'cost'), usageLine(row, 'model')]).toEqual(['—', '—', 'newest-model'])
  })

  it('does not call the dash “the newest session only”', () => {
    expect(usageTip()).not.toMatch(/newest session/i)
    expect(usageTip()).toMatch(/compacted/i)
  })

  it('counts tokens as the Context panel does: input, output, cache reads and writes, reasoning being inside output', () => {
    const row = rowOf1({ input_tokens: 100, output_tokens: 50, cache_read_tokens: 1000, cache_write_tokens: 200, reasoning_tokens: 30 })
    expect(row.tokens).toBe(1350)
    expect(rowOf1({ input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, api_call_count: 0 }).tokens).toBeUndefined()
  })

  it('reads a model_id when a row has no model (what the archived list merged by hand)', () => {
    expect(rowOf1({ model: undefined, model_id: 'by-id' }).model).toBe('by-id')
  })
})

describe('the Compact and second-line styles', () => {
  const css = readFileSync(`${__dirname}/../src/renderer/src/styles/app.css`, 'utf8')
  it('hide a state on hover only where the more-actions button is drawn, and keep its pulsing dot', () => {
    expect(css).toMatch(/\.row-wrap:hover:has\(\.row-more\) \.row-state\s*{\s*visibility: hidden/)
    expect(css).not.toMatch(/\.row-wrap:hover \.row-state/)
    expect(css).not.toMatch(/\.row-state::before/)
  })
})

describe('the kept choices', () => {
  beforeEach(() => localStorage.clear())
  it('default to Comfortable and Last message, kept as no key', () => {
    expect([readDensity(), readSecondLine()]).toEqual(['comfortable', 'message'])
    applyDensity('compact')
    applySecondLine('cost')
    expect([localStorage.getItem('conduit.chatRows'), localStorage.getItem('conduit.chatSecondLine')]).toEqual(['compact', 'cost'])
    expect([readDensity(), readSecondLine()]).toEqual(['compact', 'cost'])
    applyDensity('comfortable')
    applySecondLine('message')
    expect([localStorage.getItem('conduit.chatRows'), localStorage.getItem('conduit.chatSecondLine')]).toEqual([null, null])
  })
  it('read an unknown stored value as the default', () => {
    localStorage.setItem('conduit.chatRows', 'tiny')
    localStorage.setItem('conduit.chatSecondLine', 'colour')
    expect([readDensity(), readSecondLine()]).toEqual(['comfortable', 'message'])
  })
})

describe('the Chats list rows', () => {
  beforeEach(() => {
    localStorage.clear()
    document.body.innerHTML = ''
    ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
      { platform: 'linux' } as Record<string, unknown>,
      { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
    )
  })

  const rows = rowsFromResponse({
    sessions: [
      listed({ cost_status: 'actual', actual_cost_usd: 0.42 }, 'a'),
      listed({ api_call_count: 0, input_tokens: 0, output_tokens: 0, model: null }, 'b'),
      listed({ input_tokens: 4000, output_tokens: 800 }, 'c')
    ].map(r => ({ ...r, profile: 'atlas' }))
  })

  async function renderList(props: Record<string, unknown> = {}) {
    const path = '../src/renderer/src/components/ChatList.tsx'
    const settingPath = '../src/renderer/src/components/ChatRowsSetting.tsx'
    const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
    const { ChatRowsSetting } = (await import(/* @vite-ignore */ settingPath)) as { ChatRowsSetting: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement('div', null, [
          createElement('dl', { key: 's' }, createElement(ChatRowsSetting as never)),
          createElement(ChatList as never, { key: 'l', rows, bots: [], profile: 'atlas', error: null, selectedId: null, runningIds: new Set<string>(), onSelect: () => {}, ...props } as never)
        ])
      )
    )
    return { host, root }
  }
  const rowOf = (host: HTMLElement, title: string) => [...host.querySelectorAll('button.row')].find(b => b.textContent?.includes(title)) as HTMLElement
  const secondOf = (row: HTMLElement) => row.querySelector('.meta:not(.row-time)')?.textContent
  /** Clicks a segment of the setting's segmented control, as a person does. */
  const pick = (host: HTMLElement, setting: string, label: string) => {
    const segment = [...host.querySelectorAll(`dt[data-setting='${setting}'] + dd button`)].find(o => o.textContent?.trim() === label) as HTMLElement
    act(() => segment.click())
  }

  it('leaves today’s two lines as they are with nothing chosen', async () => {
    const { host, root } = await renderList()
    expect(secondOf(rowOf(host, 'Chat a'))).toBe('words of a')
    expect(host.querySelector('.row-wrap.compact')).toBeNull()
    act(() => root.unmount())
  })

  it('Compact drops the second line and puts Running and Needs approval at the right, in place of the time', async () => {
    applyDensity('compact')
    const { host, root } = await renderList({ runningIds: new Set(['a']), waitingIds: new Set(['b']) })
    const plain = rowOf(host, 'Chat c')
    expect(secondOf(plain)).toBeUndefined()
    expect(plain.querySelector('.row-top .row-time')?.textContent).not.toBe('')
    const running = rowOf(host, 'Chat a')
    expect(running.querySelector('.row-top .row-state')?.textContent).toBe('Running')
    expect(running.querySelector('.row-time')).toBeNull()
    expect(running.querySelectorAll('.running').length).toBe(1)
    const waiting = rowOf(host, 'Chat b')
    expect(waiting.querySelector('.row-top .row-state.waiting')?.textContent).toBe('Needs approval')
    expect(waiting.querySelector('.row-time')).toBeNull()
    act(() => root.unmount())
  })

  it('Comfortable keeps Running and Needs approval on the second line whatever it shows', async () => {
    applySecondLine('tokens')
    const { host, root } = await renderList({ runningIds: new Set(['a']), waitingIds: new Set(['b']) })
    expect(rowOf(host, 'Chat a').querySelector('.running')?.textContent).toBe('Running')
    expect(rowOf(host, 'Chat b').querySelector('.running.waiting')?.textContent).toBe('Needs approval')
    expect(secondOf(rowOf(host, 'Chat c'))).toBe('4.8K tokens')
    act(() => root.unmount())
  })

  it('shows tokens, cost and model, a dash where a chat has no usage, and nothing for Nothing', async () => {
    const seen: Record<string, (string | null | undefined)[]> = {}
    for (const choice of ['tokens', 'cost', 'model', 'nothing'] as const) {
      localStorage.clear()
      applySecondLine(choice)
      const { host, root } = await renderList()
      seen[choice] = ['a', 'b', 'c'].map(id => secondOf(rowOf(host, `Chat ${id}`)))
      act(() => root.unmount())
      document.body.innerHTML = ''
    }
    expect(seen).toEqual({
      tokens: ['1.5K tokens', '—', '4.8K tokens'],
      cost: ['$0.42', '—', '—'],
      model: ['demo-model-1', '—', 'demo-model-1'],
      nothing: [undefined, undefined, undefined]
    })
  })

  it('draws the change in the open list when the setting is picked, and keeps it for the next launch', async () => {
    const { host, root } = await renderList()
    pick(host, 'chat.listRows', 'Compact')
    expect(host.querySelectorAll('.row-wrap.compact').length).toBe(3)
    expect(secondOf(rowOf(host, 'Chat a'))).toBeUndefined()
    expect(localStorage.getItem('conduit.chatRows')).toBe('compact')
    act(() => root.unmount())
  })

  it('follows a change another window makes', async () => {
    const { host, root } = await renderList()
    act(() => {
      localStorage.setItem('conduit.chatRows', 'compact')
      window.dispatchEvent(new StorageEvent('storage', { key: 'conduit.chatRows', newValue: 'compact' }))
    })
    expect(host.querySelectorAll('.row-wrap.compact').length).toBe(3)
    act(() => root.unmount())
  })

  it('draws the second-line control dimmed while rows are Compact, keeping its choice', async () => {
    applySecondLine('cost')
    applyDensity('compact')
    const { host, root } = await renderList()
    const field = host.querySelector("dt[data-setting='chat.secondLine'] + dd")!
    expect(field.textContent).toContain('Compact rows have no second line.')
    expect(field.textContent).toContain('Cost')
    expect(field.querySelector('button[disabled], [aria-disabled=true]')).not.toBeNull()
    expect(localStorage.getItem('conduit.chatSecondLine')).toBe('cost')
    act(() => root.unmount())
  })

  it('follows another window clearing its storage (a storage event with no key)', async () => {
    applyDensity('compact')
    const { host, root } = await renderList()
    expect(host.querySelectorAll('.row-wrap.compact').length).toBe(3)
    act(() => {
      localStorage.clear()
      window.dispatchEvent(new StorageEvent('storage', { key: null }))
    })
    expect(host.querySelectorAll('.row-wrap.compact').length).toBe(0)
    act(() => root.unmount())
  })

  it('puts the bot name before a usage value, and the usage note on the row for assistive tech', async () => {
    applySecondLine('tokens')
    const { host, root } = await renderList({ profile: '' })
    const row = rowOf(host, 'Chat c')
    expect(secondOf(row)).toBe('atlas · 4.8K tokens')
    expect(row.querySelector('.meta:not(.row-time)')?.getAttribute('title')).toMatch(/Context panel/)
    expect(row.getAttribute('aria-description')).toBe(row.querySelector('.meta:not(.row-time)')?.getAttribute('title'))
    act(() => root.unmount())
  })

  it('carries Compact’s Running status, Needs approval and bot name in the row’s description', async () => {
    applyDensity('compact')
    const { host, root } = await renderList({ profile: '', runningIds: new Set(['a']), waitingIds: new Set(['b']), runningStatus: 'Reading files', selectedId: 'a' })
    expect(rowOf(host, 'Chat a').getAttribute('aria-description')).toBe('Running · Reading files · atlas')
    expect(rowOf(host, 'Chat b').getAttribute('aria-description')).toBe('Needs approval · atlas')
    expect(rowOf(host, 'Chat c').getAttribute('aria-description')).toBe('atlas')
    act(() => root.unmount())
  })

  it('draws another host’s rows in Compact and in the usage choices', async () => {
    const far = { id: 'far-chat', title: 'Far chat', activeAt: now - 2, pinned: false, profile: 'ops', host: 'https://far.example', tokens: 2500, model: 'far-model' }
    applyDensity('compact')
    const compactList = await renderList({ profile: '', otherRows: [far], otherRunningKeys: undefined })
    const compactRow = rowOf(compactList.host, 'Far chat')
    expect(compactRow.closest('.row-wrap')?.classList.contains('compact')).toBe(true)
    expect(secondOf(compactRow)).toBeUndefined()
    expect(compactRow.querySelector('.row-time')?.textContent).not.toBe('')
    act(() => compactList.root.unmount())
    document.body.innerHTML = ''
    localStorage.clear()
    applySecondLine('tokens')
    const full = await renderList({ profile: '', otherRows: [far] })
    expect(secondOf(rowOf(full.host, 'Far chat'))).toBe('ops · 2.5K tokens')
    act(() => full.root.unmount())
  })
})
