/**
 * Reports the bot's Bot Chat draws while a live call is attached to it, after
 * the phone's noteChatReport/queueWorkUpdate (VoiceBackgroundJobs): the
 * coordinator's hidden work-update turns show as assistant replies with no
 * user item before them. The call's own requests and the user's typed
 * messages have a user item, so they are never spoken this way.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

export interface ChatReport {
  /** The assistant item's key: one report is handed over once. */
  id: string
  text: string
}

/** The shape of transcript items this tracker reads (transcript.ts TranscriptItem). */
export interface ReportItemLike {
  kind: string
  commentaryOf?: string
  key: string
  text?: string
  streaming?: boolean
}

export const MAX_REPORT_CHARACTERS = 2_000
export const MAX_REPORTS = 8

/** A report clipped to a spoken length, as the phone clips a work update. */
export function clipReport(text: string, limit = MAX_REPORT_CHARACTERS): string {
  const trimmed = text.trim()
  return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed
}

/** What a live model is told to relay a coordinator report (not UI copy). */
export const REPORT_PROMPT_LEAD = '[Background work update.'
export const reportPrompt = (report: ChatReport | string) => {
  const text = typeof report === 'string' ? report : report.text
  return `${REPORT_PROMPT_LEAD} The bot's workstream reported this in its Bot Chat while the call was on. Tell the user in a line or two, in the language we have been speaking, then stop: ${text}]`
}

/**
 * Follows a chat's transcript items and answers with newly arrived
 * unsolicited assistant replies: settled replies with no new user item
 * before them. The baseline is the history at the call's start, so old
 * replies are never spoken; reported keys and texts stay remembered, so a
 * reconnected transcript doesn't speak the same report twice.
 */
export class ChatReportTracker {
  private known = new Set<string>()
  private reportedTexts = new Set<string>()
  private baselineTexts = new Set<string>()
  private cursor: string | null = null
  private pendingUser = false

  constructor(items: readonly ReportItemLike[] = []) {
    this.baseline(items)
  }

  private baseline(items: readonly ReportItemLike[]): void {
    this.known = new Set(items.map(item => item.key))
    this.reportedTexts = new Set()
    this.baselineTexts = new Set()
    this.cursor = items.at(-1)?.key ?? null
    let pending = false
    for (const item of items) {
      if (item.kind === 'user') pending = true
      else if (item.kind === 'assistant' && !item.commentaryOf) {
        pending = false
        const text = typeof item.text === 'string' ? item.text.trim() : ''
        if (text) this.baselineTexts.add(text)
      }
    }
    this.pendingUser = pending
  }

  /** Feeds the transcript as it is now; answers the reports new since the last feed. */
  push(items: readonly ReportItemLike[]): ChatReport[] {
    const out: ChatReport[] = []
    let start = 0
    if (this.cursor !== null) {
      let found = -1
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i]!.key === this.cursor) {
          found = i
          break
        }
      }
      if (found >= 0) start = found + 1
      else {
        // The transcript was replaced (a reconnect): scan it again, keeping the baseline texts out.
        start = 0
        this.pendingUser = false
      }
    }
    let pending = this.pendingUser
    for (let i = start; i < items.length; i++) {
      const item = items[i]!
      if (item.kind === 'user') {
        this.known.add(item.key)
        pending = true
        this.cursor = item.key
        continue
      }
      if (item.kind === 'assistant' && !item.commentaryOf) {
        if (item.streaming === true) {
          // Wait for the reply to settle: leave the cursor before it, so later items stay in order.
          break
        }
        const text = typeof item.text === 'string' ? item.text.trim() : ''
        const fresh = !this.known.has(item.key)
        this.known.add(item.key)
        if (fresh && !pending && text && !this.baselineTexts.has(text) && !this.reportedTexts.has(text)) {
          out.push({ id: item.key, text: clipReport(text) })
          this.reportedTexts.add(text)
        }
        pending = false
        this.cursor = item.key
        continue
      }
      if ((item as { streaming?: boolean }).streaming === true) break
      this.cursor = item.key
    }
    this.pendingUser = pending
    return out
  }
}

/**
 * Hands reports to a live call's own updates queue once each. Reports that
 * went straight to the model are marked spoken when `enqueue` takes them;
 * prompts queued for a quiet moment are marked spoken by the returned
 * `reportSent(prompt)` once the component actually sends them, so a mode
 * switch before then leaves the report for the new mode to relay. An
 * `enqueue` that cannot take a prompt yet (a GPT-Live session still opening)
 * is retried. Mounted by each live voice mode.
 */
export function useChatReports(
  reports: readonly ChatReport[] | undefined,
  onReportSpoken: ((id: string) => void) | undefined,
  enqueue: (prompt: string) => boolean,
  enabled = true,
  queue?: string[]
): (prompt: string) => void {
  const handled = useRef(new Set<string>())
  const pending = useRef(new Map<string, string>())
  const retry = useRef<number | null>(null)
  const [, bump] = useState(0)
  const latest = useRef({ onReportSpoken, enqueue, queue })
  latest.current = { onReportSpoken, enqueue, queue }
  useEffect(() => {
    if (!enabled) return
    let waiting = false
    for (const report of reports ?? []) {
      if (handled.current.has(report.id)) continue
      const prompt = reportPrompt(report)
      if (queue) {
        // Keep at most MAX_REPORTS queued: drop the oldest report prompt before adding another.
        let count = queue.reduce((total, text) => total + (text.startsWith(REPORT_PROMPT_LEAD) ? 1 : 0), 0)
        while (count >= MAX_REPORTS) {
          const oldest = queue.findIndex(text => text.startsWith(REPORT_PROMPT_LEAD))
          if (oldest < 0) break
          const dropped = queue.splice(oldest, 1)[0]!
          const droppedId = pending.current.get(dropped)
          if (droppedId) {
            pending.current.delete(dropped)
            latest.current.onReportSpoken?.(droppedId)
          }
          count -= 1
        }
      }
      if (!latest.current.enqueue(prompt)) {
        waiting = true
        break
      }
      handled.current.add(report.id)
      if (queue) pending.current.set(prompt, report.id)
      else latest.current.onReportSpoken?.(report.id)
    }
    if (waiting) {
      retry.current = window.setTimeout(() => {
        retry.current = null
        bump(n => n + 1)
      }, 500)
    }
    return () => {
      if (retry.current !== null) {
        window.clearTimeout(retry.current)
        retry.current = null
      }
    }
  })
  return useCallback((prompt: string) => {
    const id = pending.current.get(prompt)
    if (!id) return
    pending.current.delete(prompt)
    latest.current.onReportSpoken?.(id)
  }, [])
}
