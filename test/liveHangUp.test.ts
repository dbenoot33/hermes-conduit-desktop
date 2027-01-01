// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { MODES, fakeLiveCalls, frame, given, gpt, gptChannels, gptSession, hear, mic, peers, type Mode } from './liveCallScreens'

// "Hang up" and "end the call" on a desktop live call went to Hermes as requests, and the call stayed open: Conduit
// only hung up when the model handed over "End call:" exactly, or called its own tool. The phone reads the user's
// own words too (VoiceSpokenCommands.asksToEndCall), and so does every call screen here.

vi.mock('../src/renderer/src/gateway', async () => (await import('./liveCallScreens')).liveGateway())
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async (_profile: unknown, _call: unknown, _kind: unknown, turns: { role: string; text: string }[]) => {
    saved = turns.map(turn => `${turn.role}: ${turn.text}`)
  }
}))
let saved: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  fakeLiveCalls()
  localStorage.setItem('conduit.localLiveAgent', 'true')
  saved = []
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const wait = async (ms: number) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
}
const mode = (name: string) => MODES.find(each => each.name === name)!

async function start(live: Mode, extra: Record<string, unknown> = {}) {
  const path = `../src/renderer/src/components/${live.component}.tsx`
  const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
  const root = createRoot(document.createElement('div'))
  const asked: string[] = []
  let ends = 0
  const props = {
    profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay: (text: string) => void asked.push(text), running: false, turnsDone: 0,
    lastReply: '', readableReply: '', lastFailure: null, onEnd: () => void (ends += 1), requestChatId: 'c1', ...live.props, ...extra
  }
  act(() => root.render(createElement(mod[live.component]! as never, props)))
  for (let i = 0; i < 6; i++) await settle()
  await live.up()
  return { asked, ends: () => ends, close: () => act(() => root.unmount()) }
}

const STOPS = ['Hang up.', 'End the call.', 'Okay, hang up please.', 'Goodbye.']
const TALK = ["Don't hang up.", 'He said "hang up" and left.', 'Hang up the laundry reminder.', 'Tell Sam goodbye.', 'What does hang up mean?', 'End the call with Alex at five.']

describe.each(MODES)('$name asked to hang up', live => {
  it.each(STOPS)('closes on "%s" though the model never asks for it, and Hermes gets nothing', async words => {
    const call = await start(live)
    try {
      await live.user(words)
      await live.model('Bye!')
      await wait(6000)
      expect(call.ends()).toBe(1)
      expect(mic.stopped).toBeGreaterThan(0)
      expect(call.asked).toEqual([])
      expect(saved[0]).toBe(`user: ${words}`)
    } finally {
      call.close()
    }
  })

  it('closes though the model hands the words over as a request', async () => {
    const call = await start(live)
    try {
      await live.user('Hang up.')
      await live.call('c1', 'The user wants to hang up the call.')
      await live.model('Okay, bye!')
      await wait(6000)
      expect(call.ends()).toBe(1)
      expect(call.asked).toEqual([])
    } finally {
      call.close()
    }
  })

  it('closes though the model says nothing at all', async () => {
    const call = await start(live)
    try {
      await live.user('Hang up.')
      await wait(3000)
      // Off while the goodbye may still play, before the call is gone.
      expect(mic.enabled).toBe(false)
      await wait(3000)
      expect(call.ends()).toBe(1)
    } finally {
      call.close()
    }
  })

  it.each(TALK)('stays open on "%s", which still reaches Hermes when handed over', async words => {
    const call = await start(live)
    try {
      await live.user(words)
      await live.call('c1', words)
      for (let i = 0; i < 6; i++) await settle()
      await live.model('On it.')
      await wait(6000)
      expect(call.ends()).toBe(0)
      expect(mic.enabled).toBe(true)
      expect(call.asked).toHaveLength(1)
    } finally {
      call.close()
    }
  })
})

