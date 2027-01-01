// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { drawnGroups, groupKey, groupsInView, groupsPlace, listedGroups, type ListedGroup } from '../src/renderer/src/state/chatsGroups'
import { botTitle, keptRosters, type Bot } from '../src/renderer/src/state/bots'
import { GROUP_CHATS_SYNC_KEY, groupChatsShownReader, readGroupChatsShown, setGroupChatsShown } from '../src/renderer/src/state/groupChatsShown'
import { gateway } from '../src/renderer/src/gateway'
import type { Room } from '../src/renderer/src/state/groups'
import type { RoomCopy } from '../src/renderer/src/state/roomCopies'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: async () => ({ ok: true }), rpc: async () => ({ found: false }) },
  keptGateway: () => ({ http: async () => ({ ok: true }), rpc: async () => ({}) }),
  GatewayError: class extends Error {}
}))

const HERE = 'http://here'
const FAR = 'http://far'
const room = (roomId: string, name = roomId): Room => ({ roomId, name, members: [{ memberId: 'default', profile: 'default' }], linked: false, disbanded: false }) as unknown as Room
const copy = (id: string, name = id): RoomCopy =>
  ({ id, roomId: `room-${id}`, name, from: 'Ana', status: 'active', members: [], yours: [], out: {}, working: false, justMe: false }) as unknown as RoomCopy

const all = (unread: string[] = [], waiting: string[] = []) =>
  listedGroups(
    HERE,
    { rooms: [room('one'), room('two'), room('three'), room('four'), room('five')], copies: [copy('linked')], before: [], after: [{ host: FAR, kind: 'room', room: room('far') }] },
    { unread: (r, host) => host === HERE && unread.includes(r.roomId), waiting: new Set(waiting) }
  )
const names = (groups: readonly ListedGroup[]) => groups.map(group => group.room.name)
const view = { here: HERE, profile: null, filters: [], query: '' }

describe('which group chats Chats lists (desktop#2649)', () => {
  it('keeps the Bots list’s order, another dashboard’s in All or on its own face only', () => {
    expect(names(groupsInView(all(), view))).toEqual(['linked', 'one', 'two', 'three', 'four', 'five', 'far'])
    expect(names(groupsInView(all(), { ...view, profile: 'atlas' }))).not.toContain('far')
    expect(names(groupsInView(all(), { ...view, otherHost: FAR }))).toEqual(['far'])
  })

  it('narrows with Unread, Needs approval and Dashboards, and leaves the other filters to the chats', () => {
    expect(names(groupsInView(all(['two']), { ...view, filters: ['unread'] }))).toEqual(['two'])
    expect(names(groupsInView(all(), { ...view, filters: [`host:${FAR}`] }))).toEqual(['far'])
    expect(names(groupsInView(all(['two']), { ...view, filters: ['unread', 'running'] }))).toEqual(['two'])
    expect(groupsInView(all(['two']), { ...view, filters: ['running'] })).toEqual([])
    expect(names(groupsInView(all(['two'], ['linked']), { ...view, filters: ['waiting'] }))).toEqual(['linked'])
    expect(names(groupsInView(all(['two'], ['linked']), { ...view, filters: ['unread', 'waiting'] }))).toEqual(['linked', 'two'])
    expect(groupsInView(all(['two']), { ...view, filters: ['starred'] })).toEqual([])
    expect(groupsInView(all(['two']), { ...view, filters: ['unread', 'source:cli'] })).toEqual([])
  })

  it('is found by name', () => {
    expect(names(groupsInView(all(), { ...view, query: ' TH' }))).toEqual(['three'])
  })

  it('draws the first few, never leaving out one unread, waiting or open', () => {
    const groups = groupsInView(all(['four'], ['linked']), view)
    expect(drawnGroups(groups, false, groupKey(HERE, 'room', 'five'))).toMatchObject({ hidden: 2, extra: 0 })
    expect(names(drawnGroups(groups, false, groupKey(HERE, 'room', 'five')).rows)).toEqual(['linked', 'one', 'two', 'four', 'five'])
    expect(drawnGroups(groups, true, null)).toMatchObject({ hidden: 0, extra: 3 })
  })
})

const bot = (name: string): Bot => ({ name, title: botTitle(undefined, name, true), isDefault: true, pinned: false, hidden: false, hasAvatar: false, face: 0, meta: {} })
const rows = [{ id: 'a', title: 'Alpha chat', preview: 'first words', activeAt: Date.now(), pinned: false, profile: 'default' }]

beforeEach(() => {
  keptRosters.clear()
  localStorage.clear()
  document.body.innerHTML = ''
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
})

