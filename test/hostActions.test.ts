import { afterEach, describe, expect, it, vi } from 'vitest'
import { GatewayError } from '../src/renderer/src/gateway'
import {
  COMPOSE_UPDATE_EXAMPLE,
  RestartMonitor,
  latestLine,
  parseGatewayStatus,
  parseUpdateCheck,
  runRestart,
  runUpdate,
  sharedProfiles,
  updateVerdict,
  updatedElsewhere,
  type Runner
} from '../src/renderer/src/state/hostActions'

function fakeRunner(answers: (method: string, path: string) => unknown): Runner & { clock: number } {
  const run = {
    clock: 0,
    request: async (method: 'GET' | 'POST', path: string) => {
      const a = answers(method, path)
      if (a instanceof Error) throw a
      return a
    },
    sleep: async (ms: number) => {
      run.clock += ms
    },
    now: () => run.clock,
    live: () => true
  }
  return run
}

describe('update check', () => {
  it('reads the check and leaves out an answer that is not one', () => {
    const check = parseUpdateCheck({
      current_version: '0.23.2',
      behind: 3,
      update_available: true,
      can_apply: true,
      commits: [{ sha: 'a', summary: 'Fix' }, { x: 1 }]
    })
    expect(check).toMatchObject({ currentVersion: '0.23.2', behind: 3, canApply: true, commits: [{ sha: 'a', summary: 'Fix' }] })
    expect(parseUpdateCheck({ other: 1 })).toBeNull()
    expect(parseUpdateCheck({ update_available: false })?.behind).toBeUndefined()
  })

  it('settles an update by its line, its own receipt, or its exit code', () => {
    expect(updateVerdict({ running: true, lines: [] }, null, 'x')).toBe('running')
    expect(updateVerdict({ running: false, lines: ['=== hermes-update completed x ==='] }, null, 'x')).toBe('succeeded')
    expect(updateVerdict({ running: false, lines: [] }, { action_id: 'y', outcome: 'success' }, 'x')).toBe('unknown')
    expect(updateVerdict({ running: false, lines: [] }, { action_id: 'x', outcome: 'partial' }, 'x')).toBe('succeeded')
    expect(updateVerdict({ running: false, exitCode: 1, lines: [] }, null, 'x')).toBe('failed')
  })

  it('shows the newest log line, not a banner', () => {
    expect(latestLine({ running: true, lines: ['Pulling', '', '=== hermes-update started ==='] })).toBe('Pulling')
  })

  it('runs an update through the restart and reads the new version', async () => {
    let polls = 0
    const steps: string[] = []
    const run = fakeRunner((method, path) => {
      if (method === 'POST') return { ok: true, name: 'hermes-update', action_id: 'id1' }
      if (path.startsWith('/api/actions/')) {
        polls++
        if (polls === 1) return { running: true, lines: ['Installing'] }
        if (polls === 2) return new GatewayError('down', 502)
        return { running: false, lines: ['=== hermes-update completed id1 ==='] }
      }
      return { current_version: '0.24.0', update_available: false, behind: 0 }
    })
    const outcome = await runUpdate(run, s => steps.push(s.kind === 'updating' ? s.step : s.kind), 'fallback')
    expect(steps).toEqual(['starting', 'updating', 'updating', 'restarting'])
    expect(outcome).toEqual({ kind: 'updated', version: '0.24.0' })
  })

  it('says it is restarting while it waits for a gateway seen on its way up, before the update is done', async () => {
    const steps: string[] = []
    let polls = 0
    let statuses = 0
    const run = fakeRunner((method, path) => {
      if (method === 'POST') return { ok: true, name: 'hermes-update', action_id: 'id1' }
      if (path.startsWith('/api/actions/')) {
        return ++polls === 1 ? { running: true, lines: ['Installing'] } : { running: false, lines: ['=== hermes-update completed id1 ==='] }
      }
      if (path === '/api/status') {
        // Stopped before the update, seen starting when it is done, then serving as a new process.
        statuses++
        if (statuses === 1) return { gateway_running: false }
        if (statuses <= 3) return { gateway_running: true, gateway_state: 'starting' }
        return { gateway_running: true, gateway_state: 'running', gateway_pid: 2 }
      }
      return { current_version: '0.24.0', update_available: false, behind: 0 }
    })
    let restarted = false
    const outcome = await runUpdate(
      run,
      s => steps.push(s.kind === 'updating' ? `updating:${s.step}` : s.kind),
      'fallback',
      () => (restarted = true)
    )
    expect(restarted).toBe(true)
    expect(outcome).toEqual({ kind: 'updated', version: '0.24.0' })
    // The row says it is waiting for the gateway on its way up, not that it is still updating.
    expect(steps).toEqual(['updating:starting', 'updating:updating', 'updating:updating', 'updating:restarting'])
  })

  it('says how to update an install Hermes cannot update itself', async () => {
    const run = fakeRunner(() => ({ ok: false, message: 'Docker install', update_command: 'docker pull' }))
    expect(await runUpdate(run, () => {}, 'fallback')).toEqual({ kind: 'manual', message: 'Docker install', command: 'docker pull' })
  })

  it('takes a missing route as a Hermes without updates', async () => {
    const run = fakeRunner(() => new GatewayError('Not Found', 404))
    expect(await runUpdate(run, () => {}, '')).toEqual({ kind: 'unsupported' })
  })
})

