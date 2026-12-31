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

const room = (id: string, name: string) => ({ roomId: id, name, members: [{ memberId: 'nahida', profile: 'nahida' }], updatedAt: 1 })
const rooms = [room('r1', 'Launch room'), room('r2', 'Standup'), room('r3', 'Retro')]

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

async function draw(props: Props = {}) {
  const path = '../src/renderer/src/components/BotsHome.tsx'
  const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
  const base = {
    bots: [{ name: 'nahida', title: 'nahida', hasAvatar: false }],
    error: null,
    runningProfiles: new Set(),
    rooms,
    canStartRooms: true,
    onOpen: () => {},
    onOpenRoom: () => {},
    onCreateRoom: async () => ({}),
    side: {}
  }
  const render = (next: Props) => act(() => root.render(createElement(BotsHome as never, { ...base, ...next } as never)))
  render(props)
  await settle()
  return render
}

const rowOf = (id: string) => host.querySelector<HTMLElement>(`[data-motion-key="${id}"]`)!
const menu = () => host.querySelector<HTMLElement>('[data-room-menu="menu"]')
const item = (key: string) => host.querySelector<HTMLButtonElement>(`[data-room-menu="${key}"]`)
const names = () => [...menu()!.querySelectorAll('[role^="menuitem"], [role="separator"]')].map(el => (el.getAttribute('role') === 'separator' ? '—' : el.textContent!.replace(/[›⌄]/g, '').trim()))

async function openMenu(id: string) {
  act(() => {
    rowOf(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }))
  })
  await settle()
}

