// @vitest-environment happy-dom
/**
 * A film chat's shared browser in the Studio window: the chat is Conduit's chat page in a frame of the window, and
 * its Browser panel draws the bot's page only where the window says the frame sits. Before, only the main window
 * said so, and a Studio chat's panel stayed blank while the bot heard the browser wasn't on screen.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/shared/ipc'
import type { BrowserPlace } from '../src/shared/sharedBrowser'
import { useFrameAt } from '../src/renderer/src/state/frameAt'
import { renderHook } from './hookHarness'

const frames = () => new Promise(resolve => setTimeout(resolve, 60))

/** A frame with a page, drawn at 300,40 900x700. */
function frame(id: number) {
  const el = document.createElement('div') as unknown as HTMLElement & { getWebContentsId(): number }
  el.getWebContentsId = () => id
  el.getBoundingClientRect = () => ({ left: 300, top: 40, right: 1200, bottom: 740, width: 900, height: 700, x: 300, y: 40, toJSON: () => ({}) })
  document.body.append(el)
  // nothing of the window drawn over it
  document.elementFromPoint = () => el
  return el
}

afterEach(() => document.body.replaceChildren())

describe("a chat in a frame tells its window's reporter where it sits", () => {
  it('says the place as it shows, and that it is gone when the frame goes', async () => {
    const said: [number, BrowserPlace | null][] = []
    const el = frame(7)
    const hook = renderHook(() => useFrameAt({ current: el }, (id, at) => said.push([id, at])), undefined)
    await frames()
    expect(said).toEqual([[7, { x: 300, y: 40, width: 900, height: 700, covered: false }]])
    hook.unmount()
    expect(said.at(-1)).toEqual([7, null])
  })

  it('says nothing more while the frame stays where it is', async () => {
    const tell = vi.fn()
    const el = frame(8)
    const hook = renderHook(() => useFrameAt({ current: el }, tell), undefined)
    await frames()
    await frames()
    expect(tell).toHaveBeenCalledTimes(1)
    hook.unmount()
  })
})

describe("the Studio window's film chat", () => {
  it("reports its frame on the shared browser's channel, from the Studio preload", () => {
    const preload = readFileSync(join(__dirname, '../src/preload/studio.ts'), 'utf8')
    expect(preload).toContain(`const BROWSER_FRAME_AT = '${IPC.browserFrameAt}'`)
    expect(preload).toMatch(/frameAt: \(frameId: number, at: unknown\) => ipcRenderer\.send\(BROWSER_FRAME_AT, frameId, at\)/)
  })

  it('reports where the chat sits from the film chat itself', () => {
    const side = readFileSync(join(__dirname, '../src/renderer/src/studio/Side.tsx'), 'utf8')
    const film = side.slice(side.indexOf('function FilmChat('))
    expect(film.slice(0, film.indexOf('\n}\n'))).toContain('useFrameAt(view, tellStudio)')
    expect(side).toContain('host().frameAt?.(frameId, at)')
  })
})
