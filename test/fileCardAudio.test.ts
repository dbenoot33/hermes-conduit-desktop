// @vitest-environment happy-dom
/**
 * A chat file card's inline Play (issue 1975): a sound plays from the same host copy Open gets — served from the
 * host's download stream, which can seek and isn't capped at the data URL's 16 MB — and a sound that can't be
 * played says so and offers Play again instead of a dead control.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setLanguage } from '../src/shared/i18n'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// Keep the component imports out of the Node typecheck, as other renderer tests do.
const components = '../src/renderer/src/components/'
const load = async (name: string) => (await import(/* @vite-ignore */ `${components}${name}.tsx`)) as Record<string, unknown>

let host: HTMLElement
let root: Root
let copies: { path: string; profile?: string; ticket?: string }[]
let answer: { url: string } | { error: string }

beforeEach(() => {
  setLanguage('en')
  copies = []
  answer = { url: 'conduit-file://view/sound' }
  ;(window as unknown as { conduit: unknown }).conduit = {
    viewHostFile: async (path: string, profile?: string, ticket?: string) => {
      copies.push({ path, profile, ticket })
      return answer
    },
    cancelViewHostFile: () => {}
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = async (path: string, profile?: string) => {
  const FileCard = (await load('Transcript')).FileCard as (props: { path: string; label?: string }) => unknown
  const { Provider } = (await load('Picture')).PictureProfile as { Provider: never }
  await act(async () => {
    root.render(createElement(Provider as never, { value: profile }, createElement(FileCard as never, { path })))
    await Promise.resolve()
  })
}

const buttonNamed = (name: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === name)

const clickPlay = async () => {
  await act(async () => {
    buttonNamed('Play')?.click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe("a chat file card's inline Play", () => {
  it('plays an .m4a from the host copy Open gets, not a data URL read', async () => {
    await draw('/Users/ruan/Documents/A_antes.m4a', 'coder')
    expect(host.querySelector('.file-card')).toBeTruthy()
    expect(buttonNamed('Play')).toBeTruthy()

    await clickPlay()

    expect(copies).toMatchObject([{ path: '/Users/ruan/Documents/A_antes.m4a', profile: 'coder' }])
    expect(typeof copies[0]!.ticket).toBe('string')
    expect(host.querySelector('audio.file-audio')?.getAttribute('src')).toBe('conduit-file://view/sound')
    expect(host.textContent).not.toContain('Loading…')
    expect(buttonNamed('Play')).toBeUndefined()
  })

  it('says so and offers Play again when the host copy cannot be made', async () => {
    answer = { error: "Couldn't open this file" }
    await draw('/tmp/A_antes.m4a')

    await clickPlay()

    expect(copies.length).toBe(1)
    expect(host.textContent).toContain("Couldn't open this file")
    expect(host.querySelector('audio.file-audio')).toBeNull()
    expect(buttonNamed('Play')).toBeTruthy()
  })

  it('says so and offers Play again when the browser cannot play the copied sound', async () => {
    await draw('/tmp/A_antes.m4a')
    await clickPlay()
    const audio = host.querySelector('audio.file-audio')!
    expect(audio).toBeTruthy()

    await act(async () => {
      audio.dispatchEvent(new Event('error'))
      await Promise.resolve()
    })

    expect(host.textContent).toContain("Couldn't open this file")
    expect(host.querySelector('audio.file-audio')).toBeNull()
    expect(buttonNamed('Play')).toBeTruthy()
  })

  it('stops a copy still on its way when the card goes', async () => {
    const cancelled: string[] = []
    ;(window as unknown as { conduit: { cancelViewHostFile: (ticket: string) => void } }).conduit.cancelViewHostFile = ticket =>
      cancelled.push(ticket)
    ;(window as unknown as { conduit: { viewHostFile: unknown } }).conduit.viewHostFile = () => new Promise(() => {})
    await draw('/tmp/A_antes.m4a')
    await clickPlay()
    expect(host.textContent).toContain('Loading…')

    act(() => root.unmount())

    expect(cancelled.length).toBe(1)
    root = createRoot(host)
  })

  it('drops the sound and stops its copy when another file takes the card place', async () => {
    const cancelled: string[] = []
    let ticket: string | undefined
    ;(window as unknown as { conduit: { cancelViewHostFile: (ticket: string) => void } }).conduit.cancelViewHostFile = t =>
      cancelled.push(t)
    ;(window as unknown as { conduit: { viewHostFile: unknown } }).conduit.viewHostFile = (_p: string, _pr?: string, tk?: string) => {
      ticket = tk
      return new Promise(() => {})
    }
    await draw('/tmp/A_antes.m4a')
    await clickPlay()
    expect(host.textContent).toContain('Loading…')

    await draw('/tmp/B_depois.m4a')

    expect(typeof ticket).toBe('string')
    expect(cancelled).toEqual([ticket])
    expect(host.textContent).not.toContain('Loading…')
    expect(host.querySelector('audio.file-audio')).toBeNull()
  })

  it('keeps the copy its sound plays from while it plays, and lets it go when another file takes its place', async () => {
    const cancelled: string[] = []
    ;(window as unknown as { conduit: { cancelViewHostFile: (ticket: string) => void } }).conduit.cancelViewHostFile = ticket =>
      cancelled.push(ticket)
    await draw('/tmp/A_antes.m4a')

    await clickPlay()

    expect(host.querySelector('audio.file-audio')).toBeTruthy()
    // the viewer is still showing the sound, so the copy is still held (desktop#2546)
    expect(cancelled).toEqual([])

    await draw('/tmp/B_depois.m4a')

    expect(cancelled).toEqual([copies[0]!.ticket])
    expect(host.querySelector('audio.file-audio')).toBeNull()
  })

  it('lets go of the copy when the browser cannot play the copied sound', async () => {
    const cancelled: string[] = []
    ;(window as unknown as { conduit: { cancelViewHostFile: (ticket: string) => void } }).conduit.cancelViewHostFile = ticket =>
      cancelled.push(ticket)
    await draw('/tmp/A_antes.m4a')
    await clickPlay()

    await act(async () => {
      host.querySelector('audio.file-audio')!.dispatchEvent(new Event('error'))
      await Promise.resolve()
    })

    expect(cancelled).toEqual([copies[0]!.ticket])
    expect(buttonNamed('Play')).toBeTruthy()
  })

  it('offers no Play for an audio kind the host copy cannot serve', async () => {
    await draw('/tmp/notas.caf')
    expect(host.querySelector('.file-card')).toBeTruthy()
    expect(buttonNamed('Play')).toBeUndefined()
  })
})
