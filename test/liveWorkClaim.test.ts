import { describe, expect, it } from 'vitest'
import { ASK_THREAD_CLAIM_NOTE, CLAIM_GRACE_MS, claimsWork, isLookupDelegation, LiveWorkClaim, wants } from '../src/renderer/src/state/liveWorkClaim'

/** Mirrors ConduitTests/LiveWorkClaimTests.swift: keep the lists the same. */
const CLAIMS = [
  // As reported (hermes-conduit issue 5324).
  "I've created the Obsidian note with those dimensions.",
  "Got it, I'll update it.",
  "I've updated the note with the height, you can find it in Obsidian.",
  'I\u2019ve saved that.',
  'Okay, I just added that to the list.',
  "Great. I've gone ahead and sent the message.",
  "I've made the change.",
  'The project note has been updated.',
  'All done.',
  "Sure, I'll add that to the note.",
  "I'll make a note of that.",
  "I've written the note.",
  "I'll write that down.",
  // A question after it doesn't take the claim back.
  "I've created the note. Anything else?",
  "Got it, I'll update it. Anything else?",
  "I've created the note, if you still want it.",
  // Something else that isn't done doesn't take it back either.
  "I've created the note. I haven't added the chart yet.",
  "I've added a song to the playlist.",
  "I've created a song list.",
  "I've created the note. I haven't heard back from Hermes yet.",
  "I've added it. I haven't added the chart yet.",
  // Its opener doesn't make a promise long.
  "Okay, sure, great, right, I'll update the project note with the new height."
]
const NOT_CLAIMS = [
  'Shall I create the note?',
  "I'll send it to Alex. Is that right?",
  "I've created the note. Actually, I haven't done that yet.",
  "I've created the note. Sorry, the note hasn't been created yet.",
  'I changed the subject.',
  "I've written a joke for you: why did the chicken cross the road.",
  "I'll write you a poem.",
  "I've created a joke for you.",
  "Sure, I'll create a short story.",
  "I haven't created the note yet.",
  "I can't say I've sent it.",
  "I'll create it once you say yes.",
  "I'll update it if you like.",
  "I've changed my mind about that one.",
  "I've added up the numbers: forty two.",
  'Let me move on to the next question.',
  'The law was changed in 2020.',
  'I made a mistake there, sorry.',
  "I'll add that the weather there tends to turn in October, so a coat is a good idea.",
  'Sure.',
  ''
]

const WORK = [
  'Create a note with the dimensions',
  'Can you add the height?',
  'Forty centimetres high',
  'Yes, go ahead',
  "What's the weather? Send the forecast to Alex.",
  'Never mind that, create a list instead',
  "Don't forget to add milk"
]
const NOTHING = ['Thanks!', 'Okay, great.', 'Did you create the note?', 'So is it done?', 'Uh, is it done?', "What's on it?", "Is it done? I can't see it.", ' ']
const CALLED_OFF = ['Never mind', 'Actually, never mind.', 'Forget it', "Don't send it", 'No, cancel that']

describe('what a live voice says about work', () => {
  it.each(CLAIMS)('claims it: %s', text => expect(claimsWork(text)).toBe(true))
  it.each(NOT_CLAIMS)("doesn't claim it: %s", text => expect(claimsWork(text)).toBe(false))
  it('reads a request apart from thanks and questions about how things stand', () => {
    for (const text of WORK) expect(wants(text), text).toBe('work')
    for (const text of NOTHING) expect(wants(text), text).toBe('nothing')
    for (const text of CALLED_OFF) expect(wants(text), text).toBe('called off')
  })
  it('takes an answer to what waits for no new request', () => {
    for (const text of ['Yes, approve it', 'Send it', 'Yes', 'The second one']) expect(wants(text, true), text).toBe('nothing')
    for (const text of ['Create a note with the dimensions', 'Yes, and add milk to the list']) expect(wants(text, true), text).toBe('work')
  })
  it('knows a lookup from work by its marker', () => {
    for (const text of ['Look up: weather in Boston', 'Find chat: the trip', 'Find the chat: the trip', 'Open chat 2']) expect(isLookupDelegation(text), text).toBe(true)
    for (const text of ['Create the note', 'Job 2: make it blue', 'Read back:', '']) expect(isLookupDelegation(text), text).toBe(false)
  })
})

