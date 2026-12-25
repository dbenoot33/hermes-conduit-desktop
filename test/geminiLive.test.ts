import { describe, expect, it } from 'vitest'
import { mintedSocket } from '../src/shared/ipc'
import {
  quotaExhausted,
  resolvedSearch,
  availability,
  audioMessage,
  decode,
  functionDeclarations,
  instructions,
  qualifiedModel,
  modelThinks,
  setupMessage,
  textTurn,
  toolResponse,
  withoutScheduling,
  ThinkingStall
} from '../src/renderer/src/state/geminiLive'
import { MAX_SCREEN_CARD_CHARACTERS, QUEUED, SENT, joinSpoken, recallAnswer, screenCard, withCard, type ScreenCard } from '../src/renderer/src/state/liveCall'
import { JOB_STARTED, STARTED_SAY } from '../src/renderer/src/state/voiceJobs'
import { ACKNOWLEDGEMENT, FIRST_PERSON, SENT_TO_CHAT, TOOL_RUN, briefing as gptBriefing } from '../src/renderer/src/state/gptLive'
import { DELEGATED_ASK_FIRST_RULE } from '../src/renderer/src/state/askFirst'
import { instructions as grokInstructions } from '../src/renderer/src/state/grokLive'
import { callBrowserBlock } from '../src/renderer/src/state/callBrowser'

describe('Gemini Live on the host', () => {
  it('reads the status and the minted socket', () => {
    expect(availability({ ok: true, available: true, model: 'gemini-3.8-live' })).toEqual({ ok: true, model: 'gemini-3.8-live' })
    expect(availability({ ok: true, available: false, reason: 'no_api_key' })).toEqual({ ok: false, reason: 'no_api_key' })
    expect(availability({ ok: true, available: true })).toEqual({ ok: true, model: 'models/gemini-4-live' })
    expect(mintedSocket({ ok: true, token: 'auth_tokens/abc', websocket_url: 'wss://g.example/ws/x', model: 'm', voice: 'Puck' })).toEqual({
      ok: true,
      url: 'wss://g.example/ws/x?access_token=auth_tokens%2Fabc',
      model: 'm',
      voice: 'Puck'
    })
    expect(mintedSocket({ ok: true, token: 't', websocket_url: 'https://g.example/ws' })).toEqual({ ok: false, error: 'malformed' })
    expect(mintedSocket({ ok: false, reason: 'no key' })).toEqual({ ok: false, error: 'no key' })
  })
})

