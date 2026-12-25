import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: () => Promise.reject(new Error('no gateway in tests')) },
  keptGateway: () => ({ http: () => Promise.reject(new Error('no kept gateway in tests')) })
}))
const { forgetCapabilityAnswers } = vi.hoisted(() => ({ forgetCapabilityAnswers: vi.fn() }))
vi.mock('../src/renderer/src/state/usePredictions', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/renderer/src/state/usePredictions')>()),
  forgetCapabilityAnswers
}))
const { dismissHostUpdate, forgetHostPluginRows, hostPluginRow, hostUpdateRunning, readHostPlugin, runHostUpdate } = await import(
  '../src/renderer/src/state/otherHostsPluginUpdate'
)
const { currentUpdate, runUpdate, setUpdate, settledOutcome, settleUpdateRow } = await import('../src/renderer/src/state/pluginUpdate')
const { setDashboardProfilesHost } = await import('../src/renderer/src/state/dashboardProfile')
const { keptWritable } = await import('../src/main/keptHosts')
import type { UpdateHttp } from '../src/renderer/src/state/pluginUpdate'
import type { PluginStatus } from '../src/renderer/src/state/plugin'

const A = 'https://a.example'
const B = 'https://b.example'
const report = (version: string, restartNeeded = false) => ({
  version,
  loaded_version: restartNeeded ? '0.1.0' : version,
  restart_needed: restartNeeded,
  capabilities: ['self-update']
})

/** A host whose update job goes from downloading to done, and whose plugin then reports `after`. */
function hostUpdating(after: string): UpdateHttp {
  let reads = 0
  let done = false
  return async (method, path) => {
    if (path.includes('/capabilities')) return report(done ? after : '0.1.0')
    if (method === 'POST') return { job: { id: 'j1', step: 'downloading' } }
    reads += 1
    if (reads >= 2) done = true
    return { job: { id: 'j1', step: done ? 'done' : 'restarting_gateway', version: after } }
  }
}

afterEach(() => {
  forgetHostPluginRows([])
  setUpdate({ phase: 'idle' })
})

describe("another combined dashboard's plugin update (Eric, 2026-11-28)", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('runs on its own row, leaves this dashboard\'s row alone, and reads the plugin again when it ends', async () => {
    const run = runHostUpdate(A, false, '0.2.0', hostUpdating('0.2.0'))
    expect(hostPluginRow(A).update).toMatchObject({ phase: 'updating' })
    expect(hostUpdateRunning(A)).toBe(true)
    await vi.advanceTimersByTimeAsync(10_000)
    await run
    expect(hostPluginRow(A).update).toEqual({ phase: 'updated', version: '0.2.0' })
    expect(hostPluginRow(A).status).toMatchObject({ state: 'reported', version: '0.2.0' })
    expect(hostUpdateRunning(A)).toBe(false)
    expect(currentUpdate().phase).toBe('idle')
  })

  it('runs several dashboards at once, each on its own row', async () => {
    const a = runHostUpdate(A, false, '0.2.0', hostUpdating('0.2.0'))
    const b = runHostUpdate(B, false, '0.2.0', async method => (method === 'POST' ? Promise.reject(Object.assign(new Error('Busy'), { code: 409 })) : report('0.1.0')))
    await vi.advanceTimersByTimeAsync(10_000)
    await Promise.all([a, b])
    expect(hostPluginRow(A).update.phase).toBe('updated')
    expect(hostPluginRow(B).update).toEqual({ phase: 'failed', detail: 'Busy' })
  })

  it('starts one run per dashboard', async () => {
    const http = vi.fn<UpdateHttp>(hostUpdating('0.2.0'))
    const first = runHostUpdate(A, false, '0.2.0', http)
    void runHostUpdate(A, false, '0.2.0', http)
    await vi.advanceTimersByTimeAsync(10_000)
    await first
    expect(http.mock.calls.filter(([method]) => method === 'POST')).toHaveLength(1)
  })

  it('sends Update Anyway with force, for that dashboard only', async () => {
    const http = vi.fn<UpdateHttp>(hostUpdating('0.2.0'))
    const run = runHostUpdate(A, true, '0.2.0', http)
    await vi.advanceTimersByTimeAsync(10_000)
    await run
    expect(http).toHaveBeenCalledWith('POST', '/api/plugins/conduit_push/self/update?force=true')
  })

  it('keeps a running row when its dashboard leaves the list, and dismisses only a finished one', async () => {
    void runHostUpdate(A, false, '0.2.0', async method => (method === 'POST' ? { job: { id: 'j1', step: 'downloading' } } : { job: { id: 'j1', step: 'downloading' } }))
    await vi.advanceTimersByTimeAsync(1_000)
    forgetHostPluginRows([])
    dismissHostUpdate(A)
    expect(hostPluginRow(A).update.phase).toBe('updating')
  })
})

describe("another dashboard's plugin status", () => {
  it('keeps what it said before when a read cannot tell', async () => {
    await readHostPlugin(A, null, async () => report('0.2.0'))
    await readHostPlugin(A, null, async () => {
      throw new Error('offline')
    })
    expect(hostPluginRow(A).status).toMatchObject({ state: 'reported', version: '0.2.0' })
    expect(hostPluginRow(A).checking).toBe(false)
  })
})

