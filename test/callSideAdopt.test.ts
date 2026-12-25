// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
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
let continuing: string | null = null
vi.mock('../src/renderer/src/state/callSideChat', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/callSideChat')>()),
  callWantsSideChat: async () => true,
  continuingSideChat: async () => continuing
}))

type LiveProps = {
  callId?: string
  keepChatId?: string | null
  onSay: (words: string) => void
}
let liveDrawn: LiveProps | null = null
vi.mock('../src/renderer/src/components/GptLiveCall', () => ({
  GptLiveCall: (props: LiveProps) => {
    liveDrawn = props
    return null
  }
}))
let sideSends: string[] = []
let bridgeTarget: string | null | undefined = undefined
vi.mock('../src/renderer/src/components/CallChatBridge', async () => {
  const { useEffect } = await import('react')
  const { TranscriptStore } = await import('../src/renderer/src/state/transcriptStore')
  const { emptyTranscript } = await import('../src/renderer/src/state/transcript')
  const store = new TranscriptStore(emptyTranscript)
  return {
    CallChatBridge: ({
      target,
      onData,
      onCreated
    }: {
      target: { id: string | null }
      onData: (data: unknown) => void
      onCreated?: (id: string) => void
    }) => {
      bridgeTarget = target.id
      useEffect(() => {
        onData({
          store,
          liveId: 'side-live',
          storedId: target.id,
          running: false,
          stop: () => undefined,
          noteCorrection: () => undefined,
          send: async (text: string) => {
            sideSends.push(text)
            if (target.id) return true
            onCreated?.('side-1')
            return 'side-1'
          }
        })
        return () => onData(null)
      }, [])
      return null
    }
  }
})

import { consentKey } from '../src/renderer/src/state/consent'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import { emptyTranscript } from '../src/renderer/src/state/transcript'
import { ADOPT_PATH, CALL_ENDED_PATH } from '../src/renderer/src/state/voiceJobs'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface ChatCallState {
  calling: boolean
  start: (ringId?: string, scheduled?: boolean) => void
  end: () => void
  view: (late: { requests: unknown[]; onSend: (text: string) => Promise<boolean | string> }) => unknown
}
let useChatCall: (options: Record<string, unknown>) => ChatCallState
const posts = () => http.mock.calls.filter(call => call[0] === 'POST')
const adoptBodies = () => posts().filter(call => String(call[1]).includes(ADOPT_PATH)).map(call => call[2])

function mount() {
  const store = new TranscriptStore(emptyTranscript)
  let call: ChatCallState
  const root = createRoot(document.createElement('div'))
  const Probe = () => {
    const [chatId] = useState('bot-chat')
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
      tell: () => undefined,
      host: '',
      sessionAuthority: false,
      botChat: true
    })
    return call.view({ requests: [], onSend: async () => true }) as null
  }
  act(() => root.render(createElement(Probe)))
  return { call: () => call, unmount: () => act(() => root.unmount()) }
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
  continuing = null
  liveDrawn = null
  bridgeTarget = undefined
  sideSends = []
  localStorage.clear()
  localStorage.setItem('conduit.voiceMode', 'gpt')
  localStorage.setItem(consentKey('gpt'), 'true')
  http.mockImplementation(async (method: string) => {
    if (method === 'GET') return { version: '0.331.0', capabilities: ['work-adopt', 'work-call-ended', 'voice-side-chat-recap'] }
    return { ok: true }
  })
})

afterEach(() => {
  localStorage.clear()
})

describe('a Bot Chat call’s side chat is adopted with its home and call', () => {
  it('adopts a newly created side chat with the home chat and the call id', async () => {
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void liveDrawn?.onSay('Book the dentist'))
    await settle()
    expect(sideSends[0]).toContain('(voice) Book the dentist')
    expect(adoptBodies()).toHaveLength(1)
    expect(adoptBodies()[0]).toMatchObject({
      session_id: 'side-1',
      title: 'Book the dentist',
      goal: 'Book the dentist',
      chat: 'bot-chat',
      call: liveDrawn!.callId
    })
    expect(liveDrawn!.callId).toMatch(/^desktop-/)
    expect(liveDrawn!.keepChatId).toBe('bot-chat')
    view.unmount()
  })

  it('adopts a continuing side chat too, naming the call’s home and call', async () => {
    continuing = 'side-cont'
    const view = mount()
    act(() => view.call().start())
    await settle()
    expect(bridgeTarget).toBe('side-cont')
    act(() => void liveDrawn?.onSay('Check the logs'))
    await settle()
    expect(sideSends[0]).toContain('(voice) Check the logs')
    expect(adoptBodies()).toHaveLength(1)
    expect(adoptBodies()[0]).toMatchObject({ session_id: 'side-cont', chat: 'bot-chat', call: liveDrawn!.callId })
    view.unmount()
  })

  it('never adopts a scheduled run’s own chat', async () => {
    const view = mount()
    act(() => view.call().start('ring-1', true))
    await settle()
    act(() => void liveDrawn?.onSay('Check the bridge'))
    await settle()
    expect(sideSends[0]).toContain('(voice) Check the bridge')
    expect(adoptBodies()).toEqual([])
    expect(liveDrawn!.keepChatId).toBeNull()
    view.unmount()
  })

  it('tries adopting the side chat again on a later request after a failed adoption', async () => {
    vi.useFakeTimers()
    let adoptPosts = 0
    http.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET') return { version: '0.331.0', capabilities: ['work-adopt', 'work-call-ended', 'voice-side-chat-recap'] }
      if (method === 'POST' && String(path).includes('/adopt')) {
        adoptPosts += 1
        if (adoptPosts <= 2) throw new Error('temporarily offline')
      }
      return { ok: true }
    })
    try {
      const view = mount()
      act(() => view.call().start())
      await settle()
      act(() => void liveDrawn?.onSay('Book the dentist'))
      await settle()
      expect(adoptPosts).toBe(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000)
      })
      await settle()
      expect(adoptPosts).toBe(2)
      act(() => void liveDrawn?.onSay('Check the logs'))
      await settle()
      expect(adoptPosts).toBe(3)
      expect(adoptBodies().at(-1)).toMatchObject({ session_id: 'side-1', chat: 'bot-chat', call: liveDrawn!.callId })
      view.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells call-ended with the home chat, not the side chat', async () => {
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void liveDrawn?.onSay('Book the dentist'))
    await settle()
    const callId = liveDrawn!.callId
    act(() => view.call().end())
    await settle()
    view.unmount()
    await settle()
    const ended = posts().filter(call => String(call[1]).includes(CALL_ENDED_PATH))
    expect(ended).toHaveLength(1)
    expect(ended[0]![2]).toEqual({ chat: 'bot-chat', call: callId })
  })
})
