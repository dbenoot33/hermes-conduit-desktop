// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const calls: { method: string; params: Record<string, unknown> }[] = []
const tree = { lone: false, preview: false }
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async () => ({ ok: true }),
    rpc: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params })
      if (method === 'projects.tree')
        return {
          projects: [
            { id: 'p_site', name: 'Site', path: '/work/site', session_count: 1, is_auto: false, lastActive: 2, preview_sessions: tree.preview ? [{ id: 's1', title: 'Fix header', last_active: 1 }] : [] },
            { id: 'auto', name: 'Scratch', path: '/work/scratch', session_count: 1, is_auto: true, lastActive: 1 }
          ].slice(tree.lone ? 1 : 0)
        }
      if (method === 'projects.project_sessions')
        return { project: { id: 'p_site', name: 'Site', repos: [{ path: '/work/site', groups: [{ id: 'g', label: 'main', sessions: [{ id: 's1', title: 'Fix header', last_active: 1 }] }] }] } }
      return {}
    }
  },
  GatewayError: class extends Error {}
}))

const answers = { text: 'Renamed' as string | null, confirm: true }
vi.mock('../src/renderer/src/state/dialogs', () => ({
  ask: async () => answers.confirm,
  askText: async () => answers.text,
  tell: async () => {}
}))

let root: Root | null = null
beforeEach(() => {
  calls.length = 0
  tree.lone = false
  tree.preview = false
  answers.text = 'Renamed'
  answers.confirm = true
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

const settle = () => act(async () => void (await new Promise(r => setTimeout(r, 0))))
const rightClick = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 40, clientY: 40 })))
const labels = () => [...document.querySelectorAll('[role="menuitem"]')].map(b => b.textContent)

async function mount(extra: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/ProjectsPane.tsx'
  const { ProjectsPane } = (await import(/* @vite-ignore */ path)) as { ProjectsPane: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() =>
    root!.render(
      createElement(ProjectsPane as never, {
        profile: null,
        connected: true,
        selectedId: null,
        onSelect: () => {},
        onNewChat: () => {},
        onClose: () => {},
        ...extra
      } as never)
    )
  )
  await settle()
  return host
}

describe('the Projects view right-click menus (desktop#1172)', () => {
  it('a project made in Hermes opens Rename and Delete; an automatic one only moves, as on the phone', async () => {
    const host = await mount()
    const rows = host.querySelectorAll('.project-row')
    rightClick(rows[0]!)
    expect(labels()).toEqual(['Move Later', 'Rename', 'Delete'])
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    rightClick(rows[1]!)
    expect(labels()).toEqual(['Move Earlier'])
  })

  it('a lone automatic project, with nothing to offer, opens no empty menu', async () => {
    tree.lone = true
    const host = await mount()
    rightClick(host.querySelectorAll('.project-row')[0]!)
    expect(document.querySelector('.header-menu')).toBeNull()
  })

  it('Move Earlier picks Custom and sends the order to the host', async () => {
    const host = await mount()
    rightClick(host.querySelectorAll('.project-row')[1]!)
    act(() => void ([...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === 'Move Earlier') as HTMLElement).click())
    await settle()
    expect([...host.querySelectorAll('.project-row .row-title')].map(r => r.textContent)).toEqual(['Scratch', 'Site'])
    expect(JSON.parse(localStorage.getItem('conduit.projectOrder.') ?? 'null')).toEqual({ sort: 'custom', order: ['/work/scratch', '/work/site'] })
  })

  it('the sort button picks Name', async () => {
    const host = await mount()
    act(() => void (host.querySelector('[aria-label="Sort Projects"]') as HTMLElement).click())
    expect(labels()).toEqual(['✓ Recent', 'Name', 'Custom'])
    act(() => void ([...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === 'Name') as HTMLElement).click())
    await settle()
    expect([...host.querySelectorAll('.project-row .row-title')].map(r => r.textContent)).toEqual(['Scratch', 'Site'])
  })

  it('a chat inside a project opens the chat menu the app supplies for it', async () => {
    const asked: string[] = []
    const host = await mount({
      menuFor: (chat: { id: string }) => {
        asked.push(chat.id)
        return [{ key: 'pin', label: 'Pin' }, { key: 'rename', label: 'Rename' }]
      }
    })
    act(() => void (host.querySelector('.project-row') as HTMLElement).click())
    await settle()
    const chat = [...host.querySelectorAll('button.row')].find(b => b.textContent?.includes('Fix header'))!
    rightClick(chat)
    expect(asked).toContain('s1')
    expect(labels()).toEqual(['Pin', 'Rename'])
  })

  it('hands the menu the open project, so Move to Project can leave that project out', async () => {
    const seen: string[] = []
    const host = await mount({ menuFor: (_chat: unknown, projectId: string) => (seen.push(projectId), [{ key: 'x', label: 'X' }]) })
    act(() => void (host.querySelector('.project-row') as HTMLElement).click())
    await settle()
    rightClick([...host.querySelectorAll('button.row')].find(b => b.textContent?.includes('Fix header'))!)
    expect(seen).toContain('p_site')
  })

  it('reads the project page again when the app says a chat changed (Delete, Rename, Move)', async () => {
    const props = { menuFor: () => [] as unknown[] }
    const host = await mount({ ...props, reloadKey: 0 })
    act(() => void (host.querySelector('.project-row') as HTMLElement).click())
    await settle()
    const reads = () => calls.filter(c => c.method === 'projects.project_sessions').length
    const before = reads()
    const path = '../src/renderer/src/components/ProjectsPane.tsx'
    const { ProjectsPane } = (await import(/* @vite-ignore */ path)) as { ProjectsPane: unknown }
    act(() => root!.render(createElement(ProjectsPane as never, { profile: null, connected: true, selectedId: null, onSelect: () => {}, onNewChat: () => {}, onClose: () => {}, ...props, reloadKey: 1 } as never)))
    await settle()
    expect(reads()).toBe(before + 1)
  })

  it('does not build a chat menu once its menu has closed, and builds it again when reopened', async () => {
    const asked: string[] = []
    const menuFor = (chat: { id: string }) => (asked.push(chat.id), [{ key: 'pin', label: 'Pin' }])
    const host = await mount({ menuFor })
    act(() => void (host.querySelector('.project-row') as HTMLElement).click())
    await settle()
    const chat = [...host.querySelectorAll('button.row')].find(b => b.textContent?.includes('Fix header'))!
    rightClick(chat)
    expect(labels()).toEqual(['Pin'])
    act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('.header-menu')).toBeNull()
    asked.length = 0
    // A re-render while the menu is shut (the app re-reads after a change) must not ask for the stale chat's lines.
    const path = '../src/renderer/src/components/ProjectsPane.tsx'
    const { ProjectsPane } = (await import(/* @vite-ignore */ path)) as { ProjectsPane: unknown }
    act(() => root!.render(createElement(ProjectsPane as never, { profile: null, connected: true, selectedId: null, onSelect: () => {}, onNewChat: () => {}, onClose: () => {}, menuFor, reloadKey: 1 } as never)))
    await settle()
    expect(asked).toEqual([])
    rightClick([...host.querySelectorAll('button.row')].find(b => b.textContent?.includes('Fix header')) ?? chat)
    expect(asked).toContain('s1')
  })

  describe('under All, a project is its own profile\u2019s', () => {
    const profiles = [
      { name: 'work', title: 'Work' },
      { name: 'home', title: 'Home' }
    ]
    const firstProject = (host: Element) => host.querySelector('.project-row') as HTMLElement
    const item = (label: string) => [...document.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === label) as HTMLElement

    it('Rename sends projects.update with that profile', async () => {
      const host = await mount({ profiles })
      rightClick(firstProject(host))
      act(() => void item('Rename').click())
      await settle()
      const call = calls.find(c => c.method === 'projects.update')
      expect(call?.params).toMatchObject({ id: 'p_site', name: 'Renamed' })
      expect(call?.params.profile).toBe('work')
    })

    it('Delete sends projects.delete with that profile', async () => {
      const host = await mount({ profiles })
      rightClick(firstProject(host))
      act(() => void item('Delete').click())
      await settle()
      const call = calls.find(c => c.method === 'projects.delete')
      expect(call?.params).toMatchObject({ id: 'p_site' })
      expect(call?.params.profile).toBe('work')
    })
  })
})

