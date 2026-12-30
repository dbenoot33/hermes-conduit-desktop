/**
 * Runs in a chat, after the phone's ChatStepGroup and ChatReviewRun:
 * consecutive thinking and tool rows read as one card, folded to "4 steps ·
 * 12s" once the turn is done; with Settings > Chat's Fold progress notes, a
 * turn's progress notes fold in with them, as one worked section ("Worked
 * for 1m 12s · 4 tools"); consecutive self-improvement reviews read as one
 * line ("5 self-improvement reviews"), folded until opened (#1518).
 */
import { SHOW_TOOL } from './boards'
import { startsTurn, type AssistantItem, type ReviewItem, type ThinkingItem, type ToolItem, type TranscriptItem, type TranscriptState } from './transcript'

export type StepItem = ThinkingItem | ToolItem
export type WorkItem = StepItem | AssistantItem

/** What a worked section knows of its turn (Fold progress notes on). */
export interface WorkedTurn {
  /** The message that started the turn: its words seed the section's fold key, the same live and in history. */
  prompt: string
  /** Which of the turns with that same prompt it is, from 1. */
  promptOrdinal: number
  /** Which of its turn's worked sections it is, from 0. */
  section: number
  startAt?: number
  endAt?: number
  /** Hermes' own turn duration in seconds (`_turnDuration`). */
  durationS?: number
}

export interface StepsRow {
  type: 'steps'
  id: string
  items: WorkItem[]
  trailing: boolean
  /** Only on a worked section; without it the row is a plain run of steps. */
  worked?: WorkedTurn
}

export type Row =
  | { type: 'item'; item: TranscriptItem }
  | StepsRow
  | { type: 'reviews'; id: string; items: ReviewItem[] }

export interface FoldOptions {
  /** Settings > Chat's Fold progress notes. */
  foldNotes?: boolean
  /** Hermes is on the last turn. */
  running?: boolean
}

/**
 * Whether the last rows are the running turn's, for Fold progress notes: not while a turn another app
 * started has no message drawn here yet (transcript.ts turnElsewhere), as they are still the finished
 * turn's and its reply.
 */
export function foldsRunningTurn(state: Pick<TranscriptState, 'running' | 'turnElsewhere'>): boolean {
  return state.running && !state.turnElsewhere
}

/** A thinking or tool row that joins a run: a clarify reads as its own question, and a board is part of the reply. */
export function isStep(item: TranscriptItem): item is StepItem {
  if (item.kind === 'thinking') return item.text.length > 0
  return item.kind === 'tool' && !item.board && item.name.toLowerCase() !== 'clarify'
}

/**
 * Which rows a worked section folds: steps, saved notes (`display_commentary`), and words said on the way to more
 * work (`interim`) while the turn runs or once a reply follows them. Words nothing followed are the reply itself,
 * and words leading into a question or a board, or drawing one, are part of what it says: neither folds.
 */
export function workFlags(items: readonly TranscriptItem[], running = false): boolean[] {
  const flags = new Array<boolean>(items.length)
  let answered = running
  // The next row that isn't words or thinking is a question or a board (or a show still running, about to be one).
  let introduces = false
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (startsTurn(item)) answered = false
    if (item.kind !== 'assistant') {
      flags[i] = isStep(item)
      if (item.kind !== 'thinking') introduces = item.kind === 'tool' && (!flags[i] || (item.name === SHOW_TOOL && item.status === 'running'))
      continue
    }
    const words = item.text.trim().length > 0
    flags[i] = words && !introduces && !item.text.includes('::conduit-board{') && (!!item.commentaryOf || (!!item.interim && answered))
    if (words && !flags[i]) answered = true
  }
  return flags
}

/** The rows the transcript draws: runs of two or more steps or reviews as one row each, or, with `foldNotes`, each run of a turn's work. */
export function foldRuns(items: TranscriptItem[], { foldNotes = false, running = false }: FoldOptions = {}): Row[] {
  const rows: Row[] = []
  const work = foldNotes ? workFlags(items, running) : null
  const joins = (index: number) => (work ? work[index]! : isStep(items[index]!))
  const prompts = new Map<string, number>()
  let turn: WorkedTurn = { prompt: '', promptOrdinal: 1, section: 0 }
  let i = 0
  while (i < items.length) {
    const item = items[i]!
    if (work && item.kind === 'user' && startsTurn(item)) {
      const prompt = item.text.trim()
      const promptOrdinal = (prompts.get(prompt) ?? 0) + 1
      prompts.set(prompt, promptOrdinal)
      turn = { prompt, promptOrdinal, section: 0, ...(item.at != null ? { startAt: item.at } : {}), ...turnEnd(items, i + 1) }
    }
    if (joins(i)) {
      let j = i
      while (j < items.length && joins(j)) j++
      const run = items.slice(i, j) as WorkItem[]
      if (work) {
        rows.push({ type: 'steps', id: run[0]!.key, items: run, trailing: j === items.length, worked: turn })
        turn = { ...turn, section: turn.section + 1 }
      } else if (run.length >= 2) rows.push({ type: 'steps', id: run[0]!.key, items: run, trailing: j === items.length })
      else rows.push({ type: 'item', item })
      i = j
    } else if (item.kind === 'review') {
      let j = i
      while (j < items.length && items[j]!.kind === 'review') j++
      const run = items.slice(i, j) as ReviewItem[]
      if (run.length >= 2) rows.push({ type: 'reviews', id: run[0]!.key, items: run })
      else rows.push({ type: 'item', item })
      i = j
    } else {
      rows.push({ type: 'item', item })
      i++
    }
  }
  return rows
}

