// @vitest-environment happy-dom
/**
 * A file staged in the composer, opened from its chip in the viewer (desktop#611): the copy the viewer is shown from
 * is held while the viewer is open, and let go when the viewer closes (desktop#2546).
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
let staged: { name: string; mime: string; base64: string; ticket?: string }[]
let cancelled: string[]
let copied: { path: string; profile?: string; ticket?: string }[]

beforeEach(() => {
  setLanguage('en')
  staged = []
  cancelled = []
  copied = []
  ;(window as unknown as { conduit: unknown }).conduit = {
    viewStagedFile: async (name: string, mime: string, base64: string, ticket?: string) => {
      staged.push({ name, mime, base64, ticket })
      return { url: 'conduit-file://shot/file.png' }
    },
    viewHostFile: async (path: string, profile?: string, ticket?: string) => {
      copied.push({ path, profile, ticket })
      return { url: 'conduit-file://host/file.png' }
    },
    cancelViewHostFile: (ticket: string) => cancelled.push(ticket)
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = async (file: { name: string; mime: string; base64: string }) => {
  const { FileViewer } = await load('FileViewer')
  await act(async () => {
    root.render(createElement(FileViewer as never, { file: { staged: file }, name: file.name, onClose: () => {} }))
    for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0))
  })
}

describe('a staged file in the viewer', () => {
  it('holds the copy it is shown from while the viewer is open, and lets it go when the viewer closes', async () => {
    await draw({ name: 'shot.png', mime: 'image/png', base64: 'AAAA' })

    expect(staged.length).toBe(1)
    expect(typeof staged[0]!.ticket).toBe('string')
    expect(document.querySelector('.file-viewer img')?.getAttribute('src')).toBe('conduit-file://shot/file.png')
    expect(cancelled).toEqual([])

    act(() => root.unmount())

    expect(cancelled).toEqual([staged[0]!.ticket])
    root = createRoot(host)
  })

  it('lets the copy go when the picture cannot be shown, though the viewer stays open', async () => {
    await draw({ name: 'shot.png', mime: 'image/png', base64: 'AAAA' })
    expect(cancelled).toEqual([])

    await act(async () => {
      document.querySelector('.file-viewer img')!.dispatchEvent(new Event('error'))
      await Promise.resolve()
    })

    // The error screen stays up, so the effect's cleanup never runs: the ticket is let go as the media element fails.
    expect(cancelled).toEqual([staged[0]!.ticket])
    expect(document.body.textContent).toContain("Couldn't open this file.")
    expect(document.querySelector('.file-viewer img')).toBeNull()
  })
})

describe('a host file in the viewer', () => {
  const drawHost = async (path: string) => {
    const { FileViewer } = await load('FileViewer')
    await act(async () => {
      root.render(createElement(FileViewer as never, { file: { path, saving: false, onDownload: () => {} }, name: path, onClose: () => {} }))
      for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0))
    })
  }

  it('holds the copy it is shown from while the viewer is open, and lets it go when the viewer closes', async () => {
    await drawHost('/tmp/shot.png')

    expect(copied.length).toBe(1)
    expect(typeof copied[0]!.ticket).toBe('string')
    expect(document.querySelector('.file-viewer img')?.getAttribute('src')).toBe('conduit-file://host/file.png')
    expect(cancelled).toEqual([])

    act(() => root.unmount())

    expect(cancelled).toEqual([copied[0]!.ticket])
    root = createRoot(host)
  })

  it('lets the copy go when the sound cannot be shown, though the viewer stays open', async () => {
    await drawHost('/tmp/voice.m4a')
    expect(cancelled).toEqual([])

    await act(async () => {
      document.querySelector('.file-viewer audio')!.dispatchEvent(new Event('error'))
      await Promise.resolve()
    })

    expect(cancelled).toEqual([copied[0]!.ticket])
    expect(document.body.textContent).toContain("Couldn't open this file.")
  })
})
