// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { spokenBrief } from '../src/renderer/src/state/callBrief'
import { lastFailureOf, settledReplyOf } from '../src/renderer/src/state/transcriptReads'
import { addPendingUser, applyEvent } from '../src/renderer/src/state/transcript'
import { ClassicCall, FakeHermes, Speaker, fakeMic, now } from './classicCallRig'

const seam = vi.hoisted(() => ({ mic: null as unknown, output: 'hermes', speak: async (_text: string): Promise<string> => '', here: [] as string[] }))
vi.mock('../src/renderer/src/state/useRecorder', () => ({ useRecorder: () => seam.mic }))
vi.mock('../src/renderer/src/state/dictationVocabulary', () => ({ vocabularyReady: async () => {}, applyCorrections: (text: string) => text }))
vi.mock('../src/renderer/src/state/speechOutput', () => ({ speechOutput: () => seam.output }))
vi.mock('../src/renderer/src/state/voice', async original => ({ ...await original<object>(), speak: (text: string) => seam.speak(text) }))
vi.mock('../src/renderer/src/state/speechServerSpeech', async original => ({
  ...await original<object>(),
  speakHere: (words: string) => {
    seam.here.push(words)
    return { stop: () => {}, done: new Promise<void>(resolve => setTimeout(resolve, 1000)) }
  }
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const REPLY = [
  'The backup ran at two this morning.',
  'It copied every folder you listed.',
  'One file was locked, so it was skipped.',
  'The rest took eleven minutes in all.',
  'The disk still has plenty of room.',
  'I set it to run again tonight.',
  'You can change the hour whenever you like.',
  'Tell me if you want the locked file retried.'
].join(' ')

let VoiceCall: (props: Record<string, unknown>) => null
let hermes: FakeHermes
let speaker: Speaker
let call: ClassicCall
let mic: ReturnType<typeof fakeMic>
beforeAll(async () => {
  const component = '../src/renderer/src/components/VoiceCall.tsx'
  ;({ VoiceCall } = (await import(/* @vite-ignore */ component)) as { VoiceCall: typeof VoiceCall })
})
const start = async (over: Record<string, unknown> = {}) => {
  call = new ClassicCall(VoiceCall, mic, settledReplyOf, lastFailureOf, over)
  call.draw()
  await call.wait(100)
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  hermes = new FakeHermes()
  speaker = new Speaker(hermes)
  seam.mic = mic = fakeMic()
  seam.output = 'hermes'
  seam.speak = hermes.speak
  seam.here = []
  ;(window as unknown as { conduit: unknown }).conduit = hermes.bridge
})
afterEach(() => {
  call.close()
  expect(hermes.listening).toBe(0)
  expect(hermes.sockets.every(socket => socket.gone)).toBe(true)
  expect(speaker.contexts.every(context => context.closed)).toBe(true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('starts speaking while the reply is still being written, and says all of it once in order', async () => {
  await start()
  await call.say('how did the backup go?')
  const began = now()
  await call.write(REPLY)
  const ended = now()
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  const first = speaker.heard[0]!.from
  expect(first - began).toBeLessThan(1000)
  expect(speaker.words).toBe(REPLY)
  expect(first).toBeLessThan(ended)
  expect(hermes.recordings).toEqual([])
  expect(hermes.sockets.map(socket => socket.query)).toEqual([{ profile: 'furina' }])
  // One voice at a time.
  speaker.heard.slice(1).forEach((piece, i) => expect(piece.from).toBeGreaterThanOrEqual(speaker.heard[i]!.to - 1))
  expect(call.status).toBe('Listening')
})

it('says what Hermes tells before using a tool as it comes, never its thinking or the tool, then the answer', async () => {
  await start()
  await call.say('is the disk full?')
  call.event('reasoning.delta', { text: 'The user wants the disk. Secret plan.' })
  await call.wait(1000)
  await call.write('Let me check the disk for you.')
  call.event('message.interim', { text: 'Let me check the disk for you.', already_streamed: true })
  call.event('tool.start', { tool_id: 't1', name: 'terminal', context: 'df -h' })
  await call.wait(4000)
  // Heard while the tool runs, then the call waits on the turn again.
  expect(speaker.words).toBe('Let me check the disk for you.')
  expect(call.status).toBe('Thinking…')
  call.event('tool.complete', { tool_id: 't1', name: 'terminal', result: 'Use 63%' })
  call.event('reasoning.delta', { text: 'More private thoughts.' })
  await call.write('No, it is a bit over half full. You have room for a year of backups.')
  call.event('message.complete', { text: 'No, it is a bit over half full. You have room for a year of backups.', status: 'complete' })
  await call.wait(20_000)
  expect(speaker.words).toBe('Let me check the disk for you. No, it is a bit over half full. You have room for a year of backups.')
  expect(hermes.recordings).toEqual([])
  expect(hermes.sockets.flatMap(socket => socket.received).join(' ')).not.toMatch(/Secret|private|df -h|63%/)
  expect(call.status).toBe('Listening')
})

it("says words that came whole on the way, and a final reply that only repeats them isn't said again", async () => {
  await start()
  await call.say('start the build')
  call.event('message.interim', { text: 'The build is running now.' })
  call.event('tool.start', { tool_id: 't1', name: 'terminal' })
  await call.wait(3000)
  call.event('message.complete', { text: 'The build is running now.', status: 'complete' })
  await call.wait(10_000)
  expect(speaker.words).toBe('The build is running now.')
  expect(call.status).toBe('Listening')
})

it.each(['no route', 'fallback', 'empty', 'silent'] as const)("keeps the single recording when Hermes can't stream (%s)", async mode => {
  hermes.mode = mode
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY)
  expect(speaker.heard).toEqual([])
  expect(hermes.recordings).toEqual([])
  const ended = now()
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(60_000)
  expect(hermes.recordings.map(r => r.text)).toEqual([REPLY])
  expect(speaker.heard.map(piece => piece.how)).toEqual(['recording'])
  expect(speaker.words).toBe(REPLY)
  expect(speaker.heard[0]!.from).toBeGreaterThan(ended)
  expect(call.problem).toBeNull()
  expect(call.status).toBe('Listening')
})

it('asks for the answer alone in one recording when Hermes refused to stream what came before a tool', async () => {
  hermes.mode = 'fallback'
  await start()
  await call.say('is the disk full?')
  await call.write('Let me check the disk for you.')
  call.event('tool.start', { tool_id: 't1', name: 'terminal' })
  await call.wait(3000)
  await call.write('No, it is a bit over half full.')
  call.event('message.complete', { text: 'No, it is a bit over half full.', status: 'complete' })
  await call.wait(20_000)
  expect(hermes.recordings.map(r => r.text)).toEqual(['No, it is a bit over half full.'])
  expect(speaker.words).toBe('No, it is a bit over half full.')
})

it.each(['drops', 'asks for the recording'])('says why when Hermes %s after some was heard, without saying any of it again, and the next turn speaks', async how => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, 120))
  await call.wait(400)
  expect(speaker.heard.length).toBeGreaterThan(0)
  if (how === 'drops') hermes.sockets[0]!.drop()
  else hermes.sockets[0]!.tell({ type: 'fallback', error: 'Out of voices.' })
  await call.write(REPLY.slice(120))
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(hermes.recordings).toEqual([])
  expect(new Set(speaker.heard.map(piece => piece.words)).size).toBe(speaker.heard.length)
  expect(REPLY.startsWith(speaker.words)).toBe(true)
  expect(call.problem).toContain(how === 'drops' ? 'Lost the connection to Hermes speech.' : 'Out of voices.')
  expect(call.status).toBe('Listening')
  const heard = speaker.heard.length
  await call.say('and the locked file?')
  await call.write('I retried it and it went through.')
  call.event('message.complete', { text: 'I retried it and it went through.', status: 'complete' })
  await call.wait(5000)
  expect(speaker.heard.slice(heard).map(piece => piece.words)).toEqual(['I retried it and it went through.'])
  expect(call.problem).toBeNull()
})

it.each(['at once', 'late'])('Interrupt over a reply still being written stops the sound and the turn, listens, and answers only the new words (drawn %s)', async drawn => {
  await start(drawn === 'late' ? {
    // The new words' row is only drawn once the send is on its way, while the stopped turn still writes.
    onSay: (words: string) => {
      if (!call.chat.items.length) call.chat = addPendingUser(call.chat, words)
      return null
    }
  } : {})
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, 150))
  expect(call.status).toBe('Speaking')
  await call.press('Interrupt')
  const cut = now()
  expect(call.stops).toBe(1)
  expect(call.status).toBe('Listening')
  // Words of the stopped turn still on their way, then its end after the new words were sent.
  await call.write(REPLY.slice(150, 200))
  const count = speaker.heard.length
  await call.ask('just the errors')
  await call.write(REPLY.slice(200, 240))
  if (drawn === 'late') call.chat = addPendingUser(call.chat, 'just the errors')
  call.event('message.complete', { text: REPLY.slice(0, 240), status: 'interrupted' })
  await call.wait(3000)
  expect(speaker.heard).toHaveLength(count)
  expect(Math.max(...speaker.heard.map(piece => piece.to))).toBeLessThanOrEqual(cut)
  expect(call.status).toBe('Thinking…')
  call.event('message.start')
  await call.write('One file was locked, nothing else.')
  call.event('message.complete', { text: 'One file was locked, nothing else.', status: 'complete' })
  await call.wait(5000)
  expect(speaker.heard.slice(count).map(piece => piece.words)).toEqual(['One file was locked, nothing else.'])
  expect(hermes.recordings).toEqual([])
  expect(call.status).toBe('Listening')
})

