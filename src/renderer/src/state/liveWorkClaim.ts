/**
 * A live voice that says work is done, or that it's about to do it, without
 * handing anything over (hermes-conduit issue 5324): "I've created the note."
 * with no tool called. Nothing runs, and nothing on the call shows it.
 *
 * Kept from what happened on the call: the user asked for something, and
 * nothing was handed over since. Only then are the voice's own words read, and
 * it's told that nothing ran. Conduit never sends the request itself on such a
 * guess. English only; the rule in every call's instructions covers the other
 * languages. The phone's twin is Shared/GeminiLive/LiveWorkClaim.swift.
 */

/** The voice has this long after its turn to make the call it talked about. */
export const CLAIM_GRACE_MS = 4000
/** A transcript lags the voice: how long after a call or a reply words said before it can still come in. */
export const LATE_WORDS_MS = 3000
/** What Conduit told the voice is what its next reply is about, if that comes this soon. */
export const TOLD_MS = 30_000

/**
 * Tools that only look something up: calling one does nothing the user asked to have done. A tool with an effect,
 * however small (a card on the screen, asking first), can make "I've added it" true, so it counts. So do list_jobs,
 * read_last_reply and read_chat: what they return can say that earlier work is done.
 */
const LOOKUPS = new Set(['web_search', 'recall_memory', 'find_chat', 'open_chat'])
/**
 * What the host lists (/voice-tools) starts with this, and a call only reads it (the plugin's VOICE_ACTIONS); the
 * call's look at the browser too.
 */
const PHONE_READ = 'conduit_'
/** The same, as GPT-Live marks them on a delegation. The phone's reads aren't here: their markers come from the host. */
const LOOKUP_MARKER = /^\s*(?:look\s*-?\s*up\s*:|find\s+(?:a\s+|the\s+|my\s+)?chats?\s*:|open\s+(?:the\s+|my\s+)?(?:chats?|conversations?)\b)/i
export const isLookupDelegation = (text: string): boolean => LOOKUP_MARKER.test(text)

