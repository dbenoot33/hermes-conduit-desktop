/**
 * A guest's Live call (guest access, stage 4B), after the phone's
 * GuestLiveCall.swift: GPT-Live on the owner's OpenAI key. The owner's Hermes
 * makes the call and holds it; this computer only sends its WebRTC offer and
 * gets the answer, so there is no key here, and nothing it sends on the call
 * but sound (OpenAI refuses this computer's events). What the voice hands over
 * goes to the owner's Hermes as this guest's own turn; its reply reaches the
 * voice from there. None of the owner's own GPT-Live call (briefing, memory,
 * tools, jobs) is used.
 */
import { asksToEndCall } from './endCall'
import { DATA_CHANNEL, decode } from './gptLive'
import type { GuestApi } from '../../../shared/guestTypes'

export type LivePhase = 'ready' | 'connecting' | 'on' | 'standby' | 'over'

/** Transcription runs behind the voice, so a handover waits this long for its last words. */
export const LATE_WORDS_MS = 600
/** How long a handover with no words yet waits for them; after that there's nothing to send. */
export const NO_WORDS_MS = 6000
export const CHECK_IN_MS = 15_000
export const CONNECT_MS = 20_000
export const DROP_MS = 6000
/** The most a guest's message holds (guest_protocol.MAX_TEXT). */
const MAX_WORDS = 32_000
const ENDED = /[.!?\u3002\uFF01\uFF1F\u061F\u2026]\s*$/
const STARTS_WITH_LETTER = /^[\p{Lu}\p{Ll}]/u
/** How long the offer waits for the last network candidates. */
const GATHER_MS = 3000
/** Words this soon after the last ones are the same thing being said, even when the voice cut in. */
export const SAME_WORDS_MS = 2000
/** Words that ask to hang up end the call once nothing more is said for this long ("Hang up… the laundry"). */
export const HANG_UP_MS = SAME_WORDS_MS

/**
 * What the guest is asking for: the last thing they said. What the voice answered itself doesn't go into the chat
 * with the next request, unless the voice asked something back: then "yes" goes with what it was about.
 */
export class HeardWords {
  private lines: string[] = []
  /** The last thing said whole, handed over or not. */
  private said = ''
  private at = 0
  private voice = ''

  heard(text: string, now = Date.now()): void {
    const last = this.lines.length - 1
    const near = !!this.said && now - this.at <= SAME_WORDS_MS
    if (!text.trim()) {
      if (near) this.said += text
      if (near && last >= 0) this.lines[last] += text
      return
    }
    const asked = /[?\uFF1F\u061F]\W*$/.test(this.voice)
    // Words that finish a line the voice cut into: it has no end yet, and they don't start as new ones do
    // (the transcript puts the space first in words that go on).
    const open = !ENDED.test(this.said) && !STARTS_WITH_LETTER.test(text)
    // With the voice silent, words go on until a sentence has ended and another starts.
    // What was handed over is done with: only words that plainly go on belong to it.
    const silent = !this.voice.trim()
    const goesOn = near && (silent && last >= 0 ? !(ENDED.test(this.said) && STARTS_WITH_LETTER.test(text)) : open)
    // However long the voice talked over them: "Don't… hang up" isn't a hang-up. In silence, words
    // this far apart are two things.
    this.said = goesOn || (this.said && !silent && open) ? this.said + text : text
    if (goesOn && last >= 0) this.lines[last] += text
    else {
      if (this.voice.trim() && !asked) this.lines = []
      this.lines.push(text)
    }
    this.voice = ''
    this.at = now
  }

  /** The voice spoke. */
  spoke(text: string): void {
    this.voice = (this.voice + text).slice(-200)
  }

  get any(): boolean {
    return this.lines.some(line => line.trim())
  }

  /** The last thing said, all of it, asks to end the call. */
  get hangUp(): boolean {
    return asksToEndCall(this.said)
  }

  take(): string {
    const said = this.lines.map(line => line.trim()).filter(Boolean).join('\n')
    this.lines = []
    return said.slice(0, MAX_WORDS)
  }
}

/** Refusals that don't say there's no call: the owner's Hermes may have made one. */
const MAY_BE_ON = new Set(['unreachable', 'unavailable', 'live_failed'])

