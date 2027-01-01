// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenshotPick } from '../src/shared/ipc'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: {} }))
// happy-dom draws no pictures: staged as its bytes are.
vi.mock('../src/renderer/src/state/picture', async original => ({
  ...(await original<object>()),
  stageFile: async (file: File, id: string) => ({ id, name: file.name, kind: 'image', mime: file.type, size: file.size, base64: 'aW1hZ2U=' })
}))

let answer: (pick: ScreenshotPick) => void
const pickScreenshot = vi.fn(() => new Promise<ScreenshotPick>(resolve => (answer = resolve)))
const PICTURE = { kind: 'taken', url: 'data:image/png;base64,aW1hZ2U=' } as const
let unmount = () => {}
/** A chat of its own per test, since drafts are kept. */
let chat = 0

beforeEach(() => {
  localStorage.clear()
  pickScreenshot.mockClear()
  ;(window as unknown as { conduit: unknown }).conduit = { pickScreenshot }
})
afterEach(() => unmount())

async function draw(props: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: never }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onSend = vi.fn()
  const show = async (focusKey: string) => {
    act(() => root.render(createElement(Composer, { placeholder: 'Message', running: false, disabled: false, onSend, onStop: () => undefined, focusKey, canAttach: true, ...props } as never)))
    await settle()
  }
  unmount = () => {
    act(() => root.unmount())
    host.remove()
  }
  const first = `shot-${++chat}`
  await show(first)
  return { host, onSend, show, first, button: () => host.querySelector<HTMLButtonElement>('button[aria-label="Screenshot"]') }
}

const finish = async (pick: ScreenshotPick) => {
  await act(async () => answer(pick))
  await settle()
  await settle()
}

// Screenshot beside Attach (desktop#2635): the picture lands in the draft, and nothing is sent.
describe('the composer’s Screenshot button', () => {
  it('puts the picture in the draft without sending it', async () => {
    const { host, onSend, button } = await draw()
    act(() => button()!.click())
    act(() => button()!.click())
    expect(pickScreenshot).toHaveBeenCalledTimes(1)
    await finish(PICTURE)
    expect(host.querySelectorAll('.staged-chip')).toHaveLength(1)
    expect(host.querySelector('.staged-chip')?.textContent).toContain('Screenshot.png')
    expect(onSend).not.toHaveBeenCalled()
  })

  it('changes nothing when it’s called off, and says why when it can’t capture', async () => {
    const { host, button } = await draw()
    act(() => button()!.click())
    await finish({ kind: 'cancelled' })
    expect(host.querySelector('.staged-chip, .composer-notice')).toBeNull()
    act(() => button()!.click())
    await finish({ kind: 'failed' })
    expect(host.querySelector('.composer-notice[role="alert"]')?.textContent).toContain('Screen Recording')
  })

  it('goes to the draft it was taken for when another chat is on screen by then', async () => {
    const { host, show, first, button } = await draw()
    act(() => button()!.click())
    await show('another')
    await finish(PICTURE)
    expect(host.querySelector('.staged-chip')).toBeNull()
    await show(first)
    expect(host.querySelector('.staged-chip')?.textContent).toContain('Screenshot.png')
  })

  it('says so when a picture for a chat you left is too large to keep', async () => {
    localStorage.setItem('conduit.attachmentSizeLimitMB', '8')
    const { host, show, button } = await draw()
    act(() => button()!.click())
    await show('another-2')
    await finish({ kind: 'taken', url: `data:image/png;base64,${'AAAA'.repeat(3 * 1024 * 1024)}` })
    expect(host.querySelector('.staged-chip')).toBeNull()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Screenshot.png')
  })

  it('isn’t offered where files can’t go, beside Quick Ask’s own, or without a screen to capture', async () => {
    expect((await draw({ canAttach: false })).button()).toBeNull()
    unmount()
    expect((await draw({ screenshot: { take: () => undefined, capturing: false } })).button()).toBeNull()
    unmount()
    ;(window as unknown as { conduit: unknown }).conduit = {}
    expect((await draw()).button()).toBeNull()
  })
})
