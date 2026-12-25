// @vitest-environment happy-dom
import { act, createElement, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../src/renderer/src/state/rings', () => ({ useCallPresence: () => undefined }))
// The chats tagged for Voice: kind and the chat filed under.
const tagged: unknown[][] = []
vi.mock('../src/renderer/src/state/voiceList', () => ({
  archiveClassicChat: async () => undefined,
  tagVoiceSession: async (...args: unknown[]) => void tagged.push(args)
}))
// Whether the chat a call starts from is long, as the host would answer it; the chats asked about.
// `later`: the answer is held until the test resolves it (`answerLater`).
let long = true
let later = false
let answerLater: ((on: boolean) => void) | null = null
const asked: (string | null | undefined)[] = []
// The side chat the home's last call ran in, when a new call goes on there (`continuingSideChat`); none by default.
let goOn: string | null = null
const continuedFrom: string[] = []
vi.mock('../src/renderer/src/state/callSideChat', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/callSideChat')>()),
  continuingSideChat: async (_scope: unknown, home: string) => {
    continuedFrom.push(home)
    return goOn
  },
  callWantsSideChat: async (_profile: string | undefined, chatId: string | null | undefined) => {
    asked.push(chatId)
    if (!later) return long
    return await new Promise<boolean>(resolve => (answerLater = resolve))
  }
}))
// The live call's props as it was last drawn.
type Drawn = {
  memoryGrant?: { automatic: boolean; token: string }
  chatId?: string | null
  requestChatId?: string | null
  sideChatId?: string | null
  ringId?: string | null
  resume?: { callId: string; from: number }
  lastReply?: string | null
  readableReply?: string | null
  lastFailure?: string | null
  onSay: (words: string) => Promise<boolean>
  onLeft?: (requests: string[]) => void
}
let drawn: Drawn | null = null
// A Classic call's props as it was last drawn.
type ClassicDrawn = { onSay: (words: string) => void; running: boolean; lastReply?: string | null; lastFailure?: string | null }
let classicDrawn: ClassicDrawn | null = null
vi.mock('../src/renderer/src/components/VoiceCall', () => ({
  VoiceCall: (props: ClassicDrawn) => {
    classicDrawn = props
    return null
  }
}))
// What the call still holds for the chat when it ends: handed over as it unmounts, as a live call does.
const pending: string[] = []
vi.mock('../src/renderer/src/components/GptLiveCall', async () => {
  const { useEffect } = await import('react')
  return {
    GptLiveCall: (props: Drawn) => {
      drawn = props
      useEffect(() => () => {
        if (pending.length) props.onLeft?.(pending.splice(0))
      }, [])
      return null
    }
  }
})
// The side chat: its sends, and the chat they make.
const sideSends: string[] = []
let bridgeOn = false
let bridgeMounts = 0
// Whether the side chat has a reply running, and a way to draw the bridge again with it (`sideRuns`).
let sideRuns = false
let bridgeEmit: (() => void) | null = null
// A send whose created-chat answer is held, as while the gateway still makes the side chat (`holdSend`).
let holdSend: Promise<void> | null = null
// The side chat's next sends fail (`failSends`), as when the gateway can't make the chat.
let failSends = 0
vi.mock('../src/renderer/src/components/CallChatBridge', async () => {
  const { TranscriptStore } = await import('../src/renderer/src/state/transcriptStore')
  const { emptyTranscript } = await import('../src/renderer/src/state/transcript')
  const store = new TranscriptStore(emptyTranscript)
  ;(globalThis as { sideStore?: unknown }).sideStore = store
  return {
    CallChatBridge: ({ onData, onCreated }: { onData: (data: unknown) => void; onCreated?: (id: string) => void }) => {
      useEffect(() => {
        bridgeOn = true
        bridgeMounts++
        bridgeEmit = () =>
          onData({
            store, liveId: 'side-live', storedId: null, running: sideRuns, stop: () => undefined, noteCorrection: () => undefined,
            send: async (text: string) => {
              sideSends.push(text)
              if (failSends > 0) {
                failSends--
                return false
              }
              if (holdSend) await holdSend
              onCreated?.('side-1')
              return 'side-1'
            }
          })
        bridgeEmit()
        return () => {
          bridgeOn = false
          bridgeEmit = null
          onData(null)
        }
      }, [])
      return null
    }
  }
})

