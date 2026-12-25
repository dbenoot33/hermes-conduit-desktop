import { describe, expect, it } from 'vitest'
import {
  afterReply,
  continuousConversation,
  pushToTalk,
  readAloudSpeed,
  setContinuousConversation,
  setPushToTalk,
  setReadAloudSpeed,
  setTurnPause,
  speedLabel,
  turnPause,
  turnPauseMs
} from '../src/renderer/src/state/classicVoice'
import { PAUSE_MS, SPEECH_MS, callStep } from '../src/renderer/src/state/call'

function memory() {
  const map = new Map<string, string>()
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }
}

describe("Classic voice's switches", () => {
  it('starts with push to talk off and Continuous Conversation on, as the phone does', () => {
    const storage = memory()
    expect(pushToTalk(storage)).toBe(false)
    expect(continuousConversation(storage)).toBe(true)
    setPushToTalk(true, storage)
    setContinuousConversation(false, storage)
    expect(pushToTalk(storage)).toBe(true)
    expect(continuousConversation(storage)).toBe(false)
  })

  it('listens again after a reply only when continuous, unmuted and not holding to talk', () => {
    expect(afterReply({ muted: false, pushToTalk: false, continuous: true })).toBe('listen')
    expect(afterReply({ muted: false, pushToTalk: false, continuous: false })).toBe('ready')
    expect(afterReply({ muted: false, pushToTalk: true, continuous: true })).toBe('ready')
    expect(afterReply({ muted: true, pushToTalk: false, continuous: true })).toBe('muted')
  })
})

describe('Pause before sending (hermes-conduit#5268)', () => {
  it("is today's pause until a longer one is chosen, which a turn then waits out", () => {
    const storage = memory()
    expect(turnPause(storage)).toBe('standard')
    expect(turnPauseMs(storage)).toBe(PAUSE_MS)
    setTurnPause('longer', storage)
    expect(turnPauseMs(storage)).toBe(3500)
    const quiet = { heard: true, loudAt: 0, quietSince: 1000 }
    expect(callStep(quiet, 0, 1000 + PAUSE_MS + SPEECH_MS, 3, turnPauseMs(storage)).done).toBe(false)
    expect(callStep(quiet, 0, 4500, 5, turnPauseMs(storage)).done).toBe(true)
    setTurnPause('longest', storage)
    expect(callStep(quiet, 0, 4500, 5, turnPauseMs(storage)).done).toBe(false)
    storage.setItem('conduit.voice.turnPause', 'forever')
    expect(turnPause(storage)).toBe('standard')
  })
})

describe("Read Aloud's speed", () => {
  it("is normal until picked, and the nearest of the phone's speeds otherwise", () => {
    const storage = memory()
    expect(readAloudSpeed(storage)).toBe(1)
    setReadAloudSpeed(1.5, storage)
    expect(readAloudSpeed(storage)).toBe(1.5)
    storage.setItem('conduit.voice.readAloudSpeed', '1.8')
    expect(readAloudSpeed(storage)).toBe(1.75)
    storage.setItem('conduit.voice.readAloudSpeed', 'fast')
    expect(readAloudSpeed(storage)).toBe(1)
    expect(speedLabel(1.25)).toBe('1.25x')
  })
})
