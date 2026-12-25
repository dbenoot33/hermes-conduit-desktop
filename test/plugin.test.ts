import { describe, expect, it, vi } from 'vitest'
import { isOlder, jobState, stashedEditsOf, withStashedEdits, outcomeAfterStall, parseChangelog, selfUpdatePath, pluginStatus, stashedEditsNote, releaseNotes, runningVersion, serves, stallLimitMs, untilQuiet, updateAvailable } from '../src/renderer/src/state/plugin'
import { versionFromManifest } from '../src/main/pluginRelease'

const CHANGELOG = `# CollaborativeIA plugin changelog

Intro text.

- \`## <version> (<YYYY-MM-DD>)\`: not an entry.

## 0.177.30 (2026-11-18)

### Security

- Sealed pushes stay sealed.

### Fixes

- A long line that wraps
  onto the next one.

## 0.177.29 (2026-11-17)

### New and improved

- Local Live is faster.

## 0.177.28 (2026-11-16)

### Fixes

- Old fix.
`

describe('plugin status', () => {
  it('reads the capabilities answer', () => {
    const status = pluginStatus({
      version: '0.177.30',
      loaded_version: '0.177.28',
      restart_needed: true,
      capabilities: ['pairing', 3],
      degraded: ['workspace-files']
    })
    expect(status).toMatchObject({
      state: 'reported',
      version: '0.177.30',
      loadedVersion: '0.177.28',
      restartNeeded: true,
      capabilities: ['pairing'],
      managedBy: null
    })
    expect(runningVersion(status)).toBe('0.177.28')
    expect(runningVersion(pluginStatus({ version: '1.0', restart_needed: true }))).toBeNull()
    expect(pluginStatus(null).state).toBe('unknown')
    expect(serves(status, ['pairing'])).toBe(true)
    expect(serves(status, ['pairing', 'gpt-live'])).toBe(false)
  })

  it('compares dotted versions, an unreadable one older', () => {
    expect(isOlder('0.9.1', '0.10.0')).toBe(true)
    expect(isOlder('0.10.0', '0.10')).toBe(false)
    expect(isOlder(null, '0.1')).toBe(true)
    expect(isOlder('abc', '0')).toBe(true)
  })

  it('offers an update when main is newer, never on a managed host', () => {
    expect(updateAvailable(pluginStatus({ version: '0.177.28', loaded_version: '0.177.28' }), '0.177.30')).toBe(true)
    expect(updateAvailable(pluginStatus({ version: '0.177.30', loaded_version: '0.177.30' }), '0.177.30')).toBe(false)
    expect(updateAvailable(pluginStatus({ version: '0.177.30', loaded_version: '0.177.28', restart_needed: true }), '0.177.30')).toBe(false)
    expect(updateAvailable(pluginStatus({ version: '0.1', managed_by: 'Hermes Hub' }), '0.177.30')).toBe(false)
    // Hermes' own managed mode: managed, named by nobody (issue 1812).
    expect(pluginStatus({ version: '0.1', managed: true })).toMatchObject({ managedBy: '' })
    expect(updateAvailable(pluginStatus({ version: '0.1', managed: true }), '0.177.30')).toBe(false)
    expect(pluginStatus({ version: '0.1', managed: false })).toMatchObject({ managedBy: null })
    expect(updateAvailable(pluginStatus({ version: '0.1' }), null)).toBe(false)
  })
})

describe('plugin changelog', () => {
  it('reads entries, kinds and wrapped lines', () => {
    const entries = parseChangelog(CHANGELOG)
    expect(entries.map(e => e.version)).toEqual(['0.177.30', '0.177.29', '0.177.28'])
    expect(entries[0].released).toBe('2026-11-18')
    expect(entries[0].changes[1]).toEqual({ version: '0.177.30', kind: 'fixes', text: 'A long line that wraps onto the next one.' })
  })

  it('lists what an update brings, security first', () => {
    const notes = releaseNotes(parseChangelog(CHANGELOG), '0.177.28', '0.177.30')!
    expect(notes.security).toBe(true)
    expect(notes.released).toBe('2026-11-18')
    expect(notes.changes.map(c => c.kind)).toEqual(['security', 'fixes', 'new'])
    expect(releaseNotes([], '0.1', '0.2')).toBeNull()
  })

  it('reads the version from plugin.yaml', () => {
    expect(versionFromManifest('name: conduit_push\nversion: 0.177.29\n')).toBe('0.177.29')
    expect(versionFromManifest("version: '1.2.3'")).toBe('1.2.3')
    expect(versionFromManifest(null)).toBeNull()
  })
})

