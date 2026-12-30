import { describe, expect, it } from 'vitest'
import { mintedSocket } from '../src/shared/ipc'
import {
  KEEPALIVE_MS,
  QwenAdapter,
  QwenIdleClose,
  QwenLiveError,
  availability,
  callVoice,
  searchAnswer,
  sessionUpdate,
  tokenPlanSessionUpdate,
  validVoice
} from '../src/renderer/src/state/qwenLive'
import { isRefusalClose } from '../src/shared/liveReconnect'
import { decode, instructions, setupMessage, toolResponse } from '../src/renderer/src/state/geminiLive'

const QWEN_TOKEN = {
  ok: true,
  provider: 'qwen',
  token: 'st-abc',
  expires_at: '2026-11-18T22:00:00Z',
  model: 'qwen3.8-omni-flash-realtime',
  websocket_url: 'wss://ws1.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime',
  voice: 'Tina'
}

describe('Qwen Live on the host', () => {
  it('reads the status', () => {
    expect(availability({ ok: true, provider: 'qwen', available: true, model: 'qwen-audio-3.0-realtime-plus', token_plan: true })).toEqual({
      ok: true,
      model: 'qwen-audio-3.0-realtime-plus',
      tokenPlan: true
    })
    expect(availability({ ok: true, provider: 'qwen', available: true, model: 'qwen-x-realtime' })).toEqual({ ok: true, model: 'qwen-x-realtime', tokenPlan: false })
    expect(availability({ ok: true, available: false, reason: 'no_api_key' })).toEqual({ ok: false, reason: 'no_api_key' })
    expect(availability(null)).toEqual({ ok: false, reason: null })
  })

  it("sends the temporary key only to Alibaba Cloud's realtime path, in the Authorization header", () => {
    expect(mintedSocket(QWEN_TOKEN)).toEqual({
      ok: true,
      url: QWEN_TOKEN.websocket_url,
      headers: { Authorization: 'Bearer st-abc' },
      model: 'qwen3.8-omni-flash-realtime',
      voice: 'Tina',
      tokenPlan: false
    })
    const invalid = { ok: false, error: 'Invalid Qwen Live credential.' }
    expect(mintedSocket({ ...QWEN_TOKEN, websocket_url: 'wss://evil.example/api-ws/v1/realtime' })).toEqual(invalid)
    expect(mintedSocket({ ...QWEN_TOKEN, websocket_url: 'wss://x.cn-beijing.maas.aliyuncs.com/other' })).toEqual(invalid)
    expect(mintedSocket({ ...QWEN_TOKEN, token: 'sk-permanent' })).toEqual(invalid)
    expect(mintedSocket({ ...QWEN_TOKEN, websocket_url: 'ws://x.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime' })).toEqual({ ok: false, error: 'malformed' })
  })

  it('bounds the voice as the plugin does', () => {
    expect(validVoice('Serena')).toBe(true)
    expect(validVoice('my_voice-2')).toBe(true)
    expect(validVoice('2bad')).toBe(false)
    expect(validVoice('a b')).toBe(false)
  })

  it("reads the host's web search for the model", () => {
    expect(searchAnswer({ ok: true, results: [{ title: 'Weather', snippet: 'Sunny', url: 'https://w.example' }, { title: 'x' }] })).toEqual({
      results: '1. Weather: Sunny (https://w.example)'
    })
    expect(searchAnswer({ ok: true, results: [] })).toEqual({ results: 'No results.' })
  })
})

