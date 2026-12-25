// @vitest-environment happy-dom
import type { FunctionComponent } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { SETTINGS_GROUPS, SETTINGS_PAGES, settingPlace, settingsIndex } from '../src/renderer/src/state/settingsIndex'

type PageId = keyof typeof SETTINGS_PAGES

describe("Settings' sidebar groups", () => {
  it('lists every page once, in the six groups of Settings home', () => {
    const listed = SETTINGS_GROUPS.flatMap(group => group.pages)
    expect([...listed].sort()).toEqual(Object.keys(SETTINGS_PAGES).sort())
    expect(new Set(listed).size).toBe(listed.length)
    expect(SETTINGS_GROUPS.map(group => group.title())).toEqual(['Talk to Hermes', 'How Hermes works', 'What Hermes can see & do', 'People', 'This app', 'Server & help'])
  })

  it("says a page found by its name is under its group, and a setting on its page", () => {
    const entries = settingsIndex()
    expect(settingPlace(entries.find(entry => entry.id === 'page.windows')!)).toEqual(['This app'])
    expect(settingPlace(entries.find(entry => entry.id === 'main.profile')!)).toEqual(['Settings'])
    expect(settingPlace(entries.find(entry => entry.id === 'chat.width')!)).toEqual(['Chat'])
  })
})

describe('SettingsNav', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  async function draw(props: Record<string, unknown>) {
    const { act, createElement } = await import('react')
    const { createRoot } = await import('react-dom/client')
    // By path, as the other renderer tests draw a component: the node project has no JSX.
    const path = '../src/renderer/src/components/SettingsNav.tsx'
    const { SettingsNav } = (await import(/* @vite-ignore */ path)) as { SettingsNav: FunctionComponent<Record<string, unknown>> }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const opened: string[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const base = {
      page: 'chat',
      shown: () => true,
      disabled: () => null,
      matches: null,
      connection: 'open',
      onOpen: (page: string) => opened.push(page),
      onEditProfile: () => opened.push('edit-profile')
    }
    const root = createRoot(host)
    act(() => root.render(createElement(SettingsNav, { ...base, ...props })))
    const rows = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-item')]
    const labels = () => rows().map(row => row.querySelector('.settings-nav-label')?.textContent)
    const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    return { host, rows, labels, opened, press, act }
  }

  it("marks the open page, opens another, and puts Edit profile after Models & providers, as the phone's How Hermes works", async () => {
    const { host, rows, labels, opened, act } = await draw({})
    expect(host.querySelector('[aria-current="page"]')?.textContent).toBe('Chat')
    expect(labels().slice(4, 7)).toEqual(['Models & providers', 'Edit profile', 'Memory & delegation'])
    act(() => rows().find(row => row.textContent === 'Voice')!.click())
    act(() => rows().find(row => row.textContent === 'Edit profile')!.click())
    expect(opened).toEqual(['voice', 'edit-profile'])
  })

  it("leaves out a page with no row here, and turns off one that can't open now", async () => {
    const { host, labels, rows } = await draw({
      shown: (page: PageId) => page !== 'multiplayer' && page !== 'directory',
      disabled: (page: PageId) => (SETTINGS_PAGES[page].needs ? 'Not connected to Hermes.' : null),
      connection: 'closed',
      onEditProfile: undefined
    })
    expect(labels()).not.toContain('Multiplayer')
    // People has nothing to show, so its heading goes too.
    expect([...host.querySelectorAll('h2')].map(h => h.textContent)).not.toContain('People')
    const models = rows().find(row => row.textContent === 'Models & providers')!
    expect(models.disabled).toBe(true)
    expect(models.title).toBe('Not connected to Hermes.')
    const edit = rows().find(row => row.textContent === 'Edit profile')!
    expect(edit.disabled).toBe(true)
    expect(edit.title).toBe('Not connected to Hermes.')
    expect(rows().find(row => row.textContent === 'Chat')!.disabled).toBe(false)
    expect(host.querySelector('.settings-nav-status')?.getAttribute('aria-label')).toBe('Not connected')
  })

  it('narrows to the pages a search matched, with their counts, marking none while the results show', async () => {
    const { host, labels } = await draw({ page: null, matches: new Map([['windows', 2], ['chat', 1]]) })
    expect(labels()).toEqual(['Chat', 'Windows & startup'])
    expect([...host.querySelectorAll('.settings-nav-count')].map(count => count.textContent)).toEqual(['1', '2'])
    expect(host.querySelector('[aria-current]')).toBeNull()
    expect([...host.querySelectorAll('h2')].map(h => h.textContent)).toEqual(['Talk to Hermes', 'This app'])
  })

  it('walks its rows with the arrows, skipping one that is off', async () => {
    const { rows, press } = await draw({ disabled: (page: PageId) => (page === 'voice' ? 'off' : null) })
    rows()[0]!.focus()
    press(rows()[0]!, 'ArrowDown')
    expect(document.activeElement?.textContent).toBe('Calls from Hermes')
    press(document.activeElement!, 'End')
    expect(document.activeElement?.textContent).toBe('CollaborativeIA on iPhone')
    press(document.activeElement!, 'Home')
    expect(document.activeElement?.textContent).toBe('Chat')
  })
})

describe('SettingsBack', () => {
  it("draws a page's Back unless Settings' sidebar makes it needless", async () => {
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const path = '../src/renderer/src/components/SettingsBack.tsx'
    const { SettingsBack, SettingsBackShown } = (await import(/* @vite-ignore */ path)) as {
      SettingsBack: FunctionComponent<{ onBack: () => void }>
      SettingsBackShown: { Provider: FunctionComponent<{ value: boolean; children: unknown }> }
    }
    const back = createElement(SettingsBack, { onBack: () => undefined })
    expect(renderToStaticMarkup(back)).toContain('aria-label="Back"')
    expect(renderToStaticMarkup(createElement(SettingsBackShown.Provider, { value: false, children: back }))).toBe('')
  })
})
