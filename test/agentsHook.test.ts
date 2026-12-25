// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useAgents } from '../src/renderer/src/state/useAgents'

type Props = { sid: string | null; running: boolean }
type Outcome = { ok: true; result: unknown } | { ok: false; error: string; code?: number; reason?: string }
let calls: string[] = []
let http: (path: string) => Promise<unknown>
let answer: (method: string, params: Record<string, unknown>) => Outcome

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  answer = () => ({ ok: true, result: { subagents: [] } })
  http = async () => { throw new Error('no http expected') }
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string, params: Record<string, unknown>) => {
      calls.push(method)
      return method === 'process.list' ? { ok: true, result: { processes: [] } } : answer(method, params)
    },
    httpOutcome: async (_method: string, path: string) => ({ ok: true, result: await http(path) }),
    onEvent: () => () => undefined
  }
})

afterEach(() => {
  vi.useRealTimers()
})

const roster = () => calls.filter(c => c === 'subagent.list').length
const hookFor = (props: Props) => renderHook(({ sid, running }: Props) => useAgents(sid, true, running), props)

describe('the delegate agents hook (issues 4363, 4360)', () => {
  it('tries a bare handler error once more as the chat opens, and not a refusal', async () => {
    let first = true
    answer = () => {
      if (first) {
        first = false
        return { ok: false, error: 'boom', code: -32000 }
      }
      return { ok: true, result: { subagents: [{ subagent_id: 'sa1', goal: 'Find it', status: 'running' }] } }
    }
    const hook = hookFor({ sid: 'a', running: false })
    await settle()
    expect(roster()).toBe(1)
    await vi.advanceTimersByTimeAsync(3_000)
    await settle()
    expect(roster()).toBe(2)
    expect(hook.result().agents.map(a => a.id)).toEqual(['sa1'])
    hook.unmount()

    calls = []
    answer = () => ({ ok: false, error: 'no', code: -32000, reason: 'permission_denied' })
    const refused = hookFor({ sid: 'b', running: false })
    await settle()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(roster()).toBe(1)
    refused.unmount()
  })

  it('does not retry for a hook that closed during the wait', async () => {
    answer = () => ({ ok: false, error: 'boom', code: -32603 })
    const hook = hookFor({ sid: 'a', running: false })
    await settle()
    hook.unmount()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(roster()).toBe(1)
  })

  it('reads the roster every 15 s while a turn runs with no card yet', async () => {
    const hook = hookFor({ sid: 'a', running: true })
    await settle()
    expect(roster()).toBe(1)
    answer = () => ({ ok: true, result: { subagents: [{ subagent_id: 'sa1', goal: 'Find it', status: 'running' }] } })
    await vi.advanceTimersByTimeAsync(15_000)
    await settle()
    expect(roster()).toBe(2)
    expect(hook.result().agents.map(a => a.id)).toEqual(['sa1'])
    hook.unmount()
  })

  it('says a read failed when neither tail read got an answer, and null when Hermes had none', async () => {
    const hook = hookFor({ sid: 'a', running: false })
    await settle()
    answer = method =>
      method === 'subagent.tail' ? { ok: true, result: { available: false, text: '' } } : { ok: false, error: 'method not found', code: -32601 }
    await expect(hook.result().tail('sa1')).resolves.toBeNull()
    answer = method => (method === 'subagent.list' ? { ok: true, result: { subagents: [] } } : { ok: false, error: 'offline' })
    await expect(hook.result().tail('sa1')).rejects.toThrow('offline')
    hook.unmount()
  })

  it('reads what stored tool calls returned from the agent session, and keeps the rows when it cannot', async () => {
    const hook = renderHook(() => useAgents('a', true, false, 'coder'), undefined)
    await settle()
    const rows = [{ role: 'tool', name: 'terminal', tool_call_id: 'c1', context: 'pytest tests/unit' }]
    answer = method =>
      method === 'subagent.tail'
        ? { ok: true, result: { available: false, text: '' } }
        : { ok: true, result: { available: true, child_session_id: 'kid', next_cursor: null, rows } }
    const paths: string[] = []
    http = async path => {
      paths.push(path)
      return { messages: [{ role: 'tool', tool_call_id: 'c1', tool_name: 'terminal', content: '{"output":"1 failed","exit_code":1}' }] }
    }
    const tail = await hook.result().tail('sa1')
    expect(tail?.entries).toEqual([{ kind: 'tool', key: 'call-c1', name: 'terminal', preview: 'pytest tests/unit', result: 'exit_code: 1\n1 failed' }])
    expect(paths).toHaveLength(1)
    expect(paths[0]).toMatch(/^\/api\/sessions\/kid\/messages\?.*&profile=coder$/)

    http = async () => {
      throw new Error('404')
    }
    const without = await hook.result().tail('sa1')
    expect(without?.entries).toEqual([{ kind: 'tool', key: 'call-c1', name: 'terminal', preview: 'pytest tests/unit' }])
    // The live log still comes first, with nothing else read.
    answer = () => ({ ok: true, result: { available: true, text: '-> terminal(sleep 600)', truncated: false } })
    http = async () => {
      throw new Error('no http expected')
    }
    calls = []
    await expect(hook.result().tail('sa1')).resolves.toEqual({ text: '-> terminal(sleep 600)', truncated: false })
    expect(calls).toEqual(['subagent.tail'])
    hook.unmount()
  })
})
