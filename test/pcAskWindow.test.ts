import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

type Handler = (...args: unknown[]) => void

const windows = vi.hoisted(() => [] as FakeWindow[])
interface FakeWindow {
  options: Record<string, unknown>
  url: string
  destroyed: boolean
  visible: boolean
  handlers: Record<string, Handler[]>
  navigate: (url: string) => boolean
  key: (key: string) => boolean
  emit: (name: string) => void
  hide: Mock
  showInactive: Mock
  isVisible: () => boolean
  bounds: { x: number; y: number; width: number; height: number }
  setBounds: Mock
}

const electron = vi.hoisted(() => {
  const faults = { bar: false }
  class BrowserWindow {
    options: Record<string, unknown>
    url = ''
    destroyed = false
    handlers: Record<string, Handler[]> = {}
    navHandlers: Handler[] = []
    inputHandlers: Handler[] = []
    webContents = {
      on: (name: string, handler: Handler) => (name === 'before-input-event' ? this.inputHandlers : this.navHandlers).push(handler)
    }
    constructor(options: Record<string, unknown>) {
      if (faults.bar && options.title === 'CollaborativeIA control') throw new Error('bar failed')
      this.options = options
      const { x = 0, y = 0, width = 0, height = 0 } = options as Record<string, number>
      this.bounds = { x, y, width, height }
      windows.push(this as never)
    }
    on(name: string, handler: Handler) {
      ;(this.handlers[name] ??= []).push(handler)
    }
    once(name: string, handler: Handler) {
      this.on(name, handler)
    }
    removeListener(name: string, handler: Handler) {
      this.handlers[name] = (this.handlers[name] ?? []).filter(candidate => candidate !== handler)
    }
    emit(name: string) {
      for (const handler of this.handlers[name] ?? []) handler()
    }
    key(key: string) {
      let prevented = false
      for (const handler of this.inputHandlers) handler({ preventDefault: () => (prevented = true) }, { type: 'keyDown', key })
      return prevented
    }
    navigate(url: string) {
      let prevented = false
      for (const handler of this.navHandlers) handler({ preventDefault: () => (prevented = true) }, url)
      return prevented
    }
    setAlwaysOnTop = vi.fn()
    setContentProtection = vi.fn()
    bounds = { x: 0, y: 0, width: 0, height: 0 }
    getBounds() {
      return { ...this.bounds }
    }
    setBounds = vi.fn((place: { x: number; y: number; width: number; height: number }) => {
      this.bounds = { ...place }
    })
    setMinimumSize = vi.fn()
    setMaximumSize = vi.fn()
    show = vi.fn()
    visible = true
    showInactive = vi.fn(() => {
      this.visible = true
    })
    hide = vi.fn(() => {
      this.visible = false
    })
    isVisible() {
      return this.visible && !this.destroyed
    }
    close = vi.fn()
    focus = vi.fn()
    flashFrame = vi.fn()
    isDestroyed() {
      return this.destroyed
    }
    destroy() {
      this.destroyed = true
      this.emit('closed')
    }
    loadURL(url: string) {
      this.url = url
      return Promise.resolve()
    }
  }
  return {
    BrowserWindow, faults, dialog: { showMessageBox: vi.fn() },
    globalShortcut: { register: vi.fn(), isRegistered: vi.fn(() => false), unregister: vi.fn() },
    // The ask's window takes the card's colour on Linux; the test's platform is not Linux,
    // but the option is read either way.
    nativeTheme: { shouldUseDarkColors: true },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
      getCursorScreenPoint: () => ({ x: 2500, y: 300 }),
      getDisplayNearestPoint: (point: { x: number }) => ({ workArea: point.x > 1920 ? { x: 1920, y: 0, width: 2560, height: 1440 } : { x: 0, y: 0, width: 1920, height: 1080 } })
    }
  }
})
vi.mock('electron', () => electron)
const drive = vi.hoisted(() => ({ path: null as string | null, forget: vi.fn(), runs: [] as { action: string; done: (result?: Record<string, unknown> | Error) => void; confirm?: (box: null, what: string, app: string) => Promise<string> }[] }))
vi.mock('../src/main/pcDriver', () => ({
  artifactFor: () => null,
  deleteDriver: vi.fn(),
  driver: vi.fn(async () => ({})),
  driverPath: () => drive.path,
  installDriver: vi.fn(),
  stopDriver: vi.fn()
}))
vi.mock('../src/main/pcExecutor', () => ({
  OWN_TITLES: ['CollaborativeIA control'],
  NEEDS_PERMISSION: 'needs_permission',
  Executor: class {
    run(_session: string, step: { action: string }, confirm?: (box: null, what: string, app: string) => Promise<string>) {
      return new Promise((resolve, reject) =>
        drive.runs.push({ action: step.action, confirm, done: result => (result instanceof Error ? reject(result) : resolve(result ?? { ok: true })) })
      )
    }
    forget(session?: string) { drive.forget(session) }
  }
}))
const pcBots = vi.hoisted(() => ({ list: ['https://a.example\ndefault'] }))
vi.mock('../src/main/settings', () => ({
  choosePcControl: vi.fn(() => true),
  pcControlSettings: () => ({ on: true, name: '', bots: pcBots.list, id: 'computer-1' })
}))