describe('Qwen Live session', () => {
  it("turns Gemini's setup into Qwen's session, with the function tools and no Google Search", () => {
    const setup = setupMessage('qwen-m', 'Be brief.', 'Tina', true, 'hermes') as { setup: Record<string, unknown> }
    expect((setup.setup.tools as unknown[]).length).toBe(1)
    const update = sessionUpdate(setup.setup, 'Serena') as { type: string; session: Record<string, any> }
    expect(update.type).toBe('session.update')
    expect(update.session.instructions).toBe('Be brief.')
    expect(update.session.audio.input.format).toEqual({ type: 'pcm', sample_rate: 16000 })
    expect(update.session.audio.output).toEqual({ format: { type: 'pcm', sample_rate: 24000 }, voice: 'Serena' })
    expect(update.session.turn_detection.type).toBe('server_vad')
    const names = update.session.tools.map((tool: any) => tool.function.name)
    expect(names).toEqual([
      'ask_thread',
      'read_last_reply',
      'end_conversation',
      'show_on_screen',
      'start_job',
      'list_jobs',
      'cancel_job',
      'interrupt_job',
      'call_me_when_done',
      'find_chat',
      'read_chat',
      'answer_approval',
      'answer_question',
      'send_request',
      'set_ask_first',
      'recall_memory',
      'web_search'
    ])
    expect(update.session.tools[0].function.parameters.type).toBe('object')
    expect(update.session.tools[0].function.parameters.properties.request.type).toBe('string')
  })

  it('looks things up where the call can', () => {
    expect(instructions({ search: 'hermes' })).toContain('call web_search')
    expect(instructions({ search: 'none' })).toContain('You have no web search')
    expect(instructions({})).toContain('use Google Search')
    expect((setupMessage('m', 'x', null, false, 'none') as any).setup.tools).toEqual([{ functionDeclarations: expect.any(Array) }])
  })

  it('maps audio, transcripts, interruptions and turns to Gemini frames', () => {
    const sent: Record<string, unknown>[] = []
    let n = 0
    const qwen = new QwenAdapter(
      'Tina',
      e => sent.push(e),
      () => `e${++n}`
    )
    const read = (event: object) => {
      const frame = qwen.receive(JSON.stringify(event))
      return frame ? decode(frame) : null
    }
    expect(read({ type: 'session.updated', session: {} })).toEqual([{ type: 'ready' }])
    expect(read({ type: 'response.audio.delta', delta: 'AAA=' })).toEqual([{ type: 'audio', pcm: 'AAA=' }])
    expect(read({ type: 'response.audio_transcript.delta', delta: 'Hi' })).toEqual([{ type: 'output', text: 'Hi' }])
    expect(read({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'hello' })).toEqual([{ type: 'input', text: 'hello' }])
    expect(read({ type: 'input_audio_buffer.speech_started' })).toEqual([{ type: 'interrupted' }])
    expect(read({ type: 'rate_limits.updated' })).toBeNull()
    expect(read({ type: 'response.done', response: { status: 'completed' } })).toEqual([{ type: 'turnComplete' }])
    expect(() => qwen.receive('{"type":"error","error":{"message":"quota"}}')).toThrow(QwenLiveError)
    expect(() => qwen.receive('{"type":"response.done","response":{"status":"failed"}}')).toThrow(QwenLiveError)
    expect(sent).toEqual([])
    qwen.send({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: 'BBB=' } } })
    expect(sent.pop()).toEqual({ type: 'input_audio_buffer.append', audio: 'BBB=', event_id: 'e1' })
    qwen.send({ realtimeInput: { audioStreamEnd: true } })
    expect(atob((sent.pop() as { audio: string }).audio).length).toBe(32000)
  })

  it('answers function calls and asks for a reply only once none is running and no call waits', () => {
    const sent: Record<string, any>[] = []
    const qwen = new QwenAdapter('Tina', e => sent.push(e))
    qwen.receive(JSON.stringify({ type: 'response.created' }))
    qwen.receive(JSON.stringify({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c1', name: 'ask_thread' } }))
    const frame = qwen.receive(JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"check mail"}' }))
    expect(decode(frame!)).toEqual([{ type: 'toolCall', id: 'c1', name: 'ask_thread', args: { request: 'check mail' } }])
    // A message for the model while the call waits: queued, not answered yet.
    qwen.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'update' }] }], turnComplete: true } })
    expect(sent.map(e => e.type)).toEqual(['conversation.item.create'])
    qwen.receive(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }))
    expect(sent.map(e => e.type)).toEqual(['conversation.item.create'])
    qwen.send(toolResponse('c1', 'ask_thread', { status: 'done', result: 'Two emails.' }, 'WHEN_IDLE'))
    expect(sent[1].item).toEqual({ type: 'function_call_output', call_id: 'c1', output: '{"status":"done","result":"Two emails."}' })
    expect(sent.map(e => e.type)).toEqual(['conversation.item.create', 'conversation.item.create', 'response.create'])
    // Arguments that aren't an object are marked, never run with none.
    const bad = qwen.receive(JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'c2', name: 'ask_thread', arguments: '[1' }))
    expect(decode(bad!)).toEqual([{ type: 'toolCall', id: 'c2', name: 'ask_thread', args: { invalid_arguments: 'true' } }])
  })

  it('lets go of a call a cancelled response never finished', () => {
    const sent: Record<string, any>[] = []
    const qwen = new QwenAdapter('Tina', e => sent.push(e))
    qwen.receive(JSON.stringify({ type: 'response.created' }))
    qwen.receive(JSON.stringify({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c9', name: 'ask_thread' } }))
    qwen.receive(JSON.stringify({ type: 'response.done', response: { status: 'cancelled' } }))
    qwen.send({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'hi' }] }], turnComplete: true } })
    expect(sent.map(e => e.type)).toEqual(['conversation.item.create', 'response.create'])
  })
})

