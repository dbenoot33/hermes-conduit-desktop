/**
 * `/queue`'s management words on the chat's queue (the dock's rows), after
 * Hermes' own clients (ui-tui `queueSlash.ts`, the classic CLI): `/queue` or
 * `/queue list` lists the waiting messages, `/queue rm N` removes one,
 * `/queue edit N <message>` replaces one, `/queue clear` removes them all and
 * `/queue move` says the gateway keeps its order. A word that isn't one of
 * these, or a verb whose argument isn't a number, is a message to queue, as
 * Hermes reads it. The phone runs the same words (AppState+SlashCommands'
 * queueSlashPlan).
 */
import { t } from '../../../shared/i18n'
import { queuedWords, queueRefusal, waitingRows, type QueuedPrompt } from './chatQueue'
import { removeVoiceText } from './text'

export type QueuePlan =
  | { kind: 'enqueue'; text: string }
  | { kind: 'list' }
  | { kind: 'clear' }
  | { kind: 'remove'; index: number }
  | { kind: 'edit'; index: number; text: string }
  | { kind: 'move'; from: number; to: number }
  | { kind: 'usage'; text: string }

const LIST_VERBS = new Set(['list', 'ls', 'show'])
const REMOVE_VERBS = new Set(['rm', 'remove', 'delete', 'del', 'pop'])
const EDIT_VERBS = new Set(['edit', 'set'])

/** A whole number, or null: a word that isn't one makes the line a message to queue. */
const indexOf = (token: string | undefined): number | null => {
  if (!token || !/^\d+$/.test(token)) return null
  const value = Number(token)
  return Number.isSafeInteger(value) ? value : null
}

export const queueUsage = () => t('Usage: /queue [add] <message> | /queue list | /queue edit N <message> | /queue rm N | /queue clear')

/** What a typed `/queue` (or `/q`) argument asks for, read as Hermes reads it. */
export function planQueueSlash(arg: string): QueuePlan {
  const payload = arg.trim()
  if (!payload) return { kind: 'list' }
  const head = /^\S+/.exec(payload)![0]
  const verb = head.toLowerCase()
  const rest = payload.slice(head.length).trim()
  const words = rest ? rest.split(/\s+/) : []
  const enqueue: QueuePlan = { kind: 'enqueue', text: payload }
  if (verb === 'add') {
    return rest ? { kind: 'enqueue', text: rest } : { kind: 'usage', text: t('Usage: /queue [add] <message>. Sends the message as the next turn once the running reply finishes.') }
  }
  if (LIST_VERBS.has(verb)) return rest ? enqueue : { kind: 'list' }
  if (verb === 'clear') return rest ? enqueue : { kind: 'clear' }
  if (EDIT_VERBS.has(verb)) {
    if (!rest) return { kind: 'usage', text: t('Usage: /queue edit <number> <new message>') }
    const index = indexOf(words[0])
    if (index === null) return enqueue
    const text = rest.slice(words[0]!.length).trim()
    return text ? { kind: 'edit', index, text } : { kind: 'usage', text: t('Usage: /queue edit <number> <new message>') }
  }
  if (REMOVE_VERBS.has(verb)) {
    if (!rest) return { kind: 'usage', text: t('Usage: /queue rm <number>') }
    const index = indexOf(words[0])
    if (index === null) return enqueue
    return words.length === 1 ? { kind: 'remove', index } : { kind: 'usage', text: t('Usage: /queue rm <number>') }
  }
  if (verb === 'move') {
    if (!rest) return { kind: 'usage', text: t('Usage: /queue move <from> <to>') }
    const from = indexOf(words[0])
    if (from === null) return enqueue
    const to = words.length === 2 ? indexOf(words[1]) : null
    return to === null ? { kind: 'usage', text: t('Usage: /queue move <from> <to>') } : { kind: 'move', from, to }
  }
  return enqueue
}

