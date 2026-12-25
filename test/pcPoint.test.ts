import { describe, expect, it, vi } from 'vitest'
import { Executor, framesOf, type Box, type DriverClient } from '../src/main/pcExecutor'
import type { ToolResult } from '../src/main/pcDriver'

vi.mock('electron', () => ({
  BrowserWindow: class {},
  globalShortcut: {},
  powerMonitor: { on: () => undefined },
  screen: { screenToDipRect: (_: unknown, box: Box) => ({ x: box.x / 2, y: box.y / 2, width: box.width / 2, height: box.height / 2 }) }
}))
const { outlineLayout, outlinePieces, piecePage, placeBeside, toScreen } = await import('../src/main/pcPoint')

// Show me where (desktop, after stephenlthorn's desktop#2067): the bot points at a control and the
// computer outlines it, pressing nothing; a click with confirm outlines its target and asks first.
const BOUNDS = { x: 100, y: 50, width: 800, height: 600 }
const ELEMENTS = [
  { element_index: 0, role: 'Document', label: 'Text editor', frame: { x: 110, y: 90, w: 780, h: 500 } },
  { element_index: 1, role: 'Button', label: 'Send', frame: { x: 820, y: 60, w: 60, h: 24 } }
]
const TREE = '- Window "Mail"\n  - [0] Document "Text editor"\n  - [1] Button "Send"\n  - [2] Button "Spool"'

class Fake implements DriverClient {
  calls: { name: string; args: Record<string, unknown> }[] = []
  bounds: Box = BOUNDS
  gone = false
  async callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    this.calls.push({ name, args })
    if (name === 'list_windows')
      return { structuredContent: { windows: this.gone ? [] : [{ app_name: 'Mail', title: 'Inbox', pid: 3, window_id: 30, z_index: 5, bounds: this.bounds }] } }
    if (name === 'get_window_state')
      return { structuredContent: { snapshot_id: 's1', tree_markdown: TREE, elements: ELEMENTS, window_bounds: BOUNDS, screenshot_width: 400, screenshot_height: 300 } }
    return { content: [{ type: 'text', text: `${name} ok` }] }
  }
}

const setup = async () => {
  const fake = new Fake()
  const run = new Executor(fake, 'darwin')
  const shown: { box: Box; label: string; seconds: number }[] = []
  let cleared = 0
  run.outline = { show: (box, label, seconds) => shown.push({ box, label, seconds }), clear: () => void cleared++ }
  await run.run('chat', { action: 'capture', args: { app: 'mail' } })
  return { fake, run, shown, cleared: () => cleared }
}