describe('Gemini Live session', () => {
  it('sets up audio replies, the tools with Google Search, transcriptions and the voice', () => {
    const setup = (setupMessage('gemini-3.8-live', 'Be brief.', 'Kore', true) as { setup: Record<string, any> }).setup
    expect(setup.model).toBe('models/gemini-3.8-live')
    expect(setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe('Kore')
    expect(setup.systemInstruction.parts[0].text).toBe('Be brief.')
    expect(setup.tools[1]).toEqual({ googleSearch: {} })
    expect(setup.tools[0].functionDeclarations.map((d: Record<string, string>) => `${d.name}:${d.behavior}`)).toEqual([
      'ask_thread:NON_BLOCKING',
      'read_last_reply:NON_BLOCKING',
      'end_conversation:BLOCKING',
      'show_on_screen:BLOCKING',
      'start_job:NON_BLOCKING',
      'list_jobs:BLOCKING',
      'cancel_job:BLOCKING',
      'interrupt_job:NON_BLOCKING',
      'call_me_when_done:BLOCKING',
      'find_chat:NON_BLOCKING',
      'read_chat:NON_BLOCKING',
      'answer_approval:NON_BLOCKING',
      'answer_question:NON_BLOCKING',
      'send_request:NON_BLOCKING',
      'set_ask_first:BLOCKING',
      'recall_memory:NON_BLOCKING'
    ])
    expect(setup.realtimeInputConfig.activityHandling).toBe('START_OF_ACTIVITY_INTERRUPTS')
    expect(setupMessage('m', 'x').setup).not.toHaveProperty('generationConfig.speechConfig')
    expect((functionDeclarations()[0]!.parameters as Record<string, any>).properties.request.type).toBe('STRING')
    expect(qualifiedModel('models/x')).toBe('models/x')
  })

  it('announces requests, uses Google Search, and offers recall only when the host can search memory', () => {
    const text = instructions({ language: 'fr', memory: 'Likes tea.', recall: true })
    expect(text).toContain('Every time you call ask_thread, first acknowledge it out loud.')
    expect(text).toContain('use Google Search')
    expect(text).toContain('call recall_memory first')
    expect(text).toContain('Likes tea.')
    expect(text).toMatch(/Language: speak French/)
    expect(instructions({})).not.toContain('recall_memory')
  })

  it('encodes audio, text and tool answers', () => {
    const audio = audioMessage(new Float32Array([0, 0.5])) as { realtimeInput: { audio: { mimeType: string; data: string } } }
    expect(audio.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000')
    expect(textTurn('hi')).toEqual({ clientContent: { turns: [{ role: 'user', parts: [{ text: 'hi' }] }], turnComplete: true } })
    expect(toolResponse('c1', 'ask_thread', { result: 'done' }, 'WHEN_IDLE')).toEqual({
      toolResponse: { functionResponses: [{ id: 'c1', name: 'ask_thread', scheduling: 'WHEN_IDLE', response: { result: 'done', scheduling: 'WHEN_IDLE' } }] }
    })
    expect(recallAnswer({ ok: true, results: ' tea ' })).toEqual({ status: 'ok', results: 'tea' })
    expect(recallAnswer({ ok: false, detail: 'off' })).toEqual({ status: 'error', error: 'off' })
  })
})

describe('Gemini Live events', () => {
  it('decodes several events from one frame', () => {
    const frame = JSON.stringify({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAA=' } }] },
        outputTranscription: { text: 'Hi' },
        turnComplete: true
      }
    })
    expect(decode(frame)).toEqual([{ type: 'audio', pcm: 'AAA=' }, { type: 'output', text: 'Hi' }, { type: 'turnComplete' }])
    expect(decode('{"setupComplete":{}}')).toEqual([{ type: 'ready' }])
    expect(decode('{"serverContent":{"interrupted":true,"inputTranscription":{"text":"wait"}}}')).toEqual([
      { type: 'input', text: 'wait' },
      { type: 'interrupted' }
    ])
    expect(decode('{"toolCall":{"functionCalls":[{"id":"c1","name":"ask_thread","args":{"request":"check","n":2}}]}}')).toEqual([
      { type: 'toolCall', id: 'c1', name: 'ask_thread', args: { request: 'check', n: '2' } }
    ])
    expect(decode('{"toolCallCancellation":{"ids":["c1"]}}')).toEqual([{ type: 'toolCancel', ids: ['c1'] }])
    expect(decode('nope')).toEqual([])
  })
})

describe('quotaExhausted', () => {
  it("reads Google's spent-quota wordings, not any mention of a quota", () => {
    expect(quotaExhausted('You exceeded your current quota, please check your plan and billing details.')).toBe(true)
    expect(quotaExhausted('RESOURCE_EXHAUSTED')).toBe(true)
    expect(quotaExhausted('Resource has been exhausted (e.g. check quota).')).toBe(true)
    expect(quotaExhausted('Check the model, workspace and quota.')).toBe(false)
    expect(quotaExhausted('')).toBe(false)
  })
})

describe('resolvedSearch', () => {
  it("follows the phone's search modes", () => {
    expect(resolvedSearch('automatic', true, 'gemini')).toBe('hermes')
    expect(resolvedSearch('automatic', false, 'gemini')).toBe('google')
    expect(resolvedSearch('automatic', false, 'qwen')).toBe('none')
    expect(resolvedSearch('google', true, 'gemini')).toBe('google')
    expect(resolvedSearch('google', true, 'qwen')).toBe('hermes')
    expect(resolvedSearch('hermes', false, 'gemini')).toBe('hermes')
    expect(resolvedSearch('off', true, 'gemini')).toBe('none')
  })
})

describe('show_on_screen', () => {
  it('shows Markdown, cuts a long card and refuses an empty one', () => {
    const shown = screenCard({ title: ' Forecast ', markdown: '| a |\n|---|\n| 1 |' }, 1)
    expect(shown.card).toEqual({ id: 1, title: 'Forecast', markdown: '| a |\n|---|\n| 1 |' })
    expect(shown.result.status).toBe('shown')
    const long = screenCard({ title: 'x', markdown: 'y'.repeat(MAX_SCREEN_CARD_CHARACTERS + 5) }, 2)
    expect(long.card?.markdown.length).toBe(MAX_SCREEN_CARD_CHARACTERS - 4)
    expect(long.result.message).toMatch(/Only the start/)
    expect(screenCard({ title: 'x', markdown: '  ' }, 3)).toEqual({ card: null, result: { status: 'error', error: 'markdown is required' } })
  })

  it('keeps the last 20 cards and offers the tool blocking on Gemini', () => {
    let cards: ScreenCard[] = []
    for (let i = 1; i <= 25; i++) cards = withCard(cards, { id: i, title: '', markdown: 'm' })
    expect(cards.map(c => c.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 6))
    expect(functionDeclarations().find(d => d.name === 'show_on_screen')?.behavior).toBe('BLOCKING')
  })
})

describe('Gemini Live session resumption', () => {
  it('asks for handles, then continues a session with one', () => {
    expect((setupMessage('m', 'x', null, false, 'none', {}).setup as Record<string, unknown>).sessionResumption).toEqual({})
    expect((setupMessage('m', 'x', null, false, 'none', { handle: 'h1' }).setup as Record<string, unknown>).sessionResumption).toEqual({ handle: 'h1' })
    // Qwen's setup asks for none.
    expect('sessionResumption' in (setupMessage('m', 'x').setup as Record<string, unknown>)).toBe(false)
  })

  it('reads the newest handle', () => {
    expect(decode(JSON.stringify({ sessionResumptionUpdate: { newHandle: 'h2', resumable: true } }))).toEqual([{ type: 'resumption', handle: 'h2', resumable: true }])
    expect(decode(JSON.stringify({ sessionResumptionUpdate: { resumable: false } }))).toEqual([{ type: 'resumption', handle: null, resumable: false }])
  })
})

describe('Gemini Live thinking model check', () => {
  it('sends thinking only to models that take it', () => {
    expect(modelThinks('models/gemini-4-live')).toBe(true)
    expect(modelThinks('gemini-5-live')).toBe(true)
    expect(modelThinks('models/gemini-3.8-live')).toBe(false)
    expect(modelThinks('gemini-2.5-flash-native-audio')).toBe(false)
  })
})

describe('Gemini Live thinking', () => {
  it('asks for the level and makes every call non-blocking', () => {
    const setup = setupMessage('gemini-4-live', 'x', null, true, 'google', {}, [], 'HIGH').setup as Record<string, any>
    expect(setup.generationConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' })
    const behaviors = new Set(setup.tools[0].functionDeclarations.map((f: Record<string, unknown>) => f.behavior))
    expect([...behaviors]).toEqual(['NON_BLOCKING'])
    const fast = setupMessage('gemini-4-live', 'x').setup as Record<string, any>
    expect(fast.generationConfig.thinkingConfig).toBeUndefined()
    expect(fast.tools[0].functionDeclarations.some((f: Record<string, unknown>) => f.behavior === 'BLOCKING')).toBe(true)
  })

  it('reads interactionStatus before turnComplete', () => {
    expect(decode(JSON.stringify({ serverContent: { turnComplete: true, interactionStatus: 'IN_PROGRESS' } }))).toEqual([
      { type: 'working', idle: false },
      { type: 'turnComplete' }
    ])
    expect(decode(JSON.stringify({ serverContent: { interactionStatus: 'IDLE' } }))).toEqual([{ type: 'working', idle: true }])
  })

  it('drops scheduling from tool answers and leaves other frames alone', () => {
    const answer = withoutScheduling(toolResponse('c1', 'recall_memory', { result: 'x' }, 'WHEN_IDLE')) as Record<string, any>
    const response = answer.toolResponse.functionResponses[0]
    expect(response).toEqual({ id: 'c1', name: 'recall_memory', response: { result: 'x' } })
    const turn = textTurn('hi')
    expect(withoutScheduling(turn)).toBe(turn)
  })
})

describe('one assistant', () => {
  // hermes-conduit issue 4198: the voice says "I", and names Hermes only when asked, in every live mode.
  it('speaks of the work in the first person in every live mode', () => {
    expect(ACKNOWLEDGEMENT).toContain(FIRST_PERSON)
    expect(FIRST_PERSON).toContain('you and Hermes are one assistant')
    const modes = [
      ...(['google', 'hermes', 'none'] as const).map(search => instructions({ search })),
      grokInstructions({}),
      gptBriefing()
    ]
    for (const text of modes) {
      expect(text.split(FIRST_PERSON)).toHaveLength(2)
      expect(text.toLowerCase()).not.toContain('say hermes is on it')
      expect(text.toLowerCase()).not.toContain('what hermes found or did')
      expect(text.toLowerCase()).not.toContain("what you'll send")
    }
    expect(DELEGATED_ASK_FIRST_RULE).toContain("what you'll do and ask whether to go ahead")
  })

  // Desktop issue 2041: "it's on its way" after a request started sounded like a messenger, and followed the
  // voice's own acknowledgement. What the voice may say then is nothing, or a few words in the first person.
  it('tells the voice what it may say once work starts, never that something is on its way', () => {
    expect(STARTED_SAY).toContain('If you already acknowledged it, say nothing more now.')
    expect(STARTED_SAY).toContain('in the first person')
    for (const note of [SENT_TO_CHAT, JOB_STARTED]) {
      expect(note).toContain(STARTED_SAY)
      expect(note.split(STARTED_SAY).join('')).not.toMatch(/on its way|it's running|tell the user in a few words/i)
    }
    // The answers the other modes may repeat name no worker and claim nothing went anywhere.
    for (const answer of [SENT.message, QUEUED.message]) {
      expect(answer).not.toContain('Hermes')
      expect(answer).not.toMatch(/^Sent/)
    }
  })
})

describe('a run of tool calls', () => {
  // Gemini 4 Live thinking: its own filler plus "acknowledge it first" made two heads-ups in a row, and every
  // browser step was narrated (Eric 2026-12-05).
  it('gets one heads-up, not a line per step, in every search mode', () => {
    expect(TOOL_RUN).toContain('a run of tool calls gets at most one short line')
    // Grok acknowledges once ask_thread returns: the one line keeps that timing.
    expect(TOOL_RUN).toContain('or once it returns')
    for (const search of ['google', 'hermes', 'none'] as const) expect(instructions({ search }).split(TOOL_RUN)).toHaveLength(2)
  })

  it('keeps Grok acknowledging once ask_thread returns', () => {
    const grok = grokInstructions({})
    expect(grok.split(TOOL_RUN)).toHaveLength(2)
    expect(grok).toContain('only once it returns, acknowledge it out loud')
  })

  it('reports the browser once it is done, not each step', () => {
    const block = callBrowserBlock({ has: true, page: null, reads: true })
    expect(block).toContain('not each step on the way')
  })
})

describe('joinSpoken', () => {
  it('puts back a space Gemini dropped at a seam', () => {
    expect(joinSpoken('for you.', 'Let me check')).toBe('for you. Let me check')
    expect(joinSpoken('thank', 'you')).toBe('thank you')
  })

  it('keeps chunks that carry their own space, and unspaced scripts', () => {
    expect(joinSpoken('Let me', ' check')).toBe('Let me check')
    expect(joinSpoken('今日は', 'いい天気')).toBe('今日はいい天気')
    expect(joinSpoken('', 'Hi')).toBe('Hi')
  })
})

describe('ThinkingStall', () => {
  it('calls the second filler of a stretch with no function call a stall', () => {
    const stall = new ThinkingStall()
    stall.status(false)
    expect(stall.turnComplete()).toBe(false)
    expect(stall.turnComplete()).toBe(true)
  })

  it('starts each stretch over: fillers and calls do not carry across', () => {
    const stall = new ThinkingStall()
    stall.status(false)
    stall.toolCalled()
    expect(stall.turnComplete()).toBe(false)
    expect(stall.turnComplete()).toBe(false)
    stall.status(true)
    stall.status(false)
    expect(stall.turnComplete()).toBe(false)
    expect(stall.turnComplete()).toBe(true)
  })

  it('counts nothing while idle, and reset() starts a new connection idle', () => {
    const stall = new ThinkingStall()
    expect(stall.turnComplete()).toBe(false)
    expect(stall.turnComplete()).toBe(false)
    stall.status(false)
    expect(stall.turnComplete()).toBe(false)
    stall.reset()
    expect(stall.turnComplete()).toBe(false)
    stall.status(false)
    expect(stall.turnComplete()).toBe(false)
    expect(stall.turnComplete()).toBe(true)
  })
})
