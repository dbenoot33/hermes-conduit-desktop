// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { botTitle, keptRosters, type Bot } from '../src/renderer/src/state/bots'
import { mixedBotKey } from '../src/renderer/src/state/botOrder'
import { markKey } from '../src/renderer/src/state/chatMarks'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ ok: true }), rpc: async () => ({ found: false }) },
  GatewayError: class extends Error {}
}))

const bot = (name: string, isDefault = false): Bot => ({ name, title: botTitle(undefined, name, isDefault), isDefault, pinned: false, hidden: false, hasAvatar: false, face: 0, meta: {} })
const bots = [bot('default', true), bot('atlas'), bot('orion')]
const now = Date.now()
const rows = [
  { id: 'a', title: 'Alpha chat', preview: 'first words', activeAt: now, pinned: false, profile: 'atlas' },
  { id: 'b', title: 'Beta chat', preview: 'second words', activeAt: now - 1000, pinned: false, profile: 'orion' },
  { id: 'c', title: 'Gamma chat', preview: 'third words', activeAt: now - 2000, pinned: false, profile: 'default' }
]

beforeEach(() => {
  keptRosters.clear()
  localStorage.clear()
  document.body.innerHTML = ''
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    { platform: 'linux' } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
})

async function renderList(props: Record<string, unknown>) {
  const path = '../src/renderer/src/components/ChatList.tsx'
  const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(ChatList as never, {
        rows,
        bots,
        profile: null,
        error: null,
        selectedId: null,
        runningIds: new Set<string>(),
        onSelect: () => {},
        ...props
      } as never)
    )
  )
  return { host, root }
}

const rowOf = (host: HTMLElement, title: string) =>
  [...host.querySelectorAll('button.row')].find(b => b.textContent?.includes(title)) as HTMLElement
const metaOf = (row: HTMLElement) => row.querySelector('.meta:not(.row-time)')?.textContent
const faceOf = (row: HTMLElement) => row.querySelector('.row-face')