it('leaves a Private guest’s chat out of a project, and names the guest who started a Shared one', async () => {
  const open = async (guestChats: unknown, runningIds?: Set<string>) => {
    const host = await mount({ guestChats, runningIds })
    act(() => [...host.querySelectorAll<HTMLElement>('.project-row')].find(b => b.textContent?.includes('Site'))!.click())
    await settle()
    return host
  }
  const shared = await open({ hidden: new Set(), starters: new Map([['s1', { bot: 'default', name: 'Mei' }]]) })
  expect(shared.textContent).toContain('Fix header')
  expect(shared.textContent).toContain('Mei started this')
  act(() => root!.unmount())
  document.body.innerHTML = ''
  const running = await open({ hidden: new Set(), starters: new Map([['s1', { bot: 'default', name: 'Mei' }]]) }, new Set(['s1']))
  expect(running.querySelector('[aria-description="Mei started this"]')?.textContent).toContain('Running')
  act(() => root!.unmount())
  const hidden = await open({ hidden: new Set(['s1']), starters: new Map() })
  expect(hidden.textContent).not.toContain('Fix header')
})

it('shows no number of chats while the host has Private guests’ chats: Hermes counts theirs', async () => {
  const counts = async (hidden: string[]) => {
    const host = await mount({ guestChats: { hidden: new Set(hidden), starters: new Map() } })
    const rows = host.querySelectorAll('.project-row').length, shown = host.querySelectorAll('.project-row .row-time').length
    act(() => root!.unmount())
    host.remove()
    return [rows > 0, shown > 0]
  }
  expect(await counts([])).toEqual([true, true])
  expect(await counts(['s1'])).toEqual([true, false])
})

it('gives a project no dot, Running line or search match for a Private guest’s chat', async () => {
  tree.preview = true
  const none = { hidden: new Set<string>(), starters: new Map() }
  const site = (host: HTMLElement) => [...host.querySelectorAll('.project-row')].find(b => b.textContent?.includes('Site'))
  const look = async (guestChats: unknown) => {
    const host = await mount({ guestChats, isUnread: () => true, runningIds: new Set(['s1']) })
    const seen = [!!site(host)?.querySelector('.unread-dot'), !!site(host)?.textContent?.includes('Running')]
    const input = host.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Fix header')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const found = !!site(host)
    act(() => root!.unmount())
    host.remove()
    return [...seen, found]
  }
  expect(await look(none)).toEqual([true, true, true])
  expect(await look({ ...none, hidden: new Set(['s1']) })).toEqual([false, false, false])
})