it('Interrupt over what Hermes says before a tool only stops those words: the work goes on and its answer is said', async () => {
  await start()
  await call.say('is the disk full?')
  const said = 'Let me check the disk for you, which can take a good while on this machine.'
  await call.write(said)
  call.event('tool.start', { tool_id: 't1', name: 'terminal' })
  await call.wait(800)
  expect(call.status).toBe('Speaking')
  await call.press('Interrupt')
  expect(call.stops).toBe(0)
  expect(call.status).toBe('Thinking…')
  await call.wait(2000)
  await call.write('No, it is a bit over half full.')
  call.event('message.complete', { text: 'No, it is a bit over half full.', status: 'complete' })
  await call.wait(5000)
  expect(speaker.heard.map(piece => piece.words)).toEqual([said, 'No, it is a bit over half full.'])
  expect(speaker.heard[0]!.to - speaker.heard[0]!.from).toBeLessThan(1500)
})

it('muting the microphone lets the reply go on, and the call stays muted after it', async () => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, 150))
  await call.press('Mute microphone')
  await call.write(REPLY.slice(150))
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(speaker.words).toBe(REPLY)
  expect(call.status).toBe('Muted')
})

it('hanging up stops the sound at once, and nothing of the reply is said after', async () => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, 150))
  expect(speaker.heard.length).toBeGreaterThan(0)
  const at = now()
  call.close()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(Math.max(...speaker.heard.map(piece => piece.to))).toBeLessThanOrEqual(at)
  expect(hermes.recordings).toEqual([])
})