describe('the bot’s face on each row in All (desktop#1260, the phone’s badgesRows)', () => {
  it('leads each row with its bot’s face, named for screen readers, and drops the "Name · " text', async () => {
    const { host, root } = await renderList({})
    for (const [title, name, preview] of [
      ['Alpha chat', 'Atlas', 'first words'],
      ['Beta chat', 'Orion', 'second words'],
      ['Gamma chat', 'Hermes', 'third words']
    ]) {
      const row = rowOf(host, title)
      const face = faceOf(row)
      expect(face?.getAttribute('role')).toBe('img')
      expect(face?.getAttribute('aria-label')).toBe(name)
      expect(face?.querySelector('.bot-avatar')).not.toBeNull()
      expect(metaOf(row)).toBe(preview)
      expect(row.classList.contains('has-face')).toBe(true)
    }
    act(() => root.unmount())
  })

  it('keeps the unread dot, star, pin, mute and window marks on a row with a face, the title still truncating', async () => {
    const marked = [{ ...rows[0], pinned: true }, rows[1]]
    const marks = { stars: [markKey(rows[0])], seen: {}, baseline: now, unread: [markKey(rows[0])] }
    const { host, root } = await renderList({ rows: marked, marks, muteOf: () => true, windowIds: ['a'] })
    const row = rowOf(host, 'Alpha chat')
    const title = row.querySelector('.row-title') as HTMLElement
    expect(faceOf(row)).not.toBeNull()
    expect(title.querySelector('.unread-dot')).not.toBeNull()
    expect(title.querySelector('.row-star')).not.toBeNull()
    expect(title.querySelector('.row-windowed')).not.toBeNull()
    expect(title.querySelectorAll('.row-pin').length).toBe(4)
    // The face sits beside the title's line, not inside the span that truncates, so the ellipsis still works.
    expect(title.contains(faceOf(row))).toBe(false)
    expect(title.textContent).toBe('Alpha chat')
    act(() => root.unmount())
  })

  it('leaves one bot’s list as it is: no face, and no name text', async () => {
    const { host, root } = await renderList({ profile: 'atlas', rows: [rows[0]] })
    const row = rowOf(host, 'Alpha chat')
    expect(faceOf(row)).toBeNull()
    expect(row.classList.contains('has-face')).toBe(false)
    expect(metaOf(row)).toBe('first words')
    act(() => root.unmount())
  })

  it('leaves All with one bot as it is', async () => {
    const { host, root } = await renderList({ bots: [bot('default', true)], rows: [rows[2]] })
    expect(faceOf(rowOf(host, 'Gamma chat'))).toBeNull()
    act(() => root.unmount())
  })

  it('leaves the list grouped by profile as it is: the section names the bot, the row keeps its text', async () => {
    localStorage.setItem('conduit.allProfiles.groupByProfile', '1')
    const { host, root } = await renderList({})
    const row = rowOf(host, 'Alpha chat')
    expect(row).toBeDefined()
    expect(host.querySelector('.row-face')).toBeNull()
    expect(row.classList.contains('has-face')).toBe(false)
    act(() => root.unmount())
  })

  it('leaves the rows of a search as they are, the bot named in the text', async () => {
    const { host, root } = await renderList({})
    const input = host.querySelector('.chatlist-search input') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      setter.call(input, 'Alpha')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const row = rowOf(host, 'Alpha chat')
    expect(row).toBeDefined()
    expect(host.querySelector('.row-face')).toBeNull()
    expect(metaOf(row)).toBe('Atlas · first words')
    act(() => root.unmount())
  })

  it('finds the bot of a row whose profile differs in case from the roster, as All lists it', async () => {
    const { host, root } = await renderList({ rows: [{ ...rows[0], profile: 'ATLAS' }, rows[1]] })
    const row = rowOf(host, 'Alpha chat')
    expect(faceOf(row)?.getAttribute('aria-label')).toBe('Atlas')
    expect(metaOf(row)).toBe('first words')
    expect(row.classList.contains('has-face')).toBe(true)
    act(() => root.unmount())
  })

  it('leads another dashboard’s row with the face of its bot from that host’s roster, not the "Name · " text', async () => {
    const url = 'https://other.example'
    keptRosters.set(url, { bots: [bot('default', true), bot('zed')], hidden: [], protocol: false, at: now })
    const otherRows = [
      { id: 'o1', title: 'Remote chat', preview: 'remote words', activeAt: now - 500, pinned: false, profile: 'Zed', host: url },
      { id: 'o2', title: 'Unknown chat', preview: 'lost words', activeAt: now - 600, pinned: false, profile: 'ghost', host: url }
    ]
    const { host, root } = await renderList({ otherRows })
    const row = rowOf(host, 'Remote chat')
    expect(faceOf(row)?.getAttribute('aria-label')).toBe('Zed')
    expect(row.classList.contains('has-face')).toBe(true)
    expect(metaOf(row)).toBe('remote words')
    // A profile its host's roster doesn't name keeps the text.
    const lost = rowOf(host, 'Unknown chat')
    expect(faceOf(lost)).toBeNull()
    expect(metaOf(lost)).toBe('ghost · lost words')
    act(() => root.unmount())
  })

  it('turns on All’s row faces and Show in All when one own profile is combined with another dashboard’s', async () => {
    const url = 'https://other.example'
    const own = bot('atlas')
    const far = bot('zed')
    const tiles = [
      { key: mixedBotKey('https://own', own.name), host: 'https://own', bot: own, own: true },
      { key: mixedBotKey(url, far.name), host: url, bot: far, own: false }
    ]
    keptRosters.set(url, { bots: [far], hidden: [], protocol: false, at: now })
    const otherRows = [
      { id: 'o1', title: 'Remote chat', preview: 'remote words', activeAt: now - 500, pinned: false, profile: 'zed', host: url }
    ]
    const { host, root } = await renderList({
      bots: [own],
      rows: [{ ...rows[0], profile: 'atlas' }],
      otherRows,
      profileTiles: tiles,
      onProfile: () => {}
    })
    expect(faceOf(rowOf(host, 'Alpha chat'))?.getAttribute('aria-label')).toBe('Atlas')
    expect(faceOf(rowOf(host, 'Remote chat'))?.getAttribute('aria-label')).toBe('Zed')
    // Show in All opens from All (it needed two profiles across the combined group).
    act(() => (host.querySelector('.profile-column-all') as HTMLButtonElement).click())
    expect(host.querySelector('.show-in-all')).not.toBeNull()
    act(() => root.unmount())
  })

  it('groups All by profile when one own profile is combined with another dashboard’s', async () => {
    localStorage.setItem('conduit.allProfiles.groupByProfile', '1')
    const url = 'https://other.example'
    const own = bot('atlas')
    const far = bot('zed')
    const tiles = [
      { key: mixedBotKey('https://own', own.name), host: 'https://own', bot: own, own: true },
      { key: mixedBotKey(url, far.name), host: url, bot: far, own: false }
    ]
    const otherRows = [
      { id: 'o1', title: 'Remote chat', preview: 'remote words', activeAt: now - 500, pinned: false, profile: 'zed', host: url }
    ]
    const { host, root } = await renderList({
      bots: [own],
      rows: [{ ...rows[0], profile: 'atlas' }],
      otherRows,
      profileTiles: tiles
    })
    expect(host.querySelector('.row-face')).toBeNull()
    const groups = [...host.querySelectorAll('[role="group"]')].map(group => group.getAttribute('aria-label'))
    expect(groups).toContain('Atlas')
    expect(groups).toContain(url)
    act(() => root.unmount())
  })
})

describe('a Shared chat a guest started', () => {
  const guestRows = [
    { ...rows[0], guestStarter: 'Atlas' }, // a guest with the bot's own name
    { ...rows[1], guestStarter: null },
    rows[2]
  ]

  it('says so ahead of its line, and the owner’s own says nothing', async () => {
    const { host, root } = await renderList({ rows: guestRows })
    expect(metaOf(rowOf(host, 'Alpha chat'))).toBe('Atlas started this · first words')
    expect(metaOf(rowOf(host, 'Beta chat'))).toBe('A guest started this · second words')
    expect(metaOf(rowOf(host, 'Gamma chat'))).toBe('third words')
    act(() => root.unmount())
  })

  it('keeps it for screen readers while Running takes the line', async () => {
    const { host, root } = await renderList({ rows: guestRows, runningIds: new Set(['a']) })
    const row = rowOf(host, 'Alpha chat')
    expect(row.textContent).not.toContain('started this')
    expect(row.getAttribute('aria-description')).toContain('Atlas started this')
    act(() => root.unmount())
  })

  it('shows on another dashboard’s row too', async () => {
    const far = { ...rows[0], id: 'far', title: 'Far chat', host: 'https://b.example', guestStarter: 'Mei' }
    const { host, root } = await renderList({ otherRows: [far], onOpenOther: () => {} })
    expect(metaOf(rowOf(host, 'Far chat'))).toContain('Mei started this · first words')
    act(() => root.unmount())
  })
})