describe('a claim with nothing behind it', () => {
  const late = CLAIM_GRACE_MS + 1
  const asked = (text = 'Create a note with the dimensions') => {
    const claim = new LiveWorkClaim()
    claim.heard(text, { at: 10_000 })
    return claim
  }

  it('is told once, after the voice had its chance to make the call', () => {
    const claim = asked()
    claim.said("I've created the note.", 11_000)
    expect(claim.take(12_000)).toBe(false)
    expect(claim.take(11_000 + late)).toBe(true)
    expect(claim.take(60_000)).toBe(false)
    claim.said("I've created the note.", 61_000)
    expect(claim.take(61_000 + late)).toBe(false)
  })

  it('stays quiet when the work was handed over, before or after the words', () => {
    const before = asked()
    before.acted('ask_thread', 10_500)
    before.said("I'll create it.", 11_000)
    expect(before.take(11_000 + late)).toBe(false)
    const after = asked()
    after.said("I'll create it.", 11_000)
    after.acted('ask_thread', 13_000)
    expect(after.take(11_000 + late)).toBe(false)
  })

  it('takes no lookup for the work', () => {
    const looked = asked()
    looked.acted('recall_memory', 10_500)
    looked.said("I've created the note.", 11_000)
    expect(looked.take(11_000 + late)).toBe(true)
  })

  it('lets the voice read out what a reply or the job list says was done', () => {
    for (const tool of ['read_last_reply', 'list_jobs', 'read_chat']) {
      const claim = asked('Read me the last reply')
      claim.acted(tool, 10_500)
      claim.said("I've created the note.", 11_000)
      expect(claim.take(11_000 + late), tool).toBe(false)
    }
  })

  it('lets the voice say again what a result told it', () => {
    const claim = asked()
    claim.acted('ask_thread', 10_500)
    claim.heard('Thanks!', { at: 20_000 })
    claim.said("You're welcome, I've created the note.", 21_000)
    claim.heard('Did you add the height?', { at: 30_000 })
    claim.said("Yes, I've added it.", 31_000)
    expect(claim.take(31_000 + late)).toBe(false)
  })

  it('catches a correction claimed after earlier work really ran', () => {
    const claim = asked()
    claim.acted('ask_thread', 10_500)
    claim.heard('Make it forty centimetres high', { at: 20_000 })
    claim.said("I've updated the note with the height.", 21_000)
    expect(claim.take(21_000 + late)).toBe(true)
  })

  it('still owes the request when the user only asks whether it was done', () => {
    const claim = asked()
    claim.said('Nice idea.', 11_000)
    claim.heard('Did you create it?', { at: 20_000 })
    claim.said("Yes, I've created the note.", 21_000)
    expect(claim.take(21_000 + late)).toBe(true)
  })

  it("doesn't owe words that came in after the call that took them", () => {
    const claim = new LiveWorkClaim()
    claim.acted('ask_thread', 10_000)
    claim.heard('Create a note', { at: 11_000 })
    claim.said("I'll create it.", 12_000)
    expect(claim.take(12_000 + late)).toBe(false)
    claim.acted('ask_thread', 30_000)
    claim.heard('Create a note', { at: 38_000, saidAt: 29_000 })
    claim.said("I'll create it.", 39_000)
    expect(claim.take(39_000 + late)).toBe(false)
  })

  it('owes a correction said right after the call', () => {
    const claim = asked()
    claim.acted('ask_thread', 11_000)
    claim.heard('Make it forty centimetres high', { at: 12_000 })
    claim.said("Got it, I'll update it.", 13_000)
    expect(claim.take(13_000 + late)).toBe(true)
    // Nor does a second call for the same request take the words after it.
    const twice = asked()
    twice.acted('ask_thread', 11_000)
    twice.acted('list_jobs', 11_500)
    twice.heard('Make it blue', { at: 12_000 })
    twice.said("Got it, I'll change it.", 13_000)
    expect(twice.take(13_000 + late)).toBe(true)
  })

  it('leaves the reply that tells a result alone, and keeps the claim that waited', () => {
    const claim = asked()
    claim.told(10_500)
    claim.said("I've created the other note.", 11_000)
    expect(claim.take(11_000 + late)).toBe(false)
    claim.said("I've created the note.", 20_000)
    claim.told(21_000)
    claim.said('The other job is done too.', 22_000)
    expect(claim.take(22_000 + late)).toBe(true)
  })

  it('reads the reply to a request made after an update nobody answered', () => {
    const claim = new LiveWorkClaim()
    claim.told(5000)
    claim.heard('Create a note', { at: 10_000 })
    claim.said("I've created the note.", 11_000)
    expect(claim.take(11_000 + late)).toBe(true)
    // Thanks for that update is no request: the reply may still be about it.
    const thanked = asked()
    thanked.told(10_500)
    thanked.heard('Thanks!', { at: 11_000 })
    thanked.said("I've created the other note.", 12_000)
    expect(thanked.take(12_000 + late)).toBe(false)
  })

  it('takes no read of the phone for the work, whichever kind', () => {
    for (const tool of ['conduit_calendar', 'conduit_phone', 'conduit_health', 'conduit_location']) {
      const claim = asked()
      claim.acted(tool, 10_500)
      claim.said("I've created the note.", 11_000)
      expect(claim.take(11_000 + late), tool).toBe(true)
    }
  })

  it("keeps a claim when a later reply says something else isn't done", () => {
    const claim = asked()
    claim.said("I've created the note.", 11_000)
    claim.said("I haven't added the chart yet.", 12_000)
    expect(claim.take(12_000 + late)).toBe(true)
  })

  it('catches a claim whose request came in after it', () => {
    const claim = new LiveWorkClaim()
    claim.said("I've created the note.", 10_000)
    claim.heard('Create a note', { at: 11_000 })
    expect(claim.take(11_000 + late)).toBe(true)
    // Not one that said again what a call did.
    const true_ = asked()
    true_.acted('ask_thread', 10_500)
    true_.said("I've created the note.", 11_000)
    true_.heard('Now add milk to the list', { at: 12_000 })
    expect(true_.take(12_000 + late)).toBe(false)
  })

  it('lets go of what the user called off and what the voice took back', () => {
    const off = asked()
    off.said("I'll create it.", 11_000)
    off.heard('Never mind', { at: 12_000 })
    expect(off.take(12_000 + late)).toBe(false)
    off.said("Okay, I'll remove it.", 18_000)
    expect(off.take(18_000 + late)).toBe(false)
    for (const text of ["Actually, I haven't created it yet.", 'Shall I create it now?']) {
      const back = asked()
      back.said("I've created the note.", 11_000)
      back.said(text, 12_000)
      expect(back.take(12_000 + late), text).toBe(false)
    }
    const kept = asked()
    kept.said("I've created the note.", 11_000)
    kept.said('Anything else?', 12_000)
    expect(kept.take(12_000 + late)).toBe(true)
  })

  it('is due again when the note never arrived, unless the call moved on', () => {
    const claim = asked()
    claim.said("I've created the note.", 11_000)
    expect(claim.take(20_000)).toBe(true)
    claim.notSent(20_100)
    expect(claim.take(20_100 + late)).toBe(true)
    claim.acted('ask_thread', 25_000)
    claim.notSent(25_100)
    expect(claim.take(40_000)).toBe(false)
  })

  it('reads one utterance as it grows, judging it whole', () => {
    const claim = new LiveWorkClaim()
    claim.heard('I', { at: 10_000 })
    claim.heard('Is it done?', { at: 10_500, more: true })
    claim.said("Yes, it's done.", 11_000)
    expect(claim.take(11_000 + late)).toBe(false)
  })

  it('takes the last words of an utterance with the call its first words went with', () => {
    const claim = new LiveWorkClaim()
    claim.acted('ask_thread', 10_000)
    claim.heard('Create a note', { at: 12_000 })
    claim.heard('Create a note with the dimensions', { at: 14_000, more: true })
    claim.said("I've created the note.", 15_000)
    expect(claim.take(15_000 + late)).toBe(false)
  })

  it('drops a claim once the words after it turn out to ask for nothing, and keeps it through late pieces', () => {
    const question = new LiveWorkClaim()
    question.said("I've created the note.", 10_000)
    question.heard('I', { at: 11_000 })
    question.heard('Is it done?', { at: 12_000, more: true })
    expect(question.take(12_000 + late)).toBe(false)
    const claim = asked('Create a note')
    claim.said("I've created the note.", 11_000)
    claim.heard('Create a note with the dimensions', { at: 11_500, more: true })
    claim.said('Anything else?', 12_000)
    expect(claim.take(12_000 + late)).toBe(true)
  })

  it('waits while the user talks, and lets go once they moved on', () => {
    const claim = asked()
    claim.said("I've created the note.", 11_000)
    claim.heard('and make it blue', { at: 14_000 })
    expect(claim.take(11_000 + late)).toBe(false)
    expect(claim.take(14_000 + late)).toBe(true)
    const dropped = asked()
    dropped.said("I'll create it.", 11_000)
    dropped.heard('Never mind', { at: 12_000 })
    dropped.said('Sure, no problem.', 13_000)
    expect(dropped.take(20_000)).toBe(false)
  })

  it('tells the voice to hand it over or say so, never that it was sent', () => {
    expect(ASK_THREAD_CLAIM_NOTE).toContain('ask_thread when no other fits), with their complete request')
    expect(ASK_THREAD_CLAIM_NOTE).toContain("say plainly that it isn't done")
    expect(ASK_THREAD_CLAIM_NOTE).toContain("don't mention this note")
  })
})