import { driver, stopDriver } from '../src/main/pcDriver'
import { askPage, askPc, barOutOfCapture, barPage, closePcAsk, endScreenBar, initPcControl, onScreenCapture, pcControlState, runPcRequest, runTalkClick, setPcControl, showScreenBar, stopControl } from '../src/main/pcControl'
import type { PcRequest } from '../src/shared/ipc'

const request = (session: string, extra: Partial<PcRequest> = {}): PcRequest => ({
  id: 'r1',
  session,
  chat: 'Tidy <my> downloads',
  action: 'capture',
  args: {},
  needs_ok: true,
  bot: 'Furina',
  profile: 'default',
  host: 'https://a.example',
  hostName: 'Home',
  ...extra
})

const tick = () => new Promise(resolve => setTimeout(resolve, 0))

beforeEach(() => {
  windows.length = 0
  drive.path = null
  drive.runs.length = 0
})

describe('askPc', () => {
  it('shows Conduit’s own window on top, out of screenshots and out of the bot’s reach', async () => {
    const shown = askPc(request('s1'))
    await tick()
    const win = windows[0] as unknown as InstanceType<typeof electron.BrowserWindow>
    expect(win.options).toMatchObject({ frame: false, alwaysOnTop: true, show: false, title: 'CollaborativeIA control' })
    // Centered on the screen under the cursor.
    expect(win.options.x).toBe(1920 + (2560 - 440) / 2)
    expect(win.setAlwaysOnTop).toHaveBeenCalledWith(true, 'screen-saver')
    expect(win.setContentProtection).toHaveBeenCalledWith(true)
    win.emit('ready-to-show')
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
    expect(win.navigate('conduit-ask://allow')).toBe(true)
    await expect(shown).resolves.toBe('allowed')
    expect(win.isDestroyed()).toBe(true)
  })

  it('Don’t Allow and closing the window are a no; the phone’s answer is closed', async () => {
    const deny = askPc(request('s2'))
    await tick()
    windows[0].navigate('conduit-ask://deny')
    await expect(deny).resolves.toBe('denied')

    const closed = askPc(request('s3'))

    await tick()
    ;(windows[1] as unknown as { destroy: () => void }).destroy()
    await expect(closed).resolves.toBe('denied')

    const esc = askPc(request('s8'))

    await tick()
    expect(windows[2].key('a')).toBe(false)
    expect(windows[2].key('Escape')).toBe(true)
    await expect(esc).resolves.toBe('denied')

    const phone = askPc(request('s4'))

    await tick()
    closePcAsk('s4')
    await expect(phone).resolves.toBe('closed')
    expect(windows[3].destroyed).toBe(true)
  })

  it('asks once per chat while its window is up', async () => {
    const first = askPc(request('s5'))
    await tick()
    const again = askPc(request('s5'))
    expect(windows).toHaveLength(1)
    windows[0].navigate('conduit-ask://allow')
    await expect(Promise.all([first, again])).resolves.toEqual(['allowed', 'allowed'])
  })

  it('a link that isn’t the ask’s goes nowhere and answers nothing', async () => {
    const shown = askPc(request('s6'))
    await tick()
    expect(windows[0].navigate('https://example.com')).toBe(true)
    expect(windows[0].destroyed).toBe(false)
    windows[0].navigate('conduit-ask://deny')
    await expect(shown).resolves.toBe('denied')
  })
})

