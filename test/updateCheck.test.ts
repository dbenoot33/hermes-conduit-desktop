// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GatewayError } from '../src/renderer/src/gateway'
import { setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { parseUpdate } from '../src/renderer/src/state/plugins'
import { lacksPluginCheck, parseHubUpdates, parsePluginUpdates } from '../src/renderer/src/state/updateCheck'
import { settle } from './hookHarness'

const HOST_A = 'https://a.example'
const HOST_B = 'https://b.example'

const row = (name: string, kind: string, available: boolean | null, more: Record<string, unknown> = {}) => ({
  name, class: kind, current: 'a1', latest: 'b2', update_available: available, needs_fixing: null, min_hermes: null, reason: '', ...more
})
const listed = (name: string, folder = name) => ({ name, key: name, source: 'git', status: 'enabled', install_dir: `/home/me/.hermes/plugins/${folder}` })
/** `plugins.manage` `check` as Hermes answers it (a4059445, captured from its own code): a row is named by the plugin's folder. */
const CHECK = {
  check_results: [
    row('conduit_push', 'git', true),
    row('gone', 'git', null, { reason: "ls-remote failed: fatal: '/nowhere' does not appear to be a git repository\nfatal: Could not read" }),
    row('handmade', 'manual', null, { reason: 'no provenance; not auto-updatable' }),
    row('moved', 'git', null, { needs_fixing: 'update_url mismatch' }),
    row('notes', 'git', false),
    row('weather-repo', 'git', true),
    row('maps', 'catalog', true)
  ],
  plugins: [listed('conduit_push'), listed('gone'), listed('handmade'), listed('moved'), listed('notes'), listed('weather', 'weather-repo'), listed('maps')]
}

describe('reading what has an update', () => {
  it('lists what Conduit can update by its folder, and what Hermes could not check', () => {
    const found = parsePluginUpdates(CHECK)
    expect(found.updates).toEqual([{ folder: 'weather-repo', name: 'weather' }, { folder: 'maps', name: 'maps' }])
    expect(found.problems.map(p => [p.name, p.reason])).toEqual([
      ['gone', "ls-remote failed: fatal: '/nowhere' does not appear to be a git repository"],
      ['moved', 'update_url mismatch']
    ])
  })

  it('never reads an answer without a check as up to date', () => {
    expect(() => parsePluginUpdates({ ok: true })).toThrow()
    expect(() => parseHubUpdates({})).toThrow()
  })

  it('knows a Hermes that predates the plugin check', () => {
    expect(lacksPluginCheck(new GatewayError('unknown plugins action: check', 4017))).toBe(true)
    expect(lacksPluginCheck(new GatewayError('unknown method', -32601))).toBe(true)
    expect(lacksPluginCheck(new GatewayError('boom', 5026))).toBe(false)
  })

  it('keeps apart the hub skills Hermes updates itself and a plugin catalog it wants reviewed', () => {
    expect(
      parseHubUpdates({
        updates: [{ name: 'pdf', identifier: 'skills-sh/a/pdf' }, { name: 'Acme', identifier: 'plugin.0f:acme' }],
        provider_errors: [{ source: 'plugin.1a', code: 'timeout', message: "The catalog didn't answer." }]
      })
    ).toEqual({ names: ['pdf'], review: ['Acme'], problems: ["The catalog didn't answer."] })
  })

  it('reads an update the security scan blocked as refused, not updated', () => {
    expect(() => parseUpdate({ ok: false, scan_blocked: true, error: 'The security scan blocked it' })).toThrow('The security scan blocked it')
    expect(parseUpdate({ ok: false, consent_required: true, delta_lines: ['Adds a tool'] })).toEqual({ kind: 'consent', lines: ['Adds a tool'] })
    expect(parseUpdate({ ok: true, unchanged: true })).toEqual({ kind: 'upToDate' })
  })
})

type Answer = { ok: boolean; result?: unknown; error?: string; code?: number }
let shown = HOST_A
let sent: { host: string; call: string; body?: Record<string, unknown> }[] = []
let hub: () => Answer | Promise<Answer>
let check: () => Answer
let update: (name: string, accept: boolean) => Answer | Promise<Answer>
let action: Record<string, unknown>
let installed: Record<string, unknown>[]
let restart: () => Answer
const ok = (result: unknown): Answer => ({ ok: true, result })
const roots: Root[] = []

beforeEach(() => {
  localStorage.clear()
  localStorage.setItem('conduit.capabilities.tab', 'plugins')
  shown = HOST_A
  setDashboardProfilesHost(HOST_A)
  sent = []
  hub = () => ok({ updates: [{ name: 'pdf', identifier: 'skills-sh/a/pdf' }, { name: 'mine', identifier: 'github/a/mine' }] })
  installed = []
  restart = () => ok({ ok: true })
  check = () => ok(CHECK)
  update = () => ok({ ok: true, unchanged: false, restart_required: false })
  action = { running: false, exit_code: 0, lines: [] }
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: async (method: string, path: string, body?: Record<string, unknown>, _timeout?: unknown, host?: string) => {
      if (host !== undefined && host !== shown) return { ok: false, error: 'That Hermes is no longer shown.' }
      sent.push({ host: shown, call: `${method} ${path}`, body })
      if (path.startsWith('/api/skills/hub/updates')) return hub()
      if (path.startsWith('/api/skills/hub/update')) return ok({ ok: true, name: 'skills-update' })
      if (path.startsWith('/api/actions/skills-update')) return ok(action)
      if (path === '/api/gateway/restart') return restart()
      if (path.startsWith('/api/actions/gateway-restart')) return ok({ running: false, exit_code: 0, lines: [] })
      if (path === '/api/status') return ok({ gateway_running: true, gateway_state: 'running' })
      if (path.startsWith('/api/skills')) return ok([])
      if (path.startsWith('/api/dashboard/plugins/hub')) return ok({ plugins: installed })
      if (path === '/api/plugins/conduit_push/plugin-catalog') return ok({ entries: [] })
      return ok({})
    },
    rpcOutcome: async (method: string, params?: Record<string, unknown>, host?: string) => {
      if (host !== undefined && host !== shown) return { ok: false, error: 'That Hermes is no longer shown.' }
      sent.push({ host: shown, call: `${method} ${String(params?.action ?? '')}`, body: params })
      if (method === 'plugins.manage' && params?.action === 'check') return check()
      if (method === 'plugins.manage' && params?.action === 'update') return update(String(params.name), params.accept_capabilities === true)
      if (method === 'plugins.manage') return ok({ plugins: [] })
      return { ok: false, error: 'unavailable', reason: 'CONNECTORS_UNAVAILABLE' }
    }
  }
})
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  document.body.innerHTML = ''
})

