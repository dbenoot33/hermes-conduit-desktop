import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: class {}, desktopCapturer: {}, screen: {}, systemPreferences: {} }))
const { cropOf, pixelsOf, readAnswer, withWindowAside } = await import('../src/main/screenshotPick')

// The composer's Screenshot (desktop#2635): what the covering page asks for, and the window coming back.
describe('what the covering page asks for', () => {
  it('reads an area, a window and the buttons', () => {
    expect(readAnswer('conduit-shot://area?x=0.25&y=0&w=0.5&h=1')).toEqual({ kind: 'area', x: 0.25, y: 0, width: 0.5, height: 1 })
    // Chromium may put a slash after the host.
    expect(readAnswer('conduit-shot://window/?n=2')).toEqual({ kind: 'window', index: 2 })
    for (const kind of ['whole', 'windows', 'cancel']) expect(readAnswer(`conduit-shot://${kind}`)).toEqual({ kind })
  })

  it('takes nothing else', () => {
    for (const address of ['https://example.com', 'conduit-shot://area?x=0&y=0&w=0&h=1', 'conduit-shot://area?x=0&y=0&w=1', 'conduit-shot://window?n=a', 'conduit-shot://window', 'conduit-shot://other'])
      expect(readAnswer(address)).toBeNull()
  })

  it('crops in the picture’s own pixels, never past its edge', () => {
    const size = pixelsOf({ size: { width: 1280, height: 800 }, scaleFactor: 1.5 })
    expect(size).toEqual({ width: 1920, height: 1200 })
    expect(cropOf({ x: 0.25, y: 0.5, width: 0.5, height: 0.25 }, size)).toEqual({ x: 480, y: 600, width: 960, height: 300 })
    expect(cropOf({ x: 0.9, y: -0.1, width: 0.5, height: 2 }, size)).toEqual({ x: 1728, y: 0, width: 192, height: 1200 })
  })
})

describe('the window steps aside', () => {
  const windowOf = (shown = true) => {
    const calls: string[] = []
    const note = (name: string) => () => void calls.push(name)
    return { calls, win: { isDestroyed: () => false, isVisible: () => shown, isMinimized: () => false, isFullScreen: () => false, hide: note('hide'), show: note('show'), focus: note('focus') } as never, dock: { hold: note('hold'), release: note('release') } }
  }

  it('comes back when the capture fails', async () => {
    const { calls, win, dock } = windowOf()
    await expect(withWindowAside(win, dock, async () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(calls).toEqual(['hold', 'hide', 'show', 'focus', 'release'])
  })

  it('leaves a window that was hidden alone', async () => {
    const { calls, win, dock } = windowOf(false)
    expect(await withWindowAside(win, dock, async () => 1)).toBe(1)
    expect(calls).toEqual([])
  })
})
