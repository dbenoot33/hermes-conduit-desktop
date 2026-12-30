import { t } from '../../../shared/i18n'
import type { OrbState } from '../vendor/thinking-orbs/engine.js'
import type { StepLimit } from './stepLimit'
import type { ToolItem, TranscriptItem } from './transcript'

/** "terminal" → "Ran a command", the way the phone names its tool steps. */
export function toolTitle(name: string, done: boolean): string {
  const known: Record<string, [string, string]> = {
    terminal: [t('Running a command'), t('Ran a command')],
    execute_code: [t('Running code'), t('Ran code')],
    read_file: [t('Reading a file'), t('Read a file')],
    write_file: [t('Writing a file'), t('Wrote a file')],
    patch: [t('Editing a file'), t('Edited a file')],
    search_files: [t('Searching files'), t('Searched files')],
    web_search: [t('Searching the web'), t('Searched the web')],
    web_extract: [t('Reading a page'), t('Read a page')],
    browser_navigate: [t('Opening a page'), t('Opened a page')],
    // Hermes' names for the shared browser beside the chat (shared/sharedBrowser.ts).
    desktop_preview: [t('Using the browser'), t('Used the browser')],
    drive_preview: [t('Using the browser'), t('Used the browser')],
    annotate_preview: [t('Pointing at the page'), t('Pointed at the page')],
    memory: [t('Updating memory'), t('Updated memory')],
    todo: [t('Updating the plan'), t('Updated the plan')],
    // Newer Hermes' name for it.
    todo_list: [t('Updating the plan'), t('Updated the plan')],
    delegate_task: [t('Handing off a task'), t('Handed off a task')]
  }
  const pair = known[name]
  if (pair) return done ? pair[1] : pair[0]
  const words = name.replace(/[_.-]+/g, ' ').trim()
  return done ? words.charAt(0).toUpperCase() + words.slice(1) : `${words.charAt(0).toUpperCase()}${words.slice(1)}…`
}

/** A legacy alias may supply the title, never the dispatch/board identity. */
export function toolItemTitle(item: ToolItem): string {
  const name = item.name.trim() ? item.name : 'tool'
  return toolTitle(name === 'tool' ? item.legacyTitleName ?? name : name, item.status === 'done')
}

/**
 * The tool a row shows: a card (`conduit_show`) or a plan, read under an older gateway's `tool_name` when its
 * `name` is blank (#1892, #1894). Only then, as the title: a current name always wins, even beside an alias a
 * resent start left. What the row runs (a command, a file edit) is never read from the alias.
 */
export function shownToolName(item: ToolItem): string {
  return !item.name.trim() || item.name === 'tool' ? item.legacyTitleName ?? item.name : item.name
}

/**
 * The open reply's line, for the bot's line in the Bots list and the chat's own status line, so both
 * say the same thing: Hermes' status when it sends one, Thinking… from the send until the first step
 * or word arrives, else the newest running step or thought. Null lets the Bots line say Working
 * rather than showing the chat's last message.
 */
export function liveDoing(items: readonly TranscriptItem[], status?: string | null): string | null {
  if (status) return status
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'user') return i === items.length - 1 ? t('Thinking…') : null
    if (item.kind === 'tool' && item.status === 'running' && !item.board) return toolItemTitle(item)
    if (item.kind === 'thinking' && item.streaming) return t('Thinking…')
    if (item.kind === 'assistant' && item.streaming) return null
  }
  return null
}

/** What the bar of a running step is drawn from: its own word on how far it is, else the longest it can last. */
export interface LiveBar {
  since?: number
  limit?: StepLimit
  fraction?: number
}

export const stepBar = (item: ToolItem): LiveBar | null =>
  item.status !== 'running' ? null
  : item.progress?.fraction !== undefined ? { fraction: item.progress.fraction }
  : item.limit && item.at != null ? { since: item.at, limit: item.limit }
  : null

/** The bar of the running step that line names, for the line to draw too. */
export function liveBar(items: readonly TranscriptItem[], status?: string | null): LiveBar | null {
  if (status) return null
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind === 'tool' && item.status === 'running' && !item.board) return stepBar(item)
    if (item.kind === 'user' || ((item.kind === 'thinking' || item.kind === 'assistant') && item.streaming)) return null
  }
  return null
}

export function stepTitle(step: { phase: string; tool?: string | null }): string | null {
  if (step.phase === 'thinking') return t('Thinking…')
  if (step.phase === 'approval') return t('Needs approval')
  if (step.phase === 'input') return t('Waiting for your answer')
  if (step.phase !== 'tool') return null
  const byCategory: Record<string, string> = {
    terminal: t('Running a command'),
    code: t('Running code'),
    files: t('Working with files'),
    web: t('Searching the web'),
    agents: t('Handing off a task'),
    memory: t('Updating memory'),
    images: t('Working with images'),
    planning: t('Updating the plan'),
    messages: t('Sending a message'),
    browser: t('Using the browser')
  }
  return byCategory[step.tool ?? ''] ?? t('Using a tool')
}

/**
 * The orb a step draws (components/Orb.tsx): searching while it looks things
 * up, solving while it runs or changes something, connecting while it hands
 * off or messages someone, composing while it thinks, else working. By tool
 * name, as Hermes calls it.
 */
export function orbForTool(name: string | null | undefined): OrbState {
  const tool = (name ?? '').toLowerCase()
  // The task list, under both its names: not a listing.
  if (!tool || tool === 'todo' || tool === 'todo_list') return 'working'
  if (/search|read|extract|browser|fetch|recall|lookup|find|grep|list|vision/.test(tool)) return 'searching'
  if (/terminal|exec|code|patch|write|edit|shell|process|run/.test(tool)) return 'solving'
  if (/delegate|message|send|mcp_|handoff/.test(tool)) return 'connecting'
  return 'working'
}

/** The orb a background chat's step draws, by the category the plugin notes (GET /live-steps). */
export function orbForStep(step: { phase: string; tool?: string | null } | null | undefined): OrbState {
  if (!step || step.phase !== 'tool') return step?.phase === 'thinking' ? 'composing' : 'working'
  const byCategory: Record<string, OrbState> = {
    terminal: 'solving',
    code: 'solving',
    files: 'searching',
    web: 'searching',
    browser: 'searching',
    agents: 'connecting',
    messages: 'connecting'
  }
  return byCategory[step.tool ?? ''] ?? 'working'
}

/**
 * The orb for a line that only has the words: what `liveDoing` or
 * `stepTitle` said ("Running a command", "Thinking…"), else working.
 */
export function orbForDoing(doing: string | null | undefined): OrbState {
  if (!doing) return 'working'
  if (doing === t('Thinking…')) return 'composing'
  const searching = [t('Searching the web'), t('Searching files'), t('Reading a file'), t('Reading a page'), t('Opening a page'), t('Working with files'), t('Using the browser')]
  const solving = [t('Running a command'), t('Running code'), t('Writing a file'), t('Editing a file')]
  const connecting = [t('Handing off a task'), t('Sending a message')]
  if (searching.includes(doing)) return 'searching'
  if (solving.includes(doing)) return 'solving'
  if (connecting.includes(doing)) return 'connecting'
  return 'working'
}