describe('gateway restart', () => {
  it('reads the gateway and who shares it', () => {
    expect(parseGatewayStatus({ gateway_running: true, gateway_state: 'running', gateway_pid: 4 })).toEqual({
      running: true,
      state: 'running',
      pid: 4,
      sharedProfiles: []
    })
    expect(sharedProfiles(['b', 'default', 'a', 'a'])).toEqual(['default', 'a', 'b'])
    expect(sharedProfiles(['only'])).toEqual([])
  })

  it('waits for the gateway to go down or change, then come back serving', () => {
    const monitor = new RestartMonitor({ running: true, pid: 1, sharedProfiles: [] })
    expect(monitor.observe(null, { running: true, pid: 1, sharedProfiles: [] }, 2)).toEqual({ kind: 'waiting', stage: 'stopping' })
    expect(monitor.observe(null, { running: true, state: 'draining', pid: 1, sharedProfiles: [] }, 4)).toEqual({ kind: 'waiting', stage: 'draining' })
    expect(monitor.observe(null, { running: false, sharedProfiles: [] }, 6)).toEqual({ kind: 'waiting', stage: 'starting' })
    expect(monitor.observe(null, { running: true, pid: 2, sharedProfiles: [] }, 8).kind).toBe('back')
  })

  it('fails on the restart child failing, and gives up after its window', () => {
    expect(new RestartMonitor(null).observe({ running: false, exitCode: 2, lines: ['boom'] }, null, 1)).toEqual({ kind: 'failed', detail: 'boom' })
    const monitor = new RestartMonitor(null)
    monitor.observe({ running: false, exitCode: 0, lines: [] }, { running: false, sharedProfiles: [] }, 1)
    expect(monitor.observe(null, { running: true, state: 'startup_failed', sharedProfiles: [] }, 95)).toEqual({ kind: 'failedToStart' })
  })

  it('runs a restart until the gateway is back', async () => {
    let up = true
    let polls = 0
    const run = fakeRunner((method, path) => {
      if (method === 'POST') {
        up = false
        return {}
      }
      if (path === '/api/status') {
        if (!up && ++polls > 1) up = true
        return { gateway_running: up, gateway_shared_with: ['default', 'nahida'] }
      }
      return new GatewayError('Not Found', 404)
    })
    expect(await runRestart(run, () => {})).toEqual({ kind: 'restarted', sharedProfiles: ['default', 'nahida'] })
  })
})

describe("a finished update's outcome in the store", () => {
  it('stops speaking for the banner once Hermes is reachable, and dismisses', async () => {
    const { startUpdate, hostReachable, dismissUpdate, hostActionsNow, updateBanner } = await import('../src/renderer/src/state/hostActions')
    await startUpdate('https://a.example', () => Promise.reject(new Error('refused')), 'fallback', () => {}, () => 'https://a.example')
    expect(hostActionsNow().update.kind).toBe('failed')
    expect(updateBanner(hostActionsNow().update)).toBe('failed')
    hostReachable('https://other.example')
    expect(updateBanner(hostActionsNow().update)).toBe('failed')
    hostReachable('https://a.example')
    expect(hostActionsNow().update).toMatchObject({ kind: 'failed', back: true })
    expect(updateBanner(hostActionsNow().update)).toBeNull()
    dismissUpdate('https://a.example')
    expect(hostActionsNow().update.kind).toBe('idle')
  })

  it('keeps the version from the last check when a dismissed row clears it', async () => {
    const { startCheck, dismissUpdate, hostActionsNow } = await import('../src/renderer/src/state/hostActions')
    const onB = () => 'https://b.example'
    await startCheck('https://b.example', async () => ({ current_version: '0.23.4', update_available: false, behind: 0 }), false, onB)
    expect(hostActionsNow().version).toBe('0.23.4')
    await startCheck('https://b.example', () => Promise.reject(new Error('timed out')), true, onB)
    expect(hostActionsNow().update.kind).toBe('checkFailed')
    dismissUpdate('https://b.example')
    expect(hostActionsNow()).toMatchObject({ update: { kind: 'idle' }, version: '0.23.4' })
  })
})

