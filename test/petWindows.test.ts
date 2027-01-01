import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { anchoredBounds, droppedBounds, inside, keptOn, keptPetsOut, petWindowHash, petWindowProfile, popsOut } from '../src/shared/petWindows'
import { petsOutList, petsOutOn } from '../src/renderer/src/state/petsOutList'
import { aimedPlace } from '../src/renderer/src/state/quickAskPlace'
import { IPC } from '../src/shared/ipc'

// Main-process pet windows: a fake Electron keeps the windows the class makes, their titles and what they're sent.
const electron = vi.hoisted(() => {
  interface Sent {
    channel: string
    args: unknown[]
  }
  class Contents {
    sent: Sent[] = []
    handlers = new Map<string, (...args: unknown[]) => void>()
    setWindowOpenHandler = vi.fn()
    on = (name: string, listener: (...args: unknown[]) => void) => {
      this.handlers.set(name, listener)
    }
    send = (channel: string, ...args: unknown[]) => {
      this.sent.push({ channel, args })
    }
  }
  class PetWin {
    options: Record<string, unknown>
    webContents = new Contents()
    titles: string[] = []
    closed?: () => void
    destroyed = false
    bounds = { x: 0, y: 0, width: 96, height: 104 }
    constructor(options: Record<string, unknown>) {
      this.options = options
      if (typeof options.title === 'string') this.titles.push(options.title)
      windows.push(this)
    }
    setAlwaysOnTop = vi.fn()
    setVisibleOnAllWorkspaces = vi.fn()
    setTitle = vi.fn((title: string) => {
      this.titles.push(title)
    })
    onTopChanged?: (event: unknown, on: boolean) => void
    on = (name: string, listener: (...args: never[]) => void) => {
      if (name === 'closed') this.closed = listener as () => void
      if (name === 'always-on-top-changed') this.onTopChanged = listener as (event: unknown, on: boolean) => void
    }
    isDestroyed = () => this.destroyed
    destroy = () => {
      this.destroyed = true
      this.closed?.()
    }
    hide = vi.fn()
    showInactive = vi.fn()
    setBounds = vi.fn()
    getBounds = () => this.bounds
  }
  const windows: PetWin[] = []
  const loads: string[] = []
  const menus: unknown[][] = []
  const area = { x: 0, y: 0, width: 1440, height: 900 }
  return {
    windows,
    loads,
    menus,
    api: {
      app: { getPath: () => '/tmp/conduit-test' },
      BrowserWindow: PetWin,
      Menu: {
        buildFromTemplate: (template: unknown[]) => {
          menus.push(template)
          return { popup: () => {} }
        }
      },
      screen: {
        getDisplayMatching: () => ({ workArea: area }),
        getDisplayNearestPoint: () => ({ workArea: area })
      },
      shell: { openExternal: () => Promise.resolve() }
    }
  }
})
vi.mock('electron', () => electron.api)

import { PetWindows, keepOnTop } from '../src/main/petWindows'

const host = 'https://hermes-a.example'

const area = { x: 0, y: 0, width: 1440, height: 900 }

describe('a popped-out pet’s window', () => {
  it('opens on its bot’s page, whatever its name holds', () => {
    expect(petWindowProfile(petWindowHash('Furina'))).toBe('Furina')
    expect(petWindowProfile(petWindowHash('a b/ç'))).toBe('a b/ç')
    expect(petWindowProfile('#quick')).toBeNull()
    expect(petWindowProfile('#pet=%E0%A4%A')).toBeNull()
  })

  it('keeps the pet standing still as its bubble opens above it', () => {
    const was = { x: 100, y: 500, width: 80, height: 90 }
    expect(anchoredBounds(was, { width: 220, height: 140 }, area)).toEqual({ x: 30, y: 450, width: 220, height: 140 })
  })

  it('stays on the screen', () => {
    expect(keptOn({ x: -40, y: 880, width: 80, height: 90 }, area)).toEqual({ x: 0, y: 810, width: 80, height: 90 })
    // Taller than the screen (a long bubble at a big Interface size): the pet at its foot stays in reach.
    expect(keptOn({ x: 10, y: 0, width: 80, height: 960 }, area)).toEqual({ x: 10, y: area.y + area.height - 960, width: 80, height: 960 })
    expect(droppedBounds({ x: 1430, y: 10 }, { width: 80, height: 90 }, area)).toEqual({ x: 1360, y: 0, width: 80, height: 90 })
  })

  it('goes back in when dropped over the main window', () => {
    expect(inside({ x: 10, y: 10 }, { x: 0, y: 0, width: 100, height: 100 })).toBe(true)
    expect(inside({ x: 100, y: 10 }, { x: 0, y: 0, width: 100, height: 100 })).toBe(false)
  })

  it('pops out only when let go past the window’s edge', () => {
    const view = { width: 1000, height: 700 }
    expect(popsOut({ x: 500, y: 300 }, view)).toBe(false)
    expect(popsOut({ x: 1005, y: 300 }, view)).toBe(false)
    expect(popsOut({ x: 1020, y: 300 }, view)).toBe(true)
    expect(popsOut({ x: 500, y: -20 }, view)).toBe(true)
  })

  it('keeps each bot once', () => {
    expect(keptPetsOut(['Furina', 'furina', '', 3, 'Nahida'])).toEqual(['Furina', 'Nahida'])
    expect(keptPetsOut('Furina')).toEqual([])
  })
})