describe('Qwen Live keepalive and idle close (issue 4307)', () => {
  const setup = { setup: { systemInstruction: { parts: [{ text: 'Be brief.' }] }, tools: [] } }

  it('sends its settings again after two quiet minutes, and takes the answer as no new setup', () => {
    let clock = 0
    const sent: Record<string, unknown>[] = []
    const qwen = new QwenAdapter('Tina', e => sent.push(e), () => 'id', () => clock)
    qwen.send(setup)
    expect(qwen.receive('{"type":"session.updated"}')).toBe(JSON.stringify({ setupComplete: {} }))
    clock = KEEPALIVE_MS - 1
    expect(qwen.keepAlive()).toBe(false)
    clock = KEEPALIVE_MS
    expect(qwen.keepAlive()).toBe(true)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect(sent[1].type).toBe('session.update')
    // Its answer isn't a new setup; a later one would be.
    expect(qwen.receive('{"type":"session.updated"}')).toBeNull()
    expect(qwen.keepAlive()).toBe(false)
  })

  it('waits while a reply runs or the user speaks, and counts a reply as activity', () => {
    let clock = 0
    const sent: Record<string, unknown>[] = []
    const qwen = new QwenAdapter('Tina', e => sent.push(e), () => 'id', () => clock)
    expect(qwen.keepAlive()).toBe(false)
    qwen.send(setup)
    qwen.receive('{"type":"session.updated"}')
    clock = 60_000
    qwen.receive('{"type":"response.created"}')
    clock = 60_000 + KEEPALIVE_MS
    expect(qwen.keepAlive()).toBe(false)
    qwen.receive('{"type":"response.done"}')
    clock += KEEPALIVE_MS
    qwen.receive('{"type":"input_audio_buffer.speech_started"}')
    expect(qwen.keepAlive()).toBe(false)
    qwen.receive('{"type":"input_audio_buffer.speech_stopped"}')
    expect(qwen.keepAlive()).toBe(true)
    expect(sent.filter(e => e.type === 'session.update')).toHaveLength(2)
  })

  it("reconnects on Qwen's idle close instead of blaming the model or quota", () => {
    const qwen = new QwenAdapter('Tina', () => {})
    const idle = {
      type: 'error',
      error: { type: 'invalid_request_error', code: 'response_idle_timeout', message: 'Your session was closed because no response was generated for 300 seconds.' }
    }
    expect(() => qwen.receive(JSON.stringify(idle))).toThrow(QwenIdleClose)
    expect(() => qwen.receive(JSON.stringify(idle))).not.toThrow(QwenLiveError)
    expect(isRefusalClose(1007, 'Your session was closed because no response was generated for 300 seconds.')).toBe(false)
    expect(isRefusalClose(1007, 'response_idle_timeout')).toBe(false)
    expect(isRefusalClose(1007, 'invalid frame')).toBe(true)
    // Only Qwen's 1007 is its idle close: another provider's refusal with those words still ends the call.
    expect(isRefusalClose(1008, 'no response was generated')).toBe(true)
  })
})

const PLAN_TOKEN = {
  ...QWEN_TOKEN,
  token: 'sk-sp-plan',
  model: 'qwen-audio-3.0-realtime-plus',
  websocket_url: 'wss://token-plan.cn-beijing.maas.aliyuncs.com/api-ws/v1/realtime?model=qwen-audio-3.0-realtime-plus',
  voice: 'longanqian',
  token_plan: true
}