import { gptLiveMemory } from '../src/renderer/src/state/gptLiveMemory'
import { consentKey } from '../src/renderer/src/state/consent'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import { emptyTranscript } from '../src/renderer/src/state/transcript'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface ChatCallState {
  calling: boolean
  toggle: () => void
  start: (ringId?: string, scheduled?: boolean) => void
  end: () => void
  resume: (callId: string, call: { engine: string | null; turns: { role: 'user' | 'assistant'; text: string }[]; count: number }) => void
  view: (late: { requests: unknown[]; onSend: (text: string) => Promise<boolean | string> }) => unknown
}
let useChatCall: (options: Record<string, unknown>) => ChatCallState
beforeAll(async () => {
  const component = '../src/renderer/src/components/ChatCall.tsx'
  ;({ useChatCall } = (await import(/* @vite-ignore */ component)) as { useChatCall: typeof useChatCall })
})

const homeSends: string[] = []
const notices: string[] = []
function mount(host = '', startScope?: { host: string; profile?: string }) {
  const store = new TranscriptStore(emptyTranscript)
  let call: ChatCallState
  let setChat: (id: string) => void = () => undefined
  let setRunning: (on: boolean) => void = () => undefined
  const root = createRoot(document.createElement('div'))
  const Probe = () => {
    const [chatId, setChatId] = useState('chat-1')
    // Whether the chat has a reply running, as another turn's would be.
    const [running, setRun] = useState(false)
    setChat = setChatId
    setRunning = setRun
    call = useChatCall({
      host, startScope, profile: 'work', chatId, liveId: chatId, connected: true, store, running, turnsDone: 0,
      onStop: () => undefined, onCorrected: () => undefined, tell: (message: string) => notices.push(message)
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
  return {
    call: () => call,
    store,
    setChat: (id: string) => setChat(id),
    setRunning: (on: boolean) => setRunning(on),
    unmount: () => act(() => root.unmount())
  }
}
const settle = () => act(async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve()
})

afterEach(() => {
  localStorage.clear()
  drawn = null
  classicDrawn = null
  tagged.length = 0
  long = true
  later = false
  answerLater = null
  asked.length = 0
  sideSends.length = 0
  failSends = 0
  homeSends.length = 0
  notices.length = 0
  bridgeMounts = 0
  holdSend = null
  sideRuns = false
  bridgeEmit = null
  goOn = null
  continuedFrom.length = 0
})

describe("a long chat's call runs its requests in a side chat (notifier issue 1247)", () => {
  it('asks about the chat the call starts in, even when that chat was picked in the same click', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => {
      view.setChat('chat-2')
      view.call().start()
    })
    await settle()
    expect(asked).toEqual(['chat-2'])
    view.unmount()
  })

  it("has no request chat while it decides, then the side chat's once made; a short chat's is the chat", async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    expect(drawn?.requestChatId).toBeNull()
    await settle()
    expect(drawn?.requestChatId).toBeNull()
    act(() => void drawn?.onSay('Check the build'))
    await settle()
    expect(sideSends[0]).toContain('Check the build')
    expect(homeSends).toEqual([])
    expect(drawn).toMatchObject({ requestChatId: 'side-1', sideChatId: 'side-1', chatId: 'chat-1' })
    act(() => view.call().end())
    long = false
    act(() => view.call().start())
    await settle()
    expect(drawn?.requestChatId).toBe('chat-1')
    view.unmount()
  })

  it('sends what the call left at hang-up into its side chat, not the chat', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void drawn?.onSay('First'))
    await settle()
    pending.push('Then this')
    act(() => view.call().end())
    await settle()
    expect(sideSends.at(-1)).toContain('Then this')
    expect(homeSends).toEqual([])
    // The same side chat, kept through the hang-up: a remount would forget a reply still running.
    expect(bridgeMounts).toBe(1)
    await settle()
    expect(bridgeOn).toBe(false)
    view.unmount()
  })

  it('sends a side chat’s leftover into that side chat while the side chat is still being made', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    // The side chat's first send is still on its way: its id, and so the chat's, is not known yet.
    let release: () => void = () => undefined
    holdSend = new Promise<void>(resolve => (release = resolve))
    act(() => void drawn?.onSay('First'))
    await settle()
    expect(drawn?.sideChatId).toBeNull()
    // A second request waits behind the first; the call ends before the id arrives.
    pending.push('Then this')
    act(() => view.call().end())
    await settle()
    // Not dropped, and not put in the chat: it goes into the side chat once that one is made.
    release()
    await settle()
    expect(sideSends.at(-1)).toContain('Then this')
    expect(homeSends).toEqual([])
    view.unmount()
  })

  it('keeps the side chat’s remaining leftovers there when its id arrives after the first went', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    // The side chat's first send is still on its way: its id, and so the chat's, is not known yet.
    let release: () => void = () => undefined
    holdSend = new Promise<void>(resolve => (release = resolve))
    act(() => void drawn?.onSay('First'))
    await settle()
    expect(drawn?.sideChatId).toBeNull()
    // Two requests wait behind it; the call ends before the id arrives.
    pending.push('Then this', 'And that')
    act(() => view.call().end())
    await settle()
    // The first goes at hang-up; its answer, and the side chat's id with it, is still held.
    expect(sideSends.at(-1)).toContain('Then this')
    release()
    await settle()
    // The same side chat is kept: its id arrived in the bridge's answer, behind the held send.
    expect(bridgeMounts).toBe(1)
    // The id arriving names the side chat for the rest too: its reply ends, and the next one goes there.
    sideRuns = true
    act(() => bridgeEmit?.())
    await settle()
    sideRuns = false
    act(() => bridgeEmit?.())
    await settle()
    expect(sideSends.at(-1)).toContain('And that')
    expect(homeSends).toEqual([])
    expect(notices).toEqual([])
    view.unmount()
  })

  it('keeps the leftovers its side chat’s when its id arrives while a reply runs', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    // The side chat's first send is still on its way, and its turn starts behind it.
    let release: () => void = () => undefined
    holdSend = new Promise<void>(resolve => (release = resolve))
    act(() => void drawn?.onSay('First'))
    await settle()
    expect(drawn?.sideChatId).toBeNull()
    sideRuns = true
    act(() => bridgeEmit?.())
    await settle()
    // Nothing goes at hang-up: the side chat's turn runs. The call ends before the id arrives.
    pending.push('Then this', 'And that')
    act(() => view.call().end())
    await settle()
    expect(sideSends.filter(text => text.includes('Then this'))).toEqual([])
    release()
    await settle()
    // The same side chat is kept: its id arrived in the bridge's answer, behind the held send.
    expect(bridgeMounts).toBe(1)
    // The turn ends: the first goes, and the second waits for its reply (the flush counts this turn).
    sideRuns = false
    act(() => bridgeEmit?.())
    await settle()
    expect(sideSends.filter(text => text.includes('Then this'))).toHaveLength(1)
    expect(sideSends.filter(text => text.includes('And that'))).toHaveLength(0)
    // Its reply runs and ends: the second goes only then.
    sideRuns = true
    act(() => bridgeEmit?.())
    await settle()
    expect(sideSends.filter(text => text.includes('And that'))).toHaveLength(0)
    sideRuns = false
    act(() => bridgeEmit?.())
    await settle()
    expect(sideSends.filter(text => text.includes('And that'))).toHaveLength(1)
    expect(homeSends).toEqual([])
    expect(notices).toEqual([])
    view.unmount()
  })

  it('keeps what a call left for the chat when a newer call decides on a side chat of its own', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    // A short chat's call stays in the chat; a reply is running when it ends, so what it left waits.
    long = false
    act(() => view.call().start())
    await settle()
    act(() => view.setRunning(true))
    pending.push('Then this')
    act(() => view.call().end())
    await settle()
    expect(homeSends).toEqual([])
    // A newer call in the same chat, which now is long, runs in a side chat of its own.
    long = true
    act(() => view.call().start())
    await settle()
    expect(asked).toContain('chat-1')
    // What the earlier call left was the chat's: the newer call's side chat neither takes nor drops it.
    expect(homeSends).toEqual([])
    expect(sideSends).toEqual([])
    expect(notices).toEqual([])
    act(() => view.setRunning(false))
    act(() => view.call().end())
    await settle()
    expect(homeSends).toEqual(['Then this'])
    expect(sideSends).toEqual([])
    expect(notices).toEqual([])
    view.unmount()
  })

  it('says so, and sends nothing, when side-chat leftovers are pending and a newer call starts', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void drawn?.onSay('First'))
    await settle()
    // The first goes at hang-up; the second waits on its reply, still its side chat's.
    pending.push('Then this', 'And that')
    act(() => view.call().end())
    await settle()
    expect(sideSends.at(-1)).toContain('Then this')
    act(() => view.call().start())
    await settle()
    expect(notices).toHaveLength(1)
    expect(homeSends).toEqual([])
    expect(sideSends.filter(text => text.includes('And that'))).toEqual([])
    view.unmount()
  })

  it('goes on in the last call’s side chat within the hour: no home turns, and its leftovers follow it there', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void drawn?.onSay('First'))
    await settle()
    expect(drawn?.sideChatId).toBe('side-1')
    expect(localStorage.getItem('conduit.voice.callSideChats')).toContain('side-1')
    pending.push('Then this', 'And that')
    act(() => view.call().end())
    await settle()
    // Called again: the home's last side chat goes on (Eric, 2026-12-13).
    goOn = 'side-1'
    act(() => view.call().start())
    await settle()
    expect(continuedFrom).toContain('chat-1')
    expect(notices).toEqual([])
    expect(drawn?.requestChatId).toBe('side-1')
    expect(drawn?.sideChatId).toBe('side-1')
    const before = sideSends.length
    act(() => void drawn?.onSay('Where were we'))
    await settle()
    const said = sideSends.slice(before).find(text => text.includes('Where were we'))
    expect(said).toBeDefined()
    expect(said).not.toContain('which is long, so its requests run here')
    view.unmount()
  })

  it('refuses a side chat call’s request a newer call overtook, rather than sending it to the chat', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void drawn?.onSay('First'))
    await settle()
    expect(sideSends).toHaveLength(1)
    act(() => {
      drawn?.onSay('Overtaken')
      view.call().start()
    })
    await settle()
    expect(sideSends).toHaveLength(1)
    expect(homeSends).toEqual([])
    expect(notices).toHaveLength(1)
    view.unmount()
  })

  it('keeps the leftovers with the main chat when the call ends before the check answers', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    later = true
    const view = mount()
    act(() => view.call().start())
    expect(drawn?.requestChatId).toBeNull()
    pending.push('Then this')
    act(() => view.call().end())
    await settle()
    expect(homeSends).toEqual(['Then this'])
    expect(sideSends).toEqual([])
    // The answer comes after the hang-up: the call is over, so no side chat is made for it.
    act(() => answerLater?.(true))
    await settle()
    expect(sideSends).toEqual([])
    expect(bridgeMounts).toBe(0)
    expect(asked).toEqual(['chat-1'])
    view.unmount()
  })
})

