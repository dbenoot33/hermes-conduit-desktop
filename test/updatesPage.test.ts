// @vitest-environment happy-dom
/**
 * Settings > Updates (#1236): CollaborativeIA for desktop and Hermes side by side, each with what is installed and what
 * is available; Windows & startup and Connection each keep one line that opens it; the rail's Settings button
 * carries a dot while a downloaded Conduit update waits for its restart.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../src/shared/i18n'
import type { UpdateState } from '../src/shared/updates'
import { settle } from './hookHarness'

const here = '../src/renderer/src/'
const load = async (path: string) => (await import(/* @vite-ignore */ `${here}${path}`)) as Record<string, unknown>

const copy: UpdateState = { current: '1.1.10', off: null, auto: true, phase: 'none' }
const calls: string[] = []
let checkAnswer: Record<string, unknown> = {}

function conduit(app: UpdateState) {
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    updates: {
      state: async () => app,
      onState: () => () => {},
      check: async () => app,
      download: async () => app,
      install: async () => calls.push('install'),
      setAuto: async () => app
    },
    httpOutcome: async (_method: string, path: string) => {
      if (path.startsWith('/api/hermes/update/check')) return { ok: true, result: checkAnswer }
      if (path === '/api/status') return { ok: true, result: { gateway_running: true, gateway_state: 'running', gateway_pid: 1, gateway_shared_with: [] } }
      if (path.startsWith('/api/plugins')) return { ok: false, error: 'no plugin', code: 404 }
      return { ok: true, result: {} }
    },
    rpcOutcome: async () => ({ ok: true, result: {} }),
    httpCancel: () => {},
    reconnect: async () => {}
  }
}

async function draw(node: unknown, wrap: 'dl' | 'div' = 'dl') {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(wrap, null, node as never)))
  for (let i = 0; i < 6; i++) await settle()
  return host
}

const rows = (host: HTMLElement, scope = '.updates-versions') => {
  const out: Record<string, string> = {}
  for (const list of host.querySelectorAll(scope)) {
    const [dts, dds] = [list.querySelectorAll(':scope > dt'), list.querySelectorAll(':scope > dd')]
    dts.forEach((dt, i) => (out[dt.textContent ?? ''] = dds[i]?.textContent ?? ''))
  }
  return out
}

beforeEach(() => {
  setLanguage('en')
  calls.length = 0
  checkAnswer = { update_available: false, can_apply: true, behind: 0, current_version: '0.23.0', install_method: 'git' }
  conduit(copy)
})
afterEach(() => {
  document.body.replaceChildren()
  vi.resetModules()
})

describe('Settings > Updates: CollaborativeIA for desktop', () => {
  const show = async (state: UpdateState) => {
    conduit(state)
    const { UpdatesSetting } = await load('components/UpdatesSetting.tsx')
    return draw(createElement(UpdatesSetting as never))
  }

  it('shows the installed version and the one available', async () => {
    const host = await show({ ...copy, phase: 'available', version: '1.1.11', auto: false })
    expect(host.querySelector('[data-setting="updates.app"]')?.textContent).toBe('CollaborativeIA for desktop')
    expect(rows(host)).toEqual({ Installed: '1.1.10', Available: '1.1.11' })
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toContain('Download')
  })

  it('says Up to date when nothing is newer, and Restart to Update once an update is downloaded', async () => {
    expect(rows(await show(copy))).toEqual({ Installed: '1.1.10', Available: 'Up to date' })
    document.body.replaceChildren()
    const host = await show({ ...copy, phase: 'ready', version: '1.1.11' })
    expect(rows(host).Available).toBe('1.1.11')
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Restart to Update')!.click())
    expect(calls).toEqual(['install'])
  })

  it('links the disk image on a Mac copy that is updated by hand, with no automatic installs to turn on', async () => {
    const host = await show({ ...copy, byHand: true, phase: 'available', version: '1.1.11' })
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Download')!.click())
    expect(open.mock.calls[0][0]).toBe('https://github.com/kaishi00/hermes-conduit-desktop/releases/download/v1.1.11/Conduit-mac.dmg')
    expect(host.querySelector('[role="switch"]')).toBeNull()
    expect(host.textContent).toContain('This copy is on a different drive from macOS')
  })

  it('does not call a copy that something else updates up to date', async () => {
    const host = await show({ ...copy, off: 'store' })
    expect(rows(host)).toEqual({ Installed: '1.1.10', Available: '—' })
    expect(host.textContent).toContain('The Microsoft Store keeps this copy up to date.')
  })
})