export interface GuestLiveOptions {
  api: Pick<GuestApi, 'classicGrant' | 'liveStart' | 'liveOn' | 'liveEnd' | 'onLiveOver'>
  owner: string
  bot: string
  /** Sends a handover's words as a turn of this chat. */
  request: (words: string, marker: string, call: string, delegation: string) => Promise<boolean>
  /** `sent`: something the guest asked went into the chat. */
  onPhase: (phase: LivePhase, reason: string | null, sent: boolean) => void
  peer?: () => RTCPeerConnection
  microphone?: () => Promise<MediaStream>
  speaker?: () => HTMLAudioElement
}

export class GuestLiveCall {
  readonly id = 'c' + crypto.randomUUID().replaceAll('-', '')
  private phase: LivePhase = 'ready'
  private marker: string | null = null
  private stream: MediaStream | null = null
  private pc: RTCPeerConnection | null = null
  private audio: HTMLAudioElement | null = null
  private asked = false
  /** OpenAI's events reach this computer: without them nothing asked would ever be handed over. */
  private started = false
  private hangUp: ReturnType<typeof setTimeout> | null = null
  private sent = false
  private reason: string | null = null
  private muted = false
  private readonly words = new HeardWords()
  private readonly handed = new Set<string>()
  /** Requests go one after another, so the first names the chat the next go on in. */
  private sending: Promise<unknown> = Promise.resolve()
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private drop: ReturnType<typeof setTimeout> | null = null
  /** Stops waiting for network candidates. */
  private gathered: (() => void) | null = null
  private readonly unlisten: () => void

  constructor(private readonly options: GuestLiveOptions) {
    this.unlisten = options.api.onLiveOver(over => {
      if (over.owner === options.owner && over.call === this.id) this.end(over.reason, false)
    })
  }

  private get over(): boolean {
    return this.phase === 'over'
  }

  private set(phase: LivePhase, reason: string | null = null): void {
    if (this.over || this.phase === phase) return
    this.phase = phase
    this.options.onPhase(phase, reason, this.sent)
  }