describe("a call hears settled replies, not display progress notes (desktop#2227)", () => {
  const user = (key: string, text: string) => ({ kind: 'user', key, text })
  const answer = (key: string, text: string) => ({ kind: 'assistant', key, text, streaming: false })
  const note = (key: string, text: string, of: string) => ({ kind: 'assistant', key, text, commentaryOf: of, streaming: false })

  it('home: a note is never automatic speech, but explicit readback keeps it; notes after an answer or failure change neither', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    long = false
    const view = mount()
    act(() => view.store.set({ ...view.store.get(), items: [user('u1', 'Hi'), note('n1', 'Checking', 'row-1')] as never }))
    act(() => view.call().start())
    await settle()
    expect(drawn).toMatchObject({ lastReply: null, readableReply: 'Checking', lastFailure: null })
    act(() => view.store.set({
      ...view.store.get(),
      items: [user('u1', 'Hi'), answer('a1', 'Hello'), note('n1', 'Checking', 'row-2')] as never
    }))
    await settle()
    expect(drawn).toMatchObject({ lastReply: 'Hello', readableReply: 'Checking' })
    act(() => view.store.set({
      ...view.store.get(),
      items: [
        user('u1', 'Hi'),
        { kind: 'notice', key: 'f1', text: "That request couldn't run.", tone: 'error' },
        note('n1', 'Checking', 'row-3')
      ] as never
    }))
    await settle()
    expect(drawn).toMatchObject({ lastReply: null, readableReply: 'Checking', lastFailure: "That request couldn't run." })
    view.unmount()
  })

  it('side chat: its answers and notes are read the same way', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start())
    await settle()
    act(() => void drawn?.onSay('First'))
    await settle()
    const side = (globalThis as { sideStore?: TranscriptStore }).sideStore!
    act(() => side.set({
      ...side.get(),
      items: [user('u1', 'Hi'), answer('a1', 'Hello'), note('n1', 'Checking', 'row-7')] as never
    }))
    await settle()
    expect(drawn).toMatchObject({ lastReply: 'Hello', readableReply: 'Checking' })
    act(() => side.set({ ...side.get(), items: [user('u1', 'Hi'), note('n1', 'Checking', 'row-8')] as never }))
    await settle()
    expect(drawn).toMatchObject({ lastReply: null, readableReply: 'Checking' })
    view.unmount()
  })

  it('Classic: the automatic voice gets the settled answer, never the trailing note', async () => {
    localStorage.setItem('conduit.voiceMode', 'classic')
    const view = mount()
    act(() => view.store.set({
      ...view.store.get(),
      items: [user('u1', 'Hi'), answer('a1', 'Hello'), note('n1', 'Checking', 'row-2')] as never
    }))
    act(() => view.call().start())
    await settle()
    expect(classicDrawn?.lastReply).toBe('Hello')
    act(() => view.store.set({ ...view.store.get(), items: [user('u1', 'Hi'), note('n1', 'Checking', 'row-3')] as never }))
    await settle()
    expect(classicDrawn?.lastReply).toBeNull()
    view.unmount()
  })
})

