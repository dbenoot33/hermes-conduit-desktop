import { describe, expect, it } from 'vitest'
import { mcpReloadFailure, refusesAlways, reloadAsked, reloadMcp, reloadSkills } from '../src/renderer/src/state/reload'
import { GatewayError } from '../src/renderer/src/gateway'

const recorder = (answer: unknown) => {
  const calls: [string, Record<string, unknown> | undefined][] = []
  const rpc = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
    calls.push([method, params])
    return answer as T
  }
  return { calls, rpc }
}

describe('/reload-mcp (issue 987)', () => {
  it('asks first when bare, and says how to go ahead', async () => {
    const { calls, rpc } = recorder({ status: 'confirm_required', message: 'Reloading MCP refreshes every chat of this profile.' })
    const note = await reloadMcp(rpc, 's1', '')
    expect(calls).toEqual([['reload.mcp', { session_id: 's1' }]])
    expect(note).toBe('Reloading MCP refreshes every chat of this profile.\nSend /reload-mcp now to reload.')
  })

  it("keeps the dashboard's own words when they already say what to send", async () => {
    const message = '⚠️  /reload-mcp invalidates the prompt cache. Reply `/reload-mcp now` to proceed.'
    const { rpc } = recorder({ status: 'confirm_required', message })
    expect(await reloadMcp(rpc, 's1', '')).toBe(message)
  })

  it("keeps Hermes 0.23.6's words, which name /reload mcp now", async () => {
    const message = '⚠️  /reload mcp invalidates the prompt cache. Reply `/reload mcp now` to proceed.'
    const { rpc } = recorder({ status: 'confirm_required', message })
    expect(await reloadMcp(rpc, 's1', '')).toBe(message)
  })

  it('names no profile, which both contracts refuse, and sends always (hermes-conduit issue 4894)', async () => {
    const { calls, rpc } = recorder({ status: 'reloaded' })
    const note = await reloadMcp(rpc, 's1', ' Always ')
    expect(calls).toEqual([['reload.mcp', { session_id: 's1', confirm: true, always: true }]])
    expect(note).toBe('MCP servers reloaded.')
  })

  it("goes again without always where the listener refuses the key as invalid_params (v1.0.4 and earlier)", async () => {
    const calls: [string, Record<string, unknown> | undefined][] = []
    const rpc = async <T,>(method: string, params?: Record<string, unknown>): Promise<T> => {
      calls.push([method, params])
      if (params?.always) throw new GatewayError('invalid_params', 4001, 'invalid_params')
      return { status: 'reloaded', message: 'Reloaded 2 servers.' } as T
    }
    expect(await reloadMcp(rpc, 's1', 'always')).toBe('Reloaded 2 servers.')
    expect(calls).toEqual([
      ['reload.mcp', { session_id: 's1', confirm: true, always: true }],
      ['reload.mcp', { session_id: 's1', confirm: true }]
    ])
  })

  it('does not retry a call that sent no always, nor another refusal', async () => {
    const tried: (Record<string, unknown> | undefined)[] = []
    const refusing = (error: GatewayError) => async <T,>(_method: string, params?: Record<string, unknown>): Promise<T> => {
      tried.push(params)
      throw error
    }
    await expect(reloadMcp(refusing(new GatewayError('invalid_params', 4001, 'invalid_params')), 's1', 'now')).rejects.toThrow('invalid_params')
    expect(tried).toEqual([{ session_id: 's1', confirm: true }])
    tried.length = 0
    await expect(reloadMcp(refusing(new GatewayError('session_busy', 4001, 'session_busy')), 's1', 'always')).rejects.toThrow('session_busy')
    expect(tried).toEqual([{ session_id: 's1', confirm: true, always: true }])
  })

  it("reads the authority's invalid_params, which names no field on the wire", () => {
    expect(refusesAlways(new GatewayError('invalid_params', 4001, 'invalid_params'))).toBe(true)
    expect(refusesAlways(new Error('invalid params: unknown field always'))).toBe(true)
    expect(refusesAlways(new GatewayError('session_busy', 4001, 'session_busy'))).toBe(false)
    expect(refusesAlways(new Error('boom'))).toBe(false)
  })

  it('says when the chat takes the change only after its reply, as the listener defers it', async () => {
    const { rpc } = recorder({ status: 'reloaded', session: 'busy', message: null })
    expect(await reloadMcp(rpc, 's1', 'now')).toBe('MCP servers reloaded. This chat takes the change once its reply finishes.')
  })

  it("names the servers that didn't connect under a reload that applied (hermes-conduit issue 3695)", async () => {
    const { rpc } = recorder({ status: 'reloaded', unavailable: ['github', ' ', 'linear '] })
    expect(await reloadMcp(rpc, 's1', 'now')).toBe("MCP servers reloaded.\nThese MCP servers didn't connect: github, linear")
    const said = recorder({ status: 'reloaded', message: 'Reloaded 2 servers.', unavailable: ['jira'] })
    expect(await reloadMcp(said.rpc, 's1', 'now')).toBe("Reloaded 2 servers.\nThese MCP servers didn't connect: jira")
    const none = recorder({ status: 'reloaded', unavailable: [] })
    expect(await reloadMcp(none.rpc, 's1', 'now')).toBe('MCP servers reloaded.')
  })

  it("names the servers that didn't connect when nothing reloaded", () => {
    const refusal = new GatewayError('mcp_servers_unavailable', 4001, 'mcp_servers_unavailable', 'did not connect: github, linear')
    expect(mcpReloadFailure(refusal)).toBe("Nothing reloaded: these MCP servers didn't connect: github, linear")
    expect(mcpReloadFailure(new GatewayError('boom', 5000))).toBeNull()
  })
})

describe('/reload-skills', () => {
  it("is skills.reload for the chat, with Hermes' words", async () => {
    const { calls, rpc } = recorder({ output: 'Added: deploy-notes' })
    expect(await reloadSkills(rpc, 's1', 'furina')).toBe('Added: deploy-notes')
    expect(calls).toEqual([['skills.reload', { session_id: 's1', profile: 'furina' }]])
  })

  it('says so when Hermes printed nothing', async () => {
    const { rpc } = recorder({})
    expect(await reloadSkills(rpc, 's1', undefined)).toBe('Skills reloaded.')
  })
})

describe("Hermes 0.23.6's /reload mcp and /reload skills", () => {
  it('runs both spellings through the reload calls', () => {
    expect(reloadAsked('reload-mcp', 'now')).toEqual({ verb: 'mcp', arg: 'now' })
    expect(reloadAsked('reload_skills', '')).toEqual({ verb: 'skills', arg: '' })
    expect(reloadAsked('reload', 'mcp')).toEqual({ verb: 'mcp', arg: '' })
    expect(reloadAsked('reload', ' MCP  now ')).toEqual({ verb: 'mcp', arg: 'now' })
    expect(reloadAsked('reload', 'skills')).toEqual({ verb: 'skills', arg: '' })
  })

  it("leaves bare /reload and anything else to Hermes", () => {
    expect(reloadAsked('reload', '')).toBeNull()
    expect(reloadAsked('reload', 'env')).toBeNull()
    expect(reloadAsked('model', 'mcp')).toBeNull()
  })
})
