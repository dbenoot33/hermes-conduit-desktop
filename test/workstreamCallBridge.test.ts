// @vitest-environment happy-dom
import { CALL_CONTEXT_MARKER } from '../src/renderer/src/state/requestWords'
import { act, createElement, useState, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/gateway', async original => {
  const real = await original<typeof import('../src/renderer/src/gateway')>()
  return { ...real, gateway: { ...real.gateway, http: (...args: unknown[]) => http(...args) } }
})
vi.mock('../src/renderer/src/state/rings', () => ({ useCallPresence: () => undefined }))
vi.mock('../src/renderer/src/state/voiceList', () => ({
  archiveClassicChat: async () => undefined,
  tagVoiceSession: async () => undefined
}))
vi.mock('../src/renderer/src/state/picture', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/picture')>()),
  stageFile: async (file: File, id: string) => ({ kind: 'image', id, name: file.name }),
  modelFrame: async () => 'frame'
}))
vi.mock('../src/renderer/src/state/callSideChat', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/callSideChat')>()),
  callWantsSideChat: async () => false,
  continuingSideChat: async () => null
}))

type ClassicProps = {
  onSay: (words: string) => string | null | Promise<string | null | void>
  pictureControls: ReactElement<{ onPick: (file: File) => void; waiting: unknown }>
}
type LiveProps = {
  onSay: (words: string, contextLeft?: () => void) => unknown
  sendToCallWorkstream?: (request: string) => Promise<{ message: string; passedOn: boolean; leftPicture?: boolean } | null>
  callId?: string
  keepChatId?: string | null
  pictureControls?: ReactElement<{ onPick: (file: File) => void; waiting: unknown }>
}
let classicDrawn: ClassicProps | null = null
let pickPicture: ((file: File) => void) | null = null
let waitingPicture: unknown = null
let gptDrawn: LiveProps | null = null
let gptPick: ((file: File) => void) | null = null
let gptWaiting: unknown = null
vi.mock('../src/renderer/src/components/VoiceCall', () => ({
  VoiceCall: (props: ClassicProps) => {
    classicDrawn = props
    pickPicture = props.pictureControls.props.onPick
    waitingPicture = props.pictureControls.props.waiting
    return null
  }
}))
vi.mock('../src/renderer/src/components/GptLiveCall', () => ({
  GptLiveCall: (props: LiveProps) => {
    gptDrawn = props
    gptPick = props.pictureControls?.props.onPick ?? null
    gptWaiting = props.pictureControls?.props.waiting
    return null
  }
}))

import { GatewayError } from '../src/renderer/src/gateway'
import { consentKey } from '../src/renderer/src/state/consent'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import { emptyTranscript } from '../src/renderer/src/state/transcript'
import { parseWork } from '../src/renderer/src/state/work'
import { CALL_ENDED_PATH } from '../src/renderer/src/state/voiceJobs'
import {
  WORKSTREAM_CALL_LEFT_PICTURE,
  WORKSTREAM_CALL_REFUSED,
  WORKSTREAM_CALL_SENT,
  WORKSTREAM_CALL_UNKNOWN
} from '../src/renderer/src/state/workstreamCall'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface ChatCallState {
  calling: boolean
  start: (ringId?: string, scheduled?: boolean) => void
  end: () => void
  view: (late: { requests: unknown[]; onSend: (text: string) => Promise<boolean | string> }) => unknown
}
let useChatCall: (options: Record<string, unknown>) => ChatCallState
const homeSends: string[] = []
const notices: string[] = []

const work = parseWork({
  policy: 'on',
  counts: { working: 1 },
  workstream_sessions: ['chat-1'],
  work: [{ ref: 'W3', kind: 'workstream', status: 'running', title: 'Deploy', session_id: 'chat-1', actions: ['send', 'stop'] }]
})

let postError: Error | null = null
const posts = () => http.mock.calls.filter(call => call[0] === 'POST')

function mount(options: Record<string, unknown> = {}) {
  const store = new TranscriptStore(emptyTranscript)
  let call: ChatCallState
  const root = createRoot(document.createElement('div'))
  const Probe = () => {
    const [chatId] = useState('chat-1')
    call = useChatCall({
      profile: 'default',
      chatId,
      liveId: chatId,
      connected: true,
      store,
      running: false,
      turnsDone: 0,
      onStop: () => undefined,
      onCorrected: () => undefined,
      tell: (message: string) => notices.push(message),
      host: '',
      sessionAuthority: false,
      workSnapshot: work,
      ...options
    })
    return call.view({
      requests: [],
      onSend: async (text: string) => {
        homeSends.push(text)
        return true
      }
    }) as null
  }
  act(() => root.render(createElement(Probe)))
  return { call: () => call, store, unmount: () => act(() => root.unmount()) }
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })

