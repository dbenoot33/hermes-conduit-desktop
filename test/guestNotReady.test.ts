// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import { refusal } from '../src/renderer/src/state/guestCopy'
import { GuestsError, guestsMessage } from '../src/renderer/src/state/guests'
import { NAME_KEY } from '../src/renderer/src/state/roomLinks'
import { settle } from './hookHarness'

beforeEach(() => {
  setLanguage('en')
  localStorage.clear()
})

describe('a bot not set up for sharing', () => {
  it('tells the guest the bot is not set up, not that the connection failed', () => {
    for (const code of ['api_server_off', 'api_key_refused']) {
      expect(refusal(code, 'Furina')).toBe(
        "Furina isn't set up for sharing yet. Ask whoever shared it to open Settings > Multiplayer, pick Furina and click Set up.")
    }
  })

  it('tells the owner how to set it up when the invite is refused', () => {
    expect(guestsMessage(new GuestsError('bot_not_ready'))).toBe(
      "A agent here isn't set up for sharing yet. Open Settings > Multiplayer, pick it and click Set up, then share again.")
  })

  it('shows the owner the host blocker wording when it gave one, while guests stay generic', () => {
    expect(guestsMessage(new GuestsError('bot_not_ready', 'bot_not_ready: HERMES_YOLO_MODE is on for this Hermes'))).toBe(
      'HERMES_YOLO_MODE is on for this Hermes')
    expect(guestsMessage(new GuestsError('bot_not_ready', 'An administrator pinned settings.platform_toolsets'))).toBe(
      'An administrator pinned settings.platform_toolsets')
    // Guest refusals use their own copy and never carry host details.
    expect(refusal('api_server_off', 'Furina')).toBe(
      "Furina isn't set up for sharing yet. Ask whoever shared it to open Settings > Multiplayer, pick Furina and click Set up.")
  })
})

describe("Share with a guest asks the owner's name when there is none", () => {
  async function render(owner: string | null, invite = vi.fn(async () => ({ url: 'conduit://guest#abc', id: 'inv_1', name: 'Mei', expiresAt: 1 }))) {
    // Imported by path: the tests' typecheck has no JSX.
    const ownerPath = '../src/renderer/src/components/OwnerGuests.tsx'
    const { ShareWithGuestSheet } = (await import(/* @vite-ignore */ ownerPath)) as { ShareWithGuestSheet: never }
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(ShareWithGuestSheet, {
        bots: [{ id: 'furina', name: 'Furina' }], owner, client: { invite, host: 'shown', setup: { state: async () => ({ ready: true }) } } as never, onClose: () => undefined,
      }))
      await settle()
    })
    return { host: document.body, root, invite }
  }

  async function type(input: HTMLInputElement, value: string) {
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await settle()
    })
  }

  it('has no name field when Multiplayer has a name', async () => {
    const { host, root } = await render('Eric')
    expect(host.querySelector('input[aria-label="Your name"]')).toBeNull()
    act(() => root.unmount())
  })

  it('reads a name kept since the page opened instead of asking again', async () => {
    localStorage.setItem(NAME_KEY, 'Eric')
    const { host, root, invite } = await render(null)
    expect(host.querySelector('input[aria-label="Your name"]')).toBeNull()
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Guest\'s name"]')!, 'Mei')
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await settle()
    })
    expect(invite).toHaveBeenCalledWith('Mei', 'shared', ['furina'], 'Eric', undefined)
    act(() => root.unmount())
  })

  it('sends and keeps the typed name', async () => {
    const { host, root, invite } = await render(null)
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Guest\'s name"]')!, 'Mei')
    const submit = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!
    // A guest would otherwise see the invite as from "Your host".
    expect(submit().disabled).toBe(true)
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Your name"]')!, '  ')
    expect(submit().disabled).toBe(true)
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Your name"]')!, '  Eric ')
    expect(submit().disabled).toBe(false)
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await settle()
    })
    expect(invite).toHaveBeenCalledWith('Mei', 'shared', ['furina'], 'Eric', undefined)
    expect(localStorage.getItem(NAME_KEY)).toBe('Eric')
    act(() => root.unmount())
  })
})