describe('an update that restarts the gateway answers a plugin change (hermes-conduit#5518)', () => {
  const A = 'https://a.example'
  afterEach(() => vi.useRealTimers())

  /** Runs an update whose gateway's status goes through `seen`, one a read, the last staying; null is no answer. */
  async function update(seen: (Record<string, unknown> | null)[]) {
    vi.useFakeTimers()
    vi.resetModules()
    const m = await import('../src/renderer/src/state/hostActions')
    const changed = m.restartMark()
    let polls = 0
    const run = m.startUpdate(
      A,
      async (method, path) => {
        if (method === 'POST') return { ok: true, name: 'hermes-update', action_id: 'id1' }
        if (path === '/api/status') {
          const status = seen.length > 1 ? seen.shift() : seen[0]
          if (!status) throw new Error('no answer')
          return status
        }
        if (path.startsWith('/api/actions/')) return ++polls < 3 ? { running: true, lines: [] } : { running: false, exit_code: 0, lines: [] }
        return { current_version: '1.2.0', update_available: false }
      },
      'fallback',
      () => {},
      () => A
    )
    await vi.advanceTimersByTimeAsync(120_000)
    await run
    expect(m.hostActionsNow().update).toEqual({ kind: 'updated', version: '1.2.0' })
    return m.hostActionsNow().restartedFrom > changed
  }
  const up = (pid?: number) => ({ gateway_running: true, gateway_state: 'running', ...(pid ? { gateway_pid: pid } : {}) })
  const down = { gateway_running: false }

  it('once a new gateway was seen: another process, or one that went down and is back', async () => {
    expect(await update([up(1), up(1), null, up(2)])).toBe(true)
    expect(await update([up(), down, up()])).toBe(true)
    // Still on its way up when the update is done.
    expect(await update([up(1), up(1), up(1), down, down, down, up(2)])).toBe(true)
  })

  it('and leaves the reminder when it wasn’t, or never came back', async () => {
    expect(await update([up(1)])).toBe(false)
    expect(await update([null])).toBe(false)
    expect(await update([up(1), down])).toBe(false)
  })

  it('and doesn’t wait for one that was stopped before the update', async () => {
    const { RestartEvidence, parseGatewayStatus } = await import('../src/renderer/src/state/hostActions')
    const evidence = new RestartEvidence(parseGatewayStatus(down))
    evidence.observe(parseGatewayStatus(down))
    expect(evidence.comingBack).toBe(false)
    evidence.observe(parseGatewayStatus({ gateway_running: true, gateway_state: 'starting' }))
    expect(evidence.comingBack).toBe(true)
    evidence.observe(parseGatewayStatus(up(2)))
    expect([evidence.comingBack, evidence.restarted]).toEqual([false, true])
  })
})