it.each(['start', 'resume', 'toggle'])('captures the selected owner on %s while the prior call target lingers', async action => {
  const target = { host: 'https://new.example', profile: 'family' }
  const newOwner = gptLiveMemory(target.host, target.profile)
  newOwner.set('automatic')
  localStorage.setItem('conduit.voiceMode', 'gpt')
  localStorage.setItem(consentKey('gpt'), 'true')
  const view = mount('https://previous.example', target)
  act(() => {
    if (action === 'resume') view.call().resume('previous', { engine: 'gpt-live', turns: [], count: 0 })
    else if (action === 'toggle') view.call().toggle()
    else view.call().start()
  })
  await settle()
  expect(drawn?.memoryGrant).toEqual(newOwner.capture())
  view.unmount()
})

it('freezes GPT-Live sharing at start, before a redraw, and samples it anew for manual Resume', async () => {
  const host = 'https://chat.example'
  const owner = gptLiveMemory(host, 'work')
  localStorage.setItem('conduit.voiceMode', 'gpt')
  localStorage.setItem(consentKey('gpt'), 'true')
  const view = mount(host)
  act(() => {
    view.call().start()
    owner.set('automatic')
  })
  await settle()
  expect(drawn).not.toBeNull()
  expect(drawn?.memoryGrant).toBeUndefined()
  act(() => view.call().end())
  act(() => view.call().resume('saved', { engine: 'gpt-live', turns: [{ role: 'user', text: 'Old words' }], count: 1 }))
  await settle()
  expect(drawn?.memoryGrant?.automatic).toBe(true)
  act(() => view.call().end())
  act(() => view.call().start())
  await settle()
  expect(drawn?.memoryGrant).toMatchObject({ automatic: true, token: owner.token() })
  view.unmount()
})

