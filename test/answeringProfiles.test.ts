// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const rpc = vi.fn()
const http = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { rpc: (...args: unknown[]) => rpc(...args), http: (...args: unknown[]) => http(...args) }
}))

afterEach(() => {
  document.body.innerHTML = ''
  rpc.mockReset()
  http.mockReset()
  vi.useRealTimers()
})

describe('bots answering in any chat, and what they are doing there', () => {
  it('takes the ids of chats working or streaming, not waiting, idle or starting', async () => {
    const { answeringIds } = await import('../src/renderer/src/state/liveStatus')
    const src = 'tui'
    expect(answeringIds({ sessions: [{ id: 'rt1', session_key: 'k1', status: 'working', source: src }, { id: 'rt2', status: 'idle', source: null }] })).toEqual(['rt1', 'k1'])
    expect(answeringIds({ sessions: [{ id: 'rt3', status: 'streaming', source: src }] })).toEqual(['rt3'])
    expect(answeringIds({ sessions: [{ id: 'a', status: 'waiting', source: src }, { id: 'b', status: 'starting', source: src }] })).toEqual([])
    expect(answeringIds(null)).toEqual([])
  })

  it("leaves out a legacy registry's rows, which list every profile's chats whichever is named", async () => {
    const { answeringIds } = await import('../src/renderer/src/state/liveStatus')
    // The legacy sidecar's rows carry no `source`: one bot's turn would light every bot on the dashboard.
    expect(answeringIds({ sessions: [{ id: 'rt1', session_key: 'k1', status: 'working' }] })).toEqual([])
    // One row without it is enough to tell the answer isn't one profile's.
    expect(answeringIds({ sessions: [{ id: 'rt1', status: 'working', source: 'tui' }, { id: 'rt2', status: 'idle' }] })).toEqual([])
  })

  it("lights only the bot whose own registry runs the turn, not every bot on a legacy dashboard", async () => {
    // Furina's turn, as a legacy sidecar answers every profile's read: no bot is counted from it.
    rpc.mockResolvedValue({ sessions: [{ id: 'rt-furina', session_key: 'k-furina', status: 'working' }] })
    http.mockResolvedValue({ ok: true, steps: { 'rt-furina': { phase: 'tool', tool: 'terminal', since: 1 } } })
    const { useAnsweringBots } = await import('../src/renderer/src/state/liveStatus')
    const { stepTitle } = await import('../src/renderer/src/state/liveDoing')
    let seen: ReadonlyMap<string, string | null> = new Map([['x', null]])
    function Probe() {
      seen = useAnsweringBots(true, ['furina', 'raiden', 'nahida'], 0, stepTitle)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe)))
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(rpc).toHaveBeenCalledTimes(3)
    expect([...seen]).toEqual([])
    expect(http).not.toHaveBeenCalled()
    act(() => root.unmount())
  })

  it("picks the newest step among a bot's answering chats, and only theirs", async () => {
    const { stepOf } = await import('../src/renderer/src/state/liveStatus')
    const answer = {
      steps: {
        rt1: { phase: 'tool', tool: 'terminal', since: 5 },
        k2: { phase: 'thinking', tool: null, since: 9 },
        gone: { phase: 'tool', tool: 'web', since: 50 }
      }
    }
    expect(stepOf(answer, ['rt1', 'k2'])).toEqual({ phase: 'thinking', tool: null, since: 9 })
    expect(stepOf(answer, ['rt1'])).toEqual({ phase: 'tool', tool: 'terminal', since: 5 })
    expect(stepOf(answer, ['none'])).toBeNull()
    expect(stepOf({ detail: 'Not Found' }, ['rt1'])).toBeNull()
  })

  it('names each step the way the open chat does', async () => {
    const { stepTitle } = await import('../src/renderer/src/state/liveDoing')
    expect(stepTitle({ phase: 'tool', tool: 'terminal' })).toBe('Running a command')
    expect(stepTitle({ phase: 'tool', tool: 'files' })).toBe('Working with files')
    expect(stepTitle({ phase: 'tool', tool: 'connector' })).toBe('Using a tool')
    expect(stepTitle({ phase: 'thinking' })).toBe('Thinking…')
    expect(stepTitle({ phase: 'approval' })).toBe('Needs approval')
    expect(stepTitle({ phase: 'input' })).toBe('Waiting for your answer')
    expect(stepTitle({ phase: 'later' })).toBeNull()
  })

  it("reads each bot's registry, then the steps of the bots answering, the default profile without a profile", async () => {
    vi.useFakeTimers()
    rpc.mockImplementation((_method: string, params: { profile?: string }) =>
      Promise.resolve({ sessions: [{ id: `rt-${params.profile ?? 'default'}`, status: params.profile ? 'working' : 'idle', source: 'tui' }] })
    )
    http.mockImplementation((_method: string, path: string) =>
      path.endsWith('profile=furina')
        ? Promise.resolve({ ok: true, steps: { 'rt-furina': { phase: 'tool', tool: 'terminal', since: 1 } } })
        : Promise.reject(new Error('404 Not Found'))
    )
    const { useAnsweringBots } = await import('../src/renderer/src/state/liveStatus')
    const { stepTitle } = await import('../src/renderer/src/state/liveDoing')
    let seen: ReadonlyMap<string, string | null> = new Map()
    function Probe() {
      seen = useAnsweringBots(true, ['default', 'furina', 'raiden'], 0, stepTitle)
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe)))
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(rpc).toHaveBeenCalledWith('session.active_list', {})
    expect(rpc).toHaveBeenCalledWith('session.active_list', { profile: 'furina' })
    // Only the bots answering are asked for steps; an older plugin's refusal is just no step.
    expect(http.mock.calls.map(call => call[1])).toEqual([
      '/api/plugins/conduit_push/live-steps?profile=furina',
      '/api/plugins/conduit_push/live-steps?profile=raiden'
    ])
    expect([...seen]).toEqual([
      ['furina', 'Running a command'],
      ['raiden', null]
    ])
    rpc.mockClear()
    await act(async () => {
      vi.advanceTimersByTime(4_000)
      await Promise.resolve()
    })
    expect(rpc).toHaveBeenCalledTimes(3)
    act(() => root.unmount())
  })

  it('reads on while hidden when asked, and keeps a bot answering through a read that fails', async () => {
    vi.useFakeTimers()
    rpc.mockImplementation(() => Promise.resolve({ sessions: [{ id: 'rt-f', session_key: 'stored-f', status: 'working', source: 'tui' }] }))
    http.mockResolvedValue({ ok: true, steps: {} })
    const { useAnsweringBots } = await import('../src/renderer/src/state/liveStatus')
    const { stepTitle } = await import('../src/renderer/src/state/liveDoing')
    let seen: ReadonlyMap<string, string | null> = new Map()
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    function Probe({ nudge }: { nudge: number }) {
      seen = useAnsweringBots(true, ['furina'], nudge, stepTitle, { hiddenToo: true })
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Probe, { nudge: 0 })))
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect([...seen.keys()]).toEqual(['furina'])
    // A read that fails says nothing: the bot is still answering.
    rpc.mockImplementationOnce(() => Promise.reject(new Error('gateway restarting')))
    await act(async () => {
      vi.advanceTimersByTime(4_000)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect([...seen.keys()]).toEqual(['furina'])
    // Nor does one right after another chat's turn ended restarts the reads.
    rpc.mockImplementationOnce(() => Promise.reject(new Error('gateway restarting')))
    await act(async () => root.render(createElement(Probe, { nudge: 1 })))
    await act(async () => {
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect([...seen.keys()]).toEqual(['furina'])
    act(() => root.unmount())
    Reflect.deleteProperty(document, 'hidden')
  })

  it('feeds them into the running set the Bots list and rail faces draw, with their steps (App.tsx)', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toMatch(/const answering = useAnsweringBots\(connected, answeringNames, turnsDone, stepTitle, \{ hiddenToo: petsOutHere \}\)/)
    expect(app).toMatch(/const names = new Set<string>\(answering\.keys\(\)\)/)
  })
})
