/** Transcript evidence, not an audio-playback receipt. Match only answer data,
 * never the surrounding instructions, title or user's question. */
function tokens(text: string) {
  return new Set(text.toLowerCase().replace(/\b[a-z]+n['’]t\b/g, 'not').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
}

// Bind each quantity to its unit. A different number elsewhere in a multipart
// reply is not evidence that the requested duration was spoken.
function quantities(text: string) {
  return text.toLowerCase().match(/\p{N}+(?:[.,]\p{N}+)?\s*(?:minutes?|hours?|seconds?|heures?|secondes?|min|km|miles?)\b/gu)?.map(s => s.replace(/\s+/g, '')) ?? []
}

export function saidAnswer(answer: string, transcript: string): boolean {
  const said = tokens(transcript)
  const words = [...tokens(answer)]
  if (!words.length) return false
  // A denial that merely echoes the subject is not an answer.
  const negates = (word: string) => /^(not|never|no|cannot|pas|nicht)$/.test(word)
  if ([...said].some(negates) !== words.some(negates)) return false
  const numbers = words.filter(word => /^\p{N}+$/u.test(word))
  if (!numbers.every(word => said.has(word))) return false
  const units = quantities(answer)
  if (units.length) {
    const heard = new Set(quantities(transcript))
    if (!units.every(unit => heard.has(unit))) return false
    // Short answers like “43 minutes” stand alone. If both sides name a
    // subject, don't accept unrelated news containing the same duration.
    const subjects = (text: string) => [...tokens(text)].filter(word => !/^(?:\p{N}+|a|an|i|it|its|the|this|that|is|are|of|in|at|to|and|for|on|you|your|with|from|as|was|will|be|takes?|about|around|minutes?|hours?|seconds?|heures?|secondes?|min|km|miles?)$/u.test(word))
    const topic = subjects(answer)
    if (!topic.length || !subjects(transcript).length) return true
    // A pending update cannot borrow the previous subject's duration.
    // Conservative: topic and quantity must share a clause, so a paraphrase
    // split across sentences ("You asked about the route. It takes 43 minutes.")
    // is not credited; the result may get one unnecessary reminder instead of
    // risking a false receipt for another pending result with that duration.
    const clauses = transcript.split(/[!?;。！？\n]|\.(?!\d)|\b(?:and|but|et|mais)\b/iu)
    return clauses.some(clause => {
      const local = tokens(clause)
      return topic.some(word => local.has(word)) && quantities(clause).some(unit => units.includes(unit))
    })
  }
  const anchors = words.filter(word => !/^(a|i|it|an|the|is|are|of|in|at|to|and|for|on|you|your|this|that|with|from|as|was|will|be|have|has|all)$/.test(word))
  const evidence = anchors.length ? anchors : words
  return evidence.filter(word => said.has(word)).length >= Math.min(3, evidence.length)
}

/** A transcript cannot prove audibility, but a missing or blocked output
 * path can rule it out. Require the current peer's live audio track. */
export function playbackAvailable(audio: HTMLAudioElement | null): boolean {
  if (!audio || audio.paused || audio.muted || audio.volume === 0 || audio.error) return false
  const stream = audio.srcObject
  return !!stream && 'getAudioTracks' in stream && stream.getAudioTracks().some(track =>
    track.enabled && !track.muted && track.readyState === 'live')
}

interface Answer {
  prompt: string
  data: string
  delegation: string | null
  heard?: () => void
  attempts: number
  exposed: boolean
  due: number
}

/** Owned by one call. A reconnect invalidates a delegation, not the answer.
 * No timer can submit a request: the only retry is the model context. */
export class GptLiveAnswers {
  constructor(private trace?: (stage: string) => void) {}

  private answers: Answer[] = []
  private userUntil = 0
  private modelUntil = 0
  private output = ''
  private interrupted = false

  add(prompt: string, data: string, delegation: string | null, heard?: () => void, now = Date.now()) {
    // Allow a coincident input delta to arrive before asking for speech.
    this.trace?.('Result received; awaiting quiet')
    this.answers.push({ prompt, data: data.slice(0, 6000), delegation, heard, attempts: 0, exposed: false, due: now + 500 })
  }

  input(final: boolean, now = Date.now()) {
    this.userUntil = now + (final ? 2000 : 6000)
    this.interrupted = true
    this.output = ''
  }

  outputDelta(text: string, now = Date.now()) {
    if (now >= this.userUntil && !this.output) this.interrupted = false
    this.modelUntil = now + 6000
    this.output += text
  }

  finished(text: string, now = Date.now(), playing = true) {
    this.modelUntil = now + 1000
    const words = text.trim() || this.output
    this.output = ''
    if (this.interrupted) return
    if (!playing) {
      if (this.answers.some(item => item.exposed)) this.trace?.('Output not acknowledged: playback unavailable')
      return
    }
    const matches = this.answers.filter(item => item.exposed && saidAnswer(item.data, words))
    if (matches.length === 1 && this.answers.length > 1) {
      // Don't credit a shorter result if the speaker named the longer
      // one's details but paraphrased its remaining values.
      const anchors = (text: string) => [...tokens(text)].filter(word => !/^(the|a|an|at|is|and|to|of|in|on|for|it)$/.test(word))
      const short = anchors(matches[0]!.data)
      const spoken = tokens(words)
      if (this.answers.some(item => {
        if (!item.exposed || item === matches[0]) return false
        const longer = anchors(item.data)
        return short.every(word => longer.includes(word)) && longer.some(word => !short.includes(word) && spoken.has(word))
      })) return
    }
    if (matches.length > 1) {
      const spoken = tokens(words)
      const groups = matches.map(item => tokens(item.data))
      const counts = new Map<string, number>()
      for (const group of groups) for (const word of group) counts.set(word, (counts.get(word) ?? 0) + 1)
      if (!groups.every(group => [...group].some(word => counts.get(word) === 1 && spoken.has(word) && !/^(the|a|an|at|is|and|to|of|in|on|for|it)$/.test(word)))) return
    }
    for (const match of matches) {
      this.trace?.('Result matched completed output transcript')
      this.answers.splice(this.answers.indexOf(match), 1)
      match.heard?.()
    }
  }

  /** Nobody is speaking, or about to answer something just given to the model. */
  quiet(now = Date.now()): boolean {
    return now >= this.userUntil && now >= this.modelUntil
  }

  reconnect() {
    this.userUntil = this.modelUntil = 0
    this.interrupted = true
    this.output = ''
    for (const item of this.answers) item.delegation = null
  }

  flush(send: (text: string, delegation: string | null) => boolean, now = Date.now()) {
    if (!this.quiet(now)) return
    const next = this.answers.find(item => item.attempts < 2)
    if (!next || now < next.due) return
    // A failed write may already have appended part of a chunked result.
    // Back off rather than repeating that prefix on every polling tick.
    const sent = send(next.prompt, next.attempts ? null : next.delegation)
    this.trace?.(!sent ? 'Result append failed' : next.attempts ? 'Result reminder appended' : 'Result appended to model')
    next.attempts++
    next.due = now + 6000
    if (!sent) return
    next.exposed = true
    this.modelUntil = next.due
    this.output = ''
    this.interrupted = false
  }
}