describe('Settings > Updates: Hermes, and Connection’s Gateway', () => {
  const show = async (part: 'update' | 'gateway') => {
    const { HostActions } = await load('components/HostActions.tsx')
    ;((await load('state/dashboardProfile.ts')).setDashboardProfilesHost as (host: string) => void)('https://a.example')
    return draw(createElement(HostActions as never, { host: 'https://a.example', connected: true, part } as never))
  }

  it('draws the Hermes version rows on Updates, and not the gateway', async () => {
    checkAnswer = { update_available: true, can_apply: true, behind: 3, current_version: '0.23.0', source_version: '0.24.0', install_method: 'git', commits: [] }
    const host = await show('update')
    expect(host.querySelector('[data-setting="updates.hermes"]')?.textContent).toBe('Hermes')
    expect(rows(host)).toEqual({ Installed: '0.23.0', Available: '0.24.0' })
    const buttons = [...host.querySelectorAll('button')].map(b => b.textContent)
    expect(buttons).toEqual(expect.arrayContaining(['Update Hermes', 'Check for Updates']))
    expect(buttons).not.toContain('Restart Gateway')
  })

  it('says Up to date for a Hermes that is not behind', async () => {
    expect(rows(await show('update'))).toEqual({ Installed: '0.23.0', Available: 'Up to date' })
  })

  it('keeps Restart Gateway on Connection, with no version rows', async () => {
    const host = await show('gateway')
    expect(host.querySelector('[data-setting="connection.gateway"]')).not.toBeNull()
    expect([...host.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Restart Gateway'])
    expect(host.querySelector('[data-setting="updates.hermes"]')).toBeNull()
    expect(host.querySelector('.updates-versions')).toBeNull()
  })
})

describe('the line that points at Updates', () => {
  it('says where the updates are, and its link opens Updates', async () => {
    const { UpdatesNotice } = await load('components/UpdatesSetting.tsx')
    const open = vi.fn()
    const host = await draw(createElement(UpdatesNotice as never, { text: 'Hermes updates are on the Updates page.', onOpen: open } as never))
    expect(host.textContent).toContain('Hermes updates are on the Updates page.')
    await act(async () => host.querySelector<HTMLButtonElement>('button.link')!.click())
    expect(open).toHaveBeenCalledOnce()
    expect(host.querySelector('button.link')?.textContent).toBe('Open Updates')
  })

  // Settings is drawn inside App, which a mounted test can't reach; the demo smoke (scripts/demo-smoke.mjs) clicks these links in a browser.
  // Read with every space taken out, and only the pieces that matter, so a reformat of the JSX around them breaks nothing.
  const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8').replace(/\s+/g, '')
  const at = (needle: string, from = 0) => app.indexOf(needle.replace(/\s+/g, ''), from)
  const viewAt = (name: string) => at(`view === '${name}'`)
  const notice = (text: string) => `<UpdatesNoticetext={t('${text}')}onOpen={()=>setPage('updates')}/>`
  it('reads App (positive control)', () => {
    expect(viewAt('updates')).toBeGreaterThan(-1)
    expect(viewAt('windows')).toBeGreaterThan(-1)
    expect(at('part="gateway"')).toBeGreaterThan(-1)
  })
  it('is on Windows & startup and, while a host is shown, on Connection, each opening the Updates page', () => {
    const windows = at(notice('CollaborativeIA and Hermes updates are in one place now.'))
    expect(windows).toBeGreaterThan(viewAt('windows'))
    expect(windows).toBeLessThan(viewAt('updates'))
    const connection = at(notice('Hermes updates are on the Updates page.'))
    expect(connection).toBeGreaterThan(-1)
    // Under the `status.url ?` that shows a host, and before the gateway line it sits above.
    expect(at('status.url?', connection - 80)).toBeGreaterThan(-1)
    expect(at('part="gateway"', connection)).toBeGreaterThan(connection)
    expect(at('part="gateway"', connection) - connection).toBeLessThan(200)
  })
  it('draws Conduit’s update and Hermes’ on the Updates page, Hermes only with a host', () => {
    const page = app.slice(viewAt('updates'), viewAt('updates') + 600)
    const conduit = page.indexOf('<UpdatesSetting/>')
    const hermes = page.indexOf('part="update"')
    expect(conduit).toBeGreaterThan(-1)
    expect(hermes).toBeGreaterThan(conduit)
    expect(page.slice(conduit, hermes)).toContain('status.url?')
  })
})

describe('the dot on the rail’s Settings button', () => {
  const rail = async (props: Record<string, unknown>) => {
    const { SectionRail } = await load('components/SectionRail.tsx')
    const { parseRailLayout } = await import('../src/renderer/src/state/railSections')
    const host = document.createElement('div')
    document.body.append(host)
    await act(async () =>
      createRoot(host).render(
        createElement(SectionRail as never, {
          layout: parseRailLayout(undefined),
          activeSection: 'chats',
          settingsSelected: false,
          showSidebarButton: false,
          onShowSidebar: () => {},
          pulseUnseen: 0,
          needsCount: 0,
          onSelect: () => {},
          onSettings: () => {},
          onChangeLayout: () => {},
          ...props
        } as never)
      )
    )
    return host.querySelector<HTMLElement>('nav.rail button.railbtn[title="Settings"]')!
  }

  it('shows with its own label while an update waits for a restart', async () => {
    const button = await rail({ settingsDot: true })
    expect(button.querySelector('.rail-dot')).not.toBeNull()
    expect(button.getAttribute('aria-label')).toBe('Settings, an update is ready')
  })

  it('is not there otherwise', async () => {
    const button = await rail({ settingsDot: false })
    expect(button.querySelector('.rail-dot')).toBeNull()
    expect(button.getAttribute('aria-label')).toBe('Settings')
  })

  const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8').replace(/\s+/g, ' ')
  it('is lit by Conduit’s own update being ready, and by nothing else', () => {
    expect(app).toContain("settingsDot={updateWaits(appUpdate)}")
    expect(app).toContain('const [appUpdate] = useAppUpdate()')
  })
})
