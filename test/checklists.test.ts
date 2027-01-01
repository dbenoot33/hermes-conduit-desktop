// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { boardFrom, type Board, type Card } from '../src/renderer/src/state/boards'
import type { CardChat } from '../src/renderer/src/state/cardActions'

const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  keptGateway: () => ({ http: vi.fn() }),
  shownHostHttp: (host: string) => (...args: unknown[]) => http(host, ...args)
}))

const { CardChatContext } = await import('../src/renderer/src/state/cardActions')
const { checklistGroups, checklistKey, forgetChecklists, refreshTicks, ticksOf, toggleTick } = await import('../src/renderer/src/state/checklists')

const PATH = '/api/plugins/conduit_push/boards/checklists'
const packing = {
  type: 'checklist',
  title: 'Before leaving',
  checklist: [{ text: 'Pack the stove' }, { text: 'Charge the headlamp', group: 'Gear' }, { text: 'Check the forecast', group: 'Plan' }, { text: 'Find the pegs', group: 'Gear' }, { text: 'Lock up' }]
} as Card
const KEY = 'before leaving'

const chatOf = (sessionIds: string[], more: Partial<CardChat> = {}): CardChat => ({
  chat: ['https://a', 'default', ...sessionIds].join('\u001F'),
  host: 'https://a',
  profile: 'default',
  sessionIds,
  canSend: true,
  taps: true,
  drops: true,
  states: true,
  checklists: true,
  written: true,
  send: async () => true,
  latest: () => null,
  ...more
})
const chat = chatOf(['s1', 'live1'])

/** The plugin's checklist_store, as far as these go: a tick applied to the newest ticks any device saved. */
let host: Record<string, string[]>
const plugin = async (_host: string, method: string, _path: string, body?: { key: string; change: { item: string; ticked: boolean } }) => {
  if (method === 'POST' && body) {
    const others = (host[body.key] ?? []).filter(item => item !== body.change.item)
    host[body.key] = body.change.ticked ? [...others, body.change.item] : others
  }
  return { ticks: structuredClone(host) }
}
const posts = () => http.mock.calls.filter(call => call[1] === 'POST').map(call => (call[3] as { change: unknown }).change)

beforeEach(() => {
  host = {}
  http.mockReset()
  http.mockImplementation(plugin)
  forgetChecklists([])
})

// The component is the renderer's, checked by tsconfig.web.json.
const path = '../src/renderer/src/components/BoardView.tsx'
const { BoardView } = (await import(/* @vite-ignore */ path)) as { BoardView: (props: { board: Board }) => null }

describe("a chat's checklist ticks", () => {
  it('go to the host one by one with the list they are on, and are read back from it', async () => {
    await toggleTick(chat, packing, 'Pack the stove')
    expect(http.mock.calls).toEqual([
      [
        'https://a',
        'POST',
        `${PATH}?profile=default`,
        {
          sessions: ['s1', 'live1'],
          key: KEY,
          title: 'Before leaving',
          items: ['Pack the stove', 'Charge the headlamp', 'Check the forecast', 'Find the pegs', 'Lock up'],
          change: { item: 'Pack the stove', ticked: true }
        }
      ]
    ])
    // Ticked on the phone since, and that one taken off there.
    host[KEY] = ['Lock up']
    await refreshTicks(chat, packing)
    expect(http.mock.calls.at(-1)).toEqual(['https://a', 'GET', `${PATH}?profile=default&session=s1&session=live1`])
    expect([...ticksOf(chat, KEY)]).toEqual(['lock up'])
    // The host forgot the list.
    host = {}
    await refreshTicks(chat, packing)
    expect(ticksOf(chat, KEY).size).toBe(0)
  })

  it('show at once, and two quick ones arrive in the order made', async () => {
    const answers: (() => void)[] = []
    http.mockImplementation((...args: Parameters<typeof plugin>) => new Promise(resolve => answers.push(() => resolve(plugin(...args)))))
    const sent = toggleTick(chat, packing, 'Lock up')
    void toggleTick(chat, packing, 'Pack the stove')
    void toggleTick(chat, packing, 'Lock up')
    expect([...ticksOf(chat, KEY)]).toEqual(['pack the stove'])
    expect(http).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 3; i++) {
      answers[i]!()
      await settle()
      // An earlier one's answer never puts back what was changed since.
      expect([...ticksOf(chat, KEY)]).toEqual(['pack the stove'])
    }
    await sent
    expect(posts()).toEqual([
      { item: 'Lock up', ticked: true },
      { item: 'Pack the stove', ticked: true },
      { item: 'Lock up', ticked: false }
    ])
    expect(host[KEY]).toEqual(['Pack the stove'])
  })

  it('stay shown when they did not go, and go before the host is read again', async () => {
    http.mockRejectedValue(new Error('offline'))
    await toggleTick(chat, packing, 'Lock up')
    await refreshTicks(chat, packing)
    expect([...ticksOf(chat, KEY)]).toEqual(['lock up'])
    expect(http.mock.calls.every(call => call[1] === 'POST')).toBe(true)
    http.mockImplementation(plugin)
    // Ticked on the phone meanwhile: both stand.
    host[KEY] = ['Pack the stove']
    await refreshTicks(chat, packing)
    expect(host[KEY]).toEqual(['Pack the stove', 'Lock up'])
    expect([...ticksOf(chat, KEY)].sort()).toEqual(['lock up', 'pack the stove'])
  })

  it('outlast an answer read before they were made', async () => {
    let answer: (value: unknown) => void = () => undefined
    http.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)))
    const read = refreshTicks(chat, packing)
    await toggleTick(chat, packing, 'Lock up')
    answer({ ticks: {} })
    await read
    expect([...ticksOf(chat, KEY)]).toEqual(['lock up'])
  })

  it('stay with the chat as its ids grow, and with no other chat, bot or dashboard', async () => {
    const fresh = chatOf(['live9'])
    await toggleTick(fresh, packing, 'Lock up')
    const known = chatOf(['s9', 'live9'])
    expect([...ticksOf(known, KEY)]).toEqual(['lock up'])
    await refreshTicks(known, packing)
    // The id Hermes ran it by gave way to another: still the chat it was, by its kept one.
    expect([...ticksOf(chatOf(['s9', 'live10']), KEY)]).toEqual(['lock up'])
    expect(ticksOf(chat, KEY).size).toBe(0)
    expect(ticksOf({ ...known, profile: 'forge' }, KEY).size).toBe(0)
    expect(ticksOf({ ...known, host: 'https://b' }, KEY).size).toBe(0)
    forgetChecklists(['https://b'])
    expect(ticksOf(known, KEY).size).toBe(0)
  })

  it('are kept by its live name, else its title, else as "checklist", as the plugin names them', () => {
    expect(checklistKey(packing)).toBe(KEY)
    expect(checklistKey({ ...packing, live: ' Trip\u200B List ' })).toBe('trip list')
    expect(checklistKey({ type: 'checklist', title: ' ' } as Card)).toBe('checklist')
    expect(checklistKey({ ...packing, title: '🏕️'.repeat(60) })).toBe('🏕️'.repeat(40))
  })
})