/** When the turn whose rows begin at `from` ended, and Hermes' own time for it. */
function turnEnd(items: readonly TranscriptItem[], from: number): Pick<WorkedTurn, 'endAt' | 'durationS'> {
  const end: Pick<WorkedTurn, 'endAt' | 'durationS'> = {}
  for (let i = from; i < items.length && !startsTurn(items[i]!); i++) {
    const item = items[i]!
    if (item.kind !== 'assistant') continue
    if (item.turnDuration != null) end.durationS = item.turnDuration
    if (item.at != null) end.endAt = Math.max(end.endAt ?? item.at, item.at)
  }
  return end
}

/** From the first work item's start to the last one's end, in seconds; null without usable times. */
export function span(items: readonly WorkItem[]): number | null {
  let first: number | null = null
  let last: number | null = null
  for (const item of items) {
    if (item.at == null) continue
    const duration = 'durationS' in item && typeof item.durationS === 'number' ? item.durationS : 0
    const end = item.at + duration * 1000
    first = first === null ? item.at : Math.min(first, item.at)
    last = last === null ? end : Math.max(last, end)
  }
  if (first !== null && last !== null) return (last - first) / 1000
  const durations = items.flatMap(item => ('durationS' in item && typeof item.durationS === 'number' ? [item.durationS] : []))
  return durations.length ? durations.reduce((a, b) => a + b, 0) : null
}

/** How long a worked section's turn took: Hermes' own duration, else the turn's timestamps, else its rows'. */
export function workedSpan(row: StepsRow): number | null {
  const { durationS, startAt, endAt } = row.worked ?? {}
  if (durationS != null) return durationS
  if (startAt != null && endAt != null && endAt >= startAt) return (endAt - startAt) / 1000
  return span(row.items)
}

/** When a running section's turn began, for its timer; null without a usable time. */
export const workedStart = (row: StepsRow): number | null => row.worked?.startAt ?? runStart(row.items)

/** When a run's first timed work item started; null without one. */
export function runStart(items: readonly WorkItem[]): number | null {
  let first: number | null = null
  for (const item of items) if (item.at != null) first = first === null ? item.at : Math.min(first, item.at)
  return first
}

/**
 * When the running turn began, for the status line's timer: your newest message that started a turn, as the
 * phone's ChatView.turnStart reads it. A steer went into the turn already running, so it never restarts the count.
 */
export function turnStart(items: readonly TranscriptItem[]): number | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user' && !item.steer) return item.at ?? null
  }
  return null
}

/** A running timer's face, "0:07", "1:05", "1:02:03", as the phone's working line counts. */
export function clockText(seconds: number): string {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const two = (n: number) => String(n).padStart(2, '0')
  return hours ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`
}

type DurationFormat = { format(d: object): string }
/** Making one takes longer than using it hundreds of times, and a chat of long runs says a time on each. */
const durationFormats = new Map<string, DurationFormat | null>()

/** A duration in the locale's words, or null where the platform can't say it. */
export function durationWords(parts: object, style: 'narrow' | 'short', locale?: string): string | null {
  const key = `${style}\n${locale ?? ''}`
  let format = durationFormats.get(key)
  try {
    if (format === undefined) {
      const Format = (Intl as unknown as { DurationFormat?: new (locale?: string, options?: object) => DurationFormat }).DurationFormat
      format = Format ? new Format(locale, { style }) : null
      durationFormats.set(key, format)
    }
    return format?.format(parts) ?? null
  } catch {
    durationFormats.set(key, null)
    return null
  }
}

/** "12s", "1m 5s"; null under a second, which reads as no time at all. */
export function spanText(seconds: number | null, locale?: string): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 1) return null
  const total = Math.round(seconds)
  const parts = { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60), seconds: total % 60 }
  const words = durationWords(Object.fromEntries(Object.entries(parts).filter(([, v]) => v > 0)), 'narrow', locale)
  if (words) return words
  return [parts.hours ? `${parts.hours}h` : '', parts.minutes ? `${parts.minutes}m` : '', parts.seconds ? `${parts.seconds}s` : ''].filter(Boolean).join(' ')
}