describe('GPT-Live, whatever order its events come in', () => {
  const live = mode('GPT-Live')
  const heard = (text: string) => gpt({ type: 'input_transcript.added', item: { text } })
  const spoken = (text: string) => gpt({ type: 'output_transcript.added', item: { text } })
  const handed = (text: string, id = 'd1') => live.call(id, text)
  const closes = async (call: Awaited<ReturnType<typeof start>>) => {
    await wait(9000)
    expect(call.ends()).toBe(1)
    expect(call.asked).toEqual([])
    expect(peers[0]!.closed).toBe(true)
    expect(mic.stopped).toBe(1)
    call.close()
  }

  it('cuts the microphone at once and closes the session', async () => {
    const call = await start(live)
    await live.user('End the call.')
    expect(mic.enabled).toBe(false)
    await wait(2000)
    expect(gptChannels[0]!.sent.some(text => JSON.parse(text).type === 'session.close')).toBe(true)
    await closes(call)
  })

  it('lets the goodbye finish first', async () => {
    const call = await start(live)
    await live.user('Goodbye.')
    await spoken('Bye, talk')
    await wait(4000)
    expect(call.ends()).toBe(0)
    await live.model('Bye, talk soon!')
    await wait(1600)
    expect(call.ends()).toBe(1)
    call.close()
  })

  it('waits for the rest of the words when the handoff comes before them', async () => {
    const call = await start(live)
    await heard('Hang up')
    await handed('The user wants to end the call.')
    expect(call.asked).toEqual([])
    await live.user('Hang up.')
    await closes(call)
  })

  it('takes the words for the request they turn out to be', async () => {
    const call = await start(live)
    await heard('Hang up')
    await handed('Remind the user to hang up the laundry.')
    await live.user('Hang up the laundry, remind me at five.')
    for (let i = 0; i < 6; i++) await settle()
    expect(call.asked).toHaveLength(1)
    expect(call.asked[0]).toContain('Hang up the laundry, remind me at five.')
    expect(mic.enabled).toBe(true)
    call.close()
  })

  it('sends one whole request when the words go on past a second handoff', async () => {
    const call = await start(live)
    await heard('Hang up')
    await handed('Laundry.')
    await heard(' the laundry')
    await handed('Laundry reminder.', 'd2')
    expect(call.asked).toEqual([])
    await live.user('Hang up the laundry, remind me at five.')
    for (let i = 0; i < 6; i++) await settle()
    expect(call.asked).toHaveLength(1)
    expect(call.asked[0]).toContain('remind me at five')
    expect(call.ends()).toBe(0)
    call.close()
  })

  it('waits three seconds from the first handoff, however many follow', async () => {
    const call = await start(live)
    await heard('Hang up')
    await handed('The user wants to end the call.')
    await wait(2500)
    await handed('The user is done.', 'd2')
    expect(mic.enabled).toBe(true)
    await wait(600)
    expect(mic.enabled).toBe(false)
    await closes(call)
  })

  it("closes when the words' end never comes", async () => {
    const call = await start(live)
    await heard('Hang up')
    await handed('The user wants to end the call.')
    await closes(call)
  })

  it('closes when the words were cut in half by the handoff', async () => {
    const call = await start(live)
    await heard('End the')
    await handed('End the call')
    await live.user('End the call.')
    await closes(call)
  })

  it('closes when the handoff comes before any words', async () => {
    const call = await start(live)
    await handed('End the call')
    await live.user('End the call.')
    await closes(call)
  })

  it('closes after talk nobody handed over', async () => {
    const call = await start(live)
    await live.user('How are you?')
    await live.model('Great, you?')
    await heard('Hang up')
    await handed('The user is done and wants to hang up.')
    await live.user('Hang up.')
    await closes(call)
  })

  it('closes on "End call:" though an earlier handoff took the words', async () => {
    const call = await start(live)
    await live.user("That's everything I needed, goodbye.")
    await live.model('Goodbye!')
    await handed('Read back:')
    await handed('End call:', 'd2')
    await closes(call)
  })

  it('answers nothing that waits, and sends nothing after', async () => {
    const answerRequest = vi.fn(async () => true)
    ;(window as unknown as { conduit: Record<string, unknown> }).conduit.answerRequest = answerRequest
    const request = { id: 'a1', method: 'approval', sessionId: 's', params: { description: 'Delete the build folder', command: 'rm -rf build' }, receivedAt: 1 }
    const call = await start(live, { requests: [request] })
    await live.user('Hang up.')
    await handed('Approve:')
    await handed('Hang up now', 'd2')
    await live.user('Also check the weather.')
    await handed('Check the weather', 'd3')
    await closes(call)
    expect(answerRequest).not.toHaveBeenCalled()
  })

  it('drops a request held for an OK', async () => {
    localStorage.setItem('conduit.liveAskFirst', 'true')
    const call = await start(live)
    await live.user('Email Sam the draft.')
    await handed('Email Sam the draft')
    expect(call.asked).toEqual([])
    await live.user('Hang up.')
    await handed('Send:', 'd2')
    await closes(call)
  })

  it('reads them with the events that hand over no text', async () => {
    gptSession.ga = true
    const call = await start(live)
    const ga = (type: string, delta: string) => gpt({ type: `session.${type}_transcript.delta`, delta })
    await ga('input', 'How are you?')
    await ga('output', 'Great, you?')
    await ga('input', 'Hang up.')
    await gpt({ type: 'session.delegation.created', delegation: { id: 'g1', target: 'client' } })
    await closes(call)
  })

  it('takes a tail with the words it ends, with the same events', async () => {
    gptSession.ga = true
    const call = await start(live)
    const input = (delta: string) => gpt({ type: 'session.input_transcript.delta', delta })
    await input("Please don't")
    await gpt({ type: 'session.delegation.created', delegation: { id: 'g1', target: 'client' } })
    await input(' hang up.')
    await wait(9000)
    expect(call.ends()).toBe(0)
    call.close()
  })

  const HANDOFF = (id: string) => ({ type: 'session.delegation.created', delegation: { id, target: 'client' } })
  const startGa = async () => {
    gptSession.ga = true
    const call = await start(live)
    return { call, input: (delta: string) => gpt({ type: 'session.input_transcript.delta', delta }), output: (delta: string) => gpt({ type: 'session.output_transcript.delta', delta }) }
  }

  it('waits for the rest of a sentence handed over early, with the same events', async () => {
    const { call, input } = await startGa()
    await input('Hang up')
    await gpt(HANDOFF('g1'))
    expect(mic.enabled).toBe(true)
    await input(' the laundry, remind me at five.')
    await gpt(HANDOFF('g2'))
    expect(call.asked).toEqual([])
    await wait(3100)
    for (let i = 0; i < 6; i++) await settle()
    expect(call.asked).toHaveLength(1)
    expect(call.asked[0]).toContain('Hang up the laundry, remind me at five.')
    expect(call.ends()).toBe(0)
    call.close()
  })

  it.each([['Hang', ' up.'], ['Hang up', '']])('ends the call on "%s%s" and never sends the first word, with the same events', async (first, rest) => {
    const { call, input, output } = await startGa()
    await input(first)
    await gpt(HANDOFF('g1'))
    expect(call.asked).toEqual([])
    if (rest) await input(rest)
    await output('Bye!')
    await closes(call)
  })

  it('keeps waiting while the model talks over the rest, and never sends "Hang" alone', async () => {
    const { call, input, output } = await startGa()
    await input('Hang')
    await gpt(HANDOFF('g1'))
    await output('Okay,')
    await output(' talk soon!')
    expect(call.asked).toEqual([])
    await input(' up.')
    await closes(call)
  })

  it.each([
    ["Please don't", 'Sure.', ' hang up.', 0],
    ["What's the weather?", 'Checking.', ' Hang up.', 1],
    ['Check the weather', 'On it.', ' Goodbye.', 1]
  ])('reads what follows a handoff with the words it finishes: "%s" "%s" "%s"', async (first, model, last, ends) => {
    const { call, input, output } = await startGa()
    await input(first)
    await gpt(HANDOFF('g1'))
    await output(model)
    await input(last)
    await wait(12_500)
    expect(call.ends()).toBe(ends)
    call.close()
  })

  it('takes "hang up" as its own once the handoff is a while ago', async () => {
    const { call, input } = await startGa()
    await input('Check the weather')
    await gpt(HANDOFF('g1'))
    await wait(6000)
    await input(' hang up')
    await wait(12_500)
    expect(call.ends()).toBe(1)
    call.close()
  })

  it('asks what they want when nothing follows "Hang", however long the model talks', async () => {
    const { call, input, output } = await startGa()
    await input('Hang')
    await gpt(HANDOFF('g1'))
    for (let i = 0; i < 4; i++) {
      await wait(1000)
      await output(' and')
    }
    for (let i = 0; i < 6; i++) await settle()
    expect(call.asked).toEqual([])
    expect(gptChannels[0]!.sent.join()).toContain('Nothing was sent')
    await wait(9000)
    expect(call.ends()).toBe(0)
    call.close()
  })

  it('never sends "Hang" by itself, with the events that hand over text', async () => {
    const call = await start(live)
    await heard('Hang')
    await handed('The user is finishing up.')
    expect(call.asked).toEqual([])
    await live.user('Hang up.')
    await closes(call)
  })

  it('ends the call on a goodbye right after a request it handed over', async () => {
    const { call, input } = await startGa()
    await input("What's the weather?")
    await gpt(HANDOFF('g1'))
    await wait(500)
    await input(' Goodbye.')
    await wait(3100)
    expect(mic.enabled).toBe(false)
    expect(call.asked).toHaveLength(1)
    await wait(9000)
    expect(call.ends()).toBe(1)
    call.close()
  })

  it('is never told that nothing ran', async () => {
    const call = await start(live)
    await live.user('Hang up.')
    await live.model("Okay, I'll end the call.")
    await wait(1000)
    expect(given(live)).not.toContain('nothing has run')
    await closes(call)
  })
})

