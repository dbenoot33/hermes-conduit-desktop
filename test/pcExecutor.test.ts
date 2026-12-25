import { describe, expect, it } from 'vitest'
import { Executor, elementsOf, parseKeys, pickWindow, windowsOf, type DriverClient } from '../src/main/pcExecutor'
import type { ToolResult } from '../src/main/pcDriver'
import { askingProfiles, requestsFrom, stopProfiles } from '../src/renderer/src/state/pcControl'
import { adoptBareBots, hasBareBots, pcAllowed } from '../src/shared/pcControl'
import { artifactFor, sha256 } from '../src/main/pcDriver'

const WINDOWS: ToolResult = {
  structuredContent: {
    windows: [
      { app_name: 'claude.exe', title: 'Claude', pid: 2, window_id: 20, z_index: 17 },
      { app_name: 'Notepad.exe', title: 'notes.txt - Notepad', pid: 3, window_id: 30, z_index: 5 },
      { app_name: 'Conduit.exe', title: 'CollaborativeIA control', pid: 1, window_id: 10, z_index: 99 },
      { app_name: 'Discord.exe', title: 'Discord', pid: 4, window_id: 40, z_index: 50, minimized: true }
    ]
  }
}

const TREE = '- Window "Notepad"\n  - [0] Document "Text editor" [actions=[set_value]]\n    - [1] Button "Close" [actions=[invoke]]\n  - Text "not numbered"'

class FakeDriver implements DriverClient {
  calls: { name: string; args: Record<string, unknown> }[] = []
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    this.calls.push({ name, args })
    if (name === 'list_windows') return WINDOWS
    if (name === 'get_window_state')
      return {
        content: [{ type: 'image', data: 'aGk=', mimeType: 'image/png' }],
        structuredContent: { snapshot_id: 's00000007', tree_markdown: TREE, window_title: 'notes.txt - Notepad', screenshot_width: 800, screenshot_height: 600 }
      }
    return { content: [{ type: 'text', text: `${name} ok` }] }
  }
}

