/**
 * Conduit handoff notes in a chat (notifier work_handoff.py, W13): a one-way
 * note another bot's chat handed to this bot's Bot Chat, or the receipt the
 * handoff's source chat shows for it. They are written as visible
 * `internal_notification` rows, no turn: the entry carries the selected words
 * and an `@image:`/`@file:` reference for the selected file, the source chat's
 * link and what it is; the receipt names the handoff, its state (queued,
 * delivered, acknowledged, failed) and the destination Bot Chat's link.
 *
 * The parser reads the note's first line and body; the clients draw it as a
 * card with the body as Markdown (links and files, as a report's are).
 */
export interface HandoffNote {
  /** The first line without its brackets, as the notifier wrote it. */
  title: string
  /** The lines after the first, trimmed: Markdown, with reference lines. */
  body: string
  isReceipt: boolean
  /** A receipt's handoff ref. */
  ref?: string
  /** A receipt's state. */
  status?: 'queued' | 'delivered' | 'acknowledged' | 'failed'
}

const ENTRY = /^\[Conduit handoff from (.+) · one-way, no reply asked for\]$/
const RECEIPT = /^\[Conduit handoff receipt (H\d{1,6}) · (queued|delivered|acknowledged|failed) for (.+)\]$/

/** The handoff note `raw` is, or null for any other note a chat holds. */
export function handoffNote(raw: string): HandoffNote | null {
  if (typeof raw !== 'string' || !raw.trimStart().startsWith('[Conduit handoff ')) return null
  const text = raw.trimStart().replace(/\r\n/g, '\n')
  const end = text.indexOf('\n')
  const first = (end >= 0 ? text.slice(0, end) : text).trim()
  const body = (end >= 0 ? text.slice(end + 1) : '').trim()
  const receipt = RECEIPT.exec(first)
  if (receipt) {
    return { title: first.slice(1, -1), body, isReceipt: true, ref: receipt[1], status: receipt[2] as HandoffNote['status'] }
  }
  if (ENTRY.test(first)) return { title: first.slice(1, -1), body, isReceipt: false }
  return null
}
