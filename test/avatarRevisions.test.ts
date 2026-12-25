// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { AVATAR_CHANGED, AVATAR_RECHECK_MS, readAvatar, setAvatarHost, useBots } from '../src/renderer/src/state/useBots'
import { keptRosters } from '../src/renderer/src/state/bots'

let revision: string | null = 'webp:1:10'
let hasAvatar = true
let pictureReads = 0
let rosterReads = 0
let revisionAsks: string[] = []
let routeMissing = false
let changed: string[] = []
const onChanged = (event: Event) => changed.push((event as CustomEvent<string>).detail)

beforeEach(() => {
  vi.useFakeTimers()
  revision = 'webp:1:10'
  hasAvatar = true
  pictureReads = 0
  rosterReads = 0
  revisionAsks = []
  routeMissing = false
  changed = []
  keptRosters.clear()
  // Each test its own dashboard, so what one saw doesn't carry into the next.
  setAvatarHost(`h${Math.random()}`)
  window.addEventListener(AVATAR_CHANGED, onChanged)
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: (method: string) => {
      if (method === 'profiles.get_asset') {
        pictureReads += 1
        return Promise.resolve({ ok: true, result: { found: true, data_url: `data:image/webp;base64,${pictureReads}` } })
      }
      rosterReads += 1
      return Promise.resolve({ ok: true, result: { profiles: [{ name: 'furina', has_avatar: hasAvatar }] } })
    },
    httpOutcome: (_method: string, path: string) => {
      revisionAsks.push(path)
      if (routeMissing) return Promise.resolve({ ok: false, error: 'Not Found', code: 404 })
      return Promise.resolve({ ok: true, result: { revisions: { furina: revision } } })
    },
    onEvent: () => () => {}
  }
})
afterEach(() => {
  window.removeEventListener(AVATAR_CHANGED, onChanged)
  vi.useRealTimers()
})


describe("a bot's picture changed on the host (desktop issue 2086)", () => {
  it('is read again once its revision moves, and only then', async () => {
    const dashboard = `d${Math.random()}`
    setAvatarHost(dashboard)
    const hook = renderHook(() => useBots(true, dashboard, { withSessions: false }), undefined)
    await settle()
    expect(revisionAsks[0]).toContain('names=furina')
    await readAvatar('furina')
    expect(pictureReads).toBe(1)

    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(changed).toEqual([])
    await readAvatar('furina')
    expect(pictureReads).toBe(1)

    revision = 'webp:2:12'
    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(changed).toEqual(['furina'])
    await readAvatar('furina')
    expect(pictureReads).toBe(2)
    hook.unmount()
  })

  it('reads the roster again when a picture comes or goes', async () => {
    const dashboard = `d${Math.random()}`
    setAvatarHost(dashboard)
    revision = null
    hasAvatar = false
    const hook = renderHook(() => useBots(true, dashboard, { withSessions: false }), undefined)
    await settle()
    expect(rosterReads).toBe(1)
    revision = 'png:3:5'
    hasAvatar = true
    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(rosterReads).toBe(2)
    expect(hook.result().bots?.[0].hasAvatar).toBe(true)
    hook.unmount()
  })

  it('reads the roster again when it disagrees with the first revision it sees', async () => {
    const dashboard = `d${Math.random()}`
    setAvatarHost(dashboard)
    // The roster was read before the picture was added; the first revision already has it.
    hasAvatar = false
    revision = 'png:4:6'
    const hook = renderHook(() => useBots(true, dashboard, { withSessions: false }), undefined)
    await settle()
    expect(rosterReads).toBe(1)
    hasAvatar = true
    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(rosterReads).toBe(2)
    // Agreeing now: the round reads nothing more.
    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(rosterReads).toBe(2)
    hook.unmount()
  })

  it('works in a window that never names its dashboard (a chat window, Quick Ask)', async () => {
    setAvatarHost('')
    const hook = renderHook(() => useBots(true, 'https://far.example', { withSessions: false }), undefined)
    await settle()
    await readAvatar('furina')
    expect(pictureReads).toBe(1)
    revision = 'webp:9:99'
    vi.advanceTimersByTime(AVATAR_RECHECK_MS)
    await settle()
    expect(changed).toEqual(['furina'])
    await readAvatar('furina')
    expect(pictureReads).toBe(2)
    hook.unmount()
  })

  it("stops asking a dashboard whose plugin hasn't the route", async () => {
    const dashboard = `d${Math.random()}`
    setAvatarHost(dashboard)
    routeMissing = true
    const hook = renderHook(() => useBots(true, dashboard, { withSessions: false }), undefined)
    await settle()
    vi.advanceTimersByTime(AVATAR_RECHECK_MS * 3)
    await settle()
    expect(revisionAsks).toHaveLength(1)
    hook.unmount()
  })
})
