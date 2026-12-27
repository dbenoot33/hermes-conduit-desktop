// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { OPEN_GUEST_APP_EVENT } from '../src/renderer/src/state/guestApp'
import { showDashboard, useGuestOver } from '../src/renderer/src/state/guestOver'

let openChat: Array<() => void> = []
let now: [boolean, (over: boolean) => void]
function Probe({ enabled, root }: { enabled: boolean; root: boolean }) {
  now = useGuestOver(enabled, root)
  return null
}
async function mount(enabled: boolean, root: boolean) {
  const page = createRoot(document.createElement('div'))
  const draw = (r: boolean) => act(async () => page.render(createElement(Probe, { enabled, root: r })))
  await draw(root)
  return { draw, unmount: () => act(async () => page.unmount()) }
}

describe('the guest app over the full app', () => {
  beforeEach(() => {
    openChat = []
    ;(window as unknown as { conduit: unknown }).conduit = {
      onOpenChat: (heard: () => void) => {
        openChat.push(heard)
        return () => void (openChat = openChat.filter(h => h !== heard))
      }
    }
  })

  it('goes when a dashboard chat is asked for, and comes back for a guest one', async () => {
    const page = await mount(true, false)
    await act(async () => void window.dispatchEvent(new Event(OPEN_GUEST_APP_EVENT)))
    expect(now[0]).toBe(true)
    await act(async () => openChat.forEach(heard => heard()))
    expect(now[0]).toBe(false)
    await act(async () => now[1](true))
    expect(now[0]).toBe(true)
    await act(async () => showDashboard())
    expect(now[0]).toBe(false)
    await page.unmount()
    expect(openChat).toEqual([])
  })

  it("a click while signed out, on the guest app or a sign-in card, isn't kept for a dashboard signed in to later", async () => {
    const page = await mount(true, true)
    await act(async () => now[1](true))
    await page.draw(false)
    expect(now[0]).toBe(false)
    await page.unmount()
  })

  it("a click while locked is kept: locked isn't signed out", async () => {
    const page = await mount(true, false)
    await act(async () => now[1](true))
    await page.draw(false)
    expect(now[0]).toBe(true)
    await page.unmount()
  })

  it('hears nothing in a dashboard window of its own', async () => {
    const page = await mount(false, false)
    await act(async () => void window.dispatchEvent(new Event(OPEN_GUEST_APP_EVENT)))
    expect(now[0]).toBe(false)
    expect(openChat).toEqual([])
    await page.unmount()
  })
})
