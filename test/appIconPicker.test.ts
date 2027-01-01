// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let listener: ((choice: string) => void) | null = null
const setAppIcon = vi.fn()

const setConduit = (appIcon: string) => {
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy(
    {
      platform: 'win32',
      theme: 'dark',
      appIcon,
      setAppIcon,
      interfaceSize: async () => null,
      onAppIcon: (cb: (choice: string) => void) => {
        listener = cb
        return () => {}
      }
    } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : () => () => {}) }
  )
}

let host: HTMLElement
let root: Root

beforeEach(() => {
  setAppIcon.mockReset()
  setLanguage('en')
  setConduit('mark')
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  setLanguage('en')
})

const buttons = () => [...host.querySelectorAll<HTMLButtonElement>('.app-icon-choice')]
const click = (choice: string) =>
  act(() => {
    const button = buttons().find(b => b.textContent?.includes(choice))
    if (!button) throw new Error(`no icon choice ${choice}`)
    button.click()
  })

describe('Settings > Appearance > App icon', () => {
  it('offers Dark, Light and CollaborativeIA Mark, and starts on the saved mark', async () => {
    const statePath = '../src/renderer/src/state/appIcon'
    const { APP_ICONS, appIconUrl } = (await import(/* @vite-ignore */ statePath)) as {
      APP_ICONS: string[]
      appIconUrl: (choice: string) => string
    }
    expect(APP_ICONS).toEqual(['mark', 'dark', 'light'])
    expect(appIconUrl('mark')).toContain('app-icon-mark')
    expect(appIconUrl('mark')).not.toBe(appIconUrl('dark'))
    expect(appIconUrl('mark')).not.toBe(appIconUrl('light'))

    const path = '../src/renderer/src/components/AppearancePage.tsx'
    const { AppearancePage } = (await import(/* @vite-ignore */ path)) as { AppearancePage: unknown }
    act(() => root.render(createElement(AppearancePage as never, { host: '', onBack: () => {} } as never)))
    expect(buttons().map(b => b.querySelector('span')?.textContent)).toEqual(['CollaborativeIA Mark', 'Dark', 'Light'])
    expect(buttons().map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    expect(buttons().map(b => b.querySelector('img')?.getAttribute('src'))).toEqual([
      expect.stringContaining('app-icon-mark'),
      expect.stringContaining('app-icon.png'),
      expect.stringContaining('app-icon-light')
    ])
  })

  it('saves the pick and follows a change made in another window', async () => {
    const path = '../src/renderer/src/components/AppearancePage.tsx'
    const { AppearancePage } = (await import(/* @vite-ignore */ path)) as { AppearancePage: unknown }
    act(() => root.render(createElement(AppearancePage as never, { host: '', onBack: () => {} } as never)))
    click('Light')
    expect(setAppIcon).toHaveBeenLastCalledWith('light')
    expect(buttons().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true'])
    click('CollaborativeIA Mark')
    expect(setAppIcon).toHaveBeenLastCalledWith('mark')
    expect(buttons().map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
    act(() => listener?.('dark'))
    expect(buttons().map(b => b.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false'])
    act(() => listener?.('mark'))
    expect(buttons().map(b => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false'])
  })

  it('keeps CollaborativeIA Mark as the brand name in every language', async () => {
    setLanguage('de')
    const path = '../src/renderer/src/components/AppearancePage.tsx'
    const { AppearancePage } = (await import(/* @vite-ignore */ path)) as { AppearancePage: unknown }
    act(() => root.render(createElement(AppearancePage as never, { host: '', onBack: () => {} } as never)))
    expect(buttons().map(b => b.querySelector('span')?.textContent)).toEqual(['CollaborativeIA Mark', 'Dunkel', 'Hell'])
  })
})