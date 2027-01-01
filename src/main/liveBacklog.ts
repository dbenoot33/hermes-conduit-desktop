/**
 * Live-call sends on a slow connection, after the phone's ("Live-call sends
 * on a slow connection", #1231): when the socket stops taking frames,
 * microphone audio past about two seconds' worth is dropped as it arrives,
 * since the model can't use audio that late, and a text turn, a tool answer
 * or a picture that finds the socket holding far more than that means it
 * stopped: the socket is closed, so the call says so or connects again,
 * rather than holding them without end. Dropped audio alone says it too: a
 * socket that lets nothing go for STALLED_AUDIO_MS while the microphone is
 * dropped is closed the same way, or a call with nothing else to send would
 * sit on Listening unheard (hermes-conduit issue 5207).
 */

/** About two seconds of a call's microphone frames (24 kHz PCM16 as base64 JSON). */
export const AUDIO_BACKLOG_BYTES = 192 * 1024
/** Past this, a frame that isn't audio finds a socket that stopped taking them. */
export const STALLED_BYTES = 2 * 1024 * 1024
/** Audio dropped this long with nothing leaving the socket: it stopped taking frames. */
export const STALLED_AUDIO_MS = 5_000
export { STALLED_CLOSE_CODE, STALLED_REASON } from '../shared/liveReconnect'

const AUDIO_PREFIXES = ['{"type":"input_audio_buffer.append"', '{"realtimeInput":{"audio":']

/** A microphone frame, in every live mode's shape. */
export const isAudioFrame = (data: string) => AUDIO_PREFIXES.some(prefix => data.startsWith(prefix))

/** Send it, drop it (late audio), or close the socket (it stopped taking frames). */
export function liveSendDecision(buffered: number, data: string | Uint8Array): 'send' | 'drop' | 'stalled' {
  if (typeof data === 'string' && isAudioFrame(data)) return buffered > AUDIO_BACKLOG_BYTES ? 'drop' : 'send'
  return buffered > STALLED_BYTES ? 'stalled' : 'send'
}

/** One live socket's sends: `liveSendDecision`, with dropped audio that goes on too long read as a stopped socket. */
export class LiveUplink {
  /** The dropping run going on: when it began, and what the socket held then. */
  private dropping: { since: number; held: number; last: number } | null = null

  decide(buffered: number, data: string | Uint8Array, now: number): 'send' | 'drop' | 'stalled' {
    const decision = liveSendDecision(buffered, data)
    // The camera adds a frame every second, not evidence that the previous
    // one left. While speech is being dropped, skip replaceable frames rather
    // than letting them keep restarting the timeout. Never skip pinned stills.
    // A single silence frame on mute must not pause video indefinitely.
    if (
      decision === 'send' && this.dropping && now - this.dropping.last <= 1000 &&
      buffered > AUDIO_BACKLOG_BYTES && typeof data === 'string' &&
      data.startsWith('{"type":"conduit.video.frame",') && data.includes('"pinned":false')
    ) {
      return 'drop'
    }
    if (decision !== 'drop') {
      // Audio goes out again, or a turn or a picture was added: a big one gets its own time to leave.
      this.dropping = null
      return decision
    }
    if (!this.dropping || buffered < this.dropping.held) this.dropping = { since: now, held: buffered, last: now }
    else this.dropping.last = now
    return now - this.dropping.since >= STALLED_AUDIO_MS ? 'stalled' : 'drop'
  }
}