describe('a dashboard switch while an action runs (#391)', () => {
  const A = 'https://a.example'
  const B = 'https://b.example'
  afterEach(() => vi.useRealTimers())

  it("stops Restart Gateway: the other dashboard's answers never settle this host's row", async () => {
    vi.useFakeTimers()
    const { startRestart, hostActionsNow, hostBusy } = await import('../src/renderer/src/state/hostActions')
    let screen = A
    const asked: string[] = []
    // Dashboard B's gateway: up, another process, nothing restarting — what would read as "back".
    const request = async (method: 'GET' | 'POST', path: string) => {
      asked.push(`${screen} ${method} ${path}`)
      if (method === 'POST') return {}
      if (path === '/api/status') return screen === A ? { gateway_running: true, gateway_pid: 100 } : { gateway_running: true, gateway_pid: 999 }
      return { running: true, lines: ['Draining'] }
    }
    const run = startRestart(A, request, () => screen)
    await vi.advanceTimersByTimeAsync(1600)
    expect(hostActionsNow()).toMatchObject({ host: A, restart: { kind: 'restarting' } })
    const before = asked.length

    screen = B
    await vi.advanceTimersByTimeAsync(10_000)
    await run
    // Nothing was asked of B, and A's row cleared instead of saying it restarted.
    expect(asked.slice(before)).toEqual([])
    expect(asked.every(line => line.startsWith(A))).toBe(true)
    expect(hostActionsNow()).toMatchObject({ host: A, restart: { kind: 'idle' } })
    expect(hostBusy(A)).toBe(false)
  })

  it('stops Update Hermes without reading the new version from the other dashboard', async () => {
    vi.useFakeTimers()
    const { startUpdate, hostActionsNow } = await import('../src/renderer/src/state/hostActions')
    let screen = A
    const updated = vi.fn()
    const request = async (method: 'GET' | 'POST', path: string) => {
      if (screen !== A) throw new Error(`asked ${path} of ${screen}`)
      if (method === 'POST') return { ok: true, name: 'hermes-update', action_id: 'id1' }
      return { running: true, lines: ['Installing'] }
    }
    const run = startUpdate(A, request, 'fallback', updated, () => screen)
    await vi.advanceTimersByTimeAsync(1600)
    expect(hostActionsNow()).toMatchObject({ host: A, update: { kind: 'updating' } })
    screen = B
    await vi.advanceTimersByTimeAsync(5_000)
    await run
    expect(hostActionsNow()).toMatchObject({ host: A, update: { kind: 'idle' } })
    expect(updated).not.toHaveBeenCalled()
  })

  it("clears a check the switch cut short, and leaves another host's newer run alone", async () => {
    const { startCheck, hostActionsNow } = await import('../src/renderer/src/state/hostActions')
    let screen = A
    let answer!: (value: unknown) => void
    const slow = () => new Promise<unknown>(resolve => (answer = resolve))
    const run = startCheck(A, slow, false, () => screen)
    expect(hostActionsNow()).toMatchObject({ host: A, update: { kind: 'checking' } })
    screen = B
    answer({ current_version: '0.23.4', update_available: false, behind: 0 })
    await run
    expect(hostActionsNow()).toMatchObject({ host: A, update: { kind: 'idle' } })

    // A run B started meanwhile owns the store: the stopped one changes nothing of it.
    screen = A
    const again = startCheck(A, slow, false, () => screen)
    const first = answer
    screen = B
    await startCheck(B, async () => ({ current_version: '0.24.0', update_available: false, behind: 0 }), false, () => screen)
    first({ current_version: '0.23.4', update_available: false, behind: 0 })
    await again
    expect(hostActionsNow()).toMatchObject({ host: B, update: { kind: 'checked' }, version: '0.24.0' })
  })
})

describe('an install updated outside the dashboard (issues 3731, 1064)', () => {
  const check = (raw: Record<string, unknown>) =>
    parseUpdateCheck({ current_version: '0.23.6', update_available: false, behind: null, can_apply: false, ...raw })!

  it('is a container with its own command, or the Compose example when Hermes names none', () => {
    expect(updatedElsewhere(check({ install_method: 'docker', update_command: 'docker pull nousresearch/hermes-agent:latest' }))).toEqual({
      kind: 'container',
      command: 'docker pull nousresearch/hermes-agent:latest',
      example: false
    })
    expect(updatedElsewhere(check({ install_method: 'managed-runtime', update_command: '' }))).toEqual({
      kind: 'container',
      command: COMPOSE_UPDATE_EXAMPLE,
      example: true
    })
    expect(updatedElsewhere(check({ install_method: 'desktop-app' }))).toEqual({ kind: 'build' })
  })

  it('leaves every other install, and an update Hermes offers, to the usual rows', () => {
    for (const method of ['git', 'nix', 'apt', 'unknown']) expect(updatedElsewhere(check({ install_method: method }))).toBeNull()
    expect(updatedElsewhere(check({ install_method: 'docker', update_available: true }))).toBeNull()
  })
})

describe('a start for a dashboard that is no longer shown (#1359)', () => {
  const A = 'https://a.example'
  const B = 'https://b.example'
  afterEach(() => vi.useRealTimers())

  it('asks nothing, claims nothing and leaves the shown dashboard its version and row', async () => {
    vi.resetModules()
    const m = await import('../src/renderer/src/state/hostActions')
    const asked: string[] = []
    const request = async (method: string, path: string) => {
      asked.push(`${method} ${path}`)
      return method === 'GET' && path.startsWith('/api/hermes/update/check')
        ? { current_version: '0.23.6', update_available: false, behind: 0 }
        : {}
    }
    // B is the dashboard on screen, its panel loaded.
    await m.startCheck(B, request, false, () => B)
    expect(m.hostActionsNow()).toMatchObject({ host: B, update: { kind: 'checked' }, version: '0.23.6' })
    const before = asked.length

    // The stale answers of the page that left: they must neither run nor replace B's state.
    await m.startRestart(A, request, () => B)
    await m.startUpdate(A, request, 'fallback', () => {}, () => B)
    await m.startCheck(A, request, false, () => B)
    expect(asked.slice(before)).toEqual([])
    expect(m.hostActionsNow()).toMatchObject({ host: B, update: { kind: 'checked' }, version: '0.23.6', restart: { kind: 'idle' } })
    expect(m.hostBusy(B)).toBe(false)
  })
})