describe('more than one ask', () => {
  it('asks again once a chat’s ask was answered', async () => {
    const first = askPc(request('s9'))
    await tick()
    windows[0].navigate('conduit-ask://deny')
    await expect(first).resolves.toBe('denied')
    const again = askPc(request('s9'))
    await tick()
    expect(windows).toHaveLength(2)
    windows[1].navigate('conduit-ask://allow')
    await expect(again).resolves.toBe('allowed')
  })

  it('cascades asks open at once, so none hides another', async () => {
    const a = askPc(request('s10'))
    await tick()
    const b = askPc(request('s11'))
    await tick()
    expect((windows[1].options.x as number) - (windows[0].options.x as number)).toBe(24)
    expect((windows[1].options.y as number) - (windows[0].options.y as number)).toBe(24)
    windows[0].navigate('conduit-ask://deny')
    windows[1].navigate('conduit-ask://deny')
    await Promise.all([a, b])
  })

  it('a new ask takes the lowest free step, not one an open ask holds', async () => {
    const a = askPc(request('s14'))
    await tick()
    const b = askPc(request('s15'))
    await tick()
    windows[0].navigate('conduit-ask://deny')
    await a
    const c = askPc(request('s16'))
    await tick()
    expect(windows[2].options.x).toBe(windows[0].options.x)
    windows[1].navigate('conduit-ask://deny')
    windows[2].navigate('conduit-ask://deny')
    await Promise.all([b, c])
  })

  it('Stop and turning it off take open asks away, and so does taking the bot off the list', async () => {
    const a = askPc(request('s17'))
    await tick()
    stopControl(false)
    await expect(a).resolves.toBe('closed')
    const b = askPc(request('s18', { profile: 'zhongli' }))
    const c = askPc(request('s19'))
    await tick()
    setPcControl({ bots: ['https://a.example\ndefault'] })
    await expect(b).resolves.toBe('closed')
    expect(windows[2].destroyed).toBe(false)
    windows[2].navigate('conduit-ask://deny')
    await c
  })

  it('an action that waited through Stop doesn’t run after it', async () => {
    drive.path = '/driver'
    const ask = askPc(request('s20'))
    await tick()
    const run = runPcRequest(request('s21', { needs_ok: false }))
    await tick()
    stopControl(false)
    await expect(ask).resolves.toBe('closed')
    await expect(run).resolves.toEqual({ ok: false, code: 'stopped' })
    expect(drive.runs).toHaveLength(0)
  })

  it('the rest of a batch fetched before Stop doesn’t run after it', async () => {
    drive.path = '/driver'
    const { pcControlState } = await import('../src/main/pcControl')
    const gen = pcControlState().stops
    stopControl(false)
    await expect(runPcRequest(request('s24', { needs_ok: false, gen }))).resolves.toEqual({ ok: false, code: 'stopped' })
    // Fetched after it: runs.
    const run = runPcRequest(request('s25', { needs_ok: false, gen: pcControlState().stops }))
    await tick()
    expect(drive.runs).toHaveLength(1)
    drive.runs[0].done()
    await expect(run).resolves.toMatchObject({ ok: true })
  })

  it('an ask waits for a running action before it shows', async () => {
    drive.path = '/driver'
    const run = runPcRequest(request('s22', { needs_ok: false }))
    await tick()
    expect(drive.runs).toHaveLength(1)
    // The control bar is a window too; the ask is the one the ask's size.
    const asks = () => windows.filter(w => w.options.width === 440)
    const ask = askPc(request('s23'))
    await tick()
    expect(asks()).toHaveLength(0)
    drive.runs[0].done()
    await expect(run).resolves.toMatchObject({ ok: true })
    await tick()
    expect(asks()).toHaveLength(1)
    asks()[0].navigate('conduit-ask://deny')
    await ask
  })

  it('runs no action while an ask is up, since a click could land on Allow', async () => {
    const ask = askPc(request('s12'))
    await tick()
    let ran = false
    const run = runPcRequest(request('s13', { needs_ok: false })).then(result => {
      ran = true
      return result
    })
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(ran).toBe(false)
    windows[0].navigate('conduit-ask://deny')
    await ask
    await expect(run).resolves.toMatchObject({ ok: false, code: 'unavailable' })
  })
})