describe('a popped-out pet’s main-process window', () => {
  beforeEach(() => {
    electron.windows.length = 0
    electron.loads.length = 0
  })

  function make() {
    return new PetWindows({
      preload: '/preload.js',
      load: (_window, hash) => electron.loads.push(hash),
      mainWindow: () => null,
      tell: vi.fn(),
      ask: vi.fn(),
      toggleApp: vi.fn()
    })
  }

  it('reuses its page when the same bot is still out, re-titling only when the bot’s name changes', () => {
    const petWindows = make()
    const first = { profile: 'default', botTitle: 'Hermes A', host, activity: {}, needs: 0, roams: true }
    petWindows.set([first])
    expect(electron.windows).toHaveLength(1)
    expect(electron.loads).toEqual(['#pet=default'])
    const window = electron.windows[0]!
    expect(window.titles).toEqual(['Hermes A’s pet'])
    petWindows.set([{ ...first, activity: { running: true } }])
    expect(window.titles).toEqual(['Hermes A’s pet'])
    expect(window.webContents.sent).toEqual([{ channel: IPC.petWindowState, args: [{ ...first, activity: { running: true } }] }])
  })

  it('tells the reused window which dashboard is shown now, and re-titles it for the new bot name', () => {
    const petWindows = make()
    const first = { profile: 'default', botTitle: 'Hermes A', host: 'https://a.example', activity: {}, needs: 0, roams: true }
    petWindows.set([first])
    const second = { ...first, botTitle: 'Hermes B', host: 'https://b.example', activity: { running: true } }
    petWindows.set([second])
    expect(electron.windows).toHaveLength(1)
    expect(electron.loads).toEqual(['#pet=default'])
    const window = electron.windows[0]!
    expect(window.titles).toEqual(['Hermes A’s pet', 'Hermes B’s pet'])
    expect(window.webContents.sent.at(-1)).toEqual({ channel: IPC.petWindowState, args: [second] })
  })

  it('keeps a pet out over other windows: again once shown, and again when something takes it off the top', () => {
    const petWindows = make()
    petWindows.set([{ profile: 'default', botTitle: 'Hermes', host, activity: {}, needs: 0, roams: true }])
    const window = electron.windows[0]!
    expect(window.setAlwaysOnTop).toHaveBeenCalledTimes(1)
    petWindows.size(window.webContents as never, { width: 80, height: 90 })
    expect(window.setAlwaysOnTop).toHaveBeenCalledTimes(2)
    window.onTopChanged?.({}, false)
    expect(window.setAlwaysOnTop).toHaveBeenCalledTimes(3)
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, expect.any(String))
    // Put back on top: nothing more to do.
    window.onTopChanged?.({}, true)
    expect(window.setAlwaysOnTop).toHaveBeenCalledTimes(3)
  })

  it('puts a pet out in the screen-saver band on Windows, over other apps’ always-on-top windows', () => {
    const window = { setAlwaysOnTop: vi.fn() }
    keepOnTop(window as never, 'win32')
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'screen-saver')
    keepOnTop(window as never, 'darwin')
    expect(window.setAlwaysOnTop).toHaveBeenLastCalledWith(true, 'floating')
  })

  it('gives a pet the room its page needs at the Interface size, and again when that changes', () => {
    let size = 1.5
    const petWindows = new PetWindows({ preload: '', load: () => {}, mainWindow: () => null, tell: vi.fn(), ask: vi.fn(), toggleApp: vi.fn(), interfaceSize: () => size })
    petWindows.set([{ profile: 'default', botTitle: 'Hermes', host, activity: {}, needs: 0, roams: true }])
    const window = electron.windows[0]!
    petWindows.size(window.webContents as never, { width: 80, height: 90 })
    expect(window.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ width: 120, height: 135 }))
    window.bounds = { x: 300, y: 500, width: 120, height: 135 }
    size = 1
    petWindows.resized()
    expect(window.setBounds).toHaveBeenLastCalledWith(expect.objectContaining({ width: 80, height: 90 }))
  })

  it('hides a petless window for a host switch and anchors the next pet where it stood, not at its saved place', () => {
    const petWindows = make()
    const pet = { profile: 'default', botTitle: 'Hermes A', host, activity: {}, needs: 0, roams: true }
    petWindows.set([pet])
    const window = electron.windows[0]!
    petWindows.size(window.webContents as never, { width: 80, height: 90 })
    expect(window.showInactive).toHaveBeenCalledTimes(1)
    // The window stands where its pet was dropped; the new dashboard's pet is measured wider (a bubble).
    window.bounds = { x: 300, y: 500, width: 80, height: 90 }
    petWindows.size(window.webContents as never, null)
    expect(window.hide).toHaveBeenCalledTimes(1)
    petWindows.size(window.webContents as never, { width: 120, height: 90 })
    expect(window.showInactive).toHaveBeenCalledTimes(2)
    expect(window.setBounds).toHaveBeenLastCalledWith({ x: 280, y: 500, width: 120, height: 90 })
  })
})

