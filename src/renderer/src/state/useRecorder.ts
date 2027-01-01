import { useCallback, useEffect, useRef, useState } from 'react'
import { LIVE_SAMPLE_RATE, liveDictation, liveDictationAvailable, type LiveDictation } from './liveDictation'
import { KEPT_BEFORE_S, SampleRecorder, TalkOverDetector } from './talkOver'

export interface Recording {
  blob: Blob
  mime: string
  /** Seconds. */
  duration: number
  /** Hermes' live words for it, when it streamed (liveDictation.ts): null means upload the recording instead. */
  live?: Promise<string | null>
}

/** A recording that streams to Hermes' live speech to text while it records, on this host's profile. */
export interface LiveOptions {
  host?: string | null
  profile?: string | null
  /** Hermes' words so far, while it hears them. */
  onPartial?: (text: string) => void
}

/** What's used of a MediaRecorder, which a SampleRecorder stands in for. */
interface ClipRecorder {
  readonly state: string
  readonly mimeType: string
  ondataavailable: ((event: { data: Blob }) => void) | null
  onstop: (() => void) | null
  start(slice?: number): void
  stop(): void
}

interface Parts {
  recorder: ClipRecorder
  stream: MediaStream
  context: AudioContext
  chunks: Blob[]
  started: number
  timer: number
  frame: number
  live?: LiveDictation
  /** The length cap stopped the recording on its own: its result goes here. */
  onCapped?: (recording: Recording) => void
  /** Only waiting for a voice: nothing is recording yet, and `take` makes it a recording. */
  waiting?: SampleRecorder
  /** Starts Hermes' live words, from what `waiting` kept. */
  goLive?: (live: LiveOptions) => void
}

/** More of the recording than this missing from the stream (a capture that stalled) sends the whole recording instead. */
const LIVE_GAP_S = 0.5

/** The phone's longest voice message. */
export const MAX_RECORDING_S = 10 * 60

const MIME = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

/**
 * The microphone, for a recording: started, then stopped for its audio or
 * cancelled. Its level (0 to 1) moves the meter while it records: heard
 * each frame through `onLevel`, never React state, so the composer and the
 * call aren't drawn again sixty times a second (desktop#545).
 */
