import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const env = vi.hoisted(() => {
  const area = { x: 0, y: 25, width: 1366, height: 728 }
  const created: ((event: unknown, window: unknown) => void)[] = []
  class Win {
    static all: Win[] = []
    zoom = 1
    url = ''
    maximized = false
    moved: () => void = () => {}
    on = (name: string, listener: () => void) => void (name === 'move' && (this.moved = listener))
    navigated: () => void = () => {}
    webContents = {
      getURL: () => this.url,
      setZoomFactor: (factor: number) => (this.zoom = factor),
      on: (name: string, listener: () => void) => void (name === 'did-navigate' && (this.navigated = listener))
    }
    constructor(public bounds: { x: number; y: number; width: number; height: number }, public min: [number, number] = [0, 0]) {
      Win.all.push(this)
      for (const listener of created) listener({}, this)
    }
    load(url: string) {
      this.url = url
      this.navigated()
      return this
    }
    resizable = true
    isResizable = () => this.resizable
    isDestroyed = () => false
    isMaximized = () => this.maximized
    isMinimized = () => false
    isFullScreen = () => false
    getMinimumSize = () => this.min
    setMinimumSize = (width: number, height: number) => void (this.min = [width, height])
    getBounds = () => this.bounds
    setBounds = (next: typeof this.bounds) => void (this.bounds = next)
    getWindowButtonPosition = () => null
  }
  return { area, created, Win, data: '' }
})
vi.mock('electron', () => ({
  app: { getPath: () => env.data, on: (_name: string, listener: (event: unknown, window: unknown) => void) => env.created.push(listener) },
  nativeTheme: {},
  BrowserWindow: { getAllWindows: () => env.Win.all },
  screen: { getDisplayMatching: () => ({ workArea: env.area }) }
}))

const APP = 'file:///Applications/Conduit.app/Contents/Resources/app.asar/out/renderer/index.html'
const settings = () => join(env.data, 'settings.json')
const start = async () => {
  vi.resetModules()
  const module = await import('../src/main/interfaceSize')
  module.followInterfaceSize()
  return module
}

beforeEach(() => {
  env.data = mkdtempSync(join(tmpdir(), 'conduit-size-'))
  env.created.length = 0
  env.Win.all.length = 0
})

describe('Interface size', () => {
  it('draws every open window at the size picked, keeps it, and opens the next window at it', async () => {
    const first = await start()
    const main = new env.Win({ x: 40, y: 40, width: 1280, height: 700 }, [760, 520]).load(APP)
    const chat = new env.Win({ x: 0, y: 25, width: 640, height: 700 }, [360, 400]).load(`${APP}#chat=1`)
    expect([main.zoom, main.min]).toEqual([1, [760, 520]])
    expect(first.setInterfaceSize(1.25)).toBe(1.25)
    expect([main.zoom, chat.zoom]).toEqual([1.25, 1.25])
    expect([main.min, chat.min]).toEqual([[950, 650], [450, 500]])
    expect(JSON.parse(readFileSync(settings(), 'utf8'))).toEqual({ interfaceSize: 1.25 })
    // The next launch.
    const next = await start()
    expect(next.interfaceSize()).toBe(1.25)
    expect(new env.Win({ x: 0, y: 25, width: 1280, height: 700 }, [760, 520]).load(APP).zoom).toBe(1.25)
  })

  it('grows a window under its new smallest size, never past the screen, and gives the smallest size back at 100%', async () => {
    const { setInterfaceSize } = await start()
    const main = new env.Win({ x: 600, y: 100, width: 760, height: 520 }, [760, 520]).load(APP)
    const maximized = new env.Win({ x: 0, y: 25, width: 700, height: 500 }, [760, 520])
    maximized.maximized = true
    maximized.load(APP)
    setInterfaceSize(1.5)
    expect(main.min).toEqual([1140, 728])
    expect(main.bounds).toEqual({ x: 226, y: 25, width: 1140, height: 728 })
    expect(maximized.bounds.width).toBe(700)
    setInterfaceSize(1)
    expect(main.min).toEqual([760, 520])
    expect(main.zoom).toBe(1)
  })

  it('gives a window taken to another display the smallest size that display allows', async () => {
    const { setInterfaceSize } = await start()
    const main = new env.Win({ x: 0, y: 25, width: 1300, height: 728 }, [760, 520]).load(APP)
    setInterfaceSize(1.5)
    expect(main.min).toEqual([1140, 728])
    const small = env.area
    env.area = { x: 1366, y: 0, width: 2560, height: 1440 }
    main.moved()
    expect(main.min).toEqual([1140, 780])
    env.area = small
    main.moved()
    expect(main.min).toEqual([1140, 728])
  })

  it('leaves windows on other pages alone', async () => {
    const { setInterfaceSize, isAppPage } = await start()
    const signIn = new env.Win({ x: 0, y: 0, width: 400, height: 500 }, [380, 480]).load('https://accounts.example.com/')
    setInterfaceSize(1.5)
    expect([signIn.zoom, signIn.min]).toEqual([1, [380, 480]])
    // Quick Ask sizes its own window; Linux says its size now is its smallest.
    const quick = new env.Win({ x: 0, y: 0, width: 680, height: 128 }, [680, 128])
    quick.resizable = false
    quick.load(`${APP}#quick`)
    setInterfaceSize(1.25)
    expect([quick.zoom, quick.min, quick.bounds.width]).toEqual([1.25, [680, 128], 680])
    expect(isAppPage('file:///C:/Users/a/AppData/Local/Programs/conduit/resources/app.asar/out/renderer/studio.html?p=1')).toBe(true)
    expect(isAppPage('data:text/html;charset=utf-8,/renderer/index.html')).toBe(false)
    expect(isAppPage('http://localhost:5173/#quick', 'http://localhost:5173')).toBe(true)
    expect(isAppPage('http://localhost:5173/studio.html?p=1', 'http://localhost:5173')).toBe(true)
    expect(isAppPage('http://localhost:5173/wake.html#a', 'http://localhost:5173')).toBe(false)
  })

  it('takes only the sizes offered', async () => {
    writeFileSync(settings(), JSON.stringify({ interfaceSize: 9, theme: 'dark' }))
    const { interfaceSize, setInterfaceSize } = await start()
    expect(interfaceSize()).toBe(1)
    expect(setInterfaceSize('1.5')).toBe(1)
    expect(setInterfaceSize(0.9)).toBe(0.9)
    expect(JSON.parse(readFileSync(settings(), 'utf8'))).toEqual({ interfaceSize: 0.9, theme: 'dark' })
  })

  it('keeps the Mac’s window buttons centred on the rail', async () => {
    const { sizedButtons } = await import('../src/shared/interfaceSize')
    expect(sizedButtons({ x: 20, y: 24 }, 1)).toEqual({ x: 20, y: 24 })
    expect(sizedButtons({ x: 20, y: 24 }, 1.5)).toEqual({ x: 43, y: 39 })
    expect(sizedButtons({ x: 20, y: 24 }, 0.8)).toEqual({ x: 11, y: 18 })
  })
})