describe('host update job', () => {
  // notifier issue 1628: a pull that stashed the plugin's own edits says so in the status, as the phone does.
  it('says when the pull stashed the plugin’s own edits', () => {
    const note = stashedEditsNote()
    expect(note).toContain('git stash')
    expect(jobState({ step: 'done', version: '0.3', local_edits_stashed: true })).toEqual({ phase: 'updated', version: '0.3', stashedEdits: true })
    expect(jobState({ step: 'failed', detail: 'no', local_edits_stashed: true })).toEqual({ phase: 'failed', detail: `no ${note}`, stashedEdits: true })
    expect(jobState({ step: 'failed', code: 'restart_needed', local_edits_stashed: true })).toEqual({ phase: 'needsDashboardRestart', detail: note, stashedEdits: true })
    // A later outcome for the same update keeps saying so (DeepSeek on desktop#1979).
    expect(stashedEditsOf({ phase: 'failed', detail: `no ${note}`, stashedEdits: true })).toBe(true)
    expect(stashedEditsOf({ phase: 'failed', detail: 'no' })).toBe(false)
    expect(withStashedEdits({ phase: 'updated', version: '0.3' }, true)).toEqual({ phase: 'updated', version: '0.3', stashedEdits: true })
    expect(withStashedEdits({ phase: 'needsDashboardRestart', detail: null }, true)).toEqual({ phase: 'needsDashboardRestart', detail: note, stashedEdits: true })
    expect(withStashedEdits({ phase: 'updated', version: '0.3' }, false)).toEqual({ phase: 'updated', version: '0.3' })
  })

  it('reads each step and how it ended', () => {
    expect(jobState({ step: 'downloading' })).toEqual({ phase: 'updating', step: 'downloading' })
    expect(jobState({ step: 'restarting_gateway', gateway_stage: 'draining' })).toEqual({ phase: 'updating', step: 'draining' })
    expect(jobState({ step: 'waiting_for_chats', running_chats: 3 })).toEqual({ phase: 'updating', step: 'waitingForChats', chats: 3 })
    expect(jobState({ step: 'done', loaded_version: '0.2' })).toEqual({ phase: 'updated', version: '0.2' })
    expect(jobState({ step: 'failed', code: 'restart_needed', detail: 'x' })).toEqual({ phase: 'needsDashboardRestart', detail: 'x' })
    // A plugin host or Hermes Desktop restarted nothing (notifier issue 1397).
    expect(jobState({ step: 'failed', code: 'restart_needed', detail: 'x', restarts_skipped: true }))
      .toEqual({ phase: 'needsDashboardRestart', detail: 'x', restartsSkipped: true })
    // A caution scan can be accepted (Update Anyway); a dangerous one stays a failure.
    const held = {
      step: 'failed',
      code: 'scan_blocked',
      scan_verdict: 'caution',
      scan_finding_count: 9,
      detail: 'BLOCKED',
      scan_findings: [{ severity: 'high', category: 'exec', file: 'tests/x.py', line: 7, description: 'subprocess' }, { severity: 'low' }]
    }
    expect(jobState(held)).toEqual({ phase: 'scanHeld', id: null, findings: ['high · exec · tests/x.py:7: subprocess', 'low'], count: 9 })
    expect(jobState({ ...held, id: 'j7' })).toMatchObject({ phase: 'scanHeld', id: 'j7' })
    expect(jobState({ ...held, id: 7 })).toMatchObject({ phase: 'scanHeld', id: null })
    expect(jobState({ ...held, scan_verdict: 'dangerous' })).toEqual({ phase: 'failed', detail: 'BLOCKED' })
    expect(selfUpdatePath(true)).toBe('/api/plugins/conduit_push/self/update?force=true')
    expect(selfUpdatePath()).toBe('/api/plugins/conduit_push/self/update')
    expect(jobState({ step: 'failed', detail: '' })).toEqual({ phase: 'failed', detail: null })
    expect(jobState({ step: 'something_new' })).toEqual({ phase: 'updating', step: 'downloading' })
    expect(jobState(null)).toBeNull()
  })
})