describe('a click’s ask (Show me where)', () => {
  it('shows once nothing else runs, holds other actions, names its own bot, and Stop is a stop', async () => {
    stopControl(false)
    drive.path = '/driver'
    drive.runs.length = 0
    const first = runPcRequest(request('c1', { needs_ok: false, bot: 'Nahida', action: 'click' }))
    const other = runPcRequest(request('c2', { needs_ok: false, bot: 'Furina' }))
    await tick()
    expect(drive.runs).toHaveLength(2)
    const before = windows.length
    const answer = drive.runs[0].confirm!(null, '“Send”', 'Mail')
    await new Promise(resolve => setTimeout(resolve, 80))
    // Furina's action still runs: no card yet.
    expect(windows.length).toBe(before)
    drive.runs[1].done()
    await other
    await new Promise(resolve => setTimeout(resolve, 80))
    const card = windows.at(-1)!
    expect(decodeURIComponent(card.url)).toContain('Nahida')
    expect(decodeURIComponent(card.url)).toContain('Click “Send”?')
    // Another action waits while it's up.
    let ran = false
    const held = runPcRequest(request('c3', { needs_ok: false })).then(result => ((ran = true), result))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(ran).toBe(false)
    stopControl(false)
    await expect(answer).resolves.toBe('stopped')
    await expect(held).resolves.toMatchObject({ ok: false, code: 'stopped' })
    drive.runs[0].done()
    await first
  })

  it('is a no on Don’t Click and a yes on Click', async () => {
    stopControl(false)
    drive.path = '/driver'
    drive.runs.length = 0
    const run = runPcRequest(request('c4', { needs_ok: false, action: 'click' }))
    await tick()
    const no = drive.runs[0].confirm!(null, '', '')
    await new Promise(resolve => setTimeout(resolve, 10))
    windows.at(-1)!.navigate('conduit-ask://deny')
    await expect(no).resolves.toBe('no')
    const yes = drive.runs[0].confirm!(null, '', '')
    await new Promise(resolve => setTimeout(resolve, 10))
    windows.at(-1)!.navigate('conduit-ask://allow')
    await expect(yes).resolves.toBe('yes')
    drive.runs[0].done()
    await run
  })

  it('takes two chats’ clicks one after the other, neither waiting on the other forever', async () => {
    stopControl(false)
    drive.path = '/driver'
    drive.runs.length = 0
    const one = runPcRequest(request('c5', { needs_ok: false, bot: 'Nahida', action: 'click' }))
    const two = runPcRequest(request('c6', { needs_ok: false, bot: 'Furina', action: 'click' }))
    await tick()
    const before = windows.length
    // Both ask at once: the second waits for the first's card, and the first doesn't wait for the second.
    const first = drive.runs[0].confirm!(null, '“Send”', 'Mail')
    const second = drive.runs[1].confirm!(null, '“Delete”', 'Mail')
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(windows.length).toBe(before + 1)
    expect(decodeURIComponent(windows.at(-1)!.url)).toContain('Nahida')
    windows.at(-1)!.navigate('conduit-ask://allow')
    await expect(first).resolves.toBe('yes')
    drive.runs[0].done()
    await one
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(decodeURIComponent(windows.at(-1)!.url)).toContain('Furina')
    windows.at(-1)!.navigate('conduit-ask://deny')
    await expect(second).resolves.toBe('no')
    drive.runs[1].done()
    await two
  })

  it('unticking a bot closes its click’s ask, up or still waiting its turn', async () => {
    stopControl(false)
    const tickBots = (bots: string[]) => {
      pcBots.list = bots
      setPcControl({ bots })
    }
    tickBots(['https://a.example\ndefault', 'https://a.example\nzhongli'])
    drive.path = '/driver'
    drive.runs.length = 0
    const one = runPcRequest(request('c7', { needs_ok: false, action: 'click' }))
    const two = runPcRequest(request('c8', { needs_ok: false, profile: 'zhongli', bot: 'Zhongli', action: 'click' }))
    await tick()
    const first = drive.runs[0].confirm!(null, '', '')
    const waiting = drive.runs[1].confirm!(null, '', '')
    await new Promise(resolve => setTimeout(resolve, 80))
    const card = windows.at(-1)!
    // Zhongli unticked while its ask waits behind Furina's: it never shows.
    tickBots(['https://a.example\ndefault'])
    expect(card.destroyed).toBe(false)
    card.navigate('conduit-ask://deny')
    await expect(first).resolves.toBe('no')
    await expect(waiting).resolves.toBe('no')
    expect(windows.at(-1)).toBe(card)
    drive.runs[0].done()
    drive.runs[1].done()
    await Promise.all([one, two])
    // And with its card up: unticking closes it.
    tickBots(['https://a.example\ndefault', 'https://a.example\nzhongli'])
    const three = runPcRequest(request('c9', { needs_ok: false, profile: 'zhongli', bot: 'Zhongli', action: 'click' }))
    await tick()
    const up = drive.runs[2].confirm!(null, '', '')
    await new Promise(resolve => setTimeout(resolve, 80))
    const upCard = windows.at(-1)!
    expect(decodeURIComponent(upCard.url)).toContain('Zhongli')
    tickBots(['https://a.example\ndefault'])
    await expect(up).resolves.toBe('no')
    expect(upCard.destroyed).toBe(true)
    drive.runs[2].done()
    await three
  })
})

describe('the control bar', () => {
  // Desktop issue 1886: on macOS 27 the bar came up over the whole display, a red wall.
  it('is a 40 px strip that can’t go full screen and is put back when something resizes it', async () => {
    stopControl(false)
    drive.path = '/driver'
    const run = runPcRequest(request('strip', { needs_ok: false, action: 'capture', args: { app: 'screen' } }))
    await tick()
    drive.runs[0].done()
    await expect(run).resolves.toMatchObject({ ok: true })
    const bar = windows.find(w => w.options.height === 40 && w.options.title === 'CollaborativeIA control')!
    expect(bar.options).toMatchObject({ width: 560, height: 40, x: 680, y: 8, fullscreenable: false, maxHeight: 40, minHeight: 40 })
    bar.bounds = { x: 0, y: 0, width: 1920, height: 1080 }
    bar.emit('resize')
    expect(bar.setBounds).toHaveBeenLastCalledWith({ x: 680, y: 8, width: 560, height: 40 })
    expect(bar.bounds).toEqual({ x: 0 + 680, y: 8, width: 560, height: 40 })
  })
})

