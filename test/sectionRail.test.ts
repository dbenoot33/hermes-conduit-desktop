// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRailLayout, pinnedSections, serializeRailLayout } from '../src/renderer/src/state/railSections'
import type { RailLayout, RailSection } from '../src/renderer/src/state/railSections'
import { drag, place } from './pointerDrag'

beforeEach(() => {
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin'
  }
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function loadComponent() {
  const path = '../src/renderer/src/components/SectionRail.tsx'
  const mod = (await import(/* @vite-ignore */ path)) as { SectionRail: unknown }
  return mod.SectionRail
}

describe('SectionRail context menu and customization', () => {
  it('opens a VS Code-style checklist on right-click anywhere in the rail and pins/unpins items', async () => {
    const SectionRail = await loadComponent()
    let latest: RailLayout = parseRailLayout(undefined)
    const onChangeLayout = vi.fn((next: RailLayout) => {
      latest = next
    })
    const onSelect = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    const render = (layout: RailLayout, active: RailSection | 'settings' = 'chats') => {
      act(() => {
        root.render(
          createElement(SectionRail as never, {
            layout,
            activeSection: active === 'settings' ? null : active,
            settingsSelected: active === 'settings',
            showSidebarButton: false,
            onShowSidebar: () => {},
            pulseUnseen: 3,
            needsCount: 1,
            onSelect,
            onSettings: () => {},
            onChangeLayout
          } as never)
        )
      })
    }

    render(latest)
    const nav = host.querySelector('nav.rail') as HTMLElement
    expect(nav).not.toBeNull()
    expect([...nav.querySelectorAll('.rail-sections .railbtn')].map(b => `${b.getAttribute('title')} ${b.getAttribute('data-tip-keys')}`)).toEqual([
      'Agents ⌘1',
      'Chats ⌘2',
      'Tasks ⌘3',
      'Pulse ⌘4',
      'Artifacts ⌘5',
      'Inbox ⌘6',
      'Needs you ⌘7',
      // The eighth section and on have no number: ⌘1–⌘7 stay where they were.
      'Live Pages null',
      'Studio null',
      'Code null'
    ])

    nav.querySelector<HTMLButtonElement>('[aria-label="Code"]')!.click()
    expect(onSelect).toHaveBeenCalledWith('code')
    render(latest, 'code')
    expect(nav.querySelector('[aria-current="page"]')?.getAttribute('aria-label')).toBe('Code')
    render(latest)

    const trigger = nav.querySelector<HTMLButtonElement>('[title="Chats"]')!
    trigger.focus()
    const key = (name: string, shiftKey = false) => act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, shiftKey, bubbles: true, cancelable: true }))
    })
    key('F10', true)
    // Chats can't be unpinned, but it moves: its menu opens on Move up.
    expect(document.activeElement?.textContent).toBe('Move up')
    key('ArrowDown')
    expect(document.activeElement?.textContent).toBe('Move down')
    key('ArrowDown')
    expect(document.activeElement?.textContent).toContain('Agents')
    key('ArrowDown') // Chats is locked, so move to Tasks.
    expect(document.activeElement?.textContent).toContain('Tasks')
    key('Escape')
    expect(document.activeElement).toBe(trigger)
    expect(host.querySelector('[role="menu"]')).toBeNull()

    // Right-click empty rail space -> checklist with checkmarks & shortcuts, no Reset yet.
    act(() => {
      nav.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 300 }))
    })
    const menu = host.querySelector('[role="menu"]') as HTMLElement
    expect(menu).not.toBeNull()
    const checks = [...menu.querySelectorAll('[role="menuitemcheckbox"]')] as HTMLButtonElement[]
    expect(checks.map(c => [c.querySelector('.rail-menu-label')?.textContent, c.getAttribute('aria-checked'), c.disabled])).toEqual([
      ['Agents', 'true', false],
      ['Chats', 'true', true],
      ['Tasks', 'true', false],
      ['Pulse', 'true', false],
      ['Artifacts', 'true', false],
      ['Inbox', 'true', false],
      ['Needs you', 'true', false],
      ['Live Pages', 'true', false],
      ['Studio', 'true', false],
      ['Code', 'true', false],
      ['Settings', 'true', true]
    ])
    expect(menu.textContent).not.toContain('Reset Sections')

    // Click Pulse in checklist -> unpins Pulse.
    const pulseItem = checks.find(c => c.textContent?.includes('Pulse'))!
    act(() => {
      pulseItem.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(onChangeLayout).toHaveBeenCalledTimes(1)
    expect(pinnedSections(latest)).toEqual(['bots', 'chats', 'tasks', 'artifacts', 'inbox', 'needs', 'pages', 'studio', 'code'])

    // Re-render with updated layout -> Pulse icon hidden, Inbox becomes ⌘5, Needs you becomes ⌘6.
    render(latest)
    expect([...host.querySelectorAll('.rail-sections .railbtn')].map(b => `${b.getAttribute('title')} ${b.getAttribute('data-tip-keys')}`)).toEqual([
      'Agents ⌘1',
      'Chats ⌘2',
      'Tasks ⌘3',
      'Artifacts ⌘4',
      'Inbox ⌘5',
      'Needs you ⌘6',
      'Live Pages ⌘7',
      'Studio null',
      'Code null'
    ])
    // Each section and Settings draw their own sculpted glyph.
    expect([...host.querySelectorAll('.rail .railbtn svg')].map(svg => svg.getAttribute('data-glyph'))).toEqual([
      'bots',
      'chats',
      'tasks',
      'artifacts',
      'inbox',
      'needs',
      'pages',
      'studio',
      'code',
      'settings'
    ])

    act(() => root.unmount())
  })

  it('offers quick Unpin/Pin on icon right-click, stands in an active unpinned section, and resets', async () => {
    const SectionRail = await loadComponent()
    let latest = parseRailLayout(['bots', 'chats', 'tasks', '-pulse', 'artifacts', 'needs'])
    const onChangeLayout = vi.fn((next: RailLayout) => {
      latest = next
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    // Pulse is unpinned, but currently active -> stands in the rail without a ⌘ shortcut.
    act(() => {
      root.render(
        createElement(SectionRail as never, {
          layout: latest,
          activeSection: 'pulse',
          settingsSelected: false,
          showSidebarButton: false,
          onShowSidebar: () => {},
          pulseUnseen: 0,
          needsCount: 0,
          connected: true,
          onSelect: () => {},
          onSettings: () => {},
          onChangeLayout
        } as never)
      )
    })

    const pulseBtn = host.querySelector('.rail-sections .railbtn[aria-current="page"]') as HTMLButtonElement
    expect(pulseBtn.getAttribute('title')).toBe('Pulse')

    // Right-click the standing-in Pulse icon -> offers 'Pin Pulse' at top + 'Reset Sections' at bottom.
    act(() => {
      pulseBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 120 }))
    })
    const menu = host.querySelector('[role="menu"]') as HTMLElement
    const topItem = menu.querySelector('[role="menuitem"]') as HTMLButtonElement
    expect(topItem.textContent).toBe('Pin Pulse')
    expect(menu.textContent).toContain('Reset Sections')

    // The keyboard's way to reorder: Move up puts Pulse before Tasks.
    const moveUp = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(b => b.textContent === 'Move up')!
    expect(moveUp.disabled).toBe(false)
    act(() => {
      moveUp.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(latest.order).toEqual(['bots', 'chats', 'pulse', 'tasks', 'artifacts', 'needs', 'inbox', 'pages', 'studio', 'code'])
    expect(host.querySelector('[role="menu"]')).toBeNull()
    act(() => {
      pulseBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 120 }))
    })
    const reopened = host.querySelector('[role="menu"]') as HTMLElement

    const resetBtn = [...reopened.querySelectorAll('[role="menuitem"]')].find(b => b.textContent === 'Reset Sections')!
    act(() => {
      resetBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    expect(pinnedSections(latest)).toEqual(['bots', 'chats', 'tasks', 'pulse', 'artifacts', 'inbox', 'needs', 'pages', 'studio', 'code'])

    act(() => root.unmount())
  })

  it('reorders sections when one is dragged over another rail icon', async () => {
    const SectionRail = await loadComponent()
    let latest = parseRailLayout(undefined)
    const onChangeLayout = vi.fn((next: RailLayout) => {
      latest = next
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    act(() => {
      root.render(
        createElement(SectionRail as never, {
          layout: latest,
          activeSection: 'chats',
          settingsSelected: false,
          showSidebarButton: false,
          onShowSidebar: () => {},
          pulseUnseen: 0,
          needsCount: 0,
          connected: true,
          onSelect: () => {},
          onSettings: () => {},
          onChangeLayout
        } as never)
      )
    })

    const buttons = [...host.querySelectorAll('.rail-sections .railbtn')] as HTMLButtonElement[]
    buttons.forEach((button, at) => place(button, { left: 0, top: 10 + at * 54, width: 44, height: 44 }))
    // Chats (the second) dragged up over Bots (the first) takes its place.
    await drag(buttons[1]!, 22, 20)
    expect(serializeRailLayout(latest)).toEqual(['chats', 'bots', 'tasks', 'pulse', 'artifacts', 'inbox', 'needs', 'pages', 'studio', 'code'])
    act(() => root.unmount())
  })

  it('shows Live Pages only once a dashboard in reach keeps pages, or while it is open', async () => {
    const SectionRail = await loadComponent()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const titles = (pagesAvailable: boolean, active: RailSection) => {
      act(() => {
        root.render(
          createElement(SectionRail as never, {
            layout: parseRailLayout(undefined),
            activeSection: active,
            settingsSelected: false,
            showSidebarButton: false,
            onShowSidebar: () => {},
            pulseUnseen: 0,
            needsCount: 0,
            pagesAvailable,
            onSelect: () => {},
            onSettings: () => {},
            onChangeLayout: () => {}
          } as never)
        )
      })
      return [...host.querySelectorAll('.rail-sections .railbtn')].map(b => b.getAttribute('title'))
    }
    expect(titles(false, 'chats')).not.toContain('Live Pages')
    expect(titles(true, 'chats')).toContain('Live Pages')
    expect(titles(false, 'pages')).toContain('Live Pages')
    act(() => root.unmount())
  })

  it('leaves Code out of the rail with the Workbench off, its menu line opening Settings on the switch', async () => {
    const SectionRail = await loadComponent()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const onSelect = vi.fn()
    const onWorkbenchSettings = vi.fn()
    const render = (workbenchOn: boolean) => {
      act(() => {
        root.render(
          createElement(SectionRail as never, {
            layout: parseRailLayout(undefined),
            activeSection: 'chats',
            settingsSelected: false,
            showSidebarButton: false,
            onShowSidebar: () => {},
            pulseUnseen: 0,
            needsCount: 0,
            workbenchOn,
            onWorkbenchSettings,
            onSelect,
            onSettings: () => {},
            onChangeLayout: () => {}
          } as never)
        )
      })
      return [...host.querySelectorAll('.rail-sections .railbtn')].map(b => b.getAttribute('title'))
    }
    expect(render(true)).toContain('Code')
    expect(render(false)).not.toContain('Code')
    const nav = host.querySelector('nav.rail') as HTMLElement
    act(() => {
      nav.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 300 }))
    })
    const line = [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] .rail-menu-item')].find(b => b.textContent?.includes('Code'))!
    expect(line.getAttribute('role')).toBe('menuitem')
    expect(line.textContent).toContain('Off · Settings')
    act(() => line.click())
    expect(onWorkbenchSettings).toHaveBeenCalledTimes(1)
    expect(onSelect).not.toHaveBeenCalled()
    expect(host.querySelector('[role="menu"]')).toBeNull()
    act(() => root.unmount())
  })

  it('puts a dot on Bots, Chats and Tasks and says why, the open section included (hermes-conduit issue 5543)', async () => {
    const SectionRail = await loadComponent()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const render = (dots: { botsUnread?: boolean; chatsUnread?: boolean; blockedTasks?: number; browserLine?: string }) =>
      act(() => {
        root.render(
          createElement(SectionRail as never, {
            layout: parseRailLayout(undefined),
            activeSection: 'chats',
            settingsSelected: false,
            showSidebarButton: false,
            onShowSidebar: () => {},
            pulseUnseen: 0,
            needsCount: 0,
            onSelect: () => {},
            onSettings: () => {},
            onChangeLayout: () => {},
            ...dots
          } as never)
        )
      })
    const said = () => [...host.querySelectorAll('.rail-sections .railbtn')].filter(b => b.querySelector('.rail-dot')).map(b => b.getAttribute('aria-label'))

    render({})
    expect(said()).toEqual([])
    render({ botsUnread: true, chatsUnread: true, blockedTasks: 2 })
    expect(said()).toEqual(['Agents, Unread', 'Chats, Unread', 'Tasks, 2 blocked'])
    // The amber of what waits on the user, apart from an unread one.
    expect([...host.querySelectorAll('.rail-dot.needs')].map(dot => dot.closest('button')?.getAttribute('title'))).toEqual(['Tasks'])
    // One dot when a bot is also in its browser there.
    render({ chatsUnread: true, browserLine: 'Atlas is browsing' })
    expect(said()).toEqual(['Chats, Unread, Atlas is browsing'])
    expect(host.querySelectorAll('.rail-dot')).toHaveLength(1)
    act(() => root.unmount())
    host.remove()
  })
})