describe('pcExecutor', () => {
  it('reads the numbered rows of the tree', () => {
    expect(elementsOf(TREE)).toEqual([
      { index: 0, role: 'Document', label: 'Text editor' },
      { index: 1, role: 'Button', label: 'Close' }
    ])
  })

  it('picks the front window, never its own bar or a minimized one, and an app by name', () => {
    const windows = windowsOf(WINDOWS)
    expect(pickWindow(windows, '')?.title).toBe('Claude')
    expect(pickWindow(windows, 'notepad')?.windowId).toBe(30)
    expect(pickWindow(windows, 'Discord')).toBeNull()
  })

  it('reads key combos the way computer_use writes them', () => {
    expect(parseKeys('ctrl+s')).toEqual({ key: 's', modifiers: ['ctrl'] })
    expect(parseKeys('Enter')).toEqual({ key: 'return', modifiers: [] })
    expect(parseKeys('cmd+shift+t')).toEqual({ key: 't', modifiers: ['cmd', 'shift'] })
  })

  it('captures a window, then clicks its element by that snapshot’s token', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake, 'win32')
    const capture = await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    expect(capture).toMatchObject({ ok: true, image: 'aGk=', app: 'Notepad.exe', width: 800 })
    expect(capture.elements?.[1]).toEqual({ index: 1, role: 'Button', label: 'Close' })
    await run.run('chat-1', { action: 'click', args: { element: 1 } })
    expect(fake.calls.at(-1)).toEqual({ name: 'click', args: { element_token: 's00000007:1', button: 'left' } })
    await run.run('chat-1', { action: 'type', args: { text: 'hello', delivery_mode: 'foreground' } })
    expect(fake.calls.slice(-2)).toEqual([
      { name: 'bring_to_front', args: { pid: 3, window_id: 30 } },
      { name: 'type_text', args: { pid: 3, window_id: 30, text: 'hello', delivery_mode: 'foreground' } }
    ])
    await run.run('chat-1', { action: 'key', args: { keys: 'ctrl+s' } })
    expect(fake.calls.at(-1)).toEqual({ name: 'press_key', args: { pid: 3, window_id: 30, key: 's', modifiers: ['ctrl'], delivery_mode: 'background' } })
  })

  // Desktop issue 1394: pcControl sets the hook on Linux, where the bar can't be kept out
  // of a desktop capture by content protection and steps aside for the read instead.
  it('runs a whole-screen capture through the hook, so a Linux bar can step aside', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake, 'linux')
    const order: string[] = []
    run.aroundScreenCapture = async capture => {
      order.push('hide')
      const result = await capture()
      order.push('show')
      return result
    }
    const screen = await run.run('chat-1', { action: 'capture', args: { app: 'screen' } })
    expect(order).toEqual(['hide', 'show'])
    expect(fake.calls.map(call => call.name)).toEqual(['get_desktop_state'])
    expect(screen).toMatchObject({ ok: true, message: 'The main screen. No element numbers here: capture one app to act by element.' })
  })

  it('types nothing when the window can’t come to the front', async () => {
    const fake = new FakeDriver()
    const real = fake.callTool.bind(fake)
    fake.callTool = async (name, args) => (name === 'bring_to_front' ? (fake.calls.push({ name, args }), { isError: true }) : real(name, args))
    const run = new Executor(fake, 'win32')
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    expect(await run.run('chat-1', { action: 'type', args: { text: 'hello', delivery_mode: 'foreground' } })).toMatchObject({ ok: false, code: 'not_in_front' })
    expect(fake.calls.some(c => c.name === 'type_text')).toBe(false)
  })

  // Desktop issue 1092: on a Mac the bot types without taking the user's window.
  it('types in the background on a Mac, and briefly in front only when asked', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake, 'darwin')
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    await run.run('chat-1', { action: 'type', args: { text: 'hello' } })
    expect(fake.calls.at(-1)).toEqual({ name: 'type_text', args: { pid: 3, window_id: 30, text: 'hello', delivery_mode: 'background' } })
    await run.run('chat-1', { action: 'key', args: { keys: 'enter', delivery_mode: 'foreground' } })
    expect(fake.calls.at(-1)).toEqual({ name: 'press_key', args: { pid: 3, window_id: 30, key: 'return', delivery_mode: 'foreground' } })
    expect(fake.calls.some(c => c.name === 'bring_to_front')).toBe(false)
  })

  it('aims focus_app without raising unless asked', async () => {
    const mac = new FakeDriver()
    const run = new Executor(mac, 'darwin')
    expect(await run.run('chat-1', { action: 'focus_app', args: { app: 'notepad' } })).toMatchObject({ ok: true })
    expect(mac.calls.some(c => c.name === 'bring_to_front')).toBe(false)
    await run.run('chat-1', { action: 'type', args: { text: 'x' } })
    expect(mac.calls.at(-1)?.args).toMatchObject({ pid: 3, window_id: 30 })
    await run.run('chat-1', { action: 'focus_app', args: { app: 'notepad', raise_window: true } })
    expect(mac.calls.at(-1)).toEqual({ name: 'bring_to_front', args: { pid: 3, window_id: 30 } })
    const win = new FakeDriver()
    await new Executor(win, 'win32').run('chat-1', { action: 'focus_app', args: { app: 'notepad' } })
    expect(win.calls.some(c => c.name === 'bring_to_front')).toBe(false)
  })

  it('types in the background on Windows too', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake, 'win32')
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    await run.run('chat-1', { action: 'type', args: { text: 'hi' } })
    expect(fake.calls.at(-1)).toEqual({ name: 'type_text', args: { pid: 3, window_id: 30, text: 'hi', delivery_mode: 'background' } })
    expect(fake.calls.some(c => c.name === 'bring_to_front')).toBe(false)
  })

  it('passes the driver’s verdict on to the bot', async () => {
    const fake = new FakeDriver()
    const real = fake.callTool.bind(fake)
    fake.callTool = async (name, args) => {
      if (name === 'type_text')
        return {
          content: [{ type: 'text', text: 'Sent, effect not verified: typed 2 characters' }],
          structuredContent: { effect: 'unverifiable', route: 'synthetic_events', delivery: { mode: 'background' }, escalation: { target: 'foreground', reason: 'effect_unconfirmed' }, hint: 'Capture to check.' }
        }
      if (name === 'press_key')
        return {
          isError: true,
          content: [{ type: 'text', text: 'Background delivery is not available.' }],
          structuredContent: { code: 'background_unavailable', suggestion: 'Retry this action with delivery_mode:"foreground".', escalation: { recommended: 'foreground', reason: 'route_unavailable' } }
        }
      return real(name, args)
    }
    const run = new Executor(fake, 'darwin')
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    expect(await run.run('chat-1', { action: 'type', args: { text: 'hi' } })).toEqual({
      ok: true,
      message: 'Sent, effect not verified: typed 2 characters',
      effect: 'unverifiable',
      route: 'synthetic_events',
      delivery: 'background',
      escalation: { target: 'foreground', reason: 'effect_unconfirmed' },
      hint: 'Capture to check.'
    })
    expect(await run.run('chat-1', { action: 'key', args: { keys: 'enter' } })).toMatchObject({
      ok: false,
      code: 'background_unavailable',
      escalation: { target: 'foreground', reason: 'route_unavailable' },
      hint: 'Retry this action with delivery_mode:"foreground".'
    })
  })

  it('says what to turn on while macOS hasn’t let the driver in, whatever the action (issue 2401)', async () => {
    const pending: DriverClient = {
      callTool: async () => ({ isError: true, content: [{ type: 'text', text: 'permissions_pending: …' }], structuredContent: { refusal: { code: 'permissions_pending', message: 'permissions_pending: …' } } })
    }
    for (const action of ['capture', 'list_apps', 'list_windows', 'focus_app']) {
      const result = await new Executor(pending).run('s', { action, args: { app: 'Calculator' } })
      expect(result, action).toMatchObject({ ok: false, code: 'needs_permission' })
      expect(result.message, action).toContain('Accessibility and Screen Recording')
    }
  })

  it('reads a refusal the driver sends without an error as a failure', async () => {
    const fake = new FakeDriver()
    const real = fake.callTool.bind(fake)
    fake.callTool = async (name, args) =>
      name === 'type_text' ? { structuredContent: { effect: 'refused', route: 'accessibility', error: { code: 'not_editable', hint: 'Pick a text field.' } } } : real(name, args)
    const run = new Executor(fake, 'darwin')
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    expect(await run.run('chat-1', { action: 'type', args: { text: 'hi' } })).toEqual({
      ok: false,
      message: 'The driver refused the action.',
      effect: 'refused',
      route: 'accessibility',
      hint: 'Pick a text field.',
      code: 'not_editable'
    })
  })

  it('keeps each chat’s window apart, and asks for a capture first', async () => {
    const run = new Executor(new FakeDriver())
    await run.run('chat-1', { action: 'capture', args: {} })
    expect(await run.run('chat-2', { action: 'click', args: { element: 1 } })).toMatchObject({ ok: false, code: 'no_target' })
  })

  it('clicks the whole screen in screen pixels', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake)
    await run.run('chat-1', { action: 'capture', args: { app: 'screen' } })
    expect(fake.calls[0]).toEqual({ name: 'get_desktop_state', args: { max_image_dimension: 1456 } })
    await run.run('chat-1', { action: 'right_click', args: { coordinate: [100, 200] } })
    expect(fake.calls.at(-1)).toEqual({ name: 'click', args: { scope: 'desktop', x: 100, y: 200, button: 'right' } })
    await run.run('chat-1', { action: 'scroll', args: { direction: 'down', coordinate: [5, 6] } })
    expect(fake.calls.at(-1)).toEqual({ name: 'scroll', args: { scope: 'desktop', x: 5, y: 6, direction: 'down', amount: 3 } })
  })

  it('captures again after an action when asked', async () => {
    const fake = new FakeDriver()
    const run = new Executor(fake)
    await run.run('chat-1', { action: 'capture', args: { app: 'notepad' } })
    const after = await run.run('chat-1', { action: 'click', args: { element: 0, capture_after: true } })
    expect(after.image).toBe('aGk=')
    expect(fake.calls.map(c => c.name).slice(-3)).toEqual(['click', 'list_windows', 'get_window_state'])
  })
})

