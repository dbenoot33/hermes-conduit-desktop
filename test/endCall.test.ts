// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LANGUAGES, setLanguage } from '../src/shared/i18n'
import { asksToEndCall, LastUtterance, LeaveTaking, mayBeGoodbye, mayGoOnToHangUp, saysGoodbye, tailEndsCall, withoutGoodbye } from '../src/renderer/src/state/endCall'

// The phone's lists: ConduitTests/VoiceSpokenControlTests.swift (matchesSpokenCommand, asksToEndCall).

afterEach(() => setLanguage('en'))

describe('asksToEndCall', () => {
  it.each([
    'Goodbye.', ' Good bye.', 'Good-bye!', 'Okay, goodbye.', 'Alright, bye bye!', 'Bye, thanks!', 'Thank you, goodbye.', 'Bye for now.', 'That\u2019s all, thanks.',
    'Bye Goodbye', 'Bye. Goodbye.', 'Okay, bye, goodbye, thanks!', "That's all, bye.", 'End the call.', 'Hang up please.', 'Okay, you can hang up.', 'Cool. Okay, goodbye.',
    'HANG UP!', 'end call', 'Please end this call now.', 'Close the call.', 'End the conversation'
  ])('takes "%s"', words => expect(asksToEndCall(words)).toBe(true))

  it.each([
    'goodbye to the old server', 'say goodbye to Sam', 'Thanks.', 'Okay.', 'bye the way, one more thing', '', '...', 'bye bye bye bye',
    'Bye, I mean, goodbye to the old server', 'Hang up the laundry reminder', 'End the call with Alex at five', 'Tell Sam goodbye',
    "Don't hang up.", 'Do not end the call', "Please don't hang up", 'Never hang up', 'He said hang up', 'She said "end the call"', '"Hang up."', '\u201cHang up.\u201d',
    "'Hang up.'", '«Hang up»', 'Hang up and call me back', 'What does hang up mean?', 'Is that all?'
  ])('leaves "%s"', words => expect(asksToEndCall(words)).toBe(false))

  it("takes the app language's own goodbyes, and English in each", () => {
    const own: Record<string, string> = {
      en: 'Bye.', de: 'Tschüss!', es: 'Adiós.', fr: "C'est tout, thanks.", id: 'Sampai jumpa.', it: 'Ciao ciao!', ja: 'さようなら。', ko: '안녕히 계세요.',
      pl: 'Do widzenia.', 'pt-BR': 'Tchau!', ru: 'До свидания.', tr: 'Görüşürüz.', 'zh-Hans': '好的，再见。', 'zh-Hant': '再見！'
    }
    for (const each of LANGUAGES) {
      setLanguage(each)
      expect(asksToEndCall(own[each]!), each).toBe(true)
      expect(asksToEndCall('Hang up.'), each).toBe(true)
    }
    setLanguage('en')
    expect(asksToEndCall('Tschüss!')).toBe(false)
  })
})

describe('words handed over before their turn ended', () => {
  it('waits only on ones that may still become a hang-up, or stop being one', () => {
    for (const open of ['Hang', 'Okay, hang', 'Hang up', 'End the', 'end this', 'goodbye']) expect(mayGoOnToHangUp(open), open).toBe(true)
    for (const open of ['Hang up.', 'Goodbye!', 'Go ahead', 'You can', "Don't hang", 'Hang on', 'Check the weather', '']) expect(mayGoOnToHangUp(open), open).toBe(false)
  })

  it('reads the last words with what they finish, or alone after a finished sentence', () => {
    expect(tailEndsCall(' hang up.', "Please don't")).toBe(false)
    expect(tailEndsCall(' goodbye.', 'Tell Sam')).toBe(false)
    expect(tailEndsCall(' call.', 'End the')).toBe(true)
    expect(tailEndsCall(' Goodbye.', "What's the weather?")).toBe(true)
    expect(tailEndsCall(' the laundry.', 'Hang up')).toBe(false)
    expect(tailEndsCall(' Goodbye.', 'Check the weather')).toBe(true) // written with no period, then a new sentence
  })
})

describe('LastUtterance', () => {
  it('counts words the model answered, period or not', () => {
    const last = new LastUtterance()
    last.heard('Hang')
    last.heard(' up')
    expect(last.ends).toBe(false)
    last.spoke()
    expect(last.answered()).toBe(true)
  })

  it('never joins two utterances, nor counts one the user cut in with', () => {
    const last = new LastUtterance()
    last.heard('How tall is it?')
    last.spoke()
    last.heard('Hang up')
    last.interrupted()
    expect(last.answered()).toBe(false)
    last.heard('.')
    expect(last.ends).toBe(true)
  })

  it('takes each whole transcript on its own', () => {
    const last = new LastUtterance(true)
    last.interrupted()
    last.heard('How tall is it?')
    last.interrupted()
    last.heard('Hang up')
    expect(last.ends).toBe(true)
    expect(last.answered()).toBe(true)
  })
})