describe('barOutOfCapture', () => {
  // A bar left by an earlier test is the module's, not this file's windows: take it away first.
  const shownBar = async (session: string) => {
    stopControl(false)
    drive.path = '/driver'
    const run = runPcRequest(request(session, { needs_ok: false, action: 'capture', args: { app: 'screen' } }))
    await tick()
    drive.runs[0].done()
    await expect(run).resolves.toMatchObject({ ok: true })
    const bar = windows.find(w => w.options.height === 40 && w.options.title === 'CollaborativeIA control')!
    // The creation's own showInactive isn't the restore the capture does.
    bar.showInactive.mockClear()
    bar.hide.mockClear()
    return bar
  }

  // Desktop issue 1394: Linux can't keep the bar out of a whole-screen capture, so it
  // goes for the capture and comes back after.
  it('hides the bar for a whole-screen capture and brings it back after', async () => {
    const bar = await shownBar('c1')
    expect(bar.visible).toBe(true)
    let finish: (value: string) => void = () => undefined
    const capture = barOutOfCapture(() => new Promise<string>(resolve => (finish = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(bar.hide).toHaveBeenCalledTimes(1)
    expect(bar.visible).toBe(false)
    finish('screen')
    await expect(capture).resolves.toBe('screen')
    expect(bar.showInactive).toHaveBeenCalledTimes(1)
    expect(bar.visible).toBe(true)
    stopControl(false)
  })

  it('takes Voice Control’s strip out first, once for captures that overlap, and gives it back after the last', async () => {
    const said: string[] = []
    onScreenCapture(aside => (said.push(aside ? 'aside' : 'back'), true))
    let finishA: () => void = () => undefined
    let finishB: () => void = () => undefined
    const a = barOutOfCapture(() => (said.push('A'), new Promise<void>(resolve => (finishA = resolve))))
    await new Promise(resolve => setTimeout(resolve, 40))
    // A moment for the screen to be drawn without it.
    expect(said).toEqual(['aside'])
    await new Promise(resolve => setTimeout(resolve, 80))
    const b = barOutOfCapture(() => (said.push('B'), new Promise<void>(resolve => (finishB = resolve))))
    await new Promise(resolve => setTimeout(resolve, 120))
    finishA()
    await a
    expect(said).toEqual(['aside', 'A', 'B'])
    finishB()
    await b
    expect(said).toEqual(['aside', 'A', 'B', 'back'])
    onScreenCapture(() => false)
  })

  it('keeps the bar down until the last of two captures is done', async () => {
    const bar = await shownBar('c2')
    let finishA: (value: string) => void = () => undefined
    let finishB: (value: string) => void = () => undefined
    const a = barOutOfCapture(() => new Promise<string>(resolve => (finishA = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    const b = barOutOfCapture(() => new Promise<string>(resolve => (finishB = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    finishA('a')
    await a
    // The bar stays down while the other capture still reads the screen.
    expect(bar.showInactive).not.toHaveBeenCalled()
    expect(bar.visible).toBe(false)
    finishB('b')
    await b
    expect(bar.showInactive).toHaveBeenCalledTimes(1)
    expect(bar.visible).toBe(true)
    stopControl(false)
  })

  it('leaves a bar Stop took away down when the capture ends', async () => {
    const bar = await shownBar('c3')
    let finish: (value: string) => void = () => undefined
    const capture = barOutOfCapture(() => new Promise<string>(resolve => (finish = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    stopControl(false)
    finish('screen')
    await capture
    expect(bar.showInactive).not.toHaveBeenCalled()
  })

  // A second chat's action shows the bar while the first chat's capture is still reading.
  it('keeps a bar another chat shows down until the capture ends', async () => {
    const bar = await shownBar('c4')
    let finish: (value: string) => void = () => undefined
    const capture = barOutOfCapture(() => new Promise<string>(resolve => (finish = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    expect(bar.visible).toBe(false)
    bar.showInactive.mockClear()
    const action = runPcRequest(request('c5', { needs_ok: false, action: 'capture', args: { app: 'screen' } }))
    await tick()
    expect(bar.showInactive).not.toHaveBeenCalled()
    expect(bar.visible).toBe(false)
    finish('screen')
    await capture
    expect(bar.showInactive).toHaveBeenCalledTimes(1)
    expect(bar.visible).toBe(true)
    drive.runs.at(-1)!.done()
    await action
    stopControl(false)
  })

  // Stop can take the hidden bar away mid-capture; the one built after it waits for the restore too.
  it('brings back a bar re-created mid-capture, and never shows it early', async () => {
    const bar = await shownBar('c6')
    let finish: (value: string) => void = () => undefined
    const capture = barOutOfCapture(() => new Promise<string>(resolve => (finish = resolve)))
    await new Promise(resolve => setTimeout(resolve, 120))
    stopControl(false)
    expect(bar.destroyed).toBe(true)
    const action = runPcRequest(request('c7', { needs_ok: false, action: 'capture', args: { app: 'screen' } }))
    await tick()
    const fresh = windows.at(-1)!
    expect(fresh.options.height).toBe(40)
    expect(fresh.visible).toBe(false)
    finish('screen')
    await capture
    expect(fresh.showInactive).toHaveBeenCalledTimes(1)
    expect(fresh.visible).toBe(true)
    drive.runs.at(-1)!.done()
    await action
    stopControl(false)
  })
})

describe('askPage', () => {
  it('names the bot and chat, escaped, with the takeover and Stop’s keys', () => {
    const page = askPage(request('s7', { takes_over: 'Other chat' }))
    expect(page).toContain('Furina')
    expect(page).toContain('Tidy &lt;my&gt; downloads')
    expect(page).toContain('Other chat')
    expect(page).toContain('conduit-ask://allow')
    expect(page).toContain('conduit-ask://deny')
    expect(page).not.toContain('<my>')
    // Don't Allow has the focus, so Enter is a no.
    expect(page).toMatch(/href="conduit-ask:\/\/deny" autofocus/)
  })

  // Desktop issue 729: two dashboards' same-named bots ask with different pages.
  it('names the dashboard asking, so a same-named bot elsewhere reads differently', () => {
    const home = askPage(request('s8'))
    const office = askPage(request('s8', { host: 'https://b.example', hostName: 'Office <2>' }))
    expect(home).toContain('Hermes: Home')
    expect(office).toContain('Hermes: Office &lt;2&gt;')
    expect(home).not.toEqual(office)
  })
})

describe('askPc after Stop', () => {
  it('shows no card for an action fetched before the latest Stop (desktop issue 735)', async () => {
    const gen = pcControlState().stops
    stopControl(false)
    await expect(askPc(request('s31', { gen }))).resolves.toBe('closed')
    expect(windows).toHaveLength(0)
  })
})

describe('barPage', () => {
  it('names the bot’s dashboard beside its chat', () => {
    const page = barPage('Furina', 'Office', 'Tidy <up>', false)
    expect(page).toContain('Office · Tidy &lt;up&gt;')
    expect(page).not.toContain('<up>')
  })
})

describe('the allow list, per dashboard', () => {
  it('takes no tick without a bot’s name (desktop#740 review)', async () => {
    const settings = await import('../src/main/settings')
    const choose = vi.mocked(settings.choosePcControl)
    choose.mockClear()
    setPcControl({ bot: { name: '', host: 'https://a.example', on: true } } as never)
    expect(choose.mock.calls.at(-1)?.[0]).not.toHaveProperty('bots')
  })

  it('runs nothing for a same-named bot on a dashboard it wasn’t ticked on', async () => {
    drive.path = '/driver'
    await expect(runPcRequest(request('s30', { needs_ok: false, host: 'https://b.example' }))).resolves.toEqual({ ok: false, code: 'off' })
    expect(drive.runs).toHaveLength(0)
  })
})

describe('the bar for Run on this computer', () => {
  const liveBars = () => windows.filter(w => w.options.title === 'CollaborativeIA control' && !w.destroyed)

  it('holds the bar past the minute while a screen command runs, and lingers only after the last ends', () => {
    vi.useFakeTimers()
    try {
      stopControl(false)
      showScreenBar('Furina', 'Home')
      showScreenBar('Furina', 'Home')
      vi.advanceTimersByTime(120_000)
      expect(liveBars()).toHaveLength(1)
      endScreenBar()
      vi.advanceTimersByTime(120_000)
      expect(liveBars()).toHaveLength(1)
      endScreenBar()
      vi.advanceTimersByTime(59_000)
      expect(liveBars()).toHaveLength(1)
      vi.advanceTimersByTime(2_000)
      expect(liveBars()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the bar past the minute while a Control from Hermes action still runs', async () => {
    stopControl(false)
    drive.path = '/driver'
    const run = runPcRequest(request('long', { needs_ok: false, action: 'wait', args: {} }))
    await tick()
    vi.useFakeTimers()
    try {
      // A screen command ends while the action still runs: no timer yet.
      showScreenBar('Furina', 'Home')
      endScreenBar()
      vi.advanceTimersByTime(120_000)
      expect(liveBars()).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
    drive.runs[0].done()
    await run
    stopControl(false)
  })

  it('keeps a bar that another command showed after a Stop, until that command ends', () => {
    vi.useFakeTimers()
    try {
      stopControl(false)
      showScreenBar('Furina', 'Home')
      stopControl(false)
      showScreenBar('Raiden', 'Home')
      // The command Stop cancelled counts itself off; Raiden's still holds the bar.
      endScreenBar()
      vi.advanceTimersByTime(120_000)
      expect(liveBars()).toHaveLength(1)
      endScreenBar()
      vi.advanceTimersByTime(61_000)
      expect(liveBars()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('takes the bar away at once when the user stopped the command', () => {
    stopControl(false)
    showScreenBar('Furina', 'Home')
    endScreenBar(true)
    expect(liveBars()).toHaveLength(0)
  })

  it('takes the bar away when the driver couldn’t start or macOS hasn’t let it act (issue 2401)', async () => {
    stopControl(false)
    drive.path = '/driver'
    const died = runPcRequest(request('s50', { needs_ok: false }))
    await tick()
    drive.runs.at(-1)!.done(new Error('gone'))
    await died
    stopControl(false)
    vi.mocked(driver).mockImplementationOnce(async () => { throw new Error('driver exited (code 1): no app') })
    const failing = runPcRequest(request('s50', { needs_ok: false }))
    expect(liveBars()).toHaveLength(1)
    expect(await failing).toMatchObject({ ok: false, code: 'driver', message: 'The driver failed: driver exited (code 1): no app' })
    expect(liveBars()).toHaveLength(0)
    expect(pcControlState().active).toBeNull()

    const waiting = runPcRequest(request('s50', { needs_ok: false }))
    await tick()
    drive.runs.at(-1)!.done({ ok: false, code: 'needs_permission' })
    await waiting
    expect(liveBars()).toHaveLength(0)

    // One that acted keeps its bar a while, as before.
    const worked = runPcRequest(request('s50', { needs_ok: false }))
    await tick()
    drive.runs.at(-1)!.done()
    await worked
    expect(liveBars()).toHaveLength(1)
    stopControl(false)
  })

  it('doesn’t run an action the user stopped while the driver started', async () => {
    stopControl(false)
    drive.path = '/driver'
    // A driver that died starts again at the next action.
    const died = runPcRequest(request('s44', { needs_ok: false }))
    await tick()
    drive.runs.at(-1)!.done(new Error('gone'))
    await died
    drive.runs.length = 0
    let started!: () => void
    vi.mocked(driver).mockImplementationOnce(() => new Promise(resolve => { started = () => resolve({} as never) }))
    const run = runPcRequest(request('s43', { needs_ok: false }))
    await tick()
    stopControl(false)
    expect(started).toBeDefined()
    started()
    expect(await run).toMatchObject({ ok: false, code: 'stopped' })
    expect(drive.runs).toHaveLength(0)
  })

  it('says stopped, not failed, when the Stop is what ended the driver’s start', async () => {
    drive.path = '/driver'
    const died = runPcRequest(request('s45', { needs_ok: false }))
    await tick()
    drive.runs.at(-1)!.done(new Error('gone'))
    await died
    let fail!: (error: Error) => void
    vi.mocked(driver).mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    const run = runPcRequest(request('s46', { needs_ok: false }))
    await tick()
    stopControl(false)
    fail(new Error('driver stopped'))
    expect(await run).toEqual({ ok: false, code: 'stopped' })
  })

  it('every Stop tells Run on this computer, which ends the bots on the screen lately (issue 1819)', async () => {
    const screenStopped = vi.fn()
    initPcControl({ notify: () => undefined, stopped: () => undefined, screenStopped })
    try {
      // Even with no screen command running now: a bot that used the screen a minute ago stops too.
      stopControl(false)
      expect(screenStopped).toHaveBeenLastCalledWith([])
      showScreenBar('Furina', 'Home')
      stopControl(false)
      expect(screenStopped).toHaveBeenCalledTimes(2)
      expect(liveBars()).toHaveLength(0)
      // The command that Stop cancelled counts itself off.
      endScreenBar(true)
      // A bot Control from Hermes acted for is named by its allow key, so its Run on this computer work stops too.
      drive.path = '/driver'
      const run = runPcRequest(request('s40', { needs_ok: false }))
      await tick()
      drive.runs.at(-1)!.done()
      await run
      stopControl(false)
      expect(screenStopped).toHaveBeenLastCalledWith(['https://a.example\ndefault'])
      // Named once: the next Stop finds it gone.
      stopControl(false)
      expect(screenStopped).toHaveBeenLastCalledWith([])
      // Past the ten minutes it isn't named.
      const now = Date.now()
      const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
      const late = runPcRequest(request('s41', { needs_ok: false }))
      await tick()
      drive.runs.at(-1)!.done()
      await late
      clock.mockReturnValue(now + 11 * 60_000)
      stopControl(false)
      expect(screenStopped).toHaveBeenLastCalledWith([])
      clock.mockRestore()
      // Refused without acting on the screen: not named.
      for (const code of ['no_target', 'stale', 'unsupported_action', 'no_frame']) {
        const refused = runPcRequest(request(`s42-${code}`, { needs_ok: false }))
        await tick()
        drive.runs.at(-1)!.done({ ok: false, code })
        await refused
        stopControl(false)
        expect(screenStopped).toHaveBeenLastCalledWith([])
      }
      // A refusal leaves alone the mark another action for the bot set meanwhile.
      const at = Date.now()
      const later = vi.spyOn(Date, 'now').mockReturnValue(at)
      const first = runPcRequest(request('s45', { needs_ok: false }))
      await tick()
      const firstRun = drive.runs.at(-1)!
      later.mockReturnValue(at + 1_000)
      const second = runPcRequest(request('s46', { needs_ok: false }))
      await tick()
      drive.runs.at(-1)!.done()
      await second
      firstRun.done({ ok: false, code: 'stale' })
      await first
      stopControl(false)
      expect(screenStopped).toHaveBeenLastCalledWith(['https://a.example\ndefault'])
      later.mockRestore()
    } finally {
      initPcControl({ notify: () => undefined, stopped: () => undefined })
    }
  })
})

describe('runTalkClick', () => {
  const target = () => new electron.BrowserWindow({ title: 'Settings' }) as unknown as Parameters<typeof runTalkClick>[1]
  const captured = { ok: true, app: 'Fixture', width: 800, height: 600 }
  const held = { text: 'press cmd+return', app: 'Fixture', mode: 'live' }

  beforeEach(() => {
    stopControl(false)
    drive.path = '/driver'
    drive.forget.mockClear()
    vi.mocked(stopDriver).mockClear()
    electron.dialog.showMessageBox.mockReset()
    electron.faults.bar = false
  })

  it('rejects concurrent requests and releases its captured session when done', async () => {
    const window = target()
    const first = runTalkClick({ text: 'scroll down', app: 'Fixture' }, window)
    await tick()
    await expect(runTalkClick({ text: 'type a', app: 'Other' }, window)).resolves.toMatchObject({ ok: false, code: 'busy' })
    expect(drive.runs.map(step => step.action)).toEqual(['capture'])
    drive.runs[0]!.done(captured)
    await expect(first).resolves.toMatchObject({ ok: true, mode: 'dry-run' })
    expect(drive.forget).toHaveBeenCalledWith('talk-click')
  })

  it('does not act when the native confirmation is declined', async () => {
    const window = target()
    electron.dialog.showMessageBox.mockResolvedValue({ response: 0 })
    const first = runTalkClick(held, window)
    await tick()
    drive.runs[0]!.done(captured)
    await expect(first).resolves.toMatchObject({ ok: false, mode: 'live' })
    expect(electron.dialog.showMessageBox).toHaveBeenCalledWith(window, expect.objectContaining({ defaultId: 0, cancelId: 0 }))
    expect(drive.runs.map(step => step.action)).toEqual(['capture'])
    expect(drive.forget).toHaveBeenCalledWith('talk-click')
  })

  it('Stop aborts confirmation and a late Run cannot post input', async () => {
    const window = target()
    let finish!: (value: { response: number }) => void
    electron.dialog.showMessageBox.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const first = runTalkClick(held, window)
    await tick()
    drive.runs[0]!.done(captured)
    await tick()
    const options = electron.dialog.showMessageBox.mock.calls[0]?.[1] as { signal: AbortSignal }
    expect(options.signal.aborted).toBe(false)
    stopControl(false)
    expect(options.signal.aborted).toBe(true)
    finish({ response: 1 })
    await expect(first).resolves.toMatchObject({ ok: false })
    expect(drive.runs.map(step => step.action)).toEqual(['capture'])
    expect(drive.forget).toHaveBeenCalledWith('talk-click')
  })

  it('reports a failed control bar without stopping the shared driver', async () => {
    const window = target()
    electron.faults.bar = true
    try {
      await expect(runTalkClick(held, window)).resolves.toMatchObject({ ok: false, code: 'failed', message: 'CollaborativeIA couldn’t show its control bar.' })
    } finally { electron.faults.bar = false }
    expect(stopDriver).not.toHaveBeenCalled()
    expect(drive.runs).toEqual([])
    const next = runTalkClick({ text: 'scroll down', app: 'Fixture' }, window)
    await tick()
    drive.runs[0]!.done(captured)
    await expect(next).resolves.toMatchObject({ ok: true })
  })

  it('takes a live run’s bar away when macOS hasn’t let the driver act (issue 2401)', async () => {
    const run = runTalkClick({ text: 'scroll down', app: 'Fixture', mode: 'live' }, target())
    await tick()
    expect(pcControlState().active).not.toBeNull()
    drive.runs[0]!.done({ ok: false, code: 'needs_permission', message: 'Turn on Cua Driver.' })
    await expect(run).resolves.toMatchObject({ ok: false, code: 'needs_permission', message: 'Turn on Cua Driver.' })
    expect(pcControlState().active).toBeNull()
  })

  it('is busy while a bot’s ask is open, and runs once the ask is denied', async () => {
    const ask = askPc(request('s50'))
    await tick()
    const window = target()
    await expect(runTalkClick({ text: 'scroll down', app: 'Fixture' }, window)).resolves.toMatchObject({
      ok: false, code: 'busy', message: 'A agent is waiting for your answer.'
    })
    expect(drive.runs).toEqual([])
    windows[0].navigate('conduit-ask://deny')
    await expect(ask).resolves.toBe('denied')
    await tick()
    const run = runTalkClick({ text: 'scroll down', app: 'Fixture' }, window)
    await tick()
    drive.runs[0]!.done(captured)
    await expect(run).resolves.toMatchObject({ ok: true, mode: 'dry-run' })
  })
})