async function renderList(groups: ListedGroup[], openKey: string | null = null, props: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/ChatList.tsx'
  const { ChatList } = (await import(/* @vite-ignore */ path)) as { ChatList: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onOpen = vi.fn()
  act(() =>
    root.render(
      createElement(ChatList as never, {
        rows,
        bots: [bot('default')],
        profile: null,
        error: null,
        selectedId: null,
        searchScope: HERE,
        runningIds: new Set<string>(),
        onSelect: () => {},
        groups: { groups, openKey, onOpen },
        ...props
      } as never)
    )
  )
  const section = () => host.querySelector('.chatlist-groups')
  const button = (text: string) => [...(section()?.querySelectorAll('button') ?? [])].find(b => b.textContent?.includes(text))
  const search = (words: string) => {
    const field = host.querySelector('input') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  return { host, section, button, search, onOpen, done: () => act(() => root.unmount()) }
}

describe('the chat list’s Group chats section', () => {
  it('comes under Pinned and Today, over the older days', async () => {
    const day = 86_400_000
    const row = (id: string, activeAt: number, pinned = false) => ({ id, title: id, preview: '', activeAt, pinned, profile: 'default' })
    const many = [row('new', Date.now()), row('old', Date.now() - 3 * day), row('pin', Date.now() - 9 * day, true)]
    const list = await renderList(all(), null, { rows: many })
    const order = [...list.host.querySelectorAll('.chatlist-scroll [role="group"]')].map(group => group.getAttribute('aria-label'))
    expect(order).toEqual(['Pinned', 'Today', 'Group chats', 'Previous 7 days'])
    list.done()
    const sections = ['date:pinned', 'date:today', 'category:Work', 'date:week'].map(key => ({ key }))
    expect(groupsPlace(sections, false)).toBe(1)
    expect(groupsPlace(sections.slice(0, 1), false)).toBe(0)
    expect(groupsPlace(sections.slice(2), false)).toBe(-1)
    expect(groupsPlace([{ key: 'default' }, { key: 'atlas' }], true)).toBe(1)
  })

  it('goes at once when hidden in Settings, and a search still finds one', async () => {
    const list = await renderList(all(['four']))
    const http = vi.fn(async () => ({ ok: true }))
    await act(() => setGroupChatsShown(HERE, false, http))
    expect(http).toHaveBeenCalledWith('PUT', expect.stringContaining('conduit-prefs'), expect.objectContaining({ changes: { [GROUP_CHATS_SYNC_KEY]: false } }))
    expect(list.section()).toBeNull()
    list.search('three')
    expect(list.button('three')).toBeDefined()
    list.done()
    expect(groupsInView(all(['two']), { ...view, filters: ['unread'], hidden: true })).toEqual([])
    expect(names(groupsInView(all(['two'], ['linked']), { ...view, filters: ['unread', 'waiting'], hidden: true }))).toEqual(['linked'])
  })

  it('follows what the dashboard keeps, but never over a pick made since it was asked', async () => {
    const kept = (value: unknown) => ({ values: { [GROUP_CHATS_SYNC_KEY]: { value } } })
    groupChatsShownReader(HERE)(kept(false))
    expect([readGroupChatsShown(HERE), readGroupChatsShown(FAR)]).toEqual([false, true])
    groupChatsShownReader(HERE)({ values: {} })
    expect(readGroupChatsShown(HERE)).toBe(false)
    const late = groupChatsShownReader(HERE)
    await setGroupChatsShown(HERE, true, async () => ({}))
    late(kept(false))
    expect(readGroupChatsShown(HERE)).toBe(true)
    // Nor over one made in another window, which only storage says.
    const later = groupChatsShownReader(HERE)
    localStorage.setItem(`conduit.groupChatsShown.v1.${HERE}`, 'off')
    later(kept(true))
    expect(readGroupChatsShown(HERE)).toBe(false)
  })

  it('says when Hermes didn’t take the pick', async () => {
    const path = '../src/renderer/src/components/GroupChatsSetting.tsx'
    const { GroupChatsSetting } = (await import(/* @vite-ignore */ path)) as { GroupChatsSetting: unknown }
    const list = document.createElement('div')
    document.body.append(list)
    const root = createRoot(list)
    vi.spyOn(gateway, 'http').mockRejectedValueOnce(new Error('offline'))
    act(() => root.render(createElement(GroupChatsSetting as never, { host: HERE } as never)))
    const box = list.querySelector<HTMLInputElement>('[role="switch"]')!
    expect(box.getAttribute('aria-label')).toBe('Show in Chats, Group chats')
    await act(async () => box.click())
    expect(list.querySelector('[role="alert"]')?.textContent).toContain('Kept on this computer')
    act(() => root.unmount())
  })

  it('opens a room, and shows the rest when asked', async () => {
    const list = await renderList(all(['four']))
    expect(list.button('three')).toBeUndefined()
    expect(list.button('four')?.querySelector('.unread-dot')?.getAttribute('aria-label')).toBe('Unread')
    act(() => list.button('Show 3 more')!.click())
    act(() => list.button('three')!.click())
    expect(list.onOpen.mock.calls[0][0]).toMatchObject({ from: { kind: 'room', room: { roomId: 'three' } } })
    act(() => list.button('Show fewer')!.click())
    expect(list.button('three')).toBeUndefined()
    list.done()
  })

  it('marks the open one, with no dot', async () => {
    const list = await renderList(all(['one']), groupKey(HERE, 'room', 'one'))
    expect(list.button('one')?.getAttribute('aria-current')).toBe('true')
    expect(list.button('one')?.querySelector('.unread-dot')).toBeNull()
    list.done()
  })

  it('stays folded the next time, its heading still saying what is unread or waits', async () => {
    const first = await renderList(all(['four'], ['linked']))
    act(() => first.button('Group chats')!.click())
    first.done()
    const list = await renderList(all(['four'], ['linked']))
    expect(list.button('Group chats')?.getAttribute('aria-expanded')).toBe('false')
    expect(list.button('Group chats')?.querySelector('.unread-dot')).not.toBeNull()
    expect(list.button('Group chats')?.textContent).toContain('1 to approve')
    expect(list.button('one')).toBeUndefined()
    // A search looks inside a folded section too, and a room alone is a match.
    list.search('three')
    expect(list.button('three')).toBeDefined()
    expect(list.host.textContent).not.toContain('No matching conversations')
    list.done()
  })

  it('isn’t there without group chats', async () => {
    const list = await renderList([])
    expect(list.section()).toBeNull()
    list.done()
  })
})