it.each(['interrupted', 'error'])('a turn that ends %s stops being said', async status => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, 150))
  call.event('message.complete', { status, ...(status === 'error' ? { error: 'The provider went away.' } : {}) })
  const at = now()
  await call.wait(10_000)
  expect(Math.max(...speaker.heard.map(piece => piece.to))).toBeLessThanOrEqual(at)
  expect(hermes.recordings).toEqual([])
  expect(call.problem).toBe(status === 'error' ? 'The provider went away.' : null)
  expect(call.status).toBe('Listening')
})

it.each(['no route', 'fallback', 'computer', 'server'] as const)(
  'never hands a failed partial answer to %s playback and listens for the next request',
  async output => {
    if (output === 'computer' || output === 'server') seam.output = output
    else hermes.mode = output
    await start()
    await call.say('check my backup')
    const partial = 'The backup has been scheduled. I still need to'
    await call.write(partial)
    if (output === 'fallback') {
      // Refuse before the turn ends. A refusal after the end wouldn't exercise this path.
      hermes.sockets[0]!.tell({ type: 'fallback', error: 'No voice.' })
      await call.wait(100)
    }
    expect(speaker.heard).toEqual([])
    call.event('message.complete', { status: 'error', error: 'Storage unavailable.' })
    expect(call.chat.turnEnd).toBe('cut')
    expect(settledReplyOf(call.chat.items)).toBe(partial)
    await call.wait(5000)
    expect({ recordings: hermes.recordings, local: seam.here, heard: speaker.words, problem: call.problem }).toEqual({
      recordings: [], local: [], heard: '', problem: 'Storage unavailable.'
    })
    expect(call.status).toBe('Listening')
    expect(mic.start).toHaveBeenCalledTimes(2)
    expect(mic.stop).toHaveBeenCalledTimes(1)

    await call.say('what time is it?')
    const reply = 'It is noon.'
    call.event('message.complete', { status: 'complete', text: reply })
    await call.wait(3000)
    expect([...seam.here, speaker.words].filter(Boolean)).toEqual([reply])
    expect(call.problem).toBeNull()
    expect(call.status).toBe('Listening')
  }
)

