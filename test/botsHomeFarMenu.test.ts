// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

// Conduit's own dialogs: the test answers them, the host draws none.
const dialogs = vi.hoisted(() => ({
  ask: vi.fn(async (_message: string, _options?: unknown) => true),
  askText: vi.fn(async (_message: string, _initial?: string, _options?: unknown) => 'Fresh' as string | null),
  tell: vi.fn(async () => {})
}))
vi.mock('../src/renderer/src/state/dialogs', () => dialogs)

const OWN = 'https://own.example'
const FAR = 'https://far.example'

const bot = (name: string, title: string, extra: Record<string, unknown> = {}) => ({
  name,
  title,
  hasAvatar: false,
  face: 0,
  pinned: false,
  hidden: false,
  isDefault: false,
  meta: {},
  ...extra
})
const ownBot = bot('nahida', 'Nahida')
const farBot = bot('furina', 'Furina')
const farDefault = bot('default', 'Default', { isDefault: true })

const ownKey = `${OWN}\u001f${ownBot.name}`
const farKey = `${FAR}\u001f${farBot.name}`
const farDefaultKey = `${FAR}\u001f${farDefault.name}`

const categories = () => ({ order: ['Work'], rooms: {}, setOrder: () => {}, file: vi.fn(async () => null) })

type Props = Record<string, unknown>
let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  dialogs.ask.mockReset().mockResolvedValue(true)
  dialogs.askText.mockReset().mockResolvedValue('Fresh')
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

type Calls = {
  onEdit: ReturnType<typeof vi.fn>
  onAction: ReturnType<typeof vi.fn>
  openShare: ReturnType<typeof vi.fn>
  onMoveMixed: ReturnType<typeof vi.fn>
}

async function draw(over: Props = {}): Promise<Calls> {
  const path = '../src/renderer/src/components/BotsHome.tsx'
  const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
  const calls: Calls = {
    onEdit: vi.fn(),
    onAction: vi.fn(async () => null),
    openShare: vi.fn(),
    onMoveMixed: vi.fn()
  }
  const base: Props = {
    bots: [ownBot],
    error: null,
    runningProfiles: new Set(),
    rooms: null,
    canStartRooms: true,
    onOpen: () => {},
    onOpenRoom: () => {},
    onCreateRoom: async () => ({}),
    hostUrl: OWN,
    savedHosts: [OWN, FAR],
    otherBots: [{ host: FAR, bot: farBot }],
    mixedOrder: [],
    onMoveMixed: calls.onMoveMixed,
    onMoveBot: vi.fn(),
    onEdit: calls.onEdit,
    onAction: calls.onAction,
    shareWithGuest: { hosts: new Set([OWN, FAR]), open: calls.openShare },
    categories: categories(),
    side: {}
  }
  act(() => root.render(createElement(BotsHome as never, { ...base, ...over } as never)))
  await settle()
  return calls
}

