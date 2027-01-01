import { describe, expect, it } from 'vitest'
import { catalogKeys, glyphs, nextScale, shortcutFor, shortcutForSection, shortcutGroups, SCALES } from '../src/renderer/src/state/shortcuts'

const key = (k: string, mods: { ctrl?: boolean; meta?: boolean; alt?: boolean } = {}) => ({
  key: k,
  ctrlKey: !!mods.ctrl,
  metaKey: !!mods.meta,
  altKey: !!mods.alt
})

describe('shortcutFor', () => {
  it('reads Ctrl on Windows and ⌘ on a Mac', () => {
    expect(shortcutFor(key('n', { ctrl: true }), false)).toBe('new-chat')
    expect(shortcutFor(key('N', { ctrl: true }), false)).toBe('new-chat')
    expect(shortcutFor(key('n', { meta: true }), false)).toBeNull()
    expect(shortcutFor(key('n', { meta: true }), true)).toBe('new-chat')
    expect(shortcutFor(key('n', { ctrl: true }), true)).toBeNull()
  })

  it('maps the sections, text size, Stop, Search and the list', () => {
    expect(shortcutFor(key('1', { ctrl: true }), false)).toBe('go-1')
    expect(shortcutFor(key('6', { ctrl: true }), false)).toBe('go-6')
    expect(shortcutFor(key('7', { ctrl: true }), false)).toBe('go-7')
    expect(shortcutFor(key('8', { ctrl: true }), false)).toBeNull()
    expect(shortcutFor(key('=', { ctrl: true }), false)).toBe('text-bigger')
    expect(shortcutFor(key('+', { ctrl: true }), false)).toBe('text-bigger')
    expect(shortcutFor(key('-', { ctrl: true }), false)).toBe('text-smaller')
    expect(shortcutFor(key('0', { ctrl: true }), false)).toBe('text-normal')
    expect(shortcutFor(key('.', { ctrl: true }), false)).toBe('stop')
    expect(shortcutFor(key('f', { ctrl: true }), false)).toBe('search')
    expect(shortcutFor(key(',', { ctrl: true }), false)).toBe('settings')
    expect(shortcutFor(key('/', { ctrl: true }), false)).toBe('shortcuts')
    expect(shortcutFor(key('\\', { ctrl: true }), false)).toBe('toggle-sidebar')
  })

  it('leaves Alt chords and plain keys alone', () => {
    expect(shortcutFor(key('n', { ctrl: true, alt: true }), false)).toBeNull()
    expect(shortcutFor(key('n'), false)).toBeNull()
    expect(shortcutFor(key('c', { ctrl: true }), false)).toBeNull()
  })

  it('records on ⌘⇧R and Ctrl+Shift+R, and never on ⌘R alone (issue 1173)', () => {
    expect(shortcutFor({ ...key('R', { meta: true }), shiftKey: true }, true)).toBe('record')
    expect(shortcutFor({ ...key('r', { meta: true }), shiftKey: true }, true)).toBe('record')
    expect(shortcutFor({ ...key('R', { ctrl: true }), shiftKey: true }, false)).toBe('record')
    expect(shortcutFor({ ...key('R', { ctrl: true }), shiftKey: true }, true)).toBeNull()
    expect(shortcutFor(key('r', { meta: true }), true)).toBeNull()
    expect(shortcutFor(key('r', { ctrl: true }), false)).toBeNull()
    expect(shortcutFor({ ...key('R', { ctrl: true, alt: true }), shiftKey: true }, false)).toBeNull()
  })

  it('toggles the side panel on ⌘⇧B and Ctrl+Shift+B, with ⌘B still the workbench', () => {
    expect(shortcutFor({ ...key('B', { meta: true }), shiftKey: true }, true)).toBe('toggle-side-panel')
    expect(shortcutFor({ ...key('b', { meta: true }), shiftKey: true }, true)).toBe('toggle-side-panel')
    expect(shortcutFor({ ...key('B', { ctrl: true }), shiftKey: true }, false)).toBe('toggle-side-panel')
    expect(shortcutFor({ ...key('B', { ctrl: true }), shiftKey: true }, true)).toBeNull()
    expect(shortcutFor(key('b', { meta: true }), true)).toBe('toggle-workbench')
    expect(shortcutFor(key('b', { ctrl: true }), false)).toBe('toggle-workbench')
  })

  it('opens the command palette on ⌘K and Ctrl+K, and the shortcut list on ⌘/ alone', () => {
    expect(shortcutFor(key('k', { meta: true }), true)).toBe('palette')
    expect(shortcutFor(key('K', { ctrl: true }), false)).toBe('palette')
    expect(shortcutFor(key('k', { ctrl: true }), true)).toBeNull()
    expect(shortcutFor(key('/', { meta: true }), true)).toBe('shortcuts')
  })

  it('gives no two actions the same key', () => {
    const seen = new Map<string, string>()
    for (const { action, key: k } of catalogKeys()) {
      expect(seen.get(k), `${k} is ${seen.get(k)}'s and ${action}'s`).toBeUndefined()
      seen.set(k, action)
    }
    // Shift with a key's own key reads as the shifted action, else the plain one.
    expect(shortcutFor({ ...key('f', { ctrl: true }), shiftKey: true }, false)).toBe('search')
    // Ctrl+Shift+N is New Window, Ctrl+N New Chat.
    expect(shortcutFor({ ...key('n', { ctrl: true }), shiftKey: true }, false)).toBe('new-window')
    expect(shortcutFor(key('n', { ctrl: true }), false)).toBe('new-chat')
  })
})

