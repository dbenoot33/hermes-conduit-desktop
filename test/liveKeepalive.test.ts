import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIVE_KEEPALIVE_MS, keepAlive } from '../src/main/liveKeepalive'

/**
 * A socket like ws's: `ping(payload)` writes the frame out at once, and a pong arrives separately as the
 * `'pong'` event carrying the ping's payload (ws's ping callback is write completion, not the pong).
 */
function socket(readyState = 1) {
  let pong: ((payload?: unknown) => void) | undefined
  let last: string | undefined
  return {
    readyState,
    ping: vi.fn((payload?: string) => {
      last = payload
    }),
    on: vi.fn((_event: 'pong', listener: (payload?: unknown) => void) => (pong = listener)),
    off: vi.fn(),
    /** A pong for the payload of the ping sent last, as a Buffer like ws's, unless another payload is given. */
    answer: (payload: unknown = Buffer.from(last ?? '')) => pong?.(payload)
  }
}

describe('live dictation keepalive (desktop#2101, as the phone’s VoiceSocketKeepalive)', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('pings a quiet socket, and ends it after two intervals with a ping unanswered', () => {
    const ws = socket()
    const silent = vi.fn()
    keepAlive(ws, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).toHaveBeenCalledOnce()
    expect(ws.off).toHaveBeenCalled()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS * 5)
    expect(silent).toHaveBeenCalledOnce()
  })

  it('an answered ping or any frame keeps it, and a frame means no ping that interval', () => {
    const ws = socket()
    const silent = vi.fn()
    const alive = keepAlive(ws, silent)
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
      ws.answer()
    }
    const pings = ws.ping.mock.calls.length
    for (let i = 0; i < 6; i++) {
      alive.heard()
      vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    }
    expect(ws.ping.mock.calls.length).toBe(pings)
    expect(silent).not.toHaveBeenCalled()
  })

  it('only a pong carrying the ping’s own keepalive payload answers it', () => {
    const ws = socket()
    const silent = vi.fn()
    keepAlive(ws, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenLastCalledWith('keepalive-1')
    ws.answer('another-ping')
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenLastCalledWith('keepalive-2')
    expect(silent).not.toHaveBeenCalled()
    ws.answer('keepalive-1')
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).toHaveBeenCalledOnce()
  })

  it('a late pong for a superseded ping does not answer the next one', () => {
    const ws = socket()
    const silent = vi.fn()
    keepAlive(ws, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenLastCalledWith('keepalive-1')
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenLastCalledWith('keepalive-2')
    ws.answer('keepalive-1')
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).toHaveBeenCalledOnce()
  })

  it('a socket that opens between ticks gets two intervals for its first ping', () => {
    const ws = socket(0)
    const silent = vi.fn()
    keepAlive(ws, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    ws.readyState = 1
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).not.toHaveBeenCalled()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(silent).toHaveBeenCalledOnce()
  })

  it('a socket still opening owes its open, and stop ends the pings', () => {
    const opening = socket(0)
    const silent = vi.fn()
    keepAlive(opening, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS * 3)
    expect(opening.ping).not.toHaveBeenCalled()
    expect(silent).toHaveBeenCalledOnce()
    const ws = socket()
    const later = vi.fn()
    keepAlive(ws, later).stop()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS * 5)
    expect(ws.ping).not.toHaveBeenCalled()
    expect(later).not.toHaveBeenCalled()
  })

  it('stop() ignores a late pong and a late frame', () => {
    const ws = socket()
    const silent = vi.fn()
    const alive = keepAlive(ws, silent)
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS)
    expect(ws.ping).toHaveBeenCalledOnce()
    alive.stop()
    ws.answer()
    alive.heard()
    vi.advanceTimersByTime(LIVE_KEEPALIVE_MS * 5)
    expect(ws.ping).toHaveBeenCalledOnce()
    expect(silent).not.toHaveBeenCalled()
  })
})