describe('what each popped-out pet hears', () => {
  const bots = [
    { name: 'default', title: 'Hermes' },
    { name: 'furina', title: 'Furina' },
    { name: 'nahida', title: 'Nahida' }
  ]
  const shown = { profile: 'furina', running: true, doing: 'Thinking…', failed: false, requests: 1 }

  it('takes the chat on screen’s turn live and every other bot’s from the plugin', () => {
    const list = petsOutList({
      out: ['Furina', 'nahida'],
      host,
      bots,
      answering: new Map([['nahida', 'Running a command']]),
      waiting: [{ profile: 'nahida' }, { profile: 'nahida' }],
      shown,
      working: new Set(['nahida']),
      roams: false
    })
    expect(list).toEqual([
      { profile: 'furina', botTitle: 'Furina', host, activity: { running: true, doing: 'Thinking…', needsYou: true, failed: false }, needs: 1, roams: false },
      { profile: 'nahida', botTitle: 'Nahida', host, activity: { running: true, doing: 'Running a command', needsYou: true, failed: false }, needs: 2, roams: false }
    ])
  })

  it('leaves out a bot no longer on the dashboard, and an idle bot is idle', () => {
    const list = petsOutList({ out: ['zhongli', 'default'], host, bots, answering: new Map(), waiting: [{}], shown, working: new Set(), roams: true })
    expect(list).toEqual([{ profile: 'default', botTitle: 'Hermes', host, activity: { running: false, doing: null, needsYou: true, failed: false }, needs: 1, roams: true }])
  })
})

describe('Quick Ask from a pet', () => {
  const bots = [
    { name: 'default', isDefault: true },
    { name: 'Furina', isDefault: false }
  ]

  it('asks the pet’s bot, with no project', () => {
    expect(aimedPlace({}, 'furina', bots)).toEqual({ profile: 'Furina' })
    expect(aimedPlace({ profile: 'Furina', folder: '/x' }, 'default', bots)).toEqual({})
  })

  it('changes nothing when it already asks that bot', () => {
    expect(aimedPlace({ profile: 'Furina', folder: '/x' }, 'furina', bots)).toBeNull()
    expect(aimedPlace({}, 'default', bots)).toBeNull()
  })
})

