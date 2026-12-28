import { beforeEach, describe, expect, it, vi } from 'vitest'

const env = vi.hoisted(() => {
  const held = new Map<string, () => void>()
  const power = new Map<string, () => void>()
  class FakeWindow {
    static made: FakeWindow[] = []
    sent: [string, unknown][] = []
    shown = 0
    focused = 0
    visible = false
    destroyed = false
    bounds = { x: 0, y: 0, width: 460, height: 64 }
    on1 = new Map<string, (...args: unknown[]) => void>()
    webContents = { id: 1, send: (channel: string, value: unknown) => this.sent.push([channel, value]), on: (event: string, cb: () => void) => this.on1.set(event, cb) }
    constructor(readonly options: Record<string, unknown>) {
      FakeWindow.made.push(this)
    }
    on(event: string, cb: (...args: unknown[]) => void) { this.on1.set(event, cb) }
    isDestroyed() { return this.destroyed }
    destroy() { this.destroyed = true }
    show() { this.focused++ }
    focus() { this.focused++ }
    showInactive() { this.shown++; this.visible = true }
    hide() { this.visible = false }
    getBounds() { return this.bounds }
    setBounds(b: typeof this.bounds) { this.bounds = b }
    setAlwaysOnTop() {}
    setContentProtection() {}
    setVisibleOnAllWorkspaces() {}
  }
  return { held, power, FakeWindow }
})
vi.mock('electron', () => ({
  app: { accessibilitySupportEnabled: true },
  nativeTheme: { shouldUseDarkColors: true },
  BrowserWindow: env.FakeWindow,
  globalShortcut: {
    isRegistered: (keys: string) => env.held.has(keys),
    register: (keys: string, action: () => void) => (env.held.set(keys, action), true),
    unregister: (keys: string) => void env.held.delete(keys)
  },
  powerMonitor: { on: (event: string, cb: () => void) => env.power.set(event, cb) },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 800 } }) }
}))
vi.mock('../src/main/pcExecutor', () => ({ OWN_TITLES: ['Conduit: Control from Hermes'] }))
const { VoiceControl, voicePlace, quickAskWords } = await import('../src/main/voiceControl')

const deps = () => ({ preload: '', load: vi.fn(), calling: () => false, key: () => 'Ctrl+Shift+Space' as string | null, scroll: vi.fn(async () => ({ ok: true, message: '' })), stopScroll: vi.fn(), ask: vi.fn() })
const other = { id: 2 } as never
beforeEach(() => {
  env.held.clear()
  env.FakeWindow.made.length = 0
})
function open(d = deps()) {
  const voice = new VoiceControl(d)
  voice.press()
  const window = env.FakeWindow.made[0]!
  const page = window.webContents as never
  return { voice, window, page, d }
}

