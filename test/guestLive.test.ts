// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useFrontDialog } from '../src/renderer/src/state/dialogs'
import { CHECK_IN_MS, CONNECT_MS, DROP_MS, HANG_UP_MS, GuestLiveCall, HeardWords, LATE_WORDS_MS, NO_WORDS_MS } from '../src/renderer/src/state/guestLive'
import { callUsageLine, guestsClient, liveProblem, parseGuest } from '../src/renderer/src/state/guests'
import type { GuestLiveOver } from '../src/shared/guestTypes'

const MARKER = 'b'.repeat(64)

class FakePeer extends EventTarget {
  connectionState = 'new'
  iceGatheringState = 'complete'
  localDescription: { sdp: string } | null = null
  remote: unknown = null
  closed = false
  channel: { onmessage: ((e: { data: string }) => void) | null; send: ReturnType<typeof vi.fn> } = { onmessage: null, send: vi.fn() }
  onconnectionstatechange: (() => void) | null = null
  ontrack: ((e: unknown) => void) | null = null
  addTrack = vi.fn()
  createDataChannel = vi.fn(() => this.channel)
  createOffer = async () => ({ type: 'offer', sdp: 'v=0 offer' })
  setLocalDescription = async (d: { sdp: string }) => { this.localDescription = d }
  setRemoteDescription = async (d: unknown) => { this.remote = d }
  close = () => { this.closed = true }
  become(state: string) {
    this.connectionState = state
    this.onconnectionstatechange?.()
    if (state === 'connected') this.channel.onmessage?.({ data: JSON.stringify({ type: 'session.started', session: { id: 's' } }) })
  }
}