describe('Qwen Live on a Bailian Token Plan', () => {
  it("sends the plan key only to the plan's own host, in the Authorization header", () => {
    expect(mintedSocket(PLAN_TOKEN)).toEqual({
      ok: true,
      url: PLAN_TOKEN.websocket_url,
      headers: { Authorization: 'Bearer sk-sp-plan' },
      model: 'qwen-audio-3.0-realtime-plus',
      voice: 'longanqian',
      tokenPlan: true
    })
    expect(mintedSocket({ ...PLAN_TOKEN, token: 'st-plan' })).toMatchObject({ ok: true, tokenPlan: true, headers: { Authorization: 'Bearer st-plan' } })
    expect(mintedSocket({ ...PLAN_TOKEN, token: 'sk-spd-team' })).toMatchObject({ ok: true, headers: { Authorization: 'Bearer sk-spd-team' } })
    const invalid = { ok: false, error: 'Invalid Qwen Live credential.' }
    expect(mintedSocket({ ...QWEN_TOKEN, token: 'sk-sp-plan' })).toEqual(invalid)
    expect(mintedSocket({ ...QWEN_TOKEN, token: 'sk-spd-team' })).toEqual(invalid)
    expect(mintedSocket({ ...PLAN_TOKEN, token: 'sk-other' })).toEqual(invalid)
  })

  it("speaks the plan's longan voices: an omni pick gives way to the host's", () => {
    expect(callVoice('', null, true)).toBe('longanqian')
    expect(callVoice('', 'longanlufeng', true)).toBe('longanlufeng')
    expect(callVoice('Cherry', 'longanlufeng', true)).toBe('longanlufeng')
    expect(callVoice('longanxiaoxin', 'longanlufeng', true)).toBe('longanxiaoxin')
    expect(callVoice('Longanqian', 'longanlufeng', true)).toBe('longanqian')
    expect(callVoice('Cherry', 'Tina', false)).toBe('Cherry')
    expect(callVoice('', null, false)).toBe('Tina')
    expect(validVoice('longanqian_v3.1')).toBe(true)
  })

  it("sets up with qwen-audio's flat settings and the same tools", () => {
    const setup = (setupMessage('qwen-audio-3.0-realtime-plus', 'Use Hermes.', 'longanqian', true) as { setup: Record<string, unknown> }).setup
    const update = tokenPlanSessionUpdate(setup, 'longanqian') as { type: string; session: Record<string, any> }
    expect(update.type).toBe('session.update')
    expect(update.session.voice).toBe('longanqian')
    expect(update.session.input_audio_format).toBe('pcm')
    expect(update.session.output_audio_format).toBe('pcm')
    expect(update.session.turn_detection.type).toBe('server_vad')
    expect(update.session.audio).toBeUndefined()
    expect(update.session.input_audio_transcription).toBeUndefined()
    expect(update.session.tools).toEqual((sessionUpdate(setup, 'longanqian').session as Record<string, unknown>).tools)
  })

  it('runs a call on a mock socket: a tool call, speech, no picture, and a keepalive without the voice', () => {
    const sent: Record<string, any>[] = []
    let clock = 0
    const adapter = new QwenAdapter('longanqian', event => sent.push(event), () => 'id', () => clock, true)
    adapter.send(setupMessage('qwen-audio-3.0-realtime-plus', 'Be brief.', 'longanqian', false) as Record<string, unknown>)
    expect(sent[0].session.voice).toBe('longanqian')
    expect(adapter.receive(JSON.stringify({ type: 'session.updated' }))).toBe(JSON.stringify({ setupComplete: {} }))
    adapter.receive(JSON.stringify({ type: 'response.created' }))
    adapter.receive(JSON.stringify({ type: 'response.output_item.added', item: { type: 'function_call', call_id: 'c1', name: 'start_job' } }))
    const call = adapter.receive(JSON.stringify({ type: 'response.function_call_arguments.done', call_id: 'c1', arguments: '{"request":"weather"}' }))
    expect(JSON.parse(call!).toolCall.functionCalls[0]).toEqual({ id: 'c1', name: 'start_job', args: { request: 'weather' } })
    adapter.receive(JSON.stringify({ type: 'response.done', response: { status: 'completed' } }))
    adapter.send(toolResponse('c1', 'start_job', { result: 'Sunny' }) as Record<string, unknown>)
    expect(sent.slice(-2).map(e => e.type)).toEqual(['conversation.item.create', 'response.create'])
    adapter.receive(JSON.stringify({ type: 'response.created' }))
    expect(adapter.receive(JSON.stringify({ type: 'response.audio_transcript.delta', delta: '晴' }))).toContain('晴')
    adapter.receive(JSON.stringify({ type: 'response.done' }))

    const before = sent.length
    adapter.send({ realtimeInput: { video: { mimeType: 'image/jpeg', data: 'AAAA' } } })
    expect(sent.length).toBe(before)

    clock = KEEPALIVE_MS
    expect(adapter.keepAlive()).toBe(true)
    const keepalive = sent[sent.length - 1]
    expect(keepalive.type).toBe('session.update')
    expect(keepalive.session.instructions).toBe(sent[0].session.instructions)
    expect(keepalive.session.voice).toBeUndefined()
    expect(keepalive.session.turn_detection).toBeUndefined()
  })
})