/** A bot's own row: the block that moves with it holds its workstreams too. */
const rowOf = (key: string) => host.querySelector<HTMLElement>(`[data-motion-key="${key}"] .bot-side-bot, .bot-side-bot[data-motion-key="${key}"]`)!
const items = () => [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')]
const labels = () => items().map(el => el.textContent!.replace(/[›⌄]/g, '').trim())
const item = (key: string) => host.querySelector<HTMLButtonElement>(`[data-bot-menu="${key}"]`)

async function openMenu(key: string) {
  act(() => {
    rowOf(key).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  })
  await settle()
}

async function click(el: Element | null) {
  act(() => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}

const FULL = ['Edit Agent', 'Share with a guest', 'Move Earlier', 'Move Later', 'Pin', 'Duplicate', 'Hide', 'Delete Agent', 'New Category…']
const NO_SHARE = ['Edit Agent', 'Move Earlier', 'Move Later', 'Pin', 'Duplicate', 'Hide', 'Delete Agent', 'New Category…']

describe("a bot's right-click menu does not depend on which dashboard is shown (desktop)", () => {
  it("offers another combined dashboard's bot the full menu this dashboard's bot has, and routes each action to its own host", async () => {
    const calls = await draw()
    await openMenu(ownKey)
    expect(labels()).toEqual(FULL)
    await openMenu(farKey)
    expect(labels()).toEqual(FULL)

    await click(item('edit'))
    expect(calls.onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'furina' }), FAR)

    await openMenu(farKey)
    await click(item('share'))
    expect(calls.openShare).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'furina' }), FAR)

    for (const kind of ['pin', 'duplicate', 'hide', 'delete']) {
      await openMenu(farKey)
      await click(item(kind))
      expect(calls.onAction).toHaveBeenLastCalledWith(kind, expect.objectContaining({ name: 'furina' }), FAR)
    }
  })

  it("offers Open in New Window for a bot with a Bot Chat, and Show Window once it has one", async () => {
    const open = vi.fn()
    const windowed = new Set(['far-chat'])
    const openInWindow = { shown: (b: { botChatId?: string }) => windowed.has(b.botChatId!), open }
    const own = bot('nahida', 'Nahida', { botChatId: 'own-chat' })
    const far = bot('furina', 'Furina', { botChatId: 'far-chat' })
    await draw({ openInWindow, bots: [own, bot('klee', 'Klee')], otherBots: [{ host: FAR, bot: far }] })
    await openMenu(ownKey)
    expect(labels()[0]).toBe('Open in New Window')
    await click(item('window'))
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ botChatId: 'own-chat' }), undefined)

    await openMenu(farKey)
    expect(labels()[0]).toBe('Show Window')
    await click(item('window'))
    expect(open).toHaveBeenLastCalledWith(expect.objectContaining({ botChatId: 'far-chat' }), FAR)

    // A bot that hasn't chatted yet has nothing to move.
    await openMenu(`${OWN}\u001fklee`)
    expect(item('window')).toBeNull()
  })

  it("steps a far bot in the group's one order, like this dashboard's bots", async () => {
    const calls = await draw({ mixedOrder: [ownKey, farKey] })
    await openMenu(farKey)
    await click(item('earlier'))
    expect(calls.onMoveMixed).toHaveBeenCalledWith(farKey, ownKey, [ownKey, farKey])
    // Last in the grid: no step later.
    await openMenu(farKey)
    expect(item('later')!.disabled).toBe(true)
    // First, drawn by its saved place: Move Later steps onto the bot after it.
    const again = await draw({ mixedOrder: [farKey, ownKey] })
    await openMenu(farKey)
    expect(item('earlier')!.disabled).toBe(true)
    await click(item('later'))
    expect(again.onMoveMixed).toHaveBeenLastCalledWith(farKey, ownKey, [farKey, ownKey])
  })

  it("keeps this dashboard's bot's actions on this host (no host named)", async () => {
    const calls = await draw()
    await openMenu(ownKey)
    expect(labels()).toEqual(FULL)
    await click(item('edit'))
    expect(calls.onEdit).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'nahida' }), undefined)
    await openMenu(ownKey)
    await click(item('pin'))
    expect(calls.onAction).toHaveBeenLastCalledWith('pin', expect.objectContaining({ name: 'nahida' }), undefined)
  })

  it("offers Share with a guest only for a host that keeps guests, and still shows the rest", async () => {
    const without = await draw({ shareWithGuest: { hosts: new Set([OWN]), open: vi.fn() } })
    await openMenu(ownKey)
    expect(labels()).toContain('Share with a guest')
    await openMenu(farKey)
    expect(labels()).not.toContain('Share with a guest')
    expect(labels()).toEqual(NO_SHARE)
    // No guest sharing on this dashboard either: nothing to offer, same for every bot.
    await draw({ shareWithGuest: { hosts: new Set(), open: vi.fn() } })
    await openMenu(farKey)
    expect(labels()).not.toContain('Share with a guest')
    void without
  })

  it("offers Delete Bot only where the bot can be deleted, far or near", async () => {
    await draw({ otherBots: [{ host: FAR, bot: farBot }, { host: FAR, bot: farDefault }] })
    await openMenu(farDefaultKey)
    expect(labels()).not.toContain('Delete Agent')
    expect(labels()).toContain('Duplicate')
    expect(labels()).toContain('Hide')
  })
})