function setup(over: Record<string, unknown> = {}) {
  const track = { enabled: true, stop: vi.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream
  const peer = new FakePeer()
  let ended!: (over: GuestLiveOver) => void
  const api = {
    classicGrant: vi.fn(async () => ({ ok: true as const, value: MARKER })),
    liveStart: vi.fn(async () => ({ ok: true as const, value: 'v=0 answer' })),
    liveOn: vi.fn(async () => ({ ok: true as const, value: undefined })),
    liveEnd: vi.fn(async () => ({ ok: true as const, value: undefined })),
    onLiveOver: vi.fn((listener: typeof ended) => { ended = listener; return () => undefined }),
    ...over
  }
  const audio = { autoplay: false, srcObject: null as unknown, play: vi.fn(async () => undefined), pause: vi.fn() }
  const request = vi.fn(async () => true)
  const phases: string[] = []
  const microphone = vi.fn(async () => stream)
  const call = new GuestLiveCall({ api: api as never, owner: 'one', bot: 'furina', request, microphone,
    peer: () => peer as unknown as RTCPeerConnection, speaker: () => audio as unknown as HTMLAudioElement,
    onPhase: (phase, reason) => phases.push(reason ? `${phase}:${reason}` : phase) })
  const say = (event: Record<string, unknown>) => peer.channel.onmessage?.({ data: JSON.stringify(event) })
  return { call, api, peer, track, audio, request, phases, microphone, say, ended: (o: Partial<GuestLiveOver>) => ended({ owner: 'one', call: call.id, reason: 'revoked', ...o }) }
}

const heard = (delta: string) => ({ type: 'session.input_transcript.delta', delta })
const delegation = (id: string) => ({ type: 'session.delegation.created', delegation: { id, target: 'client' } })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('guest Live call', () => {
  it('sends only an offer, hands the guest\'s words over once and never writes to OpenAI', async () => {
    const f = setup()
    await f.call.start()
    expect(f.api.liveStart).toHaveBeenCalledExactlyOnceWith('one', f.call.id, 'furina', MARKER, 'v=0 offer')
    expect(f.peer.remote).toEqual({ type: 'answer', sdp: 'v=0 answer' })
    f.peer.become('connected')
    expect(f.phases).toEqual(['connecting', 'on'])
    f.say(heard('When is'))
    f.say(delegation('item_1'))
    f.say(delegation('item_1'))
    f.say(heard(' dinner?')) // the transcript runs behind the voice
    await vi.advanceTimersByTimeAsync(LATE_WORDS_MS)
    expect(f.request).toHaveBeenCalledExactlyOnceWith('When is dinner?', MARKER, f.call.id, 'item_1')
    f.say(heard('And lunch?'))
    f.say(delegation('item_2'))
    await vi.advanceTimersByTimeAsync(LATE_WORDS_MS)
    expect(f.request).toHaveBeenLastCalledWith('And lunch?', MARKER, f.call.id, 'item_2')
    expect(f.peer.channel.send).not.toHaveBeenCalled()
    f.call.end()
    expect(f.api.liveEnd).toHaveBeenCalledExactlyOnceWith('one', f.call.id)
  })

  it('a handover nobody said anything for sends nothing', async () => {
    const f = setup()
    await f.call.start()
    f.say(delegation('item_1'))
    await vi.advanceTimersByTimeAsync(NO_WORDS_MS + 2 * LATE_WORDS_MS)
    f.say(heard('Later words'))
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.request).not.toHaveBeenCalled()
    f.call.end()
  })

  it.each([['the host ends it', (f: ReturnType<typeof setup>) => f.ended({}), 'over:revoked', 0],
    ['the guest hangs up', (f: ReturnType<typeof setup>) => f.call.end(), 'over:hung_up', 1],
    ['the connection fails', (f: ReturnType<typeof setup>) => f.peer.become('failed'), 'over:lost', 1]] as const)(
    'cuts the microphone and the sound at once when %s', async (_name, stop, last, told) => {
      const f = setup()
      await f.call.start()
      f.peer.become('connected')
      f.peer.ontrack?.({ streams: [{}], track: {} })
      expect(f.audio.srcObject).not.toBeNull()
      f.say(heard('Delete it'))
      f.say(delegation('item_1'))
      stop(f)
      expect(f.phases.at(-1)).toBe(last)
      expect(f.track.stop).toHaveBeenCalledOnce()
      expect(f.audio.pause).toHaveBeenCalledOnce()
      expect(f.audio.srcObject).toBeNull()
      expect(f.peer.closed).toBe(true)
      await vi.advanceTimersByTimeAsync(CHECK_IN_MS * 2)
      expect(f.request).not.toHaveBeenCalled()
      expect(f.api.liveOn).not.toHaveBeenCalled()
      expect(f.api.liveEnd).toHaveBeenCalledTimes(told)
    })

  it('another call\'s or another owner\'s end leaves this one', async () => {
    const f = setup()
    await f.call.start()
    f.ended({ call: 'other-call' })
    f.ended({ owner: 'two' })
    expect(f.phases).toEqual(['connecting'])
    f.call.end()
  })

  it('checks in, and a refusal ends the call while a lost answer doesn\'t', async () => {
    const answers = [{ ok: false, code: 'unreachable' }, { ok: true, value: undefined }, { ok: false, code: 'call_ended' }]
    const f = setup({ liveOn: vi.fn(async () => answers.shift()) })
    await f.call.start()
    f.peer.become('connected')
    await vi.advanceTimersByTimeAsync(CHECK_IN_MS * 2)
    expect(f.phases).toEqual(['connecting', 'on'])
    await vi.advanceTimersByTimeAsync(CHECK_IN_MS)
    expect(f.phases.at(-1)).toBe('over:lost')
  })

  it('never opens the microphone without access, and tells a silent host to end', async () => {
    const refused = setup({ classicGrant: vi.fn(async () => ({ ok: false, code: 'not_yours' })) })
    await refused.call.start()
    expect(refused.microphone).not.toHaveBeenCalled()
    expect(refused.phases.at(-1)).toBe('over:not_yours')
    const off = setup({ liveStart: vi.fn(async () => ({ ok: false, code: 'live_off' })) })
    await off.call.start()
    expect(off.phases.at(-1)).toBe('over:live_off')
    expect(off.track.stop).toHaveBeenCalled()
    expect(off.api.liveEnd).not.toHaveBeenCalled()
    const silent = setup({ liveStart: vi.fn(async () => ({ ok: false, code: 'unreachable' })) })
    await silent.call.start()
    expect(silent.api.liveEnd).toHaveBeenCalledOnce()
  })

  it('hanging up while the host answers releases everything and ends the call it made', async () => {
    let answer!: (value: unknown) => void
    const f = setup({ liveStart: vi.fn(() => new Promise(resolve => { answer = resolve })) })
    const starting = f.call.start()
    await vi.advanceTimersByTimeAsync(0)
    f.call.end()
    answer({ ok: true, value: 'v=0 answer' })
    await starting
    expect(f.peer.remote).toBeNull()
    // Again once the start is through: the first may have come before the call existed there.
    expect(f.api.liveEnd).toHaveBeenCalledTimes(2)
    expect(f.track.stop).toHaveBeenCalled()
  })

  it("isn't on until OpenAI's events come in, and gives up without them", async () => {
    const f = setup()
    await f.call.start()
    f.peer.connectionState = 'connected'
    f.peer.onconnectionstatechange?.()
    expect(f.phases).toEqual(['connecting'])
    await vi.advanceTimersByTimeAsync(CONNECT_MS)
    expect(f.phases.at(-1)).toBe('over:live_failed')
    expect(f.api.liveEnd).toHaveBeenCalledOnce()
  })

  it('says what was asked is in the chat only once it was taken', async () => {
    const f = setup()
    const sent: boolean[] = []
    const options = (f.call as unknown as { options: { onPhase: (phase: string, reason: string | null, sent: boolean) => void } }).options
    options.onPhase = (_phase, _reason, asked) => { sent.push(asked) }
    let taken!: (ok: boolean) => void
    f.request.mockResolvedValueOnce(false).mockImplementationOnce(() => new Promise<boolean>(resolve => { taken = resolve }))
    await f.call.start()
    f.peer.become('connected')
    for (const [words, item] of [['When is dinner?', 'item_1'], ['And lunch?', 'item_2']]) {
      f.say({ type: 'session.input_transcript.delta', delta: words })
      f.say({ type: 'session.delegation.created', delegation: { id: item, target: 'client' } })
      await vi.advanceTimersByTimeAsync(LATE_WORDS_MS)
    }
    expect(f.request).toHaveBeenCalledTimes(2)
    f.call.end()
    expect(sent.at(-1)).toBe(false) // the first was refused, the second isn't answered yet
    taken(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.at(-1)).toBe(true)
  })

  it.each([
    [['Hang up.'], true], [['Okay, hang up please.'], true], [['Goodbye!'], true], [['Hang', ' up'], true],
    [["Don't hang up, check the weather."], false], [['Hang up the laundry reminder.'], false], [['He said "hang up".'], false]
  ] as [string[], boolean][])('ends on %j: %s, and never hands a hang-up over', async (said, ends) => {
    for (const handedOver of [true, false]) {
      const f = setup()
      await f.call.start()
      f.peer.become('connected')
      f.say({ type: 'session.input_transcript.delta', delta: 'How are you?' })
      f.say({ type: 'session.output_transcript.delta', delta: 'Fine, thanks.' })
      await vi.advanceTimersByTimeAsync(5000)
      for (const delta of said) f.say({ type: 'session.input_transcript.delta', delta })
      if (handedOver) f.say({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } })
      await vi.advanceTimersByTimeAsync(HANG_UP_MS + LATE_WORDS_MS)
      expect(f.phases.at(-1)).toBe(ends ? 'over:hung_up' : 'on')
      expect(f.api.liveEnd).toHaveBeenCalledTimes(ends ? 1 : 0)
      if (handedOver && !ends) expect(f.request).toHaveBeenCalledExactlyOnceWith(said.join(''), MARKER, f.call.id, 'item_1')
      else expect(f.request).not.toHaveBeenCalled()
      f.call.end()
    }
  })

  it('hangs up right after a request was handed over', async () => {
    const f = setup()
    await f.call.start()
    f.peer.become('connected')
    f.say({ type: 'session.input_transcript.delta', delta: "What's the weather?" })
    f.say({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } })
    await vi.advanceTimersByTimeAsync(LATE_WORDS_MS)
    f.say({ type: 'session.input_transcript.delta', delta: 'hang up' })
    f.say({ type: 'session.delegation.created', delegation: { id: 'item_2', target: 'client' } })
    await vi.advanceTimersByTimeAsync(HANG_UP_MS + LATE_WORDS_MS)
    expect(f.phases.at(-1)).toBe('over:hung_up')
    expect(f.request).toHaveBeenCalledExactlyOnceWith("What's the weather?", MARKER, f.call.id, 'item_1')
  })

  it('hangs up on "hang up" said straight after a question, and sends nothing', async () => {
    const f = setup()
    await f.call.start()
    f.peer.become('connected')
    f.say(heard("What's the weather?"))
    f.say(heard('Hang up.'))
    f.say(delegation('item_1'))
    await vi.advanceTimersByTimeAsync(HANG_UP_MS + LATE_WORDS_MS)
    expect(f.phases.at(-1)).toBe('over:hung_up')
    expect(f.request).not.toHaveBeenCalled()
  })

  it('leaves no timer behind when it ends while finding the network, or after a taken-back hang-up', async () => {
    const f = setup()
    f.peer.iceGatheringState = 'gathering'
    const starting = f.call.start()
    await vi.advanceTimersByTimeAsync(100)
    expect(vi.getTimerCount()).toBe(1)
    f.call.end()
    await starting
    expect(vi.getTimerCount()).toBe(0)
    expect(f.api.liveStart).not.toHaveBeenCalled()

    const g = setup()
    await g.call.start()
    g.peer.become('connected')
    const before = vi.getTimerCount()
    for (const words of ['Hang up', ' the laundry', ' and hang', ' up the coat']) g.say(heard(words))
    expect(vi.getTimerCount()).toBe(before)
    expect((g.call as unknown as { timers: Set<unknown> }).timers.size).toBe(before)
    g.call.end()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('never takes the end of a talked-over sentence for a hang-up', async () => {
    const f = setup()
    await f.call.start()
    f.peer.become('connected')
    f.say({ type: 'session.input_transcript.delta', delta: "Don't" })
    f.say({ type: 'session.output_transcript.delta', delta: 'Shall I read it all out?' })
    await vi.advanceTimersByTimeAsync(4000)
    f.say({ type: 'session.input_transcript.delta', delta: ' hang up' })
    await vi.advanceTimersByTimeAsync(HANG_UP_MS + LATE_WORDS_MS)
    expect(f.phases.at(-1)).toBe('on')
    f.call.end()
  })

  it('waits for the rest of what sounds like a hang-up', async () => {
    const f = setup()
    await f.call.start()
    f.peer.become('connected')
    f.say({ type: 'session.input_transcript.delta', delta: 'Hang up' })
    f.say({ type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } })
    await vi.advanceTimersByTimeAsync(1500)
    f.say({ type: 'session.input_transcript.delta', delta: ' the laundry' })
    await vi.advanceTimersByTimeAsync(HANG_UP_MS + LATE_WORDS_MS)
    expect(f.phases.at(-1)).toBe('on')
    expect(f.request).toHaveBeenCalledExactlyOnceWith('Hang up the laundry', MARKER, f.call.id, 'item_1')
    f.call.end()
  })

  it('ends when OpenAI refuses to start it', async () => {
    const f = setup()
    await f.call.start()
    f.say({ type: 'error', error: { message: 'no' } })
    expect(f.phases.at(-1)).toBe('over:live_failed')
  })

  it('has one check-in out at a time', async () => {
    let answer!: (value: unknown) => void
    const f = setup({ liveOn: vi.fn(() => new Promise(resolve => { answer = resolve })) })
    await f.call.start()
    f.peer.become('connected')
    await vi.advanceTimersByTimeAsync(CHECK_IN_MS * 4)
    expect(f.api.liveOn).toHaveBeenCalledOnce()
    answer({ ok: false, code: 'unreachable' })
    await vi.advanceTimersByTimeAsync(CHECK_IN_MS)
    expect(f.api.liveOn).toHaveBeenCalledTimes(2)
    f.call.end()
  })

  it('ends a call the host answered for in a way this computer cannot use', async () => {
    const f = setup({ liveStart: vi.fn(async () => ({ ok: false, code: 'live_failed' })) })
    await f.call.start()
    expect(f.api.liveEnd).toHaveBeenCalledOnce()
  })

  it('mutes, follows standby and gives a dropped connection a moment', async () => {
    const f = setup()
    await f.call.start()
    f.peer.become('connected')
    f.call.mute(true)
    expect(f.track.enabled).toBe(false)
    f.say({ type: 'session.paused' })
    f.say({ type: 'session.resumed' })
    expect(f.phases.slice(-2)).toEqual(['standby', 'on'])
    f.peer.become('disconnected')
    await vi.advanceTimersByTimeAsync(DROP_MS - 1)
    f.peer.become('connected')
    await vi.advanceTimersByTimeAsync(DROP_MS)
    expect(f.phases.at(-1)).toBe('on')
    f.peer.become('disconnected')
    await vi.advanceTimersByTimeAsync(DROP_MS)
    expect(f.phases.at(-1)).toBe('over:lost')
  })

  it('hands over the last thing asked, with what the voice asked back about', () => {
    const words = new HeardWords()
    words.heard('Tell me', 0)
    words.heard(' a joke', 500)
    words.spoke('Two muffins sat in an oven.')
    words.heard('When is', 9000)
    words.spoke('It')
    words.heard(' dinner?', 10_000) // the voice cut in: still one question
    expect(words.take()).toBe('When is dinner?')
    expect(words.any).toBe(false)
    words.heard('Dinner is late', 20_000)
    words.spoke('Shall I ask them?')
    words.heard('Yes', 25_000)
    expect(words.take()).toBe('Dinner is late\nYes')
    words.heard('Book a table', 30_000)
    words.heard(' ', 31_000)
    words.heard('And a taxi', 32_500) // a pause with no word from the voice: two things, not one run together
    words.spoke('For how many?')
    words.heard('Two', 33_000) // answered at once
    expect(words.take()).toBe('Book a table\nAnd a taxi\nTwo')
    words.heard('When is', 60_000)
    words.spoke('For how many?')
    words.heard(' dinner?', 61_000) // a question cut in: still one question
    expect(words.take()).toBe('When is dinner?')
    words.heard('Hi', 70_000)
    words.spoke('Hello.')
    words.heard('Check the weather', 71_500) // small talk the voice answered stays out
    expect(words.take()).toBe('Check the weather')
    words.heard('Book a table.', 74_000)
    words.heard('And a taxi.', 74_300) // said at once: a sentence ended, and another started
    expect(words.take()).toBe('Book a table.\nAnd a taxi.')
    words.heard('Hang', 76_000)
    words.heard(' up', 78_500) // far apart in silence: not one hang-up
    expect(words.hangUp).toBe(false)
    words.take()
    words.heard('x'.repeat(33_000), 80_000)
    expect(words.take()).toHaveLength(32_000)
  })
})

