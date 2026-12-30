/**
 * Settings > Chat > While it works (issue 1160): Cards draws each step of a running turn as a card, as it
 * always has; One line draws one row that changes as the bot works, with the cards a click away. Kept on this
 * computer, Cards by default. The row is the run's own (StepRun), so it settles into the same "N steps · Ns"
 * row when the turn ends.
 */
import { useSyncExternalStore } from 'react'
import { t } from '../../../shared/i18n'
import { liveBar, liveDoing, type LiveBar } from './liveDoing'
import { isStep, type StepItem, type WorkItem } from './runs'

export type LiveActivity = 'cards' | 'line'

const KEY = 'conduit.liveActivity'
const CHANGED = 'conduit:live-activity'

export function readLiveActivity(): LiveActivity {
  try {
    return localStorage.getItem(KEY) === 'line' ? 'line' : 'cards'
  } catch {
    return 'cards'
  }
}

export function setLiveActivity(value: LiveActivity): void {
  try {
    if (value === 'line') localStorage.setItem(KEY, value)
    else localStorage.removeItem(KEY)
  } catch {
    // Not kept; this window still follows the pick below.
  }
  window.dispatchEvent(new Event(CHANGED))
}

function follow(notify: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) notify()
  }
  window.addEventListener(CHANGED, notify)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(CHANGED, notify)
    window.removeEventListener('storage', onStorage)
  }
}

/** The choice, followed across this window's chats and the app's other windows. */
export const useLiveActivity = (): LiveActivity => useSyncExternalStore(follow, readLiveActivity, () => 'cards')

export type StepKind = 'thinking' | 'command' | 'code' | 'read' | 'edit' | 'search' | 'web' | 'agent' | 'other'

const KINDS: Record<string, StepKind> = {
  terminal: 'command',
  execute_code: 'code',
  read_file: 'read',
  write_file: 'edit',
  patch: 'edit',
  search_files: 'search',
  web_search: 'search',
  web_extract: 'web',
  browser_navigate: 'web',
  desktop_preview: 'web',
  drive_preview: 'web',
  delegate_task: 'agent'
}

/** What kind of step it is, for the row's icon. */
export const stepKind = (step: StepItem): StepKind => (step.kind === 'thinking' ? 'thinking' : KINDS[step.name] ?? 'other')

export interface LiveLine {
  kind: StepKind
  /** The newest step's own title, from the words the status line and the Bots list use. */
  label: string
  /** What the step works on (its command or file), when Hermes sent it. */
  detail?: string
  /** Steps so far. */
  count: number
  /** The newest step is one Hermes asked to run on this computer and was refused: a failure the cards would have shown. */
  notRun: boolean
  /** The running step's bar. */
  bar?: LiveBar
}

/** What the one-line row says of a running run, or null when it has no step to speak of (the cards draw it). */
export function liveLine(items: readonly WorkItem[]): LiveLine | null {
  const steps = items.filter(isStep)
  const latest = steps[steps.length - 1]
  if (!latest) return null
  const bar = liveBar(items)
  return {
    kind: stepKind(latest),
    label: liveDoing(items) ?? t('Working…'),
    ...(latest.kind === 'tool' && latest.status === 'running' && (latest.progress?.message || latest.summary || latest.context) ? { detail: latest.progress?.message || latest.summary || latest.context } : {}),
    count: steps.length,
    notRun: latest.kind === 'tool' && !!latest.notRun,
    ...(bar ? { bar } : {})
  }
}