describe('a checklist card', () => {
  let root: Root
  let page: HTMLElement
  const draw = async (card: Card, context: CardChat | null) => {
    const board = boardFrom('conduit_show', { ok: true, cards: [card], markdown: '' }, undefined)!
    await act(async () => root.render(createElement(CardChatContext.Provider, { value: context }, createElement(BoardView, { board }))))
    await settle()
  }
  const boxes = () => [...page.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]

  beforeEach(() => {
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
  })
  afterEach(() => {
    act(() => root.unmount())
    page.remove()
  })

  it('gathers its items under their groups, and says how many are done', async () => {
    host[KEY] = ['Find the pegs']
    await draw(packing, chat)
    expect(checklistGroups(packing.checklist as Record<string, unknown>[])).toEqual([
      { name: '', items: ['Pack the stove', 'Lock up'] },
      { name: 'Gear', items: ['Charge the headlamp', 'Find the pegs'] },
      { name: 'Plan', items: ['Check the forecast'] }
    ])
    expect([...page.querySelectorAll('.shown-group')].map(heading => heading.textContent)).toEqual(['Gear', 'Plan'])
    expect(boxes().map(box => box.checked)).toEqual([false, false, false, true, false])
    expect(page.textContent).toContain('1 of 5 done')
    await act(async () => boxes()[0]!.click())
    expect(page.textContent).toContain('2 of 5 done')
    expect(host[KEY]).toEqual(['Find the pegs', 'Pack the stove'])
  })

  it('reads what the phone ticked when the window is come back to', async () => {
    await draw(packing, chat)
    expect(page.textContent).toContain('0 of 5 done')
    host[KEY] = ['Lock up']
    await act(async () => void window.dispatchEvent(new Event('focus')))
    await settle()
    expect(page.textContent).toContain('1 of 5 done')
  })

  it("can't be ticked in a chat whose plugin doesn't keep ticks", async () => {
    await draw(packing, { ...chat, checklists: false })
    expect(boxes().every(box => box.disabled)).toBe(true)
    expect(http).not.toHaveBeenCalled()
  })

  it('keeps its ticks to itself outside a chat', async () => {
    await draw(packing, null)
    await act(async () => boxes()[0]!.click())
    expect(boxes()[0]!.checked).toBe(true)
    // Another list drawn in its place has none of them, though it has the same item.
    await draw({ ...packing, title: 'After the trip' }, null)
    expect(boxes().some(box => box.checked)).toBe(false)
    expect(http).not.toHaveBeenCalled()
  })
})

describe('a callout', () => {
  it("says its tone by a mark and, with no title, the tone's name", async () => {
    const { renderToStaticMarkup } = await import('react-dom/server')
    const draw = (card: unknown) => renderToStaticMarkup(createElement(BoardView, { board: boardFrom('conduit_show', { ok: true, cards: [card], markdown: '' }, undefined)! }))
    const warning = draw({ type: 'callout', callout: { tone: 'warning', text: 'Fire ban this weekend.' } })
    expect(warning).toContain('data-icon="warning"')
    expect(warning).toContain('<h4>Warning</h4>')
    const tip = draw({ type: 'callout', title: 'Cheaper on Tuesday', callout: { tone: 'tip', text: 'Book then.' } })
    expect(tip).toContain('data-icon="lightbulb"')
    expect(tip.match(/<h4>/g)).toHaveLength(1)
    expect(tip).toContain('<h4>Cheaper on Tuesday</h4>')
    expect(draw({ type: 'callout', callout: { text: 'Shops close early.' } })).toContain('<h4>Note</h4>')
  })
})