describe('glyphs and groups', () => {
  it('shows ⌘ on a Mac and Ctrl+ elsewhere', () => {
    expect(glyphs('new-chat', true)).toBe('⌘N')
    expect(glyphs('new-chat', false)).toBe('Ctrl+N')
    expect(glyphs('text-smaller', true)).toBe('⌘−')
    expect(glyphs('text-bigger', false)).toBe('Ctrl+Plus')
    expect(glyphs('toggle-sidebar', true)).toBe('⌘\\')
    expect(glyphs('toggle-sidebar', false)).toBe('Ctrl+\\')
    expect(glyphs('toggle-side-panel', true)).toBe('⌘⇧B')
    expect(glyphs('toggle-side-panel', false)).toBe('Ctrl+Shift+B')
  })

  it('gives the wheel row its own title on both platforms', () => {
    const groups = shortcutGroups(true)
    const group = groups.find(g => g.title === 'Chat text size')
    expect(group).toBeDefined()
    const wheel = group!.rows.at(-1)
    expect(wheel?.title).toBe('Zoom the chat text with the wheel')
    // Ctrl is the key a Mac user presses here too; entry and Esc stay key names.
    expect(wheel?.keys).toEqual(['Ctrl+Scroll'])
    expect(shortcutGroups(false).find(g => g.title === 'Chat text size')?.rows.at(-1)?.title).toBe('Zoom the chat text with the wheel')
  })

  it('lists every pinned section in rail order and Settings under Go to', () => {
    const go = shortcutGroups(true)[1]
    expect(go.rows.map(r => [r.title, r.keys[0]])).toEqual([
      ['Agents', '⌘1'],
      ['Chats', '⌘2'],
      ['Tasks', '⌘3'],
      ['Pulse', '⌘4'],
      ['Artifacts', '⌘5'],
      ['Inbox', '⌘6'],
      ['Needs you', '⌘7'],
      ['Settings', '⌘,']
    ])

    const custom = shortcutGroups(false, ['chats', 'tasks', 'needs'])[1]
    expect(custom.rows.map(r => [r.title, r.keys[0]])).toEqual([
      ['Chats', 'Ctrl+1'],
      ['Tasks', 'Ctrl+2'],
      ['Needs you', 'Ctrl+3'],
      ['Settings', 'Ctrl+,']
    ])
    expect(shortcutForSection('tasks', ['chats', 'tasks', 'needs'], true)).toBe('⌘2')
    expect(shortcutForSection('pulse', ['chats', 'tasks', 'needs'], true)).toBeNull()
  })

  it('leaves an unsupported Inbox out of Go to and renumbers what follows', () => {
    // The rail the shell shows after a host answers -32601.
    const filtered = ['bots', 'chats', 'tasks', 'pulse', 'artifacts', 'needs'] as const
    const go = shortcutGroups(true, filtered)[1]
    expect(go.rows.map(r => [r.title, r.keys[0]])).toEqual([
      ['Agents', '⌘1'],
      ['Chats', '⌘2'],
      ['Tasks', '⌘3'],
      ['Pulse', '⌘4'],
      ['Artifacts', '⌘5'],
      ['Needs you', '⌘6'],
      ['Settings', '⌘,']
    ])
  })

  it('lists Quick Ask with its keys, and leaves it out without any', () => {
    expect(shortcutGroups(true, undefined, '⌥Space')[0].rows.at(-1)?.keys).toEqual(['⌥Space'])
    expect(shortcutGroups(true)[0].rows).toHaveLength(14)
  })

  it('lists Start Live Call with its keys after Quick Ask, and leaves it out without any', () => {
    const rows = shortcutGroups(false, undefined, 'Alt+Space', 'Ctrl+Alt+L')[0].rows
    expect(rows.slice(-2).map(r => [r.title, r.keys[0]])).toEqual([
      ['Quick Ask', 'Alt+Space'],
      ['Start Live Call', 'Ctrl+Alt+L']
    ])
    expect(shortcutGroups(false, undefined, 'Alt+Space', null)[0].rows).toHaveLength(15)
  })

  it('lists Call in This Chat with its keys after Start Live Call, and leaves it out without any', () => {
    const rows = shortcutGroups(false, undefined, 'Alt+Space', 'Ctrl+Alt+L', 'Ctrl+Alt+K')[0].rows
    expect(rows.slice(-2).map(r => [r.title, r.keys[0]])).toEqual([
      ['Start Live Call', 'Ctrl+Alt+L'],
      ['Call in This Chat', 'Ctrl+Alt+K']
    ])
    expect(shortcutGroups(false, undefined, 'Alt+Space', 'Ctrl+Alt+L', null)[0].rows).toHaveLength(16)
  })

  it('lists the chat tabs’ keys, Ctrl on a Mac too', () => {
    const tabsOf = (mac: boolean) => shortcutGroups(mac)[0].rows.filter(r => r.title.endsWith('Tab')).map(r => r.keys[0])
    expect(tabsOf(false)).toEqual(['Ctrl+Tab', 'Ctrl+Shift+Tab'])
    expect(tabsOf(true)).toEqual(['⌃⇥', '⌃⇧⇥'])
  })

  it('lists Record and Send voice message after Stop, on both platforms (issue 1173)', () => {
    const rowsOf = (mac: boolean) => {
      const rows = shortcutGroups(mac)[0].rows
      const at = rows.findIndex(r => r.title === 'Stop')
      return rows.slice(at + 1, at + 3).map(r => [r.title, r.keys])
    }
    expect(rowsOf(true)).toEqual([
      ['Record', ['⌘⇧R']],
      ['Send voice message', ['⌘↩']]
    ])
    expect(rowsOf(false)).toEqual([
      ['Record', ['Ctrl+Shift+R']],
      ['Send voice message', ['Ctrl+Enter']]
    ])
    expect(glyphs('record', true)).toBe('⌘⇧R')
    expect(glyphs('record', false)).toBe('Ctrl+Shift+R')
  })

  it('lists the command palette on ⌘K, and ⌘/ for the shortcut list itself', () => {
    expect(shortcutGroups(true).at(-1)?.rows).toEqual([
      { title: 'Command Palette', keys: ['⌘K'] },
      { title: 'Keyboard Shortcuts', keys: ['⌘/'] }
    ])
    expect(shortcutGroups(false).at(-1)?.rows).toEqual([
      { title: 'Command Palette', keys: ['Ctrl+K'] },
      { title: 'Keyboard Shortcuts', keys: ['Ctrl+/'] }
    ])
  })

  it('lists the side panel toggle after the workbench', () => {
    const rows = shortcutGroups(true)[0].rows
    const at = rows.findIndex(r => r.title === 'Show or Hide Workbench')
    expect(rows[at + 1]).toEqual({ title: 'Show or Hide Side Panel', keys: ['⌘⇧B'] })
    expect(shortcutGroups(false)[0].rows.find(r => r.title === 'Show or Hide Side Panel')?.keys).toEqual(['Ctrl+Shift+B'])
  })
})

