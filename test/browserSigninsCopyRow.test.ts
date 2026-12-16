// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { browserKey, type BotGuard, type SigninsCopied } from '../src/shared/sharedBrowser'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/**
 * Settings › Browser's sign-ins row over two bots (desktop#1162). A's copy is still running when the user
 * picks B and copies there; B answers first, A answers last. B's row must keep B's own note.
 */
describe('what the sign-ins row says for the bot in view (desktop#1162)', () => {
  const hostUrl = 'http://dashboard.test'
  const keyOf = (name: string) => browserKey(hostUrl, name)
  const answer = new Map<string, (result: SigninsCopied) => void>()
  const askedKeys: string[] = []
  let host: HTMLElement
  let root: Root
  let draw: () => void

  const settle = () =>
    act(async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve()
    })

  const button = (label: string) => [...host.querySelectorAll('button')].find(b => (b.textContent ?? '').trim().startsWith(label))

  beforeEach(async () => {
    const path = '../src/renderer/src/components/SharedBrowserSetting'
    const { SharedBrowserSetting } = (await import(/* @vite-ignore */ path)) as { SharedBrowserSetting: (props: { bots: { name: string; title: string }[]; host: string }) => unknown }
    const bots = [
      { name: 'furina', title: 'Furina' },
      { name: 'navia', title: 'Navia' }
    ]
    const guard: BotGuard = { level: 'ask', always: [] }
    answer.clear()
    askedKeys.length = 0
    ;(window as unknown as { conduit: unknown }).conduit = {
      platform: 'linux',
      linksOpenIn: async () => 'computer',
      setLinksOpenIn: async () => 'computer',
      browser: {
        signinSources: async () => [{ id: 'chrome', name: 'Chrome' }],
        guard: async () => guard,
        copySignins: (key: string) => {
          askedKeys.push(key)
          return new Promise<SigninsCopied>(resolve => answer.set(key, resolve))
        }
      }
    }
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
    draw = () => act(() => root.render(createElement(SharedBrowserSetting as never, { bots, host: hostUrl })))
    draw()
    await settle()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
  })

  const rowNote = () => host.querySelector('[data-setting="browser.signins"]')?.nextElementSibling?.querySelector('.meta')?.textContent ?? ''

  const pickBot = async (title: string) => {
    const trigger = host.querySelector<HTMLButtonElement>('button.conduit-select[aria-label="Agent"]')
    expect(trigger, 'the Bot dropdown').toBeTruthy()
    await act(async () => trigger!.click())
    const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(each => (each.textContent ?? '').includes(title))
    expect(option, `the ${title} option`).toBeTruthy()
    await act(async () => option!.click())
  }

  it('keeps the bot in view’s own note when the other bot’s copy finishes last', async () => {
    // Copy for Furina; it is still running when the user switches to Navia.
    await act(async () => button('Copy Sign-Ins')!.click())
    await settle()
    expect(button('Copying…'), 'Furina’s row says it is copying').toBeTruthy()
    await pickBot('Navia')
    await settle()
    // Another bot's copy running does not make this bot's button say "Copying…".
    expect(button('Copy Sign-Ins'), 'Navia can still copy').toBeTruthy()

    await act(async () => button('Copy Sign-Ins')!.click())
    await settle()
    expect(askedKeys).toEqual([keyOf('furina'), keyOf('navia')])

    // Navia answers first, Furina answers last.
    await act(async () => answer.get(keyOf('navia'))!({ ok: true, copied: 4, skipped: 0 }))
    await settle()
    expect(rowNote()).toBe('Copied your sign-ins from Chrome. Reload a page in Navia’s browser to see it signed in.')

    await act(async () => answer.get(keyOf('furina'))!({ ok: false, failure: 'locked' }))
    await settle()
    expect(rowNote(), 'Navia keeps her note').toBe('Copied your sign-ins from Chrome. Reload a page in Navia’s browser to see it signed in.')

    // Furina's note was kept for her own row.
    await pickBot('Furina')
    await settle()
    expect(rowNote()).toContain('won’t share its sign-ins')
    expect(rowNote()).toContain('Furina')
  })
})