describe('pcControl', () => {
  it('reads /pc/next and names the bot', () => {
    const body = { requests: [{ id: 'r1', session: 's1', chat: 'Tidy', action: 'capture', args: { mode: 'som' }, needs_ok: true }, { id: '' }] }
    expect(requestsFrom(body, 'nahida', 'Nahida', 'https://a.example', 'Home')).toEqual([
      { id: 'r1', session: 's1', chat: 'Tidy', action: 'capture', args: { mode: 'som' }, needs_ok: true, bot: 'Nahida', profile: 'nahida', host: 'https://a.example', hostName: 'Home' }
    ])
  })

  it('asks only for bots picked on this dashboard, still on it, once the driver is there', () => {
    const A = 'https://a.example'
    const state = { on: true, bots: [`${A}\nnahida`, `${A}\ngone`, 'https://b.example\nfurina'], driver: 'ready' } as never
    expect(askingProfiles(state, [{ name: 'nahida' }, { name: 'furina' }], A)).toEqual(['nahida'])
    // Desktop issue 729: the same name on another dashboard isn't ticked there.
    expect(askingProfiles(state, [{ name: 'nahida' }, { name: 'furina' }], 'https://b.example')).toEqual(['furina'])
    expect(askingProfiles(state, [{ name: 'nahida' }], '')).toEqual([])
    expect(askingProfiles({ ...(state as object), driver: 'missing' } as never, [{ name: 'nahida' }], A)).toEqual([])
    expect(askingProfiles({ ...(state as object), on: false } as never, [{ name: 'nahida' }], A)).toEqual([])
  })

  it('gives a list saved by name to the dashboard showing, once', () => {
    expect(adoptBareBots(['nahida', 'https://b.example\nfurina'], 'https://a.example')).toEqual(['https://a.example\nnahida', 'https://b.example\nfurina'])
    expect(adoptBareBots(['nahida'], '')).toEqual(['nahida'])
    expect(hasBareBots(['https://a.example\nnahida'])).toBe(false)
    expect(pcAllowed(['nahida'], 'https://a.example', 'nahida')).toBe(false)
  })

  it('tells Stop to this dashboard’s allowed bots and those it asked', () => {
    expect(stopProfiles(['https://a.example\nnahida', 'https://b.example\nfurina'], 'https://a.example', ['zhongli', 'nahida'])).toEqual(['nahida', 'zhongli'])
  })

  // Each pinned archive's real layout (desktop issue 725: the Mac archive has a
  // top-level folder, so the old path found nothing after unpacking; issue 1394:
  // the Linux tarballs keep the binary at the top, beside the SDK's libraries).
  // Checked against the pinned downloads; a new pin updates this list after listing it.
  it('points at the executable where each pinned archive keeps it', () => {
    const layouts: Record<string, string> = {
      'cua-driver-rs-0.52.0-windows-x86_64-binary.zip': 'cua-driver.exe',
      'cua-driver-rs-0.52.0-windows-arm64-binary.zip': 'cua-driver.exe',
      'cua-driver-rs-0.52.0-darwin-universal.tar.gz': 'cua-driver-rs-0.52.0-darwin-universal/CuaDriver.app/Contents/MacOS/cua-driver',
      'cua-driver-rs-0.52.0-linux-x86_64-binary.tar.gz': 'cua-driver',
      'cua-driver-rs-0.52.0-linux-arm64-binary.tar.gz': 'cua-driver'
    }
    for (const [platform, arch] of [['win32', 'x64'], ['win32', 'arm64'], ['darwin', 'arm64'], ['darwin', 'x64'], ['linux', 'x64'], ['linux', 'arm64']]) {
      const artifact = artifactFor(platform as NodeJS.Platform, arch as NodeJS.Architecture)!
      expect(layouts[artifact.file], artifact.file).toBe(artifact.binary)
    }
  })

  it('pins a driver build for Windows, the Mac and Linux', () => {
    expect(artifactFor('win32', 'x64')?.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(artifactFor('darwin', 'arm64')?.binary).toContain('cua-driver')
    expect(artifactFor('linux', 'x64')?.sha256).toBe('55c99ec4177170b1a440a5efd41e55bacae1e9fe257c96dcd9e5b81ef9085036')
    expect(artifactFor('linux', 'arm64')?.sha256).toBe('5c7d0a36c0e368fb2847f226ca1435c60bfb79ac3968d9b08a94d82c97da880a')
    expect(artifactFor('linux', 'arm64')?.binary).toBe('cua-driver')
    expect(sha256(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })
})
