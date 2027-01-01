/**
 * How chats show Hermes' thinking and tool cards, from the profile's
 * `display` block, as the phone reads it. Thinking: Show is Hermes' own
 * `display.show_reasoning` on; while it's off, Conduit's
 * `display.conduit_thinking_on_request` tells On request (Show thinking in
 * a reply's ⋯) from Off. Unset reads as On request. Tool cards open:
 * Always is Hermes' `display.expand_tools` on; while it's off, Conduit's
 * `display.conduit_open_running_steps` tells While running (the run Hermes
 * is working on opens, then folds) from When I open them. Unset reads as
 * While running. Open thinking (issue 4257) is Conduit's own
 * `display.conduit_open_thinking`, Always, While running (the thoughts of
 * the turn Hermes is on open, then fold) or When I open them; unset or
 * anything else reads as When I open them. Fold progress notes is Conduit's
 * own `display.conduit_fold_progress_notes`: on, a turn's notes, thinking and
 * tools fold into one "Worked for 1m 12s" row; unset or anything else is off.
 * Proactive boards is Conduit's own `display.conduit_proactive_boards`,
 * which the plugin reads each turn: on, Hermes draws a board or a diagram
 * without being asked when it makes an answer clearly easier to understand;
 * unset or anything else is off. Read finished replies in full is Conduit's
 * own `display.conduit_read_whole_replies`, for screen readers: off, they
 * hear only that a reply is ready; unset or anything else is on.
 */
import { useEffect, useState } from 'react'
import { gateway } from '../gateway'

export type ThinkingMode = 'show' | 'on_request' | 'off'

export const THINKING_KEY = 'conduit.reasoning_display'

export type ToolCardsOpen = 'always' | 'running' | 'never'

export const TOOL_CARDS_OPEN_KEY = 'conduit.tool_cards_open'

export type ThinkingOpen = 'always' | 'running' | 'never'

/** The settings row's key, the config value itself. */
export const THINKING_OPEN_KEY = 'display.conduit_open_thinking'

/** The settings row's key, the config value itself. */
export const FOLD_NOTES_KEY = 'display.conduit_fold_progress_notes'

/** The settings row's key, the config value itself. */
export const PROACTIVE_BOARDS_KEY = 'display.conduit_proactive_boards'

/** The settings row's key, the config value itself. */
export const WHOLE_REPLIES_KEY = 'display.conduit_read_whole_replies'

export interface ChatDisplay {
  thinking: ThinkingMode
  /** `display.tool_progress` other than "off". */
  toolCards: boolean
  /** `display.expand_tools`: finished tool cards open with their details. */
  expandTools: boolean
  /** The run Hermes is working on opens by itself (Tool cards open isn't When I open them). */
  openRunningSteps: boolean
  /** Settings > Chat's Open thinking: when a thought's text opens by itself. */
  openThinking: ThinkingOpen
  /** Settings > Chat's Fold progress notes: a turn's notes fold with its steps, behind its worked row. */
  foldNotes: boolean
  /** `display.memory_notifications` other than off: self-improvement reviews show in chats. */
  showReviews: boolean
  /** Settings > Chat's Read finished replies in full: what a screen reader hears as a reply ends (replyAnnouncer.ts). */
  readWholeReplies: boolean
}

type Row = Record<string, unknown>
const object = (v: unknown): Row | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : null)

export const DEFAULT_DISPLAY: ChatDisplay = { thinking: 'show', toolCards: true, expandTools: false, openRunningSteps: true, openThinking: 'never', foldNotes: false, showReviews: true, readWholeReplies: true }

export function thinkingMode(config: unknown): ThinkingMode {
  const display = object(object(config)?.display) ?? {}
  if ((display.show_reasoning ?? true) === true) return 'show'
  return (display.conduit_thinking_on_request ?? true) === true ? 'on_request' : 'off'
}

export function toolCardsOpen(config: unknown): ToolCardsOpen {
  const display = object(object(config)?.display) ?? {}
  if (display.expand_tools === true) return 'always'
  return display.conduit_open_running_steps === false ? 'never' : 'running'
}

export function thinkingOpen(config: unknown): ThinkingOpen {
  const raw = object(object(config)?.display)?.conduit_open_thinking
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return value === 'always' || value === 'running' ? value : 'never'
}

/** Whether a thought's text opens before the reader picks: Always, or While running while its turn goes on. */
export const opensThought = (choice: ThinkingOpen, live: boolean) => choice === 'always' || (live && choice === 'running')

/** The config with the Tool cards open choice written; Always leaves Conduit's own key as it is. */
export function withToolCardsOpen(config: Row, choice: ToolCardsOpen): Row {
  const display: Row = { ...(object(config.display) ?? {}) }
  display.expand_tools = choice === 'always'
  if (choice !== 'always') display.conduit_open_running_steps = choice === 'running'
  return { ...config, display }
}

/** As the phone reads it: a bool as it is, any text but "off" shows. */
export function showsReviews(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  return typeof value === 'string' ? value.trim().toLowerCase() !== 'off' : true
}

export function chatDisplay(config: unknown): ChatDisplay {
  const display = object(object(config)?.display) ?? {}
  return {
    thinking: thinkingMode(config),
    toolCards: display.tool_progress !== 'off',
    expandTools: display.expand_tools === true,
    openRunningSteps: toolCardsOpen(config) !== 'never',
    openThinking: thinkingOpen(config),
    foldNotes: display.conduit_fold_progress_notes === true,
    showReviews: showsReviews(display.memory_notifications),
    readWholeReplies: display.conduit_read_whole_replies !== false
  }
}

/** The config with the Thinking choice written; Show leaves Conduit's own key as it is. */
export function withThinking(config: Row, mode: ThinkingMode): Row {
  const display: Row = { ...(object(config.display) ?? {}) }
  display.show_reasoning = mode === 'show'
  if (mode !== 'show') display.conduit_thinking_on_request = mode === 'on_request'
  return { ...config, display }
}

/** The open chat's profile display settings, read again on each `refresh` change (a visit to Settings). */
export function useChatDisplay(profile: string | undefined, connected: boolean, refresh: unknown): ChatDisplay {
  const [display, setDisplay] = useState<ChatDisplay>(DEFAULT_DISPLAY)
  useEffect(() => {
    if (!connected) return
    let live = true
    const path = profile && profile !== 'default' ? `/api/config?profile=${encodeURIComponent(profile)}` : '/api/config'
    gateway
      .http('GET', path)
      .then(config => live && setDisplay(chatDisplay(config)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [profile, connected, refresh])
  return display
}
