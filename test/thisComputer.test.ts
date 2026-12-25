import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

const { DeviceAuthority, askHereAndOnPhone, pluginPhoneAsks, declarationFor, devicePage, driverSocket, GRANT_TTL_S, loadAskPage, OFF_REASON, phonePollDelay } = await import('../src/main/thisComputer')
const { detectDeviceFacts, deviceExecEnv, runDeviceExec, scriptFor, shellPath, windowsGitBash } = await import('../src/main/thisComputerExec')
const { applyEvent, attachBoards, emptyTranscript, fromHistory, onUserComputer, refusedOnUser } = await import('../src/renderer/src/state/transcript')

import type { AskAnswer, AuthorityDeps } from '../src/main/thisComputer'
import type { DescriptorHost, DeviceExecSpec, RunningDeviceExec } from '../src/main/thisComputerExec'
import type { ThisComputerSettings } from '../src/shared/ipc'

const HOST = 'https://hermes.example.com'
const DEVICE = 'device-123456'

function harness(settings: ThisComputerSettings, answers: AskAnswer[] = []) {
  const asked: { bot: string; summary: string }[] = []
  const runs: DeviceExecSpec[] = []
  const cancelled: string[] = []
  let now = 1_000_000
  const finish: ((code: number) => void)[] = []
  const deps: AuthorityDeps = {
    deviceId: () => DEVICE,
    settings: () => settings,
    shell: () => '/bin/bash',
    execHost: () => ({ env: {}, isWindows: false, spawnCwd: '/home/me' }),
    run: spec => {
      runs.push(spec)
      let resolve: (value: { output: string; exit_code: number; truncated: boolean }) => void = () => undefined
      const done = new Promise<{ output: string; exit_code: number; truncated: boolean }>(r => (resolve = r))
      finish.push(code => resolve({ output: 'ok', exit_code: code, truncated: false }))
      const running: RunningDeviceExec = { done, cancel: () => cancelled.push(spec.command) }
      return running
    },
    ask: async ask => {
      asked.push({ bot: ask.bot, summary: ask.summary })
      return answers.shift() ?? 'deny'
    },
    changed: () => undefined,
    now: () => now
  }
  return { authority: new DeviceAuthority(deps), asked, runs, cancelled, finish, tick: (ms: number) => (now += ms) }
}

const on = (...profiles: string[]): ThisComputerSettings => ({ on: true, bots: profiles.map(p => `${HOST}\n${p}`) })
const authorize = (profile: string | undefined, session = 's1') => ({ device_id: DEVICE, profile, session_id: session, tool: 'terminal', summary: 'Run a command: ls', detail: 'ls' }) as never