describe('guest Live bar and owner settings', () => {
  it('asks before it calls, and hangs up when the chat closes', async () => {
    vi.useRealTimers()
    const f = setup()
    vi.stubGlobal('conduit', { guest: f.api })
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return f.peer } })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: f.microphone } })
    const path = '../src/renderer/src/components/guest/GuestLiveBar.tsx'
    const { GuestLiveBar, liveOverText } = await import(/* @vite-ignore */ path)
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(GuestLiveBar, { owner: 'one', bot: 'furina', botName: 'Furina', request: f.request, close: vi.fn() })))
    expect(host.textContent).toContain('OpenAI hears you')
    expect(host.textContent).toContain('your host can read')
    expect(f.api.classicGrant).not.toHaveBeenCalled()
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Call')!.click())
    await settle()
    expect(f.api.liveStart).toHaveBeenCalledOnce()
    await act(async () => root.unmount())
    expect(f.track.stop).toHaveBeenCalled()
    expect(f.api.liveEnd).toHaveBeenCalledOnce()
    expect(liveOverText('hung_up', false)).toBe('The call ended.')
    expect(liveOverText('lost', true)).toContain('in the chat')
    expect(liveOverText('access_changed', true)).toContain('access to this agent changed')
  })

  it('turns Live calls on only after the cost is agreed to, and shows what the host has when an answer is lost', async () => {
    vi.useRealTimers()
    const off = { enabled: false, available: true, reason: null }
    let now = off
    const client = {
      live: vi.fn(async () => new Map([['furina', now]])),
      setLive: vi.fn(async () => { now = { ...off, enabled: true }; throw new Error('timed out') })
    }
    const path = '../src/renderer/src/components/OwnerGuests.tsx'
    const { GuestLiveSwitch } = await import(/* @vite-ignore */ path)
    const host = document.createElement('div')
    const root = createRoot(host)
    await act(async () => root.render(createElement(GuestLiveSwitch, { bot: { id: 'furina', name: 'Furina' }, client, disabled: false })))
    await settle()
    const dialog = renderHook(useFrontDialog, undefined)
    const flip = async (ok: boolean) => {
      await act(async () => host.querySelector<HTMLInputElement>('input[role=switch]')!.click())
      const front = dialog.result() as unknown as { body: string[]; settle: (ok: boolean) => void }
      expect(front.body.join(' ')).toContain('$0.05 a minute')
      expect(front.body.join(' ')).toContain('under 18')
      await act(async () => front.settle(ok))
      await settle()
    }
    await flip(false)
    expect(client.setLive).not.toHaveBeenCalled()
    await flip(true)
    expect(client.setLive).toHaveBeenCalledExactlyOnceWith('furina', true)
    expect(host.querySelector<HTMLInputElement>('input[role=switch]')!.checked).toBe(true)
    // Neither the change nor the look after it got through: it says nobody knows.
    client.live.mockRejectedValueOnce(new Error('offline'))
    client.setLive.mockRejectedValueOnce(new Error('offline'))
    await act(async () => host.querySelector<HTMLInputElement>('input[role=switch]')!.click())
    await settle()
    expect(host.textContent).toContain("We don't know if this changed.")
    await act(async () => root.unmount())
  })

  it('reads the setting and cost, and hides both on an older plugin', async () => {
    const http = vi.fn(async (method: string, path: string, body?: unknown) => method === 'POST'
      ? { ok: true, bot: 'furina', enabled: true, available: true, reason: null, body, path }
      : { bots: { furina: { enabled: false, available: false, reason: 'no_key' } } })
    const client = guestsClient(http as never)
    const setting = (await client.live(['furina']))!.get('furina')!
    expect(liveProblem(setting)).toContain('OpenAI API key')
    expect(await client.setLive('furina', true)).toEqual({ enabled: true, available: true, reason: null })
    expect(http).toHaveBeenLastCalledWith('POST', '/api/plugins/conduit_push/guests/live', { bot: 'furina', enabled: true }, undefined)
    expect(await guestsClient((async () => { throw new Error('not found') }) as never).live(['furina'])).toBeNull()
    const row = { id: 'g1', name: 'Ayaka', mode: 'shared', bots: ['furina'], usage: { today: {}, month: { turns: 3, call_seconds: 600, call_cost_usd: 0.5 } } }
    expect(callUsageLine(parseGuest(row)!)).toBe('10 min on Live calls this month, at most $0.50')
    expect(callUsageLine(parseGuest({ ...row, usage: { month: { turns: 3 } } })!)).toBeNull()
    expect(callUsageLine(parseGuest({ ...row, usage: { month: { turns: 3, call_seconds: 600 } } })!)).toBe('10 min on Live calls this month')
  })
})
