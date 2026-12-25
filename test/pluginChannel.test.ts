import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stableFromChannels } from '../src/main/pluginRelease'
import { keptWritable } from '../src/main/keptHosts'
import { heldVersion, offeredVersion, outcomeAfterStall, pluginStatus, selfUpdatePath, updateAvailable, type PluginStatus } from '../src/renderer/src/state/plugin'
import { channelChange, pickChannel, pickedChannel, shownChannel, stableVersion, syncPluginChannel, untilThrough } from '../src/renderer/src/state/pluginChannel'
import { settledOutcome } from '../src/renderer/src/state/pluginUpdate'

vi.mock('electron', () => ({ net: { fetch: vi.fn() } }))

const reported = (version: string, channel?: unknown): PluginStatus =>
  pluginStatus({ ok: true, version, loaded_version: version, capabilities: ['self-update'], ...(channel === undefined ? {} : { update_channel: channel }) })
const stable = (version: string) => ({ channel: 'stable', version })
const HOST = 'https://home.example'

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key)
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('which plugin versions a dashboard installs (issue 5289)', () => {
  it('offers a host on stable its own version, whatever is on main', () => {
    const held = reported('0.340.0', stable('0.341.0'))
    expect(heldVersion(held)).toBe('0.341.0')
    expect(offeredVersion(held, '0.345.0')).toBe('0.341.0')
    expect(updateAvailable(held, '0.345.0')).toBe(true)
    // Its own version is known before GitHub answers.
    expect(updateAvailable(held, null)).toBe(true)
    expect(updateAvailable(reported('0.341.0', stable('0.341.0')), '0.345.0')).toBe(false)
    expect(updateAvailable(reported('0.345.0', stable('0.341.0')), '0.346.0')).toBe(false)
    for (const channel of [undefined, { channel: null, version: null }, { channel: 'latest', version: null }]) {
      expect(offeredVersion(reported('0.341.0', channel), '0.345.0')).toBe('0.345.0')
      expect(updateAvailable(reported('0.341.0', channel), '0.345.0')).toBe(true)
    }
    expect(selfUpdatePath(false, heldVersion(held))).toBe('/api/plugins/conduit_push/self/update?version=0.341.0')
    expect(selfUpdatePath(true, '0.341.0')).toBe('/api/plugins/conduit_push/self/update?force=true&version=0.341.0')
  })

  it('ends a run on the stable version as updated', async () => {
    const done = reported('0.341.0', stable('0.341.0'))
    expect(outcomeAfterStall(null, done, '0.345.0', { startedMs: 0, jobId: null }, 'quiet')).toEqual({ phase: 'updated', version: '0.341.0' })
    expect(await settledOutcome({ phase: 'runningOnHost' }, done, '0.345.0', async () => ({}))).toEqual({ phase: 'updated', version: '0.341.0' })
  })

  it('names the version this Conduit was built with, or a newer one marked stable since', () => {
    expect(stableVersion(null, '0.341.0')).toBe('0.341.0')
    expect(stableVersion('0.147.1', '0.341.0')).toBe('0.341.0')
    expect(stableVersion('0.343.0', '0.341.0')).toBe('0.343.0')
    expect(stableVersion('0.343.0', null)).toBeNull()
    expect(stableFromChannels('# why\nstable: 0.343.0  # raised\n')).toBe('0.343.0')
    expect(stableFromChannels('version: 0.343.0\n')).toBeNull()
    expect(stableFromChannels(null)).toBeNull()
  })

  it("tells a host what it should do, and leaves another device's choice alone", () => {
    const at = (version: string) => ({ channel: 'stable' as const, version })
    expect(channelChange({ channel: null }, 'stable', false, '0.341.0')).toEqual(at('0.341.0'))
    expect(channelChange({ channel: null }, 'latest', false, null)).toEqual({ channel: 'latest' })
    expect(channelChange({ channel: null }, 'stable', false, null)).toBeNull()
    expect(channelChange(at('0.340.0'), 'stable', false, '0.341.0')).toEqual(at('0.341.0'))
    expect(channelChange(at('0.342.0'), 'stable', true, '0.341.0')).toBeNull()
    expect(channelChange(at('0.340.0'), 'latest', false, '0.341.0')).toEqual(at('0.341.0'))
    expect(channelChange({ channel: 'latest' }, 'stable', false, '0.341.0')).toBeNull()
    expect(channelChange({ channel: 'latest' }, 'stable', true, '0.341.0')).toEqual(at('0.341.0'))
    expect(channelChange(at('0.341.0'), 'latest', true, '0.341.0')).toEqual({ channel: 'latest' })
    expect(channelChange({ channel: 'latest' }, 'latest', true, '0.341.0')).toBeNull()
  })

  it('holds a host by default, and tells each one a choice made here once', async () => {
    const sent: unknown[] = []
    const http = async (_method: 'GET' | 'POST', path: string, body?: unknown) => {
      expect(path).toBe('/api/plugins/conduit_push/self/channel')
      sent.push(body)
      return { ok: true, update_channel: body }
    }
    expect(pickedChannel()).toBe('stable')
    expect(await syncPluginChannel(HOST, reported('0.341.0', { channel: null }), http, '0.341.0')).toEqual(stable('0.341.0'))
    expect(sent).toEqual([stable('0.341.0')])

    const held = reported('0.341.0', stable('0.341.0'))
    pickChannel('latest')
    expect(shownChannel(held)).toBe('stable')
    expect(await syncPluginChannel(HOST, held, async () => Promise.reject(new Error('away')), '0.341.0')).toBeNull()
    expect(await syncPluginChannel(HOST, held, http, '0.341.0')).toEqual({ channel: 'latest' })
    // The phone put it back on stable since: that stands here.
    sent.length = 0
    expect(await syncPluginChannel(HOST, held, http, '0.341.0')).toBeNull()
    expect(sent).toEqual([])
    expect(await syncPluginChannel('https://work.example', held, http, '0.341.0')).toEqual({ channel: 'latest' })
  })

  it("asks again a dashboard that couldn't be reached, until it is or the connection goes", async () => {
    vi.useFakeTimers()
    try {
      const answers = [false, false, true]
      const check = vi.fn(async () => answers.shift() ?? true)
      untilThrough(check, [10, 20, 30])
      await vi.advanceTimersByTimeAsync(100)
      expect(check).toHaveBeenCalledTimes(3)

      const away = vi.fn(async () => Promise.reject(new Error('away')))
      const stop = untilThrough(away, [10, 20, 30])
      await vi.advanceTimersByTimeAsync(15)
      stop()
      await vi.advanceTimersByTimeAsync(100)
      expect(away).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves a plugin that keeps no choice, and a managed host, alone', async () => {
    const http = vi.fn()
    pickChannel('latest')
    expect(await syncPluginChannel(HOST, reported('0.339.0'), http, '0.341.0')).toBeNull()
    expect(await syncPluginChannel(HOST, pluginStatus({ version: '1', managed: true, update_channel: { channel: null } }), http, '0.341.0')).toBeNull()
    expect(http).not.toHaveBeenCalled()
    expect(shownChannel(reported('0.339.0'))).toBe('latest')
    expect(keptWritable('/api/plugins/conduit_push/self/channel')).toBe(true)
  })
})
