// @vitest-environment happy-dom
/**
 * The join card: a double-click on Join sends one join, not two (the second used to read as a
 * network failure from the joining guard); and an unreadable saved sign-in offers the explicit
 * Reset guest access control, which asks for confirmation before clearing it.
 */
import { act, createElement, Fragment } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { settle } from './hookHarness'

const joins: string[] = []
let joinAnswer: () => Promise<unknown> = async () => ({ ok: false, code: 'joining' })
let resetAnswer: () => Promise<boolean> = async () => true
let resets = 0

;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    available: async () => true,
    readInvite: async () => ({ ownerName: 'Eric', bots: [{ id: 'furina', name: 'Furina' }], expired: false, alreadyJoined: false }),
    join: (text: string) => { joins.push(text); return joinAnswer() },
    resetUnreadable: () => { resets += 1; return resetAnswer() },
  },
}

const joinPath = '../src/renderer/src/components/guest/GuestJoin.tsx'
const dialogsPath = '../src/renderer/src/components/Dialogs.tsx'

const findButton = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === text) as HTMLButtonElement | undefined

describe('guest join card', () => {
  it('a double-clicked Join sends one join', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ joinPath) as { GuestJoin: never }
    let finish: ((value: unknown) => void) | null = null
    joinAnswer = () => new Promise((resolve) => { finish = resolve })
    const joined: unknown[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(GuestJoin, { initialText: 'invite text', onJoined: (owner: unknown) => joined.push(owner) } as never)))
    await settle()
    const button = findButton(host, 'Join')
    expect(button).toBeTruthy()
    await act(async () => {
      button!.click()
      button!.click()
    })
    await settle()
    expect(joins).toHaveLength(1)
    const owner = { inbox: 'i_eric', ownerName: 'Eric', bots: [], joined: true }
    await act(async () => finish!({ ok: true, value: owner }))
    await settle()
    expect(joined).toEqual([owner])
    act(() => root.unmount())
  })

  it("a timed-out join clears busy and shows the network error so Join is usable again", async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ joinPath) as { GuestJoin: never }
    joinAnswer = async () => ({ ok: false, code: 'timed_out' })
    const joined: unknown[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(GuestJoin, { initialText: 'invite text', onJoined: (owner: unknown) => joined.push(owner) } as never)))
    await settle()
    const before = joins.length
    await act(async () => findButton(host, 'Join')!.click())
    await settle()
    expect(joins.length).toBe(before + 1)
    // The button leaves Joining… and the card says why; it is usable for another try.
    expect(findButton(host, 'Join')).toBeTruthy()
    expect(findButton(host, 'Joining…')).toBeUndefined()
    expect(host.querySelector('[role="alert"]')?.textContent)
      .toBe("Couldn't reach Eric's Hermes. Check your connection and try again.")
    expect((findButton(host, 'Join') as HTMLButtonElement).disabled).toBe(false)
    expect(joined).toEqual([])
    act(() => root.unmount())
  })

  it('a stale_bot join asks for a repair or fresh invite and keeps Join retryable', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ joinPath) as { GuestJoin: never }
    joinAnswer = async () => ({ ok: false, code: 'stale_bot' })
    const joined: unknown[] = []
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(GuestJoin, { initialText: 'invite text', onJoined: (owner: unknown) => joined.push(owner) } as never)))
    await settle()
    await act(async () => findButton(host, 'Join')!.click())
    await settle()
    const alert = host.querySelector('[role="alert"]')?.textContent ?? ''
    expect(alert).toBe('One of the agents in this invite is no longer available. Ask Eric to remove or replace it, or send a fresh invite.')
    expect(alert).not.toContain('Set up')
    expect(alert).not.toContain('Check your connection')
    expect(findButton(host, 'Reset guest access')).toBeUndefined()
    expect((findButton(host, 'Join') as HTMLButtonElement).disabled).toBe(false)
    expect(joined).toEqual([])
    act(() => root.unmount())
  })

  it('an unreadable saved sign-in offers Reset guest access, confirms first, and clears on confirm', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ joinPath) as { GuestJoin: never }
    const { DialogHost } = await import(/* @vite-ignore */ dialogsPath) as { DialogHost: never }
    resets = 0
    resetAnswer = async () => true
    joinAnswer = async () => ({ ok: false, code: 'store_unreadable' })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(
      createElement(Fragment, null,
        createElement(GuestJoin, { initialText: 'invite text', onJoined: () => undefined } as never),
        createElement(DialogHost as never))
    ))
    await settle()
    await act(async () => findButton(host, 'Join')!.click())
    await settle()
    expect(host.querySelector('[role="alert"]')?.textContent)
      .toBe("This computer's saved guest sign-in can't be read. Reset guest access to join again.")
    const reset = findButton(host, 'Reset guest access')
    expect(reset).toBeTruthy()

    // Pressing it asks first; Cancel clears nothing and keeps the error and the control.
    await act(async () => reset!.click())
    await settle()
    const dialog = host.querySelector('.conduit-dialog')!
    expect(dialog.querySelector('h2')?.textContent).toBe('Reset guest access?')
    expect(dialog.textContent).toContain("This removes the saved guest sign-in on this computer. You'll need a new invite to join again.")
    const confirm = dialog.querySelector('button.primary.destructive') as HTMLButtonElement
    expect(confirm.textContent).toBe('Reset')
    await act(async () => findButton(host, 'Cancel')!.click())
    await settle()
    expect(resets).toBe(0)
    expect(host.querySelector('.conduit-dialog')).toBeNull()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("can't be read")
    expect(findButton(host, 'Reset guest access')).toBeTruthy()

    // Confirming clears it: the error and the control go, and Join is usable again.
    await act(async () => findButton(host, 'Reset guest access')!.click())
    await settle()
    await act(async () => (host.querySelector('.conduit-dialog button.primary.destructive') as HTMLButtonElement).click())
    await settle()
    expect(resets).toBe(1)
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(findButton(host, 'Reset guest access')).toBeUndefined()
    expect((findButton(host, 'Join') as HTMLButtonElement).disabled).toBe(false)
    act(() => root.unmount())
  })

  it('a failed reset says so and keeps the error and the control', async () => {
    const { GuestJoin } = await import(/* @vite-ignore */ joinPath) as { GuestJoin: never }
    const { DialogHost } = await import(/* @vite-ignore */ dialogsPath) as { DialogHost: never }
    resets = 0
    resetAnswer = async () => false
    joinAnswer = async () => ({ ok: false, code: 'store_unreadable' })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => root.render(
      createElement(Fragment, null,
        createElement(GuestJoin, { initialText: 'invite text', onJoined: () => undefined } as never),
        createElement(DialogHost as never))
    ))
    await settle()
    await act(async () => findButton(host, 'Join')!.click())
    await settle()
    await act(async () => findButton(host, 'Reset guest access')!.click())
    await settle()
    await act(async () => (host.querySelector('.conduit-dialog button.primary.destructive') as HTMLButtonElement).click())
    await settle()
    expect(resets).toBe(1)
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Couldn't reset guest access. Try again.")
    expect(findButton(host, 'Reset guest access')).toBeTruthy()
    act(() => root.unmount())
  })
})