describe('Show me where', () => {
  it('reads both trees at a capture, keeping each element’s frame', async () => {
    const { fake } = await setup()
    expect(fake.calls.find(c => c.name === 'get_window_state')?.args).toMatchObject({ tree_format: 'both' })
    const frames = framesOf(ELEMENTS, TREE)
    expect(frames.get(1)).toEqual({ box: { x: 820, y: 60, width: 60, height: 24 }, role: 'Button', label: 'Send' })
    // A row the structured list left out is known, with no place.
    expect(frames.get(2)).toEqual({ box: null, role: 'Button', label: 'Spool' })
  })

  it('outlines an element where the capture found it and presses nothing', async () => {
    const { fake, run, shown } = await setup()
    const answer = await run.run('chat', { action: 'point', args: { element: 1, label: 'Send button', seconds: 12 } })
    expect(answer).toMatchObject({ ok: true })
    expect(answer.message).toContain('Nothing was clicked')
    expect(shown).toEqual([{ box: { x: 820, y: 60, width: 60, height: 24 }, label: 'Send button', seconds: 12 }])
    expect(fake.calls.some(c => ['click', 'double_click', 'press_key', 'type_text'].includes(c.name))).toBe(false)
  })

  it('places a screenshot coordinate in the window, and caps the seconds', async () => {
    const { run, shown } = await setup()
    await run.run('chat', { action: 'point', args: { coordinate: [200, 100], seconds: 99 } })
    // 800 px wide window, 400 px screenshot: two screen units per pixel, a 28-unit square around the point.
    expect(shown[0]).toEqual({ box: { x: 486, y: 236, width: 28, height: 28 }, label: '', seconds: 30 })
  })

  it('refuses a window that moved, an element with no place and one not in the capture', async () => {
    const { fake, run, shown } = await setup()
    expect(await run.run('chat', { action: 'point', args: { element: 2 } })).toMatchObject({ ok: false, code: 'no_frame' })
    expect(await run.run('chat', { action: 'point', args: { element: 7 } })).toMatchObject({ ok: false, code: 'stale' })
    fake.bounds = { ...BOUNDS, x: 140 }
    expect(await run.run('chat', { action: 'point', args: { element: 1 } })).toMatchObject({ ok: false, code: 'stale' })
    expect(shown).toEqual([])
  })

  it('takes the outline away at the next action, but not for a wait or another point', async () => {
    const { run, cleared } = await setup()
    const before = cleared()
    await run.run('chat', { action: 'point', args: { element: 1 } })
    await run.run('chat', { action: 'wait', args: { seconds: 0 } })
    expect(cleared()).toBe(before)
    await run.run('chat', { action: 'capture', args: { app: 'mail' } })
    expect(cleared()).toBe(before + 1)
  })

  it('asks before a click with confirm, and clicks only on Click', async () => {
    const { fake, run } = await setup()
    const asked: unknown[] = []
    let reply: 'yes' | 'no' | 'stopped' = 'no'
    const confirm = async (box: Box | null, what: string, app: string) => {
      asked.push({ box, what, app })
      return reply
    }
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } }, confirm)).toMatchObject({ ok: false, code: 'declined' })
    expect(asked).toEqual([{ box: { x: 820, y: 60, width: 60, height: 24 }, what: '“Send”', app: 'Mail' }])
    expect(fake.calls.some(c => c.name === 'click')).toBe(false)
    reply = 'stopped'
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } }, confirm)).toMatchObject({ ok: false, code: 'stopped' })
    reply = 'yes'
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } }, confirm)).toMatchObject({ ok: true })
    expect(fake.calls.at(-1)).toEqual({ name: 'click', args: { element_token: 's1:1', button: 'left' } })
    // No place to outline is still asked, by name.
    await run.run('chat', { action: 'click', args: { element: 2, confirm: true } }, confirm)
    expect(asked.at(-1)).toEqual({ box: null, what: '“Spool”', app: 'Mail' })
  })

  it('refuses a Click whose window moved or closed while the ask was up, for every click verb', async () => {
    const { fake, run } = await setup()
    const clicks = () => fake.calls.filter(c => ['click', 'double_click'].includes(c.name))

    for (const action of ['click', 'double_click', 'right_click', 'middle_click']) {
      fake.bounds = BOUNDS
      const before = clicks().length
      const confirm = async () => {
        fake.bounds = { ...BOUNDS, x: 140 }
        return 'yes' as const
      }
      const answer = await run.run('chat', { action, args: { element: 1, confirm: true } }, confirm)
      expect(answer).toMatchObject({ ok: false, code: 'stale' })
      expect(answer.message).toContain('while asking')
      expect(clicks().length).toBe(before)
    }

    // A coordinate confirm is held to the same re-validation after the answer.
    fake.bounds = BOUNDS
    let clicksBefore = clicks().length
    const confirmPoint = async () => {
      fake.bounds = { ...BOUNDS, y: 90 }
      return 'yes' as const
    }
    expect(await run.run('chat', { action: 'click', args: { coordinate: [200, 100], confirm: true } }, confirmPoint)).toMatchObject({ ok: false, code: 'stale' })
    expect(clicks().length).toBe(clicksBefore)

    // A window that closed while the card was up is refused too.
    fake.bounds = BOUNDS
    clicksBefore = clicks().length
    const confirmGone = async () => {
      fake.gone = true
      return 'yes' as const
    }
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } }, confirmGone)).toMatchObject({ ok: false, code: 'stale' })
    expect(clicks().length).toBe(clicksBefore)

    // Control: the window stays put, so the answered click goes through.
    fake.bounds = BOUNDS
    fake.gone = false
    const reply = async () => 'yes' as const
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } }, reply)).toMatchObject({ ok: true })
    expect(fake.calls.at(-1)).toEqual({ name: 'click', args: { element_token: 's1:1', button: 'left' } })
  })

  it('never clicks a confirm with no way to ask', async () => {
    const fake = new Fake()
    const run = new Executor(fake, 'win32')
    await run.run('chat', { action: 'capture', args: { app: 'mail' } })
    expect(await run.run('chat', { action: 'click', args: { element: 1, confirm: true } })).toMatchObject({ ok: false, code: 'unsupported_action' })
    expect(await run.run('chat', { action: 'point', args: { element: 1 } })).toMatchObject({ ok: false, code: 'unsupported_action' })
    expect(fake.calls.some(c => c.name === 'click')).toBe(false)
  })
})

describe('the outline on the screen', () => {
  const area = { x: 0, y: 0, width: 1000, height: 700 }

  it('maps the driver’s frames to Electron’s on each platform', () => {
    const box = { x: 200, y: 100, width: 40, height: 20 }
    expect(toScreen(box, 'darwin')).toEqual(box)
    expect(toScreen(box, 'win32')).toEqual({ x: 100, y: 50, width: 20, height: 10 })
    expect(toScreen(box, 'linux', 2)).toEqual({ x: 100, y: 50, width: 20, height: 10 })
  })

  it('puts the label under the ring, or over it at the bottom of the screen', () => {
    expect(outlineLayout({ x: 100, y: 100, width: 60, height: 20 }, 'Send', area)).toEqual({
      ring: { x: 96, y: 96, width: 68, height: 28 },
      label: { x: 96, y: 130, width: 80, height: 28 }
    })
    expect(outlineLayout({ x: 100, y: 660, width: 60, height: 20 }, 'Send', area).label?.y).toBe(622)
    expect(outlineLayout({ x: 100, y: 100, width: 60, height: 20 }, '', area).label).toBeNull()
  })

  it('draws one see-through window on the Mac and Windows, solid edges on Linux', () => {
    const box = { x: 100, y: 100, width: 60, height: 20 }
    expect(outlinePieces(box, 'Send', area, 'win32')).toEqual([{ bounds: { x: 96, y: 96, width: 80, height: 62 }, kind: 'whole' }])
    expect(outlinePieces(box, 'Send', area, 'linux').map(p => p.kind)).toEqual(['edge', 'edge', 'edge', 'edge', 'label'])
    expect(piecePage('label', '<b>Send</b>')).toContain('&lt;b&gt;Send&lt;/b&gt;')
    expect(piecePage('label', 'x')).toContain('<title>CollaborativeIA control</title>')
  })

  it('puts the click’s ask beside the target, on its screen', () => {
    expect(placeBeside({ x: 400, y: 100, width: 60, height: 20 }, { width: 440, height: 250 }, area)).toEqual({ x: 210, y: 134 })
    expect(placeBeside({ x: 950, y: 600, width: 40, height: 20 }, { width: 440, height: 250 }, area)).toEqual({ x: 560, y: 336 })
  })
})
