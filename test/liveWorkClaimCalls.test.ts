// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { MODES, fakeLiveCalls, frame, given, gpt, gptChannels, hear, skip, type Mode } from './liveCallScreens'

// hermes-conduit issue 5324: a live voice said "I've created the note" and "Got it, I'll update it" over four turns
// and never called anything. Every call screen, fed what a provider sends, tells the voice that nothing ran.

vi.mock('../src/renderer/src/gateway', async () => (await import('./liveCallScreens')).liveGateway())
vi.mock('../src/renderer/src/state/voiceSave', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voiceSave')>()),
  saveCall: async () => undefined
}))

beforeEach(fakeLiveCalls)
afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** Time passes with nobody talking: long enough for the call's own quiet checks. */
const quietFor = async (ms: number) => {
  skip(ms)
  await act(async () => void (await new Promise(resolve => setTimeout(resolve, 320))))
}

const notes = (mode: Mode) => given(mode).split('nothing has run for what the user last asked').length - 1

describe.each(MODES)('$name saying it did work it never handed over', mode => {
  const start = async (onSay: (text: string) => void = () => {}) => {
    localStorage.setItem('conduit.localLiveAgent', 'true')
    const path = `../src/renderer/src/components/${mode.component}.tsx`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    const props = { profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay, running: false, turnsDone: 0, lastReply: '', readableReply: '', lastFailure: null, onEnd: () => {}, requestChatId: 'c1', ...mode.props }
    act(() => root.render(createElement(mod[mode.component]! as never, props)))
    for (let i = 0; i < 6; i++) await settle()
    await mode.up()
    return root
  }

  it('is told nothing ran, for the claim and again for the correction', async () => {
    const asked: string[] = []
    const root = await start(text => void asked.push(text))
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.model("I've created the Obsidian note.")
      expect(notes(mode)).toBe(0)
      await quietFor(10_000)
      expect(notes(mode)).toBe(1)
      expect(given(mode)).toContain(mode.note.slice(-60))
      await quietFor(20_000)
      expect(notes(mode)).toBe(1)
      await mode.user('Make it forty centimetres high.')
      await mode.model("Got it, I'll update it.")
      await quietFor(10_000)
      expect(notes(mode)).toBe(2)
      // Only the voice is told: Conduit sends nothing on a guess.
      expect(asked).toEqual([])
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it when the request was handed over', async () => {
    const asked: string[] = []
    const root = await start(text => void asked.push(text))
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.call('call-1', 'Create an Obsidian note for the project with the dimensions.')
      for (let i = 0; i < 6; i++) await settle()
      await mode.model("Got it, I'll create it.")
      await quietFor(10_000)
      expect(asked).toHaveLength(1)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })

  it('is told of a correction said right after the request went', async () => {
    const root = await start()
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.call('call-1', 'Create an Obsidian note for the project with the dimensions.')
      await mode.model('On it.')
      await mode.user('Make it forty centimetres high.')
      await mode.model("Got it, I'll update it. Anything else?")
      await quietFor(10_000)
      expect(notes(mode)).toBe(1)
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it once the user called the request off', async () => {
    const root = await start()
    try {
      await mode.user('Create an Obsidian note for the project with the dimensions.')
      await mode.model("Got it, I'll create it.")
      await mode.user('Never mind.')
      await quietFor(10_000)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })

  it('hears nothing of it for ordinary talk', async () => {
    const root = await start()
    try {
      await mode.user('How tall is the Eiffel Tower?')
      await mode.model('About three hundred and thirty metres.')
      await mode.user('Tell me a joke.')
      await mode.model("Why did the scarecrow win a prize? He was outstanding in his field.")
      await quietFor(10_000)
      expect(notes(mode)).toBe(0)
    } finally {
      act(() => root.unmount())
    }
  })
})

describe('the instructions of the modes that acknowledge first', () => {
  it('say that only a call starts work, once, beside the other modes\' own wording', async () => {
    const { instructions } = await import('../src/renderer/src/state/geminiLive')
    const { instructions: grok } = await import('../src/renderer/src/state/grokLive')
    const { WORK_CLAIMS_RULE } = await import('../src/renderer/src/state/liveCall')
    expect(instructions({}).split(WORK_CLAIMS_RULE)).toHaveLength(2)
    expect(WORK_CLAIMS_RULE).toContain("Never say anything was started, created, changed, saved, sent or done unless a tool's result")
    const other = grok({ now: new Date(0), timeZone: 'UTC' } as never)
    expect(other).not.toContain(WORK_CLAIMS_RULE)
    expect(other).toContain("unless a tool's result said so")
  })
})

describe('a reply the user cut into, and what else reaches the voice meanwhile', () => {
  const mount = async (component: string, extra: Record<string, unknown> = {}) => {
    const path = `../src/renderer/src/components/${component}.tsx`
    const mod = (await import(/* @vite-ignore */ path)) as Record<string, (props: unknown) => null>
    const root = createRoot(document.createElement('div'))
    let props: Record<string, unknown> = { profile: 'default', chatId: 'c1', liveId: 's', items: [], onSay: () => {}, running: false, turnsDone: 0, lastReply: '', readableReply: '', lastFailure: null, onEnd: () => {}, requestChatId: 'c1', ...extra }
    const draw = (next: Record<string, unknown> = {}) => {
      props = { ...props, ...next }
      act(() => root.render(createElement(mod[component]! as never, props)))
    }
    draw()
    for (let i = 0; i < 6; i++) await settle()
    return { root, draw }
  }
  const mode = (name: string) => MODES.find(each => each.name === name)!

  it('Gemini: a claim the user talked over still counts', async () => {
    const { root } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    await gemini.user('Create a note with the dimensions.')
    await hear(frame({ serverContent: { outputTranscription: { text: "I've created the note. It has the" } } }, 'live-1'))
    await hear(frame({ serverContent: { interrupted: true } }, 'live-1'))
    await hear(frame({ serverContent: { turnComplete: true } }, 'live-1'))
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it('Grok: a claim the user talked over still counts', async () => {
    const { root } = await mount('GrokLiveCall')
    const grok = mode('Grok')
    await grok.up()
    await grok.user('Create a note with the dimensions.')
    await hear(frame({ type: 'response.created' }, 'live-1'))
    await hear(frame({ type: 'response.output_audio_transcript.delta', delta: "I've created the note. It has the" }, 'live-1'))
    await hear(frame({ type: 'input_audio_buffer.speech_started' }, 'live-1'))
    await hear(frame({ type: 'response.done' }, 'live-1'))
    await hear(frame({ type: 'input_audio_buffer.speech_stopped' }, 'live-1'))
    await quietFor(10_000)
    expect(notes(grok)).toBe(1)
    act(() => root.unmount())
  })

  it("Gemini: a picture shown meanwhile doesn't lose the claim", async () => {
    const { root, draw } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    await gemini.user('Create a note with the dimensions.')
    await gemini.model("I've created the note.")
    draw({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await quietFor(3000)
    expect(given(gemini)).toContain('picture')
    expect(notes(gemini)).toBe(0)
    await gemini.model('I see it.')
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it('Gemini: a picture nobody answered hides no later claim', async () => {
    const { root, draw } = await mount('GeminiLiveCall')
    const gemini = mode('Gemini')
    await gemini.up()
    draw({ pictureNote: { id: 1, kind: 'picture', change: 'shown', frame: null } })
    await quietFor(3000)
    expect(given(gemini)).toContain('picture')
    await gemini.user('Create a note with the dimensions.')
    await gemini.model("I've created the note.")
    await quietFor(10_000)
    expect(notes(gemini)).toBe(1)
    act(() => root.unmount())
  })

  it("GPT-Live: a chat lookup isn't the work, and a note the peer refused goes again", async () => {
    const { root } = await mount('GptLiveCall')
    const live = mode('GPT-Live')
    await live.up()
    await live.user('Create a note with the dimensions.')
    await live.model("I've created the note.")
    await gpt({ type: 'delegation.created', item: { type: 'delegation', target: 'client', id: 'd1', content: [{ type: 'input_text', text: 'Find chat: the dimensions' }] } })
    const channel = gptChannels[0]!
    const send = channel.send
    let refused = 0
    channel.send = text => {
      if (!text.includes('nothing has run')) return send(text)
      refused += 1
      throw new Error('closed')
    }
    await quietFor(20_000)
    expect(refused).toBe(1)
    channel.send = send
    await quietFor(10_000)
    expect(notes(live)).toBe(1)
    act(() => root.unmount())
  })
})
