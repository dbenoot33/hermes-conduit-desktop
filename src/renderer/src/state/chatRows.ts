/**
 * How the Chats list draws its rows (Settings › Chat › Chat list rows, desktop#1159): Comfortable,
 * today's two lines, or Compact, the title and the time on one line; and what Comfortable's second
 * line shows. Kept on this computer like Chat width, for every window; nothing changes in Hermes.
 */
import { useSyncExternalStore } from 'react'
import { locale, t } from '../../../shared/i18n'
import type { ChatRow } from './chats'
import { money } from './context'
import { tokensLabel } from './usage'

export type ChatRowDensity = 'comfortable' | 'compact'
export type SecondLine = 'message' | 'tokens' | 'cost' | 'model' | 'nothing'

export const CHAT_ROW_DENSITIES: readonly ChatRowDensity[] = ['comfortable', 'compact']
export const SECOND_LINES: readonly SecondLine[] = ['message', 'tokens', 'cost', 'model', 'nothing']

/** The choices nobody made yet: kept as no key. */
export const DEFAULT_DENSITY: ChatRowDensity = 'comfortable'
export const DEFAULT_SECOND_LINE: SecondLine = 'message'

const DENSITY_KEY = 'conduit.chatRows'
const SECOND_LINE_KEY = 'conduit.chatSecondLine'
/** Tells this window's rows and setting; `storage` events only reach the other windows. */
const CHANGED = 'conduit:chat-rows'

function read<T extends string>(key: string, choices: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key)
    return choices.includes(value as T) ? (value as T) : fallback
  } catch {
    return fallback
  }
}

function keep(key: string, value: string, fallback: string): void {
  try {
    if (value === fallback) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // The default next time.
  }
  window.dispatchEvent(new Event(CHANGED))
}

export const readDensity = (): ChatRowDensity => read(DENSITY_KEY, CHAT_ROW_DENSITIES, DEFAULT_DENSITY)
export const readSecondLine = (): SecondLine => read(SECOND_LINE_KEY, SECOND_LINES, DEFAULT_SECOND_LINE)
export const applyDensity = (value: ChatRowDensity): void => keep(DENSITY_KEY, value, DEFAULT_DENSITY)
export const applySecondLine = (value: SecondLine): void => keep(SECOND_LINE_KEY, value, DEFAULT_SECOND_LINE)

function subscribe(onChange: () => void): () => void {
  const follow = (event: StorageEvent) => {
    // A null key is localStorage.clear() in another window.
    if (event.key === null || event.key === DENSITY_KEY || event.key === SECOND_LINE_KEY) onChange()
  }
  window.addEventListener('storage', follow)
  window.addEventListener(CHANGED, onChange)
  return () => {
    window.removeEventListener('storage', follow)
    window.removeEventListener(CHANGED, onChange)
  }
}

/** The kept choices, read again when this window or another changes them. */
export function useChatRowLook(): { compact: boolean; secondLine: SecondLine } {
  const density = useSyncExternalStore(subscribe, readDensity, () => DEFAULT_DENSITY)
  const secondLine = useSyncExternalStore(subscribe, readSecondLine, () => DEFAULT_SECOND_LINE)
  return { compact: density === 'compact', secondLine }
}

const NONE = '—'

/**
 * What a row's second line says for the tokens, cost and model choices; the dash when the list
 * carried nothing for it: a chat with no usage yet, a row from the gateway's own list, which has
 * no usage fields. A cost never reads $0 unless the plan includes it.
 */
export function usageLine(row: ChatRow, choice: Exclude<SecondLine, 'message' | 'nothing'>): string {
  if (choice === 'model') return row.model || NONE
  if (choice === 'tokens') return row.tokens ? t('{count} tokens', { count: tokensLabel(row.tokens, locale()) }) : NONE
  if (row.costStatus === 'included') return t('Included in your plan')
  if (row.costUSD === undefined) return NONE
  return `${row.costStatus === 'estimated' ? '~' : ''}${money(row.costUSD, locale())}`
}

/** A chat Hermes compacted has no usage on its list row (Hermes copies only the model and title from the newest segment), so the dash is not "none". */
export const usageTip = (): string =>
  t('From the chat’s own list row. A compacted chat shows a dash here; the Context panel has the whole chat.')