describe('a goodbye said after a request, once the call is back', () => {
  const start = () => {
    vi.useFakeTimers()
    let ends = 0
    const leave = new LeaveTaking(() => ends++)
    leave.start()
    return { leave, ends: () => ends, wait: (ms: number) => vi.advanceTimersByTime(ms) }
  }
  afterEach(() => vi.useRealTimers())

  it('ends once the model is done and quiet', () => {
    const { leave, ends, wait } = start()
    leave.modelSpeaks()
    leave.modelFinished()
    wait(2900)
    expect(ends()).toBe(0)
    wait(100)
    expect(ends()).toBe(1)
    leave.modelFinished()
    wait(60_000)
    expect(ends()).toBe(1)
  })

  it('waits for the answer to work handed over before or after the first turn ended', () => {
    for (const before of [true, false]) {
      const { leave, ends, wait } = start()
      if (before) leave.handedOver('a')
      leave.modelFinished()
      wait(2000)
      if (!before) leave.handedOver('a')
      wait(10_000)
      expect(ends()).toBe(0)
      leave.told('a')
      leave.modelSpeaks()
      leave.modelFinished()
      wait(3000)
      expect(ends()).toBe(1)
    }
  })

  it('waits for one answer still owed when another request was answered or cancelled', () => {
    const { leave, ends, wait } = start()
    leave.handedOver('chat')
    leave.handedOver('job')
    leave.told('job')
    leave.told('job')
    leave.modelFinished()
    wait(10_000)
    expect(ends()).toBe(0)
    leave.told('chat')
    leave.modelFinished()
    wait(3000)
    expect(ends()).toBe(1)
  })

  it("leaves the wait as it is for an answer to other work", () => {
    const { leave, ends, wait } = start()
    leave.cancel()
    leave.handedOver('ordinary')
    leave.gave()
    leave.start()
    leave.modelFinished()
    wait(2500)
    leave.told('ordinary')
    wait(500)
    expect(ends()).toBe(1)
  })

  it('gives a goodbye its whole wait once words that were none came before it', () => {
    const { leave, ends, wait } = start()
    leave.gave()
    wait(10_000)
    leave.heard('One more')
    leave.finished('One more thing.')
    wait(4000)
    leave.start()
    wait(14_900)
    expect(ends()).toBe(0)
    wait(100)
    expect(ends()).toBe(1)
  })

  it("takes only a goodbye for the late words of the one the model closed the call on", () => {
    const after = (say: (leave: LeaveTaking) => void, open = '') => {
      const { leave } = start()
      leave.cancel()
      leave.written()
      leave.modelEnds('end', open)
      vi.advanceTimersByTime(1000)
      say(leave)
      return leave.stays
    }
    expect(after(leave => ['Okay,', ' good', 'bye', ' then, talk to you soon.'].forEach(piece => leave.heard(piece)))).toBe(true)
    expect(after(leave => leave.heard('Okay, goodbye then.', true))).toBe(true)
    expect(after(leave => leave.finished('I have to go.'))).toBe(true)
    // Whole, with no pieces before it: one that asks to stay keeps the call.
    for (const turn of ["Wait, don't hang up.", 'Goodbye. No, wait!', "Please don't say goodbye yet.", 'Hold on a second.', 'Hang on just a second.', 'Wait a while.'])
      expect(after(leave => leave.finished(turn))).toBe(false)
    for (const turn of ['Goodbye.', 'Wait, never mind. Goodbye.', 'Wait a second goodbye.', "No, I don't. Hang up.", "I don't, bye!"])
      expect(after(leave => leave.finished(turn))).toBe(true)
    expect(after(leave => leave.heard("Wait, don't hang up."))).toBe(false)
    expect(after(leave => ['Goodbye.', " Wait, don't hang up."].forEach(piece => leave.heard(piece)))).toBe(false)
    expect(after(leave => (leave.heard('Goodbye.'), leave.finished('Goodbye.'), leave.heard('Wait, one more thing.')))).toBe(false)
    // A word cut in two by the model's end is read whole; one that was all there isn't joined to the next.
    expect(after(leave => leave.heard('ye then, talk to you soon.'), 'Okay, Goodb')).toBe(true)
    expect(after(leave => leave.heard(" Wait, don't hang up."), 'Okay, goodbye')).toBe(false)
    expect(after(leave => leave.heard('ye then, talk to you soon.'))).toBe(false)
    expect(after(leave => (leave.heard('Goo'), leave.finished('Goo')))).toBe(false)
    expect(after(leave => (vi.advanceTimersByTime(1500), leave.heard('Goodbye')))).toBe(false)
    for (const words of ['Good', 'Okay', 'Thank', 'All', 'Hang', "That's"]) expect(mayBeGoodbye(words)).toBe(true)
    expect(saysGoodbye('She said "goodbye"')).toBe(false)
    for (const words of ["Don't say goodbye yet", 'Good idea', 'Hang the coat', 'Byers']) expect(mayBeGoodbye(words)).toBe(false)
  })

  it('leaves the goodbye a drop ended on out of what they asked for', () => {
    expect(withoutGoodbye('Book a table. Goodbye.', 'Goodbye.')).toBe('Book a table.')
    expect(withoutGoodbye('Say goodbye to Ann for me.', 'Say goodbye to Ann for me.')).toBe('Say goodbye to Ann for me.')
    expect(withoutGoodbye('Goodbye. Wait, book a table.', 'Wait, book a table.')).toBe('Goodbye. Wait, book a table.')
    expect(withoutGoodbye('Book a table.', null)).toBe('Book a table.')
  })

  it('waits a while longer while the request is still being put right', () => {
    vi.useFakeTimers()
    let ends = 0
    let held = true
    const leave = new LeaveTaking(() => ends++, () => held)
    leave.start()
    leave.modelFinished()
    vi.advanceTimersByTime(4000)
    expect(ends).toBe(0)
    held = false
    vi.advanceTimersByTime(200)
    expect(ends).toBe(1)
    held = true
    leave.start()
    leave.modelFinished()
    vi.advanceTimersByTime(18_200)
    expect(ends).toBe(2)
  })

  it('never ends in another drop: silence leaves the goodbye standing, other words take it back', () => {
    const { leave, ends, wait } = start()
    leave.modelFinished()
    leave.pause()
    leave.modelFinished()
    wait(60_000)
    expect(ends()).toBe(0)
    leave.resume()
    wait(14_900)
    expect(ends()).toBe(0)
    wait(100)
    expect(ends()).toBe(1)
    leave.start()
    leave.pause()
    leave.cancel()
    leave.resume()
    wait(60_000)
    expect(ends()).toBe(1)
  })

  it('never waits long for a model that says nothing or work that takes long', () => {
    for (const handed of [true, false]) {
      const { leave, ends, wait } = start()
      if (handed) leave.handedOver('a')
      wait(14_900)
      expect(ends()).toBe(0)
      wait(100)
      expect(ends()).toBe(1)
    }
  })

  it('keeps a request open while work handed over for it has no answer, but not for other work', () => {
    const { leave, ends, wait } = start()
    leave.cancel()
    leave.handedOver('ordinary')
    leave.gave()
    leave.modelFinished()
    wait(3100)
    expect(leave.goodbye()).toBe(false)
    leave.gave()
    leave.handedOver('first')
    leave.modelFinished()
    // The next drop's request doesn't make the first one's forgotten.
    leave.gave()
    leave.modelFinished()
    wait(9000)
    leave.told('first')
    wait(2900)
    expect(leave.goodbye()).toBe(true)
    leave.modelSpeaks()
    leave.modelFinished()
    wait(3000)
    expect(ends()).toBe(1)
    leave.gave()
    leave.handedOver('slow')
    leave.modelFinished()
    wait(15_100)
    expect(leave.goodbye()).toBe(false)
  })

  it("doesn't start the wait over when goodbye is said again, unless the model went to work", () => {
    const { leave, ends, wait } = start()
    leave.cancel()
    leave.gave()
    leave.goodbye()
    for (const ms of [5000, 5000, 4500]) {
      wait(ms)
      leave.heard('One more thing.')
      leave.heard('One more thing.')
      expect(leave.goodbye()).toBe(true)
    }
    wait(400)
    expect(ends()).toBe(0)
    wait(100)
    expect(ends()).toBe(1)
    leave.gave()
    leave.goodbye()
    wait(14_000)
    leave.heard('One more thing.')
    leave.modelSpeaks()
    leave.goodbye()
    wait(14_900)
    expect(ends()).toBe(1)
    wait(100)
    expect(ends()).toBe(2)
  })

  it('stays on when they say something else, and does nothing on any other call', () => {
    const { leave, ends, wait } = start()
    leave.cancel()
    leave.modelFinished()
    leave.told('a')
    wait(60_000)
    expect(ends()).toBe(0)
  })
})