beforeAll(async () => {
  const component = '../src/renderer/src/components/ChatCall.tsx'
  ;({ useChatCall } = (await import(/* @vite-ignore */ component)) as {
    useChatCall: (options: Record<string, unknown>) => ChatCallState
  })
})

beforeEach(() => {
  http.mockReset()
  postError = null
  classicDrawn = null
  pickPicture = null
  waitingPicture = null
  gptDrawn = null
  gptPick = null
  gptWaiting = null
  homeSends.length = 0
  notices.length = 0
  localStorage.clear()
  http.mockImplementation(async (method: string, path: string) => {
    const p = String(path)
    if (method === 'GET' && p.includes('/capabilities')) {
      return { version: '0.331.0', capabilities: ['work-adopt', 'work-call-ended', 'voice-side-chat-recap'] }
    }
    if (method === 'POST' && p.includes('/send')) {
      if (postError) throw postError
      return { ok: true }
    }
    return {}
  })
})

afterEach(() => {
  localStorage.clear()
})

describe('a call kept with a workstream’s chat sends requests into that workstream', () => {
  it('routes a Classic call’s request through the workstream send route, not the chat', async () => {
    const view = mount()
    act(() => view.call().start())
    await settle()
    let said: string | null | void = null
    await act(async () => {
      said = await classicDrawn!.onSay('use the staging database')
    })
    await settle()
    const sent = posts().find(call => String(call[1]).includes('/workstreams/W3/send'))
    expect(sent).toBeDefined()
    expect(sent![2]).toEqual({ text: 'use the staging database' })
    expect(homeSends).toEqual([])
    expect(said).toContain('Sent to this workstream')
    view.unmount()
  })

  it('tells the Classic call when the workstream refused it, leaving the chat alone', async () => {
    postError = new GatewayError('W3 is busy with another action.', 409)
    const view = mount()
    act(() => view.call().start())
    await settle()
    let said: string | null | void = null
    await act(async () => {
      said = await classicDrawn!.onSay('use the staging database')
    })
    await settle()
    expect(homeSends).toEqual([])
    expect(said).toContain("didn't reach the agent")
    view.unmount()
  })

  it('tells a Classic call when the workstream send may have landed', async () => {
    postError = new GatewayError('Request timed out')
    const view = mount()
    act(() => view.call().start())
    await settle()
    let said: string | null | void = null
    await act(async () => {
      said = await classicDrawn!.onSay('use the staging database')
    })
    await settle()
    expect(homeSends).toEqual([])
    expect(said).toContain('may have')
    expect(posts().filter(call => String(call[1]).includes('/workstreams/W3/send'))).toHaveLength(1)
    view.unmount()
  })

  it('clears and explains a staged picture when a Classic workstream send went, and keeps it on refusal', async () => {
    const view = mount()
    act(() => view.call().start())
    await settle()
    const pick = (name: string) =>
      act(async () => {
        pickPicture!(new File(['x'], name, { type: 'image/png' }))
      })
    await pick('one.png')
    expect(waitingPicture).toBeTruthy()
    let said: string | null | void = null
    await act(async () => {
      said = await classicDrawn!.onSay('use the staging database')
    })
    await settle()
    expect(waitingPicture).toBeFalsy()
    expect(said).toContain('Sent to this workstream')
    expect(said).toContain('picture didn’t go')
    expect(posts().find(call => String(call[1]).includes('/workstreams/W3/send'))?.[2]).toEqual({ text: 'use the staging database' })

    postError = new GatewayError('W3 refused it', 409)
    await pick('two.png')
    expect(waitingPicture).toBeTruthy()
    said = null
    await act(async () => {
      said = await classicDrawn!.onSay('try again')
    })
    await settle()
    expect(waitingPicture).toBeTruthy()
    expect(said).toContain("didn't reach the agent")
    expect(said).not.toContain('picture didn’t go')
    view.unmount()
  })

  it('returns the workstream answer to a live model, with the left-picture note', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    expect(gptDrawn?.sendToCallWorkstream).toBeTypeOf('function')
    expect(gptDrawn?.keepChatId).toBe('chat-1')
    expect(gptDrawn?.callId).toMatch(/^desktop-/)
    const result = await gptDrawn!.sendToCallWorkstream!('check the logs')
    expect(result).toEqual({ message: WORKSTREAM_CALL_SENT, passedOn: true })
    expect(posts().find(call => String(call[1]).includes('/workstreams/W3/send'))?.[2]).toEqual({ text: 'check the logs' })
    // A dropped connection may have passed on; a refusal didn't.
    postError = new GatewayError('Request timed out')
    expect(await gptDrawn!.sendToCallWorkstream!('retry?')).toEqual({ message: WORKSTREAM_CALL_UNKNOWN, passedOn: true })
    postError = new GatewayError('busy', 409)
    expect(await gptDrawn!.sendToCallWorkstream!('retry?')).toEqual({ message: WORKSTREAM_CALL_REFUSED, passedOn: false })
    expect(WORKSTREAM_CALL_LEFT_PICTURE).toContain('screenshot or photo')
    view.unmount()
  })

  it('sends a workstream that waits on the user their words alone, and others the context too', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const request = `the second one${CALL_CONTEXT_MARKER}User (handled separately): the raised beds`
    const sends = () => posts().filter(call => String(call[1]).includes('/workstreams/W3/send')).map(call => call[2])
    const working = mount()
    act(() => working.call().start())
    await settle()
    expect(await gptDrawn!.sendToCallWorkstream!(request)).toEqual({ message: WORKSTREAM_CALL_SENT, passedOn: true })
    expect(sends()).toEqual([{ text: request }])
    working.unmount()
    const asking = mount({ workSnapshot: { ...work!, items: work!.items.map(item => ({ ...item, status: 'needs_you' })) } })
    act(() => asking.call().start())
    await settle()
    expect(await gptDrawn!.sendToCallWorkstream!(request)).toEqual({ message: WORKSTREAM_CALL_SENT, passedOn: true, leftContext: true })
    expect(sends()[1]).toEqual({ text: 'the second one' })
    // The chat's queue lands in it too, and says the context stayed behind.
    let left = 0
    expect(await gptDrawn!.onSay(request, () => left++)).toBe(true)
    expect(sends()[2]).toEqual({ text: 'the second one' })
    expect(left).toBe(1)
    asking.unmount()
  })

  it('clears the staged picture and tells a live model it didn’t go when the send may have landed', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    postError = new GatewayError('Request timed out')
    const view = mount()
    act(() => view.call().start())
    await settle()
    await act(async () => {
      gptPick!(new File(['x'], 'one.png', { type: 'image/png' }))
    })
    expect(gptWaiting).toBeTruthy()
    let result = null as { message: string; passedOn: boolean; leftPicture?: boolean } | null
    await act(async () => {
      result = await gptDrawn!.sendToCallWorkstream!('use the staging database')
    })
    await settle()
    const outcome = result as { message: string; passedOn: boolean; leftPicture?: boolean } | null
    expect(outcome?.passedOn).toBe(true)
    expect(outcome?.leftPicture).toBe(true)
    expect(outcome?.message).toContain('may have')
    expect(outcome?.message).toContain('screenshot or photo')
    expect(gptWaiting).toBeFalsy()
    view.unmount()
  })

  it('leaves another chat’s request as a chat message', async () => {
    const other = parseWork({ policy: 'on', work: [], workstream_sessions: ['another-chat'] })
    const view = mount({ workSnapshot: other })
    act(() => view.call().start())
    await settle()
    act(() => { void classicDrawn?.onSay('hello') })
    await settle()
    expect(homeSends).toEqual(['hello'])
    expect(posts().filter(call => String(call[1]).includes('/send'))).toEqual([])
    view.unmount()
  })

  it('falls back to the chat for a resolved workstream whose row is not loaded', async () => {
    const resolved = parseWork({ policy: 'on', work: [], workstream_sessions: ['chat-1'] })
    const view = mount({ workSnapshot: resolved })
    act(() => view.call().start())
    await settle()
    act(() => { void classicDrawn?.onSay('hello') })
    await settle()
    expect(homeSends).toEqual(['hello'])
    expect(posts().filter(call => String(call[1]).includes('/send'))).toEqual([])
    view.unmount()
  })
})

describe('a call kept with a chat tells the plugin it ended', () => {
  it('posts call-ended once with the chat and the call id', async () => {
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => view.call().end())
    await settle()
    act(() => view.call().end())
    await settle()
    view.unmount()
    await settle()
    const ended = posts().filter(call => String(call[1]).includes(CALL_ENDED_PATH))
    expect(ended).toHaveLength(1)
    expect(ended[0]![2]).toEqual({ chat: 'chat-1', call: expect.stringMatching(/^desktop-/) })
  })
})
