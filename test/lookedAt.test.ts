// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chatPictures } from '../src/renderer/src/state/chatPictures'
import { DEFAULT_DISPLAY } from '../src/renderer/src/state/display'
import { lookFailed, lookedAt } from '../src/renderer/src/state/lookedAt'
import { applyEvent, attachBoards, emptyTranscript, fromHistory, withKeptDetails, type ToolItem, type TranscriptState } from '../src/renderer/src/state/transcript'

const transcript = '../src/renderer/src/components/Transcript.tsx'
const gatewayPath = '../src/renderer/src/gateway.ts'
const native = 'Image loaded into your context — you can see it natively now.'
const args = { image_url: '/tmp/shots/home.png', question: 'Is the spacing right? '.repeat(300) }

beforeEach(() => {
  Object.assign(window, {
    conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  })
  // Everything counts as on screen.
  vi.stubGlobal('IntersectionObserver', undefined)
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const live = (given: unknown, result: unknown = native): TranscriptState => {
  const started = applyEvent(emptyTranscript, { type: 'tool.start', payload: { tool_id: 'look', name: 'vision_analyze', args: given } })
  return applyEvent(started, { type: 'tool.complete', payload: { tool_id: 'look', name: 'vision_analyze', args: given, result } })
}
const step = (state: TranscriptState) => state.items.find((item): item is ToolItem => item.kind === 'tool')!

describe('the picture a step looked at (issue 2425)', () => {
  it('is the host path or web address in the call, and nothing else', () => {
    expect(lookedAt('vision_analyze', { image_url: 'file:///tmp/a.png' })).toBe('/tmp/a.png')
    expect(lookedAt('vision_analyze', '{"image_url":"C:\\\\shots\\\\a.png"}')).toBe('C:\\shots\\a.png')
    expect(lookedAt('vision_analyze', { image_url: 'https://example.com/a.png' })).toBe('https://example.com/a.png')
    for (const image_url of ['a.png', 'data:image/png;base64,AAAA', '', 7, undefined]) expect(lookedAt('vision_analyze', { image_url })).toBeUndefined()
    expect(lookedAt('vision_analyze', '{"image_url":')).toBeUndefined()
    expect(lookedAt('read_file', { image_url: '/tmp/a.png' })).toBeUndefined()
  })

  it('is kept live, from saved history and from the page of calls read after, however long the question', () => {
    expect(step(live(args)).picture).toBe('/tmp/shots/home.png')
    const row = { role: 'tool', name: 'vision_analyze', tool_call_id: 'look', content: native }
    const saved = fromHistory([{ ...row, args }] as never)
    expect((saved[0] as ToolItem).picture).toBe('/tmp/shots/home.png')
    const bare: TranscriptState = { ...emptyTranscript, items: fromHistory([row] as never) }
    expect(step(bare).picture).toBeUndefined()
    const filled = attachBoards(bare, new Map([['look', native]]), new Map([['look', JSON.stringify(args)]]))
    expect(step(filled).picture).toBe('/tmp/shots/home.png')
    expect(step(withKeptDetails(bare, filled)).picture).toBe('/tmp/shots/home.png')
  })

  it("pages in the viewer with the chat's pictures, unless the look failed or it's on the web", () => {
    expect(chatPictures(live(args).items)).toEqual([{ kind: 'host', path: '/tmp/shots/home.png', name: 'home.png' }])
    const failed = live(args, { success: false, error: 'media file not found' })
    expect(lookFailed(step(failed).result)).toBe(true)
    expect(chatPictures(failed.items)).toEqual([])
    // Its error longer than a step shows, so the result kept is cut short.
    const long = live(args, { success: false, error: 'x'.repeat(5000) })
    expect(chatPictures(long.items)).toEqual([])
    const said = live(args, { success: true, analysis: `"error": 1 ${'x'.repeat(5000)}` })
    expect(chatPictures(said.items)).toHaveLength(1)
    expect(chatPictures(live({ image_url: 'https://example.com/a.png' }).items)).toEqual([])
  })

  const draw = async (state: TranscriptState) => {
    const { Transcript } = (await import(/* @vite-ignore */ transcript)) as { Transcript: (p: unknown) => null }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(Transcript, { state, loading: false, error: null, display: { ...DEFAULT_DISPLAY, toolCards: true, expandTools: true } } as never))
      await new Promise(done => setTimeout(done, 20))
    })
    return { host, unmount: () => act(() => root.unmount()) }
  }

  it('draws over the input, and says when the file is gone', async () => {
    const { gateway } = (await import(/* @vite-ignore */ gatewayPath)) as { gateway: { http: (...args: unknown[]) => Promise<unknown> } }
    const http = vi.spyOn(gateway, 'http').mockResolvedValue({ dataUrl: 'data:image/png;base64,AAAA' })
    const shown = await draw(live(args))
    const sections = shown.host.querySelectorAll('.card-section')
    expect(sections[0]?.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
    expect(sections[1]?.textContent).toContain('Is the spacing right?')
    expect(http).toHaveBeenCalledWith('GET', '/api/fs/read-data-url?path=%2Ftmp%2Fshots%2Fhome.png')
    shown.unmount()

    http.mockRejectedValue(Object.assign(new Error('gone'), { code: 404 }))
    const gone = await draw(live({ image_url: '/tmp/shots/old.png' }))
    expect(gone.host.querySelector('.looked-at')?.textContent).toBe('Picture unavailable')
    gone.unmount()
  })

  it('only links to one on the web, and a failed look shows no picture', async () => {
    const web = await draw(live({ image_url: 'https://example.com/a.png' }))
    expect(web.host.querySelector('.card-section a.chip')?.getAttribute('href')).toBe('https://example.com/a.png')
    expect(web.host.querySelector('.card-section img')).toBeNull()
    web.unmount()
    const failed = await draw(live(args, { success: false, error: 'media file not found' }))
    expect(failed.host.querySelector('.looked-at')).toBeNull()
    failed.unmount()
  })
})
