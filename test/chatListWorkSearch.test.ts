// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const CODE = '6e69f0b9322f'
/** Each search asked of Hermes, another dashboard's with its address. */
const asked: string[] = []
const MAC = 'https://mac.example'
// Hermes' full-text search finds words said in a workstream the list names, in one it doesn't, in a resolved one and in a chat.
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (_method: string, path: string) =>
      path.startsWith('/api/sessions/search') && !!asked.push(path) && path.includes('profile=herta')
        ? {
            results: [
              { session_id: 's-W6', snippet: 'the >>>login<<< timing', title: `Login bug · ${CODE}` },
              { session_id: 's-W3', snippet: 'after >>>login<<< it stalls', title: `Faster startup · ${CODE}` },
              { session_id: 's-W1', snippet: 'an old >>>login<<< page', title: `Website words · ${CODE}` },
              { session_id: 's-W7', snippet: 'the >>>login<<< link expired', title: `Login emails · ${CODE}` },
              { session_id: 'old', snippet: '>>>login<<< again', title: 'Old chat' }
            ]
          }
        : { ok: true }
  },
  keptGateway: (host: string) => ({
    http: async (_method: string, path: string) =>
      path.startsWith('/api/sessions/search') && !!asked.push(`${host} ${path}`)
        ? { results: [{ session_id: 's-W4', snippet: 'the >>>login<<< words', title: `Login page · ${CODE}` }] }
        : { ok: true, private_sessions: [] }
  }),
  GatewayError: class extends Error {}
}))

import { parseWork } from '../src/renderer/src/state/work'
import { workChats, type WorkBot, type WorkMatch } from '../src/renderer/src/state/workSide'

const work = (rows: [string, string, string, number][]): WorkBot['chats'] =>
  workChats(
    parseWork({
      work: rows.map(([ref, status, title, updated_at]) => ({ ref, kind: 'workstream', status, title, updated_at, session_id: `s-${ref}` }))
    }).items
  )

const BOTS: WorkBot[] = [
  {
    profile: 'herta',
    botName: 'Herta',
    chats: work([['W3', 'running', 'Faster startup', 3], ['W6', 'running', 'Login bug', 6], ['W7', 'done', 'Login emails', 7], ['W8', 'done', 'Login words', 8], ['W9', 'done', 'Login page', 9]]),
    sessions: ['s-W1', 's-W3', 's-W6', 's-W7', 's-W8', 's-W9']
  },
  { profile: 'raiden', botName: 'Raiden', chats: work([['W2', 'done', 'iPad login', 2]]), sessions: ['s-W2'] }
]

let root: Root
let host: HTMLElement
const opened: WorkMatch[] = []

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  opened.length = 0
  asked.length = 0
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'darwin' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function draw(props: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/ChatList.tsx'
  const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
  act(() =>
    root.render(
      createElement(ChatList as never, {
        rows: [
          { id: 'a', title: 'Fix the login test', activeAt: Date.now(), pinned: false },
          { id: 'b', title: 'Dinner', activeAt: Date.now(), pinned: false }
        ],
        error: null,
        selectedId: null,
        runningIds: new Set<string>(),
        onSelect: () => {},
        onNewChat: () => {},
        onPin: async () => true,
        onRename: async () => true,
        onArchive: async () => true,
        work: { bots: BOTS, onOpen: (match: WorkMatch) => opened.push(match) },
        ...props
      } as never)
    )
  )
}

async function search(words: string) {
  const field = host.querySelector('input[type="search"], input') as HTMLInputElement
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400)
  })
}

const group = (name: string) => host.querySelector(`[role="group"][aria-label="${name}"]`) as HTMLElement | null
const lines = (el: HTMLElement | null) =>
  [...(el?.querySelectorAll('.row-wrap') ?? [])].map(row => [row.querySelector('.row-title')?.textContent, row.querySelector('.work-place')?.textContent, row.querySelector('.content-snippet')?.textContent])