async function click(el: Element | null) {
  act(() => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}

const categories = (over: Props = {}) => ({ order: ['Work'], rooms: {}, setOrder: () => {}, file: async () => null, fileRoom: vi.fn(), ...over })
const full = () => ({ categories: categories(), onMoveRoom: vi.fn(), onRoomSettings: vi.fn(), roomDisband: { warning: vi.fn(async () => 'It ends.'), run: vi.fn(async () => {}) } })

describe("a group chat row's menu (desktop#1171)", () => {
  it("lists the phone's items in order with dividers where the host supports them", async () => {
    await draw(full())
    await openMenu('r2')
    expect(names()).toEqual(['Group Settings', 'Category', '—', 'Move Earlier', 'Move Later', '—', 'Delete Group Chat'])
    expect(item('disband')!.className).toContain('danger')
  })

  it('leaves out Group Settings and Delete Group Chat where the host has neither, and keeps the rest', async () => {
    const props = full()
    await draw({ categories: props.categories, onMoveRoom: props.onMoveRoom })
    await openMenu('r2')
    expect(names()).toEqual(['Category', '—', 'Move Earlier', 'Move Later'])
    expect(item('settings')).toBeNull()
    expect(item('disband')).toBeNull()
  })

  it('opens a menu for a room with no category filing too, instead of only where fileRoom is set', async () => {
    await draw({ onRoomSettings: vi.fn() })
    await openMenu('r1')
    expect(names()).toEqual(['Group Settings'])
  })

  it('opens no menu on another host’s room', async () => {
    await draw({
      ...full(),
      otherBots: [{ host: 'https://far', bot: { name: 'furina', title: 'furina', hasAvatar: false } }],
      hostUrl: 'https://here',
      otherRoomsAfter: [{ host: 'https://far', kind: 'room', room: room('far1', 'Far room') }]
    })
    const far = [...host.querySelectorAll<HTMLElement>('.bot-side-room')].find(row => row.textContent!.includes('Far room'))!
    act(() => {
      far.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    await settle()
    expect(menu()).toBeNull()
  })

  it('opens Group Settings for that room', async () => {
    const props = full()
    await draw(props)
    await openMenu('r3')
    await click(item('settings'))
    expect(props.onRoomSettings).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'r3' }))
    expect(menu()).toBeNull()
  })

  describe('Category', () => {
    it('opens its items under the Category entry, with a check on the room’s own', async () => {
      const props = { ...full(), categories: categories({ order: ['Work', 'Fun'], rooms: { r1: 'Work', r2: 'Fun' } }) }
      await draw(props)
      await openMenu('r2')
      expect(item('category-items')).toBeNull()
      await click(item('category'))
      expect(item('category')!.getAttribute('aria-expanded')).toBe('true')
      expect(menu()).not.toBeNull()
      const items = [...item('category-items')!.querySelectorAll('[role^="menuitem"]')].map(el => [el.getAttribute('role'), el.getAttribute('aria-checked'), el.textContent])
      expect(items).toEqual([
        ['menuitemradio', 'false', 'Work'],
        ['menuitemradio', 'true', '✓ Fun'],
        ['menuitem', null, 'New Category…'],
        ['menuitem', null, 'Remove from Category']
      ])
    })

    it('files the room under a name, a new name, or out of its category', async () => {
      const props = { ...full(), categories: categories({ rooms: { r2: 'Work' } }) }
      await draw(props)
      await openMenu('r2')
      await click(item('category'))
      await click(item('remove-category'))
      expect(props.categories.fileRoom).toHaveBeenLastCalledWith('r2', null)
      await openMenu('r1')
      await click(item('category'))
      await click(item('category-items')!.querySelector('[data-room-menu="category-item"]'))
      expect(props.categories.fileRoom).toHaveBeenLastCalledWith('r1', 'Work')
      await openMenu('r1')
      await click(item('category'))
      await click(item('new-category'))
      expect(dialogs.askText).toHaveBeenCalled()
      expect(props.categories.fileRoom).toHaveBeenLastCalledWith('r1', 'Fresh')
    })

    it('shows no Remove from Category for a room with none', async () => {
      await draw(full())
      await openMenu('r1')
      await click(item('category'))
      expect(item('remove-category')).toBeNull()
    })
  })

  describe('Move Earlier and Move Later', () => {
    it('step to the neighbour among the rooms drawn, as a drag does', async () => {
      const props = full()
      await draw(props)
      await openMenu('r2')
      await click(item('move-earlier'))
      expect(props.onMoveRoom).toHaveBeenLastCalledWith('r2', 'r1', ['r1', 'r2', 'r3'])
      await openMenu('r2')
      await click(item('move-later'))
      expect(props.onMoveRoom).toHaveBeenLastCalledWith('r2', 'r3', ['r1', 'r2', 'r3'])
      expect(props.onMoveRoom).toHaveBeenCalledTimes(2)
    })

    it('are disabled at the ends and move nothing there', async () => {
      const props = full()
      await draw(props)
      await openMenu('r1')
      expect(item('move-earlier')!.disabled).toBe(true)
      expect(item('move-later')!.disabled).toBe(false)
      await click(item('move-earlier'))
      await openMenu('r3')
      expect(item('move-later')!.disabled).toBe(true)
      expect(item('move-earlier')!.disabled).toBe(false)
      await click(item('move-later'))
      expect(props.onMoveRoom).not.toHaveBeenCalled()
    })

    it('are left out when there is only one group chat to order', async () => {
      await draw({ ...full(), rooms: [room('r1', 'Launch room')] })
      await openMenu('r1')
      expect(item('move-earlier')).toBeNull()
      expect(item('move-later')).toBeNull()
      expect(names()).not.toContain('Reorder Group Chats')
    })

    it('step only among the rooms in the same category, since a step past another heading would show nothing', async () => {
      const props = { ...full(), categories: categories({ order: ['Work'], rooms: { r1: 'Work', r3: 'Work' } }) }
      await draw(props)
      await openMenu('r3')
      await click(item('move-earlier'))
      expect(props.onMoveRoom).toHaveBeenLastCalledWith('r3', 'r1', ['r1', 'r3'])
      // r2 is the only room under no category.
      await openMenu('r2')
      expect(item('move-earlier')!.disabled).toBe(true)
      expect(item('move-later')!.disabled).toBe(true)
    })
  })

  describe('Delete Group Chat', () => {
    const disband = async (props: ReturnType<typeof full>, id = 'r1') => {
      await draw(props)
      await openMenu(id)
      await click(item('disband'))
    }

    it('asks with the room’s name and the warning, and calls nothing until confirmed', async () => {
      const props = full()
      dialogs.ask.mockResolvedValue(false)
      await disband(props)
      expect(dialogs.ask).toHaveBeenCalledTimes(1)
      const [text, options] = dialogs.ask.mock.calls[0]!
      expect(text).toBe('Delete "Launch room"?\n\nIt ends.')
      expect(options).toMatchObject({ confirm: 'Delete', destructive: true })
      expect(props.roomDisband.warning).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'r1' }))
      expect(props.roomDisband.run).not.toHaveBeenCalled()
    })

    it('runs the disband for that room once confirmed', async () => {
      const props = full()
      await disband(props, 'r2')
      expect(props.roomDisband.run).toHaveBeenCalledTimes(1)
      expect(props.roomDisband.run).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'r2', name: 'Standup' }))
      expect(host.querySelector('.bots-notice')).toBeNull()
    })

    it('says what failed, visibly and to a screen reader, when the host refuses', async () => {
      const props = full()
      props.roomDisband.run.mockRejectedValue(new Error('Hermes said no'))
      await disband(props)
      expect(host.querySelector('.bots-notice')!.textContent).toContain('Couldn’t delete Launch room: Hermes said no')
      expect(host.querySelector('.bots-notice')!.getAttribute('role')).toBe('alert')
    })

    it('names a room with line breaks on one line in a failure, as in the question', async () => {
      const props = { ...full(), rooms: [room('r1', 'Launch\nroom'), room('r2', 'Standup')] }
      props.roomDisband.run.mockRejectedValue(new Error('Hermes said no'))
      await draw(props)
      await openMenu('r1')
      await click(item('disband'))
      expect(dialogs.ask.mock.calls[0][0]).toContain('Launch room')
      expect(host.querySelector('.bots-notice')!.textContent).toContain('Couldn’t delete Launch room: Hermes said no')
    })

    it('ignores a failure that lands after the room left the list', async () => {
      const props = full()
      let fail!: (e: Error) => void
      props.roomDisband.run.mockReturnValue(new Promise<void>((_, reject) => (fail = reject)))
      const render = await draw(props)
      await openMenu('r1')
      await click(item('disband'))
      expect(props.roomDisband.run).toHaveBeenCalled()
      render({ ...props, rooms: rooms.slice(1) })
      await settle()
      fail(new Error('late'))
      await settle()
      expect(host.querySelector('.bots-notice')).toBeNull()
    })

    it('ignores the first disband’s answer once a second one has started', async () => {
      const props = full()
      let release!: (text: string) => void
      props.roomDisband.warning.mockImplementationOnce(() => new Promise<string>(resolve => (release = resolve)))
      await draw(props)
      await openMenu('r1')
      await click(item('disband'))
      await openMenu('r2')
      await click(item('disband'))
      expect(dialogs.ask).toHaveBeenCalledTimes(1)
      expect(dialogs.ask.mock.calls[0]![0]).toContain('Delete "Standup"?')
      release('Late warning')
      await settle()
      expect(dialogs.ask).toHaveBeenCalledTimes(1)
      expect(props.roomDisband.run).toHaveBeenCalledTimes(1)
      expect(props.roomDisband.run).toHaveBeenCalledWith(expect.objectContaining({ roomId: 'r2' }))
    })

    it('does not run when the room left the list while its confirmation was open', async () => {
      const props = full()
      let answer!: (ok: boolean) => void
      dialogs.ask.mockImplementationOnce(((_text: string, options: { signal: AbortSignal }) =>
        new Promise<boolean>(resolve => {
          answer = resolve
          options.signal.addEventListener('abort', () => resolve(false))
        })) as never)
      const render = await draw(props)
      await openMenu('r1')
      await click(item('disband'))
      render({ ...props, rooms: rooms.slice(1) })
      await settle()
      answer(true)
      await settle()
      expect(props.roomDisband.run).not.toHaveBeenCalled()
    })
  })

  it('closes the menu when its room leaves the list', async () => {
    const props = full()
    const render = await draw(props)
    await openMenu('r1')
    expect(menu()).not.toBeNull()
    render({ ...props, rooms: rooms.slice(1) })
    await settle()
    expect(menu()).toBeNull()
  })

  it('offers Delete Group Chat on another dashboard’s room where that host serves it, and runs it there (#3280 audit)', async () => {
    const far = { host: 'https://vps.invalid', kind: 'room', room: room('f1', 'Far room') }
    const otherRoomDisband = { hosts: new Set(['https://vps.invalid']), warning: vi.fn(async () => 'It ends.'), run: vi.fn(async () => {}) }
    await draw({ otherRoomsAfter: [far], otherRoomDisband })
    await openMenu('https://vps.invalid\u0000f1')
    expect(names()).toEqual(['Delete Group Chat'])
    await click(item('disband'))
    expect(otherRoomDisband.warning).toHaveBeenCalledWith('https://vps.invalid', expect.objectContaining({ roomId: 'f1' }))
    expect(dialogs.ask).toHaveBeenCalled()
    expect(otherRoomDisband.run).toHaveBeenCalledWith('https://vps.invalid', expect.objectContaining({ roomId: 'f1' }))
  })

  it('offers no menu on another dashboard’s room whose host doesn’t serve groups.disband', async () => {
    const far = { host: 'https://old.invalid', kind: 'room', room: room('f2', 'Old room') }
    await draw({ otherRoomsAfter: [far], otherRoomDisband: { hosts: new Set(['https://vps.invalid']), warning: vi.fn(), run: vi.fn() } })
    await openMenu('https://old.invalid\u0000f2')
    expect(menu()).toBeNull()
  })
})