export function useRecorder() {
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const level = useRef(0)
  const levelListeners = useRef(new Set<(level: number) => void>())
  const hearLevel = (value: number) => {
    level.current = value
    for (const listener of [...levelListeners.current]) listener(value)
  }
  const [error, setError] = useState<string | null>(null)
  const parts = useRef<Parts | null>(null)
  const stopping = useRef<((recording: Recording | null) => void) | null>(null)
  // Counts starts and cancels: a start whose microphone arrives after a cancel (or a hang-up) lets it go.
  const generation = useRef(0)

  const release = useCallback(() => {
    const current = parts.current
    parts.current = null
    if (!current) return
    window.clearInterval(current.timer)
    cancelAnimationFrame(current.frame)
    current.stream.getTracks().forEach(track => track.stop())
    void current.context.close().catch(() => undefined)
    setRecording(false)
    hearLevel(0)
  }, [])

  useEffect(
    () => () => {
      generation.current++
      const done = stopping.current
      stopping.current = null
      done?.(null)
      parts.current?.live?.cancel()
      release()
    },
    [release]
  )

  const stop = useCallback((): Promise<Recording | null> => {
    const current = parts.current
    if (!current || current.recorder.state === 'inactive') return Promise.resolve(null)
    return new Promise(resolve => {
      stopping.current = resolve
      current.recorder.stop()
    })
  }, [])

  /** With `onVoice`, only waits for a voice: `onVoice` hears each moment one counts, until `take` or `cancel` (its `forget` starts the count over). */
  const start = useCallback(async (options?: { live?: LiveOptions; onCapped?: (recording: Recording) => void; onVoice?: (forget: () => void) => void }): Promise<boolean> => {
    if (parts.current) return true
    setError(null)
    setElapsed(0)
    const mine = ++generation.current
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    } catch (e) {
      // Cancelled meanwhile: not a failure.
      if (mine !== generation.current) return true
      const name = (e as { name?: string }).name
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : name === 'NotFoundError' ? 'missing' : String((e as Error).message ?? e))
      return false
    }
    if (mine !== generation.current || parts.current) {
      stream.getTracks().forEach(track => track.stop())
      return true
    }
    const onVoice = options?.onVoice
    const mime = onVoice ? 'audio/wav' : (MIME.find(type => MediaRecorder.isTypeSupported(type)) ?? '')
    const streams = !!options?.live && liveDictationAvailable(options.live.host, options.live.profile)
    let recorder: ClipRecorder
    let context: AudioContext | undefined
    let source: MediaStreamAudioSourceNode
    let analyser: AnalyserNode
    try {
      if (!onVoice) recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined) as unknown as ClipRecorder
      // At the stream's rate, so its samples go as they are; the recording keeps the microphone's own.
      try {
        context = streams || onVoice ? new AudioContext({ sampleRate: LIVE_SAMPLE_RATE }) : new AudioContext()
      } catch {
        context = new AudioContext()
      }
      recorder ??= new SampleRecorder(context.sampleRate)
      analyser = context.createAnalyser()
      analyser.fftSize = 512
      source = context.createMediaStreamSource(stream)
      source.connect(analyser)
    } catch (e) {
      // Nothing is kept until setup succeeds, so the microphone is let go here.
      stream.getTracks().forEach(track => track.stop())
      void context?.close().catch(() => undefined)
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
    const samples = new Uint8Array(analyser.fftSize)
    const chunks: Blob[] = []
    const current: Parts = { recorder, stream, context, chunks, started: performance.now(), timer: 0, frame: 0, onCapped: options?.onCapped }
    if (onVoice && recorder instanceof SampleRecorder) {
      const clip = recorder
      try {
        const detector = new TalkOverDetector(context.sampleRate)
        const tap = context.createScriptProcessor(1024, 1, 1)
        const silence = context.createGain()
        silence.gain.value = 0
        tap.onaudioprocess = event => {
          if (parts.current !== current) return
          const heard = event.inputBuffer.getChannelData(0)
          clip.hear(heard)
          current.live?.push(heard)
          if (!current.waiting) return
          clip.keepLast(KEPT_BEFORE_S)
          if (detector.hear(heard)) onVoice(() => detector.reset())
        }
        source.connect(tap)
        tap.connect(silence).connect(context.destination)
        void context.resume().catch(() => undefined)
      } catch {
        // The reply plays on; it just can't be talked over.
        stream.getTracks().forEach(track => track.stop())
        void context.close().catch(() => undefined)
        return false
      }
      current.waiting = clip
      const canStream = context.sampleRate === LIVE_SAMPLE_RATE
      current.goLive = live => {
        if (!canStream || !liveDictationAvailable(live.host, live.profile)) return
        const words = liveDictation(live)
        for (const kept of clip.kept) words.push(kept)
        current.live = words
      }
    } else if (streams && options?.live && context.sampleRate === LIVE_SAMPLE_RATE) {
      let live: LiveDictation | undefined
      try {
        // The same microphone and hold as the recording, not a second one.
        const tap = context.createScriptProcessor(1024, 1, 1)
        const silence = context.createGain()
        silence.gain.value = 0
        const stream = liveDictation(options.live)
        live = stream
        tap.onaudioprocess = event => {
          if (parts.current === current) stream.push(event.inputBuffer.getChannelData(0))
        }
        source.connect(tap)
        tap.connect(silence).connect(context.destination)
        current.live = stream
        void context.resume().catch(() => undefined)
      } catch {
        // The recording and its upload don't depend on the stream, which goes with the tap that failed.
        live?.cancel()
        current.live = undefined
      }
    }
    const meter = () => {
      analyser.getByteTimeDomainData(samples)
      let peak = 0
      for (const sample of samples) peak = Math.max(peak, Math.abs(sample - 128) / 128)
      hearLevel(Math.max(peak, level.current * 0.85))
      current.frame = requestAnimationFrame(meter)
    }
    current.frame = requestAnimationFrame(meter)
    current.timer = window.setInterval(() => {
      if (current.waiting) return
      const seconds = (performance.now() - current.started) / 1000
      setElapsed(seconds)
      if (seconds >= MAX_RECORDING_S && recorder.state === 'recording') recorder.stop()
    }, 250)
    recorder.ondataavailable = event => {
      if (event.data.size) chunks.push(event.data)
    }
    recorder.onstop = () => {
      // A cancelled recorder's stop, queued before its cancel, never ends a newer recording or takes its result.
      if (parts.current !== current) return
      const duration = (performance.now() - current.started) / 1000
      const type = recorder.mimeType || mime || 'audio/webm'
      release()
      const done = stopping.current
      stopping.current = null
      const result: Recording | null = chunks.length ? { blob: new Blob(chunks, { type }), mime: type.split(';')[0]!, duration } : null
      const live = current.live
      // Nobody waits for a recording the length cap stopped on its own: it goes to onCapped (when one
      // was given), else its stream goes with it.
      if (!done) {
        if (!result) return live?.cancel()
        if (live && duration - live.heardSeconds <= LIVE_GAP_S) result.live = live.end()
        else live?.cancel()
        current.onCapped?.(result)
        return
      }
      if (live && result && duration - live.heardSeconds <= LIVE_GAP_S) result.live = live.end()
      else live?.cancel()
      done(result)
    }
    parts.current = current
    try {
      recorder.start(1000)
    } catch (e) {
      current.live?.cancel()
      release()
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
    if (!current.waiting) setRecording(true)
    return true
  }, [release])

  /** Makes the microphone that waited for a voice (`onVoice`) a recording, from just before that voice; false when none waits. */
  const take = useCallback((live?: LiveOptions): boolean => {
    const current = parts.current
    const clip = current?.waiting
    if (!current || !clip) return false
    current.waiting = undefined
    current.started = performance.now() - clip.seconds * 1000
    if (live) current.goLive?.(live)
    setElapsed(clip.seconds)
    setRecording(true)
    return true
  }, [])

  const cancel = useCallback(() => {
    generation.current++
    const current = parts.current
    const done = stopping.current
    stopping.current = null
    done?.(null)
    current?.live?.cancel()
    if (current && current.recorder.state !== 'inactive') {
      current.recorder.onstop = null
      current.recorder.stop()
    }
    release()
  }, [release])

  /** Hears the level each frame while recording, and 0 when it ends; returns the unsubscribe. */
  const onLevel = useCallback((listener: (level: number) => void) => {
    levelListeners.current.add(listener)
    return () => void levelListeners.current.delete(listener)
  }, [])

  return { recording, elapsed, onLevel, error, start, take, stop, cancel, clearError: () => setError(null) }
}
