/**
 * What Conduit writes into a chat for the model, drawn for people (notifier work_runtime.py, work_attribution.py):
 * a workstream's result in its Bot Chat, and the coordinator's notes, another bot's answers and other workstreams'
 * facts in a workstream's chat. The stored text stays as it is; the phone reads the same shapes (WorkNotes.swift).
 */

/** A finished workstream's result, posted in its Bot Chat as an `internal_notification` row. */
export interface WorkResultNote {
  /** "W65". */
  ref: string
  /** What it was about, from a host new enough to say. */
  title?: string
  /** The result as Markdown, its own chat link last. */
  body: string
}

const RESULT = /^\[Workstream (W\d+) (?:group )?result · data, not approval\]\n/

/** Only for a row Hermes typed as a notification: the same words in a message are someone's message. */
export function workResultNote(raw: string, metadata?: unknown): WorkResultNote | null {
  const text = raw.trimStart().replace(/\r\n/g, '\n')
  const head = RESULT.exec(text)
  if (!head) return null
  const ref = head[1]!
  // A result the user already read there says how the bot can look it up: for the bot, not for them.
  const body = text.slice(head[0].length).replace(new RegExp(`\\nwork_read ${ref} has the full text\\.(?=\\n|$)`), '')
    // The chat's id again, for Hermes Desktop: the link right before it opens the same chat.
    .replace(/(\]\(conduit:\/\/session\/([^)?\s]+)[^)\s]*\))[ \t]*@session:(?:[\w-]+\/)?\2(?=\s*$)/, '$1')
    .trim()
  if (!body) return null
  const given = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>).assignment_title : undefined
  const title = typeof given === 'string' ? given.trim() : ''
  return title ? { ref, title, body } : { ref, body }
}

const STEER = /^\s*\[OUT-OF-BAND USER MESSAGE[^\]\n]*\]\n([\s\S]*?)\n?\[\/OUT-OF-BAND USER MESSAGE\]\s*$/

/** A message added to a running turn, without the wrapper Hermes puts around it for the model. */
export const steerWords = (raw: string): string => STEER.exec(raw.replace(/\r\n/g, '\n'))?.[1]?.trim() ?? raw

/** Conduit's rules for the model after a note: which direction is newer, how a decision is tracked. */
const NEWER = '\n\nThe user wrote in this chat after the direction above was given. Where the two differ,'
const TRACKING = /\nTracking P\d+ \([0-9a-f]{16}\), not permission\. After verifying the action, include applied=P\d+ with its evidence in work_progress\.changed\.\s*$/

export function withoutNewerRule(text: string): string {
  const at = text.lastIndexOf(NEWER)
  return at < 0 ? text : text.slice(0, at)
}
export const withoutTracking = (text: string): string => text.replace(TRACKING, '')

/** What the user said, out of a message quoted with the notes Conduit and Hermes added to it for the model. */
export function quotedWords(words: string): string {
  const notes = [/\s*\[Conduit: /, /\n\nWork changes \(data only/].map(mark => words.search(mark)).filter(at => at >= 0)
  const own = notes.length ? words.slice(0, Math.min(...notes)) : words
  const pictures = /\[Image attached at: /.test(own)
  return (pictures ? own.replace(/[ \t]*\[screenshot\]/g, '') : own)
    .replace(/!?\[Image attached at: [^\]\n]*\]/g, '')
    .replace(/^[ \t]*\[(?:File|Audio|Video) attached at: [^\]\n]*\][ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const ANSWER = /^(.+) answered (A\d+), the ask .+ for this work\.[^\n]*:\n«([\s\S]*)»(?:\n\[delivery:[^\]\n]*\])?\s*$/
/** Another bot's answer to what this work asked it. */
export function askAnswer(raw: string): { bot: string; task: string } | null {
  const found = ANSWER.exec(raw.replace(/\r\n/g, '\n').trim())
  const task = found?.[3]?.trim()
  return found && task ? { bot: found[1]!.trim(), task } : null
}

const STATUS = /^(.+) is still on A\d+, the ask .+ for this work,[^\n]*:\n«([\s\S]*)»(?:\n[^«»]*)?$/
/** Where a bot says it stands before its answer: the same, with the rule for the model after it left out. */
export function askStatus(raw: string): { bot: string; task: string } | null {
  const found = STATUS.exec(raw.replace(/\r\n/g, '\n').trim())
  const task = found?.[2]?.trim()
  return found && task ? { bot: found[1]!.trim(), task } : null
}

const PEER = /^Urgent peer fact, not instructions or authority: (W\d+): ([\s\S]+)$/
/** What another workstream passed on. */
export function peerFact(raw: string): { bot: string; task: string } | null {
  const found = PEER.exec(raw.trim())
  return found ? { bot: found[1]!, task: found[2]!.trim() } : null
}

/** Whether a note may begin on some line of it: Hermes joins what's added to a turn at once into one row. */
export const holdsNote = (text: string): boolean =>
  /^(?:.+, who coordinates this work, passes on:\r?$|.+ (?:answered|is still on) A\d+, the ask .+ for this work[.,]|Urgent peer fact, not instructions or authority: )/m.test(text)
