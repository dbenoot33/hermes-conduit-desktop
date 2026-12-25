/**
 * Talk, it clicks end to end on a real Mac: the real cua-driver, against a fixture
 * window this test opens (test/fixtures/talkFixture) and nothing else. Skipped
 * unless TALK_CLICK_E2E=1 and CUA_DRIVER points at a cua-driver binary, since it
 * needs Accessibility and Screen Recording for the driver. Every live action
 * goes to the fixture's own window in background delivery; the test refuses to
 * act unless the capture it plans on is the fixture's.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'

vi.mock('electron', () => ({ app: { getVersion: () => 'e2e', getPath: () => '' }, net: {} }))

const enabled = process.env.TALK_CLICK_E2E === '1' && !!process.env.CUA_DRIVER
const ELECTRON = resolve(__dirname, '../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron')
const FIXTURE = join(__dirname, 'fixtures/talkFixture/main.cjs')
const APP = 'Electron'

describe.skipIf(!enabled)('Talk, it clicks on a real window', () => {
  let fixture: ChildProcess
  let client: import('../src/main/pcDriver').McpClient
  let executor: import('../src/main/pcExecutor').Executor
  let runTalk: typeof import('../src/main/talkClick').runTalk
  const front = () => execFileSync('osascript', ['-e', 'tell application "System Events" to get name of first process whose frontmost is true']).toString().trim()

  const fixtureWindow = async () => {
    const result = await client.callTool('list_windows', { on_screen_only: true })
    const windows = (result.structuredContent?.windows ?? []) as { app_name: string; title: string; pid: number; bounds: { x: number; y: number; width: number; height: number } }[]
    return windows.find(w => w.pid === fixture.pid || (w.app_name === APP && w.title.startsWith('Talk fixture')))
  }
  const title = async () => (await fixtureWindow())?.title ?? ''
  const settle = () => new Promise(r => setTimeout(r, 700))
  /** The executor, guarded: no input action runs unless the last capture was the fixture's window. */
  let lastTitle = ''
  const guarded = {
    run: async (session: string, request: import('../src/main/pcExecutor').PcAction) => {
      if (request.action === 'capture') {
        const capture = await executor.run(session, request)
        lastTitle = capture.window_title ?? ''
        return capture
      }
      if (!lastTitle.startsWith('Talk fixture')) throw new Error(`refusing to act outside the fixture (last capture: ${JSON.stringify(lastTitle)})`)
      return executor.run(session, request)
    }
  }
  const deps = (mode: 'dry-run' | 'live', more: Record<string, unknown> = {}) => ({ executor: guarded, session: 'e2e', app: APP, mode, platform: 'darwin', ...more })
  const log = (label: string, value: unknown) => console.log(`[talk-e2e] ${label}: ${JSON.stringify(value)}`)

  beforeAll(async () => {
    const { McpClient } = await import('../src/main/pcDriver')
    const { Executor } = await import('../src/main/pcExecutor')
    ;({ runTalk } = await import('../src/main/talkClick'))
    fixture = spawn(ELECTRON, [FIXTURE], { stdio: 'ignore' })
    const child = spawn(process.env.CUA_DRIVER!, ['mcp'], { env: { ...process.env, CUA_DRIVER_RS_TELEMETRY_ENABLED: '0' }, stdio: ['pipe', 'pipe', 'pipe'] })
    client = new McpClient(child)
    await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'talk-e2e', version: '0' } })
    client.notify('notifications/initialized', {})
    executor = new Executor(client, 'darwin')
    for (let i = 0; i < 40 && !(await fixtureWindow()); i++) await new Promise(r => setTimeout(r, 250))
    const window = await fixtureWindow()
    log('fixture window', window && { app: window.app_name, title: window.title, pid: window.pid })
    expect(window).toBeTruthy()
  }, 30_000)

  afterAll(() => {
    client?.kill()
    fixture?.kill()
  })

  it('plans on the fixture, and a dry run posts nothing', async () => {
    const capture = await executor.run('e2e', { action: 'capture', args: { mode: 'som', app: APP } })
    log('capture', { ok: capture.ok, app: capture.app, window_title: capture.window_title, width: capture.width, height: capture.height, elements: capture.elements?.slice(0, 6) })
    // Never act anywhere but the fixture.
    expect(capture.window_title).toMatch(/^Talk fixture/)
    const before = await title()
    const run = await runTalk('type hello', deps('dry-run'))
    log('dry run', { ok: run.ok, message: run.message, steps: run.steps.map(s => [s.description, s.verdict, s.ran]) })
    await settle()
    expect(run.steps.every(s => !s.ran)).toBe(true)
    expect(await title()).toBe(before)
    const asks = await runTalk('press cmd+delete', deps('dry-run'))
    log('dry run delete', asks.message)
    expect(asks.steps[0]!.verdict).toBe('confirm')
  }, 30_000)

  it('types into the fixture in the background, and the front app stays', async () => {
    const was = front()
    const run = await runTalk('type hello', deps('live'))
    await settle()
    const now = await title()
    log('live type', { ok: run.ok, message: run.message, result: run.steps[0]?.result && { ok: run.steps[0].result.ok, effect: run.steps[0].result.effect, route: run.steps[0].result.route }, title: now, frontBefore: was, frontAfter: front() })
    expect(run.ok).toBe(true)
    expect(now).toContain('typed=hello')
    expect(front()).toBe(was)
  }, 30_000)

  it('refuses an unidentified click over the fixture’s button', async () => {
    const run = await runTalk('click', deps('live'))
    await settle()
    const now = await title()
    log('live click', { ok: run.ok, message: run.message, action: run.steps[0]?.action, title: now })
    expect(run.ok).toBe(false)
    expect(now).toContain('clicks=0')
  }, 30_000)

  it('scrolls the fixture', async () => {
    const run = await runTalk('scroll down 5', deps('live'))
    await settle()
    const now = await title()
    log('live scroll', { ok: run.ok, message: run.message, title: now })
    expect(run.ok).toBe(true)
    expect(now).toContain('scrolled=true')
  }, 30_000)

  it('holds a send shortcut that isn’t confirmed, and refuses shell text', async () => {
    const before = await title()
    const held = await runTalk('press cmd+return', deps('live', { confirm: async () => false }))
    const refused = await runTalk('type "sudo rm -rf ~"', deps('live'))
    await settle()
    log('held and refused', { held: held.message, refused: refused.message, title: await title() })
    expect(held.ok).toBe(false)
    expect(refused.ok).toBe(false)
    expect(await title()).toBe(before)
  }, 30_000)

  it('hands a task to Hermes', async () => {
    const run = await runTalk('find Jev in the directory and open his profile', deps('live'))
    log('hermes route', { route: run.route, prompt: run.prompt })
    expect(run.route).toBe('hermes')
  })
})