describe('Gemini, whose words come in pieces', () => {
  const live = mode('Gemini')

  it('closes on a goodbye written after its reply', async () => {
    const call = await start(live)
    await live.model('Bye!')
    await live.user('Good')
    await live.user('bye.')
    await wait(6000)
    expect(call.ends()).toBe(1)
    call.close()
  })

  it('stays open on a pause inside a sentence', async () => {
    const call = await start(live)
    await live.user('Hang up')
    await wait(6000)
    await live.user(' the coat for me, would you.')
    await live.model('I can add a reminder.')
    await wait(6000)
    expect(call.ends()).toBe(0)
    call.close()
  })

  it('stays open when the user cut in and is still talking', async () => {
    const call = await start(live)
    await live.user('How tall is the tower?')
    await hear(frame({ serverContent: { outputTranscription: { text: 'About three hundred' } } }, 'live-1'))
    await live.user('Hang up')
    await hear(frame({ serverContent: { interrupted: true } }, 'live-1'))
    await hear(frame({ serverContent: { turnComplete: true } }, 'live-1'))
    await live.user(' the coat, I meant to say.')
    await live.model('Sure.')
    await wait(6000)
    expect(call.ends()).toBe(0)
    call.close()
  })
})

describe('Local Live without a fast model', () => {
  it('never gives Hermes the words as a turn', async () => {
    localStorage.removeItem('conduit.localLiveAgent')
    const live = mode("Local Live's fast model")
    const call = await start(live)
    await hear(frame({ type: 'conduit.turn', turn_id: 't9', text: 'End the call.' }, 'live-1'))
    await wait(6000)
    expect(call.ends()).toBe(1)
    expect(call.asked).toEqual([])
    call.close()
  })

  it('still gives it an ordinary one', async () => {
    localStorage.removeItem('conduit.localLiveAgent')
    const live = mode("Local Live's fast model")
    const call = await start(live)
    await hear(frame({ type: 'conduit.turn', turn_id: 't9', text: "Don't hang up yet, what's the weather?" }, 'live-1'))
    await wait(2000)
    expect(call.ends()).toBe(0)
    expect(call.asked).toEqual(["Don't hang up yet, what's the weather?"])
    call.close()
  })
})
