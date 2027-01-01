import { beforeEach, expect, it, vi } from 'vitest'

const ran = vi.hoisted(() => [] as { action: string; args: Record<string, unknown> }[])
const on = vi.hoisted(() => ({ value: true }))
vi.mock('electron', () => ({ app: { getPath: () => '' }, BrowserWindow: class {}, dialog: {}, globalShortcut: {}, nativeTheme: {}, screen: {}, powerMonitor: {}, net: {} }))
vi.mock('../src/main/settings', async original => ({ ...(await original<object>()), pcControlSettings: () => ({ on: on.value, name: '', bots: [], id: 'x' }) }))
vi.mock('../src/main/pcDriver', async original => ({ ...(await original<object>()), driverPath: () => '/driver', driver: async () => ({}), stopDriver: () => undefined }))
vi.mock('../src/main/pcExecutor', async original => ({
  ...(await original<object>()),
  Executor: class {
    forget() {}
    async run(_session: string, request: { action: string; args: Record<string, unknown> }) {
      ran.push(request)
      return request.action === 'capture' ? { ok: true, app: 'Safari', window_title: 'News', width: 800, height: 600, elements: [] } : { ok: true, message: '' }
    }
  }
}))
const { runVoiceScroll } = await import('../src/main/pcControl')
const window = { isDestroyed: () => false, once: () => undefined, removeListener: () => undefined } as never
const front = () => null

beforeEach(() => {
  ran.length = 0
  on.value = true
})

it('scrolls the window in front, and names no app', async () => {
  expect((await runVoiceScroll('scroll down', window, front)).ok).toBe(true)
  expect(ran.map(r => r.action)).toContain('scroll')
  expect(ran[0]).toMatchObject({ action: 'capture', args: { app: '', front } })
})

it('refuses anything but a scroll, whatever its page asks for', async () => {
  for (const text of ['click', 'open safari', 'press enter', 'type hello', 'scroll down and click', '', null, { text: 'scroll down' }]) expect((await runVoiceScroll(text, window, front)).ok, String(text)).toBe(false)
  expect(ran).toEqual([])
})

it('does nothing while Control from Hermes is off', async () => {
  on.value = false
  expect(await runVoiceScroll('scroll down', window, front)).toEqual({ ok: false, message: 'Turn on Control from Hermes in Settings first.' })
  expect(ran).toEqual([])
})
