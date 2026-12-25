import { beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/gateway', async original => {
  const real = await original<typeof import('../src/renderer/src/gateway')>()
  return { ...real, gateway: { ...real.gateway, http: (...args: unknown[]) => http(...args) } }
})

import { GatewayError } from '../src/renderer/src/gateway'
import { noteDashboardProfiles, setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import {
  ADOPT_CAPABILITY,
  ADOPT_PATH,
  CALL_ENDED_CAPABILITY,
  CALL_ENDED_PATH,
  adoptJob,
  callEndedJob
} from '../src/renderer/src/state/voiceJobs'

const status = (capabilities: string[]) => ({ version: '0.331.0', capabilities })
const postCalls = () => http.mock.calls.filter(call => call[0] === 'POST')

beforeEach(() => {
  http.mockReset()
})

describe('adopting a voice job with its chat and call', () => {
  it('sends chat and call in the body when present', async () => {
    http.mockImplementation(async (method: string) => (method === 'GET' ? status(['work-adopt']) : { ok: true }))
    expect(await adoptJob('work', 'stored1', 'Check the backups', 'check the backups', 'bot-chat', 'desktop-call')).toBe(true)
    expect(postCalls()).toEqual([
      [
        'POST',
        `${ADOPT_PATH}?profile=work`,
        {
          session_id: 'stored1',
          title: 'Check the backups',
          via: 'phone',
          goal: 'check the backups',
          chat: 'bot-chat',
          call: 'desktop-call'
        },
        15_000
      ]
    ])
  })

  it('leaves chat and call out when absent', async () => {
    http.mockImplementation(async (method: string) => (method === 'GET' ? status(['work-adopt']) : { ok: true }))
    expect(await adoptJob(undefined, 'stored1', 'Job', 'job')).toBe(true)
    expect(postCalls()[0]![2]).toEqual({ session_id: 'stored1', title: 'Job', via: 'phone', goal: 'job' })
    expect(postCalls()[0]![2]).not.toHaveProperty('chat')
    expect(postCalls()[0]![2]).not.toHaveProperty('call')
  })

  it('does nothing for a plugin without work-adopt', async () => {
    http.mockImplementation(async () => status(['work-call-ended']))
    expect(await adoptJob(undefined, 'stored1', 'Job', 'job', 'chat', 'call')).toBe(false)
    expect(postCalls()).toEqual([])
  })

  it('retries the capability read after about 3 s when it fails', async () => {
    vi.useFakeTimers()
    let reads = 0
    http.mockImplementation(async (method: string) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) throw new Error('temporarily offline')
        return status([ADOPT_CAPABILITY])
      }
      return { ok: true }
    })
    const done = adoptJob(undefined, 'stored1', 'Job', 'job')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(reads).toBe(1)
    expect(postCalls()).toEqual([])
    await vi.advanceTimersByTimeAsync(3_000)
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(await done).toBe(true)
    expect(reads).toBe(2)
    expect(postCalls()).toHaveLength(1)
    vi.useRealTimers()
  })

  it('names a secondary bot with conduit_profile when the plugin reads dashboard profiles', async () => {
    setDashboardProfilesHost('test-host')
    noteDashboardProfiles('test-host', ['dashboard-profiles', 'work-adopt', 'work-call-ended'])
    try {
      http.mockImplementation(async (method: string) => (method === 'GET' ? status(['work-adopt']) : { ok: true }))
      expect(await adoptJob('work', 'stored1', 'Job', 'job', 'bot-chat', 'desktop-call')).toBe(true)
      expect(postCalls()).toEqual([
        [
          'POST',
          `${ADOPT_PATH}?conduit_profile=work`,
          { session_id: 'stored1', title: 'Job', via: 'phone', goal: 'job', chat: 'bot-chat', call: 'desktop-call' },
          15_000
        ]
      ])
      expect(http.mock.calls[0]![1]).toBe(`${'/api/plugins/conduit_push/capabilities'}?conduit_profile=work`)
    } finally {
      setDashboardProfilesHost('')
    }
  })
})

