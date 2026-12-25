import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Mac's Dock and the bundle's icon (issue 855): Light and Dark each set a picture of their
// own, and choosing Mark again hands the Dock back with setIcon(null).
const setIcon = vi.fn()
vi.mock('electron', () => ({
  app: { dock: { setIcon: (image: unknown) => setIcon(image) }, on: () => {}, isPackaged: false },
  nativeImage: { createFromPath: (path: string) => ({ path }) },
  BrowserWindow: { getAllWindows: () => [] }
}))

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!

async function macModule() {
  vi.resetModules()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  return import('../src/main/appIcon')
}

describe('the Mac Dock icon', () => {
  beforeEach(() => setIcon.mockReset())
  afterEach(() => Object.defineProperty(process, 'platform', platform))

  it('leaves the bundle’s icon at a mark launch', async () => {
    const { applyAppIcon } = await macModule()
    applyAppIcon('mark')
    expect(setIcon).not.toHaveBeenCalled()
  })

  it('sets the light picture, then hands the Dock back for mark', async () => {
    const { applyAppIcon } = await macModule()
    applyAppIcon('light')
    expect(setIcon).toHaveBeenLastCalledWith({ path: expect.stringContaining('app-icon-light-mac.png') })
    applyAppIcon('dark')
    expect(setIcon).toHaveBeenLastCalledWith({ path: expect.stringContaining('app-icon-dark-mac.png') })
    applyAppIcon('mark')
    expect(setIcon).toHaveBeenLastCalledWith(null)
    setIcon.mockClear()
    applyAppIcon('mark')
    expect(setIcon).not.toHaveBeenCalled()
  })

  it('tries again on the next mark pick when Electron refuses null', async () => {
    const { applyAppIcon } = await macModule()
    applyAppIcon('light')
    setIcon.mockImplementationOnce(() => {
      throw new TypeError('refused')
    })
    expect(() => applyAppIcon('mark')).not.toThrow()
    applyAppIcon('mark')
    expect(setIcon).toHaveBeenLastCalledWith(null)
    expect(setIcon).toHaveBeenCalledTimes(3)
  })
})