describe('Run on this computer: the authority (Eric 2026-12-13, off by default, ask once per chat)', () => {
  it('says off for a bot that isn’t ticked, and when the setting is off, without asking', async () => {
    const h = harness(on('atlas'), ['chat'])
    expect(await h.authority.authorize(HOST, 'hermes', 'r1', authorize('nova'))).toEqual({ ok: true, result: { denied: true, reason: OFF_REASON } })
    const off = harness({ on: false, bots: [`${HOST}\natlas`] }, ['chat'])
    expect(await off.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))).toEqual({ ok: true, result: { denied: true, reason: OFF_REASON } })
    expect(h.asked).toEqual([])
    expect(off.asked).toEqual([])
  })

  it('counts a tick on its own dashboard only', async () => {
    const h = harness(on('atlas'), ['chat'])
    const answer = await h.authority.authorize('https://other.example.com', 'other', 'r1', authorize('atlas'))
    expect(answer).toEqual({ ok: true, result: { denied: true, reason: OFF_REASON } })
  })

  it('refuses another install’s requests and a Hermes that names no bot', async () => {
    const h = harness(on('atlas'), ['chat'])
    const foreign = await h.authority.authorize(HOST, 'hermes', 'r1', { ...(authorize('atlas') as object), device_id: 'someone-else' } as never)
    expect(foreign.ok).toBe(false)
    const nameless = await h.authority.authorize(HOST, 'hermes', 'r1', authorize(undefined))
    expect(nameless.ok).toBe(false)
    // Hermes quotes it to the bot, which tells the user what to update: the server, not this app.
    expect(!nameless.ok && nameless.message).toMatch(/Update Hermes on the server to 1\.0\.3/)
    expect(h.asked).toEqual([])
  })

  it('asks a chat once: Allow in This Chat keeps a grant the chat reuses, another chat asks again', async () => {
    const h = harness(on('atlas'), ['chat', 'chat'])
    const first = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    expect(first.ok && 'grant' in first.result && first.result.scope).toBe('session')
    const again = await h.authority.authorize(HOST, 'hermes', 'r2', authorize('atlas'))
    expect(again.ok && again.result.grant).toBe(first.ok && first.result.grant)
    expect(h.asked).toHaveLength(1)
    await h.authority.authorize(HOST, 'hermes', 'r3', authorize('atlas', 's2'))
    expect(h.asked).toHaveLength(2)
  })

  it('withdraws a dashboard’s open asks when its socket closes, and only that dashboard’s', async () => {
    const h = harness(on('atlas'))
    const signals: AbortSignal[] = []
    ;(h.authority as unknown as { deps: AuthorityDeps }).deps.ask = (_ask, signal) =>
      new Promise<AskAnswer>(resolve => {
        signals.push(signal)
        signal.addEventListener('abort', () => resolve('deny'))
      })
    const pending = h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    await Promise.resolve()
    h.authority.closeAsksOf('https://other.example.com')
    expect(signals[0].aborted).toBe(false)
    h.authority.closeAsksOf(HOST)
    expect(await pending).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
  })

  it('opens no card for a waiting action whose socket closed or that Hermes withdrew', async () => {
    const h = harness(on('atlas'))
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    let opened = 0
    deps.ask = (_ask, signal) => {
      opened++
      return new Promise<AskAnswer>(resolve => signal.addEventListener('abort', () => resolve('deny')))
    }
    const first = h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const waiter = h.authority.authorize(HOST, 'hermes', 'r2', authorize('atlas'))
    const withdrawn = h.authority.authorize(HOST, 'hermes', 'r3', authorize('atlas', 's2'))
    const behind = h.authority.authorize(HOST, 'hermes', 'r4', authorize('atlas', 's2'))
    await Promise.resolve()
    h.authority.cancelRequest(HOST, 'r4')
    h.authority.cancelRequest(HOST, 'r3')
    expect(await withdrawn).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    expect(await behind).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    h.authority.closeAsksOf(HOST)
    expect(await first).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    expect(await waiter).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    expect(opened).toBe(2)
  })

  it('knows a request by its dashboard: another Hermes withdrawing the same id leaves this card up', async () => {
    const h = harness({ on: true, bots: [`${HOST}\natlas`, 'https://two.example.com\natlas'] })
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    const signals: AbortSignal[] = []
    deps.ask = (_ask, signal) => {
      signals.push(signal)
      return new Promise<AskAnswer>(resolve => signal.addEventListener('abort', () => resolve('deny')))
    }
    const one = h.authority.authorize(HOST, 'hermes', 'c1', authorize('atlas'))
    const two = h.authority.authorize('https://two.example.com', 'two', 'c1', authorize('atlas'))
    await Promise.resolve()
    h.authority.cancelRequest('https://two.example.com', 'c1')
    expect(await two).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    expect(signals[0].aborted).toBe(false)
    h.authority.closeAsksOf(HOST)
    expect(await one).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
  })

  it('leaves a request waiting behind its own chat’s card alone when another dashboard withdraws that id', async () => {
    const two = 'https://two.example.com'
    const h = harness({ on: true, bots: [`${HOST}\natlas`, `${two}\natlas`] })
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    const signals: AbortSignal[] = []
    deps.ask = (_ask, signal) => {
      signals.push(signal)
      return new Promise<AskAnswer>(resolve => signal.addEventListener('abort', () => resolve('deny')))
    }
    const one = h.authority.authorize(HOST, 'hermes', 'c1', authorize('atlas'))
    const twoFirst = h.authority.authorize(two, 'two', 'r0', authorize('atlas'))
    // Two numbers its own requests, so its 'c1' waits (not on screen) behind its chat's card.
    const twoWaiting = h.authority.authorize(two, 'two', 'c1', authorize('atlas'))
    await Promise.resolve()
    expect(signals).toHaveLength(2)
    h.authority.cancelRequest(HOST, 'c1')
    expect(await one).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    // Its own chat's card answered away: the waiting request still gets a card of its own.
    h.authority.cancelRequest(two, 'r0')
    expect(await twoFirst).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    await Promise.resolve()
    expect(signals).toHaveLength(3)
    expect(signals[2].aborted).toBe(false)
    h.authority.closeAsksOf(two)
    expect(await twoWaiting).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
  })

  it('asks once for a burst of actions in one chat', async () => {
    const h = harness(on('atlas'), ['chat'])
    const [a, b] = await Promise.all([h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas')), h.authority.authorize(HOST, 'hermes', 'r2', authorize('atlas'))])
    expect(h.asked).toHaveLength(1)
    expect(a.ok && b.ok && a.result.grant === b.result.grant).toBe(true)
  })

  it('Allow Once lets one call in and the next asks again; Don’t Allow says declined', async () => {
    const h = harness(on('atlas'), ['once', 'deny'])
    const first = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    expect(first.ok && first.result.scope).toBe('once')
    const second = await h.authority.authorize(HOST, 'hermes', 'r2', authorize('atlas'))
    expect(second).toEqual({ ok: true, result: { denied: true, reason: 'declined' } })
    expect(h.asked).toHaveLength(2)
  })

  it('runs a command only under a grant it minted for that bot and chat, and not once it expired', async () => {
    const h = harness(on('atlas', 'nova'), ['chat'])
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const grant = granted.ok ? granted.result.grant! : ''
    const exec = (extra: object) => h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant, command: 'ls', ...extra } as never)
    expect((await exec({ grant: 'made-up' })).ok).toBe(false)
    expect((await exec({ session_id: 's2' })).ok).toBe(false)
    expect((await exec({ profile: 'nova' })).ok).toBe(false)
    const running = exec({ cwd: '/tmp', timeout_s: 5 })
    h.finish[0]!(0)
    expect(await running).toEqual({ ok: true, result: { output: 'ok', exit_code: 0, truncated: false } })
    expect(h.runs[0]).toMatchObject({ shell: '/bin/bash', command: 'ls', cwd: '/tmp', timeoutMs: 5000, spawnCwd: '/home/me' })
    h.tick(GRANT_TTL_S * 1000 + 1)
    expect(await exec({ exec_id: 'e2' })).toMatchObject({ ok: false, message: 'The grant has expired.' })
  })

  it('answers a re-delivered exec with the first run, never running it twice', async () => {
    const h = harness(on('atlas'), ['chat'])
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const grant = granted.ok ? granted.result.grant! : ''
    const exec = (extra: object = {}) => h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant, command: 'echo hi >> log', ...extra } as never)
    const first = exec()
    const replayWhileRunning = exec()
    expect((await exec({ session_id: 's2' })).ok).toBe(false)
    h.finish[0]!(0)
    const ok = { ok: true, result: { output: 'ok', exit_code: 0, truncated: false } }
    expect(await first).toEqual(ok)
    expect(await replayWhileRunning).toEqual(ok)
    expect(await exec()).toEqual(ok)
    expect(h.runs).toHaveLength(1)
  })

  it('stops a chat’s command only for that chat, and Stop or an untick ends everything a bot runs', async () => {
    const settings = on('atlas')
    const h = harness(settings, ['chat'])
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const grant = granted.ok ? granted.result.grant! : ''
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant, command: 'sleep 100' } as never)
    expect(h.authority.cancel(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's2', exec_id: 'e1' } as never)).toEqual({ ok: true, result: { cancelled: false } })
    expect(h.authority.runningCount).toBe(1)
    settings.bots = []
    h.authority.revoke(() => false)
    expect(h.cancelled).toEqual(['sleep 100'])
    const after = await h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e2', grant, command: 'ls' } as never)
    expect(after.ok).toBe(false)
  })

  it('takes a card away when Hermes withdraws its request, which is a no', async () => {
    const h = harness(on('atlas'))
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    deps.ask = (_ask, signal) => new Promise(resolve => signal.addEventListener('abort', () => resolve('deny')))
    const pending = h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    await Promise.resolve()
    expect(h.authority.askingCount).toBe(1)
    h.authority.cancelRequest(HOST, 'r1')
    const answer = await pending
    expect(answer.ok && answer.result).toMatchObject({ denied: true })
  })

  it('needs a shell: Windows without Git Bash is told to install Git for Windows', async () => {
    const h = harness(on('atlas'), ['chat'])
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    deps.shell = () => null
    deps.execHost = () => ({ env: {}, isWindows: true, spawnCwd: 'C:\\Users\\me' })
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const answer = await h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant: granted.ok ? granted.result.grant : '', command: 'ls' } as never)
    expect(answer).toMatchObject({ ok: false, code: 4500 })
    expect(!answer.ok && answer.message).toContain('Git for Windows')
  })
})

const linuxHost = (extra: Partial<DescriptorHost> = {}): DescriptorHost => ({
  platform: 'linux',
  arch: 'x64',
  hostname: 'laptop',
  username: 'me',
  home: '/home/me',
  tmpdir: '/tmp',
  release: '6.8.0',
  version: '#1 SMP',
  env: { PATH: '/usr/bin' },
  appVersion: '1.2.3',
  cuaDriver: null,
  exists: file => file === '/bin/bash',
  readText: () => 'PRETTY_NAME="Ubuntu 24.04 LTS"\n',
  run: () => '',
  ...extra
})

