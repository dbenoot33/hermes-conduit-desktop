// @vitest-environment happy-dom
/**
 * A guest's file that didn't arrive, tried again by keyboard or with a screen reader: the note says which file, keeps
 * the keyboard while it's tried, is said again when it fails again, and hands the keyboard on once the file is here.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { GuestFileRow } from '../src/shared/guestFiles'

const FAILED = "This file couldn't be opened."
type Outcome = { kind: string; url?: string }
let answers: ((outcome: Outcome) => void)[] = []
;(window as unknown as { conduit: unknown }).conduit = {
  guest: { file: () => new Promise<Outcome>(done => answers.push(done)), saveFile: async () => 'saved' },
  // The viewer, still reading.
  viewStagedFile: () => new Promise(() => undefined),
  cancelViewHostFile: () => undefined
}

const keysPath = '../src/renderer/src/state/overlayKeys'
let uninstall: () => void
const mediaPath = '../src/renderer/src/components/guest/GuestMedia.tsx'
let GuestFiles: never
beforeAll(async () => {
  ;({ GuestFiles } = (await import(/* @vite-ignore */ mediaPath)) as { GuestFiles: never })
})

let host: HTMLElement
let root: Root
let n = 0

const wait = () => act(async () => void (await new Promise(done => setTimeout(done, 5))))
const answer = async (outcome: Outcome) => {
  act(() => answers.shift()!(outcome))
  // Drawn as the first wait ends; the keyboard moves on right after.
  await wait()
  await wait()
}
const note = () => host.querySelector<HTMLButtonElement>('button.guest-file-note')
const alert = () => host.querySelector('[role="alert"]')

async function draw(kind: string, name: string) {
  // Outcomes are kept for the window's life, so each test has a file of its own.
  const file = { file: `offer-${++n}`, name, size: 4, mime: '', kind } as unknown as GuestFileRow
  await act(async () => root.render(createElement(GuestFiles, { owner: 'i_eric', files: [file] } as never)))
  await wait()
}

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  answers = []
  const { installOverlayKeys } = (await import(/* @vite-ignore */ keysPath)) as { installOverlayKeys: () => () => void }
  uninstall = installOverlayKeys()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  uninstall()
  host.remove()
})

describe('a guest’s file that failed', () => {
  it('says which file, and nothing by itself before a press', async () => {
    await draw('image', 'lake.png')
    await answer({ kind: 'failed' })
    expect(note()!.getAttribute('aria-label')).toBe(`${FAILED} lake.png`)
    expect(alert()).toBe(null)
  })

  it('keeps the keyboard while it’s tried again, takes one press, and says that it failed again', async () => {
    await draw('image', 'lake.png')
    await answer({ kind: 'failed' })
    const button = note()!
    button.focus()
    act(() => button.click())
    await wait()
    expect(note()).toBe(button)
    expect(button.getAttribute('aria-disabled')).toBe('true')
    act(() => button.click())
    expect(answers.length).toBe(1)
    expect(alert()).toBe(null)
    await answer({ kind: 'failed' })
    expect(document.activeElement).toBe(button)
    const first = alert()
    // The user may be elsewhere by then: it says which file.
    expect(first?.textContent).toBe(`${FAILED} lake.png`)
    act(() => button.click())
    await wait()
    expect(alert()).toBe(null)
    await answer({ kind: 'failed' })
    expect(alert()?.textContent).toBe(`${FAILED} lake.png`)
    expect(alert()).not.toBe(first)
  })

  it.each([
    ['image', 'button.guest-picture'],
    ['audio', 'audio'],
    ['video', 'video']
  ])('hands the keyboard to the %s once it’s here', async (kind, target) => {
    await draw(kind, 'lake')
    await answer({ kind: 'failed' })
    note()!.focus()
    act(() => note()!.click())
    await answer({ kind: 'ready', url: 'conduit-file://g/lake' })
    expect(document.activeElement).toBe(host.querySelector(target))
    expect(document.activeElement).not.toBe(null)
  })

  it('goes on to the words when it’s gone for good', async () => {
    await draw('image', 'lake.png')
    await answer({ kind: 'failed' })
    note()!.focus()
    act(() => note()!.click())
    await answer({ kind: 'unavailable' })
    const words = host.querySelector('.guest-file-note')
    expect(words?.textContent).toBe('No longer available')
    expect(document.activeElement).toBe(words)
  })

  it('never takes the keyboard from where the user went meanwhile, nor for a file that came by itself', async () => {
    const box = document.createElement('textarea')
    box.setAttribute('aria-label', 'Message')
    document.body.append(box)
    await draw('image', 'lake.png')
    await answer({ kind: 'failed' })
    note()!.focus()
    act(() => note()!.click())
    box.focus()
    await answer({ kind: 'ready', url: 'conduit-file://g/lake' })
    expect(document.activeElement).toBe(box)
    box.blur()
    await draw('image', 'hill.png')
    await answer({ kind: 'ready', url: 'conduit-file://g/hill' })
    expect(document.activeElement).toBe(document.body)
    box.remove()
  })

  it('a file’s row keeps the keyboard while it’s fetched', async () => {
    await draw('file', 'plan.pdf')
    const row = host.querySelector<HTMLButtonElement>('button.guest-file')!
    row.focus()
    act(() => row.click())
    await wait()
    expect(document.activeElement).toBe(row)
    expect(row.getAttribute('aria-disabled')).toBe('true')
    await answer({ kind: 'failed' })
    expect(document.activeElement).toBe(row)
    note()!.focus()
    act(() => note()!.click())
    await wait()
    expect(document.activeElement).toBe(row)
    await answer({ kind: 'failed' })
    expect(alert()?.textContent).toBe(`${FAILED} plan.pdf`)
  })

  it('a file’s row opens its viewer when the retry brings it, and the row still has the keyboard once it closes', async () => {
    await draw('file', 'plan.pdf')
    const row = host.querySelector<HTMLButtonElement>('button.guest-file')!
    act(() => row.click())
    await answer({ kind: 'failed' })
    note()!.focus()
    act(() => note()!.click())
    await answer({ kind: 'ready', url: 'data:text/plain,plan' })
    expect(note()).toBe(null)
    expect(alert()).toBe(null)
    expect(row.isConnected).toBe(true)
    const viewer = document.querySelector<HTMLElement>('[role="dialog"][aria-label="plan.pdf"]')!
    expect(document.activeElement).toBe(viewer)
    const done = [...viewer.querySelectorAll('button')].find(button => button.textContent === 'Done')!
    done.focus()
    act(() => done.click())
    await wait()
    await wait()
    expect(document.querySelector('[role="dialog"]')).toBe(null)
    expect(document.activeElement).toBe(row)
  })
})