async function mount(path: string, name: string, props: Record<string, unknown> = {}) {
  const module = (await import(/* @vite-ignore */ path)) as Record<string, unknown>
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  roots.push(root)
  const draw = (next: Record<string, unknown>) => act(() => root.render(createElement(module[name] as never, next as never)))
  draw(props)
  await settle()
  return draw
}
const page = () => mount('../src/renderer/src/components/CapabilitiesPage.tsx', 'CapabilitiesPage', { bots: [], profile: 'work', host: HOST_A, onBack: () => undefined })
const dialogs = () => mount('../src/renderer/src/components/Dialogs.tsx', 'DialogHost')
const sheet = () => document.querySelector<HTMLElement>('.updates-sheet')!
const part = (name: 'hub' | 'plugins') => sheet().querySelector<HTMLElement>(`[data-updates="${name}"]`)!
const button = (label: string, within: ParentNode = document) => {
  const found = [...within.querySelectorAll('button')].find(b => b.textContent?.trim() === label)
  if (!found) throw new Error(`no button "${label}" in ${within.textContent}`)
  return found
}
const press = async (label: string, within?: ParentNode) => {
  act(() => button(label, within).click())
  await settle()
  await settle()
}
/** Off, but still where the keyboard is. */
const held = (b: HTMLButtonElement) => b.disabled || b.getAttribute('aria-disabled') === 'true'
const calls = (call: string) => sent.filter(s => s.call.startsWith(call))
const line = (name: string) => [...part('plugins').querySelectorAll('.updates-row')].find(r => r.querySelector('strong')?.textContent === name)!.textContent

