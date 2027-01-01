import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import { runningTurnStart, type AssistantItem, type TranscriptItem, type TranscriptState } from './transcript'
import { connectionTitle } from './connections'
import { liveDoing } from './liveDoing'
import { readsRepliesAloud } from './readAloud'
import { spokenText } from './voice'

/**
 * What a screen reader hears of a chat, in one quiet line beside the
 * transcript (components/ReplyAnnouncer.tsx). The transcript itself is no
 * live region: a reply streams into it in fragments, tool cards bring their
 * raw input and output, and a finished reply is drawn anew, so a reader met
 * the same words over and over. The line says what Hermes is doing now and
 * then, the finished reply once, and what else comes in at the chat's end (a
 * command's output, a failed turn, a report). Never a chat's history, a tool's
 * details or a reply that was stopped; the questions Hermes waits on say
 * themselves (requestArrival.ts). It never moves the keyboard.
 */

/** How often the line may say what Hermes is doing: a long turn's steps change every second or two. */
export const PROGRESS_EVERY_MS = 10_000

/** How long the line keeps its words, so reading down the page later doesn't meet the reply twice. */
export const LINE_KEEPS_MS = 8000

const settled = (item: TranscriptItem): item is AssistantItem => item.kind === 'assistant' && !item.commentaryOf && !item.streaming && !!item.text.trim()

/** How often `text` stands among `items` as a finished reply. */
const timesSaid = (items: readonly TranscriptItem[], text: string) => items.filter(item => settled(item) && item.text.trim() === text).length

/**
 * The reply of the turn that ended between two draws of a chat, or null: no
 * turn ended, it was cut off, or it drew no reply. Rows read in again get new
 * keys, so an earlier reply is told by its words, counted: the same answer to
 * two questions is two replies.
 */
export function finishedReply(prev: TranscriptState, next: TranscriptState): AssistantItem | null {
  if (!prev.running) return null
  // A queued message can start the next turn within the same draw.
  const restarted = next.running && next.turnAt !== undefined && next.turnAt !== prev.turnAt
  if (next.running && !restarted) return null
  if (!next.running && next.turnEnd === 'cut') return null
  const ended = next.running ? next.items.slice(0, runningTurnStart(next)) : next.items
  const reply = ended.findLast(settled)
  if (!reply) return null
  const text = reply.text.trim()
  const before = prev.items.slice(0, runningTurnStart(prev))
  return timesSaid(ended, text) > timesSaid(before, text) ? reply : null
}

/** What came in at the chat's end between two draws, apart from replies, as it's said. */
export function arrivedNotes(prev: TranscriptState, next: TranscriptState): string[] {
  const last = prev.items[prev.items.length - 1]
  // Rows read in again, or older ones drawn above: the last one drawn before tells where the new ones begin.
  const from = last ? next.items.findIndex(item => item.key === last.key) + 1 : 0
  if (last && !from) return []
  return next.items.slice(from).flatMap(item => {
    if (item.key.startsWith('row-')) return []
    switch (item.kind) {
      case 'notice':
        return [item.text]
      case 'output':
        return [spokenText(item.text)]
      case 'cron':
        return [`${t('Report')}: ${item.job}`]
      case 'result':
        return [`${t('Report')}: ${[item.ref, item.title].filter(Boolean).join(' ')}`]
      case 'connection':
        return item.card.settled ? [] : [connectionTitle(item.card)]
      default:
        return []
    }
  }).filter(words => words.trim())
}

/** The finished reply as it's said: whole, or only that it's there (Settings › Chat, or a reply with nothing to say). */
export function replySaid(author: string, text: string, whole: boolean): string {
  const words = whole ? spokenText(text) : ''
  return words ? `${author}: ${words}` : t('{name}’s reply is ready.', { name: author })
}

export interface Said {
  /** Counts up, so the same words said again are a new line. */
  n: number
  text: string
}

/**
 * The line's words for the chat on screen. Only while the window is in use:
 * what came in behind another app is said on coming back, its newest only
 * (its notification said it meanwhile).
 */
export function useReplyAnnouncer({
  state,
  chat,
  loading,
  author,
  whole,
  waits,
  lapsed = 0,
  inCall = false,
  silent = () => false
}: {
  state: TranscriptState
  /** Which chat this is: another one's rows are its history. */
  chat: string
  loading: boolean
  author: string
  whole: boolean
  /** A card waits on the user: it says so itself, and Hermes isn't working meanwhile. */
  waits: boolean
  /** How many questions Hermes stopped waiting for: one more says so, as its card changed under the user. */
  lapsed?: number
  /** A voice call speaks this chat's replies, so the line leaves them, and what Hermes is doing, to it. */
  inCall?: boolean
  /** A reply that isn't for the user (one to a teammate, drawn folded). */
  silent?: (reply: AssistantItem) => boolean
}): Said {
  const [said, setSaid] = useState<Said>({ n: 0, text: '' })
  const seen = useRef<{ chat: string; state: TranscriptState; lapsed: number } | null>(null)
  const held = useRef<string | null>(null)
  const saidAt = useRef(0)

  const say = useCallback((text: string) => {
    saidAt.current = Date.now()
    setSaid(last => ({ n: last.n + 1, text }))
  }, [])

  useEffect(() => {
    if (loading) {
      seen.current = null
      return
    }
    const before = seen.current
    seen.current = { chat, state, lapsed }
    if (!before || before.chat !== chat) {
      held.current = null
      saidAt.current = 0
      setSaid(last => (last.text ? { n: last.n + 1, text: '' } : last))
      return
    }
    if (before.state === state && before.lapsed === lapsed) return
    const reply = finishedReply(before.state, state)
    // Read replies aloud speaks the reply as well: said here too, it would be heard twice at once.
    const spoken = inCall || readsRepliesAloud()
    const words = [...(reply && !spoken && !silent(reply) ? [replySaid(author, reply.text, whole)] : []), ...arrivedNotes(before.state, state), ...(lapsed > before.lapsed ? [`${t('Question from Hermes')}: ${t('No longer active')}`] : [])].join(' ')
    if (!words) return
    if (inUse()) say(words)
    else held.current = words
  }, [state, chat, loading, lapsed])

  useEffect(() => {
    const back = () => {
      if (!held.current || !inUse()) return
      const words = held.current
      held.current = null
      say(words)
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [say])

  const last = state.items[state.items.length - 1]
  const writes = last?.kind === 'assistant' && last.streaming
  const doing = state.running && !loading && !waits && !inCall && !writes ? (liveDoing(state.items, state.status) ?? t('Working…')) : null
  useEffect(() => {
    if (!doing) return
    const timer = setTimeout(() => inUse() && say(doing), Math.max(0, saidAt.current + PROGRESS_EVERY_MS - Date.now()))
    return () => clearTimeout(timer)
  }, [doing, chat, say])

  useEffect(() => {
    if (!said.text) return
    const quiet = setTimeout(() => setSaid(now => (now.n === said.n ? { n: now.n, text: '' } : now)), LINE_KEEPS_MS)
    return () => clearTimeout(quiet)
  }, [said])

  return said
}

const inUse = () => document.hasFocus() && document.visibilityState !== 'hidden'