describe('nextScale', () => {
  it('steps through the sizes and stops at the ends', () => {
    expect(nextScale(1, 1)).toBe(1.1)
    expect(nextScale(1, -1)).toBe(0.9)
    expect(nextScale(1.35, 0)).toBe(1)
    expect(nextScale(SCALES[0], -1)).toBe(SCALES[0])
    expect(nextScale(SCALES[SCALES.length - 1], 1)).toBe(SCALES[SCALES.length - 1])
  })
})

describe('the chat text size across windows (desktop#449)', () => {
  it('reads the size another window saved, and takes a removed key as normal size', async () => {
    const { scaleFromStorage } = await import('../src/renderer/src/state/shortcuts')
    expect(scaleFromStorage({ key: 'conduit.chatTextScale', newValue: '1.2' })).toBe(1.2)
    expect(scaleFromStorage({ key: 'conduit.chatTextScale', newValue: null })).toBe(1)
    expect(scaleFromStorage({ key: 'conduit.chatTextScale', newValue: '9' })).toBe(1)
    expect(scaleFromStorage({ key: 'conduit.other', newValue: '1.2' })).toBeNull()
  })

  it('knows which shortcuts step the size', async () => {
    const { scaleStep } = await import('../src/renderer/src/state/shortcuts')
    expect(scaleStep('text-bigger')).toBe(1)
    expect(scaleStep('text-smaller')).toBe(-1)
    expect(scaleStep('text-normal')).toBe(0)
    expect(scaleStep('new-chat')).toBeNull()
    expect(scaleStep(null)).toBeNull()
  })
})

