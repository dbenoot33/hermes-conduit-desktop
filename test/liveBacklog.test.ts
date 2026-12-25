import { describe, expect, it } from 'vitest'
import { AUDIO_BACKLOG_BYTES, LiveUplink, STALLED_AUDIO_MS, STALLED_BYTES, isAudioFrame, liveSendDecision } from '../src/main/liveBacklog'

const grokAudio = JSON.stringify({ type: 'input_audio_buffer.append', audio: 'AAAA' })
const geminiAudio = JSON.stringify({ realtimeInput: { audio: { mimeType: 'audio/pcm;rate=16000', data: 'AAAA' } } })
const turn = JSON.stringify({ type: 'conversation.item.create', item: { type: 'message' } })

describe('live-call sends on a slow connection', () => {
  it('knows every live mode’s microphone frames', () => {
    expect(isAudioFrame(grokAudio)).toBe(true)
    expect(isAudioFrame(geminiAudio)).toBe(true)
    expect(isAudioFrame(turn)).toBe(false)
    expect(isAudioFrame(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }))).toBe(false)
  })

  it('drops audio past about two seconds held, and keeps sending it while the socket keeps up', () => {
    expect(liveSendDecision(0, grokAudio)).toBe('send')
    expect(liveSendDecision(AUDIO_BACKLOG_BYTES, geminiAudio)).toBe('send')
    expect(liveSendDecision(AUDIO_BACKLOG_BYTES + 1, grokAudio)).toBe('drop')
  })

  it('never drops a turn, a tool answer or a picture: one that finds the socket stopped ends it', () => {
    expect(liveSendDecision(AUDIO_BACKLOG_BYTES + 1, turn)).toBe('send')
    expect(liveSendDecision(STALLED_BYTES, turn)).toBe('send')
    expect(liveSendDecision(STALLED_BYTES + 1, turn)).toBe('stalled')
    expect(liveSendDecision(STALLED_BYTES + 1, new Uint8Array(4))).toBe('stalled')
  })

  it('gives up on a socket that lets nothing go while the microphone is dropped', () => {
    const held = AUDIO_BACKLOG_BYTES + 1
    const uplink = new LiveUplink()
    expect(uplink.decide(held, grokAudio, 0)).toBe('drop')
    expect(uplink.decide(held, grokAudio, STALLED_AUDIO_MS - 1)).toBe('drop')
    expect(uplink.decide(held, grokAudio, STALLED_AUDIO_MS)).toBe('stalled')
  })

  it('keeps a slow socket that still sends, and gives a big frame its own time', () => {
    const uplink = new LiveUplink()
    // It let some go at 4 s, so the run starts over.
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 900, geminiAudio, 0)).toBe('drop')
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 100, geminiAudio, 4_000)).toBe('drop')
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 100, geminiAudio, 6_000)).toBe('drop')
    // A picture joined the queue.
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 100, turn, 8_000)).toBe('send')
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 500, geminiAudio, 9_500)).toBe('drop')
    expect(uplink.decide(AUDIO_BACKLOG_BYTES + 500, geminiAudio, 12_000)).toBe('drop')
    // Caught up: audio goes out again.
    expect(uplink.decide(0, geminiAudio, 14_000)).toBe('send')
  })
})