describe('workstreams in the Chats search (Eric, 2026-12-23)', () => {
  it('are found by name in a section over the chats, what runs first, three until Show more', async () => {
    await draw()
    expect(group('Workstreams')).toBeNull()
    await search('login')
    const found = group('Workstreams')!
    expect(lines(found)).toEqual([
      ['Login bug', 'Herta · W6', 'Working'],
      ['Login page', 'Herta · W9', 'Done'],
      ['Login words', 'Herta · W8', 'Done']
    ])
    const chat = [...host.querySelectorAll('.row-title')].find(title => title.textContent === 'Fix the login test')!
    expect(found.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    act(() => (found.querySelector('.show-more') as HTMLElement).click())
    expect(lines(group('Workstreams')).map(line => line[1])).toEqual(['Herta · W6', 'Herta · W9', 'Herta · W8', 'Herta · W7', 'Raiden · W2'])
    act(() => (group('Workstreams')!.querySelector('.row-wrap .row') as HTMLElement).click())
    expect(opened.map(match => [match.profile, match.sessionId, match.host])).toEqual([['herta', 's-W6', undefined]])

    // Other words start short again.
    await search('logi')
    expect(lines(group('Workstreams'))).toHaveLength(3)
  })

  it('are found by what was said in them, as themselves and once, a resolved one too', async () => {
    await draw({ profile: 'herta' })
    await search('login')
    const said = lines(group('In messages'))
    // W6 is in the section above by its name. W7 is behind its Show more, so what was said in it is the only sign of it.
    expect(said).toEqual([
      ['Faster startup', 'Herta · W3', 'after login it stalls'],
      ['Website words', 'Herta', 'an old login page'],
      ['Login emails', 'Herta · W7', 'the login link expired'],
      ['Old chat', undefined, 'login again']
    ])
    const first = group('In messages')!.querySelector('.row-wrap') as HTMLElement
    // Its bot's to manage: no ⋯ menu here.
    expect(first.querySelector('.row-more')).toBeNull()
    act(() => (first.querySelector('.row') as HTMLElement).click())
    expect(opened.map(match => match.sessionId)).toEqual(['s-W3'])
    // Named up there, it isn't repeated here.
    act(() => (group('Workstreams')!.querySelector('.show-more') as HTMLElement).click())
    expect(lines(group('Workstreams')).map(line => line[0])).toContain('Login emails')
    expect(lines(group('In messages')).map(line => line[0])).toEqual(['Faster startup', 'Website words', 'Old chat'])
  })

  it('are only the shown profile’s, by number too', async () => {
    await draw({ profile: 'raiden', profiles: ['herta', 'raiden'] })
    await search('login')
    expect(lines(group('Workstreams')).map(line => line[1])).toEqual(['Raiden · W2'])
    await draw({ profile: 'herta', profiles: ['herta', 'raiden'] })
    await search('w9')
    expect(lines(group('Workstreams')).map(line => line[0])).toEqual(['Login page'])
  })

  it('start short again for another profile', async () => {
    await draw({ profile: 'herta', profiles: ['herta', 'raiden'] })
    await search('login')
    act(() => (group('Workstreams')!.querySelector('.show-more') as HTMLElement).click())
    expect(lines(group('Workstreams'))).toHaveLength(4)
    await draw({ profile: null, profiles: ['herta', 'raiden'] })
    expect(lines(group('Workstreams'))).toHaveLength(3)
  })

  it('start short again once a filter was put on or taken off (hermes-conduit issue 5306)', async () => {
    const press = (find: () => Element | null | undefined) => act(() => (find() as HTMLElement).click())
    const unread = () => {
      if (!host.querySelector('.filter-menu')) press(() => host.querySelector('.filter-button'))
      press(() => [...host.querySelectorAll('.filter-menu .filter-item')].find(item => item.querySelector('.filter-label')?.textContent === 'Unread'))
    }
    await draw({ marks: { stars: [], seen: {}, baseline: 0, unread: [] } })
    await search('login')
    press(() => group('Workstreams')!.querySelector('.show-more'))
    expect(lines(group('Workstreams'))).toHaveLength(5)
    unread()
    expect(group('Workstreams')).toBeNull()
    unread()
    expect(lines(group('Workstreams'))).toHaveLength(3)
  })

  it('have their bot’s messages searched, though no chat of its is listed, on every dashboard', async () => {
    const far: WorkBot = { host: MAC, profile: 'atlas', botName: 'Atlas', chats: work([['W4', 'running', 'Login page', 1]]), sessions: ['s-W4'] }
    const idle: WorkBot = { host: MAC, profile: 'nova', botName: 'Nova', chats: [], sessions: [] }
    await draw({ profile: null, profiles: ['herta', 'raiden'], searchScope: 'https://own.example', work: { bots: [...BOTS, far, idle], onOpen: () => {} } })
    await search('words')
    const who = asked.map(path => `${path.startsWith(MAC) ? 'Mac ' : ''}${new URLSearchParams(path.split('?')[1]).get('profile') ?? 'default'}`)
    expect(who.sort()).toEqual(['Mac atlas', 'default', 'herta', 'raiden'])
    expect(lines(group('In messages'))).toContainEqual(['Login page', 'Atlas · W4', 'the login words'])
  })

  it('leave the search saying nothing matched only when nothing did', async () => {
    await draw({ rows: [] })
    await search('login page')
    expect(host.textContent).not.toContain('No matching conversations')
  })
})