describe('Ctrl with the scroll wheel', () => {
  const turn = (deltaY: number, timeStamp: number, more: Partial<{ ctrlKey: boolean; deltaMode: number; deltaX: number }> = {}) => ({ deltaY, deltaX: 0, timeStamp, ctrlKey: true, deltaMode: 0, ...more })

  it('steps the text size a notch at a time, up for bigger', async () => {
    const { wheelSteps } = await import('../src/renderer/src/state/shortcuts')
    const read = wheelSteps()
    expect(read(turn(-100, 0))).toBe(1)
    expect(read(turn(-100, 50))).toBe(1)
    expect(read(turn(100, 100))).toBe(-1)
    // A mouse that reports lines.
    expect(read(turn(3, 150, { deltaMode: 1 }))).toBe(-1)
    expect(read(turn(1, 160, { deltaMode: 1 }))).toBe(0)
  })

  it('leaves a plain scroll to the page', async () => {
    const { wheelSteps } = await import('../src/renderer/src/state/shortcuts')
    expect(wheelSteps()(turn(-100, 0, { ctrlKey: false }))).toBeNull()
    // A sideways turn with Ctrl held.
    expect(wheelSteps()(turn(0, 0))).toBeNull()
  })

  it('leaves a mostly sideways turn to the page, even with a little vertical drift', async () => {
    const { wheelSteps } = await import('../src/renderer/src/state/shortcuts')
    const read = wheelSteps()
    // A long horizontal swipe with a few pixels of drift must not add up to a text-size step.
    for (let i = 0; i < 20; i++) expect(read(turn(-5, i * 20, { deltaX: 120 }))).toBeNull()
    expect(read(turn(100, 500, { deltaX: 100 }))).toBeNull()
    // A turn that is mostly vertical still steps.
    expect(read(turn(-100, 600, { deltaX: 5 }))).toBe(1)
  })

  it("adds a pinch's small turns up, and starts again after a pause or a turn back", async () => {
    const { wheelSteps } = await import('../src/renderer/src/state/shortcuts')
    const read = wheelSteps()
    for (let i = 0; i < 9; i++) expect(read(turn(-10, i * 16))).toBe(0)
    expect(read(turn(-10, 150))).toBe(1)
    expect(read(turn(-60, 200))).toBe(0)
    // Turned back: the 60 px toward bigger is dropped.
    expect(read(turn(60, 220))).toBe(0)
    expect(read(turn(40, 240))).toBe(-1)
    expect(read(turn(-60, 300))).toBe(0)
    // After a pause the count starts again.
    expect(read(turn(-60, 1000))).toBe(0)
  })
})