  private after(ms: number, run: () => void): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => { this.timers.delete(timer); if (!this.over) run() }, ms)
    this.timers.add(timer)
    return timer
  }

  async start(): Promise<void> {
    if (this.phase !== 'ready') return
    this.set('connecting')
    const { api, owner, bot } = this.options
    try {
      // Whether this guest may call at all, before the microphone opens.
      const grant = await api.classicGrant(owner, bot)
      if (this.over) return
      if (!grant.ok) return this.end(grant.code, false)
      this.marker = grant.value
      let stream: MediaStream
      try {
        stream = await (this.options.microphone?.() ?? navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }))
      } catch {
        return this.end('no_microphone', false)
      }
      if (this.over) return stream.getTracks().forEach(track => track.stop())
      this.stream = stream
      const offer = await this.offer(stream)
      if (this.over) return
      if (!offer) return this.end('live_failed', false)
      this.asked = true
      const answer = await api.liveStart(owner, this.id, bot, grant.value, offer)
      if (this.over) {
        // Hung up meanwhile: the end may have reached the owner's Hermes before the call existed there.
        if (answer.ok || MAY_BE_ON.has(answer.code)) this.tellOver()
        return
      }
      // A Hermes that never answered, or not in a way that can be used, may still have made the call: it's told to end it.
      if (!answer.ok) return this.end(answer.code, MAY_BE_ON.has(answer.code))
      await this.pc!.setRemoteDescription({ type: 'answer', sdp: answer.value })
      if (this.over) return
      this.after(CONNECT_MS, () => { if (this.phase === 'connecting') this.end('live_failed') })
      this.after(CHECK_IN_MS, () => void this.checkIn())
    } catch {
      if (this.over) this.tellOver()
      else this.end('live_failed')
    }
  }

  /** On, once the sound is connected and OpenAI's events come in. */
  private ready(): void {
    if (this.phase === 'connecting' && this.started && this.pc?.connectionState === 'connected') this.set('on')
  }

  private tellOver(): void {
    if (this.asked) void this.options.api.liveEnd(this.options.owner, this.id).catch(() => undefined)
  }

  private async offer(stream: MediaStream): Promise<string | null> {
    const pc = this.pc = this.options.peer?.() ?? new RTCPeerConnection()
    stream.getAudioTracks().forEach(track => { track.enabled = !this.muted; pc.addTrack(track, stream) })
    pc.ontrack = event => {
      if (this.over) return
      const audio = this.audio ??= this.options.speaker?.() ?? new Audio()
      audio.autoplay = true
      audio.srcObject = event.streams[0] ?? new MediaStream([event.track])
      void audio.play().catch(() => undefined)
    }
    pc.onconnectionstatechange = () => {
      if (this.over) return
      if (this.drop) clearTimeout(this.drop)
      this.drop = null
      if (pc.connectionState === 'connected') this.ready()
      else if (pc.connectionState === 'failed') this.end('lost')
      else if (pc.connectionState === 'disconnected') this.drop = setTimeout(() => this.end('lost'), DROP_MS)
    }
    pc.createDataChannel(DATA_CHANNEL).onmessage = event => { if (typeof event.data === 'string') this.received(event.data) }
    await pc.setLocalDescription(await pc.createOffer())
    if (pc.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
      const done = this.gathered = () => {
        this.gathered = null
        clearTimeout(timer)
        pc.removeEventListener('icegatheringstatechange', changed)
        resolve()
      }
      const changed = () => { if (pc.iceGatheringState === 'complete') done() }
      const timer = setTimeout(done, GATHER_MS)
      pc.addEventListener('icegatheringstatechange', changed)
    })
    return pc.localDescription?.sdp || null
  }

  /** One event of the call. */
  received(text: string): void {
    if (this.over) return
    let type: unknown
    try { type = (JSON.parse(text) as { type?: unknown } | null)?.type } catch { return }
    // A call that can't start says why here; one that's on goes on, as the owner's own does.
    if (type === 'error') return void (this.phase === 'connecting' && this.end('live_failed'))
    this.started = true
    this.ready()
    if (type === 'session.paused') return this.set('standby')
    if (type === 'session.resumed') return this.set('on')
    const event = decode(text)
    if (event?.type === 'input') this.heard(event.text)
    else if (event?.type === 'output') this.words.spoke(event.text)
    else if (event?.type === 'delegation' && !this.handed.has(event.id)) {
      this.handed.add(event.id)
      this.handOver(event.id, Date.now())
    } else if (event?.type === 'closed') this.end(event.reason === 'expired' ? 'expired' : 'voice_ended')
  }

  /** The voice can't end the call, so Conduit reads a hang-up itself, whatever the voice makes of it. */
  private heard(text: string): void {
    this.words.heard(text)
    if (this.hangUp) {
      clearTimeout(this.hangUp)
      this.timers.delete(this.hangUp)
    }
    this.hangUp = this.words.hangUp ? this.after(HANG_UP_MS, () => this.end()) : null
  }

  private handOver(delegation: string, since: number): void {
    this.after(LATE_WORDS_MS, () => {
      // Words that ask to hang up are never a request: the call ends, or more words make them one.
      if (!this.words.any || this.words.hangUp) {
        // The owner's Hermes tells the voice that nothing came of it.
        if (Date.now() - since < NO_WORDS_MS) this.handOver(delegation, since)
        return
      }
      // Its refusal shows in the chat, and the owner's Hermes tells the voice.
      const said = this.words.take()
      const marker = this.marker
      if (marker) this.sending = this.sending.then(async () => {
        if (this.over) return
        if (!(await this.options.request(said, marker, this.id, delegation))) return
        this.sent = true
        // Taken after the call ended: the words saying so change with it.
        if (this.over) this.options.onPhase('over', this.reason, true)
      }).catch(() => undefined)
    })
  }

  private async checkIn(): Promise<void> {
    const answer = await this.options.api.liveOn(this.options.owner, this.id).catch(() => null)
    // Unreachable passes: the owner's Hermes ends the call itself if it goes on.
    if (answer && !answer.ok && answer.code !== 'unreachable' && answer.code !== 'unavailable') return this.end(answer.code === 'call_ended' ? 'lost' : answer.code, false)
    // One at a time: an unanswered one takes a while to give up.
    this.after(CHECK_IN_MS, () => void this.checkIn())
  }

  mute(on: boolean): void {
    this.muted = on
    this.stream?.getAudioTracks().forEach(track => { track.enabled = !on })
  }

  /** Ends the call here: the microphone and the sound at once, then the owner's Hermes is told, unless it ended it. */
  end(reason = 'hung_up', tell = true): void {
    if (this.over) return
    this.reason = reason
    this.set('over', reason)
    this.unlisten()
    for (const timer of this.timers) clearTimeout(timer)
    this.timers.clear()
    this.gathered?.()
    if (this.drop) clearTimeout(this.drop)
    if (this.audio) {
      this.audio.pause()
      this.audio.srcObject = null
    }
    this.stream?.getTracks().forEach(track => track.stop())
    if (this.pc) {
      this.pc.onconnectionstatechange = null
      this.pc.ontrack = null
      this.pc.close()
    }
    if (tell) this.tellOver()
  }
}