describe('Run on this computer: what a Hermes is told', () => {
  const facts = detectDeviceFacts(linuxHost(), DEVICE)

  it('describes the computer and its shell', () => {
    expect(facts.shell).toBe('/bin/bash')
    expect(facts.descriptor).toMatchObject({ os: 'linux', os_version: 'Ubuntu 24.04 LTS', hostname: 'laptop', cwd: '/home/me', shell_available: true, computer_use: false })
  })

  it('offers the screen once Control from Hermes’ driver is downloaded, with the driver first on PATH', () => {
    const withDriver = detectDeviceFacts(linuxHost({ cuaDriver: '/data/cua-driver/0.52.0/cua-driver' }), DEVICE)
    expect(withDriver.descriptor.computer_use).toBe(true)
    expect(deviceExecEnv({ PATH: '/usr/bin' }, withDriver.cuaDriver).PATH).toBe('/data/cua-driver/0.52.0:/usr/bin')
    expect(deviceExecEnv({ PATH: '/usr/bin' }, null).PATH).toBe('/usr/bin')
    // No shell, no way for Hermes to reach the driver.
    const noShell = detectDeviceFacts(linuxHost({ cuaDriver: '/d/cua-driver', exists: () => false }), DEVICE)
    expect(noShell.descriptor.computer_use).toBe(false)
  })

  it('shows Control from Hermes’ bar while a bot drives the screen through a command', async () => {
    const h = harness(on('atlas'), ['chat'])
    const shown: string[] = []
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    const ended: boolean[] = []
    deps.screen = (bot, host) => shown.push(`${bot}@${host}`)
    deps.screenEnded = stopped => ended.push(stopped)
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const grant = granted.ok ? granted.result.grant! : ''
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant, command: 'ls' } as never)
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e2', grant, command: 'touch hb; cua-driver call click \'{}\'' } as never)
    await Promise.resolve()
    expect(shown).toEqual([`atlas@${HOST}`])
    // Held while it runs: it ends with the command, not before.
    expect(ended).toEqual([])
    h.finish[1]!(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ended).toEqual([false])
    // One the user stopped says so, so the bar goes at once rather than lingering.
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e3', grant, command: 'cua-driver serve' } as never)
    await Promise.resolve()
    h.authority.revoke()
    h.finish[2]!(1)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ended).toEqual([false, true])
  })

  it('names the bot by its display name and the dashboard by its name, in the ask and on the bar', async () => {
    const h = harness(on('default'), ['chat'])
    const shown: string[] = []
    ;(h.authority as unknown as { deps: AuthorityDeps }).deps.screen = (bot, host) => shown.push(`${bot}@${host}`)
    const title = (profile: string) => (profile === 'default' ? 'Furina' : profile)
    const granted = await h.authority.authorize(HOST, 'Home', 'r1', authorize('default'), title)
    expect(h.asked[0]!.bot).toBe('Furina')
    const grant = granted.ok ? granted.result.grant! : ''
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'default', session_id: 's1', exec_id: 'e1', grant, command: 'cua-driver status' } as never, 'Home', title)
    await Promise.resolve()
    expect(shown).toEqual(['Furina@Home'])
  })

  it('ends a screen driver a bot left running when it loses access, and only that bot’s', async () => {
    const h = harness(on('atlas', 'nova'), ['chat', 'chat'])
    const grantOf = async (profile: string) => {
      const answer = await h.authority.authorize(HOST, 'hermes', `r-${profile}`, authorize(profile))
      return answer.ok ? answer.result.grant! : ''
    }
    const atlas = await grantOf('atlas')
    const nova = await grantOf('nova')
    const serve = (socket: string) => `touch x; cua-driver status --socket '${socket}' >/dev/null 2>&1 || { nohup sh -c 'cua-driver serve --socket ${socket}' & }`
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant: atlas, command: serve('/tmp/hcua-a.sock') } as never)
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n', grant: nova, command: serve('/tmp/hcua-n.sock') } as never)
    h.finish[0]!(0)
    h.finish[1]!(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    h.authority.revoke(agent => agent === `${HOST}\nnova`)
    expect(h.runs.slice(2).map(run => run.command)).toEqual(["cua-driver stop --socket '/tmp/hcua-a.sock' >/dev/null 2>&1; true"])
    h.authority.revoke()
    expect(h.runs.slice(3).map(run => run.command)).toEqual(["cua-driver stop --socket '/tmp/hcua-n.sock' >/dev/null 2>&1; true"])
    // Ended once: a later Stop finds none.
    h.authority.revoke()
    expect(h.runs).toHaveLength(4)
  })

  it('keeps a driver two bots share until neither is let in', async () => {
    const h = harness(on('atlas', 'nova'), ['chat', 'chat'])
    const grantOf = async (profile: string) => {
      const answer = await h.authority.authorize(HOST, 'hermes', `r-${profile}`, authorize(profile))
      return answer.ok ? answer.result.grant! : ''
    }
    const command = "cua-driver call click '{}' --socket '/tmp/hcua-shared.sock'"
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant: await grantOf('atlas'), command } as never)
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n', grant: await grantOf('nova'), command } as never)
    h.finish[0]!(0)
    h.finish[1]!(0)
    await new Promise(resolve => setTimeout(resolve, 0))
    h.authority.revoke(agent => agent === `${HOST}\nnova`)
    expect(h.runs).toHaveLength(2)
    h.authority.revoke()
    expect(h.runs.slice(2).map(run => run.command)).toEqual(["cua-driver stop --socket '/tmp/hcua-shared.sock' >/dev/null 2>&1; true"])
  })

  it('the bar’s Stop ends only the bots that used the screen; another bot’s command and grant go on (issue 1819)', async () => {
    const h = harness(on('atlas', 'nova'), ['chat', 'chat'])
    const grantOf = async (profile: string) => {
      const answer = await h.authority.authorize(HOST, 'hermes', `r-${profile}`, authorize(profile))
      return answer.ok ? answer.result.grant! : ''
    }
    const atlas = await grantOf('atlas')
    const nova = await grantOf('nova')
    // Nova runs a long build; Atlas drives the screen.
    const build = h.authority.exec(HOST, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n', grant: nova, command: 'make' } as never)
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant: atlas, command: "cua-driver call click '{}' --socket '/tmp/hcua-a.sock'" } as never)
    await Promise.resolve()
    h.authority.stopScreen()
    expect(h.cancelled).toEqual(["cua-driver call click '{}' --socket '/tmp/hcua-a.sock'"])
    h.finish[1]!(130)
    h.finish[0]!(0)
    expect(await build).toEqual({ ok: true, result: { output: 'ok', exit_code: 0, truncated: false } })
    // Nova's grant stands; Atlas's chat asks again.
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n2', grant: nova, command: 'ls' } as never)
    await Promise.resolve()
    expect(h.runs.map(run => run.command)).toContain('ls')
    expect(await h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a2', grant: atlas, command: 'ls' } as never)).toMatchObject({ ok: false })
    // No bot used the screen since: another Stop ends nothing.
    const before = h.cancelled.length
    h.authority.stopScreen()
    expect(h.cancelled).toHaveLength(before)
    // Settings' Stop is every bot's.
    h.authority.revoke()
    expect(h.cancelled).toContain('ls')
  })

  it('the bar’s Stop leaves a bot whose screen use is long over, and stops one whose use is recent', async () => {
    const run = async (minutes: number) => {
      const h = harness(on('atlas'), ['chat'])
      const answer = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
      const grant = answer.ok ? answer.result.grant! : ''
      void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant, command: "cua-driver call click '{}' --socket '/tmp/hcua-a.sock'" } as never)
      h.finish[0]!(0)
      await new Promise(resolve => setTimeout(resolve, 0))
      h.tick(minutes * 60_000)
      void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'b', grant, command: 'make' } as never)
      await Promise.resolve()
      h.authority.stopScreen()
      return h.cancelled
    }
    // No bar or driver says it's there after ten minutes.
    expect(await run(11)).toEqual([])
    expect(await run(5)).toEqual(['make'])
  })

  it('the bar’s Stop also ends what a bot Control from Hermes drove runs through Run on this computer', async () => {
    const h = harness(on('atlas', 'nova'), ['chat', 'chat'])
    const grantOf = async (profile: string) => {
      const answer = await h.authority.authorize(HOST, 'hermes', `r-${profile}`, authorize(profile))
      return answer.ok ? answer.result.grant! : ''
    }
    const atlas = await grantOf('atlas')
    const nova = await grantOf('nova')
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant: atlas, command: 'make' } as never)
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n', grant: nova, command: 'make test' } as never)
    await Promise.resolve()
    h.authority.stopScreen([`${HOST}\natlas`])
    expect(h.cancelled).toEqual(['make'])
  })

  it('ends the commands of a dashboard whose socket closed, not another’s, and keeps the grant (issue 1815)', async () => {
    const two = 'https://two.example.com'
    const h = harness({ on: true, bots: [`${HOST}\natlas`, `${two}\nnova`] }, ['chat', 'chat'])
    const first = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const second = await h.authority.authorize(two, 'two', 'r2', authorize('nova'))
    const atlas = first.ok ? first.result.grant! : ''
    const nova = second.ok ? second.result.grant! : ''
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a', grant: atlas, command: 'sleep 600' } as never)
    void h.authority.exec(two, { device_id: DEVICE, profile: 'nova', session_id: 's1', exec_id: 'n', grant: nova, command: 'make' } as never)
    await Promise.resolve()
    h.authority.closeAsksOf(HOST)
    expect(h.cancelled).toEqual(['sleep 600'])
    // Back on a new socket, the chat goes on under its grant.
    void h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'a2', grant: atlas, command: 'ls' } as never)
    await Promise.resolve()
    expect(h.runs.map(run => run.command)).toEqual(['sleep 600', 'make', 'ls'])
  })

  it('reads the socket a cua-driver command names', () => {
    expect(driverSocket("cua-driver call click '{}' --socket '/tmp/hcua-1.sock'")).toBe('/tmp/hcua-1.sock')
    expect(driverSocket('cua-driver status --socket //./pipe/hcua-2 >/dev/null')).toBe('//./pipe/hcua-2')
    expect(driverSocket('cua-driver stop --socket "/tmp/my driver.sock"')).toBe('/tmp/my driver.sock')
    expect(driverSocket('ls --socket /x')).toBeNull()
    expect(driverSocket('cua-driver status')).toBeNull()
  })

  it('runs a granted command even when the bar can’t be drawn', async () => {
    const h = harness(on('atlas'), ['chat'])
    ;(h.authority as unknown as { deps: AuthorityDeps }).deps.screen = () => {
      throw new Error('quitting')
    }
    const granted = await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas'))
    const running = h.authority.exec(HOST, { device_id: DEVICE, profile: 'atlas', session_id: 's1', exec_id: 'e1', grant: granted.ok ? granted.result.grant! : '', command: 'cua-driver status' } as never)
    h.finish[0]!(0)
    expect((await running).ok).toBe(true)
  })

  it('tells a Hermes nothing about the computer while it’s off or no bot there is ticked', () => {
    expect(declarationFor(HOST, { on: false, bots: [`${HOST}\natlas`] }, DEVICE, facts, ['atlas'])).toEqual({ device_id: DEVICE, mode: 'off' })
    expect(declarationFor(HOST, { on: true, bots: ['https://other.example.com\natlas'] }, DEVICE, facts, ['atlas'])).toEqual({ device_id: DEVICE, mode: 'off' })
  })

  it('names every bot there that isn’t ticked Off', () => {
    const told = declarationFor(HOST, on('atlas'), DEVICE, facts, ['atlas', 'nova', 'default'])
    expect(told).toMatchObject({ device_id: DEVICE, mode: 'ask', hostname: 'laptop', off_profiles: ['default', 'nova'] })
    expect(told && 'connection_id' in told && told.connection_id!.length).toBeLessThanOrEqual(128)
  })

  it('finds Git Bash for Windows, never WSL’s bash', () => {
    const files = new Set(['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Windows\\System32\\bash.exe'])
    const host = linuxHost({ platform: 'win32', env: { ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Windows\\System32' }, exists: f => files.has(f) })
    expect(windowsGitBash(host)).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
    expect(windowsGitBash(linuxHost({ platform: 'win32', env: { PATH: 'C:\\Windows\\System32' }, exists: f => f === 'C:\\Windows\\System32\\bash.exe' }))).toBeNull()
    expect(shellPath('C:\\Users\\me', 'win32')).toBe('/c/Users/me')
    expect(shellPath('/home/me', 'linux')).toBe('/home/me')
  })

  it('shows the whole action on the ask, escaped', () => {
    const page = devicePage({ bot: 'atlas', hermes: 'hermes.example.com', summary: 'Run a command: rm <x>', detail: 'rm <x>\necho "hi"' })
    expect(page).toContain('rm &lt;x&gt;')
    expect(page).not.toContain('<x>')
    expect(page.indexOf('href="conduit-device://deny" autofocus')).toBeGreaterThan(0)
  })

  it('keeps a long summary readable: its head on the line, all of it in the box', () => {
    const long = 'echo ' + 'x'.repeat(3000)
    for (const detail of ['', long]) {
      const page = devicePage({ bot: 'atlas', hermes: 'h', summary: long, detail })
      expect(page).toContain(`<pre>${long}</pre>`)
      expect(page).toContain(`<p class="what">${long.slice(0, 2000)}…</p>`)
    }
  })

  it('boxes a summary too long for the action line, and counts what even the box leaves out', () => {
    const page = (summary: string) => devicePage({ bot: 'atlas', hermes: 'h', summary, detail: '' })
    expect(page('Run a command: ls')).not.toContain('<pre>')
    expect(page('x'.repeat(96))).not.toContain('<pre>')
    const spills = 'x'.repeat(97)
    expect(page(spills)).toContain(`<pre>${spills}</pre>`)
    expect(page(spills)).toContain(`<p class="what">${spills}</p>`)
    const huge = 'y'.repeat(200_001)
    expect(page(huge)).toContain(`<pre>${'y'.repeat(200_000)}\n… 1 more characters not shown</pre>`)
    // The line wraps to three lines instead of a single ellipsised one.
    expect(page('Run a command: ls')).toContain('-webkit-line-clamp:3')
  })

  // Review of #1735 (both reviewers): with a detail of its own, a summary past three lines lost its
  // tail, because the box held only the detail.
  it('boxes a summary past three lines beside a detail of its own, within one page budget', () => {
    const summary = 'z'.repeat(300)
    const detail = '#!/bin/sh\necho hi'
    expect(devicePage({ bot: 'atlas', hermes: 'h', summary, detail })).toContain(`<pre>${summary}\n\n${detail}</pre>`)
    // Both are cut together, so the page keeps one budget and still counts what neither shows.
    const long = 'a'.repeat(150_000)
    const script = 'b'.repeat(150_000 - 8) + 'TAILMARK'
    const joined = `${long}\n\n${script}`
    const page = devicePage({ bot: 'atlas', hermes: 'h', summary: long, detail: script })
    expect(page).toContain(joined.slice(0, 200_000))
    expect(page).not.toContain('TAILMARK')
    expect(page).toContain('more characters not shown</pre>')
  })

  // Review of #1735 (Muse Ember): a cut through a pair leaves half a character, and encodeURIComponent
  // throws on one, so the ask was refused with no card and its hidden window left behind.
  it('leaves no half character for the URL to choke on', () => {
    const ask = (detail: string) => ({ bot: 'atlas', hermes: 'h', summary: 'Run', detail })
    // A pair straddling the cut: 199,999 characters then a two-unit emoji.
    const split = ask('x'.repeat(199_999) + '😀')
    expect(split.detail.length).toBeGreaterThan(200_000)
    expect(() => encodeURIComponent(devicePage(split))).not.toThrow()
    // A whole page keeps its emoji.
    expect(devicePage(ask('echo 😀'))).toContain('echo 😀')
    // A half that was never whole is replaced, not carried on.
    expect(() => encodeURIComponent(devicePage(ask('a\uD800b')))).not.toThrow()
  })

  it('a page that won’t build is a no, never a window left hidden', async () => {
    const ask = { bot: 'atlas', hermes: 'h', summary: 'Run', detail: 'ls' }
    const answers: AskAnswer[] = []
    const answer = (value: AskAnswer) => answers.push(value)
    let loaded = ''
    loadAskPage({ loadURL: async url => void (loaded = url) }, ask, answer)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(loaded.startsWith('data:text/html;charset=utf-8,')).toBe(true)
    expect(answers).toEqual([])
    // Building the URL throws (as a lone half did before it was scrubbed).
    loadAskPage(
      {
        loadURL: () => {
          throw new URIError('URI malformed')
        }
      },
      ask,
      answer
    )
    expect(answers).toEqual(['deny'])
    // So does a load that never lands.
    loadAskPage({ loadURL: () => Promise.reject(new Error('gone')) }, ask, answer)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(answers).toEqual(['deny', 'deny'])
  })
})

describe.skipIf(process.platform === 'win32')('Run on this computer: running a script', () => {
  const spec = (command: string, extra: Partial<DeviceExecSpec> = {}): DeviceExecSpec => ({ shell: '/bin/bash', command, login: false, timeoutMs: 10_000, env: process.env, spawnCwd: '/', isWindows: false, ...extra })

  it('runs in the folder asked, with stdin, both streams and the exit code', async () => {
    const outcome = await runDeviceExec(spec('pwd; cat; echo err >&2; exit 3', { cwd: '/tmp', stdin: 'in' })).done
    expect(outcome.exit_code).toBe(3)
    expect(outcome.output).toContain('/tmp')
    expect(outcome.output).toContain('in')
    expect(outcome.output).toContain('err')
  })

  it('fails a folder that’s gone instead of running elsewhere', async () => {
    expect((await runDeviceExec(spec('echo ran', { cwd: '/no/such/folder' })).done).exit_code).toBe(126)
    expect(scriptFor({ command: 'ls', cwd: "/it's" })).toBe("cd -- '/it'\\''s' || exit 126\nls")
  })

  it('keeps the tail past the cap, and ends on a timeout or a cancel', async () => {
    const long = await runDeviceExec(spec('head -c 5000 /dev/zero | tr "\\0" a; echo END', { outputCap: 100 })).done
    expect(long.truncated).toBe(true)
    expect(long.output.endsWith('END\n')).toBe(true)
    const slow = await runDeviceExec(spec('sleep 5', { timeoutMs: 200 })).done
    expect(slow.exit_code).toBe(124)
    const running = runDeviceExec(spec('sleep 5'))
    running.cancel()
    expect((await running.done).exit_code).toBe(130)
  })
})

describe('Run on this computer: the step row’s mark', () => {
  it('reads Hermes’ device argument from live and saved arguments', () => {
    expect(onUserComputer({ command: 'ls', device: 'user' })).toBe(true)
    expect(onUserComputer('{"path":"a.txt","device":"user"}')).toBe(true)
    expect(onUserComputer({ command: 'ls', device: 'agent' })).toBe(false)
    expect(onUserComputer({ command: 'ls' })).toBe(false)
    expect(onUserComputer('not json')).toBe(false)
  })

  it('marks a step this computer refused as not run, never as one that ran', () => {
    const refused = '{"success": false, "error": "The user declined to let you run a command on their computer."}'
    expect(refusedOnUser(refused)).toBe(true)
    expect(refusedOnUser('{"output": "ok", "exit_code": 0}')).toBe(false)
    expect(refusedOnUser('plain text')).toBe(false)
    // Ran here and failed: still on this computer.
    expect(refusedOnUser('{"success": false, "error": "File not found: a.txt"}')).toBe(false)
    expect(refusedOnUser('{"success": false, "error": "The user\'s computer did not allow this action (off)."}')).toBe(true)
    // Unticked after the chat began: Hermes answers Off itself, before asking this computer.
    expect(refusedOnUser({ success: false, error: 'The user turned off "Execution on this computer" for you in the Hermes Desktop app, so nothing can run.' })).toBe(true)
    // computer_use words a refusal inside its own error.
    expect(refusedOnUser('{"error": "capture failed: The user declined to let you capture the screen on their computer (declined)."}')).toBe(true)
    expect(refusedOnUser('{"error": "capture failed: no window matched"}')).toBe(false)
    let state = applyEvent(emptyTranscript, { type: 'tool.start', payload: { tool_id: 't1', name: 'terminal', args: { command: 'ls', device: 'user' } } })
    state = applyEvent(state, { type: 'tool.complete', payload: { tool_id: 't1', name: 'terminal', result: refused } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'tool', onUser: true, notRun: true })
    let ran = applyEvent(emptyTranscript, { type: 'tool.start', payload: { tool_id: 't2', name: 'terminal', args: { command: 'ls', device: 'user' } } })
    ran = applyEvent(ran, { type: 'tool.complete', payload: { tool_id: 't2', name: 'terminal', result: '{"output": "x", "exit_code": 0}' } })
    expect(ran.items.at(-1)).not.toHaveProperty('notRun')
  })

  it('marks a refused step not run in saved history, and when a resume left its details out', () => {
    const refused = '{"success": false, "error": "The user declined to let you run a command on their computer."}'
    const saved = fromHistory([{ role: 'tool', name: 'terminal', tool_call_id: 'c1', args: { command: 'ls', device: 'user' }, content: refused, row_id: 1 } as never])
    expect(saved[0]).toMatchObject({ kind: 'tool', onUser: true, notRun: true })
    const bare = { ...emptyTranscript, items: fromHistory([{ role: 'tool', name: 'terminal', tool_call_id: 'c2', row_id: 2 } as never]) }
    const filled = attachBoards(bare, new Map([['c2', refused]]), new Map([['c2', '{"command":"ls","device":"user"}']]))
    expect(filled.items[0]).toMatchObject({ kind: 'tool', onUser: true, notRun: true })
  })
})

describe('Run on this computer: the ask on the phone too (Eric 2026-12-24, the phone and this app are one user)', () => {
  const where = { host: HOST, profile: 'atlas', body: { request: 'r1', bot: 'Atlas', session: 's1', call: 'c1', summary: 'Run a command: ls', detail: 'ls' } }
  const instant = () => Promise.resolve()
  type Calls = { kept: number; settled: AskAnswer[]; withdrawn: number }
  const phone = (reads: string[], calls: Calls, id = 'p1') => ({
    keep: async () => {
      calls.kept++
      return id
    },
    read: async () => (reads.length > 1 ? reads.shift()! : reads[0]) as never,
    settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => {
      calls.settled.push(answer)
      return answer
    },
    withdraw: async () => void calls.withdrawn++
  })
  const pending = () => {
    let closed = false
    let answer: (value: AskAnswer) => void = () => undefined
    const local = (signal: AbortSignal) =>
      new Promise<AskAnswer>(resolve => {
        answer = resolve
        signal.addEventListener('abort', () => {
          closed = true
          resolve('deny')
        })
      })
    return { local, answer: (value: AskAnswer) => answer(value), closed: () => closed }
  }

  it('takes the phone’s Allow Once and closes the window here', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const got = await askHereAndOnPhone(here.local, phone(['waiting', 'waiting', 'once'], calls), where, new AbortController().signal, instant)
    expect(got).toBe('once')
    expect(here.closed()).toBe(true)
    expect(calls).toEqual({ kept: 1, settled: [], withdrawn: 0 })
  })

  it('sends the window’s answer to the phone’s copy, and the phone’s earlier one stands', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const never = () => new Promise<void>(() => undefined)
    const side = { ...phone(['waiting'], calls), settle: async () => 'deny' as const }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, never)
    await new Promise(resolve => setTimeout(resolve, 0))
    here.answer('chat')
    expect(await asked).toBe('deny')
  })

  it('leaves the window to decide when the phone has no copy, or it ran out', async () => {
    for (const [id, reads] of [['', ['waiting']], ['p1', ['closed']], ['p1', ['gone']]] as const) {
      const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
      const here = pending()
      const asked = askHereAndOnPhone(here.local, phone([...reads], calls, id), where, new AbortController().signal, instant)
      await new Promise(resolve => setTimeout(resolve, 5))
      here.answer('chat')
      expect(await asked).toBe('chat')
    }
  })

  it('takes the phone’s copy back when Hermes withdraws the ask', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const stop = new AbortController()
    const asked = askHereAndOnPhone(here.local, phone(['waiting'], calls), where, stop.signal, () => new Promise<void>(() => undefined))
    await new Promise(resolve => setTimeout(resolve, 0))
    stop.abort()
    expect(await asked).toBe('deny')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls.withdrawn).toBe(1)
    expect(calls.settled).toEqual([])
  })

  it('reads and answers the plugin’s routes as this computer, on the asking bot’s profile', async () => {
    const seen: [string, string, string, unknown][] = []
    const answers: unknown[] = [{ id: 'p1' }, { status: 'allowed', scope: 'once' }, { status: 'allowed' }, { status: 'denied' }, { status: 'waiting' }, {}]
    const asks = pluginPhoneAsks(async (host, method, path, body) => (seen.push([host, method, path, body]), answers.shift()), () => ({ id: 'pc-1', name: 'Asuka' }))
    expect(await asks.keep(HOST, 'atlas', where.body)).toBe('p1')
    expect(await asks.read(HOST, 'atlas', 'p1')).toBe('once')
    expect(await asks.settle(HOST, 'default', 'p1', 'chat')).toBe('chat')
    expect(await asks.settle(HOST, 'atlas', 'p1', 'once')).toBe('deny')
    expect(await asks.read(HOST, 'atlas', 'p1')).toBe('waiting')
    await asks.withdraw(HOST, 'atlas', 'p1')
    expect(seen).toEqual([
      [HOST, 'POST', '/api/plugins/conduit_push/pc/asks?profile=atlas', { computer: 'pc-1', name: 'Asuka', ...where.body }],
      [HOST, 'GET', '/api/plugins/conduit_push/pc/ask?computer=pc-1&id=p1&profile=atlas', undefined],
      [HOST, 'POST', '/api/plugins/conduit_push/pc/ask', { computer: 'pc-1', id: 'p1', answer: 'allowed' }],
      [HOST, 'POST', '/api/plugins/conduit_push/pc/ask?profile=atlas', { computer: 'pc-1', id: 'p1', answer: 'allowed', scope: 'once' }],
      [HOST, 'GET', '/api/plugins/conduit_push/pc/ask?computer=pc-1&id=p1&profile=atlas', undefined],
      [HOST, 'DELETE', '/api/plugins/conduit_push/pc/ask?computer=pc-1&id=p1&profile=atlas', undefined]
    ])
  })

  it('reads a plugin without the routes as no copy, and the window decides', async () => {
    const asks = pluginPhoneAsks(async () => {
      throw Object.assign(new Error('Not Found'), { code: 404 })
    }, () => ({ id: 'pc-1', name: 'Asuka' }))
    expect(await asks.read(HOST, 'atlas', 'p1')).toBe('gone')
    // A copy that's gone already, or a plugin without the route, needs no take-back either.
    await expect(asks.withdraw(HOST, 'atlas', 'p1')).resolves.toBeUndefined()
    const down = pluginPhoneAsks(async () => {
      throw Object.assign(new Error('Bad Gateway'), { code: 502 })
    }, () => ({ id: 'pc-1', name: 'Asuka' }))
    await expect(down.read(HOST, 'atlas', 'p1')).rejects.toThrow('Bad Gateway')
    await expect(down.withdraw(HOST, 'atlas', 'p1')).rejects.toThrow('Bad Gateway')
  })

  it('lets the phone’s answer stand when the window answered before the copy was kept', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    let keep: (id: string) => void = () => undefined
    const side = {
      ...phone(['waiting'], calls),
      keep: () => new Promise<string>(resolve => (keep = resolve)),
      settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => (calls.settled.push(answer), 'once' as const)
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, () => new Promise<void>(() => undefined))
    here.answer('chat')
    await new Promise(resolve => setTimeout(resolve, 0))
    keep('p1')
    expect(await asked).toBe('once')
    expect(calls.settled).toEqual(['chat'])
  })

  it('takes the phone’s copy back when the window’s answer can’t be sent', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const side = {
      ...phone(['waiting'], calls),
      settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => (calls.settled.push(answer), Promise.reject(new Error('Bad Gateway')))
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, () => new Promise<void>(() => undefined))
    await new Promise(resolve => setTimeout(resolve, 0))
    here.answer('chat')
    expect(await asked).toBe('chat')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls.settled).toEqual(['chat'])
    expect(calls.withdrawn).toBe(1)
  })

  it('tries taking the copy back again while the dashboard is still down, and keeps the window’s answer', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const delays: number[] = []
    let tries = 0
    const side = {
      ...phone(['gone'], calls),
      settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => (calls.settled.push(answer), Promise.reject(new Error('Bad Gateway'))),
      withdraw: async () => {
        tries++
        if (tries < 3) throw new Error('Bad Gateway')
        calls.withdrawn++
      }
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, ms => (delays.push(ms), Promise.resolve()))
    await new Promise(resolve => setTimeout(resolve, 0))
    here.answer('chat')
    expect(await asked).toBe('chat')
    for (let i = 0; i < 10 && calls.withdrawn === 0; i++) await new Promise(resolve => setTimeout(resolve, 0))
    expect(tries).toBe(3)
    expect(calls.withdrawn).toBe(1)
    // The first wait is the poll's own; the last two are the copy's retry backoff.
    expect(delays.slice(-2)).toEqual([phonePollDelay(0), phonePollDelay(1)])
  })

  it('takes the copy back after an outage longer than the three quick tries', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    let clock = 1_000_000
    let tries = 0
    const side = {
      ...phone(['gone'], calls),
      settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => (calls.settled.push(answer), Promise.reject(new Error('Bad Gateway'))),
      withdraw: async () => {
        tries++
        // The dashboard comes back a minute after the outage began.
        if (clock < 1_060_000) throw new Error('Bad Gateway')
        calls.withdrawn++
      }
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, ms => ((clock += ms), Promise.resolve()), () => clock)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(clock).toBe(1_001_000) // the poll's first wait
    here.answer('chat')
    expect(await asked).toBe('chat')
    for (let i = 0; i < 10 && calls.withdrawn === 0; i++) await new Promise(resolve => setTimeout(resolve, 0))
    expect(tries).toBeGreaterThan(3)
    expect(calls.withdrawn).toBe(1)
  })

  it('stops taking the copy back once the phone’s copy would have run out', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const delays: number[] = []
    let clock = 1_000_000
    let tries = 0
    const side = {
      ...phone(['gone'], calls),
      settle: async (_h: string, _p: string, _id: string, answer: AskAnswer) => (calls.settled.push(answer), Promise.reject(new Error('Bad Gateway'))),
      withdraw: async () => {
        tries++
        throw new Error('Bad Gateway')
      }
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, ms => (delays.push(ms), (clock += ms), Promise.resolve()), () => clock)
    await new Promise(resolve => setTimeout(resolve, 0))
    // The ask ran for eight and a half minutes before it settled: only half a minute of the copy's life is left.
    clock = 1_000_000 + 8.5 * 60_000
    here.answer('chat')
    expect(await asked).toBe('chat')
    for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0))
    expect(tries).toBeGreaterThan(1)
    expect(tries).toBeLessThan(10)
    // Retries stop before the copy has run out (nine minutes after the plugin kept it).
    expect(clock).toBeGreaterThanOrEqual(1_000_000 + 9 * 60_000 - phonePollDelay(99))
    expect(clock).toBeLessThan(1_000_000 + 9 * 60_000)
    expect(delays.every(ms => ms <= phonePollDelay(99))).toBe(true)
    const stopped = tries
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(tries).toBe(stopped)
    expect(calls.withdrawn).toBe(0)
  })

  it('drops a read that lands after the ask settled', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    let reads = 0
    let release: (status: string) => void = () => undefined
    const side = {
      ...phone(['waiting'], calls),
      read: () => {
        reads++
        return new Promise<string>(resolve => (release = resolve)) as never
      }
    }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, instant)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reads).toBe(1)
    here.answer('chat')
    expect(await asked).toBe('chat')
    expect(calls.settled).toEqual(['chat'])
    // The read's answer arrives only now: the window's answer already stood and no settle follows.
    release('once')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(calls.settled).toEqual(['chat'])
    expect(reads).toBe(1)
  })

  it('starts no read once the ask settled while the poll waited', async () => {
    const calls: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    let reads = 0
    let releaseWait: () => void = () => undefined
    const side = { ...phone(['waiting'], calls), read: async () => (reads++, 'waiting') as never }
    const asked = askHereAndOnPhone(here.local, side, where, new AbortController().signal, () => new Promise<void>(resolve => (releaseWait = resolve)))
    await new Promise(resolve => setTimeout(resolve, 0))
    here.answer('chat')
    expect(await asked).toBe('chat')
    releaseWait()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reads).toBe(0)
  })

  it('knows a copy whose id never came by its request: the phone’s answer counts, and the window’s takes it back (issue 2522)', async () => {
    const lost = { ...where, body: { ...where.body, request: 'the-copys-request' } }
    const ids: string[] = []
    const side = (reads: string[], calls: Calls) => ({
      ...phone(reads, calls),
      // The plugin kept it, but its reply never got back.
      keep: async () => (calls.kept++, Promise.reject(new Error('socket hang up'))),
      read: async (_h: string, _p: string, id: string) => (ids.push(id), reads.length > 1 ? reads.shift()! : reads[0]) as never,
      settle: async (_h: string, _p: string, id: string, answer: AskAnswer) => (ids.push(id), calls.settled.push(answer), answer),
      withdraw: async (_h: string, _p: string, id: string) => (ids.push(id), void calls.withdrawn++)
    })
    const tapped: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const onPhone = pending()
    expect(await askHereAndOnPhone(onPhone.local, side(['waiting', 'once'], tapped), lost, new AbortController().signal, instant)).toBe('once')
    expect(onPhone.closed()).toBe(true)

    const answeredHere: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const here = pending()
    const asked = askHereAndOnPhone(here.local, side(['waiting'], answeredHere), lost, new AbortController().signal, () => new Promise<void>(() => undefined))
    await new Promise(resolve => setTimeout(resolve, 0))
    here.answer('chat')
    expect(await asked).toBe('chat')
    expect(answeredHere.settled).toEqual(['chat'])

    const stopped: Calls = { kept: 0, settled: [], withdrawn: 0 }
    const stop = new AbortController()
    const withdrawn = askHereAndOnPhone(pending().local, side(['waiting'], stopped), lost, stop.signal, () => new Promise<void>(() => undefined))
    stop.abort()
    expect(await withdrawn).toBe('deny')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(stopped.withdrawn).toBe(1)
    expect([...new Set(ids)]).toEqual(['the-copys-request'])
  })

  it('reads a refusal to keep the copy as no copy, and a lost reply as one that may be there', async () => {
    const asks = (code?: number) =>
      pluginPhoneAsks(async () => {
        throw Object.assign(new Error('no'), code === undefined ? {} : { code })
      }, () => ({ id: 'pc-1', name: 'Asuka' }))
    for (const code of [400, 404, 429]) expect(await asks(code).keep(HOST, 'atlas', where.body)).toBe('')
    for (const code of [408, 502, undefined]) await expect(asks(code).keep(HOST, 'atlas', where.body)).rejects.toThrow('no')
  })

  it('mints the grant the phone chose, with the chat and tool call on its copy', async () => {
    const h = harness(on('atlas'))
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    const kept: unknown[] = []
    deps.ask = (_ask, signal) => new Promise<AskAnswer>(resolve => signal.addEventListener('abort', () => resolve('deny')))
    deps.wait = () => Promise.resolve()
    deps.phone = {
      keep: async (_host, _profile, body) => (kept.push(body), 'p1'),
      read: async () => 'once',
      settle: async () => 'once',
      withdraw: async () => undefined
    }
    const answer = await h.authority.authorize(HOST, 'hermes', 'r1', { ...(authorize('atlas') as object), tool_call_id: 'call-9' } as never)
    expect(answer.ok && 'grant' in answer.result && answer.result.scope).toBe('once')
    expect(kept).toEqual([{ request: expect.any(String), bot: 'atlas', session: 's1', call: 'call-9', summary: 'Run a command: ls', detail: 'ls' }])
    // Hermes numbers its requests from one again after a restart: each copy has a request of its own, so taking an old
    // one back by it never takes a new one (issue 2522).
    await h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas', 's2'))
    const requests = kept.map(body => (body as { request: string }).request)
    expect(new Set(requests).size).toBe(2)
    for (const request of requests) expect(request).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
  })

  it('takes the old ask back once the dashboard is back after a longer outage, leaving the new ask and another chat’s alone', async () => {
    const h = harness(on('atlas'))
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    // A fake plugin's store: the asks it still offers the phone, by id, with another chat's ask waiting.
    const store = new Map<string, { profile: string; request: string }>([['p-other', { profile: 'atlas', request: 'other' }]])
    const deleted: string[] = []
    let down = true
    let tries = 0
    let virtual = 0
    let kept = 0
    let askCount = 0
    const windows: ((answer: AskAnswer) => void)[] = []
    deps.ask = (_ask, signal) => {
      const nth = ++askCount
      return new Promise<AskAnswer>(resolve => {
        if (nth === 1) signal.addEventListener('abort', () => resolve('deny'))
        else windows.push(resolve)
      })
    }
    deps.wait = ms => {
      virtual += ms
      // The dashboard comes back half a minute into the outage, well after the three quick tries.
      if (virtual >= 30_000) down = false
      h.tick(ms)
      return Promise.resolve()
    }
    deps.phone = {
      keep: async (_host, profile, body) => {
        const id = `p${++kept}`
        store.set(id, { profile, request: body.request })
        return id
      },
      read: () => new Promise<never>(() => undefined),
      settle: async (_host, _profile, id, answer) => {
        store.delete(id)
        return answer
      },
      withdraw: async (_host, _profile, id) => {
        tries++
        if (down) throw new Error('Bad Gateway')
        deleted.push(id)
        store.delete(id)
      }
    }
    const first = h.authority.authorize(HOST, 'hermes', 'r1', authorize('atlas', 's1'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([...store.keys()].sort()).toEqual(['p-other', 'p1'])
    // The dashboard's socket closes for a restart: the ask is withdrawn while every DELETE fails.
    h.authority.closeAsksOf(HOST)
    expect(await first).toEqual({ ok: true, result: { denied: true, reason: 'no answer' } })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tries).toBeGreaterThan(3)
    expect(deleted).toEqual(['p1'])
    expect([...store.keys()]).toEqual(['p-other'])
    // Hermes asks again on the reconnected socket: the phone shows only the new ask beside the other chat's.
    const again = h.authority.authorize(HOST, 'hermes', 'r2', authorize('atlas', 's1'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect([...store.keys()].sort()).toEqual(['p-other', 'p2'])
    windows[0]('chat')
    const answer = await again
    expect(answer.ok && 'grant' in answer.result).toBe(true)
    expect([...store.keys()]).toEqual(['p-other'])
  })

  it('scrubs the phone copy’s cut text so no cut ends in half a character', async () => {
    const h = harness(on('atlas'))
    const deps = (h.authority as unknown as { deps: AuthorityDeps }).deps
    const kept: { summary?: string; detail?: string }[] = []
    deps.ask = (_ask, signal) => new Promise<AskAnswer>(resolve => signal.addEventListener('abort', () => resolve('deny')))
    deps.wait = () => Promise.resolve()
    deps.phone = {
      keep: async (_host, _profile, body) => (kept.push(body), 'p1'),
      read: async () => 'once',
      settle: async () => 'once',
      withdraw: async () => undefined
    }
    const summary = 's'.repeat(1_999) + '😀'
    const detail = 'd'.repeat(3_999) + '😀'
    await h.authority.authorize(HOST, 'hermes', 'r3', { ...(authorize('atlas', 's3') as object), summary, detail } as never)
    expect(kept).toHaveLength(1)
    expect(kept[0].summary).toBe('s'.repeat(1_999) + '\uFFFD')
    expect(kept[0].detail).toBe('d'.repeat(3_999) + '\uFFFD')
  })
})