describe('Voice Control’s window', () => {
  it('hands over the press that opened it once its page listens, and never takes the keyboard', () => {
    const { voice, window, page } = open()
    expect(window.options.focusable).toBe(false)
    expect(window.sent).toEqual([])
    voice.pageReady(page)
    expect(window.sent.map(s => s[0])).toEqual(['conduit:voice-control-press'])
    voice.needs(page, { height: 90, busy: true, asking: false })
    expect([window.shown, window.focused]).toEqual([1, 0])
    voice.needs(page, { height: 120, busy: true, asking: false })
    expect(window.shown).toBe(1)
    expect(window.bounds).toEqual(voicePlace({ x: 0, y: 0, width: 1000, height: 800 }, 120))
  })

  it('takes its page’s height at the Interface size, and again when that changes', () => {
    let size = 1.5
    const { voice, window, page } = open({ ...deps(), interfaceSize: () => size } as ReturnType<typeof deps>)
    voice.pageReady(page)
    voice.needs(page, { height: 100, busy: true, asking: false })
    expect(window.bounds).toEqual({ x: 155, y: 622, width: 690, height: 150 })
    size = 1
    voice.resized()
    expect(window.bounds).toEqual({ x: 270, y: 672, width: 460, height: 100 })
  })

  it('holds Escape only while busy and the yes key only while it asks', () => {
    const { voice, window, page } = open()
    voice.pageReady(page)
    expect([...env.held.keys()]).toEqual([])
    voice.needs(page, { height: 90, busy: true, asking: false })
    expect([...env.held.keys()]).toEqual(['Escape'])
    expect(voice.needs(page, { height: 90, busy: true, asking: true })).toEqual({ yes: 'Ctrl+Shift+Return', escape: true })
    env.held.get('Ctrl+Shift+Return')!()
    expect(window.sent.at(-1)![0]).toBe('conduit:voice-control-yes')
    voice.needs(page, { height: 90, busy: false, asking: false })
    expect([...env.held.keys()]).toEqual([])
    expect(window.visible).toBe(true)
    voice.needs(page, { height: 0, busy: false, asking: false })
    expect(window.visible).toBe(false)
  })

  it('leaves another holder of Escape its key', () => {
    const mine = () => undefined
    env.held.set('Escape', mine)
    const { voice, page } = open()
    expect(voice.needs(page, { height: 90, busy: true, asking: false }).escape).toBe(false)
    voice.needs(page, { height: 0, busy: false, asking: false })
    expect(env.held.get('Escape')).toBe(mine)
  })

  it('gives its keys back when it reloads, closes, or the computer locks', () => {
    for (const end of ['did-start-loading', 'closed', 'render-process-gone']) {
      env.held.clear()
      env.FakeWindow.made.length = 0
      const { voice, window, page } = open()
      voice.pageReady(page)
      voice.needs(page, { height: 90, busy: true, asking: true })
      expect(env.held.size).toBe(2)
      window.on1.get(end)!()
      expect(env.held.size, end).toBe(0)
    }
    const { voice, window, page, d } = open()
    void window
    voice.pageReady(page)
    env.power.get('lock-screen')
    voice.cancel()
    expect(d.stopScroll).toHaveBeenCalled()
  })

  const input = (key: string, more = {}) => ({ type: 'keyDown', key, code: key, control: false, alt: false, shift: false, meta: false, isAutoRepeat: false, ...more })

  it('answers Escape and the yes key from Conduit’s own windows, where the system passes on no global key', () => {
    const { voice, window, page, d } = open()
    voice.pageReady(page)
    const enter = input('Enter', { control: true, shift: true })
    expect(voice.handleLocal(input('Escape'))).toBe(false)
    voice.needs(page, { height: 90, busy: true, asking: false })
    expect(voice.handleLocal(enter)).toBe(false)
    voice.needs(page, { height: 90, busy: true, asking: true })
    expect(voice.handleLocal(input('Enter'))).toBe(false)
    expect(voice.handleLocal(enter)).toBe(true)
    expect(window.sent.at(-1)![0]).toBe('conduit:voice-control-yes')
    expect(voice.handleLocal(input('Escape'))).toBe(true)
    expect(window.sent.at(-1)![0]).toBe('conduit:voice-control-cancel')
    expect(d.stopScroll).toHaveBeenCalled()
  })

  it('stays out of a bot’s screenshot, even when it would come up during one', () => {
    const { voice, window, page } = open()
    expect(voice.stepAside(true)).toBe(false)
    voice.needs(page, { height: 90, busy: true, asking: true })
    expect(window.visible).toBe(false)
    voice.stepAside(false)
    expect(window.visible).toBe(true)
    expect(voice.stepAside(true)).toBe(true)
    expect(window.visible).toBe(false)
    voice.needs(page, { height: 0, busy: false, asking: false })
    voice.stepAside(false)
    expect(window.visible).toBe(false)
  })

  it('answers no other page', async () => {
    const { voice, d } = open()
    expect(await voice.scroll(other, 'scroll down')).toEqual({ ok: false, message: '' })
    expect(voice.send(other, { text: 'hello' })).toBe(false)
    expect(voice.needs(other, { height: 90, busy: true, asking: true })).toEqual({ yes: null, escape: false })
    expect(env.held.size).toBe(0)
    expect(d.scroll).not.toHaveBeenCalled()
    expect(d.ask).not.toHaveBeenCalled()
  })

  it('keeps only a question’s words, bot and project', () => {
    expect(quickAskWords({ text: ' hi ', profile: 'furina', other: 1 })).toEqual({ text: 'hi', profile: 'furina' })
    for (const bad of [null, {}, { text: '  ' }, { text: 'x'.repeat(8001) }]) expect(quickAskWords(bad)).toBeNull()
  })
})
