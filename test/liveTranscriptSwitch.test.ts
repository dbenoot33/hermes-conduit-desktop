// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { TranscriptItem } from '../src/renderer/src/state/transcript'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'

// Moving to another bot's chat drew the last chat's rows once more as the new bot's, and read all their pictures again
// from it (Asuka, 2026-12-25: 16 pictures, 18 MB, asked for ahead of the next chat).

let asked: string[] = []
beforeEach(() => {
  asked = []
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const httpOutcome = async (_method: string, path: string) => {
    asked.push(path)
    return { ok: true, result: { dataUrl: 'data:image/png;base64,AAAA' } }
  }
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux', httpOutcome } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
})

// A .tsx module, read as the other component tests read theirs (the tests' tsconfig has no JSX).
const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
let root: Root | null = null
afterEach(() => {
  act(() => root?.unmount())
  root = null
})

describe('the render that moves to another chat', () => {
  it('draws none of the last chat’s rows, and reads none of their pictures from the next bot', async () => {
    const { LiveTranscript } = (await import(/* @vite-ignore */ transcriptPath)) as { LiveTranscript: Parameters<typeof createElement>[0] }
    const store = new TranscriptStore({
      running: false,
      items: [{ kind: 'user', key: 'row-1', text: 'the last chat', attachments: [{ kind: 'image', value: '/home/eric/cat.png' }] } as TranscriptItem]
    })
    const host = document.createElement('div')
    root = createRoot(host)
    const show = async (props: object) => {
      await act(async () => root!.render(createElement(LiveTranscript as never, { store, loading: false, error: null, ...props })))
    }
    const reads = () => asked.filter(path => path.includes('/api/fs/read-data-url'))
    await show({ chatId: 'a', profile: 'raiden' })
    expect(host.textContent).toContain('the last chat')
    expect(reads()).toHaveLength(1)

    await show({ chatId: 'b', profile: 'nahida', switching: true })
    expect(host.textContent).not.toContain('the last chat')
    // Not the empty chat's welcome either.
    expect(host.textContent).toContain('Loading…')
    expect(reads()).toHaveLength(1)
  })
})