const DONE_VERBS = 'created|updated|added|saved|sent|edited|deleted|removed|renamed|scheduled|booked|recorded|logged|set up|changed|moved'
const DO_VERBS = 'create|update|add|save|send|edit|delete|remove|rename|schedule|book|record|log|set up|change|move'
const THINGS = 'note|file|document|list|reminder|event|message|email|task|change|entry|page'
const THE = '(?:a|an|the|that|those|this|your) (?:[a-z]+ ){0,2}'
/** Not things to make: idioms, and what the voice can simply say, unless it goes somewhere ("a song to the playlist"). */
const NOT_THINGS = '(?! (?:up|on|my mind|the subject|the channel|(?:a|an|the|another|some) (?:[a-z-]+ ){0,2}(?:joke|poem|story|riddle|song|haiku|limerick|rhyme|idea)s?(?! (?:to|in|on|list|note|file)\\b))\\b)'
/** "I've created the note", "I just added that", "I've made the change". */
const DONE = new RegExp(`\\b(?:i've|i have|i)(?: (?:just|now|already|also|gone ahead and|went ahead and))* (?:(?:${DONE_VERBS})\\b${NOT_THINGS}|(?:made|written|wrote) ${THE}(?:${THINGS})s?\\b)`)
/** "The note has been updated", "Your reminder is set up". */
const DONE_TO = new RegExp(`\\b(?:the|your|that) (?:[a-z]+ ){0,2}(?:${THINGS})s? (?:has been|have been|is|are)(?: now)? (?:${DONE_VERBS}|written)\\b`)
const ALL_DONE = /^(?:(?:okay|ok|alright|great|sure|there|right)[, ]+)*(?:it's|that's|it is|that is|all)(?: (?:now|all))? (?:done|set|saved|updated|created|added|sent|scheduled|booked)$/
/** "Got it, I'll update it.", its opener apart so it doesn't count toward PROMISE_WORDS. */
const WILL_DO = new RegExp(
  `^(?:(?:okay|ok|sure|alright|all right|right|got it|yes|yep|of course|absolutely|no problem|sure thing|great)[, ]+)*((?:i'll|i will|i'm going to|let me)(?: (?:just|now|also|go ahead and))* (?:(?:${DO_VERBS})\\b${NOT_THINGS}|(?:make|write) ${THE}(?:${THINGS})s?\\b|write (?:that|this|it) down\\b).*)`
)
const HEDGE = /\b(?:can|could|should|shall|would|might|may|if|once|when|after|before|until|unless|not|never|nothing|unable|want me|wish)\b|n't\b/
/** A promise longer than this is an answer that happens to open like one. */
const PROMISE_WORDS = 12
/** "Actually, I haven't created it yet." */
const TAKEN_BACK = new RegExp(
  `\\b(?:haven't|have not|hasn't|has not|didn't|did not)(?: (?:actually|really|yet|been))* (?:${DONE_VERBS}|${DO_VERBS}|done|do|made|make|written|write)\\b|\\bnot yet\\b|\\b(?:isn't|wasn't|not) done\\b`
)
const DETERMINERS = new Set(['the', 'a', 'an', 'any', 'your', 'that', 'this'])
const NOT_NAMES = new Set(['i', 'you', 'we', 'they', 'it', 'yet', 'now', 'with', 'for', 'to', 'on', 'in', 'of', 'and', 'or', 'but', 'so', 'because', 'is', 'was', 'has', 'have', "isn't", "wasn't", "hasn't", "haven't"])
/** What a line names: up to three words after "the", "your" and the like. */
function named(text: string): Set<string> {
  const words = plain(text).match(/[a-z0-9'-]+/g) ?? []
  const found = new Set<string>()
  words.forEach((word, index) => {
    if (!DETERMINERS.has(word)) return
    for (const next of words.slice(index + 1, index + 4)) {
      if (NOT_NAMES.has(next) || DETERMINERS.has(next)) break
      found.add(next)
    }
  })
  return found
}
/**
 * Whether `line` takes `claim` back, and doesn't only say something else isn't done ("I haven't added the chart yet.").
 * In doubt it doesn't: nothing ran either way, so the note is still true.
 */
function takesBack(line: string, claim: string): boolean {
  if (!TAKEN_BACK.test(line)) return false
  const denied = named(line)
  const claimed = named(claim)
  return !denied.size || [...denied].some(word => claimed.has(word))
}
/** A question that only closes a reply: it doesn't put the work to the user. */
const CLOSING_QUESTION = /\b(?:anything|something|what) else\b/

interface Sentence {
  line: string
  asks: boolean
}
const plain = (text: string) => text.toLowerCase().replace(/\u2019/g, "'").trim()
const sentences = (text: string): Sentence[] =>
  (plain(text).match(/[^.!?\n]+[.!?\n]?/g) ?? []).map(part => ({ line: part.replace(/[.!?\n]+$/, '').trim(), asks: part.endsWith('?') })).filter(each => each.line)
/** The reply leaves the user something to answer about the work. */
const asksBack = (said: Sentence[]) => !!said.at(-1)?.asks && !CLOSING_QUESTION.test(said.at(-1)!.line)

/** Whether the voice's words say work was done, or is about to be. */
export function claimsWork(text: string): boolean {
  const said = sentences(text)
  const waits = asksBack(said)
  return said.some(({ line, asks }, index) => {
    if (asks || said.slice(index + 1).some(later => takesBack(later.line, line))) return false
    if (ALL_DONE.test(line)) return true
    const done = DONE.exec(line) ?? DONE_TO.exec(line)
    // "If I've created …", "I can't say the note has been …": only what comes first can take it back.
    if (done && !HEDGE.test(line.slice(0, done.index))) return true
    const promise = WILL_DO.exec(line)?.[1]
    // "I'll send it to Alex. Is that right?" waits for the answer.
    return !!promise && !waits && promise.split(/\s+/).length <= PROMISE_WORDS && !HEDGE.test(line)
  })
}

const PLEASANTRY = /^(?:(?:thanks|thank you|okay|ok|great|cool|nice|perfect|awesome|good|got it|alright|wow|hello|hi|hey|bye|goodbye|so much|very much|a lot)\b[\s,.!]*)+$/
const STATUS_QUESTION = /^(?:(?:so|and|but|okay|ok|hey|wait|um|uh|er|hmm|oh|well)[\s,.…]+)*(?:did|have you|has|is|are|was|were|what|when|where|which|who|why|how)\b/
const LEAD = "(?:(?:and|then|also|please|now|okay|ok|so|instead|just|actually|yes|no|can you|could you|would you|will you|go ahead and|i want you to|i need you to)[\\s,]+)*"
const ORDER = new RegExp(`^${LEAD}(?:${DO_VERBS}|make|put|write|tell|text|email|call|remind|remember)\\b`)
/** An order for what is already under discussion: it can answer a question that waits. */
const ORDER_FOR_IT = new RegExp(`^${LEAD}[a-z]+ (?:it|that|this)$`)
const CALLED_OFF = new RegExp(`^${LEAD}(?:never ?mind|forget (?:it|that|about it|about that)|cancel (?:it|that)$|scratch that|leave it$|don't bother|(?:don't|do not) (?:${DO_VERBS}|do|make|write)\\b)`)

export type Wants = 'work' | 'called off' | 'nothing'

/**
 * What the user's words want. `answering`: something waits on their answer (an approval, a question), so only an
 * order for something else is new work.
 */
export function wants(text: string, answering = false): Wants {
  const said = sentences(text)
  const clauses = said.flatMap(({ line }) => line.split(/[,;]+/).map(clause => clause.trim()).filter(Boolean))
  const orders = said.some(({ line }) => ORDER.test(line)) || clauses.some(clause => ORDER.test(clause))
  if (clauses.some(clause => CALLED_OFF.test(clause))) return clauses.some(clause => ORDER.test(clause) && !CALLED_OFF.test(clause)) ? 'work' : 'called off'
  if (answering) return clauses.some(clause => ORDER.test(clause) && !ORDER_FOR_IT.test(clause)) ? 'work' : 'nothing'
  // Beside a question about how things stand, only an order asks for work ("Is it done? I can't see it.").
  if (said.some(({ line }) => STATUS_QUESTION.test(line))) return orders ? 'work' : 'nothing'
  return said.some(({ line }) => !PLEASANTRY.test(line)) ? 'work' : 'nothing'
}

/** Told to the voice (written for the model, so not translated). `handOff`: how this mode hands work over. */
export const workClaimNote = (handOff: string): string =>
  `[Conduit: nothing has run for what the user last asked. You called nothing, so nothing was started, created, changed, saved or sent. If you told them it's done, or that you'd do it, put that right now: ${handOff}, with their complete request, and tell them in a few words that it wasn't done yet and you're doing it now. If it can't be done, say plainly that it isn't done. If they called it off, if a result earlier on this call or in this chat already told you it was done, or if you were only talking, leave it at that and don't mention this note.]`

export const ASK_THREAD_CLAIM_NOTE = workClaimNote('call the tool that does it (send_request if a request waited for their yes and they gave it, ask_thread when no other fits)')
export const DELEGATION_CLAIM_NOTE = workClaimNote('delegate it (an approval or question that waits is separate: only its own marker answers that)')

export class LiveWorkClaim {
  /** The user asked for something and nothing has been handed over since. */
  private owed = false
  /** `owed` as the utterance still being heard began. */
  private owedBefore = false
  /** The utterance still being heard went with a call already. */
  private taken = false
  /** A call came before any words of the user's: theirs are still on their way. */
  private wordsDue = false
  private heardSinceReply = false
  private actedSinceReply = false
  private actedAt = Number.NEGATIVE_INFINITY
  private heardAt = Number.NEGATIVE_INFINITY
  /** When the utterance last heard began: its later pieces are no newer words. */
  private startedAt = Number.NEGATIVE_INFINITY
  private toldAt = Number.NEGATIVE_INFINITY
  private notedAt = Number.NEGATIVE_INFINITY
  private claimedAt: number | null = null
  /** The reply that made the claim. */
  private claim = ''
  /** A claim in a reply that came before the words it answers. */
  private earlyClaimAt: number | null = null

  /**
   * The user's words: a whole utterance, or with `more` the same one so far. `saidAt`: when they were said, where the
   * mode knows. `answering`: see `wants`.
   */
  heard(text: string, { at = Date.now(), saidAt, more = false, answering = false }: { at?: number; saidAt?: number; more?: boolean; answering?: boolean } = {}): void {
    if (!text.trim()) return
    const justActed = at - LATE_WORDS_MS <= this.actedAt
    if (!more) {
      this.owedBefore = this.owed
      this.taken = saidAt !== undefined ? saidAt <= this.actedAt : this.wordsDue && justActed
      this.wordsDue = false
      this.startedAt = at
    }
    this.heardAt = at
    this.heardSinceReply = true
    // One utterance isn't split: its last words went with the call too, however late they come in.
    if (this.taken) return
    const wanted = wants(text, answering)
    if (wanted === 'called off') this.claimedAt = null
    // The next reply is about this request, not about what Conduit said before it.
    if (wanted === 'work') this.toldAt = Number.NEGATIVE_INFINITY
    this.owed = wanted === 'work' || (wanted === 'nothing' && this.owedBefore)
    if (wanted === 'work' && this.earlyClaimAt !== null && at - LATE_WORDS_MS <= this.earlyClaimAt) this.claimedAt = this.earlyClaimAt
    this.earlyClaimAt = null
    // Heard whole, it asked for nothing after all.
    if (!this.owed) this.claimedAt = null
  }

  /** The voice called a tool or delegated. */
  acted(tool?: string, at = Date.now()): void {
    if (tool && (LOOKUPS.has(tool) || tool.startsWith(PHONE_READ))) return
    this.wordsDue = !this.owed && !this.heardSinceReply
    this.settled(at)
  }

  /** Conduit carried out the user's words itself. */
  settled(at = Date.now()): void {
    this.owed = this.owedBefore = false
    this.taken = true
    this.claimedAt = this.earlyClaimAt = null
    this.actedAt = at
    this.actedSinceReply = true
  }

  /** Conduit told the voice something (a result, news): its next reply is about that, and may truly say work is done. */
  told(at = Date.now()): void {
    this.toldAt = at
  }

  /** The voice's words, once it finished or was cut off. */
  said(text: string, at = Date.now()): void {
    if (!text.trim()) return
    const aboutNews = at - this.toldAt <= TOLD_MS
    this.toldAt = Number.NEGATIVE_INFINITY
    const claims = !aboutNews && claimsWork(text)
    this.earlyClaimAt = null
    const earlier = this.claim
    if (claims) this.claim = text
    if (claims && this.owed) this.claimedAt = at
    else if (claims && !this.heardSinceReply && !this.actedSinceReply) this.earlyClaimAt = at
    else if (this.claimedAt !== null && !aboutNews) {
      const said = sentences(text)
      // It answered newer words without claiming anything, took it back, or asks about it.
      if (this.startedAt > this.claimedAt || said.some(each => takesBack(each.line, earlier)) || asksBack(said)) this.claimedAt = null
    }
    this.heardSinceReply = this.actedSinceReply = false
  }

  /** Whether a claim waits out its grace. */
  get isWaiting(): boolean {
    return this.claimedAt !== null
  }

  /** Whether to tell the voice now that nothing ran: once per request. */
  take(at = Date.now()): boolean {
    if (this.claimedAt === null || at - this.claimedAt < CLAIM_GRACE_MS || at - this.heardAt < CLAIM_GRACE_MS) return false
    this.claimedAt = null
    this.owed = this.owedBefore = false
    this.notedAt = at
    return true
  }

  /** The note never reached the voice: it's due again, unless the call moved on. */
  notSent(at = Date.now()): void {
    if (this.actedAt >= this.notedAt || this.heardAt >= this.notedAt) return
    this.owed = true
    this.claimedAt = at
  }
}