describe('Check for Updates on Skills & tools', () => {
  it('asks only when pressed, for the bot shown, with hub skills as one group and plugins picked one by one', async () => {
    await page()
    expect(calls('plugins.manage check')).toEqual([])
    await press('Check for Updates')
    expect(calls('plugins.manage check')[0]!.body).toMatchObject({ profile: 'work' })
    expect(calls('GET /api/skills/hub/updates')[0]!.call).toContain('profile=work')
    expect(part('hub').textContent).toContain('pdf and mine')
    expect(part('hub').querySelectorAll('input')).toHaveLength(0)
    expect([...part('plugins').querySelectorAll('label')].map(l => l.textContent)).toEqual(['weather', 'maps'])
    expect(part('plugins').textContent).not.toContain('conduit_push')
    expect(line('gone')).toContain('ls-remote failed')

    act(() => part('plugins').querySelectorAll('input')[1]!.click())
    await press('Update Selected (1)')
    expect(calls('plugins.manage update').map(c => c.body!.name)).toEqual(['weather-repo'])
    expect(line('weather')).toContain('Updated')
    expect(button('Update Selected (0)').disabled).toBe(true)
  })

  it('keeps one half when the other fails, and says an old Hermes needs an update', async () => {
    check = () => ({ ok: false, error: 'unknown plugins action: check', code: 4017 })
    await page()
    await press('Check for Updates')
    expect(part('plugins').textContent).toContain('Update Hermes to check plugins for updates.')
    expect(part('plugins').textContent).not.toContain('up to date')
    expect(part('hub').textContent).toContain('pdf and mine')
    check = () => ok(CHECK)
    await press('Try Again')
    expect(line('weather')).toBe('weather')
  })

  it('goes on past a plugin that fails or asks for more, and applies one that asks only once its lines are accepted', async () => {
    const names = ['good', 'widened', 'broken', 'scanned']
    check = () => ok({ check_results: [...names, 'last'].map(name => row(name, 'git', true)), plugins: [] })
    update = (name, accept) =>
      name === 'widened' && !accept
        ? ok({ ok: false, consent_required: true, delta_lines: ['Adds a tool', 'Reads your files'] })
        : name === 'broken'
          ? { ok: false, error: 'git pull failed', code: 4021 }
          : name === 'scanned'
            ? ok({ ok: false, scan_blocked: true, error: 'The security scan blocked it' })
            : ok({ ok: true, unchanged: name === 'last', restart_required: true })
    await dialogs()
    await page()
    await press('Check for Updates')
    await press('Update Selected (5)')
    expect(calls('plugins.manage update').map(c => c.body!.name)).toEqual([...names, 'last'])
    expect(calls('plugins.manage update').some(c => 'accept_capabilities' in c.body! || 'force' in c.body!)).toBe(false)
    expect(line('good')).toContain('Updated')
    expect(line('broken')).toContain('git pull failed')
    expect(line('scanned')).toContain('The security scan blocked it')
    expect(line('last')).toContain('last is up to date.')
    expect(sheet().textContent).toContain('Restart the gateway to apply plugin changes.')

    await press('Review Update')
    const dialog = document.querySelector<HTMLElement>('.conduit-dialog')!
    expect(dialog.textContent).toContain('Adds a tool')
    expect(dialog.textContent).toContain('Reads your files')
    await press('Cancel', dialog)
    expect(calls('plugins.manage update')).toHaveLength(5)
    await press('Review Update')
    await press('Apply Update')
    expect(calls('plugins.manage update').slice(5).map(c => [c.body!.name, c.body!.accept_capabilities])).toEqual([['widened', true]])
    expect(line('widened')).toContain('Updated')
  })

  it('never sends a second plugin update while one is on its way, from a batch or from a review', async () => {
    const release: (() => void)[] = []
    check = () => ok({ check_results: ['widened', 'slow', 'later'].map(name => row(name, 'git', true)), plugins: [] })
    update = (name, accept) =>
      name === 'widened' && !accept
        ? ok({ ok: false, consent_required: true, delta_lines: ['Adds a tool'] })
        : new Promise(resolve => release.push(() => resolve(ok({ ok: true, restart_required: false }))))
    await dialogs()
    await page()
    await press('Check for Updates')
    act(() => part('plugins').querySelectorAll('input')[2]!.click())
    await press('Update Selected (2)')
    // The batch is on its second plugin; the first one waits for a review.
    expect(calls('plugins.manage update').map(c => c.body!.name)).toEqual(['widened', 'slow'])
    expect(button('Review Update').disabled).toBe(true)
    release[0]!()
    await settle()
    await settle()

    act(() => part('plugins').querySelectorAll('input')[0]!.click())
    await press('Review Update')
    await press('Apply Update')
    expect(calls('plugins.manage update')).toHaveLength(3)
    expect(button('Update Selected (1)').disabled).toBe(true)
    await press('Update Selected (1)')
    expect(calls('plugins.manage update')).toHaveLength(3)
    release[1]!()
    await settle()
    await settle()
    expect(line('widened')).toContain('Updated')
    expect(button('Update Selected (1)').disabled).toBe(false)
  })

  it('tries only the half that failed again, so the plugins keep how their updates went', async () => {
    const found = hub
    hub = () => ({ ok: false, error: 'Update check failed', code: 502 })
    await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    expect(line('weather')).toContain('Updated')
    hub = found
    await press('Try Again')
    expect(part('hub').textContent).toContain('pdf and mine')
    expect(line('weather')).toContain('Updated')
    expect(calls('plugins.manage check')).toHaveLength(1)
  })

  it('asks nothing again when opened while the hub is still being asked, so the plugins keep how their updates went', async () => {
    let release = () => {}
    const answer = hub()
    hub = () => new Promise(resolve => (release = () => resolve(answer)))
    await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    expect(line('weather')).toContain('Updated')
    await press('Done')
    await press('Checking…')
    expect(line('weather')).toContain('Updated')
    expect(calls('plugins.manage check')).toHaveLength(1)
    expect(calls('GET /api/skills/hub/updates')).toHaveLength(1)
    release()
    await settle()
    expect(part('hub').textContent).toContain('pdf and mine')

    // Opened anew with nothing on its way, both answer afresh.
    hub = () => answer
    await press('Done')
    await press('Check for Updates')
    expect(calls('plugins.manage check')).toHaveLength(2)
    expect(calls('GET /api/skills/hub/updates')).toHaveLength(2)
  })

  it('offers Try Again for a catalog the hub could not ask, and asks only the hub', async () => {
    const problem = { source: 'plugin.1a', code: 'timeout', message: "The catalog didn't answer." }
    const updates = [{ name: 'pdf', identifier: 'skills-sh/a/pdf' }]
    hub = () => ok({ updates, provider_errors: [problem] })
    await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    expect(part('hub').textContent).toContain("The catalog didn't answer.")
    hub = () => ok({ updates })
    await press('Try Again')
    expect(part('hub').textContent).not.toContain("The catalog didn't answer.")
    expect(line('weather')).toContain('Updated')
    expect(calls('plugins.manage check')).toHaveLength(1)
    expect([...sheet().querySelectorAll('button')].some(b => b.textContent === 'Try Again')).toBe(false)
  })

  it("holds the Plugins tab's restart while a plugin's own update runs, also once another one's is done", async () => {
    const release: (() => void)[] = []
    const row = (name: string) => ({ name, source: 'user', runtime_status: 'enabled', can_remove: true, path: `/h/plugins/${name}` })
    installed = [row('notes'), row('timer')]
    await dialogs()
    await page()
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(false)
    update = () => new Promise(resolve => release.push(() => resolve(ok({ ok: true, unchanged: true }))))
    for (const name of ['notes', 'timer']) {
      act(() => [...document.querySelectorAll<HTMLButtonElement>('.cap-row-text')].find(b => b.querySelector('strong')?.textContent === name)!.click())
      await settle()
      await press('Update')
    }
    expect(release).toHaveLength(2)
    expect(held(button('Restart Hermes'))).toBe(true)
    release[0]!()
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(true)
    release[1]!()
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(false)
  })

  const restartButtons = () => [...document.querySelectorAll<HTMLButtonElement>('button')].filter(b => b.textContent === 'Restart Hermes')
  /** The tab's button, not the one in the sheet over it. */
  const tabRestart = () => restartButtons().find(b => !b.closest('.updates-sheet'))!
  /** The tab and the sheet each have a change that waits for the restart. */
  const bothAsk = async () => {
    installed = [{ name: 'notes', source: 'user', runtime_status: 'enabled', can_remove: true, path: '/h/plugins/notes' }]
    update = () => ok({ ok: true, unchanged: false, restart_required: true })
    await dialogs()
    await page()
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    await press('Check for Updates')
    await press('Update Selected (2)')
    expect(restartButtons()).toHaveLength(2)
  }
  const restartEnds = () => act(() => new Promise<void>(resolve => setTimeout(resolve, 1700)))

  it('asks for a restart nowhere once one from either place is back (hermes-conduit#5482)', async () => {
    await bothAsk()
    await press('Restart Hermes', sheet())
    // On its way: still said, and not asked for twice.
    expect(restartButtons().map(held)).toEqual([true, true])
    const said = () => [...sheet().querySelectorAll('.host-status')]
    const line = said()[0]
    await restartEnds()
    expect(restartButtons()).toHaveLength(0)
    expect(calls('POST /api/gateway/restart')).toHaveLength(1)
    // It says so for a moment, in the line that said how it went, so a screen reader hears it; then it goes.
    expect(said()).toEqual([line])
    // Once: not on the tab behind the sheet too.
    expect(document.querySelectorAll('.host-status')).toHaveLength(1)
    expect(line!.textContent).toContain('Gateway restarted')
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 2050)))
    expect(said()).toEqual([])
    // A later change asks again.
    await press('Done')
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    expect(restartButtons().map(held)).toEqual([false])
  })

  it('says a restart where it was asked: a failed one once, and a later success from the other place only there', async () => {
    await bothAsk()
    const statuses = () => [...document.querySelectorAll('.host-status')]
    restart = () => ({ ok: false, error: 'No gateway to restart' })
    await press('Restart Hermes', sheet())
    // The failure is said in the sheet alone, where its button was pressed; the tab still asks.
    expect(statuses()).toHaveLength(1)
    expect(sheet().contains(statuses()[0]!)).toBe(true)
    expect(statuses()[0]!.textContent).toContain('No gateway to restart')
    expect(restartButtons()).toHaveLength(2)
    // Now the tab's button works: the steps and the outcome are said in the tab alone, not in the sheet behind it.
    restart = () => ok({ ok: true })
    act(() => tabRestart().click())
    await settle()
    await settle()
    expect(restartButtons().map(held)).toEqual([true, true])
    expect(statuses()).toHaveLength(1)
    expect(sheet().contains(statuses()[0]!)).toBe(false)
    await restartEnds()
    expect(statuses()).toHaveLength(1)
    expect(statuses()[0]!.textContent).toContain('Gateway restarted')
    expect(sheet().contains(statuses()[0]!)).toBe(false)
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 2050)))
    expect(statuses()).toHaveLength(0)
  })

  it('says a restart back once when a newer change keeps the reminder up', async () => {
    await bothAsk()
    await press('Done')
    const statuses = () => [...document.querySelectorAll('.host-status')]
    const notesSwitch = () => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!
    // A change lands while the tab's restart runs, so the reminder stays after it comes back.
    act(() => tabRestart().click())
    await settle()
    act(() => notesSwitch().click())
    await settle()
    act(() => notesSwitch().click())
    await settle()
    await settle()
    await restartEnds()
    expect(restartButtons()).toHaveLength(1)
    // Said beside the reminder for a moment, then only the reminder asks again.
    expect(statuses()).toHaveLength(1)
    expect(statuses()[0]!.textContent).toContain('Gateway restarted')
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 2050)))
    expect(statuses()).toHaveLength(0)
    expect(restartButtons()).toHaveLength(1)
    // A later press says it once more.
    act(() => tabRestart().click())
    await restartEnds()
    expect(statuses()).toHaveLength(1)
    expect(statuses()[0]!.textContent).toContain('Gateway restarted')
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 2050)))
    expect(statuses()).toHaveLength(0)
  })

  it('does not echo a restart pressed at the other place over its own outcome', async () => {
    await bothAsk()
    await press('Restart Hermes', sheet())
    await restartEnds()
    const statuses = () => [...document.querySelectorAll('.host-status')]
    expect(statuses()).toHaveLength(1)
    expect(sheet().contains(statuses()[0]!)).toBe(true)
    // A new change asks on the tab; its press must not show in the sheet, which is still saying its outcome.
    const notesSwitch = () => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!
    act(() => notesSwitch().click())
    await settle()
    act(() => notesSwitch().click())
    await settle()
    expect(restartButtons()).toHaveLength(1)
    act(() => tabRestart().click())
    await settle()
    // The tab says its steps; the sheet, which only said its outcome, is quiet now.
    expect(statuses()).toHaveLength(1)
    expect(sheet().contains(statuses()[0]!)).toBe(false)
    await restartEnds()
    // Only the place that pressed says it.
    expect(statuses()).toHaveLength(1)
    expect(sheet().contains(statuses()[0]!)).toBe(false)
    expect(statuses()[0]!.textContent).toContain('Gateway restarted')
  })

  const answeredElsewhere = async () => {
    // A restart asked for elsewhere (Update Hermes) answers the reminder with nothing here pressed.
    const { startRestart } = await import('../src/renderer/src/state/hostActions')
    const answer = async (method: string, path: string) => {
      if (method === 'POST') return { ok: true }
      if (path === '/api/status') return { gateway_running: true, gateway_state: 'running' }
      return { running: false, exit_code: 0, lines: [] }
    }
    void startRestart(HOST_A, answer)
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 1700)))
    await act(() => new Promise<void>(resolve => setTimeout(resolve, 5)))
  }

  it('gives the keyboard back to the section when Update Hermes answers the reminder while the tab’s button had it', async () => {
    const main = document.createElement('main')
    main.id = 'capabilities'
    document.body.append(main)
    await bothAsk()
    await press('Done')
    act(() => tabRestart().focus())
    expect(document.activeElement).toBe(tabRestart())
    await answeredElsewhere()
    expect(restartButtons()).toHaveLength(0)
    expect(document.activeElement).toBe(main)
  })

  it('keeps the keyboard inside the open sheet when Update Hermes answers its reminder', async () => {
    const main = document.createElement('main')
    main.id = 'capabilities'
    document.body.append(main)
    await bothAsk()
    act(() => button('Restart Hermes', sheet()).focus())
    expect(sheet().contains(document.activeElement)).toBe(true)
    await answeredElsewhere()
    expect(restartButtons()).toHaveLength(0)
    // Its button went with the reminder: the keyboard lands inside the open dialog, not on the page behind it.
    expect(document.activeElement).toBe(button('Done', sheet()))
    expect(sheet().contains(document.activeElement)).toBe(true)
  })

  it('keeps asking, and says why, when the restart failed, and for a change that landed during one', async () => {
    await bothAsk()
    restart = () => ({ ok: false, error: 'No gateway to restart' })
    await press('Restart Hermes', sheet())
    expect(restartButtons().map(held)).toEqual([false, false])
    expect(sheet().textContent).toContain('No gateway to restart')
    restart = () => ok({ ok: true })
    await press('Restart Hermes', sheet())
    await press('Done')
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await restartEnds()
    expect(restartButtons().map(held)).toEqual([false])
  })

  it("holds the Plugins tab's restart until no update is on its way", async () => {
    const release: (() => void)[] = []
    installed = [{ name: 'notes', source: 'user', runtime_status: 'enabled', can_remove: true, path: '/h/plugins/notes' }]
    await dialogs()
    await page()
    // A plugin turned off asks for a restart on the tab itself.
    act(() => document.querySelector<HTMLInputElement>('input[role="switch"][aria-label="notes"]')!.click())
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(false)
    update = () => new Promise(resolve => release.push(() => resolve(ok({ ok: true, restart_required: false }))))
    await press('Check for Updates')
    await press('Update Selected (2)')
    await press('Done')
    expect(held(button('Restart Hermes'))).toBe(true)
    release[0]!()
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(true)
    release[1]!()
    await settle()
    await settle()
    expect(held(button('Restart Hermes'))).toBe(false)
  })

  it('updates the hub skills in one run and lists what Hermes left', async () => {
    await page()
    await press('Check for Updates')
    hub = () => ok({ updates: [{ name: 'mine', identifier: 'github/a/mine' }] })
    await press('Update All Hub Skills')
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 1700))))
    await settle()
    expect(calls('POST /api/skills/hub/update').map(c => c.body)).toEqual([{ profile: 'work' }])
    expect(part('hub').textContent).toContain('Hermes left these as they were.')
    expect(part('hub').textContent).toContain('mine')
    expect(part('hub').textContent).not.toContain('pdf')

    action = { running: false, exit_code: 1, lines: ['Not updated: mine'] }
    await press('Update All Hub Skills')
    await act(async () => void (await new Promise(resolve => setTimeout(resolve, 1700))))
    await settle()
    expect(part('hub').textContent).toContain('Updating hub skills failed: Not updated: mine')
    expect(button('Update All Hub Skills').disabled).toBe(false)
  })

  it('sends nothing more once another dashboard is shown', async () => {
    let release = () => {}
    update = () => new Promise(resolve => (release = () => resolve(ok({ ok: true, restart_required: false }))))
    const draw = await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    expect(calls('plugins.manage update')).toHaveLength(1)
    shown = HOST_B
    draw({ bots: [], profile: 'work', host: HOST_B, onBack: () => undefined })
    await settle()
    expect(sheet()).toBeNull()
    release()
    await settle()
    expect(calls('plugins.manage update')).toHaveLength(1)
  })

  it('updates nothing more on the last bot once another one is shown on the same dashboard', async () => {
    let release = () => {}
    update = () => new Promise(resolve => (release = () => resolve(ok({ ok: true, restart_required: false }))))
    const draw = await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    const bots = [{ name: 'work', title: 'Work' }, { name: 'home', title: 'Home' }]
    draw({ bots, profile: 'work', host: HOST_A, onBack: () => undefined, apps: { n: 1, profile: 'home' } })
    await settle()
    expect(sheet()).toBeNull()
    release()
    await settle()
    await settle()
    expect(calls('plugins.manage update')).toHaveLength(1)
  })

  it('goes on with its updates while the sheet is closed, and opens on them again without a new check', async () => {
    const release: (() => void)[] = []
    update = () => new Promise(resolve => release.push(() => resolve(ok({ ok: true, restart_required: false }))))
    await page()
    await press('Check for Updates')
    await press('Update Selected (2)')
    await press('Done')
    expect(sheet()).toBeNull()
    release[0]!()
    await settle()
    await settle()
    expect(calls('plugins.manage update')).toHaveLength(2)
    await press('Updating…')
    expect(calls('plugins.manage check')).toHaveLength(1)
    expect(line('weather')).toContain('Updated')
    release[1]!()
    await settle()
  })
})