describe('telling the bot its call ended', () => {
  it('posts the chat and call only when the plugin lists work-call-ended', async () => {
    http.mockImplementation(async () => status([CALL_ENDED_CAPABILITY]))
    expect(await callEndedJob(undefined, 'bot-chat', 'desktop-call')).toBe(true)
    expect(postCalls()).toEqual([['POST', CALL_ENDED_PATH, { chat: 'bot-chat', call: 'desktop-call' }, 15_000]])
    expect(await callEndedJob(undefined, '')).toBe(false)
    expect(await callEndedJob(undefined, '   ')).toBe(false)
  })

  it('never posts to a plugin without the capability', async () => {
    http.mockImplementation(async () => status(['work-adopt']))
    expect(await callEndedJob(undefined, 'bot-chat', 'desktop-call')).toBe(false)
    expect(postCalls()).toEqual([])
  })

  it('retries once after about 3 s when the post fails', async () => {
    vi.useFakeTimers()
    let attempts = 0
    http.mockImplementation(async (method: string) => {
      if (method === 'GET') return status([CALL_ENDED_CAPABILITY])
      attempts += 1
      if (attempts === 1) throw new Error('temporary failure')
      return { ok: true }
    })
    const done = callEndedJob('work', 'bot-chat', 'desktop-call')
    for (let i = 0; i < 5; i++) await Promise.resolve()
    expect(attempts).toBe(1)
    await vi.advanceTimersByTimeAsync(2_999)
    expect(attempts).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await done).toBe(true)
    expect(attempts).toBe(2)
    expect(postCalls()).toHaveLength(2)
    vi.useRealTimers()
  })

  it('gives up after the retry fails', async () => {
    vi.useFakeTimers()
    http.mockImplementation(async (method: string) => {
      if (method === 'GET') return status([CALL_ENDED_CAPABILITY])
      throw new Error('down')
    })
    const done = callEndedJob(undefined, 'bot-chat')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await done).toBe(false)
    expect(postCalls()).toHaveLength(2)
    expect(postCalls()[0]![2]).toEqual({ chat: 'bot-chat' })
    vi.useRealTimers()
  })

  it('retries the capability read after about 3 s when it fails', async () => {
    vi.useFakeTimers()
    let reads = 0
    http.mockImplementation(async (method: string) => {
      if (method === 'GET') {
        reads += 1
        if (reads === 1) throw new Error('temporarily offline')
        return status([CALL_ENDED_CAPABILITY])
      }
      return { ok: true }
    })
    const done = callEndedJob(undefined, 'bot-chat', 'desktop-call')
    for (let i = 0; i < 8; i++) await Promise.resolve()
    expect(reads).toBe(1)
    expect(postCalls()).toEqual([])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await done).toBe(true)
    expect(reads).toBe(2)
    expect(postCalls()).toEqual([['POST', CALL_ENDED_PATH, { chat: 'bot-chat', call: 'desktop-call' }, 15_000]])
    vi.useRealTimers()
  })
})

describe('workstream send failures that may have landed', () => {
  it('treats a dropped send as passed on and a refusal as not sent', async () => {
    const { workstreamSendMayHaveLanded } = await import('../src/renderer/src/state/workstreamCall')
    expect(workstreamSendMayHaveLanded(new GatewayError('Request timed out'))).toBe(true)
    expect(workstreamSendMayHaveLanded(new GatewayError('socket closed', undefined, 'not_connected'))).toBe(false)
    expect(workstreamSendMayHaveLanded(new Error('Not connected to Hermes.'))).toBe(false)
    expect(workstreamSendMayHaveLanded(new GatewayError('busy', 409))).toBe(false)
    expect(workstreamSendMayHaveLanded(new GatewayError("Hermes couldn't confirm W3 took it: it may already be queued there", 409))).toBe(true)
    expect(workstreamSendMayHaveLanded(new GatewayError('bad request', 400))).toBe(false)
  })
})
