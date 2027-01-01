import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BEHIND_OPEN_MS, chatsOpened, noteChatOpening } from '../src/renderer/src/state/chatOpens'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** Whether a read asked for now has gone out by the time the queue and any timer due are done. */
function read() {
  const state = { out: false }
  void chatsOpened().then(() => (state.out = true))
  return state
}
const due = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

describe('reads behind an opening chat', () => {
  it('go out at once with no chat opening', async () => {
    const waits = read()
    await Promise.resolve()
    await Promise.resolve()
    expect(waits.out).toBe(true)
  })

  it('wait for one that starts in the same render, and go out as it lands', async () => {
    const waits = read()
    const opened = noteChatOpening()
    await due(500)
    expect(waits.out).toBe(false)
    opened()
    await due()
    expect(waits.out).toBe(true)
  })

  it('wait for every pane’s, one left for another chat counted once', async () => {
    const left = noteChatOpening()
    const beside = noteChatOpening()
    const waits = read()
    left()
    left()
    await due(10)
    expect(waits.out).toBe(false)
    beside()
    await due()
    expect(waits.out).toBe(true)
  })

  it('go out anyway when an open never lands', async () => {
    const opened = noteChatOpening()
    const waits = read()
    await due(BEHIND_OPEN_MS - 1)
    expect(waits.out).toBe(false)
    await due(1)
    await due(1)
    expect(waits.out).toBe(true)
    opened()
  })
})
