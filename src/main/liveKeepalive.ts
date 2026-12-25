/**
 * Keepalive pings on the live dictation socket (`/api/audio/transcribe-stream`), as the phone's
 * VoiceSocketKeepalive: Tailscale relays, carrier NATs and proxies drop an idle connection without a close,
 * and nothing comes back on it while the speaker pauses, so a dead path was found only at the 10 seconds
 * after the end of speech (feature map Hermes live dictation, desktop#2101).
 *
 * Only a quiet socket is pinged: any frame from Hermes is proof of life, so a socket busy with words is never
 * judged by its pings. Two quiet intervals with a ping unanswered (about three intervals) end it once. A
 * socket still opening counts as one that owes an answer, so a handshake that takes that long ends the same way.
 *
 * A ping is answered only by the `'pong'` event carrying the ping's own `keepalive-N` payload: ws's ping
 * callback runs when the frame was written out, which is also true of a path that is already dead, so it
 * says nothing about the peer having heard us.
 */

/** The phone's interval. */
export const LIVE_KEEPALIVE_MS = 10_000

/** What the `ws` library's socket offers for pings. */
export interface Pingable {
  readyState: number
  ping?(payload?: string): void
  on?(event: 'pong', listener: (payload?: unknown) => void): unknown
  off?(event: 'pong', listener: (payload?: unknown) => void): unknown
}

export interface Keepalive {
  /** A frame arrived: the socket is alive and owes no answer. */
  heard(): void
  /** The socket ended: no more pings, and a late answer changes nothing. */
  stop(): void
}

/** A pong's payload as text: ws hands over a Buffer, a stub may give a string. */
const pongText = (payload: unknown): string =>
  typeof payload === 'string'
    ? payload
    : ArrayBuffer.isView(payload)
      ? Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).toString('utf8')
      : String(payload)

export function keepAlive(socket: Pingable, onSilent: () => void, intervalMs = LIVE_KEEPALIVE_MS): Keepalive {
  if (typeof socket.ping !== 'function' || typeof socket.on !== 'function') return { heard() {}, stop() {} }
  let heardSinceTick = false
  let owed = false
  let misses = 0
  let stopped = false
  let opening = false
  /** The payload of the ping awaiting its pong, when one is. */
  let sent: string | undefined
  let pingsSent = 0
  const answered = () => {
    owed = false
    misses = 0
    sent = undefined
  }
  const onPong = (payload?: unknown) => {
    if (stopped || sent === undefined || pongText(payload) !== sent) return
    answered()
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    clearInterval(timer)
    socket.off?.('pong', onPong)
  }
  const silent = () => {
    stop()
    onSilent()
  }
  socket.on('pong', onPong)
  const timer = setInterval(() => {
    if (heardSinceTick) {
      heardSinceTick = false
      answered()
      return
    }
    // The open answers what an opening socket owed, so its first ping gets the same two intervals as any
    if (opening && socket.readyState === 1) answered()
    opening = socket.readyState !== 1
    if (owed && ++misses >= 2) return silent()
    owed = true
    if (opening) return // still opening: it owes the open
    const payload = `keepalive-${++pingsSent}`
    sent = payload
    try {
      socket.ping?.(payload)
    } catch {
      silent()
    }
  }, intervalMs)
  return {
    heard() {
      heardSinceTick = true
    },
    stop
  }
}