describe('what a bot says through its pet', () => {
  it('lasts as long as the bot asked, from when it was first read here', async () => {
    const { saidLine, petSaidPath } = await import('../src/renderer/src/state/petSaid')
    expect(saidLine({ said: { id: 'a', text: ' On it ', tone: 'wait', at: 5000, until: 5020 } }, 1000)).toEqual({ id: 'a', text: 'On it', tone: 'wait', until: 21000 })
    expect(saidLine({ said: { id: 'a', text: 'Hi', tone: 'loud', at: 0, until: 1000 } }, 0)).toEqual({ id: 'a', text: 'Hi', until: 120000 })
    expect(saidLine({ said: null }, 0)).toBeNull()
    expect(saidLine({ said: { id: 'a', text: '', at: 0, until: 10 } }, 0)).toBeNull()
    expect(saidLine({ said: { id: 'a', text: 'x', at: 10, until: 10 } }, 0)).toBeNull()
    expect(petSaidPath('default')).toBe('/api/plugins/conduit_push/pet-said')
    expect(petSaidPath('Furina Bot')).toBe('/api/plugins/conduit_push/pet-said?profile=Furina%20Bot')
    // Cut by characters, so an emoji at the end stays whole, one of several code points too.
    const long = 'a'.repeat(139) + '🐼🐼'
    expect(saidLine({ said: { id: 'a', text: long, at: 0, until: 10 } }, 0)?.text).toBe('a'.repeat(139) + '🐼')
    const family = 'a'.repeat(139) + '👨‍👩‍👧👍🏻'
    expect(saidLine({ said: { id: 'a', text: family, at: 0, until: 10 } }, 0)?.text).toBe('a'.repeat(139) + '👨‍👩‍👧')
  })

  it('asks each bot once, by the name as it spells it', async () => {
    const { petSaidAsks } = await import('../src/renderer/src/state/petSaid')
    expect(petSaidAsks(['Furina Bot', 'furina bot', '', 'Zhongli'])).toEqual([
      ['default', 'default'],
      ['furina bot', 'Furina Bot'],
      ['zhongli', 'Zhongli']
    ])
  })

  it('asks only for the pets out whose bots are on the dashboard on screen', () => {
    expect(petsOutOn(['Furina', 'zhongli', 'default'], [{ name: 'furina' }, { name: '' }])).toEqual(['furina', 'default'])
    expect(petsOutOn(['furina'], null)).toEqual([])
  })

  it('reaches a popped-out pet', () => {
    const said = new Map([['furina', { id: 'a', text: 'On it', until: 10 }]])
    const [pet] = petsOutList({
      out: ['furina'],
      host,
      bots: [{ name: 'Furina', title: 'Furina' }],
      answering: new Map(),
      waiting: [],
      shown: { profile: 'default', running: false, doing: null, failed: false, requests: 0 },
      working: new Set(),
      said,
      roams: true
    })
    expect(pet!.said).toEqual({ id: 'a', text: 'On it', until: 10 })
  })

  it('shows a popped-out pet at work when its own read sees its bot answering', () => {
    const [pet] = petsOutList({
      out: ['furina'],
      host,
      bots: [{ name: 'Furina', title: 'Furina' }],
      answering: new Map(),
      waiting: [],
      shown: { profile: 'default', running: false, doing: null, failed: false, requests: 0 },
      working: new Set(['furina']),
      roams: true
    })
    expect(pet!.activity).toMatchObject({ running: true, doing: null })
  })

  it('walks a popped-out pet on while its bot answers only in its workstreams', () => {
    const [pet] = petsOutList({
      out: ['furina'],
      host,
      bots: [{ name: 'Furina', title: 'Furina' }],
      answering: new Map([['Furina', 'Reading files']]),
      waiting: [],
      shown: { profile: 'default', running: false, doing: null, failed: false, requests: 0 },
      working: new Set(),
      roams: true
    })
    expect(pet!.activity).toMatchObject({ running: false, doing: null })
  })

  it('walks a popped-out pet on while its workstream open on screen runs, and holds for its own chat on screen', () => {
    const list = (workstream: boolean) =>
      petsOutList({
        out: ['furina'],
        host,
        bots: [{ name: 'Furina', title: 'Furina' }],
        answering: new Map([['Furina', 'Reading files']]),
        waiting: [],
        shown: { profile: 'Furina', running: true, doing: 'Reading files', failed: false, requests: 0, workstream },
        working: new Set(),
        roams: true
      })[0]!.activity
    expect(list(true)).toMatchObject({ running: false, doing: null })
    expect(list(false)).toMatchObject({ running: true, doing: 'Reading files' })
  })
})