describe("a resumed call from a long chat runs its requests in a side chat (issue 3916)", () => {
  it('asks about the chat it continues and sends there, the chat staying its home', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().resume('desktop-call', {
      engine: 'gpt-live', turns: [{ role: 'user', text: 'Before' }], count: 1
    }))
    await settle()
    expect(asked).toEqual(['chat-1'])
    act(() => void drawn?.onSay('After'))
    await settle()
    expect(sideSends[0]).toContain('After')
    expect(homeSends).toEqual([])
    expect(drawn).toMatchObject({ requestChatId: 'side-1', sideChatId: 'side-1', chatId: 'chat-1' })
    expect(drawn?.resume).toMatchObject({ callId: 'desktop-call', from: 1 })
    view.unmount()
  })

  it("keeps a short chat's resumed call in the chat", async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    long = false
    const view = mount()
    act(() => view.call().resume('desktop-call', {
      engine: 'gpt-live', turns: [{ role: 'user', text: 'Before' }], count: 1
    }))
    await settle()
    expect(asked).toEqual(['chat-1'])
    expect(drawn?.requestChatId).toBe('chat-1')
    view.unmount()
  })
})

describe("a scheduled run's call runs its requests in a new chat of its own (hermes-conduit issue 4376)", () => {
  it('sends to a new chat without asking the host, keeps the call there, and hands the run nothing', async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    // The host can't recap and the run is short: neither matters, as the run takes no messages at all.
    long = false
    const view = mount()
    act(() => view.call().start('ring-1', true))
    await settle()
    expect(asked).toEqual([])
    // The run's chat finishes loading after the call started: its turns still go with the first request.
    act(() => view.store.set({ ...view.store.get(), items: [{ kind: 'user', key: 'u1', text: 'Watch the deploy' }, { kind: 'assistant', key: 'a1', text: 'It failed at step 3.', at: 1, streaming: false }] as never }))
    act(() => void drawn?.onSay('Book the table'))
    await settle()
    expect(sideSends[0]).toContain('Book the table')
    expect(sideSends[0]).toContain("placed by")
    expect(sideSends[0]).toContain('It failed at step 3.')
    expect(homeSends).toEqual([])
    // Saved with its own chat, no recap to the run and no hand-off of what was said.
    expect(drawn).toMatchObject({ requestChatId: 'side-1', chatId: 'side-1', sideChatId: null, ringId: null })
    // A chat like any other, never filed under the run as a job to archive.
    expect(tagged.filter(args => args[2] === 'job')).toEqual([])
    view.unmount()
  })

  it('does the same in Classic', async () => {
    localStorage.setItem('conduit.voiceMode', 'classic')
    const view = mount()
    act(() => view.call().start('ring-1', true))
    await settle()
    act(() => classicDrawn?.onSay('Book the table'))
    await settle()
    expect(sideSends[0]).toContain('Book the table')
    expect(homeSends).toEqual([])
    view.unmount()
  })

  it("reads the run again for the next request when the first didn't go before the run loaded", async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start('ring-1', true))
    await settle()
    failSends = 1
    act(() => void drawn?.onSay('Book the table'))
    await settle()
    expect(sideSends[0]).not.toContain('It failed at step 3.')
    act(() => view.store.set({ ...view.store.get(), items: [{ kind: 'user', key: 'u1', text: 'Watch the deploy' }, { kind: 'assistant', key: 'a1', text: 'It failed at step 3.', at: 1, streaming: false }] as never }))
    act(() => void drawn?.onSay('Book the table'))
    await settle()
    expect(sideSends[1]).toContain('placed by')
    expect(sideSends[1]).toContain('It failed at step 3.')
    view.unmount()
  })

  it("hands Classic the side chat's failed turn, so the call can say why", async () => {
    localStorage.setItem('conduit.voiceMode', 'classic')
    const view = mount()
    act(() => view.call().start('ring-1', true))
    await settle()
    act(() => classicDrawn?.onSay('Book the table'))
    await settle()
    const side = (globalThis as { sideStore?: TranscriptStore }).sideStore!
    act(() => side.set({ ...side.get(), items: [{ kind: 'user', key: 'u1', text: 'Book the table' }, { kind: 'notice', key: 'n1', tone: 'error', text: 'This chat takes no messages.' }] as never }))
    await settle()
    expect(classicDrawn?.lastFailure).toBe('This chat takes no messages.')
    act(() => side.set(emptyTranscript as never))
    view.unmount()
  })

  it("keeps any other ring's call in its chat", async () => {
    localStorage.setItem('conduit.voiceMode', 'gpt')
    localStorage.setItem(consentKey('gpt'), 'true')
    const view = mount()
    act(() => view.call().start('ring-1'))
    await settle()
    expect(drawn).toMatchObject({ requestChatId: 'chat-1', chatId: 'chat-1', ringId: 'ring-1' })
    view.unmount()
  })
})
