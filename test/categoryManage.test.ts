// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NO_CHAT_CATEGORIES, chatCategoryOf, filingChat, refilingChats, type ChatCategories } from '../src/renderer/src/state/chatCategories'
import { askText, dismissAllDialogs } from '../src/renderer/src/state/dialogs'
import { accessibilityViolations } from './axe'
import { settle } from './hookHarness'

const testGlobals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
testGlobals.IS_REACT_ACT_ENVIRONMENT = true

const http = vi.fn((..._args: unknown[]) => Promise.resolve({}))
const rpc = vi.fn((..._args: unknown[]) => Promise.resolve({}))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => http(...args), rpc: (...args: unknown[]) => rpc(...args) },
  shownHostHttp: () => async (...args: unknown[]) => http(...args)
}))

let host: HTMLDivElement
let root: Root | undefined

const load = async <T>(file: string) => (await import(/* @vite-ignore */ `../src/renderer/src/${file}`)) as T
const click = async (el: Element | null | undefined) => {
  act(() => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await settle()
}

beforeEach(() => {
  localStorage.clear()
  dismissAllDialogs()
  http.mockReset().mockResolvedValue({})
  rpc.mockReset().mockResolvedValue({})
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'darwin' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  dismissAllDialogs()
  if (root) act(() => root!.unmount())
  root = undefined
  host.remove()
})

describe('chat categories: visible ⋯ button on headings and Manage Categories (desktop#1287)', () => {
  it('draws ⋯ on category headings (not day headings) and renames or deletes from it with confirmation', async () => {
    const { ChatList } = await load<{ ChatList: unknown }>('components/ChatList.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    const now = Date.now()
    const rows = [
      // Filed and older than today, so its heading lists it (a filed chat active today lists over the headings).
      { id: 'a', title: 'Alpha', activeAt: now - 2 * 86_400_000, pinned: false },
      { id: 'b', title: 'Beta', activeAt: now - 1000, pinned: false }
    ]
    let categories: ChatCategories = { order: ['Work'], chats: { default: { a: 'Work' } } }
    const render = () =>
      act(() =>
        root!.render(
          createElement(
            'div',
            null,
            createElement(ChatList as never, {
              rows,
              error: null,
              selectedId: null,
              runningIds: new Set<string>(),
              onSelect: () => {},
              onNewChat: () => {},
              onPin: async () => true,
              categories: {
                categories,
                set: () => {},
                file: (row: { id: string; profile?: string }, name: string | null) => {
                  categories = filingChat(categories, row, name)
                },
                rename: (old: string, to: string) => {
                  categories = refilingChats(categories, old, to)
                },
                remove: (name: string) => {
                  categories = refilingChats(categories, name, null)
                },
                move: () => {},
                categoryOf: (row: { id: string; profile?: string }) => chatCategoryOf(categories, row)
              }
            } as never),
            createElement(DialogHost as never)
          )
        )
      )
    render()
    await settle()

    // One ⋯ button on the Work category heading, none on Today.
    const moreButtons = host.querySelectorAll('button.sect-more')
    expect(moreButtons).toHaveLength(1)
    expect(moreButtons[0]!.closest('.sect-head')!.textContent).toContain('Work')

    // Clicking ⋯ opens the heading menu; clicking again toggles it closed.
    await click(moreButtons[0])
    expect([...host.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim())).toEqual(['Rename…', 'Move Earlier', 'Move Later', 'Delete Category'])
    expect(await accessibilityViolations(host)).toEqual([])
    await click(moreButtons[0])
    expect(host.querySelector('[role="menu"]')).toBeNull()

    // Rename from the heading ⋯ menu via Conduit's text dialog.
    await click(moreButtons[0])
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Rename')))
    const input = host.querySelector<HTMLInputElement>('input.conduit-dialog-field')!
    expect(input.value).toBe('Work')
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Clients')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(host.querySelector('.conduit-dialog button.primary'))
    render()
    await settle()
    expect(categories.chats.default).toEqual({ a: 'Clients' })
    expect([...host.querySelectorAll('button.sect')].map(b => b.textContent)).toEqual(['Today', 'Clients'])

    // Delete from the heading ⋯ menu: cancelling keeps it, confirming deletes and explains chats return by date.
    await click(host.querySelector('button.sect-more'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Delete Category')))
    const dialog = host.querySelector('.conduit-dialog')!
    expect(dialog.textContent).toContain('Delete Clients?')
    expect(dialog.textContent).toContain('Its chats go back to the list by date.')
    await click(dialog.querySelector('button.secondary'))
    expect(categories.chats.default).toEqual({ a: 'Clients' })

    await click(host.querySelector('button.sect-more'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Delete Category')))
    await click(host.querySelector('.conduit-dialog button.primary.destructive'))
    render()
    await settle()
    expect(categories).toEqual(NO_CHAT_CATEGORIES)
    expect(host.querySelectorAll('button.sect-more')).toHaveLength(0)
  })

  it('offers Manage Categories… in Category › even when a category has no visible heading (pinned-only chat)', async () => {
    const { ChatList } = await load<{ ChatList: unknown }>('components/ChatList.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    const now = Date.now()
    const rows = [
      { id: 'p1', title: 'Pinned chat', activeAt: now, pinned: true },
      { id: 'u1', title: 'Regular chat', activeAt: now - 1000, pinned: false }
    ]
    // Pinned-only category: has NO heading in the list, yet still appears in Category ›.
    let categories: ChatCategories = { order: ['PinnedCat'], chats: { default: { p1: 'PinnedCat' } } }
    const render = () =>
      act(() =>
        root!.render(
          createElement(
            'div',
            null,
            createElement(ChatList as never, {
              rows,
              error: null,
              selectedId: null,
              runningIds: new Set<string>(),
              onSelect: () => {},
              onNewChat: () => {},
              onPin: async () => true,
              categories: {
                categories,
                set: () => {},
                file: () => {},
                rename: (old: string, to: string) => {
                  categories = refilingChats(categories, old, to)
                },
                remove: (name: string) => {
                  categories = refilingChats(categories, name, null)
                },
                move: () => {},
                categoryOf: (row: { id: string; profile?: string }) => chatCategoryOf(categories, row)
              }
            } as never),
            createElement(DialogHost as never)
          )
        )
      )
    render()
    await settle()

    // Confirm no heading exists for PinnedCat.
    expect([...host.querySelectorAll('button.sect')].map(b => b.textContent)).toEqual(['Pinned', 'Today'])

    // Open Category › on a row -> Manage Categories…
    await click(host.querySelector('.row-more'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.startsWith('Category')))
    const manage = [...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Manage Categories…')
    expect(manage).toBeTruthy()
    await click(manage)

    const sheet = host.querySelector('.manage-categories-sheet')!
    expect(sheet).toBeTruthy()
    expect(sheet.textContent).toContain('PinnedCat')
    expect(await accessibilityViolations(host)).toEqual([])

    // Delete it from Manage Categories.
    await click(sheet.querySelector('button[aria-label="Delete PinnedCat"]'))
    expect(host.querySelector('.conduit-dialog')!.textContent).toContain('Its chats go back to the list by date.')
    await click(host.querySelector('.conduit-dialog button.primary.destructive'))
    render()
    await settle()
    expect(categories).toEqual(NO_CHAT_CATEGORIES)
    expect(host.querySelector('.manage-categories-sheet')!.textContent).toContain('No categories yet.')
  })

  it('omits Manage Categories… when there are no categories yet', async () => {
    const { ChatList } = await load<{ ChatList: unknown }>('components/ChatList.tsx')
    const now = Date.now()
    act(() =>
      root!.render(
        createElement(ChatList as never, {
          rows: [{ id: 'a', title: 'Alpha', activeAt: now, pinned: false }],
          error: null,
          selectedId: null,
          runningIds: new Set<string>(),
          onSelect: () => {},
          onNewChat: () => {},
          onPin: async () => true,
          categories: { categories: NO_CHAT_CATEGORIES, set: () => {}, file: () => {}, rename: () => {}, remove: () => {}, move: () => {}, categoryOf: () => null }
        } as never)
      )
    )
    await settle()
    await click(host.querySelector('.row-more'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.startsWith('Category')))
    expect([...host.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim())).toEqual(['‹ Category', 'New Category…'])
  })

  it('Escape cancels a rename dialog on top without closing Manage Categories underneath', async () => {
    const { ManageCategoriesSheet } = await load<{ ManageCategoriesSheet: unknown }>('components/ManageCategoriesSheet.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    const onClose = vi.fn()
    act(() =>
      root!.render(
        createElement(
          'div',
          null,
          createElement(ManageCategoriesSheet as never, {
            names: ['Work'],
            onRename: async (name: string) => {
              await askText('Rename Category', name, { confirm: 'Save' })
            },
            onDelete: () => {},
            onClose
          } as never),
          createElement(DialogHost as never)
        )
      )
    )
    await settle()
    await click(host.querySelector('button[aria-label="Rename Work"]'))
    expect(host.querySelector('.conduit-dialog')).toBeTruthy()
    // Row actions and Done stay disabled while a dialog is open, preventing stacked duplicate prompts.
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Rename Work"]')!.disabled).toBe(true)
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Delete Work"]')!.disabled).toBe(true)
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(host.querySelector('.conduit-dialog')).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    await settle()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps pop-out header Category › menu in step after renaming/deleting in Manage Categories', async () => {
    const { useState } = await import('react')
    const { useWindowChatMenu } = await load<{ useWindowChatMenu: (chat: Record<string, unknown>) => unknown }>('state/useWindowChatMenu.ts')
    const { chatCategoryNames, useChatCategories } = await load<{
      chatCategoryNames: (c: ChatCategories) => string[]
      useChatCategories: (host: string, connected: boolean, http: unknown) => { categories: ChatCategories; rename: (a: string, b: string) => void; remove: (a: string) => void }
    }>('state/chatCategories.ts')
    const { ChatHeader } = await load<{ ChatHeader: unknown }>('components/ChatHeader.tsx')
    const { ManageCategoriesSheet, promptDeleteChatCategory, promptRenameChatCategory } = await load<{
      ManageCategoriesSheet: unknown
      promptDeleteChatCategory: (c: unknown, name: string) => Promise<boolean>
      promptRenameChatCategory: (c: unknown, name: string) => Promise<boolean>
    }>('components/ManageCategoriesSheet.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    localStorage.setItem('conduit.chatCategories.h', JSON.stringify({ order: ['Work', 'Old'], chats: { default: { c1: 'Work', c9: 'Old' } } }))
    const Popup = () => {
      const [managing, setManaging] = useState(false)
      const categories = useChatCategories('h', false, http)
      const menu = useWindowChatMenu({
        id: 'c2',
        profile: 'default',
        title: 'Trip',
        host: 'h',
        connected: true,
        setFolder: async () => {},
        on: true,
        onRenamed: () => {},
        categories,
        onManageCategories: () => setManaging(true)
      })
      return createElement(
        'div',
        null,
        createElement(ChatHeader as never, { title: 'Trip', menu } as never),
        managing
          ? createElement(ManageCategoriesSheet as never, {
              names: chatCategoryNames(categories.categories),
              onRename: (name: string) => promptRenameChatCategory(categories, name),
              onDelete: (name: string) => promptDeleteChatCategory(categories, name),
              onClose: () => setManaging(false)
            } as never)
          : null,
        createElement(DialogHost as never)
      )
    }
    act(() => root!.render(createElement(Popup)))
    await settle()

    // Open Manage Categories from the pop-out header menu.
    await click(host.querySelector('button[aria-label="More"]'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Category ›'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Manage Categories…'))
    expect(host.querySelector('.manage-categories-sheet')!.textContent).toContain('Work')

    // Rename Work -> Clients, delete Old, then close the sheet.
    await click(host.querySelector('button[aria-label="Rename Work"]'))
    const input = host.querySelector<HTMLInputElement>('input.conduit-dialog-field')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Clients')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(host.querySelector('.conduit-dialog button.primary'))
    await click(host.querySelector('button[aria-label="Delete Old"]'))
    await click(host.querySelector('.conduit-dialog button.primary.destructive'))
    await click(host.querySelector('.manage-categories-sheet header button.link'))

    // Reopen the pop-out header Category › menu: sees Clients (not Work or Old), and filing c2 keeps c1's rename intact.
    await click(host.querySelector('button[aria-label="More"]'))
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Category ›'))
    const labels = [...host.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim())
    expect(labels).toEqual(['‹ Category', 'Clients', 'New Category…', 'Manage Categories…'])
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Clients'))
    expect(JSON.parse(localStorage.getItem('conduit.chatCategories.h')!).chats.default).toEqual({ c1: 'Clients', c2: 'Clients' })
  })

  it('migrates folded and Show-more state in ChatList when another window renames a category via storage', async () => {
    const { ChatList } = await load<{ ChatList: unknown }>('components/ChatList.tsx')
    const { CHAT_CATEGORY_RENAMED_STORAGE } = await load<{ CHAT_CATEGORY_RENAMED_STORAGE: string }>('components/ManageCategoriesSheet.tsx')
    const now = Date.now() - 2 * 86_400_000 // older than today: filed chats active today list over the headings
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: `c${i}`, title: `Chat ${i}`, activeAt: now - i * 1000, pinned: false }))
    let categories: ChatCategories = { order: ['Work'], chats: { default: Object.fromEntries(rows.map(r => [r.id, 'Work'])) } }
    const render = () =>
      act(() =>
        root!.render(
          createElement(ChatList as never, {
            rows,
            error: null,
            selectedId: null,
            runningIds: new Set<string>(),
            onSelect: () => {},
            onNewChat: () => {},
            onPin: async () => true,
            categories: { categories, set: () => {}, file: () => {}, rename: () => {}, remove: () => {}, move: () => {}, categoryOf: (row: { id: string; profile?: string }) => chatCategoryOf(categories, row) }
          } as never)
        )
      )
    render()
    await settle()
    // Expand Show more, then fold Work.
    await click(host.querySelector('button.show-more'))
    expect(host.querySelectorAll('.row-wrap')).toHaveLength(7)
    await click([...host.querySelectorAll('button.sect')].find(b => b.textContent?.includes('Work')))
    expect(host.querySelectorAll('.row-wrap')).toHaveLength(0)

    // Simulate a pop-out window renaming Work -> Clients via localStorage storage event.
    categories = refilingChats(categories, 'Work', 'Clients')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: CHAT_CATEGORY_RENAMED_STORAGE, newValue: JSON.stringify({ oldKey: 'cat:work', newKey: 'cat:clients', at: Date.now() }) }))
    })
    render()
    await settle()
    // Still folded under Clients; unfolding still shows all 7 rows (Show-more preserved).
    expect(host.querySelectorAll('.row-wrap')).toHaveLength(0)
    await click([...host.querySelectorAll('button.sect')].find(b => b.textContent?.includes('Clients')))
    expect(host.querySelectorAll('.row-wrap')).toHaveLength(7)
  })
})

describe('bot categories: visible ⋯ button on headings and Manage Categories (desktop#1287)', () => {
  it('draws ⋯ on named headings (not Other), opens heading menu, and opens Manage Categories from bot and room menus', async () => {
    const { BotsHome } = await load<{ BotsHome: unknown }>('components/BotsHome.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    const file = vi.fn(async () => null)
    const setOrder = vi.fn()
    const refileRooms = vi.fn()
    const bots = [
      { name: 'coder', title: 'Coder', hasAvatar: false, category: { id: 'sec-1', name: 'Work' } },
      { name: 'scout', title: 'Scout', hasAvatar: false }
    ]
    const rooms = [{ roomId: 'r1', name: 'Standup', members: [{ memberId: 'coder', profile: 'coder' }], updatedAt: 1 }]
    act(() =>
      root!.render(
        createElement(
          'div',
          null,
          createElement(BotsHome as never, {
            bots,
            error: null,
            runningProfiles: new Set<string>(),
            rooms,
            canStartRooms: true,
            onOpen: () => {},
            onOpenRoom: () => {},
            onCreateRoom: async () => ({}),
            onEdit: () => {},
            side: {},
            categories: { order: ['Work'], rooms: {}, setOrder, file, fileRoom: () => {}, refileRooms }
          } as never),
          createElement(DialogHost as never)
        )
      )
    )
    await settle()

    // One ⋯ button on Work, none on Other.
    const moreButtons = host.querySelectorAll('button.bot-category-more')
    expect(moreButtons).toHaveLength(1)
    expect(moreButtons[0]!.closest('.bot-category-head')!.textContent).toContain('Work')

    // Click ⋯ -> Delete Category asks first and names bots + group chats.
    await click(moreButtons[0])
    expect([...host.querySelectorAll('[role="menuitem"]')].map(el => el.textContent?.trim())).toEqual(['Rename…', 'Move Earlier', 'Move Later', 'Delete Category'])
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Delete Category')))
    expect(host.querySelector('.conduit-dialog')!.textContent).toContain('Its agents move to Other, and its group chats back to Group chats.')
    await click(host.querySelector('.conduit-dialog button.primary.destructive'))
    expect(refileRooms).toHaveBeenCalledWith('Work', null)
    expect(file).toHaveBeenCalledWith([expect.objectContaining({ bot: expect.objectContaining({ name: 'coder' }) })], null)

    // Bot right-click menu includes Manage Categories… and opens the sheet.
    const coderRow = [...host.querySelectorAll<HTMLElement>('.bot-side-bot')].find(el => el.textContent?.includes('Coder'))!
    act(() => coderRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
    await settle()
    const manageItem = [...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Manage Categories…')
    expect(manageItem).toBeTruthy()
    await click(manageItem)
    expect(host.querySelector('.manage-categories-sheet')!.textContent).toContain('Work')
    await click(host.querySelector('.manage-categories-sheet button.link'))
    expect(host.querySelector('.manage-categories-sheet')).toBeNull()

    // Group chat Category › submenu includes Manage Categories… when editable.
    const roomRow = host.querySelector<HTMLElement>('[data-motion-key="r1"]')!
    act(() => roomRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
    await settle()
    await click(host.querySelector('[data-room-menu="category"]'))
    const roomManage = host.querySelector('[data-room-menu="manage-categories"]')
    expect(roomManage?.textContent?.trim()).toBe('Manage Categories…')
    await click(roomManage)
    expect(host.querySelector('.manage-categories-sheet')!.textContent).toContain('Work')
  })

  it('lists categories whose bots are all pinned or hidden in Bots Home Manage Categories', async () => {
    const { BotsHome } = await load<{ BotsHome: unknown }>('components/BotsHome.tsx')
    const { DialogHost } = await load<{ DialogHost: unknown }>('components/Dialogs.tsx')
    const file = vi.fn(async () => null)
    const bots = [
      { name: 'pinbot', title: 'Pinbot', pinned: true, hasAvatar: false, category: { id: 'sec-p', name: 'PinnedOnly' } },
      { name: 'plain', title: 'Plain', pinned: false, hasAvatar: false }
    ]
    const hidden = [{ name: 'hidbot', title: 'Hidbot', hasAvatar: false, category: { id: 'sec-h', name: 'HiddenOnly' } }]
    act(() =>
      root!.render(
        createElement(
          'div',
          null,
          createElement(BotsHome as never, {
            bots,
            hidden,
            error: null,
            runningProfiles: new Set<string>(),
            rooms: [],
            canStartRooms: true,
            onOpen: () => {},
            onOpenRoom: () => {},
            onCreateRoom: async () => ({}),
            onEdit: () => {},
            side: {},
            categories: { order: ['PinnedOnly', 'HiddenOnly'], rooms: {}, setOrder: () => {}, file, refileRooms: () => {} }
          } as never),
          createElement(DialogHost as never)
        )
      )
    )
    await settle()
    // Neither PinnedOnly nor HiddenOnly draws a heading, yet Manage Categories… lists and deletes them.
    expect(host.querySelectorAll('button.bot-category-more')).toHaveLength(0)
    const plainRow = [...host.querySelectorAll<HTMLElement>('.bot-side-bot')].find(el => el.textContent?.includes('Plain'))!
    act(() => plainRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })))
    await settle()
    await click([...host.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.trim() === 'Manage Categories…'))
    const sheet = host.querySelector('.manage-categories-sheet')!
    expect(sheet.textContent).toContain('PinnedOnly')
    expect(sheet.textContent).toContain('HiddenOnly')
    await click(sheet.querySelector('button[aria-label="Delete HiddenOnly"]'))
    await click(host.querySelector('.conduit-dialog button.primary.destructive'))
    expect(file).toHaveBeenCalledWith([expect.objectContaining({ bot: expect.objectContaining({ name: 'hidbot' }) })], null)
  })
})

describe('App and ChatScreen wiring for Manage Categories (desktop#1287)', () => {
  it('wires Manage Categories into App and the chat screen (chat windows and the side panel)', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const chatWindow = readFileSync(join(__dirname, '../src/renderer/src/components/ChatScreen.tsx'), 'utf8')
    expect(app).toContain('onManageCategories={() => setManagingChatCategories(true)}')
    expect(app).toContain('ManageCategoriesSheet')
    expect(chatWindow).toContain('categories: chatCategories')
    expect(chatWindow).toContain('onManageCategories: () => setManagingCategories(true)')
    expect(chatWindow).toContain('ManageCategoriesSheet')
  })
})