describe('an update that goes quiet', () => {
  it('stops waiting on a download after six quiet minutes, longer on the restarts', () => {
    expect(stallLimitMs({ phase: 'updating', step: 'downloading' })).toBe(360_000)
    expect(stallLimitMs({ phase: 'updating', step: 'restartingDashboard' })).toBe(1_800_000)
    expect(stallLimitMs({ phase: 'failed', detail: null })).toBeNull()
  })

  it('says where the host stands', () => {
    const run = { startedMs: 1_000_000_000, jobId: null }
    const STALLED = 'stalled'
    const old = pluginStatus({ version: '0.10.0', loaded_version: '0.10.0', restart_needed: false, capabilities: [] })
    const current = pluginStatus({ version: '0.192.0', loaded_version: '0.192.0', restart_needed: false, capabilities: [] })
    // Nothing on the host and the old plugin still runs: it never got going.
    expect(outcomeAfterStall(null, old, '0.192.0', run, STALLED)).toEqual({ phase: 'failed', detail: STALLED })
    // An earlier update's finished job isn't this one's.
    expect(outcomeAfterStall({ id: 'old', step: 'done', loaded_version: '0.10.0', started_at: 900_000 }, old, '0.192.0', run, STALLED)).toEqual({
      phase: 'failed',
      detail: STALLED
    })
    // Still running on the host: left to it.
    expect(outcomeAfterStall({ id: 'j', step: 'downloading', started_at: 1_000_010 }, old, '0.192.0', run, STALLED)).toEqual({ phase: 'runningOnHost' })
    // One this run started that ended says how.
    expect(outcomeAfterStall({ id: 'j', step: 'failed', detail: 'no route', started_at: 1_000_010 }, old, '0.192.0', run, STALLED)).toEqual({
      phase: 'failed',
      detail: 'no route'
    })
    // The job this run followed is its own, whatever the host's clock says.
    expect(
      outcomeAfterStall({ id: 'j', step: 'failed', detail: 'no route', started_at: 990_000 }, old, '0.192.0', { ...run, jobId: 'j' }, STALLED)
    ).toEqual({ phase: 'failed', detail: 'no route' })
    // The offered version runs: updated, on a host that manages its plugin too.
    expect(outcomeAfterStall(null, current, '0.192.0', run, STALLED)).toEqual({ phase: 'updated', version: '0.192.0' })
    const managed = pluginStatus({ version: '0.10.0', loaded_version: '0.10.0', restart_needed: false, capabilities: [], managed_by: 'nix' })
    expect(outcomeAfterStall(null, managed, '0.192.0', run, STALLED)).toEqual({ phase: 'failed', detail: STALLED })
  })

  it('ends a run the host stops answering, and only that', async () => {
    vi.useFakeTimers()
    try {
      // Every read fails: nothing is heard, so the watchdog ends it past the limit.
      const quiet = untilQuiet(() => new Promise<void>(() => {}), () => 60_000, 15_000)
      await vi.advanceTimersByTimeAsync(75_000)
      await expect(quiet).resolves.toBe('stalled')

      // A host that answers every two seconds, even on the same step, keeps it going until it ends.
      let answers = 0
      const busy = untilQuiet(
        heard =>
          new Promise<void>(resolve => {
            const poll = setInterval(() => {
              heard()
              if (++answers === 100) {
                clearInterval(poll)
                resolve()
              }
            }, 2_000)
          }),
        () => 60_000,
        15_000
      )
      await vi.advanceTimersByTimeAsync(200_000)
      await expect(busy).resolves.toBe('done')
    } finally {
      vi.useRealTimers()
    }
  })
})