it.each(['no route', 'computer', 'server'] as const)('Interrupt during Thinking suppresses the cut reply (%s)', async output => {
  if (output === 'no route') hermes.mode = output
  else seam.output = output
  await start()
  await call.say('check my backup')
  await call.write('The backup started an hour ago. One file')
  expect(call.status).toBe('Thinking…')
  await call.press('Interrupt')
  expect(call.stops).toBe(1)
  call.event('message.complete', { status: 'interrupted' })
  await call.wait(5000)
  expect(hermes.recordings).toEqual([])
  expect(seam.here).toEqual([])
  expect(speaker.heard).toEqual([])
  expect(call.problem).toBeNull()
  expect(call.status).toBe('Listening')
  expect(mic.start).toHaveBeenCalledTimes(2)
})

it('keeps an incoming approval brief separate from a failed reply running when the call opened', async () => {
  const brief = { kind: 'approval', title: 'Backup', reason: 'May I start the backup?', name: 'Furina' }
  call = new ClassicCall(VoiceCall, mic, settledReplyOf, lastFailureOf, { brief })
  call.chat = addPendingUser(call.chat, 'typed before')
  call.chat = applyEvent(call.chat, { type: 'message.start', payload: {} })
  call.draw()
  await call.write('The backup has started.')
  call.event('message.complete', { status: 'error', error: 'Storage unavailable.' })
  await call.wait(10_000)
  expect(speaker.words).toBe(spokenBrief(brief))
  expect(call.problem).toBe('Storage unavailable.')
  expect(call.status).toBe('Listening')
})

it('speaks three turns in a row, each once', async () => {
  await start()
  const replies = ['The first answer is about the weather today.', 'The second answer is about the news.', 'The third answer is about dinner tonight.']
  for (const reply of replies) {
    await call.say('go on')
    await call.write(reply)
    call.event('message.complete', { text: reply, status: 'complete' })
    await call.wait(8000)
  }
  expect(speaker.heard.map(piece => piece.words)).toEqual(replies)
  expect(hermes.sockets).toHaveLength(3)
})

it.each([0, 62])('a message typed %i characters into the reply neither cuts its words nor holds them up', async at => {
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY.slice(0, at))
  call.chat = addPendingUser(call.chat, 'and the photos?')
  call.draw()
  await call.write(REPLY.slice(at))
  const ended = now()
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(speaker.heard[0]!.from).toBeLessThan(ended)
  expect(speaker.words).toBe(REPLY)
  expect(hermes.sockets).toHaveLength(1)
})

it("leaves a turn Hermes started itself to the next quiet moment, and doesn't speak it as the answer", async () => {
  await start()
  await call.say('look into the logs')
  await call.write('A helper is on it now.')
  call.event('message.complete', { text: 'A helper is on it now.', status: 'complete' })
  await call.wait(4000)
  call.event('message.start')
  await call.write('The helper found two errors.')
  expect(hermes.sockets).toHaveLength(1)
  call.event('message.complete', { text: 'The helper found two errors.', status: 'complete' })
  await call.wait(8000)
  expect(speaker.heard.map(piece => `${piece.how}: ${piece.words}`)).toEqual(['stream: A helper is on it now.', 'recording: The helper found two errors.'])
})