describe('a finished outcome a later report settles (hermes-conduit#3477)', () => {
  /** A host whose update start fails outright, whose plugin reports `version` and whose gateway `serves` or not. */
  const failingHost =
    (version: string, serves: boolean): UpdateHttp =>
    async (method, path) => {
      if (method === 'POST') throw Object.assign(new Error('refused'), { code: 500 })
      if (path.includes('/capabilities')) return report(version)
      if (path === '/api/status') return { gateway_running: serves, gateway_state: serves ? 'running' : 'stopped' }
      return {}
    }

  // Hosts of their own: a run an earlier test left going keeps its host's row.
  const D = 'https://d.example'
  const E = 'https://e.example'
  const F = 'https://f.example'

  it('settles a failure the report contradicts once the gateway serves', async () => {
    await runHostUpdate(D, false, '0.2.0', failingHost('0.2.0', true))
    expect(hostPluginRow(D).update).toEqual({ phase: 'updated', version: '0.2.0' })
  })

  it('keeps a failure while the gateway is down, or while the plugin is still older', async () => {
    await runHostUpdate(E, false, '0.2.0', failingHost('0.2.0', false))
    expect(hostPluginRow(E).update.phase).toBe('failed')
    await runHostUpdate(F, false, '0.2.0', failingHost('0.1.0', true))
    expect(hostPluginRow(F).update.phase).toBe('failed')
  })

  it('settles a restart done, and a host run whose update is still on offer goes', async () => {
    const reported: PluginStatus = { state: 'reported', version: '0.2.0', loadedVersion: '0.2.0', restartNeeded: false, managedBy: null, capabilities: [], degraded: [] }
    const none: UpdateHttp = async () => ({})
    expect(await settledOutcome({ phase: 'needsDashboardRestart', detail: null }, reported, '0.2.0', none)).toEqual({ phase: 'updated', version: '0.2.0' })
    expect(await settledOutcome({ phase: 'needsDashboardRestart', detail: null }, { ...reported, restartNeeded: true } as PluginStatus, '0.2.0', none)).toBeNull()
    expect(await settledOutcome({ phase: 'runningOnHost' }, reported, '0.2.0', none)).toEqual({ phase: 'updated', version: '0.2.0' })
    // A restart-needed row that said the pull stashed the plugin's edits keeps saying so once settled (notifier issue 1628).
    expect(await settledOutcome({ phase: 'needsDashboardRestart', detail: 'x', stashedEdits: true }, reported, '0.2.0', none)).toEqual({ phase: 'updated', version: '0.2.0', stashedEdits: true })
    expect(await settledOutcome({ phase: 'runningOnHost' }, reported, '0.3.0', none)).toBeNull()
    // Nothing settles a host's outcome before the release is read (desktop#776 review); a restart done still does.
    expect(await settledOutcome({ phase: 'runningOnHost' }, reported, null, none)).toBeNull()
    expect(await settledOutcome({ phase: 'failed', detail: 'x' }, reported, null, none)).toBeNull()
    expect(await settledOutcome({ phase: 'needsDashboardRestart', detail: null }, reported, null, none)).toEqual({ phase: 'updated', version: '0.2.0' })
  })

  it("settles this dashboard's own finished row, and never another dashboard's", async () => {
    const reported: PluginStatus = { state: 'reported', version: '0.2.0', loadedVersion: '0.2.0', restartNeeded: false, managedBy: null, capabilities: [], degraded: [] }
    const serves = failingHost('0.2.0', true)
    setDashboardProfilesHost('https://g.example')
    await runUpdate(() => undefined, false, '0.2.0', async () => Promise.reject(Object.assign(new Error('refused'), { code: 500 })))
    expect(currentUpdate().phase).toBe('failed')
    // The release not read yet: it stays.
    await settleUpdateRow(reported, null, serves)
    expect(currentUpdate().phase).toBe('failed')
    // Another dashboard on screen: its report says nothing of this row.
    setDashboardProfilesHost('https://h.example')
    await settleUpdateRow(reported, '0.2.0', serves)
    expect(currentUpdate().phase).toBe('failed')
    setDashboardProfilesHost('https://g.example')
    await settleUpdateRow(reported, '0.2.0', serves)
    expect(currentUpdate()).toEqual({ phase: 'updated', version: '0.2.0' })
  })
})

describe('what another dashboard takes as a change', () => {
  it('takes its plugin update, Update Anyway included, and nothing else of the plugin', () => {
    expect(keptWritable('/api/plugins/conduit_push/self/update')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/self/update?force=true')).toBe(true)
    expect(keptWritable('/api/plugins/conduit_push/self/restart')).toBe(false)
    expect(keptWritable('/api/plugins/conduit_push/self/update/../restart')).toBe(false)
  })

  it('drops the capability answers kept for hosts when a run ends', async () => {
    forgetCapabilityAnswers.mockClear()
    await runHostUpdate('https://c.example', false, '9.0.0', hostUpdating('9.0.0'))
    expect(forgetCapabilityAnswers).toHaveBeenCalled()
  })
})