describe('a popped-out pet strolling along the screen’s bottom', () => {
  beforeEach(() => {
    electron.windows.length = 0
    electron.loads.length = 0
    electron.menus.length = 0
  })

  /** Pet windows on a hand-turned clock: `run()` fires the next tick after `ms`. */
  function strolling(placesPath?: string) {
    let now = 0
    const queue: { at: number; run: () => void }[] = []
    const tell = vi.fn()
    const petWindows = new PetWindows({
      preload: '/preload.js',
      load: (_window, hash) => electron.loads.push(hash),
      mainWindow: () => null,
      tell,
      ask: vi.fn(),
      toggleApp: vi.fn(),
      placesPath,
      stroll: {
        now: () => now,
        random: () => 0.9,
        later: (run, ms) => {
          const item = { at: now + ms, run }
          queue.push(item)
          return () => queue.splice(queue.indexOf(item), 1)
        }
      }
    })
    const advance = (ms: number) => {
      const end = now + ms
      for (;;) {
        queue.sort((a, b) => a.at - b.at)
        const next = queue[0]
        if (!next || next.at > end) break
        queue.shift()
        now = next.at
        next.run()
      }
      now = end
    }
    return { petWindows, advance, tell, pending: () => queue.length }
  }

  const pet = { profile: 'furina', botTitle: 'Furina', host, activity: {}, needs: 0, roams: true, at: { x: 400, y: 300 } }

  function out(petWindows: PetWindows, roams = true) {
    petWindows.set([{ ...pet, roams }])
    const window = electron.windows[0]!
    window.setBounds.mockImplementation((bounds: { x: number; y: number; width: number; height: number }) => {
      window.bounds = bounds
    })
    window.bounds = { x: 360, y: 255, width: 80, height: 90 }
    petWindows.size(window.webContents as never, { width: 80, height: 90 })
    return window
  }

  it('falls to the floor once popped out, then walks a stretch and tells its page which way', () => {
    const { petWindows, advance } = strolling()
    const window = out(petWindows)
    expect(petWindows.wandering('furina')).toBe(true)
    advance(2_000)
    expect(window.bounds.y).toBe(810)
    advance(20_000)
    expect(window.bounds.x).not.toBe(360)
    const walks = window.webContents.sent.filter(sent => sent.channel === IPC.petWindowWalk).map(sent => sent.args[0])
    expect(walks).toContain(1)
  })

  it('stands where it was dropped while movement is off on this computer', () => {
    const { petWindows, advance, pending } = strolling()
    const window = out(petWindows, false)
    advance(60_000)
    expect(window.bounds).toEqual({ x: 360, y: 255, width: 80, height: 90 })
    expect(pending()).toBe(0)
  })

  it('stops walking when movement is turned off, and sets off again once it is on', () => {
    const { petWindows, advance } = strolling()
    const window = out(petWindows)
    const walks = () =>
      window.webContents.sent.filter(sent => sent.channel === IPC.petWindowWalk).map(sent => sent.args[0])
    advance(1_500)
    expect(walks().at(-1)).not.toBe(0)
    const walking = { ...window.bounds }
    petWindows.set([{ ...pet, roams: false }])
    expect(walks().at(-1)).toBe(0)
    advance(60_000)
    expect(window.bounds).toEqual(walking)
    petWindows.set([{ ...pet, roams: true }])
    advance(40_000)
    expect(window.bounds.x).not.toBe(walking.x)
  })

  it('offers no Wander Along the Bottom while movement is off on this computer', () => {
    const { petWindows } = strolling()
    const window = out(petWindows, false)
    // Dropped off the floor it stays still, and the menu cannot send it walking while movement is off.
    petWindows.drag(window.webContents as never, 'start', { x: 400, y: 850 })
    petWindows.drag(window.webContents as never, 'end', { x: 900, y: 450 })
    expect(petWindows.wandering('furina')).toBe(false)
    petWindows.act(window.webContents as never, 'menu')
    type Item = { label?: string; enabled?: boolean; click?: () => void }
    const item = (electron.menus.at(-1) as Item[]).find(entry => entry.label === 'Wander Along the Bottom')
    expect(item?.enabled).toBe(false)
    item?.click?.()
    expect(petWindows.wandering('furina')).toBe(false)
  })

  it('stands still while its page asks, and strolls on after', () => {
    const { petWindows, advance } = strolling()
    const window = out(petWindows)
    petWindows.hold(window.webContents as never, true)
    advance(30_000)
    expect(window.bounds).toEqual({ x: 360, y: 255, width: 80, height: 90 })
    petWindows.hold(window.webContents as never, false)
    advance(2_000)
    expect(window.bounds.y).toBe(810)
  })

  it('stays where it was put off the floor, and strolls again when let go on it', () => {
    const { petWindows, advance, pending } = strolling()
    const window = out(petWindows)
    advance(2_000)
    petWindows.drag(window.webContents as never, 'start', { x: 400, y: 850 })
    petWindows.drag(window.webContents as never, 'end', { x: 900, y: 450 })
    expect(petWindows.wandering('furina')).toBe(false)
    const put = { ...window.bounds }
    advance(60_000)
    expect(window.bounds).toEqual(put)
    expect(pending()).toBe(0)
    petWindows.drag(window.webContents as never, 'start', { x: 900, y: 450 })
    petWindows.drag(window.webContents as never, 'end', { x: 600, y: 830 })
    expect(petWindows.wandering('furina')).toBe(true)
  })

  it('strolls on after a click, which main sees as a press let go', () => {
    const { petWindows, advance } = strolling()
    const window = out(petWindows)
    advance(2_000)
    petWindows.drag(window.webContents as never, 'start', { x: 400, y: 850 })
    petWindows.drag(window.webContents as never, 'cancel', { x: 400, y: 850 })
    const x = window.bounds.x
    advance(40_000)
    expect(petWindows.wandering('furina')).toBe(true)
    expect(window.bounds.x).not.toBe(x)
  })

  it('is kept as put off the floor, and as strolling once let go on it and after a walk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pets-'))
    const path = join(dir, 'pet-windows.json')
    const { petWindows, advance } = strolling(path)
    const window = out(petWindows)
    advance(2_000)
    petWindows.drag(window.webContents as never, 'start', { x: 400, y: 850 })
    petWindows.drag(window.webContents as never, 'end', { x: 900, y: 450 })
    expect(JSON.parse(readFileSync(path, 'utf8')).furina.still).toBe(true)
    petWindows.drag(window.webContents as never, 'start', { x: 900, y: 450 })
    petWindows.drag(window.webContents as never, 'end', { x: 600, y: 830 })
    const dropped = JSON.parse(readFileSync(path, 'utf8')).furina.x
    advance(40_000)
    const kept = JSON.parse(readFileSync(path, 'utf8')).furina
    expect(kept.still).toBeUndefined()
    // A walk's end is what's kept, so a relaunch starts it there, strolling.
    expect(kept.x).not.toBe(dropped)
  })

  it('tells a reloaded page which way its pet walks', () => {
    const { petWindows, advance } = strolling()
    const window = out(petWindows)
    const walks = () => window.webContents.sent.filter(sent => sent.channel === IPC.petWindowWalk).map(sent => sent.args[0])
    for (let i = 0; i < 2_000 && !walks().at(-1); i++) advance(33)
    const dir = walks().at(-1)
    expect(dir).not.toBe(0)
    const before = walks().length
    petWindows.stateFor(window.webContents as never)
    advance(33)
    expect(walks().length).toBe(before + 1)
    expect(walks().at(-1)).toBe(dir)
  })

  it('retires a reply before the new roster arrives, even if the old list arrives late', () => {
    const { petWindows, tell } = strolling()
    const window = out(petWindows)
    const contents = window.webContents as never
    const reply = { ...pet, activity: { running: true }, said: { id: 'r', text: 'Done!', until: 1e15, chat: { id: 'stored-1', profile: 'furina' } } }
    petWindows.showHost(host)
    petWindows.set([reply])
    expect(petWindows.stateFor(contents)?.said).toEqual(reply.said)
    const other = 'https://other.example'
    petWindows.showHost(other)
    petWindows.set([reply])
    expect(petWindows.stateFor(contents)).toEqual({ profile: pet.profile, botTitle: pet.botTitle, host: other, activity: {}, needs: 0, roams: true })
    petWindows.act(contents, 'open', host, 'r')
    expect(tell).not.toHaveBeenCalled()
    petWindows.set([{ ...reply, host: other }])
    petWindows.act(contents, 'open', host, 'r')
    petWindows.act(contents, 'open', other, 'stale')
    expect(tell).not.toHaveBeenCalled()
    petWindows.act(contents, 'open', other, 'r')
    expect(tell).toHaveBeenCalledOnce()
  })

  it('opens the chat of the reply it says', () => {
    const { petWindows, tell } = strolling()
    const window = out(petWindows)
    petWindows.set([{ ...pet, said: { id: 'r', text: 'Done!', until: 1e15, chat: { id: 'stored-1', profile: 'furina' } } }])
    petWindows.act(window.webContents as never, 'open', host, 'r')
    expect(tell).toHaveBeenCalledWith({ profile: 'furina', what: 'open', host, chat: 'stored-1' })
  })
})