it.each(['computer', 'server'])('says a reply once, whole, after it ends with the %s voice', async output => {
  seam.output = output
  await start()
  await call.say('how did the backup go?')
  await call.write(REPLY)
  expect(seam.here).toEqual([])
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(3000)
  expect(seam.here).toEqual([REPLY])
  expect(hermes.sockets).toEqual([])
  expect(hermes.recordings).toEqual([])
})

it.each(['at once', 'late'])("doesn't speak a turn Hermes started itself as the answer to words waiting behind it (drawn %s)", async drawn => {
  await start({
    onSay: (words: string) => {
      if (drawn === 'at once' || !call.chat.items.length) call.chat = addPendingUser(call.chat, words)
      return null
    }
  })
  await call.say('look into the logs')
  await call.write('A helper is on it now.')
  call.event('message.complete', { text: 'A helper is on it now.', status: 'complete' })
  await call.wait(4000)
  call.event('message.start')
  await call.ask('what time is it?')
  await call.write('The helper found two errors.')
  await call.wait(2000)
  expect(speaker.heard).toHaveLength(1)
  if (drawn === 'late') call.chat = addPendingUser(call.chat, 'what time is it?')
  call.event('message.complete', { text: 'The helper found two errors.', status: 'complete' })
  await call.wait(200)
  call.event('message.start')
  await call.write('It is just past four in the afternoon.')
  call.event('message.complete', { text: 'It is just past four in the afternoon.', status: 'complete' })
  await call.wait(15_000)
  expect(speaker.heard.map(piece => `${piece.how}: ${piece.words}`)).toEqual([
    'stream: A helper is on it now.',
    'stream: It is just past four in the afternoon.',
    'recording: The helper found two errors.'
  ])
})

it('holding to talk over a reply still being written stops the sound and the turn, and records', async () => {
  localStorage.setItem('conduit.voice.pushToTalk', 'on')
  try {
    await start()
    const hold = call.container.querySelector<HTMLButtonElement>('[aria-label="Hold to talk"]')!
    const key = (type: string) => act(async () => void hold.dispatchEvent(new KeyboardEvent(type, { key: ' ', bubbles: true })))
    mic.words = 'how did the backup go?'
    await key('keydown')
    await call.wait(500)
    await key('keyup')
    await call.wait(100)
    call.draw()
    call.event('message.start')
    await call.write(REPLY.slice(0, 150))
    expect(call.status).toBe('Speaking')
    const at = now()
    await key('keydown')
    expect(call.stops).toBe(1)
    expect(call.status).toBe('Listening')
    call.event('message.complete', { text: REPLY.slice(0, 150), status: 'interrupted' })
    await call.wait(3000)
    expect(Math.max(...speaker.heard.map(piece => piece.to))).toBeLessThanOrEqual(at)
  } finally {
    localStorage.removeItem('conduit.voice.pushToTalk')
  }
})

it('says a reply that was running as the call opened once it ends, whole, as before', async () => {
  call = new ClassicCall(VoiceCall, mic, settledReplyOf, lastFailureOf)
  call.chat = addPendingUser(call.chat, 'typed before')
  call.chat = applyEvent(call.chat, { type: 'message.start', payload: {} })
  call.draw()
  await call.write(REPLY)
  expect(hermes.sockets).toEqual([])
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(speaker.heard.map(piece => `${piece.how}: ${piece.words}`)).toEqual([`recording: ${REPLY}`])
})

it("speaks a side chat's reply as it's written", async () => {
  const side = () => ({ items: call.chat.items, running: call.chat.running, turnsDone: call.done, turnEnd: call.chat.turnEnd, loading: false })
  const home = { items: [], running: false, turnsDone: 0, loading: false }
  await start({ home, get side() { return side() } })
  await call.say('how did the backup go?')
  await call.write(REPLY)
  const ended = now()
  call.event('message.complete', { text: REPLY, status: 'complete' })
  await call.wait(30_000)
  expect(speaker.words).toBe(REPLY)
  expect(speaker.heard[0]!.from).toBeLessThan(ended)
})