/** The chat's queue as the commands see it, and the dock's own verbs on it. */
export interface QueueSurface {
  rows: QueuedPrompt[]
  cancel: (row: QueuedPrompt) => Promise<void>
  edit: (row: QueuedPrompt, text: string) => Promise<void>
  /** The words `edit` sends for typed ones (the bot-mention note added), so "already says that" is judged as the dock's Edit judges it. */
  sends?: (text: string) => string
}

/** A row's words as the dock shows them: without the bot-mention note, flattened, clipped. */
const clip = (text: string) => {
  const flat = queuedWords({ text }).replace(/\s+/g, ' ').trim()
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat
}

/** The waiting messages, numbered as `/queue list` numbers them: in line order, oldest first. */
export const numberedRows = (rows: QueuedPrompt[]) => waitingRows(rows)

/** Runs a management plan on the chat's queue; the note it answers with. */
export async function applyQueuePlan(plan: Exclude<QueuePlan, { kind: 'enqueue' }>, surface: QueueSurface): Promise<string> {
  if (plan.kind === 'usage') return plan.text
  const rows = numberedRows(surface.rows)
  if (plan.kind === 'list') {
    if (!rows.length) return `${t('Nothing is queued.')} ${queueUsage()}`
    const lines = rows.map((row, index) => `${index + 1}. ${clip(row.text)}`)
    return [t('Queued ({count}):', { count: String(rows.length) }), ...lines].join('\n')
  }
  // `hermes dashboard` shows the gateway's queue without its verbs.
  const readOnly = rows.some(row => row.readOnly)
  const changes = () => t('This server shows the gateway’s queue but can’t change it. Change it in the Webapp or Hermes Desktop.')
  const notFound = (index: number) => t('Queue item {index} not found. Messages waiting: {count}', { index: String(index), count: String(rows.length) })
  switch (plan.kind) {
    case 'clear': {
      if (!rows.length) return t('Nothing is queued.')
      if (readOnly) return changes()
      // Every row it can, past a refusal (a row the turn already started, one
      // the dock is removing), as the phone's /queue clear and the dock's
      // Remove all do: the first refusal's words say why (issue 1824).
      let removed = 0
      let refused: unknown
      let anyRefused = false
      for (const row of rows) {
        try {
          await surface.cancel(row)
          removed += 1
        } catch (e) {
          if (!anyRefused) refused = e
          anyRefused = true
        }
      }
      const summary = t('Removed from the queue: {count}', { count: String(removed) })
      return anyRefused ? `${summary}\n${queueRefusal(refused)}` : summary
    }
    case 'remove': {
      const row = rows[plan.index - 1]
      if (!row) return notFound(plan.index)
      if (readOnly) return changes()
      try {
        await surface.cancel(row)
      } catch (e) {
        return queueRefusal(e)
      }
      return t('Removed queue item {index}: {preview}', { index: String(plan.index), preview: clip(row.text) })
    }
    case 'edit': {
      const row = rows[plan.index - 1]
      if (!row) return notFound(plan.index)
      if (readOnly) return changes()
      if (!row.canEdit) return t('Hermes can’t edit queue item {index}. Remove it and queue the new words instead.', { index: String(plan.index) })
      // The same words again change nothing; the dock's Edit sends nothing for them either.
      const unchanged = surface.sends
        ? surface.sends(plan.text).trim() === removeVoiceText(row.text).trim()
        : plan.text.trim() === queuedWords(row).trim()
      if (unchanged) return t('Queue item {index} already says that.', { index: String(plan.index) })
      try {
        await surface.edit(row, plan.text)
      } catch (e) {
        return queueRefusal(e)
      }
      return t('Updated queue item {index}. It moves to the back of the line: {preview}', { index: String(plan.index), preview: clip(plan.text) })
    }
    case 'move':
      if (plan.from < 1 || plan.to < 1 || plan.from > rows.length || plan.to > rows.length) return notFound(plan.from < 1 || plan.from > rows.length ? plan.from : plan.to)
      return t('Hermes runs queued messages in the order they were sent, so one can’t be moved. Edit or remove it instead.')
  }
}
